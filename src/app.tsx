import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { deleteTitle as removeFinanceTitle, listAudit, localDate } from './finance.js';
import type { createFinanceDemo } from './finance.js';
import { mountFinance } from './finance-ui.js';
import { openCompanyStatement, openServiceAgreement } from './business-documents.js';
import { operationAudit, renderOperations } from './operations.js';
import type { createOperations } from './operations.js';
import { dateLabel } from './shared.js';
import { Icon, Overview, Reports, initialQuery } from './dashboard';
import { api, ApiError, roleLabels, WorkspaceConflict } from './api';
import type { SessionUser } from './api';
import { ChangePasswordScreen, Login, PreviewWelcome } from './Login';
import { AccountDialog, UsersPanel } from './UsersPanel';
import { createPreviewStore } from './preview';
import type { PreviewStore } from './preview';
import type { RecurrenceBatch, RecurrenceGenerate, RecurrenceRules, RecurrenceSave } from './recurrence-preview';
import { PreviewDataPanel } from './PreviewDataPanel';
import { Notifications } from './Notifications';
import { buildNotifications } from './notification-rules.js';
import { notifyAction } from './action-feedback.js';
import { createAttachmentAccess } from './attachments';
import type { AttachmentAccess } from './attachments';
import { ManagedFinance } from './ManagedFinance';
import logo from '../assets/sl.svg';

export type DemoState = {
  finance: ReturnType<typeof createFinanceDemo>;
  operations: ReturnType<typeof createOperations>;
};
export type Filters = Record<string, string | boolean | undefined>;
export type Page = 'visao-geral' | 'financeiro' | 'financeiro-empresa' | 'clientes' | 'servicos' | 'agenda' | 'relatorios' | 'administracao';
export type Navigate = (page: Page, filters?: Filters) => void;
export type Envelope = { revision: number; state: Partial<DemoState> };
type FinanceAudit = { id: string; date: string; createdAt?: string; action: string; author: string; description: string; reason?: string };

const emptyWorkspace: DemoState = {
  finance: { accounts: [], titles: [], settlements: [], audit: [], collectionEvents: [] },
  operations: { clients: [], services: [], processes: [], tasks: [] },
};

function workspace(envelope: Envelope | null): DemoState {
  return { ...emptyWorkspace, ...envelope?.state };
}

const pages = {
  'visao-geral': { label: 'Visão geral', icon: 'layout-grid' },
  financeiro: { label: 'Financeiro', icon: 'wallet' },
  'financeiro-empresa': { label: 'Financeiro da empresa', icon: 'wallet' },
  clientes: { label: 'Clientes e empresas', icon: 'users-round' },
  servicos: { label: 'Atendimentos', icon: 'briefcase-business' },
  agenda: { label: 'Agenda', icon: 'calendar-days' },
  relatorios: { label: 'Relatórios', icon: 'chart-no-axes-column-increasing' },
  administracao: { label: 'Administração', icon: 'settings' },
};

function readRoute(): { page: Page; filters: Filters } {
  const [slug, query] = location.hash.slice(1).split('?');
  const page = Object.hasOwn(pages, slug) ? (slug as Page) : 'visao-geral';
  const filters: Filters = Object.fromEntries(new URLSearchParams(query));
  if (filters.create === 'true') filters.create = true;
  return { page, filters };
}

function routeUrl(page: Page, filters: Filters = {}) {
  const values = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value != null) values.set(key, String(value));
  return `#${page}${values.size ? `?${values}` : ''}`;
}

type DialogSession = { issuerCpf: string; signal?: AbortSignal };

