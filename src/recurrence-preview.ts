import { ApiError, WorkspaceConflict } from './api';
import { createTitle, listTitles, localDate, monthRange } from './finance.js';
import type { DemoState } from './app';

export type RecurrenceRule = {
  payerId: string;
  description: string;
  amount: number;
  accountId: string;
  dueDay: number;
  dueMonthOffset?: 0 | 1;
  startMonth: string;
  active: boolean;
};

export type RecurrenceRules = { revision: number; rules: RecurrenceRule[] };
export type RecurrenceSave = Omit<RecurrenceRule, 'payerId'> & { revision: number };
export type RecurrenceGenerate = { revision: number; competence: string; payerIds: string[] };
export type RecurrenceRow = {
  payerId: string;
  payerName: string;
  accountName: string;
  amount: number;
  dueDate: string;
  status: 'ready' | 'issued' | 'manual' | 'paused' | 'notStarted' | 'unavailable';
  titleId?: string | null;
};
export type RecurrenceBatch = { revision: number; competence: string; rows: RecurrenceRow[] };

type PreviewWorkspace = { revision: number; state: DemoState };
type Emission = { payerId: string; competence: string; titleId: string };
type Receivable = {
  id: string;
  clientId?: string | null;
  accountId: string;
  category: string;
  competence?: string | null;
  dueDate: string;
  amount: number;
  status: string;
  cancellation?: { replacementTitleId?: string | null };
};

const category = 'Honorários contábeis';
const businessDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });
const validMonth = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
const futureMonthsWindow = 12;

export function recurrenceMonths(today = businessDate.format()): string[] {
  return Array.from({ length: futureMonthsWindow + 1 }, (_, offset) => monthRange(today, offset).start.slice(0, 7));
}

type Company = DemoState['operations']['clients'][number];

function eligiblePayer(payer: Company | undefined): payer is Company {
  return !!payer && payer.status === 'active' && !payer.billingCompanyId;
}

