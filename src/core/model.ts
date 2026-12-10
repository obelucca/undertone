// Modelo de leitura: transforma o HTML limpo do Readability em blocos, frases e palavras, com os
// offsets que a voz e a tela usam. O HTML só é lido (texto e src de imagem); nada dele vai ao DOM.
import type { Article, Block, BlockKind, ReadingModel, Sentence, Word } from './types.ts';

export const MAX_SENTENCE_CHARS = 180;
/** Tamanho mínimo do pedaço quando a frase longa é cortada numa pontuação. */
const MIN_CUT_CHARS = 80;
/** Quantos blocos do começo do conteúdo podem repetir o título (e são descartados). */
const TITLE_DUP_WINDOW = 3;

/** Hífen suave e caracteres de largura zero saem; qualquer espaço (inclui NBSP) vira um só. */
export function normalizeSpace(s: string): string {
  return s.replace(/[\u00AD\u200B-\u200D]/g, '').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------- varredura do HTML

type RawBlock = BlockInput;

const IGNORED = new Set([
  'script', 'style', 'noscript', 'svg', 'button', 'form', 'iframe',
  'template', 'head', 'title', 'meta', 'link', 'select', 'textarea', 'input',
  'canvas', 'video', 'audio', 'object', 'embed', 'math',
]);

/** Elementos que quebram o fluxo de texto. O resto é inline e soma ao texto do bloco em curso. */
const BLOCK_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'figcaption', 'dt', 'dd', 'pre', 'table',
  'img', 'hr', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'ul', 'ol', 'dl',
  'figure', 'picture', 'details', 'summary', 'address', 'fieldset', 'center', 'body', 'html',
]);

/** Contexto herdado (L1): `p` dentro de `li` vira item; dentro de `blockquote`, quote. */
type Inherit = 'item' | 'quote' | 'caption' | null;

interface Flow {
  kind: BlockKind;
  level: number;
  buf: string[];
}

function tagOf(el: Element): string {
  return (el.tagName || '').toLowerCase();
}

function headingLevel(tag: string): number {
  const n = Number(tag.slice(1));
  return n <= 2 ? 2 : n === 3 ? 3 : 4;
}

function resolveHttpUrl(src: string, base: string): string | null {
  const raw = src.trim();
  if (!raw) return null;
  try {
    const u = base ? new URL(raw, base) : new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/** Texto original de um `pre`: sem linhas vazias no começo nem espaço no fim. */
function codeText(el: Element): string {
  return (el.textContent ?? '').replace(/[\u00AD\u200B-\u200D]/g, '').replace(/^\s*\n/, '').replace(/\s+$/, '');
}

/** L17: linhas por `\n`, células por ` · `. */
function tableText(el: Element): string {
  const lines: string[] = [];
  for (const tr of Array.from(el.querySelectorAll('tr'))) {
    const cells = Array.from(tr.childNodes)
      .filter((n) => n.nodeType === 1 && ['td', 'th'].includes(tagOf(n as Element)))
      .map((c) => normalizeSpace(c.textContent ?? ''))
      .filter(Boolean);
    if (cells.length) lines.push(cells.join(' · '));
  }
  if (!lines.length) return normalizeSpace(el.textContent ?? '');
  return lines.join('\n');
}

class Scanner {
  readonly blocks: RawBlock[] = [];
  private readonly base: string;

  constructor(base: string) {
    this.base = base;
  }

  flush(flow: Flow): void {
    const text = normalizeSpace(flow.buf.join(''));
    flow.buf.length = 0;
    if (text) this.blocks.push({ kind: flow.kind, level: flow.level, text, src: null, alt: '' });
  }

  /** Percorre os filhos de `parent`, somando texto inline em `flow`. */
  walk(parent: Node, flow: Flow, inherit: Inherit): void {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === 3) {
        flow.buf.push(node.nodeValue ?? '');
        continue;
      }
      if (node.nodeType !== 1) continue;
      const el = node as Element;
      const tag = tagOf(el);
      if (IGNORED.has(tag)) continue;
      if (tag === 'br') {
        flow.buf.push(' ');
        continue;
      }
      if (!BLOCK_TAGS.has(tag)) {
        // inline (a, em, span, code...): o texto continua no mesmo bloco; se trouxer bloco dentro,
        // a recursão quebra o fluxo do mesmo jeito.
        this.walk(el, flow, inherit);
        continue;
      }
      this.flush(flow);
      this.blockElement(el, tag, flow, inherit);
    }
  }

  private blockElement(el: Element, tag: string, parentFlow: Flow, inherit: Inherit): void {
    if (tag === 'hr') return;
    if (tag === 'img') {
      const src = resolveHttpUrl(el.getAttribute('src') ?? '', this.base);
      if (src) this.blocks.push({ kind: 'image', level: 0, text: '', src, alt: normalizeSpace(el.getAttribute('alt') ?? '') });
      return;
    }
    if (tag === 'pre' || tag === 'table') {
      const text = tag === 'pre' ? codeText(el) : tableText(el);
      if (text.trim()) this.blocks.push({ kind: 'code', level: 0, text, src: null, alt: '' });
      return;
    }
    let kind: BlockKind;
    let level = 0;
    let childInherit = inherit;
    if (/^h[1-6]$/.test(tag)) {
      kind = 'heading';
      level = headingLevel(tag);
    } else if (tag === 'li') {
      kind = 'item';
      childInherit = 'item';
    } else if (tag === 'blockquote') {
      kind = 'quote';
      childInherit = 'quote';
    } else if (tag === 'figcaption') {
      kind = 'caption';
      childInherit = 'caption';
    } else if (tag === 'p' || tag === 'dt' || tag === 'dd') {
      kind = inherit ?? 'paragraph';
    } else {
      // contêiner (div, section, ul...): o texto solto dentro dele segue o contexto de fora.
      kind = inherit ?? parentFlow.kind;
      level = kind === 'heading' ? parentFlow.level : 0;
      if (kind === 'title') kind = 'paragraph';
    }
    const flow: Flow = { kind, level, buf: [] };
    this.walk(el, flow, childInherit);
    this.flush(flow);
  }
}

