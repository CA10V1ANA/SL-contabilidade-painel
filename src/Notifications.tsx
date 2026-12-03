import { useEffect, useRef, useState } from 'react';
import { Icon } from './dashboard';
import { dateLabel } from './shared.js';
import type { buildNotifications } from './notification-rules.js';
import type { Filters, Navigate, Page } from './app';
import './notifications.css';

type NotificationGroups = ReturnType<typeof buildNotifications>;
type Notification = NotificationGroups['pending'][number];
type Props = {
  groups: NotificationGroups;
  storagePrefix: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  refreshStatus: 'idle' | 'loading' | 'error';
  onNavigate: Navigate;
  routeUrl: (page: Page, filters?: Filters) => string;
  canAccessFinance: boolean;
};

function storedReadIds(prefix: string | null) {
  try {
    if (prefix) return new Set(Object.keys(window.localStorage)
      .filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)));
  } catch {
    // Reading notices still works in this session when the browser blocks storage.
  }
  return new Set<string>();
}

export function Notifications({ groups, storagePrefix, open, onOpenChange, refreshStatus, onNavigate, routeUrl, canAccessFinance }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const recentHeading = useRef<HTMLHeadingElement>(null);
  const [readIds, setReadIds] = useState(() => storedReadIds(storagePrefix));
  const unread = [...groups.pending, ...groups.recent].filter(item => !readIds.has(item.id));
  const unreadLabel = unread.length === 1 ? '1 aviso não lido' : `${unread.length} avisos não lidos`;

  useEffect(() => {
    const prefix = storagePrefix;
    if (!prefix) return;
    const syncReadIds = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(prefix)) setReadIds(storedReadIds(prefix));
    };
    window.addEventListener('storage', syncReadIds);
    return () => window.removeEventListener('storage', syncReadIds);
  }, [storagePrefix]);

  useEffect(() => {
    if (!open) return;
    heading.current?.focus();
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) onOpenChange(false);
    }
    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [open, onOpenChange]);

  function markRead(items: Notification[]) {
    if (!items.length) return;
    setReadIds(previous => new Set([...previous, ...items.map(item => item.id)]));
    if (!storagePrefix) return;
    try {
      for (const item of items) window.localStorage.setItem(storagePrefix + item.id, '1');
    } catch {
      // The in-memory state remains usable if persistence is unavailable.
    }
  }

  function close() {
    onOpenChange(false);
    trigger.current?.focus();
  }

  function renderGroup(id: string, title: string, items: Notification[], empty: string, headingRef?: typeof recentHeading) {
    return <section className="notification-group" aria-labelledby={id}>
      <h3 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}</h3>
      {!items.length ? <p className="notification-empty">{empty}</p> : <ul className="notification-list">
        {items.map(item => {
          const isRead = readIds.has(item.id);
          return <li key={item.id}>
            <a className="notification-record" href={routeUrl(item.page, item.filters)} onClick={event => {
              if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.button !== 0) return;
              event.preventDefault();
              if (!isRead) markRead([item]);
              onNavigate(item.page, { ...item.filters });
            }}>
              <span className={`tile-icon notification-icon notification-icon-${item.tone}`}><Icon name={item.icon} size={17} /></span>
              <span className="notification-content">
                <strong>{item.title}</strong>
                <span>{item.detail}</span>
                <time dateTime={item.date}>{dateLabel(item.date, { day: 'numeric', month: 'short', year: 'numeric' })}</time>
              </span>
              <span className={`notification-read-state${isRead ? '' : ' notification-unread'}`}>{isRead ? 'Lida' : 'Nova'}</span>
              <Icon name="chevron-right" size={16} />
            </a>
          </li>;
        })}
      </ul>}
    </section>;
  }

  return <div className="notification-center" ref={root} onKeyDown={event => {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  }} onBlur={event => {
    if (open && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) onOpenChange(false);
  }}>
    <button type="button" ref={trigger} className="icon-button notification-trigger" aria-label={`Notificações · ${unreadLabel}`}
      aria-controls="notifications-panel" aria-expanded={open} onClick={() => onOpenChange(!open)}>
      <Icon name="bell" size={20} />
      {!!unread.length && <span className="notification-count" aria-hidden="true">{unread.length > 99 ? '99+' : unread.length}</span>}
    </button>
    <section id="notifications-panel" className="notification-panel" aria-labelledby="notifications-heading" hidden={!open}>
      <header className="notification-heading">
        <div>
          <h2 id="notifications-heading" ref={heading} tabIndex={-1}>Notificações</h2>
          <p role="status">{unread.length ? unreadLabel : 'Tudo lido'}</p>
        </div>
        <button type="button" className="icon-button notification-close" aria-label="Fechar notificações" onClick={close}><Icon name="x" size={18} /></button>
      </header>
      {open && <>
        <div className="notification-actions">
          {!!groups.recent.length && <button type="button" className="text-link notification-jump" onClick={() => {
            recentHeading.current?.focus({ preventScroll: true });
            recentHeading.current?.scrollIntoView({ block: 'start' });
          }}>Ver atividade</button>}
          <button type="button" className="text-link" aria-disabled={!unread.length} onClick={() => markRead(unread)}>
            Marcar todos como lidos
          </button>
        </div>
        <div className="notification-scroll">
          {refreshStatus !== 'idle' && <p className="notification-feedback" role="status">{refreshStatus === 'loading'
            ? 'Atualizando avisos…' : 'Falha ao atualizar. Exibindo os últimos avisos carregados.'}</p>}
          {renderGroup('notifications-pending', 'Precisa de atenção', groups.pending, 'Nenhuma pendência com prazo hoje ou em atraso.')}
          {canAccessFinance && renderGroup('notifications-recent', 'Atividade recente', groups.recent, 'Nenhuma movimentação registrada nos últimos 7 dias.', recentHeading)}
        </div>
      </>}
    </section>
  </div>;
}