export function createRecurrencePreview(read: () => PreviewWorkspace, update: (state: DemoState) => PreviewWorkspace) {
  const rules = new Map<string, RecurrenceRule>();
  let emissions: Emission[] = [];

  function recurrenceRules(): RecurrenceRules {
    const { revision } = read();
    return { revision, rules: [...rules.values()].map(rule => ({ dueMonthOffset: 0, ...rule })) };
  }

  function saveRecurrence(payerId: string, { revision, ...fields }: RecurrenceSave): RecurrenceRules {
    const workspace = read();
    if (workspace.revision !== revision) throw new WorkspaceConflict(true);
    const { clients } = workspace.state.operations;
    const { accounts } = workspace.state.finance;
    const payer = clients.find(company => company.id === payerId);
    const description = fields.description.trim();
    const dueMonthOffset = fields.dueMonthOffset ?? 0;
    if (!eligiblePayer(payer) && (fields.active || !rules.has(payerId))) {
      throw new ApiError(422, 'Selecione uma empresa pagadora ativa que não dependa de outra pagadora.');
    }
    if (!accounts.some(account => account.id === fields.accountId)) throw new ApiError(422, 'Selecione uma conta válida.');
    if (!description || description.length > 120) throw new ApiError(422, 'Informe uma descrição com até 120 caracteres.');
    if (!Number.isSafeInteger(fields.amount) || fields.amount <= 0) throw new ApiError(422, 'Informe um valor maior que zero.');
    if (!Number.isInteger(fields.dueDay) || fields.dueDay < 1 || fields.dueDay > 31) throw new ApiError(422, 'Informe um dia de vencimento de 1 a 31.');
    if (dueMonthOffset !== 0 && dueMonthOffset !== 1) throw new ApiError(422, 'Selecione se o vencimento ocorre no mesmo mês ou no mês seguinte.');
    if (!validMonth.test(fields.startMonth)) throw new ApiError(422, 'Informe um mês de início válido.');
    rules.set(payerId, { ...fields, payerId, description, dueMonthOffset });
    update(workspace.state);
    return recurrenceRules();
  }

  function previewRecurrences(competence: string): RecurrenceBatch {
    const { revision, state } = read();
    if (!recurrenceMonths().includes(competence)) throw new ApiError(422, 'Escolha um mês entre o mês atual e os próximos 12 meses.');
    const clients = new Map(state.operations.clients.map(client => [client.id, client]));
    const accounts = new Map(state.finance.accounts.map(account => [account.id, account]));
    const receivables: Receivable[] = listTitles(state.finance, { direction: 'receber' });
    const titles = new Map(receivables.map(title => [title.id, title]));
    const existing = new Map<string, Receivable>();
    for (const title of receivables) {
      if (title.clientId && title.status !== 'cancelado' && title.category === category
        && (title.competence || title.dueDate.slice(0, 7)) === competence && !existing.has(title.clientId)) {
        existing.set(title.clientId, title);
      }
    }
    const issued = new Map(emissions.filter(item => item.competence === competence).map(item => [item.payerId, item.titleId]));
    function withExistingTitle(row: Omit<RecurrenceRow, 'status'>, title: Receivable, status: 'issued' | 'manual'): RecurrenceRow {
      return {
        ...row, status, titleId: title.id, amount: title.amount, dueDate: title.dueDate,
        accountName: accounts.get(title.accountId)?.name ?? 'Conta indisponível',
      };
    }
    const rows = [...rules.values()].map((rule): RecurrenceRow => {
      const payer = clients.get(rule.payerId);
      const account = accounts.get(rule.accountId);
      const dueMonthRange = monthRange(`${competence}-01`, rule.dueMonthOffset ?? 0);
      const dueMonth = dueMonthRange.start.slice(0, 7);
      const lastDay = Number(dueMonthRange.end.slice(-2));
      const row = {
        payerId: rule.payerId,
        payerName: payer?.name ?? 'Empresa indisponível',
        accountName: account?.name ?? 'Conta indisponível',
        amount: rule.amount,
        dueDate: `${dueMonth}-${String(Math.min(rule.dueDay, lastDay)).padStart(2, '0')}`,
      };
      const titleId = issued.get(rule.payerId);
      if (titleId) {
        let title = titles.get(titleId);
        const seen = new Set([titleId]);
        while (title?.cancellation?.replacementTitleId) {
          const replacement = titles.get(title.cancellation.replacementTitleId);
          if (!replacement || seen.has(replacement.id)) break;
          seen.add(replacement.id);
          title = replacement;
        }
        return title ? withExistingTitle(row, title, 'issued') : { ...row, status: 'issued', titleId };
      }
      if (!eligiblePayer(payer) || !account) return { ...row, status: 'unavailable' };
      if (!rule.active) return { ...row, status: 'paused' };
      if (competence < rule.startMonth) return { ...row, status: 'notStarted' };
      const manual = existing.get(rule.payerId);
      return manual ? withExistingTitle(row, manual, 'manual') : { ...row, status: 'ready' };
    });
    rows.sort((a, b) => a.payerName.localeCompare(b.payerName, 'pt-BR') || a.payerId.localeCompare(b.payerId));
    return { revision, competence, rows };
  }

  function generateRecurrences({ revision, competence, payerIds }: RecurrenceGenerate): PreviewWorkspace {
    const workspace = read();
    if (workspace.revision !== revision) throw new WorkspaceConflict(true);
    const selected = new Set(payerIds);
    if (!selected.size || selected.size > 50 || selected.size !== payerIds.length) {
      throw new ApiError(422, 'Selecione de 1 a 50 pagadoras diferentes.');
    }
    const rows = previewRecurrences(competence).rows.filter(row => selected.has(row.payerId) && row.status === 'ready');
    if (rows.length !== selected.size) throw new ApiError(422, 'Revise a prévia e selecione somente mensalidades prontas para gerar.');
    const state = structuredClone(workspace.state);
    const newEmissions = rows.map(row => {
      const rule = rules.get(row.payerId)!;
      const payer = state.operations.clients.find(client => client.id === row.payerId)!;
      const title = createTitle(state.finance, {
        direction: 'receber', category, description: rule.description, amount: rule.amount,
        accountId: rule.accountId, dueDate: row.dueDate, issuedDate: localDate(), competence,
        party: payer.name, partyDocument: payer.cnpj, clientId: payer.id,
      }, undefined);
      title.origin = 'Mensalidade recorrente';
      return { payerId: payer.id, competence, titleId: title.id };
    });
    const result = update(state);
    emissions.push(...newEmissions);
    return result;
  }

  function pruneRecurrences(state: DemoState) {
    const clientIds = new Set(state.operations.clients.map(client => client.id));
    for (const payerId of rules.keys()) if (!clientIds.has(payerId)) rules.delete(payerId);
    const titleIds = new Set(state.finance.titles.map((title: { id: string }) => title.id));
    emissions = emissions.filter(item => clientIds.has(item.payerId) && titleIds.has(item.titleId));
  }

  return { recurrenceRules, saveRecurrence, previewRecurrences, generateRecurrences, pruneRecurrences };
}
