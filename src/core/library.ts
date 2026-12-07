// Guarda dos artigos em chrome.storage.local e a fronteira das mensagens do background.
// Sem DOM e sem `chrome` no topo: o background importa este arquivo, e os testes passam um
// storage falso. `chrome.storage.local` só se resolve dentro das funções, quando não vem área.
import type { Article, ExtractResult, Message, MessageResult } from './types.ts';

export const MAX_ARTICLES = 30;
export const MAX_CONTENT_CHARS = 2_000_000;

const MAX_URL_CHARS = 8_192;
const MAX_TITLE_CHARS = 5_000;
const MAX_META_CHARS = 1_000;
const MAX_LANG_CHARS = 64;

export const LIST_KEY = 'articles';
export const articleKey = (id: string): string => `article:${id}`;

// Textos que a pessoa vê.
export const INJECTION_ERROR = 'O Chrome não deixa extensões lerem esta página.';
export const NO_ARTICLE = 'Não encontrei um artigo nesta página.';
export const ALREADY_OPEN = 'Este artigo já está aberto no Undertone.';
export const ARTICLE_GONE = 'Este artigo não está mais guardado. Abra de novo a partir da página.';
export const TOO_BIG = 'Este artigo é grande demais para o Undertone guardar.';
export const STORE_FAILED = 'Não consegui guardar o artigo. Tente de novo.';
export const REJECTED = 'Mensagem recusada.';

/** Entrada da lista `articles`, da mais nova para a mais velha. A URL serve à troca do L6. */
export interface ListEntry {
  id: string;
  url: string;
}

type Area = chrome.storage.StorageArea;

function localArea(): Area {
  return chrome.storage.local;
}

