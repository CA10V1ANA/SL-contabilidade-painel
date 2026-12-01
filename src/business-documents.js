import { money } from './finance.js';
import { icon } from './icons.js';
import { dateLabel, escapeHtml as escape } from './shared.js';
import paperStyles from './document-paper.css?inline';
import './business-documents.css';

function officeIdentity(isPreview) {
  const { VITE_SL_DOCUMENT_LEGAL_NAME, VITE_SL_DOCUMENT_CNPJ, VITE_SL_DOCUMENT_CRC } = import.meta.env;
  return {
    name: (!isPreview && VITE_SL_DOCUMENT_LEGAL_NAME?.trim()) || 'SL Contabilidade & Coworking',
    cnpj: isPreview ? '' : VITE_SL_DOCUMENT_CNPJ?.trim(),
    crc: isPreview ? '' : VITE_SL_DOCUMENT_CRC?.trim(),
  };
}

function formatDate(date) {
  return dateLabel(date, { dateStyle: 'long' });
}

function fields(entries) {
  return `<dl class="paper-fields">${entries.filter(([, value]) => value).map(([label, value]) =>
    `<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>`;
}

function section(heading, text) {
  return text ? `<section><h2>${escape(heading)}</h2><p>${escape(text)}</p></section>` : '';
}

function signature(label, name) {
  return `<div class="paper-signature"><small>${escape(label)}</small><strong>${escape(name)}</strong></div>`;
}

function openDocument({ title, marker, content, isPreview }) {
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
    <p class="business-document-error" role="alert" hidden></p>
    <div class="dialog-actions">
      <button type="button" class="button button-secondary" data-close>Fechar</button>
      <button type="button" class="button button-primary" data-print disabled>Imprimir ou salvar PDF</button>
    </div>`;

  const printButton = dialog.querySelector('[data-print]');
  const error = dialog.querySelector('.business-document-error');
  const frame = document.createElement('iframe');
  frame.className = 'business-document-print';
  frame.title = title;
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.tabIndex = -1;
  frame.addEventListener('load', () => { printButton.disabled = false; }, { once: true });
  frame.srcdoc = `<!doctype html><html lang="pt-BR"><head><meta charset="UTF-8"><title>${escape(title)}</title><style>${paperStyles}
    @page{size:A4;margin:18mm} @media print{body{margin:0}.document-paper{font-size:10.5pt}}
    </style></head><body>${html}</body></html>`;
  printButton.addEventListener('click', () => {
    error.hidden = true;
    try {
      if (!frame.contentWindow) throw new Error();
      frame.contentWindow.print();
    } catch {
      error.textContent = 'Não foi possível abrir a impressão. Feche o documento e tente novamente.';
      error.hidden = false;
    }
  });
  dialog.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.append(frame);
  document.body.append(dialog);
  dialog.showModal();
}

export function openServiceAgreement({ client, terms, issuedOn, isPreview }) {
  const name = client.legalName || client.name;
  const office = officeIdentity(isPreview);
  openDocument({
    title: 'Contrato de prestação de serviços',
    marker: 'Minuta para revisão',
    isPreview,
    content: `
      <section><h2>Contratante</h2>${fields([
        ['Nome ou razão social', name], ['CNPJ', client.cnpj], ['Endereço', client.address],
        ['Contato', client.contactName], ['E-mail', client.email],
      ])}</section>
      <section><h2>Contratada</h2>${fields([
        ['Nome ou razão social', office.name], ['CNPJ', office.cnpj], ['Registro no CRC', office.crc],
      ])}</section>
      ${section('Serviços contratados', terms.scope)}
      ${section('Honorários e condições de pagamento', terms.fees)}
      ${section('Vigência', terms.duration)}
      ${section('Responsabilidades e demais condições', terms.conditions)}
      <p class="paper-date">Minuta gerada em ${escape(formatDate(issuedOn))}</p>
      <div class="paper-signatures">${signature('Contratante', name)}${signature('Contratada', office.name)}</div>`,
  });
}

export function openSettlementReceipt({ title, settlement, serviceName, isPreview }) {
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
