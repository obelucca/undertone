// A tela do leitor: monta cabeçalho, texto (opção B), gaveta (opção A) e rodapé (opção B), e liga
// texto, voz e som. Os dois modos (aba e sobre a página) usam a mesma montagem.
// Nada do artigo entra por innerHTML: o texto vem do render (textContent) e dos rótulos via dom.ts.
import { Ambience } from './ambience.ts';
import { el, icon, setIcon } from './dom.ts';
import type { IconName } from './icons.ts';
import { buildModel } from './model.ts';
import { Narrator, loadVoices, sortVoices } from './narrator.ts';
import { renderArticle } from './render.ts';
import {
  LINE_HEIGHT_RANGE, RATES, SIZE_RANGE, WIDTH_RANGE, flushPending, loadPosition, loadSettings, nearestRate,
  savePosition, saveSettings,
} from './settings.ts';
import { SOUNDS } from './sounds.ts';
import { READER_CSS } from './styles.ts';
import { FONTS, FONT_IDS, THEMES, THEME_IDS, THEME_VARS } from './themes.ts';
import type { Article, LayerSetting, MessageResult, ReadingModel, Settings, SoundId } from './types.ts';

export type ReaderMode = 'overlay' | 'tab';

export interface ReaderOptions {
  mode: ReaderMode;
  /** × ou Esc no overlay. O app já se destruiu antes de chamar. */
  onClose?: () => void;
  /**
   * Presente => botão "Abrir no Undertone" no cabeçalho. O app grava a posição pendente ANTES de
   * chamar (para a aba nova abrir na palavra certa). Erro devolvido vira aviso na tela.
   */
  onOpenExternal?: () => Promise<MessageResult>;
}

export interface ReaderHandle {
  /** Para voz e som, tira listeners, grava a posição e limpa o DOM. */
  destroy(): void;
}

export { nearestRate };

// ---------------------------------------------------------------- funções puras (testadas no Node)

export const WORDS_PER_MINUTE = 150;
export const NOTICE_MS = 4000;
export const USER_SCROLL_PAUSE_MS = 4000;
export const NO_VOICE_NOTICE = 'Não encontrei voz em inglês neste navegador.';
export const OPEN_EXTERNAL_FAILED = 'Não consegui abrir no Undertone.';

interface ParagraphIndex {
  /** Por bloco: posição 1-based entre os contados (L7), ou 0 se o bloco não conta. */
  ordinal: number[];
  total: number;
  /** firstWord de cada bloco contado, em ordem. */
  starts: number[];
}

const paragraphCache = new WeakMap<ReadingModel, ParagraphIndex>();

/** Blocos contados em "Parágrafo X de N" e nas marcas da barra: falados, sem o título (L7). */
function paragraphIndex(model: ReadingModel): ParagraphIndex {
  let idx = paragraphCache.get(model);
  if (idx) return idx;
  const ordinal: number[] = [];
  const starts: number[] = [];
  let n = 0;
  for (const b of model.blocks) {
    const counts = b.spoken && b.kind !== 'title' && b.wordCount > 0;
    if (counts) {
      n++;
      starts.push(b.firstWord);
    }
    ordinal.push(counts ? n : 0);
  }
  idx = { ordinal, total: n, starts };
  paragraphCache.set(model, idx);
  return idx;
}

/** Índice da primeira palavra de cada parágrafo contado (marcas da barra, PageUp/PageDown). */
export function paragraphStarts(model: ReadingModel): readonly number[] {
  return paragraphIndex(model).starts;
}

/** "Título", "Parágrafo X de N" ou "Fim do artigo". */
export function progressLabel(model: ReadingModel, wordIndex: number, ended = false): string {
  const w = model.words[wordIndex];
  if (ended || !w) return 'Fim do artigo';
  if (model.blocks[w.block]?.kind === 'title') return 'Título';
  const idx = paragraphIndex(model);
  // Palavra num bloco que não conta (não deveria acontecer): vale o último contado antes dela.
  let x = idx.ordinal[w.block] ?? 0;
  for (let b = w.block; x === 0 && b >= 0; b--) x = idx.ordinal[b] ?? 0;
  return `Parágrafo ${Math.max(1, x)} de ${idx.total}`;
}

/** Minutos que faltam da palavra atual até o fim: ceil(palavras restantes / (150 × velocidade)). */
export function minutesLeft(model: ReadingModel, wordIndex: number, rate: number): number {
  const remaining = Math.max(0, model.words.length - Math.max(0, wordIndex));
  const r = rate > 0 && Number.isFinite(rate) ? rate : 1;
  return Math.ceil(remaining / (WORDS_PER_MINUTE * r));
}

/** "N min" da linha de meta (L8): a 1×, no mínimo 1. */
export function metaMinutes(wordCount: number): number {
  return Math.max(1, Math.ceil(wordCount / WORDS_PER_MINUTE));
}

/** Texto da esquerda do rodapé. */
export function statusText(model: ReadingModel, wordIndex: number, rate: number, ended = false): string {
  const label = progressLabel(model, wordIndex, ended);
  if (label === 'Fim do artigo') return label;
  const m = minutesLeft(model, wordIndex, rate);
  return `${label} · ${m} min ${m === 1 ? 'restante' : 'restantes'}`;
}

/** "Chuva + Ruído marrom" (na ordem de SOUNDS) ou "Sem som de fundo". */
export function soundSummary(layers: Partial<Record<SoundId, LayerSetting>>): string {
  const on = SOUNDS.filter((s) => layers[s.id]?.on).map((s) => s.name);
  return on.length ? on.join(' + ') : 'Sem som de fundo';
}

/** "0,7×", "1×", "1,2×". */
export function formatRate(rate: number): string {
  return `${String(rate).replace('.', ',')}×`;
}

/**
 * Posição (0..1) da palavra i na barra. É a escala única do preenchimento, das marcas de parágrafo e
 * do clique: a palavra 0 fica em 0 e a última em 1. Com uma palavra só (ou nenhuma), tudo fica em 0.
 */
export function wordFraction(i: number, total: number): number {
  if (total <= 1) return 0;
  return Math.min(1, Math.max(0, i / (total - 1)));
}

