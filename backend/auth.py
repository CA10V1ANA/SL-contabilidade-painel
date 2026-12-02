import hashlib
import ipaddress
import math
import re
import secrets
from functools import cache
from os import getenv
from pathlib import Path
from threading import BoundedSemaphore
from typing import Annotated, Literal
from unicodedata import category
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from psycopg import Connection
from psycopg.errors import UniqueViolation
from psycopg.rows import dict_row
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator

from .database import connect

Role = Literal['admin', 'finance', 'operations', 'reader']
router = APIRouter()
_schema = Path(__file__).with_name('auth_schema.sql')
_account_lock = 861308405
_account_limit = 3
_session_seconds = 8 * 60 * 60
_rate_window_seconds = 15 * 60
_password_slots = BoundedSemaphore(2)
_dummy_hash = 'scrypt$1$' + ('a7' * 16) + '$' + ('00' * 32)
_token_pattern = re.compile(r'[A-Za-z0-9_-]{43}')
_email_local = re.compile(r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]+", re.ASCII)
_domain_label = re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', re.ASCII)
_public_columns = 'id, name, email, role, active, must_change_password'
_invalid_credentials = 'E-mail ou senha incorretos.'
Name = Annotated[str, Field(min_length=2, max_length=100)]
SubmittedPassword = Annotated[str, Field(min_length=1, max_length=128)]


def validate_new_password(value: str) -> str:
    if not 12 <= len(value) <= 128:
        raise ValueError('A senha precisa ter entre 12 e 128 caracteres.')
    categories = {category(character) for character in value}
    if not {'Lu', 'Ll', 'Nd'} <= categories or not any(kind[0] in 'PS' for kind in categories):
        raise ValueError('Inclua letra maiúscula, letra minúscula, número e símbolo na senha.')
    return value


def normalize_email(value: str) -> str:
    value = value.strip().lower()
    local, separator, domain = value.rpartition('@')
    labels = domain.split('.')
    if (
        len(value) > 254 or not separator or len(local) > 64 or not _email_local.fullmatch(local)
        or local.startswith('.') or local.endswith('.') or '..' in local
        or len(labels) < 2 or not all(_domain_label.fullmatch(label) for label in labels)
    ):
        raise ValueError('Informe um endereço de e-mail válido.')
    return value


NewPassword = Annotated[str, AfterValidator(validate_new_password)]
AccountEmail = Annotated[str, AfterValidator(normalize_email)]


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid')

    @field_validator('*')
    @classmethod
    def accept_valid_text(cls, value):
        if isinstance(value, str):
            try:
                value.encode('utf-8')
            except UnicodeError:
                raise ValueError('Use caracteres de texto válidos.') from None
            if '\0' in value or not value.strip():
                raise ValueError('Preencha o campo com texto válido.')
        return value


class Login(Input):
    email: str = Field(min_length=1, max_length=254)
    password: SubmittedPassword = Field(repr=False)


class Identity(Input):
    name: Name
    email: AccountEmail
    password: NewPassword = Field(repr=False)

    @field_validator('name', mode='before')
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value


class AdminPasswordReset(Input):
    email: AccountEmail
    password: NewPassword = Field(repr=False)


class NewUser(Identity):
    role: Role


class UserUpdate(Input):
    name: Name | None = None
    role: Role | None = None
    active: bool | None = None
    password: NewPassword | None = Field(default=None, repr=False)

    @field_validator('name', mode='before')
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value


class PasswordChange(Input):
    currentPassword: SubmittedPassword = Field(repr=False)
    newPassword: NewPassword = Field(repr=False)


class EmailChange(Input):
    currentPassword: SubmittedPassword = Field(repr=False)
    email: AccountEmail


class PublicUser(BaseModel):
    id: UUID
    name: str
    email: str
    role: Role
    active: bool
    mustChangePassword: bool


class InitialSetupClosed(Exception):
    pass


@cache
def initialize_auth():
    with connect() as connection:
        connection.execute('SELECT pg_advisory_xact_lock(%s)', (_account_lock,))
        connection.execute(_schema.read_text(encoding='utf-8'))


