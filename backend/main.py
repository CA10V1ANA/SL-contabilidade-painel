import logging
from os import getenv
from typing import Annotated, Any

import psycopg
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from . import database, managed_finance, movement_attachments, recurrences
from .auth import PublicUser, get_current_user, initialize_auth, recheck_user_for_access, require_same_origin, router as auth_router
from .documents import router as documents_router
from .http_security import ApiSecurityMiddleware
from .models import FinanceWrite, MAX_INTEGER, OperationsWrite, RecordId

api_docs = getenv('SL_ENABLE_API_DOCS') == '1' and getenv('VERCEL') != '1' and getenv('SL_SECURE_COOKIES') != '1'
app = FastAPI(
    title='SL Contabilidade · Painel',
    openapi_url='/openapi.json' if api_docs else None,
    docs_url='/docs' if api_docs else None,
    redoc_url='/redoc' if api_docs else None,
)
app.add_middleware(ApiSecurityMiddleware)
app.include_router(auth_router)
app.include_router(documents_router)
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


def can_read_finance(user: Actor) -> PublicUser:
    if user.role == 'operations':
        raise HTTPException(status_code=403, detail='Seu perfil não pode consultar dados financeiros.')
    return user


def scoped_snapshot(snapshot: dict, user: PublicUser):
    if user.role == 'operations':
        return {'revision': snapshot['revision'], 'state': {'operations': snapshot['state']['operations']}}
    if user.role in {'finance', 'reader'}:
        state = snapshot['state']
        operations = state['operations']
        clients = [
            {key: value for key, value in client.items() if key not in {'legalRepresentativeCpf', 'legalRepresentativeName'}}
            for client in operations['clients']
        ]
        return {**snapshot, 'state': {**state, 'operations': {**operations, 'clients': clients}}}
    return snapshot


@app.exception_handler(RequestValidationError)
async def invalid_request(_request: Request, error: RequestValidationError):
    first = error.errors()[0]
    message = first['msg'].removeprefix('Value error, ') if first['type'] == 'value_error' else 'Revise os campos da solicitação.'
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
    logger.error('DATABASE_URL ausente no ambiente do painel.')
    return JSONResponse(status_code=503, content={'detail': 'A conexão com o banco do painel ainda não foi configurada.'})


@app.exception_handler(Exception)
async def internal_error(_request: Request, error: Exception):
    logger.error('Erro interno do painel (%s).', type(error).__name__)
    return JSONResponse(
        status_code=500, content={'detail': 'Não foi possível concluir a solicitação.'},
        headers={'Cache-Control': 'no-store'},
    )


@app.get('/api/health')
def health():
    if getenv('VERCEL') == '1' or getenv('SL_SECURE_COOKIES') == '1':
        initialize_auth()
    database.health()
    return {'status': 'ok', 'database': 'postgresql'}


@app.get('/api/demo', response_model=SnapshotResult)
def read_demo(request: Request, response: Response, user: Actor):
    response.headers['Cache-Control'] = 'no-store'
    snapshot = database.read_snapshot(authorize=lambda connection: recheck_user_for_access(connection, request, user))
    return scoped_snapshot(snapshot, user)


def _save_demo_section(section, payload, request, response, user):
    response.headers['Cache-Control'] = 'no-store'
    data = payload.data.model_dump(mode='json', exclude_unset=True)
    snapshot = database.save_section(payload.revision, section, data, authorize=_write_actor(request, user))
    return scoped_snapshot(snapshot, user)


def _write_actor(request: Request, user: PublicUser):
    def authorize(connection):
        current = recheck_user_for_access(connection, request, user)
        return str(current.id), current.name

    return authorize


@app.put('/api/demo/finance', response_model=SnapshotResult, dependencies=[Depends(require_same_origin)])
def save_finance(payload: FinanceWrite, request: Request, response: Response, user: Annotated[PublicUser, Depends(can_write_finance)]):
    return _save_demo_section('finance', payload, request, response, user)


@app.delete('/api/demo/titles/{title_id}', response_model=SnapshotResult, dependencies=[Depends(require_same_origin)])
def delete_demo_title(
    title_id: RecordId,
    revision: Annotated[int, Query(ge=0, le=MAX_INTEGER - 1)],
    request: Request,
    response: Response,
    user: Annotated[PublicUser, Depends(can_write_finance)],
):
    response.headers['Cache-Control'] = 'no-store'
    snapshot = database.delete_title(title_id, revision, authorize=_write_actor(request, user))
    if snapshot is None:
        raise HTTPException(status_code=404, detail='O lançamento não foi encontrado.')
    return scoped_snapshot(snapshot, user)


