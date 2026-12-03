export function activeProcesses(operations) {
  return operations.processes.filter(process => !['done', 'cancelled'].includes(process.status));
}

export function agendaRows(operations, reference) {
  const company = id => operations.clients.find(client => client.id === id)?.name || 'Escritório';
  const processDates = activeProcesses(operations).map(process => ({
    id: process.id, processId: process.id, clientId: process.clientId, title: process.nextAction,
    company: company(process.clientId), date: process.dueDate, owner: process.owner, status: 'open',
  }));
  return [...processDates, ...operations.tasks.map(task => ({ ...task, company: company(task.clientId) }))]
    .map(row => ({ ...row, status: row.status === 'open' && row.date < reference ? 'overdue' : row.status }))
    .sort((left, right) => left.date.localeCompare(right.date));
}
