import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  INJECTION_ERROR,
  LIST_KEY,
  MAX_ARTICLES,
  MAX_CONTENT_CHARS,
  NO_ARTICLE,
  TOO_BIG,
  articleKey,
  injectionErrorMessage,
  isArticle,
  isReaderPage,
  isTrustedSender,
  loadArticle,
  parseMessage,
  storeArticle,
  toExtractResult,
  toListenResult,
} from './library.ts';
import type { ListEntry } from './library.ts';
import type { Article, Message } from './types.ts';

// ---------------------------------------------------------------- storage falso

interface FakeArea {
  data: Map<string, unknown>;
  /** Quantas gravações de artigo ainda falham com erro de quota. */
  quotaFailures: number;
  /** Se definido, gravação de artigo falha por quota enquanto houver mais artigos que isto. */
  maxArticlesStored?: number;
  area: chrome.storage.StorageArea;
}

function fakeArea(initial: Record<string, unknown> = {}): FakeArea {
  const fake: FakeArea = { data: new Map(Object.entries(structuredClone(initial))), quotaFailures: 0, area: null! };
  const countArticles = () => [...fake.data.keys()].filter((k) => k.startsWith('article:')).length;
  const area = {
    async get(key: string) {
      return fake.data.has(key) ? { [key]: structuredClone(fake.data.get(key)) } : {};
    },
    async set(items: Record<string, unknown>) {
      const writesArticle = Object.keys(items).some((k) => k.startsWith('article:'));
      if (writesArticle) {
        if (fake.quotaFailures > 0) {
          fake.quotaFailures--;
          throw new Error('Resource::kQuotaBytes quota exceeded');
        }
        if (fake.maxArticlesStored !== undefined && countArticles() >= fake.maxArticlesStored) {
          throw new Error('QUOTA_BYTES quota exceeded');
        }
      }
      for (const [k, v] of Object.entries(items)) fake.data.set(k, structuredClone(v));
    },
    async remove(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) fake.data.delete(k);
    },
  };
  fake.area = area as unknown as chrome.storage.StorageArea;
  return fake;
}

function article(over: Partial<Article> = {}): Article {
  return {
    id: '',
    url: 'https://example.com/post',
    title: 'A title',
    byline: 'Someone',
    siteName: 'example.com',
    lang: 'en',
    contentHtml: '<p>Hello world.</p>',
    savedAt: 1,
    ...over,
  };
}

function list(fake: FakeArea): ListEntry[] {
  return fake.data.get(LIST_KEY) as ListEntry[];
}

function articleKeys(fake: FakeArea): string[] {
  return [...fake.data.keys()].filter((k) => k.startsWith('article:'));
}

// ---------------------------------------------------------------- storeArticle / loadArticle

