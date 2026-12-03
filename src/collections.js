import { getTitle, localDate } from './finance.js';

export const collectionStatuses = {
  contacted: 'Cobrança realizada',
  noResponse: 'Sem resposta',
  promised: 'Promessa de pagamento',
};

/** @typedef {{id: string, titleId: string, status: 'contacted'|'noResponse'|'promised', note: string,
 * promiseDate: string|null, nextContactDate: string|null, author: string, createdAt: string, authorUserId?: string}} CollectionEvent */

export function recordCollectionEvent(finance, titleId, fields, author, today = localDate()) {
  const title = getTitle(finance, titleId, today);
  if (!title || title.direction !== 'receber' || title.remaining <= 0) {
    throw new Error('Registre o contato em uma cobrança que ainda esteja em aberto.');
  }
  const { status } = fields;
  const note = String(fields.note ?? '').trim();
  const promiseDate = status === 'promised' ? fields.promiseDate || null : null;
  const nextContactDate = fields.nextContactDate || null;
  if (!Object.hasOwn(collectionStatuses, status)) throw new Error('Selecione o resultado do contato.');
  if (status === 'promised' && !promiseDate) throw new Error('Informe a data prometida para o pagamento.');
  if ([promiseDate, nextContactDate].some(date => date && date < today)) {
    throw new Error('Use hoje ou uma data futura para o próximo contato ou a promessa.');
  }
  if (note.length > 400) throw new Error('Use até 400 caracteres na observação.');
  const event = { id: crypto.randomUUID(), titleId, status, note, promiseDate, nextContactDate, author,
    createdAt: new Date().toISOString() };
  (finance.collectionEvents ??= []).push(event);
  return event;
}
