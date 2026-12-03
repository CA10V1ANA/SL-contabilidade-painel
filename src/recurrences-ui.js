import { money, shortDate } from './finance.js';
import { escapeHtml as e } from './shared.js';
import { recurrenceMonths } from './recurrence-preview';

const category = 'Honorários contábeis';
const batchLimit = 50;
const screenState = new WeakMap();
const monthLabel = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const labels = {
  ready: 'Pronta para gerar', issued: 'Já emitida', manual: 'Já lançada manualmente',
  paused: 'Pausada', notStarted: 'Ainda não iniciada', unavailable: 'Pagadora ou conta indisponível',
};

function labelMonth(month) {
  return monthLabel.format(new Date(month + '-01T12:00:00Z'));
}

function option(id, name, selected) {
  return '<option value="' + e(id) + '"' + (id === selected ? ' selected' : '') + '>' + e(name) + '</option>';
}

function ids(form) {
  return new FormData(form).getAll('payerIds').map(String);
}

export function mountRecurrences(container, ctx, { scope, canWrite, amountInCents, inputAmount }) {
  const months = recurrenceMonths();
  const savedView = screenState.get(ctx.filters) ?? {};
  screenState.set(ctx.filters, savedView);
  const client = ctx.state.operations.clients.find(item => item.id === scope.clientId);
  const payers = ctx.state.operations.clients.filter(item => item.status === 'active' && !item.billingCompanyId)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const accounts = ctx.state.finance.accounts;
  const api = ctx.recurrences;
  let rules;
  let batch;
  let working = false;
  let editing = null;

  container.innerHTML = `
    <section class="fin-rec-section" aria-labelledby="rec-rules-heading">
      <header class="fin-section-header">
        <div><h2 id="rec-rules-heading">Mensalidades</h2><p>Configure uma cobrança de honorários por empresa pagadora.</p></div>
        ${canWrite ? '<button type="button" class="button button-primary" data-rec-new hidden>Nova mensalidade</button>' : ''}
      </header>
      <div class="fin-rec-body">
        ${client ? '<p class="fin-rec-context"><strong>' + e(client.name) + '</strong> <button type="button" class="fin-text-button" data-rec-all>Ver todas as mensalidades</button></p>' : ''}
        <p class="fin-rec-message" data-rec-feedback role="status" tabindex="-1" hidden></p>
        <p class="fin-rec-message fin-rec-error" data-rec-error role="alert" hidden></p>
        <div data-rec-rules aria-busy="true">Carregando mensalidades…</div>
        ${canWrite ? '<div data-rec-editor></div>' : ''}
      </div>
    </section>
    ${canWrite ? `<section class="fin-rec-section" aria-labelledby="rec-batch-heading">
      <header class="fin-section-header">
        <div><h2 id="rec-batch-heading">Gerar cobranças do mês</h2><p>Revise o valor, o vencimento e a conta antes de confirmar.</p></div>
      </header>
      <div class="fin-rec-body">
        <form class="fin-rec-controls" data-rec-month>
          <label>Mês de referência<select name="competence">${months.map(month => option(month, labelMonth(month), savedView.month ?? months[0])).join('')}</select></label>
          <button type="submit" class="button button-secondary">Revisar lote</button>
        </form>
        <div data-rec-preview tabindex="-1"></div>
      </div>
    </section>` : ''}`;

  const rulesArea = container.querySelector('[data-rec-rules]');
  const feedback = container.querySelector('[data-rec-feedback]');
  const error = container.querySelector('[data-rec-error]');
  const editor = container.querySelector('[data-rec-editor]');
  const monthForm = container.querySelector('[data-rec-month]');
  const preview = container.querySelector('[data-rec-preview]');
  const newButton = container.querySelector('[data-rec-new]');
  const inScope = row => !client || row.payerId === client.id;

  function announce(message, focus = false) {
    feedback.textContent = message;
    feedback.hidden = !message;
    if (focus && message) feedback.focus();
  }

  function fail(problem) {
    error.textContent = problem?.message || 'Não foi possível concluir. Tente novamente.';
    error.hidden = false;
  }

  function busy(form, on) {
    working = on;
    form?.setAttribute('aria-busy', String(on));
    if (form) for (const control of form.elements) control.disabled = on;
    if (newButton) newButton.disabled = on;
  }

  function renderRules(available) {
    rulesArea.removeAttribute('aria-busy');
    const list = available.rules.filter(inScope);
    const missing = !accounts.length ? 'Cadastre uma conta financeira para configurar as mensalidades.'
      : !payers.some(item => !client || item.id === client.id) ? 'Nenhuma empresa pagadora ativa neste recorte.'
      : '';
    const configured = new Set(available.rules.map(rule => rule.payerId));
    if (newButton) newButton.hidden = Boolean(missing) ||
      !payers.some(payer => (!client || payer.id === client.id) && !configured.has(payer.id));
    rulesArea.innerHTML = list.length ? '<ul class="fin-rec-list">' + list.map(rule => {
      const payer = ctx.state.operations.clients.find(item => item.id === rule.payerId);
      const account = accounts.find(item => item.id === rule.accountId);
      const blocked = !payers.some(item => item.id === rule.payerId) || !account;
      return `<li class="fin-rec-rule">
        <div><strong>${e(payer?.name ?? rule.payerId)}</strong><small>${e(rule.description)} · ${e(account?.name ?? 'Conta indisponível')}</small></div>
        <div><strong>${money(rule.amount)}</strong><small>Dia ${e(rule.dueDay)} · Desde ${e(labelMonth(rule.startMonth))}</small></div>
        <div><span class="fin-rec-state">${blocked ? 'Indisponível' : rule.active ? 'Ativa' : 'Pausada'}</span>
        ${canWrite && !blocked ? '<button type="button" class="fin-text-button" data-rec-edit="' + e(rule.payerId) + '">Editar<span class="sr-only"> mensalidade de ' + e(payer?.name ?? rule.payerId) + '</span></button>' : ''}</div>
      </li>`;
    }).join('') + '</ul>' : '<p class="fin-rec-empty">Nenhuma mensalidade configurada.</p>';
    if (missing && canWrite) rulesArea.insertAdjacentHTML('beforeend', '<p class="fin-rec-empty">' + e(missing) + '</p>');
  }

  async function loadRules() {
    try {
      rules = await api.read();
      renderRules(rules);
    } catch (problem) {
      rulesArea.removeAttribute('aria-busy');
      rulesArea.innerHTML = '<button type="button" class="button button-secondary" data-rec-retry>Tentar carregar novamente</button>';
      fail(problem);
    }
  }

  function openEditor(rule) {
    editing = rule?.payerId ?? '';
    const eligible = payers.filter(payer => rule ? payer.id === rule.payerId : !rules.rules.some(item => item.payerId === payer.id));
    const selected = rule?.payerId ?? client?.id ?? (eligible.length === 1 ? eligible[0].id : '');
    editor.innerHTML = `<form class="fin-rec-editor" data-rec-save>
      <h3>${rule ? 'Editar mensalidade' : 'Nova mensalidade'}</h3>
      <div class="fin-form-grid">
        <label>Empresa pagadora
          <select name="payerId" required ${rule ? 'disabled' : ''}>${option('', 'Selecione a empresa', selected)}${eligible.map(payer => option(payer.id, payer.name, selected)).join('')}</select>
          <small>Para grupos, informe o valor total na empresa que paga.</small>
        </label>
        <label>Descrição<input name="description" maxlength="120" required value="${e(rule?.description ?? category)}"></label>
        <label>Valor mensal (R$)<input name="amount" inputmode="decimal" placeholder="0,00" required value="${rule ? e(inputAmount(rule.amount)) : ''}"></label>
        <label>Conta prevista<select name="accountId" required>${option('', 'Selecione a conta', rule?.accountId ?? (accounts.length === 1 ? accounts[0].id : ''))}${accounts.map(account => option(account.id, account.name, rule?.accountId ?? (accounts.length === 1 ? accounts[0].id : ''))).join('')}</select></label>
        <label>Dia de vencimento<input type="number" name="dueDay" min="1" max="31" required value="${e(rule?.dueDay ?? 10)}"><small>Em meses mais curtos, vale o último dia do mês.</small></label>
        <label>Mês de início<input type="month" name="startMonth" required value="${e(rule?.startMonth ?? months[0])}"></label>
        <label>Situação<select name="active">${option('true', 'Ativa', String(rule?.active ?? true))}${option('false', 'Pausada', String(rule?.active ?? true))}</select></label>
      </div>
      <div class="fin-rec-actions"><button type="button" class="button button-secondary" data-rec-cancel>Cancelar</button><button type="submit" class="button button-primary">Salvar mensalidade</button></div>
    </form>`;
    editor.querySelector(rule ? '[name=description]' : '[name=payerId]').focus();
  }

  function closeEditor() {
    const id = editing;
    editing = null;
    editor.replaceChildren();
    const button = [...rulesArea.querySelectorAll('[data-rec-edit]')].find(item => item.dataset.recEdit === id);
    (button ?? newButton)?.focus();
  }

  function updateSelection(form) {
    const selected = new Set(ids(form));
    const total = batch.rows.reduce((sum, row) => sum + (selected.has(row.payerId) ? row.amount : 0), 0);
    const count = selected.size;
    form.querySelector('[data-rec-total]').textContent = count > batchLimit
      ? 'Selecione até ' + batchLimit + ' cobranças por lote.'
      : count + (count === 1 ? ' cobrança · ' : ' cobranças · ') + money(total);
    form.querySelector('[type=submit]').disabled = count === 0 || count > batchLimit;
  }

  function renderBatch(selection) {
    const rows = batch.rows.filter(inScope);
    if (!rows.length) {
      preview.innerHTML = '<p class="fin-rec-empty">Configure uma mensalidade para incluí-la no lote.</p>';
      return;
    }
    let checked = 0;
    preview.innerHTML = `<form data-rec-generate>
      <ul class="fin-rec-list fin-rec-batch" aria-label="Prévia do lote">
        ${rows.map(row => `<li class="fin-rec-row">
          <div class="fin-rec-company">${row.status === 'ready' ? '<input type="checkbox" name="payerIds" aria-label="' + e('Incluir mensalidade de ' + row.payerName) + '" value="' + e(row.payerId) + '"' + ((selection ? selection.has(row.payerId) : ++checked <= batchLimit) ? ' checked' : '') + '>' : ''}
            <div><strong>${e(row.payerName)}</strong><small>${e(row.accountName || 'Conta indisponível')}</small></div></div>
          <div><strong>${money(row.amount)}</strong><small>Vence ${e(shortDate(row.dueDate))}</small></div>
          <div><span class="fin-rec-state">${e(labels[row.status])}</span>
            ${row.titleId ? '<button type="button" class="fin-text-button" data-title="' + e(row.titleId) + '">Abrir cobrança<span class="sr-only"> de ' + e(row.payerName) + '</span></button>' : ''}</div>
        </li>`).join('')}
      </ul>
      <div class="fin-rec-actions fin-rec-confirm"><strong data-rec-total role="status"></strong><button type="submit" class="button button-primary">Confirmar geração</button></div>
    </form>`;
    updateSelection(preview.querySelector('form'));
  }

  async function review(competence, focus = true, selection) {
    batch = null;
    savedView.month = competence;
    savedView.review = false;
    preview.textContent = 'Carregando prévia do lote…';
    preview.setAttribute('aria-busy', 'true');
    try {
      batch = await api.review(competence);
      savedView.review = true;
      renderBatch(selection);
      if (focus) preview.focus();
    } catch (problem) {
      preview.replaceChildren();
      fail(problem);
    } finally {
      preview.removeAttribute('aria-busy');
    }
  }

  container.querySelector('[data-rec-all]')?.addEventListener('click', () => ctx.navigate('financeiro', { view: 'recurrences' }));
  newButton?.addEventListener('click', () => openEditor());
  rulesArea.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || working) return;
    if (button.hasAttribute('data-rec-retry')) {
      error.hidden = true;
      rulesArea.textContent = 'Carregando mensalidades…';
      rulesArea.setAttribute('aria-busy', 'true');
      void loadRules();
      return;
    }
    const rule = rules?.rules.find(item => item.payerId === button.dataset.recEdit);
    if (rule) openEditor(rule);
  });
  editor?.addEventListener('click', event => {
    if (event.target.closest('[data-rec-cancel]')) closeEditor();
  });
  editor?.addEventListener('submit', async event => {
    event.preventDefault();
    if (working) return;
    const form = event.target;
    const values = Object.fromEntries(new FormData(form));
    error.hidden = true;
    try {
      const amount = amountInCents(values.amount);
      busy(form, true);
      rules = await api.save(editing || values.payerId, {
        revision: rules.revision, description: values.description.trim(), amount,
        accountId: values.accountId, dueDay: Number(values.dueDay),
        startMonth: values.startMonth, active: values.active === 'true',
      });
      renderRules(rules);
      closeEditor();
      savedView.review = false;
      batch = null;
      preview.replaceChildren();
      announce('Mensalidade salva. Revise o lote para ver a configuração atual.', true);
    } catch (problem) {
      if (problem?.status === 409) await loadRules();
      fail(problem);
    } finally {
      busy(form, false);
      if (editing) form.elements.payerId.disabled = true;
    }
  });
  monthForm?.addEventListener('change', () => {
    savedView.month = monthForm.elements.competence.value;
    savedView.review = false;
    preview.replaceChildren();
    batch = null;
    announce('');
    error.hidden = true;
  });
  monthForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (working) return;
    error.hidden = true;
    const competence = monthForm.elements.competence.value;
    busy(monthForm, true);
    try {
      await review(competence);
    } finally {
      busy(monthForm, false);
    }
  });
  preview?.addEventListener('change', event => {
    if (batch) updateSelection(event.target.form);
  });
  preview?.addEventListener('submit', async event => {
    event.preventDefault();
    if (working || !batch) return;
    const form = event.target;
    const payerIds = ids(form);
    if (!payerIds.length || payerIds.length > batchLimit) return;
    const { revision, competence } = batch;
    error.hidden = true;
    busy(form, true);
    for (const control of monthForm.elements) control.disabled = true;
    try {
      const snapshot = await api.generate({ revision, competence, payerIds });
      savedView.notice = payerIds.length === 1 ? '1 cobrança gerada.' : payerIds.length + ' cobranças geradas.';
      api.apply(snapshot);
    } catch (problem) {
      if (problem?.status === 409) {
        await Promise.all([loadRules(), review(competence, false, new Set(payerIds))]);
        fail(new Error('O painel mudou em outra sessão. Confira a prévia atualizada antes de confirmar.'));
      } else {
        fail(problem);
      }
    } finally {
      busy(form, false);
      for (const control of monthForm.elements) control.disabled = false;
      if (form.isConnected && batch) updateSelection(form);
    }
  });

  void loadRules();
  if (savedView.notice) {
    announce(savedView.notice, true);
    delete savedView.notice;
  }
  if (preview && savedView.review && months.includes(savedView.month)) void review(savedView.month, false);
}