def _derive_password(password: str, salt: bytes) -> bytes:
    with _password_slots:
        return hashlib.scrypt(
            password.encode('utf-8'), salt=salt, n=2**17, r=8, p=1, dklen=32, maxmem=256 * 1024**2,
        )


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = _derive_password(password, salt)
    return f'scrypt$1${salt.hex()}${digest.hex()}'


def verify_password(password: str, encoded: str) -> bool:
    algorithm, version, salt, digest = encoded.split('$')
    if algorithm != 'scrypt' or version != '1':
        raise RuntimeError('Formato de senha não suportado.')
    return secrets.compare_digest(_derive_password(password, bytes.fromhex(salt)), bytes.fromhex(digest))


def _loopback_host(hostname: str | None) -> bool:
    if hostname == 'localhost':
        return True
    try:
        return ipaddress.ip_address(hostname or '').is_loopback
    except ValueError:
        return False


def _secure_cookie(request: Request) -> bool:
    return getenv('SL_SECURE_COOKIES') == '1' or request.url.scheme == 'https' or not _loopback_host(request.url.hostname)


def _cookie_name(request: Request) -> str:
    return '__Host-sl_session' if _secure_cookie(request) else 'sl_session'


def _session_hash(request: Request) -> bytes | None:
    token = request.cookies.get(_cookie_name(request))
    if token and _token_pattern.fullmatch(token):
        return hashlib.sha256(token.encode('ascii')).digest()
    return None


def _write_cookie(request: Request, response: Response, token: str):
    response.set_cookie(
        _cookie_name(request), token, max_age=_session_seconds, path='/',
        secure=_secure_cookie(request), httponly=True, samesite='strict',
    )


def require_same_origin(request: Request):
    origin = request.headers.get('origin')
    fetch_site = request.headers.get('sec-fetch-site')
    trusted_origins = {item.strip().rstrip('/') for item in getenv('SL_TRUSTED_ORIGINS', '').split(',') if item.strip()}
    trusted_origins.add(f'{request.url.scheme}://{request.url.netloc}')
    if (
        request.headers.get('x-sl-request') != '1'
        or fetch_site not in (None, 'same-origin', 'none')
        or (origin is not None and origin not in trusted_origins)
    ):
        raise HTTPException(status_code=403, detail='A origem desta solicitação não é permitida.')


def _no_store(response: Response):
    response.headers['Cache-Control'] = 'no-store'


def _public(row: dict) -> PublicUser:
    return PublicUser(
        id=row['id'], name=row['name'], email=row['email'], role=row['role'],
        active=row['active'], mustChangePassword=row['must_change_password'],
    )


def _issue_session(connection: Connection, user_id: UUID) -> str:
    token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(token.encode('ascii')).digest()
    connection.execute(
        'INSERT INTO sl_user_session (token_hash, user_id, expires_at) '
        'VALUES (%s, %s, now() + make_interval(secs => %s))',
        (token_hash, user_id, _session_seconds),
    )
    connection.execute('DELETE FROM sl_user_session WHERE expires_at <= now()')
    return token


def _get_session_user(request: Request) -> PublicUser:
    token_hash = _session_hash(request)
    if not token_hash:
        raise HTTPException(status_code=401, detail='Entre para continuar.')
    initialize_auth()
    with connect() as connection, connection.cursor(row_factory=dict_row) as cursor:
        row = cursor.execute(
            'SELECT u.* FROM sl_user_session AS s JOIN sl_user_account AS u ON u.id = s.user_id '
            'WHERE s.token_hash = %s AND s.expires_at > now() AND u.active',
            (token_hash,),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=401, detail='Sua sessão expirou. Entre novamente.')
    return _public(row)


def get_current_user(user: Annotated[PublicUser, Depends(_get_session_user)]) -> PublicUser:
    if user.mustChangePassword:
        raise HTTPException(status_code=403, detail='Defina uma nova senha para acessar o painel.')
    return user


