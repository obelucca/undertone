import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { parseHTML } from 'linkedom';
import { Ambience } from './ambience.ts';
import {
  NO_VOICE_NOTICE, createHighlighter, formatRate, fractionToWord, keyAction, metaMinutes, minutesLeft, mountReader,
  nearestRate, paragraphStarts, progressLabel, soundSummary, statusText, trapIndex, wordFraction, type KeyTarget,
} from './app.ts';
import { Narrator } from './narrator.ts';
import { DEFAULT_SETTINGS, flushPending, setStorage, type StorageLike } from './settings.ts';
import { READER_CSS } from './styles.ts';
import { THEMES, THEME_IDS } from './themes.ts';
import type { Article, Block, BlockKind, ReadingModel, Sentence, Word } from './types.ts';

// ---------------------------------------------------------------- modelo feito à mão (independe do P1)

/** Cada item: [tipo, nº de palavras]. Uma frase por bloco; não falados têm 0 palavras (L4). */
function makeModel(spec: [BlockKind, number][]): ReadingModel {
  const blocks: Block[] = [];
  const sentences: Sentence[] = [];
  const words: Word[] = [];
  for (const [kind, n] of spec) {
    const b = blocks.length;
    const spoken = n > 0 && !['caption', 'code', 'image'].includes(kind);
    const firstWord = words.length;
    const firstSentence = sentences.length;
    if (spoken) {
      for (let i = 0; i < n; i++) words.push({ block: b, sentence: sentences.length, start: i * 2, end: i * 2 + 1 });
      sentences.push({ block: b, start: 0, end: n * 2 - 1, firstWord, lastWord: words.length - 1 });
    }
    blocks.push({
      kind, level: kind === 'title' ? 1 : kind === 'heading' ? 2 : 0, text: 'x '.repeat(n).trim(), src: null, alt: '',
      spoken, firstSentence, sentenceCount: spoken ? 1 : 0, firstWord, wordCount: spoken ? n : 0,
    });
  }
  return { lang: 'en', blocks, sentences, words };
}

// título(3) · parágrafo(5) · legenda · heading(2) · item(4) · quote(6) = 20 palavras, 4 contados
const model = makeModel([['title', 3], ['paragraph', 5], ['caption', 0], ['heading', 2], ['item', 4], ['quote', 6]]);

describe('rótulo de progresso (L7)', () => {
  test('título, parágrafos e fim', () => {
    assert.equal(progressLabel(model, 0), 'Título');
    assert.equal(progressLabel(model, 2), 'Título');
    assert.equal(progressLabel(model, 3), 'Parágrafo 1 de 4');
    assert.equal(progressLabel(model, 8), 'Parágrafo 2 de 4'); // o heading conta; a legenda não
    assert.equal(progressLabel(model, 10), 'Parágrafo 3 de 4');
    assert.equal(progressLabel(model, 19), 'Parágrafo 4 de 4');
    assert.equal(progressLabel(model, 19, true), 'Fim do artigo');
    assert.equal(progressLabel(model, 20), 'Fim do artigo');
  });

  test('bloco "falado" sem palavra (L2) não conta', () => {
    const m = makeModel([['title', 2], ['paragraph', 0], ['paragraph', 3]]);
    assert.equal(progressLabel(m, 2), 'Parágrafo 1 de 1');
  });

  test('marcas da barra: início de cada parágrafo contado', () => {
    assert.deepEqual([...paragraphStarts(model)], [3, 8, 10, 14]);
  });
});

describe('escala da barra: preenchimento, marcas e clique', () => {
  test('a palavra 0 em 0, a última em 1; uma palavra só fica em 0', () => {
    assert.equal(wordFraction(0, 20), 0);
    assert.equal(wordFraction(19, 20), 1);
    assert.equal(wordFraction(0, 1), 0);
    assert.equal(wordFraction(0, 0), 0);
    assert.equal(fractionToWord(0.5, 1), 0);
    assert.equal(fractionToWord(1, 20), 19);
    assert.equal(fractionToWord(-1, 20), 0);
  });

  test('clicar exatamente na marca leva à primeira palavra do parágrafo', () => {
    const total = model.words.length; // 20
    for (const start of paragraphStarts(model)) {
      assert.equal(fractionToWord(wordFraction(start, total), total), start, `marca ${start}`);
    }
    // Na escala antiga (start / total) a marca do 4º parágrafo caía na última palavra do 3º.
    assert.equal(fractionToWord(14 / total, total), 13);
  });
});

describe('prisão de foco (índices)', () => {
  test('Tab circula, Shift+Tab volta, fora da lista entra pela ponta', () => {
    assert.equal(trapIndex(4, 3, false), 0, 'Tab no último volta ao primeiro');
    assert.equal(trapIndex(4, 0, true), 3, 'Shift+Tab no primeiro vai ao último');
    assert.equal(trapIndex(4, 1, false), 2);
    assert.equal(trapIndex(4, 2, true), 1);
    assert.equal(trapIndex(4, -1, false), 0);
    assert.equal(trapIndex(4, -1, true), 3);
    assert.equal(trapIndex(0, -1, false), -1);
  });
});

