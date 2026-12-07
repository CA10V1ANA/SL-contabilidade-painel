from collections import defaultdict
from datetime import date, datetime
from typing import Annotated, Literal
from unicodedata import normalize, combining

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator

MAX_INTEGER = 9_007_199_254_740_991
MaxList = 5_000


def iso_date(value: str) -> str:
    try:
        canonical = date.fromisoformat(value).isoformat()
    except ValueError:
        canonical = None
    if canonical != value:
        raise ValueError('Use uma data no formato AAAA-MM-DD.')
    return value


def iso_timestamp(value: str) -> str:
    try:
        datetime.fromisoformat(value)
    except ValueError:
        raise ValueError('Informe um horário válido no histórico.') from None
    return value


def valid_text(value: str) -> str:
    try:
        value.encode('utf-8')
    except UnicodeEncodeError:
        raise ValueError('O texto contém caracteres inválidos.') from None
    if '\x00' in value:
        raise ValueError('O texto contém caracteres inválidos.')
    return value


RecordId = Annotated[str, StringConstraints(pattern=r'^[A-Za-z0-9_-]{1,128}$')]
Label = Annotated[str, StringConstraints(min_length=1, max_length=256), AfterValidator(valid_text)]
ShortText = Annotated[str, StringConstraints(max_length=256), AfterValidator(valid_text)]
Note = Annotated[str, StringConstraints(max_length=400), AfterValidator(valid_text)]
ISODate = Annotated[str, StringConstraints(max_length=10), AfterValidator(iso_date)]
Timestamp = Annotated[str, StringConstraints(
    pattern=r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$'
), AfterValidator(iso_timestamp)]
Cents = Annotated[int, Field(gt=0, le=MAX_INTEGER)]
AuditAction = Literal['title-created', 'title-cancelled', 'settlement-created', 'settlement-reversed', 'settlement-reconciled']
ChecklistStatus = Literal['requested', 'received', 'review', 'approved', 'returned', 'notApplicable']


class Record(BaseModel):
    model_config = ConfigDict(strict=True, extra='forbid')
    id: RecordId


class Account(Record):
    name: Label
    openingBalance: Annotated[int, Field(ge=-MAX_INTEGER, le=MAX_INTEGER)] | None
    openingDate: ISODate


class Title(Record):
    direction: Literal['receber', 'pagar']
    description: Label
    party: Label
    category: Label
    dueDate: ISODate
    issuedDate: ISODate
    expectedDate: ISODate | None = None
    amount: Cents
    accountId: RecordId
    clientId: RecordId | None = None
    serviceId: RecordId | None = None
    partyDocument: ShortText | None = None
    competence: Annotated[str, StringConstraints(pattern=r'^\d{4}-(0[1-9]|1[0-2])$')] | None = None
    origin: ShortText | None = None
    author: Label | None = None
    authorUserId: RecordId | None = None
    createdAt: Timestamp | None = None
    requestId: RecordId | None = None


class Movement(Record):
    titleId: RecordId
    kind: Literal['settlement', 'reversal']
    date: ISODate
    amount: Cents
    accountId: RecordId
    author: Label
    authorUserId: RecordId | None = None
    createdAt: Timestamp
    originalId: RecordId | None = None
    reason: Note | None = None
    reconciledDate: ISODate | None = None
    reconciledBy: Label | None = None
    reconciledByUserId: RecordId | None = None
    requestId: RecordId | None = None


class Audit(Record):
    titleId: RecordId
    action: AuditAction
    date: ISODate
    author: Label
    authorUserId: RecordId | None = None
    createdAt: Timestamp
    movementId: RecordId | None = None
    replacementTitleId: RecordId | None = None
    requestId: RecordId | None = None
    reason: Note = ''


class CollectionEvent(Record):
    titleId: RecordId
    status: Literal['contacted', 'noResponse', 'promised']
    note: Note
    promiseDate: ISODate | None = None
    nextContactDate: ISODate | None = None
    author: Label
    createdAt: Timestamp
    authorUserId: RecordId | None = None

    @model_validator(mode='after')
    def validate_promise(self):
        if self.status == 'promised' and not self.promiseDate:
            raise ValueError('Informe a data prometida para o pagamento.')
        if self.status != 'promised' and self.promiseDate:
            raise ValueError('A data de pagamento requer uma promessa de pagamento.')
        return self


class OperationEvent(BaseModel):
    model_config = ConfigDict(strict=True, extra='forbid')
    description: Label
    details: Annotated[str, StringConstraints(max_length=2_000), AfterValidator(valid_text)]
    actor: Label
    at: Timestamp
    actorUserId: RecordId | None = None