// ---------------------------------------------------------------- validação

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function isHttpUrl(x: unknown): x is string {
  if (typeof x !== 'string' || x.length === 0 || x.length > MAX_URL_CHARS) return false;
  try {
    const u = new URL(x);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function isStringMax(x: unknown, max: number): x is string {
  return typeof x === 'string' && x.length <= max;
}

function isNullableString(x: unknown, max: number): x is string | null {
  return x === null || isStringMax(x, max);
}

/** Formato de Article, URL http(s) e tamanhos dentro dos limites. */
export function isArticle(x: unknown): x is Article {
  return (
    isRecord(x) &&
    isStringMax(x.id, 100) &&
    isHttpUrl(x.url) &&
    isStringMax(x.title, MAX_TITLE_CHARS) &&
    isNullableString(x.byline, MAX_META_CHARS) &&
    isNullableString(x.siteName, MAX_META_CHARS) &&
    isNullableString(x.lang, MAX_LANG_CHARS) &&
    isStringMax(x.contentHtml, MAX_CONTENT_CHARS) &&
    typeof x.savedAt === 'number' &&
    Number.isFinite(x.savedAt)
  );
}

/** Cópia só com os campos do contrato (propriedade a mais não atravessa a fronteira). */
function copyArticle(a: Article): Article {
  return {
    id: a.id,
    url: a.url,
    title: a.title,
    byline: a.byline,
    siteName: a.siteName,
    lang: a.lang,
    contentHtml: a.contentHtml,
    savedAt: a.savedAt,
  };
}

function isTabId(x: unknown): x is number {
  return typeof x === 'number' && Number.isInteger(x) && x >= 0;
}

/** Devolve uma mensagem nova e limpa, ou null se o formato não é o do contrato. */
export function parseMessage(x: unknown): Message | null {
  if (!isRecord(x)) return null;
  switch (x.type) {
    case 'listen-here':
    case 'open-reader':
      return isTabId(x.tabId) ? { type: x.type, tabId: x.tabId } : null;
    case 'open-article':
      return isArticle(x.article) ? { type: 'open-article', article: copyArticle(x.article) } : null;
    default:
      return null;
  }
}

/**
 * Só a própria extensão fala com o background. O popup não tem aba (e é página da extensão);
 * `open-article` vem do content script, que sempre tem aba.
 */
export function isTrustedSender(sender: chrome.runtime.MessageSender, runtimeId: string, msg: Message): boolean {
  if (!runtimeId || sender.id !== runtimeId) return false;
  if (msg.type === 'open-article') return sender.tab !== undefined;
  if (sender.tab !== undefined) return false;
  return typeof sender.url === 'string' && sender.url.startsWith(`chrome-extension://${runtimeId}/`);
}

/** Qualquer rejeição do executeScript (chrome://, Web Store, PDF, aba fechada) vira a mesma frase. */
export function injectionErrorMessage(_err: unknown): string {
  return INJECTION_ERROR;
}

/** `true` quando a aba já é a página do leitor (L15). */
export function isReaderPage(tabUrl: string | undefined, readerUrl: string): boolean {
  return typeof tabUrl === 'string' && tabUrl.startsWith(readerUrl);
}

/** Lê o que o extract.js deixou na global. Formato estranho vira "sem artigo". */
export function toExtractResult(x: unknown): ExtractResult {
  if (isRecord(x)) {
    if (x.ok === true && isRecord(x.article)) {
      if (typeof x.article.contentHtml === 'string' && x.article.contentHtml.length > MAX_CONTENT_CHARS) {
        return { ok: false, error: TOO_BIG };
      }
      if (isArticle(x.article)) return { ok: true, article: copyArticle(x.article) };
    }
    if (x.ok === false && isStringMax(x.error, MAX_META_CHARS) && x.error) return { ok: false, error: x.error };
  }
  return { ok: false, error: NO_ARTICLE };
}

/** Estado que o content.js deixa na global depois de cada injeção. */
export type ListenState = { ok: true; state: 'opened' | 'closed' } | { ok: false; error: string };

export function toListenResult(x: unknown): MessageResult {
  if (isRecord(x)) {
    if (x.ok === true && (x.state === 'opened' || x.state === 'closed')) return { ok: true };
    if (x.ok === false && isStringMax(x.error, MAX_META_CHARS) && x.error) return { ok: false, error: x.error };
  }
  return { ok: false, error: NO_ARTICLE };
}

// ---------------------------------------------------------------- armazenamento

function readList(raw: unknown): ListEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ListEntry[] = [];
  for (const e of raw) {
    if (isRecord(e) && typeof e.id === 'string' && e.id && typeof e.url === 'string' && !seen.has(e.id)) {
      seen.add(e.id);
      out.push({ id: e.id, url: e.url });
    }
  }
  return out;
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /quota/i.test(msg);
}

/**
 * Guarda com id novo (crypto.randomUUID) e savedAt de agora. A lista `articles` fica com no
 * máximo MAX_ARTICLES, da mais nova para a mais velha; a entrada antiga do mesmo URL sai (L6) e
 * toda entrada despejada leva junto a chave `article:<id>`. Erro de quota: despeja o mais antigo
 * e tenta de novo (L19); sem mais nada para despejar, a rejeição sobe.
 */
export async function storeArticle(a: Article, area?: Area): Promise<Article> {
  const store = area ?? localArea();
  const stored: Article = { ...copyArticle(a), id: crypto.randomUUID(), savedAt: Date.now() };
  const current = readList((await store.get(LIST_KEY))[LIST_KEY]);

  let list: ListEntry[] = [{ id: stored.id, url: stored.url }, ...current.filter((e) => e.url !== stored.url)];
  let evict: string[] = current.filter((e) => e.url === stored.url).map((e) => e.id);

  for (;;) {
    while (list.length > MAX_ARTICLES) evict.push(list.pop()!.id);
    if (evict.length > 0) {
      // Apaga antes de gravar: libera espaço para a tentativa e não deixa id órfão na lista.
      await store.remove(evict.map(articleKey));
      await store.set({ [LIST_KEY]: list.filter((e) => e.id !== stored.id) });
      evict = [];
    }
    try {
      await store.set({ [articleKey(stored.id)]: stored, [LIST_KEY]: list });
      return stored;
    } catch (err) {
      if (!isQuotaError(err) || list.length <= 1) throw err;
      evict.push(list.pop()!.id);
    }
  }
}

/** O artigo guardado, ou null se não existe, foi podado ou está num formato estranho. */
export async function loadArticle(id: string, area?: Area): Promise<Article | null> {
  if (!id) return null;
  const store = area ?? localArea();
  const key = articleKey(id);
  const value = (await store.get(key))[key];
  return isArticle(value) && value.id === id ? copyArticle(value) : null;
}
