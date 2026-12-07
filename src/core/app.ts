// A tela do leitor: monta cabeçalho, texto (opção B), gaveta (opção A, centralizada) e o controlador em
// três ilhas (opção C, "ilha partida"), e liga texto, voz e som. Os dois modos (aba e sobre a página) usam a mesma montagem.
// Nada do artigo entra por innerHTML: o texto vem do render (textContent) e dos rótulos via dom.ts.
import { Ambience } from './ambience.ts';
import { el, icon, setIcon, svgEl } from './dom.ts';
import type { IconName } from './icons.ts';
import { buildModel } from './model.ts';
import { Narrator, loadVoices, sortVoices } from './narrator.ts';
import { renderArticle } from './render.ts';
import {
  LINE_HEIGHT_RANGE, RATES, SIZE_RANGE, WIDTH_RANGE, flushPending, loadPosition, loadSettings, nearestRate,
  savePosition, saveSettings,
} from './settings.ts';
import { SOUNDS } from './sounds.ts';
import type { SoundStatus } from './sounds.ts';
import { ISLAND_CLEARANCE_PX, READER_CSS } from './styles.ts';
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
/**
 * Nota da gaveta sobre o volume do fundo, fiel à conta de ambience.ts: no padrão o fundo fica 10 a 14 dB
 * abaixo da voz; no máximo, com a voz falando (ducking), ≈ −21 dBFS, perto da voz (−20 a −16 dBFS).
 */
export const SOUND_NOTE = 'Enquanto a voz fala, o fundo abaixa um pouco. No padrão ele fica bem abaixo da voz; no máximo, chega perto dela.';
/** Tocando, sem o ponteiro perto nem foco de teclado nas ilhas por este tempo: ilhas compactas. */
export const COMPACT_DELAY_MS = 2500;
/** Ponteiro a menos disto da borda de baixo conta como "perto das ilhas". */
export const POINTER_NEAR_PX = 160;
/** Quanto tempo a ilha da esquerda mostra "Voltou para …" depois do duplo clique. */
export const JUMP_MESSAGE_MS = 2000;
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

/** Linhas da ilha da esquerda: "¶ 2 de 38" e "11 min"; no título, "Título"; no fim, "Fim" sem minutos. */
export function islandProgress(model: ReadingModel, wordIndex: number, rate: number, ended = false): { top: string; bottom: string } {
  const label = progressLabel(model, wordIndex, ended);
  if (label === 'Fim do artigo') return { top: 'Fim', bottom: '' };
  const top = label.startsWith('Parágrafo ') ? `¶ ${label.slice('Parágrafo '.length)}` : label;
  return { top, bottom: `${minutesLeft(model, wordIndex, rate)} min` };
}

/** Estado de carga de cada som, como o Ambience avisa (ausente = nunca pedido). */
export type SoundStatuses = Partial<Record<SoundId, SoundStatus>>;

/** Ligadas que tocam ou estão carregando (as indisponíveis ficam de fora), na ordem de SOUNDS. */
function playingLayers(layers: Partial<Record<SoundId, LayerSetting>>, statuses: SoundStatuses) {
  return SOUNDS.filter((s) => layers[s.id]?.on && statuses[s.id] !== 'error');
}
/** Ligadas que não carregaram, na ordem de SOUNDS. */
function brokenLayers(layers: Partial<Record<SoundId, LayerSetting>>, statuses: SoundStatuses) {
  return SOUNDS.filter((s) => layers[s.id]?.on && statuses[s.id] === 'error');
}

/**
 * Botão do som na ilha: "Chuva", "Chuva + 1" (a primeira que toca, na ordem de SOUNDS, e quantas mais)
 * ou "Sem som". Ligada que não carregou não conta; se só ela está ligada, "Vento indisponível".
 */
export function soundShort(layers: Partial<Record<SoundId, LayerSetting>>, statuses: SoundStatuses = {}): string {
  const on = playingLayers(layers, statuses);
  if (on.length === 0) {
    const broken = brokenLayers(layers, statuses);
    if (broken.length === 1) return `${broken[0].name} indisponível`;
    return broken.length > 1 ? 'Sons indisponíveis' : 'Sem som';
  }
  return on.length === 1 ? on[0].name : `${on[0].name} + ${on.length - 1}`;
}

/** Linha do painel do som na ilha: "Vento não carregou." / "Vento e Riacho não carregaram." ou "". */
export function unavailableLine(layers: Partial<Record<SoundId, LayerSetting>>, statuses: SoundStatuses): string {
  const names = brokenLayers(layers, statuses).map((s) => s.name);
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} não carregou.`;
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]} não carregaram.`;
}

