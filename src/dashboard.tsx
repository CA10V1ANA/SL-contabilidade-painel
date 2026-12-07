import { useRef, useState } from 'react';
import type { CSSProperties, FormEvent, ReactNode } from 'react';
import type { DemoState, Navigate } from './app';
import { collectionOwnerSummary, financeOverview, listMovements, localDate, money, monthRange, shortDate } from './finance.js';
import { operationSummary } from './operations.js';
import { dateLabel, titleCase } from './shared.js';
import { icon } from './icons.js';
import { dailyFinanceQueue } from './daily-finance-queue.js';

export type Query = { start: string; end: string; reference: string; accountId: string };
type Summary = ReturnType<typeof financeOverview>;
type Aging = Summary['aging'][number];
type Movement = { id: string; kind: 'settlement' | 'reversal'; description: string; party: string; direction: 'receber' | 'pagar'; date: string; titleId: string; amount: number };

export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  return <span className="icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon(name, size) }} />;
}

export function initialQuery(): Query {
  const reference = localDate();
  return { ...monthRange(reference), reference, accountId: 'all' };
}

function FilterBar({ query, onChange, accounts }: {
  query: Query; onChange: (query: Query) => void; accounts: DemoState['finance']['accounts'];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(query);
  const current = monthRange(query.reference);
  const previous = monthRange(query.reference, -1);
  const quarter = { start: monthRange(query.reference, -2).start, end: current.end };
  const options = [
    { ...current, key: 'current', label: titleCase(dateLabel(current.start, { month: 'long', year: 'numeric' })) },
    { ...previous, key: 'previous', label: titleCase(dateLabel(previous.start, { month: 'long', year: 'numeric' })) },
    { ...quarter, key: 'quarter', label: 'Últimos 3 meses' },
  ];
  const selected = options.find((period) => period.start === query.start && period.end === query.end);

  function editDates() {
    setDraft(query);
    dialog.current?.showModal();
  }

  function applyDates(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onChange(draft);
    dialog.current?.close();
  }

  return <div className="filters-toolbar" aria-label="Filtros financeiros">
    <label className="control">
      <Icon name="calendar-days" size={17} />
      <span className="sr-only">Período do movimento</span>
      <select value={selected?.key ?? 'custom'} onChange={(event) => {
        const period = options.find((option) => option.key === event.target.value);
        if (period) onChange({ ...query, start: period.start, end: period.end });
        else editDates();
      }}>
        {options.map((period) => <option key={period.key} value={period.key}>{period.label}</option>)}
        <option value="custom">{selected ? 'Período personalizado' : `${shortDate(query.start)} a ${shortDate(query.end)}`}</option>
      </select>
      <Icon name="chevron-down" size={14} />
    </label>
    <label className="control">
      <Icon name="landmark" size={17} />
      <span className="sr-only">Conta</span>
      <select value={query.accountId} onChange={(event) => onChange({ ...query, accountId: event.target.value })}>
        <option value="all">Todas as contas</option>
        {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
      </select>
      <Icon name="chevron-down" size={14} />
    </label>
    <button className="button button-secondary position-button" onClick={editDates} title="Alterar data de posição">
      <Icon name="sliders-horizontal" size={17} /><span>Posição <strong>{shortDate(query.reference)}</strong></span>
    </button>
    <dialog className="app-dialog" ref={dialog} aria-labelledby="date-dialog-title">
      <div className="dialog-heading">
        <div><h2 id="date-dialog-title">Período e posição</h2><p>O período define os movimentos. A data de posição define os saldos e títulos em aberto.</p></div>
        <button className="icon-button" aria-label="Fechar" onClick={() => dialog.current?.close()}><Icon name="x" /></button>
      </div>
      <form className="date-form" onSubmit={applyDates}>
        <div className="date-row">
          <label>Início do período<input type="date" required max={draft.end} value={draft.start} onChange={(event) => setDraft({ ...draft, start: event.target.value })} /></label>
          <label>Fim do período<input type="date" required min={draft.start} value={draft.end} onChange={(event) => setDraft({ ...draft, end: event.target.value })} /></label>
        </div>
        <label>Data de posição<input type="date" required max={localDate()} value={draft.reference} onChange={(event) => setDraft({ ...draft, reference: event.target.value })} /></label>
        <div className="dialog-actions"><button type="button" className="button button-secondary" onClick={() => dialog.current?.close()}>Cancelar</button><button className="button button-primary">Aplicar filtros</button></div>
      </form>
    </dialog>
  </div>;
}

function Change({ value, previous }: { value: number; previous: number }) {
  if (!previous) return <span className="metric-note">No período selecionado</span>;
  const change = (value - previous) / Math.abs(previous);
  const tag = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(change);
  return <span className="metric-note"><span className="change">{tag}</span> vs. período anterior</span>;
}

function CashCards({ summary, query, navigate }: { summary: Summary; query: Query; navigate: Navigate }) {
  const open = (metric: string) => navigate('financeiro', { ...query, metric, projectionEnd: summary.projectionEnd });
  const metrics = [
    { label: 'Entradas recebidas', metric: 'received', value: summary.received, icon: 'arrow-down-left', tone: 'blue', detail: <Change value={summary.received} previous={summary.previousReceived} /> },
    { label: 'Saídas pagas', metric: 'paid', value: summary.paid, icon: 'arrow-up-right', tone: 'gold', detail: <Change value={summary.paid} previous={summary.previousPaid} /> },
    { label: 'A receber', metric: 'receivable', value: summary.receivable, icon: 'wallet', tone: 'blue', detail: <span className="metric-note">{summary.counts.receivable} em aberto</span> },
    { label: 'A pagar', metric: 'payable', value: summary.payable, icon: 'calendar-clock', tone: 'gold', detail: <span className="metric-note">{summary.counts.payable} em aberto</span> },
  ];

  return <>
    <section className="cash-banner" aria-label="Posição de caixa">
      <div className="cash-pattern" aria-hidden="true"><span /><span /><span /><span /></div>
      <div className="cash-main">
        <span className="cash-label"><span className="cash-icon"><Icon name="landmark" size={17} /></span>Saldo registrado</span>
        <strong>{summary.balance == null ? 'Indisponível' : money(summary.balance)}</strong>
        <button className="cash-link" onClick={() => open('balance')}>Ver posição de caixa <Icon name="chevron-right" size={15} /></button>
      </div>
      <button className="cash-projection" onClick={() => open('projected')}>
        <span><span className="forecast-dot" />Saldo projetado</span>
        <strong>{summary.projected == null ? 'Indisponível' : money(summary.projected)}</strong>
        <small>Até {shortDate(summary.projectionEnd)}</small>
        <Icon name="arrow-up-right" size={17} />
      </button>
    </section>
    <section className="metrics" aria-label="Indicadores financeiros">
      {metrics.map((metric) => <button className="metric-card panel" key={metric.metric} onClick={() => open(metric.metric)}>
        <span className="metric-top"><span className={`tile-icon tile-${metric.tone}`}><Icon name={metric.icon} size={19} /></span>
          <span>{metric.label}</span><span className="metric-arrow"><Icon name="arrow-up-right" size={15} /></span>
        </span>
        <strong>{money(metric.value)}</strong>
        {metric.detail}
      </button>)}
    </section>
  </>;
}

const axisNumber = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });

