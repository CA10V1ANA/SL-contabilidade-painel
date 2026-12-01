import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import templateUrl from '../assets/contrato-modelo-sl.pdf?url&no-inline';

const pageMargin = 85.2;
const partyWidth = 426.2;
const blank = '________________';

function cpf(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') || blank;
}

function drawParty(page, font, text, y, label) {
  const words = text.toLocaleUpperCase('pt-BR').trim().split(/\s+/);
  for (const size of [10.56, 10, 9.5, 9]) {
    const lines = [];
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (line && font.widthOfTextAtSize(next, size) > partyWidth) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);
    const maxLines = size < 10 ? 5 : 4;
    if (lines.length > maxLines || lines.some((entry) => font.widthOfTextAtSize(entry, size) > partyWidth)) continue;
    page.drawText(lines.join('\n'), { x: pageMargin, y, font, size, lineHeight: lines.length === 5 ? 10.4 : 12.12 });
    return;
  }
  throw new Error(`A identificação da ${label} ficou longa para o espaço do contrato. Revise os dados informados.`);
}

export async function createServiceAgreement(client, issuerCpf, isPreview) {
  const response = await fetch(templateUrl);
  if (!response.ok) throw new Error('Não foi possível carregar o modelo da SL.');
  const pdf = await PDFDocument.load(await response.arrayBuffer(), { updateMetadata: false });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const [firstPage] = pdf.getPages();
  const fictional = import.meta.env.MODE === 'demo' || isPreview;
  const office = fictional
    ? `CONTRATADA: SL CONTABILIDADE, CNPJ 00.000.000/0000-00, ESTABELECIDA NO ENDEREÇO DE EXEMPLO. REPRESENTADA NESTE ATO POR REPRESENTANTE FICTÍCIO, PORTADOR DO CPF: 000.000.000-00.`
    : `CONTRATADA: F S LIMA CNPJ 21.647.223/0001-15, ESTABELECIDA NA AV. JUVENAL DE CASTRO 316, CENTRO NA CIDADE DE - HORIZONTE CEARA. REPRESENTADA NESTE ATO PELO SR. FRANCISCO SANDRO LIMA, PORTADOR DO CPF: ${cpf(issuerCpf)}.`;
  const customer = `CONTRATANTE: ${client.legalName || client.name}, CNPJ ${client.cnpj || blank}. ESTABELECIDA EM ${client.address || blank}. REPRESENTADA NESTE ATO POR ${client.legalRepresentativeName || blank}, CPF: ${cpf(client.legalRepresentativeCpf)}.`;
  drawParty(firstPage, font, office, 646.2, 'contratada');
  drawParty(firstPage, font, customer, 590.4, 'contratante');
  if (fictional) {
    for (const page of pdf.getPages()) {
      page.drawText('DEMONSTRAÇÃO - DADOS FICTÍCIOS', { x: pageMargin, y: 54, font, size: 9, color: rgb(.35, .39, .47) });
    }
  }
  return pdf.save();
}