/** Palavra do ponto f (0..1) da barra: o inverso de wordFraction, arredondado para a mais próxima. */
export function fractionToWord(f: number, total: number): number {
  if (total <= 1) return 0;
  return Math.round(Math.min(1, Math.max(0, f)) * (total - 1));
}

/**
 * Prisão de foco do overlay: índice do próximo focável depois de Tab (ou Shift+Tab, `back`) a partir do
 * índice `index` (-1 se o foco não está em nenhum da lista). Circula nas pontas; -1 se não há focável.
 */
export function trapIndex(count: number, index: number, back: boolean): number {
  if (count <= 0) return -1;
  if (back) return index <= 0 || index >= count ? count - 1 : index - 1;
  return index < 0 || index >= count - 1 ? 0 : index + 1;
}

export type KeyAction = 'toggle' | 'backWord' | 'forwardWord' | 'backSentence' | 'forwardSentence' | 'escape';

export interface KeyInput {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

/** O elemento que tem o foco quando a tecla chega (o alvo real, já fora do shadow root). */
export interface KeyTarget {
  tag: string;
  type?: string | null;
  role?: string | null;
  editable?: boolean;
}

/**
 * Tecla → ação, ou null para deixar a tecla em paz.
 * - Com Ctrl/Alt/Meta: nada (atalhos do navegador e do sistema).
 * - Esc: sempre (fecha a gaveta, depois o overlay).
 * - input de texto, select, textarea, contenteditable: nada além do Esc.
 * - Espaço em button, [role=switch], [role=slider] ou range: nativo (L9).
 * - Setas num range: nativas.
 */
export function keyAction(k: KeyInput, target: KeyTarget | null): KeyAction | null {
  if (k.ctrlKey || k.altKey || k.metaKey) return null;
  if (k.key === 'Escape' || k.key === 'Esc') return 'escape';
  const tag = (target?.tag ?? '').toLowerCase();
  const type = (target?.type ?? '').toLowerCase();
  const role = (target?.role ?? '').toLowerCase();
  const isRange = tag === 'input' && type === 'range';
  const isTextual = tag === 'textarea' || tag === 'select' || (tag === 'input' && !isRange) || target?.editable === true;
  if (isTextual) return null;
  if (k.key === ' ' || k.key === 'Spacebar') {
    if (tag === 'button' || role === 'switch' || role === 'slider' || isRange) return null;
    return 'toggle';
  }
  if (k.key === 'ArrowLeft' || k.key === 'ArrowRight') {
    if (isRange) return null;
    const back = k.key === 'ArrowLeft';
    if (k.shiftKey) return back ? 'backSentence' : 'forwardSentence';
    return back ? 'backWord' : 'forwardWord';
  }
  return null;
}

export interface Highlighter {
  /** Bloco marcado agora (-1 antes do primeiro show). */
  readonly block: number;
  /**
   * Marca bloco, frase e palavra i (classes .on) e o karaokê (.read nas palavras já lidas e nas frases
   * já terminadas do bloco atual). Devolve true se o bloco mudou.
   */
  show(i: number): boolean;
}

/**
 * Destaque e karaokê sobre os elementos do render. Incremental: cada chamada só mexe nas palavras (e
 * frases) entre a marca anterior e a nova. Ao trocar de bloco, limpa as lidas do bloco velho e o novo
 * começa todo "a vir"; num salto para trás, desmarca só o trecho daquele bloco. Nunca varre o artigo.
 * A frase terminada também ganha .read: é o que pinta a pontuação solta dela (um " — " fora de .ut-w).
 */
export function createHighlighter(
  model: ReadingModel,
  blockEls: readonly (HTMLElement | undefined)[],
  sentenceEls: readonly (HTMLElement | undefined)[],
  wordEls: readonly (HTMLElement | undefined)[],
): Highlighter {
  let curBlock = -1;
  let curSentence = -1;
  let curWordEl: HTMLElement | null = null;
  let karaokeBlock = -1;
  let readUpTo = 0;
  let sentencesReadUpTo = 0; // frases [firstSentence do bloco, sentencesReadUpTo) estão com .read

  function karaoke(i: number, block: number, sentence: number): void {
    if (block !== karaokeBlock) {
      if (karaokeBlock >= 0) {
        const old = model.blocks[karaokeBlock];
        for (let k = old.firstWord; k < readUpTo; k++) wordEls[k]?.classList.remove('read');
        for (let s = old.firstSentence; s < sentencesReadUpTo; s++) sentenceEls[s]?.classList.remove('read');
      }
      karaokeBlock = block;
      readUpTo = model.blocks[block].firstWord;
      sentencesReadUpTo = model.blocks[block].firstSentence;
    }
    if (i > readUpTo) for (let k = readUpTo; k < i; k++) wordEls[k]?.classList.add('read');
    else for (let k = i; k < readUpTo; k++) wordEls[k]?.classList.remove('read');
    readUpTo = i;
    // Terminadas: as frases do bloco antes da frase da palavra atual.
    if (sentence > sentencesReadUpTo) for (let s = sentencesReadUpTo; s < sentence; s++) sentenceEls[s]?.classList.add('read');
    else for (let s = sentence; s < sentencesReadUpTo; s++) sentenceEls[s]?.classList.remove('read');
    sentencesReadUpTo = sentence;
  }

  return {
    get block() {
      return curBlock;
    },
    show(i) {
      const w = model.words[i];
      if (!w) return false;
      const blockChanged = w.block !== curBlock;
      if (blockChanged) {
        if (curBlock >= 0) blockEls[curBlock]?.classList.remove('on');
        blockEls[w.block]?.classList.add('on');
        curBlock = w.block;
      }
      if (w.sentence !== curSentence) {
        if (curSentence >= 0) sentenceEls[curSentence]?.classList.remove('on');
        sentenceEls[w.sentence]?.classList.add('on');
        curSentence = w.sentence;
      }
      const wordEl = wordEls[i] ?? null;
      if (wordEl !== curWordEl) {
        curWordEl?.classList.remove('on');
        wordEl?.classList.add('on');
        curWordEl = wordEl;
      }
      karaoke(i, w.block, w.sentence);
      return blockChanged;
    },
  };
}

// ---------------------------------------------------------------- montagem

type DrawerTab = 'look' | 'sound';

/** Põe o CSS do leitor: adoptedStyleSheets no shadow root (ou no document na aba); <style> de reserva. */
function installStyles(host: HTMLElement | ShadowRoot, doc: Document): () => void {
  const isShadow = host.nodeType === 11;
  const owner = (isShadow ? host : doc) as ShadowRoot | Document;
  const Sheet = (globalThis as { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet;
  if (Sheet && Array.isArray(owner.adoptedStyleSheets) && typeof Sheet.prototype.replaceSync === 'function') {
    try {
      const sheet = new Sheet();
      sheet.replaceSync(READER_CSS);
      owner.adoptedStyleSheets = [...owner.adoptedStyleSheets, sheet];
      return () => {
        owner.adoptedStyleSheets = owner.adoptedStyleSheets.filter((s) => s !== sheet);
      };
    } catch {
      // cai no <style>
    }
  }
  const style = el(doc, 'style');
  style.textContent = READER_CSS;
  (isShadow ? host : (doc.head ?? doc.documentElement)).appendChild(style);
  return () => style.remove();
}

export async function mountReader(host: HTMLElement | ShadowRoot, article: Article, options: ReaderOptions): Promise<ReaderHandle> {
  const doc: Document = host.ownerDocument ?? document;
  const win = (doc.defaultView ?? globalThis) as Window & typeof globalThis;
  const isShadow = host.nodeType === 11;
  const overlay = options.mode === 'overlay';

  const [loaded, savedPos] = await Promise.all([loadSettings(), loadPosition(article.url)]);
  const settings: Settings = loaded;
  const model = buildModel(article);
  const total = model.words.length;
  const paragraphs = paragraphIndex(model);

  // ---------------------------------------------------------------- estado
  let current = 0;
  let ended = false;
  let destroyed = false;
  let drawerTab: DrawerTab | null = null;
  let audioStarted = false;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let userScrollUntil = 0;
  let forceNextScroll = false;
  let scrollScheduled = false;
  let scrollBlock = false;
  let scrollSmooth = true;
  const reducedMotion = typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const raf: (cb: () => void) => void =
    typeof win.requestAnimationFrame === 'function' ? (cb) => void win.requestAnimationFrame(cb) : (cb) => void setTimeout(cb, 16);

  // ---------------------------------------------------------------- estrutura
  const uninstallStyles = installStyles(host, doc);

  const root = el(doc, 'div', {
    class: 'ut-root',
    lang: 'pt-BR',
    tabindex: '-1',
    'data-mode': options.mode,
    role: overlay ? 'dialog' : null,
    'aria-modal': overlay ? 'true' : null,
    'aria-label': overlay ? 'Undertone' : null,
  });

  const headerButton = (iconName: IconName, label: string, attrs: Record<string, string> = {}): HTMLButtonElement =>
    el(doc, 'button', { type: 'button', class: 'ut-hbtn', 'aria-label': label, title: label, ...attrs },
      icon(doc, iconName), el(doc, 'span', { class: 'ut-label' }, label));

  const lookBtn = headerButton('aparencia', 'Aparência', { 'aria-controls': 'ut-drawer', 'aria-expanded': 'false' });
  const soundHdrBtn = headerButton('som', 'Som', { 'aria-controls': 'ut-drawer', 'aria-expanded': 'false' });
  const externalBtn = options.onOpenExternal ? headerButton('abrirFora', 'Abrir no Undertone') : null;
  const closeBtn = overlay
    ? el(doc, 'button', { type: 'button', class: 'ut-hbtn ut-icon-only', 'aria-label': 'Fechar (Esc)', title: 'Fechar (Esc)' }, icon(doc, 'fechar'))
    : null;

  const header = el(doc, 'header', { class: 'ut-header' },
    el(doc, 'div', { class: 'ut-brand' }, icon(doc, 'logo'), 'Undertone'),
    el(doc, 'div', { class: 'ut-doc-title', title: article.title }, article.title),
    lookBtn,
    soundHdrBtn,
    externalBtn,
    closeBtn);

  // Texto
  const articleEl = el(doc, 'article', { class: 'ut-text', lang: model.lang });
  const scroller = el(doc, 'main', { class: 'ut-scroll' }, articleEl);
  const rendered = renderArticle(doc, model, articleEl, {
    byline: article.byline,
    siteName: article.siteName,
    minutes: metaMinutes(total),
  });
  const blockEls = rendered.blockEls;
  const wordEls: (HTMLElement | undefined)[] = new Array(total);
  for (const w of rendered.wordEls) {
    const i = Number(w.dataset.w);
    if (Number.isInteger(i) && i >= 0 && i < total) wordEls[i] = w;
  }
  const sentenceEls: (HTMLElement | undefined)[] = new Array(model.sentences.length);
  for (const s of rendered.sentenceEls) {
    const i = Number(s.dataset.s);
    if (Number.isInteger(i) && i >= 0 && i < sentenceEls.length && !sentenceEls[i]) sentenceEls[i] = s;
  }

  const highlight = createHighlighter(model, blockEls, sentenceEls, wordEls);

  // Gaveta: Aparência
  const themeBtns = THEME_IDS.map((id) => {
    const t = THEMES[id];
    const swatch = el(doc, 'span', { class: 'ut-swatch', 'aria-hidden': 'true' }, 'Aa');
    swatch.style.setProperty('background', t.vars['--bg']);
    swatch.style.setProperty('color', t.vars['--text']);
    const b = el(doc, 'button', { type: 'button', class: 'ut-theme', 'aria-label': `Tema ${t.name}`, 'aria-pressed': 'false', 'data-id': id },
      swatch, el(doc, 'span', { class: 'ut-theme-name' }, t.name));
    b.addEventListener('click', () => update({ theme: id }));
    return b;
  });
  const fontBtns = FONT_IDS.map((id) => {
    const b = el(doc, 'button', { type: 'button', class: 'ut-font', 'aria-pressed': 'false', 'data-id': id }, FONTS[id].name);
    b.style.setProperty('font-family', FONTS[id].stack);
    b.addEventListener('click', () => update({ font: id }));
    return b;
  });

  const rangeInput = (
    label: string,
    range: { min: number; max: number; step: number },
    value: number,
    valueText: (v: number) => string,
    onInput: (v: number) => void,
  ): HTMLLabelElement => {
    const input = el(doc, 'input', { type: 'range', min: range.min, max: range.max, step: range.step, value, 'aria-valuetext': valueText(value) });
    input.addEventListener('input', () => {
      const v = Number(input.value);
      if (!Number.isFinite(v)) return;
      input.setAttribute('aria-valuetext', valueText(v));
      onInput(v);
    });
    return el(doc, 'label', { class: 'ut-range' }, label, input);
  };
  const px = (v: number): string => `${v} px`;
  const decimal = (v: number): string => String(Math.round(v * 100) / 100).replace('.', ',');
  const sizeRange = rangeInput('Tamanho do texto', SIZE_RANGE, settings.size, px, (v) => update({ size: v }, true));
  const lhRange = rangeInput('Entrelinha', LINE_HEIGHT_RANGE, settings.lineHeight, decimal, (v) => update({ lineHeight: v }, true));
  const widthRange = rangeInput('Largura da coluna', WIDTH_RANGE, settings.width, px, (v) => update({ width: v }, true));

  const focusSwitch = el(doc, 'button',
    { type: 'button', class: 'ut-switch', role: 'switch', 'aria-checked': 'false', 'aria-labelledby': 'ut-focus-title', 'aria-describedby': 'ut-focus-desc' },
    el(doc, 'span', null,
      el(doc, 'span', { class: 'ut-switch-title', id: 'ut-focus-title' }, 'Modo foco'),
      el(doc, 'span', { class: 'ut-switch-desc', id: 'ut-focus-desc' }, 'Apaga os parágrafos fora da leitura')),
    el(doc, 'span', { class: 'ut-track', 'aria-hidden': 'true' }, el(doc, 'span', { class: 'ut-knob' })));
  focusSwitch.addEventListener('click', () => update({ focus: !settings.focus }, true));

  const lookPanel = el(doc, 'section', { class: 'ut-panel', 'aria-labelledby': 'ut-look-title', hidden: true },
    el(doc, 'h2', { id: 'ut-look-title' }, 'Aparência'),
    el(doc, 'div', { class: 'ut-sec', id: 'ut-sec-theme' }, 'TEMA'),
    el(doc, 'div', { class: 'ut-themes', role: 'group', 'aria-labelledby': 'ut-sec-theme' }, ...themeBtns),
    el(doc, 'div', { class: 'ut-sec', id: 'ut-sec-font' }, 'FONTE'),
    el(doc, 'div', { class: 'ut-fonts', role: 'group', 'aria-labelledby': 'ut-sec-font' }, ...fontBtns),
    el(doc, 'div', { class: 'ut-ranges' }, sizeRange, lhRange, widthRange),
    focusSwitch);

  // Gaveta: Som
  const voiceByURI = new Map<string, SpeechSynthesisVoice>();
  const voiceSelect = el(doc, 'select', { class: 'ut-select', id: 'ut-voice', disabled: true },
    el(doc, 'option', { value: '' }, 'Carregando vozes…'));
  voiceSelect.addEventListener('change', () => {
    const v = voiceByURI.get(voiceSelect.value) ?? null;
    narrator.setVoice(v);
    update({ voiceURI: v ? v.voiceURI : null });
  });
  const voiceHint = el(doc, 'p', { class: 'ut-voice-hint', hidden: true });

  const masterRange = rangeInput('Volume geral', { min: 0, max: 100, step: 1 }, settings.ambientVolume, (v) => `${v}%`, (v) => {
    ambience.setMaster(v);
    update({ ambientVolume: v });
    ensureAudio(); // depois do estado novo: o start() já sobe com ele
  });
  masterRange.classList.add('ut-master');

  const soundRows = SOUNDS.map(({ id, name }) => {
    const toggle = el(doc, 'button', { type: 'button', class: 'ut-sound-toggle', 'aria-pressed': 'false' }, name);
    const vol = el(doc, 'input', {
      type: 'range', min: 0, max: 100, step: 1, value: settings.layers[id].volume,
      'aria-label': `Volume ${name}`, 'aria-valuetext': `${settings.layers[id].volume}%`,
    });
    const row = el(doc, 'div', { class: 'ut-sound', 'data-id': id }, toggle, vol);
    toggle.addEventListener('click', () => {
      // Primeiro o estado novo da camada, depois o start(): ele já sobe com a camada ligada.
      setLayer(id, { on: !settings.layers[id].on, volume: settings.layers[id].volume });
      ensureAudio(); // síncrono: o clique é o gesto que destrava o áudio
    });
    vol.addEventListener('input', () => {
      const v = Number(vol.value);
      if (!Number.isFinite(v)) return;
      vol.setAttribute('aria-valuetext', `${v}%`);
      setLayer(id, { on: settings.layers[id].on, volume: v });
      ensureAudio();
    });
    return { id, row, toggle };
  });

  const soundPanel = el(doc, 'section', { class: 'ut-panel', 'aria-labelledby': 'ut-sound-title', hidden: true },
    el(doc, 'h2', { id: 'ut-sound-title' }, 'Som'),
    el(doc, 'p', { class: 'ut-note' }, 'A voz fica sempre por cima: o ambiente vai no máximo a 30% do volume dela.'),
    el(doc, 'div', { class: 'ut-voice-block' },
      el(doc, 'label', { class: 'ut-sec', for: 'ut-voice' }, 'VOZ'),
      voiceSelect,
      voiceHint),
    el(doc, 'div', { class: 'ut-sec', id: 'ut-sec-amb' }, 'AMBIENTE'),
    el(doc, 'div', { role: 'group', 'aria-labelledby': 'ut-sec-amb' },
      masterRange,
      el(doc, 'div', { class: 'ut-sounds' }, ...soundRows.map((r) => r.row))));

  const drawer = el(doc, 'aside', { class: 'ut-drawer', id: 'ut-drawer', 'aria-label': 'Ajustes', hidden: true }, lookPanel, soundPanel);
  const body = el(doc, 'div', { class: 'ut-body' }, scroller, drawer);

  // Aviso (L10) e rodapé
  const noticeEl = el(doc, 'div', { class: 'ut-notice', role: 'status', 'aria-live': 'polite' });

  const fill = el(doc, 'div', { class: 'ut-progress-fill' });
  const progress = el(doc, 'div', {
    class: 'ut-progress', role: 'slider', tabindex: '0', 'aria-label': 'Progresso da leitura',
    'aria-valuemin': '0', 'aria-valuemax': String(Math.max(0, total - 1)), 'aria-valuenow': '0',
  }, fill);
  if (total > 0) {
    for (const start of paragraphs.starts) {
      const mark = el(doc, 'span', { class: 'ut-mark', 'aria-hidden': 'true' });
      // Mesma escala do preenchimento e do clique (wordFraction / fractionToWord).
      mark.style.setProperty('left', `${(wordFraction(start, total) * 100).toFixed(3)}%`);
      progress.appendChild(mark);
    }
  }

  const statusEl = el(doc, 'div', { class: 'ut-status' });
  const transportButton = (iconName: IconName, label: string, shortcut: string, keys: string, soft: boolean): HTMLButtonElement =>
    el(doc, 'button',
      { type: 'button', class: soft ? 'ut-tbtn ut-soft' : 'ut-tbtn', 'aria-label': label, title: `${label} (${shortcut})`, 'aria-keyshortcuts': keys },
      icon(doc, iconName));
  const backSentenceBtn = transportButton('voltarFrase', 'Voltar a frase', 'Shift + ←', 'Shift+ArrowLeft', false);
  const backWordBtn = transportButton('voltarPalavra', 'Voltar uma palavra', '←', 'ArrowLeft', true);
  const playIcon = icon(doc, 'play');
  const playBtn = el(doc, 'button', { type: 'button', class: 'ut-play', 'aria-label': 'Ouvir (Espaço)', title: 'Ouvir (Espaço)', 'aria-keyshortcuts': 'Space' }, playIcon);
  const forwardWordBtn = transportButton('avancarPalavra', 'Avançar uma palavra', '→', 'ArrowRight', true);
  const forwardSentenceBtn = transportButton('proximaFrase', 'Próxima frase', 'Shift + →', 'Shift+ArrowRight', false);

  const rateBtns = RATES.map((r) => {
    const b = el(doc, 'button', { type: 'button', class: 'ut-rate', 'aria-pressed': 'false', 'aria-label': `Velocidade ${formatRate(r)}` }, formatRate(r));
    b.addEventListener('click', () => {
      narrator.setRate(r);
      update({ rate: r });
    });
    return { r, b };
  });
  const soundText = el(doc, 'span', { class: 'ut-soundbtn-text' });
  const soundBtn = el(doc, 'button', { type: 'button', class: 'ut-soundbtn', 'aria-controls': 'ut-drawer', 'aria-expanded': 'false', title: 'Som de fundo' },
    icon(doc, 'som'), soundText);

  const footer = el(doc, 'footer', { class: 'ut-footer' },
    progress,
    el(doc, 'div', { class: 'ut-controls' },
      statusEl,
      el(doc, 'div', { class: 'ut-transport' }, backSentenceBtn, backWordBtn, playBtn, forwardWordBtn, forwardSentenceBtn),
      el(doc, 'div', { class: 'ut-right' },
        el(doc, 'div', { class: 'ut-rates', role: 'group', 'aria-label': 'Velocidade' }, ...rateBtns.map((x) => x.b)),
        soundBtn)));

  root.append(header, body, noticeEl, footer);

  // ---------------------------------------------------------------- voz e som
  const narrator = new Narrator(model, {
    onWord(i) {
      if (destroyed) return;
      ended = false;
      const blockChanged = showWord(i);
      updateProgress();
      followScroll(blockChanged, true);
      savePosition(article.url, i);
    },
    onPlayState(playing) {
      if (destroyed) return;
      updatePlay(playing);
      ambience.duck(playing);
    },
    onEnd() {
      if (destroyed) return;
      ended = true;
      updateProgress();
      // Terminou: a próxima abertura começa do início.
      savePosition(article.url, 0);
    },
    onNotice(message) {
      if (!destroyed) notice(message);
    },
  });
  narrator.setRate(settings.rate);

  const ambience = new Ambience();
  ambience.setMaster(settings.ambientVolume);
  for (const { id } of SOUNDS) ambience.setLayer(id, { ...settings.layers[id] });

  /** Chamado SÍNCRONO dentro do gesto (play, duplo clique, toque num som). */
  function ensureAudio(): void {
    if (audioStarted || destroyed) return;
    audioStarted = true;
    ambience.start().catch(() => {
      audioStarted = false; // o próximo gesto tenta de novo
    });
  }

  function setLayer(id: SoundId, layer: LayerSetting): void {
    ambience.setLayer(id, layer);
    update({ layers: { ...settings.layers, [id]: layer } });
  }

  // ---------------------------------------------------------------- aparência e preferências

  function update(patch: Partial<Settings>, recenter = false): void {
    if (destroyed) return;
    Object.assign(settings, patch);
    applySettings();
    saveSettings(settings);
    if (recenter) scheduleScroll(true, false);
  }

  function applySettings(): void {
    const theme = THEMES[settings.theme];
    for (const v of THEME_VARS) root.style.setProperty(v, theme.vars[v]);
    root.style.setProperty('color-scheme', theme.scheme);
    root.style.setProperty('--font', FONTS[settings.font].stack);
    root.style.setProperty('--size', `${settings.size}px`);
    root.style.setProperty('--lh', String(settings.lineHeight));
    root.style.setProperty('--width', `${settings.width}px`);
    root.classList.toggle('ut-focus', settings.focus);

    for (const b of themeBtns) b.setAttribute('aria-pressed', String(b.dataset.id === settings.theme));
    for (const b of fontBtns) b.setAttribute('aria-pressed', String(b.dataset.id === settings.font));
    focusSwitch.setAttribute('aria-checked', String(settings.focus));
    for (const { r, b } of rateBtns) b.setAttribute('aria-pressed', String(r === settings.rate));
    for (const { id, row, toggle } of soundRows) {
      const on = settings.layers[id].on;
      row.classList.toggle('on', on);
      toggle.setAttribute('aria-pressed', String(on));
    }
    const summary = soundSummary(settings.layers);
    soundText.textContent = summary;
    soundBtn.setAttribute('aria-label', `Som de fundo: ${summary}`);
    updateProgress();
  }

  function showWord(i: number): boolean {
    if (!model.words[i]) return false;
    current = i;
    return highlight.show(i);
  }

  function updateProgress(): void {
    const text = statusText(model, current, settings.rate, ended);
    statusEl.textContent = text;
    const frac = ended ? 1 : wordFraction(current, total);
    fill.style.setProperty('width', `${(frac * 100).toFixed(3)}%`);
    progress.setAttribute('aria-valuenow', String(ended ? Math.max(0, total - 1) : current));
    progress.setAttribute('aria-valuetext', text);
  }

  function updatePlay(playing: boolean): void {
    const label = playing ? 'Pausar (Espaço)' : 'Ouvir (Espaço)';
    playBtn.setAttribute('aria-label', label);
    playBtn.setAttribute('title', label);
    setIcon(playIcon, playing ? 'pausa' : 'play');
    root.classList.toggle('ut-playing', playing);
  }

  // ---------------------------------------------------------------- rolagem automática

  /** Salto explícito da pessoa: rola sempre, mesmo com a rolagem dela em curso. */
  function explicitJump(): void {
    userScrollUntil = 0;
    forceNextScroll = true;
  }

  function followScroll(blockChanged: boolean, smooth: boolean): void {
    const force = forceNextScroll;
    forceNextScroll = false;
    if (!force && Date.now() < userScrollUntil) return;
    scheduleScroll(blockChanged || force, smooth);
  }

  /** Centraliza depois do layout (o tamanho do bloco muda com a classe .on no modo foco). */
  function scheduleScroll(block: boolean, smooth: boolean): void {
    scrollBlock = scrollBlock || block;
    scrollSmooth = scrollSmooth && smooth;
    if (scrollScheduled) return;
    scrollScheduled = true;
    raf(() => {
      const b = scrollBlock;
      const s = scrollSmooth;
      scrollScheduled = false;
      scrollBlock = false;
      scrollSmooth = true;
      if (!destroyed) doScroll(b, s);
    });
  }

  function doScroll(block: boolean, smooth: boolean): void {
    if (typeof scroller.scrollTo !== 'function' || typeof scroller.getBoundingClientRect !== 'function') return;
    const h = scroller.clientHeight;
    if (!h) return;
    const cr = scroller.getBoundingClientRect();
    const behavior: ScrollBehavior = smooth && !reducedMotion ? 'smooth' : 'auto';
    const center = (r: DOMRect): void => {
      const top = scroller.scrollTop + (r.top - cr.top) - (h - r.height) / 2;
      scroller.scrollTo({ top: Math.max(0, top), behavior });
    };
    const blockEl = highlight.block >= 0 ? blockEls[highlight.block] : undefined;
    if (block && blockEl) {
      const br = blockEl.getBoundingClientRect();
      if (br.height <= 0.6 * h) return center(br);
    }
    const wordEl = wordEls[current];
    if (!wordEl) return;
    const wr = wordEl.getBoundingClientRect();
    if (!block) {
      const top = (wr.top - cr.top) / h;
      const bottom = (wr.bottom - cr.top) / h;
      if (top >= 0.15 && bottom <= 0.85) return;
    }
    center(wr);
  }

  const suspendAutoScroll = (): void => {
    userScrollUntil = Date.now() + USER_SCROLL_PAUSE_MS;
  };
  scroller.addEventListener('wheel', suspendAutoScroll, { passive: true });
  scroller.addEventListener('touchmove', suspendAutoScroll, { passive: true });

  // ---------------------------------------------------------------- ações

  /**
   * A voz vem antes do som: narrator.toggle() primeiro (a fala começa sem esperar o AudioContext) e só
   * então ensureAudio(), ainda síncrono dentro do gesto.
   */
  function togglePlay(): void {
    if (!narrator.playing) explicitJump();
    narrator.toggle();
    ensureAudio();
  }

  function jump(fn: () => void): void {
    explicitJump();
    fn();
  }

  function setDrawer(tab: DrawerTab | null): void {
    const active = activeElement();
    const hadFocusInside = !!active && drawer.contains(active);
    const opener = drawerTab === 'sound' ? soundHdrBtn : lookBtn;
    drawerTab = tab;
    drawer.hidden = tab === null;
    lookPanel.hidden = tab !== 'look';
    soundPanel.hidden = tab !== 'sound';
    lookBtn.setAttribute('aria-expanded', String(tab === 'look'));
    soundHdrBtn.setAttribute('aria-expanded', String(tab === 'sound'));
    soundBtn.setAttribute('aria-expanded', String(tab === 'sound'));
    if (tab === null && hadFocusInside) opener.focus();
    scheduleScroll(true, false); // a coluna muda de largura quando a gaveta entra ou sai
  }
  const toggleTab = (tab: DrawerTab): void => setDrawer(drawerTab === tab ? null : tab);

  function notice(message: string): void {
    if (destroyed) return;
    noticeEl.textContent = message;
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      noticeEl.textContent = '';
    }, NOTICE_MS);
  }

  function close(): void {
    handle.destroy();
    options.onClose?.();
  }

  /**
   * "Abrir no Undertone". No sucesso, a casca chama handle.destroy() ANTES de devolver o resultado;
   * daqui em diante, com `destroyed`, nada mais mexe no DOM, em aviso ou em timer.
   */
  async function openExternal(): Promise<void> {
    if (!options.onOpenExternal || !externalBtn || externalBtn.disabled || destroyed) return;
    externalBtn.disabled = true;
    // A aba nova abre na palavra certa: a posição pendente é gravada ANTES de chamar.
    savePosition(article.url, ended ? 0 : current);
    await flushPending();
    if (destroyed) return;
    let result: MessageResult;
    try {
      result = await options.onOpenExternal();
    } catch {
      result = { ok: false, error: OPEN_EXTERNAL_FAILED };
    }
    if (destroyed) return;
    externalBtn.disabled = false;
    if (!result.ok) notice(result.error || OPEN_EXTERNAL_FAILED);
  }

  function activeElement(): Element | null {
    return isShadow ? (host as ShadowRoot).activeElement : doc.activeElement;
  }

  /** Alvo real da tecla. Shadow root fechado esconde o caminho de quem escuta na window: usa o foco dele. */
  function keyTarget(e: KeyboardEvent): Element | null {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    let t = (path[0] ?? e.target) as Node | null;
    if (isShadow && t === (host as ShadowRoot).host) t = activeElement() ?? root;
    return t && t.nodeType === 1 ? (t as Element) : null;
  }

  /** Ação da tecla, olhando o alvo real (L9: Espaço em botão, setas num range, campos de texto). */
  function actionFor(e: KeyboardEvent): KeyAction | null {
    const t = keyTarget(e);
    return keyAction(e, t
      ? { tag: t.tagName, type: t.getAttribute('type'), role: t.getAttribute('role'), editable: (t as HTMLElement).isContentEditable === true }
      : null);
  }

  /**
   * No overlay, só a pessoa manda: o site consegue forjar um KeyboardEvent na window (isTrusted falso),
   * e esse é ignorado. Na aba (reader.html, página nossa) não há script de terceiro: vale qualquer um.
   */
  const forged = (e: Event): boolean => overlay && e.isTrusted !== true;
  const isPlainTab = (e: KeyboardEvent): boolean => e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey;

  function onKeyDown(e: KeyboardEvent): void {
    if (destroyed || forged(e)) return;
    if (overlay && isPlainTab(e)) {
      // Diálogo modal: Tab e Shift+Tab circulam dentro do leitor; o site nem vê a tecla.
      trapTab(e.shiftKey);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const action = actionFor(e);
    if (!action) return;
    if (action === 'escape') {
      if (drawerTab) setDrawer(null);
      else if (overlay) close();
      else return; // na aba, Esc sem gaveta aberta não é nosso
    } else if (action === 'toggle') {
      if (!e.repeat) togglePlay();
    } else if (action === 'backWord') jump(() => narrator.backWord());
    else if (action === 'forwardWord') jump(() => narrator.forwardWord());
    else if (action === 'backSentence') jump(() => narrator.backSentence());
    else jump(() => narrator.forwardSentence());
    e.preventDefault();
    e.stopPropagation();
  }

  /**
   * keyup/keypress no overlay: as teclas que o keydown trata (e o Tab da prisão de foco) param aqui,
   * sem ação nenhuma; a ação é só do keydown.
   */
  function onKeyEcho(e: KeyboardEvent): void {
    if (destroyed || forged(e)) return;
    if (!isPlainTab(e) && !actionFor(e)) return;
    e.preventDefault();
    e.stopPropagation();
  }

  /**
   * No overlay, nenhuma tecla que nasce dentro do leitor sai dele: os nossos elementos já a receberam
   * (bolha, depois do alvo), e o document/window do site em bolha não a recebem. Sem preventDefault:
   * o comportamento nativo do nosso campo (digitar, mexer no range, ativar o botão) continua.
   * Listener de captura que o site registrou antes na window/document não dá para impedir.
   */
  const stopAtReader = (e: Event): void => e.stopPropagation();

  const TABBABLE = 'button, input, select, textarea, a[href], [tabindex]';

  /** Focáveis por Tab dentro do leitor, na ordem do documento: habilitados, sem tabindex negativo, visíveis. */
  function tabbables(): HTMLElement[] {
    return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(isTabbable);
  }

  function isTabbable(n: HTMLElement): boolean {
    if ((n as HTMLButtonElement).disabled === true) return false;
    const ti = n.getAttribute('tabindex');
    if (ti !== null && Number(ti) < 0) return false;
    if (n.closest('[hidden]')) return false;
    // No navegador, também o que o CSS esconde (rótulo que some abaixo de 700 px, gaveta fechada).
    const check = (n as HTMLElement & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    if (typeof check === 'function' && !check.call(n, { visibilityProperty: true, checkVisibilityCSS: true })) return false;
    return true;
  }

  /** O shadow root é fechado: o foco atual vem do próprio shadow root (activeElement), não do document. */
  function trapTab(back: boolean): void {
    const list = tabbables();
    const active = activeElement();
    const i = trapIndex(list.length, active ? list.indexOf(active as HTMLElement) : -1, back);
    const next = i >= 0 ? list[i] : root;
    if (typeof next.focus === 'function') next.focus();
  }

  // Último elemento nosso que teve o foco: é para ele que o foco volta se escapar para o site.
  let lastFocused: HTMLElement | null = null;
  const onFocusInside = (e: Event): void => {
    const t = e.target as Node | null;
    if (t && t.nodeType === 1 && root.contains(t)) lastFocused = t as HTMLElement;
  };
  /** Elemento da página que hospeda o leitor (o host do shadow root, ou o próprio contêiner). */
  const hostEl: Element = isShadow ? (host as ShadowRoot).host : (host as HTMLElement);
  /** Foco caiu no site com o overlay aberto (script do site, Tab que escapou): devolve ao leitor. */
  const onFocusOutside = (e: Event): void => {
    if (destroyed) return;
    const t = e.target as Node | null;
    if (!t || t === hostEl || (typeof hostEl.contains === 'function' && hostEl.contains(t))) return;
    const back = lastFocused && lastFocused !== root && root.contains(lastFocused) && isTabbable(lastFocused) ? lastFocused : root;
    if (typeof back.focus === 'function') back.focus({ preventScroll: true });
  };

  const onPageHide = (): void => {
    if (destroyed) return;
    savePosition(article.url, ended ? 0 : current);
    void flushPending();
  };
  const onVisibility = (): void => {
    if (doc.visibilityState === 'hidden') onPageHide();
  };

  // ---------------------------------------------------------------- ligações

  lookBtn.addEventListener('click', () => toggleTab('look'));
  soundHdrBtn.addEventListener('click', () => toggleTab('sound'));
  soundBtn.addEventListener('click', () => toggleTab('sound'));
  externalBtn?.addEventListener('click', () => void openExternal());
  closeBtn?.addEventListener('click', close);

  playBtn.addEventListener('click', togglePlay);
  backSentenceBtn.addEventListener('click', () => jump(() => narrator.backSentence()));
  backWordBtn.addEventListener('click', () => jump(() => narrator.backWord()));
  forwardWordBtn.addEventListener('click', () => jump(() => narrator.forwardWord()));
  forwardSentenceBtn.addEventListener('click', () => jump(() => narrator.forwardSentence()));

  progress.addEventListener('pointerdown', (e) => {
    if (total === 0 || typeof progress.getBoundingClientRect !== 'function') return;
    const r = progress.getBoundingClientRect();
    if (!r.width) return;
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    e.preventDefault();
    progress.focus();
    jump(() => narrator.jumpTo(fractionToWord(f, total)));
  });
  progress.addEventListener('keydown', (e) => {
    if (total === 0) return;
    let target: number | null = null;
    if (e.key === 'Home') target = 0;
    else if (e.key === 'End') target = total - 1;
    else if (e.key === 'PageDown') target = paragraphs.starts.find((s) => s > current) ?? total - 1;
    else if (e.key === 'PageUp') {
      const before = paragraphs.starts.filter((s) => s < current);
      target = before.length ? before[before.length - 1] : 0;
    }
    if (target === null) return;
    const to = target;
    e.preventDefault();
    e.stopPropagation();
    jump(() => narrator.jumpTo(to));
  });

  // Duplo clique numa palavra: vai para ela e toca. O mousedown repetido não seleciona texto.
  articleEl.addEventListener('mousedown', (e) => {
    if (e.detail > 1) e.preventDefault();
  });
  articleEl.addEventListener('dblclick', (e) => {
    const t = e.target as Element | null;
    const w = t && typeof t.closest === 'function' ? (t.closest('.ut-w') as HTMLElement | null) : null;
    if (!w) return;
    const i = Number(w.dataset.w);
    if (!Number.isInteger(i) || i < 0 || i >= total) return;
    e.preventDefault();
    jump(() => narrator.jumpTo(i, true)); // a voz primeiro, como no play
    ensureAudio(); // síncrono, dentro do gesto
  });

  win.addEventListener('keydown', onKeyDown, true);
  const ECHO_KEYS = ['keyup', 'keypress'] as const;
  const BUBBLE_KEYS = ['keydown', 'keyup', 'keypress'] as const;
  if (overlay) {
    for (const t of ECHO_KEYS) win.addEventListener(t, onKeyEcho, true);
    for (const t of BUBBLE_KEYS) host.addEventListener(t, stopAtReader);
    host.addEventListener('focusin', onFocusInside);
    doc.addEventListener('focusin', onFocusOutside, true);
  }
  win.addEventListener('pagehide', onPageHide);
  doc.addEventListener('visibilitychange', onVisibility);

  const handle: ReaderHandle = {
    /** Idempotente: a casca pode chamar de novo sem efeito. */
    destroy() {
      if (destroyed) return;
      destroyed = true;
      savePosition(article.url, ended ? 0 : current);
      void flushPending();
      if (noticeTimer !== null) clearTimeout(noticeTimer);
      noticeTimer = null;
      win.removeEventListener('keydown', onKeyDown, true);
      if (overlay) {
        for (const t of ECHO_KEYS) win.removeEventListener(t, onKeyEcho, true);
        for (const t of BUBBLE_KEYS) host.removeEventListener(t, stopAtReader);
        host.removeEventListener('focusin', onFocusInside);
        doc.removeEventListener('focusin', onFocusOutside, true);
      }
      win.removeEventListener('pagehide', onPageHide);
      doc.removeEventListener('visibilitychange', onVisibility);
      narrator.destroy();
      ambience.destroy();
      root.remove();
      uninstallStyles();
    },
  };

  // ---------------------------------------------------------------- vozes (sem travar a montagem)

  void loadVoices()
    .then((all) => {
      if (destroyed) return;
      const voices = sortVoices(all, model.lang);
      voiceSelect.replaceChildren();
      voiceByURI.clear();
      if (voices.length === 0) {
        // L11: avisa e o play segue com a voz padrão do lang.
        voiceSelect.appendChild(el(doc, 'option', { value: '' }, 'Voz padrão do navegador'));
        voiceSelect.disabled = true;
        voiceHint.textContent = NO_VOICE_NOTICE;
        voiceHint.hidden = false;
        narrator.setVoice(null);
        notice(NO_VOICE_NOTICE);
        return;
      }
      for (const v of voices) {
        voiceByURI.set(v.voiceURI, v);
        voiceSelect.appendChild(el(doc, 'option', { value: v.voiceURI }, v.localService ? v.name : `${v.name} (online)`));
      }
      // Sem preferência (ou a salva sumiu): a primeira da ordem do sortVoices, sem gravar a escolha.
      const chosen = (settings.voiceURI ? voiceByURI.get(settings.voiceURI) : undefined) ?? voices[0];
      voiceSelect.value = chosen.voiceURI;
      voiceSelect.disabled = false;
      narrator.setVoice(chosen);
    })
    .catch(() => {
      if (destroyed) return;
      voiceSelect.replaceChildren(el(doc, 'option', { value: '' }, 'Voz padrão do navegador'));
    });

  // ---------------------------------------------------------------- entra na tela, parado

  applySettings();
  host.appendChild(root);
  const start = savedPos !== null && savedPos < total ? savedPos : 0;
  if (start > 0) narrator.jumpTo(start); // parado: o narrador só guarda a palavra
  showWord(start);
  updateProgress();
  updatePlay(false);
  scheduleScroll(true, false);
  if (typeof root.focus === 'function') root.focus({ preventScroll: true });

  return handle;
}
