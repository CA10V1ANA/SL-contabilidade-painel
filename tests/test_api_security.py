import json
from collections import deque
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException, Request

from backend.auth import PublicUser, _client_bucket, _cookie_name, require_same_origin
from backend.documents import contract_issuer
from backend.http_security import ApiSecurityMiddleware
from backend.main import scoped_snapshot


def browser_request(host, headers, *, client='127.0.0.1'):
    return Request({
        'type': 'http', 'scheme': 'http', 'path': '/api/auth/login', 'client': (client, 0),
        'headers': [(key.encode(), value.encode()) for key, value in {'host': host, **headers}.items()],
    })


def account(role):
    return PublicUser(id=uuid4(), name='Conta teste', email='teste@example.com', role=role, active=True,
                      mustChangePassword=False)


class RequestSecurityTests(TestCase):
    def test_hosted_writes_require_configured_https_origin(self):
        with patch.dict('os.environ', {'VERCEL': '1', 'SL_TRUSTED_ORIGINS': 'https://painel.example'}):
            require_same_origin(browser_request('painel.example', {
                'x-sl-request': '1', 'origin': 'https://painel.example', 'sec-fetch-site': 'same-origin',
            }))
            for headers in ({}, {'origin': 'http://painel.example'}, {'origin': 'https://outro.example'}, {
                'origin': 'https://painel.example', 'sec-fetch-site': 'cross-site',
            }):
                with self.subTest(headers=headers), self.assertRaises(HTTPException) as raised:
                    require_same_origin(browser_request('painel.example', {'x-sl-request': '1', **headers}))
                self.assertEqual(raised.exception.status_code, 403)
            self.assertEqual(_cookie_name(browser_request('localhost', {})), '__Host-sl_session')

    def test_forwarded_address_used_only_on_vercel_and_ipv6_is_grouped(self):
        request = browser_request('localhost', {'x-vercel-forwarded-for': '2001:db8:1234:5678::5'})
        with patch.dict('os.environ', {'VERCEL': '0'}):
            self.assertEqual(_client_bucket(request), '127.0.0.1')
        with patch.dict('os.environ', {'VERCEL': '1'}):
            self.assertEqual(_client_bucket(request), '2001:db8:1234:5678::/64')

    def test_business_views_only_include_cpf_for_contract_roles(self):
        snapshot = {'revision': 1, 'state': {'finance': {}, 'operations': {'clients': [
            {'id': 'demo', 'legalRepresentativeCpf': 'cpf-ficticio', 'legalRepresentativeName': 'Pessoa fictícia'},
        ]}}}
        for role in ('finance', 'reader', 'operations', 'admin'):
            with self.subTest(role=role):
                state = scoped_snapshot(snapshot, account(role))['state']
                self.assertEqual('finance' in state, role != 'operations')
                self.assertEqual('legalRepresentativeCpf' in state['operations']['clients'][0], role in ('admin', 'operations'))
                self.assertEqual('legalRepresentativeName' in state['operations']['clients'][0], role in ('admin', 'operations'))

    def test_contract_issuer_has_role_and_configuration_checks(self):
        expected = {'name': 'Emissor de Teste', 'cnpj': '00.000.000/0000-00', 'address': 'Endereço fictício',
                    'representative': 'Pessoa fictícia'}
        with patch.dict('os.environ', {'SL_CONTRACT_ISSUER': json.dumps(expected)}):
            for role in ('admin', 'operations'):
                self.assertEqual(contract_issuer(account(role)).model_dump(), expected)
            for role in ('finance', 'reader'):
                with self.assertRaises(HTTPException) as raised:
                    contract_issuer(account(role))
                self.assertEqual(raised.exception.status_code, 403)
        with patch.dict('os.environ', {'SL_CONTRACT_ISSUER': 'inválido'}), self.assertRaises(HTTPException) as raised:
            contract_issuer(account('operations'))
        self.assertEqual(raised.exception.status_code, 503)


class ApiBodyTests(IsolatedAsyncioTestCase):
    async def send_request(self, pieces, headers=(), path='/api/auth/login'):
        chunks = deque(pieces or [b''])
        responses = []
        received = []

        async def receive():
            return {'type': 'http.request', 'body': chunks.popleft(), 'more_body': bool(chunks)}

        async def send(message):
            responses.append(message)

        async def app(_scope, receive_body, send_response):
            received.append((await receive_body())['body'])
            await send_response({'type': 'http.response.start', 'status': 200, 'headers': [(b'cache-control', b'public')]})
            await send_response({'type': 'http.response.body', 'body': b''})

        scope = {'type': 'http', 'path': path, 'method': 'POST', 'headers': list(headers)}
        await ApiSecurityMiddleware(app)(scope, receive, send)
        self.assertIn((b'cache-control', b'no-store'), responses[0]['headers'])
        return responses[0]['status'], received

    async def test_body_is_counted_when_streamed_or_length_is_inaccurate(self):
        for headers in ((), ((b'content-length', b'10'),), ((b'content-length', b'8193'),)):
            with self.subTest(headers=headers):
                self.assertEqual(await self.send_request([b'x' * 4096, b'x' * 4097], headers), (413, []))

    async def test_routes_accept_expected_json_only_and_keep_larger_snapshot_limit(self):
        body = b'{' + b' ' * 8192 + b'}'
        self.assertEqual(await self.send_request([b'{}']), (415, []))
        self.assertEqual(await self.send_request([b'{}'], ((b'content-type', b'application/json'),)), (200, [b'{}']))
        self.assertEqual(
            await self.send_request([body], ((b'content-type', b'application/json'),), '/api/demo/finance'),
            (200, [body]),
        )
