import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DemoState, ModuleContext } from './app';
import { api, ApiError, WorkspaceConflict } from './api';
import { deleteTitle as removeFinanceTitle, financeOverview, money } from './finance.js';
import { mountFinance } from './finance-ui.js';

export type ManagedLedger = { revision: number; finance: DemoState['finance'] };
export type ManagedDemo = Map<string, ManagedLedger>;
type Company = DemoState['operations']['clients'][number];
type Props = { company: Company; context: ModuleContext; demo?: ManagedDemo; onExpired?: () => void };

function emptyLedger(): ManagedLedger {
  return { revision: 0, finance: { accounts: [], titles: [], settlements: [], audit: [], collectionEvents: [] } };
}

export function ManagedFinance({ company, context, demo, onExpired }: Props) {
  const [ledger, setLedger] = useState<ManagedLedger | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const current = useRef<ManagedLedger | null>(null);
  const busy = useRef(false);
  const area = useRef<HTMLDivElement>(null);
  const dialogs = useRef<HTMLDivElement>(null);
  const path = `/api/managed-finance/${encodeURIComponent(company.id)}`;
  const canWrite = context.canEditFinance && company.status !== 'archived';

  useEffect(() => {
    let active = true;
    async function load() {
      setError('');
      try {
        const result = demo ? demo.get(company.id) ?? emptyLedger() : await api<ManagedLedger>(path);
        if (!active) return;
        current.current = result;
        setLedger(result);
      } catch (failure) {
        if (!active) return;
        if (failure instanceof ApiError && failure.status === 401) onExpired?.();
        else setError(failure instanceof Error ? failure.message : 'Não foi possível abrir o financeiro.');
      }
    }
    void load();
    return () => { active = false; };
  }, [attempt, company.id, demo, onExpired, path]);

  useLayoutEffect(() => {
    const root = area.current;
    if (!ledger || !root) return;
    const getState = () => ({
      operations: { clients: [], services: [], processes: [], tasks: [] },
      finance: (current.current ?? ledger).finance,
    });
    async function commitManaged(run: (revision: number) => Promise<ManagedLedger>) {
      if (!canWrite) throw new Error('Este financeiro está disponível para consulta.');
      if (!current.current || busy.current) throw new Error('Aguarde a gravação em andamento.');
      busy.current = true;
      try {
        const result = await run(current.current.revision);
        demo?.set(company.id, result);
        current.current = result;
        setLedger(result);
      } catch (failure) {
        if (failure instanceof ApiError && failure.status === 401) onExpired?.();
        if (failure instanceof ApiError && failure.status === 409) {
          try {
            const latest = await api<ManagedLedger>(path);
            current.current = latest;
            setLedger(latest);
          } catch (refreshError) {
            if (refreshError instanceof ApiError && refreshError.status === 401) onExpired?.();
            throw new WorkspaceConflict(false);
          }
          throw new WorkspaceConflict(true);
        }
        throw failure;
      } finally {
        busy.current = false;
      }
    }
    async function updateState(edit: (state: DemoState) => DemoState) {
      await commitManaged(async (revision) => {
        const data = edit(getState()).finance;
        return demo ? { revision: revision + 1, finance: data } :
          await api<ManagedLedger>(path, { method: 'PUT', body: { revision, data } });
      });
    }
    async function deleteTitle(titleId: string) {
      await commitManaged(async (revision) => {
        if (demo) {
          const next = structuredClone(getState().finance);
          removeFinanceTitle(next, titleId);
          return { revision: revision + 1, finance: next };
        }
        return await api<ManagedLedger>(`${path}/titles/${encodeURIComponent(titleId)}?revision=${revision}`, { method: 'DELETE' });
      });
    }
    mountFinance(root, {
      ...context,
      state: getState(),
      canEdit: canWrite,
      getState,
      updateState,
      deleteTitle,
      managedCompany: true,
      dialogs: dialogs.current,
    });
    return () => root.replaceChildren();
  }, [canWrite, company.id, context, demo, ledger, onExpired, path]);

  const { navigate } = context;
  const summary = ledger ? financeOverview(ledger.finance) : null;
  return <>
    <button type="button" className="text-link managed-finance-back" onClick={() => navigate('clientes', { clientId: company.id })}>Voltar à ficha da empresa</button>
    <header className="page-heading managed-finance-heading">
      <div>
        <h1>{company.name}</h1>
        <p>Financeiro próprio da empresa. Contas, receitas e despesas separadas das cobranças da SL.</p>
      </div>
      <label className="managed-finance-switch">Empresa atendida
        <select value={company.id} onChange={event => navigate('financeiro-empresa', { companyId: event.target.value })}>
          {context.state.operations.clients.map(client => <option value={client.id} key={client.id}>{client.name}</option>)}
        </select>
      </label>
    </header>
    {company.status === 'archived' && <p className="managed-finance-readonly">Empresa arquivada. Histórico disponível para consulta.</p>}
    {error ? <section className="panel system-message">
      <h2>Financeiro indisponível</h2><p>{error}</p>
      <button type="button" className="button button-secondary" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button>
    </section> : !summary ? <p role="status">Carregando financeiro da empresa…</p> : <>
      <dl className="panel managed-finance-totals" aria-label="Posição de caixa da empresa">
        <div><dt>Saldo registrado</dt><dd>{summary.balance == null ? 'Indisponível' : money(summary.balance)}</dd></div>
        <div><dt>A receber</dt><dd>{money(summary.receivable)}</dd></div>
        <div><dt>A pagar</dt><dd>{money(summary.payable)}</dd></div>
      </dl>
      <div ref={area} />
      <div ref={dialogs} />
    </>}
  </>;
}
