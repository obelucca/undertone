import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { alignPhonemes } from './align.ts';
import type { EngineContext, Ort } from './engine.ts';
import { PIPER_FILES } from './files.ts';
import { phonemizerFor } from './phonemes.ts';
import {
  finishPiper, parsePiperConfig, PIPER_ALIGNMENT_OUTPUT, PIPER_AUDIO_OUTPUT, PIPER_DEFAULT_ESPEAK_VOICE, PIPER_HOP,
  PIPER_ONSET_SHIFT_S, PIPER_SAMPLE_RATE, PIPER_TAIL_S, PiperEngine, piperTokens,
} from './piper.ts';
import type { TtsWordSpan } from '../core/types.ts';

const BASE = 'chrome-extension://abc/';
const SR = PIPER_SAMPLE_RATE;

/** Palavras como o modelo de leitura faz para estes textos: corridas sem espaço, pontuação colada. */
function spans(text: string): TtsWordSpan[] {
  return [...text.matchAll(/\S+/g)].map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
}

/** Um phoneme_id_map pequeno: ^ 1, _ 0, $ 2, espaço 3, pontuação e letras minúsculas. */
function smallMap(): Record<string, number[]> {
  const map: Record<string, number[]> = { '^': [1], _: [0], $: [2], ' ': [3], '!': [4], ',': [8], '.': [10], ':': [11], ';': [12], '?': [13] };
  [...'abcdefghijklmnopqrstuvwxyz'].forEach((c, i) => { map[c] = [14 + i]; });
  map['ç'] = [40];
  map['̧'] = [140]; // a cedilha combinante (o ç em NFD é c + ̧)
  return map;
}

function configJson(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    audio: { sample_rate: SR, quality: 'medium' },
    espeak: { voice: 'en' },
    inference: { noise_scale: 0.667, length_scale: 1, noise_w: 0.8 },
    phoneme_id_map: smallMap(),
    ...over,
  };
}

const mapOf = (m: Record<string, number[]>) => new Map(Object.entries(m));

// ---------------------------------------------------------------- .onnx.json

describe('parsePiperConfig', () => {
  test('lê sample rate, phoneme_id_map, inference e a voz do espeak', () => {
    const c = parsePiperConfig(configJson());
    assert.equal(c.sampleRate, 22050);
    assert.deepEqual(c.idMap.get('^'), [1]);
    assert.equal(c.noiseScale, 0.667);
    assert.equal(c.lengthScale, 1);
    assert.equal(c.noiseW, 0.8);
    assert.equal(c.espeakVoice, 'en');
  });

  test('inference e espeak ausentes ou estranhos: os padrões do Piper', () => {
    const c = parsePiperConfig(configJson({ inference: { noise_scale: -1, length_scale: 'x' }, espeak: { voice: 'en us; rm' } }));
    assert.deepEqual([c.noiseScale, c.lengthScale, c.noiseW], [0.667, 1, 0.8]);
    assert.equal(c.espeakVoice, PIPER_DEFAULT_ESPEAK_VOICE);
    assert.equal(parsePiperConfig(configJson({ espeak: undefined })).espeakVoice, PIPER_DEFAULT_ESPEAK_VOICE);
  });

  test('ruído 0 vale (Piper determinístico); length_scale 0 não', () => {
    const c = parsePiperConfig(configJson({ inference: { noise_scale: 0, length_scale: 0, noise_w: 0 } }));
    assert.deepEqual([c.noiseScale, c.lengthScale, c.noiseW], [0, 1, 0]);
  });

  test('o que não serve lança com o nome do arquivo', () => {
    assert.throws(() => parsePiperConfig(null), /onnx\.json: não é um objeto/);
    assert.throws(() => parsePiperConfig(configJson({ audio: { sample_rate: 16000 } })), /sample_rate 16000, esperava 22050/);
    assert.throws(() => parsePiperConfig(configJson({ phoneme_id_map: 'x' })), /sem phoneme_id_map/);
    const noEos = smallMap();
    delete noEos.$;
    assert.throws(() => parsePiperConfig(configJson({ phoneme_id_map: noEos })), /sem "\$"/);
  });
});