describe('minutos', () => {
  test('restantes = ceil(palavras restantes / (150 × velocidade))', () => {
    const big = makeModel([['title', 1], ['paragraph', 899]]); // 900 palavras
    assert.equal(minutesLeft(big, 0, 1), 6);
    assert.equal(minutesLeft(big, 0, 0.9), 7); // 900 / 135 = 6,67
    assert.equal(minutesLeft(big, 0, 1.2), 5);
    assert.equal(minutesLeft(big, 899, 1), 1); // falta 1 palavra
    assert.equal(minutesLeft(big, 900, 1), 0);
    assert.equal(minutesLeft(big, 750, 1), 1);
    assert.equal(minutesLeft(big, 749, 1), 2);
  });

  test('meta (L8): a 1×, no mínimo 1', () => {
    assert.equal(metaMinutes(0), 1);
    assert.equal(metaMinutes(150), 1);
    assert.equal(metaMinutes(151), 2);
  });

  test('texto do rodapé', () => {
    assert.equal(statusText(model, 0, 1), 'Título · 1 min restante');
    const big = makeModel([['title', 1], ['paragraph', 899]]);
    assert.equal(statusText(big, 5, 0.9), 'Parágrafo 1 de 1 · 7 min restantes');
    assert.equal(statusText(big, 5, 0.9, true), 'Fim do artigo');
  });
});

describe('resumo do som', () => {
  test('na ordem de SOUNDS, ou "Sem som de fundo"', () => {
    const layers = structuredClone(DEFAULT_SETTINGS.layers);
    assert.equal(soundSummary(layers), 'Sem som de fundo');
    layers.marrom.on = true;
    layers.chuva.on = true;
    assert.equal(soundSummary(layers), 'Chuva + Ruído marrom');
    layers.rosa.on = true;
    assert.equal(soundSummary(layers), 'Chuva + Ruído marrom + Ruído rosa');
  });
});

describe('velocidade', () => {
  test('rótulo e a mais próxima', () => {
    assert.equal(formatRate(0.7), '0,7×');
    assert.equal(formatRate(1), '1×');
    assert.equal(formatRate(1.2), '1,2×');
    assert.equal(nearestRate(0.95), 0.9);
    assert.equal(nearestRate(1.15), 1.2);
  });
});

describe('tecla → ação', () => {
  const body: KeyTarget = { tag: 'BODY' };
  const k = (key: string, mods: { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean } = {}) => ({ key, ...mods });

  test('atalhos básicos', () => {
    assert.equal(keyAction(k(' '), body), 'toggle');
    assert.equal(keyAction(k(' '), null), 'toggle');
    assert.equal(keyAction(k('ArrowLeft'), body), 'backWord');
    assert.equal(keyAction(k('ArrowRight'), body), 'forwardWord');
    assert.equal(keyAction(k('ArrowLeft', { shiftKey: true }), body), 'backSentence');
    assert.equal(keyAction(k('ArrowRight', { shiftKey: true }), body), 'forwardSentence');
    assert.equal(keyAction(k('Escape'), body), 'escape');
    assert.equal(keyAction(k('a'), body), null);
    assert.equal(keyAction(k('ArrowUp'), body), null);
  });

  test('com Ctrl/Alt/Meta: nada', () => {
    assert.equal(keyAction(k(' ', { ctrlKey: true }), body), null);
    assert.equal(keyAction(k('ArrowLeft', { altKey: true }), body), null);
    assert.equal(keyAction(k('ArrowRight', { metaKey: true }), body), null);
  });

  test('L9: Espaço em botão, switch e slider fica nativo; setas no botão são nossas', () => {
    assert.equal(keyAction(k(' '), { tag: 'BUTTON' }), null);
    assert.equal(keyAction(k(' '), { tag: 'DIV', role: 'switch' }), null);
    assert.equal(keyAction(k(' '), { tag: 'DIV', role: 'slider' }), null);
    assert.equal(keyAction(k('ArrowRight'), { tag: 'BUTTON' }), 'forwardWord');
    assert.equal(keyAction(k('ArrowRight'), { tag: 'DIV', role: 'slider' }), 'forwardWord');
  });

  test('range: Espaço e setas nativos, Esc nosso', () => {
    const range: KeyTarget = { tag: 'INPUT', type: 'range' };
    assert.equal(keyAction(k(' '), range), null);
    assert.equal(keyAction(k('ArrowLeft'), range), null);
    assert.equal(keyAction(k('ArrowRight', { shiftKey: true }), range), null);
    assert.equal(keyAction(k('Escape'), range), 'escape');
  });

  test('campos de texto, select e contenteditable: ignorados (menos Esc)', () => {
    for (const t of [{ tag: 'INPUT', type: 'text' }, { tag: 'INPUT' }, { tag: 'TEXTAREA' }, { tag: 'SELECT' }, { tag: 'DIV', editable: true }]) {
      assert.equal(keyAction(k(' '), t), null, JSON.stringify(t));
      assert.equal(keyAction(k('ArrowLeft'), t), null, JSON.stringify(t));
    }
    assert.equal(keyAction(k('Escape'), { tag: 'SELECT' }), 'escape');
  });
});

