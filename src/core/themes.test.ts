import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { GLASS_VARS, ISLAND_VARS } from './styles.ts';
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

  test('todo tema tem as 11 variáveis (a --surface saiu com a gaveta da M2: o cartão P1 usa os tokens das ilhas), e só elas', () => {
    assert.equal(THEME_VARS.length, 11);
    assert.ok(!(THEME_VARS as readonly string[]).includes('--surface'));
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
  });

  // L20: --muted e --text contra --bg, a palavra atual, o texto sobre --chip (aviso e código) e a frase em
  // leitura (--sentence, modo foco desligado), ≥ 4,5:1.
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
        ['--text/--sentence', v['--text'], v['--sentence']],
      ];
      for (const [name, fg, bg] of pairs) {
        const c = contrast(fg, bg);
        assert.ok(c >= 4.5, `${id} ${name}: ${c.toFixed(2)}:1`);
      }
    });
  }

  // O foco (outline --accent, 2 px) dos controles que moram no fundo do tema: o texto e o × do cabeçalho.
  for (const id of THEME_IDS) {
    test(`foco: --accent ≥ 3:1 sobre o --bg no tema ${id}`, () => {
      const v = THEMES[id].vars;
      assert.ok(contrast(v['--accent'], v['--bg']) >= 3, `${id} --accent/--bg`);
    });
  }

  test('a conta de contraste confere com um par conhecido', () => {
    assert.equal(contrast('#000000', '#FFFFFF').toFixed(1), '21.0');
    assert.equal(contrast('#777777', '#FFFFFF').toFixed(2), '4.48');
  });
});

// Cartão de ajustes (prancha P1) e os controles dele no cabeçalho: pretos em qualquer tema, nos tokens das ilhas.
describe('contraste do cartão de ajustes (P1)', () => {
  const v = ISLAND_VARS;
  test('texto ≥ 4,5:1 sobre o preto do cartão (#0A0A0C) e sobre os cartões e botões de dentro (#1E1F24)', () => {
    assert.equal(v['--isl-bg'], '#0A0A0C');
    assert.equal(v['--isl-raised'], '#1E1F24');
    const pairs: [string, string, string][] = [
      // rótulos de seção, valores dos ranges, notas e dicas (11–12 px) em --isl-muted
      ['texto/cartão', v['--isl-text'], v['--isl-bg']],
      ['secundário/cartão', v['--isl-muted'], v['--isl-bg']],
      // fontes, sons, select, modo foco, música, segmentado
      ['texto/#1E1F24', v['--isl-text'], v['--isl-raised']],
      ['secundário/#1E1F24 (dica do modo foco, estado da música, "indisponível")', v['--isl-muted'], v['--isl-raised']],
      // escolhido (#2E3B5E), aba selecionada (clara) e hover (#2A2B30)
      ['texto do escolhido/#2E3B5E', v['--isl-on-text'], v['--isl-on']],
      ['aba selecionada (#0A0A0C sobre #E4E4E7)', v['--isl-bg'], v['--isl-text']],
      ['texto/hover #2A2B30', v['--isl-text'], v['--isl-line']],
      // ícone e "indisponível" (--isl-muted) num botão de som com o hover (#2A2B30)
      ['secundário/hover #2A2B30', v['--isl-muted'], v['--isl-line']],
    ];
    for (const [name, fg, bg] of pairs) {
      const c = contrast(fg, bg);
      assert.ok(c >= 4.5, `${name}: ${c.toFixed(2)}:1`);
    }
  });

  test('destaque e contornos ≥ 3:1: anel do escolhido, pílula aberta, preenchimento e bolinha dos ranges, interruptor', () => {
    const pairs: [string, string, string][] = [
      ['acento/cartão (anel do tema escolhido, foco, bolinha do range)', v['--isl-accent'], v['--isl-bg']],
      ['acento/#1E1F24 (bolinha e preenchimento nos cartões, Modo foco ligado)', v['--isl-accent'], v['--isl-raised']],
      ['acento/#2E3B5E (anel de dentro do escolhido, ícone do som que toca)', v['--isl-accent'], v['--isl-on']],
      ['acento/trilho (o preenchimento contra o resto do trilho)', v['--isl-accent'], v['--isl-line']],
      ['interruptor desligado/#1E1F24', v['--isl-muted'], v['--isl-raised']],
      ['bolinha do interruptor/trilho desligado', v['--isl-bg'], v['--isl-muted']],
      ['bolinha do interruptor/trilho ligado', v['--isl-bg'], v['--isl-accent']],
      ['aba selecionada/segmentado', v['--isl-text'], v['--isl-raised']],
      ['contorno de foco do tile (--isl-text)/cartão', v['--isl-text'], v['--isl-bg']],
    ];
    for (const [name, fg, bg] of pairs) {
      const c = contrast(fg, bg);
      assert.ok(c >= 3, `${name}: ${c.toFixed(2)}:1`);
    }
  });

  test('pílula da aba aberta no cabeçalho: o anel --isl-accent se distingue do anel normal (--isl-line) e da pílula', () => {
    assert.ok(contrast(v['--isl-accent'], v['--isl-bg']) >= 3);
    assert.ok(contrast(v['--isl-accent'], v['--isl-line']) >= 3);
  });

  test('a medida morde: o secundário sobre o escolhido (#2E3B5E) não passa de 4,5:1 (por isso o "indisponível" vai em currentColor)', () => {
    assert.ok(contrast(v['--isl-muted'], v['--isl-on']) < 4.5);
  });
});