function scanHtml(html: string, base: string): RawBlock[] {
  // O HTML do Readability é um fragmento (uma div). O Chrome o põe num body sozinho; o linkedom não,
  // e faz do primeiro elemento a raiz. Embrulhar num documento completo deixa os dois iguais.
  const full = /<body[\s>]/i.test(html) ? html : `<!DOCTYPE html><html><head></head><body>${html}</body></html>`;
  const doc = new DOMParser().parseFromString(full, 'text/html');
  const scanner = new Scanner(base);
  const root: Node = doc.body ?? doc.documentElement ?? doc;
  const flow: Flow = { kind: 'paragraph', level: 0, buf: [] };
  scanner.walk(root, flow, null);
  scanner.flush(flow);
  return scanner.blocks;
}

/** Para comparar heading com título: sem caixa e sem pontuação/símbolo nas pontas. */
function titleKey(s: string): string {
  return normalizeSpace(s)
    .toLowerCase()
    .replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, '');
}

// ---------------------------------------------------------------- idioma e segmentação

function pickLang(lang: string | null): string {
  if (!lang) return 'en';
  try {
    const tag = lang.trim().replace(/_/g, '-');
    if (!tag) return 'en';
    const supported = Intl.Segmenter.supportedLocalesOf([tag]);
    return supported.length ? supported[0] : 'en';
  } catch {
    return 'en';
  }
}

const PUNCT_CUT = new Set([',', ';', ':', '—', '–']);

/**
 * Parte [start, end) em pedaços de no máximo MAX_SENTENCE_CHARS: corta no último `, ; : — –`
 * seguido de espaço que deixe o pedaço entre 80 e 180 caracteres; sem isso, no último espaço
 * antes de 180; sem espaço nenhum, a seco em 180.
 */
function splitLong(text: string, start: number, end: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let pos = start;
  while (end - pos > MAX_SENTENCE_CHARS) {
    let cut = -1;
    for (let p = pos + MAX_SENTENCE_CHARS - 1; p >= pos + MIN_CUT_CHARS - 1; p--) {
      if (PUNCT_CUT.has(text[p]) && /\s/.test(text[p + 1] ?? '')) {
        cut = p + 1;
        break;
      }
    }
    if (cut < 0) {
      for (let q = pos + MAX_SENTENCE_CHARS; q > pos; q--) {
        if (/\s/.test(text[q] ?? '')) {
          cut = q;
          break;
        }
      }
    }
    if (cut < 0) cut = pos + MAX_SENTENCE_CHARS;
    let chunkEnd = cut;
    while (chunkEnd > pos && /\s/.test(text[chunkEnd - 1])) chunkEnd--;
    if (chunkEnd > pos) out.push([pos, chunkEnd]);
    pos = cut;
    while (pos < end && /\s/.test(text[pos])) pos++;
  }
  if (end > pos) out.push([pos, end]);
  return out;
}

function firstSpace(s: string): number {
  const m = /\s/.exec(s);
  return m ? m.index : -1;
}

function afterLastSpace(s: string): number {
  const m = /\s(?=\S*$)/.exec(s);
  return m ? m.index + 1 : -1;
}

