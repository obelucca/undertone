import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_CANVAS_PIXELS, PDF_THEME, ZOOM_LEVELS, initialZoom, outputScale, pageAt, pagesBetween, parsePageInput, stepZoom, zoomLabel } from './pdf-layout.ts';

test('zoom: degraus para cima e para baixo, presos nas pontas, a partir de qualquer valor', () => {
  assert.equal(stepZoom(1, 1), 1.1);
  assert.equal(stepZoom(1, -1), 0.9);
  assert.equal(stepZoom(0.83, 1), 0.9);
  assert.equal(stepZoom(0.83, -1), 0.8);
  assert.equal(stepZoom(3, 1), 3);
  assert.equal(stepZoom(0.5, -1), 0.5);
  assert.equal(zoomLabel(0.67), '67%');
  assert.equal(zoomLabel(1), '100%');
});

test('zoom inicial: 100% quando cabe; senão o maior degrau que cabe', () => {
  assert.equal(initialZoom(1200, 612), 1); // Carta a 100% tem 816 px
  assert.equal(initialZoom(700, 612), 0.8); // cabe 0,857
  assert.equal(initialZoom(100, 612), ZOOM_LEVELS[0]);
  assert.equal(initialZoom(0, 612), 1);
});

test('escala do canvas: o dpr até 2, e menor acima do teto de pixels', () => {
  assert.equal(outputScale(816, 1056, 1), 1);
  assert.equal(outputScale(816, 1056, 1.5), 1.5);
  assert.equal(outputScale(816, 1056, 3), 2);
  const s = outputScale(4000, 4000, 2);
  assert.ok(Math.abs(4000 * s * 4000 * s - MAX_CANVAS_PIXELS) < 10);
});

test('páginas na faixa, da mais perto do centro para a mais longe; página num ponto', () => {
  const boxes = [0, 1, 2, 3, 4].map((i) => ({ top: 16 + i * 1072, height: 1056 }));
  assert.deepEqual(pagesBetween(boxes, 900, 2300, 1600), [1, 0, 2]);
  assert.deepEqual(pagesBetween(boxes, 9000, 9900, 9500), []);
  assert.equal(pageAt(boxes, 0), 0);
  assert.equal(pageAt(boxes, 1100), 1);
  assert.equal(pageAt(boxes, 99999), 4);
  assert.equal(pageAt([], 10), -1);
});

test('campo da página: inteiro preso entre 1 e o total', () => {
  assert.equal(parsePageInput(' 3 ', 24), 3);
  assert.equal(parsePageInput('99', 24), 24);
  assert.equal(parsePageInput('0', 24), 1);
  assert.equal(parsePageInput('3a', 24), null);
  assert.equal(parsePageInput('', 24), null);
});

test('cores do PDF por tema (prancha): fundo da área e papel', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(PDF_THEME).map(([k, v]) => [k, [v.bg, v.paper]])), {
    papel: ['#E9E6DE', '#FFFFFF'],
    sepia: ['#E2D7BE', '#FFFFFF'],
    cinza: ['#D9D9D6', '#FFFFFF'],
    noite: ['#16171A', '#ECECEA'],
  });
});
