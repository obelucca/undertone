import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  BLOCK_GAP_S, ChunkCache, ChunkPlanner, chunkKey, GEN_FIXED_PRIOR_S, GenModel, RTF_INITIAL, HEAD_WORDS, MIN_CHUNK_WORDS, MIN_PIECE_WORDS, PIECE_MAX_CHARS, PIECE_MAX_WORDS, RAMP,
  SENTENCE_GAP_S, type CachedChunk, type WordRange,
} from './chunks.ts';
import { buildTestModel } from './narrator-test-helpers.ts';

const LONG_COMMAS =
  'The city council approved the new budget on Tuesday, after months of debate over how much money should go to schools, parks, and public transport, while critics said the plan ignored the poorest districts.';
const LONG_PLAIN = Array.from({ length: 20 }, (_, i) => `word${i}`).join(' ') + '.';

const model = buildTestModel([[LONG_COMMAS, 'Short one here.'], [LONG_PLAIN], ['Tiny.']], 'en', true);
const planner = new ChunkPlanner(model);
const text = (r: WordRange) => planner.request(r).text;
const size = (r: WordRange) => r.last - r.first + 1;

describe('peças fixas', () => {
  test('cobrem a frase em ordem, dentro dos limites, cortando depois da vírgula quando dá', () => {
    const s = model.sentences[0];
    const pieces = planner.pieces(0);
    assert.equal(pieces[0].first, s.firstWord);
    assert.equal(pieces[pieces.length - 1].last, s.lastWord);
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (i > 0) assert.equal(p.first, pieces[i - 1].last + 1, 'contíguas');
      assert.ok(size(p) <= PIECE_MAX_WORDS, `${size(p)} palavras`);
      assert.ok(text(p).length <= PIECE_MAX_CHARS, `${text(p).length} caracteres: ${text(p)}`);
      assert.ok(size(p) >= MIN_PIECE_WORDS);
    }
    const cutsAtComma = pieces.slice(0, -1).filter((p) => /,$/.test(text(p))).length;
    assert.ok(cutsAtComma >= pieces.length - 2, pieces.map(text).join(' | '));
  });

  test('estáveis: a mesma frase dá as mesmas peças (a chave do cache se repete)', () => {
    const again = new ChunkPlanner(model).pieces(0);
    assert.deepEqual(again, planner.pieces(0));
  });

  test('frase longa sem pontuação: peças equilibradas, sem sobra minúscula', () => {
    const pieces = planner.pieces(2);
    assert.deepEqual(pieces.map(size), [10, 10]);
  });

  test('frase curta: uma peça só', () => {
    assert.deepEqual(planner.pieces(1), [{ first: model.sentences[1].firstWord, last: model.sentences[1].lastWord }]);
    assert.equal(planner.pieces(3).length, 1);
  });
});

describe('cabeça e rampa', () => {
  test('cabeça: até 6 palavras, ou até a pontuação entre a 3ª e a 8ª', () => {
    const plain = model.sentences[2].firstWord;
    assert.equal(size(planner.head(plain)), HEAD_WORDS);
    // "...on Tuesday," é a 9ª palavra da frase: começando na 3ª ("council"), a vírgula é a 7ª
    const council = model.sentences[0].firstWord + 2;
    const h = planner.head(council);
    assert.match(text(h), /Tuesday,$/);
  });

  test('cabeça perto do fim da peça leva o resto (até 8 palavras)', () => {
    const p = planner.pieces(2)[0];
    const h = planner.head(p.last - 6);
    assert.equal(h.last, p.last);
  });

  test('rampa: cada trecho tem no máximo 1,3× o anterior (ou 6), dentro da peça, até voltar às peças fixas', () => {
    let r = planner.head(model.sentences[2].firstWord + 1);
    let prev = size(r);
    const seen: WordRange[] = [r];
    while (r.last + 1 < model.words.length) {
      const next = planner.next(r.last + 1, prev);
      assert.ok(size(next) <= Math.max(HEAD_WORDS, Math.floor(prev * RAMP)), `${size(next)} depois de ${prev}`);
      const piece = planner.pieceOf(next.first);
      assert.ok(next.last <= piece.last, 'não atravessa a peça');
      seen.push(next);
      prev = size(next);
      r = next;
    }
    // a frase seguinte começa numa peça inteira (chave estável)
    const tiny = seen[seen.length - 1];
    assert.deepEqual(tiny, planner.pieces(3)[0]);
  });

  test('começando numa peça que cabe no limite, o trecho é a peça', () => {
    const p = planner.pieces(0)[1];
    assert.deepEqual(planner.next(p.first, 20), p);
  });

  test('fit (o que a geração alcança) limita o trecho, nunca abaixo de 3 palavras', () => {
    const w = model.sentences[2].firstWord; // 20 palavras sem pontuação
    assert.ok(size(planner.next(w, 20, 4.7)) <= 4, 'fit 4,7: no máximo 4');
    assert.equal(size(planner.next(w, 20, 0.5)), MIN_CHUNK_WORDS, 'não alcança nem 1: fica no mínimo');
    assert.equal(size(planner.next(w, 20, -3)), MIN_CHUNK_WORDS);
    assert.deepEqual(planner.next(w, 20, Number.POSITIVE_INFINITY), planner.next(w, 20), 'sem limite: a rampa de sempre');
  });

  test('cabeça com menos de 3 palavras na peça entra na peça seguinte da frase; frase que acaba antes, não', () => {
    const p = planner.pieces(0)[0];
    const h = planner.head(p.last);
    assert.equal(h.first, p.last);
    assert.equal(size(h), 3);
    const s1 = model.sentences[1]; // "Short one here."
    assert.deepEqual(planner.head(s1.lastWord), { first: s1.lastWord, last: s1.lastWord }, 'a frase acaba nela');
  });
});

