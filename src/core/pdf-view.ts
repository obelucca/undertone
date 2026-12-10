// A superfície do PDF para a tela do leitor (app.ts): as páginas desenhadas em canvas pelo pdf.js, a camada de texto
// dele por cima (transparente, para marcar e para o duplo clique), e a barra de cima (arquivo, página, zoom e
// "Abrir no leitor do Chrome"). As ilhas, o cartão de ajustes, a voz e o som são os do leitor.
//
// - Desenho preguiçoso: só as páginas até NEAR_SCREENS telas da área visível; as que passam de FAR_SCREENS telas
//   voltam a ser só a caixa do tamanho certo (canvas zerado, camada de texto fora, page.cleanup()).
// - A marca é a CSS Custom Highlight API sobre a camada de texto (marca-texto amarelo na palavra, azul claro na
//   frase), com a camada em mix-blend-mode multiply: a cor tinge o papel e a tinta fica preta. A página não escurece.
// - A posição da palavra para a rolagem vem da geometria do item do PDF, sem precisar da página desenhada.
// Texto do PDF só entra por textContent (a camada de texto do pdf.js também usa textContent).
import { TextLayer, type PDFPageProxy, type PageViewport, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Highlighter, ReaderSurface, SurfaceContext, SurfaceView } from './app.ts';
import { el, icon } from './dom.ts';
import {
  CSS_PER_PT, FAR_SCREENS, NEAR_SCREENS, PAGE_GAP_PX, PDF_THEME, initialZoom, outputScale, pageAt, pagesBetween,
  parsePageInput, stepZoom, zoomLabel, type PageBox,
} from './pdf-layout.ts';
import { pageLabel, pageStarts, wordAtItem, type PdfModel } from './pdf-model.ts';
import type { Settings } from './types.ts';

/** Geometria de um item, no espaço do PDF (sem descontar a caixa da página): começo da linha de base e tamanho. */
export interface ItemGeom {
  x: number;
  y: number;
  w: number;
  h: number;
  len: number;
}

/** Uma página carregada: o proxy do pdf.js, o texto dele (o mesmo que vira a camada de texto) e a geometria. */
export interface PdfPageData {
  proxy: PDFPageProxy;
  /** Largura e altura a 100% de escala do PDF (pontos), já com a rotação da página. */
  widthPt: number;
  heightPt: number;
  text: ConstructorParameters<typeof TextLayer>[0]['textContentSource'];
  geom: ItemGeom[];
}

export interface PdfSurfaceOptions {
  src: string;
  name: string;
  pages: PdfPageData[];
  pdf: PdfModel;
  /** "Abrir no leitor do Chrome": a aba volta para o endereço do PDF. */
  openOriginal(): void;
}

export const WORD_HIGHLIGHT = 'ut-pdf-word';
export const SENTENCE_HIGHLIGHT = 'ut-pdf-sentence';
export const OPEN_ORIGINAL_LABEL = 'Abrir no leitor do Chrome';

interface HeaderParts {
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  input: HTMLInputElement;
  zoomOut: HTMLButtonElement;
  zoomIn: HTMLButtonElement;
  zoomValue: HTMLButtonElement;
}

interface PageState {
  el: HTMLDivElement;
  vp: PageViewport | null;
  canvas: HTMLCanvasElement | null;
  layer: HTMLDivElement | null;
  task: RenderTask | null;
  textLayer: TextLayer | null;
  /** Os spans da camada de texto, um por item (os de texto vazio não entram no DOM). */
  spans: HTMLElement[] | null;
  /** Sobe a cada liberação: o desenho em curso de uma geração velha é descartado. */
  gen: number;
  busy: boolean;
  /** A camada de texto falhou neste zoom: não tenta de novo a cada rolagem (volta a tentar quando o zoom muda). */
  failed: boolean;
}

type HighlightCtor = new (...ranges: Range[]) => { add(r: Range): void; clear(): void; priority: number };