// ---------------------------------------------------------------- ids

describe('piperTokens', () => {
  test('^ _ (fonema _)* $, pontuação colada na palavra e seguida de espaço, um dono por id', () => {
    // como o align.ts deixa: a pontuação solta entre espaços
    const ph = 'ab , cd .';
    const owners = [0, 0, -1, -1, -1, 1, 1, -1, -1];
    const t = piperTokens(ph, owners, mapOf(smallMap()));
    // ^ _ a _ b _ , _ ␠ _ c _ d _ . _ $
    assert.deepEqual(t.ids, [1, 0, 14, 0, 15, 0, 8, 0, 3, 0, 16, 0, 17, 0, 10, 0, 2]);
    assert.deepEqual(t.owners, [-1, -1, 0, 0, 0, 0, -1, -1, -1, -1, 1, 1, 1, 1, -1, -1, -1]);
    assert.equal(t.first, 2);
    assert.equal(t.last, 15, 'o _ depois do ponto final');
    assert.deepEqual(t.missing, []);
  });

  test('espaço só depois de , ; : (também no fim); depois de . ! ? no meio, a frase fecha e outra abre ($ ^ _)', () => {
    const map = mapOf(smallMap());
    const own = (s: string) => Array.from(s, () => 0);
    assert.deepEqual(piperTokens('ab ,', own('ab ,'), map).ids.slice(-5), [8, 0, 3, 0, 2]);
    assert.deepEqual(piperTokens('ab ?', own('ab ?'), map).ids.slice(-3), [13, 0, 2]);
    assert.deepEqual(piperTokens('ab', own('ab'), map).ids.slice(-3), [15, 0, 2]);
    // "ab. cd!" → ^ _ a _ b _ . _ $ ^ _ c _ d _ ! _ $ (como o piper_phonemize em "Yes. No.")
    const t = piperTokens('ab . cd !', [0, 0, -1, -1, -1, 1, 1, -1, -1], map);
    assert.deepEqual(t.ids, [1, 0, 14, 0, 15, 0, 10, 0, 2, 1, 0, 16, 0, 17, 0, 4, 0, 2]);
    assert.deepEqual(t.owners, [-1, -1, 0, 0, 0, 0, -1, -1, -1, -1, -1, 1, 1, 1, 1, -1, -1, -1]);
    assert.equal(t.last, 16);
  });

  test('o travessão vira ;, o resto fora das orações some (" ( ) …), e uma corrida dá uma só', () => {
    const map = mapOf(smallMap());
    for (const dash of ['—', '–']) {
      const t = piperTokens(`ab ${dash} cd`, [0, 0, -1, -1, -1, 1, 1], map);
      assert.deepEqual(t.ids, [1, 0, 14, 0, 15, 0, 12, 0, 3, 0, 16, 0, 17, 0, 2], dash);
    }
    // as reticências somem, mas (diferente do piper_phonemize, que cola "wˈeɪtðˈɛn") o espaço fica
    const t1 = piperTokens('ab … cd', [0, 0, -1, -1, -1, 1, 1], map);
    assert.deepEqual(t1.ids, [1, 0, 14, 0, 15, 0, 3, 0, 16, 0, 17, 0, 2]);
    assert.deepEqual(t1.missing, [], 'o que some não conta como faltando');
    const t2 = piperTokens('ab ?! cd', [0, 0, -1, -1, -1, -1, 1, 1], map);
    assert.deepEqual(t2.ids, [1, 0, 14, 0, 15, 0, 13, 0, 2, 1, 0, 16, 0, 17, 0, 2]);
    const t3 = piperTokens('ab ), cd', [0, 0, -1, -1, -1, -1, 1, 1], map);
    assert.deepEqual(t3.ids, [1, 0, 14, 0, 15, 0, 8, 0, 3, 0, 16, 0, 17, 0, 2]);
  });

  test('fonema em NFD (ç = c + ̧) e o que não está no mapa vai para missing', () => {
    const t = piperTokens('çé', [0, 0], mapOf(smallMap()));
    assert.deepEqual(t.ids, [1, 0, 16, 0, 140, 0, 18, 0, 2], 'ç → c, ̧ ; é → e (o acento combinante falta)');
    assert.deepEqual(t.missing, ['́']);
    assert.equal(t.owners.filter((o) => o === 0).length, 6);
  });
});

