import { icon } from './icons.js';
import { companyOptionLabel, escapeHtml as esc, showSessionDialog } from './shared.js';
import {
  collectionOwnerOptions, companyFinanceSummary, hasActiveTitle, localDate, money, monthRange,
  resolveBillingPayer, shortDate, UNASSIGNED_COLLECTION_OWNER,
} from './finance.js';
import { activeProcesses, agendaRows } from './agenda.js';
import { notifyAction } from './action-feedback.js';

const stages = {
  new: 'Novo',
  waiting: 'Aguardando cliente',
  review: 'Em análise',
  filed: 'Protocolado',
  done: 'Concluído',
  cancelled: 'Cancelado',
};

const checklistStages = {
  requested: 'Solicitado',
  received: 'Recebido',
  review: 'Em revisão',
  approved: 'Aprovado',
  returned: 'Devolvido',
  notApplicable: 'Não se aplica',
};

const checklistTransitions = {
  requested: ['received', 'notApplicable'],
  received: ['review', 'returned', 'notApplicable'],
  review: ['approved', 'returned', 'notApplicable'],
  approved: ['review', 'returned'],
  returned: ['received', 'notApplicable'],
  notApplicable: ['requested'],
};

const defaultServices = [
  ['opening', 'Abertura de empresa', 'Regularização empresarial', 'Cadastro provisório, checklist e acompanhamento de protocolo.'],
  ['change', 'Alteração de empresa', 'Regularização empresarial', 'Acompanhe o pedido de alteração e o protocolo, quando aplicável.'],
  ['closure', 'Baixa de empresa', 'Regularização empresarial', 'Acompanhe o encerramento cadastral da empresa.'],
  ['mei', 'Serviços para microempreendedor', 'Microempreendedor', 'Registre o pedido, as etapas e o serviço contratado.'],
  ['labor', 'Assessoria trabalhista', 'Assessoria', 'Acompanhe as entregas e os prazos do atendimento.'],
  ['tax', 'Assessoria fiscal', 'Assessoria', 'Controle a fila de pedidos e as pendências do atendimento.'],
  ['accounting', 'Assessoria contábil', 'Assessoria', 'Vincule os honorários do escritório ao atendimento.'],
  ['organizations', 'Assessoria de igrejas, associações e escolas', 'Assessoria', 'Organize atendimentos por segmento.'],
  ['ir', 'Imposto de Renda', 'Declarações', 'Acompanhe o pedido e a entrega por exercício.'],
  ['certificate', 'Certificado digital', 'Regularização empresarial', 'Acompanhe pedidos de emissão ou renovação.'],
  ['coworking', 'Coworking · sala de reunião', 'Coworking', 'Registre o atendimento relacionado ao uso da sala.'],
];

const clientDirectory = [
  ['horizonte', 'Horizonte Studio', 'Camila Rocha', 'Design e criação', 'provisional'],
  ['lumina', 'Lumina Clínica', 'Mariana Alves', 'Saúde'],
  ['vertice', 'Vértice Engenharia', 'Rafael Ribeiro', 'Engenharia'],
  ['aurora', 'Aurora Arquitetura', 'Lívia Moura', 'Arquitetura'],
  ['flor-de-sal', 'Flor de Sal Cafés', 'Beatriz Lima', 'Alimentação'],
  ['nexo', 'Nexo Digital', 'Daniel Freitas', 'Tecnologia'],
  ['vila-verde', 'Vila Verde Empório', 'André Oliveira', 'Comércio'],
  ['campo-norte', 'Campo Norte Consultoria', 'Pedro Barros', 'Consultoria'],
  ['casa-oliva', 'Casa Oliva Design', 'Carolina Costa', 'Design e criação'],
  ['movimento', 'Movimento Pilates', 'Letícia Martins', 'Saúde'],
  ['brisa', 'Brisa Criativa', 'Isabela Sousa', 'Design e criação'],
  ['atelier-cedro', 'Ateliê Cedro', 'Sandra Melo', 'Comércio'],
];

const openingItems = [
  ['partner', 'Documentos pessoais do sócio'],
  ['activity', 'Atividades da empresa'],
  ['address', 'Endereço da empresa'],
  ['iptu', 'IPTU, se aplicável'],
  ['names', 'Razão social e nome fantasia'],
  ['capital', 'Valor do capital social'],
  ['contacts', 'Telefone e e-mail'],
];

const completedItems = ['approved', 'notApplicable'];
const dateLabel = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
const timestampLabel = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Fortaleza', dateStyle: 'short', timeStyle: 'short',
});

function today() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
}