describe('storeArticle', () => {
  it('gera id e savedAt, grava a chave e põe na frente da lista', async () => {
    const fake = fakeArea();
    const before = Date.now();
    const stored = await storeArticle(article({ id: 'ignorado', savedAt: 0 }), fake.area);
    assert.match(stored.id, /^[0-9a-f-]{36}$/);
    assert.notEqual(stored.id, 'ignorado');
    assert.ok(stored.savedAt >= before);
    assert.deepEqual(fake.data.get(articleKey(stored.id)), stored);
    assert.deepEqual(list(fake), [{ id: stored.id, url: stored.url }]);
  });

  it('não copia propriedade fora do contrato', async () => {
    const fake = fakeArea();
    const stored = await storeArticle({ ...article(), extra: 'x' } as Article, fake.area);
    assert.equal('extra' in (fake.data.get(articleKey(stored.id)) as object), false);
  });

  it('id novo a cada vez, mesmo para o mesmo artigo', async () => {
    const fake = fakeArea();
    const a = await storeArticle(article({ url: 'https://a.com/1' }), fake.area);
    const b = await storeArticle(article({ url: 'https://a.com/2' }), fake.area);
    assert.notEqual(a.id, b.id);
    assert.deepEqual(list(fake).map((e) => e.id), [b.id, a.id]);
  });

  it(`guarda no máximo ${MAX_ARTICLES} e apaga as chaves despejadas`, async () => {
    const fake = fakeArea();
    const ids: string[] = [];
    for (let i = 0; i < MAX_ARTICLES + 3; i++) {
      ids.push((await storeArticle(article({ url: `https://a.com/${i}` }), fake.area)).id);
    }
    assert.equal(list(fake).length, MAX_ARTICLES);
    assert.equal(articleKeys(fake).length, MAX_ARTICLES);
    for (const id of ids.slice(0, 3)) assert.equal(fake.data.has(articleKey(id)), false);
    assert.equal(list(fake)[0]!.id, ids.at(-1));
    assert.equal(list(fake).at(-1)!.id, ids[3]);
  });

  it('mesmo URL: tira a entrada antiga e apaga a chave dela (L6)', async () => {
    const fake = fakeArea();
    const old = await storeArticle(article({ url: 'https://a.com/x' }), fake.area);
    const other = await storeArticle(article({ url: 'https://a.com/y' }), fake.area);
    const again = await storeArticle(article({ url: 'https://a.com/x', title: 'Novo' }), fake.area);
    assert.notEqual(again.id, old.id);
    assert.equal(fake.data.has(articleKey(old.id)), false);
    assert.deepEqual(list(fake).map((e) => e.id), [again.id, other.id]);
  });

  it('quota: despeja o mais antigo e tenta de novo (L19)', async () => {
    const fake = fakeArea();
    const a = await storeArticle(article({ url: 'https://a.com/1' }), fake.area);
    const b = await storeArticle(article({ url: 'https://a.com/2' }), fake.area);
    const c = await storeArticle(article({ url: 'https://a.com/3' }), fake.area);
    fake.quotaFailures = 2;
    const d = await storeArticle(article({ url: 'https://a.com/4' }), fake.area);
    assert.deepEqual(list(fake).map((e) => e.id), [d.id, c.id]);
    assert.equal(fake.data.has(articleKey(a.id)), false);
    assert.equal(fake.data.has(articleKey(b.id)), false);
    assert.ok(fake.data.has(articleKey(d.id)));
  });

  it('quota sem nada para despejar: rejeita e não deixa o novo na lista', async () => {
    const fake = fakeArea();
    const a = await storeArticle(article({ url: 'https://a.com/1' }), fake.area);
    fake.maxArticlesStored = 0;
    await assert.rejects(storeArticle(article({ url: 'https://a.com/2' }), fake.area), /quota/);
    assert.equal(fake.data.has(articleKey(a.id)), false, 'o antigo foi despejado tentando abrir espaço');
    assert.deepEqual(list(fake), []);
    assert.deepEqual(articleKeys(fake), []);
  });

  it('erro que não é de quota sobe sem despejar nada', async () => {
    const fake = fakeArea();
    const a = await storeArticle(article({ url: 'https://a.com/1' }), fake.area);
    const area = { ...fake.area, set: async () => { throw new Error('disco cheio de outra coisa'); } };
    await assert.rejects(storeArticle(article({ url: 'https://a.com/2' }), area as chrome.storage.StorageArea), /outra coisa/);
    assert.ok(fake.data.has(articleKey(a.id)));
  });

  it('lista guardada em formato estranho é tratada como vazia', async () => {
    const fake = fakeArea({ [LIST_KEY]: 'lixo' });
    const a = await storeArticle(article(), fake.area);
    assert.deepEqual(list(fake), [{ id: a.id, url: a.url }]);
  });
});