interface PiperRef {
  espeakVoice: string;
  phoneme_id_map: Record<string, number[]>;
  phrases: Array<{ text: string; phonemes: string; ids: number[] }>;
}
const REF: PiperRef = JSON.parse(readFileSync(new URL('./fixtures/piper-ref-ids.json', import.meta.url), 'utf8'));

describe('ids contra o piper_phonemize (phonemizer de verdade)', () => {
  test('os ids saem iguais aos do piper_phonemize nas 8 frases (travessão, . ! ? no meio, aspas e parênteses), na voz do .onnx.json ("en")', async () => {
    assert.equal(REF.espeakVoice, 'en');
    const phonemize = phonemizerFor(REF.espeakVoice);
    const map = mapOf(REF.phoneme_id_map);
    for (const p of REF.phrases) {
      const words = spans(p.text);
      const a = await alignPhonemes(p.text, words, phonemize);
      const t = piperTokens(a.phonemes, a.owners, map);
      assert.deepEqual(t.ids, p.ids, p.text);
      assert.deepEqual(t.missing, []);
      assert.equal(t.owners.length, t.ids.length);
      // toda palavra com letra ou número tem fonema, e os donos vêm na ordem (o "—" solto não tem)
      const seen = [...new Set(t.owners.filter((o) => o >= 0))];
      const sounded = words.map((w, i) => (/[\p{L}\p{N}]/u.test(p.text.slice(w.start, w.end)) ? i : -1)).filter((i) => i >= 0);
      assert.deepEqual(seen, sounded, p.text);
    }
  });
});

// ---------------------------------------------------------------- áudio a partir da saída

/** Quadros por id: `lead` para o ^, 1 para o _ dele, 3 para os demais, `eos` para o $. */
function framesFor(n: number, lead = 2, eos = 10): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => (i === 0 ? lead : i === 1 ? 1 : i === n - 1 ? eos : 3));
}
const sumOf = (f: ArrayLike<number>) => Array.from(f).reduce((a, b) => a + b, 0);
const sine = (n: number) => new Float32Array(n).map((_, i) => 0.2 * Math.sin(i / 5));