function offsetDate(date, days) {
  const result = new Date(date + 'T12:00:00Z');
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function displayDate(date) {
  return date ? dateLabel.format(new Date(date + 'T12:00:00Z')) : '—';
}

function audit(description, details = '', actor = 'Equipe SL', at = new Date().toISOString()) {
  return { description, details, actor, at };
}

function openingChecklist() {
  return openingItems.map(([id, title]) => ({ id, title, status: 'requested', history: [] }));
}

const demoCollectionOwners = {
  horizonte: 'Ana Beatriz', lumina: 'Ana Beatriz', aurora: 'Ana Beatriz', 'flor-de-sal': 'Ana Beatriz',
  'vila-verde': 'Ana Beatriz', 'casa-oliva': 'Ana Beatriz', 'atelier-cedro': 'Ana Beatriz',
  vertice: 'Lucas Martins', nexo: 'Lucas Martins', 'campo-norte': 'Lucas Martins',
  movimento: 'Lucas Martins', brisa: 'Lucas Martins',
};

export function createOperations(reference = today()) {
  const clients = clientDirectory.map(([id, name, contactName, segment, status = 'active']) => ({
    id, name, contactName, segment, status,
    legalName: status === 'provisional' ? '' : name,
    cnpj: '', address: '', phone: '', email: id + '@exemplo.test', payerName: '',
    collectionOwner: demoCollectionOwners[id] ?? '',
    billingCompanyId: id === 'brisa' ? 'nexo' : '',
    billingNote: id === 'brisa' ? 'As duas empresas pertencem ao mesmo grupo. Serviços avulsos podem ter cobrança própria.' : '',
    history: [audit('Cadastro criado', '', 'Equipe SL', offsetDate(reference, -28) + 'T15:00:00Z')],
  }));

  const services = defaultServices.map(([id, name, family, description]) => ({ id, name, family, description }));
  const reviewAt = offsetDate(reference, -2) + 'T14:40:00Z';
  const checklist = openingChecklist().map(item => {
    if (item.id === 'partner') {
      const reason = 'A imagem do documento ficou ilegível. Solicitar uma versão mais nítida.';
      return {
        ...item, title: 'Documentos pessoais · Camila Rocha', status: 'returned', reason,
        history: [audit('Devolvido', reason, 'Ana Beatriz', reviewAt)],
      };
    }
    if (item.id === 'iptu') {
      return {
        ...item, status: 'notApplicable', reason: 'A aplicabilidade foi dispensada neste caso fictício.',
        history: [audit('Não se aplica', 'Dispensa registrada para a demonstração.', 'Ana Beatriz', reviewAt)],
      };
    }
    if (item.id === 'activity' || item.id === 'contacts') {
      return { ...item, status: 'approved', history: [audit('Aprovado', '', 'Ana Beatriz', reviewAt)] };
    }
    return item;
  });

  const processes = [
    {
      id: 'abertura-horizonte', clientId: 'horizonte', typeId: 'opening', title: 'Abertura da Horizonte Studio',
      owner: 'Ana Beatriz', nextAction: 'Conferir documentos dos sócios', dueDate: reference, status: 'waiting',
      checklist, history: [audit('Atendimento em espera', 'Documento devolvido para correção.', 'Ana Beatriz', reviewAt)],
    },
    {
      id: 'fiscal-lumina', clientId: 'lumina', typeId: 'tax', title: 'Acompanhamento fiscal da Lumina',
      owner: 'Lucas Martins', nextAction: 'Conferir a documentação mensal', dueDate: offsetDate(reference, 2), status: 'review',
      checklist: [], history: [audit('Atendimento iniciado', '', 'Lucas Martins', reviewAt)],
    },
    {
      id: 'alteracao-vertice', clientId: 'vertice', typeId: 'change', title: 'Alteração cadastral da Vértice',
      owner: 'Ana Beatriz', nextAction: 'Retomar a conferência após o envio', dueDate: offsetDate(reference, 4), status: 'waiting',
      checklist: [], history: [audit('Atendimento iniciado', '', 'Ana Beatriz', reviewAt)],
    },
    {
      id: 'certificado-aurora', clientId: 'aurora', typeId: 'certificate', title: 'Renovação de certificado da Aurora',
      owner: 'Paula Ribeiro', nextAction: 'Confirmar o agendamento', dueDate: offsetDate(reference, 7), status: 'new',
      checklist: [], history: [audit('Atendimento iniciado', '', 'Paula Ribeiro', reviewAt)],
    },
  ];

  const tasks = [
    { id: 'contato-nexo', clientId: 'nexo', title: 'Confirmar a reunião de alinhamento', owner: 'Paula Ribeiro', date: offsetDate(reference, 5), status: 'open' },
    { id: 'revisao-flor', clientId: 'flor-de-sal', title: 'Revisar a ficha de atendimento', owner: 'Lucas Martins', date: offsetDate(reference, -1), status: 'done' },
  ];
  return { clients, services, processes, tasks };
}

export function operationSummary(operations, reference = today()) {
  const active = activeProcesses(operations);
  const agenda = agendaRows(operations, reference).filter(row => row.status !== 'done');
  return {
    awaitingDocuments: active.filter(process => process.status === 'waiting').length,
    dueToday: agenda.filter(row => row.date === reference).length,
    overdue: agenda.filter(row => row.status === 'overdue').length,
    pendingItems: active.flatMap(process => process.checklist).filter(item => !completedItems.includes(item.status)).length,
    upcoming: agenda.filter(row => row.date >= reference),
  };
}

function badge(label, tone = 'neutral') {
  return '<span class="ops-badge ' + tone + '">' + esc(label) + '</span>';
}

function stageBadge(status) {
  const tone = { new: 'blue', waiting: 'amber', review: 'blue', filed: 'blue', done: 'green', cancelled: 'neutral' };
  return badge(stages[status], tone[status]);
}

function itemBadge(status) {
  const tone = { requested: 'neutral', received: 'blue', review: 'blue', approved: 'green', returned: 'red', notApplicable: 'neutral' };
  return badge(checklistStages[status], tone[status]);
}

function agendaBadge(row, reference) {
  if (row.status === 'done') return badge('Concluída', 'green');
  if (row.status === 'overdue') return badge('Em atraso', 'red');
  if (row.date === reference) return badge('Vence hoje', 'amber');
  return badge('A vencer', 'blue');
}

function action(label, name, value = '', primary = false) {
  return '<button type="button" class="button ' + (primary ? 'button-primary' : 'button-secondary') +
    '" data-action="' + esc(name) + '" data-id="' + esc(value) + '"' +
    (writeActions.has(name) ? ' data-write' : '') + '>' + esc(label) + '</button>';
}

function searchBox(label, placeholder) {
  return '<label class="ops-search">' + icon('search', 18) +
    '<input aria-label="' + esc(label) + '" type="search" placeholder="' + esc(placeholder) + '" data-search></label>';
}

function table(caption, headings, rows, emptyMessage) {
  if (!rows) return '<p class="ops-empty">' + esc(emptyMessage) + '</p>';
  return '<div class="ops-table-wrap" role="region" aria-label="' + esc(caption) + '" tabindex="0">' +
    '<table class="ops-table"><caption class="ops-sr-only">' + esc(caption) + '</caption><thead><tr>' +
    headings.map(heading => '<th scope="col">' + esc(heading) + '</th>').join('') +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>';
}

function matchText(value, query) {
  return normalize(value).includes(normalize(query));
}

function normalize(value) {
  return String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR').trim().replace(/\s+/g, ' ');
}

function serviceWorkflow(service) {
  if (service?.workflow) return service.workflow;
  const standard = defaultServices.find(([id, name]) => service && (id === service.id || normalize(name) === normalize(service.name)));
  if (standard?.[0] === 'opening') return 'opening';
  return ['change', 'closure'].includes(standard?.[0]) ? 'protocol' : 'general';
}

function missingServices(services) {
  return defaultServices.filter(([id, name]) => !services.some(service => service.id === id || normalize(service.name) === normalize(name)));
}

function companyLabel(client) {
  const initials = client.name.split(/\s+/).slice(0, 2).map(word => word[0]).join('');
  const identifier = [client.segment, client.cnpj].filter(Boolean).join(' · ');
  return '<div class="ops-company"><span class="ops-initials" aria-hidden="true">' + esc(initials) + '</span><span><strong>' +
    esc(client.name) + '</strong><small>' + esc(identifier || 'Empresa') + '</small></span></div>';
}

function details(items) {
  return '<dl class="ops-details">' + items.map(([label, value]) =>
    '<div><dt>' + esc(label) + '</dt><dd>' + esc(value || '—') + '</dd></div>').join('') + '</dl>';
}

function auditList(history) {
  return history.length ? '<ol class="ops-history">' + history.slice().sort((a, b) => b.at.localeCompare(a.at)).map(event =>
    '<li><strong>' + esc(event.description) + '</strong>' +
    '<small>' + esc(event.actor) + ' · ' + esc(timestampLabel.format(new Date(event.at))) + '</small>' +
    (event.details ? '<p>' + esc(event.details) + '</p>' : '') + '</li>').join('') + '</ol>' :
    '<p class="ops-empty">Nenhuma atualização registrada.</p>';
}

function sectionHeading(title, subtitle, button = '') {
  return '<div class="ops-heading"><div><h2>' + esc(title) + '</h2><p>' + esc(subtitle) + '</p></div>' + button + '</div>';
}

function hasTitle(ctx, filters) {
  return hasActiveTitle(ctx.state.finance, filters);
}

function clientFinancePanel(ctx, client) {
  const today = localDate();
  const { outstanding, overdue, next, latest } = companyFinanceSummary(ctx.state.finance, client.id, today);
  const payer = resolveBillingPayer(ctx.state.operations.clients, client.id);
  const value = (label, content) => '<div><dt>' + label + '</dt><dd>' + content + '</dd></div>';
  const link = (label, kind, id, purpose = '', movementId = '') =>
    '<button type="button" class="ops-finance-link" data-action="' + kind + '" data-id="' + esc(id) + '"' +
    (purpose ? ' aria-label="' + esc(purpose + ' · ' + label) + '"' : '') +
    (movementId ? ' data-movement="' + esc(movementId) + '"' : '') + '>' + esc(label) + '</button>';
  const amount = (total, kind, empty, purpose) => total ? link(money(total), kind, client.id, purpose) :
    '<strong>' + money(0) + '</strong><small>' + empty + '</small>';
  return '<section class="ops-client-finance" aria-label="Resumo financeiro">' +
    '<dl class="ops-finance-summary">' +
      value('Em aberto', amount(outstanding, 'client-open', 'Nenhuma cobrança em aberto', 'Ver cobranças em aberto')) +
      value('Vencido', amount(overdue, 'client-overdue', 'Nenhuma cobrança vencida', 'Ver cobranças vencidas')) +
      value('Próximo vencimento', next ? link(money(next.remaining), 'client-title', next.id, 'Ver próximo vencimento') +
        '<small>' + esc(shortDate(next.dueDate)) + ' · ' + esc(next.description) + '</small>' : '<small>Nenhum vencimento próximo</small>') +
      value('Último recebimento', latest ? link(money(latest.amount), 'client-movement', latest.titleId, 'Ver último recebimento', latest.id) +
        '<small>' + esc(latest.date.split('-').reverse().join('/')) + '</small>' : '<small>Nenhum recebimento registrado</small>') +
    '</dl>' +
    (payer && payer.id !== client.id ? '<p class="ops-finance-payer">As mensalidades do grupo aparecem na ficha de ' + link(payer.name, 'client-detail', payer.id) + '.</p>' :
      client.billingCompanyId ? '<p class="ops-finance-payer">Empresa pagadora indisponível.</p>' : '') +
    '<div class="ops-panel-actions">' + action('Ver cobranças', 'client-finance', client.id, true) +
      action('Extrato da empresa', 'client-statement', client.id) +
      (payer ? action('Ver mensalidades', 'client-recurrences', payer.id) : '') + '</div>' +
    '</section>';
}

function renderClient(area, ctx, client) {
  const { clients, processes } = ctx.state.operations;
  const related = processes.filter(process => process.clientId === client.id);
  const billingCompany = clients.find(entry => entry.id === client.billingCompanyId);
  const showFinance = ctx.canAccessFinance !== false;
  const pending = related.flatMap(process => process.checklist).filter(item => !completedItems.includes(item.status));
  const activity = [...client.history, ...related.flatMap(process => process.history)];
  const identity = details([
    ['Razão social', client.legalName], ['Nome fantasia', client.tradeName],
    ['CNPJ', client.cnpj], ['Regime tributário', client.taxRegime],
    ['Segmento', client.segment], ['Município', client.municipality],
    ...(client.address ? [['Endereço', client.address]] : []),
    ['Contato do atendimento', client.contactName], ['E-mail', client.email],
    ['Telefone', client.phone], ['Responsável pelo pagamento', client.payerName || client.contactName],
    ['Responsável pela cobrança', client.collectionOwner],
  ]);
  const billing = !showFinance && (client.billingCompanyId || client.billingNote) ?
    '<section class="ops-billing"><div><h3>Recebimento mensal</h3>' +
    (billingCompany ? '<p>Pagamento centralizado em <strong>' + esc(billingCompany.name) + '</strong>.</p>' : '') +
    (client.billingCompanyId && !billingCompany ? '<p>A empresa pagadora vinculada está indisponível.</p>' : '') +
    (client.billingNote ? '<p class="ops-billing-note">' + esc(client.billingNote) + '</p>' : '') + '</div>' +
    (billingCompany ? action('Ficha da empresa pagadora', 'client-detail', billingCompany.id) : '') + '</section>' : '';
  const statusLabel = client.status === 'provisional' ? 'Cadastro provisório' : client.status === 'archived' ? 'Cadastro arquivado' : 'Cadastro ativo';
  const ownerSummary = client.collectionOwner ? ' · Responsável pela cobrança: ' + client.collectionOwner : '';

  area.innerHTML = '<div class="ops-back">' + action('Voltar para clientes', 'back-clients') + '</div>' +
    '<section class="panel ops-panel ops-client-profile"><header class="ops-heading"><div><h1>' + esc(client.name) + '</h1><p>' +
      esc(statusLabel + ownerSummary) +
    '</p></div></header>' +
    (showFinance ? clientFinancePanel(ctx, client) : '') + '</section>' +
    (showFinance ? '<section class="panel ops-panel">' +
      sectionHeading('Financeiro próprio da empresa', 'Contas, receitas e despesas da empresa atendida.',
        action('Abrir financeiro da empresa', 'managed-finance', client.id)) + '</section>' : '') +
    '<details class="panel ops-panel ops-client-registration"' + (showFinance ? '' : ' open') + '>' +
      '<summary>Dados cadastrais</summary>' + identity + billing +
      (showFinance && client.billingNote ? '<p class="ops-finance-payer">' + esc(client.billingNote) + '</p>' : '') +
      '<div class="ops-panel-actions">' + action('Gerar contrato', 'client-agreement', client.id) +
        action('Editar cadastro', 'edit-client', client.id) + '</div></details>' +
    '<section class="panel ops-panel">' +
    sectionHeading('Atendimentos', pending.length + (pending.length === 1 ? ' item pendente no checklist' : ' itens pendentes nos checklists'), action('Novo atendimento', 'new-process', client.id)) +
    (related.length ? '<ul class="ops-related">' + related.map(process => '<li><div><strong>' + esc(process.title) + '</strong><small>' + esc(process.nextAction) + '</small></div>' +
      stageBadge(process.status) + action('Abrir', 'process-detail', process.id) + '</li>').join('') + '</ul>' :
      '<p class="ops-empty">Nenhum atendimento vinculado.</p>') + '</section>' +
    '<section class="panel ops-panel">' + sectionHeading('Histórico', 'Atualizações do cadastro e dos atendimentos.') + auditList(activity) + '</section>';
}

function renderClients(area, ctx) {
  const clients = ctx.state.operations.clients;
  const client = clients.find(entry => entry.id === ctx.filters?.clientId);
  if (client) {
    renderClient(area, ctx, client);
    return;
  }

  const owners = collectionOwnerOptions(clients);
  const initialOwner = typeof ctx.filters?.collectionOwner === 'string' ? ctx.filters.collectionOwner : '';
  const ownerOptions = '<option value="">Todos os responsáveis</option>' +
    owners.map(name => '<option value="' + esc(name) + '">' + esc(name) + '</option>').join('') +
    '<option value="' + UNASSIGNED_COLLECTION_OWNER + '">Sem responsável</option>';
  area.innerHTML = '<section class="panel ops-panel">' +
    sectionHeading('Cadastro de clientes', 'Consulte empresas, contatos, responsáveis pela cobrança e atendimentos.', action('Novo cliente', 'new-client', '', true)) +
    '<div class="ops-toolbar">' + searchBox('Buscar cliente', 'Empresa, CNPJ, contato, responsável, município ou regime') +
    '<select aria-label="Responsável pela cobrança" data-owner>' + ownerOptions + '</select>' +
    '<select aria-label="Situação do cadastro" data-status><option value="">Todas as situações</option><option value="active">Ativo</option><option value="provisional">Provisório</option></select></div>' +
    '<div data-list></div></section>';
  const search = area.querySelector('[data-search]');
  const ownerFilter = area.querySelector('[data-owner]');
  const status = area.querySelector('[data-status]');
  if (initialOwner) ownerFilter.value = initialOwner;
  const update = () => {
    const selectedOwner = ownerFilter.value;
    const list = clients.filter(entry => {
      if (status.value && entry.status !== status.value) return false;
      const entryOwner = String(entry.collectionOwner ?? '').trim();
      if (selectedOwner === UNASSIGNED_COLLECTION_OWNER && entryOwner) return false;
      if (selectedOwner && selectedOwner !== UNASSIGNED_COLLECTION_OWNER && normalize(entryOwner) !== normalize(selectedOwner)) return false;
      return matchText([entry.name, entry.legalName, entry.tradeName, entry.contactName, entry.collectionOwner, entry.cnpj,
        normalizedDocument(entry.cnpj), entry.municipality, entry.taxRegime].join(' '), search.value);
    });
    area.querySelector('[data-list]').innerHTML = table('Lista de clientes', ['Empresa', 'Contato', 'Responsável pela cobrança', 'Situação', 'Atendimentos', 'Ação'], list.map(entry =>
      '<tr><td>' + companyLabel(entry) + '</td><td>' + esc(entry.contactName || '—') + '</td><td>' +
      (entry.collectionOwner ? '<span class="ops-owner-tag">' + esc(entry.collectionOwner) + '</span>' : '<span class="ops-muted">—</span>') + '</td><td>' +
      (entry.status === 'provisional' ? badge('Provisório', 'amber') : badge('Ativo', 'green')) + '</td><td>' +
      ctx.state.operations.processes.filter(process => process.clientId === entry.id).length + '</td><td>' +
      action('Ver ficha', 'client-detail', entry.id) + '</td></tr>').join(''), 'Nenhum cliente encontrado.');
  };
  search.addEventListener('input', update);
  ownerFilter.addEventListener('change', update);
  status.addEventListener('change', update);
  update();
}

function renderProcess(area, ctx, process) {
  const { clients, services } = ctx.state.operations;
  const client = clients.find(entry => entry.id === process.clientId);
  const type = services.find(entry => entry.id === process.typeId);
  const auditRows = [...process.history, ...process.checklist.flatMap(item => item.history.map(event => ({
    ...event, description: item.title + ' · ' + event.description,
  })))];
  const financeFilters = { clientId: process.clientId, serviceId: process.id };
  const checklist = process.checklist.length ? process.checklist.map(item =>
    '<li><div><strong>' + esc(item.title) + '</strong>' +
    (item.reason ? '<small>' + esc(item.reason) + '</small>' : '') + '</div>' +
    itemBadge(item.status) + action('Atualizar', 'edit-item', item.id) + '</li>').join('') : '';

  area.innerHTML = '<div class="ops-back">' + action('Voltar para atendimentos', 'back-services') + '</div>' +
    '<section class="panel ops-panel">' + sectionHeading(process.title, client?.name || 'Cadastro indisponível', action('Editar atendimento', 'edit-process', process.id, true)) +
    '<div class="ops-current">' + stageBadge(process.status) + action('Ver ficha da empresa', 'client-detail', process.clientId) + '</div>' +
    details([['Serviço', type?.name], ['Responsável', process.owner], ['Próxima ação', process.nextAction], ['Prazo', displayDate(process.dueDate)]]) + '</section>' +
    '<div class="ops-columns"><section class="panel ops-panel">' +
    sectionHeading('Checklist de pendências', 'Acompanhe a situação de cada item.', serviceWorkflow(type) === 'opening' ? action('Adicionar sócio', 'new-partner', process.id) : '') +
    (checklist ? '<ul class="ops-related">' + checklist + '</ul>' : '<p class="ops-empty">Este atendimento ainda não tem itens de checklist.</p>') +
    '</section>' + (ctx.canAccessFinance === false ? '' : '<section class="panel ops-panel">' +
    sectionHeading('Cobranças vinculadas', 'Veja os honorários deste atendimento.') +
    '<div class="ops-panel-actions">' +
    (hasTitle(ctx, financeFilters) || ctx.canEditFinance === false ? action('Ver cobranças', 'process-finance', process.id, true) :
      action('Criar cobrança', 'create-charge', process.id, true)) +
    action('Gerar recibo', 'process-receipts', process.id) + '</div></section>') + '</div>' +
    '<section class="panel ops-panel">' + sectionHeading('Histórico do atendimento', 'Alterações, conferências e devoluções.') + auditList(auditRows) + '</section>';
  area.dataset.process = process.id;
}

function renderServices(area, ctx) {
  const { clients, services, processes } = ctx.state.operations;
  const process = processes.find(entry => entry.id === ctx.filters?.processId);
  if (process) {
    renderProcess(area, ctx, process);
    return;
  }

  const catalog = ctx.filters?.view === 'catalogo';
  const canImport = catalog && ctx.canEdit !== false && missingServices(services).length > 0;
  area.innerHTML = '<div class="ops-tabs" aria-label="Visões de serviços"><button type="button" data-action="back-services"' +
    (!catalog ? ' aria-current="page"' : '') + '>Atendimentos</button><button type="button" data-action="catalog"' +
    (catalog ? ' aria-current="page"' : '') + '>Catálogo de serviços</button></div><section class="panel ops-panel">' +
    (catalog ? sectionHeading('Catálogo de serviços', 'Tipos de atendimento que a equipe pode selecionar.', action('Novo serviço', 'new-service', '', !canImport || services.length > 0)) :
      sectionHeading('Atendimentos', services.length ? 'Acompanhe as etapas, responsáveis e prazos dos serviços.' : 'Configure o catálogo para iniciar o primeiro atendimento.',
        services.length ? action('Novo atendimento', 'new-process', '', true) : action('Abrir catálogo', 'catalog', '', true))) +
    (canImport ? '<section class="ops-billing"><div><h3>Catálogo inicial da SL</h3><p>Adicione os serviços que faltam, incluindo a abertura de empresa com checklist.</p></div>' +
      action('Carregar catálogo inicial', 'load-catalog', '', !services.length) + '</section>' : '') +
    '<div class="ops-toolbar">' + searchBox(catalog ? 'Buscar serviço' : 'Buscar atendimento', catalog ? 'Buscar serviço ou categoria' : 'Buscar atendimento, empresa ou responsável') +
    (catalog ? '' : '<select aria-label="Etapa do atendimento" data-status><option value="">Todas as etapas</option>' +
      Object.entries(stages).map(([value, label]) => '<option value="' + value + '">' + label + '</option>').join('') + '</select>') +
    '</div><div data-list></div></section>';

  const search = area.querySelector('[data-search]');
  const status = area.querySelector('[data-status]');
  if (status) status.value = ctx.filters?.status || '';
  const update = () => {
    const content = area.querySelector('[data-list]');
    if (catalog) {
      const matching = services.filter(entry => matchText(entry.name + ' ' + entry.family, search.value));
      content.innerHTML = table('Catálogo de serviços', ['Serviço', 'Categoria', 'Descrição', 'Ação'], matching.map(entry =>
        '<tr><td><strong>' + esc(entry.name) + '</strong></td><td>' + esc(entry.family) + '</td><td>' + esc(entry.description || '—') +
        '</td><td>' + action('Editar', 'edit-service', entry.id) + '</td></tr>').join(''), 'Nenhum serviço encontrado.');
      return;
    }
    const matching = processes.map(entry => ({ ...entry, company: clients.find(client => client.id === entry.clientId)?.name || '' }))
      .filter(entry => (!status.value || entry.status === status.value) && matchText([entry.title, entry.company, entry.owner].join(' '), search.value));
    content.innerHTML = table('Lista de atendimentos', ['Atendimento', 'Responsável', 'Prazo', 'Etapa', 'Ação'], matching.map(entry =>
      '<tr><td><div class="ops-cell"><strong>' + esc(entry.title) + '</strong><small>' + esc(entry.company) + '</small></div></td><td>' +
      esc(entry.owner) + '</td><td>' + esc(displayDate(entry.dueDate)) + '</td><td>' + stageBadge(entry.status) + '</td><td>' +
      action('Ver atendimento', 'process-detail', entry.id) + '</td></tr>').join(''), 'Nenhum atendimento encontrado.');
  };
  search.addEventListener('input', update);
  status?.addEventListener('change', update);
  update();
}

function renderTask(area, ctx, reference, taskId) {
  const task = agendaRows(ctx.state.operations, reference).find(row => !row.processId && row.id === taskId);
  const back = '<div class="ops-back">' + action('Voltar para a agenda', 'back-agenda') + '</div>';
  if (!task) {
    area.innerHTML = back + '<section class="panel ops-panel">' +
      sectionHeading('Tarefa indisponível', 'Esta tarefa não está mais disponível na agenda.') + '</section>';
    return;
  }

  const taskAction = ctx.canEdit === false ? '' : action(task.status === 'done' ? 'Reabrir tarefa' : 'Concluir tarefa', 'toggle-task', task.id, true);
  area.innerHTML = back + '<section class="panel ops-panel">' + sectionHeading(task.title, task.company, taskAction) +
    '<div class="ops-current">' + agendaBadge(task, reference) + '</div>' +
    details([['Responsável', task.owner], ['Prazo', displayDate(task.date)]]) + '</section>';
}

function renderAgenda(area, ctx) {
  const reference = ctx.reference || today();
  if (ctx.filters?.taskId) {
    renderTask(area, ctx, reference, ctx.filters.taskId);
    return;
  }
  area.innerHTML = '<section class="panel ops-panel">' +
    sectionHeading('Prazos operacionais', 'Tarefas e próximas ações dos atendimentos.', action('Nova tarefa', 'new-task', '', true)) +
    '<div class="ops-toolbar">' + searchBox('Buscar na agenda', 'Buscar ação, empresa ou responsável') +
    '<select aria-label="Prazo da agenda" data-status><option value="">Todos os prazos</option><option value="today">Hoje</option><option value="upcoming">Próximos</option><option value="overdue">Em atraso</option><option value="done">Concluídos</option></select></div>' +
    '<div data-list></div></section>';
  const status = area.querySelector('[data-status]');
  status.value = ctx.filters?.status || '';
  const search = area.querySelector('[data-search]');
  const update = () => {
    const matching = agendaRows(ctx.state.operations, reference).filter(row => {
      const statusMatch = {
        '': true, today: row.status !== 'done' && row.date === reference,
        upcoming: row.status === 'open' && row.date > reference, overdue: row.status === 'overdue', done: row.status === 'done',
      }[status.value];
      return statusMatch && matchText([row.title, row.company, row.owner].join(' '), search.value);
    });
    area.querySelector('[data-list]').innerHTML = table('Agenda de tarefas', ['Próxima ação', 'Responsável', 'Prazo', 'Situação', 'Ação'], matching.map(row =>
      '<tr><td><div class="ops-cell"><strong>' + esc(row.title) + '</strong><small>' + esc(row.company) + '</small></div></td><td>' +
      esc(row.owner) + '</td><td>' + esc(displayDate(row.date)) + '</td><td>' + agendaBadge(row, reference) + '</td><td>' +
      (row.processId ? action('Ver atendimento', 'process-detail', row.processId) :
        ctx.canEdit === false ? '—' : action(row.status === 'done' ? 'Reabrir tarefa' : 'Concluir tarefa', 'toggle-task', row.id)) +
      '</td></tr>').join(''), 'Nenhuma tarefa encontrada para esse filtro.');
  };
  search.addEventListener('input', update);
  status.addEventListener('change', update);
  update();
}

export function operationAudit(operations) {
  const events = (entity, history) => history.map(event => ({
    entity, action: event.description, details: event.details, actor: event.actor, at: event.at,
  }));
  return [
    ...operations.clients.flatMap(client => events(client.name, client.history)),
    ...operations.processes.flatMap(process => [
      ...events(process.title, process.history),
      ...process.checklist.flatMap(item => events(process.title + ' · ' + item.title, item.history)),
    ]),
    ...operations.services.flatMap(service => events(service.name, service.history || [])),
    ...operations.tasks.flatMap(task => events(task.title, task.history || [])),
  ].sort((left, right) => right.at.localeCompare(left.at));
}

async function editOperations(ctx, update) {
  const setState = ctx.updateState || ctx.commit;
  await setState(state => ({ ...state, operations: update(state.operations) }));
}

function requireCurrent(record, original) {
  if (!record || (record.history?.length ?? 0) !== (original.history?.length ?? 0)) {
    throw new Error('Este registro também mudou em outra sessão. Copie o que precisar deste rascunho e reabra a edição para conferir o registro atualizado.');
  }
}

function userAudit(ctx, description, details = '') {
  return audit(description, details, ctx.actor);
}

function stringField(name, title, value = '', { type = 'text', required = false, maxlength = 150, wide = false, privateField = false } = {}) {
  return '<label class="' + (wide ? 'ops-wide' : '') + '"><span>' + esc(title) + '</span><input name="' + name +
    '" type="' + type + '" value="' + esc(value) + '" maxlength="' + maxlength + '"' + (required ? ' required' : '') +
    (privateField ? ' autocomplete="off"' : '') + '></label>';
}

function selectField(name, title, options, value = '', { required = false, wide = false } = {}) {
  return '<label class="' + (wide ? 'ops-wide' : '') + '"><span>' + esc(title) + '</span><select name="' + name + '"' + (required ? ' required' : '') + '>' +
    options.map(([option, label]) => '<option value="' + esc(option) + '"' + (option === value ? ' selected' : '') +
      '>' + esc(label) + '</option>').join('') + '</select></label>';
}

function textAreaField(name, title, value = '', { maxlength = 400, rows = 3, wide = true } = {}) {
  return '<label class="' + (wide ? 'ops-wide' : '') + '"><span>' + esc(title) +
    '</span><textarea name="' + esc(name) + '" maxlength="' + maxlength + '" rows="' + rows + '">' + esc(value) + '</textarea></label>';
}

function reasonField(title = 'Motivo ou justificativa', value = '') {
  return textAreaField('reason', title, value);
}

function openForm(ctx, title, subtitle, fields, submit, onSubmit, configure) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ops-dialog';
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = '<form><header class="ops-dialog-head"><div><h2>' + esc(title) + '</h2><p>' + esc(subtitle) +
    '</p></div><button type="button" class="ops-close" aria-label="Fechar" data-close>' + icon('x', 19) +
    '</button></header><div class="ops-dialog-fields">' + fields + '</div>' +
    '<footer class="ops-dialog-actions">' +
    '<button type="button" class="button button-secondary" data-close>Cancelar</button>' +
    '<button class="button button-primary" type="submit">' + esc(submit) + '</button></footer></form>';
  const closeButtons = dialog.querySelectorAll('[data-close]');
  closeButtons.forEach(button => button.addEventListener('click', () => dialog.close()));
  const form = dialog.querySelector('form');
  const submitButton = form.querySelector('[type="submit"]');
  configure?.(form);
  dialog.addEventListener('cancel', event => {
    if (submitButton.disabled) event.preventDefault();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const data = Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, value.trim()]));
    if (submitButton.disabled) return;
    submitButton.disabled = true;
    closeButtons.forEach(button => { button.disabled = true; });
    let result;
    try {
      result = await onSubmit(data);
    } catch (problem) {
      if (dialog.open) {
        notifyAction(problem instanceof Error && problem.message ? problem.message : 'Não foi possível salvar. Tente novamente.',
          problem?.status === 409 ? 'warning' : 'error');
      }
      return;
    } finally {
      submitButton.disabled = false;
      closeButtons.forEach(button => { button.disabled = false; });
    }
    if (!dialog.open) return;
    if (typeof result === 'string' && result) {
      notifyAction(result, 'warning');
    } else {
      dialog.close();
      if (typeof result === 'function') result();
    }
  });
  if (showSessionDialog(dialog, ctx.dialogSession.signal)) form.querySelector('input, select, textarea')?.focus();
}