// Painel de vidro: o fundo depende do que está atrás, e o que passa atrás é o artigo, não só o fundo do tema:
// uma imagem clara, ou o texto claro do noite. Pior caso real: uma imagem BRANCA por baixo, em qualquer tema; a
// conta compõe também sobre o --bg de cada tema. O que o navegador faz, em sRGB: saturate e brightness do filtro no
// que está atrás (o blur de uma cor lisa não muda nada), a tinta do --isl-bg por cima e, nos cartões e botões de
// dentro, o --isl-raised (ou o --isl-line no hover, o --isl-on no escolhido) por cima dela. Lê os números dos
// próprios tokens: mexer neles refaz a conta.
type Rgb = [number, number, number];
function rgb(c: string): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(c);
  if (hex) {
    const n = Number.parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const m = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(c);
  if (!m) throw new Error(`cor não é #RRGGBB nem rgba(): ${c}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}
function alphaOf(c: string): number {
  const m = /^rgba\(\d+,\d+,\d+,([\d.]+)\)$/.exec(c);
  return m ? Number(m[1]) : 1;
}
/** `fg` (com o alpha dele) sobre `bg` opaco. */
function layer(fg: string, bg: Rgb): Rgb {
  const a = alphaOf(fg);
  const f = rgb(fg);
  return [0, 1, 2].map((i) => a * f[i] + (1 - a) * bg[i]) as Rgb;
}
/** saturate(s) e brightness(b) do filter, nas matrizes da spec de Filter Effects, com o corte em 0–255. */
function filtered(bg: Rgb, filter: string): Rgb {
  const s = Number(/saturate\(([\d.]+)%\)/.exec(filter)?.[1] ?? 100) / 100;
  const b = Number(/brightness\(([\d.]+)\)/.exec(filter)?.[1] ?? 1);
  const m = [
    [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s],
  ];
  const clamp = (x: number) => Math.min(255, Math.max(0, x));
  return m.map((row) => clamp(clamp(row[0] * bg[0] + row[1] * bg[1] + row[2] * bg[2]) * b)) as Rgb;
}
function lum(c: Rgb): number {
  const [r, g, b] = c.map((x) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** O vidro sobre um fundo liso `behind`: as superfícies compostas, com os tokens `vars`. */
function glass(behind: string, vars: Record<string, string> = GLASS_VARS) {
  const card = layer(vars['--isl-bg'], filtered(rgb(behind), vars['--isl-filter']));
  return {
    v: vars,
    card,
    raised: layer(vars['--isl-raised'], card),
    hover: layer(vars['--isl-line'], card),
    on: layer(vars['--isl-on'], card),
  };
}
const WHITE = '#FFFFFF';

describe('contraste do painel de vidro (pior caso: uma imagem branca atrás; e o --bg de cada tema)', () => {
  test('a conta da composição confere: tinta opaca cobre, transparente some, brightness(.5) divide', () => {
    assert.deepEqual(layer('#123456', [1, 2, 3]), rgb('#123456'));
    assert.deepEqual(layer('rgba(255,255,255,0)', [1, 2, 3]), [1, 2, 3]);
    assert.deepEqual(filtered([200, 200, 200], 'saturate(170%) brightness(.5)').map(Math.round), [100, 100, 100], 'cinza não satura');
  });

  for (const id of THEME_IDS) {
    for (const [where, behind] of [['--bg', THEMES[id].vars['--bg']], ['imagem branca', WHITE]] as const) {
      test(`texto ≥ 4,5:1 no vidro do tema ${id} sobre ${where}: no fundo, nos cartões de dentro, no hover e no escolhido`, () => {
        const g = glass(behind);
        const text = rgb(g.v['--isl-text']);
        const muted = rgb(g.v['--isl-muted']);
        const pairs: [string, Rgb, Rgb][] = [
          ['texto/vidro', text, g.card],
          ['secundário/vidro (rótulos de seção, "11 min" da ilha, valores dos ranges)', muted, g.card],
          ['texto/cartão de dentro (fonte, painel, som, select, modo foco)', text, g.raised],
          ['secundário/cartão de dentro (dica do modo foco, volumes da aba Som, estado da música)', muted, g.raised],
          ['texto/hover', text, g.hover],
          ['texto do escolhido/--isl-on', rgb(ISLAND_VARS['--isl-on-text']), g.on],
          ['acento de texto/vidro (palavra do salto)', rgb(g.v['--isl-accent-text']), g.card],
        ];
        for (const [name, fg, bg] of pairs) {
          const c = ratio(fg, bg);
          assert.ok(c >= 4.5, `${id}/${where} ${name}: ${c.toFixed(2)}:1`);
        }
        // Contornos e destaques ≥ 3:1: o acento no vidro e a bolinha do interruptor no trilho desligado.
        assert.ok(ratio(rgb(ISLAND_VARS['--isl-accent']), g.card) >= 3, `${id}/${where} acento/vidro (ícones, anel, preenchimento)`);
        // Indicadores do cartão (bolinha e preenchimento dos ranges, Modo foco ligado) no --isl-accent-ui, nos
        // cartões de dentro e no fundo do cartão; a bolinha do interruptor (#0A0A0C) por cima dele.
        const ui = rgb(g.v['--isl-accent-ui']);
        assert.ok(ratio(ui, g.raised) >= 3, `${id}/${where} indicador/cartão de dentro: ${ratio(ui, g.raised).toFixed(2)}:1`);
        assert.ok(ratio(ui, g.card) >= 3, `${id}/${where} indicador/vidro`);
        assert.ok(ratio(rgb(ISLAND_VARS['--isl-ink']), ui) >= 3, `${id}/${where} bolinha do interruptor/ligado`);
        assert.ok(ratio(rgb(ISLAND_VARS['--isl-ink']), muted) >= 3, `${id}/${where} bolinha/trilho desligado`);
      });
    }
  }

  test('a medida morde: os valores da prancha não passam com o branco atrás', () => {
    const prancha = glass(WHITE, { ...GLASS_VARS, '--isl-filter': 'blur(28px) saturate(170%) brightness(.6)' });
    assert.ok(ratio(rgb(prancha.v['--isl-muted']), prancha.raised) < 4.5, 'brightness(.6): o secundário nos cartões de dentro');
    assert.ok(ratio(rgb(prancha.v['--isl-muted']), prancha.card) < 4.5, 'nem no fundo do cartão');
    const noite = glass(WHITE, { ...GLASS_VARS, '--isl-bg': 'rgba(18,18,22,.28)', '--isl-filter': 'blur(28px) saturate(170%) brightness(.95)' });
    assert.ok(ratio(rgb(noite.v['--isl-text']), noite.card) < 3, 'o vidro leve do noite (.28, .95) sobre uma imagem clara: texto ilegível');
    const d6 = glass(WHITE, { ...GLASS_VARS, '--isl-muted': '#D6D6DC' });
    assert.ok(ratio(rgb('#D6D6DC'), d6.raised) < 4.5, 'o secundário #D6D6DC da prancha, com .42, ainda não fecha nos cartões de dentro');
    assert.ok(ratio(rgb(ISLAND_VARS['--isl-accent']), glass(WHITE).card) < 4.5, 'o acento puro como texto também não: daí o --isl-accent-text');
    assert.ok(ratio(rgb(ISLAND_VARS['--isl-accent']), glass(WHITE).raised) < 3, 'nem como indicador nos cartões de dentro: daí o --isl-accent-ui');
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
