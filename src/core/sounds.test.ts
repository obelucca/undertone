import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateSound, LOUDNESS_TRIM, SOUNDS, TARGET_RMS } from './sounds.ts';

const SR = 48000;
const SECONDS = 6; // respeita o período de 6 s das ondas
const ids = SOUNDS.map((s) => s.id);

const rms = (x: Float32Array): number => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

function diff(x: Float32Array): Float32Array {
  const d = new Float32Array(x.length - 1);
  for (let i = 0; i < d.length; i++) d[i] = x[i + 1]! - x[i]!;
  return d;
}

function corr(a: Float32Array, b: Float32Array): number {
  let sa = 0, sb = 0, sab = 0, saa = 0, sbb = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    sa += a[i]!; sb += b[i]!; sab += a[i]! * b[i]!; saa += a[i]! * a[i]!; sbb += b[i]! * b[i]!;
  }
  return (sab - (sa * sb) / n) / Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n));
}

function p99(x: Float32Array): number {
  const a = Float32Array.from(x, Math.abs).sort();
  return a[Math.floor(a.length * 0.99)]!;
}

for (const id of ids) {
  test(`${id}: formato, pico e RMS`, () => {
    const ch = generateSound(id, SR, SECONDS);
    assert.equal(ch.length, 2);
    for (const x of ch) {
      assert.equal(x.length, Math.round(SECONDS * SR));
      let max = 0;
      for (const v of x) {
        assert.ok(Number.isFinite(v));
        max = Math.max(max, Math.abs(v));
      }
      assert.ok(max <= 1, `pico ${max}`);
      const alvo = TARGET_RMS * LOUDNESS_TRIM[id];
      assert.ok(Math.abs(rms(x) - alvo) <= alvo * 0.1, `rms ${rms(x)} fora de ${alvo}±10%`);
    }
  });

  test(`${id}: o laço fecha sem clique`, () => {
    for (const x of generateSound(id, SR, SECONDS)) {
      const salto = Math.abs(x[0]! - x[x.length - 1]!);
      assert.ok(salto <= 1.5 * p99(diff(x)), `salto ${salto} vs p99 ${p99(diff(x))}`);
    }
  });

  test(`${id}: canais descorrelacionados (primeira diferença)`, () => {
    const [l, r] = generateSound(id, SR, SECONDS);
    const c = corr(diff(l), diff(r));
    assert.ok(Math.abs(c) < 0.3, `correlação ${c}`);
  });

  test(`${id}: determinismo por seed`, () => {
    const a = generateSound(id, SR, 2, 7);
    const b = generateSound(id, SR, 2, 7);
    const c = generateSound(id, SR, 2, 8);
    assert.deepEqual(a[0], b[0]);
    assert.deepEqual(a[1], b[1]);
    assert.notDeepEqual(a[0], c[0]);
    assert.notDeepEqual(a[0], a[1]);
  });
}

test('tempo de geração: 12 s estéreo a 48 kHz', () => {
  for (const id of ids) {
    const t = performance.now();
    generateSound(id, SR, 12);
    const ms = performance.now() - t;
    console.log(`  ${id}: ${ms.toFixed(0)} ms`);
    assert.ok(ms < 2000, `${id} levou ${ms} ms`);
  }
});
