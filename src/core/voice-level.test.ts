import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AMBIENT_MAX_RMS, LIMITER, LIMITER_MAKEUP } from './ambience.ts';
import { FakeContext, FakeNode } from './audio-test-helpers.ts';
import { VOICE_GAIN_MAX, VOICE_GAIN_MIN, VOICE_LEVEL_ALPHA, VOICE_TARGET_RMS, VoiceChain, VoiceLevel, clampVolume } from './voice-level.ts';

const db = (x: number) => 20 * Math.log10(x);

test('VOICE_TARGET_RMS: 3 dB acima do fundo no máximo (≈ 0,184)', () => {
  assert.ok(Math.abs(db(VOICE_TARGET_RMS / AMBIENT_MAX_RMS) - 3) < 1e-9);
  assert.ok(Math.abs(VOICE_TARGET_RMS - 0.184) < 0.002, `${VOICE_TARGET_RMS}`);
});

test('VoiceLevel: a primeira medida substitui, depois média móvel com α 0,3', () => {
  const l = new VoiceLevel();
  assert.equal(l.gain, 1, 'sem medida: ganho 1');
  l.update(0.1);
  assert.equal(l.average, 0.1);
  assert.ok(Math.abs(l.gain - VOICE_TARGET_RMS / 0.1) < 1e-12);
  l.update(0.2);
  assert.ok(Math.abs(l.average! - (0.1 + VOICE_LEVEL_ALPHA * 0.1)) < 1e-12);
  for (const lixo of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) l.update(lixo);
  assert.ok(Math.abs(l.average! - 0.13) < 1e-12, 'lixo não entra');
});

test('VoiceLevel: ganho limitado a [0,25, 8]', () => {
  const quiet = new VoiceLevel();
  quiet.update(0.001);
  assert.equal(quiet.gain, VOICE_GAIN_MAX);
  const loud = new VoiceLevel();
  loud.update(5);
  assert.equal(loud.gain, VOICE_GAIN_MIN);
  assert.deepEqual([VOICE_GAIN_MIN, VOICE_GAIN_MAX], [0.25, 8]);
});

test('clampVolume: 0–1, não finito vale 1', () => {
  assert.equal(clampVolume(0.5), 0.5);
  assert.equal(clampVolume(2), 1);
  assert.equal(clampVolume(-1), 0);
  assert.equal(clampVolume(Number.NaN), 1);
});

test('VoiceChain: volume ÷ compensação → limitador igual ao do fundo → voiceIn; volume muda com rampa curta', () => {
  const ctx = new FakeContext();
  const voiceIn = new FakeNode('voiceIn');
  const chain = new VoiceChain(ctx as unknown as AudioContext, voiceIn as unknown as AudioNode, 0.5);
  const input = chain.input as unknown as FakeNode;
  assert.ok(Math.abs(input.gain.value - 0.5 / LIMITER_MAKEUP) < 1e-12, 'a saída fica no alvo × volume (o limitador soma a compensação)');
  const limiter = input.outputs[0];
  assert.equal(limiter.kind, 'compressor');
  assert.deepEqual(
    [limiter.threshold.value, limiter.knee.value, limiter.ratio.value, limiter.attack.value, limiter.release.value],
    [LIMITER.threshold, LIMITER.knee, LIMITER.ratio, LIMITER.attack, LIMITER.release],
  );
  assert.deepEqual(limiter.outputs, [voiceIn]);
  ctx.currentTime = 3;
  chain.setVolume(1);
  assert.match(input.gain.events.at(-1)!, /^target [\d.]+ @3 tc=0\.02$/);
  assert.ok(Math.abs(input.gain.value - 1 / LIMITER_MAKEUP) < 1e-12);
  chain.disconnect();
  assert.ok(input.disconnected && limiter.disconnected);
});