describe('loadArticle', () => {
  it('devolve o guardado', async () => {
    const fake = fakeArea();
    const a = await storeArticle(article(), fake.area);
    assert.deepEqual(await loadArticle(a.id, fake.area), a);
  });

  it('inexistente, vazio ou podado: null', async () => {
    const fake = fakeArea();
    assert.equal(await loadArticle('nao-existe', fake.area), null);
    assert.equal(await loadArticle('', fake.area), null);
  });

  it('valor estranho ou de outro id: null', async () => {
    const fake = fakeArea({
      'article:x': { title: 'sem o resto' },
      'article:y': article({ id: 'z' }),
      'article:w': article({ id: 'w', url: 'javascript:alert(1)' }),
    });
    assert.equal(await loadArticle('x', fake.area), null);
    assert.equal(await loadArticle('y', fake.area), null);
    assert.equal(await loadArticle('w', fake.area), null);
  });
});

// ---------------------------------------------------------------- validação

describe('isArticle', () => {
  it('aceita o formato do contrato', () => {
    assert.equal(isArticle(article()), true);
    assert.equal(isArticle(article({ byline: null, siteName: null, lang: null })), true);
    assert.equal(isArticle(article({ url: 'http://a.com/' })), true);
  });

  it('recusa formato errado', () => {
    assert.equal(isArticle(null), false);
    assert.equal(isArticle('x'), false);
    assert.equal(isArticle([]), false);
    const { title: _t, ...semTitulo } = article();
    assert.equal(isArticle(semTitulo), false);
    assert.equal(isArticle({ ...article(), byline: 3 }), false);
    assert.equal(isArticle({ ...article(), savedAt: '1' }), false);
    assert.equal(isArticle({ ...article(), savedAt: Number.NaN }), false);
    assert.equal(isArticle({ ...article(), contentHtml: undefined }), false);
  });

  it('recusa URL que não é http(s)', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///c:/x', 'chrome://settings', 'nada', '']) {
      assert.equal(isArticle(article({ url })), false, url);
    }
  });

  it('recusa conteúdo gigante', () => {
    assert.equal(isArticle(article({ contentHtml: 'x'.repeat(MAX_CONTENT_CHARS) })), true);
    assert.equal(isArticle(article({ contentHtml: 'x'.repeat(MAX_CONTENT_CHARS + 1) })), false);
    assert.equal(isArticle(article({ title: 'x'.repeat(100_000) })), false);
  });
});

describe('parseMessage', () => {
  it('aceita as três mensagens e devolve cópia limpa', () => {
    assert.deepEqual(parseMessage({ type: 'listen-here', tabId: 7, extra: 1 }), { type: 'listen-here', tabId: 7 });
    assert.deepEqual(parseMessage({ type: 'open-reader', tabId: 0 }), { type: 'open-reader', tabId: 0 });
    const a = article();
    const parsed = parseMessage({ type: 'open-article', article: { ...a, extra: '<script>' } });
    assert.deepEqual(parsed, { type: 'open-article', article: a });
  });

  it('recusa tabId não numérico', () => {
    for (const tabId of ['7', null, undefined, 1.5, -1, Number.NaN, Infinity, {}]) {
      assert.equal(parseMessage({ type: 'listen-here', tabId }), null, String(tabId));
      assert.equal(parseMessage({ type: 'open-reader', tabId }), null, String(tabId));
    }
  });

  it('recusa tipo desconhecido e formato errado', () => {
    assert.equal(parseMessage({ type: 'apagar-tudo', tabId: 1 }), null);
    assert.equal(parseMessage({ tabId: 1 }), null);
    assert.equal(parseMessage(null), null);
    assert.equal(parseMessage('listen-here'), null);
    assert.equal(parseMessage([{ type: 'listen-here', tabId: 1 }]), null);
  });

  it('recusa open-article com url javascript: ou conteúdo gigante', () => {
    assert.equal(parseMessage({ type: 'open-article', article: article({ url: 'javascript:alert(1)' }) }), null);
    assert.equal(parseMessage({ type: 'open-article', article: article({ contentHtml: 'x'.repeat(MAX_CONTENT_CHARS + 1) }) }), null);
    assert.equal(parseMessage({ type: 'open-article' }), null);
  });
});

