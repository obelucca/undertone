import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseHTML } from 'linkedom';
import { el, icon, setIcon, svgEl } from './dom.ts';
import { ICONS } from './icons.ts';

describe('el()', () => {
  const { document } = parseHTML('<!doctype html><html><body></body></html>');

  test('texto vira nó de texto, nunca HTML', () => {
    const p = el(document, 'p', null, '<img src=x onerror=alert(1)>', ' e mais');
    assert.equal(p.querySelector('img'), null);
    assert.equal(p.textContent, '<img src=x onerror=alert(1)> e mais');
  });

  test('atributos: string, número, true vazio; null/false/undefined saem', () => {
    const b = el(document, 'button', { type: 'button', 'aria-pressed': 'false', tabindex: 0, hidden: true, title: null, 'data-x': false, id: undefined });
    assert.equal(b.getAttribute('aria-pressed'), 'false');
    assert.equal(b.getAttribute('tabindex'), '0');
    assert.equal(b.getAttribute('hidden'), '');
    assert.equal(b.hasAttribute('title'), false);
    assert.equal(b.hasAttribute('data-x'), false);
    assert.equal(b.hasAttribute('id'), false);
  });

  test('recusa style e on* (CSP e eventos por addEventListener)', () => {
    assert.throws(() => el(document, 'div', { style: 'color:red' }));
    assert.throws(() => el(document, 'div', { onclick: 'x()' }));
    assert.throws(() => el(document, 'div', { OnLoad: 'x()' }));
  });

  test('filhos: nós e strings em ordem; null/false pulados', () => {
    const d = el(document, 'div', null, el(document, 'b', null, 'a'), null, false, 'c');
    assert.equal(d.childNodes.length, 2);
    assert.equal(d.textContent, 'ac');
  });

  test('icon() só aceita ícone constante, e troca com setIcon()', () => {
    const s = icon(document, 'play');
    assert.equal(s.getAttribute('aria-hidden'), 'true');
    assert.ok(s.querySelector('svg'));
    setIcon(s, 'pausa');
    assert.equal(s.querySelectorAll('rect').length, 2);
    for (const svg of Object.values(ICONS)) {
      assert.match(svg, /^<svg [^>]*aria-hidden="true"/);
      assert.doesNotMatch(svg, /<script|on\w+=/i);
    }
  });

  test('svgEl(): elemento no namespace SVG, com as mesmas recusas de el()', () => {
    const c = svgEl(document, 'circle', { cx: 18, r: 15, pathLength: 100, visibility: null });
    const svg = svgEl(document, 'svg', { viewBox: '0 0 36 36', 'aria-hidden': 'true' }, c);
    assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg');
    assert.equal(c.getAttribute('pathLength'), '100');
    assert.equal(c.hasAttribute('visibility'), false);
    assert.equal(svg.firstChild, c);
    assert.throws(() => svgEl(document, 'svg', { style: 'x' }));
    assert.throws(() => svgEl(document, 'circle', { onload: 'x()' }));
  });

  test('ícones dos seis sons e do salto existem', () => {
    for (const name of ['chuva', 'lareira', 'ondas', 'vento', 'riacho', 'floresta', 'voltou', 'pulou'] as const) {
      assert.match(ICONS[name], /^<svg [^>]*stroke="currentColor"/, name);
    }
  });
});
