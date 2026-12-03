from fastapi import Request
from fastapi.staticfiles import StaticFiles

from backend.main import app

_browser_policy = (
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    "font-src 'self'; connect-src 'self'; frame-src 'self' blob:; frame-ancestors 'none'; "
    "form-action 'self'; base-uri 'none'; object-src 'none'"
)


@app.middleware('http')
async def browser_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers['X-Content-Type-Options'] = 'nosniff'
    if request.url.path in {'/', '/index.html'}:
        response.headers['Content-Security-Policy'] = _browser_policy
        response.headers['X-Frame-Options'] = 'DENY'
        response.headers['Referrer-Policy'] = 'no-referrer'
        response.headers['Permissions-Policy'] = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
        response.headers['X-Robots-Tag'] = 'noindex'
        response.headers['Cache-Control'] = 'no-store'
        if request.url.scheme == 'https':
            response.headers.setdefault('Strict-Transport-Security', 'max-age=31536000')
    return response


# API routes are registered first. Vite uses hash routes in the browser.
app.mount('/', StaticFiles(directory='dist', html=True, check_dir=False), name='painel')
