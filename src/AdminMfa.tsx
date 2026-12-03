import { useState } from 'react';
import type { FormEvent } from 'react';
import type { SessionUser } from './api';
import { Feedback, LoginIcon, LoginLayout, SubmitButton, useAuthAction } from './Login';

export type MfaEnrollment = { secret: string; uri: string };
export type MfaEnrollmentResult = { user: SessionUser; recoveryCodes: string[] };
type LogoutAction = { onLogout: () => Promise<void> };

function MfaCodeField({ recovery = false }: { recovery?: boolean }) {
  return <div className="sl-login-field">
    <label htmlFor="sl-mfa-code">{recovery ? 'Código de recuperação' : 'Código de 6 dígitos'}</label>
    <div className="sl-login-input-wrap">
      <LoginIcon name="shield-check" />
      <input id="sl-mfa-code" name="code" type="text" required
        inputMode={recovery ? 'text' : 'numeric'} autoComplete={recovery ? 'off' : 'one-time-code'}
        autoCapitalize={recovery ? 'characters' : 'off'} spellCheck={false} maxLength={recovery ? 40 : 6}
        placeholder={recovery ? 'XXXXX-XXXXX-XXXXX-XXXXX' : '000000'} />
    </div>
  </div>;
}

function submitCode(
  event: FormEvent<HTMLFormElement>, recovery: boolean,
  setError: (message: string) => void, onCode: (code: string) => void,
) {
  event.preventDefault();
  const form = event.currentTarget;
  const value = String(new FormData(form).get('code') ?? '').trim();
  const code = recovery ? value.replace(/[\s-]/g, '').toUpperCase() : value;
  const expected = recovery ? /^[A-F0-9]{20}$/ : /^[0-9]{6}$/;
  if (!expected.test(code)) {
    setError(recovery ? 'Informe um código de recuperação completo.' : 'Informe os seis dígitos do autenticador.');
    return;
  }
  form.reset();
  onCode(code);
}

export function AdminMfaEnrollment({ onBegin, onConfirm, onLogout }: LogoutAction & {
  onBegin: () => Promise<MfaEnrollment>;
  onConfirm: (code: string) => Promise<void>;
}) {
  const [setup, setSetup] = useState<{ secret: string; image: string } | null>(null);
  const { pending, error, setError, run } = useAuthAction();

  async function begin() {
    const { default: qrcode } = await import('qrcode-generator');
    const enrollment = await onBegin();
    const qr = qrcode(0, 'M');
    qr.addData(enrollment.uri);
    qr.make();
    setSetup({ secret: enrollment.secret, image: qr.createDataURL(4) });
  }

  return <LoginLayout focusHeading
    title={setup ? 'Confirme seu autenticador' : 'Configure a verificação em duas etapas'}
    description={setup ? 'Escaneie o QR code com o seu aplicativo autenticador e digite o código exibido.'
      : 'Use um aplicativo autenticador no celular para proteger seu acesso de administrador.'}>
    {setup ? <form className="sl-login-form" onSubmit={(event) => submitCode(event, false, setError, (code) => void run(() => onConfirm(code)))}>
      <div className="sl-mfa-setup">
        <img className="sl-mfa-qr" src={setup.image} width="184" height="184" alt="QR code para configurar o autenticador" />
        <details className="sl-mfa-manual-key">
          <summary>Digitar a chave no aplicativo</summary>
          <p>Adicione uma conta no modo baseado em tempo e use esta chave.</p>
          <code>{setup.secret}</code>
        </details>
      </div>
      <MfaCodeField />
      <Feedback message={error} />
      <SubmitButton label="Confirmar configuração" pending={pending} />
    </form> : <form className="sl-login-form" onSubmit={(event) => { event.preventDefault(); void run(begin); }}>
      <Feedback message={error} />
      <SubmitButton label="Mostrar código de configuração" pending={pending} />
    </form>}
    <footer className="sl-login-footer">
      <button className="sl-login-inline-button" type="button" disabled={pending} onClick={() => void run(onLogout)}>Sair</button>
    </footer>
  </LoginLayout>;
}

export function AdminMfaVerification({ onVerify, onLogout }: LogoutAction & { onVerify: (code: string) => Promise<void> }) {
  const [recovery, setRecovery] = useState(false);
  const { pending, error, setError, run } = useAuthAction();

  return <LoginLayout focusHeading title={recovery ? 'Use um código de recuperação' : 'Confirme seu acesso'}
    description={recovery ? 'Escolha um código que você guardou ao configurar o autenticador. Cada código pode ser usado uma vez.'
      : 'Digite o código exibido no seu aplicativo autenticador.'}>
    <form className="sl-login-form" onSubmit={(event) => submitCode(event, recovery, setError, (code) => void run(() => onVerify(code)))}>
      <MfaCodeField key={recovery ? 'recovery' : 'totp'} recovery={recovery} />
      <Feedback message={error} />
      <SubmitButton label="Verificar acesso" pending={pending} />
    </form>
    <footer className="sl-login-footer sl-mfa-actions">
      {recovery && <p className="sl-mfa-recovery-help">Se perdeu todos os códigos, fale com a pessoa responsável pelo painel.</p>}
      <button className="sl-login-inline-button" type="button" disabled={pending} onClick={() => {
        setError('');
        setRecovery((value) => !value);
      }}>{recovery ? 'Usar código do aplicativo' : 'Usar um código de recuperação'}</button>
      <button className="sl-login-inline-button" type="button" disabled={pending} onClick={() => void run(onLogout)}>Sair</button>
    </footer>
  </LoginLayout>;
}

export function RecoveryCodesScreen({ codes, onContinue }: { codes: string[]; onContinue: () => void }) {
  return <LoginLayout focusHeading title="Guarde seus códigos de recuperação"
    description="Salve estes códigos em um gerenciador de senhas. Cada código vale uma vez e só aparece nesta etapa.">
    <div className="sl-login-form">
      <ul className="sl-mfa-recovery-codes" aria-label="Códigos de recuperação">
        {codes.map((code) => <li key={code}><code>{code}</code></li>)}
      </ul>
      <button className="sl-login-submit" type="button" onClick={onContinue}>
        <span>Já guardei os códigos</span><LoginIcon name="arrow-right" size={19} />
      </button>
    </div>
  </LoginLayout>;
}

export function MfaAccessUnavailable({ onLogout }: LogoutAction) {
  const { pending, error, run } = useAuthAction();
  return <LoginLayout focusHeading title="Verificação indisponível"
    description="Saia e entre novamente para verificar seu acesso de administrador.">
    <Feedback message={error} />
    <footer className="sl-login-footer">
      <button className="sl-login-inline-button" type="button" disabled={pending} onClick={() => void run(onLogout)}>Sair</button>
    </footer>
  </LoginLayout>;
}
