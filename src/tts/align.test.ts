import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { alignPhonemes, exactTimes, spreadTimes, tokensPerWord } from './align.ts';
import { finishKitten, KITTEN_HOP, KITTEN_LEAD_S, KITTEN_ONSET_SHIFT_S, KITTEN_SAMPLE_RATE, KITTEN_TAIL_CUT, kittenTokens } from './kitten.ts';
import { phonemizeEnUs, splitPunctuation, type Phonemize } from './phonemes.ts';
import type { TtsWordSpan } from '../core/types.ts';

interface SpikePhrase {
  text: string;
  /** Os tokens como o kittentts os juntou (runs separados por espaço). */
  toks: string;
  ids: number[];
  duration: number[];
  nSamples: number;
}
const SPIKE: SpikePhrase[] = JSON.parse(readFileSync(new URL('./fixtures/kitten-spike.json', import.meta.url), 'utf8')).phrases;

/** Palavras como o modelo de leitura faz para estes textos: corridas sem espaço, pontuação colada. */
function spans(text: string): TtsWordSpan[] {
  return [...text.matchAll(/\S+/g)].map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
}

/**
 * Início de cada palavra fonética pelo método do spike (kitten-check.mjs), independente do align: soma as
 * durações até o primeiro token que não é espaço nem pontuação depois de um espaço.
 */
function spikeStarts(p: SpikePhrase): number[] {
  const out: number[] = [];
  let acc = p.duration[0];
  let prevSpace = true;
  const chars = [...p.toks];
  for (let k = 0; k < chars.length; k++) {
    const c = chars[k];
    if (prevSpace && c !== ' ' && !/[,.;:!?]/.test(c)) out.push(acc);
    prevSpace = c === ' ';
    acc += p.duration[k + 1];
  }
  return out;
}

describe('align com o fixture do spike (phonemizer de verdade)', () => {
  test('os ids saem iguais aos de referência nas 5 frases (o \w do Python)', async () => {
    for (const p of SPIKE) {
      const a = await alignPhonemes(p.text, spans(p.text), phonemizeEnUs);
      const t = kittenTokens(a.phonemes, a.owners);
      assert.deepEqual(t.ids, p.ids, p.text);
      assert.deepEqual(t.missing, []);
      assert.equal(t.owners.length, t.ids.length);
    }
  });

  test('frase 1 (166 durações): 1 para 1, Σ duração × 600 = amostras + 5000, inícios exatos e crescentes', async () => {
    const p = SPIKE[1];
    assert.equal(p.duration.length, 166);
    const words = spans(p.text);
    const a = await alignPhonemes(p.text, words, phonemizeEnUs);
    assert.ok(a.modes.every((m) => m === 'one-to-one'), a.modes.join());
    const t = kittenTokens(a.phonemes, a.owners);
    const samples = p.duration.map((d) => d * KITTEN_HOP);
    assert.equal(samples.reduce((x, y) => x + y, 0), p.nSamples + KITTEN_TAIL_CUT);
    const trim = samples[0] - KITTEN_LEAD_S * KITTEN_SAMPLE_RATE;
    const times = exactTimes(t.owners, samples, words.length, KITTEN_SAMPLE_RATE, trim);
    assert.equal(times.starts.length, words.length);
    assert.ok(Math.abs(times.starts[0] - KITTEN_LEAD_S) < 1e-9, 'o primeiro token fica a 120 ms do corte');
    for (let i = 1; i < words.length; i++) assert.ok(times.starts[i] > times.starts[i - 1], `início crescente em ${i}`);
    for (let i = 0; i < words.length; i++) assert.ok(times.ends[i] > times.starts[i]);
    // a mesma conta do spike, por outro caminho (a string de tokens dele)
    const ref = spikeStarts(p);
    assert.equal(ref.length, words.length);
    ref.forEach((frames, i) => assert.ok(Math.abs(times.starts[i] - (frames * KITTEN_HOP - trim) / KITTEN_SAMPLE_RATE) < 1e-9, `palavra ${i}`));
  });

  test('frase com número: "2024," vira 4 palavras fonéticas da mesma palavra (agrupado)', async () => {
    const p = SPIKE[2];
    const words = spans(p.text);
    const a = await alignPhonemes(p.text, words, phonemizeEnUs);
    assert.deepEqual(a.modes, ['one-to-one', 'grouped', 'one-to-one']);
    const iNum = words.findIndex((w) => p.text.slice(w.start, w.end) === '2024,');
    const t = kittenTokens(a.phonemes, a.owners);
    const samples = p.duration.map((d) => d * KITTEN_HOP);
    const times = exactTimes(t.owners, samples, words.length, KITTEN_SAMPLE_RATE, 0);
    // as 4 palavras fonéticas do número ficam dentro dele: o número dura mais que as vizinhas curtas
    assert.ok(times.ends[iNum] - times.starts[iNum] > 1, `2024 dura ${(times.ends[iNum] - times.starts[iNum]).toFixed(2)} s`);
    assert.ok(times.starts[iNum + 1] >= times.ends[iNum]);
    const ref = spikeStarts(p);
    // a referência conta 4 inícios para o número: a palavra seguinte é a referência 4 adiante
    assert.equal(ref.length, words.length + 3);
    assert.ok(Math.abs(times.starts[iNum] - (ref[iNum] * KITTEN_HOP) / KITTEN_SAMPLE_RATE) < 1e-9);
    assert.ok(Math.abs(times.starts[iNum + 1] - (ref[iNum + 4] * KITTEN_HOP) / KITTEN_SAMPLE_RATE) < 1e-9);
  });
});

