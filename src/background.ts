// Service worker (MV3). Listeners registrados síncronos no topo e nenhum estado em memória: o
// Chrome derruba o worker quando ocioso. Só importa library.ts, a música (music-host.ts, que guarda o
// estado no chrome.storage.session) e tipos — nada de DOM, Readability ou da tela, que inflariam este bundle.
import {
  ALREADY_OPEN,
  REJECTED,
  STORE_FAILED,
  TOO_BIG,
  injectionErrorMessage,
  isArticle,
  isReaderPage,
  isTrustedSender,
  parseMessage,
  storeArticle,
  toExtractResult,
  MAX_CONTENT_CHARS,
} from './core/library.ts';
import { MusicHost, type HostTab } from './core/music-host.ts';
import { MUSIC_FAILED, isReaderSender, parseMusicRequest, requestFrom } from './core/music-protocol.ts';
import {
  FILE_ORIGIN_PATTERN, PDF_ALREADY_OPEN, PDF_FILE_ACCESS, PDF_FILE_PERMISSION, isFileUrl, isPdfSource, pdfPageUrl, tabShowsPdf,
} from './core/pdf-source.ts';
import type { Article, Message, MessageResult } from './core/types.ts';

const EXTRACT_GLOBAL = '__undertoneExtract';
/** As páginas de leitor numa aba: a do artigo e a do PDF (as duas recebem música). */
const readerUrls = (): string[] => [chrome.runtime.getURL('reader.html'), chrome.runtime.getURL('pdf.html')];
const BADGE_MS = 4_000;

const music = new MusicHost({
  session: {
    get: (key) => chrome.storage.session.get(key),
    set: (items) => chrome.storage.session.set(items),
    remove: (key) => chrome.storage.session.remove(key),
  },
  getTab: async (tabId) => {
    try {
      const tab = await chrome.tabs.get(tabId);
      return tab.id === undefined ? null : { id: tab.id, url: tab.url ?? tab.pendingUrl, title: tab.title, discarded: tab.discarded };
    } catch {
      return null; // aba fechada
    }
  },
  isReader: (tab: HostTab) => readerUrls().some((u) => isReaderPage(tab.url, u)),
  getMediaStreamId: (opts) => chrome.tabCapture.getMediaStreamId(opts),
  // Difusão: todo leitor aberto recebe, e só o da aba `readerTabId` responde (music-bridge.ts).
  sendToReader: (cmd) => chrome.runtime.sendMessage(cmd),
  // Acorda um leitor descartado pela Economia de memória (não precisa da permissão "tabs").
  reloadTab: (tabId) => chrome.tabs.reload(tabId),
  hasHostPermission: (pattern) => chrome.permissions.contains({ origins: [pattern] }),
  // Só na aba da música, só no quadro principal, e só a pausa ou a retomada de tab-media.ts.
  runInTab: async (tabId, func, origin) => {
    const [first] = await chrome.scripting.executeScript({ target: { tabId }, func, args: [origin] });
    return first?.result ?? null;
  },
  // O controle do player (M3): o gancho do mediaSession no mundo da página e o resto no isolado (tab-control.ts).
  runScript: async (tabId, world, func, args) => {
    const [first] = await chrome.scripting.executeScript({
      target: { tabId },
      world,
      func: func as (...a: unknown[]) => unknown,
      args,
    } as chrome.scripting.ScriptInjection<unknown[], unknown>);
    return first?.result ?? null;
  },
  now: () => Date.now(),
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  const req = parseMusicRequest(raw);
  if (req) {
    // Cada pedido da música tem um remetente certo: o popup (sem aba) ou o leitor (reader.html numa aba).
    const fromPopup = requestFrom(req) === 'popup' && isTrustedSender(sender, chrome.runtime.id);
    const fromReader = requestFrom(req) === 'reader' && readerUrls().some((u) => isReaderSender(sender, chrome.runtime.id, u));
    if (!fromPopup && !fromReader) {
      sendResponse({ ok: false, error: REJECTED });
      return false;
    }
    void music
      .handle(req, fromReader ? sender.tab?.id : undefined)
      .catch(() => ({ ok: false, error: MUSIC_FAILED }))
      .then(sendResponse);
    return true;
  }
  const msg = parseMessage(raw);
  if (!msg || !isTrustedSender(sender, chrome.runtime.id)) {
    sendResponse({ ok: false, error: REJECTED } satisfies MessageResult);
    return false;
  }
  void handle(msg).then(sendResponse);
  return true; // resposta assíncrona: o canal fica aberto até o sendResponse
});

// A aba da música ou um leitor fechou; um leitor navegou; a aba da música foi para outro site (a URL só vem
// com a permissão do site; sem ela, a captura segue até a trilha acabar).
chrome.tabs.onRemoved.addListener((tabId) => {
  void music.tabRemoved(tabId).catch(() => {});
});
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading' || typeof info.url === 'string') void music.tabUpdated(tabId, info.url).catch(() => {});
});
// Descarte (Economia de memória): a aba fica na barra com outro id e sem documento (music-host.ts).
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  void music.tabReplaced(addedTabId, removedTabId).catch(() => {});
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'open-reader') return;
  void (async () => {
    const tabId = tab?.id ?? (await activeTabId());
    if (tabId === undefined) return;
    const res = await handle({ type: command, tabId });
    if (!res.ok) await flagError(tabId, res.error);
  })();
});

/** Nunca rejeita: todo erro vira MessageResult com a frase que a pessoa vê. */
async function handle(msg: Message): Promise<MessageResult> {
  try {
    return await openReader(msg.tabId);
  } catch {
    return { ok: false, error: STORE_FAILED };
  }
}

