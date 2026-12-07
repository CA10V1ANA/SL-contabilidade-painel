const dateFormatter = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', timeZone: 'UTC' });
const monthFormatter = new Intl.DateTimeFormat('pt-BR', { month: 'short', timeZone: 'UTC' });
const moneyFormatter = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const demoAuthor = 'Equipe SL';
const day = 86_400_000;

export const UNASSIGNED_COLLECTION_OWNER = '__unassigned__';

export const categories = {
  receber: ['Honorários contábeis', 'Abertura de empresa', 'Alteração cadastral', 'Baixa de empresa', 'Serviços para MEI', 'Assessoria trabalhista', 'Assessoria fiscal', 'Imposto de Renda', 'Certificado digital', 'Coworking', 'Endereço fiscal', 'Outras receitas'],
  pagar: ['Locação', 'Sistemas e licenças', 'Serviços terceirizados', 'Marketing', 'Internet e telefonia', 'Material de escritório', 'Despesas administrativas', 'Empréstimo', 'Financiamento', 'Consórcio', 'Outras despesas'],
};

export function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function addDays(date, days) {
  return new Date(Date.parse(date) + days * day).toISOString().slice(0, 10);
}

export function monthRange(date, offset = 0) {
  const [year, month] = date.split('-').map(Number);
  return {
    start: new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 10),
    end: new Date(Date.UTC(year, month + offset, 0)).toISOString().slice(0, 10),
  };
}

export function money(cents) {
  return cents == null ? '—' : moneyFormatter.format(cents / 100);
}

export function shortDate(date) {
  return date ? dateFormatter.format(new Date(date)).replace('.', '') : '—';
}

function textKey(value) {
  return String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
}

function isDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') && Number.isFinite(Date.parse(value)) && addDays(value, 0) === value;
}

function amountIsValid(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function inRange(date, start, end) {
  return (!start || date >= start) && (!end || date <= end);
}

function matchAccount(id, selected) {
  return !selected || selected === 'all' || id === selected;
}

function signedAmount(movement) {
  return movement.kind === 'reversal' ? -movement.amount : movement.amount;
}

function movementSum(movements) {
  return movements.reduce((total, movement) => total + signedAmount(movement), 0);
}

function movementsByTitle(finance, reference) {
  const index = new Map();
  for (const movement of finance.settlements) {
    if (movement.date > reference) continue;
    if (!index.has(movement.titleId)) index.set(movement.titleId, []);
    index.get(movement.titleId).push(movement);
  }
  return index;
}

function titleCancellations(finance, reference) {
  return new Map(finance.audit.filter(entry => entry.action === 'title-cancelled' && entry.date <= reference)
    .map(entry => [entry.titleId, entry]));
}

function viewTitle(title, movements, reference, cancellation) {
  const settled = movementSum(movements);
  const remaining = cancellation ? 0 : title.amount - settled;
  const overdue = remaining > 0 && title.dueDate < reference;
  const partial = settled > 0 && remaining > 0;
  let status = 'aberto';
  if (partial) status = 'parcial';
  if (overdue) status = 'vencido';
  if (remaining === 0) status = cancellation ? 'cancelado' : 'liquidado';

  const reversed = new Set(movements.filter((movement) => movement.kind === 'reversal').map((movement) => movement.originalId));
  return {
    ...title,
    settled,
    remaining,
    overdue,
    partial,
    status,
    cancellation,
    movements: movements.map((movement) => ({
      ...movement,
      reversed: reversed.has(movement.id),
      reconciledDate: movement.reconciledDate <= reference ? movement.reconciledDate : null,
      reconciledBy: movement.reconciledDate <= reference ? movement.reconciledBy : null,
    })).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)),
  };
}

export function getTitle(finance, id, reference = localDate()) {
  const title = finance.titles.find((entry) => entry.id === id && entry.issuedDate <= reference);
  if (title) return viewTitle(title, movementsByTitle(finance, reference).get(id) ?? [], reference, titleCancellations(finance, reference).get(id));
  return undefined;
}

export function hasActiveTitle(finance, { clientId, serviceId }, reference = localDate()) {
  const cancellations = titleCancellations(finance, reference);
  return finance.titles.some(title => title.clientId === clientId && (!serviceId || title.serviceId === serviceId)
    && title.issuedDate <= reference && !cancellations.has(title.id));
}

const agingGroups = [
  ['upcoming', 'A vencer'],
  ['up-to-15', 'Até 15 dias'],
  ['16-to-30', '16 a 30 dias'],
  ['over-30', 'Mais de 30 dias'],
];

