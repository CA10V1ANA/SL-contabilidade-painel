import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dailyFinanceQueue } from '../src/daily-finance-queue.js';
import { addDays, correctTitle, createAccount, createTitle, localDate, reconcileSettlement, recordSettlement, reverseSettlement } from '../src/finance.js';

function fixture() {
  const today = localDate();
  const openingDate = addDays(today, -10);
  const finance = { accounts: [], titles: [], settlements: [], audit: [], collectionEvents: [] };
  const account = createAccount(finance, { name: 'Caixa', openingDate, openingBalance: 0 });
  const title = (description, fields = {}) => createTitle(finance, {
    description, direction: 'receber', category: 'Honorários contábeis', party: 'Empresa fictícia',
    accountId: account.id, amount: 10_000, issuedDate: openingDate, dueDate: today, ...fields,
  });
  const receive = (record, amount) => recordSettlement(finance, record.id, { amount, date: today, accountId: account.id });
  return { finance, today, title, receive };
}

test('fila usa o último contato, exclui títulos encerrados e só mostra datas até hoje', () => {
  const { finance, today, title, receive } = fixture();
  const open = title('Em aberto');
  const rescheduled = title('Novo contato');
  const paid = title('Paga');
  const cancelled = title('Cancelada');
  finance.collectionEvents.push(
    { titleId: open.id, status: 'promised', promiseDate: today, nextContactDate: addDays(today, -1) },
    { titleId: rescheduled.id, status: 'promised', promiseDate: today, nextContactDate: today },
    { titleId: rescheduled.id, status: 'contacted', nextContactDate: addDays(today, 1) },
    { titleId: paid.id, status: 'promised', promiseDate: today, nextContactDate: today },
    { titleId: cancelled.id, status: 'promised', promiseDate: today, nextContactDate: today },
  );
  receive(open, 4_000);
  receive(paid, 10_000);
  correctTitle(finance, cancelled.id, { reason: 'Cobrança cancelada' });

  const { promises, contacts } = dailyFinanceQueue(finance, today);
  assert.deepEqual(promises.map(row => [row.titleId, row.date, row.amount]), [[open.id, today, 6_000]]);
  assert.deepEqual(contacts.map(row => [row.titleId, row.date]), [[open.id, addDays(today, -1)]]);
});

test('conferência mostra só recebimentos ativos e some após conferir ou estornar', () => {
  const { finance, today, title, receive } = fixture();
  const receivable = title('Mensalidade');
  const payable = title('Aluguel', { direction: 'pagar', category: 'Locação' });
  const pending = receive(receivable, 1_000);
  const reconciled = receive(receivable, 2_000);
  const reversed = receive(receivable, 3_000);
  receive(payable, 4_000);
  reconcileSettlement(finance, reconciled.id, { date: today });
  reverseSettlement(finance, reversed.id, { date: today, reason: 'Baixa incorreta' });

  assert.deepEqual(dailyFinanceQueue(finance, today).receipts.map(row => [row.movementId, row.titleId]), [[pending.id, receivable.id]]);
  reconcileSettlement(finance, pending.id, { date: today });
  assert.deepEqual(dailyFinanceQueue(finance, today).receipts, []);
});
