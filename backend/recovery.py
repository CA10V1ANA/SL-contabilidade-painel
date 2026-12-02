import hashlib
import logging
import secrets
import smtplib
import ssl
from dataclasses import dataclass, field
from email.errors import HeaderParseError
from email.headerregistry import Address
from email.message import EmailMessage
from functools import cache
from os import getenv
from pathlib import Path
from urllib.parse import urlencode, urlsplit

import psycopg
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from pydantic import Field

from .auth import (
    AccountEmail,
    Input,
    NewPassword,
    _cookie_name,
    _loopback_host,
    _no_store,
    _rate_limit,
    _secure_cookie,
    hash_password,
    initialize_auth,
    require_same_origin,
)
from .database import connect

router = APIRouter(prefix='/api/auth')
logger = logging.getLogger(__name__)
_schema = Path(__file__).with_name('recovery_schema.sql')
_invalid_link = 'O link é inválido ou expirou. Solicite um novo.'


class RecoveryRequest(Input):
    email: AccountEmail


class PasswordReset(Input):
    token: str = Field(pattern=r'^[A-Za-z0-9_-]{43}$', repr=False)
    newPassword: NewPassword = Field(repr=False)


@dataclass(frozen=True)
class MailSettings:
    public_url: str
    host: str
    port: int
    use_ssl: bool
    sender: Address
    username: str
    password: str = field(repr=False)


def _mail_settings() -> MailSettings | None:
    public_url = getenv('SL_PUBLIC_URL', '').strip()
    host = getenv('SL_SMTP_HOST', '').strip()
    sender = getenv('SL_SMTP_FROM', '').strip()
    username = getenv('SL_SMTP_USER', '').strip()
    password = getenv('SL_SMTP_PASSWORD', '')
    security = getenv('SL_SMTP_SECURITY', 'starttls').strip().lower()
    if not all((public_url, host, sender, username, password)) or security not in {'starttls', 'ssl'}:
        return None
    if '?' in public_url or '#' in public_url or any(character.isspace() for character in public_url + host):
        return None
    try:
        url = urlsplit(public_url)
        if (
            not url.hostname or url.username is not None
            or (url.scheme != 'https' and not (url.scheme == 'http' and _loopback_host(url.hostname)))
            or (url.port is not None and not 1 <= url.port <= 65535)
        ):
            return None
        port = int(getenv('SL_SMTP_PORT', '465' if security == 'ssl' else '587'))
        from_address = Address(addr_spec=sender)
    except (ValueError, HeaderParseError):
        return None
    if not 1 <= port <= 65535 or not from_address.username or not from_address.domain:
        return None
    return MailSettings(public_url, host, port, security == 'ssl', from_address, username, password)


@cache
def _initialize():
    initialize_auth()
    with connect() as connection:
        connection.execute('SELECT pg_advisory_xact_lock(861308406)')
        connection.execute(_schema.read_text(encoding='utf-8'))


def _digest(value: str) -> bytes:
    return hashlib.sha256(value.encode('ascii')).digest()


def _send_reset(settings: MailSettings, address: str, token: str):
    reference = urlencode({'token': token})
    link = f'{settings.public_url}#redefinir-senha?{reference}'
    message = EmailMessage()
    message['From'] = settings.sender
    message['To'] = Address(addr_spec=address)
    message['Subject'] = 'Redefinição de senha · SL Contabilidade'
    message.set_content(
        f'Use este link para redefinir a senha do painel da SL Contabilidade:\n\n{link}\n\n'
        'O link é válido por 30 minutos e pode ser usado uma única vez.\n'
        'Se você não pediu uma nova senha, pode ignorar este e-mail.'
    )
    context = ssl.create_default_context()
    client = (
        smtplib.SMTP_SSL(settings.host, settings.port, timeout=8, context=context)
        if settings.use_ssl
        else smtplib.SMTP(settings.host, settings.port, timeout=8)
    )
    with client:
        if not settings.use_ssl:
            client.starttls(context=context)
        client.login(settings.username, settings.password)
        client.send_message(message)