function chartStep(value: number) {
  const perStep = (value || 100000) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(perStep));
  const scale = [1, 2, 2.5, 5, 10].find((step) => step * magnitude >= perStep) ?? 10;
  return scale * magnitude;
}

function Flow({ series, query, navigate }: { series: Summary['series']; query: Query; navigate: Navigate }) {
  const [table, setTable] = useState(false);
  const values = series.flatMap((entry) => [entry.received, entry.paid]);
  const step = chartStep(Math.max(...values, Math.abs(Math.min(...values, 0))));
  const max = Math.max(step * 3, Math.ceil(Math.max(...values, 0) / step) * step);
  const min = Math.floor(Math.min(...values, 0) / step) * step;
  const range = max - min;
  const ticks = Array.from({ length: Math.round(range / step) + 1 }, (_, index) => max - index * step);

  function navigateMonth(key: string, metric: string) {
    navigate('financeiro', { ...query, ...monthRange(`${key}-01`), metric });
  }

  return <section className="panel flow-panel">
    <div className="panel-heading chart-heading">
      <div><h2>Fluxo de caixa</h2><p>Entradas e saídas realizadas em 6 meses</p></div>
      <div className="view-switch" aria-label="Formato do fluxo de caixa">
        <button aria-label="Exibir gráfico de fluxo de caixa" aria-pressed={!table} onClick={() => setTable(false)}><Icon name="chart-column" size={17} /></button>
        <button aria-label="Exibir tabela de fluxo de caixa" aria-pressed={table} onClick={() => setTable(true)}><Icon name="table-2" size={17} /></button>
      </div>
    </div>
    <div className="chart-legend"><span><i className="dot entry" /> Entradas</span><span><i className="dot exit" /> Saídas</span></div>
    {table ? <div className="table-scroll chart-table"><table className="data-table">
      <caption className="sr-only">Entradas e saídas realizadas por mês</caption>
      <thead><tr><th>Mês</th><th className="numeric">Entradas</th><th className="numeric">Saídas</th></tr></thead>
      <tbody>{series.map((entry) => <tr key={entry.key}><td>{titleCase(entry.label)} {entry.key.slice(0, 4)}</td>
        <td className="numeric"><button className="table-link" onClick={() => navigateMonth(entry.key, 'received')}>{money(entry.received)}</button></td>
        <td className="numeric"><button className="table-link" onClick={() => navigateMonth(entry.key, 'paid')}>{money(entry.paid)}</button></td></tr>)}</tbody>
    </table></div> : <div className="bar-chart">
      {ticks.map((tick) => <div className="chart-tick" key={tick} style={{ top: `${(max - tick) / range * 100}%` }}><span>{tick ? axisNumber.format(tick / 100) : 'R$ 0'}</span><i /></div>)}
      <div className="bar-groups">
        {series.map((entry) => <div className="bar-group" key={entry.key}>
          {(['received', 'paid'] as const).map((metric) => {
            const amount = entry[metric];
            const label = metric === 'received' ? 'Entradas' : 'Saídas';
            const style = { bottom: `${(Math.min(amount, 0) - min) / range * 100}%`, height: `${Math.abs(amount) / range * 100}%` };
            return <button type="button" key={metric} className={`chart-bar ${metric === 'received' ? 'entry' : 'exit'}`}
              style={style} aria-label={`${label}, ${entry.label}, ${money(amount)}`} onClick={() => navigateMonth(entry.key, metric)}>
              <span className="bar-tooltip">{label} · {money(amount)}</span>
            </button>;
          })}
          <span className="bar-label">{titleCase(entry.label)}</span>
        </div>)}
      </div>
    </div>}
  </section>;
}

