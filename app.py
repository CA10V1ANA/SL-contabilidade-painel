from fastapi.staticfiles import StaticFiles

from backend.main import app

# API routes are registered first. Vite uses hash routes in the browser.
app.mount('/', StaticFiles(directory='dist', html=True, check_dir=False), name='painel')