/** Texto da palavra i como está no bloco (sem a pontuação que o render gruda nela). */
export function wordText(model: ReadingModel, i: number): string {
  const w = model.words[i];
  return w ? (model.blocks[w.block]?.text.slice(w.start, w.end) ?? '') : '';
}

/** "Voltou para “quietly”" (salto para trás ou para a mesma palavra) ou "Pulou para “quietly”". */
export function jumpMessage(from: number, to: number, word: string): string {
  return `${to > from ? 'Pulou' : 'Voltou'} para “${word}”`;
}

export interface CompactInput {
  playing: boolean;
  /** Ponteiro a menos de POINTER_NEAR_PX da borda de baixo. */
  pointerNear: boolean;
  /** Foco de teclado em algum elemento das ilhas. */
  focusInside: boolean;
  /** Algum painel de ilha aberto. */
  panelOpen: boolean;
  /** A ilha da esquerda está mostrando a confirmação do duplo clique. */
  message: boolean;
}

/** Pode compactar? Só tocando, e nada pedindo as ilhas inteiras (o tempo de 2,5 s fica com quem chama). */
export function canCompact(s: CompactInput): boolean {
  return s.playing && !s.pointerNear && !s.focusInside && !s.panelOpen && !s.message;
}

/**
 * A palavra (topo e base em px a partir do topo da área de rolagem de altura `height`) está na faixa
 * visível? Faixa: de 15% a 85% da altura, e o limite de baixo desconta o que as ilhas cobrem
 * (`coveredBottom` px a partir da borda de baixo).
 */
export function wordInView(top: number, bottom: number, height: number, coveredBottom: number): boolean {
  if (height <= 0) return false;
  const limit = Math.min(0.85 * height, height - Math.max(0, coveredBottom));
  return top >= 0.15 * height && bottom <= limit;
}

/** Nome acessível do botão de progresso: começa pelo texto visível (Label in Name) e segue com o status completo. */
export function progressButtonLabel(lines: { top: string; bottom: string }, status: string): string {
  const visible = lines.bottom ? `${lines.top}, ${lines.bottom}` : lines.top;
  return `${visible} — ${status}`;
}

/** Ponteiro perto das ilhas: a menos de POINTER_NEAR_PX da borda de baixo da tela do leitor. */
export function isPointerNear(clientY: number, bottom: number): boolean {
  return bottom - clientY < POINTER_NEAR_PX;
}

/**
 * "Chuva + Ondas" (na ordem de SOUNDS) ou "Sem som de fundo"; as ligadas que não carregaram vêm à parte:
 * "Chuva; Vento indisponível", "Vento e Riacho indisponíveis".
 */