function registerId() {
  return globalThis.crypto.randomUUID?.() || Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)),
    value => value.toString(16).padStart(2, '0')).join('');
}

function normalizedDocument(value) {
  return String(value ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase();
}

function representativeFields(client) {
  return stringField('legalRepresentativeName', 'Nome do representante legal', client?.legalRepresentativeName) +
    stringField('legalRepresentativeCpf', 'CPF do representante legal', client?.legalRepresentativeCpf, { maxlength: 14, privateField: true });
}

function issuerCpfField(ctx) {
  if (ctx.isPreview || ctx.dialogSession.issuerCpf) return '';
  return stringField('issuerCpf', 'CPF do representante da SL (uma vez por sessão)', '',
    { required: true, maxlength: 14, wide: true, privateField: true });
}

function validOptionalCpf(value) {
  return !value || /^\d{11}$/.test(value.replace(/[.\-\s]/g, ''));
}

function agreementPreview(ctx, client, issuerCpf) {
  return () => {
    const session = ctx.dialogSession;
    if (!session.signal || session.signal.aborted) return;
    if (issuerCpf) session.issuerCpf = issuerCpf;
    ctx.openServiceAgreement({ client, issuerCpf: session.issuerCpf, isPreview: ctx.isPreview, signal: session.signal });
  };
}

function editAgreement(ctx, client) {
  if (!client) return;
  openForm(ctx, 'Gerar contrato', 'Confira o representante legal de ' + client.name + '.',
    representativeFields(client) + issuerCpfField(ctx), 'Gerar contrato', async ({ issuerCpf, ...representative }) => {
      if (!validOptionalCpf(representative.legalRepresentativeCpf)) return 'Confira o CPF do representante legal.';
      if (!validOptionalCpf(issuerCpf)) return 'Confira o CPF do representante da SL.';
      let registered;
      await editOperations(ctx, current => {
        const existing = current.clients.find(entry => entry.id === client.id);
        requireCurrent(existing, client);
        const history = [...(existing.history || []), userAudit(ctx, 'Contrato solicitado')];
        registered = { ...existing, ...representative, history };
        return { ...current, clients: current.clients.map(entry => entry.id === client.id ? registered : entry) };
      });
      return agreementPreview(ctx, registered, issuerCpf);
    });
}

function validateBillingCompany(clients, clientId, billingCompanyId) {
  if (!billingCompanyId) return;
  const byId = new Map(clients.map(client => [client.id, client]));
  const selected = byId.get(billingCompanyId);
  if (!selected || selected.status === 'archived') throw new Error('Selecione uma empresa pagadora disponível.');
  const visited = new Set([clientId]);
  for (let id = billingCompanyId; id; id = byId.get(id)?.billingCompanyId) {
    if (visited.has(id)) throw new Error('O vínculo de recebimento não pode formar um ciclo entre empresas.');
    visited.add(id);
  }
}

function editClient(ctx, client) {
  const payers = ctx.state.operations.clients.filter(entry => entry.id !== client?.id && entry.status !== 'archived');
  const payerOptions = [['', 'Sem empresa pagadora vinculada'],
    ...payers.map(entry => [entry.id, companyOptionLabel(entry)])];
  if (client?.billingCompanyId && !payers.some(entry => entry.id === client.billingCompanyId)) {
    payerOptions.push([client.billingCompanyId, 'Empresa vinculada indisponível']);
  }
  const ownerSuggestions = collectionOwnerOptions(
    ctx.state.operations.clients,
    [...(ctx.teamMembers ?? []), ctx.actor].filter(name => name && name !== 'Equipe SL'),
  );
  const collectionOwnerField = '<div class="ops-wide ops-owner-field">' +
    '<label><span>Responsável pela cobrança</span>' +
    '<input name="collectionOwner" type="text" maxlength="150" list="ops-collection-owners" placeholder="Quem acompanha a cobrança desta empresa na SL" value="' + esc(client?.collectionOwner ?? '') + '"></label>' +
    (ownerSuggestions.length
      ? '<datalist id="ops-collection-owners">' + ownerSuggestions.map(name => '<option value="' + esc(name) + '"></option>').join('') + '</datalist>' +
        '<div class="ops-owner-chips" role="group" aria-label="Sugestões de responsável pela cobrança">' +
        ownerSuggestions.map(name => '<button type="button" class="ops-owner-chip" data-pick-owner="' + esc(name) + '" aria-pressed="' +
          String(normalize(client?.collectionOwner) === normalize(name)) + '">' + esc(name) + '</button>').join('') + '</div>'
      : '') +
    '</div>';
  openForm(ctx, client ? 'Editar cadastro' : 'Novo cliente',
    'Informe os dados usados para acompanhar a empresa e o atendimento.',
    stringField('name', 'Nome exibido no painel', client?.name, { required: true }) +
    stringField('tradeName', 'Nome fantasia', client?.tradeName) +
    stringField('legalName', 'Razão social', client?.legalName, { wide: true }) +
    stringField('cnpj', 'CNPJ, se houver', client?.cnpj, { maxlength: 24 }) +
    stringField('taxRegime', 'Regime tributário', client?.taxRegime) +
    stringField('municipality', 'Município', client?.municipality) +
    stringField('segment', 'Segmento', client?.segment) +
    stringField('address', 'Endereço', client?.address, { maxlength: 250, wide: true }) +
    selectField('status', 'Situação', [['active', 'Ativo'], ['provisional', 'Provisório']], client?.status || 'provisional') +
    stringField('contactName', 'Nome do contato', client?.contactName) +
    stringField('payerName', 'Responsável pelo pagamento, se diferente', client?.payerName) +
    stringField('email', 'E-mail', client?.email, { type: 'email' }) +
    stringField('phone', 'Telefone', client?.phone, { type: 'tel', maxlength: 30 }) +
    collectionOwnerField +
    selectField('billingCompanyId', 'Empresa que centraliza o pagamento mensal', payerOptions, client?.billingCompanyId, { wide: true }) +
    textAreaField('billingNote', 'Observação sobre o recebimento mensal', client?.billingNote, { rows: 2 }) +
    '<fieldset class="ops-agreement-fields ops-wide"><legend>Dados para o contrato</legend>' +
      representativeFields(client) + (client ? '' : issuerCpfField(ctx)) + '</fieldset>',
    client ? 'Salvar cadastro' : 'Cadastrar e gerar contrato', async ({ issuerCpf, ...values }) => {
      if (!values.name) return 'Informe o nome da empresa.';
      if (!validOptionalCpf(values.legalRepresentativeCpf)) return 'Confira o CPF do representante legal.';
      if (!validOptionalCpf(issuerCpf)) return 'Confira o CPF do representante da SL.';
      const cnpj = normalizedDocument(values.cnpj);
      if (values.cnpj && (cnpj.length !== 14 || !/^\d{2}$/.test(cnpj.slice(-2)))) return 'Confira o formato do CNPJ.';
      const name = normalize(values.name);
      const legal = normalize(values.legalName);
      const id = client?.id || registerId();
      let company;
      await editOperations(ctx, current => {
        const duplicate = current.clients.find(entry => {
          if (entry.id === id) return false;
          const existingCnpj = normalizedDocument(entry.cnpj);
          if (cnpj && existingCnpj) return cnpj === existingCnpj;
          return normalize(entry.name) === name || (legal && normalize(entry.legalName) === legal);
        });
        if (duplicate) throw new Error('Já existe um cadastro para ' + duplicate.name + '.');
        const previous = current.clients.find(entry => entry.id === id);
        if (client) requireCurrent(previous, client);
        if (values.billingCompanyId !== previous?.billingCompanyId) validateBillingCompany(current.clients, id, values.billingCompanyId);
        const history = [...(previous?.history || []), userAudit(ctx, client ? 'Cadastro atualizado' : 'Cadastro criado')];
        if (!client) history.push(userAudit(ctx, 'Contrato solicitado'));
        company = { ...previous, ...values, id, history };
        return {
          ...current, clients: previous ? current.clients.map(entry => entry.id === id ? company : entry) : [...current.clients, company],
        };
      });
      ctx.navigate('clientes', { clientId: id });
      notifyAction(client ? 'Cadastro atualizado.' : 'Empresa cadastrada.');
      if (!client) return agreementPreview(ctx, company, issuerCpf);
    }, form => {
      const ownerInput = form.elements.collectionOwner;
      const chips = [...form.querySelectorAll('[data-pick-owner]')];
      if (!ownerInput || !chips.length) return;
      const syncChips = () => {
        const current = normalize(ownerInput.value);
        for (const chip of chips) chip.setAttribute('aria-pressed', String(current === normalize(chip.dataset.pickOwner)));
      };
      ownerInput.addEventListener('input', syncChips);
      for (const chip of chips) {
        chip.addEventListener('click', () => {
          const picked = chip.dataset.pickOwner;
          ownerInput.value = normalize(ownerInput.value) === normalize(picked) ? '' : picked;
          syncChips();
          ownerInput.focus();
        });
      }
    });
}

async function updateProcessValues(ctx, process, stored) {
  await editOperations(ctx, current => ({
    ...current,
    processes: process ? current.processes.map(entry => entry.id === process.id ? stored(entry) : entry) : [...current.processes, stored()],
  }));
}

function editProcess(ctx, process, clientId) {
  const { clients, services } = ctx.state.operations;
  if (!services.length) {
    ctx.navigate('servicos', { view: 'catalogo' });
    return;
  }
  if (!clients.length) {
    editClient(ctx);
    return;
  }

  const stageOptions = Object.entries(stages);
  const clientOptions = clients.map(entry => [entry.id, companyOptionLabel(entry)]);
  const typeOptions = services.map(entry => [entry.id, entry.name]);
  openForm(ctx, process ? 'Editar atendimento' : 'Novo atendimento',
    'Defina a etapa, a próxima ação e quem responde pelo acompanhamento.',
    stringField('title', 'Nome do atendimento', process?.title, { required: true, wide: true }) +
    (process ? '' : selectField('clientId', 'Cliente', clientOptions, clientId, { required: true }) +
      selectField('typeId', 'Serviço', typeOptions, '', { required: true })) +
    stringField('owner', 'Responsável', process?.owner, { required: true }) +
    stringField('dueDate', 'Prazo', process?.dueDate || ctx.reference || today(), { type: 'date', required: true }) +
    stringField('nextAction', 'Próxima ação', process?.nextAction, { required: true, wide: true }) +
    selectField('status', 'Etapa', stageOptions, process?.status || 'new', { required: true, wide: true }) +
    reasonField('Motivo do cancelamento', process?.status === 'cancelled' ? process.cancelReason : ''),
    process ? 'Salvar atendimento' : 'Iniciar atendimento', async values => {
      if (!values.title || !values.owner || !values.nextAction) return 'Informe o nome, o responsável e a próxima ação.';
      if (values.status === 'cancelled' && !values.reason) return 'Informe o motivo do cancelamento.';
      const id = process?.id || registerId();
      const typeId = process?.typeId || values.typeId;
      const cancellation = values.status === 'cancelled' ? values.reason : '';
      const event = process?.status !== values.status
        ? 'Etapa atualizada para ' + stages[values.status].toLocaleLowerCase('pt-BR')
        : 'Atendimento atualizado';
      await updateProcessValues(ctx, process, entry => {
        if (process) requireCurrent(entry, process);
        const workflow = serviceWorkflow((ctx.getState?.() ?? ctx.state).operations.services.find(service => service.id === typeId));
        if (values.status === 'filed' && workflow === 'general' && process?.status !== 'filed') {
          throw new Error('O serviço já não oferece a etapa de protocolo. Selecione outra etapa.');
        }
        return {
          ...entry, id, typeId, clientId: process?.clientId || values.clientId, title: values.title, owner: values.owner,
          dueDate: values.dueDate, nextAction: values.nextAction, status: values.status,
          cancelReason: cancellation,
          checklist: entry?.checklist || (workflow === 'opening' ? openingChecklist() : []),
          history: [...(entry?.history || []), userAudit(ctx, process ? event : 'Atendimento iniciado', cancellation)],
        };
      });
      ctx.navigate('servicos', { processId: id });
      notifyAction(process ? 'Atendimento atualizado.' : 'Atendimento iniciado.');
    }, form => {
      const status = form.elements.status;
      const type = form.elements.typeId;
      const reason = form.elements.reason;
      const update = () => {
        const typeId = process?.typeId || type.value;
        const filed = status.querySelector('[value="filed"]');
        filed.disabled = serviceWorkflow(services.find(service => service.id === typeId)) === 'general' && process?.status !== 'filed';
        if (filed.disabled && status.value === 'filed') status.value = 'review';
        reason.required = status.value === 'cancelled';
        reason.closest('label').hidden = !reason.required;
      };
      status.addEventListener('change', update);
      type?.addEventListener('change', update);
      update();
    });
}

function editChecklistItem(ctx, process, item) {
  if (!process || !item) return;
  const stageOptions = [[item.status, checklistStages[item.status]],
    ...checklistTransitions[item.status].map(status => [status, checklistStages[status]])];
  openForm(ctx, 'Atualizar checklist', item.title,
    selectField('status', 'Situação do item', stageOptions, item.status, { required: true, wide: true }) +
    reasonField('Motivo ou justificativa', item.reason), 'Salvar situação', async values => {
      const needsReason = ['returned', 'notApplicable'].includes(values.status);
      if (needsReason && !values.reason) return 'Informe o motivo da devolução ou da dispensa.';
      if (values.status === item.status && (!needsReason || values.reason === item.reason)) return;
      const reason = needsReason ? values.reason : '';
      await updateProcessValues(ctx, process, entry => ({
        ...entry, checklist: entry.checklist.map(current => {
          if (current.id !== item.id) return current;
          requireCurrent(current, item);
          return { ...current, status: values.status, reason, history: [...current.history, userAudit(ctx, checklistStages[values.status], reason)] };
        }),
      }));
      notifyAction('Situação do checklist atualizada.');
    }, form => {
      const status = form.elements.status;
      const reason = form.elements.reason;
      const update = () => {
        reason.required = ['returned', 'notApplicable'].includes(status.value);
        reason.closest('label').hidden = !reason.required;
      };
      status.addEventListener('change', update);
      update();
    });
}

function addPartner(ctx, process) {
  if (!process || serviceWorkflow(ctx.state.operations.services.find(service => service.id === process.typeId)) !== 'opening') return;
  openForm(ctx, 'Adicionar sócio', 'Crie um item para acompanhar os documentos deste sócio.',
    stringField('name', 'Nome do sócio', '', { required: true, wide: true }), 'Adicionar ao checklist', async values => {
      if (!values.name) return 'Informe o nome do sócio.';
      const title = 'Documentos pessoais · ' + values.name;
      const registered = { id: registerId(), title, status: 'requested', history: [userAudit(ctx, 'Item solicitado')] };
      await updateProcessValues(ctx, process, entry => {
        if (entry.checklist.some(item => normalize(item.title) === normalize(title))) throw new Error('O sócio já tem um item no checklist.');
        return { ...entry, checklist: [...entry.checklist, registered] };
      });
      notifyAction('Sócio adicionado ao checklist.');
    });
}

function editService(ctx, service) {
  openForm(ctx, service ? 'Editar serviço' : 'Novo serviço', 'Os atendimentos cadastrados continuam vinculados ao serviço.',
    stringField('name', 'Nome do serviço', service?.name, { required: true, wide: true }) +
    stringField('family', 'Categoria', service?.family, { required: true, wide: true }) +
    stringField('description', 'Descrição', service?.description, { maxlength: 250, wide: true }) +
    selectField('workflow', 'Fluxo de atendimento', [['general', 'Acompanhamento geral'], ['opening', 'Abertura com checklist e protocolo'],
      ['protocol', 'Acompanhamento com protocolo']], service ? serviceWorkflow(service) : 'general', { wide: true }),
    'Salvar serviço', async values => {
      if (!values.name || !values.family) return 'Informe o nome e a categoria.';
      const id = service?.id || registerId();
      await editOperations(ctx, current => {
        const existing = current.services.find(entry => entry.id === id);
        if (service) requireCurrent(existing, service);
        if (current.services.some(entry => entry.id !== id && normalize(entry.name) === normalize(values.name))) {
          throw new Error('Já existe um serviço com esse nome.');
        }
        const history = [...(existing?.history || []), userAudit(ctx, service ? 'Serviço atualizado' : 'Serviço cadastrado')];
        const updated = { ...existing, ...values, id, history };
        return { ...current, services: service ? current.services.map(entry => entry.id === id ? updated : entry) : [...current.services, updated] };
      });
      notifyAction(service ? 'Serviço atualizado.' : 'Serviço cadastrado.');
    });
}

function loadInitialCatalog(ctx) {
  openForm(ctx, 'Carregar catálogo inicial', 'Os serviços que já estão cadastrados serão mantidos. Só serão adicionados os serviços que faltam.', '',
    'Adicionar serviços', async () => {
      let added = 0;
      await editOperations(ctx, current => {
        const additions = missingServices(current.services).map(([id, name, family, description]) => ({
          id, name, family, description, workflow: serviceWorkflow({ id, name }), history: [userAudit(ctx, 'Serviço do catálogo inicial cadastrado')],
        }));
        added = additions.length;
        return { ...current, services: [...current.services, ...additions] };
      });
      if (added > 0) notifyAction(added === 1 ? '1 serviço adicionado ao catálogo.' : `${added} serviços adicionados ao catálogo.`);
      else notifyAction('O catálogo inicial já está completo.', 'info');
    });
}

function addTask(ctx) {
  const clients = ctx.state.operations.clients.map(entry => [entry.id, companyOptionLabel(entry)]);
  openForm(ctx, 'Nova tarefa', 'Adicione uma ação operacional à agenda.',
    stringField('title', 'Tarefa', '', { required: true, wide: true }) +
    selectField('clientId', 'Empresa, se houver', [['', 'Escritório'], ...clients], '', { wide: true }) +
    stringField('owner', 'Responsável', '', { required: true }) +
    stringField('date', 'Prazo', ctx.reference || today(), { type: 'date', required: true }),
    'Salvar tarefa', async values => {
      if (!values.title || !values.owner) return 'Informe a tarefa e o responsável.';
      const task = { ...values, clientId: values.clientId || null, id: registerId(), status: 'open', history: [userAudit(ctx, 'Tarefa criada')] };
      await editOperations(ctx, current => ({ ...current, tasks: [...current.tasks, task] }));
      notifyAction('Tarefa criada.');
    });
}

function companyStatement(ctx, client) {
  if (!client || ctx.canAccessFinance === false) return;
  const { start, end } = monthRange(localDate());
  openForm(ctx, 'Extrato da empresa', 'Escolha o período do demonstrativo de cobranças e recebimentos.',
    stringField('start', 'Data inicial', start, { type: 'date', required: true }) +
    stringField('end', 'Data final', end, { type: 'date', required: true }),
    'Gerar extrato', async (period) => {
      if (period.start > period.end) return 'A data final precisa ser igual ou posterior à inicial.';
      const { operations, finance } = ctx.getState?.() ?? ctx.state;
      const payer = resolveBillingPayer(operations.clients, client.id);
      return () => ctx.openCompanyStatement({
        client, finance, ...period, payer: payer?.id !== client.id ? payer : undefined,
        isPreview: ctx.isPreview, signal: ctx.dialogSession.signal,
      });
    }, form => {
      const minimum = () => { form.elements.end.min = form.elements.start.value; };
      form.elements.start.addEventListener('input', minimum);
      minimum();
    });
}

async function toggleTask(ctx, id) {
  let message;
  await editOperations(ctx, current => {
    const task = current.tasks.find(entry => entry.id === id);
    if (!task) throw new Error('Esta tarefa não está mais disponível na agenda.');
    const reopening = task.status === 'done';
    message = reopening ? 'Tarefa reaberta' : 'Tarefa concluída';
    const updated = { ...task, status: reopening ? 'open' : 'done',
      history: [...(task.history || []), userAudit(ctx, message)] };
    return { ...current, tasks: current.tasks.map(entry => entry.id === id ? updated : entry) };
  });
  notifyAction(message + '.');
}

const writeActions = new Set([
  'new-client', 'edit-client', 'client-agreement', 'new-process', 'edit-process', 'edit-item',
  'new-partner', 'new-service', 'edit-service', 'load-catalog', 'new-task', 'toggle-task',
]);

async function handleAction(area, ctx, button) {
  const actionName = button.dataset.action;
  const id = button.dataset.id;
  if (ctx.canEdit === false && writeActions.has(actionName)) return;
  const { clients, services, processes } = ctx.state.operations;
  const process = processes.find(entry => entry.id === (area.dataset.process || id));
  switch (actionName) {
    case 'back-clients': ctx.navigate('clientes'); break;
    case 'client-detail': ctx.navigate('clientes', { clientId: id }); break;
    case 'client-finance': ctx.navigate('financeiro', { clientId: id }); break;
    case 'managed-finance':
      if (ctx.canAccessFinance) ctx.navigate('financeiro-empresa', { companyId: id });
      break;
    case 'client-open': ctx.navigate('financeiro', { clientId: id, view: 'receivable', status: 'em-aberto' }); break;
    case 'client-overdue': ctx.navigate('financeiro', { clientId: id, metric: 'overdueReceivable' }); break;
    case 'client-title': ctx.navigate('financeiro', { titleId: id, view: 'receivable' }); break;
    case 'client-movement': ctx.navigate('financeiro', { titleId: id, movementId: button.dataset.movement, view: 'activity' }); break;
    case 'client-recurrences': ctx.navigate('financeiro', { clientId: id, view: 'recurrences' }); break;
    case 'client-statement': companyStatement(ctx, clients.find(entry => entry.id === id)); break;
    case 'back-services': ctx.navigate('servicos'); break;
    case 'process-detail': ctx.navigate('servicos', { processId: id }); break;
    case 'back-agenda': ctx.navigate('agenda'); break;
    case 'catalog': ctx.navigate('servicos', { view: 'catalogo' }); break;
    case 'process-receipts':
      if (process) ctx.navigate('financeiro', { clientId: process.clientId, serviceId: process.id, receipts: true });
      break;
    case 'process-finance':
    case 'create-charge':
      if (process) ctx.navigate('financeiro', {
        clientId: process.clientId, serviceId: process.id, ...(actionName === 'create-charge' ? { create: true } : {}),
      });
      break;
    case 'new-client': editClient(ctx); break;
    case 'edit-client': editClient(ctx, clients.find(entry => entry.id === id)); break;
    case 'client-agreement': editAgreement(ctx, clients.find(entry => entry.id === id)); break;
    case 'new-process': editProcess(ctx, null, id); break;
    case 'edit-process': editProcess(ctx, process); break;
    case 'edit-item': editChecklistItem(ctx, process, process?.checklist.find(item => item.id === id)); break;
    case 'new-partner': addPartner(ctx, process); break;
    case 'new-service': editService(ctx); break;
    case 'load-catalog': loadInitialCatalog(ctx); break;
    case 'edit-service': editService(ctx, services.find(entry => entry.id === id)); break;
    case 'new-task': addTask(ctx); break;
    case 'toggle-task': await toggleTask(ctx, id); break;
  }
}

export function renderOperations(page, ctx) {
  const area = document.createElement('div');
  area.className = 'ops-view' + (ctx.canEdit === false ? ' ops-read-only' : '');
  const render = { clientes: renderClients, servicos: renderServices, agenda: renderAgenda }[page];
  render?.(area, ctx);
  area.addEventListener('click', async event => {
    const button = event.target.closest('button[data-action]');
    if (!button || !area.contains(button)) return;
    const changesTask = button.dataset.action === 'toggle-task';
    if (changesTask) button.disabled = true;
    try {
      await handleAction(area, ctx, button);
    } catch (problem) {
      if (!ctx.dialogSession?.signal?.aborted) {
        notifyAction(problem instanceof Error && problem.message ? problem.message : 'Não foi possível atualizar. Tente novamente.',
          problem?.status === 409 ? 'warning' : 'error');
      }
    } finally {
      if (changesTask) button.disabled = false;
    }
  });
  return area;
}
