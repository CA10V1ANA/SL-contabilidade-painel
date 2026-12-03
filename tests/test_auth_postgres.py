import json
import os
from http.cookies import SimpleCookie
from unittest import IsolatedAsyncioTestCase, skipUnless
from unittest.mock import patch
from uuid import uuid4

import psycopg
import pyotp
from cryptography.fernet import Fernet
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
            'SL_MFA_ENCRYPTION_KEY': Fernet.generate_key().decode(),
        })
        environment.start()
        self.addCleanup(environment.stop)
        for initialize in (database.initialize, auth.initialize_auth):
            initialize.cache_clear()
            self.addCleanup(initialize.cache_clear)

    async def request(self, method, path, payload=None, cookie='', origin='https://painel.example'):
        request_headers = {
            'host': 'painel.example', 'x-sl-request': '1', 'sec-fetch-site': 'same-origin',
            'content-type': 'application/json',
        }
        if cookie:
            request_headers['cookie'] = cookie
        if origin:
            request_headers['origin'] = origin
        scope = {
            'type': 'http', 'scheme': 'https', 'path': path, 'method': method, 'query_string': b'',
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
        return sent[0]['status'], json.loads(body) if body else None, headers

    def session_cookie(self, headers):
        cookies = SimpleCookie(headers[b'set-cookie'].decode())
        session = cookies['__Host-sl_session']
        self.assertTrue(session['secure'] and session['httponly'])
        self.assertEqual(session['samesite'], 'strict')
        return f'{session.key}={session.value}'

    async def login(self, email, password, mfa_status='not_required'):
        status, user, headers = await self.request('POST', '/api/auth/login', {'email': email, 'password': password})
        self.assertEqual(status, 200)
        self.assertEqual(user['mfaStatus'], mfa_status)
        return self.session_cookie(headers)

    async def test_mfa_session_scope_permissions_and_manual_recovery(self):
        first = auth.Identity(name='Conta fictícia', email='admin@example.com', password='M3d1r-R0cha-Azul!')
        auth.create_first_admin(first)
        snapshot = generate_snapshot()
        snapshot['operations']['clients'][0].update(legalRepresentativeName='Pessoa fictícia', legalRepresentativeCpf='111.111.111-11')
        database.seed_empty_snapshot(snapshot)
        self.assertEqual((await self.request('GET', '/api/demo'))[0], 401)
        self.assertEqual((await self.request('GET', '/api/auth/setup'))[1], {'available': False})
        self.assertEqual((await self.request('POST', '/api/auth/login', {'email': first.email, 'password': first.password}, origin=''))[0], 403)
        enrollment_path = '/api/auth/mfa/enrollment'
        verification_path = '/api/auth/mfa/verify'
        pending = await self.login(first.email, first.password, 'enrollment_required')
        self.assertEqual((await self.request('GET', '/api/demo', cookie=pending))[0], 403)
        self.assertEqual((await self.request('GET', '/api/users', cookie=pending))[0], 403)

        status, enrollment, _headers = await self.request('POST', enrollment_path, cookie=pending)
        self.assertEqual(status, 200)
        self.assertTrue(enrollment['uri'].startswith('otpauth://totp/'))
        verified_code = pyotp.TOTP(enrollment['secret']).now()
        status, result, headers = await self.request('POST', enrollment_path + '/confirm', {'code': verified_code}, pending)
        self.assertEqual(status, 200)
        self.assertEqual(result['user']['mfaStatus'], 'verified')
        recovery_code = result['recoveryCodes'][0]
        admin = self.session_cookie(headers)
        self.assertNotEqual(admin, pending)
        self.assertEqual((await self.request('GET', '/api/auth/me', cookie=pending))[0], 401)

        pending = await self.login(first.email, first.password, 'verification_required')
        self.assertEqual((await self.request('GET', '/api/demo', cookie=pending))[0], 403)
        self.assertEqual((await self.request('POST', verification_path, {'code': verified_code}, pending))[0], 422)
        status, result, headers = await self.request('POST', verification_path, {'code': recovery_code}, pending)
        self.assertEqual(status, 200)
        self.assertEqual(result['mfaStatus'], 'verified')
        admin = self.session_cookie(headers)

        pending = await self.login(first.email, first.password, 'verification_required')
        self.assertEqual((await self.request('POST', verification_path, {'code': recovery_code}, pending))[0], 422)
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

        for method, path in (('GET', 'recovery'), ('POST', 'forgot-password'), ('POST', 'reset-password')):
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
        pending = await self.login(email, temporary_password, 'enrollment_required')
        self.assertEqual((await self.request('GET', '/api/users', cookie=pending))[0], 403)
        self.assertEqual((await self.request('POST', '/api/auth/logout', cookie=admin))[0], 204)
        self.assertEqual((await self.request('GET', '/api/demo', cookie=admin))[0], 401)