class OperationRecord(Record):
    history: Annotated[list[OperationEvent], Field(max_length=MaxList)] = Field(default_factory=list)


class Client(OperationRecord):
    name: Label
    status: Literal['active', 'provisional', 'archived']
    legalName: ShortText = ''
    tradeName: ShortText = ''
    cnpj: ShortText = ''
    segment: ShortText = ''
    taxRegime: ShortText = ''
    contactName: ShortText = ''
    payerName: ShortText = ''
    collectionOwner: ShortText = ''
    email: ShortText = ''
    phone: ShortText = ''
    address: ShortText = ''
    municipality: ShortText = ''
    billingCompanyId: RecordId | Literal[''] | None = None
    billingNote: Note = ''
    legalRepresentativeName: ShortText = ''
    legalRepresentativeCpf: ShortText = ''


class ChecklistItem(OperationRecord):
    title: Label
    status: ChecklistStatus
    reason: Note = ''


class Service(OperationRecord):
    name: Label
    family: Label
    description: ShortText = ''
    workflow: Literal['general', 'opening', 'protocol'] | None = None


class Process(OperationRecord):
    clientId: RecordId
    typeId: RecordId
    title: Label
    owner: Label
    nextAction: Label
    dueDate: ISODate
    status: Literal['new', 'waiting', 'review', 'filed', 'done', 'cancelled']
    cancelReason: Note = ''
    checklist: Annotated[list[ChecklistItem], Field(max_length=MaxList)]


class Task(OperationRecord):
    clientId: RecordId | None = None
    title: Label
    owner: Label
    date: ISODate
    status: Literal['open', 'done']


class Finance(BaseModel):
    model_config = ConfigDict(extra='forbid')
    accounts: Annotated[list[Account], Field(max_length=MaxList)]
    titles: Annotated[list[Title], Field(max_length=MaxList)]
    settlements: Annotated[list[Movement], Field(max_length=MaxList)]
    audit: Annotated[list[Audit], Field(max_length=MaxList * 3)]
    collectionEvents: Annotated[list[CollectionEvent], Field(max_length=MaxList)] = Field(default_factory=list)


class Operations(BaseModel):
    model_config = ConfigDict(extra='forbid')
    clients: Annotated[list[Client], Field(max_length=MaxList)]
    services: Annotated[list[Service], Field(max_length=MaxList)]
    processes: Annotated[list[Process], Field(max_length=MaxList)]
    tasks: Annotated[list[Task], Field(max_length=MaxList)]


def index_records(records):
    index = {record.id: record for record in records}
    if len(index) != len(records):
        raise ValueError('Identificador de registro duplicado.')
    return index


def normalize_label(value: str) -> str:
    return ''.join(character for character in normalize('NFD', value.strip().lower()) if not combining(character))


