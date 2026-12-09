import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { EngineContext, Ort } from './engine.ts';
import { KITTEN_FILES, KITTEN_VOICE_COLS, KITTEN_VOICE_ROWS } from './files.ts';
import { KITTEN_HOP, KITTEN_LEAD_S, KITTEN_ONSET_SHIFT_S, KITTEN_SPEED_AT_1X, KittenEngine, kittenTokens, speedPriorOf } from './kitten.ts';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const BASE = 'chrome-extension://abc/';
const STYLE_BYTES = KITTEN_VOICE_ROWS * KITTEN_VOICE_COLS * 4;

function context(files: Record<string, BodyInit | number>) {
  const created: string[] = [];
  const session = { released: 0, release: async () => { session.released++; } };
  const ort = { InferenceSession: { create: async (url: string) => { created.push(url); return session; } } } as unknown as Ort;
  const ctx: EngineContext = {
    ort,
    base: BASE,
    fetch: async (url) => {
      const body = files[url.slice(BASE.length)];
      if (body === undefined || typeof body === 'number') return new Response(null, { status: typeof body === 'number' ? body : 404 });
      return new Response(body);
    },
  };
  return { ctx, created, session };
}

const okFiles = (): Record<string, BodyInit | number> => ({
  [`models/${KITTEN_FILES.voice}`]: new Uint8Array(STYLE_BYTES),
  [`models/${KITTEN_FILES.config}`]: JSON.stringify({ speed_priors: { 'expr-voice-2-f': 0.8 } }),
});

describe('KittenEngine.load', () => {
  test('cria a sessão do ORT com o modelo do pacote e lê a Bella e o config', async () => {
    const { ctx, created } = context(okFiles());
    const k = new KittenEngine(ctx);
    await k.load();
    assert.deepEqual(created, [`${BASE}models/${KITTEN_FILES.onnx}`]);
    assert.equal(k.voice, 'kitten-bella');
    assert.equal(k.speedPrior, 0.8, 'lido do config (só informativo)');
  });

  test('bella.f32 do tamanho errado: lança sem ter criado sessão do ORT', async () => {
    const files = okFiles();
    files[`models/${KITTEN_FILES.voice}`] = new Uint8Array(100);
    const { ctx, created, session } = context(files);
    await assert.rejects(new KittenEngine(ctx).load(), /bella\.f32: 100 bytes/);
    assert.deepEqual(created, []);
    assert.equal(session.released, 0);
  });

  test('arquivo do pacote faltando: lança com o nome dele, sem sessão do ORT presa', async () => {
    for (const missing of [KITTEN_FILES.config, KITTEN_FILES.voice]) {
      const files = okFiles();
      files[`models/${missing}`] = 404;
      const { ctx, created, session } = context(files);
      await assert.rejects(new KittenEngine(ctx).load(), new RegExp(`${missing.replace('.', '\\.')}: HTTP 404`));
      assert.deepEqual(created, [], missing); // os arquivos vêm antes da sessão: nada a soltar
      assert.equal(session.released, 0);
    }
  });

  test('config.json que não abre: lança com o nome dele, sem sessão do ORT', async () => {
    const files = okFiles();
    files[`models/${KITTEN_FILES.config}`] = '{';
    const { ctx, created } = context(files);
    await assert.rejects(new KittenEngine(ctx).load(), /config\.json: JSON inválido/);
    assert.deepEqual(created, []);
  });

  test('sessão que não cria: o erro sobe e o motor fica sem sessão', async () => {
    const { ctx } = context(okFiles());
    ctx.ort = { InferenceSession: { create: async () => { throw new Error('wasm recusado'); } } } as unknown as typeof ctx.ort;
    const k = new KittenEngine(ctx);
    await assert.rejects(k.load(), /wasm recusado/);
    await assert.rejects(k.synth('a', [], 1), /não está carregada/);
  });

  test('synth sem load: a voz não está carregada', async () => {
    const { ctx } = context(okFiles());
    await assert.rejects(new KittenEngine(ctx).synth('a', [], 1), /não está carregada/);
  });
});

test('speedPriorOf: o da Bella, ou 1 se faltar ou vier estranho', () => {
  assert.equal(speedPriorOf({ speed_priors: { 'expr-voice-2-f': 0.8 } }), 0.8);
  for (const c of [null, 'x', {}, { speed_priors: null }, { speed_priors: { 'expr-voice-2-f': '0.8' } }, { speed_priors: { 'expr-voice-2-f': -1 } }]) {
    assert.equal(speedPriorOf(c), 1);
  }
});