export function pdfSurface(o: PdfSurfaceOptions): ReaderSurface {
  const count = o.pages.length;
  let parts: HeaderParts | null = null;
  return {
    key: o.src,
    model: o.pdf.model,
    rootClass: 'ut-pdf',
    manualScroll: 'detach',
    marks: pageStarts(o.pdf),
    progressLabel: (i, ended) => pageLabel(o.pdf, count, i, ended),
    header(doc) {
      const btn = (label: string, child: Node | string, cls = 'ut-pdf-btn'): HTMLButtonElement =>
        el(doc, 'button', { type: 'button', class: cls, 'aria-label': label, title: label }, child);
      const prev = btn('Página anterior', icon(doc, 'voltarPalavra'));
      const next = btn('Próxima página', icon(doc, 'avancarPalavra'));
      const input = el(doc, 'input', {
        type: 'text', inputmode: 'numeric', class: 'ut-pdf-page-input', value: '1', autocomplete: 'off',
        'aria-label': `Página, de ${count}`, size: String(Math.max(2, String(count).length)),
      });
      const of = el(doc, 'span', { class: 'ut-pdf-of', 'aria-hidden': 'true' }, `de ${count}`);
      const zoomOut = btn('Diminuir o zoom', '−');
      const zoomIn = btn('Aumentar o zoom', '+');
      const zoomValue = el(doc, 'button', { type: 'button', class: 'ut-pdf-zoom-value', title: 'Voltar para 100%' }, '100%');
      parts = { prev, next, input, zoomOut, zoomIn, zoomValue };
      const open = el(doc, 'a', { class: 'ut-pdf-open', href: /^https?:/i.test(o.src) ? o.src : '#' }, OPEN_ORIGINAL_LABEL);
      open.addEventListener('click', (e) => {
        e.preventDefault();
        o.openOriginal();
      });
      return [
        el(doc, 'div', { class: 'ut-doc-title', title: o.name }, o.name),
        el(doc, 'div', { class: 'ut-pdf-nav', role: 'group', 'aria-label': 'Páginas' }, prev, input, of, next),
        el(doc, 'div', { class: 'ut-pdf-zoom', role: 'group', 'aria-label': 'Zoom' }, zoomOut, zoomValue, zoomIn),
        open,
      ];
    },
    mount(ctx) {
      return mountPages(ctx, o, parts);
    },
  };
}

