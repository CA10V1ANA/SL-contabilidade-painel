import { api, ApiError } from './api';
import type { DemoState } from './app';

export type Attachment = {
  movementId: string;
  fileName: string;
  mediaType: string;
  size: number;
  uploadedAt: string;
};

export type AttachmentAccess = {
  list: (titleId: string) => Promise<Attachment[]>;
  save: (movementId: string, file: File) => Promise<Attachment>;
  download: (movementId: string) => Promise<Blob>;
};

export const attachmentLimit = 2 * 1024 * 1024;
const path = (id: string) => `/api/demo/movements/${encodeURIComponent(id)}/attachment`;

async function attachmentBytes(file: File) {
  if (file.size === 0 || file.size > attachmentLimit) throw new Error('Escolha um comprovante de até 2 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const signatures = [
    ['application/pdf', [37, 80, 68, 70, 45]],
    ['image/png', [137, 80, 78, 71, 13, 10, 26, 10]],
    ['image/jpeg', [255, 216, 255]],
  ] as const;
  const match = signatures.find(([, prefix]) => prefix.every((byte, index) => bytes[index] === byte));
  if (!match) throw new Error('Escolha um comprovante em PDF, PNG ou JPEG.');
  return { mediaType: match[0], bytes };
}

export function createAttachmentAccess(onExpired?: () => void): AttachmentAccess {
  async function request<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired?.();
      throw error;
    }
  }
  return {
    list: id => request(() => api<Attachment[]>(`/api/demo/titles/${encodeURIComponent(id)}/attachments`)),
    save: async (id, file) => {
      const { mediaType, bytes } = await attachmentBytes(file);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
      return request(() => api<Attachment>(path(id), {
        method: 'PUT', body: { fileName: file.name, mediaType, data: btoa(binary) },
      }));
    },
    download: id => request(async () => {
      const response = await fetch(path(id), { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new ApiError(response.status, 'Não foi possível baixar o comprovante.');
      return response.blob();
    }),
  };
}

export function createDemoAttachments(read: () => DemoState['finance']) {
  type Movement = { id: string; titleId: string; kind: string; originalId?: string | null };
  const movements = () => read().settlements as Movement[];
  const files = new Map<string, { metadata: Attachment; blob: Blob }>();
  const access: AttachmentAccess = {
    async list(titleId) {
      const ids = new Set(movements().filter(entry => entry.titleId === titleId).map(entry => entry.id));
      return [...files.values()].filter(file => ids.has(file.metadata.movementId)).map(file => file.metadata);
    },
    async save(movementId, file) {
      const { mediaType } = await attachmentBytes(file);
      const entries = movements();
      if (!entries.some(entry => entry.id === movementId && entry.kind === 'settlement') ||
          entries.some(entry => entry.kind === 'reversal' && entry.originalId === movementId)) {
        throw new Error('Esta baixa já foi estornada ou não está disponível.');
      }
      const metadata = { movementId, fileName: file.name, mediaType, size: file.size, uploadedAt: new Date().toISOString() };
      files.set(movementId, { metadata, blob: file.slice(0, file.size, mediaType) });
      return metadata;
    },
    async download(id) {
      const file = files.get(id);
      if (!file) throw new Error('Comprovante indisponível.');
      return file.blob;
    },
  };
  return {
    access,
    prune(finance: DemoState['finance']) {
      const ids = new Set((finance.settlements as Movement[]).map(entry => entry.id));
      for (const id of files.keys()) if (!ids.has(id)) files.delete(id);
    },
  };
}