// ---------------------------------------------------------------- DOM (linkedom)

let dom: ReturnType<typeof parseHTML>;
const saved = new Map<string, unknown>();

before(() => {
  dom = parseHTML('<!doctype html><html><head></head><body><div id="app"></div></body></html>');
  // buildModel (P1) usa o DOMParser global.
  (globalThis as { DOMParser?: unknown }).DOMParser = dom.DOMParser;
  const fake: StorageLike = {
    async get(key) {
      return saved.has(key) ? { [key]: saved.get(key) } : {};
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) saved.set(k, v);
    },
  };
  setStorage(fake);
});

after(async () => {
  await flushPending();
  setStorage(null);
});

describe('karaokê incremental', () => {
  function setup() {
    const { document } = parseHTML('<!doctype html><html><body></body></html>');
    const m = makeModel([['title', 2], ['paragraph', 4], ['paragraph', 3]]);
    const span = () => document.createElement('span');
    const blockEls = m.blocks.map(() => document.createElement('p'));
    const sentenceEls = m.sentences.map(span);
    const wordEls = m.words.map(span);
    return { m, h: createHighlighter(m, blockEls, sentenceEls, wordEls), blockEls, sentenceEls, wordEls };
  }
  const cls = (els: HTMLElement[], c: string) => els.map((e) => (e.classList.contains(c) ? 1 : 0)).join('');

  test('avança palavra a palavra, troca de bloco e volta', () => {
    const { h, blockEls, sentenceEls, wordEls } = setup();
    assert.equal(h.show(2), true); // 1ª palavra do parágrafo 1
    assert.equal(cls(blockEls, 'on'), '010');
    assert.equal(cls(sentenceEls, 'on'), '010');
    assert.equal(cls(wordEls, 'on'), '001000000');
    assert.equal(cls(wordEls, 'read'), '000000000');
    assert.equal(h.show(4), false);
    assert.equal(cls(wordEls, 'read'), '001100000');
    assert.equal(cls(wordEls, 'on'), '000010000');
    assert.equal(h.show(5), false);
    assert.equal(cls(wordEls, 'read'), '001110000');
    assert.equal(h.show(3), false); // salto para trás no mesmo bloco
    assert.equal(cls(wordEls, 'read'), '001000000');
    assert.equal(h.show(6), true); // bloco seguinte: o velho é limpo, o novo começa "a vir"
    assert.equal(cls(wordEls, 'read'), '000000000');
    assert.equal(cls(blockEls, 'on'), '001');
    assert.equal(h.show(8), false);
    assert.equal(cls(wordEls, 'read'), '000000110');
    assert.equal(h.show(1), true); // volta ao título
    assert.equal(cls(wordEls, 'read'), '100000000');
    assert.equal(cls(blockEls, 'on'), '100');
    assert.equal(h.block, 0);
  });

  test('frases terminadas do bloco atual ganham .read (e só elas, e só no bloco atual)', () => {
    const { document } = parseHTML('<!doctype html><html><body></body></html>');
    // bloco 0: frases 0 (palavras 0-2) e 1 (3-4); bloco 1: frases 2 (5-6) e 3 (7-8)
    const words: Word[] = [];
    const sentences: Sentence[] = [];
    const blocks: Block[] = [];
    for (const [b, sizes] of [[0, [3, 2]], [1, [2, 2]]] as [number, number[]][]) {
      const firstWord = words.length;
      const firstSentence = sentences.length;
      for (const n of sizes) {
        const fw = words.length;
        for (let k = 0; k < n; k++) words.push({ block: b, sentence: sentences.length, start: 0, end: 1 });
        sentences.push({ block: b, start: 0, end: 1, firstWord: fw, lastWord: words.length - 1 });
      }
      blocks.push({
        kind: 'paragraph', level: 0, text: 'x', src: null, alt: '', spoken: true,
        firstSentence, sentenceCount: sizes.length, firstWord, wordCount: words.length - firstWord,
      });
    }
    const m: ReadingModel = { lang: 'en', blocks, sentences, words };
    const span = () => document.createElement('span');
    const sentenceEls = m.sentences.map(span);
    const h = createHighlighter(m, m.blocks.map(() => document.createElement('p')), sentenceEls, m.words.map(span));
    const read = () => sentenceEls.map((e) => (e.classList.contains('read') ? 1 : 0)).join('');
    h.show(2);
    assert.equal(read(), '0000', 'a frase atual não está terminada');
    h.show(3);
    assert.equal(read(), '1000', 'passou da frase 0');
    h.show(4);
    assert.equal(read(), '1000');
    h.show(1); // salto para trás no bloco
    assert.equal(read(), '0000');
    h.show(4);
    assert.equal(read(), '1000');
    h.show(7); // bloco seguinte: as do bloco velho saem
    assert.equal(read(), '0010');
    h.show(0); // volta ao bloco 0
    assert.equal(read(), '0000');
  });

  test('só toca nas palavras entre a marca anterior e a nova', () => {
    const { h, wordEls } = setup();
    h.show(2);
    let touched = 0;
    let depth = 0; // o classList do linkedom chama add/remove por dentro: conta só a chamada de fora
    const wrap = (fn: (...t: string[]) => void) => (...t: string[]) => {
      if (depth === 0) touched++;
      depth++;
      try {
        fn(...t);
      } finally {
        depth--;
      }
    };
    for (const w of wordEls) {
      const list = w.classList;
      list.add = wrap(list.add.bind(list));
      list.remove = wrap(list.remove.bind(list));
    }
    h.show(3);
    // .read na 2, .on sai da 2 e entra na 3: três toques, nenhum fora do trecho
    assert.equal(touched, 3);
  });
});

