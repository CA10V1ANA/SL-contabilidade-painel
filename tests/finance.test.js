import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addDays, canDeleteTitle, categories, collectionOwnerOptions, collectionOwnerSummary, companyFinanceSummary,
  correctTitle, createAccount, createTitle, deleteTitle, financeOverview, getTitle, listMovements, listTitles,
  localDate, recordSettlement, resolveBillingPayer, reverseSettlement, UNASSIGNED_COLLECTION_OWNER,
} from '../src/finance.js';

function fixture() {
  const today = localDate();
  const openingDate = addDays(today, -5);
  const finance = { accounts: [], titles: [], settlements: [], audit: [], collectionEvents: [] };
  const account = createAccount(finance, { name: 'Caixa', openingDate, openingBalance: 100_000 });
  const input = {
    direction: 'receber', category: 'Honorários contábeis', party: 'Cliente fictício',
    description: 'Mensalidade', amount: 10_000, dueDate: today, issuedDate: openingDate, accountId: account.id,
  };
  return { finance, account, input, today, openingDate };
}

test('resumo usa o saldo após as baixas, respeita o vencimento de hoje e não duplica o saldo da pagadora', () => {
  const { finance, account, input, today } = fixture();
  const debtor = { id: 'atendida', status: 'active', billingCompanyId: 'grupo' };
  const group = { id: 'grupo', status: 'active' };
  assert.equal(resolveBillingPayer([debtor, group], debtor.id), group);
  assert.equal(resolveBillingPayer([debtor, { ...group, status: 'archived' }], debtor.id), undefined);
  const bill = createTitle(finance, { ...input, clientId: group.id, dueDate: addDays(today, -1) });
  const next = createTitle(finance, { ...input, clientId: debtor.id, description: 'Serviço avulso' });
  const paid = recordSettlement(finance, bill.id, { date: today, amount: 3_000, accountId: account.id });
  const groupSummary = companyFinanceSummary(finance, group.id, today);
  assert.equal(groupSummary.outstanding, 7_000);
  assert.equal(groupSummary.overdue, 7_000);
  assert.equal(groupSummary.latest.id, paid.id);
  const companySummary = companyFinanceSummary(finance, debtor.id, today);
  assert.equal(companySummary.outstanding, 10_000);
  assert.equal(companySummary.overdue, 0);
  assert.equal(companySummary.next.id, next.id);
  assert.equal(companySummary.latest, undefined);
  reverseSettlement(finance, paid.id, { date: today, reason: 'Registro feito por engano' });
  const afterReversal = companyFinanceSummary(finance, group.id, today);
  assert.equal(afterReversal.overdue, 10_000);
  assert.equal(afterReversal.latest, undefined);
});

test('conta com saldo desconhecido é distinta de zero e nome duplicado é recusado', () => {
  const { finance, openingDate } = fixture();
  const unknown = createAccount(finance, { name: 'Conta pendente', openingDate, openingBalance: null });
  const zero = createAccount(finance, { name: 'Conta nova', openingDate, openingBalance: 0 });
  assert.equal(financeOverview(finance, { accountId: unknown.id }).balance, null);
  assert.equal(financeOverview(finance, { accountId: zero.id }).balance, 0);
  assert.throws(() => createAccount(finance, { name: ' CÁIXA ', openingDate, openingBalance: 0 }), /já existe/i);
});

test('substituição preserva o título original e respeita a data de posição', () => {
  const { finance, input, openingDate } = fixture();
  const original = createTitle(finance, input);
  const replacement = correctTitle(finance, original.id, { reason: 'Ajuste no valor', requestId: 'corrigir' }, { ...input, amount: 12_000 });
  assert.equal(finance.titles.find(t => t.id === original.id).amount, 10_000);
  assert.equal(getTitle(finance, original.id, openingDate).remaining, 10_000);
  assert.equal(getTitle(finance, original.id).cancellation.replacementTitleId, replacement.id);
  assert.deepEqual(listTitles(finance, { status: 'em-aberto' }).map(t => t.id), [replacement.id]);
  assert.equal(financeOverview(finance).receivable, 12_000);
});

test('cancelamento exige estorno e impede uma nova baixa no título antigo', () => {
  const { finance, account, input, today } = fixture();
  const title = createTitle(finance, input);
  const payment = { amount: 3_000, date: today, accountId: account.id };
  const settlement = recordSettlement(finance, title.id, payment);
  assert.throws(() => correctTitle(finance, title.id, { reason: 'Duplicidade' }), /estorne/i);
  reverseSettlement(finance, settlement.id, { date: today, reason: 'Teste de estorno' });
  correctTitle(finance, title.id, { reason: 'Duplicidade' });
  assert.throws(() => recordSettlement(finance, title.id, payment), /cancelado/i);
  assert.equal(financeOverview(finance).balance, 100_000);
  assert.equal(financeOverview(finance).receivable, 0);
  assert.doesNotThrow(() => createTitle(finance, { ...input, issuedDate: today }));
});

