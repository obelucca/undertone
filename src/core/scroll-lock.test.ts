import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { lockScroll } from './scroll-lock.ts';
import type { InlineStyle } from './scroll-lock.ts';

// O CSSStyleDeclaration do linkedom não guarda prioridade; este falso guarda valor e prioridade por
// longhand, como o do Chrome (que já devolve `overflow: auto` inline como overflow-x/-y).
function fakeStyle(initial: Record<string, [string, string?]> = {}): InlineStyle & { dump(): Record<string, string> } {
  const props = new Map<string, { value: string; priority: string }>();
  for (const [k, [value, priority = '']] of Object.entries(initial)) props.set(k, { value, priority });
  return {
    getPropertyValue: (p) => props.get(p)?.value ?? '',
    getPropertyPriority: (p) => props.get(p)?.priority ?? '',
    setProperty: (p, value, priority = '') => void props.set(p, { value, priority }),
    removeProperty: (p) => {
      const old = props.get(p)?.value ?? '';
      props.delete(p);
      return old;
    },
    dump: () => Object.fromEntries([...props].map(([k, v]) => [k, v.priority ? `${v.value} !${v.priority}` : v.value])),
  };
}

describe('lockScroll', () => {
  it('trava os dois eixos com !important', () => {
    const s = fakeStyle();
    lockScroll([s]);
    assert.deepEqual(s.dump(), { 'overflow-x': 'hidden !important', 'overflow-y': 'hidden !important' });
  });

  it('sem inline antes: destravar não deixa nada', () => {
    const s = fakeStyle({ color: ['red'] });
    lockScroll([s])();
    assert.deepEqual(s.dump(), { color: 'red' });
  });

  it('overflow-x:hidden do site volta ao fechar (o bug do shorthand)', () => {
    const body = fakeStyle({ 'overflow-x': ['hidden'] });
    lockScroll([body])();
    assert.deepEqual(body.dump(), { 'overflow-x': 'hidden' });
  });

  it('valor e prioridade de cada eixo voltam como estavam', () => {
    const html = fakeStyle({ 'overflow-x': ['auto', 'important'], 'overflow-y': ['scroll'] });
    lockScroll([html])();
    assert.deepEqual(html.dump(), { 'overflow-x': 'auto !important', 'overflow-y': 'scroll' });
  });

  it('o que o site mudou com o overlay aberto fica', () => {
    const body = fakeStyle({ 'overflow-y': ['auto'] });
    const unlock = lockScroll([body]);
    body.setProperty('overflow-y', 'clip', ''); // o site mexeu enquanto o leitor estava por cima
    body.setProperty('padding-right', '15px', '');
    unlock();
    assert.deepEqual(body.dump(), { 'overflow-y': 'clip', 'padding-right': '15px' });
  });

  it('html e body juntos, e destravar duas vezes não faz nada a mais', () => {
    const html = fakeStyle({ 'overflow-y': ['scroll'] });
    const body = fakeStyle();
    const unlock = lockScroll([html, body]);
    unlock();
    body.setProperty('overflow-x', 'hidden', 'important'); // o site, depois de fechado
    unlock();
    assert.deepEqual(html.dump(), { 'overflow-y': 'scroll' });
    assert.deepEqual(body.dump(), { 'overflow-x': 'hidden !important' });
  });
});
