// Modelo de leitura a partir do texto de um PDF (puro: sem DOM nem pdf.js; testado no Node com itens sintéticos).
//
// O pdf.js entrega, por página, itens de texto (um pedaço de linha com posição, largura e altura da fonte). Daqui
// sai o mesmo ReadingModel do artigo (blocos, frases, palavras), para a voz neural e a do navegador funcionarem
// sem mudança, e um mapa de volta: cada palavra aponta para os pedaços dos itens de onde veio, que é como a página
// do PDF acha o trecho na camada de texto para marcar.
//
// - Linhas: itens na mesma linha de base viram uma linha; espaço entre itens só quando a distância pede e nenhum
//   dos dois já tem espaço na ponta.
// - Cabeçalho e rodapé: linha na faixa de cima ou de baixo da página que se repete (com os números trocados por #)
//   em boa parte das páginas sai, e número de página solto nessas faixas também.
// - Parágrafos: quebra em espaço vertical maior que o da entrelinha, troca de tamanho de fonte, recuo da primeira
//   linha, ou linha anterior curta terminada em pontuação de fim de frase. Na troca de página ou de coluna o
//   parágrafo continua, a não ser que a linha anterior feche a frase antes da margem ou a nova linha tenha recuo.
// - Hífen de fim de linha: "satu-" + "rated" vira "saturated"; fica "well-known" quando o documento já usa a forma
//   com hífen no meio da linha (e não a sem), quando a primeira parte é um prefixo que pede hífen, ou quando a
//   segunda começa com maiúscula ou algarismo. O hífen suave (U+00AD) sempre sai.
import { segmentBlocks, type BlockInput } from './model.ts';
import type { ReadingModel } from './types.ts';

/** Um item de texto da página, em pontos do PDF: (x, y) é o começo da linha de base, com y crescendo para cima. */
export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  /** Largura do item. */
  w: number;
  /** Altura da fonte. */
  h: number;
  /** O pdf.js marcou fim de linha depois deste item. */
  eol?: boolean;
}

export interface PdfPageText {
  width: number;
  height: number;
  /** Na ordem do pdf.js: é a mesma ordem dos spans da camada de texto. */
  items: PdfTextItem[];
}

/** Um pedaço de palavra: os caracteres [start, end) do item `item` da página `page` (0-based). */
export interface PdfSpan {
  page: number;
  item: number;
  start: number;
  end: number;
}

export interface PdfModel {
  model: ReadingModel;
  /** Por palavra, os pedaços dela nos itens (dois quando o hífen de fim de linha foi juntado). */
  wordSpans: PdfSpan[][];
  /** Página (0-based) de cada palavra: a do primeiro pedaço. */
  wordPage: number[];
  /** Primeira palavra de cada página, ou -1 se a página não tem nenhuma. */
  pageFirstWord: number[];
}

/** Faixa de cima e de baixo da página (fração da altura) onde moram cabeçalho, rodapé e número de página. */
export const MARGIN_BAND = 0.12;
/** Linha da faixa que se repete em pelo menos esta fração das páginas (e em 2 ou mais) é cabeçalho ou rodapé. */
export const REPEAT_FRACTION = 0.4;
/** Prefixos que costumam manter o hífen ("self-evident", "well-known") quando a linha quebra nele. */
export const KEEP_HYPHEN_PREFIXES: ReadonlySet<string> = new Set(['self', 'well', 'ill', 'all', 'ex', 'half', 'cross', 'non', 'anti', 'pre', 'post', 'co']);

