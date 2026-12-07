import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { parseHTML } from 'linkedom';
import { INJECTION_ERROR, NO_ARTICLE } from './core/library.ts';
import {
  BUSY_HINT,
  BUSY_LABEL,
  NO_ARTICLE_HINT,
  OPEN_LABEL,
  RETRY_LABEL,
  applyState,
  hintFor,
  setShortcut,
  setTabTitle,
  shortcutKeys,
} from './popup-view.ts';

const HTML = readFileSync(new URL('../static/popup.html', import.meta.url), 'utf8');
const CSS = /<style>([\s\S]*?)<\/style>/.exec(HTML)?.[1] ?? '';

function popup(): Document {
  return parseHTML(HTML).document as unknown as Document;
}

function q(doc: Document, sel: string): Element {
  const node = doc.querySelector(sel);
  assert.ok(node, `faltou ${sel} no popup.html`);
  return node;
}

const hidden = (doc: Document, sel: string): boolean => q(doc, sel).hasAttribute('hidden');
const text = (doc: Document, sel: string): string => (q(doc, sel).textContent ?? '').trim();

describe('popup: marcação', () => {
  test('um botão só, "Abrir no Undertone", com autofocus; o "ouvir nesta página" saiu', () => {
    const doc = popup();
    assert.equal(doc.querySelectorAll('button').length, 1);
    assert.equal(doc.getElementById('here'), null);
    assert.ok(q(doc, 'button#open').hasAttribute('autofocus'));
    assert.equal(text(doc, '#open .label'), OPEN_LABEL);
  });

  test('alerta de erro e dica viva já existem, escondidos', () => {
    const doc = popup();
    assert.equal(q(doc, '#error').getAttribute('role'), 'alert');
    assert.equal(q(doc, '#hint').getAttribute('aria-live'), 'polite');
    assert.ok(hidden(doc, '#error'));
    assert.ok(hidden(doc, '.spin'), 'arco do ocupado começa escondido');
  });
});

describe('popup: três estados', () => {
  test('normal', () => {
    const doc = popup();
    setTabTitle(doc, 'Why Slow Reading Still Matters');
    applyState(doc, { kind: 'idle' });
    const btn = q(doc, '#open') as HTMLButtonElement;
    assert.equal(btn.disabled, false);
    assert.equal(btn.hasAttribute('aria-busy'), false);
    assert.equal(text(doc, '#open .label'), OPEN_LABEL);
    assert.ok(!hidden(doc, '.play'));
    assert.ok(hidden(doc, '.spin'));
    assert.ok(hidden(doc, '#error'));
    assert.ok(!hidden(doc, '#chip'));
  });

  test('abrindo: disabled, aria-busy, "Abrindo…", arco no lugar do play, dica do que está fazendo', () => {
    const doc = popup();
    setTabTitle(doc, 'Título');
    setShortcut(doc, 'Alt+Shift+U');
    applyState(doc, { kind: 'busy' });
    const btn = q(doc, '#open') as HTMLButtonElement;
    assert.equal(btn.disabled, true);
    assert.equal(btn.getAttribute('aria-busy'), 'true');
    assert.equal(text(doc, '#open .label'), BUSY_LABEL);
    assert.equal(BUSY_LABEL, 'Abrindo…');
    assert.ok(hidden(doc, '.play'));
    assert.ok(!hidden(doc, '.spin'));
    assert.ok(hidden(doc, '#error'));
    assert.ok(!hidden(doc, '#chip'));
    assert.equal(text(doc, '#hint'), BUSY_HINT);
    assert.equal(q(doc, '#hint').querySelectorAll('kbd').length, 0);
  });

  test('erro: alerta com a mensagem, chip some, "Tentar de novo" habilitado', () => {
    const doc = popup();
    setTabTitle(doc, 'Título');
    applyState(doc, { kind: 'busy' });
    applyState(doc, { kind: 'error', message: INJECTION_ERROR });
    const btn = q(doc, '#open') as HTMLButtonElement;
    assert.equal(btn.disabled, false);
    assert.equal(btn.hasAttribute('aria-busy'), false);
    assert.equal(text(doc, '#open .label'), RETRY_LABEL);
    assert.equal(RETRY_LABEL, 'Tentar de novo');
    assert.ok(!hidden(doc, '#error'));
    assert.equal(text(doc, '#error'), INJECTION_ERROR);
    assert.ok(hidden(doc, '#chip'));
    assert.ok(hidden(doc, '.spin'));
    assert.equal(q(doc, 'main').getAttribute('data-state'), 'error');
  });

  test('do erro de volta ao ocupado: o alerta some e o chip volta', () => {
    const doc = popup();
    setTabTitle(doc, 'Título');
    applyState(doc, { kind: 'error', message: NO_ARTICLE });
    applyState(doc, { kind: 'busy' });
    assert.ok(hidden(doc, '#error'));
    assert.equal(text(doc, '#error'), '');
    assert.ok(!hidden(doc, '#chip'));
  });

  test('a mensagem do erro é texto, mesmo se trouxer marcação', () => {
    const doc = popup();
    applyState(doc, { kind: 'error', message: '<b>x</b>' });
    assert.equal(text(doc, '#error'), '<b>x</b>');
    assert.equal(q(doc, '#error').children.length, 0);
  });
});

