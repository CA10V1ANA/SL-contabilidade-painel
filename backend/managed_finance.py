from datetime import UTC, datetime

from psycopg.types.json import Jsonb
from pydantic import ValidationError

from . import database
from .models import Snapshot


def _company(connection, company_id):
    row = connection.execute(
        'SELECT payload FROM sl_demo_client WHERE id = %s FOR SHARE', (company_id,),
    ).fetchone()
    return row[0] if row else None


def read(company_id, *, authorize):
    database.initialize()
    with database.connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        authorize(connection)
        if _company(connection, company_id) is None:
            return None
        row = connection.execute(
            'SELECT revision, data FROM sl_managed_finance WHERE company_id = %s', (company_id,),
        ).fetchone()
        revision, data = row if row else (0, database._empty_state()['finance'])
        return {'revision': revision, 'finance': data}


def write(company_id, revision, data, *, authorize):
    database.initialize()
    with database.connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        user_id, user_name = authorize(connection)
        company = _company(connection, company_id)
        if company is None:
            return None
        if company['status'] == 'archived':
            raise database.InvalidSnapshot('A empresa está arquivada. O financeiro está disponível para consulta.')

        initial = database._empty_state()
        connection.execute('''
            INSERT INTO sl_managed_finance (company_id, data) VALUES (%s, %s)
            ON CONFLICT (company_id) DO NOTHING
        ''', (company_id, Jsonb(initial['finance'])))
        stored_revision, previous = connection.execute('''
            SELECT revision, data FROM sl_managed_finance WHERE company_id = %s FOR UPDATE
        ''', (company_id,)).fetchone()
        if stored_revision != revision:
            raise database.RevisionConflict
        if data.get('collectionEvents') or any(title.get('clientId') or title.get('serviceId') for title in data['titles']):
            raise database.InvalidSnapshot('Use apenas lançamentos próprios da empresa neste financeiro.')
        timestamp = datetime.now(UTC).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        database._stamp_finance(previous, data, user_id, user_name, timestamp)
        try:
            Snapshot.model_validate({'finance': data, 'operations': initial['operations']})
        except ValidationError as error:
            message = error.errors(include_input=False, include_url=False)[0]['msg'].removeprefix('Value error, ')
            raise database.InvalidSnapshot(message) from error
        if data == previous:
            return {'revision': revision, 'finance': previous}
        updated, = connection.execute('''
            UPDATE sl_managed_finance
            SET revision = revision + 1, data = %s, updated_at = now()
            WHERE company_id = %s RETURNING revision
        ''', (Jsonb(data), company_id)).fetchone()
        return {'revision': updated, 'finance': data}


def delete_title(company_id, title_id, revision, *, authorize):
    database.initialize()
    with database.connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        authorize(connection)
        company = _company(connection, company_id)
        if company is None:
            return None
        if company['status'] == 'archived':
            raise database.InvalidSnapshot('A empresa está arquivada. O financeiro está disponível para consulta.')

        row = connection.execute('''
            SELECT revision, data FROM sl_managed_finance WHERE company_id = %s FOR UPDATE
        ''', (company_id,)).fetchone()
        if row is None:
            return None
        stored_revision, previous = row
        if stored_revision != revision:
            raise database.RevisionConflict
        updated_finance = database._remove_title_from_finance(previous, title_id)
        if updated_finance is None:
            return None
        initial = database._empty_state()
        try:
            Snapshot.model_validate({'finance': updated_finance, 'operations': initial['operations']})
        except ValidationError as error:
            message = error.errors(include_input=False, include_url=False)[0]['msg'].removeprefix('Value error, ')
            raise database.InvalidSnapshot(message) from error
        updated, = connection.execute('''
            UPDATE sl_managed_finance
            SET revision = revision + 1, data = %s, updated_at = now()
            WHERE company_id = %s RETURNING revision
        ''', (Jsonb(updated_finance), company_id)).fetchone()
        return {'revision': updated, 'finance': updated_finance}
