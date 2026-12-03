import { notifyAction } from './action-feedback.js';
import { collectionStatuses, recordCollectionEvent } from './collections.js';
import { localDate } from './finance.js';
import { escapeHtml as e, dateLabel } from './shared.js';

const contactDate = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
const displayDate = date => dateLabel(date, { dateStyle: 'short' });
const describeError = (error, fallback) => error instanceof Error && error.message ? error.message : fallback;

export function mountCollection(root, { title, permission, read, commit, actor, reference }) {
  const history = root.querySelector('[data-collection-history]');
  const form = root.querySelector('form');
  function renderHistory() {
    const cutoff = reference < localDate() ? new Date(reference + 'T23:59:59.999-03:00').getTime() : Infinity;
    const entries = (read().collectionEvents ?? []).filter(entry => entry.titleId === title.id &&
      new Date(entry.createdAt).getTime() <= cutoff).reverse();
    history.innerHTML = entries.length ? '<ol class="fin-history fin-collection-history">' + entries.map(entry =>
      `<li><div><strong>${e(collectionStatuses[entry.status])}</strong>
        <small>${e(contactDate.format(new Date(entry.createdAt)))} · ${e(entry.author)}</small>
        ${entry.promiseDate ? '<small>Promessa de pagamento: ' + e(displayDate(entry.promiseDate)) + '</small>' : ''}
        ${entry.nextContactDate ? '<small>Próximo contato: ' + e(displayDate(entry.nextContactDate)) + '</small>' : ''}
        ${entry.note ? '<p>' + e(entry.note) + '</p>' : ''}
      </div></li>`).join('') + '</ol>' : '<p class="fin-muted">Nenhum contato registrado.</p>';
  }
  renderHistory();
  if (!form || !permission) return;
  const editor = root.querySelector('details');
  const promise = form.elements.promiseDate;
  function updatePromise() {
    const visible = form.elements.status.value === 'promised';
    promise.closest('label').hidden = !visible;
    promise.disabled = !visible;
    promise.required = visible;
  }
  form.elements.status.addEventListener('change', updatePromise);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('button');
    if (submit.disabled) return;
    const values = Object.fromEntries(new FormData(form));
    submit.disabled = true;
    try {
      await commit('Contato registrado no histórico da cobrança.', next => recordCollectionEvent(next, title.id, values, actor));
      renderHistory();
      form.reset();
      updatePromise();
      editor.open = false;
      editor.querySelector('summary').focus();
    } catch (error) {
      notifyAction(describeError(error, 'Não foi possível registrar o contato.'), error?.status === 409 ? 'warning' : 'error');
    } finally {
      submit.disabled = false;
    }
  });
}

export function collectionSection(canRecord) {
  const today = localDate();
  return `<section class="fin-collection"><h3>Acompanhamento da cobrança</h3>
    <div data-collection-history></div>
    ${canRecord ? `<details class="fin-collection-editor"><summary>Registrar contato</summary>
      <form class="fin-form-grid">
        <label class="fin-wide">Resultado do contato<select name="status">${Object.entries(collectionStatuses).map(([value, label]) =>
          `<option value="${e(value)}">${e(label)}</option>`).join('')}</select></label>
        <label hidden>Data prometida<input type="date" name="promiseDate" min="${today}" disabled></label>
        <label>Próximo contato<input type="date" name="nextContactDate" min="${today}"></label>
        <label class="fin-wide">Observação<textarea name="note" maxlength="400" rows="2" placeholder="O que foi combinado?"></textarea></label>
        <div class="fin-wide fin-collection-submit"><button type="submit" class="button button-primary">Salvar contato</button></div>
      </form></details>` : ''}
  </section>`;
}

export function mountAttachments(root, titleId, access) {
  const slots = [...root.querySelectorAll('[data-attachment-slot]')];
  if (!slots.length) return;
  const notice = root.querySelector('[data-attachment-retry]');
  const metadata = new Map();

  function render(slot) {
    const id = slot.dataset.attachmentSlot;
    const attachment = metadata.get(id);
    const editable = slot.hasAttribute('data-attachment-editable');
    slot.innerHTML = `
      ${attachment ? `<button type="button" class="fin-text-button" data-attachment-download>Baixar comprovante</button><small>${e(attachment.fileName)}</small>` : ''}
      ${editable ? `<button type="button" class="fin-text-button" data-attachment-pick>${attachment ? 'Substituir' : 'Anexar'} comprovante</button>
      <input type="file" hidden accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg">` : ''}`;
  }

  async function load() {
    notice.hidden = true;
    try {
      for (const attachment of await access.list(titleId)) metadata.set(attachment.movementId, attachment);
      if (root.isConnected) slots.forEach(render);
    } catch (error) {
      if (!root.isConnected) return;
      notice.hidden = false;
      notifyAction(describeError(error, 'Não foi possível carregar os comprovantes.'), 'error');
    }
  }
  notice.addEventListener('click', () => void load());

  root.addEventListener('click', async event => {
    const slot = event.target.closest('[data-attachment-slot]');
    const button = event.target.closest('button');
    if (!slot || !button || button.disabled) return;
    if (button.hasAttribute('data-attachment-pick')) slot.querySelector('input').click();
    if (!button.hasAttribute('data-attachment-download')) return;
    const id = slot.dataset.attachmentSlot;
    button.disabled = true;
    try {
      const url = URL.createObjectURL(await access.download(id));
      const link = document.createElement('a');
      link.href = url;
      link.download = metadata.get(id).fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      notifyAction(describeError(error, 'Não foi possível baixar o comprovante.'), 'error');
    } finally {
      button.disabled = false;
    }
  });
  root.addEventListener('change', async event => {
    const file = event.target.files?.[0];
    const slot = event.target.closest('[data-attachment-slot]');
    if (!slot || !file || slot.hasAttribute('aria-busy')) return;
    const id = slot.dataset.attachmentSlot;
    const button = slot.querySelector('[data-attachment-pick]');
    const input = event.target;
    slot.setAttribute('aria-busy', 'true');
    button.disabled = true;
    try {
      const saved = await access.save(id, file);
      const replaced = metadata.has(id);
      const hadFocus = slot.contains(document.activeElement);
      metadata.set(id, saved);
      render(slot);
      if (hadFocus) slot.querySelector('[data-attachment-download]')?.focus({ preventScroll: true });
      notifyAction(replaced ? 'Comprovante substituído.' : 'Comprovante anexado à baixa.');
    } catch (error) {
      notifyAction(describeError(error, 'Não foi possível anexar o comprovante.'), 'error');
    } finally {
      input.value = '';
      button.disabled = false;
      slot.removeAttribute('aria-busy');
    }
  });
  void load();
}