@app.get('/api/managed-finance/{company_id}')
def read_managed_finance(company_id: RecordId, request: Request, user: Annotated[PublicUser, Depends(can_read_finance)]):
    result = managed_finance.read(
        company_id, authorize=lambda connection: recheck_user_for_access(connection, request, user),
    )
    if result is None:
        raise HTTPException(status_code=404, detail='A empresa não foi encontrada.')
    return result


@app.put('/api/managed-finance/{company_id}', dependencies=[Depends(require_same_origin)])
def write_managed_finance(company_id: RecordId, payload: FinanceWrite, request: Request,
                          user: Annotated[PublicUser, Depends(can_write_finance)]):
    data = payload.data.model_dump(mode='json', exclude_unset=True)
    result = managed_finance.write(company_id, payload.revision, data, authorize=_write_actor(request, user))
    if result is None:
        raise HTTPException(status_code=404, detail='A empresa não foi encontrada.')
    return result


@app.delete('/api/managed-finance/{company_id}/titles/{title_id}', dependencies=[Depends(require_same_origin)])
def delete_managed_title(
    company_id: RecordId,
    title_id: RecordId,
    revision: Annotated[int, Query(ge=0, le=MAX_INTEGER - 1)],
    request: Request,
    user: Annotated[PublicUser, Depends(can_write_finance)],
):
    result = managed_finance.delete_title(company_id, title_id, revision, authorize=_write_actor(request, user))
    if result is None:
        raise HTTPException(status_code=404, detail='O lançamento ou a empresa não foi encontrado.')
    return result


@app.put('/api/demo/operations', response_model=SnapshotResult, dependencies=[Depends(require_same_origin)])
def save_operations(payload: OperationsWrite, request: Request, response: Response, user: Annotated[PublicUser, Depends(can_write_operations)]):
    return _save_demo_section('operations', payload, request, response, user)


@app.get('/api/demo/recurrences')
def read_recurrences(request: Request, user: Annotated[PublicUser, Depends(can_read_finance)]):
    return recurrences.read(authorize=lambda connection: recheck_user_for_access(connection, request, user))


@app.get('/api/demo/recurrences/preview')
def preview_recurrences(competence: recurrences.Month, request: Request, user: Annotated[PublicUser, Depends(can_read_finance)]):
    return recurrences.read(competence=competence, authorize=lambda connection: recheck_user_for_access(connection, request, user))


@app.put('/api/demo/recurrences/{payer_id}', dependencies=[Depends(require_same_origin)])
def save_recurrence(payer_id: RecordId, payload: recurrences.RecurrenceWrite, request: Request,
                    user: Annotated[PublicUser, Depends(can_write_finance)]):
    return recurrences.save(payer_id, payload, authorize=_write_actor(request, user))


@app.post('/api/demo/recurrences/generate', response_model=SnapshotResult, dependencies=[Depends(require_same_origin)])
def generate_recurrences(payload: recurrences.RecurrenceBatch, request: Request,
                         user: Annotated[PublicUser, Depends(can_write_finance)]):
    return scoped_snapshot(recurrences.generate(payload, authorize=_write_actor(request, user)), user)


@app.get('/api/demo/titles/{title_id}/attachments')
def title_attachments(title_id: RecordId, request: Request, user: Annotated[PublicUser, Depends(can_read_finance)]):
    items = movement_attachments.list_for_title(
        title_id, authorize=lambda connection: recheck_user_for_access(connection, request, user),
    )
    if items is None:
        raise HTTPException(status_code=404, detail='O lançamento não foi encontrado.')
    return items


@app.put('/api/demo/movements/{movement_id}/attachment', dependencies=[Depends(require_same_origin)])
def save_movement_attachment(movement_id: RecordId, payload: movement_attachments.AttachmentUpload, request: Request,
                             user: Annotated[PublicUser, Depends(can_write_finance)]):
    item = movement_attachments.put(movement_id, payload, authorize=_write_actor(request, user))
    if item is None:
        raise HTTPException(status_code=404, detail='A baixa não foi encontrada.')
    return item


@app.get('/api/demo/movements/{movement_id}/attachment')
def download_movement_attachment(movement_id: RecordId, request: Request,
                                 user: Annotated[PublicUser, Depends(can_read_finance)]):
    attachment = movement_attachments.read(
        movement_id, authorize=lambda connection: recheck_user_for_access(connection, request, user),
    )
    if attachment is None:
        raise HTTPException(status_code=404, detail='O comprovante não foi encontrado.')
    name, media_type, data = attachment
    return Response(data, media_type=media_type, headers={
        'Content-Disposition': movement_attachments.content_disposition(name, media_type),
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
    })