def require_admin(user: Annotated[PublicUser, Depends(get_current_user)]) -> PublicUser:
    if user.role != 'admin':
        raise HTTPException(status_code=403, detail='Esta área é exclusiva de administradores.')
    return user


def _hold_live_session(connection: Connection, request: Request, user_id: UUID) -> bool:
    return connection.execute(
        'SELECT 1 FROM sl_user_session WHERE token_hash = %s AND user_id = %s AND expires_at > now() FOR SHARE',
        (_session_hash(request), user_id),
    ).fetchone() is not None


def recheck_user_for_write(connection: Connection, request: Request, user: PublicUser) -> PublicUser:
    with connection.cursor(row_factory=dict_row) as cursor:
        row = cursor.execute(f'SELECT {_public_columns} FROM sl_user_account WHERE id = %s FOR SHARE', (user.id,)).fetchone()
    if (
        not row or not row['active'] or row['must_change_password'] or row['role'] != user.role
        or not _hold_live_session(connection, request, user.id)
    ):
        raise HTTPException(status_code=401, detail='Sua sessão mudou. Entre novamente.')
    return _public(row)


def _rate_limit(request: Request, identity: str, action: str = 'login', *, limits=(60, 30, 10)):
    address = request.client.host if request.client else 'unknown'
    ip_limit, email_limit, pair_limit = limits
    buckets = (
        (f'{action}:ip:{address}', ip_limit),
        (f'{action}:email:{identity}', email_limit),
        (f'{action}:pair:{address}:{identity}', pair_limit),
    )
    delays = []
    with connect() as connection:
        for key, limit in buckets:
            bucket = hashlib.sha256(key.encode('utf-8')).digest()
            attempts, seconds = connection.execute(
                """
                INSERT INTO sl_auth_rate_limit AS existing (bucket, attempts, expires_at)
                VALUES (%s, 1, now() + make_interval(secs => %s))
                ON CONFLICT (bucket) DO UPDATE SET
                    attempts = CASE WHEN existing.expires_at <= now() THEN 1
                                    ELSE LEAST(existing.attempts + 1, 100) END,
                    expires_at = CASE WHEN existing.expires_at <= now() THEN excluded.expires_at ELSE existing.expires_at END
                RETURNING attempts, extract(epoch FROM (expires_at - now()))
                """, (bucket, _rate_window_seconds),
            ).fetchone()
            if attempts > limit:
                delays.append(math.ceil(seconds))
        connection.execute("DELETE FROM sl_auth_rate_limit WHERE expires_at < now() - interval '1 hour'")
    if delays:
        raise HTTPException(status_code=429, detail='Muitas tentativas. Aguarde antes de tentar novamente.',
                            headers={'Retry-After': str(max(delays))})


def _account_creation_locked(connection: Connection):
    connection.execute('SELECT pg_advisory_xact_lock(%s)', (_account_lock,))


def _create_user(connection: Connection, identity: Identity, role: Role, encoded: str, temporary: bool) -> dict | None:
    with connection.cursor(row_factory=dict_row) as cursor:
        return cursor.execute(
            f'INSERT INTO sl_user_account (id, name, email, password_hash, role, must_change_password) '
            f'VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (email) DO NOTHING RETURNING {_public_columns}',
            (uuid4(), identity.name, identity.email, encoded, role, temporary),
        ).fetchone()


def create_first_admin(identity: Identity, *, with_session: bool = False) -> tuple[PublicUser, str | None]:
    initialize_auth()
    encoded = hash_password(identity.password)
    with connect() as connection:
        _account_creation_locked(connection)
        exists, = connection.execute('SELECT EXISTS (SELECT 1 FROM sl_user_account)').fetchone()
        if exists:
            raise InitialSetupClosed
        created = _create_user(connection, identity, 'admin', encoded, temporary=False)
        user = _public(created)
        token = _issue_session(connection, user.id) if with_session else None
    return user, token


