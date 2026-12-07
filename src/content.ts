// Modo "Ouvir nesta página": injetado pelo background a cada pedido. Abre o leitor num shadow root
// por cima do site; injetado de novo com o leitor aberto, fecha (toggle).
//
// O estado vive em globais do mundo isolado da extensão (o site não as vê) porque cada injeção é
// um IIFE novo. `__undertoneListen` recebe uma Promise que SEMPRE resolve num ListenState: o
// background a lê (e apaga) com uma segunda injeção, e o Chrome espera a Promise devolvida pela `func`.
//
// O site não escreve nessas globais, mas um elemento dele com `id`/`name` igual aparece como
// propriedade nomeada da Window também no mundo isolado (DOM clobbering): por isso se leem só com
// Object.hasOwn, que não enxerga a cadeia de protótipos onde moram as propriedades nomeadas.
import { mountReader } from './core/app.ts';
import type { ReaderHandle } from './core/app.ts';
import { extractArticle } from './core/extract.ts';
import { fontFaceCss } from './core/fonts.ts';
import { MAX_CONTENT_CHARS, TOO_BIG, URL_TOO_LONG, articleUrl } from './core/library.ts';
import type { ListenState } from './core/library.ts';
import { lockScroll } from './core/scroll-lock.ts';
import type { Article, MessageResult } from './core/types.ts';

interface Overlay {
  close(): void;
}

interface UndertoneGlobals {
  __undertoneListen?: Promise<ListenState>;
  __undertoneOverlay?: Overlay;
  __undertoneFonts?: boolean;
}

const OPEN_FAILED = 'Não consegui abrir o leitor nesta página.';
const SEND_FAILED = 'Não consegui falar com o Undertone. Recarregue a página e tente de novo.';

const g = globalThis as UndertoneGlobals;
g.__undertoneListen = run();

/** Lê uma global nossa sem cair em propriedade nomeada do DOM do site. */
function own<K extends keyof UndertoneGlobals>(name: K): UndertoneGlobals[K] | undefined {
  return Object.hasOwn(globalThis, name) ? g[name] : undefined;
}

async function run(): Promise<ListenState> {
  try {
    // A checagem é síncrona: duas injeções seguidas não abrem dois leitores.
    const existing = own('__undertoneOverlay');
    if (existing) {
      existing.close();
      return { ok: true, state: 'closed' };
    }
    // URL gigante (history.replaceState do site) vira só origem + caminho; nem assim cabendo, recusa.
    const url = articleUrl(location.href);
    if (url === null) return { ok: false, error: URL_TOO_LONG };
    const result = extractArticle(document, url);
    if (!result.ok) return { ok: false, error: result.error };
    await openOverlay(result.article);
    return { ok: true, state: 'opened' };
  } catch {
    return { ok: false, error: OPEN_FAILED };
  }
}

async function openOverlay(article: Article): Promise<void> {
  installFonts();

  // `div`, e não um nome de elemento próprio: se o site registrasse esse nome com
  // customElements.define, o host nasceria custom element dele, e um attachInternals() no
  // construtor entregaria o shadow root fechado (ElementInternals.shadowRoot) ao site.
  const host = document.createElement('div');
  host.setAttribute('data-undertone-reader', '');
  // Inline com !important: resiste a `*{}` e `body>*{display:none}` do site. O `all` corta a
  // herança de fonte, cor e entrelinha do site para dentro do shadow root.
  const hostStyle: Array<[string, string]> = [
    ['all', 'initial'],
    ['position', 'fixed'],
    ['inset', '0'],
    ['z-index', '2147483647'],
    ['display', 'block'],
    ['visibility', 'visible'],
    ['opacity', '1'],
    ['pointer-events', 'auto'],
  ];
  for (const [prop, value] of hostStyle) host.style.setProperty(prop, value, 'important');
  const root = host.attachShadow({ mode: 'closed' });

  const unlockScroll = lockScroll(
    [document.documentElement, document.body].filter((el): el is HTMLElement => el instanceof HTMLElement).map((el) => el.style),
  );
  document.documentElement.appendChild(host);

  let handle: ReaderHandle | null = null;
  let closed = false;

  // `appDestroyed`: o app já se destruiu (×/Esc); senão a casca o destrói.
  const teardown = (appDestroyed: boolean): void => {
    if (closed) return;
    closed = true;
    if (!appDestroyed) handle?.destroy();
    host.remove();
    unlockScroll();
    if (own('__undertoneOverlay') === overlay) delete g.__undertoneOverlay;
  };
  const overlay: Overlay = { close: () => teardown(false) };
  g.__undertoneOverlay = overlay;

  // O app grava a posição antes de chamar (decisão do P0); aqui só se manda e se fecha.
  const onOpenExternal = async (): Promise<MessageResult> => {
    // O background recusaria a mensagem; melhor dizer o motivo.
    if (article.contentHtml.length > MAX_CONTENT_CHARS) return { ok: false, error: TOO_BIG };
    let res: MessageResult;
    try {
      res = toResult(await chrome.runtime.sendMessage({ type: 'open-article', article }));
    } catch {
      res = { ok: false, error: SEND_FAILED };
    }
    if (res.ok) overlay.close();
    return res;
  };

  try {
    handle = await mountReader(root, article, {
      mode: 'overlay',
      onClose: () => teardown(true),
      onOpenExternal,
    });
  } catch (err) {
    teardown(true);
    throw err;
  }
  // Fechado (nova injeção) enquanto o app montava: destrói agora.
  if (closed) handle.destroy();
}

function toResult(x: unknown): MessageResult {
  if (typeof x === 'object' && x !== null) {
    const r = x as { ok?: unknown; error?: unknown };
    if (r.ok === true) return { ok: true };
    if (r.ok === false && typeof r.error === 'string' && r.error) return { ok: false, error: r.error };
  }
  return { ok: false, error: SEND_FAILED };
}

/** @font-face mora no documento (o shadow root o ignora). Uma vez só por página. */
function installFonts(): void {
  if (own('__undertoneFonts') === true) return;
  const css = fontFaceCss(chrome.runtime.getURL('fonts/'));
  try {
    // Folha construída não passa pelo style-src da CSP do site.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  } catch {
    const style = document.createElement('style');
    style.setAttribute('data-undertone-fonts', '');
    style.textContent = css;
    (document.head ?? document.documentElement).appendChild(style);
  }
  g.__undertoneFonts = true;
}
