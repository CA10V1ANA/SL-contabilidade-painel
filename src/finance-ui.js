import {
  canDeleteTitle, categories, collectionOwnerOptions, correctTitle, createAccount, createTitle, getTitle, listAudit,
  listMovements, listTitles, localDate, money, reconcileSettlement, recordSettlement, reverseSettlement, shortDate,
  titleForCorrection, UNASSIGNED_COLLECTION_OWNER,
} from './finance.js';
import { WorkspaceConflict } from './api';
import { notifyAction } from './action-feedback.js';
import { collectionSection, mountAttachments, mountCollection } from './finance-followup-ui.js';
import { openSettlementReceipt } from './business-documents.js';
import { mountRecurrences } from './recurrences-ui.js';
import { icon } from './icons.js';
import { companyOptionLabel, dateLabel, escapeHtml as e } from './shared.js';

const tabs = [
  ['receivable', 'Cobranças de clientes'],
  ['recurrences', 'Mensalidades'],
  ['payable', 'Contas a pagar'],
  ['activity', 'Movimentações'],
  ['accounts', 'Contas'],
  ['audit', 'Auditoria'],
];

const companyCategories = {
  receber: ['Vendas', 'Serviços', 'Outras receitas'],
  pagar: ['Fornecedores', 'Pessoal', 'Tributos e taxas', 'Locação', 'Sistemas e licenças', 'Despesas administrativas', 'Empréstimo', 'Financiamento', 'Consórcio', 'Outras despesas'],
};

const positions = {
  balance: ['activity', 'Posição do caixa', 'Saldos iniciais e movimentações que compõem o saldo registrado.'],
  received: ['activity', 'Entradas recebidas', 'Recebimentos e estornos pelo dia em que ocorreram.'],
  paid: ['activity', 'Saídas pagas', 'Pagamentos e estornos pelo dia em que ocorreram.'],
  receivable: ['receivable', 'Valores a receber', 'Saldo em aberto das cobranças no recorte selecionado.'],
  payable: ['payable', 'Valores a pagar', 'Saldo em aberto dos compromissos no recorte selecionado.'],
  overdue: ['all', 'Títulos vencidos', 'Cobranças e despesas que ainda têm saldo após o vencimento.'],
  overdueReceivable: ['receivable', 'Cobranças vencidas', 'Cobranças com saldo em aberto após o vencimento.'],
  overduePayable: ['payable', 'Despesas vencidas', 'Despesas com saldo em aberto após o vencimento.'],
  projected: ['all', 'Projeção do caixa', 'Títulos em aberto com previsão no horizonte selecionado.'],
  projectionIn: ['receivable', 'Entradas previstas', 'Cobranças com previsão de recebimento no horizonte selecionado.'],
  projectionOut: ['payable', 'Saídas previstas', 'Despesas com previsão de pagamento no horizonte selecionado.'],
};

const agingLabels = {
  upcoming: 'A vencer',
  'up-to-15': 'Até 15 dias de atraso',
  '16-to-30': 'De 16 a 30 dias de atraso',
  'over-30': 'Mais de 30 dias de atraso',
};

const actionLabels = {
  'title-created': 'Lançamento criado',
  'title-cancelled': 'Lançamento cancelado',
  'settlement-created': 'Baixa registrada',
  'settlement-reversed': 'Estorno registrado',
  'settlement-reconciled': 'Baixa conferida',
};

const promptedRoutes = new WeakSet();
const retainedScopes = new WeakMap();

function option(value, label, selected = '') {
  return `<option value="${e(value)}"${value === selected ? ' selected' : ''}>${e(label)}</option>`;
}

function badge(label, theme) {
  return `<span class="fin-badge fin-badge--${theme}">${e(label)}</span>`;
}

function titleStatus(title) {
  if (title.cancellation) return badge(title.cancellation.replacementTitleId ? 'Substituído' : 'Cancelado', 'red');
  if (title.remaining === 0) return badge(title.direction === 'receber' ? 'Recebido' : 'Pago', 'green');
  const badges = [];
  if (title.overdue) badges.push(badge('Vencido', 'red'));
  if (title.partial) badges.push(badge('Parcial', 'blue'));
  return badges.join('') || badge('Em aberto', 'gold');
}

function cellAmount(cents, strong = false) {
  return `<td class="fin-num${strong ? ' fin-num--strong' : ''}">${money(cents)}</td>`;
}

function empty(text) {
  return `<div class="fin-empty">${icon('search', 24)}<strong>Nenhum registro encontrado</strong><p>${e(text)}</p></div>`;
}

function table(headers, rows, label = 'Lista de registros financeiros') {
  return `<div class="fin-table-scroll" tabindex="0" role="region" aria-label="${e(label)}"><table class="fin-table"><thead><tr>${headers.map(([label, numeric]) => `<th scope="col"${numeric ? ' class="fin-num"' : ''}>${label}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function accountOptions(finance, selected = '') {
  return finance.accounts.map(account => option(account.id, account.name, selected)).join('');
}

function amountInCents(raw, signed = false) {
  const input = String(raw).trim();
  if (signed && !input) return null;
  const negative = signed && input.startsWith('-');
  const amount = negative ? input.slice(1) : input;
  const grouped = /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/;
  const decimal = /^\d+([,.]\d{1,2})?$/;
  if (!grouped.test(amount) && !decimal.test(amount)) throw new Error('Informe um valor válido, como 150,00.');
  const normalized = grouped.test(amount) ? amount.replaceAll('.', '').replace(',', '.') : amount.replace(',', '.');
  const [whole, fraction = ''] = normalized.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) throw new Error('Informe um valor menor.');
  if (!signed && cents <= 0) throw new Error('Informe um valor maior que zero.');
  return negative && cents ? -cents : cents;
}