export function soundSummary(layers: Partial<Record<SoundId, LayerSetting>>, statuses: SoundStatuses = {}): string {
  const on = playingLayers(layers, statuses).map((s) => s.name);
  const broken = brokenLayers(layers, statuses).map((s) => s.name);
  const parts: string[] = [];
  if (on.length) parts.push(on.join(' + '));
  if (broken.length === 1) parts.push(`${broken[0]} indisponível`);
  else if (broken.length > 1) parts.push(`${broken.slice(0, -1).join(', ')} e ${broken[broken.length - 1]} indisponíveis`);
  return parts.length ? parts.join('; ') : 'Sem som de fundo';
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
type PopId = 'progress' | 'rate' | 'sound';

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
  let openPop: PopId | null = null;
  let playing = false;
  let pointerNear = false;
  let focusInDock = false;
  let compact = false;
  let compactTimer: ReturnType<typeof setTimeout> | null = null;
  let jumpTimer: ReturnType<typeof setTimeout> | null = null;
  /** Último jeito de interagir: decide se o foco nas ilhas é de teclado (onde o :focus-visible não existe). */
  let lastInput: 'keyboard' | 'pointer' = 'pointer';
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

  // Gaveta: Aparência (painel centralizado)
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

  /**
   * Range com o rótulo centralizado em cima, no formato "Tamanho do texto · 22 px". O " · valor" é
   * aria-hidden: o nome acessível fica só o rótulo, e o valor vai no aria-valuetext.
   */
  interface RangeControl {
    label: HTMLLabelElement;
    input: HTMLInputElement;
    /** Mostra um valor que veio de fora (o outro controle do mesmo ajuste). */
    show(v: number): void;
  }
  const rangeInput = (
    label: string,
    range: { min: number; max: number; step: number },
    value: number,
    valueText: (v: number) => string,
    onInput: (v: number) => void,
    ariaLabel: string | null = null,
  ): RangeControl => {
    const valueEl = el(doc, 'span', { class: 'ut-range-value', 'aria-hidden': 'true' });
    const input = el(doc, 'input', { type: 'range', min: range.min, max: range.max, step: range.step, value, 'aria-label': ariaLabel });
    const paint = (v: number): void => {
      input.setAttribute('aria-valuetext', valueText(v));
      valueEl.textContent = ` · ${valueText(v)}`;
    };
    paint(value);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      if (!Number.isFinite(v)) return;
      paint(v);
      onInput(v);
    });
    const labelEl = el(doc, 'label', { class: 'ut-range' }, el(doc, 'span', { class: 'ut-range-label' }, label, valueEl), input);
    return {
      label: labelEl,
      input,
      show(v) {
        if (Number(input.value) !== v) input.value = String(v);
        paint(v);
      },
    };
  };
  const px = (v: number): string => `${v} px`;
  const decimal = (v: number): string => String(Math.round(v * 100) / 100).replace('.', ',');
  const percent = (v: number): string => `${v}%`;
  const sizeRange = rangeInput('Tamanho do texto', SIZE_RANGE, settings.size, px, (v) => update({ size: v }, true));
  const lhRange = rangeInput('Entrelinha', LINE_HEIGHT_RANGE, settings.lineHeight, decimal, (v) => update({ lineHeight: v }, true));
  const widthRange = rangeInput('Largura da coluna', WIDTH_RANGE, settings.width, px, (v) => update({ width: v }, true));

  const focusSwitch = el(doc, 'button',
    { type: 'button', class: 'ut-switch', role: 'switch', 'aria-checked': 'false', 'aria-labelledby': 'ut-focus-title', 'aria-describedby': 'ut-focus-desc' },
    el(doc, 'span', { class: 'ut-switch-text' },
      el(doc, 'span', { class: 'ut-switch-title', id: 'ut-focus-title' }, 'Modo foco'),
      el(doc, 'span', { class: 'ut-switch-desc', id: 'ut-focus-desc' }, 'Apaga os parágrafos fora da leitura')),
    el(doc, 'span', { class: 'ut-track', 'aria-hidden': 'true' }, el(doc, 'span', { class: 'ut-knob' })));
  focusSwitch.addEventListener('click', () => update({ focus: !settings.focus }, true));

  const lookPanel = el(doc, 'section', { class: 'ut-panel', 'aria-labelledby': 'ut-look-title', hidden: true },
    el(doc, 'h2', { id: 'ut-look-title' }, 'Aparência'),
    el(doc, 'div', { class: 'ut-group' },
      el(doc, 'div', { class: 'ut-sec', id: 'ut-sec-theme' }, 'Tema'),
      el(doc, 'div', { class: 'ut-themes', role: 'group', 'aria-labelledby': 'ut-sec-theme' }, ...themeBtns)),
    el(doc, 'div', { class: 'ut-group' },
      el(doc, 'div', { class: 'ut-sec', id: 'ut-sec-font' }, 'Fonte'),
      el(doc, 'div', { class: 'ut-fonts', role: 'group', 'aria-labelledby': 'ut-sec-font' }, ...fontBtns)),
    el(doc, 'div', { class: 'ut-ranges' }, sizeRange.label, lhRange.label, widthRange.label),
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

  /** Volume geral do fundo: o mesmo ajuste na gaveta ("Volume do fundo") e na ilha ("Fundo"). */
  function setMaster(v: number): void {
    ambience.setMaster(v);
    update({ ambientVolume: v });
    ensureAudio(); // depois do estado novo: o start() já sobe com ele
  }
  const masterRange = rangeInput('Volume do fundo', { min: 0, max: 100, step: 1 }, settings.ambientVolume, percent, setMaster);
  masterRange.label.classList.add('ut-master');

  /** Liga/desliga uma camada. Primeiro o estado novo, depois o start(): ele já sobe com a camada ligada. */
  function toggleLayer(id: SoundId): void {
    setLayer(id, { on: !settings.layers[id].on, volume: settings.layers[id].volume });
    ensureAudio(); // síncrono: o clique é o gesto que destrava o áudio
  }

  /** Estado de carga de cada som (onStatus do Ambience): "indisponível", "carregando" e o resumo da ilha. */
  const soundStatus: SoundStatuses = {};

  const soundToggles = SOUNDS.map(({ id, name }) => {
    // "indisponível" embaixo do nome quando o arquivo não carregou (fica vazio no resto do tempo)
    const state = el(doc, 'span', { class: 'ut-sound-state' });
    const b = el(doc, 'button', { type: 'button', class: 'ut-sound-toggle', 'aria-pressed': 'false', 'data-id': id },
      icon(doc, id), el(doc, 'span', null, name), state);
    b.addEventListener('click', () => toggleLayer(id));
    return { id, b, state };
  });
  // Volume de cada camada: só o das ligadas aparece, embaixo da grade.
  const layerRanges = SOUNDS.map(({ id, name }) => {
    const r = rangeInput(name, { min: 0, max: 100, step: 1 }, settings.layers[id].volume, percent, (v) => {
      setLayer(id, { on: settings.layers[id].on, volume: v });
      ensureAudio();
    }, `Volume ${name}`);
    r.label.classList.add('ut-layer-range');
    r.label.setAttribute('data-id', id);
    return { id, r };
  });

  const soundPanel = el(doc, 'section', { class: 'ut-panel', 'aria-labelledby': 'ut-sound-title', hidden: true },
    el(doc, 'h2', { id: 'ut-sound-title' }, 'Som'),
    el(doc, 'div', { class: 'ut-group' },
      el(doc, 'label', { class: 'ut-sec', for: 'ut-voice' }, 'Voz'),
      voiceSelect,
      voiceHint),
    el(doc, 'div', { class: 'ut-group', role: 'group', 'aria-labelledby': 'ut-sec-amb' },
      el(doc, 'div', { class: 'ut-sec', id: 'ut-sec-amb' }, 'Som de fundo'),
      el(doc, 'div', { class: 'ut-sounds' }, ...soundToggles.map((t) => t.b))),
    el(doc, 'div', { class: 'ut-ranges' }, ...layerRanges.map((l) => l.r.label), masterRange.label),
    el(doc, 'p', { class: 'ut-note' }, SOUND_NOTE));

  const drawer = el(doc, 'aside', { class: 'ut-drawer', id: 'ut-drawer', 'aria-label': 'Ajustes', hidden: true }, lookPanel, soundPanel);
  const body = el(doc, 'div', { class: 'ut-body' }, scroller, drawer);

  // ---------------------------------------------------------------- ilhas (opção C)
  // Três ilhas pretas no centro de baixo: progresso, controles, velocidade e som. Cada botão de ilha abre,
  // para cima, um painel da própria ilha; só um aberto por vez.

  const noticeEl = el(doc, 'div', { class: 'ut-notice', role: 'status', 'aria-live': 'polite' });

  /** Anel de progresso em SVG (pathLength 100: o traço é a porcentagem). */
  const progressRing = (size: number, cls: string): { svg: SVGElement; fill: SVGElement } => {
    const c = size / 2;
    const r = c - 3;
    const track = svgEl(doc, 'circle', { class: 'ut-ring-track', cx: c, cy: c, r, fill: 'none', 'stroke-width': 3 });
    const fillC = svgEl(doc, 'circle', {
      class: 'ut-ring-fill', cx: c, cy: c, r, fill: 'none', 'stroke-width': 3, 'stroke-linecap': 'round',
      pathLength: 100, 'stroke-dasharray': '0 100', transform: `rotate(-90 ${c} ${c})`, visibility: 'hidden',
    });
    const svg = svgEl(doc, 'svg', { class: cls, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true', focusable: 'false' }, track, fillC);
    return { svg, fill: fillC };
  };

  // Esquerda: anel + "¶ 2 de 38" / "11 min". É um botão: abre o painel com a barra clicável.
  const smallRing = progressRing(36, 'ut-ring');
  const islandTop = el(doc, 'span', { class: 'ut-isl-top' });
  const islandBottom = el(doc, 'span', { class: 'ut-isl-bottom' });
  const progressBtn = el(doc, 'button',
    { type: 'button', class: 'ut-island ut-isl-progress', 'aria-expanded': 'false', 'aria-controls': 'ut-pop-progress', title: 'Progresso da leitura' },
    smallRing.svg, el(doc, 'span', { class: 'ut-isl-lines' }, islandTop, islandBottom));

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
  const progressPop = el(doc, 'div', { class: 'ut-pop ut-pop-progress', id: 'ut-pop-progress', role: 'group', 'aria-label': 'Progresso', tabindex: '-1', hidden: true },
    statusEl, progress);
  // Confirmação do duplo clique: ocupa a ilha por 2 s e é lida pelo leitor de tela.
  const jumpEl = el(doc, 'span', { class: 'ut-jump', 'aria-live': 'polite' });
  const leftWrap = el(doc, 'div', { class: 'ut-isl-wrap ut-isl-wrap-left' }, progressPop, progressBtn, jumpEl);

  // Centro: transporte. No compacto, sobra só o play com o anel grande em volta.
  const transportButton = (iconName: IconName, label: string, shortcut: string, keys: string): HTMLButtonElement =>
    el(doc, 'button',
      { type: 'button', class: 'ut-tbtn', 'aria-label': label, title: `${label} (${shortcut})`, 'aria-keyshortcuts': keys },
      icon(doc, iconName));
  const backSentenceBtn = transportButton('voltarFrase', 'Voltar a frase', 'Shift + ←', 'Shift+ArrowLeft');
  const backWordBtn = transportButton('voltarPalavra', 'Voltar uma palavra', '←', 'ArrowLeft');
  const playIcon = icon(doc, 'play');
  const playBtn = el(doc, 'button', { type: 'button', class: 'ut-play', 'aria-label': 'Ouvir (Espaço)', title: 'Ouvir (Espaço)', 'aria-keyshortcuts': 'Space' }, playIcon);
  const forwardWordBtn = transportButton('avancarPalavra', 'Avançar uma palavra', '→', 'ArrowRight');
  const forwardSentenceBtn = transportButton('proximaFrase', 'Próxima frase', 'Shift + →', 'Shift+ArrowRight');
  const bigRing = progressRing(64, 'ut-ring-big');
  const transport = el(doc, 'div', { class: 'ut-island ut-isl-transport ut-transport', role: 'group', 'aria-label': 'Controles da leitura' },
    bigRing.svg, backSentenceBtn, backWordBtn, playBtn, forwardWordBtn, forwardSentenceBtn);

  // Direita: velocidade e som, cada um com o seu painel.
  const rateText = el(doc, 'span', null);
  const rateBtn = el(doc, 'button', { type: 'button', class: 'ut-ratebtn', 'aria-expanded': 'false', 'aria-controls': 'ut-pop-rate', title: 'Velocidade' }, rateText);
  const rateBtns = RATES.map((r) => {
    const b = el(doc, 'button', { type: 'button', class: 'ut-rate', 'aria-pressed': 'false', 'aria-label': `Velocidade ${formatRate(r)}` }, formatRate(r));
    b.addEventListener('click', () => {
      narrator.setRate(r);
      update({ rate: r });
      setPop(null, true);
    });
    return { r, b };
  });
  const ratePop = el(doc, 'div', { class: 'ut-pop ut-pop-rate', id: 'ut-pop-rate', role: 'group', 'aria-label': 'Velocidade', hidden: true },
    ...rateBtns.map((x) => x.b));

  const soundIcon = icon(doc, 'som');
  const soundText = el(doc, 'span', { class: 'ut-soundbtn-text' });
  const soundBtn = el(doc, 'button', { type: 'button', class: 'ut-soundbtn', 'aria-expanded': 'false', 'aria-controls': 'ut-pop-sound', title: 'Som de fundo' },
    soundIcon, soundText);
  const popToggles = SOUNDS.map(({ id, name }) => {
    // No botão de 36 px não cabe a palavra: indisponível fica esmaecido, com o estado no nome acessível e no title.
    const state = el(doc, 'span', { class: 'ut-sr' });
    const b = el(doc, 'button', { type: 'button', class: 'ut-pop-sound-toggle', 'aria-pressed': 'false', 'data-id': id }, name, state);
    b.addEventListener('click', () => toggleLayer(id));
    return { id, b, state };
  });
  const fundoValue = el(doc, 'span', { class: 'ut-fundo-value', 'aria-hidden': 'true' });
  const fundoInput = el(doc, 'input', { type: 'range', min: 0, max: 100, step: 1, value: settings.ambientVolume, 'aria-label': 'Volume do fundo' });
  const showFundo = (v: number): void => {
    if (Number(fundoInput.value) !== v) fundoInput.value = String(v);
    fundoInput.setAttribute('aria-valuetext', percent(v));
    fundoValue.textContent = percent(v);
  };
  showFundo(settings.ambientVolume);
  fundoInput.addEventListener('input', () => {
    const v = Number(fundoInput.value);
    if (!Number.isFinite(v)) return;
    showFundo(v);
    setMaster(v);
  });
  // O aviso geral fica escondido atrás do painel aberto: a falta de um som aparece também aqui dentro.
  const popNote = el(doc, 'p', { class: 'ut-pop-sound-note', role: 'status', hidden: true });
  const soundPop = el(doc, 'div', { class: 'ut-pop ut-pop-sound', id: 'ut-pop-sound', role: 'group', 'aria-label': 'Som de fundo', hidden: true },
    el(doc, 'div', { class: 'ut-pop-sounds' }, ...popToggles.map((t) => t.b)),
    popNote,
    el(doc, 'label', { class: 'ut-fundo' }, el(doc, 'span', null, 'Fundo'), fundoInput, fundoValue));
  const rightWrap = el(doc, 'div', { class: 'ut-isl-wrap ut-isl-wrap-right' },
    ratePop, soundPop, el(doc, 'div', { class: 'ut-island ut-isl-right' }, rateBtn, soundBtn));

  const dock = el(doc, 'footer', { class: 'ut-dock' }, noticeEl, leftWrap, transport, rightWrap);

  root.append(header, body, dock);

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
    onPlayState(isPlaying) {
      if (destroyed) return;
      updatePlay(isPlaying);
      ambience.duck(isPlaying);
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

  const ambience = new Ambience({ onStatus: (id, status) => showSoundStatus(id, status) });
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

  /** O Ambience mudou o estado de carga de um som: guarda, redesenha e, se não carregou, avisa. */
  function showSoundStatus(id: SoundId, status: SoundStatus): void {
    if (destroyed) return;
    soundStatus[id] = status;
    renderSounds();
    if (status === 'error') notice(`Não consegui carregar o som ${SOUNDS.find((s) => s.id === id)?.name ?? id}.`);
  }

  /** Carregando (aria-busy + ponto), indisponível (texto, riscado, linha do painel) e o botão da ilha. */
  function renderSounds(): void {
    for (const t of [...soundToggles, ...popToggles]) {
      const st = soundStatus[t.id];
      if (st === 'loading') t.b.setAttribute('aria-busy', 'true');
      else t.b.removeAttribute('aria-busy');
    }
    for (const t of soundToggles) t.state.textContent = soundStatus[t.id] === 'error' ? 'indisponível' : '';
    for (const t of popToggles) {
      const off = soundStatus[t.id] === 'error';
      t.state.textContent = off ? ', indisponível' : '';
      t.b.classList.toggle('ut-unavailable', off);
      if (off) t.b.setAttribute('title', `${SOUNDS.find((s) => s.id === t.id)?.name ?? t.id}: indisponível`);
      else t.b.removeAttribute('title');
    }
    const line = unavailableLine(settings.layers, soundStatus);
    popNote.textContent = line;
    popNote.hidden = !line;
    soundText.textContent = soundShort(settings.layers, soundStatus);
    soundBtn.setAttribute('aria-label', `Som de fundo: ${soundSummary(settings.layers, soundStatus)}`);
    const first = SOUNDS.find((s) => settings.layers[s.id].on && soundStatus[s.id] !== 'error');
    setIcon(soundIcon, first ? first.id : 'som');
    soundBtn.classList.toggle('on', !!first);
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
    rateText.textContent = formatRate(settings.rate);
    rateBtn.setAttribute('aria-label', `Velocidade: ${formatRate(settings.rate)}`);
    for (const { id, b } of [...soundToggles, ...popToggles]) b.setAttribute('aria-pressed', String(settings.layers[id].on));
    for (const { id, r } of layerRanges) {
      r.label.hidden = !settings.layers[id].on;
      r.show(settings.layers[id].volume);
    }
    masterRange.show(settings.ambientVolume);
    showFundo(settings.ambientVolume);
    sizeRange.show(settings.size);
    lhRange.show(settings.lineHeight);
    widthRange.show(settings.width);
    renderSounds();
    updateProgress();
  }

  function showWord(i: number): boolean {
    if (!model.words[i]) return false;
    current = i;
    return highlight.show(i);
  }

  function setRing(c: SVGElement, frac: number): void {
    const p = Math.round(Math.min(1, Math.max(0, frac)) * 1000) / 10;
    c.setAttribute('stroke-dasharray', `${p} 100`);
    // Com 0 a ponta redonda desenharia um ponto: some.
    c.setAttribute('visibility', p > 0 ? 'visible' : 'hidden');
  }

  function updateProgress(): void {
    const text = statusText(model, current, settings.rate, ended);
    statusEl.textContent = text;
    const frac = ended ? 1 : wordFraction(current, total);
    fill.style.setProperty('width', `${(frac * 100).toFixed(3)}%`);
    // O valor do slider só anda com o painel aberto: fechado, o leitor de tela não o ouve a cada palavra.
    if (openPop === 'progress') updateSliderValue(text);
    const lines = islandProgress(model, current, settings.rate, ended);
    islandTop.textContent = lines.top;
    islandBottom.textContent = lines.bottom;
    progressBtn.setAttribute('aria-label', progressButtonLabel(lines, text));
    setRing(smallRing.fill, frac);
    setRing(bigRing.fill, frac);
  }

  function updateSliderValue(text = statusText(model, current, settings.rate, ended)): void {
    progress.setAttribute('aria-valuenow', String(ended ? Math.max(0, total - 1) : current));
    progress.setAttribute('aria-valuetext', text);
  }

  function updatePlay(isPlaying: boolean): void {
    const label = isPlaying ? 'Pausar (Espaço)' : 'Ouvir (Espaço)';
    playBtn.setAttribute('aria-label', label);
    playBtn.setAttribute('title', label);
    setIcon(playIcon, isPlaying ? 'pausa' : 'play');
    root.classList.toggle('ut-playing', isPlaying);
    playing = isPlaying;
    refreshCompact();
  }

  // ---------------------------------------------------------------- ilhas: painéis, compacto, salto

  /** Como o painel foi aberto: pelo teclado o foco vai a um controle; pelo mouse, ao painel. */
  type OpenedBy = 'keyboard' | 'pointer';
  const pops: Record<PopId, { panel: HTMLElement; opener: HTMLButtonElement; focusTarget: (by: OpenedBy) => HTMLElement }> = {
    progress: { panel: progressPop, opener: progressBtn, focusTarget: (by) => (by === 'keyboard' ? progress : progressPop) },
    rate: { panel: ratePop, opener: rateBtn, focusTarget: () => rateBtns.find((x) => x.r === settings.rate)?.b ?? rateBtns[0].b },
    sound: { panel: soundPop, opener: soundBtn, focusTarget: () => popToggles[0].b },
  };
  const POP_IDS: readonly PopId[] = ['progress', 'rate', 'sound'];

  /**
   * Abre um painel de ilha (fechando o que estiver aberto) ou fecha (null). Ao abrir, o foco vai para o
   * painel; ao fechar, volta ao botão que o abriu se `returnFocus` ou se o foco estava dentro do painel.
   */
  function setPop(id: PopId | null, returnFocus = false, by: OpenedBy = 'keyboard'): void {
    const prev = openPop;
    if (prev === id) return;
    const active = activeElement();
    const focusWasInside = !!prev && !!active && pops[prev].panel.contains(active);
    openPop = id;
    for (const k of POP_IDS) {
      pops[k].panel.hidden = k !== id;
      pops[k].opener.setAttribute('aria-expanded', String(k === id));
    }
    if (id === 'progress') updateSliderValue(); // uma vez ao abrir; depois, a cada palavra só com ele aberto
    refreshCompact();
    if (id) {
      const t = pops[id].focusTarget(by);
      if (typeof t.focus === 'function') t.focus();
    } else if (prev && (returnFocus || focusWasInside)) {
      const o = pops[prev].opener;
      if (typeof o.focus === 'function') o.focus();
    }
  }
  /** Clique no botão de um painel. Clique de teclado (Enter/Espaço) chega com `detail` 0. */
  const togglePop = (id: PopId, e?: Event): void => {
    const keyboardClick = !!e && (e as MouseEvent).detail === 0;
    setPop(openPop === id ? null : id, true, keyboardClick ? 'keyboard' : 'pointer');
  };

  function setCompact(on: boolean): void {
    if (compact === on) return;
    compact = on;
    root.classList.toggle('ut-compact', on);
    if (on) {
      // Foco deixado pelo mouse num botão que some (o de teclado nem deixa compactar): vai para a raiz,
      // senão o Espaço acionaria o botão invisível em vez de pausar.
      const a = activeElement();
      if (a && (leftWrap.contains(a) || rightWrap.contains(a) || a.classList?.contains('ut-tbtn'))) {
        if (typeof root.focus === 'function') root.focus({ preventScroll: true });
      }
    }
  }

  function clearCompactTimer(): void {
    if (compactTimer !== null) clearTimeout(compactTimer);
    compactTimer = null;
  }

  function compactInput(): CompactInput {
    return { playing, pointerNear, focusInside: focusInDock, panelOpen: openPop !== null, message: jumpTimer !== null };
  }

  /** Recalcula o compacto: qualquer motivo para mostrar tudo mostra na hora; compactar espera 2,5 s. */
  function refreshCompact(): void {
    if (destroyed) return;
    if (!canCompact(compactInput())) {
      clearCompactTimer();
      setCompact(false);
      return;
    }
    if (compact || compactTimer !== null) return;
    compactTimer = setTimeout(() => {
      compactTimer = null;
      if (!destroyed && canCompact(compactInput())) setCompact(true);
    }, COMPACT_DELAY_MS);
  }

  function onPointer(e: PointerEvent): void {
    if (destroyed) return;
    lastInput = 'pointer';
    const r = typeof root.getBoundingClientRect === 'function' ? root.getBoundingClientRect() : null;
    const bottom = r && r.height > 0 ? r.bottom : (win.innerHeight || 0);
    const near = isPointerNear(e.clientY, bottom);
    if (near === pointerNear) return;
    pointerNear = near;
    refreshCompact();
  }
  const onPointerLeave = (): void => {
    if (destroyed || !pointerNear) return;
    pointerNear = false;
    refreshCompact();
  };

  /** Foco de teclado (o anel de foco aparece), não o que o clique do mouse deixa no botão. */
  function keyboardFocus(t: Element): boolean {
    try {
      return t.matches(':focus-visible');
    } catch {
      return lastInput === 'keyboard';
    }
  }
  const onDockFocusIn = (e: Event): void => {
    const t = e.target as Element | null;
    focusInDock = !!t && t.nodeType === 1 && keyboardFocus(t);
    refreshCompact();
  };
  const onDockFocusOut = (e: Event): void => {
    const next = (e as FocusEvent).relatedTarget as Node | null;
    // O foco saiu do painel aberto (e do botão dele) para outro lugar nosso: o painel fecha, sem puxar o foco.
    if (openPop && next) {
      const { panel, opener } = pops[openPop];
      if (!panel.contains(next) && !opener.contains(next)) setPop(null);
    }
    if (next && dock.contains(next)) return;
    focusInDock = false;
    refreshCompact();
  };

  /** Clique fora do painel aberto (e fora do botão dele) fecha o painel. */
  const onRootPointerDown = (e: Event): void => {
    if (destroyed || !openPop) return;
    const t = e.target as Node | null;
    const { panel, opener } = pops[openPop];
    if (t && (panel.contains(t) || opener.contains(t))) return;
    setPop(null);
  };

  /** "Voltou para “palavra”" na ilha da esquerda por 2 s, lido em aria-live polite. */
  function showJump(from: number, to: number): void {
    const quoted = `“${wordText(model, to)}”`;
    const text = jumpMessage(from, to, wordText(model, to));
    // A regra (voltou/pulou) é a do jumpMessage; a palavra citada no fim ganha a cor do acento.
    jumpEl.replaceChildren(icon(doc, to > from ? 'pulou' : 'voltou'),
      el(doc, 'span', null, text.slice(0, text.length - quoted.length), el(doc, 'span', { class: 'ut-jump-word' }, quoted)));
    leftWrap.classList.add('ut-jumping');
    if (jumpTimer !== null) clearTimeout(jumpTimer);
    jumpTimer = setTimeout(() => {
      jumpTimer = null;
      if (destroyed) return;
      jumpEl.replaceChildren();
      leftWrap.classList.remove('ut-jumping');
      refreshCompact();
    }, JUMP_MESSAGE_MS);
    refreshCompact(); // a mensagem precisa da ilha à vista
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
    if (!block && wordInView(wr.top - cr.top, wr.bottom - cr.top, h, coveredByIslands(cr))) return;
    center(wr);
  }

  /** Quanto as ilhas cobrem da área de rolagem, de baixo para cima (medido; sem layout, a folga do CSS). */
  function coveredByIslands(cr: DOMRect): number {
    const dr = typeof dock.getBoundingClientRect === 'function' ? dock.getBoundingClientRect() : null;
    if (!dr || dr.height <= 0) return ISLAND_CLEARANCE_PX;
    return Math.max(0, cr.bottom - dr.top) + 12; // 12 px de respiro acima das ilhas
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
    if (tab !== null) setPop(null); // gaveta aberta: painel de ilha fechado (o Esc não pode fechar um invisível)
    const active = activeElement();
    const hadFocusInside = !!active && drawer.contains(active);
    const opener = drawerTab === 'sound' ? soundHdrBtn : lookBtn;
    drawerTab = tab;
    drawer.hidden = tab === null;
    lookPanel.hidden = tab !== 'look';
    soundPanel.hidden = tab !== 'sound';
    lookBtn.setAttribute('aria-expanded', String(tab === 'look'));
    soundHdrBtn.setAttribute('aria-expanded', String(tab === 'sound'));
    root.classList.toggle('ut-drawer-open', tab !== null);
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
    lastInput = 'keyboard';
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
      // Primeiro o painel da ilha, depois a gaveta, depois o overlay.
      if (openPop) setPop(null); // o foco volta ao botão só se estava dentro do painel
      else if (drawerTab) setDrawer(null);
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
  progressBtn.addEventListener('click', (e) => togglePop('progress', e));
  rateBtn.addEventListener('click', (e) => togglePop('rate', e));
  soundBtn.addEventListener('click', (e) => togglePop('sound', e));
  root.addEventListener('pointerdown', onRootPointerDown);
  root.addEventListener('pointermove', onPointer);
  root.addEventListener('pointerdown', onPointer);
  root.addEventListener('pointerleave', onPointerLeave);
  dock.addEventListener('focusin', onDockFocusIn);
  dock.addEventListener('focusout', onDockFocusOut);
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
    const from = current;
    jump(() => narrator.jumpTo(i, true)); // a voz primeiro, como no play
    ensureAudio(); // síncrono, dentro do gesto
    showJump(from, i);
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
      clearCompactTimer();
      if (jumpTimer !== null) clearTimeout(jumpTimer);
      jumpTimer = null;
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
