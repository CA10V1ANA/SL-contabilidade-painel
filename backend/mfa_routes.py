from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from psycopg import Connection
from psycopg.rows import dict_row

from . import mfa
from .auth import (
    MfaCode,
    MfaEnrolled,
    MfaEnrollment,
    PublicUser,
    _get_session_user,
    _issue_session,
    _no_store,
    _public,
    _rate_limit,
    _revoke_sessions,
    _security_log,
    _session_changed,
    _session_hash,
    _write_cookie,
    require_same_origin,
)
from .database import connect

router = APIRouter(prefix='/api/auth/mfa', dependencies=[Depends(require_same_origin)])
PendingUser = Annotated[PublicUser, Depends(_get_session_user)]


def _lock_pending(connection: Connection, request: Request, user: PublicUser, *, enroll: bool) -> tuple[dict, dict]:
    connection.execute("SET LOCAL lock_timeout = '5s'")
    with connection.cursor(row_factory=dict_row) as cursor:
        account = cursor.execute(
            """
            SELECT id, name, email, role, active, must_change_password
            FROM sl_user_account WHERE id = %s AND role = 'admin' AND active FOR UPDATE
            """,
            (user.id,),
        ).fetchone()
        session = cursor.execute(
            """
            SELECT token_hash, mfa_pending_secret FROM sl_user_session_v2
            WHERE token_hash = %s AND user_id = %s AND mfa_state = 'challenge'
              AND expires_at > clock_timestamp() FOR UPDATE
            """,
            (_session_hash(request), user.id),
        ).fetchone()
        if not account or not session:
            raise HTTPException(status_code=401, detail=_session_changed)
        # Read after locking the account so concurrent verifications see the committed counter.
        credentials = cursor.execute(
            'SELECT sealed_secret, last_counter FROM sl_admin_mfa WHERE user_id = %s', (user.id,),
        ).fetchone()
    if enroll and account['must_change_password']:
        raise HTTPException(status_code=403, detail='Altere sua senha temporária antes de configurar a verificação.')
    if enroll == bool(credentials):
        raise HTTPException(status_code=409, detail='A etapa de verificação mudou. Entre novamente.')
    account['mfa_enrolled'] = bool(credentials)
    if credentials:
        account.update(credentials)
    return account, session


def _check_second_factor(user: PublicUser, request: Request, *, enroll: bool = False):
    expected = 'enrollment_required' if enroll else 'verification_required'
    if user.role != 'admin' or user.mfaStatus != expected:
        raise HTTPException(status_code=403, detail='Esta etapa de verificação não está disponível.')
    _rate_limit(request, str(user.id), 'mfa', limits=(45, 12, 8))
    return mfa.configured_cipher()


def _reject_code(user: PublicUser):
    _security_log.info('security_event=mfa_code_denied account_id=%s', user.id)
    raise HTTPException(status_code=422, detail='Código inválido, expirado ou já utilizado.')


@router.post('/enrollment', response_model=MfaEnrollment)
def start_enrollment(request: Request, response: Response, user: PendingUser) -> MfaEnrollment:
    if user.role != 'admin' or user.mfaStatus != 'enrollment_required':
        raise HTTPException(status_code=403, detail='Esta etapa de verificação não está disponível.')
    _rate_limit(request, str(user.id), 'mfa-enrollment', limits=(45, 18, 12))
    cipher = mfa.configured_cipher()
    with connect() as connection:
        account, session = _lock_pending(connection, request, user, enroll=True)
        if session['mfa_pending_secret']:
            secret = mfa.open_secret(cipher, user.id, session['mfa_pending_secret'])
        else:
            secret = mfa.new_secret()
            connection.execute(
                'UPDATE sl_user_session_v2 SET mfa_pending_secret = %s WHERE token_hash = %s',
                (mfa.seal_secret(cipher, user.id, secret), session['token_hash']),
            )
    _no_store(response)
    return MfaEnrollment(secret=secret, uri=mfa.provisioning_uri(secret, account['email']))


@router.post('/enrollment/confirm', response_model=MfaEnrolled)
def confirm_enrollment(payload: MfaCode, request: Request, response: Response, user: PendingUser) -> MfaEnrolled:
    cipher = _check_second_factor(user, request, enroll=True)
    with connect() as connection:
        account, session = _lock_pending(connection, request, user, enroll=True)
        sealed_secret = session['mfa_pending_secret']
        if not sealed_secret:
            raise HTTPException(status_code=409, detail='Inicie a configuração do autenticador antes de confirmar.')
        secret = mfa.open_secret(cipher, user.id, sealed_secret)
        counter = mfa.match_totp(secret, payload.code)
        if counter is None:
            _reject_code(user)
        codes = mfa.recovery_codes()
        connection.execute(
            'INSERT INTO sl_admin_mfa (user_id, sealed_secret, last_counter) VALUES (%s, %s, %s)',
            (user.id, sealed_secret, counter),
        )
        with connection.cursor() as cursor:
            cursor.executemany(
                'INSERT INTO sl_admin_mfa_recovery (user_id, code_hash) VALUES (%s, %s)',
                [(user.id, mfa.recovery_digest(code)) for code in codes],
            )
        _revoke_sessions(connection, user.id)
        token = _issue_session(connection, user.id, mfa_state='verified')
        account['mfa_enrolled'] = True
    _no_store(response)
    _write_cookie(request, response, token, mfa_state='verified')
    _security_log.warning('security_event=admin_mfa_enrolled account_id=%s', user.id)
    return MfaEnrolled(user=_public(account, mfa_state='verified'), recoveryCodes=codes)


@router.post('/verify', response_model=PublicUser)
def verify_mfa(payload: MfaCode, request: Request, response: Response, user: PendingUser) -> PublicUser:
    cipher = _check_second_factor(user, request)
    code_hash = mfa.recovery_digest(payload.code)
    with connect() as connection:
        account, session = _lock_pending(connection, request, user, enroll=False)
        if code_hash is not None:
            consumed = connection.execute(
                'DELETE FROM sl_admin_mfa_recovery WHERE user_id = %s AND code_hash = %s RETURNING 1',
                (user.id, code_hash),
            ).fetchone()
            if not consumed:
                _reject_code(user)
        else:
            secret = mfa.open_secret(cipher, user.id, account['sealed_secret'])
            counter = mfa.match_totp(secret, payload.code, last_counter=account['last_counter'])
            if counter is None:
                _reject_code(user)
            connection.execute('UPDATE sl_admin_mfa SET last_counter = %s WHERE user_id = %s', (counter, user.id))
        connection.execute('DELETE FROM sl_user_session_v2 WHERE token_hash = %s', (session['token_hash'],))
        token = _issue_session(connection, user.id, mfa_state='verified')
    _no_store(response)
    _write_cookie(request, response, token, mfa_state='verified')
    if code_hash is not None:
        _security_log.warning('security_event=mfa_recovery_code_used account_id=%s', user.id)
    else:
        _security_log.info('security_event=login_succeeded_mfa account_id=%s', user.id)
    return _public(account, mfa_state='verified')