const agingColors = ['#123fe0', '#ffd328', '#839aff', '#28366a'];

function Receivables({ aging, query, navigate, total }: { aging: Aging[]; query: Query; navigate: Navigate; total: number }) {
  const open = (agingKey?: string) => navigate('financeiro', { ...query, metric: 'receivable', agingKey });
  let progress = 0;
  const stops = aging.map((entry, index) => {
    const start = progress;
    progress += total > 0 ? entry.value / total * 100 : 0;
    return `${agingColors[index]} ${start}% ${Math.min(progress, 100)}%`;
  });
  const style = { '--donut-fill': total > 0 ? `conic-gradient(${stops.join(', ')})` : '#e8ecf7' } as CSSProperties;

  return <section className="panel due-panel">
    <div className="panel-heading"><div><h2>Carteira a receber</h2><p>Valores em aberto por atraso</p></div><span className="panel-symbol"><Icon name="chart-pie" size={19} /></span></div>
    <div className="donut-content">
      <div className="donut" style={style} role="img" aria-label={`Total a receber: ${money(total)}`}>
        <div><span>Em aberto</span><strong>{money(total)}</strong></div>
      </div>
      <ul className="donut-legend" aria-label="Valores por faixa de atraso">
        {aging.map((entry, index) => <li key={entry.key}>
          <button onClick={() => open(entry.key)}><span className="dot" style={{ backgroundColor: agingColors[index] }} /><span>{entry.label}</span><strong>{money(entry.value)}</strong></button>
        </li>)}
      </ul>
    </div>
    <button className="text-link due-link" onClick={() => open()}>Ver cobranças <Icon name="chevron-right" size={16} /></button>
  </section>;
}