describe('marca combinante (o n̩ silábico de "kitten" e "button")', () => {
  test('o U+0329 vira um run sozinho, depois de um espaço, como no \w do Python, e é da mesma palavra', async () => {
    const p = SPIKE.find((x) => x.text.includes('button'))!;
    assert.ok(p.toks.includes('n ̩'), p.toks);
    const words = spans(p.text);
    const a = await alignPhonemes(p.text, words, phonemizeEnUs);
    const t = kittenTokens(a.phonemes, a.owners);
    assert.deepEqual(t.ids, p.ids);
    const mark = t.ids.indexOf(175);
    assert.ok(mark > 0, 'o id do U+0329');
    assert.equal(t.ids[mark - 1], 16, 'um espaço antes');
    const kitten = words.findIndex((w) => p.text.slice(w.start, w.end) === 'kitten');
    assert.equal(t.owners[mark], kitten, 'o U+0329 é da palavra');
    assert.equal(t.owners[mark - 1], -1, 'o espaço não é de ninguém');
    const samples = p.duration.map((d) => d * KITTEN_HOP);
    assert.equal(samples.reduce((x, y) => x + y, 0), p.nSamples + KITTEN_TAIL_CUT, 'Σ duração × 600 confere com estes ids');
  });
});

describe('alignPhonemes: os três caminhos', () => {
  /** Fonemizador falso: cada palavra vira o texto em maiúsculas; as frases vêm de um dicionário. */
  const fake = (table: Record<string, string>): Phonemize => async (t) => table[t] ?? t.toUpperCase();

  test('1 para 1: cada palavra fonética é da palavra na mesma posição; pontuação é de ninguém', async () => {
    const text = 'One two, three.';
    const a = await alignPhonemes(text, spans(text), fake({}));
    assert.equal(a.phonemes, 'ONE TWO , THREE .');
    assert.deepEqual(a.modes, ['one-to-one', 'one-to-one']);
    const owner = (s: string) => a.owners[a.phonemes.indexOf(s)];
    assert.equal(owner('ONE'), 0);
    assert.equal(owner('TWO'), 1);
    assert.equal(owner('THREE'), 2);
    assert.equal(owner(','), -1);
    assert.equal(a.owners.length, a.phonemes.length);
  });

  test('agrupado: contagem por palavra soma o total da parte', async () => {
    const text = 'in 1990 now';
    const a = await alignPhonemes(text, spans(text), fake({ 'in 1990 now': 'IN NINE TEEN NINETY NOW', '1990': 'NINE TEEN NINETY' }));
    assert.deepEqual(a.modes, ['grouped']);
    assert.equal(a.phonemes, 'IN NINE TEEN NINETY NOW');
    assert.equal(a.owners[a.phonemes.indexOf('TEEN')], 1);
    assert.equal(a.owners[a.phonemes.indexOf('NOW')], 2);
  });

  test('palavra por palavra: o espeak juntou duas palavras ("of the"), a parte é refeita por palavra', async () => {
    const text = 'all of the time';
    const a = await alignPhonemes(text, spans(text), fake({ 'all of the time': 'ALL OFTHE TIME' }));
    assert.deepEqual(a.modes, ['per-word']);
    assert.equal(a.phonemes, 'ALL OF THE TIME');
    assert.deepEqual([...'ALL OF THE TIME'].map((_, i) => a.owners[i]), [0, 0, 0, -1, 1, 1, -1, 2, 2, 2, -1, 3, 3, 3, 3]);
  });

  test('palavra partida pela pontuação ("3.5") tem fonemas nas duas partes; palavra só de pontuação fica sem', async () => {
    const text = 'about 3.5 — miles';
    const words = spans(text); // about, 3.5, —, miles
    const a = await alignPhonemes(text, words, fake({}));
    const t = exactTimes(kittenTokens(a.phonemes, a.owners).owners, new Array(200).fill(600), words.length, 24000, 0);
    const owners = new Set(a.owners);
    assert.ok(owners.has(1), 'o 3.5 tem fonemas');
    assert.ok(!owners.has(2), 'o travessão solto não tem');
    assert.equal(t.starts[2], t.ends[1], 'palavra sem token fica no fim da anterior');
  });

  test('com o espeak de verdade: "of the" junto cai no palavra por palavra e cada uma tem o seu fonema', async () => {
    const text = 'It took all of the time.';
    const a = await alignPhonemes(text, spans(text), phonemizeEnUs);
    assert.ok(a.modes.includes('per-word'), a.modes.join());
    const counts = tokensPerWord(a.owners, 6);
    assert.ok(counts.every((c) => c > 0), counts.join());
  });
});