test('silêncio entre trechos: 0 na frase, 150 ms entre frases, 300 ms entre blocos', () => {
  const s0 = model.sentences[0];
  const s1 = model.sentences[1];
  const s2 = model.sentences[2];
  assert.equal(planner.gapBefore(s0.firstWord + 3, s0.firstWord + 4), 0);
  assert.equal(planner.gapBefore(s0.lastWord, s1.firstWord), SENTENCE_GAP_S);
  assert.equal(planner.gapBefore(s1.lastWord, s2.firstWord), BLOCK_GAP_S);
});

test('request: o texto do trecho e as palavras em offsets dele', () => {
  const r = { first: model.sentences[1].firstWord, last: model.sentences[1].lastWord };
  const req = planner.request(r);
  assert.equal(req.text, 'Short one here.');
  assert.deepEqual(req.words, [{ start: 0, end: 5 }, { start: 6, end: 9 }, { start: 10, end: 15 }]);
});

describe('ChunkCache', () => {
  const chunk = (first: number, last: number, samples: number, rate = 1): CachedChunk => ({
    voice: 'kitten-bella', rate, first, last, pcm: new Float32Array(samples), sampleRate: 24000,
    starts: [], ends: [], duration: samples / 24000, rms: 0.1, peak: 0.5,
  });

  test('LRU por bytes de PCM: o menos usado sai primeiro', () => {
    const c = new ChunkCache(4000 * 4 * 3);
    c.put(chunk(0, 5, 4000));
    c.put(chunk(6, 9, 4000));
    c.put(chunk(10, 12, 4000));
    assert.ok(c.get('kitten-bella', 1, 0, 5), 'usado: vai para o fim da fila');
    c.put(chunk(13, 20, 4000));
    assert.equal(c.size, 3);
    assert.equal(c.get('kitten-bella', 1, 6, 9), null, 'o mais velho sem uso saiu');
    assert.ok(c.get('kitten-bella', 1, 0, 5));
    assert.equal(c.totalBytes, 3 * 4000 * 4);
  });

  test('um trecho maior que o teto fica sozinho (o último nunca sai)', () => {
    const c = new ChunkCache(100);
    c.put(chunk(0, 1, 10));
    c.put(chunk(2, 3, 1000));
    assert.equal(c.size, 1);
    assert.ok(c.get('kitten-bella', 1, 2, 3));
  });

  test('containing e startingAt: pela palavra, o que vai mais longe; velocidade e voz separam', () => {
    const c = new ChunkCache();
    c.put(chunk(10, 15, 100));
    c.put(chunk(10, 20, 100));
    c.put(chunk(12, 30, 100, 1.2));
    assert.deepEqual([c.containing('kitten-bella', 1, 13)?.first, c.containing('kitten-bella', 1, 13)?.last], [10, 20]);
    assert.equal(c.containing('kitten-bella', 1.2, 13)?.last, 30);
    assert.equal(c.containing('piper-kristin', 1, 13), null);
    assert.equal(c.startingAt('kitten-bella', 1, 10)?.last, 20);
    assert.equal(c.startingAt('kitten-bella', 1, 11), null);
    c.clear();
    assert.equal(c.size, 0);
    assert.equal(c.totalBytes, 0);
  });

  test('chave: voz|rate|primeira-última', () => {
    assert.equal(chunkKey('kitten-bella', 0.9, 3, 9), 'kitten-bella|0.9|3-9');
  });
});

describe('GenModel', () => {
  test('começa na reta conservadora: 0,25 s + 1,4 × d', () => {
    const m = new GenModel();
    assert.ok(Math.abs(m.fixed - GEN_FIXED_PRIOR_S) < 1e-9 && Math.abs(m.rtf - RTF_INITIAL) < 1e-9);
    assert.ok(Math.abs(m.estimate(2) - (GEN_FIXED_PRIOR_S + 2 * RTF_INITIAL)) < 1e-9);
    assert.ok(Math.abs(m.durationFor(m.estimate(1.5)) - 1.5) < 1e-9);
  });

  test('aprende custo fixo e RTF de trechos de tamanhos variados (o Kitten do QA: 0,25 + 0,6 × d)', () => {
    const m = new GenModel();
    for (let i = 0; i < 40; i++) for (const d of [0.7, 1.1, 1.6, 2.0]) m.update(d, 0.25 + 0.6 * d);
    assert.ok(Math.abs(m.rtf - 0.6) < 0.01, `rtf ${m.rtf}`);
    assert.ok(Math.abs(m.fixed - 0.25) < 0.01, `fixo ${m.fixed}`);
  });

  test('motor proporcional (sem custo fixo): a estimativa acompanha', () => {
    const m = new GenModel();
    for (let i = 0; i < 40; i++) for (const d of [0.8, 1.5, 2.2]) m.update(d, d);
    assert.ok(Math.abs(m.estimate(2) - 2) < 0.05, `${m.estimate(2)}`);
  });

  test('trechos todos do mesmo tamanho: sem variância, o custo fixo fica o inicial', () => {
    const m = new GenModel();
    for (let i = 0; i < 40; i++) m.update(1, 0.85);
    assert.ok(Math.abs(m.fixed - GEN_FIXED_PRIOR_S) < 1e-4 && Math.abs(m.rtf - 0.6) < 1e-4);
  });

  test('medida estranha não entra', () => {
    const m = new GenModel();
    for (const [d, g] of [[0, 1], [1, 0], [Number.NaN, 1], [1, Number.POSITIVE_INFINITY], [-1, 1]]) m.update(d, g);
    assert.ok(Math.abs(m.rtf - RTF_INITIAL) < 1e-9);
  });
});
