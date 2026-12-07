from collections import defaultdict
from collections.abc import Callable
from datetime import UTC, datetime
from functools import cache
from os import getenv
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb
from pydantic import ValidationError

from .models import Snapshot, normalize_label

DEFAULT_DATABASE_URL = 'postgresql://sl_painel:sl_demo_local@127.0.0.1:5433/sl_contabilidade'
SCHEMA = Path(__file__).with_name('schema.sql')
RECURRENCE_ORIGIN = 'Mensalidade recorrente'

OPERATIONS_TABLES = {
    'clients': 'sl_demo_client',
    'services': 'sl_demo_service',
    'processes': 'sl_demo_process',
    'tasks': 'sl_demo_task',
}
FINANCE_TABLES = {
    'accounts': 'sl_demo_account',
    'titles': 'sl_demo_title',
    'settlements': 'sl_demo_movement',
    'audit': 'sl_demo_audit',
    'collectionEvents': 'sl_demo_collection_event',
}

CHECKLIST_TRANSITIONS = {
    'requested': {'received', 'notApplicable'},
    'received': {'review', 'returned', 'notApplicable'},
    'review': {'approved', 'returned', 'notApplicable'},
    'approved': {'review', 'returned'},
    'returned': {'received', 'notApplicable'},
    'notApplicable': {'requested'},
}

STATE_QUERY = """
    SELECT revision, CASE WHEN revision = 0 THEN NULL ELSE jsonb_build_object(
        'operations', jsonb_build_object(
            'clients', (SELECT COALESCE(jsonb_agg(payload ORDER BY position), '[]'::jsonb) FROM sl_demo_client),
            'services', (SELECT COALESCE(jsonb_agg(payload ORDER BY position), '[]'::jsonb) FROM sl_demo_service),
            'processes', (SELECT COALESCE(jsonb_agg(payload ORDER BY position), '[]'::jsonb) FROM sl_demo_process),
            'tasks', (SELECT COALESCE(jsonb_agg(payload ORDER BY position), '[]'::jsonb) FROM sl_demo_task)
        ),
        'finance', jsonb_build_object(
            'accounts', (SELECT COALESCE(jsonb_agg(payload ORDER BY position), '[]'::jsonb) FROM sl_demo_account),
            'titles', (SELECT COALESCE(jsonb_agg(payload ORDER BY position), '[]'::jsonb) FROM sl_demo_title),
            'settlements', (SELECT COALESCE(jsonb_agg(payload ORDER BY position), '[]'::jsonb) FROM sl_demo_movement),
            'audit', (SELECT COALESCE(jsonb_agg(payload ORDER BY position), '[]'::jsonb) FROM sl_demo_audit),
            'collectionEvents', (SELECT COALESCE(jsonb_agg(payload ORDER BY position), '[]'::jsonb) FROM sl_demo_collection_event)
        )
    ) END AS state
    FROM sl_demo_revision WHERE singleton
"""


class RevisionConflict(Exception):
    pass


class ImmutableHistory(Exception):
    pass


class InvalidSnapshot(Exception):
    pass


class MissingDatabaseUrl(Exception):
    pass


def connect():
    url = getenv('DATABASE_URL')
    if not url and (getenv('VERCEL') == '1' or getenv('SL_SECURE_COOKIES') == '1'):
        raise MissingDatabaseUrl
    return psycopg.connect(url or DEFAULT_DATABASE_URL, connect_timeout=5, prepare_threshold=None)


@cache
def initialize():
    with connect() as connection:
        connection.execute('SELECT pg_advisory_xact_lock(861308403)')
        connection.execute(SCHEMA.read_text(encoding='utf-8'))


def health():
    initialize()
    with connect() as connection:
        connection.execute('SELECT revision FROM sl_demo_revision WHERE singleton').fetchone()


def read_snapshot(*, authorize: Callable[[psycopg.Connection], object]):
    initialize()
    with connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        authorize(connection)
        revision, state = connection.execute(STATE_QUERY).fetchone()
    return {'revision': revision, 'state': state or _empty_state()}


def _empty_state():
    return {
        'finance': {name: [] for name in FINANCE_TABLES},
        'operations': {name: [] for name in OPERATIONS_TABLES},
    }


def _approved_reconciliation(old: dict, new: dict) -> bool:
    fields = ('reconciledDate', 'reconciledBy', 'reconciledByUserId')
    return (
        old['kind'] == 'settlement'
        and all(old.get(field) is None and new.get(field) for field in fields)
        and {key: value for key, value in old.items() if key not in fields}
        == {key: value for key, value in new.items() if key not in fields}
    )


