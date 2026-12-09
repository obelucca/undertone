import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { ICON_SIZES, iconPixels, iconPng } from './icon.ts';

const alpha = (px: Buffer, size: number, x: number, y: number): number => px[(y * size + x) * 4 + 3];

/** Caixa (inclusiva) dos pixels com alfa > 0. */
function opaqueBox(px: Buffer, size: number): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = size, y0 = size, x1 = -1, y1 = -1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (alpha(px, size, x, y) === 0) continue;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  return { x0, y0, x1, y1 };
}

describe('ícone', () => {
  test('o de 128 é o da Web Store: arte de 96×96 com 16 px de margem transparente em cada lado', () => {
    assert.deepEqual(ICON_SIZES.find(([s]) => s === 128), [128, 16]);
    const px = iconPixels(128, 16);
    assert.deepEqual(opaqueBox(px, 128), { x0: 16, y0: 16, x1: 111, y1: 111 });
    assert.equal(alpha(px, 128, 64, 64), 255, 'o centro (barra do meio) é opaco');
    assert.equal(alpha(px, 128, 20, 64), 255, 'a borda esquerda da arte, no meio da altura, é opaca');
  });

  test('os pequenos (barra de ferramentas e chrome://extensions) ocupam o quadro inteiro', () => {
    for (const [size, inset] of ICON_SIZES.filter(([s]) => s < 128)) {
      assert.equal(inset, 0, `${size}`);
      const box = opaqueBox(iconPixels(size), size);
      assert.deepEqual(box, { x0: 0, y0: 0, x1: size - 1, y1: size - 1 }, `${size}`);
    }
  });

  test('PNG válido: assinatura, IHDR com o tamanho, RGBA 8 bits e os pixels de volta', () => {
    const file = iconPng(128, 16);
    assert.deepEqual([...file.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(file.subarray(12, 16).toString('latin1'), 'IHDR');
    assert.equal(file.readUInt32BE(16), 128);
    assert.equal(file.readUInt32BE(20), 128);
    assert.equal(file[24], 8);
    assert.equal(file[25], 6);
    const idatLen = file.readUInt32BE(33);
    assert.equal(file.subarray(37, 41).toString('latin1'), 'IDAT');
    const raw = inflateSync(file.subarray(41, 41 + idatLen));
    const px = iconPixels(128, 16);
    for (let y = 0; y < 128; y++) {
      assert.equal(raw[y * (128 * 4 + 1)], 0, 'filtro 0 em cada linha');
      assert.deepEqual(raw.subarray(y * 513 + 1, (y + 1) * 513), px.subarray(y * 512, (y + 1) * 512));
    }
  });

  test('margem que não cabe é erro', () => {
    assert.throws(() => iconPixels(32, 16), RangeError);
    assert.throws(() => iconPixels(32, -1), RangeError);
  });
});
