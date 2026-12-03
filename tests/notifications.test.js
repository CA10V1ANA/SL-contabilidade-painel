import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addDays, correctTitle, createAccount, createTitle, localDate, money, recordSettlement, reverseSettlement,
} from '../src/finance.js';
import { buildNotifications } from '../src/notification-rules.js';

function fixture() {
  const today = localDate();
  const openingDate = addDays(today, -10);
  const finance = { accounts: [], titles: [], settlements: [], audit: [] };
  const operations = { clients: [], processes: [], tasks: [] };
  const state = { finance, operations };
  const account = createAccount(finance, { name: 'Caixa', openingDate, openingBalance: 100_000 });
  const input = {
    direction: 'receber', category: 'Honorários contábeis', party: 'Empresa fictícia',
    description: 'Mensalidade', amount: 10_000, dueDate: today, issuedDate: openingDate, accountId: account.id,
  };
  return { state, finance, operations, account, input, today };
}

test('baixas parciais atualizam a pendência e estornos reabrem o saldo', () => {
  const { state, finance, account, input, today } = fixture();
  const title = createTitle(finance, { ...input, dueDate: addDays(today, -1) });
  const options = { canAccessFinance: true, reference: today };
  const original = buildNotifications(state, options).pending[0];
  assert.deepEqual(original.filters, { titleId: title.id, view: 'receivable' });
  assert.equal(original.tone, 'red');
  assert.ok(original.detail.includes(money(10_000)));

  recordSettlement(finance, title.id, { amount: 3_000, date: today, accountId: account.id });
  const partial = buildNotifications(state, options).pending[0];
  assert.equal(partial.id, original.id);
  assert.ok(partial.detail.includes(money(7_000)));

  const balance = recordSettlement(finance, title.id, { amount: 7_000, date: today, accountId: account.id });
  assert.equal(buildNotifications(state, options).pending.length, 0);
  const reversal = reverseSettlement(finance, balance.id, { date: today, reason: 'Baixa incorreta' });
  const reopened = buildNotifications(state, options);
  assert.ok(reopened.pending[0].detail.includes(money(7_000)));
  assert.equal(reopened.recent.find(item => item.id === `movement:${reversal.id}`).title, 'Recebimento estornado · Empresa fictícia');
});

test('vencimento de hoje, atraso e cancelamento geram estados diferentes', () => {
  const { state, finance, input, today } = fixture();
  const payable = createTitle(finance, { ...input, direction: 'pagar', category: 'Locação', description: 'Aluguel' });
  const cancelled = createTitle(finance, { ...input, description: 'Em duplicidade' });
  correctTitle(finance, cancelled.id, { reason: 'Duplicidade' });
  const options = { canAccessFinance: true, reference: today };
  const due = buildNotifications(state, options).pending;
  assert.equal(due.length, 1);
  assert.deepEqual(due[0].filters, { titleId: payable.id, view: 'payable' });
  assert.equal(due[0].title, 'Conta a pagar vence hoje · Empresa fictícia');
  assert.equal(due[0].tone, 'amber');
  const overdue = buildNotifications(state, { ...options, reference: addDays(today, 1) }).pending;
  assert.equal(overdue.length, 1);
  assert.notEqual(overdue[0].id, due[0].id);
  assert.equal(overdue[0].tone, 'red');
});

test('atividade financeira cobre sete datas, sem incluir movimentações futuras', () => {
  const { state, finance, account, input, today } = fixture();
  const title = createTitle(finance, { ...input, direction: 'pagar', category: 'Locação', description: 'Aluguel' });
  const older = recordSettlement(finance, title.id, { amount: 500, date: addDays(today, -7), accountId: account.id });
  const earliest = recordSettlement(finance, title.id, { amount: 1_000, date: addDays(today, -6), accountId: account.id });
  older.createdAt = `${older.date}T12:00:00`;
  earliest.createdAt = `${earliest.date}T12:00:00`;
  const current = recordSettlement(finance, title.id, { amount: 2_000, date: addDays(today, -8), accountId: account.id });
  finance.settlements.push({ ...current, id: 'future', date: addDays(today, 1) });

  const { recent } = buildNotifications(state, { canAccessFinance: true, reference: today });
  assert.deepEqual(recent.map(item => item.id), [`movement:${current.id}`, `movement:${earliest.id}`]);
  assert.equal(recent[0].title, 'Pagamento registrado · Empresa fictícia');
  assert.equal(recent[0].date, today);
  assert.match(recent[0].detail, /Data efetiva/u);
  assert.deepEqual(recent[0].filters, { titleId: title.id, movementId: current.id, view: 'activity' });
});

test('prazos respeitam o estado dos registros e podem ser exibidos sem acesso ao Financeiro', () => {
  const { state, finance, operations, account, input, today } = fixture();
  const title = createTitle(finance, input);
  recordSettlement(finance, title.id, { amount: 1_000, date: today, accountId: account.id });
  const task = { id: 'shared-id', date: addDays(today, -1), title: 'Enviar documentos', status: 'open' };
  const process = { id: 'shared-id', dueDate: today, title: 'Abertura da empresa', status: 'waiting' };
  operations.tasks.push(task, { ...task, id: 'done-task', status: 'done' }, { ...task, id: 'future-task', date: addDays(today, 1) });
  operations.processes.push(process, { ...process, id: 'done-process', status: 'done' }, { ...process, id: 'cancelled-process', status: 'cancelled' });

  const { pending, recent } = buildNotifications(state, { canAccessFinance: false, reference: today });
  assert.deepEqual(recent, []);
  assert.deepEqual(pending.map(item => [item.page, item.filters, item.title]), [
    ['agenda', { taskId: task.id }, task.title],
    ['servicos', { processId: process.id }, process.title],
  ]);
  assert.equal(pending[0].tone, 'red');
  assert.equal(pending[1].tone, 'amber');
  assert.notEqual(pending[0].id, pending[1].id);
});
