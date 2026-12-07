import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractArticle, NO_ARTICLE } from './extract.ts';
import { pageDocument } from './test-dom.ts';

const PARAGRAPH =
  'The river had been rising for three days before anyone in the valley thought to move the cattle. ' +
  'By the time the first barns flooded, the roads were already closed and the bridge was under water. ';

function page(body: string, lang = 'en-GB'): string {
  return `<!DOCTYPE html><html lang="${lang}"><head><title>Flood season | Valley Post</title></head>
<body><script>window.tracker = 1;</script>
<article><h1>Flood season</h1><p class="byline">By Jane Roe</p>${body}</article></body></html>`;
}

const LONG_BODY = Array.from({ length: 6 }, () => `<p>${PARAGRAPH}</p>`).join('');

test('extrai título, byline, site pelo hostname e lang do <html>', () => {
  const doc = pageDocument(page(LONG_BODY));
  const r = extractArticle(doc, 'https://news.example.org/2026/flood');
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const a = r.article;
  assert.ok(LONG_BODY.length > 600);
  assert.match(a.title, /Flood season/);
  assert.equal(a.byline, 'By Jane Roe');
  assert.equal(a.siteName, 'news.example.org');
  assert.equal(a.lang, 'en-GB');
  assert.equal(a.id, '');
  assert.equal(a.url, 'https://news.example.org/2026/flood');
  assert.ok(a.contentHtml.includes('river had been rising'));
  assert.ok(Math.abs(a.savedAt - Date.now()) < 5000);
});

test('roda sobre um clone: o documento original fica intacto', () => {
  const doc = pageDocument(page(LONG_BODY));
  const before = doc.documentElement.outerHTML;
  extractArticle(doc, 'https://news.example.org/2026/flood');
  assert.equal(doc.querySelectorAll('script').length, 1);
  assert.equal(doc.documentElement.outerHTML, before);
});

test('página curta não é artigo', () => {
  const doc = pageDocument(page('<p>Too short to read.</p>'));
  assert.deepEqual(extractArticle(doc, 'https://news.example.org/x'), { ok: false, error: NO_ARTICLE });
});

test('documento vazio e URL inválida não lançam', () => {
  assert.deepEqual(extractArticle(pageDocument(''), 'https://x.org/'), { ok: false, error: NO_ARTICLE });
  const r = extractArticle(pageDocument(page(LONG_BODY)), 'não é url');
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.article.siteName, null);
});
