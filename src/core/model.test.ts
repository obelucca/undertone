import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, MAX_SENTENCE_CHARS, normalizeSpace } from './model.ts';
import { FIXTURES, LONG, NO_PUNCT_LONG, installDomParser, makeArticle } from './test-dom.ts';
import type { ReadingModel } from './types.ts';

installDomParser();

function checkInvariants(m: ReadingModel, name: string): void {
  let sCursor = 0;
  let wCursor = 0;
  m.blocks.forEach((b, bi) => {
    const where = `${name} bloco ${bi}`;
    assert.equal(b.firstSentence, sCursor, `${where}: firstSentence contíguo`);
    assert.equal(b.firstWord, wCursor, `${where}: firstWord contíguo`);
    if (!b.spoken) {
      assert.equal(b.sentenceCount, 0, where);
      assert.equal(b.wordCount, 0, where);
    } else {
      assert.ok(b.wordCount > 0 && b.sentenceCount > 0, where);
    }
    for (let si = b.firstSentence; si < b.firstSentence + b.sentenceCount; si++) {
      const s = m.sentences[si];
      assert.equal(s.block, bi, where);
      assert.ok(s.end - s.start <= MAX_SENTENCE_CHARS, `${where}: frase ${si} com ${s.end - s.start}`);
      assert.ok(s.lastWord >= s.firstWord, `${where}: frase ${si} sem palavra`);
      assert.equal(s.firstWord, wCursor, `${where}: firstWord da frase ${si}`);
      assert.equal(b.text.slice(s.start, s.end).trim(), b.text.slice(s.start, s.end), `${where}: frase aparada`);
      for (let wi = s.firstWord; wi <= s.lastWord; wi++) {
        const w = m.words[wi];
        assert.equal(w.block, bi, where);
        assert.equal(w.sentence, si, where);
        assert.ok(w.start >= s.start && w.end <= s.end && w.end > w.start, `${where}: palavra ${wi} fora da frase`);
        assert.doesNotMatch(b.text.slice(w.start, w.end), /\s/, `${where}: palavra ${wi} com espaço`);
        if (wi > s.firstWord) assert.ok(w.start >= m.words[wi - 1].end, `${where}: palavras sobrepostas`);
      }
      wCursor = s.lastWord + 1;
    }
    sCursor += b.sentenceCount;
    assert.equal(b.firstWord + b.wordCount, wCursor, `${where}: wordCount`);
  });
  assert.equal(sCursor, m.sentences.length, `${name}: frases contíguas`);
  assert.equal(wCursor, m.words.length, `${name}: palavras contíguas`);
}

test('invariantes do modelo em todas as fixtures', () => {
  for (const [name, html] of Object.entries(FIXTURES)) {
    checkInvariants(buildModel(makeArticle(html)), name);
  }
});

test('título é o primeiro bloco e heading igual ao título nos 3 primeiros sai', () => {
  const m = buildModel(makeArticle('<h1>“A test article!”</h1><p>Body.</p><h2>A Test Article</h2>'));
  assert.equal(m.blocks[0].kind, 'title');
  assert.equal(m.blocks[0].level, 1);
  assert.equal(m.blocks[0].text, 'A Test Article');
  // o primeiro igual sai; o segundo fica (só um é descartado)
  assert.deepEqual(m.blocks.map((b) => b.kind), ['title', 'paragraph', 'heading']);
  const late = buildModel(makeArticle('<p>a.</p><p>b.</p><p>c.</p><h2>A Test Article</h2>'));
  assert.equal(late.blocks.at(-1)?.kind, 'heading');
});

test('tipos, níveis, herança (L1), tabela (L17), imagem (L3) e texto solto', () => {
  const m = buildModel(makeArticle(FIXTURES.estrutura));
  const got = m.blocks.map((b) => [b.kind, b.level, b.text]);
  assert.deepEqual(got, [
    ['title', 1, 'A Test Article'],
    ['heading', 2, 'Intro'],
    ['paragraph', 0, 'First emphasis and link.'],
    ['item', 0, 'One item.'],
    ['item', 0, 'Para in item.'],
    ['quote', 0, 'Quoted words.'],
    ['quote', 0, 'Loose quote text.'],
    ['image', 0, ''],
    ['caption', 0, 'The caption.'],
    ['code', 0, '  code  line\n  second'],
    ['code', 0, 'Name · Age\nAnn · 30'],
    ['paragraph', 0, 'Loose text between blocks.'],
    ['heading', 3, 'Sub'],
    ['heading', 4, 'Deep'],
    ['paragraph', 0, 'Term'],
    ['paragraph', 0, 'Definition.'],
  ]);
  const img = m.blocks[7];
  assert.equal(img.src, 'https://example.com/img/a.png');
  assert.equal(img.alt, 'An image');
  assert.equal(m.blocks.find((b) => b.kind === 'caption')?.spoken, false);
  assert.equal(m.blocks.find((b) => b.kind === 'code')?.spoken, false);
  const h1 = buildModel(makeArticle('<h1>Big</h1><h2>Two</h2><h6>Six</h6>', { title: '' }));
  assert.deepEqual(h1.blocks.map((b) => b.level), [2, 2, 4]);
});