// Romano só se for número romano válido (até 3999): "did", "civil" e "vivid" não são número de página.
const ROMAN = '(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})';
const PAGE_NUMBER = new RegExp(
  `^(?:(?:page|p\\.|pág\\.?|pag\\.?|página)\\s*)?[-–—]?\\s*(?:\\d{1,4}|${ROMAN})\\s*[-–—]?(?:\\s*(?:of|de|\\/)\\s*\\d{1,4})?$`,
  'i',
);
/** Linha mais alta que isto × o corpo é título ("IV" do capítulo), nunca número de página. */
const TALLER_THAN_BODY = 1.15;
const SENTENCE_END = /[.!?…:]["'”’)\]]*$/;
const LINE_HYPHEN = /(\p{L})([-‐­])$/u;
const INVISIBLE = /[­​-‍﻿]/;

// ---------------------------------------------------------------- linhas

interface Line {
  page: number;
  y: number;
  h: number;
  x0: number;
  x1: number;
  text: string;
  /** Por caractere de `text`: o item de origem, ou -1 (espaço posto aqui). */
  item: number[];
  /** Por caractere: o offset no str do item, ou -1. */
  off: number[];
  closed: boolean;
}

function pageLines(page: number, src: PdfPageText): Line[] {
  const lines: Line[] = [];
  let line: Line | null = null;
  src.items.forEach((it, k) => {
    const str = it.str ?? '';
    if (!str) {
      if (it.eol && line) line.closed = true;
      return;
    }
    const blank = !/\S/.test(str);
    const h = it.h > 0 ? it.h : line?.h ?? 10;
    const size = Math.max(h, line?.h ?? h);
    const same = line !== null && !line.closed && Math.abs(it.y - line.y) <= 0.4 * size && it.x >= line.x1 - 0.6 * size;
    if (!same) {
      if (blank) return; // espaço solto no começo de uma linha não diz nada
      line = { page, y: it.y, h, x0: it.x, x1: it.x, text: '', item: [], off: [], closed: false };
      lines.push(line);
    } else if (!blank && line) {
      const gap = it.x - line.x1;
      if (gap > 0.18 * size && !/\s$/.test(line.text) && !/^\s/.test(str)) push(line, ' ', -1, -1);
    }
    const cur = line as Line;
    for (let i = 0; i < str.length; i++) push(cur, str[i], k, i);
    cur.x1 = Math.max(cur.x1, it.x + Math.max(0, it.w));
    if (!blank) cur.h = Math.max(cur.h, h);
    if (it.eol) cur.closed = true;
  });
  return lines.filter((l) => /\S/.test(l.text));
}

function push(line: Line, ch: string, item: number, off: number): void {
  line.text += ch;
  line.item.push(item);
  line.off.push(off);
}

// ---------------------------------------------------------------- cabeçalho, rodapé e número de página

function bandOf(line: Line, height: number): 'top' | 'bottom' | null {
  if (height <= 0) return null;
  if (line.y >= height * (1 - MARGIN_BAND)) return 'top';
  if (line.y <= height * MARGIN_BAND) return 'bottom';
  return null;
}

function repeatKey(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase().replace(/\d+/g, '#');
}

/** As linhas de cada página sem cabeçalho, rodapé e número de página. */
function dropMargins(pages: Line[][], src: readonly PdfPageText[]): Line[][] {
  const counts = new Map<string, number>();
  pages.forEach((lines, p) => {
    const seen = new Set<string>();
    for (const l of lines) {
      const band = bandOf(l, src[p].height);
      if (band) seen.add(`${band}|${repeatKey(l.text)}`);
    }
    for (const k of seen) counts.set(k, (counts.get(k) ?? 0) + 1);
  });
  const min = Math.max(2, Math.floor(pages.length * REPEAT_FRACTION));
  // O corpo aqui é a altura mais comum por caractere (as medidas do documento vêm depois, já sem as faixas).
  const body = weightedMedianHeight(pages.flat());
  return pages.map((lines, p) => lines.filter((l) => {
    const band = bandOf(l, src[p].height);
    if (!band) return true;
    const tall = body > 0 && l.h > TALLER_THAN_BODY * body;
    if (!tall && PAGE_NUMBER.test(l.text.replace(/\s+/g, ' ').trim())) return false;
    return (counts.get(`${band}|${repeatKey(l.text)}`) ?? 0) < min;
  }));
}

/** A altura do meio contando caracteres (o corpo do texto pesa mais que os títulos e as notas). */
function weightedMedianHeight(lines: readonly Line[]): number {
  const sorted = lines.filter((l) => l.h > 0).sort((a, b) => a.h - b.h);
  const total = sorted.reduce((n, l) => n + l.text.length, 0);
  let seen = 0;
  for (const l of sorted) {
    seen += l.text.length;
    if (seen * 2 >= total) return l.h;
  }
  return 0;
}

// ---------------------------------------------------------------- medidas do documento

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function quantile(xs: number[], q: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

interface Metrics {
  /** Altura da fonte do corpo (mediana pesada pelo tamanho do texto). */
  body: number;
  /** Entrelinha do corpo. */
  leading: number;
  /** Margem direita e esquerda do texto, por página (a do documento quando a página tem poucas linhas). */
  right: number[];
  left: number[];
}

/** Página com menos linhas de corpo que isto usa as margens do documento. */
const MIN_LINES_FOR_PAGE_MARGINS = 6;

function measure(pages: Line[][]): Metrics {
  const all = pages.flat();
  const weighted: number[] = [];
  for (const l of all) {
    const n = Math.min(200, Math.max(1, Math.round(l.text.length / 10)));
    for (let i = 0; i < n; i++) weighted.push(l.h);
  }
  const body = median(weighted) || 10;
  const gaps: number[] = [];
  for (const lines of pages) {
    for (let i = 1; i < lines.length; i++) {
      const a = lines[i - 1];
      const b = lines[i];
      const d = a.y - b.y;
      if (Math.abs(a.h - body) < 0.15 * body && Math.abs(b.h - body) < 0.15 * body && d > 0.5 * body && d < 3 * body) gaps.push(d);
    }
  }
  const leading = median(gaps) || 1.2 * body;
  const isBody = (l: Line): boolean => Math.abs(l.h - body) < 0.15 * body;
  const bodyLines = all.filter(isBody);
  const docRight = quantile(bodyLines.map((l) => l.x1), 0.9);
  const docLeft = quantile(bodyLines.map((l) => l.x0), 0.1);
  const right: number[] = [];
  const left: number[] = [];
  for (const lines of pages) {
    const own = lines.filter(isBody);
    const enough = own.length >= MIN_LINES_FOR_PAGE_MARGINS;
    right.push(enough ? quantile(own.map((l) => l.x1), 0.9) : docRight);
    left.push(enough ? quantile(own.map((l) => l.x0), 0.1) : docLeft);
  }
  return { body, leading, right, left };
}

// ---------------------------------------------------------------- parágrafos

function endsSentence(l: Line): boolean {
  return SENTENCE_END.test(l.text.trimEnd());
}

/** A linha `a` termina antes da margem direita (sobra mais de duas letras e meia de espaço). */
function isShort(a: Line, m: Metrics): boolean {
  return a.x1 < (m.right[a.page] ?? a.x1) - 2.5 * m.body;
}

/** `b` é a primeira linha recuada de um parágrafo: entra mais que `a` e a seguinte volta para a esquerda. */
function isIndented(a: Line, b: Line, next: Line | undefined, m: Metrics): boolean {
  const step = 0.7 * m.body;
  const ref = a.page === b.page && a.y > b.y ? a.x0 : next && next.page === b.page && next.y < b.y ? next.x0 : m.left[b.page] ?? b.x0;
  if (b.x0 - ref <= step) return false;
  // Recuo deslocado (lista, citação): a linha seguinte continua no mesmo recuo.
  return !next || next.page !== b.page || next.y > b.y || b.x0 - next.x0 > step;
}

function startsParagraph(a: Line, b: Line, next: Line | undefined, m: Metrics): boolean {
  if (Math.abs(a.h - b.h) > 0.18 * Math.max(a.h, b.h)) return true;
  const flowBreak = a.page !== b.page || b.y > a.y + 0.5 * m.body; // outra página ou outra coluna
  if (!flowBreak && a.y - b.y > 1.4 * m.leading) return true;
  if (endsSentence(a) && isShort(a, m)) return true;
  return isIndented(a, b, next, m);
}

/** Palavras do documento (minúsculas, sem pontuação nas pontas), para decidir o hífen de fim de linha. */
function vocabulary(lines: readonly Line[]): Set<string> {
  const vocab = new Set<string>();
  for (const l of lines) {
    for (const raw of l.text.toLowerCase().split(/\s+/)) {
      const t = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (t) vocab.add(t);
    }
  }
  return vocab;
}

type HyphenJoin = 'space' | 'drop' | 'keep';

/** Como juntar a linha `a` à seguinte `b`: com espaço, tirando o hífen do fim de `a`, ou mantendo o hífen sem espaço. */
function joinKind(a: Line, b: Line, vocab: ReadonlySet<string>): HyphenJoin {
  const left = a.text.trimEnd();
  const match = LINE_HYPHEN.exec(left);
  if (!match) return 'space';
  const right = b.text.trimStart();
  if (match[2] === '­') return 'drop';
  const first = right[0] ?? '';
  if (/[\p{Lu}\p{N}]/u.test(first)) return 'keep';
  if (!/\p{Ll}/u.test(first)) return 'space';
  const head = (/(\p{L}+)[-‐]$/u.exec(left)?.[1] ?? '').toLowerCase();
  const tail = (/^\p{L}+/u.exec(right)?.[0] ?? '').toLowerCase();
  if (vocab.has(head + tail)) return 'drop';
  if (vocab.has(`${head}-${tail}`)) return 'keep';
  return KEEP_HYPHEN_PREFIXES.has(head) ? 'keep' : 'drop';
}

// ---------------------------------------------------------------- texto do bloco com o mapa de volta

class BlockText {
  text = '';
  page: number[] = [];
  item: number[] = [];
  off: number[] = [];

  add(ch: string, page: number, item: number, off: number): void {
    if (INVISIBLE.test(ch)) return;
    if (/\s/.test(ch)) {
      if (this.text === '' || this.text.endsWith(' ')) return;
      ch = ' ';
      item = -1;
      off = -1;
    }
    this.text += ch;
    this.page.push(page);
    this.item.push(item);
    this.off.push(off);
  }

  space(): void {
    this.add(' ', -1, -1, -1);
  }

  /** Tira o espaço do fim (o texto do bloco não tem espaço nas pontas). */
  trim(): void {
    while (this.text.endsWith(' ')) {
      this.text = this.text.slice(0, -1);
      this.page.pop();
      this.item.pop();
      this.off.pop();
    }
  }
}

/**
 * Copia a linha para o bloco, sem o espaço do começo: a junção com a linha de cima já pôs o espaço (ou, depois de um
 * hífen, não deve haver nenhum: "satu-" + " rated" é "saturated").
 */
function addLine(t: BlockText, line: Line, upTo = line.text.length): void {
  let from = 0;
  while (from < upTo && /\s/.test(line.text[from])) from++;
  for (let i = from; i < upTo; i++) t.add(line.text[i], line.page, line.item[i], line.off[i]);
}

/** Corta o hífen do fim (e o espaço depois dele) da linha: devolve até onde copiar. */
function beforeTrailingHyphen(line: Line): number {
  let end = line.text.length;
  while (end > 0 && /\s/.test(line.text[end - 1])) end--;
  return end - 1;
}

// ---------------------------------------------------------------- montagem

interface Paragraph {
  lines: Line[];
}

export function buildPdfModel(pages: readonly PdfPageText[], lang: string | null = 'en'): PdfModel {
  const perPage = dropMargins(pages.map((p, i) => pageLines(i, p)), pages);
  const m = measure(perPage);
  const lines = perPage.flat();
  const vocab = vocabulary(lines);

  const paragraphs: Paragraph[] = [];
  lines.forEach((b, i) => {
    const a = lines[i - 1];
    if (!a || startsParagraph(a, b, lines[i + 1], m)) paragraphs.push({ lines: [b] });
    else paragraphs[paragraphs.length - 1].lines.push(b);
  });

  const texts: BlockText[] = [];
  const inputs: BlockInput[] = [];
  for (const para of paragraphs) {
    const t = new BlockText();
    para.lines.forEach((line, i) => {
      const next = para.lines[i + 1];
      const kind = next ? joinKind(line, next, vocab) : 'space';
      if (kind === 'drop') addLine(t, line, beforeTrailingHyphen(line));
      else if (kind === 'keep') addLine(t, line, beforeTrailingHyphen(line) + 1);
      else {
        addLine(t, line);
        t.space();
      }
    });
    t.trim();
    if (!t.text) continue;
    const h = Math.max(...para.lines.map((l) => l.h));
    const heading = h > 1.15 * m.body && t.text.length <= 200;
    texts.push(t);
    inputs.push({ kind: heading ? 'heading' : 'paragraph', level: heading ? 2 : 0, text: t.text, src: null, alt: '' });
  }

  const model = segmentBlocks(lang, inputs);
  const wordSpans: PdfSpan[][] = [];
  const wordPage: number[] = [];
  const pageFirstWord = pages.map(() => -1);
  for (const w of model.words) {
    const t = texts[w.block];
    const spans: PdfSpan[] = [];
    for (let c = w.start; c < w.end; c++) {
      const item = t.item[c];
      if (item < 0) continue;
      const page = t.page[c];
      const off = t.off[c];
      const last = spans[spans.length - 1];
      if (last && last.page === page && last.item === item && last.end === off) last.end = off + 1;
      else spans.push({ page, item, start: off, end: off + 1 });
    }
    const page = spans[0]?.page ?? wordPage[wordPage.length - 1] ?? 0;
    if (pageFirstWord[page] === -1) pageFirstWord[page] = wordSpans.length;
    wordSpans.push(spans);
    wordPage.push(page);
  }
  return { model, wordSpans, wordPage, pageFirstWord };
}

// ---------------------------------------------------------------- consultas

/** O PDF não tem texto para ler: nenhuma palavra, ou quase nenhuma para o número de páginas (digitalizado). */
export function lacksText(pdf: Pick<PdfModel, 'model'>, pageCount: number): boolean {
  const n = pdf.model.words.length;
  return n < 5 || n < 2 * pageCount;
}

/** "Página 3 de 24" (página 1-based da palavra), ou "Fim do PDF". */
export function pageLabel(pdf: Pick<PdfModel, 'wordPage'>, pageCount: number, wordIndex: number, ended = false): string {
  const p = pdf.wordPage[wordIndex];
  if (ended || p === undefined) return 'Fim do PDF';
  return `Página ${p + 1} de ${pageCount}`;
}

/** Primeira palavra de cada página que tem palavra, em ordem (marcas da barra de progresso). */
export function pageStarts(pdf: Pick<PdfModel, 'pageFirstWord'>): number[] {
  return pdf.pageFirstWord.filter((w) => w >= 0);
}

/** A palavra no caractere `offset` do item `item` da página `page`; sem palavra nele, a mais perto no item. */
export function wordAtItem(pdf: Pick<PdfModel, 'wordSpans' | 'pageFirstWord' | 'wordPage'>, page: number, item: number, offset: number): number | null {
  let from = pdf.pageFirstWord[page] ?? -1;
  if (from < 0) return null;
  // Uma palavra que começa na página anterior pode ter o pedaço daqui (hífen na virada da página).
  if (from > 0) from--;
  let best: number | null = null;
  let bestDist = Infinity;
  for (let w = from; w < pdf.wordSpans.length; w++) {
    if (pdf.wordPage[w] > page) break;
    for (const s of pdf.wordSpans[w]) {
      if (s.page !== page || s.item !== item) continue;
      if (offset >= s.start && offset < s.end) return w;
      const d = offset < s.start ? s.start - offset : offset - s.end + 1;
      if (d < bestDist) {
        bestDist = d;
        best = w;
      }
    }
  }
  return best;
}