function article(paragraphs: string[], url = 'https://ex.com/artigo'): Article {
  return {
    id: 'a1', url, title: 'Why your mind wanders', byline: 'Ana', siteName: 'ex.com', lang: 'en',
    contentHtml: paragraphs.map((p) => `<p>${p}</p>`).join(''), savedAt: 0,
  };
}

interface KeyInit {
  shiftKey?: boolean;
  /** Tecla de verdade (padrão) ou forjada por script (false). */
  isTrusted?: boolean;
  /** Onde nasce o evento; padrão: a window. */
  target?: EventTarget;
}

/** Evento de teclado no linkedom; registra se alguém chamou stopPropagation. */
function key(type: 'keydown' | 'keyup' | 'keypress', k: string, init: KeyInit = {}) {
  const e = new dom.window.Event(type, { bubbles: true, cancelable: true }) as Event & { key: string; stopped: boolean };
  Object.defineProperty(e, 'key', { value: k });
  Object.defineProperty(e, 'shiftKey', { value: !!init.shiftKey });
  Object.defineProperty(e, 'isTrusted', { value: init.isTrusted ?? true });
  e.stopped = false;
  const stop = e.stopPropagation.bind(e);
  e.stopPropagation = () => {
    e.stopped = true;
    stop();
  };
  (init.target ?? dom.window).dispatchEvent(e);
  return e;
}

function keydown(k: string, init: KeyInit = {}) {
  return key('keydown', k, init);
}

function click(node: Element) {
  node.dispatchEvent(new dom.window.Event('click', { bubbles: true }));
}

