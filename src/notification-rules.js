import { addDays, listMovements, listTitles, localDate, money } from './finance.js';
import { agendaRows } from './agenda.js';
import { dateLabel } from './shared.js';

/**
 * @typedef {object} Notification
 * @property {string} id
 * @property {string} title
 * @property {string} detail
 * @property {string} date
 * @property {string} icon
 * @property {'red' | 'amber' | 'green' | 'blue' | 'neutral'} tone
 * @property {'financeiro' | 'servicos' | 'agenda'} page
 * @property {Record<string, string>} filters
 */

/** @returns {Notification[]} */
function financePending(finance, reference) {
  return listTitles(finance, { status: 'em-aberto', end: reference, reference }).map(title => {
    const receiving = title.direction === 'receber';
    const subject = receiving ? 'Cobrança' : 'Conta a pagar';
    const status = title.overdue ? 'vencida' : 'vence hoje';
    return {
      id: `title:${title.id}:${title.dueDate}:${title.overdue ? 'overdue' : 'today'}`,
      title: `${subject} ${status} · ${title.party}`,
      detail: `${title.description} · ${money(title.remaining)} em aberto`,
      date: title.dueDate,
      icon: title.overdue ? 'circle-alert' : 'wallet',
      tone: title.overdue ? 'red' : 'amber',
      page: 'financeiro',
      filters: { titleId: title.id, view: receiving ? 'receivable' : 'payable' },
    };
  });
}

/** @returns {Notification[]} */
function operationPending(operations, reference) {
  const processTitles = new Map(operations.processes.map(process => [process.id, process.title]));
  return agendaRows(operations, reference)
    .filter(row => row.status !== 'done' && row.date && row.date <= reference)
    .map(row => {
      const overdue = row.date < reference;
      const phase = overdue ? 'overdue' : 'today';
      const status = overdue ? 'Prazo em atraso' : 'Prazo hoje';
      const detail = [status, row.company, row.owner].filter(Boolean).join(' · ');
      return {
        id: `${row.processId ? 'process' : 'task'}:${row.id}:${row.date}:${phase}`,
        title: processTitles.get(row.processId) ?? row.title,
        detail,
        date: row.date,
        icon: 'calendar-clock',
        tone: overdue ? 'red' : 'amber',
        page: row.processId ? 'servicos' : 'agenda',
        filters: row.processId ? { processId: row.processId } : { taskId: row.id },
      };
    });
}

/** @returns {Notification[]} */
function recentMovements(finance, reference) {
  const start = addDays(reference, -6);
  const recent = listMovements(finance, { reference }).map(movement => {
    const timestamp = Date.parse(movement.createdAt);
    const registeredDate = Number.isFinite(timestamp) ? localDate(new Date(timestamp)) : movement.date;
    return { movement, timestamp: Number.isFinite(timestamp) ? timestamp : Date.parse(movement.date), registeredDate };
  }).filter(({ registeredDate }) => registeredDate >= start && registeredDate <= reference)
    .sort((left, right) => right.timestamp - left.timestamp);

  return recent.map(({ movement, registeredDate }) => {
    const receiving = movement.direction === 'receber';
    const reversal = movement.kind === 'reversal';
    const action = receiving
      ? (reversal ? 'Recebimento estornado' : 'Recebimento registrado')
      : (reversal ? 'Pagamento estornado' : 'Pagamento registrado');
    const effectiveDate = movement.date !== registeredDate
      ? ` · Data efetiva: ${dateLabel(movement.date, { dateStyle: 'short' })}`
      : '';
    return {
      id: `movement:${movement.id}`,
      title: `${action} · ${movement.party}`,
      detail: `${movement.description} · ${money(movement.amount)}${effectiveDate}`,
      date: registeredDate,
      icon: reversal ? 'rotate-ccw' : receiving ? 'arrow-down-left' : 'arrow-up-right',
      tone: reversal ? 'neutral' : receiving ? 'green' : 'blue',
      page: 'financeiro',
      filters: { titleId: movement.titleId, movementId: movement.id, view: 'activity' },
    };
  });
}

export function buildNotifications(state, { canAccessFinance = false, reference = localDate() } = {}) {
  const pending = operationPending(state.operations, reference);
  if (canAccessFinance) pending.push(...financePending(state.finance, reference));
  pending.sort((left, right) => left.date.localeCompare(right.date));
  return { pending, recent: canAccessFinance ? recentMovements(state.finance, reference) : [] };
}
