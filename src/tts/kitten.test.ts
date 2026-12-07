import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { EngineContext, Ort } from './engine.ts';
import { KITTEN_FILES, KITTEN_VOICE_COLS, KITTEN_VOICE_ROWS } from './files.ts';
import { KittenEngine, speedPriorOf } from './kitten.ts';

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
    await assert.rejects(k.synth('Hello', [{ start: 0, end: 5 }], 1), /N1/);
  });

  test('bella.f32 do tamanho errado: solta a sessão e lança', async () => {
    const files = okFiles();
    files[`models/${KITTEN_FILES.voice}`] = new Uint8Array(100);
    const { ctx, session } = context(files);
    await assert.rejects(new KittenEngine(ctx).load(), /bella\.f32: 100 bytes/);
    assert.equal(session.released, 1);
  });

  test('arquivo do pacote faltando: lança com o nome dele', async () => {
    const files = okFiles();
    files[`models/${KITTEN_FILES.config}`] = 404;
    const { ctx } = context(files);
    await assert.rejects(new KittenEngine(ctx).load(), /config\.json: HTTP 404/);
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