describe('mountReader no linkedom (estrutura e ARIA; sem layout)', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));

  test('aba: monta parado no título, com cabeçalho, gaveta fechada e rodapé', async () => {
    const host = dom.document.getElementById('app') as HTMLElement;
    const handle = await mountReader(host, article(['One two three four.', 'Five six seven.']), { mode: 'tab' });
    await tick();
    const root = host.querySelector('.ut-root') as HTMLElement;
    assert.ok(root);
    assert.equal(root.getAttribute('role'), null, 'na aba não é diálogo');
    assert.ok(root.classList.contains('ut-focus'), 'modo foco ligado por padrão');
    assert.equal(root.style.getPropertyValue('--bg'), '#F4ECD8', 'tema sépia nas variáveis da .ut-root');
    assert.equal(root.style.getPropertyValue('--size'), '22px');

    // cabeçalho
    const hbtns = [...root.querySelectorAll('.ut-header button')].map((b) => b.getAttribute('aria-label'));
    assert.deepEqual(hbtns, ['Aparência', 'Som'], 'sem fechar nem abrir fora na aba');
    assert.equal(root.querySelector('.ut-doc-title')?.textContent, 'Why your mind wanders');

    // texto: título marcado, primeira palavra atual
    assert.ok(root.querySelector('.ut-text .ut-title-block')?.classList.contains('on'));
    assert.equal(root.querySelector('.ut-w.on')?.getAttribute('data-w'), '0');
    assert.equal(root.querySelector('.ut-text')?.getAttribute('lang'), 'en');

    // rodapé
    assert.match(root.querySelector('.ut-status')?.textContent ?? '', /^Título · \d+ min restantes?$/);
    const slider = root.querySelector('[role=slider]') as HTMLElement;
    assert.equal(slider.getAttribute('aria-valuenow'), '0');
    assert.equal(slider.getAttribute('aria-valuemin'), '0');
    assert.ok(Number(slider.getAttribute('aria-valuemax')) > 0);
    assert.equal(root.querySelectorAll('.ut-mark').length, 2, 'uma marca por parágrafo');
    const transport = [...root.querySelectorAll('.ut-transport button')].map((b) => b.getAttribute('aria-label'));
    assert.deepEqual(transport, ['Voltar a frase', 'Voltar uma palavra', 'Ouvir (Espaço)', 'Avançar uma palavra', 'Próxima frase']);
    for (const b of root.querySelectorAll('.ut-transport button')) assert.ok(b.getAttribute('title'), 'title com o atalho');
    const rates = [...root.querySelectorAll('.ut-rate')];
    assert.deepEqual(rates.map((b) => b.textContent), ['0,7×', '0,8×', '0,9×', '1×', '1,2×']);
    assert.deepEqual(rates.map((b) => b.getAttribute('aria-pressed')), ['false', 'false', 'true', 'false', 'false']);
    assert.equal(root.querySelector('.ut-soundbtn-text')?.textContent, 'Sem som de fundo');

    // gaveta: abre na aba, clicar de novo fecha, Esc fecha
    const drawer = root.querySelector('.ut-drawer') as HTMLElement;
    const [lookBtn, soundBtn] = [...root.querySelectorAll('.ut-header button')] as HTMLElement[];
    assert.equal(drawer.hidden, true);
    click(lookBtn);
    assert.equal(drawer.hidden, false);
    assert.equal(lookBtn.getAttribute('aria-expanded'), 'true');
    assert.equal((root.querySelector('[aria-labelledby=ut-look-title]') as HTMLElement).hidden, false);
    click(soundBtn);
    assert.equal(lookBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(soundBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(root.querySelector('.ut-soundbtn')?.getAttribute('aria-expanded'), 'true');
    click(soundBtn);
    assert.equal(drawer.hidden, true);
    click(lookBtn);
    const esc = keydown('Escape');
    assert.equal(drawer.hidden, true);
    assert.equal(esc.defaultPrevented, true);
    const esc2 = keydown('Escape');
    assert.equal(esc2.defaultPrevented, false, 'na aba, Esc sem gaveta não é nosso');

    // aparência: tema, switch de foco
    const themes = [...root.querySelectorAll('.ut-theme')];
    assert.deepEqual(themes.map((b) => b.getAttribute('aria-label')), ['Tema Papel', 'Tema Sépia', 'Tema Cinza', 'Tema Noite']);
    click(themes[3]);
    assert.equal(root.style.getPropertyValue('--bg'), '#16171A');
    assert.equal(themes[3].getAttribute('aria-pressed'), 'true');
    const sw = root.querySelector('[role=switch]') as HTMLElement;
    assert.equal(sw.getAttribute('aria-checked'), 'true');
    click(sw);
    assert.equal(sw.getAttribute('aria-checked'), 'false');
    assert.equal(root.classList.contains('ut-focus'), false);

    // som: liga dois, resumo na ordem de SOUNDS
    const toggles = [...root.querySelectorAll('.ut-sound-toggle')] as HTMLElement[];
    assert.equal(toggles.length, 6);
    click(toggles[2]);
    click(toggles[0]);
    assert.equal(toggles[0].getAttribute('aria-pressed'), 'true');
    assert.equal(root.querySelector('.ut-soundbtn-text')?.textContent, 'Chuva + Ruído marrom');
    assert.ok(root.querySelector('.ut-sound[data-id=chuva]')?.classList.contains('on'));

    // velocidade
    click(rates[4]);
    assert.equal(rates[4].getAttribute('aria-pressed'), 'true');
    assert.equal(rates[2].getAttribute('aria-pressed'), 'false');

    // sem voz no idioma (linkedom não tem speechSynthesis): aviso L11
    await new Promise((r) => setTimeout(r, 1700));
    assert.equal(root.querySelector('.ut-voice-hint')?.textContent, NO_VOICE_NOTICE);

    handle.destroy();
    handle.destroy(); // idempotente
    assert.equal(host.querySelector('.ut-root'), null);
    assert.equal(keydown('Escape').defaultPrevented, false, 'listener removido');
    await flushPending();
    const s = saved.get('settings') as { theme: string; rate: number; focus: boolean; layers: { chuva: { on: boolean } } };
    assert.equal(s.theme, 'noite');
    assert.equal(s.rate, 1.2);
    assert.equal(s.focus, false);
    assert.equal(s.layers.chuva.on, true);
    saved.delete('settings');
  });

  test('começa parado na palavra salva; índice fora do artigo é ignorado', async () => {
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    saved.set('positions', { 'https://ex.com/salvo': { i: 6, t: 1 } });
    const h1 = await mountReader(host, article(['One two three four.', 'Five six seven.'], 'https://ex.com/salvo#ancora'), { mode: 'tab' });
    const on = host.querySelector('.ut-w.on');
    assert.equal(on?.getAttribute('data-w'), '6');
    assert.equal(host.querySelector('[role=slider]')?.getAttribute('aria-valuenow'), '6');
    assert.equal(host.querySelector('.ut-play')?.getAttribute('aria-label'), 'Ouvir (Espaço)', 'parado');
    h1.destroy();

    saved.set('positions', { 'https://ex.com/longe': { i: 9999, t: 1 } });
    const h2 = await mountReader(host, article(['One two three.'], 'https://ex.com/longe'), { mode: 'tab' });
    assert.equal(host.querySelector('.ut-w.on')?.getAttribute('data-w'), '0');
    h2.destroy();
    host.remove();
  });

  test('overlay em shadow root: diálogo, fechar, Esc chama onClose depois de destruir', async () => {
    const el = dom.document.createElement('undertone-reader');
    dom.document.body.appendChild(el);
    const shadow = el.attachShadow({ mode: 'closed' });
    let closed = 0;
    let handle: { destroy(): void } | null = null;
    handle = await mountReader(shadow, article(['One two three.']), {
      mode: 'overlay',
      onClose: () => {
        closed++;
        assert.equal(shadow.querySelector('.ut-root'), null, 'já destruído quando onClose roda');
      },
      onOpenExternal: async () => ({ ok: true }),
    });
    const root = shadow.querySelector('.ut-root') as HTMLElement;
    assert.equal(root.getAttribute('role'), 'dialog');
    assert.equal(root.getAttribute('aria-modal'), 'true');
    const labels = [...root.querySelectorAll('.ut-header button')].map((b) => b.getAttribute('aria-label'));
    assert.deepEqual(labels, ['Aparência', 'Som', 'Abrir no Undertone', 'Fechar (Esc)']);
    // CSS: sem adoptedStyleSheets no linkedom, cai no <style> dentro do shadow root
    assert.ok(shadow.querySelector('style')?.textContent?.includes('.ut-root'));

    const esc = keydown('Escape');
    assert.equal(esc.defaultPrevented, true);
    assert.equal(closed, 1);
    assert.equal(shadow.querySelector('style'), null, 'CSS removido');
    handle.destroy();
    assert.equal(closed, 1);
    el.remove();
  });

  test('Abrir no Undertone: grava a posição antes, aceita destroy da casca e mostra erro', async () => {
    const el = dom.document.createElement('undertone-reader');
    dom.document.body.appendChild(el);
    const shadow = el.attachShadow({ mode: 'open' });
    saved.set('positions', { 'https://ex.com/ext': { i: 3, t: 1 } });
    let handle: { destroy(): void } | null = null;
    let posAtCall: unknown;
    let result: { ok: true } | { ok: false; error: string } = { ok: false, error: 'Falhou ao abrir.' };
    let closes = 0;
    handle = await mountReader(shadow, article(['One two three four five.'], 'https://ex.com/ext'), {
      mode: 'overlay',
      onClose: () => closes++,
      onOpenExternal: async () => {
        posAtCall = (saved.get('positions') as Record<string, { i: number }> | undefined)?.['https://ex.com/ext']?.i;
        if (result.ok) handle?.destroy(); // como a casca faz no sucesso
        return result;
      },
    });
    saved.delete('positions');
    const ext = [...shadow.querySelectorAll('.ut-header button')].find((b) => b.getAttribute('aria-label') === 'Abrir no Undertone') as HTMLElement;

    click(ext);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(posAtCall, 3, 'posição gravada antes de chamar');
    assert.equal(shadow.querySelector('.ut-notice')?.textContent, 'Falhou ao abrir.');
    assert.equal(shadow.querySelector('[role=status]'), shadow.querySelector('.ut-notice'));

    result = { ok: true };
    click(ext);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(shadow.querySelector('.ut-root'), null, 'a casca destruiu');
    assert.equal(closes, 0, 'o app não chama onClose de novo nesse caminho');
    el.remove();
  });
});