async function openReader(tabId: number): Promise<MessageResult> {
  const reader = await readerTab(tabId);
  if (reader) return { ok: false, error: reader === 'pdf' ? PDF_ALREADY_OPEN : ALREADY_OPEN };
  const pdf = await pdfOfTab(tabId);
  if (pdf) return openPdf(tabId, pdf);
  let value: unknown;
  try {
    value = await injectAndRead(tabId, 'extract.js', EXTRACT_GLOBAL);
  } catch (err) {
    return { ok: false, error: injectionErrorMessage(err) };
  }
  const result = toExtractResult(value);
  if (!result.ok) return result;
  return saveAndOpen(result.article);
}

async function saveAndOpen(article: Article): Promise<MessageResult> {
  if (article.contentHtml.length > MAX_CONTENT_CHARS) return { ok: false, error: TOO_BIG };
  if (!isArticle(article)) return { ok: false, error: STORE_FAILED };
  let stored: Article;
  try {
    stored = await storeArticle(article);
  } catch (err) {
    // Quota mesmo depois de despejar tudo: o artigo sozinho não cabe.
    return { ok: false, error: /quota/i.test(String(err)) ? TOO_BIG : STORE_FAILED };
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL(`reader.html#${stored.id}`) });
  return { ok: true };
}

/**
 * executeScript({files}) não devolve o valor do IIFE: o arquivo grava numa global do mundo
 * isolado e uma segunda injeção a lê. A global é zerada antes para não sobrar resultado velho, e a
 * leitura a apaga: o artigo (até 2 MB) não fica preso no mundo isolado da aba depois de lido.
 * Lê só propriedade própria: `<img name="__undertoneExtract">` do site aparece como propriedade
 * nomeada da Window (DOM clobbering) e seria devolvido no lugar de nada.
 * As `func` são serializadas: só usam os próprios argumentos.
 */
async function injectAndRead(tabId: number, file: string, globalName: string): Promise<unknown> {
  const target = { tabId };
  await chrome.scripting.executeScript({
    target,
    func: (name: string) => {
      delete (globalThis as Record<string, unknown>)[name];
    },
    args: [globalName],
  });
  await chrome.scripting.executeScript({ target, files: [file] });
  const [first] = await chrome.scripting.executeScript({
    target,
    func: (name: string) => {
      const scope = globalThis as Record<string, unknown>;
      if (!Object.hasOwn(scope, name)) return null;
      const value = scope[name];
      delete scope[name];
      return value ?? null;
    },
    args: [globalName],
  });
  return first?.result ?? null;
}

/** L15: popup ou atalho na própria reader.html (ou na pdf.html). */
async function readerTab(tabId: number): Promise<'article' | 'pdf' | null> {
  try {
    const tab = await chrome.tabs.get(tabId);
    const url = tab.url ?? tab.pendingUrl;
    if (isReaderPage(url, chrome.runtime.getURL('reader.html'))) return 'article';
    return isReaderPage(url, chrome.runtime.getURL('pdf.html')) ? 'pdf' : null;
  } catch {
    return null; // aba sumiu: o executeScript seguinte dá a mensagem
  }
}

/**
 * O endereço do PDF que a aba mostra, ou null. Pelo tipo do documento (o leitor do Chrome mostra o PDF com
 * document.contentType 'application/pdf'), perguntado à aba com o activeTab; o endereço terminar em .pdf só vale
 * quando o script não pode rodar (core/pdf-source.ts, tabShowsPdf).
 */
async function pdfOfTab(tabId: number): Promise<string | null> {
  let url: string | undefined;
  try {
    const tab = await chrome.tabs.get(tabId);
    url = tab.url ?? tab.pendingUrl;
  } catch {
    return null;
  }
  if (!isPdfSource(url)) return null;
  let type: string | null = null;
  try {
    const [first] = await chrome.scripting.executeScript({ target: { tabId }, func: () => document.contentType });
    type = typeof first?.result === 'string' ? first.result : null;
  } catch {
    type = null; // sem acesso à aba (file:// sem o acesso a arquivos, por exemplo): vale o endereço
  }
  return tabShowsPdf(url, type) ? url : null;
}

/**
 * Abre o leitor de PDF numa aba nova; ele pega os bytes da aba do PDF (core/pdf-source.ts). O PDF do computador
 * precisa do acesso a arquivos ligado e da permissão file:///* (que o popup pede no clique; pelo atalho não dá).
 */
async function openPdf(tabId: number, src: string): Promise<MessageResult> {
  if (isFileUrl(src)) {
    if (!(await chrome.extension.isAllowedFileSchemeAccess())) return { ok: false, error: PDF_FILE_ACCESS };
    if (!(await chrome.permissions.contains({ origins: [FILE_ORIGIN_PATTERN] }))) return { ok: false, error: PDF_FILE_PERMISSION };
  }
  await chrome.tabs.create({ url: pdfPageUrl(chrome.runtime.getURL('pdf.html'), src, tabId) });
  return { ok: true };
}

async function activeTabId(): Promise<number | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id;
}

/** L14: sem popup para mostrar o erro, o ícone ganha "!" e o título vira a mensagem, por 4 s. */
async function flagError(tabId: number, message: string): Promise<void> {
  try {
    await chrome.action.setBadgeText({ tabId, text: '!' });
    await chrome.action.setTitle({ tabId, title: message });
  } catch {
    return; // aba fechada
  }
  setTimeout(() => {
    // O manifesto guarda "__MSG_actionTitle__": o texto traduzido vem do chrome.i18n.
    const title = chrome.i18n?.getMessage('actionTitle') || 'Undertone';
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    chrome.action.setTitle({ tabId, title }).catch(() => {});
  }, BADGE_MS);
}