describe('finishPiper', () => {
  const map = mapOf(smallMap());
  const tokens = piperTokens('ab , cd .', [0, 0, -1, -1, -1, 1, 1, -1, -1], map);

  test('Σ quadros × 256 confere: exact, a primeira palavra no id dela, as outras adiantadas, o começo inteiro', () => {
    const frames = framesFor(tokens.ids.length);
    const wave = sine(sumOf(frames) * PIPER_HOP);
    const a = finishPiper(wave, frames, tokens, 2);
    assert.equal(a.timing, 'exact');
    assert.equal(a.sampleRate, SR);
    // ^ (2) + _ (1) = 3 quadros antes do primeiro fonema; a primeira palavra fica no id dela, sem desconto
    assert.ok(Math.abs(a.starts[0] - (3 * PIPER_HOP) / SR) < 1e-9);
    // a palavra 1 começa no id 10: 3 + 8 × 3 quadros
    assert.ok(Math.abs(a.starts[1] - ((27 * PIPER_HOP) / SR - PIPER_ONSET_SHIFT_S)) < 1e-9);
    assert.ok(Math.abs(a.ends[0] - (15 * PIPER_HOP) / SR) < 1e-9, 'o fim inclui o _ depois do último fonema');
    // o fim: até o _ do ponto final (id 15) mais PIPER_TAIL_S; o $ (10 quadros = 116 ms) passa disso
    const lastEnd = (3 + 14 * 3) * PIPER_HOP;
    assert.equal(a.pcm.length, lastEnd + Math.round(PIPER_TAIL_S * SR));
    assert.equal(a.duration, a.pcm.length / SR);
    assert.ok(a.rms > 0.1 && a.peak <= 0.2 + 1e-6);
    assert.equal(a.pcm[0], 0, 'fade de entrada');
  });

  test('silêncio inicial longo: o começo não é aparado (corte ali só arriscaria o ataque)', () => {
    const frames = framesFor(tokens.ids.length, 40);
    const wave = sine(sumOf(frames) * PIPER_HOP);
    const a = finishPiper(wave, frames, tokens, 2);
    assert.equal(a.timing, 'exact');
    assert.ok(Math.abs(a.starts[0] - (41 * PIPER_HOP) / SR) < 1e-9);
  });

  test('quadros que não somam a onda: spread na proporção deles, com o pad do começo respeitado', () => {
    const frames = framesFor(tokens.ids.length, 40);
    const total = sumOf(frames) * PIPER_HOP;
    const wave = sine(total + 700);
    const a = finishPiper(wave, frames, tokens, 2);
    assert.equal(a.timing, 'spread');
    assert.equal(a.pcm.length, wave.length);
    const scale = wave.length / total;
    assert.ok(Math.abs(a.starts[0] - ((41 * PIPER_HOP) / SR) * scale) < 1e-9, 'não começa no 0, em cima do pad');
    assert.ok(Math.abs(a.starts[1] - ((65 * PIPER_HOP) / SR) * scale) < 1e-9);
  });

  test('sem quadros (ou um número errado deles): spread pelos ids sobre a onda inteira', () => {
    const frames = framesFor(tokens.ids.length);
    const wave = sine(sumOf(frames) * PIPER_HOP + 7);
    for (const f of [null, frames.subarray(1), new Float32Array(tokens.ids.length)]) {
      const a = finishPiper(wave, f, tokens, 2);
      assert.equal(a.timing, 'spread');
      assert.equal(a.pcm.length, wave.length);
      assert.equal(a.starts[0], 0);
      assert.ok(a.starts[1] > a.ends[0] - 1e-9 && a.ends[1] <= a.duration + 1e-9);
    }
  });
});

// ---------------------------------------------------------------- motor com um ORT falso

class FakeTensor {
  type: string;
  data: unknown;
  dims: number[];
  disposed = false;
  constructor(type: string, data: unknown, dims: number[]) {
    this.type = type;
    this.data = data;
    this.dims = dims;
  }
  dispose(): void { this.disposed = true; }
}

interface FakeOpts {
  outputNames?: string[];
  /** Amostras a mais na onda (Σ deixa de conferir). */
  extra?: number;
  files?: Record<string, BodyInit | number>;
  create?: () => Promise<never>;
}

function fake(opts: FakeOpts = {}) {
  const created: string[] = [];
  const feeds: Array<Record<string, FakeTensor>> = [];
  const outputs: FakeTensor[] = [];
  const session = {
    released: 0,
    outputNames: opts.outputNames ?? [PIPER_AUDIO_OUTPUT, PIPER_ALIGNMENT_OUTPUT],
    run: async (f: Record<string, FakeTensor>) => {
      feeds.push(f);
      const n = (f.input.data as BigInt64Array).length;
      const frames = framesFor(n);
      const total = sumOf(frames) * PIPER_HOP + (opts.extra ?? 0);
      const out: Record<string, FakeTensor> = {
        [PIPER_AUDIO_OUTPUT]: new FakeTensor('float32', sine(total), [1, 1, 1, total]),
      };
      if (session.outputNames.includes(PIPER_ALIGNMENT_OUTPUT)) out[PIPER_ALIGNMENT_OUTPUT] = new FakeTensor('float32', frames, [1, 1, n]);
      outputs.push(...Object.values(out));
      return out;
    },
    release: async () => { session.released++; },
  };
  const ort = {
    InferenceSession: { create: opts.create ?? (async (url: string) => { created.push(url); return session; }) },
    Tensor: FakeTensor,
  } as unknown as Ort;
  const files = opts.files ?? { [`models/${PIPER_FILES.config}`]: JSON.stringify(configJson()) };
  const ctx: EngineContext = {
    ort,
    base: BASE,
    fetch: async (url) => {
      const body = files[url.slice(BASE.length)];
      if (body === undefined || typeof body === 'number') return new Response(null, { status: typeof body === 'number' ? body : 404 });
      return new Response(body);
    },
  };
  return { ctx, created, session, feeds, outputs };
}

