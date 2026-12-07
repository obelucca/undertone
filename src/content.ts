// Modo "Ouvir nesta página": injetado pelo background a cada pedido. Abre o leitor num shadow root
// por cima do site; injetado de novo com o leitor aberto, fecha (toggle).
//
// O estado vive em globais do mundo isolado da extensão (o site não as vê) porque cada injeção é
// um IIFE novo. `__undertoneListen` recebe uma Promise que SEMPRE resolve num ListenState: o
// background a lê com uma segunda injeção, e o Chrome espera a Promise devolvida pela `func`.
import { mountReader } from './core/app.ts';
import type { ReaderHandle } from './core/app.ts';
import { extractArticle } from './core/extract.ts';
import { fontFaceCss } from './core/fonts.ts';
import { MAX_CONTENT_CHARS, TOO_BIG } from './core/library.ts';
import type { ListenState } from './core/library.ts';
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

async function run(): Promise<ListenState> {
  try {
    // A checagem é síncrona: duas injeções seguidas não abrem dois leitores.
    const existing = g.__undertoneOverlay;
    if (existing) {
      existing.close();
      return { ok: true, state: 'closed' };
    }
    const result = extractArticle(document, location.href);
    if (!result.ok) return { ok: false, error: result.error };
    await openOverlay(result.article);
    return { ok: true, state: 'opened' };
  } catch {
    return { ok: false, error: OPEN_FAILED };
  }
}

async function openOverlay(article: Article): Promise<void> {
  installFonts();

  const host = document.createElement('undertone-reader');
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

  const unlockScroll = lockScroll();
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
    if (g.__undertoneOverlay === overlay) delete g.__undertoneOverlay;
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
  if (g.__undertoneFonts) return;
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

/** Trava o scroll de html e body; devolve a função que restaura o inline de antes. */
function lockScroll(): () => void {
  const els = [document.documentElement, document.body].filter((el): el is HTMLElement => el instanceof HTMLElement);
  const saved = els.map((el) => ({
    el,
    value: el.style.getPropertyValue('overflow'),
    priority: el.style.getPropertyPriority('overflow'),
  }));
  for (const el of els) el.style.setProperty('overflow', 'hidden', 'important');
  return () => {
    for (const s of saved) {
      if (s.value) s.el.style.setProperty('overflow', s.value, s.priority);
      else s.el.style.removeProperty('overflow');
    }
  };
}