function agingKey(title, reference) {
  const elapsed = (Date.parse(reference) - Date.parse(title.dueDate)) / day;
  if (elapsed <= 0) return 'upcoming';
  if (elapsed <= 15) return 'up-to-15';
  return elapsed <= 30 ? '16-to-30' : 'over-30';
}

function fitsProjection(title, reference, projectionEnd) {
  const expected = title.expectedDate >= reference ? title.expectedDate : title.dueDate;
  return title.remaining > 0 && inRange(expected, reference, projectionEnd);
}

function metricAmount(title, filters) {
  const { metric, accountId, start, end, reference, projectionEnd } = filters;
  const movementFits = (movement) => matchAccount(movement.accountId, accountId) && (metric === 'balance' || inRange(movement.date, start, end));
  switch (metric) {
    case 'received':
      return title.direction === 'receber' && movementSum(title.movements.filter(movementFits));
    case 'paid':
      return title.direction === 'pagar' && movementSum(title.movements.filter(movementFits));
    case 'balance':
      return movementSum(title.movements.filter(movementFits)) * (title.direction === 'receber' ? 1 : -1);
    default:
      break;
  }

  if (!matchAccount(title.accountId, accountId)) return 0;
  switch (metric) {
    case 'receivable': return title.direction === 'receber' && title.remaining;
    case 'payable': return title.direction === 'pagar' && title.remaining;
    case 'overdue': return title.overdue && title.remaining;
    case 'overdueReceivable': return title.overdue && title.direction === 'receber' && title.remaining;
    case 'overduePayable': return title.overdue && title.direction === 'pagar' && title.remaining;
    case 'projected': return fitsProjection(title, reference, projectionEnd) && title.remaining;
    case 'projectionIn': return title.direction === 'receber' && fitsProjection(title, reference, projectionEnd) && title.remaining;
    case 'projectionOut': return title.direction === 'pagar' && fitsProjection(title, reference, projectionEnd) && title.remaining;
    default: return 0;
  }
}

function clientCollectionOwner(client) {
  return String(client?.collectionOwner ?? '').trim();
}

function matchesCollectionOwner(title, collectionOwner, clientMap) {
  if (!collectionOwner || collectionOwner === 'all') return true;
  const owner = title.clientId ? clientCollectionOwner(clientMap.get(title.clientId)) : '';
  if (collectionOwner === UNASSIGNED_COLLECTION_OWNER) return !owner;
  return textKey(owner) === textKey(collectionOwner);
}

export function listTitles(finance, filters = {}) {
  const {
    direction, clientId, serviceId, category, status, start, end, accountId, metric,
    collectionOwner, clients,
    reference = localDate(), projectionEnd = addDays(reference, 30),
  } = filters;
  const query = textKey(filters.query);
  const clientMap = collectionOwner && collectionOwner !== 'all'
    ? new Map((clients ?? []).map((client) => [client.id, client]))
    : null;
  const movementIndex = movementsByTitle(finance, reference);
  const cancellations = titleCancellations(finance, reference);
  return finance.titles.filter((title) => title.issuedDate <= reference
    && (!direction || direction === 'all' || title.direction === direction)
    && (!clientId || title.clientId === clientId)
    && (!serviceId || title.serviceId === serviceId)
    && (!category || category === 'all' || title.category === category)
    && (!clientMap || matchesCollectionOwner(title, collectionOwner, clientMap))
    && (!query || textKey(`${title.id} ${title.party} ${title.description} ${title.category}`).includes(query))
    && (metric || (matchAccount(title.accountId, accountId) && inRange(title.dueDate, start, end))))
    .map((title) => viewTitle(title, movementIndex.get(title.id) ?? [], reference, cancellations.get(title.id)))
    .filter((title) => (!status || status === 'all' || title.status === status || (status === 'parcial' && title.partial) || (status === 'em-aberto' && title.remaining > 0))
      && (!filters.agingKey || (title.direction === 'receber' && title.remaining > 0 && agingKey(title, reference) === filters.agingKey)))
    .map((title) => metric ? { ...title, filterAmount: metricAmount(title, { metric, accountId, start, end, reference, projectionEnd }) || 0 } : title)
    .filter((title) => !metric || title.filterAmount !== 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || b.id.localeCompare(a.id));
}

