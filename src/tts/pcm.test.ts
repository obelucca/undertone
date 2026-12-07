import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeRms, fadeEdges } from './pcm.ts';

const SR = 24000;
const tone = (seconds: number, amp: number) => Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / SR));

test('activeRms: as pausas não puxam o RMS para baixo; o pico é o absoluto', () => {
  const speech = tone(1, 0.4);
  const withPause = new Float32Array(speech.length * 2);
  withPause.set(speech, 0); // 1 s de fala e 1 s de silêncio
  const a = activeRms(speech, SR);
  const b = activeRms(withPause, SR);
  assert.ok(Math.abs(a.rms - 0.4 / Math.SQRT2) < 1e-3, `${a.rms}`);
  assert.ok(Math.abs(b.rms - a.rms) < 1e-6, 'o silêncio (abaixo de −40 dB do mais alto) fica de fora');
  assert.ok(Math.abs(b.peak - 0.4) < 1e-3);
  const neg = Float32Array.from([0, -0.9, 0.1]);
  assert.ok(Math.abs(activeRms(neg, SR).peak - 0.9) < 1e-6);
});

test('activeRms: quadros a menos de 40 dB do mais alto contam; abaixo, não', () => {
  const loud = tone(0.5, 0.5);
  const quiet = tone(0.5, 0.5 * 10 ** (-30 / 20)); // −30 dB: conta
  const silent = tone(0.5, 0.5 * 10 ** (-50 / 20)); // −50 dB: fora
  const x = new Float32Array(loud.length * 3);
  x.set(loud, 0);
  x.set(quiet, loud.length);
  x.set(silent, loud.length * 2);
  const expected = Math.sqrt(((0.5 ** 2) / 2 + ((0.5 * 10 ** (-30 / 20)) ** 2) / 2) / 2);
  assert.ok(Math.abs(activeRms(x, SR).rms - expected) < 1e-3);
});

test('activeRms: silêncio e vazio dão zero', () => {
  assert.deepEqual(activeRms(new Float32Array(1000), SR), { rms: 0, peak: 0 });
  assert.deepEqual(activeRms(new Float32Array(0), SR), { rms: 0, peak: 0 });
});

test('fadeEdges: 5 ms lineares nas duas pontas, o meio intacto', () => {
  const x = new Float32Array(1000).fill(1);
  fadeEdges(x, SR);
  assert.equal(x[0], 0);
  assert.equal(x[999], 0);
  assert.ok(Math.abs(x[60] - 0.5) < 1e-6);
  assert.equal(x[120], 1);
  assert.equal(x[500], 1);
  const tiny = new Float32Array(3).fill(1);
  fadeEdges(tiny, SR);
  assert.equal(tiny[1], 1, 'array curto: fade de no máximo metade');
});
