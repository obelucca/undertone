import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { FONTS, FONT_IDS, THEMES, THEME_IDS, THEME_VARS } from './themes.ts';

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

describe('temas', () => {
  test('quatro temas, com os nomes da L18', () => {
    assert.deepEqual([...THEME_IDS], ['papel', 'sepia', 'cinza', 'noite']);
    assert.deepEqual(THEME_IDS.map((id) => THEMES[id].name), ['Papel', 'Sépia', 'Cinza', 'Noite']);
  });

  test('todo tema tem as 12 variáveis (13 até a F6; --on-accent saiu e --surface voltou com a gaveta lateral), e só elas', () => {
    assert.equal(THEME_VARS.length, 12);
    for (const id of THEME_IDS) {
      const keys = Object.keys(THEMES[id].vars).sort();
      assert.deepEqual(keys, [...THEME_VARS].sort(), id);
      for (const v of THEME_VARS) {
        const value = THEMES[id].vars[v];
        assert.ok(value === 'transparent' || /^#[0-9A-F]{6}$/.test(value), `${id} ${v} = ${value}`);
      }
    }
  });

  test('valores conferem com a tabela da spec (amostra por tema)', () => {
    assert.equal(THEMES.papel.vars['--bg'], '#FAF8F3');
    assert.equal(THEMES.sepia.vars['--accent'], '#7A4E2D');
    assert.equal(THEMES.cinza.vars['--word'], '#9EC1E8');
    assert.equal(THEMES.noite.vars['--word-line'], '#8FA8E0');
    assert.equal(THEMES.noite.scheme, 'dark');
    // fundo da gaveta (prancha "Coluna e gaveta")
    assert.deepEqual(THEME_IDS.map((id) => THEMES[id].vars['--surface']), ['#FFFFFF', '#FBF6EA', '#F4F4F2', '#26262A']);
  });

  // L20: --muted e --text contra --bg, a palavra atual e o texto sobre --chip (aviso e código), ≥ 4,5:1.
  // A gaveta de ajustes (fundo --surface, aba aberta e escolhidos em --sentence) também entra.
  // --upcoming é exceção registrada (só aparece grande, no bloco atual do modo foco).
  for (const id of THEME_IDS) {
    test(`contraste 4,5:1 no tema ${id}`, () => {
      const v = THEMES[id].vars;
      const pairs: [string, string, string][] = [
        ['--muted/--bg', v['--muted'], v['--bg']],
        ['--text/--bg', v['--text'], v['--bg']],
        ['--word-text/--word', v['--word-text'], v['--word']],
        // aviso (L10, 13 px) e bloco de código: --text sobre --chip
        ['--text/--chip', v['--text'], v['--chip']],
        // gaveta: rótulos de seção, valores, notas e dica (12 px) em --muted; texto dos controles; escolhido
        ['--muted/--surface', v['--muted'], v['--surface']],
        ['--text/--surface', v['--text'], v['--surface']],
        ['--text/--sentence', v['--text'], v['--sentence']],
      ];
      for (const [name, fg, bg] of pairs) {
        const c = contrast(fg, bg);
        assert.ok(c >= 4.5, `${id} ${name}: ${c.toFixed(2)}:1`);
      }
    });
  }

  // Componentes de interface na gaveta (3:1): o preenchimento e a bolinha dos ranges e o Modo foco ligado
  // em --accent; o interruptor desligado em --muted; os dois contra o fundo da gaveta.
  for (const id of THEME_IDS) {
    test(`gaveta: --accent e --muted ≥ 3:1 sobre a --surface (e o --accent sobre a --sentence e a --line) no tema ${id}`, () => {
      const v = THEMES[id].vars;
      assert.ok(contrast(v['--accent'], v['--surface']) >= 3, `${id} --accent/--surface`);
      assert.ok(contrast(v['--muted'], v['--surface']) >= 3, `${id} --muted/--surface`);
      assert.ok(contrast(v['--accent'], v['--sentence']) >= 3, `${id} --accent/--sentence (anel do escolhido)`);
      assert.ok(contrast(v['--accent'], v['--line']) >= 3, `${id} --accent/--line (borda da aba aberta ao lado da borda das outras)`);
    });
  }

  test('a conta de contraste confere com um par conhecido', () => {
    assert.equal(contrast('#000000', '#FFFFFF').toFixed(1), '21.0');
    assert.equal(contrast('#777777', '#FFFFFF').toFixed(2), '4.48');
  });
});

describe('fontes', () => {
  test('três fontes, com as pilhas da spec', () => {
    assert.deepEqual([...FONT_IDS], ['literata', 'atkinson', 'georgia']);
    assert.equal(FONTS.literata.stack, "'Undertone Literata', Georgia, serif");
    assert.equal(FONTS.atkinson.stack, "'Undertone Atkinson', system-ui, sans-serif");
    assert.equal(FONTS.georgia.stack, "Georgia, 'Times New Roman', serif");
    assert.deepEqual(FONT_IDS.map((id) => FONTS[id].name), ['Literata', 'Atkinson', 'Georgia']);
  });
});
