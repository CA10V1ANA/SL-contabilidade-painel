import { localDate, money, shortDate } from './finance.js';
import { notifyAction } from './action-feedback.js';
import { companyOptionLabel, dateLabel, escapeHtml as e, titleCase } from './shared.js';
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
  return titleCase(monthLabel.format(new Date(month + '-01T12:00:00Z')));
}

function formatDueDate(isoDate) {
  if (!isoDate) return '—';
  const currentYear = localDate().slice(0, 4);
  if (isoDate.slice(0, 4) === currentYear) return shortDate(isoDate);
  return dateLabel(isoDate, { day: '2-digit', month: 'short', year: 'numeric' }).replaceAll('.', '');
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
  let rulesLoading = false;
  let batch;
  let working = false;
  let editing = null;
  let view = canWrite && (savedView.view ?? scope.recurrenceSection) !== 'config' ? 'batch' : 'config';

  const companyFilter = client ? `<p class="fin-rec-context"><strong>${e(client.name)}</strong>
    <button type="button" class="fin-text-button" data-rec-all>Ver todas as mensalidades</button></p>` : '';

  container.innerHTML = `
    ${canWrite ? `<section class="fin-rec-section" aria-labelledby="rec-batch-heading" data-rec-section="batch" ${view === 'batch' ? '' : 'hidden'}>
      <header class="fin-section-header">
        <div><h2 id="rec-batch-heading" tabindex="-1">Lote do mês</h2><p>Escolha a competência (atual ou próximos 12 meses) para revisar e gerar as mensalidades.</p></div>
        <button type="button" class="fin-text-button" data-rec-view="config" aria-controls="rec-config">Configurar mensalidades</button>
      </header>
      <div class="fin-rec-body">
        ${companyFilter}
        <form class="fin-rec-controls" data-rec-month>
          <label>Competência<select name="competence">${months.map(month => option(month, labelMonth(month), savedView.month ?? months[0])).join('')}</select></label>
          <button type="submit" class="button button-primary">Revisar lote</button>
        </form>
        <div data-rec-preview tabindex="-1"></div>
      </div>
    </section>` : ''}
    <section class="fin-rec-section" id="rec-config" aria-labelledby="rec-rules-heading" data-rec-section="config" ${view === 'config' ? '' : 'hidden'}>
      <header class="fin-section-header">
        <div><h2 id="rec-rules-heading" tabindex="-1">${canWrite ? 'Configurar mensalidades' : 'Mensalidades'}</h2><p>Defina o valor mensal, o dia e se o vencimento ocorre no mesmo mês ou no mês seguinte à competência.</p></div>
        ${canWrite ? '<button type="button" class="fin-text-button" data-rec-view="batch">Voltar ao lote</button>' : ''}
      </header>
      <div class="fin-rec-body">
        ${companyFilter}
        ${canWrite ? '<button type="button" class="button button-primary fin-rec-new" data-rec-new hidden>Nova mensalidade</button>' : ''}
        <div data-rec-rules aria-busy="true">Carregando mensalidades…</div>
        ${canWrite ? '<div data-rec-editor></div>' : ''}
      </div>
    </section>`;

  const sections = {
    batch: container.querySelector('[data-rec-section="batch"]'),
    config: container.querySelector('[data-rec-section="config"]'),
  };
  const rulesArea = container.querySelector('[data-rec-rules]');
  const editor = container.querySelector('[data-rec-editor]');
  const monthForm = container.querySelector('[data-rec-month]');
  const reviewButton = monthForm?.querySelector('[type=submit]');
  const preview = container.querySelector('[data-rec-preview]');
  const newButton = container.querySelector('[data-rec-new]');
  const inScope = row => !client || row.payerId === client.id;

  function fail(problem) {
    notifyAction(problem?.message || 'Não foi possível concluir. Tente novamente.',
      problem?.status === 409 ? 'warning' : 'error');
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
    if (canWrite && !accounts.length && !list.length) {
      rulesArea.innerHTML = '<p class="fin-rec-empty">Cadastre uma conta financeira para começar.</p>' +
        '<button type="button" class="button button-primary" data-setup-account>Cadastrar conta financeira</button>';
      return;
    }
    rulesArea.innerHTML = list.length ? '<ul class="fin-rec-list">' + list.map(rule => {
      const payer = ctx.state.operations.clients.find(item => item.id === rule.payerId);
      const account = accounts.find(item => item.id === rule.accountId);
      const blocked = !payers.some(item => item.id === rule.payerId) || !account;
      const dueTiming = rule.dueMonthOffset === 1 ? ' (mês seguinte)' : '';
      return `<li class="fin-rec-rule">
        <div><strong>${e(payer?.name ?? rule.payerId)}</strong><small>${e(rule.description)} · ${e(account?.name ?? 'Conta indisponível')}</small></div>
        <div><strong>${money(rule.amount)}</strong><small>Dia ${e(rule.dueDay)}${dueTiming} · Desde ${e(labelMonth(rule.startMonth))}</small></div>
        <div><span class="fin-rec-state">${blocked ? 'Indisponível' : rule.active ? 'Ativa' : 'Pausada'}</span>
        ${canWrite && !blocked ? '<button type="button" class="fin-text-button" data-rec-edit="' + e(rule.payerId) + '">Editar<span class="sr-only"> mensalidade de ' + e(payer?.name ?? rule.payerId) + '</span></button>' : ''}</div>
      </li>`;
    }).join('') + '</ul>' : '<p class="fin-rec-empty">Nenhuma mensalidade configurada.</p>';
    if (missing && canWrite) rulesArea.insertAdjacentHTML('beforeend', '<p class="fin-rec-empty">' + e(missing) + '</p>');
  }

  async function loadRules() {
    if (rulesLoading) return;
    rulesLoading = true;
    try {
      rules = await api.read();
      renderRules(rules);
    } catch (problem) {
      rulesArea.removeAttribute('aria-busy');
      rulesArea.innerHTML = '<button type="button" class="button button-secondary" data-rec-retry>Tentar carregar novamente</button>';
      if (container.isConnected && view === 'config') fail(problem);
    } finally {
      rulesLoading = false;
    }
  }

  function openEditor(rule) {
    editing = rule?.payerId ?? '';
    const eligible = payers.filter(payer => rule ? payer.id === rule.payerId :
      (!client || payer.id === client.id) && !rules.rules.some(item => item.payerId === payer.id));
    const selected = rule?.payerId ?? client?.id ?? (eligible.length === 1 ? eligible[0].id : '');
    const dueMonthOffset = String(rule?.dueMonthOffset ?? 0);
    editor.innerHTML = `<form class="fin-rec-editor" data-rec-save>
      <h3>${rule ? 'Editar mensalidade' : 'Nova mensalidade'}</h3>
      <div class="fin-form-grid">
        <label>Empresa pagadora
          <select name="payerId" required ${rule ? 'disabled' : ''}>${option('', 'Selecione a empresa', selected)}${eligible.map(payer => option(payer.id, companyOptionLabel(payer), selected)).join('')}</select>
          <small>Para grupos, informe o valor total na empresa que paga.</small>
        </label>
        <label>Descrição<input name="description" maxlength="120" required value="${e(rule?.description ?? category)}"></label>
        <label>Valor mensal (R$)<input name="amount" inputmode="decimal" placeholder="0,00" required value="${rule ? e(inputAmount(rule.amount)) : ''}"></label>
        <label>Conta prevista<select name="accountId" required>${option('', 'Selecione a conta', rule?.accountId ?? (accounts.length === 1 ? accounts[0].id : ''))}${accounts.map(account => option(account.id, account.name, rule?.accountId ?? (accounts.length === 1 ? accounts[0].id : ''))).join('')}</select></label>
        <label>Dia de vencimento<input type="number" name="dueDay" min="1" max="31" required value="${e(rule?.dueDay ?? 10)}"><small>Em meses mais curtos, vale o último dia do mês.</small></label>
        <label>Vencimento em relação à competência
          <select name="dueMonthOffset">
            ${option('0', 'Mesmo mês da competência', dueMonthOffset)}
            ${option('1', 'Mês seguinte à competência', dueMonthOffset)}
          </select>
          <small>Use "mês seguinte" quando a competência de dezembro vence em janeiro.</small>
        </label>
        <label>Mês de início<input type="month" name="startMonth" required value="${e(rule?.startMonth ?? months[0])}"></label>
        <label>Situação<select name="active">${option('true', 'Ativa', String(rule?.active ?? true))}${option('false', 'Pausada', String(rule?.active ?? true))}</select></label>
      </div>
      <div class="fin-rec-actions"><button type="button" class="button button-secondary" data-rec-cancel>Cancelar</button><button type="submit" class="button button-primary">Salvar mensalidade</button></div>
    </form>`;
    editor.querySelector(rule ? '[name=description]' : '[name=payerId]').focus();
  }

  function closeEditor(id = editing) {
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

  function renderBatch(rows, selection) {
    let checked = 0;
    preview.innerHTML = `<form data-rec-generate>
      <ul class="fin-rec-list fin-rec-batch" aria-label="Prévia do lote">
        ${rows.map(row => `<li class="fin-rec-row">
          <div class="fin-rec-company">${row.status === 'ready' ? '<input type="checkbox" name="payerIds" aria-label="' + e('Incluir mensalidade de ' + row.payerName) + '" value="' + e(row.payerId) + '"' + ((selection ? selection.has(row.payerId) : ++checked <= batchLimit) ? ' checked' : '') + '>' : ''}
            <div><strong>${e(row.payerName)}</strong><small>${e(row.accountName || 'Conta indisponível')}</small></div></div>
          <div><strong>${money(row.amount)}</strong><small>Vence ${e(formatDueDate(row.dueDate))}</small></div>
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
      const rows = batch.rows.filter(inScope);
      const hasPreview = rows.length > 0;
      savedView.review = hasPreview;
      reviewButton.classList.toggle('button-primary', !hasPreview);
      reviewButton.classList.toggle('button-secondary', hasPreview);
      if (!hasPreview) {
        preview.innerHTML = `<div class="fin-rec-empty-box"><p class="fin-rec-empty">${accounts.length
          ? 'Nenhuma mensalidade configurada para este lote.'
          : 'Cadastre uma conta financeira antes de configurar as mensalidades.'}</p>
          ${accounts.length ? '<button type="button" class="button button-secondary" data-rec-view="config">Configurar mensalidades</button>'
            : '<button type="button" class="button button-primary" data-setup-account>Cadastrar conta financeira</button>'}</div>`;
        return true;
      }
      renderBatch(rows, selection);
      if (focus) preview.focus();
      return true;
    } catch (problem) {
      preview.replaceChildren();
      reviewButton.classList.replace('button-secondary', 'button-primary');
      if (container.isConnected && view === 'batch') fail(problem);
      return false;
    } finally {
      preview.removeAttribute('aria-busy');
    }
  }

  container.addEventListener('click', event => {
    const target = event.target.closest('[data-rec-view], [data-rec-all]');
    if (!target || working) return;
    if (target.hasAttribute('data-rec-all')) {
      ctx.navigate('financeiro', { view: 'recurrences', ...(canWrite && view === 'config' ? { recurrenceSection: 'config' } : {}) });
      return;
    }
    view = target.dataset.recView;
    savedView.view = view;
    for (const [name, section] of Object.entries(sections)) section.hidden = name !== view;
    sections[view].querySelector('h2').focus();
    if (view === 'config' && !rules && rulesArea.hasAttribute('aria-busy')) void loadRules();
  });
  newButton?.addEventListener('click', () => openEditor());
  rulesArea.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || working) return;
    if (button.hasAttribute('data-rec-retry')) {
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
  editor?.addEventListener('input', event => {
    if (event.target.name === 'amount') event.target.setCustomValidity('');
  });
  editor?.addEventListener('submit', async event => {
    event.preventDefault();
    if (working) return;
    const form = event.target;
    const values = Object.fromEntries(new FormData(form));
    let amount;
    try {
      amount = amountInCents(values.amount);
    } catch (problem) {
      form.elements.amount.setCustomValidity(problem.message);
      form.elements.amount.reportValidity();
      return;
    }
    const payerId = editing || values.payerId;
    try {
      busy(form, true);
      rules = await api.save(payerId, {
        revision: rules.revision, description: values.description.trim(), amount,
        accountId: values.accountId, dueDay: Number(values.dueDay),
        dueMonthOffset: Number(values.dueMonthOffset || 0),
        startMonth: values.startMonth, active: values.active === 'true',
      });
      renderRules(rules);
      closeEditor(payerId);
      savedView.review = false;
      batch = null;
      preview.replaceChildren();
      reviewButton.classList.replace('button-secondary', 'button-primary');
      notifyAction('Mensalidade salva. Revise o lote para ver a configuração atual.');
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
    reviewButton.classList.replace('button-secondary', 'button-primary');
  });
  monthForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (working) return;
    const competence = monthForm.elements.competence.value;
    busy(monthForm, true);
    try {
      await review(competence);
    } finally {
      busy(monthForm, false);
      if (!savedView.review && container.isConnected) reviewButton.focus();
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
    busy(form, true);
    for (const control of monthForm.elements) control.disabled = true;
    try {
      const snapshot = await api.generate({ revision, competence, payerIds });
      savedView.focusBatch = true;
      api.apply(snapshot);
      notifyAction(payerIds.length === 1 ? '1 cobrança gerada.' : payerIds.length + ' cobranças geradas.');
    } catch (problem) {
      if (problem?.status === 409) {
        const refreshed = await review(competence, false, new Set(payerIds));
        rules = undefined;
        newButton.hidden = true;
        rulesArea.textContent = 'Carregando mensalidades…';
        rulesArea.setAttribute('aria-busy', 'true');
        if (refreshed) notifyAction('O painel mudou em outra sessão. Confira a prévia atualizada antes de confirmar.', 'warning');
      } else {
        fail(problem);
      }
    } finally {
      busy(form, false);
      for (const control of monthForm.elements) control.disabled = false;
      if (form.isConnected && batch) updateSelection(form);
    }
  });

  if (view === 'config') void loadRules();
  if (savedView.focusBatch) {
    delete savedView.focusBatch;
    sections.batch?.querySelector('h2').focus({ preventScroll: true });
  }
  if (preview && savedView.review && months.includes(savedView.month)) void review(savedView.month, false);
}