function Movements({ state, query, navigate }: { state: DemoState; query: Query; navigate: Navigate }) {
  const recent = listMovements(state.finance, query).slice(0, 5);
  return <section className="panel movements">
    <div className="panel-heading"><div><h2>Movimentações recentes</h2><p>Baixas registradas no período</p></div>
      <button className="text-link" onClick={() => navigate('financeiro', { ...query, view: 'activity' })}>Ver todas <Icon name="chevron-right" size={16} /></button>
    </div>
    {recent.length ? <div className="table-scroll"><table className="data-table">
      <thead><tr><th>Lançamento</th><th className="movement-date">Data efetiva</th><th className="numeric">Valor</th></tr></thead>
      <tbody>{recent.map((movement: Movement) => {
        const inbound = movement.direction === 'receber' && movement.kind !== 'reversal' || movement.direction === 'pagar' && movement.kind === 'reversal';
        return <tr key={movement.id}><td><button className="movement-name" onClick={() => navigate('financeiro', { ...query, view: 'activity', titleId: movement.titleId })}>
          <span className={`tile-icon tile-${inbound ? 'blue' : 'gold'}`}><Icon name={inbound ? 'arrow-down-left' : 'arrow-up-right'} size={17} /></span>
          <span><strong>{movement.description}</strong><small>{movement.kind === 'reversal' ? 'Estorno · ' : ''}{movement.party}
            <span className="movement-date-inline"> · {shortDate(movement.date)}</span>
          </small></span>
        </button></td><td className="movement-date">{shortDate(movement.date)}</td><td className="numeric">{inbound ? '+' : '−'} {money(movement.amount)}</td></tr>;
      })}</tbody>
    </table></div> : <p className="empty">Nenhuma baixa no período selecionado.</p>}
  </section>;
}

type AgendaSummary = ReturnType<typeof operationSummary>;

function AttentionRow({ label, late = false, onClick, children }: {
  label: string; late?: boolean; onClick: () => void; children?: ReactNode;
}) {
  return <button type="button" className={`attention-row${late ? ' attention-row--late' : ''}`} onClick={onClick}>
    <Icon name={late ? 'circle-alert' : 'calendar-clock'} size={17} />
    <span className="attention-row-copy"><strong>{label}</strong>{children && <small>{children}</small>}</span>
    <Icon name="chevron-right" size={16} />
  </button>;
}

function DailyFinanceQueue({ queue, today, navigate, showScope }: {
  queue: ReturnType<typeof dailyFinanceQueue>; today: string; navigate: Navigate; showScope: boolean;
}) {
  const groups = [
    { id: 'promises', label: 'Promessas de pagamento', dateLabel: 'Promessa para', items: queue.promises },
    { id: 'contacts', label: 'Retornos de cobrança', dateLabel: 'Retorno em', items: queue.contacts },
    { id: 'receipts', label: 'Recebimentos a conferir', dateLabel: 'Baixa em', items: queue.receipts },
  ].filter(group => group.items.length);

  return <div className="attention-queue">
    <h3>Pendências do dia</h3>
    {showScope && <p className="attention-context">Hoje · Todas as contas</p>}
    {groups.length ? <div className="attention-queue-groups">
      {groups.map(group => <details className="attention-queue-group" key={group.id}>
        <summary>
          <span>{group.label}</span><strong className="attention-queue-count">{group.items.length}</strong>
          <Icon name="chevron-down" size={16} />
        </summary>
        <ul aria-label={group.label}>
          {group.items.map(item => <li key={item.id}>
            <AttentionRow label={item.party} late={!item.movementId && item.date < today} onClick={() => navigate('financeiro', {
              titleId: item.titleId, ...(item.movementId ? { movementId: item.movementId, view: 'activity' } : { view: 'receivable' }),
            })}>
              <span className="attention-queue-description">{item.description}</span>
              <span>{group.dateLabel} {item.date.slice(0, 4) === today.slice(0, 4) ? shortDate(item.date) : dateLabel(item.date, { dateStyle: 'short' })}</span>
              <span>{money(item.amount)}{item.movementId ? '' : ' em aberto'}</span>
            </AttentionRow>
          </li>)}
        </ul>
      </details>)}
    </div> : <p className="attention-empty">Nenhuma promessa, retorno ou conferência pendente.</p>}
  </div>;
}

