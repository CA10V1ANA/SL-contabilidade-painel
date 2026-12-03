import { listMovements, listTitles, localDate } from './finance.js';

/**
 * @typedef {{titleId: string, status: string, promiseDate?: string | null, nextContactDate?: string | null}} FollowUp
 * @typedef {{id: string, titleId: string, movementId?: string, party: string, description: string, date: string, amount: number}} QueueItem
 */

/**
 * Follow-ups use the latest saved entry. Payments leave the queue once checked or reversed.
 * @param {ReturnType<typeof import('./finance.js').createFinanceDemo> & {collectionEvents?: FollowUp[]}} finance
 */
export function dailyFinanceQueue(finance, reference = localDate()) {
  const lastByTitle = new Map((finance.collectionEvents ?? []).map(event => [event.titleId, event]));
  /** @type {QueueItem[]} */
  const promises = [];
  /** @type {QueueItem[]} */
  const contacts = [];
  for (const title of listTitles(finance, { reference, direction: 'receber', status: 'em-aberto' })) {
    const latest = lastByTitle.get(title.id);
    if (!latest) continue;
    const row = { id: title.id, titleId: title.id, party: title.party, description: title.description, amount: title.remaining };
    if (latest.status === 'promised' && latest.promiseDate && latest.promiseDate <= reference) {
      promises.push({ ...row, date: latest.promiseDate });
    }
    if (latest.nextContactDate && latest.nextContactDate <= reference) {
      contacts.push({ ...row, date: latest.nextContactDate });
    }
  }

  /** @type {QueueItem[]} */
  const receipts = listMovements(finance, { direction: 'receber', reference })
    .filter(entry => entry.kind === 'settlement' && !entry.reversed && !entry.reconciledDate)
    .map(entry => ({ id: entry.id, titleId: entry.titleId, movementId: entry.id, party: entry.party,
      description: entry.description, date: entry.date, amount: entry.amount }));

  for (const items of [promises, contacts, receipts]) {
    items.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  }
  return { promises, contacts, receipts };
}