def _protect_financial_history(previous: dict, state: dict):
    for name in FINANCE_TABLES:
        existing = previous.get(name, [])
        requested = state[name]
        if len(requested) < len(existing):
            raise ImmutableHistory('Os registros financeiros anteriores precisam ser preservados.')
        for old, new in zip(existing, requested):
            if old != new and not (name == 'settlements' and _approved_reconciliation(old, new)):
                raise ImmutableHistory('Mantenha os registros financeiros anteriores e use o estorno para corrigir baixas.')


def _stamp_collection_events(previous, requested, user_id, user_name, timestamp, reference):
    existing = previous.get('collectionEvents', [])
    new_events = requested.setdefault('collectionEvents', existing)[len(existing):]
    if not new_events:
        return
    titles = {title['id']: title for title in previous['titles']}
    cancelled = {event['titleId'] for event in previous['audit']
                 if event['action'] == 'title-cancelled' and event['date'] <= reference}
    paid = defaultdict(int)
    for movement in previous['settlements']:
        if movement['date'] <= reference:
            paid[movement['titleId']] += movement['amount'] * (1 if movement['kind'] == 'settlement' else -1)
    for event in new_events:
        title_id = event['titleId']
        title = titles.get(title_id)
        if (not title or title['direction'] != 'receber' or title['issuedDate'] > reference
                or title_id in cancelled or paid[title_id] >= title['amount']):
            raise InvalidSnapshot('Registre o contato em uma cobrança com saldo em aberto.')
        if any(event.get(field) and event[field] < reference for field in ('promiseDate', 'nextContactDate')):
            raise InvalidSnapshot('A previsão de pagamento e o próximo contato devem ser de hoje em diante.')
        event.update(author=user_name, authorUserId=user_id, createdAt=timestamp)


def _stamp_finance(previous: dict, requested: dict, user_id: str, user_name: str, timestamp: str,
                   *, recurrence=False, reference=None):
    account_names = {normalize_label(account['name']) for account in previous['accounts']}
    for account in requested['accounts'][len(previous['accounts']):]:
        name = normalize_label(account['name'])
        if not name or name in account_names:
            raise InvalidSnapshot('Informe um nome de conta ainda não cadastrado.')
        account_names.add(name)

    old_titles = {record['id'] for record in previous['titles']}
    if not recurrence and any(
        record['id'] not in old_titles and record.get('origin') == RECURRENCE_ORIGIN
        for record in requested['titles']
    ):
        raise InvalidSnapshot('Use a revisão do lote para gerar mensalidades recorrentes.')
    cancelled_titles = {event['titleId'] for event in previous['audit'] if event['action'] == 'title-cancelled'}
    for event in requested['audit'][len(previous['audit']):]:
        if event['action'] == 'title-cancelled' and (
            event['titleId'] not in old_titles or event.get('replacementTitleId') in old_titles
        ):
            raise InvalidSnapshot('Cancele um título existente e registre a substituição na mesma operação.')
    if any(movement['titleId'] in cancelled_titles for movement in requested['settlements'][len(previous['settlements']):]):
        raise InvalidSnapshot('Um lançamento cancelado não pode receber novas movimentações.')

    reversed_ids = {movement.get('originalId') for movement in requested['settlements'] if movement['kind'] == 'reversal'}
    for name in ('titles', 'settlements', 'audit'):
        existing = {record['id']: record for record in previous[name]}
        for record in requested[name]:
            old = existing.get(record['id'])
            if old is None:
                record.update(author=user_name, authorUserId=user_id, createdAt=timestamp)
            if name == 'settlements' and record.get('reconciledDate') and not (old or {}).get('reconciledDate'):
                if record['id'] in reversed_ids:
                    raise InvalidSnapshot('Uma baixa estornada não pode receber nova conferência.')
                record.update(reconciledBy=user_name, reconciledByUserId=user_id)
    _stamp_collection_events(previous, requested, user_id, user_name, timestamp, reference or timestamp[:10])
    _protect_financial_history(previous, requested)


def _stamp_history(previous, requested, user_id, user_name, timestamp, description):
    before = previous.get('history', [])
    history = requested.get('history', [])
    if history[:len(before)] != before:
        raise ImmutableHistory('Preserve o histórico dos registros operacionais.')
    for event in history[len(before):]:
        event.update(actor=user_name, actorUserId=user_id, at=timestamp)

    tracked = {key for key in previous.keys() | requested.keys() if key not in {'history', 'checklist'}}
    changed = any(previous.get(key) != requested.get(key) for key in tracked)
    if len(history) == len(before) and changed and description:
        requested['history'] = [*history, {
            'description': description, 'details': '', 'actor': user_name, 'actorUserId': user_id, 'at': timestamp,
        }]


