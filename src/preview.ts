import { createFinanceDemo, localDate } from './finance.js';
import { createOperations } from './operations.js';
import type { DemoState, Envelope } from './app';

function exampleData(): DemoState {
  const today = localDate();
  return { finance: createFinanceDemo(today), operations: createOperations(today) };
}

export function createPreviewStore() {
  let current = { revision: 0, state: exampleData() };
  return {
    read: (): Envelope => current,
    update(edit: (state: DemoState) => DemoState): Envelope {
      current = { revision: current.revision + 1, state: edit(current.state) };
      return current;
    },
  };
}

export type PreviewStore = ReturnType<typeof createPreviewStore>;
export type PreviewGroup = 'titles' | 'clients' | 'processes' | 'tasks';
type PreviewTitle = { id: string; clientId?: string | null; serviceId?: string | null };
type TitleReference = { titleId: string };

export function removePreviewRecord(state: DemoState, group: PreviewGroup, id: string): DemoState {
  const { operations, finance } = state;
  const clients = group === 'clients' ? operations.clients.filter((client) => client.id !== id).map((client) =>
    client.billingCompanyId === id ? { ...client, billingCompanyId: '', billingNote: '' } : client) : operations.clients;
  const processes = operations.processes.filter((process) =>
    (group !== 'processes' || process.id !== id) && (group !== 'clients' || process.clientId !== id));
  const tasks = operations.tasks.filter((task) =>
    (group !== 'tasks' || task.id !== id) && (group !== 'clients' || task.clientId !== id));
  const processIds = new Set(processes.map((process) => process.id));
  const titles = finance.titles.filter((title: PreviewTitle) =>
    (group !== 'titles' || title.id !== id) && (group !== 'clients' || title.clientId !== id)
    && (!title.serviceId || processIds.has(title.serviceId)));
  const titleIds = new Set(titles.map((title: PreviewTitle) => title.id));

  return {
    operations: { ...operations, clients, processes, tasks },
    finance: {
      ...finance, titles,
      settlements: finance.settlements.filter((movement: TitleReference) => titleIds.has(movement.titleId)),
      audit: finance.audit.filter((event: TitleReference) => titleIds.has(event.titleId))
        .map(event => event.replacementTitleId && !titleIds.has(event.replacementTitleId)
          ? { ...event, replacementTitleId: undefined } : event),
    },
  };
}
