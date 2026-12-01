import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { icon } from './icons.js';
import { PasswordRules, passwordMaxLength, passwordMeetsRules, passwordMinLength } from './PasswordRules';
import './login.css';

type LoginProps = {
  onLogin: (email: string, password: string) => Promise<void>;
  onForgotPassword: (email: string) => Promise<void>;
  emailRecoveryAvailable: boolean | null;
  startWithRecovery?: boolean;
  onSetup?: (name: string, email: string, password: string) => Promise<void>;
  canSetup?: boolean;
  sessionExpired?: boolean;
};

function LoginIcon({ name, size = 18 }: { name: string; size?: number }) {
  return <span className="sl-login-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon(name, size) }} />;
}

function LoginCover() {
  return <div className="sl-login-cover">
    <div className="sl-login-wordmark" role="img" aria-label="SL Contabilidade e Coworking">
      <span className="sl-login-wordmark-sl">SL</span><span className="sl-login-wordmark-slash">/</span>
      <span className="sl-login-wordmark-name">Contabilidade<br />& Coworking</span>
    </div>
    <div className="sl-login-cover-copy">
      <p className="sl-login-cover-title">Painel da<br />equipe<span>.</span></p>
      <p className="sl-login-cover-description">Financeiro, clientes e atendimentos do escritório.</p>
    </div>
    <div className="sl-login-art" aria-hidden="true">
      <span className="sl-login-art-shadow" />
      <span className="sl-login-art-sun" />
      <span className="sl-login-art-inner" />
      <span className="sl-login-art-side" />
      <span className="sl-login-art-face" />
      <span className="sl-login-art-cap" />
      <span className="sl-login-art-road-edge" />
      <span className="sl-login-art-road" />
      <span className="sl-login-art-road-fold" />
    </div>
  </div>;
}

