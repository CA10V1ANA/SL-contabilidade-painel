import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addDays, companyFinanceSummary, correctTitle, createAccount, createTitle, financeOverview, getTitle, listTitles,
  localDate, recordSettlement, resolveBillingPayer, reverseSettlement,
} from '../src/finance.js';

function fixture() {
  const today = localDate();
  const openingDate = addDays(today, -5);
  const finance = { accounts: [], titles: [], settlements: [], audit: [] };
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