// ---------------------------------------------------------------- overlay: teclado, foco e gesto

/** Troca métodos de protótipo por espiões e devolve quem desfaz. */
function spyOn<T extends object>(proto: T, name: keyof T & string, fn: (orig: (...a: unknown[]) => unknown, self: unknown, args: unknown[]) => unknown) {
  const orig = (proto as Record<string, (...a: unknown[]) => unknown>)[name];
  (proto as Record<string, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
    return fn(orig, this, args);
  };
  return () => {
    (proto as Record<string, unknown>)[name] = orig;
  };
}

describe('overlay: as teclas não escapam para o site', () => {
  async function mountOverlay(onShadow = true) {
    const hostEl = dom.document.createElement('undertone-reader');
    dom.document.body.appendChild(hostEl);
    const target = onShadow ? hostEl.attachShadow({ mode: 'closed' }) : hostEl;
    const handle = await mountReader(target, article(['One two three four.', 'Five six seven.']), { mode: 'overlay' });
    const root = target.querySelector('.ut-root') as HTMLElement;
    return { hostEl, target, root, handle, done: () => (handle.destroy(), hostEl.remove()) };
  }

  test('keydown + keyup + keypress do Espaço: uma ação só; keyup/keypress das teclas tratadas param', async () => {
    let toggles = 0;
    const undo = spyOn(Narrator.prototype, 'toggle', () => void toggles++);
    try {
      const { done } = await mountOverlay();
      const down = keydown(' ');
      assert.equal(toggles, 1);
      assert.equal(down.defaultPrevented, true);
      for (const [type, k] of [['keyup', ' '], ['keypress', ' '], ['keyup', 'ArrowRight'], ['keyup', 'ArrowLeft'], ['keyup', 'Escape']] as const) {
        const e = key(type, k);
        assert.equal(e.defaultPrevented, true, `${type} ${k} prevenido`);
        assert.equal(e.stopped, true, `${type} ${k} parado`);
      }
      assert.equal(toggles, 1, 'keyup/keypress não disparam a ação de novo');
      const other = key('keyup', 'a');
      assert.equal(other.defaultPrevented, false, 'tecla não tratada: sem preventDefault na window');
      done();
      assert.equal(key('keyup', ' ').defaultPrevented, false, 'listeners de keyup saem no destroy');
    } finally {
      undo();
    }
  });

  test('tecla não tratada com alvo dentro do leitor não chega à bolha do document (e chega na aba)', async () => {
    const seen: string[] = [];
    const onDoc = (e: Event) => seen.push(`${e.type}:${(e as KeyboardEvent).key}`);
    for (const t of ['keydown', 'keyup', 'keypress']) dom.document.addEventListener(t, onDoc);
    try {
      // Host comum (sem shadow): no linkedom a bolha não atravessa o shadow root, e assim o teste mede algo.
      const { root, done } = await mountOverlay(false);
      const btn = root.querySelector('.ut-header button') as HTMLElement;
      let inner = 0;
      btn.addEventListener('keydown', () => inner++);
      for (const k of ['/', 's', 'k']) {
        key('keydown', k, { target: btn });
        key('keypress', k, { target: btn });
        key('keyup', k, { target: btn });
      }
      assert.equal(inner, 3, 'o nosso elemento recebeu a tecla');
      assert.deepEqual(seen, [], 'o document do site não recebeu nada');
      done();

      // Controle: na aba a mesma tecla sobe até o document.
      const tabHost = dom.document.createElement('div');
      dom.document.body.appendChild(tabHost);
      const h = await mountReader(tabHost, article(['One two.']), { mode: 'tab' });
      key('keydown', 's', { target: tabHost.querySelector('.ut-header button') as HTMLElement });
      assert.deepEqual(seen, ['keydown:s']);
      h.destroy();
      tabHost.remove();
    } finally {
      for (const t of ['keydown', 'keyup', 'keypress']) dom.document.removeEventListener(t, onDoc);
    }
  });

  test('evento forjado (isTrusted falso) é ignorado no overlay e aceito na aba', async () => {
    let toggles = 0;
    const undo = spyOn(Narrator.prototype, 'toggle', () => void toggles++);
    try {
      const { root, done } = await mountOverlay();
      const forged = keydown(' ', { isTrusted: false });
      assert.equal(toggles, 0);
      assert.equal(forged.defaultPrevented, false);
      assert.equal(keydown('Escape', { isTrusted: false }).defaultPrevented, false);
      assert.ok(root.isConnected !== false && root.parentNode, 'Esc forjado não fecha');
      assert.equal(key('keyup', ' ', { isTrusted: false }).defaultPrevented, false);
      done();

      // Na aba (reader.html, página nossa, sem script de terceiro) o evento sintético vale.
      const tabHost = dom.document.createElement('div');
      dom.document.body.appendChild(tabHost);
      const h = await mountReader(tabHost, article(['One two.']), { mode: 'tab' });
      keydown(' ', { isTrusted: false });
      assert.equal(toggles, 1);
      h.destroy();
      tabHost.remove();
    } finally {
      undo();
    }
  });

  test('prisão de foco: Tab no último volta ao primeiro, Shift+Tab no primeiro vai ao último; foco no site volta', async () => {
    let focused: Element | null = null;
    const undoFocus = spyOn(dom.HTMLElement.prototype as unknown as { focus(): void }, 'focus', (_o, self) => {
      focused = self as Element;
    });
    const hostEl = dom.document.createElement('undertone-reader');
    dom.document.body.appendChild(hostEl);
    const shadow = hostEl.attachShadow({ mode: 'closed' });
    // linkedom não acompanha o foco: o shadow root devolve o que o espião registrou.
    Object.defineProperty(shadow, 'activeElement', { configurable: true, get: () => focused });
    const siteInput = dom.document.createElement('input');
    dom.document.body.appendChild(siteInput);
    try {
      const handle = await mountReader(shadow, article(['One two three.']), { mode: 'overlay', onOpenExternal: async () => ({ ok: true }) });
      const root = shadow.querySelector('.ut-root') as HTMLElement;
      assert.equal(focused, root, 'abre com o foco no leitor');
      const first = root.querySelector('.ut-header button');
      const last = root.querySelector('.ut-soundbtn');

      const e = keydown('Tab');
      assert.equal(focused, first, 'do root, Tab entra no primeiro');
      assert.equal(e.defaultPrevented, true);
      assert.equal(e.stopped, true);
      keydown('Tab', { shiftKey: true });
      assert.equal(focused, last, 'Shift+Tab no primeiro vai ao último');
      keydown('Tab');
      assert.equal(focused, first, 'Tab no último volta ao primeiro');
      assert.equal(key('keyup', 'Tab').stopped, true, 'keyup do Tab também para');

      // A gaveta fechada (hidden) não entra; aberta, entra entre o cabeçalho e o rodapé.
      const drawer = root.querySelector('.ut-drawer') as HTMLElement;
      focused = root.querySelector('.ut-progress');
      keydown('Tab', { shiftKey: true });
      assert.ok(!drawer.contains(focused), 'gaveta fechada fica fora da volta');
      click(first as HTMLElement); // abre Aparência
      focused = root.querySelector('.ut-progress');
      keydown('Tab', { shiftKey: true });
      assert.equal(focused, root.querySelector('[role=switch]'), 'aberta, Shift+Tab do progresso cai no último dela');

      // Foco escapa para o site (script do site, ou um caminho que o Tab não cobre): volta ao último nosso.
      const ours = root.querySelector('.ut-play') as HTMLElement;
      ours.dispatchEvent(new dom.window.Event('focusin', { bubbles: true }));
      focused = siteInput;
      siteInput.dispatchEvent(new dom.window.Event('focusin', { bubbles: true }));
      assert.equal(focused, ours, 'o foco volta ao último elemento nosso');

      handle.destroy();
      focused = siteInput;
      siteInput.dispatchEvent(new dom.window.Event('focusin', { bubbles: true }));
      assert.equal(focused, siteInput, 'fechado, o leitor não segura mais o foco');
    } finally {
      undoFocus();
      hostEl.remove();
      siteInput.remove();
    }
  });
});