function LoginLayout({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const previousTitle = useRef(title);
  useEffect(() => {
    if (previousTitle.current !== title) heading.current?.focus({ preventScroll: true });
    previousTitle.current = title;
  }, [title]);
  return <main className="sl-login">
    <LoginCover />
    <section className="sl-login-form-pane" aria-labelledby="sl-login-title">
      <div className="sl-login-form-content">
        <header className="sl-login-header">
          <h1 id="sl-login-title" tabIndex={-1} ref={heading}>{title}</h1>
          {description && <p>{description}</p>}
        </header>
        {children}
      </div>
    </section>
  </main>;
}

export function PreviewWelcome({ onOpen }: { onOpen: () => void }) {
  return <LoginLayout title="Explore o painel da SL" description="Veja como a equipe acompanha o caixa, os clientes e os atendimentos.">
    <button type="button" className="sl-login-submit sl-preview-button" onClick={onOpen}>
      Entrar na demonstração<LoginIcon name="arrow-right" size={19} />
    </button>
    <p className="sl-preview-note">Use apenas dados fictícios. As alterações ficam nesta aba e são descartadas ao recarregar.</p>
  </LoginLayout>;
}

function PasswordField({ id, label, name, isNew = false, describedBy, onChange }: {
  id: string;
  label: string;
  name: string;
  isNew?: boolean;
  describedBy?: string;
  onChange?: (value: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  return <div className="sl-login-field">
    <label htmlFor={id}>{label}</label>
    <div className="sl-login-input-wrap">
      <LoginIcon name="lock-keyhole" />
      <input id={id} name={name} type={visible ? 'text' : 'password'} required
        autoComplete={isNew ? 'new-password' : 'current-password'} spellCheck={false} autoCapitalize="off"
        minLength={isNew ? passwordMinLength : undefined} maxLength={passwordMaxLength * 2}
        aria-describedby={describedBy} onChange={(event) => onChange?.(event.target.value)} />
      <button className="sl-login-password-toggle" type="button" aria-label={`${visible ? 'Ocultar' : 'Mostrar'} ${label.toLocaleLowerCase('pt-BR')}`}
        aria-controls={id} onClick={() => setVisible((value) => !value)}>
        <LoginIcon name="eye" />
        {visible && <span className="sl-login-eye-slash" aria-hidden="true" />}
      </button>
    </div>
  </div>;
}

function SubmitButton({ label, pending }: { label: string; pending: boolean }) {
  return <button className="sl-login-submit" type="submit" disabled={pending} aria-busy={pending}>
    <span>{pending ? 'Aguarde…' : label}</span>
    {pending ? <span className="sl-login-spinner" aria-hidden="true" /> : <LoginIcon name="arrow-right" size={19} />}
  </button>;
}

function Feedback({ message, kind = 'error' }: { message: string; kind?: 'error' | 'notice' }) {
  if (!message) return null;
  return <p className={`sl-login-feedback sl-login-feedback-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{message}</p>;
}

function useAuthAction() {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function run(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Não foi possível concluir. Tente novamente.');
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return { pending, error, setError, run };
}

function EmailField({ value, onChange, forRecovery = false }: { value: string; onChange: (email: string) => void; forRecovery?: boolean }) {
  return <div className="sl-login-field">
    <label htmlFor="sl-login-email">E-mail</label>
    <div className="sl-login-input-wrap">
      <LoginIcon name="mail" />
      <input type="email" id="sl-login-email" name="email" autoComplete={forRecovery ? 'email' : 'username'} inputMode="email"
        value={value} onChange={(event) => onChange(event.target.value)}
        autoCapitalize="off" spellCheck={false} maxLength={254} placeholder="nome@empresa.com.br" required />
    </div>
  </div>;
}

type LoginMode = 'login' | 'setup' | 'forgot';

export function Login({
  onLogin, onForgotPassword, emailRecoveryAvailable, startWithRecovery = false,
  onSetup, canSetup = false, sessionExpired = false,
}: LoginProps) {
  const [mode, setMode] = useState<LoginMode>(startWithRecovery ? 'forgot' : 'login');
  const [email, setEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [sent, setSent] = useState(false);
  const { pending, error, setError, run } = useAuthAction();
  const showSetup = mode === 'setup' && canSetup && Boolean(onSetup);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email')).trim();
    const password = String(form.get('password'));
    if (showSetup && onSetup) {
      if (!passwordMeetsRules(password)) {
        setError('Cumpra todos os critérios para criar a senha.');
        return;
      }
      if (password !== form.get('confirmation')) {
        setError('As senhas precisam ser iguais.');
        return;
      }
      void run(() => onSetup(String(form.get('name')).trim(), email, password));
    } else {
      void run(() => onLogin(email, password));
    }
  }

  function switchForm(next: LoginMode) {
    setNewPassword('');
    setSent(false);
    setError('');
    setMode(next);
  }

  function requestReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!emailRecoveryAvailable) return;
    const destination = String(new FormData(event.currentTarget).get('email')).trim();
    void run(async () => {
      await onForgotPassword(destination);
      setSent(true);
    });
  }

  if (mode === 'forgot') {
    const description = sent ? 'Se houver uma conta ativa com esse e-mail, você receberá um link para criar uma nova senha.'
      : emailRecoveryAvailable ? 'Use o e-mail cadastrado no painel da SL.' : '';
    return <LoginLayout title={sent ? 'Confira seu e-mail' : 'Recupere sua senha'} description={description}>
      {!sent && (emailRecoveryAvailable ? <form className="sl-login-form" onSubmit={requestReset}>
        <EmailField value={email} onChange={setEmail} forRecovery />
        <Feedback message={error} />
        <SubmitButton label="Enviar link de recuperação" pending={pending} />
      </form> : <Feedback kind="notice" message={emailRecoveryAvailable === null
        ? 'Verificando a disponibilidade da recuperação por e-mail.'
        : 'A recuperação por e-mail está indisponível. Peça ao administrador do painel para redefinir sua senha.'} />)}
      {sent && <p className="sl-login-recovery-help">Confira também a pasta de spam. O link é válido por 30 minutos.</p>}
      <footer className="sl-login-footer">
        <button className="sl-login-inline-button" type="button" disabled={pending} onClick={() => switchForm('login')}>Voltar para o login</button>
      </footer>
    </LoginLayout>;
  }

  return <LoginLayout title={showSetup ? 'Crie a primeira conta' : 'Entre no painel'}
    description={showSetup ? 'Cadastre o administrador que vai gerenciar o acesso da equipe.' : 'Use o e-mail e a senha da sua conta.'}>
    {sessionExpired && !showSetup && <Feedback message="Sua sessão terminou. Entre novamente para continuar." kind="notice" />}
    <form key={showSetup ? 'setup' : 'login'} className="sl-login-form" onSubmit={submit}>
      {showSetup && <div className="sl-login-field">
        <label htmlFor="sl-login-name">Nome completo</label>
        <div className="sl-login-input-wrap">
          <LoginIcon name="user-round" />
          <input type="text" id="sl-login-name" name="name" autoComplete="name" minLength={2} maxLength={100} required />
        </div>
      </div>}
      <EmailField value={email} onChange={setEmail} />
      <div>
        <PasswordField id="sl-login-password" name="password" label="Senha" isNew={showSetup}
          onChange={showSetup ? setNewPassword : undefined} describedBy={showSetup ? 'sl-setup-password-rules' : undefined} />
        {showSetup ? <PasswordRules id="sl-setup-password-rules" password={newPassword} />
          : <div className="sl-login-forgot"><button className="sl-login-inline-button" type="button"
            disabled={pending} onClick={() => switchForm('forgot')}>Esqueci minha senha</button></div>}
      </div>
      {showSetup && <PasswordField id="sl-login-confirmation" name="confirmation" label="Confirmação da senha" isNew />}
      <Feedback message={error} />
      <SubmitButton label={showSetup ? 'Criar administrador' : 'Entrar'} pending={pending} />
    </form>
    <footer className="sl-login-footer">
      {canSetup && onSetup ? <button className="sl-login-inline-button" type="button" disabled={pending} onClick={() => switchForm(showSetup ? 'login' : 'setup')}>
        {showSetup ? 'Voltar para o login' : 'Criar primeiro administrador'}
      </button> : <p>Precisa de acesso? Fale com o administrador do painel.</p>}
    </footer>
  </LoginLayout>;
}

export function ChangePasswordScreen({ onChangePassword, onLogout }: {
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onLogout: () => Promise<void>;
}) {
  const { pending, error, setError, run } = useAuthAction();
  const [password, setPassword] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const newPassword = String(form.get('newPassword'));
    if (!passwordMeetsRules(newPassword)) {
      setError('Cumpra todos os critérios para criar a senha.');
      return;
    }
    if (newPassword !== form.get('confirmation')) {
      setError('As senhas precisam ser iguais.');
      return;
    }
    void run(() => onChangePassword(String(form.get('currentPassword')), newPassword));
  }

  return <LoginLayout title="Crie sua senha" description="Troque a senha temporária antes de acessar o painel.">
    <form className="sl-login-form" onSubmit={submit}>
      <PasswordField id="sl-current-password" name="currentPassword" label="Senha temporária" />
      <div>
        <PasswordField id="sl-new-password" name="newPassword" label="Nova senha" isNew
          onChange={setPassword} describedBy="sl-first-access-password-rules" />
        <PasswordRules id="sl-first-access-password-rules" password={password} />
      </div>
      <PasswordField id="sl-confirm-password" name="confirmation" label="Confirmação da senha" isNew />
      <Feedback message={error} />
      <SubmitButton label="Salvar nova senha" pending={pending} />
    </form>
    <footer className="sl-login-footer">
      <button className="sl-login-inline-button" type="button" disabled={pending} onClick={() => void run(onLogout)}>Sair</button>
    </footer>
  </LoginLayout>;
}

export function ResetPasswordScreen({ token, onReset, onBack, onRequestNew }: {
  token: string;
  onReset: (token: string, password: string) => Promise<void>;
  onBack: () => void;
  onRequestNew: () => void;
}) {
  const { pending, error, setError, run } = useAuthAction();
  const [password, setPassword] = useState('');
  const [completed, setCompleted] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const next = String(fields.get('newPassword'));
    if (!passwordMeetsRules(next)) {
      setError('Cumpra todos os critérios para criar a senha.');
      return;
    }
    if (next !== fields.get('confirmation')) {
      setError('As senhas precisam ser iguais.');
      return;
    }
    void run(async () => {
      await onReset(token, next);
      setCompleted(true);
    });
  }

  return <LoginLayout title={completed ? 'Senha redefinida' : 'Redefina sua senha'}
    description={completed ? 'Entre no painel com a nova senha.' : 'Escolha uma nova senha para sua conta.'}>
    {completed ? <button type="button" className="sl-login-submit" onClick={onBack}>
      <span>Voltar para o login</span><LoginIcon name="arrow-right" size={19} />
    </button> : token ? <form className="sl-login-form" onSubmit={submit}>
      <div>
        <PasswordField id="sl-reset-password" name="newPassword" label="Nova senha" isNew
          onChange={setPassword} describedBy="sl-reset-password-rules" />
        <PasswordRules id="sl-reset-password-rules" password={password} />
      </div>
      <PasswordField id="sl-reset-confirmation" name="confirmation" label="Confirmação da senha" isNew />
      <Feedback message={error} />
      <SubmitButton label="Redefinir senha" pending={pending} />
    </form> : <Feedback kind="notice" message="Abra o link recebido por e-mail ou solicite outro." />}
    {!completed && <footer className="sl-login-footer sl-login-reset-actions">
      <button className="sl-login-inline-button" type="button" disabled={pending} onClick={onRequestNew}>Solicitar novo link</button>
      <button className="sl-login-inline-button" type="button" disabled={pending} onClick={onBack}>Voltar</button>
    </footer>}
  </LoginLayout>;
}