/**
 * Palavras de um pedaço [cs, ce), com a pontuação colada: no intervalo entre duas palavras, o que
 * vem antes do primeiro espaço vai para a anterior e o que vem depois do último espaço vai para a
 * seguinte; sem espaço, tudo vai para a anterior. Pontuação isolada entre espaços (" — ") fica fora
 * das palavras: dentro delas não pode haver espaço.
 */
function gluedWords(text: string, cs: number, ce: number, segmenter: Intl.Segmenter): Array<[number, number]> {
  const core: Array<[number, number]> = [];
  for (const seg of segmenter.segment(text.slice(cs, ce))) {
    if (seg.isWordLike) core.push([cs + seg.index, cs + seg.index + seg.segment.length]);
  }
  if (!core.length) return core;
  const out = core.map(([a, b]) => [a, b] as [number, number]);
  // antes da primeira palavra
  const prefix = text.slice(cs, core[0][0]);
  const pre = afterLastSpace(prefix);
  out[0][0] = pre < 0 ? cs : cs + pre;
  // entre palavras
  for (let i = 0; i < core.length - 1; i++) {
    const b = core[i][1];
    const a = core[i + 1][0];
    const gap = text.slice(b, a);
    const fs = firstSpace(gap);
    if (fs < 0) {
      out[i][1] = a;
    } else {
      out[i][1] = b + fs;
      out[i + 1][0] = b + afterLastSpace(gap);
    }
  }
  // depois da última
  const last = core.length - 1;
  const suffix = text.slice(core[last][1], ce);
  const fs = firstSpace(suffix);
  out[last][1] = fs < 0 ? ce : core[last][1] + fs;
  return out;
}

// ---------------------------------------------------------------- montagem

const SPOKEN_KINDS = new Set<BlockKind>(['title', 'heading', 'paragraph', 'item', 'quote']);

/** Usa o DOMParser global (nos testes, o do linkedom). */
export function buildModel(article: Article): ReadingModel {
  const raw = scanHtml(article.contentHtml ?? '', article.url ?? '');
  const title = normalizeSpace(article.title ?? '');
  if (title) {
    const key = titleKey(title);
    const dup = raw.slice(0, TITLE_DUP_WINDOW).findIndex((b) => b.kind === 'heading' && titleKey(b.text) === key);
    if (dup >= 0) raw.splice(dup, 1);
    raw.unshift({ kind: 'title', level: 1, text: title, src: null, alt: '' });
  }
  return segmentBlocks(article.lang, raw);
}

/** Um bloco já com o texto pronto (espaços normalizados), antes da segmentação em frases e palavras. */
export interface BlockInput {
  kind: BlockKind;
  level: number;
  text: string;
  src: string | null;
  alt: string;
}

/**
 * Frases e palavras dos blocos, com os offsets que a voz e a tela usam. É a segunda metade do buildModel, e
 * também a do PDF (pdf-model.ts), que monta os blocos a partir das linhas da página e não do HTML.
 */
export function segmentBlocks(langTag: string | null, raw: readonly BlockInput[]): ReadingModel {
  const lang = pickLang(langTag);
  const sentenceSeg = new Intl.Segmenter(lang, { granularity: 'sentence' });
  const wordSeg = new Intl.Segmenter(lang, { granularity: 'word' });

  const blocks: Block[] = [];
  const sentences: Sentence[] = [];
  const words: Word[] = [];

  for (const rb of raw) {
    const b = blocks.length;
    const firstSentence = sentences.length;
    const firstWord = words.length;
    if (SPOKEN_KINDS.has(rb.kind)) {
      const text = rb.text;
      for (const seg of sentenceSeg.segment(text)) {
        let s = seg.index;
        let e = seg.index + seg.segment.length;
        while (s < e && /\s/.test(text[s])) s++;
        while (e > s && /\s/.test(text[e - 1])) e--;
        if (s >= e) continue;
        for (const [cs, ce] of splitLong(text, s, e)) {
          const ws = gluedWords(text, cs, ce, wordSeg);
          if (!ws.length) continue; // frase sem palavra não vira Sentence
          const si = sentences.length;
          const fw = words.length;
          for (const [ws0, we0] of ws) words.push({ block: b, sentence: si, start: ws0, end: we0 });
          sentences.push({ block: b, start: cs, end: ce, firstWord: fw, lastWord: words.length - 1 });
        }
      }
    }
    const wordCount = words.length - firstWord;
    blocks.push({
      kind: rb.kind,
      level: rb.kind === 'title' ? 1 : rb.kind === 'heading' ? rb.level : 0,
      text: rb.text,
      src: rb.kind === 'image' ? rb.src : null,
      alt: rb.alt,
      spoken: wordCount > 0,
      firstSentence,
      sentenceCount: sentences.length - firstSentence,
      firstWord,
      wordCount,
    });
  }
  return { lang, blocks, sentences, words };
}
