from calendar import monthrange
from datetime import UTC, date, datetime
from typing import Annotated
from uuid import uuid4

from pydantic import AfterValidator, Field, StringConstraints, field_validator

from . import database
from .models import Cents, RecordId, SectionWrite, valid_text

MONTHLY_CATEGORY = 'Honorários contábeis'
MAX_FUTURE_MONTHS = 12
Month = Annotated[str, StringConstraints(pattern=r'^[0-9]{4}-(0[1-9]|1[0-2])$')]


def nonempty_description(value: str) -> str:
    value = valid_text(value).strip()
    if not value:
        raise ValueError('Informe a descrição da mensalidade.')
    return value


class RecurrenceWrite(SectionWrite):
    description: Annotated[str, StringConstraints(max_length=120), AfterValidator(nonempty_description)]
    amount: Cents
    accountId: RecordId
    dueDay: Annotated[int, Field(ge=1, le=31)]
    dueMonthOffset: Annotated[int, Field(ge=0, le=1)] = 0
    startMonth: Month
    active: bool

    @field_validator('startMonth')
    @classmethod
    def valid_start_month(cls, value: str) -> str:
        if value.startswith('0000'):
            raise ValueError('Informe um mês de início válido.')
        return value


class RecurrenceBatch(SectionWrite):
    competence: Month
    payerIds: Annotated[list[RecordId], Field(min_length=1, max_length=50)]

    @field_validator('payerIds')
    @classmethod
    def unique_payers(cls, values: list[str]) -> list[str]:
        if len(values) != len(set(values)):
            raise ValueError('Selecione cada empresa pagadora uma única vez.')
        return values


def _today(connection):
    return connection.execute("SELECT (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date").fetchone()[0]


def _add_months(year: int, month: int, offset: int) -> tuple[int, int]:
    total = year * 12 + (month - 1) + offset
    target_year, zero_month = divmod(total, 12)
    return target_year, zero_month + 1


def _validate_competence(competence: str, today: date):
    allowed = {
        f'{year:04d}-{month:02d}'
        for year, month in (_add_months(today.year, today.month, offset) for offset in range(MAX_FUTURE_MONTHS + 1))
    }
    if competence not in allowed:
        raise database.InvalidSnapshot('Escolha um mês entre o mês atual e os próximos 12 meses.')


def _rules(connection):
    rows = connection.execute('''
        SELECT payer_id, description, amount, account_id, due_day, due_month_offset, start_month, active
        FROM sl_demo_recurrence ORDER BY payer_id
    ''').fetchall()
    keys = ('payerId', 'description', 'amount', 'accountId', 'dueDay', 'dueMonthOffset', 'startMonth', 'active')
    return [dict(zip(keys, row, strict=True)) for row in rows]


def _emissions(connection, competence):
    return dict(connection.execute('''
        SELECT payer_id, title_id FROM sl_demo_recurrence_emission WHERE competence = %s
    ''', (competence,)).fetchall())


def _eligible_payer(company):
    return company and company['status'] == 'active' and not company.get('billingCompanyId')


def _preview_rows(state, rules, emissions, competence):
    finance = state['finance']
    clients = {client['id']: client for client in state['operations']['clients']}
    accounts = {account['id']: account['name'] for account in finance['accounts']}
    titles = {title['id']: title for title in finance['titles']}
    cancellations = {event['titleId']: event.get('replacementTitleId') for event in finance['audit']
                     if event['action'] == 'title-cancelled'}
    manual = {}
    for title in finance['titles']:
        if (title['direction'] == 'receber' and title['category'] == MONTHLY_CATEGORY
                and title['id'] not in cancellations
                and (title.get('competence') or title['dueDate'][:7]) == competence):
            manual[title.get('clientId')] = title

    year, month = map(int, competence.split('-'))
    rows = []
    for rule in rules:
        payer = rule['payerId']
        company = clients.get(payer)
        title = None
        if payer in emissions:
            status = 'issued'
            title_id = emissions[payer]
            while replacement := cancellations.get(title_id):
                title_id = replacement
            title = titles[title_id]
        elif not _eligible_payer(company) or rule['accountId'] not in accounts:
            status = 'unavailable'
        elif not rule['active']:
            status = 'paused'
        elif competence < rule['startMonth']:
            status = 'notStarted'
        elif payer in manual:
            status, title = 'manual', manual[payer]
        else:
            status = 'ready'

        due_year, due_month = _add_months(year, month, rule.get('dueMonthOffset', 0))
        last_day = monthrange(due_year, due_month)[1]
        predicted_day = min(rule['dueDay'], last_day)
        row = {
            'payerId': payer,
            'payerName': company['name'] if company else 'Empresa indisponível',
            'accountName': accounts.get((title or rule)['accountId'], 'Conta indisponível'),
            'amount': (title or rule)['amount'],
            'dueDate': title['dueDate'] if title else date(due_year, due_month, predicted_day).isoformat(),
            'status': status,
        }
        if title:
            row['titleId'] = title['id']
        rows.append(row)
    return sorted(rows, key=lambda row: (row['payerName'].casefold(), row['payerId']))