class Snapshot(BaseModel):
    model_config = ConfigDict(extra='forbid')
    finance: Finance
    operations: Operations

    @model_validator(mode='after')
    def validate_references_and_ledger(self):
        clients = index_records(self.operations.clients)
        services = index_records(self.operations.services)
        processes = index_records(self.operations.processes)
        index_records(self.operations.tasks)
        accounts = index_records(self.finance.accounts)
        titles = index_records(self.finance.titles)
        movements = index_records(self.finance.settlements)
        index_records(self.finance.audit)
        for event in index_records(self.finance.collectionEvents).values():
            title = titles.get(event.titleId)
            if not title or title.direction != 'receber':
                raise ValueError('Contato de cobrança sem lançamento a receber válido.')

        for process in processes.values():
            index_records(process.checklist)
            if process.clientId not in clients or process.typeId not in services:
                raise ValueError('Atendimento sem cliente ou serviço válido.')
        for task in self.operations.tasks:
            if task.clientId and task.clientId not in clients:
                raise ValueError('Tarefa sem cliente válido.')

        cancellations = {}
        replacements = set()
        title_positions = {title_id: position for position, title_id in enumerate(titles)}
        for event in self.finance.audit:
            if event.action != 'title-cancelled':
                if event.replacementTitleId:
                    raise ValueError('Só um cancelamento pode indicar um lançamento substituto.')
                continue
            original = titles.get(event.titleId)
            if (not original or event.titleId in cancellations or event.movementId
                    or event.date < original.issuedDate or not 1 <= len(event.reason.strip()) <= 250):
                raise ValueError('Cancelamento sem lançamento, motivo ou data válida.')
            if event.replacementTitleId:
                replacement = titles.get(event.replacementTitleId)
                if (not replacement or replacement.id in replacements or replacement.issuedDate != event.date
                        or title_positions[replacement.id] <= title_positions[original.id]):
                    raise ValueError('O lançamento substituto deve ser novo e vinculado a um único cancelamento.')
                replacements.add(replacement.id)
            cancellations[event.titleId] = event

        title_keys = set()
        for title in titles.values():
            if title.accountId not in accounts or (title.clientId and title.clientId not in clients):
                raise ValueError('Lançamento sem conta ou cliente válido.')
            if title.serviceId and (title.serviceId not in processes or processes[title.serviceId].clientId != title.clientId):
                raise ValueError('Atendimento não pertence ao cliente do lançamento.')
            if title.id in cancellations:
                continue
            key = (title.direction, title.accountId, title.amount, title.dueDate, normalize_label(title.description), normalize_label(title.party))
            if key in title_keys:
                raise ValueError('Lançamento financeiro duplicado.')
            title_keys.add(key)

        validation_audit = {
            ('title-created', title.id, None): (title.issuedDate, None) for title in titles.values()
        }
        validation_audit.update({
            ('title-cancelled', title_id, None): (event.date, None) for title_id, event in cancellations.items()
        })
        reversed_ids = set()
        daily_changes = defaultdict(lambda: defaultdict(int))
        for movement in movements.values():
            if movement.titleId not in titles or movement.accountId not in accounts:
                raise ValueError('Baixa sem título ou conta válida.')
            if movement.date < max(titles[movement.titleId].issuedDate, accounts[movement.accountId].openingDate):
                raise ValueError('A baixa antecede a emissão do título ou a abertura da conta.')
            if movement.titleId in cancellations and movement.date > cancellations[movement.titleId].date:
                raise ValueError('Um lançamento cancelado não pode receber movimentações posteriores.')

            if movement.kind == 'reversal':
                original = movements.get(movement.originalId)
                if (not original or original.kind != 'settlement' or original.id in reversed_ids
                        or (original.titleId, original.accountId, original.amount) != (movement.titleId, movement.accountId, movement.amount)
                        or movement.date < original.date or not (movement.reason or '').strip()
                        or movement.reconciledDate or movement.reconciledBy):
                    raise ValueError('Estorno sem baixa original válida, motivo ou data correspondente.')
                reversed_ids.add(original.id)
                daily_changes[movement.titleId][movement.date] -= movement.amount
                validation_audit[('settlement-reversed', movement.titleId, movement.id)] = (movement.date, movement.author)
            else:
                if movement.originalId:
                    raise ValueError('Uma baixa não pode apontar para uma baixa original.')
                daily_changes[movement.titleId][movement.date] += movement.amount
                validation_audit[('settlement-created', movement.titleId, movement.id)] = (movement.date, movement.author)
                if movement.reconciledDate or movement.reconciledBy:
                    if not movement.reconciledDate or not movement.reconciledBy or movement.reconciledDate < movement.date:
                        raise ValueError('A conferência deve indicar autor e data a partir da baixa.')
                    validation_audit[('settlement-reconciled', movement.titleId, movement.id)] = (movement.reconciledDate, movement.reconciledBy)

        active_keys = set()
        for movement in movements.values():
            if movement.kind == 'settlement' and movement.id not in reversed_ids:
                if movement.titleId in cancellations:
                    raise ValueError('Estorne todas as baixas antes de cancelar o lançamento.')
                key = (movement.titleId, movement.accountId, movement.date, movement.amount)
                if key in active_keys:
                    raise ValueError('Baixa ativa com a mesma data, conta e valor.')
                active_keys.add(key)

        for title_id, changes in daily_changes.items():
            balance = 0
            for effective_date in sorted(changes):
                balance += changes[effective_date]
                if not 0 <= balance <= titles[title_id].amount:
                    raise ValueError('As baixas excedem o valor do título em uma data efetiva.')

        request_ids = set()
        for event in self.finance.audit:
            expected = validation_audit.pop((event.action, event.titleId, event.movementId), None)
            if not expected or event.date != expected[0] or (expected[1] and event.author != expected[1]):
                raise ValueError('Evento de auditoria duplicado ou sem registro correspondente.')
            if event.action == 'settlement-reversed' and event.reason != movements[event.movementId].reason:
                raise ValueError('O histórico deve preservar o motivo do estorno.')
            if event.requestId:
                if event.requestId in request_ids:
                    raise ValueError('Identificador de operação duplicado.')
                request_ids.add(event.requestId)
        if validation_audit:
            raise ValueError('Todos os lançamentos, cancelamentos, baixas, conferências e estornos devem ter histórico.')

        return self


class SectionWrite(BaseModel):
    model_config = ConfigDict(strict=True, extra='forbid')
    revision: Annotated[int, Field(ge=0, le=MAX_INTEGER - 1)]


class FinanceWrite(SectionWrite):
    data: Finance


class OperationsWrite(SectionWrite):
    data: Operations