def reset_admin_password(payload: AdminPasswordReset) -> bool:
    initialize_auth()
    encoded = hash_password(payload.password)
    with connect() as connection:
        account = connection.execute(
            "UPDATE sl_user_account SET password_hash = %s, must_change_password = false "
            "WHERE email = %s AND role = 'admin' AND active RETURNING id",
            (encoded, payload.email),
        ).fetchone()
        if account is None:
            return False
        connection.execute('DELETE FROM sl_user_session WHERE user_id = %s', (account[0],))
    return True


def _local_setup_enabled(request: Request) -> bool:
    if getenv('SL_ALLOW_LOCAL_SETUP') != '1' or not request.client:
        return False
    if any(name == 'forwarded' or name.startswith('x-forwarded-') for name in request.headers):
        return False
    try:
        return (
            ipaddress.ip_address(request.client.host).is_loopback
            and _loopback_host(request.url.hostname)
            and request.headers.get('sec-fetch-site') in (None, 'same-origin', 'none')
        )
    except ValueError:
        return False


@router.get('/api/auth/setup')
def setup_status(request: Request, response: Response) -> dict[str, bool]:
    _no_store(response)
    if not _local_setup_enabled(request):
        return {'available': False}
    initialize_auth()
    with connect() as connection:
        empty, = connection.execute('SELECT NOT EXISTS (SELECT 1 FROM sl_user_account)').fetchone()
    return {'available': empty}


@router.post('/api/auth/setup', response_model=PublicUser, status_code=201, dependencies=[Depends(require_same_origin)])
def setup(identity: Identity, request: Request, response: Response) -> PublicUser:
    origin = request.headers.get('origin')
    if not _local_setup_enabled(request) or origin != f'{request.url.scheme}://{request.url.netloc}':
        raise HTTPException(status_code=403, detail='A configuração inicial por navegador está desativada.')
    try:
        user, token = create_first_admin(identity, with_session=True)
    except InitialSetupClosed:
        raise HTTPException(status_code=409, detail='A conta inicial já foi configurada.') from None
    _no_store(response)
    _write_cookie(request, response, token)
    return user


@router.post('/api/auth/login', response_model=PublicUser, dependencies=[Depends(require_same_origin)])
def login(payload: Login, request: Request, response: Response) -> PublicUser:
    email = payload.email.strip().lower()
    initialize_auth()
    _rate_limit(request, email)
    with connect() as connection, connection.cursor(row_factory=dict_row) as cursor:
        row = cursor.execute('SELECT * FROM sl_user_account WHERE email = %s', (email,)).fetchone()
    is_valid = verify_password(payload.password, row['password_hash'] if row and row['active'] else _dummy_hash)
    if not is_valid or not row or not row['active']:
        raise HTTPException(status_code=401, detail=_invalid_credentials)

    with connect() as connection, connection.cursor(row_factory=dict_row) as cursor:
        current = cursor.execute('SELECT * FROM sl_user_account WHERE id = %s FOR UPDATE', (row['id'],)).fetchone()
        if not current or not current['active'] or current['password_hash'] != row['password_hash']:
            raise HTTPException(status_code=401, detail=_invalid_credentials)
        last_session = _session_hash(request)
        if last_session:
            connection.execute('DELETE FROM sl_user_session WHERE token_hash = %s', (last_session,))
        token = _issue_session(connection, current['id'])
    _no_store(response)
    _write_cookie(request, response, token)
    return _public(current)


@router.get('/api/auth/me', response_model=PublicUser)
def me(response: Response, user: Annotated[PublicUser, Depends(_get_session_user)]) -> PublicUser:
    _no_store(response)
    return user


@router.post('/api/auth/logout', status_code=204, dependencies=[Depends(require_same_origin)])
def logout(request: Request, response: Response):
    _no_store(response)
    token_hash = _session_hash(request)
    if token_hash:
        initialize_auth()
        with connect() as connection:
            connection.execute('DELETE FROM sl_user_session WHERE token_hash = %s', (token_hash,))
    response.delete_cookie(_cookie_name(request), path='/', secure=_secure_cookie(request), httponly=True, samesite='strict')


