const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => entities[character]);
}

export function companyOptionLabel(company) {
  return company.cnpj ? company.name + ' · ' + company.cnpj : company.name;
}

export function dateLabel(date, options) {
  if (!date) return '—';
  return new Intl.DateTimeFormat('pt-BR', options).format(new Date(`${date}T12:00:00`));
}

export function titleCase(text) {
  return text.charAt(0).toLocaleUpperCase('pt-BR') + text.slice(1);
}

export function showSessionDialog(dialog, signal, onRemove) {
  if (!signal || signal.aborted) return false;

  function remove() {
    signal.removeEventListener('abort', remove);
    dialog.removeEventListener('close', remove);
    if (dialog.open) dialog.close();
    dialog.remove();
    onRemove?.();
  }

  signal.addEventListener('abort', remove, { once: true });
  dialog.addEventListener('close', remove, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  return true;
}
