from base64 import b64decode
from binascii import Error as Base64Error
from pathlib import PurePosixPath
from typing import Annotated, Literal
from unicodedata import category
from urllib.parse import quote

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints

from . import database
from .models import valid_text

MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_ENCODED_BYTES = 4 * ((MAX_FILE_BYTES + 2) // 3)
UPLOAD_REQUEST_LIMIT = MAX_ENCODED_BYTES + 4096
MediaType = Literal['application/pdf', 'image/png', 'image/jpeg']
FORMATS = {
    'application/pdf': ('.pdf', b'%PDF-'),
    'image/png': ('.png', b'\x89PNG\r\n\x1a\n'),
    'image/jpeg': ('.jpg', b'\xff\xd8\xff'),
}


class AttachmentUpload(BaseModel):
    model_config = ConfigDict(strict=True, extra='forbid')
    fileName: Annotated[str, StringConstraints(min_length=1, max_length=180), AfterValidator(valid_text)]
    mediaType: MediaType
    data: Annotated[str, StringConstraints(min_length=4, max_length=MAX_ENCODED_BYTES)]


def attachment_content(payload: AttachmentUpload) -> tuple[str, bytes]:
    try:
        data = b64decode(payload.data, validate=True)
    except (Base64Error, ValueError):
        raise database.InvalidSnapshot('Não foi possível ler o comprovante. Selecione o arquivo novamente.') from None
    if len(data) > MAX_FILE_BYTES:
        raise database.InvalidSnapshot('O comprovante deve ter até 2 MB.')
    suffix, signature = FORMATS[payload.mediaType]
    if not data.startswith(signature):
        raise database.InvalidSnapshot('O conteúdo do comprovante não corresponde ao formato PDF, PNG ou JPG informado.')

    name = PurePosixPath(payload.fileName.replace('\\', '/')).name
    stem = ''.join(letter for letter in PurePosixPath(name).stem if not category(letter).startswith('C'))
    stem = stem.replace(':', '-').strip(' .')[:180 - len(suffix)].rstrip(' .')
    return (stem or 'comprovante') + suffix, data


def content_disposition(file_name: str, media_type: str) -> str:
    suffix = FORMATS[media_type][0]
    encoded = quote(file_name, safe='')
    return f'attachment; filename="comprovante{suffix}"; filename*=UTF-8\'\'{encoded}'


def _metadata(row):
    movement_id, file_name, media_type, size, uploaded_at = row
    return {
        'movementId': movement_id, 'fileName': file_name, 'mediaType': media_type,
        'size': size, 'uploadedAt': uploaded_at.isoformat(),
    }


def list_for_title(title_id, *, authorize):
    database.initialize()
    with database.connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        authorize(connection)
        if not connection.execute('SELECT 1 FROM sl_demo_title WHERE id = %s', (title_id,)).fetchone():
            return None
        rows = connection.execute('''
            SELECT a.movement_id, a.file_name, a.media_type, octet_length(a.data), a.uploaded_at
            FROM sl_demo_movement_attachment AS a
            JOIN sl_demo_movement AS m ON m.id = a.movement_id
            WHERE m.title_id = %s ORDER BY m.position
        ''', (title_id,)).fetchall()
        return [_metadata(row) for row in rows]


def put(movement_id, payload: AttachmentUpload, *, authorize):
    name, data = attachment_content(payload)
    database.initialize()
    with database.connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        user_id, _ = authorize(connection)
        # An estorno uses the same revision row exclusively; never attach to an inactive settlement.
        connection.execute('SELECT revision FROM sl_demo_revision WHERE singleton FOR SHARE').fetchone()
        movement = connection.execute('''
            SELECT kind, EXISTS(SELECT 1 FROM sl_demo_movement WHERE original_id = %s)
            FROM sl_demo_movement WHERE id = %s
        ''', (movement_id, movement_id)).fetchone()
        if not movement:
            return None
        if movement != ('settlement', False):
            raise database.InvalidSnapshot('Somente baixas ativas podem receber comprovantes.')
        row = connection.execute('''
            INSERT INTO sl_demo_movement_attachment (movement_id, file_name, media_type, data, uploaded_by)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (movement_id) DO UPDATE SET
                file_name = EXCLUDED.file_name, media_type = EXCLUDED.media_type, data = EXCLUDED.data,
                uploaded_by = EXCLUDED.uploaded_by, uploaded_at = clock_timestamp()
            RETURNING movement_id, file_name, media_type, octet_length(data), uploaded_at
        ''', (movement_id, name, payload.mediaType, data, user_id)).fetchone()
        return _metadata(row)


def read(movement_id, *, authorize):
    database.initialize()
    with database.connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        authorize(connection)
        return connection.execute(
            'SELECT file_name, media_type, data FROM sl_demo_movement_attachment WHERE movement_id = %s', (movement_id,),
        ).fetchone()