test('imagem só http(s): javascript:, data: e sem src saem', () => {
  const m = buildModel(
    makeArticle(
      '<img src="javascript:alert(1)"><img src="data:image/png;base64,AAAA"><img><img src="//cdn.example.net/b.jpg"><img src="http://x.org/c.gif">',
      { title: '' },
    ),
  );
  assert.deepEqual(m.blocks.map((b) => b.src), ['https://cdn.example.net/b.jpg', 'http://x.org/c.gif']);
});

test('tags ignoradas não entram no texto', () => {
  const m = buildModel(
    makeArticle('<p>Keep <script>bad()</script><button>Click</button>this.</p><style>p{}</style><form><p>Form.</p></form><svg><text>svg</text></svg><noscript>ns</noscript><iframe>if</iframe>', { title: '' }),
  );
  assert.deepEqual(m.blocks.map((b) => b.text), ['Keep this.']);
});

test('normaliza NBSP, hífen suave e largura zero; bloco vazio sai; falado sem palavra (L2)', () => {
  assert.equal(normalizeSpace(' a\u00A0b\u00ADc\u200Bd\u200Ce\u200Df \n\t g '), 'a bcdef g');
  const m = buildModel(makeArticle(FIXTURES.sujeira, { title: '' }));
  assert.deepEqual(m.blocks.map((b) => b.text), ['A nonbreaking space.', '***', '— well-known word—word “quoted” (paren).']);
  const stars = m.blocks[1];
  assert.equal(stars.spoken, false);
  assert.equal(stars.sentenceCount, 0);
  assert.equal(stars.firstWord, m.blocks[0].firstWord + m.blocks[0].wordCount);
  assert.equal(stars.firstSentence, m.blocks[0].firstSentence + m.blocks[0].sentenceCount);
});

test('pontuação colada nas palavras', () => {
  const m = buildModel(makeArticle(FIXTURES.sujeira + FIXTURES.simples, { title: '' }));
  const texts = (bi: number) =>
    m.words.filter((w) => w.block === bi).map((w) => m.blocks[bi].text.slice(w.start, w.end));
  assert.deepEqual(texts(2), ['well-', 'known', 'word—', 'word', '“quoted”', '(paren).']);
  assert.deepEqual(texts(3), ['"Hello,"', 'she', 'said.', 'It', 'was', 'late.']);
});

test('frase longa: corta na pontuação entre 80 e 180, senão no último espaço', () => {
  const m = buildModel(makeArticle(FIXTURES.longas, { title: '' }));
  const pieces = m.sentences.map((s) => m.blocks[s.block].text.slice(s.start, s.end));
  assert.ok(LONG.length > MAX_SENTENCE_CHARS);
  const cut = LONG.indexOf('; it ran') + 1;
  assert.equal(pieces[0], LONG.slice(0, cut));
  assert.equal(pieces[1], LONG.slice(cut + 1) + '.');
  assert.equal(pieces[2], 'Short one.');
  // sem pontuação: corta no último espaço antes de 180
  const noPunct = pieces.slice(3);
  assert.equal(noPunct.join(' '), NO_PUNCT_LONG + '.');
  assert.ok(noPunct[0].length <= MAX_SENTENCE_CHARS && noPunct[0].length > MAX_SENTENCE_CHARS - 10);
  for (const p of pieces) assert.ok(p.length <= MAX_SENTENCE_CHARS);
});

test('lastWord é inclusivo (L5)', () => {
  const m = buildModel(makeArticle('<p>One two three.</p>', { title: '' }));
  assert.deepEqual(m.sentences, [{ block: 0, start: 0, end: 14, firstWord: 0, lastWord: 2 }]);
});

test('lang: aceito pelo Intl, senão "en"', () => {
  assert.equal(buildModel(makeArticle('<p>x.</p>', { lang: 'en-US' })).lang, 'en-US');
  assert.equal(buildModel(makeArticle('<p>x.</p>', { lang: 'pt_BR' })).lang, 'pt-BR');
  assert.equal(buildModel(makeArticle('<p>x.</p>', { lang: 'not a tag!' })).lang, 'en');
  assert.equal(buildModel(makeArticle('<p>x.</p>', { lang: null })).lang, 'en');
});

test('HTML inteiro (com <html><body>) também é percorrido', () => {
  const m = buildModel(makeArticle('<!DOCTYPE html><html><head><title>x</title></head><body><p>Body text.</p></body></html>', { title: '' }));
  assert.deepEqual(m.blocks.map((b) => b.text), ['Body text.']);
});