test('exclusão remove lançamento sem baixa ativa, exige estorno antes e limpa referências', () => {
  const { finance, account, input, today } = fixture();
  const original = createTitle(finance, input);
  const replacement = correctTitle(finance, original.id, { reason: 'Valor ajustado', requestId: 'req-subst' }, { ...input, amount: 15_000 });
  finance.collectionEvents.push({
    id: 'col-1', titleId: replacement.id, status: 'noResponse', note: 'Sem retorno',
    promiseDate: null, nextContactDate: null, author: 'Equipe', createdAt: `${today}T12:00:00.000Z`,
  });
  const settlement = recordSettlement(finance, replacement.id, { date: today, amount: 5_000, accountId: account.id });
  assert.equal(canDeleteTitle(finance, replacement.id), false);
  assert.throws(() => deleteTitle(finance, replacement.id), /estorne/i);

  reverseSettlement(finance, settlement.id, { date: today, reason: 'Baixa incorreta' });
  assert.equal(canDeleteTitle(finance, replacement.id), true);
  deleteTitle(finance, replacement.id);

  assert.equal(finance.titles.some(t => t.id === replacement.id), false);
  assert.equal(finance.settlements.some(m => m.titleId === replacement.id), false);
  assert.equal(finance.audit.some(e => e.titleId === replacement.id), false);
  assert.equal(finance.collectionEvents.length, 0);
  assert.equal(finance.audit.find(e => e.titleId === original.id && e.action === 'title-cancelled').replacementTitleId, undefined);
  assert.equal(financeOverview(finance).balance, 100_000);
});

test('categorias de contas a pagar incluem Empréstimo, Financiamento e Consórcio', () => {
  const { finance, account, today } = fixture();
  for (const category of ['Empréstimo', 'Financiamento', 'Consórcio']) {
    assert.ok(categories.pagar.includes(category));
    const created = createTitle(finance, {
      direction: 'pagar', category, party: 'Banco Exemplo',
      description: `Parcela de ${category}`, amount: 25_000, dueDate: today, accountId: account.id,
    });
    assert.equal(created.category, category);
  }
});

test('carteira e filtros por responsável pela cobrança separam recebimentos e inadimplência', () => {
  const { finance, account, input, today } = fixture();
  const clients = [
    { id: 'c1', name: 'Empresa A', status: 'active', collectionOwner: 'Sandro Lima' },
    { id: 'c2', name: 'Empresa B', status: 'active', collectionOwner: 'Maria Souza' },
    { id: 'c3', name: 'Empresa C', status: 'active', collectionOwner: '' },
  ];
  const sandroOverdue = createTitle(finance, { ...input, clientId: 'c1', party: 'Empresa A', description: 'Vencida A', amount: 40_000, dueDate: addDays(today, -5) });
  const sandroPaid = createTitle(finance, { ...input, clientId: 'c1', party: 'Empresa A', description: 'Paga A', amount: 30_000, dueDate: today });
  recordSettlement(finance, sandroPaid.id, { date: today, amount: 30_000, accountId: account.id });
  createTitle(finance, { ...input, clientId: 'c2', party: 'Empresa B', description: 'A vencer B', amount: 50_000, dueDate: addDays(today, 10) });
  createTitle(finance, { ...input, clientId: 'c3', party: 'Empresa C', description: 'Sem responsável', amount: 12_000, dueDate: addDays(today, -2) });

  assert.deepEqual(collectionOwnerOptions(clients, ['sandro lima', 'Nova Pessoa']), ['Maria Souza', 'Nova Pessoa', 'Sandro Lima']);

  const summary = collectionOwnerSummary(finance, clients, { reference: today });
  assert.equal(summary.length, 3);
  assert.deepEqual(summary.map(row => row.label), ['Sandro Lima', 'Maria Souza', 'Sem responsável']);
  assert.equal(summary[0].received, 30_000);
  assert.equal(summary[0].receivable, 40_000);
  assert.equal(summary[0].overdue, 40_000);
  assert.equal(summary[0].overdueCount, 1);
  assert.equal(summary[1].receivable, 50_000);
  assert.equal(summary[1].overdue, 0);
  assert.equal(summary[2].key, UNASSIGNED_COLLECTION_OWNER);
  assert.equal(summary[2].overdue, 12_000);

  const sandroTitles = listTitles(finance, { direction: 'receber', status: 'em-aberto', collectionOwner: 'Sandro Lima', clients, reference: today });
  assert.deepEqual(sandroTitles.map(t => t.id), [sandroOverdue.id]);
  const unassignedTitles = listTitles(finance, { direction: 'receber', collectionOwner: UNASSIGNED_COLLECTION_OWNER, clients, reference: today });
  assert.equal(unassignedTitles.length, 1);
  const sandroMovements = listMovements(finance, { direction: 'receber', collectionOwner: 'Sandro Lima', clients, reference: today });
  assert.equal(sandroMovements.length, 1);
  assert.equal(sandroMovements[0].amount, 30_000);
});
