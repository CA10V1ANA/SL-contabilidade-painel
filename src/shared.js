const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => entities[character]);
}

export function dateLabel(date, options) {
  if (!date) return '—';
  return new Intl.DateTimeFormat('pt-BR', options).format(new Date(`${date}T12:00:00`));
}

export function titleCase(text) {
  return text.charAt(0).toLocaleUpperCase('pt-BR') + text.slice(1);
}