export type ModuleContext = {
  state: DemoState;
  filters: Filters;
  reference: string;
  actor: string;
  teamMembers: string[];
  isPreview: boolean;
  canEdit: boolean;
  canEditFinance: boolean;
  canAccessFinance: boolean;
  dialogSession: DialogSession;
  openServiceAgreement: typeof openServiceAgreement;
  openCompanyStatement: typeof openCompanyStatement;
  getState: () => DemoState;
  updateState: (edit: (state: DemoState) => DemoState) => Promise<void>;
  deleteTitle: (titleId: string) => Promise<void>;
  attachments: AttachmentAccess;
  recurrences: {
    read: () => Promise<RecurrenceRules>;
    save: (payerId: string, body: RecurrenceSave) => Promise<RecurrenceRules>;
    review: (competence: string) => Promise<RecurrenceBatch>;
    generate: (body: RecurrenceGenerate) => Promise<Envelope>;
    apply: (result: Envelope) => void;
  };
  navigate: Navigate;
};

function WorkArea({ page, context }: { page: 'financeiro' | 'clientes' | 'servicos' | 'agenda'; context: ModuleContext }) {
  const container = useRef<HTMLDivElement>(null);
  const dialogs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    element.replaceChildren();
    if (page === 'financeiro') mountFinance(element, { ...context, dialogs: dialogs.current });
    else element.append(renderOperations(page, context));
    return () => element.replaceChildren();
  }, [page, context]);
  return <><div ref={container} /><div ref={dialogs} /></>;
}

const financeActions: Record<string, string> = {
  'title-created': 'Lançamento criado',
  'title-cancelled': 'Lançamento cancelado',
  'settlement-created': 'Baixa registrada',
  'settlement-reversed': 'Baixa estornada',
  'settlement-reconciled': 'Baixa conferida',
};

function Administration({ state, isPreview, children }: { state: DemoState; isPreview: boolean; children: ReactNode }) {
  const [source, setSource] = useState('all');
  const actions = [
    ...listAudit(state.finance).map((item: FinanceAudit) => ({
      key: item.id, at: item.createdAt || item.date, area: 'Financeiro',
      what: financeActions[item.action] ?? item.action, actor: item.author,
      details: [item.description, item.reason].filter(Boolean).join(' · '),
    })),
    ...operationAudit(state.operations).map((item, index) => ({
      key: `ops-${index}`, at: item.at, area: 'Operação',
      what: item.action, actor: item.actor, details: [item.entity, item.details].filter(Boolean).join(' · '),
    })),
  ].filter((item) => source === 'all' || source === item.area).sort((a, b) => b.at.localeCompare(a.at));

  return <>
    <div className="page-heading">
      <div><h1>Administração</h1><p>{isPreview
        ? 'Gerencie os registros de exemplo e consulte o histórico de alterações.'
        : 'Gerencie os acessos da equipe e consulte o histórico de alterações.'}</p></div>
    </div>
    {children}
    <section className="panel">
      <div className="panel-heading">
        <div><h2>Histórico de alterações</h2><p>Baixas, estornos e alterações nos atendimentos.</p></div>
        <label className="control"><span className="sr-only">Filtrar por área</span><select value={source} onChange={(event) => setSource(event.target.value)}><option value="all">Todas as áreas</option><option>Financeiro</option><option>Operação</option></select><Icon name="chevron-down" size={15} /></label>
      </div>
      <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Data</th><th>Área</th><th>Ação</th><th>Responsável</th><th>Detalhes</th></tr></thead>
        <tbody>{actions.map((item) => <tr key={item.key}><td>{dateLabel(item.at.slice(0, 10), { dateStyle: 'short' })}</td><td>{item.area}</td><td><strong>{item.what}</strong></td><td>{item.actor}</td><td>{item.details || '—'}</td></tr>)}</tbody>
      </table></div>
      {!actions.length && <p className="empty">Nenhuma alteração nesta área.</p>}
    </section>
  </>;
}

type SessionActions = {
  user: SessionUser;
  onExpired: () => void;
  onLogout: () => Promise<void>;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onChangeEmail: (currentPassword: string, email: string) => Promise<void>;
};

type DashboardSession = SessionActions | { user: SessionUser; preview: PreviewStore; onLogout: () => Promise<void> };