def _verified_password_hash(request: Request, user: PublicUser, password: str) -> str:
    _rate_limit(request, user.email, 'password')
    with connect() as connection, connection.cursor(row_factory=dict_row) as cursor:
        current = cursor.execute(
            """
            SELECT u.password_hash FROM sl_user_account AS u JOIN sl_user_session AS s ON s.user_id = u.id
            WHERE u.id = %s AND s.token_hash = %s AND s.expires_at > now() AND u.active
            """, (user.id, _session_hash(request)),
        ).fetchone()
    if not current or not verify_password(password, current['password_hash']):
        raise HTTPException(status_code=422, detail='A senha atual está incorreta.')
    return current['password_hash']


def _rotate_session(connection: Connection, request: Request, user_id: UUID) -> str:
    if not _hold_live_session(connection, request, user_id):
        raise HTTPException(status_code=401, detail='Sua sessão mudou. Entre novamente.')
    connection.execute('DELETE FROM sl_user_session WHERE user_id = %s', (user_id,))
    return _issue_session(connection, user_id)


@router.post('/api/auth/password', response_model=PublicUser, dependencies=[Depends(require_same_origin)])
def change_password(
    payload: PasswordChange, request: Request, response: Response,
    user: Annotated[PublicUser, Depends(_get_session_user)],
) -> PublicUser:
    if payload.newPassword == payload.currentPassword:
        raise HTTPException(status_code=422, detail='Escolha uma senha diferente da atual.')
    previous_hash = _verified_password_hash(request, user, payload.currentPassword)
    encoded = hash_password(payload.newPassword)
    with connect() as connection, connection.cursor(row_factory=dict_row) as cursor:
        row = cursor.execute(
            f'UPDATE sl_user_account SET password_hash = %s, must_change_password = false '
            f'WHERE id = %s AND active AND password_hash = %s RETURNING {_public_columns}',
            (encoded, user.id, previous_hash),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=401, detail='Sua sessão mudou. Entre novamente.')
        token = _rotate_session(connection, request, user.id)
    _no_store(response)
    _write_cookie(request, response, token)
    return _public(row)


@router.patch('/api/auth/email', response_model=PublicUser, dependencies=[Depends(require_same_origin)])
def change_email(
    payload: EmailChange, request: Request, response: Response,
    user: Annotated[PublicUser, Depends(get_current_user)],
) -> PublicUser:
    if payload.email == user.email:
        raise HTTPException(status_code=422, detail='Informe um e-mail diferente do atual.')
    previous_hash = _verified_password_hash(request, user, payload.currentPassword)
    # Trocar o salt invalida links de recuperação emitidos para o e-mail anterior.
    encoded = hash_password(payload.currentPassword)
    try:
        with connect() as connection, connection.cursor(row_factory=dict_row) as cursor:
            row = cursor.execute(
                f'UPDATE sl_user_account SET email = %s, password_hash = %s '
                f'WHERE id = %s AND active AND NOT must_change_password AND password_hash = %s RETURNING {_public_columns}',
                (payload.email, encoded, user.id, previous_hash),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=401, detail='Sua sessão mudou. Entre novamente.')
            token = _rotate_session(connection, request, user.id)
    except UniqueViolation:
        raise HTTPException(status_code=409, detail='Já existe uma conta com este e-mail.') from None
    _no_store(response)
    _write_cookie(request, response, token)
    return _public(row)


def _admin_write_lock(connection: Connection, admin: PublicUser, request: Request):
    _account_creation_locked(connection)
    active_admin = connection.execute(
        """
        SELECT 1 FROM sl_user_account
        WHERE id = %s AND role = 'admin' AND active AND NOT must_change_password
        FOR UPDATE
        """, (admin.id,),
    ).fetchone()
    if not active_admin or not _hold_live_session(connection, request, admin.id):
        raise HTTPException(status_code=403, detail='Esta conta não pode mais gerenciar usuários.')


