import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildModel } from './model.ts';
import { renderArticle } from './render.ts';
import type { RenderMeta } from './render.ts';
import { extractArticle } from './extract.ts';
import { FIXTURES, installDomParser, makeArticle, pageDocument } from './test-dom.ts';
import type { Article, ReadingModel } from './types.ts';

installDomParser();

const META = { byline: 'Jane Roe', siteName: 'example.com', minutes: 3 };

function render(model: ReadingModel, meta: RenderMeta = META) {
  const doc = pageDocument('<!DOCTYPE html><html><body><main></main></body></html>');
  const container = doc.querySelector('main') as HTMLElement;
  const out = renderArticle(doc, model, container, meta);
  return { doc, container, out };
}

function renderHtml(html: string, over: Partial<Article> = {}) {
  const model = buildModel(makeArticle(html, over));
  return { model, ...render(model) };
}

/** Todos os elementos abaixo de `root`, sem TreeWalker (o Node não tem). */
function allElements(root: Element): Element[] {
  const out: Element[] = [];
  const visit = (n: Node) => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === 1) {
        out.push(c as Element);
        visit(c);
      }
    }
  };
  visit(root);
  return out;
}

function textNodes(root: Node): Node[] {
  const out: Node[] = [];
  const visit = (n: Node) => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === 3) out.push(c);
      else if (c.nodeType === 1) visit(c);
    }
  };
  visit(root);
  return out;
}

function checkRender(model: ReadingModel, name: string, strictGlue: boolean): void {
  const { out } = render(model);
  assert.equal(out.blockEls.length, model.blocks.length, name);
  assert.equal(out.sentenceEls.length, model.sentences.length, name);
  assert.equal(out.wordEls.length, model.words.length, name);
  out.wordEls.forEach((el, i) => {
    assert.equal(el.dataset.w, String(i), `${name}: data-w`);
    assert.equal(el.className, 'ut-w');
    const w = model.words[i];
    assert.equal(el.textContent, model.blocks[w.block].text.slice(w.start, w.end));
  });
  out.sentenceEls.forEach((el, i) => assert.equal(el.getAttribute('data-s'), String(i), `${name}: data-s`));
  model.blocks.forEach((b, bi) => {
    const el = out.blockEls[bi];
    assert.ok(el.classList.contains('ut-b'), `${name}: .ut-b`);
    if (b.kind !== 'image') assert.equal(el.textContent, b.text, `${name}: texto do bloco ${bi}`);
  });
  if (strictGlue) {
    for (const s of out.sentenceEls) {
      for (const t of textNodes(s)) {
        const parent = t.parentNode as Element;
        if (parent.className !== 'ut-w') assert.match(t.nodeValue ?? '', /^\s+$/, `${name}: pontuação solta "${t.nodeValue}"`);
      }
    }
  }
}

test('palavras, frases e texto dos blocos batem com o modelo em todas as fixtures', () => {
  for (const [name, html] of Object.entries(FIXTURES)) {
    // a "sujeira" tem um travessão isolado entre espaços: ele fica fora das palavras (ver model.ts)
    checkRender(buildModel(makeArticle(html)), name, name !== 'sujeira');
  }
});

test('artigo extraído de uma página passa pelo modelo e pelo render inteiro', () => {
  const para =
    'Rain fell on the city all night, and by morning the streets were rivers. "We have never seen this," ' +
    'said one shopkeeper; another shrugged. The forecast, which had promised sun, was wrong again.';
  const page = `<!DOCTYPE html><html lang="en-US"><head><title>Rain</title></head><body><article><h1>Rain</h1>
    ${Array.from({ length: 4 }, () => `<p>${para}</p>`).join('')}<ul><li>Stay home.</li></ul></article></body></html>`;
  const r = extractArticle(pageDocument(page), 'https://weather.example.com/rain');
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const model = buildModel(r.article);
  assert.equal(model.lang, 'en-US');
  assert.equal(model.blocks.filter((b) => b.kind === 'title').length, 1);
  assert.ok(!model.blocks.some((b) => b.kind === 'heading' && b.text === 'Rain'));
  checkRender(model, 'extraído', true);
});

test('pontuação gruda na palavra: "Hello," she said.', () => {
  const { out } = renderHtml('<p>"Hello," she said.</p>', { title: '' });
  assert.deepEqual(out.wordEls.map((w) => w.textContent), ['"Hello,"', 'she', 'said.']);
  const s = out.sentenceEls[0];
  assert.deepEqual(
    Array.from(s.childNodes).map((n) => (n.nodeType === 3 ? `#${n.nodeValue}` : n.textContent)),
    ['"Hello,"', '# ', 'she', '# ', 'said.'],
  );
});