function Dashboard(session: DashboardSession) {
  const { user, onLogout } = session;
  const preview = 'preview' in session ? session.preview : undefined;
  const onExpired = 'onExpired' in session ? session.onExpired : undefined;
  const [route, setRoute] = useState(readRoute);
  const [envelope, setEnvelope] = useState<Envelope | null>(null);
  const [error, setError] = useState('');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notificationRefresh, setNotificationRefresh] = useState<'idle' | 'loading' | 'error'>('idle');
  const [notificationSnapshot, setNotificationSnapshot] = useState<Envelope | null>(null);
  const [notificationDate, setNotificationDate] = useState(localDate);
  const [overviewQuery, setOverviewQuery] = useState(initialQuery);
  const [reportQuery, setReportQuery] = useState(initialQuery);
  const [teamMembers, setTeamMembers] = useState<string[]>(() => preview ? ['Ana Beatriz', 'Lucas Martins'] : [user.name]);
  const [dialogSession] = useState<DialogSession>(() => ({ issuerCpf: '' }));
  const connection = useRef<Envelope | null>(null);
  const saving = useRef(false);
  const main = useRef<HTMLElement>(null);
  const accountDialog = useRef<HTMLDialogElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const menuClose = useRef<HTMLButtonElement>(null);
  const { page, filters } = route;
  const profile = user.role;

  useLayoutEffect(() => {
    const controller = new AbortController();
    dialogSession.signal = controller.signal;
    return () => {
      dialogSession.issuerCpf = '';
      controller.abort();
    };
  }, [dialogSession]);

  const refresh = useCallback(async (retry = false) => {
    setError('');
    try {
      const result = preview ? preview.read() : await api<Envelope>('/api/demo');
      connection.current = result;
      setEnvelope(result);
      if (retry) notifyAction('Painel atualizado.');
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        onExpired?.();
        return;
      }
      const message = failure instanceof Error ? failure.message : 'Não foi possível carregar o painel.';
      setError(retry ? 'Não foi possível carregar os dados do escritório.' : message);
      if (retry) notifyAction(message, 'error');
    }
  }, [onExpired, preview]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (preview) return;
    let active = true;
    void api<string[]>('/api/team/names').then((names) => {
      if (active) setTeamMembers(names.length ? names : [user.name]);
    }).catch((failure) => {
      if (active && failure instanceof ApiError && failure.status === 401) onExpired?.();
    });
    return () => { active = false; };
  }, [onExpired, page, preview, user.name]);
  useEffect(() => {
    const syncRoute = () => { setRoute(readRoute()); setMobileMenu(false); setNotificationsOpen(false); };
    window.addEventListener('popstate', syncRoute);
    return () => window.removeEventListener('popstate', syncRoute);
  }, []);

  const closeMenu = useCallback(() => {
    setMobileMenu(false);
    requestAnimationFrame(() => menuTrigger.current?.focus());
  }, []);

  useEffect(() => {
    if (!mobileMenu) return;
    menuClose.current?.focus();
    const media = window.matchMedia('(min-width: 761px)');
    const closeOnWide = () => { if (media.matches) setMobileMenu(false); };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') closeMenu(); };
    media.addEventListener('change', closeOnWide);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      media.removeEventListener('change', closeOnWide);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [mobileMenu, closeMenu]);

  const navigate = useCallback<Navigate>((page, filters = {}) => {
    const next = routeUrl(page, filters);
    if (next !== location.hash) history.pushState(null, '', next);
    setRoute({ page, filters });
    setMobileMenu(false);
    setNotificationsOpen(false);
    window.scrollTo(0, 0);
    requestAnimationFrame(() => main.current?.focus({ preventScroll: true }));
  }, []);

  const commitWorkspace = useCallback(async (run: (current: Envelope) => Promise<Envelope>) => {
    if (!connection.current) throw new Error('O servidor do painel ainda não está disponível.');
    if (saving.current) throw new Error('Aguarde o lançamento em andamento.');
    saving.current = true;
    try {
      const result = await run(connection.current);
      connection.current = result;
      setEnvelope(result);
    } catch (failure) {
      if (failure instanceof ApiError) {
        if (failure.status === 401) onExpired?.();
        if (failure.status === 409) {
          let latest: Envelope;
          try {
            latest = await api<Envelope>('/api/demo');
          } catch (refreshError) {
            if (refreshError instanceof ApiError && refreshError.status === 401) onExpired?.();
            throw new WorkspaceConflict(false);
          }
          connection.current = latest;
          setEnvelope(latest);
          throw new WorkspaceConflict(true);
        }
      }
      throw failure;
    } finally {
      saving.current = false;
    }
  }, [onExpired]);

  const updateState = useCallback(async (edit: (state: DemoState) => DemoState) => {
    await commitWorkspace(async (current) => {
      const section = page === 'financeiro' ? 'finance' : 'operations';
      return preview ? preview.update(edit) : await api<Envelope>(`/api/demo/${section}`, {
        method: 'PUT',
        body: { revision: current.revision, data: edit(workspace(current))[section] },
      });
    });
  }, [commitWorkspace, page, preview]);

  const deleteTitle = useCallback(async (titleId: string) => {
    await commitWorkspace(async (current) => {
      if (preview) {
        return preview.update((state) => {
          const next = structuredClone(state.finance);
          removeFinanceTitle(next, titleId);
          return { ...state, finance: next };
        });
      }
      return await api<Envelope>(`/api/demo/titles/${encodeURIComponent(titleId)}?revision=${current.revision}`, {
        method: 'DELETE',
      });
    });
  }, [commitWorkspace, preview]);

  const recurrences = useMemo<ModuleContext['recurrences']>(() => {
    const base = '/api/demo/recurrences';
    async function request<T>(run: () => T | Promise<T>): Promise<T> {
      try {
        return await run();
      } catch (failure) {
        if (failure instanceof ApiError && failure.status === 401) onExpired?.();
        throw failure;
      }
    }
    async function write<T>(run: () => T | Promise<T>): Promise<T> {
      if (saving.current) throw new Error('Aguarde a gravação em andamento.');
      saving.current = true;
      try {
        return await request(run);
      } finally {
        saving.current = false;
      }
    }
    return {
      read: () => request(() => preview ? preview.recurrenceRules() : api<RecurrenceRules>(base)),
      save: (payerId, body) => write(async () => {
        const result = preview ? preview.saveRecurrence(payerId, body) :
          await api<RecurrenceRules>(`${base}/${encodeURIComponent(payerId)}`, { method: 'PUT', body });
        // Updating a rule leaves the finance and operations snapshots intact.
        if (connection.current?.revision === body.revision) {
          connection.current = { ...connection.current, revision: result.revision };
        }
        return result;
      }),
      review: competence => request(() => preview ? preview.previewRecurrences(competence) :
        api<RecurrenceBatch>(`${base}/preview?competence=${encodeURIComponent(competence)}`)),
      generate: body => write(() => preview ? preview.generateRecurrences(body) :
        api<Envelope>(`${base}/generate`, { method: 'POST', body })),
      apply: result => {
        if (connection.current && result.revision < connection.current.revision) return;
        connection.current = result;
        setEnvelope(result);
      },
    };
  }, [onExpired, preview]);

  useEffect(() => {
    if (notificationsOpen) setNotificationDate(localDate());
    if (preview) return;
    let active = true;
    let checking = false;
    async function syncNotifications() {
      if (!connection.current || checking || document.hidden) return;
      checking = true;
      setNotificationDate(localDate());
      if (notificationsOpen) setNotificationRefresh('loading');
      try {
        const result = await api<Envelope>('/api/demo');
        if (!active) return;
        if (connection.current && result.revision > connection.current.revision) {
          setNotificationSnapshot(previous => previous && previous.revision >= result.revision ? previous : result);
        }
        if (notificationsOpen) setNotificationRefresh('idle');
      } catch (failure) {
        if (!active) return;
        if (failure instanceof ApiError && failure.status === 401) {
          onExpired?.();
          return;
        }
        if (notificationsOpen) setNotificationRefresh('error');
      } finally {
        checking = false;
      }
    }
    if (notificationsOpen) void syncNotifications();
    const timer = window.setInterval(syncNotifications, 60_000);
    document.addEventListener('visibilitychange', syncNotifications);
    window.addEventListener('pageshow', syncNotifications);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', syncNotifications);
      window.removeEventListener('pageshow', syncNotifications);
    };
  }, [notificationsOpen, onExpired, preview]);

  useEffect(() => { document.title = `${pages[page].label} · SL Contabilidade`; }, [page]);
  const state = useMemo(() => workspace(envelope), [envelope]);
  const getState = useCallback(() => workspace(connection.current), []);
  const canAccessFinance = profile !== 'operations';
  const canEditFinance = profile === 'admin' || profile === 'finance';
  const canEditOperations = profile === 'admin' || profile === 'operations';
  const isPreview = Boolean(preview);
  const newerSnapshot = notificationSnapshot && envelope && notificationSnapshot.revision > envelope.revision ? notificationSnapshot : null;
  const notificationGroups = useMemo(() => buildNotifications(newerSnapshot ? workspace(newerSnapshot) : state, {
    canAccessFinance, reference: notificationDate,
  }), [newerSnapshot, state, canAccessFinance, notificationDate]);
  const attachments = useMemo(() => preview?.attachments ?? createAttachmentAccess(onExpired), [preview, onExpired]);
  const context: ModuleContext = useMemo(() => ({
    state, filters, actor: user.name, teamMembers, reference: localDate(), isPreview,
    canEdit: page === 'financeiro' ? canEditFinance : canEditOperations,
    canEditFinance, canAccessFinance, dialogSession, openCompanyStatement, openServiceAgreement, getState, updateState, deleteTitle, attachments, recurrences, navigate,
  }), [state, filters, user.name, teamMembers, page, isPreview, canEditFinance, canEditOperations, canAccessFinance, dialogSession, getState, updateState, deleteTitle, attachments, recurrences, navigate]);
  const openAccount = () => accountDialog.current?.showModal();
  const initials = user.name.trim().split(/\s+/u).slice(0, 2).map((part) => part.charAt(0)).join('').toLocaleUpperCase('pt-BR');

  const openNotification: Navigate = (target, targetFilters) => {
    if (newerSnapshot && connection.current && newerSnapshot.revision > connection.current.revision && !saving.current) {
      connection.current = newerSnapshot;
      setEnvelope(newerSnapshot);
    }
    navigate(target, targetFilters);
  };

  function menuLink(event: MouseEvent<HTMLAnchorElement>, target: Page) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    navigate(target);
  }

  const permitted = (target: Page) => target === 'administracao' ? profile === 'admin'
    : !['financeiro', 'financeiro-empresa', 'relatorios'].includes(target) || canAccessFinance;
  const navItem = (item: Page) => permitted(item) && <a key={item} className="nav-item" href={routeUrl(item)}
    aria-current={page === item ? 'page' : undefined} onClick={(event) => menuLink(event, item)}>
    <Icon name={pages[item].icon} size={19} /><span>{pages[item].label}</span>
  </a>;

  let content: ReactNode;
  if (!envelope || error) {
    content = <section className="panel system-message" aria-live="polite">
      <span className="tile-icon"><Icon name={error ? 'circle-alert' : 'clock'} /></span>
      <h1>{error ? 'Painel indisponível' : 'Carregando o painel'}</h1>
      <p>{error || 'Consultando os dados do escritório.'}</p>
      {error && <button className="button button-primary" onClick={() => void refresh(true)}>Tentar novamente</button>}
    </section>;
  } else if (!permitted(page)) {
    content = <section className="panel system-message"><span className="tile-icon"><Icon name="lock-keyhole" /></span>
      <h1>Acesso restrito</h1><p>O perfil {roleLabels[profile]} não tem acesso a esta área.</p>
      <button className="button button-primary" onClick={() => navigate('visao-geral')}>Voltar à visão geral</button>
    </section>;
  } else if (page === 'visao-geral') {
    content = <Overview state={state} navigate={navigate} canAccessFinance={canAccessFinance} canEditFinance={canEditFinance}
      query={overviewQuery} setQuery={setOverviewQuery} />;
  } else if (page === 'relatorios') {
    content = <Reports state={state} navigate={navigate} query={reportQuery} setQuery={setReportQuery} />;
  } else if (page === 'financeiro-empresa') {
    const company = state.operations.clients.find(item => item.id === filters.companyId);
    content = company ? <ManagedFinance key={company.id} company={company} context={context}
      demo={preview?.managedFinance} onExpired={onExpired} /> : <section className="panel system-message">
      <h1>Empresa indisponível</h1><p>Abra o financeiro pela ficha de uma empresa cadastrada.</p>
      <button type="button" className="button button-secondary" onClick={() => navigate('clientes')}>Ver empresas</button>
    </section>;
  } else if (page === 'administracao') {
    content = <Administration state={state} isPreview={Boolean(preview)}>
      {'preview' in session ? <PreviewDataPanel state={state} navigate={navigate} onUpdate={updateState} />
        : <UsersPanel user={user} onExpired={session.onExpired} />}
    </Administration>;
  } else {
    content = <WorkArea key={routeUrl(page, filters)} page={page} context={context} />;
  }

  return <div className="app-layout">
    <a className="skip-link" href="#conteudo" onClick={(event) => {
      event.preventDefault();
      setMobileMenu(false);
      requestAnimationFrame(() => main.current?.focus());
    }}>Ir para o conteúdo</a>
    {mobileMenu && <button className="menu-overlay" tabIndex={-1} aria-label="Fechar navegação" onClick={closeMenu} />}
    <aside className={`sidebar${mobileMenu ? ' sidebar-open' : ''}`} id="sidebar">
      <a className="brand" href="#visao-geral" onClick={(event) => menuLink(event, 'visao-geral')}>
        <img src={logo} alt="" width="43" height="43" />
        <span><strong>SL Contabilidade</strong><small>& Coworking</small></span>
      </a>
      <button className="sidebar-close icon-button" ref={menuClose} aria-label="Fechar navegação" onClick={closeMenu}><Icon name="x" /></button>
      <nav aria-label="Navegação principal">
        <p className="nav-label">Painel</p>
        {(['visao-geral', 'financeiro', 'relatorios'] as Page[]).map(navItem)}
        <p className="nav-label nav-label-spaced">Escritório</p>
        {(['clientes', 'servicos', 'agenda', 'administracao'] as Page[]).map(navItem)}
      </nav>
      <div className="sidebar-footer"><Icon name="shield-check" size={17} /><span>Painel interno</span></div>
    </aside>
    <div className="main-column" inert={mobileMenu}>
      <header className="topbar">
        <div className="breadcrumbs">
          <button className="icon-button mobile-menu-button" ref={menuTrigger} aria-label="Abrir navegação" aria-expanded={mobileMenu} aria-controls="sidebar" onClick={() => setMobileMenu(true)}><Icon name="menu" /></button>
          <span className="breadcrumb-parent">Painel</span><Icon name="chevron-right" size={14} /><span>{pages[page].label}</span>
        </div>
        <div className="topbar-right">
          {preview && <span className="preview-tag">Dados fictícios</span>}
          {envelope && !error && <Notifications groups={notificationGroups}
            storagePrefix={isPreview ? null : `sl:notification-read:${user.id}:`}
            open={notificationsOpen} onOpenChange={setNotificationsOpen} refreshStatus={notificationRefresh}
            onNavigate={openNotification} routeUrl={routeUrl} canAccessFinance={canAccessFinance} />}
          <button className="profile-button" onClick={openAccount} aria-label={preview ? 'Sobre a demonstração' : `Minha conta · ${user.name}`}>
            <span className="avatar" aria-hidden="true">{initials}</span><span className="profile-text"><strong>{user.name}</strong><small>{roleLabels[profile]}</small></span><Icon name="chevron-down" size={15} />
          </button>
        </div>
      </header>
      <main className="main-content" id="conteudo" tabIndex={-1} ref={main}>{content}</main>
    </div>
    {'preview' in session ? <dialog ref={accountDialog} className="app-dialog" aria-labelledby="preview-about-heading">
      <div className="dialog-heading">
        <div><h2 id="preview-about-heading">Demonstração</h2><p>Recarregue a página para restaurar os dados de exemplo.</p></div>
        <button className="icon-button" aria-label="Fechar" onClick={() => accountDialog.current?.close()}><Icon name="x" /></button>
      </div>
      <button className="button button-secondary" onClick={() => void onLogout()}>Voltar à capa</button>
    </dialog> : <AccountDialog dialog={accountDialog} user={user} onLogout={onLogout}
      onChangePassword={session.onChangePassword} onChangeEmail={session.onChangeEmail} />}
  </div>;
}