describe('ordem dentro do gesto: a voz antes do som', () => {
  async function withSpies(run: (log: string[]) => Promise<void>) {
    const log: string[] = [];
    const undos = [
      spyOn(Narrator.prototype, 'toggle', () => void log.push('narrator.toggle')),
      spyOn(Narrator.prototype, 'jumpTo', (orig, self, args) => {
        if (args[1]) log.push('narrator.jumpTo(play)');
        return orig.apply(self, args);
      }),
      spyOn(Ambience.prototype, 'start', () => (log.push('ambience.start'), Promise.resolve())),
      spyOn(Ambience.prototype, 'setLayer', (orig, self, args) => {
        log.push(`ambience.setLayer(${String(args[0])})`);
        return orig.apply(self, args);
      }),
    ];
    try {
      await run(log);
    } finally {
      for (const u of undos) u();
    }
  }
  async function mountTab() {
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const h = await mountReader(host, article(['One two three.']), { mode: 'tab' });
    return { host, done: () => (h.destroy(), host.remove()) };
  }

  test('play: narrator.toggle antes de ambience.start', () =>
    withSpies(async (log) => {
      const { host, done } = await mountTab();
      log.length = 0;
      click(host.querySelector('.ut-play') as HTMLElement);
      assert.deepEqual(log, ['narrator.toggle', 'ambience.start']);
      done();
    }));

  test('toque num som: ambience.setLayer antes de ambience.start', () =>
    withSpies(async (log) => {
      const { host, done } = await mountTab();
      log.length = 0;
      click(host.querySelector('.ut-sound[data-id=chuva] .ut-sound-toggle') as HTMLElement);
      assert.deepEqual(log, ['ambience.setLayer(chuva)', 'ambience.start']);
      done();
    }));

  test('duplo clique numa palavra: jumpTo(play) antes de ambience.start', () =>
    withSpies(async (log) => {
      const { host, done } = await mountTab();
      log.length = 0;
      (host.querySelector('.ut-w[data-w="2"]') as HTMLElement).dispatchEvent(new dom.window.Event('dblclick', { bubbles: true, cancelable: true }));
      assert.deepEqual(log, ['narrator.jumpTo(play)', 'ambience.start']);
      done();
    }));
});

