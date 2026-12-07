// Service worker (MV3). Listeners registrados síncronos no topo e nenhum estado em memória: o
// Chrome derruba o worker quando ocioso. Só importa library.ts e tipos — nada de DOM, Readability
// ou da tela, que inflariam este bundle.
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
  toListenResult,
  MAX_CONTENT_CHARS,
} from './core/library.ts';
import type { Article, Message, MessageResult } from './core/types.ts';

const EXTRACT_GLOBAL = '__undertoneExtract';
const LISTEN_GLOBAL = '__undertoneListen';
const BADGE_MS = 4_000;

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  const msg = parseMessage(raw);
  if (!msg || !isTrustedSender(sender, chrome.runtime.id, msg)) {
    sendResponse({ ok: false, error: REJECTED } satisfies MessageResult);
    return false;
  }
  void handle(msg).then(sendResponse);
  return true; // resposta assíncrona: o canal fica aberto até o sendResponse
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'listen-here' && command !== 'open-reader') return;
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
    switch (msg.type) {
      case 'listen-here':
        return await listenHere(msg.tabId);
      case 'open-reader':
        return await openReader(msg.tabId);
      case 'open-article':
        return await saveAndOpen(msg.article);
    }
  } catch {
    return { ok: false, error: STORE_FAILED };
  }
}

async function listenHere(tabId: number): Promise<MessageResult> {
  if (await isReaderTab(tabId)) return { ok: false, error: ALREADY_OPEN };
  try {
    return toListenResult(await injectAndRead(tabId, 'content.js', LISTEN_GLOBAL));
  } catch (err) {
    return { ok: false, error: injectionErrorMessage(err) };
  }
}

async function openReader(tabId: number): Promise<MessageResult> {
  if (await isReaderTab(tabId)) return { ok: false, error: ALREADY_OPEN };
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
    // Se a global for Promise (content.js), o Chrome espera ela resolver.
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

/** L15: popup ou atalho na própria reader.html. */
async function isReaderTab(tabId: number): Promise<boolean> {
  try {
    const tab = await chrome.tabs.get(tabId);
    return isReaderPage(tab.url ?? tab.pendingUrl, chrome.runtime.getURL('reader.html'));
  } catch {
    return false; // aba sumiu: o executeScript seguinte dá a mensagem
  }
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
    const title = chrome.runtime.getManifest().action?.default_title ?? 'Undertone';
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    chrome.action.setTitle({ tabId, title }).catch(() => {});
  }, BADGE_MS);
}