function App() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [canSetup, setCanSetup] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadSession() {
      try {
        const loggedIn = await api<SessionUser>('/api/auth/me');
        if (active) setUser(loggedIn);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          const setup = await api<{ available: boolean }>('/api/auth/setup').catch(() => null);
          if (active) setCanSetup(setup?.available === true);
        }
      } finally {
        if (active) setChecking(false);
      }
    }
    void loadSession();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!user) document.title = 'Entrar · SL Contabilidade';
    else if (user.mustChangePassword) document.title = 'Alterar senha · SL Contabilidade';
  }, [user]);

  const onExpired = useCallback(() => {
    setSessionExpired(true);
    setUser(null);
  }, []);

  function expireIfUnauthorized(error: unknown): never {
    if (error instanceof ApiError && error.status === 401) onExpired();
    throw error;
  }

  async function enter(path: 'login' | 'setup', body: { email: string; password: string; name?: string }) {
    const loggedIn = await api<SessionUser>(`/api/auth/${path}`, { method: 'POST', body });
    setCanSetup(false);
    setSessionExpired(false);
    setUser(loggedIn);
  }

  async function logout() {
    try {
      await api<void>('/api/auth/logout', { method: 'POST' });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
    history.replaceState(null, '', '#visao-geral');
    setUser(null);
    setSessionExpired(false);
  }

  async function changePassword(currentPassword: string, newPassword: string) {
    setUser(await api<SessionUser>('/api/auth/password', {
      method: 'POST', body: { currentPassword, newPassword },
    }).catch(expireIfUnauthorized));
  }

  async function changeEmail(currentPassword: string, email: string) {
    setUser(await api<SessionUser>('/api/auth/email', {
      method: 'PATCH', body: { currentPassword, email },
    }).catch(expireIfUnauthorized));
  }

  if (checking) return <main className="auth-check" role="status"><img src={logo} alt="" width="45" height="45" /> Verificando o acesso…</main>;
  if (!user) return <Login sessionExpired={sessionExpired} onLogin={(email, password) => enter('login', { email, password })}
    canSetup={canSetup} onSetup={(name, email, password) => enter('setup', { name, email, password })} />;
  if (user.mustChangePassword) return <ChangePasswordScreen onChangePassword={changePassword} onLogout={logout} />;
  return <Dashboard key={user.id} user={user} onExpired={onExpired} onLogout={logout}
    onChangePassword={changePassword} onChangeEmail={changeEmail} />;
}

const previewUser: SessionUser = {
  id: 'demonstracao', name: 'Equipe SL', email: '', role: 'admin', mustChangePassword: false,
};

function PreviewApp() {
  const [entered, setEntered] = useState(false);
  const [preview] = useState(createPreviewStore);
  useEffect(() => {
    if (!entered) document.title = 'Demonstração · SL Contabilidade';
  }, [entered]);

  if (!entered) return <PreviewWelcome onOpen={() => setEntered(true)} />;
  return <Dashboard user={previewUser} preview={preview} onLogout={async () => {
    history.replaceState(null, '', '#visao-geral');
    window.scrollTo(0, 0);
    setEntered(false);
  }} />;
}

createRoot(document.getElementById('app')!).render(import.meta.env.MODE === 'demo' ? <PreviewApp /> : <App />);