function Attention({ finance, agenda, today, query, accountName, navigate, queue }: {
  finance: Summary | null; agenda: AgendaSummary; today: string; query: Query; accountName?: string; navigate: Navigate;
  queue: ReturnType<typeof dailyFinanceQueue> | null;
}) {
  const atToday = query.reference === today;
  const financeScope = [!atToday && `Posição em ${shortDate(query.reference)}`, accountName].filter(Boolean).join(' · ');
  const overdue = finance?.counts.overdue ?? 0;
  const due = finance?.counts.dueOnReference ?? 0;
  return <section className={`panel overview-attention${finance ? '' : ' operation-only'}`} aria-labelledby="overview-attention-title">
    <h2 id="overview-attention-title">Vencimentos e prazos</h2>
    <div className={`attention-groups${finance ? ' attention-groups--financial' : ''}`}>
      {finance && <div className="attention-group">
        <h3>Financeiro</h3>
        {financeScope && <p className="attention-context">{financeScope}</p>}
        {overdue > 0 && <AttentionRow late label={`${overdue} ${overdue === 1 ? 'lançamento vencido' : 'lançamentos vencidos'}`}
          onClick={() => navigate('financeiro', { ...query, metric: 'overdue' })}>
          {finance.overdueReceivable > 0 && <span>{money(finance.overdueReceivable)} a receber</span>}
          {finance.overduePayable > 0 && <span>{money(finance.overduePayable)} a pagar</span>}
        </AttentionRow>}
        {due > 0 && <AttentionRow
          label={`${due} ${due === 1 ? 'lançamento vence' : 'lançamentos vencem'} ${atToday ? 'hoje' : `em ${shortDate(query.reference)}`}`}
          onClick={() => navigate('financeiro', { view: 'all', status: 'em-aberto', accountId: query.accountId,
            reference: query.reference, start: query.reference, end: query.reference })} />}
        {overdue === 0 && due === 0 && <p className="attention-empty">{atToday
          ? 'Nenhum lançamento vencido ou com vencimento hoje.'
          : 'Nenhum lançamento vencido ou com vencimento na data de posição.'}</p>}
      </div>}
      <div className="attention-group">
        <h3>Prazos operacionais</h3>
        {agenda.overdue > 0 && <AttentionRow late label={`${agenda.overdue} ${agenda.overdue === 1 ? 'prazo em atraso' : 'prazos em atraso'}`}
          onClick={() => navigate('agenda', { status: 'overdue' })} />}
        {agenda.dueToday > 0 && <AttentionRow label={`${agenda.dueToday} ${agenda.dueToday === 1 ? 'prazo vence hoje' : 'prazos vencem hoje'}`}
          onClick={() => navigate('agenda', { status: 'today' })} />}
        {agenda.overdue === 0 && agenda.dueToday === 0 && <p className="attention-empty">Nenhum prazo em atraso ou para hoje.</p>}
      </div>
    </div>
    {queue && <DailyFinanceQueue queue={queue} today={today} navigate={navigate} showScope={Boolean(financeScope)} />}
  </section>;
}

function Deadlines({ summary, navigate }: { summary: AgendaSummary; navigate: Navigate }) {
  return <section className="panel deadlines">
    <div className="panel-heading"><div><h2>Próximos prazos</h2><p>Agenda do escritório</p></div><span className="panel-symbol"><Icon name="calendar-days" size={19} /></span></div>
    <div className="deadlines-list">
      {summary.upcoming.slice(0, 3).map((item) => <button key={item.id} onClick={() => item.processId ? navigate('servicos', { processId: item.processId }) : navigate('agenda')}>
        <span><strong>{item.title}</strong><small>{item.company}</small></span><span>{shortDate(item.date)}</span>
      </button>)}
      {!summary.upcoming.length && <p className="empty">Nenhum prazo a partir desta data.</p>}
    </div>
    <div className="deadline-links">
      <button type="button" className="text-link" onClick={() => navigate('agenda')}>Ver agenda <Icon name="chevron-right" size={15} /></button>
      <button type="button" className="text-link" onClick={() => navigate('servicos', { status: 'waiting' })}>
        {summary.awaitingDocuments} {summary.awaitingDocuments === 1 ? 'aguarda documentos' : 'aguardam documentos'}
      </button>
    </div>
  </section>;
}

