import { listMovements, listTitles, localDate } from './finance.js';

export function buildCompanyStatement(finance, clientId, { start, end }, today = localDate()) {
  const reference = end < today ? end : today;
  const company = { clientId, direction: 'receber', reference };
  const allCharges = listTitles(finance, company);
  const charges = allCharges.filter(title => title.dueDate >= start && title.dueDate <= end);
  const movements = listMovements(finance, { ...company, start, end }).reverse();
  const charged = charges.reduce((total, title) => total + (title.cancellation ? 0 : title.amount), 0);
  const netReceived = movements.reduce((total, movement) => total + (
    movement.kind === 'reversal' ? -movement.amount : movement.amount
  ), 0);
  const outstanding = allCharges.reduce((total, title) => total + title.remaining, 0);
  return { start, end, reference, charges, movements, charged, netReceived, outstanding };
}