// ---------------------------------------------------------------- synth com um modelo falso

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

/** Sessão falsa: devolve uma onda do tamanho que as durações pedem (pad 20 quadros, 3 por token). */
function synthContext() {
  const feeds: Array<Record<string, FakeTensor>> = [];
  const outputs: FakeTensor[] = [];
  const session = {
    outputNames: ['waveform', 'duration'],
    run: async (f: Record<string, FakeTensor>) => {
      feeds.push(f);
      const n = (f.input_ids.data as BigInt64Array).length;
      const dur = BigInt64Array.from({ length: n }, (_, i) => (i === 0 ? 20n : 3n));
      const total = Number(dur.reduce((a, b) => a + b, 0n)) * KITTEN_HOP;
      const wave = new Float32Array(total).map((_, i) => 0.2 * Math.sin(i / 5));
      const out = { waveform: new FakeTensor('float32', wave, [total]), duration: new FakeTensor('int64', dur, [n]) };
      outputs.push(out.waveform, out.duration);
      return out;
    },
    release: async () => {},
  };
  const ort = { InferenceSession: { create: async () => session }, Tensor: FakeTensor } as unknown as Ort;
  const files = okFiles();
  const ctx: EngineContext = {
    ort,
    base: BASE,
    fetch: async (url) => new Response(files[url.slice(BASE.length)] as BodyInit),
  };
  return { ctx, feeds, outputs };
}

/** Fonemizador falso: o texto em minúsculas (letras estão na tabela do Kitten). */
const lower = async (t: string) => t.toLowerCase();

describe('KittenEngine.synth', () => {
  test('ids como o kittentts, estilo pela linha do comprimento do texto, speed = rate × 1×, tempos exatos', async () => {
    const { ctx, feeds, outputs } = synthContext();
    const k = new KittenEngine(ctx, lower);
    await k.load();
    const text = 'Hello there, world.';
    const words = [{ start: 0, end: 5 }, { start: 6, end: 12 }, { start: 13, end: 19 }];
    const audio = await k.synth(text, words, 0.9);
    const f = feeds[0];
    const expected = kittenTokens('hello there , world .', Array.from('hello there , world .', () => -1)).ids;
    assert.deepEqual(Array.from(f.input_ids.data as BigInt64Array, Number), expected);
    assert.deepEqual(f.input_ids.dims, [1, expected.length]);
    assert.deepEqual(f.style.dims, [1, KITTEN_VOICE_COLS]);
    assert.ok(Math.abs((f.speed.data as Float32Array)[0] - 0.9 * KITTEN_SPEED_AT_1X) < 1e-6);
    assert.equal(audio.timing, 'exact');
    assert.equal(audio.sampleRate, 24000);
    assert.equal(audio.starts.length, 3);
    assert.ok(Math.abs(audio.starts[0] - (KITTEN_LEAD_S - KITTEN_ONSET_SHIFT_S)) < 1e-9, 'a primeira palavra a 120 ms do corte, menos o adiantamento do início acústico');
    assert.ok(audio.starts[1] > audio.ends[0] && audio.starts[2] > audio.ends[1]);
    assert.ok(audio.ends[2] <= audio.duration);
    assert.ok(outputs.every((t) => t.disposed), 'as saídas do ORT são soltas');
  });

  test('velocidade fora de [0,25, 4] vem para dentro', async () => {
    const { ctx, feeds } = synthContext();
    const k = new KittenEngine(ctx, lower);
    await k.load();
    await k.synth('ab', [{ start: 0, end: 2 }], 100);
    await k.synth('ab', [{ start: 0, end: 2 }], 0.01);
    const speeds = feeds.map((f) => (f.speed.data as Float32Array)[0]);
    assert.ok(Math.abs(speeds[0] - 4 * KITTEN_SPEED_AT_1X) < 1e-6 && Math.abs(speeds[1] - 0.25 * KITTEN_SPEED_AT_1X) < 1e-6, String(speeds));
  });

  test('velocidade inválida ou trecho sem fonema: erro legível', async () => {
    const { ctx } = synthContext();
    const k = new KittenEngine(ctx, lower);
    await k.load();
    await assert.rejects(k.synth('a', [{ start: 0, end: 1 }], 0), /velocidade inválida/);
    await assert.rejects(k.synth('—', [{ start: 0, end: 1 }], 1), /sem fonema/);
  });
});