/** Fonemizador falso: o texto em minúsculas (as letras estão no mapa pequeno). */
const lower = async (t: string) => t.toLowerCase();

describe('PiperEngine.load', () => {
  test('lê o .onnx.json e cria a sessão do ORT com o modelo alinhado do pacote', async () => {
    const { ctx, created } = fake();
    const p = new PiperEngine(ctx, lower);
    await p.load();
    assert.deepEqual(created, [`${BASE}models/${PIPER_FILES.onnx}`]);
    assert.equal(p.voice, 'piper-kristin');
    assert.equal(p.settings?.espeakVoice, 'en');
    assert.equal(p.aligned, true);
  });

  test('.onnx.json faltando ou que não serve: lança sem ter criado sessão do ORT', async () => {
    for (const body of [404, '{', JSON.stringify(configJson({ audio: { sample_rate: 24000 } }))]) {
      const { ctx, created } = fake({ files: { [`models/${PIPER_FILES.config}`]: body } });
      const name = PIPER_FILES.config.replaceAll('.', '\\.');
      const expected = body === 404 ? new RegExp(`${name}: HTTP 404`) : body === '{' ? new RegExp(`${name}: JSON inválido`) : new RegExp(`${name}: sample_rate 24000`);
      await assert.rejects(new PiperEngine(ctx, lower).load(), expected);
      assert.deepEqual(created, [], String(body));
    }
  });

  test('modelo sem a saída de áudio: lança e solta a sessão que criou', async () => {
    const { ctx, session } = fake({ outputNames: ['wav'] });
    const p = new PiperEngine(ctx, lower);
    await assert.rejects(p.load(), /não tem a saída "output"/);
    assert.equal(session.released, 1);
    await assert.rejects(p.synth('a', [{ start: 0, end: 1 }], 1), /não está carregada/);
    await p.release();
    assert.equal(session.released, 1, 'o release depois da falha não solta duas vezes');
  });

  test('sessão que não cria: o erro sobe e o motor fica sem sessão', async () => {
    const { ctx } = fake({ create: async () => { throw new Error('wasm recusado'); } });
    const p = new PiperEngine(ctx, lower);
    await assert.rejects(p.load(), /wasm recusado/);
    assert.equal(p.aligned, null);
    await assert.rejects(p.synth('a', [{ start: 0, end: 1 }], 1), /não está carregada/);
  });

  test('release solta a sessão e o motor deixa de sintetizar', async () => {
    const { ctx, session } = fake();
    const p = new PiperEngine(ctx, lower);
    await p.load();
    await p.release();
    assert.equal(session.released, 1);
    await assert.rejects(p.synth('a', [{ start: 0, end: 1 }], 1), /não está carregada/);
  });
});