def _validate_billing_links(previous: list, requested: list):
    prior_links = {client['id']: client.get('billingCompanyId') for client in previous}
    clients = {client['id']: client for client in requested}
    verified = set()
    for client_id, client in clients.items():
        payer_id = client.get('billingCompanyId')
        if not payer_id or payer_id == prior_links.get(client_id):
            continue
        if payer_id not in clients or clients[payer_id]['status'] == 'archived':
            raise InvalidSnapshot('Selecione uma empresa pagadora disponível.')
        chain = {client_id}
        while payer_id and payer_id not in verified:
            if payer_id in chain:
                raise InvalidSnapshot('O vínculo de recebimento não pode formar um ciclo entre empresas.')
            chain.add(payer_id)
            payer_id = clients.get(payer_id, {}).get('billingCompanyId')
        verified.update(chain)


def _validate_checklist_change(previous: dict, requested: dict):
    if previous and requested['title'] != previous['title']:
        raise ImmutableHistory('Preserve o título dos itens anteriores do checklist.')
    status = requested['status']
    former_status = previous.get('status')
    if status != former_status:
        allowed = CHECKLIST_TRANSITIONS[former_status] if former_status else {'requested'}
        if status not in allowed:
            raise InvalidSnapshot('A mudança de situação do item do checklist não é permitida.')
    reason = requested.get('reason', '')
    if status in {'returned', 'notApplicable'} and (
        status != former_status or reason != previous.get('reason', '')
    ) and not reason.strip():
        raise InvalidSnapshot('Informe o motivo da devolução ou da dispensa do item.')


def _stamp_operations(previous: dict, requested: dict, user_id: str, user_name: str, timestamp: str):
    descriptions = {
        'clients': 'Cadastro atualizado',
        'services': 'Serviço atualizado',
        'processes': 'Atendimento atualizado',
        'tasks': 'Tarefa atualizada',
    }
    _validate_billing_links(previous['clients'], requested['clients'])
    for name, description in descriptions.items():
        existing = {record['id']: record for record in previous[name]}
        if not existing.keys() <= {record['id'] for record in requested[name]}:
            raise ImmutableHistory('Os registros operacionais anteriores precisam ser preservados.')
        for record in requested[name]:
            old = existing.get(record['id'], {})
            _stamp_history(old, record, user_id, user_name, timestamp, description)
            if name != 'processes':
                continue
            if old and (old['clientId'], old['typeId']) != (record['clientId'], record['typeId']):
                raise ImmutableHistory('Mantenha o cliente e o serviço do atendimento anterior.')
            if record['status'] == 'cancelled' and (
                old.get('status') != 'cancelled' or old.get('cancelReason') != record.get('cancelReason')
            ) and not record.get('cancelReason', '').strip():
                raise InvalidSnapshot('Informe o motivo do cancelamento do atendimento.')
            items = {item['id']: item for item in old.get('checklist', [])}
            if not items.keys() <= {item['id'] for item in record['checklist']}:
                raise ImmutableHistory('Preserve os itens anteriores do checklist.')
            for item in record['checklist']:
                old_item = items.get(item['id'], {})
                _validate_checklist_change(old_item, item)
                description = 'Item do checklist alterado' if old_item else ''
                _stamp_history(old_item, item, user_id, user_name, timestamp, description)


def _save_records(connection, table: str, existing: list, requested: list):
    previous = {record['id']: (position, record) for position, record in enumerate(existing)}
    rows = [
        {'id': record['id'], 'position': position, 'payload': record} for position, record in enumerate(requested)
        if previous.get(record['id']) != (position, record)
    ]
    if not rows:
        return
    statement = sql.SQL('''
        INSERT INTO {} (id, position, payload)
        SELECT id, position, payload FROM jsonb_to_recordset(%s) AS record(id text, position integer, payload jsonb)
        ON CONFLICT (id) DO UPDATE SET position = excluded.position, payload = excluded.payload
    ''').format(sql.Identifier(table))
    connection.execute(statement, (Jsonb(rows),))


def _locked_state(connection, revision):
    current, = connection.execute('SELECT revision FROM sl_demo_revision WHERE singleton FOR UPDATE').fetchone()
    if revision != current:
        raise RevisionConflict
    _, state = connection.execute(STATE_QUERY).fetchone()
    return state or _empty_state()


def _advance_revision(connection):
    revision, = connection.execute('''
        UPDATE sl_demo_revision SET revision = revision + 1, updated_at = now()
        WHERE singleton RETURNING revision
    ''').fetchone()
    return revision