export function listMovements(finance, filters = {}) {
  const { start, end, reference = localDate(), accountId, direction, clientId, serviceId, collectionOwner, clients } = filters;
  const query = textKey(filters.query);
  const clientMap = collectionOwner && collectionOwner !== 'all'
    ? new Map((clients ?? []).map((client) => [client.id, client]))
    : null;
  const titleIndex = new Map(finance.titles.map((title) => [title.id, title]));
  const reversed = new Set(finance.settlements.filter((movement) => movement.kind === 'reversal' && movement.date <= reference).map((movement) => movement.originalId));
  return finance.settlements.filter((movement) => movement.date <= reference && inRange(movement.date, start, end) && matchAccount(movement.accountId, accountId))
    .map((movement) => {
      const title = titleIndex.get(movement.titleId);
      return {
        ...movement,
        description: title.description,
        party: title.party,
        direction: title.direction,
        title,
        reversed: reversed.has(movement.id),
        reconciledDate: movement.reconciledDate <= reference ? movement.reconciledDate : null,
        reconciledBy: movement.reconciledDate <= reference ? movement.reconciledBy : null,
      };
    })
    .filter((movement) => (!direction || direction === 'all' || movement.direction === direction)
      && (!clientId || movement.title.clientId === clientId)
      && (!serviceId || movement.title.serviceId === serviceId)
      && (!clientMap || matchesCollectionOwner(movement.title, collectionOwner, clientMap))
      && (!query || textKey(`${movement.titleId} ${movement.description} ${movement.party} ${movement.author} ${movement.reason ?? ''}`).includes(query)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
}

export function collectionOwnerOptions(clients = [], extraNames = []) {
  const seen = new Map();
  for (const name of [...clients.map(clientCollectionOwner), ...extraNames.map((item) => String(item ?? '').trim())]) {
    if (!name) continue;
    const key = textKey(name);
    if (!seen.has(key)) seen.set(key, name);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

export function collectionOwnerSummary(finance, clients = [], filters = {}) {
  const { reference = localDate(), accountId } = filters;
  const month = monthRange(reference);
  const start = filters.start || month.start;
  const end = filters.end || month.end;
  const clientMap = new Map(clients.map((client) => [client.id, client]));
  const buckets = new Map();

  function ensureBucket(rawOwner) {
    const trimmed = String(rawOwner ?? '').trim();
    const assigned = Boolean(trimmed);
    const key = assigned ? textKey(trimmed) : UNASSIGNED_COLLECTION_OWNER;
    if (!buckets.has(key)) {
      buckets.set(key, {
        key: assigned ? trimmed : UNASSIGNED_COLLECTION_OWNER,
        label: assigned ? trimmed : 'Sem responsável',
        assigned,
        clientCount: 0,
        openCount: 0,
        overdueCount: 0,
        received: 0,
        receivable: 0,
        upcoming: 0,
        overdue: 0,
      });
    }
    return buckets.get(key);
  }

  for (const client of clients) {
    if (client.status === 'archived') continue;
    const owner = clientCollectionOwner(client);
    if (owner) ensureBucket(owner).clientCount += 1;
  }

  for (const title of listTitles(finance, { reference, accountId, direction: 'receber', status: 'em-aberto' })) {
    const owner = title.clientId ? clientCollectionOwner(clientMap.get(title.clientId)) : '';
    const entry = ensureBucket(owner);
    entry.receivable += title.remaining;
    entry.openCount += 1;
    if (title.overdue) {
      entry.overdue += title.remaining;
      entry.overdueCount += 1;
    } else {
      entry.upcoming += title.remaining;
    }
  }

  for (const movement of listMovements(finance, { reference, accountId, direction: 'receber', start, end })) {
    const owner = movement.title.clientId ? clientCollectionOwner(clientMap.get(movement.title.clientId)) : '';
    const entry = ensureBucket(owner);
    entry.received += signedAmount(movement);
  }

  const unassigned = buckets.get(UNASSIGNED_COLLECTION_OWNER);
  if (unassigned && unassigned.received === 0 && unassigned.receivable === 0 && unassigned.overdue === 0) {
    buckets.delete(UNASSIGNED_COLLECTION_OWNER);
  }

  return [...buckets.values()].sort((a, b) => {
    if (a.assigned !== b.assigned) return a.assigned ? -1 : 1;
    return b.overdue - a.overdue || b.receivable - a.receivable || a.label.localeCompare(b.label, 'pt-BR');
  });
}

export function companyFinanceSummary(finance, clientId, reference = localDate()) {
  const filters = { clientId, direction: 'receber', reference };
  const open = listTitles(finance, { ...filters, status: 'em-aberto' });
  const latest = listMovements(finance, filters).find(entry => entry.kind === 'settlement' && !entry.reversed);
  return {
    outstanding: open.reduce((total, title) => total + title.remaining, 0),
    overdue: open.reduce((total, title) => total + (title.overdue ? title.remaining : 0), 0),
    next: open.find(title => !title.overdue),
    latest,
  };
}

export function resolveBillingPayer(clients, clientId) {
  const byId = new Map(clients.map(client => [client.id, client]));
  const visited = new Set();
  let client = byId.get(clientId);
  while (client && client.status !== 'archived' && !visited.has(client.id)) {
    if (!client.billingCompanyId) return client;
    visited.add(client.id);
    client = byId.get(client.billingCompanyId);
  }
  return undefined;
}

export function listAudit(finance, filters = {}) {
  const { start, end, reference = localDate() } = filters;
  const query = textKey(filters.query);
  const titles = new Map(finance.titles.map((title) => [title.id, title]));
  return finance.audit.filter((entry) => entry.date <= reference && inRange(entry.date, start, end))
    .map((entry) => ({ ...entry, description: titles.get(entry.titleId)?.description ?? '', party: titles.get(entry.titleId)?.party ?? '' }))
    .filter((entry) => !query || textKey(`${entry.titleId} ${entry.description} ${entry.party} ${entry.author} ${entry.reason ?? ''}`).includes(query))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
}

function realizedTotals(movements, start, end) {
  const totals = { received: 0, paid: 0 };
  for (const movement of movements) {
    if (!inRange(movement.date, start, end)) continue;
    const key = movement.direction === 'receber' ? 'received' : 'paid';
    totals[key] += signedAmount(movement);
  }
  return totals;
}

function comparisonRange(start, end) {
  const month = monthRange(start);
  if (start === month.start && end === month.end) return monthRange(start, -1);
  const length = (Date.parse(end) - Date.parse(start)) / day + 1;
  return { start: addDays(start, -length), end: addDays(start, -1) };
}

export function financeOverview(finance, filters = {}) {
  const { reference = localDate(), accountId, projectionEnd = addDays(reference, 30) } = filters;
  const month = monthRange(reference);
  const start = filters.start || month.start;
  const end = filters.end || month.end;
  const accountMovements = listMovements(finance, { reference, accountId });
  const accounts = finance.accounts.filter((account) => matchAccount(account.id, accountId) && account.openingDate <= reference);
  const openingBalance = accounts.length && accounts.every((account) => Number.isSafeInteger(account.openingBalance))
    ? accounts.reduce((total, account) => total + account.openingBalance, 0)
    : null;
  const allTime = realizedTotals(accountMovements);
  const balance = openingBalance == null ? null : openingBalance + allTime.received - allTime.paid;
  const { received, paid } = realizedTotals(accountMovements, start, end);
  const previous = comparisonRange(start, end);
  const { received: previousReceived, paid: previousPaid } = realizedTotals(accountMovements, previous.start, previous.end);
  const pending = listTitles(finance, { reference, accountId, status: 'em-aberto' });
  const sum = (titles) => titles.reduce((total, title) => total + title.remaining, 0);
  const openReceivables = pending.filter((title) => title.direction === 'receber');
  const openPayables = pending.filter((title) => title.direction === 'pagar');
  const overdueReceivables = openReceivables.filter((title) => title.overdue);
  const overduePayables = openPayables.filter((title) => title.overdue);
  const projectionIn = sum(openReceivables.filter((title) => fitsProjection(title, reference, projectionEnd)));
  const projectionOut = sum(openPayables.filter((title) => fitsProjection(title, reference, projectionEnd)));
  const overdueReceivable = sum(overdueReceivables);
  const overduePayable = sum(overduePayables);

  const series = Array.from({ length: 6 }, (_, index) => {
    const period = monthRange(end > reference ? reference : end, index - 5);
    return {
      key: period.start.slice(0, 7),
      label: monthFormatter.format(new Date(period.start)).replace('.', ''),
      ...realizedTotals(accountMovements, period.start, period.end),
    };
  });
  const composition = categories.receber.map((category) => {
    const matching = accountMovements.filter((movement) => movement.direction === 'receber' && movement.title.category === category && inRange(movement.date, start, end));
    return { key: category, label: category, value: movementSum(matching), count: new Set(matching.map((movement) => movement.titleId)).size };
  }).filter((entry) => entry.value !== 0).sort((a, b) => b.value - a.value);
  const aging = agingGroups.map(([key, label]) => {
    const matching = openReceivables.filter((title) => agingKey(title, reference) === key);
    return { key, label, value: sum(matching), count: matching.length };
  });

  return {
    balance, openingBalance, received, paid, previousReceived, previousPaid,
    receivable: sum(openReceivables), payable: sum(openPayables),
    overdue: overdueReceivable + overduePayable, overdueReceivable, overduePayable,
    projected: balance == null ? null : balance + projectionIn - projectionOut,
    projectionIn, projectionOut, projectionEnd, series, composition, aging,
    counts: {
      receivable: openReceivables.length, payable: openPayables.length,
      dueOnReference: pending.filter(title => title.dueDate === reference).length,
      overdue: overdueReceivables.length + overduePayables.length,
      overdueReceivable: overdueReceivables.length, overduePayable: overduePayables.length,
    },
  };
}

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function audit(finance, action, titleId, entity, reason = '', replacementTitleId) {
  finance.audit.push({
    id: newId(), action, titleId, movementId: action.startsWith('settlement-') ? entity.id : null,
    ...(replacementTitleId ? { replacementTitleId } : {}),
    date: entity.date || entity.issuedDate, createdAt: new Date().toISOString(),
    author: entity.author || demoAuthor, reason, requestId: entity.requestId || null,
  });
}

function repeatRequest(finance, requestId) {
  return requestId && finance.audit.some((entry) => entry.requestId === requestId);
}

export function createAccount(finance, { name, openingDate, openingBalance }) {
  name = String(name ?? '').trim();
  if (!name || name.length > 100) throw new Error('Informe um nome de conta com até 100 caracteres.');
  if (!isDate(openingDate) || openingDate > localDate()) throw new Error('Informe uma data de abertura até hoje.');
  if (openingBalance !== null && !Number.isSafeInteger(openingBalance)) throw new Error('Confira o saldo inicial.');
  if (finance.accounts.some(account => textKey(account.name) === textKey(name))) throw new Error('Já existe uma conta com esse nome.');
  const account = { id: newId(), name, openingDate, openingBalance };
  finance.accounts.push(account);
  return account;
}

export function createTitle(finance, input, replacesId, availableCategories = categories) {
  const description = String(input.description ?? '').trim();
  const party = String(input.party ?? '').trim();
  const { direction, amount, category, dueDate, accountId, requestId } = input;
  const issuedDate = input.issuedDate || localDate();
  const expectedDate = input.expectedDate || null;
  if (repeatRequest(finance, requestId)) throw new Error('Este lançamento já foi registrado.');
  if (!description || !party) throw new Error('Informe a descrição e o cliente ou fornecedor.');
  if (!Object.hasOwn(availableCategories, direction) || !availableCategories[direction].includes(category)) throw new Error('Selecione uma categoria válida.');
  if (!amountIsValid(amount)) throw new Error('Informe um valor maior que zero.');
  if (!isDate(dueDate) || !isDate(issuedDate) || issuedDate > localDate() || (expectedDate && !isDate(expectedDate))) throw new Error('Confira as datas do lançamento.');
  if (input.competence && !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.competence)) throw new Error('Informe uma competência válida.');
  if (!finance.accounts.some((account) => account.id === accountId)) throw new Error('Selecione uma conta válida.');
  const cancelled = titleCancellations(finance, issuedDate);
  const duplicate = finance.titles.some((title) => title.id !== replacesId && !cancelled.has(title.id)
    && title.direction === direction && title.amount === amount && title.dueDate === dueDate
    && title.accountId === accountId && textKey(title.party) === textKey(party) && textKey(title.description) === textKey(description));
  if (duplicate) throw new Error('Já existe um lançamento com esses mesmos dados.');

  const sequence = finance.titles.reduce((maximum, title) => /^sl-\d+$/.test(title.id)
    ? Math.max(maximum, Number(title.id.slice(3))) : maximum, 1048);
  const title = {
    id: `sl-${sequence + 1}`, direction, description, party, partyDocument: input.partyDocument || null, category, dueDate, issuedDate,
    competence: input.competence || dueDate.slice(0, 7), amount, accountId, expectedDate,
    clientId: input.clientId || null, serviceId: input.serviceId || null,
    origin: 'Manual', author: input.author || demoAuthor, requestId: requestId || null,
  };
  finance.titles.push(title);
  audit(finance, 'title-created', title.id, title);
  return title;
}

export function titleForCorrection(finance, id, date = localDate()) {
  const title = getTitle(finance, id, date);
  if (!title) throw new Error('Lançamento não encontrado.');
  if (title.cancellation) throw new Error('Este lançamento já foi cancelado.');
  if (title.settled > 0 || finance.settlements.some(movement => movement.titleId === id && movement.date > date)) {
    throw new Error('Estorne todas as baixas antes de corrigir ou cancelar este lançamento.');
  }
  return title;
}

export function correctTitle(finance, id, { reason, author, requestId }, replacement, availableCategories = categories) {
  const date = localDate();
  titleForCorrection(finance, id, date);
  if (repeatRequest(finance, requestId)) throw new Error('Esta correção já foi registrada.');
  reason = String(reason ?? '').trim();
  if (!reason || reason.length > 250) throw new Error('Informe o motivo da correção em até 250 caracteres.');
  const newTitle = replacement ? createTitle(finance, { ...replacement, author, issuedDate: date, requestId: null }, id, availableCategories) : null;
  audit(finance, 'title-cancelled', id, { date, author, requestId }, reason, newTitle?.id);
  return newTitle;
}

export function canDeleteTitle(finance, id) {
  if (!finance.titles.some((entry) => entry.id === id)) return false;
  const movements = finance.settlements.filter((movement) => movement.titleId === id);
  const reversedIds = new Set(movements.filter((movement) => movement.kind === 'reversal').map((movement) => movement.originalId));
  return !movements.some((movement) => movement.kind === 'settlement' && !reversedIds.has(movement.id));
}

export function deleteTitle(finance, id) {
  const index = finance.titles.findIndex((entry) => entry.id === id);
  if (index === -1) throw new Error('Lançamento não encontrado.');
  if (!canDeleteTitle(finance, id)) {
    throw new Error('Estorne todas as baixas ativas antes de excluir este lançamento.');
  }
  const [removed] = finance.titles.splice(index, 1);
  finance.settlements = finance.settlements.filter((movement) => movement.titleId !== id);
  finance.audit = finance.audit
    .filter((entry) => entry.titleId !== id)
    .map((entry) => {
      if (entry.replacementTitleId !== id) return entry;
      const cleaned = { ...entry };
      delete cleaned.replacementTitleId;
      return cleaned;
    });
  if (Array.isArray(finance.collectionEvents)) {
    finance.collectionEvents = finance.collectionEvents.filter((event) => event.titleId !== id);
  }
  return removed;
}

export function recordSettlement(finance, id, input) {
  const title = finance.titles.find((entry) => entry.id === id);
  const { date, amount, accountId, requestId } = input;
  const account = finance.accounts.find((entry) => entry.id === accountId);
  if (!title) throw new Error('Lançamento não encontrado.');
  if (titleCancellations(finance, localDate()).has(id)) throw new Error('Este lançamento foi cancelado.');
  if (repeatRequest(finance, requestId)) throw new Error('Esta baixa já foi registrada.');
  if (!account) throw new Error('Selecione a conta da movimentação.');
  if (!amountIsValid(amount)) throw new Error('Informe um valor maior que zero.');
  if (!isDate(date) || date < title.issuedDate || date < account.openingDate || date > localDate()) throw new Error('A data efetiva deve estar entre a emissão do título e hoje, respeitando a abertura da conta.');

  const existing = finance.settlements.filter((movement) => movement.titleId === id);
  const reversedIds = new Set(existing.filter((movement) => movement.kind === 'reversal').map((movement) => movement.originalId));
  if (existing.some((movement) => movement.kind === 'settlement' && !reversedIds.has(movement.id)
      && movement.date === date && movement.amount === amount && movement.accountId === accountId)) {
    throw new Error('Já existe uma baixa ativa com a mesma data, conta e valor.');
  }
  const dates = new Set([date, ...existing.map((movement) => movement.date).filter((movementDate) => movementDate > date)]);
  const exceedsRemaining = [...dates].some((candidate) => amount + movementSum(existing.filter((movement) => movement.date <= candidate)) > title.amount);
  if (exceedsRemaining) throw new Error('O valor excede o saldo em aberto na data informada ou em uma baixa posterior.');

  const movement = {
    id: newId(), titleId: id, kind: 'settlement', date, amount, accountId,
    author: input.author || demoAuthor, originalId: null, reason: null,
    createdAt: new Date().toISOString(), requestId: requestId || null,
  };
  finance.settlements.push(movement);
  audit(finance, 'settlement-created', id, movement);
  return movement;
}

export function reverseSettlement(finance, settlementId, input) {
  const original = finance.settlements.find((movement) => movement.id === settlementId && movement.kind === 'settlement');
  const { date, requestId } = input;
  const reason = String(input.reason ?? '').trim();
  if (!original) throw new Error('Baixa não encontrada.');
  if (repeatRequest(finance, requestId) || finance.settlements.some((movement) => movement.originalId === settlementId)) throw new Error('Esta baixa já foi estornada.');
  if (!isDate(date) || date < original.date || date > localDate()) throw new Error('Informe uma data de estorno entre a baixa original e hoje.');
  if (!reason) throw new Error('Informe o motivo do estorno.');
  const reversal = {
    id: newId(), titleId: original.titleId, kind: 'reversal', date, amount: original.amount,
    accountId: original.accountId, author: input.author || demoAuthor, originalId: original.id, reason,
    createdAt: new Date().toISOString(), requestId: requestId || null,
  };
  finance.settlements.push(reversal);
  audit(finance, 'settlement-reversed', original.titleId, reversal, reason);
  return reversal;
}

export function reconcileSettlement(finance, settlementId, input) {
  const original = finance.settlements.find((movement) => movement.id === settlementId && movement.kind === 'settlement');
  const { date, requestId } = input;
  if (!original) throw new Error('Baixa não encontrada.');
  if (repeatRequest(finance, requestId) || original.reconciledDate) throw new Error('Esta baixa já foi conferida.');
  if (finance.settlements.some((movement) => movement.originalId === settlementId)) throw new Error('Esta baixa foi estornada.');
  if (!isDate(date) || date < original.date || date > localDate()) throw new Error('Informe uma data de conferência entre a baixa original e hoje.');
  original.reconciledDate = date;
  original.reconciledBy = input.author || demoAuthor;
  audit(finance, 'settlement-reconciled', original.titleId, { ...original, date, author: original.reconciledBy, requestId });
  return original;
}

export function createFinanceDemo(today = localDate()) {
  const openingDate = monthRange(today, -6).start;
  const finance = {
    accounts: [
      { id: 'principal', name: 'Conta principal', openingBalance: 165_000, openingDate },
      { id: 'operacional', name: 'Conta operacional', openingBalance: 85_000, openingDate },
      { id: 'caixa', name: 'Caixa do escritório', openingBalance: 50_000, openingDate },
    ],
    titles: [], settlements: [],
    collectionEvents: /** @type {import('./collections.js').CollectionEvent[]} */ ([]),
    audit: /** @type {{ id: string, action: string, titleId: string, movementId: string | null, date: string,
      createdAt: string, author: string, reason: string, replacementTitleId?: string, requestId?: string | null }[]} */ ([]),
  };
  const parties = {
    horizonte: 'Horizonte Studio', lumina: 'Lumina Clínica', vertice: 'Vértice Engenharia',
    aurora: 'Aurora Arquitetura', 'flor-de-sal': 'Flor de Sal Cafés', nexo: 'Nexo Digital',
    'vila-verde': 'Vila Verde Empório', 'campo-norte': 'Campo Norte Consultoria',
    'casa-oliva': 'Casa Oliva Design', movimento: 'Movimento Pilates',
    brisa: 'Brisa Criativa', 'atelier-cedro': 'Ateliê Cedro',
  };
  let sequence = 1000;
  function seed(input) {
    const dueDate = input.dueDate;
    const issuedDate = input.issuedDate || (dueDate < today ? addDays(dueDate, -8) : addDays(today, -12));
    const id = input.id || `sl-${++sequence}`;
    const title = {
      id, direction: input.direction || 'receber', description: input.description,
      party: input.party || parties[input.clientId], category: input.category || 'Honorários contábeis',
      amount: input.amount, accountId: input.accountId || 'principal', dueDate, issuedDate,
      competence: dueDate.slice(0, 7), expectedDate: input.expectedDate || null,
      clientId: input.clientId || null, serviceId: input.serviceId || null, origin: 'Demonstração', author: demoAuthor,
    };
    finance.titles.push(title);
    const entryTime = `${issuedDate}T09:00:00.000Z`;
    finance.audit.push({ id: `evento-${id}`, action: 'title-created', titleId: id, movementId: null, date: issuedDate, createdAt: entryTime, author: demoAuthor, reason: '' });
    if (input.effectiveDate) {
      const movement = {
        id: `baixa-${id}`, titleId: id, kind: 'settlement', date: input.effectiveDate,
        amount: input.paidAmount ?? title.amount, accountId: title.accountId, author: demoAuthor,
        originalId: null, reason: null, createdAt: `${input.effectiveDate}T13:00:00.000Z`,
        reconciledDate: input.checked ? input.effectiveDate : null, reconciledBy: input.checked ? demoAuthor : null,
      };
      finance.settlements.push(movement);
      finance.audit.push({ id: `evento-${movement.id}`, action: 'settlement-created', titleId: id, movementId: movement.id, date: movement.date, createdAt: movement.createdAt, author: demoAuthor, reason: '' });
      if (input.checked) {
        finance.audit.push({ id: `conferencia-${movement.id}`, action: 'settlement-reconciled', titleId: id, movementId: movement.id, date: movement.date, createdAt: `${movement.date}T15:00:00.000Z`, author: demoAuthor, reason: '' });
      }
    }
  }

  const historical = [[630_000, 410_000], [790_000, 470_000], [700_000, 520_000], [925_000, 580_000], [1_080_000, 660_000]];
  historical.forEach(([revenue, expense], index) => {
    const period = monthRange(today, index - 5);
    const first = addDays(period.start, 4);
    const second = addDays(period.start, 12);
    const third = addDays(period.start, 19);
    seed({ clientId: 'lumina', description: 'Honorários da competência', amount: Math.round(revenue * .56), dueDate: first, effectiveDate: first, checked: true });
    seed({ clientId: 'vertice', description: 'Honorários da competência', amount: revenue - Math.round(revenue * .56), dueDate: second, effectiveDate: second, checked: true });
    seed({ direction: 'pagar', party: 'Centro Empresarial Sol', description: 'Locação e manutenção do escritório', category: 'Locação', amount: expense, dueDate: third, effectiveDate: third, checked: true, accountId: 'operacional' });
  });

  const firstOfMonth = monthRange(today).start;
  const thisMonth = (daysAgo) => addDays(today, -daysAgo) < firstOfMonth ? firstOfMonth : addDays(today, -daysAgo);
  seed({ id: 'sl-1048', clientId: 'horizonte', serviceId: 'abertura-horizonte', description: 'Abertura de empresa', category: 'Abertura de empresa', amount: 100_000, paidAmount: 80_000, dueDate: addDays(today, -6), effectiveDate: thisMonth(4), issuedDate: addDays(today, -20) });
  seed({ clientId: 'lumina', description: 'Honorários da competência', amount: 486_000, dueDate: thisMonth(23), effectiveDate: thisMonth(21), checked: true });
  seed({ clientId: 'vertice', description: 'Honorários da competência', amount: 412_000, dueDate: thisMonth(15), effectiveDate: thisMonth(15), checked: true });
  seed({ clientId: 'aurora', description: 'Assessoria fiscal avulsa', category: 'Assessoria fiscal', amount: 185_000, dueDate: thisMonth(9), effectiveDate: thisMonth(7) });
  seed({ clientId: 'movimento', description: 'Renovação de certificado', category: 'Certificado digital', amount: 121_000, dueDate: thisMonth(4), effectiveDate: thisMonth(2), accountId: 'caixa' });
  seed({ direction: 'pagar', party: 'Centro Empresarial Sol', description: 'Locação do escritório', category: 'Locação', amount: 385_000, dueDate: thisMonth(26), effectiveDate: thisMonth(25), checked: true, accountId: 'operacional' });
  seed({ direction: 'pagar', party: 'Plataforma Arquiva', description: 'Licenças contábeis', category: 'Sistemas e licenças', amount: 152_000, dueDate: thisMonth(10), effectiveDate: thisMonth(8), accountId: 'operacional' });
  seed({ direction: 'pagar', party: 'Estúdio Horizonte Sul', description: 'Serviços de comunicação', category: 'Marketing', amount: 173_000, dueDate: thisMonth(6), effectiveDate: thisMonth(5), accountId: 'principal' });

  seed({ clientId: 'flor-de-sal', description: 'Honorários da competência', amount: 185_000, dueDate: addDays(today, 1) });
  seed({ clientId: 'nexo', description: 'Honorários da competência', amount: 220_000, dueDate: addDays(today, 7) });
  seed({ clientId: 'vila-verde', description: 'Alteração contratual', category: 'Alteração cadastral', amount: 135_000, dueDate: addDays(today, 13), accountId: 'operacional' });
  seed({ clientId: 'campo-norte', description: 'Endereço fiscal mensal', category: 'Endereço fiscal', amount: 65_000, dueDate: addDays(today, 19), accountId: 'operacional' });
  seed({ clientId: 'casa-oliva', description: 'Honorários da competência', amount: 142_000, dueDate: addDays(today, -11), expectedDate: addDays(today, 6) });
  seed({ clientId: 'brisa', description: 'Assessoria trabalhista', category: 'Assessoria trabalhista', amount: 118_500, dueDate: addDays(today, -22), accountId: 'operacional' });
  seed({ clientId: 'atelier-cedro', description: 'Honorários da competência', amount: 96_000, dueDate: addDays(today, -38) });
  seed({ direction: 'pagar', party: 'Conecta Fibra', description: 'Internet do escritório', category: 'Internet e telefonia', amount: 38_000, dueDate: addDays(today, 3), accountId: 'operacional' });
  seed({ direction: 'pagar', party: 'Centro Empresarial Sol', description: 'Locação do escritório', category: 'Locação', amount: 385_000, dueDate: addDays(today, 10), accountId: 'operacional' });
  seed({ direction: 'pagar', party: 'Papelaria Savana', description: 'Material de escritório', category: 'Material de escritório', amount: 27_500, dueDate: addDays(today, -3), accountId: 'caixa' });
  return finance;
}
