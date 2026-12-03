import hashlib
import re
import secrets
import time
from os import getenv
from uuid import UUID

import pyotp
from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException

_totp_format = re.compile(r'[0-9]{6}')
_recovery_format = re.compile(r'[0-9A-F]{20}')
_key_format = re.compile(r'[A-Za-z0-9_-]{43}=')


def configured_cipher() -> Fernet:
    key = getenv('SL_MFA_ENCRYPTION_KEY', '')
    if not _key_format.fullmatch(key):
        raise HTTPException(status_code=503, detail='A verificação em duas etapas está indisponível. Fale com o responsável pelo painel.')
    return Fernet(key)


def new_secret() -> str:
    return pyotp.random_base32()


def provisioning_uri(secret: str, email: str) -> str:
    return pyotp.TOTP(secret).provisioning_uri(name=email, issuer_name='SL Contabilidade')


def seal_secret(cipher: Fernet, account_id: UUID, secret: str) -> bytes:
    return cipher.encrypt(account_id.bytes + secret.encode('ascii'))


def open_secret(cipher: Fernet, account_id: UUID, sealed: bytes) -> str:
    try:
        payload = cipher.decrypt(sealed)
        if not secrets.compare_digest(payload[:16], account_id.bytes):
            raise InvalidToken
        return payload[16:].decode('ascii')
    except (InvalidToken, UnicodeError):
        raise HTTPException(status_code=503, detail='A verificação em duas etapas está indisponível. Fale com o responsável pelo painel.') from None


def match_totp(secret: str, submitted: str, *, last_counter: int = -1) -> int | None:
    code = submitted.strip()
    if not _totp_format.fullmatch(code):
        return None
    totp = pyotp.TOTP(secret)
    current = int(time.time()) // totp.interval
    if 0 <= last_counter and current - 1 <= last_counter <= current + 1:
        if secrets.compare_digest(totp.generate_otp(last_counter), code):
            return None
    for counter in (current, current - 1, current + 1):
        if counter > last_counter and secrets.compare_digest(totp.generate_otp(counter), code):
            return counter
    return None


def recovery_codes() -> list[str]:
    codes = []
    for _ in range(8):
        value = secrets.token_hex(10).upper()
        codes.append('-'.join(value[index:index + 5] for index in range(0, 20, 5)))
    return codes


def recovery_digest(submitted: str) -> bytes | None:
    code = re.sub(r'[-\s]', '', submitted).upper()
    if _recovery_format.fullmatch(code):
        return hashlib.sha256(code.encode('ascii')).digest()
    return None
