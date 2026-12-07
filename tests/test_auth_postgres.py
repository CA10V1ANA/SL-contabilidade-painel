import hashlib
import json
import os
import secrets
from base64 import b64encode
from asyncio import gather
from http.cookies import SimpleCookie
from unittest import IsolatedAsyncioTestCase, skipUnless
from unittest.mock import patch
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from backend import auth, database
from backend.main import app
from backend.seed_demo import generate_snapshot


@skipUnless(os.getenv('SL_TEST_DATABASE_URL'), 'Configure SL_TEST_DATABASE_URL para um PostgreSQL local de teste.')
class AuthPostgresTests(IsolatedAsyncioTestCase):
    def setUp(self):
        dsn = os.environ['SL_TEST_DATABASE_URL']
        connection_settings = conninfo_to_dict(dsn)
        if connection_settings.get('host') not in {'localhost', '127.0.0.1', '::1'} or connection_settings.get('hostaddr'):
            self.fail('A suíte de integração exige um PostgreSQL local dedicado.')
        schema_name = f'sl_test_{uuid4().hex}'
        schema = sql.Identifier(schema_name)
        connection = psycopg.connect(dsn, autocommit=True)
        self.addCleanup(connection.close)
        connection.execute(sql.SQL('CREATE SCHEMA {}').format(schema))
        self.addCleanup(connection.execute, sql.SQL('DROP SCHEMA {} CASCADE').format(schema))
        environment = patch.dict(os.environ, {
            'DATABASE_URL': make_conninfo(dsn, options=f'-c search_path={schema_name}'),
            'VERCEL': '1', 'SL_TRUSTED_ORIGINS': 'https://painel.example', 'SL_ALLOW_LOCAL_SETUP': '1',
        })
        environment.start()
        self.addCleanup(environment.stop)
        for initialize in (database.initialize, auth.initialize_auth):
            initialize.cache_clear()
            self.addCleanup(initialize.cache_clear)

    async def request(self, method, path, payload=None, cookie='', origin='https://painel.example', *, raw=False):
        path, _, query = path.partition('?')
        request_headers = {
            'host': 'painel.example', 'x-sl-request': '1', 'sec-fetch-site': 'same-origin',
            'content-type': 'application/json',
        }
        if cookie:
            request_headers['cookie'] = cookie
        if origin:
            request_headers['origin'] = origin
        scope = {
            'type': 'http', 'scheme': 'https', 'path': path, 'method': method, 'query_string': query.encode(),
            'client': ('127.0.0.1', 12345), 'http_version': '1.1',
            'headers': [(k.encode(), v.encode()) for k, v in request_headers.items()],
        }
        sent = []

        async def receive():
            return {'type': 'http.request', 'body': json.dumps(payload).encode() if payload is not None else b''}

        async def send(message):
            sent.append(message)

        await app(scope, receive, send)
        headers = dict(sent[0]['headers'])
        self.assertEqual(headers[b'cache-control'], b'no-store')
        body = b''.join(message.get('body', b'') for message in sent[1:])
        return sent[0]['status'], (body if raw else json.loads(body)) if body else None, headers

    def session_cookie(self, headers):
        cookies = SimpleCookie(headers[b'set-cookie'].decode())
        session = cookies['__Host-sl_session']
        self.assertTrue(session['secure'] and session['httponly'])
        self.assertEqual(session['samesite'], 'strict')
        return f'{session.key}={session.value}'

    async def login(self, email, password):
        status, user, headers = await self.request('POST', '/api/auth/login', {'email': email, 'password': password})
        self.assertEqual(status, 200)
        self.assertEqual(user['email'], email)
        return self.session_cookie(headers)

    async def test_password_login_permissions_and_manual_recovery(self):
        first = auth.Identity(name='Conta fictícia', email='admin@example.com', password='M3d1r-R0cha-Azul!')
        administrator, _token = auth.create_first_admin(first)
        snapshot = generate_snapshot()
        snapshot['operations']['clients'][0].update(legalRepresentativeName='Pessoa fictícia', legalRepresentativeCpf='111.111.111-11')
        database.seed_empty_snapshot(snapshot)
        self.assertEqual((await self.request('GET', '/api/demo'))[0], 401)
        self.assertEqual((await self.request('GET', '/api/auth/setup'))[1], {'available': False})
        self.assertEqual((await self.request('POST', '/api/auth/login', {'email': first.email, 'password': first.password}, origin=''))[0], 403)
        legacy_token = secrets.token_urlsafe(32)
        with database.connect() as connection:
            connection.execute('CREATE TABLE sl_user_session_v2 (token_hash bytea, user_id uuid, expires_at timestamptz, mfa_state text)')
            connection.execute(
                "INSERT INTO sl_user_session_v2 VALUES (%s, %s, now() + interval '10 minutes', 'challenge')",
                (hashlib.sha256(legacy_token.encode()).digest(), administrator.id),
            )
        legacy_cookie = f'__Host-sl_session={legacy_token}'
        self.assertEqual((await self.request('GET', '/api/users', cookie=legacy_cookie))[0], 401)

        admin = await self.login(first.email, first.password)
        self.assertEqual((await self.request('GET', '/api/users', cookie=admin))[0], 200)
        status, workspace, _headers = await self.request('GET', '/api/demo', cookie=admin)
        self.assertEqual(status, 200)
        self.assertEqual(workspace['state']['operations']['clients'][0]['legalRepresentativeName'], 'Pessoa fictícia')
        for section in ('finance', 'operations'):
            status, workspace, _headers = await self.request('PUT', '/api/demo/' + section, {
                'revision': workspace['revision'], 'data': workspace['state'][section],
            }, admin)
            self.assertEqual(status, 200, workspace)

        email, temporary = 'financeiro@example.com', 'V3rde-R0cha-Azul!'
        status, user, _headers = await self.request('POST', '/api/users', {
            'name': 'Financeiro de teste', 'email': email, 'password': temporary, 'role': 'finance',
        }, admin)
        self.assertEqual(status, 201)
        provisional = await self.login(email, temporary)
        self.assertEqual((await self.request('GET', '/api/demo', cookie=provisional))[0], 403)
        active_password = 'Azul-1ndaia-V3rde!'
        self.assertEqual((await self.request('POST', '/api/auth/password', {
            'currentPassword': temporary, 'newPassword': active_password,
        }, provisional))[0], 200)
        self.assertEqual((await self.request('GET', '/api/auth/me', cookie=provisional))[0], 401)
        finance = await self.login(email, active_password)
        status, finance_snapshot, _headers = await self.request('GET', '/api/demo', cookie=finance)
        self.assertEqual(status, 200)
        self.assertNotIn('legalRepresentativeCpf', finance_snapshot['state']['operations']['clients'][0])
        self.assertNotIn('legalRepresentativeName', finance_snapshot['state']['operations']['clients'][0])
        self.assertEqual((await self.request('PUT', '/api/demo/operations', {
            'revision': workspace['revision'], 'data': workspace['state']['operations'],
        }, finance))[0], 403)
        self.assertEqual((await self.request('GET', '/api/users', cookie=finance))[0], 403)
        self.assertEqual((await self.request('GET', '/api/documents/contract-issuer', cookie=finance))[0], 403)

        for method, path in (
            ('GET', 'recovery'), ('POST', 'forgot-password'), ('POST', 'reset-password'),
            ('POST', 'mfa/enrollment'), ('POST', 'mfa/enrollment/confirm'), ('POST', 'mfa/verify'),
        ):
            self.assertEqual((await self.request(method, '/api/auth/' + path))[0], 404)
        user_path = '/api/users/' + user['id']
        self.assertEqual((await self.request('PATCH', user_path, {'active': False}, admin))[0], 200)
        self.assertEqual((await self.request('PATCH', user_path, {'active': True}, admin))[0], 200)
        self.assertEqual((await self.request('GET', '/api/auth/me', cookie=finance))[0], 401)

        finance = await self.login(email, active_password)
        temporary_password = 'L4ranja-P1nho-Teste!'
        self.assertEqual((await self.request('PATCH', user_path, {'password': temporary_password}, admin))[0], 200)
        self.assertEqual((await self.request('GET', '/api/auth/me', cookie=finance))[0], 401)
        finance = await self.login(email, temporary_password)
        self.assertEqual((await self.request('GET', '/api/demo', cookie=finance))[0], 403)
        self.assertEqual((await self.request('PATCH', user_path, {'role': 'admin'}, admin))[0], 200)
        self.assertEqual((await self.request('GET', '/api/auth/me', cookie=finance))[0], 401)
        pending = await self.login(email, temporary_password)
        self.assertEqual((await self.request('GET', '/api/users', cookie=pending))[0], 403)
        status, _user, headers = await self.request('POST', '/api/auth/password', {
            'currentPassword': temporary_password, 'newPassword': 'Bosque-V3rde-Dourado!',
        }, pending)
        self.assertEqual(status, 200)
        self.assertEqual((await self.request('GET', '/api/users', cookie=self.session_cookie(headers)))[0], 200)
        self.assertEqual((await self.request('POST', '/api/auth/logout', cookie=admin))[0], 204)
        self.assertEqual((await self.request('GET', '/api/demo', cookie=admin))[0], 401)

    async def test_recurrence_batch_is_atomic_and_cannot_be_issued_twice(self):
        first = auth.Identity(name='Conta fictícia', email='admin@example.com', password='M3d1r-R0cha-Azul!')
        administrator, _token = auth.create_first_admin(first)
        seeded = database.seed_empty_snapshot(generate_snapshot())
        admin = await self.login(first.email, first.password)
        with database.connect() as connection:
            competence, = connection.execute("SELECT to_char(clock_timestamp() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM')").fetchone()
        path = '/api/demo/recurrences'
        preview_path = f'{path}/preview?competence={competence}'
        payload = {
            'revision': seeded['revision'], 'description': 'Honorários mensais', 'amount': 50_000,
            'accountId': 'principal', 'dueDay': 31, 'startMonth': competence, 'active': True,
        }
        self.assertEqual((await self.request('GET', path))[0], 401)
        self.assertEqual((await self.request('PUT', f'{path}/brisa', payload, admin))[0], 422)
        self.assertEqual((await self.request('PUT', f'{path}/aurora', payload, admin, origin=''))[0], 403)
        status, configured, _ = await self.request('PUT', f'{path}/aurora', payload, admin)
        self.assertEqual(status, 200, configured)
        self.assertEqual(configured['rules'][0]['payerId'], 'aurora')

        status, preview, _ = await self.request('GET', preview_path, cookie=admin)
        self.assertEqual(status, 200, preview)
        self.assertEqual(preview['rows'][0]['status'], 'ready')
        batch = {'revision': preview['revision'], 'competence': competence, 'payerIds': ['aurora']}
        invalid_batch = {**batch, 'payerIds': ['aurora', 'brisa']}
        self.assertEqual((await self.request('POST', f'{path}/generate', invalid_batch, admin))[0], 422)
        self.assertEqual((await self.request('GET', preview_path, cookie=admin))[1], preview)

        first_write, second_write = await gather(*(
            self.request('POST', f'{path}/generate', batch, admin) for _ in range(2)
        ))
        self.assertEqual(sorted([first_write[0], second_write[0]]), [200, 409])
        generated = (first_write if first_write[0] == 200 else second_write)[1]
        finance = generated['state']['finance']
        [title] = [title for title in finance['titles'] if title.get('origin') == database.RECURRENCE_ORIGIN]
        self.assertEqual((title['clientId'], title['amount'], title['authorUserId']), ('aurora', 50_000, str(administrator.id)))
        self.assertEqual(len(finance['settlements']), len(seeded['state']['finance']['settlements']))
        finance['audit'].append({
            'id': str(uuid4()), 'titleId': title['id'], 'action': 'title-cancelled', 'author': administrator.name,
            'reason': 'Cancelamento de teste', 'date': title['issuedDate'], 'createdAt': title['createdAt'],
        })
        status, cancelled, _ = await self.request('PUT', '/api/demo/finance', {
            'revision': generated['revision'], 'data': finance,
        }, admin)
        self.assertEqual(status, 200, cancelled)
        status, after_cancel, _ = await self.request('GET', preview_path, cookie=admin)
        self.assertEqual(status, 200, after_cancel)
        self.assertEqual((after_cancel['rows'][0]['status'], after_cancel['rows'][0]['titleId']), ('issued', title['id']))
        self.assertEqual((await self.request('POST', f'{path}/generate', {**batch, 'revision': cancelled['revision']}, admin))[0], 422)

        self.assertEqual((await self.request('DELETE', f"/api/demo/titles/{title['id']}?revision={cancelled['revision']}", cookie=admin, origin=''))[0], 403)
        status, deleted, _ = await self.request('DELETE', f"/api/demo/titles/{title['id']}?revision={cancelled['revision']}", cookie=admin)
        self.assertEqual(status, 200, deleted)
        self.assertFalse(any(item['id'] == title['id'] for item in deleted['state']['finance']['titles']))
        status, after_delete, _ = await self.request('GET', preview_path, cookie=admin)
        self.assertEqual(status, 200, after_delete)
        self.assertEqual(after_delete['rows'][0]['status'], 'ready')
        self.assertEqual((await self.request('GET', '/api/team/names', cookie=admin))[1], [first.name])

    async def test_managed_finance_isolated_by_company_and_role(self):
        first = auth.Identity(name='Equipe de teste', email='admin@example.com', password='M3d1r-R0cha-Azul!')
        administrator, _token = auth.create_first_admin(first)
        seeded = database.seed_empty_snapshot(generate_snapshot())
        admin = await self.login(first.email, first.password)
        alpha = '/api/managed-finance/aurora'
        beta = '/api/managed-finance/nexo'
        self.assertEqual((await self.request('GET', alpha))[0], 401)
        self.assertEqual((await self.request('GET', '/api/managed-finance/empresa-ausente', cookie=admin))[0], 404)
        status, empty, _ = await self.request('GET', alpha, cookie=admin)
        self.assertEqual(status, 200)
        self.assertEqual(empty['revision'], 0)
        self.assertFalse(any(empty['finance'].values()))
        date = seeded['state']['finance']['titles'][0]['issuedDate']
        title = {
            'id': 'sl-1048', 'direction': 'receber', 'description': 'Venda da Aurora', 'party': 'Cliente da Aurora',
            'category': 'Vendas', 'dueDate': date, 'issuedDate': date, 'amount': 200_000, 'accountId': 'banco',
        }
        data = {
            **empty['finance'],
            'accounts': [{'id': 'banco', 'name': 'Banco da Aurora', 'openingDate': date, 'openingBalance': 10_000}],
            'titles': [title],
            'audit': [{'id': 'criado', 'titleId': title['id'], 'action': 'title-created', 'date': date,
                       'author': 'Nome enviado pelo navegador', 'createdAt': date + 'T12:00:00Z'}],
        }
        body = {'revision': 0, 'data': data}
        self.assertEqual((await self.request('PUT', alpha, body, admin, origin=''))[0], 403)
        writes = await gather(*(self.request('PUT', alpha, body, admin) for _ in range(2)))
        self.assertEqual(sorted(result[0] for result in writes), [200, 409])
        _, stored, _ = await self.request('GET', alpha, cookie=admin)
        self.assertEqual(stored['finance']['titles'][0]['authorUserId'], str(administrator.id))
        self.assertEqual(stored['finance']['titles'][0]['description'], title['description'])
        self.assertEqual((await self.request('GET', beta, cookie=admin))[1], empty)
        original = (await self.request('GET', '/api/demo', cookie=admin))[1]
        self.assertEqual(original, seeded)
        linked_data = {**data, 'titles': [{**title, 'clientId': 'aurora'}]}
        self.assertEqual((await self.request('PUT', beta, {'revision': 0, 'data': linked_data}, admin))[0], 422)
        own_data = {**data, 'titles': [{**title, 'description': 'Venda da Nexo'}]}
        self.assertEqual((await self.request('PUT', beta, {'revision': 0, 'data': own_data}, admin))[0], 200)
        self.assertEqual((await self.request('GET', alpha, cookie=admin))[1], stored)

        for role, read_status in [('reader', 200), ('operations', 403)]:
            email, password = f'{role}@example.com', 'V3rde-R0cha-Azul!'
            self.assertEqual((await self.request('POST', '/api/users', {
                'name': 'Conta de teste', 'email': email, 'password': password, 'role': role,
            }, admin))[0], 201)
            provisional = await self.login(email, password)
            status, _, headers = await self.request('POST', '/api/auth/password', {
                'currentPassword': password, 'newPassword': 'Azul-1ndaia-V3rde!',
            }, provisional)
            self.assertEqual(status, 200)
            cookie = self.session_cookie(headers)
            self.assertEqual((await self.request('GET', alpha, cookie=cookie))[0], read_status)
            self.assertEqual((await self.request('PUT', alpha, body, cookie))[0], 403)
            self.assertEqual((await self.request('DELETE', f"{alpha}/titles/{title['id']}?revision=1", cookie=cookie))[0], 403)

        status, after_delete, _ = await self.request('DELETE', f"{alpha}/titles/{title['id']}?revision=1", cookie=admin)
        self.assertEqual(status, 200, after_delete)
        self.assertEqual(after_delete['finance']['titles'], [])

    async def test_collection_history_is_stamped_immutable_and_compatible_with_older_clients(self):
        first = auth.Identity(name='Equipe de cobrança', email='admin@example.com', password='M3d1r-R0cha-Azul!')
        administrator, _token = auth.create_first_admin(first)
        database.seed_empty_snapshot(generate_snapshot())
        admin = await self.login(first.email, first.password)
        _, snapshot, _ = await self.request('GET', '/api/demo', cookie=admin)
        finance = snapshot['state']['finance']
        contact = {
            'id': 'contato-teste', 'titleId': 'sl-1048', 'status': 'noResponse', 'note': 'Sem retorno pelo telefone.',
            'author': 'Autor enviado pela interface', 'createdAt': '2020-01-01T00:00:00Z',
        }
        status, saved, _ = await self.request('PUT', '/api/demo/finance', {
            'revision': snapshot['revision'], 'data': {**finance, 'collectionEvents': [contact]},
        }, admin)
        self.assertEqual(status, 200, saved)
        [event] = saved['state']['finance']['collectionEvents']
        self.assertEqual((event['author'], event['authorUserId']), (administrator.name, str(administrator.id)))
        self.assertNotEqual(event['createdAt'], contact['createdAt'])
        finance = saved['state']['finance']
        invalid = {**event, 'note': 'Edição indevida'}
        self.assertEqual((await self.request('PUT', '/api/demo/finance', {
            'revision': saved['revision'], 'data': {**finance, 'collectionEvents': [invalid]},
        }, admin))[0], 422)
        del finance['collectionEvents']
        status, persisted, _ = await self.request('PUT', '/api/demo/finance', {
            'revision': saved['revision'], 'data': finance,
        }, admin)
        self.assertEqual(status, 200, persisted)
        self.assertEqual(persisted['state']['finance']['collectionEvents'], [event])

    async def test_attachments_are_private_and_preserved_after_reversal(self):
        first = auth.Identity(name='Conta de teste', email='admin@example.com', password='M3d1r-R0cha-Azul!')
        auth.create_first_admin(first)
        database.seed_empty_snapshot(generate_snapshot())
        admin = await self.login(first.email, first.password)
        _, snapshot, _ = await self.request('GET', '/api/demo', cookie=admin)
        finance = snapshot['state']['finance']
        movement = next(item for item in finance['settlements'] if item['titleId'] == 'sl-1048')
        url = f"/api/demo/movements/{movement['id']}/attachment"
        title_url = '/api/demo/titles/sl-1048/attachments'
        content = b'%PDF-1.7\n' + b' ' * 8192 + b'%%EOF'
        file = {'fileName': 'Comprovante fictício.pdf', 'mediaType': 'application/pdf', 'data': b64encode(content).decode()}
        self.assertEqual((await self.request('GET', title_url, cookie=admin))[1], [])
        self.assertEqual((await self.request('PUT', url, file, admin, origin=''))[0], 403)
        status, metadata, _ = await self.request('PUT', url, file, admin)
        self.assertEqual(status, 200, metadata)
        self.assertEqual(metadata['fileName'], file['fileName'])
        self.assertEqual(metadata['size'], len(content))
        self.assertNotIn('data', metadata)
        self.assertEqual((await self.request('GET', title_url, cookie=admin))[1], [metadata])
        self.assertEqual((await self.request('GET', url))[0], 401)
        status, downloaded, headers = await self.request('GET', url, cookie=admin, raw=True)
        self.assertEqual((status, downloaded), (200, content))
        self.assertEqual(headers[b'x-content-type-options'], b'nosniff')
        self.assertIn(b'attachment;', headers[b'content-disposition'])

        email, password = 'operacao@example.com', 'V3rde-R0cha-Azul!'
        self.assertEqual((await self.request('POST', '/api/users', {
            'name': 'Operação de teste', 'email': email, 'password': password, 'role': 'operations',
        }, admin))[0], 201)
        provisional = await self.login(email, password)
        status, _, changed = await self.request('POST', '/api/auth/password', {
            'currentPassword': password, 'newPassword': 'Azul-1ndaia-V3rde!',
        }, provisional)
        self.assertEqual(status, 200)
        operation = self.session_cookie(changed)
        for endpoint in (url, title_url):
            self.assertEqual((await self.request('GET', endpoint, cookie=operation))[0], 403)
        self.assertEqual((await self.request('PUT', url, file, operation))[0], 403)

        reversal = {**movement, 'id': 'estorno-anexo', 'kind': 'reversal', 'originalId': movement['id'],
                    'reason': 'Estorno para preservar o comprovante.'}
        finance['settlements'].append(reversal)
        finance['audit'].append({
            'id': 'auditoria-estorno-anexo', 'titleId': reversal['titleId'], 'movementId': reversal['id'],
            'action': 'settlement-reversed', 'date': reversal['date'], 'reason': reversal['reason'],
            'author': reversal['author'], 'createdAt': reversal['createdAt'],
        })
        status, result, _ = await self.request('PUT', '/api/demo/finance', {
            'revision': snapshot['revision'], 'data': finance,
        }, admin)
        self.assertEqual(status, 200, result)
        self.assertEqual((await self.request('PUT', url, file, admin))[0], 422)
        self.assertEqual((await self.request('GET', url, cookie=admin, raw=True))[1], content)
