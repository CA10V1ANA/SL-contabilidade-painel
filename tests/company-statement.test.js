import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCompanyStatement } from '../src/company-statement.js';
import { addDays, correctTitle, createAccount, createTitle, localDate, recordSettlement, reverseSettlement } from '../src/finance.js';

test('extrato usa vencimentos e movimentos do recorte, respeita a posição e separa as empresas', () => {
  const today = localDate();
  const day = offset => addDays(today, offset);
  const finance = { accounts: [], titles: [], settlements: [], audit: [] };
  const account = createAccount(finance, { name: 'Caixa', openingDate: day(-20), openingBalance: 0 });
  const charge = (description, dueDate, clientId = 'empresa') => createTitle(finance, {
    clientId, description, dueDate, direction: 'receber', category: 'Honorários contábeis',
    party: clientId, amount: 10_000, issuedDate: day(-20), accountId: account.id,
  });
  const receive = (title, amount, date) => recordSettlement(finance, title.id, { amount, date, accountId: account.id });
  const dueInPeriod = charge('Mensalidade vigente', day(-5));
  const dueEarlier = charge('Mensalidade anterior', day(-12));
  const cancelled = charge('Cobrança lançada indevidamente', day(-4));
  const other = charge('Mensalidade de outra empresa', day(-5), 'outra');
  const reversed = receive(dueInPeriod, 4000, day(-4));
  reverseSettlement(finance, reversed.id, { date: day(-3), reason: 'Recebimento estornado' });
  const earlierReceipt = receive(dueEarlier, 3000, day(-7));
  const laterReceipt = receive(dueEarlier, 2000, day(-1));
  receive(other, 8000, day(-5));
  correctTitle(finance, cancelled.id, { reason: 'Cobrança indevida' });

  const historical = buildCompanyStatement(finance, 'empresa', { start: day(-8), end: day(-2) }, today);
  assert.deepEqual(historical.charges.map(title => title.id), [dueInPeriod.id, cancelled.id]);
  assert.deepEqual(historical.movements.map(movement => movement.id), [
    earlierReceipt.id, reversed.id, finance.settlements.find(movement => movement.kind === 'reversal').id,
  ]);
  assert.equal(historical.charged, 20_000);
  assert.equal(historical.netReceived, 3000);
  assert.equal(historical.outstanding, 27_000);

  const projectedPeriod = buildCompanyStatement(finance, 'empresa', { start: day(-8), end: day(7) }, today);
  assert.equal(projectedPeriod.reference, today);
  assert.equal(projectedPeriod.movements.at(-1).id, laterReceipt.id);
  assert.equal(projectedPeriod.charges.at(-1).status, 'cancelado');
  assert.equal(projectedPeriod.charged, 10_000);
  assert.equal(projectedPeriod.netReceived, 5000);
  assert.equal(projectedPeriod.outstanding, 15_000);
});