@router.get('/api/users', response_model=list[PublicUser])
def list_users(response: Response, _admin: Annotated[PublicUser, Depends(require_admin)]) -> list[PublicUser]:
    _no_store(response)
    with connect() as connection, connection.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(f'SELECT {_public_columns} FROM sl_user_account ORDER BY lower(name), email').fetchall()
    return [_public(row) for row in rows]


@router.post('/api/users', response_model=PublicUser, status_code=201, dependencies=[Depends(require_same_origin)])
def add_user(payload: NewUser, request: Request, response: Response, admin: Annotated[PublicUser, Depends(require_admin)]) -> PublicUser:
    encoded = hash_password(payload.password)
    with connect() as connection:
        _admin_write_lock(connection, admin, request)
        account_count, = connection.execute('SELECT count(*) FROM sl_user_account').fetchone()
        if account_count >= _account_limit:
            raise HTTPException(status_code=409, detail=f'O painel permite até {_account_limit} contas de acesso.')
        row = _create_user(connection, payload, payload.role, encoded, temporary=True)
    if not row:
        raise HTTPException(status_code=409, detail='Já existe uma conta com este e-mail.')
    _no_store(response)
    return _public(row)


@router.patch('/api/users/{user_id}', response_model=PublicUser, dependencies=[Depends(require_same_origin)])
def update_user(
    user_id: UUID, payload: UserUpdate, request: Request, response: Response,
    admin: Annotated[PublicUser, Depends(require_admin)],
) -> PublicUser:
    if user_id == admin.id and (payload.active is False or payload.role not in (None, 'admin') or payload.password is not None):
        raise HTTPException(status_code=409, detail='Sua conta precisa permanecer ativa como administrador. Altere sua senha no perfil.')
    encoded = hash_password(payload.password) if payload.password is not None else None
    with connect() as connection, connection.cursor(row_factory=dict_row) as cursor:
        _admin_write_lock(connection, admin, request)
        previous = cursor.execute(f'SELECT {_public_columns} FROM sl_user_account WHERE id = %s FOR UPDATE', (user_id,)).fetchone()
        if not previous:
            raise HTTPException(status_code=404, detail='Conta não encontrada.')
        role = previous['role'] if payload.role is None else payload.role
        active = previous['active'] if payload.active is None else payload.active
        name = previous['name'] if payload.name is None else payload.name
        if previous['role'] == 'admin' and previous['active'] and (role != 'admin' or not active):
            another_admin, = connection.execute(
                "SELECT EXISTS (SELECT 1 FROM sl_user_account WHERE active AND role = 'admin' AND id <> %s)",
                (user_id,),
            ).fetchone()
            if not another_admin:
                raise HTTPException(status_code=409, detail='Mantenha ao menos um administrador ativo.')
        row = cursor.execute(
            f'UPDATE sl_user_account SET name = %s, role = %s, active = %s, '
            f'password_hash = COALESCE(%s, password_hash), must_change_password = %s '
            f'WHERE id = %s RETURNING {_public_columns}',
            (name, role, active, encoded, encoded is not None or previous['must_change_password'], user_id),
        ).fetchone()
        if encoded is not None or role != previous['role'] or active != previous['active']:
            connection.execute('DELETE FROM sl_user_session WHERE user_id = %s', (user_id,))
    _no_store(response)
    return _public(row)


@router.delete('/api/users/{user_id}', status_code=204, dependencies=[Depends(require_same_origin)])
def delete_user(
    user_id: UUID, request: Request, response: Response,
    admin: Annotated[PublicUser, Depends(require_admin)],
) -> None:
    if user_id == admin.id:
        raise HTTPException(status_code=409, detail='Você não pode excluir a própria conta.')
    with connect() as connection:
        _admin_write_lock(connection, admin, request)
        deleted = connection.execute('DELETE FROM sl_user_account WHERE id = %s RETURNING id', (user_id,)).fetchone()
        if not deleted:
            raise HTTPException(status_code=404, detail='Conta não encontrada.')
    _no_store(response)
