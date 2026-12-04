import re

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .movement_attachments import UPLOAD_REQUEST_LIMIT

ATTACHMENT_UPLOAD = re.compile(r'/api/demo/movements/[A-Za-z0-9_-]{1,128}/attachment')
MANAGED_FINANCE = re.compile(r'/api/managed-finance/[A-Za-z0-9_-]{1,128}')


class ApiSecurityMiddleware:
    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        path = scope.get('path', '')
        if scope['type'] != 'http' or not (path == '/api' or path.startswith('/api/')):
            await self.app(scope, receive, send)
            return

        async def private_response(message: Message):
            if message['type'] == 'http.response.start':
                headers = MutableHeaders(scope=message)
                headers['Cache-Control'] = 'no-store'
            await send(message)

        if scope['method'] in {'POST', 'PUT', 'PATCH', 'DELETE'}:
            limit = 8 * 1024 * 1024 if path in {'/api/demo/finance', '/api/demo/operations'} else 8 * 1024
            if scope['method'] == 'PUT' and MANAGED_FINANCE.fullmatch(path):
                limit = 8 * 1024 * 1024
            if scope['method'] == 'PUT' and ATTACHMENT_UPLOAD.fullmatch(path):
                limit = UPLOAD_REQUEST_LIMIT
            headers = Headers(scope=scope)
            length = headers.get('content-length')
            if length and (not length.isdecimal() or len(length) > 10):
                await JSONResponse({'detail': 'Tamanho da solicitação inválido.'}, status_code=400)(scope, receive, private_response)
                return
            if length is not None and int(length or '0') > limit:
                await self.reject_size(scope, receive, private_response)
                return

            body = bytearray()
            while True:
                message = await receive()
                if message['type'] == 'http.disconnect':
                    return
                chunk = message.get('body', b'')
                if len(body) + len(chunk) > limit:
                    await self.reject_size(scope, receive, private_response)
                    return
                body.extend(chunk)
                if not message.get('more_body'):
                    break

            if body and headers.get('content-type', '').partition(';')[0].strip().lower() != 'application/json':
                await JSONResponse({'detail': 'Envie a solicitação no formato JSON.'}, status_code=415)(scope, receive, private_response)
                return

            async def receive_body() -> Message:
                nonlocal body
                if body is None:
                    return await receive()
                message: Message = {'type': 'http.request', 'body': bytes(body), 'more_body': False}
                body = None
                return message

            await self.app(scope, receive_body, private_response)
            return

        await self.app(scope, receive, private_response)

    @staticmethod
    async def reject_size(scope: Scope, receive: Receive, send: Send):
        await JSONResponse({'detail': 'A solicitação excede o tamanho permitido.'}, status_code=413)(scope, receive, send)
