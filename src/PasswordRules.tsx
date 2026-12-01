import { icon } from './icons.js';
import './password-rules.css';

export const passwordMinLength = 12;
export const passwordMaxLength = 128;

const checks = [
  { label: `De ${passwordMinLength} a ${passwordMaxLength} caracteres`, test: (value: string) => {
    const length = Array.from(value).length;
    return length >= passwordMinLength && length <= passwordMaxLength;
  } },
  { label: 'Uma letra maiúscula', test: (value: string) => /\p{Lu}/u.test(value) },
  { label: 'Uma letra minúscula', test: (value: string) => /\p{Ll}/u.test(value) },
  { label: 'Um número', test: (value: string) => /\p{Nd}/u.test(value) },
  { label: 'Um símbolo, como ! ou @', test: (value: string) => /[\p{P}\p{S}]/u.test(value) },
];

export function passwordMeetsRules(password: string) {
  return !password.includes('\0') && checks.every((check) => check.test(password));
}

export function PasswordRules({ password, id }: { password: string; id: string }) {
  const results = checks.map(({ label, test }) => ({ label, met: test(password) }));
  const count = results.filter(({ met }) => met).length;
  return <div className="password-rules" id={id}>
    <p className="password-rules-title">Sua senha precisa ter</p>
    <ul className="password-rules-list">
      {results.map(({ label, met }) => <li key={label} data-met={met}>
        <span className="password-rule-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon(met ? 'check' : 'circle-dot', 14) }} />
        <span>{label}<span className="sr-only">{met ? ' (atendido)' : ' (pendente)'}</span></span>
      </li>)}
    </ul>
    <span className="sr-only" role="status">{password && `${count} de ${checks.length} critérios atendidos.`}</span>
  </div>;
}