describe('isTrustedSender', () => {
  const RID = 'abcdefghijklmnop';
  const listen: Message = { type: 'listen-here', tabId: 1 };
  const open: Message = { type: 'open-reader', tabId: 1 };
  const openArticle: Message = { type: 'open-article', article: article() };
  const tab = { id: 1 } as chrome.tabs.Tab;
  const popup = { id: RID, url: `chrome-extension://${RID}/popup.html` };

  it('popup (sem aba) pode pedir listen-here e open-reader', () => {
    assert.equal(isTrustedSender(popup, RID, listen), true);
    assert.equal(isTrustedSender(popup, RID, open), true);
  });

  it('popup não manda open-article', () => {
    assert.equal(isTrustedSender(popup, RID, openArticle), false);
  });

  it('content script (com aba) só manda open-article', () => {
    const content = { id: RID, tab, url: 'https://example.com/post' };
    assert.equal(isTrustedSender(content, RID, openArticle), true);
    assert.equal(isTrustedSender(content, RID, listen), false);
    assert.equal(isTrustedSender(content, RID, open), false);
  });

  it('outra extensão ou sem id: recusa', () => {
    assert.equal(isTrustedSender({ ...popup, id: 'outra' }, RID, listen), false);
    assert.equal(isTrustedSender({ url: popup.url }, RID, listen), false);
    assert.equal(isTrustedSender({ id: 'outra', tab }, RID, openArticle), false);
    assert.equal(isTrustedSender({ id: '' }, '', listen), false);
  });

  it('sem aba mas fora das páginas da extensão: recusa', () => {
    assert.equal(isTrustedSender({ id: RID }, RID, listen), false);
    assert.equal(isTrustedSender({ id: RID, url: 'https://example.com/' }, RID, listen), false);
    assert.equal(isTrustedSender({ id: RID, url: 'chrome-extension://outra/popup.html' }, RID, listen), false);
  });
});

describe('injectionErrorMessage e leituras das globais', () => {
  it('qualquer rejeição vira a mesma frase', () => {
    for (const err of [new Error('Cannot access a chrome:// URL'), new Error('No tab with id: 5'), 'x', undefined, null]) {
      assert.equal(injectionErrorMessage(err), INJECTION_ERROR);
    }
    assert.equal(INJECTION_ERROR, 'O Chrome não deixa extensões lerem esta página.');
  });

  it('toExtractResult', () => {
    assert.deepEqual(toExtractResult({ ok: true, article: article() }), { ok: true, article: article() });
    assert.deepEqual(toExtractResult({ ok: false, error: 'Sem artigo.' }), { ok: false, error: 'Sem artigo.' });
    assert.deepEqual(toExtractResult(null), { ok: false, error: NO_ARTICLE });
    assert.deepEqual(toExtractResult({ ok: true, article: article({ url: 'javascript:x' }) }), { ok: false, error: NO_ARTICLE });
    assert.deepEqual(
      toExtractResult({ ok: true, article: article({ contentHtml: 'x'.repeat(MAX_CONTENT_CHARS + 1) }) }),
      { ok: false, error: TOO_BIG },
    );
  });

  it('toListenResult', () => {
    assert.deepEqual(toListenResult({ ok: true, state: 'opened' }), { ok: true });
    assert.deepEqual(toListenResult({ ok: true, state: 'closed' }), { ok: true });
    assert.deepEqual(toListenResult({ ok: false, error: 'Sem artigo.' }), { ok: false, error: 'Sem artigo.' });
    assert.deepEqual(toListenResult({ ok: true }), { ok: false, error: NO_ARTICLE });
    assert.deepEqual(toListenResult(null), { ok: false, error: NO_ARTICLE });
  });

  it('isReaderPage', () => {
    const reader = 'chrome-extension://abc/reader.html';
    assert.equal(isReaderPage(`${reader}#123`, reader), true);
    assert.equal(isReaderPage('https://example.com/reader.html', reader), false);
    assert.equal(isReaderPage(undefined, reader), false);
  });
});