describe('popup: chip "Nesta aba"', () => {
  test('título hostil fica texto: nenhum elemento é criado', () => {
    const doc = popup();
    const hostile = '<img src=x onerror=alert(1)>';
    setTabTitle(doc, hostile);
    assert.equal(text(doc, '#tab-title'), hostile);
    assert.equal(q(doc, '#tab-title').children.length, 0);
    assert.equal(doc.querySelector('img'), null);
  });

  test('sem título (ou só espaço) o chip some', () => {
    for (const title of [undefined, '', '   ']) {
      const doc = popup();
      setTabTitle(doc, 'antes');
      setTabTitle(doc, title);
      assert.ok(hidden(doc, '#chip'), JSON.stringify(title));
    }
  });

  test('título que chega durante o erro não traz o chip de volta', () => {
    const doc = popup();
    applyState(doc, { kind: 'error', message: INJECTION_ERROR });
    setTabTitle(doc, 'Título');
    assert.ok(hidden(doc, '#chip'));
  });
});

describe('popup: dica do atalho', () => {
  test('atalho montado em <kbd>', () => {
    const doc = popup();
    setShortcut(doc, 'Alt+Shift+U');
    const hint = q(doc, '#hint');
    assert.ok(!hidden(doc, '#hint'));
    assert.deepEqual([...hint.querySelectorAll('kbd')].map((k) => k.textContent), ['Alt', 'Shift', 'U']);
    assert.equal((hint.textContent ?? '').replace(/\s+/g, ' ').trim(), 'Atalho Alt + Shift + U');
  });

  test('atalho vazio esconde a dica', () => {
    const doc = popup();
    setShortcut(doc, 'Alt+Shift+U');
    setShortcut(doc, '');
    assert.ok(hidden(doc, '#hint'));
    assert.equal(q(doc, '#hint').querySelectorAll('kbd').length, 0);
  });

  test('atalho sem "+" (Mac) vira um <kbd> só', () => {
    assert.deepEqual(shortcutKeys('⌥⇧U'), ['⌥⇧U']);
    assert.deepEqual(shortcutKeys('Ctrl + Shift + U'), ['Ctrl', 'Shift', 'U']);
    assert.deepEqual(shortcutKeys('  '), []);
  });

  test('atalho que chega durante o ocupado não troca a dica do ocupado', () => {
    const doc = popup();
    applyState(doc, { kind: 'busy' });
    setShortcut(doc, 'Alt+Shift+U');
    assert.equal(text(doc, '#hint'), BUSY_HINT);
    applyState(doc, { kind: 'error', message: INJECTION_ERROR });
    assert.equal(q(doc, '#hint').querySelectorAll('kbd').length, 3, 'erro comum volta ao atalho');
  });

  test('hintFor: sem artigo explica onde funciona; outro erro volta ao atalho', () => {
    assert.equal(hintFor(NO_ARTICLE), NO_ARTICLE_HINT);
    assert.equal(NO_ARTICLE_HINT, 'Funciona em páginas de texto longo: notícias, blogs, artigos');
    assert.equal(hintFor(INJECTION_ERROR), null);
    const doc = popup();
    setShortcut(doc, 'Alt+Shift+U');
    applyState(doc, { kind: 'error', message: NO_ARTICLE });
    assert.equal(text(doc, '#hint'), NO_ARTICLE_HINT);
  });
});

describe('popup: CSS', () => {
  test('com prefers-reduced-motion o arco fica parado', () => {
    const media = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?\})\s*\}/.exec(CSS);
    assert.ok(media, 'faltou @media (prefers-reduced-motion: reduce)');
    assert.match(media[1], /\.spin\s*\{[^}]*animation\s*:\s*none/);
  });

  test('disabled não apaga o botão ocupado', () => {
    assert.match(CSS, /#open:disabled\s*\{[^}]*opacity\s*:\s*1/);
  });

  test('[hidden] vence o display dos blocos', () => {
    assert.match(CSS, /\[hidden\]\s*\{\s*display\s*:\s*none\s*!important/);
  });
});

// ------------------------------------------------------------ contraste (CLAUDE.md: 4,5:1)
// Mesma conta do themes.test.ts (lá a função é local ao teste, não exportada).
function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`cor não é #RRGGBB: ${hex}`);
  const n = Number.parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('popup: contraste', () => {
  const pairs: Array<[string, string, string]> = [
    ['marca, título', '#E4E4E7', '#0A0A0C'],
    ['dica', '#A0A0A8', '#0A0A0C'],
    ['"Nesta aba"', '#A0A0A8', '#1E1F24'],
    ['botão normal', '#14181F', '#8FA8E0'],
    ['botão ocupado', '#FFFFFF', '#2E3B5E'],
    ['alerta', '#F4C7C3', '#2A1A1C'],
    ['título no chip, <kbd>, "Tentar de novo"', '#E4E4E7', '#1E1F24'],
  ];
  for (const [what, fg, bg] of pairs) {
    test(`${what}: ${fg} sobre ${bg} ≥ 4,5:1, e as duas cores estão no CSS`, () => {
      assert.ok(contrast(fg, bg) >= 4.5, `${contrast(fg, bg).toFixed(2)}:1`);
      assert.ok(CSS.toUpperCase().includes(fg), `${fg} não está no CSS`);
      assert.ok(CSS.toUpperCase().includes(bg), `${bg} não está no CSS`);
    });
  }

  test('a conta de contraste confere com um par conhecido', () => {
    assert.equal(contrast('#777777', '#FFFFFF').toFixed(2), '4.48');
  });
});
