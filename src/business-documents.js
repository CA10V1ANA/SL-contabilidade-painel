import { money } from './finance.js';
import { icon } from './icons.js';
import { dateLabel, escapeHtml as escape, showSessionDialog } from './shared.js';
import { notifyAction } from './action-feedback.js';
import { buildCompanyStatement } from './company-statement.js';
import paperStylesUrl from './document-paper.css?url&no-inline';
import './business-documents.css';

function officeIdentity(isPreview) {
  if (import.meta.env.MODE === 'demo' || isPreview) {
    return { name: 'SL Contabilidade & Coworking', cnpj: '' };
  }
  return {
    name: import.meta.env.VITE_SL_DOCUMENT_LEGAL_NAME?.trim() || 'SL Contabilidade & Coworking',
    cnpj: import.meta.env.VITE_SL_DOCUMENT_CNPJ?.trim(),
  };
}

function formatDate(date) {
  return dateLabel(date, { dateStyle: 'long' });
}

function fields(entries) {
  return `<dl class="paper-fields">${entries.filter(([, value]) => value).map(([label, value]) =>
    `<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>`;
}

function signature(label, name) {
  return `<div class="paper-signature"><small>${escape(label)}</small><strong>${escape(name)}</strong></div>`;
}

function openDocument({ title, marker, content, isPreview, signal }) {
  const badges = [isPreview && 'Demonstração · dados fictícios', marker].filter(Boolean);
  const html = `<article class="document-paper" lang="pt-BR">
    <header class="paper-header">
      <p class="paper-brand">SL Contabilidade <span>&amp; Coworking</span></p>
      ${badges.length ? `<p class="paper-marker">${badges.map(escape).join(' · ')}</p>` : ''}
      <h1 id="business-document-heading">${escape(title)}</h1>
    </header>
    ${content}
  </article>`;
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog business-document-dialog';
  dialog.setAttribute('aria-labelledby', 'business-document-heading');
  dialog.innerHTML = `<div class="business-document-page">
      <button type="button" class="icon-button business-document-close" aria-label="Fechar documento" data-close>${icon('x')}</button>
      ${html}
    </div>
    <div class="dialog-actions">
      <button type="button" class="button button-secondary" data-close>Fechar</button>
      <button type="button" class="button button-primary" data-print disabled>Imprimir ou salvar PDF</button>
    </div>`;

  const printButton = dialog.querySelector('[data-print]');
  const frame = document.createElement('iframe');
  frame.className = 'business-document-print';
  frame.title = title;
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.tabIndex = -1;
  frame.addEventListener('load', () => { printButton.disabled = false; }, { once: true });
  frame.srcdoc = `<!doctype html><html lang="pt-BR"><head><meta charset="UTF-8"><title>${escape(title)}</title>
    <link rel="stylesheet" href="${escape(paperStylesUrl)}"></head><body class="receipt-print">${html}</body></html>`;
  printButton.addEventListener('click', () => {
    try {
      if (!frame.contentWindow) throw new Error();
      frame.contentWindow.print();
    } catch {
      notifyAction('Não foi possível abrir a impressão. Feche o documento e tente novamente.', 'error');
    }
  });
  dialog.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => dialog.close()));
  dialog.append(frame);
  showSessionDialog(dialog, signal);
}

export function openServiceAgreement({ client, issuerCpf, isPreview, signal }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog business-document-dialog agreement-pdf-dialog';
  dialog.setAttribute('aria-labelledby', 'agreement-pdf-heading');
  dialog.innerHTML = `<h2 id="agreement-pdf-heading">Contrato de prestação de serviços</h2>
    <p class="agreement-pdf-note">${escape(client.legalName || client.name)} · Modelo da SL</p>
    <p class="agreement-pdf-status" role="status">Preparando o PDF…</p>
    <iframe title="Prévia do contrato de prestação de serviços" hidden></iframe>
    <div class="dialog-actions">
      <button type="button" class="button button-secondary" data-close>Fechar</button>
      <a class="button button-primary" download="contrato-prestacao-de-servicos.pdf" hidden>Baixar PDF</a>
      <button type="button" class="button button-primary" data-retry hidden>Tentar novamente</button>
    </div>`;

  const status = dialog.querySelector('[role="status"]');
  const frame = dialog.querySelector('iframe');
  const download = dialog.querySelector('[download]');
  const retry = dialog.querySelector('[data-retry]');
  let pdfUrl;

  async function generate() {
    retry.hidden = true;
    status.hidden = false;
    try {
      const { createServiceAgreement } = await import('./service-agreement.js');
      if (!dialog.open) return;
      const pdf = await createServiceAgreement(client, issuerCpf, isPreview, signal);
      if (!dialog.open) return;
      pdfUrl = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
      frame.src = pdfUrl;
      frame.hidden = false;
      download.href = pdfUrl;
      download.hidden = false;
      status.hidden = true;
      notifyAction('PDF do contrato disponível para baixar.');
    } catch (error) {
      if (!dialog.open) return;
      status.hidden = true;
      notifyAction(error instanceof Error && (
        error.message.startsWith('A identificação') || error.message === 'Configure os dados da SL usados no contrato.'
      ) ? error.message : 'Não foi possível preparar o PDF do contrato.', 'error');
      retry.hidden = false;
    }
  }

  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  retry.addEventListener('click', generate);
  const shown = showSessionDialog(dialog, signal, () => {
    if (pdfUrl) URL.revokeObjectURL(pdfUrl);
  });
  if (shown) void generate();
}

export function openSettlementReceipt({ title, settlement, serviceName, isPreview, signal }) {
  const office = officeIdentity(isPreview);
  const incoming = title.direction === 'receber';
  const payer = incoming ? title.party : office.name;
  const payee = incoming ? office.name : title.party;
  const competence = /^\d{4}-(0[1-9]|1[0-2])$/.test(title.competence ?? '')
    ? dateLabel(`${title.competence}-01`, { month: 'long', year: 'numeric' }) : '';
  openDocument({
    title: incoming ? 'Recibo de recebimento' : 'Recibo de pagamento',
    marker: incoming ? '' : 'Registro de pagamento da SL',
    isPreview,
    signal,
    content: `
      <p class="paper-amount"><span>Valor ${incoming ? 'recebido' : 'pago'}</span><strong>${escape(money(settlement.amount))}</strong></p>
      <section><h2>Dados da baixa</h2>${fields([
        ['Data efetiva', formatDate(settlement.date)], ['Pagador', payer],
        ['CNPJ do pagador', incoming ? title.partyDocument : office.cnpj], ['Recebedor', payee],
        ['CNPJ do recebedor', incoming ? office.cnpj : title.partyDocument],
        ['Referente a', title.description], ['Tipo de serviço', serviceName], ['Competência', competence],
        ['Lançamento', title.id], ['Identificador da baixa', settlement.id],
      ])}</section>
      <div class="paper-signatures">${signature(incoming ? 'Assinatura da SL' : 'Assinatura do recebedor', payee)}</div>`,
  });
}

function statementStatus(title) {
  if (title.cancellation) return title.cancellation.replacementTitleId ? 'Substituída' : 'Cancelada';
  if (!title.remaining) return 'Recebida';
  if (title.partial) return title.overdue ? 'Parcial · vencida' : 'Parcial';
  return title.overdue ? 'Vencida' : 'Em aberto';
}

function statementEntries(entries, empty) {
  if (!entries.length) return `<p>${escape(empty)}</p>`;
  return `<ul class="paper-statement-entries" role="list">${entries.map(({ description, detail, amount }) =>
    `<li><div><strong>${escape(description)}</strong><small>${escape(detail)}</small></div>
      <strong class="paper-statement-value">${escape(money(amount))}</strong></li>`).join('')}</ul>`;
}

export function openCompanyStatement({ client, finance, start, end, payer, isPreview, signal }) {
  const statement = buildCompanyStatement(finance, client.id, { start, end });
  const date = (value) => dateLabel(value, { dateStyle: 'short' });
  const charges = statement.charges.map(title => ({
    description: title.description,
    detail: `Vencimento ${date(title.dueDate)} · ${statementStatus(title)} · ${title.id}`,
    amount: title.amount,
  }));
  const movements = statement.movements.map(movement => ({
    description: movement.description,
    detail: `${movement.kind === 'reversal' ? 'Estorno' : 'Recebimento'} em ${date(movement.date)} · ${movement.titleId}`,
    amount: movement.kind === 'reversal' ? -movement.amount : movement.amount,
  }));
  openDocument({
    title: 'Extrato da empresa',
    marker: 'Demonstrativo de cobranças da SL',
    isPreview,
    signal,
    content: `
      <section><h2>${escape(client.legalName || client.name)}</h2>${fields([
        ['CNPJ', client.cnpj], ['Período', `${date(start)} a ${date(end)}`],
        ['Saldo em aberto em ' + date(statement.reference), money(statement.outstanding)],
        ['Cobranças no período', money(statement.charged)], ['Recebimentos líquidos no período', money(statement.netReceived)],
      ])}</section>
      <section class="paper-statement-note"><p>As cobranças aparecem pelo vencimento. O total exclui as canceladas e substituídas. Os recebimentos e estornos aparecem pela data efetiva. O saldo em aberto inclui cobranças fora do período.</p>
        ${payer ? `<p>As mensalidades centralizadas em <strong>${escape(payer.name)}</strong> constam no extrato da pagadora.</p>` : ''}
      </section>
      <section><h2>Cobranças por vencimento</h2>${statementEntries(charges, 'Nenhuma cobrança com vencimento neste período.')}</section>
      <section><h2>Recebimentos e estornos</h2>${statementEntries(movements, 'Nenhum recebimento ou estorno neste período.')}</section>`,
  });
}
