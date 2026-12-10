import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { parseHTML } from 'linkedom';
import { INJECTION_ERROR, NO_ARTICLE } from './core/library.ts';
import { SUPPORT_URL } from './core/links.ts';
import {
  BUSY_HINT,
  BUSY_LABEL,
  NO_ARTICLE_HINT,
  OPEN_LABEL,
  RETRY_LABEL,
  SUPPORT_LABEL,
  MUSIC_BUSY_LABEL,
  MUSIC_NO_READER_HINT,
  MUSIC_USE_LABEL,
  OPEN_PDF_LABEL,
  PDF_BUSY_HINT,
  PDF_CHIP_LABEL,
  PDF_FILE_ACCESS,
  PDF_NOTE,
  applyMusic,
  applyPdf,
  applyState,
  hintFor,
  type MusicView,
  setShortcut,
  setSupportLink,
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
  test('"Abrir no Undertone" com autofocus é o principal; além dele, o da página da extensão (PDF) e os dois da música', () => {
    const doc = popup();
    assert.deepEqual(Array.from(doc.querySelectorAll('button')).map((b) => b.id), ['open', 'pdf-ext', 'music-off', 'music-use']);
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
    ['"Desconectar" da música', '#8FA8E0', '#1E1F24'],
    ['erro da música', '#F4C7C3', '#0A0A0C'],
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

// ------------------------------------------------------------ música (M1)

describe('popup: seção "Música"', () => {
  const base: MusicView = { here: null, noReader: false, connected: null, busy: false, error: null };
  const view = (over: Partial<MusicView>): MusicView => ({ ...base, ...over });

  test('começa escondida; marcação acessível', () => {
    const doc = popup();
    assert.ok(hidden(doc, '#music'));
    assert.equal(q(doc, '#music').getAttribute('aria-labelledby'), 'music-label');
    assert.equal(text(doc, '#music-label'), 'Música');
    assert.equal(q(doc, '#music-hint').getAttribute('aria-live'), 'polite');
    assert.equal(text(doc, '#music-use .label'), MUSIC_USE_LABEL);
    assert.equal(MUSIC_USE_LABEL, 'Usar esta aba como música');
    assert.equal(q(doc, '#music-use').getAttribute('type'), 'button');
  });

  test('a aba não serve (leitor, chrome://) e nada conectado: a seção some', () => {
    const doc = popup();
    applyMusic(doc, view({ here: null }));
    assert.ok(hidden(doc, '#music'));
  });

  test('aba de um site com leitor aberto: "Usar esta aba como música", com o nome do site', () => {
    const doc = popup();
    applyMusic(doc, view({ here: 'open.spotify.com' }));
    assert.ok(!hidden(doc, '#music'));
    assert.ok(!hidden(doc, '#music-use'));
    assert.equal((q(doc, '#music-use') as HTMLButtonElement).disabled, false);
    assert.equal(text(doc, '#music-site'), 'open.spotify.com');
    assert.ok(hidden(doc, '#music-now'));
    assert.ok(hidden(doc, '#music-hint'));
  });

  test('sem leitor aberto: a ação segue habilitada; o clique mostra a dica numa linha, sem tom de erro', () => {
    const doc = popup();
    applyMusic(doc, view({ here: 'youtube.com' }));
    assert.equal((q(doc, '#music-use') as HTMLButtonElement).disabled, false);
    assert.ok(hidden(doc, '#music-hint'), 'antes do clique, nada de dica');
    applyMusic(doc, view({ here: 'youtube.com', noReader: true }));
    assert.equal((q(doc, '#music-use') as HTMLButtonElement).disabled, false, 'segue clicável: abrir o artigo e clicar de novo');
    assert.ok(!hidden(doc, '#music-hint'));
    assert.equal(text(doc, '#music-hint'), MUSIC_NO_READER_HINT);
    assert.equal(MUSIC_NO_READER_HINT, 'Abra um artigo no Undertone e clique aqui de novo');
    assert.equal(q(doc, '#music-hint').hasAttribute('data-tone'), false);
  });

  test('o erro do background passa à frente da dica de leitor', () => {
    const doc = popup();
    applyMusic(doc, view({ here: 'youtube.com', noReader: true, error: 'falhou' }));
    assert.equal(text(doc, '#music-hint'), 'falhou');
    assert.equal(q(doc, '#music-hint').getAttribute('data-tone'), 'error');
  });

  test('conectando: desabilitada, aria-busy, "Conectando…"', () => {
    const doc = popup();
    applyMusic(doc, view({ here: 'youtube.com', busy: true }));
    const btn = q(doc, '#music-use') as HTMLButtonElement;
    assert.equal(btn.disabled, true);
    assert.equal(btn.getAttribute('aria-busy'), 'true');
    assert.equal(text(doc, '#music-use .label'), MUSIC_BUSY_LABEL);
    applyMusic(doc, view({ here: 'youtube.com' }));
    assert.equal(btn.hasAttribute('aria-busy'), false);
    assert.equal(text(doc, '#music-use .label'), MUSIC_USE_LABEL);
  });

  test('esta aba já é a música: mostra qual é e o "Desconectar", sem oferecer de novo', () => {
    const doc = popup();
    applyMusic(doc, view({ here: 'open.spotify.com', connected: { site: 'open.spotify.com', title: 'Song • Artist', isHere: true } }));
    assert.ok(!hidden(doc, '#music-now'));
    assert.equal(text(doc, '#music-now-site'), 'open.spotify.com');
    assert.equal(text(doc, '#music-now-title'), 'Song • Artist');
    assert.equal(text(doc, '#music-off'), 'Desconectar');
    assert.ok(hidden(doc, '#music-use'));
    assert.ok(hidden(doc, '#music-site'));
  });

  test('outra aba conectada: mostra qual é, e esta aba pode tomar o lugar', () => {
    const doc = popup();
    applyMusic(doc, view({ here: 'youtube.com', connected: { site: 'open.spotify.com', title: '', isHere: false } }));
    assert.ok(!hidden(doc, '#music-now'));
    assert.ok(hidden(doc, '#music-now-title'), 'sem título, só o site');
    assert.ok(!hidden(doc, '#music-use'));
  });

  test('no leitor (here null) com música conectada: só a música e o "Desconectar"', () => {
    const doc = popup();
    applyMusic(doc, view({ here: null, connected: { site: 'open.spotify.com', title: 'x', isHere: false } }));
    assert.ok(!hidden(doc, '#music'));
    assert.ok(hidden(doc, '#music-use'));
  });

  test('erro: a frase na dica, no tom de erro; título e erro entram como texto', () => {
    const doc = popup();
    applyMusic(doc, view({ here: 'a.com', error: '<b>falhou</b>' }));
    assert.equal(text(doc, '#music-hint'), '<b>falhou</b>');
    assert.equal(q(doc, '#music-hint').getAttribute('data-tone'), 'error');
    assert.equal(q(doc, '#music-hint').children.length, 0);
    applyMusic(doc, view({ here: 'a.com', connected: { site: 'a.com', title: '<img src=x>', isHere: true } }));
    assert.equal(q(doc, '#music-now-title').children.length, 0);
    assert.equal(q(doc, '#music-hint').hasAttribute('data-tone'), false);
  });
});

// ------------------------------------------------------------ rodapé: apoio

describe('popup: link de apoio no rodapé', () => {
  test('é um <a> no fim do cartão, para aba nova sem opener nem referrer, com o ☕ fora do nome acessível', () => {
    const doc = popup();
    const link = q(doc, 'a#support');
    assert.equal(doc.querySelector('main')?.lastElementChild, link, 'depois da seção Música');
    assert.equal(link.getAttribute('target'), '_blank');
    assert.deepEqual((link.getAttribute('rel') ?? '').split(/\s+/).sort(), ['noopener', 'noreferrer']);
    assert.equal(q(doc, '#support > span').getAttribute('aria-hidden'), 'true');
    assert.equal(q(doc, '#support > span').textContent, '☕');
    assert.equal(text(doc, '#support').replace('☕', '').trim(), SUPPORT_LABEL);
    assert.ok(hidden(doc, '#support'), 'começa escondido, até o popup.ts pôr o endereço');
  });

  test('com o endereço https aparece e aponta para ele', () => {
    const doc = popup();
    assert.equal(setSupportLink(doc, SUPPORT_URL), true);
    assert.equal(hidden(doc, '#support'), false);
    assert.equal(q(doc, '#support').getAttribute('href'), SUPPORT_URL);
  });

  test('endereço que não é https: fica escondido e sem destino', () => {
    for (const bad of ['javascript:alert(1)', 'http://www.buymeacoffee.com/x', '']) {
      const doc = popup();
      assert.equal(setSupportLink(doc, bad), false, bad);
      assert.ok(hidden(doc, '#support'), bad);
      assert.equal(q(doc, '#support').getAttribute('href'), '#', bad);
    }
  });

  test('discreto: 12 px, centralizado, na cor secundária (#A0A0A8 sobre #0A0A0C, já no teste de contraste)', () => {
    const rule = /#support\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? '';
    assert.match(rule, /font-size\s*:\s*12px/);
    assert.match(rule, /align-self\s*:\s*center/);
    assert.match(rule, /color\s*:\s*#A0A0A8/i);
  });
});

describe('popup: PDF', () => {
  const web = { name: 'On Rain.pdf', where: 'example.com', needsFileAccess: false };

  test('PDF da web: cartão "Nesta aba · PDF" com ícone, nome e site; "Ler este PDF" e a nota embaixo', () => {
    const doc = popup();
    applyState(doc, { kind: 'idle' });
    applyPdf(doc, web);
    assert.equal(q(doc, 'main').getAttribute('data-kind'), 'pdf');
    assert.equal(text(doc, '#chip-label'), PDF_CHIP_LABEL);
    assert.equal(hidden(doc, '#chip .pdf-ico'), false);
    assert.equal(text(doc, '#tab-title'), 'On Rain.pdf');
    assert.equal(text(doc, '#tab-where'), 'example.com');
    assert.equal(hidden(doc, '#chip'), false);
    assert.equal(text(doc, '#open .label'), OPEN_PDF_LABEL);
    assert.equal(text(doc, '#pdf-note'), PDF_NOTE);
    assert.equal(hidden(doc, '#pdf-file'), true);
    applyState(doc, { kind: 'busy' });
    assert.equal(text(doc, '#hint'), PDF_BUSY_HINT);
    applyState(doc, { kind: 'idle' });
    assert.equal(text(doc, '#open .label'), OPEN_PDF_LABEL, 'volta ao rótulo do PDF depois do ocupado');
  });

  test('PDF do computador sem acesso a arquivos: no lugar do botão, como ligar e "Abrir a página da extensão"', () => {
    const doc = popup();
    applyState(doc, { kind: 'idle' });
    applyPdf(doc, { name: 'notes.pdf', where: 'No seu computador', needsFileAccess: true });
    assert.equal(hidden(doc, '#open'), true);
    assert.equal(hidden(doc, '#pdf-note'), true);
    assert.equal(hidden(doc, '#pdf-file'), false);
    assert.equal(text(doc, '#pdf-file-text'), PDF_FILE_ACCESS);
    assert.equal(text(doc, '#pdf-ext'), 'Abrir a página da extensão');
    assert.match(text(doc, '#pdf-file .after'), /Depois, volte aqui e clique em “Ler este PDF”/);
    assert.equal(text(doc, '#tab-where'), 'No seu computador');
  });

  test('PDF do computador com acesso a arquivos: "Ler este PDF" e a nota de sempre (nenhum pedido de permissão)', () => {
    const doc = popup();
    applyState(doc, { kind: 'idle' });
    applyPdf(doc, { name: 'notes.pdf', where: 'No seu computador', needsFileAccess: false });
    assert.equal(hidden(doc, '#open'), false);
    assert.equal(hidden(doc, '#pdf-file'), true);
    assert.equal(text(doc, '#pdf-note'), PDF_NOTE);
    assert.doesNotMatch(text(doc, '#pdf-note'), /pergunta/);
  });

  test('sem PDF (null) volta ao cartão e ao botão do artigo', () => {
    const doc = popup();
    applyState(doc, { kind: 'idle' });
    applyPdf(doc, web);
    applyPdf(doc, null);
    assert.equal(q(doc, 'main').hasAttribute('data-kind'), false);
    assert.equal(text(doc, '#chip-label'), 'Nesta aba');
    assert.equal(hidden(doc, '#chip .pdf-ico'), true);
    assert.equal(hidden(doc, '#tab-where'), true);
    assert.equal(text(doc, '#open .label'), OPEN_LABEL);
    assert.equal(hidden(doc, '#pdf-note'), true);
  });
});