const shareFormat = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 0 });

function ownerInitials(name: string) {
  return name.trim().split(/\s+/u).slice(0, 2).map((part) => part.charAt(0)).join('').toLocaleUpperCase('pt-BR');
}

function CollectionOwners({ state, query, navigate }: {
  state: DemoState; query: Query; navigate: Navigate;
}) {
  const rows = collectionOwnerSummary(state.finance, state.operations.clients, query);
  const hasAssigned = rows.some((entry) => entry.assigned);
  const totalReceived = rows.reduce((sum, entry) => sum + entry.received, 0);
  const totalReceivable = rows.reduce((sum, entry) => sum + entry.receivable, 0);
  const totalOverdue = rows.reduce((sum, entry) => sum + entry.overdue, 0);

  return <section className="panel owner-report" aria-labelledby="collection-owners-heading">
    <div className="panel-heading">
      <div>
        <h2 id="collection-owners-heading">Cobranças por responsável</h2>
        <p>Recebimentos no período, carteira a receber e inadimplência por responsável pela cobrança</p>
      </div>
      <button type="button" className="text-link" onClick={() => navigate('clientes')}>
        {hasAssigned ? 'Definir nos clientes' : 'Configurar nos clientes'} <Icon name="chevron-right" size={16} />
      </button>
    </div>
    {!hasAssigned && rows.length > 0 && <p className="owner-report-hint">
      Atribua o responsável pela cobrança na aba de clientes para separar os recebimentos e a inadimplência de cada pessoa.
    </p>}
    {rows.length ? <div className="table-scroll"><table className="data-table owner-table">
      <caption className="sr-only">Recebimentos, valores a receber e inadimplência por responsável pela cobrança</caption>
      <thead>
        <tr>
          <th scope="col">Responsável</th>
          <th scope="col" className="numeric">Recebido no período</th>
          <th scope="col" className="numeric">A receber</th>
          <th scope="col" className="numeric">Inadimplência</th>
        </tr>
      </thead>
      <tbody>{rows.map((entry) => {
        const rate = entry.receivable > 0 ? shareFormat.format(entry.overdue / entry.receivable) : '';
        return <tr key={entry.key}>
          <td>
            <button type="button" className="owner-identity" onClick={() => navigate('financeiro', { ...query, metric: 'receivable', collectionOwner: entry.key })}>
              <span className={`owner-avatar${entry.assigned ? '' : ' owner-avatar--unassigned'}`} aria-hidden="true">
                {entry.assigned ? ownerInitials(entry.label) : <Icon name="user" size={15} />}
              </span>
              <span>
                <strong>{entry.label}</strong>
                <small>{entry.assigned
                  ? `${entry.clientCount} ${entry.clientCount === 1 ? 'empresa' : 'empresas'}`
                  : 'Clientes sem responsável definido'}</small>
              </span>
            </button>
          </td>
          <td className="numeric">
            <button type="button" className="table-link owner-metric-link" onClick={() => navigate('financeiro', { ...query, metric: 'received', collectionOwner: entry.key })}>
              {money(entry.received)}
            </button>
          </td>
          <td className="numeric">
            <button type="button" className="table-link owner-metric-link" onClick={() => navigate('financeiro', { ...query, metric: 'receivable', collectionOwner: entry.key })}>
              {money(entry.receivable)}
            </button>
            <small className="owner-metric-note">{entry.openCount} {entry.openCount === 1 ? 'cobrança em aberto' : 'cobranças em aberto'}</small>
          </td>
          <td className="numeric">
            {entry.overdue > 0 ? <>
              <button type="button" className="table-link owner-metric-link owner-metric-link--overdue" onClick={() => navigate('financeiro', { ...query, metric: 'overdueReceivable', collectionOwner: entry.key })}>
                {money(entry.overdue)}
              </button>
              <small className="owner-metric-note owner-metric-note--overdue">
                {entry.overdueCount} {entry.overdueCount === 1 ? 'vencida' : 'vencidas'}{rate ? ` · ${rate}` : ''}
              </small>
            </> : <span className="owner-clear-pill">Em dia</span>}
          </td>
        </tr>;
      })}</tbody>
      {rows.length > 1 && <tfoot>
        <tr>
          <th scope="row">Total</th>
          <td className="numeric">{money(totalReceived)}</td>
          <td className="numeric">{money(totalReceivable)}</td>
          <td className={`numeric${totalOverdue > 0 ? ' owner-total-overdue' : ''}`}>{money(totalOverdue)}</td>
        </tr>
      </tfoot>}
    </table></div> : <p className="empty">Nenhuma cobrança ou responsável cadastrado no momento.</p>}
  </section>;
}