def _deliver_reset(email: str, settings: MailSettings):
    try:
        token = secrets.token_urlsafe(32)
        with connect() as connection:
            account = connection.execute(
                'SELECT id, password_hash, email FROM sl_user_account WHERE email = %s AND active FOR UPDATE',
                (email,),
            ).fetchone()
            if not account:
                return
            user_id, password_hash, address = account
            connection.execute('DELETE FROM sl_user_password_reset WHERE expires_at <= now()')
            connection.execute(
                """
                INSERT INTO sl_user_password_reset (token_hash, user_id, password_fingerprint, expires_at)
                VALUES (%s, %s, %s, now() + interval '30 minutes')
                """,
                (_digest(token), user_id, _digest(password_hash)),
            )
        _send_reset(settings, address, token)
    except (OSError, ValueError, HeaderParseError, psycopg.Error) as error:
        logger.warning('Falha no envio de recuperação de senha (%s).', type(error).__name__)


@router.get('/recovery')
def recovery_status(response: Response) -> dict[str, bool]:
    _no_store(response)
    return {'emailAvailable': _mail_settings() is not None}


@router.post('/forgot-password', status_code=202, dependencies=[Depends(require_same_origin)])
def forgot_password(
    payload: RecoveryRequest, request: Request, response: Response, background: BackgroundTasks,
) -> dict[str, bool]:
    _no_store(response)
    settings = _mail_settings()
    if settings is None:
        raise HTTPException(status_code=503, detail='A recuperação por e-mail está indisponível. Fale com o administrador do painel.')
    _initialize()
    _rate_limit(request, payload.email, 'forgot-password', limits=(25, 3, 3))
    background.add_task(_deliver_reset, payload.email, settings)
    return {'accepted': True}


@router.post('/reset-password', status_code=204, dependencies=[Depends(require_same_origin)])
def reset_password(payload: PasswordReset, request: Request, response: Response):
    _no_store(response)
    _initialize()
    token_hash = _digest(payload.token)
    _rate_limit(request, token_hash.hex(), 'reset-password', limits=(35, 8, 8))
    with connect() as connection:
        existing = connection.execute(
            """
            SELECT r.user_id, r.password_fingerprint, u.password_hash
            FROM sl_user_password_reset AS r JOIN sl_user_account AS u ON u.id = r.user_id
            WHERE r.token_hash = %s AND r.expires_at > now() AND u.active
            """,
            (token_hash,),
        ).fetchone()
    if not existing or not secrets.compare_digest(existing[1], _digest(existing[2])):
        raise HTTPException(status_code=400, detail=_invalid_link)

    user_id = existing[0]
    encoded = hash_password(payload.newPassword)
    with connect() as connection:
        account = connection.execute(
            'SELECT password_hash FROM sl_user_account WHERE id = %s AND active FOR UPDATE',
            (user_id,),
        ).fetchone()
        claimed = account and connection.execute(
            """
            DELETE FROM sl_user_password_reset
            WHERE token_hash = %s AND user_id = %s AND expires_at > now() AND password_fingerprint = %s
            RETURNING 1
            """,
            (token_hash, user_id, _digest(account[0])),
        ).fetchone()
        if not claimed:
            raise HTTPException(status_code=400, detail=_invalid_link)

        connection.execute(
            'UPDATE sl_user_account SET password_hash = %s, must_change_password = false WHERE id = %s',
            (encoded, user_id),
        )
        connection.execute('DELETE FROM sl_user_session WHERE user_id = %s', (user_id,))
        connection.execute('DELETE FROM sl_user_password_reset WHERE user_id = %s', (user_id,))
    response.delete_cookie(_cookie_name(request), path='/', secure=_secure_cookie(request), httponly=True, samesite='strict')
