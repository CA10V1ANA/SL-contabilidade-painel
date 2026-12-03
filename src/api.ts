export const roleLabels = {
  admin: 'Administrador',
  finance: 'Financeiro',
  operations: 'Operacional',
  reader: 'Gestor',
};

export type Role = keyof typeof roleLabels;
type MfaStatus = 'not_required' | 'enrollment_required' | 'verification_required' | 'verified';
export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  mustChangePassword: boolean;
  mfaStatus: MfaStatus;
};
export type ManagedUser = SessionUser & { active: boolean };

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export class WorkspaceConflict extends ApiError {
  constructor(public readonly refreshed: boolean) {
    super(409, refreshed
      ? 'Outra sessão atualizou o painel. Seus dados digitados foram mantidos. Revise antes de salvar.'
      : 'O painel mudou em outra sessão. Não foi possível atualizar os dados agora. Tente novamente em instantes.');
  }
}

export async function api<T>(path: string, options: { method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown } | undefined = undefined): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      cache: 'no-store',
      credentials: 'same-origin',
      method: options?.method ?? 'GET',
      headers: options && { 'X-SL-Request': '1', ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: options?.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError(0, 'Não foi possível conectar ao servidor do painel.');
  }
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    const message = response.status === 409 && path.startsWith('/api/demo')
      ? 'Os dados mudaram em outra sessão. Confira os valores e tente novamente.'
      : typeof result?.detail === 'string' ? result.detail : 'Não foi possível concluir a solicitação.';
    throw new ApiError(response.status, message);
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}