export function Overview({ state, navigate, canAccessFinance, canEditFinance, query, setQuery }: {
  state: DemoState; navigate: Navigate; canAccessFinance: boolean; canEditFinance: boolean;
  query: Query; setQuery: (query: Query) => void;
}) {
  const summary = canAccessFinance ? financeOverview(state.finance, query) : null;
  const today = localDate();
  const agenda = operationSummary(state.operations, today);
  const queue = canAccessFinance ? dailyFinanceQueue(state.finance, today) : null;
  const accountName = state.finance.accounts.find(account => account.id === query.accountId)?.name;
  return <>
    <div className="page-heading">
      <div><h1>Visão geral</h1><p>{canAccessFinance ? 'Acompanhe o caixa e os vencimentos do escritório.' : 'Acompanhe os atendimentos e prazos do escritório.'}</p></div>
      {canEditFinance && <button className="button button-primary" onClick={() => navigate('financeiro', { create: true })}><Icon name="plus" size={19} />Novo lançamento</button>}
    </div>
    <Attention finance={summary} agenda={agenda} today={today} query={query} accountName={accountName} navigate={navigate} queue={queue} />
    {summary && <>
      <FilterBar query={query} onChange={setQuery} accounts={state.finance.accounts} />
      <CashCards summary={summary} query={query} navigate={navigate} />
      <CollectionOwners state={state} query={query} navigate={navigate} />
    </>}
    <div className={summary ? 'dashboard-grid secondary-grid' : 'operation-only'}>
      {summary && <Movements state={state} query={query} navigate={navigate} />}
      <Deadlines summary={agenda} navigate={navigate} />
    </div>
    {summary && <div className="dashboard-grid overview-charts">
      <Flow series={summary.series} query={query} navigate={navigate} />
      <Receivables aging={summary.aging} query={query} navigate={navigate} total={summary.receivable} />
    </div>}
  </>;
}

export function Reports({ state, navigate, query, setQuery }: {
  state: DemoState; navigate: Navigate; query: Query; setQuery: (query: Query) => void;
}) {
  const summary = financeOverview(state.finance, query);
  return <>
    <div className="page-heading"><div><h1>Relatórios</h1><p>Consulte o caixa, a inadimplência por responsável e os recebimentos por categoria.</p></div></div>
    <FilterBar query={query} onChange={setQuery} accounts={state.finance.accounts} />
    <CashCards summary={summary} query={query} navigate={navigate} />
    <CollectionOwners state={state} query={query} navigate={navigate} />
    <div className="dashboard-grid">
      <Flow series={summary.series} query={query} navigate={navigate} />
      <Receivables aging={summary.aging} query={query} navigate={navigate} total={summary.receivable} />
    </div>
    <section className="panel category-report">
      <div className="panel-heading"><div><h2>Recebimentos por categoria</h2><p>Lançamentos manuais do período selecionado</p></div>
        <button className="text-link" onClick={() => navigate('financeiro', { ...query, metric: 'overdue' })}>Consultar vencidos <Icon name="chevron-right" size={16} /></button>
      </div>
      {summary.composition.length ? <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Categoria</th><th className="numeric">Cobranças</th><th className="numeric">Recebido</th></tr></thead>
        <tbody>{summary.composition.map((item) => <tr key={item.key}><td><button className="table-link" onClick={() => navigate('financeiro', { ...query, metric: 'received', category: item.key })}>{item.label}</button></td><td className="numeric">{item.count}</td><td className="numeric">{money(item.value)}</td></tr>)}</tbody>
      </table></div> : <p className="empty">Nenhum recebimento no período selecionado.</p>}
    </section>
  </>;
}