describe('PiperEngine.synth', () => {
  const text = 'Hello there, world.';
  const words = [{ start: 0, end: 5 }, { start: 6, end: 12 }, { start: 13, end: 19 }];

  test('ids do piper_phonemize, input_lengths, scales = [0,667, 1/rate, 0,8] (rate 2), tempos exatos, saídas soltas', async () => {
    const { ctx, feeds, outputs } = fake();
    const p = new PiperEngine(ctx, lower);
    await p.load();
    const audio = await p.synth(text, words, 2);
    const f = feeds[0];
    const a = await alignPhonemes(text, words, lower);
    const expected = piperTokens(a.phonemes, a.owners, mapOf(smallMap())).ids;
    assert.deepEqual(Array.from(f.input.data as BigInt64Array, Number), expected);
    assert.equal(expected[0], 1);
    assert.equal(expected.at(-1), 2);
    assert.deepEqual(f.input.dims, [1, expected.length]);
    assert.deepEqual(Array.from(f.input_lengths.data as BigInt64Array, Number), [expected.length]);
    assert.deepEqual(f.input_lengths.dims, [1]);
    const scales = Array.from(f.scales.data as Float32Array);
    assert.deepEqual(f.scales.dims, [3]);
    assert.ok(Math.abs(scales[0] - 0.667) < 1e-6 && Math.abs(scales[1] - 0.5) < 1e-6 && Math.abs(scales[2] - 0.8) < 1e-6, String(scales));
    assert.equal(audio.timing, 'exact');
    assert.equal(audio.sampleRate, SR);
    assert.equal(audio.starts.length, 3);
    assert.ok(audio.starts[1] > audio.ends[0] && audio.starts[2] > audio.ends[1]);
    assert.ok(audio.ends[2] <= audio.duration);
    assert.ok(outputs.length === 2 && outputs.every((t) => t.disposed), 'as saídas do ORT são soltas');
  });

  test('Σ não confere: spread', async () => {
    const { ctx } = fake({ extra: 100 });
    const p = new PiperEngine(ctx, lower);
    await p.load();
    const audio = await p.synth(text, words, 1);
    assert.equal(audio.timing, 'spread');
  });

  test('modelo sem /Ceil_output_0 (não patcheado): spread', async () => {
    const { ctx, outputs } = fake({ outputNames: [PIPER_AUDIO_OUTPUT] });
    const p = new PiperEngine(ctx, lower);
    await p.load();
    assert.equal(p.aligned, false);
    const audio = await p.synth(text, words, 1);
    assert.equal(audio.timing, 'spread');
    assert.equal(audio.starts.length, 3);
    assert.ok(outputs.every((t) => t.disposed));
  });

  test('velocidade fora de [0,25, 4] vem para dentro', async () => {
    const { ctx, feeds } = fake();
    const p = new PiperEngine(ctx, lower);
    await p.load();
    await p.synth(text, words, 100);
    await p.synth(text, words, 0.01);
    const lengths = feeds.map((f) => (f.scales.data as Float32Array)[1]);
    assert.ok(Math.abs(lengths[0] - 1 / 4) < 1e-6 && Math.abs(lengths[1] - 1 / 0.25) < 1e-6, String(lengths));
  });

  test('velocidade inválida ou trecho sem fonema: erro legível', async () => {
    const { ctx } = fake();
    const p = new PiperEngine(ctx, lower);
    await p.load();
    await assert.rejects(p.synth('a', [{ start: 0, end: 1 }], 0), /velocidade inválida/);
    await assert.rejects(p.synth('a', [{ start: 0, end: 1 }], Number.NaN), /velocidade inválida/);
    await assert.rejects(p.synth('—', [{ start: 0, end: 1 }], 1), /sem fonema/);
  });
});

// ---------------------------------------------------------------- acústico (opcional: UT_MODELS=1)

/** Roda o Piper de verdade no Node (onnxruntime-web, 1 thread) com os modelos de vendor/models. */
const MODELS = resolve(process.env.UNDERTONE_MODELS_DIR || 'vendor/models');
const acoustic = process.env.UT_MODELS === '1' && existsSync(join(MODELS, PIPER_FILES.onnx));