function inputAmount(cents) {
  return (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function requestToken() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function searchKey(value) {
  return String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
}

function formatDueDate(isoDate, reference) {
  if (!isoDate) return '—';
  if (isoDate.slice(0, 4) === reference.slice(0, 4)) return shortDate(isoDate);
  return dateLabel(isoDate, { day: '2-digit', month: 'short', year: 'numeric' }).replaceAll('.', '');
}

function renderTitles(titles, { canWrite, view, projected, finance, clientMap, managed, reference }) {
  if (!titles.length) return empty('Ajuste os filtros ou crie um lançamento para esta lista.');
  const layout = titles.map(title => {
    const id = e(title.id);
    const party = e(title.party);
    const description = e(title.description);
    const owner = !managed && title.direction === 'receber' && title.clientId
      ? String(clientMap.get(title.clientId)?.collectionOwner ?? '').trim() : '';
    const subtitle = owner ? `${description} · Cobrança: ${e(owner)}` : description;
    const payment = title.direction === 'receber' ? 'Registrar recebimento' : 'Registrar pagamento';
    const active = title.remaining > 0 && canWrite;
    const deletable = canWrite && canDeleteTitle(finance, title.id);
    const action = (mobile = false) => `<button type="button" class="button button-secondary fin-small-button" ${active ? 'data-pay' : 'data-title'}="${id}">${active ? payment : 'Ver detalhes'}${mobile ? `<span class="sr-only"> · ${party}</span>` : ''}</button>`;
    const desktopDelete = deletable
      ? `<button type="button" class="fin-icon-button fin-icon-danger" data-delete-title="${id}" title="Excluir lançamento" aria-label="Excluir lançamento · ${party} · ${description}">${icon('trash-2', 16)}</button>`
      : '';
    const mobileDelete = deletable
      ? `<button type="button" class="button button-secondary fin-danger-outline" data-delete-title="${id}">${icon('trash-2', 15)} Excluir<span class="sr-only"> · ${party}</span></button>`
      : '';
    const partyLink = `<button type="button" class="fin-row-link" data-title="${id}">${party}</button>`;
    const badges = `<div class="fin-badges">${titleStatus(title)}</div>`;
    const dueDate = e(formatDueDate(title.dueDate, reference));
    const expected = projected ? `<small>Previsão em ${e(formatDueDate(title.expectedDate || title.dueDate, reference))}</small>` : '';
    const row = `<tr>
      <td>${partyLink}<small>${subtitle}</small></td>
      <td>${e(title.category)}${view === 'all' ? `<small>${title.direction === 'receber' ? 'A receber' : 'A pagar'}</small>` : ''}</td>
      <td>${dueDate}${title.overdue ? '<small class="fin-overdue-text">Em atraso</small>' : ''}${expected}</td>
      ${cellAmount(title.amount)}${cellAmount(title.settled)}${cellAmount(title.remaining, true)}
      <td>${badges}</td>
      <td class="fin-row-action"><div class="fin-row-actions">${action()}${desktopDelete}</div></td>
    </tr>`;
    const item = `<li class="fin-title-item">
      <div class="fin-title-identity">${partyLink}<small>${subtitle}</small></div>
      ${badges}
      <dl class="fin-title-facts">
        <div><dt>Vencimento</dt><dd>${dueDate}${expected}</dd></div>
        <div><dt>${view === 'all' ? (title.direction === 'receber' ? 'A receber' : 'A pagar') : 'Em aberto'}</dt><dd>${money(title.remaining)}</dd></div>
      </dl>
      <div class="fin-title-action">${action(true)}${mobileDelete}</div>
    </li>`;
    return { row, item };
  });
  const headings = view === 'receivable' ? ['Cliente / descrição', 'Cobrado', 'Recebido'] : view === 'payable' ? ['Fornecedor / descrição', 'Valor', 'Pago'] : ['Cliente ou fornecedor', 'Valor', 'Liquidado'];
  return `<div class="fin-title-table">${table([[headings[0]], ['Categoria'], ['Vencimento'], [headings[1], true], [headings[2], true], ['Em aberto', true], ['Situação'], ['Ação']], layout.map(entry => entry.row).join(''))}</div>
    <ul class="fin-title-list" role="list" aria-label="Lançamentos financeiros">${layout.map(entry => entry.item).join('')}</ul>`;
}

function movementLabel(entry) {
  if (entry.kind === 'reversal') return 'Estorno';
  return entry.direction === 'receber' ? 'Recebimento' : 'Pagamento';
}

function signedAmount(entry) {
  const positive = (entry.direction === 'receber') === (entry.kind !== 'reversal');
  return Math.abs(entry.amount) * (positive ? 1 : -1);
}

function receiptButton(id) {
  return `<button type="button" class="fin-text-button" data-receipt="${e(id)}">Gerar recibo</button>`;
}

function renderReceipts(entries) {
  if (!entries.length) return empty('Ajuste os filtros ou consulte as cobranças para registrar um recebimento vinculado ao atendimento.');
  return table([['Data efetiva'], ['Cobrança'], ['Recebido', true], ['Recibo']], entries.map(entry => `
    <tr><td>${e(shortDate(entry.date))}</td><td><button class="fin-row-link" type="button" data-title="${e(entry.titleId)}">${e(entry.party)}</button><small>${e(entry.description)}</small></td>${cellAmount(entry.amount, true)}<td>${receiptButton(entry.id)}</td></tr>`).join(''));
}

function renderMovements(finance, entries, canIssueReceipt, showReceipts) {
  if (!entries.length) return empty('Nenhuma baixa ou estorno para os filtros selecionados.');
  const headers = [['Data efetiva'], ['Lançamento'], ['Tipo'], ['Conta'], ['Conferência'], ['Impacto no caixa', true]];
  if (showReceipts) headers.push(['Recibo']);
  return table(headers, entries.map(entry => {
    const account = finance.accounts.find(item => item.id === entry.accountId);
    const status = entry.kind === 'reversal' ? badge('Estorno', 'gold') : entry.reversed ? badge('Estornado', 'red') : entry.reconciledDate ? badge('Conferido', 'green') : badge('A conferir', 'blue');
    return `<tr><td>${e(shortDate(entry.date))}</td><td><button class="fin-row-link" type="button" data-title="${e(entry.titleId)}">${e(entry.party)}</button><small>${e(entry.description)}</small></td><td>${movementLabel(entry)}</td><td>${e(account?.name ?? 'Conta indisponível')}</td><td>${status}</td>${cellAmount(signedAmount(entry), true)}${showReceipts ? `<td>${canIssueReceipt(entry) ? receiptButton(entry.id) : '—'}</td>` : ''}</tr>`;
  }).join(''));
}

function renderAudit(entries) {
  if (!entries.length) return empty('Nenhuma ação corresponde à busca.');
  return table([['Data'], ['Ação'], ['Lançamento'], ['Responsável'], ['Motivo']], entries.map(entry => `
    <tr><td>${e(shortDate(entry.date))}</td><td>${e(actionLabels[entry.action] ?? entry.action)}</td><td><button class="fin-row-link" type="button" data-title="${e(entry.titleId)}">${e(entry.description)}</button></td><td>${e(entry.author)}</td><td>${e(entry.reason || '—')}</td></tr>`).join(''));
}

export function mountFinance(root, ctx) {
  const managed = ctx.managedCompany;
  const shownTabs = managed ? tabs.filter(([key]) => key !== 'recurrences').map(([key, label]) =>
    [key, key === 'receivable' ? 'Contas a receber' : label]) : tabs;
  const availableCategories = managed ? companyCategories : categories;
  const { finance, operations } = ctx.state;
  const clients = operations?.clients ?? [];
  const clientMap = new Map(clients.map(client => [client.id, client]));
  const collectionOwners = !managed ? collectionOwnerOptions(clients) : [];
  const processes = operations?.processes ?? [];
  const sourceFilters = ctx.filters ?? {};
  const retained = retainedScopes.get(sourceFilters);
  let scope = { ...(retained?.scope ?? sourceFilters) };
  let filtersOpen = retained?.filtersOpen ?? false;
  const reference = scope.reference || ctx.reference || localDate();
  const historical = reference < localDate();
  const canWrite = !historical && ctx.canEdit !== false;
  const currentState = () => ctx.getState?.() ?? ctx.state;
  const initialPosition = positions[scope.metric];
  const isReceiptScope = () => !managed && (scope.receipts === true || scope.receipts === 'true');
  let view = retained?.view || (isReceiptScope() ? 'activity' : scope.view || initialPosition?.[0] || 'receivable');
  if (![...shownTabs.map(([key]) => key), 'all'].includes(view)) view = 'receivable';
  const reversedIds = new Set(finance.settlements.filter(entry => entry.kind === 'reversal').map(entry => entry.originalId));
  const canIssueReceipt = entry => !managed && entry?.kind === 'settlement' && !reversedIds.has(entry.id);

  root.innerHTML = `<section class="fin-page">
    <header class="fin-page-heading">
      ${managed ? '<div><h2>Contas e lançamentos</h2></div>' :
        '<div><h1>Financeiro</h1><p>Acompanhe cobranças, despesas e baixas da SL Contabilidade.</p></div>'}
      ${canWrite && finance.accounts.length ? `<button type="button" class="button button-primary" data-new-title>${icon('plus', 18)} Novo lançamento</button>` : ''}
    </header>
    <section class="panel fin-panel" aria-label="Lançamentos financeiros">
      <nav class="fin-tabs" aria-label="Visões financeiras"></nav>
      <div class="fin-view"></div>
    </section>
  </section>`;

  const nav = root.querySelector('.fin-tabs');
  const content = root.querySelector('.fin-view');

  function collectionOwnerSelectOptions(selected = '') {
    const known = new Set(collectionOwners);
    const items = [...collectionOwners];
    if (selected && selected !== UNASSIGNED_COLLECTION_OWNER && !known.has(selected)) items.push(selected);
    return option('', 'Todos os responsáveis', selected)
      + items.map(owner => option(owner, owner, selected)).join('')
      + option(UNASSIGNED_COLLECTION_OWNER, 'Sem responsável', selected);
  }

  function render() {
    const position = positions[scope.metric];
    const agingLabel = agingLabels[scope.agingKey];
    const receipts = isReceiptScope();
    content.classList.toggle('fin-view--receipts', receipts);
    const currentTitle = receipts ? 'Recibos do atendimento' : agingLabel || position?.[1] || shownTabs.find(([key]) => key === view)?.[1] || 'Títulos financeiros';
    const currentNote = receipts ? 'Cada recebimento registrado gera um recibo próprio.'
      : agingLabel ? `Cobranças em aberto na posição de ${shortDate(reference)}.` : position?.[2] ?? `Posição em ${shortDate(reference)}.`;
    const direction = view === 'receivable' ? 'receber' : view === 'payable' ? 'pagar' : '';
    const isTitleList = view === 'receivable' || view === 'payable' || view === 'all';
    const showDates = !scope.metric || scope.metric === 'received' || scope.metric === 'paid';
    const showProjection = ['projected', 'projectionIn', 'projectionOut'].includes(scope.metric);
    const categoryOptions = direction ? availableCategories[direction] : [...new Set(Object.values(availableCategories).flat())];
    const scopedClient = clients.find(client => client.id === scope.clientId);
    const scopedProcess = processes.find(process => process.id === scope.serviceId);
    const supportsOwnerFilter = !managed && (view === 'receivable' || view === 'all' || view === 'activity') && (collectionOwners.length > 0 || Boolean(scope.collectionOwner));
    const showPrimaryOwnerFilter = supportsOwnerFilter && view === 'receivable';
    const scopedOwnerLabel = scope.collectionOwner
      ? (scope.collectionOwner === UNASSIGNED_COLLECTION_OWNER ? 'Sem responsável' : scope.collectionOwner)
      : '';

    nav.innerHTML = shownTabs.map(([key, label]) => `<button type="button" class="fin-tab" data-tab="${key}" aria-pressed="${view === key}">${label}</button>`).join('');
    const newTitle = root.querySelector('[data-new-title]');
    if (newTitle) newTitle.hidden = view === 'recurrences';
    if (view === 'recurrences') {
      content.classList.remove('fin-view--accounts');
      mountRecurrences(content, ctx, { scope, canWrite, amountInCents, inputAmount });
      return;
    }
    if (view === 'accounts') {
      const accountRows = finance.accounts.map(account => `<tr><td><strong>${e(account.name)}</strong></td><td>${e(account.openingDate.split('-').reverse().join('/'))}</td>
        <td class="fin-num">${account.openingBalance == null ? 'Desconhecido' : money(account.openingBalance)}</td></tr>`).join('');
      content.classList.add('fin-view--accounts');
      content.innerHTML = `<header class="fin-section-header"><div><h2>Contas financeiras</h2><p>Cadastre as contas usadas nos lançamentos e o saldo inicial de cada uma.</p></div>
        ${canWrite ? '<button type="button" class="button button-primary" data-new-account>Cadastrar conta</button>' : ''}</header>
        ${accountRows ? table([['Conta'], ['Data de abertura'], ['Saldo inicial', true]], accountRows, 'Contas financeiras')
          : empty(canWrite ? 'Cadastre a primeira conta para começar a lançar.' : 'A equipe financeira ainda não cadastrou contas.')}`;
      return;
    }
    content.classList.remove('fin-view--accounts');
    if (!finance.accounts.length && isTitleList) {
      content.innerHTML = `<div class="fin-empty"><h2>Nenhuma conta cadastrada</h2>
        <p>${canWrite ? 'Cadastre uma conta com a data de abertura e o saldo inicial para criar o primeiro lançamento.' : 'Os lançamentos ficam disponíveis assim que a equipe financeira cadastrar uma conta.'}</p>
        ${canWrite ? '<button type="button" class="button button-primary" data-setup-account>Configurar primeira conta</button>' : ''}</div>`;
      return;
    }
    const secondaryFields = [
      supportsOwnerFilter && !showPrimaryOwnerFilter ? `<label><span>Responsável pela cobrança</span><select name="collectionOwner">${collectionOwnerSelectOptions(scope.collectionOwner)}</select></label>` : '',
      isTitleList ? `<label><span>${direction === 'receber' ? 'Serviço' : 'Categoria'}</span><select name="category">${option('', 'Todas')}${categoryOptions.map(item => option(item, item, scope.category)).join('')}</select></label>` : '',
      view !== 'audit' ? `<label><span>Conta</span><select name="accountId">${option('', 'Todas as contas')}${accountOptions(finance, scope.accountId)}</select></label>` : '',
      showDates ? `<label><span>${isTitleList ? 'Vencimento de' : 'Data inicial'}</span><input type="date" name="start" value="${e(scope.start ?? '')}" aria-label="${isTitleList ? 'Vencimento a partir de' : 'Data inicial'}"></label>
        <label><span>${isTitleList ? 'Vencimento até' : 'Data final'}</span><input type="date" name="end" value="${e(scope.end ?? '')}" aria-describedby="fin-date-error">
        <small id="fin-date-error" class="fin-date-error" role="alert" hidden>A data final precisa ser igual ou posterior à inicial.</small></label>` : '',
    ].join('');
    content.innerHTML = `<header class="fin-section-header">
        <div><h2>${e(currentTitle)}</h2><p>${e(currentNote)}</p></div>
        ${receipts ? '<button type="button" class="button button-secondary fin-small-button" data-service-charges>Ver cobranças do atendimento</button>' :
          scope.metric || scope.agingKey || scope.clientId || scope.serviceId || scope.collectionOwner ? '<button type="button" class="button button-secondary fin-small-button" data-clear-scope>Limpar recorte</button>' : ''}
      </header>
      ${scopedClient || scopedProcess ? `<div class="fin-active-scope">${e(scopedClient?.name ?? '')}${scopedClient && scopedProcess ? ' · ' : ''}${e(scopedProcess?.title ?? '')}</div>` : ''}
      ${scopedOwnerLabel ? `<div class="fin-active-scope">Responsável pela cobrança: <strong>${e(scopedOwnerLabel)}</strong></div>` : ''}
      ${view === 'activity' && scope.category ? `<div class="fin-active-scope">${e(scope.category)}</div>` : ''}
      ${historical ? `<p class="fin-reference">Consulta histórica em ${e(shortDate(reference))}. As baixas ficam disponíveis na posição de hoje.</p>` : ''}
      <form class="fin-filters${showPrimaryOwnerFilter ? ' fin-filters--with-owner' : ''}" aria-label="Filtros de lançamentos">
        <label class="fin-search"><span>Busca</span><span class="fin-input-icon">${icon('search', 17)}<input type="search" name="query" placeholder="Cliente, empresa, descrição ou responsável" value="${e(scope.query ?? '')}"></span></label>
        ${isTitleList ? `<label class="fin-status"><span>Situação</span><select name="status">${option('', 'Todas')}${[['em-aberto','Em aberto'],['parcial','Parcial'],['vencido','Vencido'],['liquidado','Liquidado'],['cancelado','Cancelado ou substituído']].map(([value,label]) => option(value,label,scope.status)).join('')}</select></label>` : ''}
        ${showPrimaryOwnerFilter ? `<label class="fin-owner"><span>Responsável</span><select name="collectionOwner">${collectionOwnerSelectOptions(scope.collectionOwner)}</select></label>` : ''}
        ${secondaryFields ? `<details class="fin-filters-more"${filtersOpen ? ' open' : ''}>
          <summary>${icon('sliders-horizontal', 17)} Mais filtros <span class="fin-filter-count" hidden></span>${icon('chevron-down', 16)}</summary>
          <div class="fin-filters-extra">${secondaryFields}</div>
        </details>` : ''}
      </form>
      <div class="fin-result"></div>`;

    const form = content.querySelector('form');
    const result = content.querySelector('.fin-result');
    const more = form.querySelector('.fin-filters-more');
    const extraControls = [...(more?.querySelectorAll('input, select') ?? [])];
    const filterCount = more?.querySelector('.fin-filter-count');
    const dateError = form.querySelector('#fin-date-error');

    function updateResults() {
      const fields = Object.fromEntries(new FormData(form));
      Object.assign(scope, fields);
      if (filterCount) {
        const count = extraControls.filter(control => control.value && control.value !== 'all').length;
        filterCount.textContent = count === 1 ? '1 ativo' : `${count} ativos`;
        filterCount.hidden = count === 0;
      }
      const filters = {
        ...scope, direction, reference,
        collectionOwner: !managed && view !== 'payable' ? scope.collectionOwner : '',
        clients,
      };
      if (dateError) {
        const invalid = Boolean(scope.start && scope.end && scope.start > scope.end);
        if (invalid && dateError.hidden) more.open = true;
        dateError.hidden = !invalid;
        form.elements.end.setAttribute('aria-invalid', String(invalid));
        if (invalid) {
          result.replaceChildren();
          return;
        }
      }

      let count;
      let summary = '';
      let records;
      if (isTitleList) {
        const query = searchKey(filters.query);
        const titles = listTitles(finance, { ...filters, query: '' }).filter(title => {
          if (!query) return true;
          const client = clientMap.get(title.clientId);
          return searchKey([title.id, title.party, title.description, title.category, client?.name, client?.legalName, client?.collectionOwner].join(' ')).includes(query);
        }).sort((first, second) => {
          const firstClosed = first.remaining === 0;
          const secondClosed = second.remaining === 0;
          if (firstClosed !== secondClosed) return Number(firstClosed) - Number(secondClosed);
          return firstClosed ? second.dueDate.localeCompare(first.dueDate) : first.dueDate.localeCompare(second.dueDate);
        });
        count = titles.length;
        const open = titles.reduce((total, title) => total + title.remaining, 0);
        const overdueTotal = titles.reduce((total, title) => total + (title.overdue ? title.remaining : 0), 0);
        if (scope.metric === 'projected') {
          const incoming = titles.reduce((total, title) => total + (title.direction === 'receber' ? title.remaining : 0), 0);
          summary = `<span>Entradas <strong>${money(incoming)}</strong> · Saídas <strong>${money(open - incoming)}</strong></span>`;
        } else {
          const overduePiece = overdueTotal > 0 && view !== 'payable'
            ? ` · <span class="fin-overdue-summary">Inadimplência <strong>${money(overdueTotal)}</strong></span>`
            : '';
          summary = `<span>${showProjection ? 'Previsto' : 'Em aberto'} <strong>${money(open)}</strong>${overduePiece}</span>`;
        }
        records = renderTitles(titles, { canWrite, view, projected: showProjection, finance, clientMap, managed, reference });
      } else if (receipts) {
        const entries = listMovements(finance, { ...filters, direction: 'receber' }).filter(canIssueReceipt);
        count = entries.length;
        records = renderReceipts(entries);
      } else if (view === 'activity') {
        filters.direction = scope.metric === 'received' ? 'receber' : scope.metric === 'paid' ? 'pagar' : '';
        if (scope.metric === 'balance') {
          delete filters.start;
          delete filters.end;
        }
        const movements = listMovements(finance, filters).filter(movement => !scope.category || movement.title.category === scope.category);
        count = movements.length;
        const total = movements.reduce((amount, item) => amount + signedAmount(item), 0);
        summary = `<span>${scope.metric === 'received' ? 'Recebimentos líquidos' : scope.metric === 'paid' ? 'Pagamentos líquidos' : 'Movimentação líquida'} <strong>${money(scope.metric === 'paid' ? -total : total)}</strong></span>`;
        records = renderMovements(finance, movements, canIssueReceipt, !managed);
        if (scope.metric === 'balance') {
          const accounts = finance.accounts.filter(account => (!scope.accountId || scope.accountId === 'all' || account.id === scope.accountId) && account.openingDate <= reference);
          const opening = accounts.length && accounts.every(account => account.openingBalance != null) ? accounts.reduce((sum, account) => sum + account.openingBalance, 0) : null;
          summary = `<span>Saldo registrado <strong>${opening == null ? 'Desconhecido' : money(opening + total)}</strong></span>`;
          if (accounts.length) records = `<div class="fin-opening">${accounts.map(account => `<span>${e(account.name)} · saldo inicial em ${e(shortDate(account.openingDate))} <strong>${account.openingBalance == null ? 'Desconhecido' : money(account.openingBalance)}</strong></span>`).join('')}</div>${records}`;
        }
      } else {
        const events = listAudit(finance, filters);
        count = events.length;
        records = renderAudit(events);
      }
      result.innerHTML = `<div class="fin-results-meta" role="status"><span>${count} ${count === 1 ? 'registro' : 'registros'}</span>${summary}</div>${records}`;
    }

    form.addEventListener('submit', event => event.preventDefault());
    form.addEventListener('input', updateResults);
    form.addEventListener('change', updateResults);
    more?.addEventListener('toggle', () => {
      if (more.isConnected) filtersOpen = more.open;
    });
    content.querySelector('[data-service-charges]')?.addEventListener('click', () => {
      ctx.navigate('financeiro', { clientId: scope.clientId, serviceId: scope.serviceId });
    });
    content.querySelector('[data-clear-scope]')?.addEventListener('click', () => {
      scope = {};
      filtersOpen = false;
      if (view === 'all') view = 'receivable';
      render();
      content.querySelector('input')?.focus();
    });
    updateResults();
  }

  async function commit(message, write) {
    if (!canWrite) throw new Error('Seu perfil tem acesso de consulta ao financeiro.');
    let saved;
    await ctx.updateState(current => {
      const next = structuredClone(current.finance);
      saved = write(next);
      retainedScopes.set(sourceFilters, { scope: { ...scope }, view, filtersOpen });
      return { ...current, finance: next };
    });
    notifyAction(message);
    return saved;
  }

  function openDialog(title) {
    const previous = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'fin-dialog';
    dialog.setAttribute('aria-labelledby', 'finance-dialog-title');
    dialog.innerHTML = `<header class="fin-dialog-header"><h2 id="finance-dialog-title">${e(title)}</h2><button type="button" class="fin-close" aria-label="Fechar">${icon('x', 21)}</button></header><div class="fin-dialog-body"></div>`;
    dialog.querySelector('.fin-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', event => {
      if (dialog.hasAttribute('aria-busy')) event.preventDefault();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (previous?.isConnected) previous.focus();
      else if (!document.querySelector('dialog[open]')) {
        document.getElementById('conteudo')?.focus({ preventScroll: true });
      }
    });
    (ctx.dialogs ?? root).append(dialog);
    return { dialog, body: dialog.querySelector('.fin-dialog-body') };
  }

  function reviewForm(body, { confirmLabel, fields, review, submit, afterSave }) {
    body.innerHTML = `<form>${fields}<div class="fin-dialog-actions"><button type="button" class="button button-secondary" data-cancel>Cancelar</button><button type="submit" class="button button-primary">Revisar</button></div></form><section class="fin-review" hidden></section>`;
    const dialog = body.closest('dialog');
    const close = dialog.querySelector('.fin-close');
    const form = body.querySelector('form');
    const reviewPane = body.querySelector('.fin-review');
    const showForm = () => {
      reviewPane.hidden = true;
      form.hidden = false;
      form.querySelector('input, select, textarea')?.focus();
    };
    function showReview(conflict = '') {
      let result;
      try {
        result = review(Object.fromEntries(new FormData(form)));
      } catch (error) {
        if (conflict) showForm();
        const message = error instanceof Error ? error.message : 'Confira os dados antes de revisar.';
        notifyAction([conflict, message].filter(Boolean).join(' '), conflict ? 'warning' : 'error');
        return;
      }
      const { values, summary } = result;
      reviewPane.innerHTML = `<h3 tabindex="-1">Confira os dados</h3>
        <dl class="fin-review-list">${summary.map(([label,value]) => `<div><dt>${e(label)}</dt><dd>${e(value)}</dd></div>`).join('')}</dl>
        <div class="fin-dialog-actions"><button type="button" class="button button-secondary" data-back>Voltar</button><button type="button" class="button button-primary" data-confirm>${e(confirmLabel)}</button></div>`;
      reviewPane.hidden = false;
      form.hidden = true;
      reviewPane.querySelector('h3').focus();
      if (conflict) notifyAction(conflict, 'warning');
      const back = reviewPane.querySelector('[data-back]');
      const confirm = reviewPane.querySelector('[data-confirm]');
      back.addEventListener('click', showForm);
      confirm.addEventListener('click', async () => {
        dialog.setAttribute('aria-busy', 'true');
        confirm.style.minInlineSize = `${Math.ceil(confirm.getBoundingClientRect().width)}px`;
        confirm.disabled = back.disabled = close.disabled = true;
        confirm.textContent = 'Salvando…';
        let saved;
        try {
          saved = await submit(values);
        } catch (error) {
          if (error instanceof WorkspaceConflict && error.refreshed) showReview(error.message);
          else notifyAction(error instanceof Error ? error.message : 'Não foi possível salvar. Tente novamente.',
            error instanceof WorkspaceConflict ? 'warning' : 'error');
          return;
        } finally {
          dialog.removeAttribute('aria-busy');
          confirm.disabled = back.disabled = close.disabled = false;
          confirm.textContent = confirmLabel;
          confirm.style.removeProperty('min-inline-size');
        }
        dialog.close();
        afterSave?.(saved);
      });
    }
    form.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
    form.addEventListener('submit', event => {
      event.preventDefault();
      showReview();
    });
    return form;
  }

  function openReceipt(title, settlement) {
    if (!canIssueReceipt(settlement)) return;
    const process = processes.find(item => item.id === title.serviceId);
    const serviceName = operations?.services?.find(item => item.id === process?.typeId)?.name;
    openSettlementReceipt({ title, settlement, serviceName, isPreview: ctx.isPreview, signal: ctx.dialogSession.signal });
  }

  function openNewAccount() {
    if (!canWrite) return;
    const today = localDate();
    const { dialog, body } = openDialog('Cadastrar conta');
    reviewForm(body, {
      confirmLabel: 'Salvar conta',
      fields: `<div class="fin-form-grid">
        <label class="fin-wide">Nome da conta<input name="name" maxlength="100" required autofocus></label>
        <label>Data de abertura<input type="date" name="openingDate" value="${today}" max="${today}" required></label>
        <label>Saldo inicial (R$)<input name="openingBalance" inputmode="decimal" maxlength="24" placeholder="0,00" aria-describedby="opening-balance-help"></label>
        <p class="fin-wide fin-billing-note" id="opening-balance-help">Informe zero quando o saldo era zero. Deixe em branco se o saldo for desconhecido.</p>
      </div>`,
      review(fields) {
        const draft = { ...fields, openingBalance: amountInCents(fields.openingBalance, true) };
        const { accounts } = currentState().finance;
        const account = createAccount({ accounts: [...accounts] }, draft);
        return { values: draft, summary: [['Conta', account.name], ['Data de abertura', account.openingDate.split('-').reverse().join('/')],
          ['Saldo inicial', account.openingBalance == null ? 'Desconhecido' : money(account.openingBalance)]] };
      },
      submit: values => commit('Conta cadastrada. Você já pode criar um lançamento.', next => createAccount(next, values)),
    });
    dialog.showModal();
  }

  function openPayment(title) {
    if (!canWrite || title.remaining <= 0) return;
    const receiving = title.direction === 'receber';
    const label = receiving ? 'Registrar recebimento' : 'Registrar pagamento';
    const today = localDate();
    const requestId = requestToken();
    const { dialog, body } = openDialog(label);
    reviewForm(body, {
      confirmLabel: receiving ? 'Confirmar recebimento' : 'Confirmar pagamento',
      fields: `<div class="fin-dialog-summary"><strong>${e(title.party)}</strong><span data-current-balance>${e(title.description)} · ${money(title.remaining)} em aberto</span></div><div class="fin-form-grid"><label>Valor da baixa (R$)<input name="amount" inputmode="decimal" value="${e(inputAmount(title.remaining))}" required autofocus></label><label>Data efetiva<input type="date" name="date" value="${today}" max="${today}" required></label><label class="fin-wide">Conta<select name="accountId" required>${option('', 'Selecione uma conta')}${accountOptions(finance, title.accountId)}</select></label></div>`,
      review(fields) {
        const latest = currentState().finance;
        const currentTitle = getTitle(latest, title.id);
        if (!currentTitle || currentTitle.cancellation) throw new Error('Este lançamento foi cancelado ou está indisponível.');
        body.querySelector('[data-current-balance]').textContent = `${currentTitle.description} · ${money(currentTitle.remaining)} em aberto`;
        const amount = amountInCents(fields.amount);
        if (amount > currentTitle.remaining) throw new Error(`O valor máximo disponível agora é ${money(currentTitle.remaining)}.`);
        return {
          values: { ...fields, amount, author: ctx.actor, requestId },
          summary: [['Lançamento', currentTitle.description], ['Cliente ou fornecedor', currentTitle.party], ['Valor da baixa', money(amount)], ['Saldo após a baixa', money(currentTitle.remaining - amount)], ['Data efetiva', shortDate(fields.date)], ['Conta', latest.accounts.find(item => item.id === fields.accountId)?.name ?? '']],
        };
      },
      submit: values => commit(receiving ? 'Recebimento registrado com sucesso.' : 'Pagamento registrado com sucesso.', next => recordSettlement(next, title.id, values)),
      afterSave: settlement => openReceipt(title, settlement),
    });
    dialog.showModal();
  }

  function openNewTitle(original) {
    if (!canWrite) return;
    if (!finance.accounts.length) return;
    const today = localDate();
    const initialDirection = original?.direction ?? (view === 'payable' ? 'pagar' : 'receber');
    const initialClient = original ? original.clientId : scope.clientId;
    const selectedAccount = original?.accountId ?? (finance.accounts.length === 1 ? finance.accounts[0].id : scope.accountId);
    const requestId = requestToken();
    const { dialog, body } = openDialog(original ? 'Corrigir lançamento' : 'Novo lançamento');
    const form = reviewForm(body, {
      confirmLabel: original ? 'Confirmar substituição' : 'Criar lançamento',
      fields: `<div class="fin-form-grid">
        ${original ? `<p class="fin-wide fin-billing-note">Revise os dados de ${e(original.id)}. Ao confirmar, o original será cancelado e o novo lançamento ficará vinculado a ele.</p>` : ''}
        <label>Tipo<select name="direction">${option('receber', 'Conta a receber', initialDirection)}${option('pagar', 'Conta a pagar', initialDirection)}</select></label>
        <label><span data-category-label>Serviço</span><select name="category" required></select></label>
        <label class="fin-wide">Descrição<input name="description" maxlength="120" placeholder="Ex.: Honorários contábeis do mês" value="${e(original?.description ?? '')}" required autofocus></label>
        ${!managed ? `<label class="fin-wide" data-client-field>Cliente cadastrado<select name="clientId">${option('', 'Selecionar cliente (opcional)')}${clients.filter(client => client.status !== 'archived' || client.id === initialClient).map(client => option(client.id, companyOptionLabel(client), initialClient)).join('')}</select></label>` : ''}
        <label class="fin-wide"><span data-party-label>Cliente ou empresa</span><input name="party" maxlength="100" value="${e(original?.party ?? '')}" required></label>
        <p class="fin-wide fin-billing-note" data-billing-note hidden></p>
        <label class="fin-wide" data-process-field hidden>Atendimento vinculado<select name="serviceId"></select></label>
        <label>Valor (R$)<input name="amount" inputmode="decimal" placeholder="0,00" value="${original ? e(inputAmount(original.amount)) : ''}" required></label>
        <label>Conta prevista<select name="accountId" required>${option('', 'Selecione uma conta')}${accountOptions(finance, selectedAccount)}</select></label>
        <label>Vencimento<input type="date" name="dueDate" value="${e(original?.dueDate ?? today)}" required></label>
        <label>Competência <small>(opcional)</small><input type="month" name="competence" value="${e(original?.competence ?? '')}"></label>
        <label class="fin-wide">Previsão de baixa <small>(opcional)</small><input type="date" name="expectedDate" value="${e(original?.expectedDate ?? '')}"></label>
        ${original ? '<label class="fin-wide">Motivo da correção<textarea name="reason" maxlength="250" rows="3" required></textarea></label>' : ''}
      </div>`,
      review(fields) {
        const latest = currentState();
        if (original) titleForCorrection(latest.finance, original.id);
        const { direction, clientId, serviceId } = fields;
        const description = fields.description.trim();
        const party = fields.party.trim();
        if (!description || !party) throw new Error('Preencha a descrição e o cliente ou fornecedor.');
        const reason = fields.reason?.trim();
        if (original && !reason) throw new Error('Informe o motivo da correção.');
        const amount = amountInCents(fields.amount);
        const matchingCompanies = latest.operations.clients.filter(client => [client.name, client.legalName].some(name => name && searchKey(name) === searchKey(party)));
        const partyCompany = matchingCompanies.find(client => client.id === clientId) ?? (matchingCompanies.length === 1 ? matchingCompanies[0] : undefined);
        const partyDocument = direction === 'receber' ? partyCompany?.cnpj ?? (party === original?.party ? original.partyDocument : null) : null;
        return {
          values: { ...fields, reason, description, party, partyDocument, amount, issuedDate: localDate(), author: ctx.actor, requestId, clientId: direction === 'receber' ? clientId : '', serviceId: direction === 'receber' ? serviceId : '' },
          summary: [...(original ? [['Título a substituir', original.id], ['Motivo', reason]] : []), ['Tipo', direction === 'receber' ? 'Conta a receber' : 'Conta a pagar'], ['Descrição', description], ['Cliente ou fornecedor', party], ['Categoria', fields.category], ['Valor', money(amount)], ['Vencimento', shortDate(fields.dueDate)], ['Conta prevista', latest.finance.accounts.find(item => item.id === fields.accountId)?.name ?? ''], ...(fields.competence ? [['Competência', fields.competence]] : []), ...(fields.expectedDate ? [['Previsão de baixa', shortDate(fields.expectedDate)]] : []), ...(serviceId ? [['Atendimento', latest.operations.processes.find(item => item.id === serviceId)?.title ?? '']] : [])],
        };
      },
      submit: values => original
        ? commit('Lançamento substituído. A correção ficou no histórico.', next => correctTitle(next, original.id, values, values, availableCategories))
        : commit('Lançamento criado com sucesso.', next => createTitle(next, values, undefined, availableCategories)),
    });

    function updateProcessList(selected, syncParty = true) {
      if (managed) return;
      const client = clients.find(item => item.id === form.elements.clientId.value);
      const linked = client ? processes.filter(item => item.clientId === client.id) : [];
      if (client && syncParty) form.elements.party.value = client.name;
      const billingCompany = clients.find(item => item.id === client?.billingCompanyId);
      const billingNote = form.querySelector('[data-billing-note]');
      billingNote.textContent = [billingCompany && `Mensalidade coberta por ${billingCompany.name}.`, client?.billingNote].filter(Boolean).join(' ');
      billingNote.hidden = !billingNote.textContent;
      form.querySelector('[data-process-field]').hidden = !linked.length || form.elements.direction.value !== 'receber';
      form.elements.serviceId.innerHTML = option('', 'Nenhum') + linked.map(item => option(item.id, item.title, selected)).join('');
    }

    function updateDirection(initial = false) {
      const direction = form.elements.direction.value;
      const category = initial ? original?.category : form.elements.category.value;
      form.elements.category.innerHTML = option('', 'Selecione uma opção') + availableCategories[direction].map(label => option(label, label, category)).join('');
      form.querySelector('[data-category-label]').textContent = !managed && direction === 'receber' ? 'Serviço' : 'Categoria';
      form.querySelector('[data-party-label]').textContent = direction === 'receber' ? 'Cliente ou empresa' : 'Fornecedor';
      if (!managed) form.querySelector('[data-client-field]').hidden = direction !== 'receber';
      if (direction !== 'receber') {
        if (!managed) form.elements.clientId.value = '';
        if (!initial) form.elements.party.value = '';
      }
      updateProcessList(initial ? (original ? original.serviceId : scope.serviceId) : '', !initial || !original);
    }

    form.elements.direction.addEventListener('change', () => updateDirection());
    form.elements.clientId?.addEventListener('change', () => updateProcessList(''));
    updateDirection(true);
    dialog.showModal();
  }

  function openCancellation(title) {
    const requestId = requestToken();
    const { dialog, body } = openDialog('Cancelar lançamento');
    reviewForm(body, {
      confirmLabel: 'Confirmar cancelamento',
      fields: `<div class="fin-dialog-summary"><strong>${e(title.description)}</strong><span>${e(title.party)} · ${money(title.amount)}</span></div>
        <div class="fin-form-grid"><label class="fin-wide">Motivo do cancelamento<textarea name="reason" maxlength="250" rows="3" required autofocus></textarea></label></div>`,
      review(fields) {
        const current = titleForCorrection(currentState().finance, title.id);
        const reason = fields.reason.trim();
        if (!reason) throw new Error('Informe o motivo do cancelamento.');
        return { values: { reason, author: ctx.actor, requestId },
          summary: [['Lançamento', current.id], ['Descrição', current.description], ['Valor', money(current.amount)], ['Motivo', reason],
            ['Efeito', 'O lançamento sairá da carteira em aberto e ficará no histórico.']] };
      },
      submit: values => commit('Lançamento cancelado. O histórico foi preservado.', next => correctTitle(next, title.id, values)),
    });
    dialog.showModal();
  }

  function openDeleteTitle(title) {
    if (!canWrite) return;
    const latest = currentState().finance;
    if (!canDeleteTitle(latest, title.id)) {
      notifyAction('Estorne todas as baixas ativas antes de excluir este lançamento.', 'warning');
      return;
    }
    const { dialog, body } = openDialog('Excluir lançamento');
    const close = dialog.querySelector('.fin-close');
    const isRecurrence = title.origin === 'Mensalidade recorrente';
    const hasHistory = latest.settlements.some(entry => entry.titleId === title.id)
      || (latest.collectionEvents ?? []).some(entry => entry.titleId === title.id);
    const notes = [
      'Esta ação remove o lançamento permanentemente do painel e não pode ser desfeita.',
      isRecurrence ? 'A mensalidade dessa competência voltará a ficar disponível para geração no lote.' : '',
      hasHistory ? 'Os registros de estorno ou acompanhamento vinculados a este lançamento também serão removidos.' : '',
    ].filter(Boolean);
    body.innerHTML = `<div class="fin-dialog-summary">
        <strong>${e(title.party)}</strong>
        <span>${e(title.description)}</span>
        <div class="fin-badges">${titleStatus(title)}</div>
      </div>
      <dl class="fin-review-list">
        <div><dt>Lançamento</dt><dd>${e(title.id)}</dd></div>
        <div><dt>Valor</dt><dd>${money(title.amount)}</dd></div>
        <div><dt>Vencimento</dt><dd>${e(formatDueDate(title.dueDate, reference))}</dd></div>
        <div><dt>Categoria</dt><dd>${e(title.category)}</dd></div>
        ${title.competence ? `<div><dt>Competência</dt><dd>${e(title.competence)}</dd></div>` : ''}
      </dl>
      <div class="fin-delete-warning" role="note">${notes.map(note => `<p>${e(note)}</p>`).join('')}</div>
      <div class="fin-dialog-actions">
        <button type="button" class="button button-secondary" data-cancel autofocus>Cancelar</button>
        <button type="button" class="button button-danger" data-confirm-delete>${icon('trash-2', 16)} Excluir lançamento</button>
      </div>`;
    const cancel = body.querySelector('[data-cancel]');
    const confirm = body.querySelector('[data-confirm-delete]');
    cancel.addEventListener('click', () => dialog.close());
    confirm.addEventListener('click', async () => {
      if (dialog.hasAttribute('aria-busy')) return;
      dialog.setAttribute('aria-busy', 'true');
      confirm.style.minInlineSize = `${Math.ceil(confirm.getBoundingClientRect().width)}px`;
      confirm.disabled = cancel.disabled = close.disabled = true;
      confirm.textContent = 'Excluindo…';
      try {
        retainedScopes.set(sourceFilters, { scope: { ...scope }, view, filtersOpen });
        await ctx.deleteTitle(title.id);
        dialog.close();
        notifyAction(isRecurrence ? 'Lançamento excluído. A mensalidade ficou liberada para nova geração.' : 'Lançamento excluído.');
      } catch (error) {
        if (error instanceof WorkspaceConflict && error.refreshed) {
          dialog.close();
          notifyAction('Outra sessão atualizou o painel. Confira o lançamento atualizado antes de excluir.', 'warning');
        } else {
          notifyAction(error instanceof Error ? error.message : 'Não foi possível excluir o lançamento. Tente novamente.',
            error instanceof WorkspaceConflict ? 'warning' : 'error');
        }
      } finally {
        dialog.removeAttribute('aria-busy');
        confirm.disabled = cancel.disabled = close.disabled = false;
        confirm.innerHTML = `${icon('trash-2', 16)} Excluir lançamento`;
        confirm.style.removeProperty('min-inline-size');
      }
    });
    dialog.showModal();
  }

  function reverse(title, movement) {
    const today = localDate();
    const requestId = requestToken();
    const { dialog, body } = openDialog('Estornar baixa');
    reviewForm(body, {
      confirmLabel: 'Confirmar estorno',
      fields: `<div class="fin-dialog-summary"><strong>${e(title.description)}</strong><span>Baixa de ${money(Math.abs(movement.amount))} em ${e(shortDate(movement.date))} · ${e(movement.id)}</span></div><div class="fin-form-grid"><label>Data do estorno<input type="date" name="date" value="${today}" min="${e(movement.date)}" max="${today}" required></label><label class="fin-wide">Motivo do estorno<textarea name="reason" placeholder="Descreva o que precisa ser corrigido" rows="3" maxlength="250" required autofocus></textarea></label></div>`,
      review(fields) {
        if (currentState().finance.settlements.some(entry => entry.originalId === movement.id)) {
          throw new Error('Esta baixa já foi estornada. Consulte o histórico atualizado.');
        }
        const reason = fields.reason.trim();
        if (!reason) throw new Error('Informe o motivo do estorno.');
        return {
          values: { ...fields, reason, author: ctx.actor, requestId },
          summary: [['Referência da baixa', movement.id], ['Valor do estorno', money(Math.abs(movement.amount))], ['Data do estorno', shortDate(fields.date)], ['Motivo', reason]],
        };
      },
      submit: values => commit('Estorno registrado no histórico.', next => reverseSettlement(next, movement.id, values)),
    });
    dialog.showModal();
  }

  function openDetails(id, movementId = '') {
    const data = currentState().finance;
    const title = getTitle(data, id, reference);
    if (!title) return;
    const { dialog, body } = openDialog('Detalhes do lançamento');
    const permission = canWrite;
    const accounts = Object.fromEntries(data.accounts.map(account => [account.id, account.name]));
    const reversed = new Set(title.movements.filter(entry => entry.kind === 'reversal').map(entry => entry.originalId));
    const supersedes = data.audit.find(event => event.replacementTitleId === id && event.date <= reference);
    const cancellation = title.cancellation;
    const canCorrect = permission && !cancellation && title.settled === 0;
    const canDelete = permission && canDeleteTitle(data, title.id);
    const collectionOwner = !managed && title.direction === 'receber' && title.clientId
      ? String(clientMap.get(title.clientId)?.collectionOwner ?? '').trim() : '';
    body.innerHTML = `<div class="fin-dialog-summary"><strong>${e(title.party)}</strong><span>${e(title.description)}</span><div class="fin-badges">${titleStatus(title)}</div></div>
      <dl class="fin-review-list fin-detail-grid">
        <div><dt>Valor do título</dt><dd>${money(title.amount)}</dd></div><div><dt>Liquidado</dt><dd>${money(title.settled)}</dd></div><div><dt>Em aberto</dt><dd>${money(title.remaining)}</dd></div>
        <div><dt>Vencimento</dt><dd>${e(formatDueDate(title.dueDate, reference))}</dd></div><div><dt>Categoria</dt><dd>${e(title.category)}</dd></div><div><dt>Origem</dt><dd>${e(title.origin || 'Manual')}</dd></div>
        ${!managed && title.direction === 'receber' ? `<div><dt>Responsável pela cobrança</dt><dd>${e(collectionOwner || 'Não definido')}</dd></div>` : ''}
        ${title.competence ? `<div><dt>Competência</dt><dd>${e(title.competence)}</dd></div>` : ''}
        ${title.expectedDate ? `<div><dt>Previsão de baixa</dt><dd>${e(formatDueDate(title.expectedDate, reference))}</dd></div>` : ''}
      </dl>
      ${cancellation ? `<div class="fin-dialog-summary"><strong>${cancellation.replacementTitleId ? 'Lançamento substituído' : 'Lançamento cancelado'}</strong>
        <span>${e(cancellation.date.split('-').reverse().join('/'))} · ${e(cancellation.author)}</span><span>Motivo: ${e(cancellation.reason)}</span>
        ${cancellation.replacementTitleId ? `<button type="button" class="fin-text-button" data-related-title="${e(cancellation.replacementTitleId)}">Ver lançamento substituto · ${e(cancellation.replacementTitleId)}</button>` : ''}</div>` : ''}
      ${supersedes ? `<button type="button" class="fin-text-button" data-related-title="${e(supersedes.titleId)}">Ver lançamento original · ${e(supersedes.titleId)}</button>` : ''}
      <h3>Histórico de baixas</h3>
      <button type="button" class="fin-text-button" data-attachment-retry hidden>Tentar carregar comprovantes</button>
      ${title.movements.length ? `<ul class="fin-history">${title.movements.map(entry => {
        const isReversal = entry.kind === 'reversal';
        const canReverse = permission && !isReversal && !reversed.has(entry.id) && !entry.reversed;
        const target = entry.id === movementId ? ' data-notified-movement tabindex="-1"' : '';
        return `<li${target}><div><strong>${e(movementLabel({ ...entry, direction: title.direction }))} · ${money(Math.abs(entry.amount))}</strong><small>${e(shortDate(entry.date))} · ${e(accounts[entry.accountId] ?? '')} · ${e(entry.author ?? '')}</small>${entry.reason ? `<small>Motivo: ${e(entry.reason)}</small>` : ''}${entry.reconciledDate ? `<small>Conferido em ${e(shortDate(entry.reconciledDate))} por ${e(entry.reconciledBy ?? '')}</small>` : ''}${isReversal && entry.originalId ? `<small>Referência: ${e(entry.originalId)}</small>` : ''}
          ${!isReversal ? `<div class="fin-attachment" data-attachment-slot="${e(entry.id)}"${canReverse ? ' data-attachment-editable' : ''}></div>` : ''}</div><div class="fin-history-actions">${!entry.reversed && canIssueReceipt(entry) ? receiptButton(entry.id) : ''}${canReverse && !entry.reconciledDate ? `<button type="button" class="fin-text-button" data-reconcile="${e(entry.id)}">Conferir</button>` : ''}${canReverse ? `<button type="button" class="fin-text-button fin-danger" data-reverse="${e(entry.id)}">Estornar</button>` : ''}</div></li>`;
      }).join('')}</ul>` : '<p class="fin-muted">Nenhuma baixa registrada.</p>'}
      ${!managed && title.direction === 'receber' ? collectionSection(permission && title.remaining > 0) : ''}
      ${permission && !canDelete ? '<p class="fin-muted">Para corrigir, cancelar ou excluir este lançamento, estorne as baixas ativas no histórico acima.</p>' : ''}
      ${canCorrect || canDelete ? `<div class="fin-detail-manage">
        ${canCorrect ? '<button type="button" class="fin-text-button" data-correct-title>Corrigir lançamento</button><button type="button" class="fin-text-button fin-danger" data-cancel-title>Cancelar lançamento</button>' : ''}
        ${canDelete ? `<button type="button" class="fin-text-button fin-danger fin-inline-icon" data-detail-delete>${icon('trash-2', 15)} Excluir lançamento</button>` : ''}
      </div>` : ''}
      <div class="fin-dialog-actions">
        <button type="button" class="button button-secondary" data-dismiss>Fechar</button>
        ${permission && title.remaining > 0 ? `<button type="button" class="button button-primary" data-detail-pay>${title.direction === 'receber' ? 'Registrar recebimento' : 'Registrar pagamento'}</button>` : ''}
      </div>`;
    body.querySelector('[data-dismiss]').addEventListener('click', () => dialog.close());
    body.querySelector('[data-detail-pay]')?.addEventListener('click', () => {
      dialog.close();
      openPayment(title);
    });
    dialog.showModal();
    const collection = body.querySelector('.fin-collection');
    if (collection) mountCollection(collection, { title, permission, read: () => currentState().finance, commit, actor: ctx.actor, reference });
    if (!managed) mountAttachments(body, title.id, ctx.attachments);
    const notifiedMovement = body.querySelector('[data-notified-movement]');
    notifiedMovement?.focus({ preventScroll: true });
    notifiedMovement?.scrollIntoView({ block: 'center' });
    body.addEventListener('click', async event => {
      const related = event.target.closest('[data-related-title]');
      if (related) {
        dialog.close();
        openDetails(related.dataset.relatedTitle);
        return;
      }
      if (event.target.closest('[data-detail-delete]')) {
        dialog.close();
        openDeleteTitle(title);
        return;
      }
      if (event.target.closest('[data-correct-title], [data-cancel-title]')) {
        dialog.close();
        if (event.target.closest('[data-correct-title]')) openNewTitle(title);
        else openCancellation(title);
        return;
      }
      const button = event.target.closest('[data-receipt], [data-reverse], [data-reconcile]');
      if (!button) return;
      const movement = title.movements.find(entry => entry.id === (button.dataset.receipt ?? button.dataset.reverse ?? button.dataset.reconcile));
      if (!movement) return;
      if (button.dataset.receipt) {
        openReceipt(title, movement);
        return;
      }
      if (button.dataset.reverse) {
        dialog.close();
        reverse(title, movement);
        return;
      }
      const controls = dialog.querySelectorAll('button');
      dialog.setAttribute('aria-busy', 'true');
      controls.forEach(control => { control.disabled = true; });
      try {
        await commit('Baixa conferida no histórico.', next => reconcileSettlement(next, movement.id, { date: localDate(), author: ctx.actor, requestId: requestToken() }));
        dialog.close();
      } catch (error) {
        if (error instanceof WorkspaceConflict && error.refreshed) {
          dialog.close();
          openDetails(id);
          notifyAction('Outra sessão atualizou o painel. Confira o histórico atualizado antes de conferir a baixa.', 'warning');
        } else {
          notifyAction(error instanceof Error ? error.message : 'Não foi possível conferir a baixa. Tente novamente.',
            error instanceof WorkspaceConflict ? 'warning' : 'error');
        }
      } finally {
        dialog.removeAttribute('aria-busy');
        controls.forEach(control => { control.disabled = false; });
      }
    });
  }

  nav.addEventListener('click', event => {
    const tab = event.target.closest('[data-tab]');
    if (!tab || (tab.dataset.tab === view && !scope.metric && !isReceiptScope())) return;
    if (tab.dataset.tab === 'recurrences' || view === 'recurrences') {
      ctx.navigate('financeiro', { view: tab.dataset.tab });
      return;
    }
    view = tab.dataset.tab;
    scope = { reference, accountId: scope.accountId };
    filtersOpen = false;
    render();
    nav.querySelector('[aria-pressed="true"]')?.focus();
  });
  content.addEventListener('click', event => {
    if (event.target.closest('[data-setup-account], [data-new-account]')) {
      if (view !== 'accounts') {
        view = 'accounts';
        render();
        nav.querySelector('[data-tab="accounts"]').focus();
      }
      openNewAccount();
      return;
    }
    const removeBtn = event.target.closest('[data-delete-title]');
    const receipt = event.target.closest('[data-receipt]');
    const payment = event.target.closest('[data-pay]');
    const title = event.target.closest('[data-title]');
    if (removeBtn) {
      const record = getTitle(finance, removeBtn.dataset.deleteTitle, reference);
      if (record) openDeleteTitle(record);
    } else if (receipt) {
      const settlement = finance.settlements.find(entry => entry.id === receipt.dataset.receipt);
      const record = finance.titles.find(entry => entry.id === settlement?.titleId);
      if (record) openReceipt(record, settlement);
    } else if (payment) {
      const record = getTitle(finance, payment.dataset.pay, reference);
      if (record) openPayment(record);
    } else if (title) {
      openDetails(title.dataset.title);
    }
  });
  root.querySelector('[data-new-title]')?.addEventListener('click', () => openNewTitle());
  render();
  if ((sourceFilters.create || sourceFilters.titleId) && !promptedRoutes.has(sourceFilters)) {
    promptedRoutes.add(sourceFilters);
    if (sourceFilters.create && finance.accounts.length) openNewTitle();
    else if (sourceFilters.create && canWrite) {
      view = 'accounts';
      render();
      openNewAccount();
    } else openDetails(sourceFilters.titleId, sourceFilters.movementId);
  }
}
