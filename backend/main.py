import logging
from typing import Annotated, Any

import psycopg
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from . import database
from .auth import PublicUser, get_current_user, recheck_user_for_write, require_same_origin, router as auth_router
from .models import FinanceWrite, OperationsWrite
from .recovery import router as recovery_router

app = FastAPI(title='SL Contabilidade · Painel')
app.include_router(auth_router)
app.include_router(recovery_router)
logger = logging.getLogger(__name__)
Actor = Annotated[PublicUser, Depends(get_current_user)]


class SnapshotResult(BaseModel):
    revision: int
    state: dict[str, Any]


def can_write_finance(user: Actor) -> PublicUser:
    if user.role not in {'admin', 'finance'}:
        raise HTTPException(status_code=403, detail='Seu perfil não pode alterar dados financeiros.')
    return user


def can_write_operations(user: Actor) -> PublicUser:
    if user.role not in {'admin', 'operations'}:
        raise HTTPException(status_code=403, detail='Seu perfil não pode alterar dados operacionais.')
    return user


def scoped_snapshot(snapshot: dict, user: PublicUser):
    if user.role == 'operations':
        return {'revision': snapshot['revision'], 'state': {'operations': snapshot['state']['operations']}}
    return snapshot


@app.exception_handler(RequestValidationError)
async def invalid_request(_request: Request, error: RequestValidationError):
    message = error.errors()[0]['msg'].removeprefix('Value error, ')
    return JSONResponse(status_code=422, content={'detail': message})


@app.exception_handler(database.RevisionConflict)
async def revision_conflict(_request: Request, _error: database.RevisionConflict):
    return JSONResponse(status_code=409, content={'detail': 'O painel mudou em outra sessão. Atualize os dados e tente novamente.'})


@app.exception_handler(database.ImmutableHistory)
@app.exception_handler(database.InvalidSnapshot)
async def invalid_snapshot(_request: Request, error: database.ImmutableHistory | database.InvalidSnapshot):
    return JSONResponse(status_code=422, content={'detail': str(error)})


@app.exception_handler(psycopg.IntegrityError)
async def integrity_error(_request: Request, _error: psycopg.IntegrityError):
    return JSONResponse(status_code=422, content={'detail': 'Os registros têm vínculos financeiros ou operacionais inválidos.'})


@app.exception_handler(psycopg.Error)
async def database_error(_request: Request, error: psycopg.Error):
    logger.error('PostgreSQL indisponível (%s, SQLSTATE %s).', type(error).__name__, error.sqlstate or 'n/d')
    return JSONResponse(status_code=503, content={'detail': 'PostgreSQL indisponível. Verifique o serviço e tente novamente.'})


@app.exception_handler(database.MissingDatabaseUrl)
async def database_not_configured(_request: Request, _error: database.MissingDatabaseUrl):
    logger.error('DATABASE_URL ausente no ambiente da Vercel.')
    return JSONResponse(status_code=503, content={'detail': 'A conexão com o banco do painel ainda não foi configurada.'})


@app.get('/api/health')
def health():
    database.health()
    return {'status': 'ok', 'database': 'postgresql'}


@app.get('/api/demo', response_model=SnapshotResult)
def read_demo(response: Response, user: Actor):
    response.headers['Cache-Control'] = 'no-store'
    return scoped_snapshot(database.read_snapshot(), user)


def _save_demo_section(section, payload, request, response, user):
    def authorize(connection):
        current = recheck_user_for_write(connection, request, user)
        return str(current.id), current.name

    response.headers['Cache-Control'] = 'no-store'
    data = payload.data.model_dump(mode='json', exclude_unset=True)
    snapshot = database.save_section(payload.revision, section, data, authorize=authorize)
    return scoped_snapshot(snapshot, user)


@app.put('/api/demo/finance', response_model=SnapshotResult, dependencies=[Depends(require_same_origin)])
def save_finance(payload: FinanceWrite, request: Request, response: Response, user: Annotated[PublicUser, Depends(can_write_finance)]):
    return _save_demo_section('finance', payload, request, response, user)


@app.put('/api/demo/operations', response_model=SnapshotResult, dependencies=[Depends(require_same_origin)])
def save_operations(payload: OperationsWrite, request: Request, response: Response, user: Annotated[PublicUser, Depends(can_write_operations)]):
    return _save_demo_section('operations', payload, request, response, user)