describe('Piper de verdade (UT_MODELS=1)', { skip: acoustic ? false : 'defina UT_MODELS=1 (modelos em vendor/models)' }, () => {
  test('Σ quadros × 256 confere (exact), inícios crescentes, e depois de pausa a palavra começa no som', async () => {
    const real = (await import('onnxruntime-web')) as unknown as Ort & { env: { wasm: { numThreads: number } } };
    real.env.wasm.numThreads = 1;
    const fromModels = (url: string) => readFileSync(join(MODELS, url.slice(`${BASE}models/`.length)));
    const ort = {
      ...real,
      Tensor: real.Tensor,
      InferenceSession: { create: (url: string) => real.InferenceSession.create(fromModels(url)) },
    } as unknown as Ort;
    const ctx: EngineContext = { ort, base: BASE, fetch: async (url) => new Response(fromModels(url)) };
    const p = new PiperEngine(ctx);
    await p.load();
    assert.equal(p.aligned, true);
    assert.equal(p.settings?.espeakVoice, 'en');
    const texts = [
      'The city council approved the new budget on Tuesday, after months of debate over how much money should go to schools, parks, and public transport.',
      'Researchers say the findings, published in 2024, suggest that people sleep better.',
      'Above all, the old house stood empty. Every evening, an owl called out; nobody answered. In March, everything changed.',
      'Yes. No. Maybe, perhaps; certainly: absolutely. Look! Why? Because, frankly, nobody knows.',
      'Still, she waited. Then, quietly, the door opened; somebody laughed. Finally, they left.',
      // frases curtas, para a primeira palavra do trecho (que começa sem o desconto do adiantamento)
      'So the city council approved it.', 'She waited for a while.', 'Then the door opened.', 'And nobody answered.',
      'Finally, they left.', 'Six students stayed.', 'People sleep better.', 'Hello there.',
    ];
    const rmsOf = (pcm: Float32Array, a: number, b: number) => {
      let e = 0;
      const lo = Math.max(0, Math.round(a));
      const hi = Math.min(pcm.length, Math.round(b));
      for (let i = lo; i < hi; i++) e += pcm[i] * pcm[i];
      return Math.sqrt(e / Math.max(1, hi - lo));
    };
    let checked = 0;
    /** Início acústico − início devolvido, em ms, nas palavras depois de pausa (positivo = o som vem depois). */
    const lateMs: number[] = [];
    /** O mesmo, só da primeira palavra de cada trecho. */
    const firstMs: number[] = [];
    let genMs = 0;
    let audioS = 0;
    for (const rate of [0.8, 1, 1.3]) {
      for (const text of texts) {
        const words = spans(text);
        const t0 = performance.now();
        const audio = await p.synth(text, words, rate);
        genMs += performance.now() - t0;
        audioS += audio.duration;
        assert.equal(audio.timing, 'exact', 'Σ quadros × 256 == amostras');
        for (let i = 1; i < words.length; i++) assert.ok(audio.starts[i] > audio.starts[i - 1], `início crescente (${i})`);
        // O começo não é aparado (o finishPiper não corta ali: ver PIPER_TAIL_S), então não há o que conferir
        // do corte inicial; a primeira palavra entra na distribuição do início acústico, abaixo.
        // O corte do fim não come a última palavra: os 10 ms antes do fade de saída (5 ms) são quase silêncio.
        assert.ok(rmsOf(audio.pcm, audio.pcm.length - 0.015 * SR, audio.pcm.length - 0.005 * SR) < audio.rms * 0.1, 'fim do trecho');
        for (let i = 0; i < words.length; i++) {
          // a primeira palavra (depois do silêncio do começo), ou depois de pausa de verdade: pontuação na
          // palavra anterior e ≥ 3 quadros entre os ids das duas
          if (i > 0) {
            const tokenGap = audio.starts[i] + PIPER_ONSET_SHIFT_S - audio.ends[i - 1];
            if (!/[,;:.!?]$/.test(text.slice(words[i - 1].start, words[i - 1].end)) || tokenGap < (3 * PIPER_HOP) / SR) continue;
          }
          const at = audio.starts[i] * SR;
          const name = `"${text.slice(words[i].start, words[i].end)}" a ${rate}×`;
          // e silêncio de verdade entre as duas (o Piper às vezes atravessa a vírgula ou o ";" sem parar): o
          // ponto mais baixo do intervalo, em janelas de 3 ms, abaixo de 10% do pico do começo da palavra
          let peak = 0;
          for (let k = at; k < at + 0.15 * SR; k += 16) peak = Math.max(peak, rmsOf(audio.pcm, k - 32, k + 32));
          let from = Number.NaN;
          let low = Number.POSITIVE_INFINITY;
          for (let k = Math.max(i > 0 ? audio.ends[i - 1] * SR : 0, at - 0.15 * SR); k <= at; k += 8) {
            const e = rmsOf(audio.pcm, k - 32, k + 32);
            if (e < low) [low, from] = [e, k];
          }
          if (!(low < 0.1 * peak)) continue;
          // Antes do início devolvido não se pode exigir silêncio palavra a palavra: uma sibilante começa até
          // ~130 ms antes dele, e "and", "Then", "Finally" às vezes até ~140 ms depois (ataque fraco). Vale a
          // energia do silêncio achado contra a da palavra, e o início acústico, medido em cada uma e cobrado
          // na distribuição, no fim.
          assert.ok(low < rmsOf(audio.pcm, at, at + 0.15 * SR), `${name}: o silêncio antes soa mais que a palavra`);
          // o início acústico: a primeira janela de 3 ms, desde o silêncio, com 10% do pico local
          let onset = Number.NaN;
          for (let k = from; k < at + 0.15 * SR; k += 8) {
            if (rmsOf(audio.pcm, k - 32, k + 32) >= 0.1 * peak) {
              onset = k;
              break;
            }
          }
          assert.ok(Number.isFinite(onset), `${name}: sem início acústico`);
          lateMs.push(((onset - at) / SR) * 1000);
          if (i === 0) firstMs.push(((onset - at) / SR) * 1000);
          checked++;
        }
        assert.ok(audio.rms > 0.01 && audio.peak <= 1.5);
      }
    }
    assert.ok(checked >= 20, `palavras depois de pausa conferidas: ${checked}`);
    // A primeira palavra: sem o desconto, o som chega na mediana ~+10 ms (com ele, era ~+30 ms, e 1/3 passava
    // de +40 ms: marcada antes de soar). Medida também à parte, com limite para o mais adiantado.
    firstMs.sort((a, b) => a - b);
    const firstMedian = firstMs[firstMs.length >> 1];
    assert.ok(firstMs.length >= 12, `primeiras palavras conferidas: ${firstMs.length}`);
    assert.ok(firstMedian > -30 && firstMedian < 25, `primeira palavra: mediana ${firstMedian.toFixed(0)} ms`);
    assert.ok(firstMs.filter((d) => d > 40).length / firstMs.length <= 0.25, `primeira palavra: ${firstMs.map((d) => d.toFixed(0)).join(' ')}`);
    // O Piper é estocástico (noise_scale, noise_w): cobra a distribuição, não cada palavra. Medido em 09/12
    // (~430 palavras em 6 rodadas): o som vem na mediana 3 a 8 ms depois do início devolvido; 6 a 13% começam
    // mais de 40 ms depois dele (ataque fraco), até ~140 ms; 3 a 7% mais de 80 ms antes (sibilantes), até ~130.
    lateMs.sort((a, b) => a - b);
    const median = lateMs[lateMs.length >> 1];
    const late = lateMs.filter((d) => d > 40).length / lateMs.length;
    const early = lateMs.filter((d) => d < -80).length / lateMs.length;
    assert.ok(median > -30 && median < 25, `mediana do início acústico − início devolvido: ${median.toFixed(0)} ms`);
    assert.ok(late <= 0.2, `${(late * 100).toFixed(0)}% começam mais de 40 ms depois do início devolvido`);
    assert.ok(early <= 0.2, `${(early * 100).toFixed(0)}% começam mais de 80 ms antes do início devolvido`);
    assert.ok(lateMs[lateMs.length - 1] < 200, `o pior atrasado: ${lateMs[lateMs.length - 1].toFixed(0)} ms depois`);
    assert.ok(lateMs[0] > -200, `o pior adiantado: ${(-lateMs[0]).toFixed(0)} ms antes`);
    // RTF no Node com 1 thread (informativo; o navegador usa até 4)
    console.log(`# Piper no Node, 1 thread: RTF ${(genMs / 1000 / audioS).toFixed(2)} (${audioS.toFixed(1)} s de áudio); início acústico − devolvido: mediana ${median.toFixed(0)} ms, ${(late * 100).toFixed(0)}% > +40 ms, ${(early * 100).toFixed(0)}% < −80 ms, de ${lateMs[0].toFixed(0)} a ${lateMs[lateMs.length - 1].toFixed(0)}, n ${lateMs.length}; primeira palavra: mediana ${firstMedian.toFixed(0)} ms, ${firstMs.filter((d) => d > 40).length}/${firstMs.length} > +40 ms, de ${firstMs[0].toFixed(0)} a ${firstMs[firstMs.length - 1].toFixed(0)}`);
    await p.release();
  });
});
