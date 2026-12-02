import { useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentPropsWithoutRef, FormEvent, RefObject } from 'react';
import { api, ApiError, roleLabels } from './api';
import type { ManagedUser, Role, SessionUser } from './api';
import { Icon } from './dashboard';
import { PasswordRules, passwordMaxLength, passwordMeetsRules, passwordMinLength } from './PasswordRules';
import './users.css';

type UserForm = { name: string; email: string; role: Role; active: boolean; password: string };
const blank: UserForm = { name: '', email: '', role: 'admin', active: true, password: '' };
const accountLimit = 3;

function PasswordEntry({ label, id, ...props }: ComponentPropsWithoutRef<'input'> & { label: string; id: string }) {
  const [visible, setVisible] = useState(false);
  return <div className="access-field">
    <label htmlFor={id}>{label}</label>
    <div className="access-password">
      <input {...props} id={id} type={visible ? 'text' : 'password'} />
      <button type="button" className="icon-button access-password-toggle" data-visible={visible}
        aria-label={`${visible ? 'Ocultar' : 'Mostrar'} ${label.toLowerCase()}`} aria-controls={id}
        onClick={() => setVisible((value) => !value)}><Icon name="eye" size={18} /></button>
    </div>
  </div>;
}

export function UsersPanel({ user, onExpired }: { user: SessionUser; onExpired: () => void }) {
  const [users, setUsers] = useState<ManagedUser[] | null>(null);
  const [listError, setListError] = useState('');
  const [editing, setEditing] = useState<ManagedUser | null>(null);
  const [draft, setDraft] = useState<UserForm>(blank);
  const [formOpen, setFormOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);

  const reload = useCallback(async () => {
    setListError('');
    try {
      setUsers(await api<ManagedUser[]>('/api/users'));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired();
      setListError(error instanceof Error ? error.message : 'Não foi possível carregar os acessos.');
    }
  }, [onExpired]);

  useEffect(() => { void reload(); }, [reload]);

  function open(existing?: ManagedUser) {
    setNotice('');
    setFormError('');
    setFormOpen(true);
    setConfirmingDelete(false);
    setEditing(existing ?? null);
    setDraft(existing ? { ...existing, password: '' } : blank);
    dialog.current?.showModal();
  }

  async function remove() {
    if (!editing || pending) return;
    setPending(true);
    setFormError('');
    try {
      await api<void>(`/api/users/${encodeURIComponent(editing.id)}`, { method: 'DELETE' });
      setUsers((previous) => (previous ?? []).filter((account) => account.id !== editing.id));
      setNotice('Conta excluída.');
      dialog.current?.close();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired();
      if (error instanceof ApiError && error.status === 404) void reload();
      setFormError(error instanceof Error ? error.message : 'Não foi possível excluir a conta.');
    } finally {
      setPending(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const { name, email, role, active, password } = draft;
    if ((!editing || password) && !passwordMeetsRules(password)) {
      setFormError('Atenda aos requisitos da senha temporária.');
      return;
    }
    setPending(true);
    setFormError('');
    try {
      const result = await api<ManagedUser>(editing ? `/api/users/${encodeURIComponent(editing.id)}` : '/api/users', {
        method: editing ? 'PATCH' : 'POST',
        body: editing ? { name, role, active, ...(password ? { password } : {}) } : { name, email, role, password },
      });
      setUsers((previous) => editing
        ? (previous ?? []).map((account) => account.id === result.id ? result : account)
        : [...(previous ?? []), result]);
      setNotice(editing ? 'Acesso atualizado.' : 'Usuário cadastrado.');
      dialog.current?.close();
      setDraft(blank);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired();
      setFormError(error instanceof Error ? error.message : 'Não foi possível salvar o acesso.');
    } finally {
      setPending(false);
    }
  }

  const sorted = [...(users ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  return <section className="panel users-panel" aria-labelledby="users-heading">
    <div className="panel-heading">
      <div><h2 id="users-heading">Usuários e acessos</h2><p>Gerencie até {accountLimit} contas individuais.</p></div>
      {users && users.length < accountLimit && <button className="button button-primary" onClick={() => open()}><Icon name="plus" size={18} /> Novo usuário</button>}
    </div>
    <p className="users-notice" role="status">{notice}</p>
    {listError ? <div className="empty users-retry"><p role="alert">{listError}</p><button className="button button-secondary" onClick={() => void reload()}>Tentar novamente</button></div>
      : !users ? <p className="empty" role="status">Carregando os acessos…</p>
      : <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Usuário</th><th>Perfil</th><th>Situação</th><th><span className="sr-only">Ações</span></th></tr></thead>
        <tbody>{sorted.map((account) => <tr key={account.id}>
          <td><div className="user-cell"><strong>{account.name}{account.id === user.id && ' (você)'}</strong><small>{account.id === user.id ? user.email : account.email}</small></div></td>
          <td>{roleLabels[account.role]}</td>
          <td><span className={`user-status${account.active ? ' user-active' : ''}`}>{account.active ? 'Ativo' : 'Desativado'}</span>
            {account.active && account.mustChangePassword && <small className="user-status-note">Troca de senha pendente</small>}</td>
          <td className="numeric">{account.id !== user.id && <button className="table-link" onClick={() => open(account)} aria-label={`Editar acesso de ${account.name}`}>Editar</button>}</td>
        </tr>)}</tbody>
      </table></div>}
    <dialog className="app-dialog" ref={dialog} aria-labelledby="user-form-heading" onCancel={(event) => { if (pending) event.preventDefault(); }}
      onClose={() => { setDraft(blank); setEditing(null); setFormOpen(false); setConfirmingDelete(false); }}>
      <div className="dialog-heading">
        <div><h2 id="user-form-heading">{confirmingDelete ? 'Excluir conta' : editing ? 'Editar acesso' : 'Novo usuário'}</h2>
          {confirmingDelete && editing ? <p>Excluir o acesso de <strong>{editing.name}</strong> ({editing.email})? Os registros do painel serão preservados.</p>
            : <p>{editing ? 'Altere o perfil, a situação ou a senha inicial.' : 'Defina uma senha temporária. O usuário escolherá uma própria no primeiro acesso.'}</p>}</div>
        <button className="icon-button" aria-label="Fechar" disabled={pending} onClick={() => dialog.current?.close()}><Icon name="x" /></button>
      </div>
      {confirmingDelete ? <>
        {formError && <p className="access-error" role="alert">{formError}</p>}
        <div className="dialog-actions">
          <button type="button" className="button button-secondary" disabled={pending} autoFocus
            onClick={() => { setConfirmingDelete(false); setFormError(''); }}>Voltar</button>
          <button type="button" className="button access-delete" disabled={pending} onClick={() => void remove()}>
            {pending ? 'Excluindo…' : 'Confirmar exclusão'}
          </button>
        </div>
      </> : formOpen && <form className="access-form" onSubmit={save}>
        <label>Nome<input required minLength={2} maxLength={100} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
        <label>E-mail<input type="email" readOnly={!!editing} required maxLength={254} value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} /></label>
        <div className="access-fields">
          <div className="access-field"><label htmlFor="user-role">Perfil</label><select id="user-role" value={draft.role} onChange={(event) => setDraft({ ...draft, role: event.target.value as Role })}>
            {Object.entries(roleLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></div>
          {editing && <div className="access-field"><label htmlFor="user-active">Situação</label><select id="user-active" value={draft.active ? 'on' : 'off'} onChange={(event) => setDraft({ ...draft, active: event.target.value === 'on' })}><option value="on">Ativo</option><option value="off">Desativado</option></select></div>}
        </div>
        <PasswordEntry id="user-temporary-password" label={editing ? 'Redefinir senha temporária (opcional)' : 'Senha temporária'} required={!editing}
          minLength={passwordMinLength} maxLength={passwordMaxLength * 2} autoComplete="new-password"
          value={draft.password} onChange={(event) => setDraft({ ...draft, password: event.target.value })} aria-describedby="user-password-rules" />
        <PasswordRules id="user-password-rules" password={draft.password} />
        {formError && <p className="access-error" role="alert">{formError}</p>}
        <div className="dialog-actions">{editing && <button type="button" className="button button-secondary access-delete-link" disabled={pending}
            onClick={() => { setConfirmingDelete(true); setFormError(''); }}>Excluir conta</button>}
          <button type="button" className="button button-secondary" disabled={pending} onClick={() => dialog.current?.close()}>Cancelar</button>
          <button className="button button-primary" disabled={pending}>{pending ? 'Salvando…' : editing ? 'Salvar alterações' : 'Cadastrar usuário'}</button></div>
      </form>}
    </dialog>
  </section>;
}

export function AccountDialog({ dialog, user, onLogout, onChangePassword, onChangeEmail }: {
  dialog: RefObject<HTMLDialogElement | null>;
  user: SessionUser;
  onLogout: () => Promise<void>;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onChangeEmail: (currentPassword: string, email: string) => Promise<void>;
}) {
  const [changing, setChanging] = useState<'password' | 'email' | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [newPassword, setNewPassword] = useState('');

  function reset() {
    setChanging(null);
    setMessage('');
    setFailed(false);
    setNewPassword('');
  }

  async function accountAction(action: () => Promise<void>, notice = '') {
    setPending(true);
    setMessage('');
    setFailed(false);
    try {
      await action();
      setChanging(null);
      setNewPassword('');
      setMessage(notice);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Não foi possível atualizar a conta.');
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const current = String(form.get('current') ?? '');
    if (changing === 'email') {
      const email = String(form.get('email') ?? '').trim();
      void accountAction(() => onChangeEmail(current, email), 'E-mail de acesso atualizado.');
      return;
    }
    const next = String(form.get('new') ?? '');
    const confirmation = String(form.get('confirm') ?? '');
    if (!passwordMeetsRules(next)) {
      setMessage('Atenda aos requisitos da nova senha.');
      setFailed(true);
      return;
    }
    if (next !== confirmation) {
      setMessage('A confirmação precisa ser igual à nova senha.');
      setFailed(true);
      return;
    }
    void accountAction(() => onChangePassword(current, next), 'Senha atualizada.');
  }

  return <dialog className="app-dialog" ref={dialog} aria-labelledby="profile-heading" onClose={reset}
    onCancel={(event) => { if (pending) event.preventDefault(); }}>
    <div className="dialog-heading"><div><h2 id="profile-heading">Minha conta</h2></div>
      <button className="icon-button" aria-label="Fechar" disabled={pending} onClick={() => dialog.current?.close()}><Icon name="x" /></button>
    </div>
    <div className="account-details"><strong>{user.name}</strong><span>{user.email}</span><span>{roleLabels[user.role]}</span></div>
    {changing ? <form key={changing} className="access-form" onSubmit={change}>
      {changing === 'email' && <label>Novo e-mail<input name="email" type="email" required maxLength={254} autoComplete="email" /></label>}
      <PasswordEntry id="account-current-password" label="Senha atual" name="current" required
        maxLength={passwordMaxLength * 2} autoComplete="current-password" />
      {changing === 'password' && <>
        <PasswordEntry id="account-new-password" label="Nova senha" name="new" required minLength={passwordMinLength}
          maxLength={passwordMaxLength * 2} autoComplete="new-password" aria-describedby="account-password-rules"
          onChange={(event) => setNewPassword(event.target.value)} />
        <PasswordRules id="account-password-rules" password={newPassword} />
        <PasswordEntry id="account-confirm-password" label="Confirme a nova senha" name="confirm" required
          minLength={passwordMinLength} maxLength={passwordMaxLength * 2} autoComplete="new-password" />
      </>}
      <div className="dialog-actions">
        <button type="button" className="button button-secondary" disabled={pending} onClick={reset}>Cancelar</button>
        <button className="button button-primary" disabled={pending}>{pending ? 'Salvando…' : changing === 'email' ? 'Salvar e-mail' : 'Salvar senha'}</button>
      </div>
    </form> : <div className="account-actions">
      <button className="button button-secondary" disabled={pending} onClick={() => { reset(); setChanging('password'); }}><Icon name="lock-keyhole" size={17} /> Alterar senha</button>
      <button className="button button-secondary" disabled={pending} onClick={() => { reset(); setChanging('email'); }}><Icon name="mail" size={17} /> Alterar e-mail</button>
      <button className="button button-secondary" disabled={pending} onClick={() => void accountAction(onLogout)}><Icon name="log-out" size={17} /> Sair</button>
    </div>}
    {message && <p className={failed ? 'account-message access-error' : 'account-message'} role={failed ? 'alert' : 'status'}>{message}</p>}
  </dialog>;
}