def _persist_snapshot(connection, revision, previous, state):
    try:
        Snapshot.model_validate(state)
    except ValidationError as problem:
        message = problem.errors(include_input=False, include_url=False)[0]['msg'].removeprefix('Value error, ')
        raise InvalidSnapshot(message) from problem

    if state == previous:
        return {'revision': revision, 'state': state}

    for section, tables in (('operations', OPERATIONS_TABLES), ('finance', FINANCE_TABLES)):
        for name, table in tables.items():
            _save_records(connection, table, previous[section].get(name, []), state[section].get(name, []))

    return {'revision': _advance_revision(connection), 'state': state}


def save_section(
    revision: int, section: str, data: dict, *,
    authorize: Callable[[psycopg.Connection], tuple[str, str]],
):
    initialize()
    with connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        user_id, user_name = authorize(connection)
        previous = _locked_state(connection, revision)
        timestamp = datetime.now(UTC).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        if section == 'finance':
            reference = None
            if len(data.get('collectionEvents', [])) > len(previous[section]['collectionEvents']):
                day, = connection.execute(
                    "SELECT (%s::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date", (timestamp,),
                ).fetchone()
                reference = day.isoformat()
            _stamp_finance(previous[section], data, user_id, user_name, timestamp, reference=reference)
        else:
            _stamp_operations(previous[section], data, user_id, user_name, timestamp)
        return _persist_snapshot(connection, revision, previous, {**previous, section: data})


def _remove_title_from_finance(finance: dict, title_id: str) -> dict | None:
    if not any(title['id'] == title_id for title in finance['titles']):
        return None
    title_movements = [movement for movement in finance['settlements'] if movement['titleId'] == title_id]
    reversed_ids = {movement.get('originalId') for movement in title_movements if movement['kind'] == 'reversal'}
    if any(movement['kind'] == 'settlement' and movement['id'] not in reversed_ids for movement in title_movements):
        raise InvalidSnapshot('Estorne todas as baixas ativas antes de excluir este lançamento.')

    audit = []
    for event in finance['audit']:
        if event['titleId'] == title_id:
            continue
        if event.get('replacementTitleId') == title_id:
            audit.append({key: value for key, value in event.items() if key != 'replacementTitleId'})
        else:
            audit.append(event)
    return {
        **finance,
        'titles': [title for title in finance['titles'] if title['id'] != title_id],
        'settlements': [movement for movement in finance['settlements'] if movement['titleId'] != title_id],
        'audit': audit,
        'collectionEvents': [event for event in finance.get('collectionEvents', []) if event['titleId'] != title_id],
    }


def delete_title(
    title_id: str, revision: int, *,
    authorize: Callable[[psycopg.Connection], tuple[str, str]],
):
    initialize()
    with connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        authorize(connection)
        previous = _locked_state(connection, revision)
        updated_finance = _remove_title_from_finance(previous['finance'], title_id)
        if updated_finance is None:
            return None
        next_state = {**previous, 'finance': updated_finance}
        try:
            Snapshot.model_validate(next_state)
        except ValidationError as problem:
            message = problem.errors(include_input=False, include_url=False)[0]['msg'].removeprefix('Value error, ')
            raise InvalidSnapshot(message) from problem

        connection.execute(
            "UPDATE sl_demo_audit SET payload = payload - 'replacementTitleId' WHERE payload ->> 'replacementTitleId' = %s",
            (title_id,),
        )
        connection.execute('DELETE FROM sl_demo_recurrence_emission WHERE title_id = %s', (title_id,))
        connection.execute('DELETE FROM sl_demo_collection_event WHERE title_id = %s', (title_id,))
        connection.execute('DELETE FROM sl_demo_audit WHERE title_id = %s', (title_id,))
        connection.execute(
            'DELETE FROM sl_demo_movement_attachment WHERE movement_id IN (SELECT id FROM sl_demo_movement WHERE title_id = %s)',
            (title_id,),
        )
        connection.execute("DELETE FROM sl_demo_movement WHERE title_id = %s AND kind = 'reversal'", (title_id,))
        connection.execute('DELETE FROM sl_demo_movement WHERE title_id = %s', (title_id,))
        connection.execute('DELETE FROM sl_demo_title WHERE id = %s', (title_id,))
        return {'revision': _advance_revision(connection), 'state': next_state}


def seed_empty_snapshot(state: dict):
    initialize()
    with connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        previous = _locked_state(connection, 0)
        exists = sql.SQL(' OR ').join(
            sql.SQL('EXISTS(SELECT 1 FROM {})').format(sql.Identifier(table))
            for table in (*OPERATIONS_TABLES.values(), *FINANCE_TABLES.values())
        )
        if connection.execute(sql.SQL('SELECT {}').format(exists)).fetchone()[0]:
            raise RevisionConflict
        return _persist_snapshot(connection, 0, previous, state)