def read(*, authorize, competence=None):
    database.initialize()
    with database.connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        authorize(connection)
        # Hold a shared revision lock so rules, titles and emissions come from one version.
        revision, = connection.execute('SELECT revision FROM sl_demo_revision WHERE singleton FOR SHARE').fetchone()
        rules = _rules(connection)
        if competence is None:
            return {'revision': revision, 'rules': rules}

        _validate_competence(competence, _today(connection))
        _, state = connection.execute(database.STATE_QUERY).fetchone()
        rows = _preview_rows(state or database._empty_state(), rules, _emissions(connection, competence), competence)
        return {'revision': revision, 'competence': competence, 'rows': rows}


def save(payer_id: str, payload: RecurrenceWrite, *, authorize):
    database.initialize()
    with database.connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        user_id, _ = authorize(connection)
        state = database._locked_state(connection, payload.revision)
        rules = _rules(connection)
        existing = next((rule for rule in rules if rule['payerId'] == payer_id), None)
        payer = next((client for client in state['operations']['clients'] if client['id'] == payer_id), None)
        if not _eligible_payer(payer) and (payload.active or existing is None):
            raise database.InvalidSnapshot('Selecione uma empresa ativa que seja responsável pelo próprio pagamento.')
        if not any(account['id'] == payload.accountId for account in state['finance']['accounts']):
            raise database.InvalidSnapshot('Selecione uma conta prevista válida.')

        rule = {'payerId': payer_id, **payload.model_dump(exclude={'revision'})}
        revision = payload.revision
        if existing != rule:
            connection.execute('''
                INSERT INTO sl_demo_recurrence (
                    payer_id, description, amount, account_id, due_day, due_month_offset, start_month, active, updated_by
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (payer_id) DO UPDATE SET
                    description = excluded.description, amount = excluded.amount, account_id = excluded.account_id,
                    due_day = excluded.due_day, due_month_offset = excluded.due_month_offset,
                    start_month = excluded.start_month, active = excluded.active,
                    updated_by = excluded.updated_by, updated_at = now()
            ''', (payer_id, payload.description, payload.amount, payload.accountId, payload.dueDay,
                  payload.dueMonthOffset, payload.startMonth, payload.active, user_id))
            revision = database._advance_revision(connection)
            rules = _rules(connection)
        return {'revision': revision, 'rules': rules}


def _build_titles(finance, clients, rules, rows, today, competence):
    sequence = max((int(title['id'][3:]) for title in finance['titles']
                    if title['id'].startswith('sl-') and title['id'][3:].isascii()
                    and title['id'][3:].isdigit() and len(title['id']) <= 18), default=1048)
    sequence = max(sequence, 1048)
    date_label = today.isoformat()
    titles, audit, emissions = [], [], []
    for index, row in enumerate(rows, start=1):
        payer = row['payerId']
        company, rule = clients[payer], rules[payer]
        title_id = f'sl-{sequence + index}'
        titles.append({
            'id': title_id, 'direction': 'receber', 'description': rule['description'],
            'party': company['name'], 'partyDocument': company.get('cnpj') or None, 'category': MONTHLY_CATEGORY,
            'dueDate': row['dueDate'], 'issuedDate': date_label, 'competence': competence, 'amount': rule['amount'],
            'accountId': rule['accountId'], 'clientId': payer, 'origin': database.RECURRENCE_ORIGIN,
        })
        audit.append({'id': str(uuid4()), 'titleId': title_id, 'action': 'title-created', 'date': date_label})
        emissions.append((payer, competence, title_id))
    return titles, audit, emissions


def generate(payload: RecurrenceBatch, *, authorize):
    database.initialize()
    with database.connect() as connection:
        connection.execute("SET LOCAL lock_timeout = '5s'")
        user_id, user_name = authorize(connection)
        previous = database._locked_state(connection, payload.revision)
        today = _today(connection)
        _validate_competence(payload.competence, today)
        rules = _rules(connection)
        rows = _preview_rows(previous, rules, _emissions(connection, payload.competence), payload.competence)
        available = {row['payerId']: row for row in rows if row['status'] == 'ready'}
        if any(payer not in available for payer in payload.payerIds):
            raise database.InvalidSnapshot('Há empresas que não podem ser cobradas nesse mês. Atualize a prévia do lote.')

        clients = {client['id']: client for client in previous['operations']['clients']}
        rules_by_payer = {rule['payerId']: rule for rule in rules}
        selected = [available[payer] for payer in payload.payerIds]
        existing = previous['finance']
        titles, audit, emissions = _build_titles(existing, clients, rules_by_payer, selected, today, payload.competence)
        finance = {**existing, 'titles': [*existing['titles'], *titles], 'audit': [*existing['audit'], *audit]}
        timestamp = datetime.now(UTC).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        database._stamp_finance(existing, finance, user_id, user_name, timestamp, recurrence=True)
        result = database._persist_snapshot(connection, payload.revision, previous, {**previous, 'finance': finance})
        with connection.cursor() as cursor:
            cursor.executemany('''
                INSERT INTO sl_demo_recurrence_emission (payer_id, competence, title_id) VALUES (%s, %s, %s)
            ''', emissions)
        return result