test('splitPunctuation: partes de texto e de pontuação cobrindo o texto, sem parte vazia', () => {
  const text = 'Hi, there. "Yes" — ok';
  const parts = splitPunctuation(text);
  assert.equal(parts.map((p) => text.slice(p.start, p.end)).join(''), text);
  assert.deepEqual(parts.map((p) => p.kind), ['text', 'punct', 'text', 'punct', 'punct', 'text', 'punct', 'punct', 'text']);
  assert.ok(parts.every((p) => p.end > p.start));
});

describe('exactTimes e spreadTimes', () => {
  test('exactTimes: dono por token, corte inicial descontado, nunca negativo', () => {
    // pad(10) w0 w0 esp(1) w1 .(2) pad
    const owners = [-1, 0, 0, -1, 1, -1, -1];
    const samples = [10, 2, 3, 1, 4, 2, 1];
    const t = exactTimes(owners, samples, 2, 1, 8);
    assert.deepEqual(t.starts, [2, 8]);
    assert.deepEqual(t.ends, [7, 12]);
    const big = exactTimes(owners, samples, 2, 1, 50);
    assert.deepEqual(big.starts, [0, 0]);
  });

  test('spreadTimes: proporcional aos fonemas; sem fonema nenhum, partes iguais', () => {
    assert.deepEqual(spreadTimes([1, 3], 2), { starts: [0, 0.5], ends: [0.5, 2] });
    assert.deepEqual(spreadTimes([0, 0], 2), { starts: [0, 1], ends: [1, 2] });
    assert.deepEqual(spreadTimes([2], Number.NaN), { starts: [0], ends: [0] });
  });
});