test('tags e classes por tipo; meta logo depois do título', () => {
  const { container, out, model } = renderHtml(FIXTURES.estrutura);
  const tags = out.blockEls.map((el, i) => `${model.blocks[i].kind}:${el.tagName.toLowerCase()}.${el.className}`);
  assert.deepEqual(tags, [
    'title:h1.ut-b ut-title-block',
    'heading:h2.ut-b',
    'paragraph:p.ut-b',
    'item:p.ut-b ut-item',
    'item:p.ut-b ut-item',
    'quote:blockquote.ut-b',
    'quote:blockquote.ut-b',
    'image:figure.ut-b',
    'caption:p.ut-b ut-caption',
    'code:pre.ut-b',
    'code:pre.ut-b',
    'paragraph:p.ut-b',
    'heading:h3.ut-b',
    'heading:h4.ut-b',
    'paragraph:p.ut-b',
    'paragraph:p.ut-b',
  ]);
  const kids = Array.from(container.childNodes) as Element[];
  assert.equal(kids[0], out.blockEls[0]);
  assert.equal(kids[1].className, 'ut-meta');
  assert.equal(kids[1].textContent, 'Jane Roe · example.com · 3 min');
  const img = out.blockEls[7].querySelector('img') as HTMLImageElement;
  assert.equal(img.getAttribute('src'), 'https://example.com/img/a.png');
  assert.equal(img.getAttribute('alt'), 'An image');
  assert.equal(img.getAttribute('loading'), 'lazy');
  assert.equal(img.getAttribute('referrerpolicy'), 'no-referrer');
  // blocos não falados não têm spans de frase/palavra
  assert.equal(out.blockEls[9].querySelector('.ut-s'), null);
  assert.equal(out.blockEls[9].textContent, '  code  line\n  second');
});

test('meta sem as partes ausentes', () => {
  const model = buildModel(makeArticle('<p>Hi there.</p>'));
  const meta = (byline: string | null, siteName: string | null): string | null =>
    (render(model, { byline, siteName, minutes: 1 }).container.querySelector('.ut-meta') as Element).textContent;
  assert.equal(meta(null, 'site.org'), 'site.org · 1 min');
  assert.equal(meta('Ann', null), 'Ann · 1 min');
  assert.equal(meta(null, '  '), '1 min');
});

test('bloco falado sem palavras (L2) sai como texto simples', () => {
  const { out } = renderHtml('<p>***</p>', { title: '' });
  assert.equal(out.blockEls[0].textContent, '***');
  assert.equal(out.blockEls[0].childNodes.length, 1);
  assert.equal(out.blockEls[0].firstChild?.nodeType, 3);
});

test('XSS: nada do artigo vira elemento, atributo on* ou src fora de http(s)', () => {
  const html =
    '<p>Safe <img src=x onerror="alert(1)"> text &lt;b&gt;x&lt;/b&gt; end.</p>' +
    '<script>alert(2)</script><p onclick="alert(3)">Click <a href="javascript:alert(4)" onmouseover="x()">me</a>.</p>' +
    '<img src="javascript:alert(5)"><img src="data:text/html,x"><svg onload="alert(6)"></svg>';
  const { container, model } = renderHtml(html, { title: '<img src=y onerror=alert(7)>' });
  const els = allElements(container);
  for (const el of els) {
    for (const attr of Array.from(el.attributes)) assert.doesNotMatch(attr.name, /^on/i, `${el.tagName} ${attr.name}`);
    const tag = el.tagName.toLowerCase();
    assert.ok(['h1', 'p', 'span', 'figure', 'img'].includes(tag), `elemento inesperado ${tag}`);
  }
  for (const img of els.filter((e) => e.tagName.toLowerCase() === 'img')) {
    assert.match(img.getAttribute('src') ?? '', /^https?:\/\//);
  }
  assert.equal(container.querySelector('script, b, a, svg'), null);
  assert.equal(model.blocks[0].text, '<img src=y onerror=alert(7)>');
  assert.ok((container.textContent ?? '').includes('text <b>x</b> end.'));
  assert.ok(!(container.textContent ?? '').includes('alert(2)'));
});

test('o render confere o src de novo, mesmo se o modelo vier adulterado', () => {
  const model: ReadingModel = {
    lang: 'en',
    blocks: [
      { kind: 'image', level: 0, text: '', src: 'javascript:alert(1)', alt: 'x', spoken: false, firstSentence: 0, sentenceCount: 0, firstWord: 0, wordCount: 0 },
      { kind: 'image', level: 0, text: '', src: 'https://ok.example/a.png', alt: 'y', spoken: false, firstSentence: 0, sentenceCount: 0, firstWord: 0, wordCount: 0 },
    ],
    sentences: [],
    words: [],
  };
  const { out } = render(model);
  assert.equal(out.blockEls.length, 2);
  assert.equal(out.blockEls[0].querySelector('img'), null);
  assert.equal(out.blockEls[1].querySelector('img')?.getAttribute('src'), 'https://ok.example/a.png');
});

test('guarda: nenhum fonte de src/core injeta HTML (fora icons.ts e dom.ts)', () => {
  const dir = import.meta.dirname;
  const files = readdirSync(dir).filter(
    (f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'icons.ts' && f !== 'dom.ts',
  );
  assert.ok(files.includes('render.ts'));
  // Comentário que cita innerHTML (para dizer que não se usa) não conta: só o código.
  const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
  const sink = /\b(innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment)\b|document\.write/;
  const offenders = files.filter((f) => sink.test(code(readFileSync(join(dir, f), 'utf8'))));
  assert.deepEqual(offenders, []);
});

test('guarda: o filtro de comentário do guarda não esconde código', () => {
  const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
  const sink = /\b(innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment)\b|document\.write/;
  assert.equal(sink.test(code('// nada entra por innerHTML\nconst a = 1;')), false);
  assert.equal(sink.test(code('el.innerHTML = x; // comentário')), true);
  assert.equal(sink.test(code("const u = 'https://a.b'; el.innerHTML = x;")), true);
  assert.equal(sink.test(code('el.insertAdjacentHTML("beforeend", x);')), true);
});