// ---------------------------------------------------------------- contraste da meta (CLAUDE.md: 4,5:1)

function channels(hex: string): number[] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: number[], b: number[]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** Cor de texto com opacidade `alpha` sobre o fundo, como o navegador compõe. */
function over(fg: string, bg: string, alpha: number): number[] {
  const f = channels(fg);
  const b = channels(bg);
  return f.map((c, i) => Math.round(alpha * c + (1 - alpha) * b[i]));
}
/** Menor opacidade que alguma regra do READER_CSS dá à .ut-meta (1 se nenhuma). */
function metaOpacity(css: string): number {
  let alpha = 1;
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1].includes('.ut-meta')) continue;
    const op = /(?:^|;)\s*opacity\s*:\s*([\d.]+)/.exec(m[2]);
    if (op) alpha = Math.min(alpha, Number(op[1]));
  }
  return alpha;
}

describe('contraste da meta no modo foco', () => {
  test('a meta (14 px, --muted sobre --bg) fica ≥ 4,5:1 nos 4 temas com a opacidade do CSS', () => {
    const alpha = metaOpacity(READER_CSS);
    for (const id of THEME_IDS) {
      const v = THEMES[id].vars;
      const c = contrast(over(v['--muted'], v['--bg'], alpha), channels(v['--bg']));
      assert.ok(c >= 4.5, `${id}: ${c.toFixed(2)}:1 com opacidade ${alpha}`);
    }
  });

  test('a medida morde: com a opacidade antiga (0,38) o Sépia cai para ~2:1', () => {
    assert.equal(metaOpacity('.a .ut-meta{color:red;opacity:.38;transition:opacity .2s}'), 0.38);
    const v = THEMES.sepia.vars;
    const c = contrast(over(v['--muted'], v['--bg'], 0.38), channels(v['--bg']));
    assert.ok(c < 2.5, c.toFixed(2));
  });
});