describe('finishKitten (o pós-processamento, sem o modelo)', () => {
  test('frase 1 do spike: corta o silêncio deixando 120 ms, termina no fim (o corte das 5000 já passa dos 80 ms)', async () => {
    const p = SPIKE[1];
    const words = spans(p.text);
    const a = await alignPhonemes(p.text, words, phonemizeEnUs);
    const t = kittenTokens(a.phonemes, a.owners);
    const total = p.duration.reduce((x, y) => x + y, 0) * KITTEN_HOP;
    const wave = new Float32Array(total).map((_, i) => Math.sin(i / 7) * 0.3);
    const out = finishKitten(wave, p.duration.map((d) => BigInt(d)), t.owners, words.length);
    assert.equal(out.timing, 'exact');
    const trim = p.duration[0] * KITTEN_HOP - KITTEN_LEAD_S * KITTEN_SAMPLE_RATE;
    assert.equal(out.pcm.length, p.nSamples - trim);
    assert.ok(Math.abs(out.duration - out.pcm.length / 24000) < 1e-12);
    const raw = exactTimes(t.owners, p.duration.map((d) => d * KITTEN_HOP), words.length, KITTEN_SAMPLE_RATE, trim);
    assert.ok(Math.abs(out.starts[0] - (KITTEN_LEAD_S - KITTEN_ONSET_SHIFT_S)) < 1e-9, 'a primeira palavra: 120 ms do corte, menos os 50 ms do início acústico');
    for (let i = 1; i < words.length; i++) assert.ok(Math.abs(out.starts[i] - (raw.starts[i] - KITTEN_ONSET_SHIFT_S)) < 1e-9);
    assert.deepEqual(out.ends, raw.ends.map((e) => Math.min(e, out.duration)), 'os fins não mudam (só o último, no corte)');
    assert.ok(out.ends.every((e) => e <= out.duration));
    assert.equal(Math.abs(out.pcm[0]), 0, 'fade de entrada');
    assert.equal(out.pcm.buffer.byteLength, out.pcm.length * 4, 'buffer próprio, do tamanho certo (transferível)');
    assert.ok(out.rms > 0.15 && out.rms < 0.25 && out.peak <= 0.3 + 1e-6);
  });

  test('o fim corta 80 ms depois do último token do texto quando sobra mais que isso', () => {
    // pad 10 frames, w0 2 frames, "." 1 frame, … 10 frames, pad 10 frames: sobra muito depois do "."
    const durations = [10, 2, 1, 10, 10];
    const owners = [-1, 0, -1, -1, -1];
    const wave = new Float32Array(33 * KITTEN_HOP).fill(0.1);
    const out = finishKitten(wave, durations, owners, 1);
    const trim = 10 * KITTEN_HOP - KITTEN_LEAD_S * KITTEN_SAMPLE_RATE;
    assert.equal(out.pcm.length, 13 * KITTEN_HOP + 1920 - trim);
  });

  test('soma que não bate com a onda: tempos espalhados ("spread"), mas o pad inicial sai igual e a palavra começa depois dele', () => {
    // pad de 20 quadros (0,5 s): a onda tem 12 000 amostras a mais que a soma (a conferência falha)
    const durations = [20, 4, 4, 10, 10];
    const owners = [-1, 0, 1, -1, -1];
    const wave = new Float32Array(48 * KITTEN_HOP + 12_000).fill(0.1);
    const out = finishKitten(wave, durations, owners, 2);
    assert.equal(out.timing, 'spread');
    const trim = 20 * KITTEN_HOP - KITTEN_LEAD_S * KITTEN_SAMPLE_RATE;
    assert.equal(out.pcm.length, wave.length - KITTEN_TAIL_CUT - trim, 'o pad sai; o fim fica (sem a conferência não se sabe onde o texto acaba)');
    assert.ok(Math.abs(out.starts[0] - KITTEN_LEAD_S) < 1e-9, 'a primeira palavra depois do que sobrou do pad');
    assert.ok(out.starts[1] > out.starts[0] && out.ends[1] <= out.duration + 1e-9);
  });

  test('sem as durações: spread desde o começo, sem corte', () => {
    const wave = new Float32Array(10_000).fill(0.1);
    const out = finishKitten(wave, [], [-1, 0, -1], 1);
    assert.equal(out.timing, 'spread');
    assert.equal(out.pcm.length, 5000);
    assert.deepEqual(out.starts, [0]);
  });
});