function mountPages(ctx: SurfaceContext, o: PdfSurfaceOptions, parts: HeaderParts | null): SurfaceView {
  const { doc, scroller } = ctx;
  const win = (doc.defaultView ?? globalThis) as Window & typeof globalThis;
  const model = o.pdf.model;
  const count = o.pages.length;
  const container = el(doc, 'div', { class: 'ut-pdf-pages', lang: model.lang });
  const states: PageState[] = o.pages.map((_, p) => {
    const div = el(doc, 'div', { class: 'ut-pdf-page', 'data-page': String(p + 1) });
    container.appendChild(div);
    return { el: div, vp: null, canvas: null, layer: null, task: null, textLayer: null, spans: null, gen: 0, busy: false, failed: false };
  });
  /** Span da camada de texto → [página, item], para o duplo clique. */
  const spanIndex = new WeakMap<Element, [number, number]>();
  let destroyed = false;
  const widest = Math.max(1, ...o.pages.map((p) => p.widthPt));
  let zoom = initialZoom((win.innerWidth || 1024) - 64, widest);
  let shownPage = -1;

  // ---------------------------------------------------------------- tamanho das páginas

  function layout(): void {
    const scale = zoom * CSS_PER_PT;
    o.pages.forEach((pg, p) => {
      const st = states[p];
      st.failed = false;
      st.vp = pg.proxy.getViewport({ scale });
      st.el.style.setProperty('width', `${Math.floor(st.vp.width)}px`);
      st.el.style.setProperty('height', `${Math.floor(st.vp.height)}px`);
      // As variáveis que a camada de texto do pdf.js lê (setLayerDimensions e o tamanho da fonte).
      st.el.style.setProperty('--scale-factor', String(scale));
      st.el.style.setProperty('--total-scale-factor', String(scale));
      st.el.style.setProperty('--user-unit', '1');
      st.el.style.setProperty('--scale-round-x', '1px');
      st.el.style.setProperty('--scale-round-y', '1px');
    });
    if (parts) {
      parts.zoomValue.textContent = zoomLabel(zoom);
      parts.zoomValue.setAttribute('aria-label', `Zoom ${zoomLabel(zoom)}. Voltar para 100%`);
    }
  }

  /** Caixas das páginas no conteúdo que rola (px a partir do topo dele). */
  function boxes(): PageBox[] {
    const cr = scroller.getBoundingClientRect();
    const base = scroller.scrollTop - cr.top;
    return states.map((st) => {
      const r = st.el.getBoundingClientRect();
      return { top: r.top + base, height: r.height };
    });
  }

  // ---------------------------------------------------------------- desenho preguiçoso

  let updateScheduled = false;
  function scheduleUpdate(): void {
    if (updateScheduled || destroyed) return;
    updateScheduled = true;
    win.requestAnimationFrame(() => {
      updateScheduled = false;
      if (!destroyed) update();
    });
  }

  const queue: number[] = [];
  let drawing = false;

  function update(): void {
    const h = scroller.clientHeight || win.innerHeight || 800;
    const top = scroller.scrollTop;
    const bx = boxes();
    const center = top + h / 2;
    const near = pagesBetween(bx, top - NEAR_SCREENS * h, top + h + NEAR_SCREENS * h, center);
    const far = new Set(pagesBetween(bx, top - FAR_SCREENS * h, top + h + FAR_SCREENS * h, center));
    states.forEach((st, p) => {
      if (!far.has(p) && (st.canvas || st.busy)) release(p);
    });
    queue.length = 0;
    for (const p of near) if (!states[p].canvas && !states[p].busy && !states[p].failed) queue.push(p);
    void drain();
    const current = pageAt(bx, top + h / 3);
    if (current !== shownPage && current >= 0) {
      shownPage = current;
      if (parts && doc.activeElement !== parts.input) parts.input.value = String(current + 1);
      if (parts) {
        parts.prev.disabled = current <= 0;
        parts.next.disabled = current >= count - 1;
      }
    }
  }

  async function drain(): Promise<void> {
    if (drawing) return;
    drawing = true;
    try {
      while (queue.length && !destroyed) {
        const p = queue.shift() as number;
        if (!states[p].canvas && !states[p].busy && !states[p].failed) await draw(p);
      }
    } finally {
      drawing = false;
    }
  }

  async function draw(p: number): Promise<void> {
    const st = states[p];
    const pg = o.pages[p];
    const vp = st.vp;
    if (!vp) return;
    st.busy = true;
    const gen = ++st.gen;
    let textDone = false;
    try {
      // Primeiro a camada de texto (barata): a marca e o duplo clique já funcionam antes do canvas.
      const layer = el(doc, 'div', { class: 'textLayer' });
      st.layer = layer;
      st.el.appendChild(layer);
      const tl = new TextLayer({ textContentSource: pg.text, container: layer, viewport: vp });
      st.textLayer = tl;
      await tl.render();
      textDone = true;
      if (gen !== st.gen || destroyed) return;
      st.spans = tl.textDivs as HTMLElement[];
      st.spans.forEach((span, k) => spanIndex.set(span, [p, k]));
      paint();

      const out = outputScale(vp.width, vp.height, win.devicePixelRatio);
      const canvas = el(doc, 'canvas', { class: 'ut-pdf-canvas', 'aria-hidden': 'true' });
      canvas.width = Math.max(1, Math.floor(vp.width * out));
      canvas.height = Math.max(1, Math.floor(vp.height * out));
      st.canvas = canvas;
      st.el.insertBefore(canvas, layer);
      const context = canvas.getContext('2d');
      if (!context) return;
      // Fundo transparente: o papel é a cor da caixa da página (branco, ou o papel do Noite).
      const task = pg.proxy.render({
        canvasContext: context, canvas, viewport: vp, background: 'rgba(0,0,0,0)',
        transform: out !== 1 ? [out, 0, 0, out, 0, 0] : undefined,
      });
      st.task = task;
      await task.promise;
    } catch {
      // Cancelado: a página saiu de perto ou o zoom mudou (o release subiu a geração), e ela volta a pedir depois.
      // Na mesma geração é falha de verdade. Se foi a camada de texto, a página é liberada (nada de camada órfã no
      // DOM) e fica marcada, para não entrar em laço; se foi o canvas, a camada de texto fica e a marca funciona.
      if (gen === st.gen && !destroyed && !textDone) {
        release(p);
        st.failed = true;
      }
    } finally {
      if (gen === st.gen) {
        st.busy = false;
        st.task = null;
      }
    }
  }

  function release(p: number): void {
    const st = states[p];
    st.gen++;
    st.busy = false;
    st.task?.cancel();
    st.task = null;
    st.textLayer?.cancel();
    st.textLayer = null;
    if (st.canvas) {
      // Zerar o canvas devolve a memória dele na hora, sem esperar o coletor.
      st.canvas.width = 0;
      st.canvas.height = 0;
      st.canvas.remove();
      st.canvas = null;
    }
    st.layer?.remove();
    st.layer = null;
    st.spans = null;
    o.pages[p].proxy.cleanup();
  }

  // ---------------------------------------------------------------- marca (CSS Custom Highlight API)

  const registry = (win.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights;
  const HighlightImpl = (win as unknown as { Highlight?: HighlightCtor }).Highlight;
  const wordHL = registry && HighlightImpl ? new HighlightImpl() : null;
  const sentenceHL = registry && HighlightImpl ? new HighlightImpl() : null;
  if (registry && wordHL && sentenceHL) {
    wordHL.priority = 2;
    sentenceHL.priority = 1;
    registry.set(WORD_HIGHLIGHT, wordHL);
    registry.set(SENTENCE_HIGHLIGHT, sentenceHL);
  }
  let curWord = -1;
  let curSentence = -1;
  let curBlock = -1;

  /** Range na camada de texto da página, do caractere `a` do item `ai` ao `b` do item `bi`; null sem a camada. */
  function range(p: number, ai: number, a: number, bi: number, b: number): Range | null {
    const spans = states[p]?.spans;
    const sa = spans?.[ai]?.firstChild;
    const sb = spans?.[bi]?.firstChild;
    if (!sa || !sb) return null;
    const r = doc.createRange();
    r.setStart(sa, Math.min(a, sa.textContent?.length ?? 0));
    r.setEnd(sb, Math.min(b, sb.textContent?.length ?? 0));
    return r;
  }

  function paint(): void {
    if (!wordHL || !sentenceHL) return;
    wordHL.clear();
    for (const s of o.pdf.wordSpans[curWord] ?? []) {
      const r = range(s.page, s.item, s.start, s.item, s.end);
      if (r) wordHL.add(r);
    }
    sentenceHL.clear();
    const sent = model.sentences[curSentence];
    if (!sent) return;
    // Uma faixa por item: do primeiro ao último caractere da frase nele. Uma faixa só, do começo ao fim da frase,
    // seguiria a ordem da camada (a do fluxo do PDF) e, num PDF que alterna as colunas linha a linha, pegaria as
    // linhas da outra coluna no meio.
    const parts = new Map<string, { page: number; item: number; start: number; end: number }>();
    for (let w = sent.firstWord; w <= sent.lastWord; w++) {
      for (const s of o.pdf.wordSpans[w] ?? []) {
        const key = `${s.page}|${s.item}`;
        const e = parts.get(key);
        if (!e) parts.set(key, { page: s.page, item: s.item, start: s.start, end: s.end });
        else {
          e.start = Math.min(e.start, s.start);
          e.end = Math.max(e.end, s.end);
        }
      }
    }
    for (const { page, item, start, end } of parts.values()) {
      const r = range(page, item, start, item, end);
      if (r) sentenceHL.add(r);
    }
  }

  const highlight: Highlighter = {
    get block() {
      return curBlock;
    },
    show(i) {
      const w = model.words[i];
      if (!w) return false;
      const changed = w.block !== curBlock;
      curBlock = w.block;
      curWord = i;
      curSentence = w.sentence;
      paint();
      return changed;
    },
  };

  // ---------------------------------------------------------------- posição da palavra e duplo clique

  function wordRect(i: number): DOMRect | null {
    const s = o.pdf.wordSpans[i]?.[0];
    if (!s) return null;
    const st = states[s.page];
    const g = o.pages[s.page].geom[s.item];
    if (!st?.vp || !g || g.len <= 0) return null;
    const x0 = g.x + (g.w * s.start) / g.len;
    const x1 = g.x + (g.w * s.end) / g.len;
    const [ax, ay] = st.vp.convertToViewportPoint(x0, g.y - 0.25 * g.h);
    const [bx, by] = st.vp.convertToViewportPoint(x1, g.y + 0.85 * g.h);
    const r = st.el.getBoundingClientRect();
    return new DOMRect(r.left + Math.min(ax, bx), r.top + Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
  }

  function wordAt(e: MouseEvent): number | null {
    const t = e.target as Element | null;
    const span = t && typeof t.closest === 'function' ? t.closest('.textLayer span') : null;
    const at = span ? spanIndex.get(span) : undefined;
    if (!span || !at) return null;
    const [p, k] = at;
    let offset = 0;
    const d = doc as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    const pos = d.caretPositionFromPoint?.(e.clientX, e.clientY);
    if (pos && pos.offsetNode.parentNode === span) offset = pos.offset;
    else {
      const r = d.caretRangeFromPoint?.(e.clientX, e.clientY);
      if (r && r.startContainer.parentNode === span) offset = r.startOffset;
    }
    return wordAtItem(o.pdf, p, k, offset);
  }

  // ---------------------------------------------------------------- barra de cima: página e zoom

  function goToPage(n: number): void {
    const p = Math.min(count - 1, Math.max(0, n - 1));
    const b = boxes()[p];
    if (!b) return;
    ctx.detach();
    scroller.scrollTo({ top: Math.max(0, b.top - PAGE_GAP_PX), behavior: 'auto' });
    scheduleUpdate();
  }

  function setZoom(z: number): void {
    if (z === zoom || destroyed) return;
    // Fica no mesmo ponto da mesma página (se a tela segue a leitura, o relayout a recentraliza na palavra).
    const h = scroller.clientHeight || 0;
    const before = boxes();
    const mid = scroller.scrollTop + h / 2;
    const p = pageAt(before, mid);
    const frac = p >= 0 && before[p].height > 0 ? (mid - before[p].top) / before[p].height : 0;
    zoom = z;
    states.forEach((_, i) => release(i));
    layout();
    const after = boxes();
    if (p >= 0 && after[p]) scroller.scrollTo({ top: Math.max(0, after[p].top + frac * after[p].height - h / 2), behavior: 'auto' });
    ctx.relayout();
    scheduleUpdate();
  }

  if (parts) {
    const { prev, next, input, zoomIn, zoomOut, zoomValue } = parts;
    prev.addEventListener('click', () => goToPage(shownPage));
    next.addEventListener('click', () => goToPage(shownPage + 2));
    const commit = (): void => {
      const n = parsePageInput(input.value, count);
      if (n === null) input.value = String(shownPage + 1);
      else goToPage(n);
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
        input.select();
      } else if (e.key === 'Escape') {
        input.value = String(shownPage + 1);
      }
    });
    input.addEventListener('focus', () => input.select());
    input.addEventListener('blur', () => {
      input.value = String(shownPage + 1);
    });
    zoomIn.addEventListener('click', () => setZoom(stepZoom(zoom, 1)));
    zoomOut.addEventListener('click', () => setZoom(stepZoom(zoom, -1)));
    zoomValue.addEventListener('click', () => setZoom(1));
  }

  scroller.addEventListener('scroll', scheduleUpdate, { passive: true });
  win.addEventListener('resize', scheduleUpdate);
  layout();
  // O conteúdo entra no documento depois (a tela monta e só então põe a raiz no host): o primeiro desenho espera um quadro.
  scheduleUpdate();

  return {
    content: container,
    highlight,
    wordRect,
    blockRect: () => null,
    wordAt,
    applySettings(s: Settings) {
      const root = scroller.closest('.ut-root') as HTMLElement | null;
      const t = PDF_THEME[s.theme] ?? PDF_THEME.papel;
      root?.style.setProperty('--pdf-bg', t.bg);
      root?.style.setProperty('--pdf-paper', t.paper);
      root?.style.setProperty('--pdf-shadow', t.shadow);
    },
    destroy() {
      destroyed = true;
      scroller.removeEventListener('scroll', scheduleUpdate);
      win.removeEventListener('resize', scheduleUpdate);
      states.forEach((_, i) => release(i));
      registry?.delete(WORD_HIGHLIGHT);
      registry?.delete(SENTENCE_HIGHLIGHT);
    },
  };
}