// ---------------------------------------------------------------- acústico (opcional: UT_MODELS=1)

/** Roda o Kitten de verdade no Node (onnxruntime-web, 1 thread) com os modelos de vendor/models. */
const MODELS = resolve(process.env.UNDERTONE_MODELS_DIR || 'vendor/models');
const acoustic = process.env.UT_MODELS === '1' && existsSync(join(MODELS, KITTEN_FILES.onnx));

describe('Kitten de verdade (UT_MODELS=1)', { skip: acoustic ? false : 'defina UT_MODELS=1 (modelos em vendor/models)' }, () => {
  test('Σ duração × 600 confere (exact), inícios crescentes, e depois de pausa a palavra começa no som', async () => {
    const real = (await import('onnxruntime-web')) as unknown as Ort & { env: { wasm: { numThreads: number } } };
    real.env.wasm.numThreads = 1;
    const ort = {
      ...real,
      Tensor: real.Tensor,
      InferenceSession: {
        create: (url: string) => real.InferenceSession.create(readFileSync(join(MODELS, url.slice(`${BASE}models/`.length)))),
      },
    } as unknown as Ort;
    const ctx: EngineContext = {
      ort,
      base: BASE,
      fetch: async (url) => new Response(readFileSync(join(MODELS, url.slice(`${BASE}models/`.length)))),
    };
    const k = new KittenEngine(ctx);
    await k.load();
    const texts = [
      'The city council approved the new budget on Tuesday, after months of debate over how much money should go to schools, parks, and public transport.',
      'Researchers say the findings, published in 2024, suggest that people sleep better.',
      'Above all, the old house stood empty. Every evening, an owl called out; nobody answered. In March, everything changed.',
      'The kitten pressed the button twice, and nothing happened.',
    ];
    const sr = 24000;
    const rmsOf = (pcm: Float32Array, a: number, b: number) => {
      let e = 0;
      const lo = Math.max(0, a);
      const hi = Math.min(pcm.length, b);
      for (let i = lo; i < hi; i++) e += pcm[i] * pcm[i];
      return Math.sqrt(e / Math.max(1, hi - lo));
    };
    let checked = 0;
    for (const text of texts) {
      const words = [...text.matchAll(/\S+/g)].map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
      const audio = await k.synth(text, words, 1);
      assert.equal(audio.timing, 'exact', 'Σ duration × 600 == amostras + 5000');
      for (let i = 1; i < words.length; i++) assert.ok(audio.starts[i] > audio.starts[i - 1], `início crescente (${i})`);
      // o corte do silêncio inicial não come o ataque da primeira palavra: os primeiros 10 ms são silêncio
      const head = rmsOf(audio.pcm, 0, 0.01 * sr);
      const firstAt = Math.round(audio.starts[0] * sr);
      const firstWord = rmsOf(audio.pcm, firstAt, firstAt + 0.06 * sr);
      assert.ok(head < firstWord * 0.1, `começo do trecho ${head.toFixed(5)}, primeira palavra ${firstWord.toFixed(4)}`);
      for (let i = 1; i < words.length; i++) {
        // só depois de pausa de verdade: pontuação na palavra anterior e ≥ 3 quadros entre os tokens
        const tokenGap = audio.starts[i] + KITTEN_ONSET_SHIFT_S - audio.ends[i - 1];
        if (!/[,;:.!?]$/.test(text.slice(words[i - 1].start, words[i - 1].end)) || tokenGap < (3 * KITTEN_HOP) / sr) continue;
        const at = Math.round(audio.starts[i] * sr);
        const before = rmsOf(audio.pcm, at - 0.03 * sr, at);
        const after = rmsOf(audio.pcm, at, at + 0.06 * sr);
        assert.ok(before < after, `"${text.slice(words[i].start, words[i].end)}": ${before.toFixed(4)} antes, ${after.toFixed(4)} depois`);
        checked++;
      }
      assert.ok(audio.rms > 0.01 && audio.peak <= 1.5);
    }
    assert.ok(checked >= 3, `palavras depois de pausa conferidas: ${checked}`);
    await k.release();
  });
});
