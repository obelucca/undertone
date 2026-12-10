import assert from 'node:assert/strict';
import { after, before, describe, test, type TestContext } from 'node:test';
import { parseHTML } from 'linkedom';
import { Ambience } from './ambience.ts';
import {
  COMPACT_DELAY_MS, JUMP_MESSAGE_MS, NO_VOICE_NOTICE, VOICE_UNSUPPORTED_HINT, POINTER_NEAR_PX, SOUND_NOTE, DRAWER_GAP_PX, DRAWER_SLIDE_MS, DRAWER_WIDTH_PX, canCompact, createHighlighter, formatRate,
  fractionToWord, isPointerNear, islandProgress, jumpMessage, keyAction, metaMinutes, minutesLeft, mountReader, nearestRate,
  paragraphStarts, progressButtonLabel, progressLabel, soundShort, soundSummary, statusText, wordFraction,
  wordInView, wordText, type KeyTarget,
  BROWSER_VOICES_GROUP, LOCAL_VOICES_GROUP, RETRY_LABEL, SOUND_NOTE_NEURAL, VOICE_LOADING_HINT, parseVoiceValue, soundNote,
  voiceHint, voiceValue, WAIT_NOTICE_MS, type ReaderNarrator,
  MUSIC_CONNECTING, MUSIC_GONE_MS, MUSIC_GONE_TEXT, MUSIC_HELD, MUSIC_IDLE_TEXT, MUSIC_LABEL, MUSIC_MUTE_HINT, MUSIC_PLAYING,
  musicSource, MUSIC_BUTTON_LABELS, MUSIC_CONTROL_FAILED, MUSIC_CONTROL_UNSUPPORTED, MUSIC_PAUSED, musicStateText, nowPlayingText,
  playPauseAction,
} from './app.ts';
import { Narrator } from './narrator.ts';
import { VoiceNarrator, fallbackNotice } from './voice-narrator.ts';
import { LINE_HEIGHT_RANGE, SIZE_RANGE, WIDTH_RANGE, flushPending, setStorage, type StorageLike } from './settings.ts';
import { GLASS_VARS, ISLAND_CLEARANCE_PX, ISLAND_VARS, MUSIC_ISLAND_SIDE_MIN_PX, MUSIC_ROW_PX, READER_CSS } from './styles.ts';
import { THEMES, THEME_IDS } from './themes.ts';
import type {
  Article, AudioOutApi, Block, BlockKind, MusicApi, MusicControlAction, MusicControlResult, MusicNowPlaying, MusicPausePath, MusicState,
  NarratorEvents, ReadingModel, Sentence,
  VoiceSelection, VoiceStatus, Word,
} from './types.ts';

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

describe('rótulo do som (um por vez)', () => {
  test('o nome do escolhido, ou "Sem som" / "Sem som de fundo"', () => {
    assert.equal(soundShort(null), 'Sem som');
    assert.equal(soundSummary(null), 'Sem som de fundo');
    assert.equal(soundShort('riacho'), 'Riacho');
    assert.equal(soundSummary('riacho'), 'Riacho');
  });

  test('carregando conta como tocando; o que não carregou diz "indisponível"', () => {
    assert.equal(soundShort('vento', { vento: 'loading' }), 'Vento');
    assert.equal(soundShort('vento', { vento: 'error' }), 'Vento indisponível');
    assert.equal(soundSummary('vento', { vento: 'error' }), 'Vento indisponível');
    assert.equal(soundShort('chuva', { vento: 'error' }), 'Chuva', 'o erro de outro som não conta');
    assert.equal(soundShort(null, { vento: 'error' }), 'Sem som');
  });
});

describe('ilhas: textos e regras puras', () => {
  test('ilha da esquerda: "¶ X de N" e "N min"; "Título"; "Fim" sem minutos', () => {
    const big = makeModel([['title', 1], ['paragraph', 899]]);
    assert.deepEqual(islandProgress(big, 0, 1), { top: 'Título', bottom: '6 min' });
    assert.deepEqual(islandProgress(big, 5, 0.9), { top: '¶ 1 de 1', bottom: '7 min' });
    assert.deepEqual(islandProgress(model, 10, 1), { top: '¶ 3 de 4', bottom: '1 min' });
    assert.deepEqual(islandProgress(big, 5, 1, true), { top: 'Fim', bottom: '' });
  });

  test('salto do duplo clique: "Voltou" para trás (ou a mesma), "Pulou" para frente, com a palavra sem pontuação', () => {
    assert.equal(jumpMessage(10, 4, 'quietly'), 'Voltou para “quietly”');
    assert.equal(jumpMessage(4, 10, 'quietly'), 'Pulou para “quietly”');
    assert.equal(jumpMessage(4, 4, 'quietly'), 'Voltou para “quietly”');
    const m = makeModel([['title', 2], ['paragraph', 3]]);
    m.blocks[1].text = 'Hello, big world.';
    m.words[2].start = 0; m.words[2].end = 5;
    m.words[4].start = 11; m.words[4].end = 16;
    assert.equal(wordText(m, 2), 'Hello');
    assert.equal(wordText(m, 4), 'world');
    assert.equal(wordText(m, 99), '');
  });

  test('compacto: só tocando e sem nada pedindo as ilhas', () => {
    const base = { playing: true, pointerNear: false, focusInside: false, panelOpen: false, message: false };
    assert.equal(canCompact(base), true);
    assert.equal(canCompact({ ...base, playing: false }), false, 'pausado nunca');
    assert.equal(canCompact({ ...base, pointerNear: true }), false);
    assert.equal(canCompact({ ...base, focusInside: true }), false, 'foco de teclado nas ilhas');
    assert.equal(canCompact({ ...base, panelOpen: true }), false);
    assert.equal(canCompact({ ...base, message: true }), false, 'a confirmação do salto precisa da ilha');
  });

  test('faixa visível da rolagem: o limite de baixo desconta as ilhas', () => {
    // 600 px de altura: faixa sem ilhas 90..510; com 112 px cobertos, 90..488.
    assert.equal(wordInView(300, 330, 600, 0), true);
    assert.equal(wordInView(470, 500, 600, 0), true, 'sem ilhas, 500 ≤ 510 está visível');
    assert.equal(wordInView(470, 500, 600, ISLAND_CLEARANCE_PX), false, 'atrás das ilhas: recentraliza');
    assert.equal(wordInView(450, 480, 600, ISLAND_CLEARANCE_PX), true);
    assert.equal(wordInView(80, 110, 600, ISLAND_CLEARANCE_PX), false, 'acima de 15%');
    assert.equal(wordInView(470, 500, 600, 20), true, 'cobertura pequena: vale o 85%');
    assert.equal(wordInView(0, 10, 0, 0), false);
  });

  test('cartão de ajustes: 360 px, 16 px da borda; sempre por cima (sem corte larga/estreita); deslize curto', () => {
    assert.equal(DRAWER_WIDTH_PX, 360);
    assert.equal(DRAWER_GAP_PX, 16);
    assert.ok(DRAWER_SLIDE_MS <= 200, 'deslize curto');
  });

  test('nome do botão do progresso começa pelo texto visível (Label in Name)', () => {
    assert.equal(progressButtonLabel({ top: '¶ 2 de 38', bottom: '11 min' }, 'Parágrafo 2 de 38 · 11 min restantes'),
      '¶ 2 de 38, 11 min — Parágrafo 2 de 38 · 11 min restantes');
    assert.equal(progressButtonLabel({ top: 'Fim', bottom: '' }, 'Fim do artigo'), 'Fim — Fim do artigo');
  });

  test('ponteiro perto: a menos de 160 px da borda de baixo', () => {
    assert.equal(POINTER_NEAR_PX, 160);
    assert.equal(isPointerNear(800 - 159, 800), true);
    assert.equal(isPointerNear(800 - 160, 800), false);
    assert.equal(isPointerNear(10, 800), false);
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

  test('aba da gaveta ([role=tab]): as setas são da lista de abas e a palavra não anda', () => {
    const tab: KeyTarget = { tag: 'BUTTON', role: 'tab' };
    assert.equal(keyAction(k('ArrowLeft'), tab), null);
    assert.equal(keyAction(k('ArrowRight'), tab), null);
    assert.equal(keyAction(k('ArrowRight', { shiftKey: true }), tab), null);
    assert.equal(keyAction(k(' '), tab), null, 'Espaço num botão é nativo (L9)');
    assert.equal(keyAction(k('Escape'), tab), 'escape');
  });

  test('controle dentro da gaveta de ajustes: as setas não saltam palavra; a própria gaveta não conta', () => {
    for (const t of [{ tag: 'BUTTON', inPanel: true }, { tag: 'BUTTON', role: 'switch', inPanel: true }]) {
      assert.equal(keyAction(k('ArrowRight'), t), null, JSON.stringify(t));
      assert.equal(keyAction(k('ArrowLeft', { shiftKey: true }), t), null, JSON.stringify(t));
      assert.equal(keyAction(k('Escape'), t), 'escape');
    }
    assert.equal(keyAction(k('ArrowRight'), { tag: 'ASIDE', inPanel: false }), 'forwardWord', 'foco no aside (clique no fundo): salta');
    assert.equal(keyAction(k(' '), { tag: 'ASIDE', inPanel: false }), 'toggle', 'e o Espaço pausa');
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
  /** Onde nasce o evento; padrão: a window. */
  target?: EventTarget;
}

/** Evento de teclado no linkedom; registra se alguém chamou stopPropagation. */
function key(type: 'keydown' | 'keyup' | 'keypress', k: string, init: KeyInit = {}) {
  const e = new dom.window.Event(type, { bubbles: true, cancelable: true }) as Event & { key: string; stopped: boolean };
  Object.defineProperty(e, 'key', { value: k });
  Object.defineProperty(e, 'shiftKey', { value: !!init.shiftKey });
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

/** Clique de teclado (Enter/Espaço num botão): o navegador manda `detail` 0. */
function keyClick(node: Element) {
  const e = new dom.window.Event('click', { bubbles: true });
  Object.defineProperty(e, 'detail', { value: 0 });
  node.dispatchEvent(e);
}

/** Clique do mouse: pointerdown e depois click com `detail` 1. */
function mouseClick(node: Element) {
  node.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }));
  const e = new dom.window.Event('click', { bubbles: true });
  Object.defineProperty(e, 'detail', { value: 1 });
  node.dispatchEvent(e);
}

describe('mountReader no linkedom (estrutura e ARIA; sem layout)', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));

  test('aba: monta parado no título, com cabeçalho, painel de ajustes fechado e as três ilhas', async () => {
    const host = dom.document.getElementById('app') as HTMLElement;
    const handle = await mountReader(host, article(['One two three four.', 'Five six seven.']));
    await tick();
    const root = host.querySelector('.ut-root') as HTMLElement;
    assert.ok(root);
    assert.equal(root.getAttribute('role'), null, 'não é diálogo: é a página inteira');
    assert.ok(root.classList.contains('ut-focus'), 'modo foco ligado por padrão');
    assert.equal(root.style.getPropertyValue('--bg'), '#F4ECD8', 'tema sépia nas variáveis da .ut-root');
    assert.equal(root.style.getPropertyValue('--size'), '22px');

    // cabeçalho: marca e título; as pílulas e o × só aparecem com o cartão de ajustes aberto
    assert.equal(root.querySelectorAll('.ut-header button').length, 0, 'cabeçalho sem botões: nem pílulas nem ×');
    assert.equal(root.querySelector('.ut-doc-title')?.textContent, 'Why your mind wanders');

    // texto: título marcado, primeira palavra atual
    assert.ok(root.querySelector('.ut-text .ut-title-block')?.classList.contains('on'));
    assert.equal(root.querySelector('.ut-w.on')?.getAttribute('data-w'), '0');
    assert.equal(root.querySelector('.ut-text')?.getAttribute('lang'), 'en');

    // ilhas: progresso (botão que abre a barra), controles, velocidade e som
    const dock = root.querySelector('.ut-dock') as HTMLElement;
    assert.ok(dock, 'ilhas no lugar do rodapé');
    assert.equal(root.querySelector('.ut-footer'), null, 'sem a faixa de largura total');
    const progressBtn = root.querySelector('.ut-isl-progress') as HTMLElement;
    assert.equal(progressBtn.tagName, 'BUTTON');
    assert.equal(root.querySelector('.ut-isl-top')?.textContent, 'Título');
    assert.match(root.querySelector('.ut-isl-bottom')?.textContent ?? '', /^\d+ min$/);
    assert.match(progressBtn.getAttribute('aria-label') ?? '', /^Título, \d+ min — Título · \d+ min restantes?$/);
    assert.equal(root.querySelectorAll('.ut-ring circle').length, 2, 'anel: trilho e preenchimento');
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
    assert.equal(root.querySelector('.ut-ratebtn')?.textContent, '0,9×');
    assert.equal(root.querySelector('.ut-ratebtn')?.getAttribute('aria-label'), 'Velocidade: 0,9×');
    assert.equal(root.querySelector('.ut-soundbtn-text')?.textContent, 'Sem som');
    assert.equal(root.querySelector('.ut-soundbtn')?.getAttribute('aria-label'), 'Som de fundo: Sem som de fundo');
    assert.deepEqual([...root.querySelectorAll('.ut-isl-right button')].map((b) => b.className), ['ut-ratebtn', 'ut-soundbtn', 'ut-lookbtn'],
      'ilha da direita: velocidade, som e "Aa"');

    // gaveta de ajustes: "Aa" abre na Aparência, o som troca para a aba Som, Esc fecha
    const drawer = root.querySelector('.ut-drawer') as HTMLElement;
    const lookBtn = root.querySelector('.ut-lookbtn') as HTMLElement;
    const soundBtn = root.querySelector('.ut-soundbtn') as HTMLElement;
    assert.equal(drawer.hidden, true);
    click(lookBtn);
    assert.equal(drawer.hidden, false);
    assert.equal(lookBtn.getAttribute('aria-expanded'), 'true');
    assert.equal((root.querySelector('[aria-labelledby=ut-look-title]') as HTMLElement).hidden, false);
    click(soundBtn);
    assert.equal(lookBtn.getAttribute('aria-expanded'), 'true', 'aria-expanded é "gaveta aberta", nos dois botões');
    assert.equal(soundBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(lookBtn.classList.contains('ut-tab-open'), false, 'na aba Som, o "Aa" se apaga (e troca de aba em vez de fechar)');
    assert.ok(soundBtn.classList.contains('ut-tab-open'));
    assert.equal((root.querySelector('[aria-labelledby=ut-sound-title]') as HTMLElement).hidden, false);
    assert.ok(root.classList.contains('ut-drawer-open'));
    click(soundBtn);
    assert.equal(drawer.hidden, true, 'o som na aba Som fecha');
    click(lookBtn);
    const esc = keydown('Escape');
    assert.equal(drawer.hidden, true);
    assert.equal(esc.defaultPrevented, true);
    const esc2 = keydown('Escape');
    assert.equal(esc2.defaultPrevented, false, 'Esc sem nada aberto não é nosso');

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

    // som (aba Som): blocos 3×2 com ícone; um som por vez
    const toggles = [...root.querySelectorAll('.ut-sound-toggle')] as HTMLElement[];
    assert.equal(toggles.length, 6);
    assert.deepEqual(toggles.map((t) => t.textContent), ['Chuva', 'Lareira', 'Ondas', 'Vento', 'Riacho', 'Floresta']);
    assert.equal(root.querySelector('.ut-pop-sound-toggle'), null, 'o painel de som da ilha saiu');
    assert.equal(root.querySelector('#ut-pop-sound'), null);
    for (const t of toggles) assert.ok(t.querySelector('.ut-ico svg'), 'ícone de traço em cima do nome');
    assert.equal(root.querySelector('.ut-drawer .ut-note')?.textContent, SOUND_NOTE);
    assert.doesNotMatch(SOUND_NOTE, /30%/, 'a nota antiga do teto de 30% saiu');
    assert.equal(root.querySelector('.ut-layer-range'), null, 'o volume por camada saiu');
    assert.equal(root.querySelector('.ut-master'), null, 'o "Volume do fundo" virou o "Som ambiente"');
    const pressed = () => toggles.filter((t) => t.getAttribute('aria-pressed') === 'true').map((t) => t.dataset.id);
    assert.deepEqual(pressed(), []);
    click(toggles[2]);
    assert.deepEqual(pressed(), ['ondas']);
    click(toggles[0]);
    assert.deepEqual(pressed(), ['chuva'], 'escolher outro desliga o que tocava: um aria-pressed só');
    assert.equal(root.querySelector('.ut-soundbtn-text')?.textContent, 'Chuva');
    assert.equal(root.querySelector('.ut-soundbtn')?.getAttribute('aria-label'), 'Som de fundo: Chuva');
    click(toggles[0]);
    assert.deepEqual(pressed(), [], 'tocar de novo no que toca desliga');
    assert.equal(root.querySelector('.ut-soundbtn-text')?.textContent, 'Sem som');
    click(toggles[0]);

    // velocidade
    click(rates[4]);
    assert.equal(rates[4].getAttribute('aria-pressed'), 'true');
    assert.equal(rates[2].getAttribute('aria-pressed'), 'false');

    // sem voz no idioma (linkedom não tem speechSynthesis): aviso L11. No Node também não há Worker nem
    // isolamento: a Bella não roda, e a dica diz as duas coisas.
    await new Promise((r) => setTimeout(r, 1700));
    assert.equal(root.querySelector('.ut-voice-hint-text')?.textContent, `${VOICE_UNSUPPORTED_HINT} ${NO_VOICE_NOTICE}`);
    assert.equal((root.querySelector('.ut-voice-retry') as HTMLElement).hidden, true, 'sem "Tentar de novo": não é falha que passa');

    handle.destroy();
    handle.destroy(); // idempotente
    assert.equal(host.querySelector('.ut-root'), null);
    assert.equal(keydown('Escape').defaultPrevented, false, 'listener removido');
    await flushPending();
    const s = saved.get('settings') as Record<string, unknown>;
    assert.equal(s.theme, 'noite');
    assert.equal(s.rate, 1.2);
    assert.equal(s.focus, false);
    assert.equal(s.sound, 'chuva');
    assert.equal('layers' in s, false);
    saved.delete('settings');
  });

  test('começa parado na palavra salva; índice fora do artigo é ignorado', async () => {
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    saved.set('positions', { 'https://ex.com/salvo': { i: 6, t: 1 } });
    const h1 = await mountReader(host, article(['One two three four.', 'Five six seven.'], 'https://ex.com/salvo#ancora'));
    const on = host.querySelector('.ut-w.on');
    assert.equal(on?.getAttribute('data-w'), '6');
    assert.equal(host.querySelector('[role=slider]')?.getAttribute('aria-valuenow'), '0', 'com o painel fechado o slider não anda');
    click(host.querySelector('.ut-isl-progress') as HTMLElement);
    assert.equal(host.querySelector('[role=slider]')?.getAttribute('aria-valuenow'), '6', 'posto ao abrir o painel');
    assert.equal(host.querySelector('.ut-play')?.getAttribute('aria-label'), 'Ouvir (Espaço)', 'parado');
    h1.destroy();

    saved.set('positions', { 'https://ex.com/longe': { i: 9999, t: 1 } });
    const h2 = await mountReader(host, article(['One two three.'], 'https://ex.com/longe'));
    assert.equal(host.querySelector('.ut-w.on')?.getAttribute('data-w'), '0');
    h2.destroy();
    host.remove();
  });

});

// ---------------------------------------------------------------- espiões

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

/**
 * O narrador do navegador de verdade precisa de speechSynthesis: aqui só o estado de tocar importa. A
 * fachada (VoiceNarrator) chama play/pause do motor (no Node, a voz do navegador): os dois viram a troca
 * do estado, com o onPlayState que o motor emitiria. `onCall` conta cada play ou pausa.
 */
function fakePlayPause(onCall?: () => void) {
  const set = (to: boolean) => (_o: unknown, self: unknown) => {
    onCall?.();
    const n = self as { playing: boolean; events: { onPlayState(p: boolean): void } };
    n.playing = to;
    n.events.onPlayState(to);
  };
  const undos = [spyOn(Narrator.prototype, 'play', set(true)), spyOn(Narrator.prototype, 'pause', set(false))];
  return () => {
    for (const u of undos) u();
  };
}

describe('ordem dentro do gesto: a voz antes do som', () => {
  async function withSpies(run: (log: string[]) => Promise<void>) {
    const log: string[] = [];
    const undos = [
      fakePlayPause(() => void log.push('narrator.toggle')),
      spyOn(Narrator.prototype, 'jumpTo', (orig, self, args) => {
        if (args[1]) log.push('narrator.jumpTo(play)');
        return orig.apply(self, args);
      }),
      spyOn(Ambience.prototype, 'start', () => (log.push('ambience.start'), Promise.resolve())),
      spyOn(Ambience.prototype, 'setSound', (orig, self, args) => {
        log.push(`ambience.setSound(${String(args[0])})`);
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
    const h = await mountReader(host, article(['One two three.']));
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

  test('toque num som: ambience.setSound antes de ambience.start', () =>
    withSpies(async (log) => {
      const { host, done } = await mountTab();
      log.length = 0;
      click(host.querySelector('.ut-sound-toggle[data-id=chuva]') as HTMLElement);
      assert.deepEqual(log, ['ambience.setSound(chuva)', 'ambience.start']);
      done();
    }));

  test('som ligado pelo botão da ilha: abre o painel na aba Som; o toque no som faz setSound e start', () =>
    withSpies(async (log) => {
      await flushPending(); // começa das preferências padrão (o teste anterior ligou a chuva)
      saved.delete('settings');
      const { host, done } = await mountTab();
      log.length = 0;
      click(host.querySelector('.ut-soundbtn') as HTMLElement); // abre o painel: ainda não é gesto de som
      assert.deepEqual(log, [], 'abrir o painel não mexe no áudio');
      assert.equal((host.querySelector('#ut-panel-sound') as HTMLElement).hidden, false, 'na aba Som');
      const chuva = host.querySelector('.ut-sound-toggle[data-id=chuva]') as HTMLElement;
      click(chuva);
      assert.deepEqual(log, ['ambience.setSound(chuva)', 'ambience.start'], 'ensureAudio síncrono dentro do clique');
      assert.equal(chuva.getAttribute('aria-pressed'), 'true');
      assert.equal(host.querySelector('.ut-soundbtn-text')?.textContent, 'Chuva');
      done();
    }));

  test('som que não carrega: "indisponível" no bloco, o botão da ilha não finge que toca e um aviso', () =>
    withSpies(async () => {
      // No Node não há chrome.runtime: a busca do arquivo falha de verdade, como um .opus faltando.
      await flushPending();
      saved.delete('settings');
      const { host, done } = await mountTab();
      const drawerBtn = host.querySelector('.ut-sound-toggle[data-id=riacho]') as HTMLElement;
      assert.equal(drawerBtn.querySelector('.ut-sound-state')?.textContent, '');
      click(drawerBtn);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(drawerBtn.querySelector('.ut-sound-state')?.textContent, 'indisponível');
      assert.equal(drawerBtn.getAttribute('aria-pressed'), 'true', 'a preferência continua escolhida');
      assert.equal(host.querySelector('.ut-notice')?.textContent, 'Não consegui carregar o som Riacho.');
      assert.equal(host.querySelector('.ut-sound-toggle[data-id=chuva] .ut-sound-state')?.textContent, '', 'só o que falhou');
      // o botão da ilha não finge que toca
      assert.equal(host.querySelector('.ut-soundbtn-text')?.textContent, 'Riacho indisponível');
      assert.equal(host.querySelector('.ut-soundbtn')?.getAttribute('aria-label'), 'Som de fundo: Riacho indisponível');
      assert.equal(host.querySelector('.ut-soundbtn')?.classList.contains('on'), false);
      click(drawerBtn); // desliga
      assert.equal(host.querySelector('.ut-soundbtn-text')?.textContent, 'Sem som');
      done();
    }));

  test('som carregando: aria-busy no bloco até terminar', () =>
    withSpies(async () => {
      await flushPending();
      saved.delete('settings');
      const g = globalThis as unknown as { chrome?: unknown; fetch: unknown };
      const oldChrome = g.chrome;
      const oldFetch = g.fetch;
      let release: ((r: Response) => void) | null = null;
      g.chrome = { runtime: { getURL: (p: string) => `chrome-extension://teste/${p}` } };
      g.fetch = () => new Promise<Response>((r) => { release = r; });
      try {
        const { host, done } = await mountTab();
        const drawerBtn = host.querySelector('.ut-sound-toggle[data-id=lareira]') as HTMLElement;
        click(drawerBtn);
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(drawerBtn.getAttribute('aria-busy'), 'true');
        assert.equal(host.querySelector('.ut-soundbtn-text')?.textContent, 'Lareira', 'carregando conta como tocando');
        release!(new Response(null, { status: 404 }));
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(drawerBtn.hasAttribute('aria-busy'), false);
        assert.equal(drawerBtn.querySelector('.ut-sound-state')?.textContent, 'indisponível', '404 vira indisponível');
        click(drawerBtn);
        done();
      } finally {
        g.chrome = oldChrome;
        g.fetch = oldFetch;
      }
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

// ---------------------------------------------------------------- ilhas: painéis, compacto, salto, rótulos

describe('ilhas no linkedom', () => {
  async function mountTab(paragraphs = ['One two three four.', 'Five six seven.']) {
    // Começa do zero: sem posição salva nem preferência deixada por outro teste.
    await flushPending();
    saved.delete('positions');
    saved.delete('settings');
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const h = await mountReader(host, article(paragraphs));
    const root = host.querySelector('.ut-root') as HTMLElement;
    const q = <T extends Element = HTMLElement>(sel: string) => root.querySelector(sel) as unknown as T;
    return { host, root, q, done: () => (h.destroy(), host.remove()) };
  }

  test('painéis: abrem para cima um por vez, aria-expanded/aria-controls, Esc e clique fora fecham', async () => {
    const { root, q, done } = await mountTab();
    const openers = { progress: q('.ut-isl-progress'), rate: q('.ut-ratebtn') };
    const panels = { progress: q('#ut-pop-progress'), rate: q('#ut-pop-rate') };
    for (const k of ['progress', 'rate'] as const) {
      assert.equal(openers[k].getAttribute('aria-controls'), panels[k].id);
      assert.equal(openers[k].getAttribute('aria-expanded'), 'false');
      assert.equal(panels[k].hidden, true);
    }
    const open = () => (Object.keys(panels) as (keyof typeof panels)[]).filter((k) => !panels[k].hidden);

    click(openers.progress);
    assert.deepEqual(open(), ['progress']);
    assert.equal(openers.progress.getAttribute('aria-expanded'), 'true');
    assert.ok(panels.progress.querySelector('[role=slider]'), 'a barra clicável mora no painel da ilha');
    assert.equal(panels.progress.querySelectorAll('.ut-mark').length, 2, 'com as marcas de parágrafo');

    click(openers.rate); // abrir outro fecha o primeiro
    assert.deepEqual(open(), ['rate']);
    assert.equal(openers.progress.getAttribute('aria-expanded'), 'false');
    assert.equal(openers.rate.getAttribute('aria-expanded'), 'true');
    click(openers.rate); // o mesmo botão fecha
    assert.deepEqual(open(), []);

    click(openers.rate);
    const esc = keydown('Escape');
    assert.equal(esc.defaultPrevented, true);
    assert.deepEqual(open(), []);
    assert.equal(openers.rate.getAttribute('aria-expanded'), 'false');
    assert.equal(keydown('Escape').defaultPrevented, false, 'sem painel aberto, o Esc não é nosso');

    // A gaveta de ajustes mora ao lado das ilhas: um painel de ilha abre com ela aberta, sem fechá-la, e o
    // Esc fecha primeiro o de ilha, depois a gaveta.
    const drawer = q('.ut-drawer');
    click(q('.ut-lookbtn'));
    assert.equal(drawer.hidden, false);
    click(openers.rate);
    assert.deepEqual(open(), ['rate']);
    assert.equal(drawer.hidden, false, 'abrir a velocidade não fecha a gaveta');
    assert.equal(q('.ut-lookbtn').getAttribute('aria-expanded'), 'true');
    keydown('Escape');
    assert.deepEqual(open(), []);
    assert.equal(drawer.hidden, false, 'o primeiro Esc é do painel da ilha');
    keydown('Escape');
    assert.equal(drawer.hidden, true, 'o segundo fecha a gaveta');

    // Clique fora fecha; clique dentro do painel não.
    click(openers.progress);
    q('.ut-status').dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }));
    assert.deepEqual(open(), ['progress'], 'dentro do painel fica aberto');
    q('.ut-w[data-w="1"]').dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }));
    assert.deepEqual(open(), [], 'clique no texto fecha');
    assert.equal(openers.progress.getAttribute('aria-expanded'), 'false');
    assert.equal(root.querySelectorAll('.ut-pop:not([hidden])').length, 0);
    done();
  });

  test('foco: vai para o painel ao abrir e volta ao botão ao fechar', async () => {
    let focused: Element | null = null;
    const undoFocus = spyOn(dom.HTMLElement.prototype as unknown as { focus(): void }, 'focus', (_o, self) => {
      focused = self as Element;
    });
    // linkedom não acompanha o foco: o document devolve o que o espião registrou.
    Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused });
    try {
      const { q, done } = await mountTab();
      click(q('.ut-ratebtn'));
      assert.equal(focused, q('.ut-rate[aria-pressed="true"]'), 'velocidade: a escolhida');
      keydown('Escape');
      assert.equal(focused, q('.ut-ratebtn'));
      click(q('.ut-ratebtn'));
      keyClick(q('.ut-isl-progress'));
      assert.equal(focused, q('[role=slider]'), 'abrir outro leva o foco para o novo painel');
      done();
    } finally {
      undoFocus();
      delete (dom.document as { activeElement?: unknown }).activeElement;
    }
  });

  test('velocidade escolhida no painel: muda a voz, o botão, grava e fecha', async () => {
    const rates: number[] = [];
    const undo = spyOn(Narrator.prototype, 'setRate', (orig, self, args) => {
      rates.push(args[0] as number);
      return orig.apply(self, args);
    });
    try {
      const { q, root, done } = await mountTab();
      rates.length = 0;
      click(q('.ut-ratebtn'));
      const btns = [...root.querySelectorAll('#ut-pop-rate .ut-rate')] as HTMLElement[];
      assert.deepEqual(btns.map((b) => b.textContent), ['0,7×', '0,8×', '0,9×', '1×', '1,2×']);
      click(btns[3]);
      assert.deepEqual(rates, [1]);
      assert.equal(q('.ut-ratebtn').textContent, '1×');
      assert.equal(q('.ut-ratebtn').getAttribute('aria-label'), 'Velocidade: 1×');
      assert.deepEqual(btns.map((b) => b.getAttribute('aria-pressed')), ['false', 'false', 'false', 'true', 'false']);
      assert.equal(q('#ut-pop-rate').hidden, true, 'escolher fecha o painel');
      assert.equal(q('.ut-ratebtn').getAttribute('aria-expanded'), 'false');
      done();
      await flushPending();
      assert.equal((saved.get('settings') as { rate: number }).rate, 1);
      saved.delete('settings');
    } finally {
      undo();
    }
  });

  test('ranges do painel de ajustes: rótulo à esquerda, valor à direita, --fill e aria-valuetext acompanham', async () => {
    const { q, root, done } = await mountTab();
    const heads = [...root.querySelectorAll('#ut-panel-look .ut-range-head')];
    assert.deepEqual(heads.map((h) => [h.querySelector('.ut-range-label')?.textContent, h.querySelector('.ut-range-value')?.textContent]),
      [['Tamanho do texto', '22 px'], ['Entrelinha', '1,7'], ['Largura da coluna', '720 px']]);
    for (const h of heads) assert.equal(h.querySelector('.ut-ico'), null, 'os de texto sem ícone');
    const size = root.querySelector('#ut-panel-look .ut-range input') as HTMLInputElement;
    assert.equal(size.style.getPropertyValue('--fill'), String((22 - 16) / (34 - 16)).slice(0, 6));
    size.value = '25';
    size.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.equal(q('.ut-range-value').textContent, '25 px');
    assert.equal(size.getAttribute('aria-valuetext'), '25 px');
    assert.equal(size.style.getPropertyValue('--fill'), '0.5', '25 é o meio de 16–34');
    assert.equal(root.style.getPropertyValue('--size'), '25px');
    assert.equal(q('.ut-range-value').getAttribute('aria-hidden'), 'true', 'o valor não entra no nome do controle');
    assert.equal(size.hasAttribute('aria-label'), false, 'o nome vem do <label> que envolve o range');
    assert.equal(size.closest('label')?.querySelector('.ut-range-label')?.textContent, 'Tamanho do texto');
    // aba Som: volume da voz, som ambiente e (no cartão da música, escondido sem música) o da música, com ícone
    const sound = [...root.querySelectorAll('#ut-panel-sound .ut-range-head')];
    assert.deepEqual(sound.map((h) => [h.querySelector('.ut-range-label')?.textContent, h.querySelector('.ut-range-value')?.textContent]),
      [['Volume da voz', '100%'], ['Som ambiente', '57%'], ['Volume da música', '57%']]);
    for (const h of sound) assert.ok(h.querySelector('.ut-ico svg'), 'ícone pequeno no cabeçalho');
    assert.equal(q('.ut-sound-volume input').getAttribute('aria-valuetext'), '57%');
    assert.equal(q('.ut-sound-volume input').style.getPropertyValue('--fill'), '0.57');
    done();
    await flushPending();
    saved.delete('settings');
  });

  test('T1: pointerdown e click no botão de um painel aberto fecham (o pointerdown não fecha antes do click reabrir)', async () => {
    const { q, done } = await mountTab();
    const opener = q('.ut-ratebtn');
    mouseClick(opener);
    assert.equal(q('#ut-pop-rate').hidden, false);
    mouseClick(opener);
    assert.equal(q('#ut-pop-rate').hidden, true, 'fechado depois do segundo clique');
    assert.equal(opener.getAttribute('aria-expanded'), 'false');
    // E o pointerdown em outro botão de painel fecha este e o click abre o outro.
    mouseClick(opener);
    mouseClick(q('.ut-isl-progress'));
    assert.equal(q('#ut-pop-rate').hidden, true);
    assert.equal(q('#ut-pop-progress').hidden, false);
    done();
  });

  test('painel do progresso: pelo mouse o foco fica no painel, pelo teclado vai à barra; o slider só anda aberto', async () => {
    let focused: Element | null = null;
    const undoFocus = spyOn(dom.HTMLElement.prototype as unknown as { focus(): void }, 'focus', (_o, self) => {
      focused = self as Element;
    });
    try {
      const { q, done } = await mountTab();
      const btn = q('.ut-isl-progress');
      const panel = q('#ut-pop-progress');
      const slider = q('[role=slider]');
      assert.equal(panel.getAttribute('tabindex'), '-1', 'o painel recebe foco, mas não entra no Tab');
      mouseClick(btn);
      assert.equal(focused, panel, 'mouse: foco no próprio painel');
      mouseClick(btn);
      keyClick(btn);
      assert.equal(focused, slider, 'teclado: foco na barra');
      keydown('Escape');

      const dbl = (i: number) => q(`.ut-w[data-w="${i}"]`).dispatchEvent(new dom.window.Event('dblclick', { bubbles: true, cancelable: true }));
      const before = slider.getAttribute('aria-valuenow');
      dbl(5);
      assert.equal(slider.getAttribute('aria-valuenow'), before, 'fechado: não anda a cada palavra');
      assert.notEqual(before, '5');
      keyClick(btn);
      assert.equal(slider.getAttribute('aria-valuenow'), '5', 'uma vez ao abrir');
      assert.match(slider.getAttribute('aria-valuetext') ?? '', /^Parágrafo 1 de 2/);
      dbl(7);
      assert.equal(slider.getAttribute('aria-valuenow'), '7', 'aberto: acompanha');
      keydown('Escape');
      dbl(2);
      assert.equal(slider.getAttribute('aria-valuenow'), '7', 'fechado de novo: parado');
      done();
    } finally {
      undoFocus();
    }
  });

  test('painel de ilha fecha ao abrir o de ajustes e quando o foco sai dele; o Esc não puxa o foco de fora', async () => {
    let focused: Element | null = null;
    const undoFocus = spyOn(dom.HTMLElement.prototype as unknown as { focus(): void }, 'focus', (_o, self) => {
      focused = self as Element;
    });
    Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused });
    try {
      const { q, done } = await mountTab();
      const lookBtn = q('.ut-lookbtn');
      const rateBtn = q('.ut-ratebtn');
      const ratePop = q('#ut-pop-rate');

      // Abrir o painel de ajustes fecha o painel da ilha.
      mouseClick(rateBtn);
      assert.equal(ratePop.hidden, false);
      click(lookBtn);
      assert.equal(ratePop.hidden, true, 'painel de ajustes aberto: painel da ilha fechado');
      assert.equal(rateBtn.getAttribute('aria-expanded'), 'false');
      click(lookBtn); // fecha o de ajustes

      // O foco sai do painel para fora dele e do botão: fecha, sem puxar o foco de volta.
      mouseClick(rateBtn);
      const inside = q('.ut-rate');
      const outside = q('.ut-play');
      focused = outside;
      const out = new dom.window.Event('focusout', { bubbles: true });
      Object.defineProperty(out, 'relatedTarget', { value: outside });
      inside.dispatchEvent(out);
      assert.equal(ratePop.hidden, true, 'foco saiu: painel fechado');
      assert.equal(focused, outside, 'o foco fica onde a pessoa pôs');

      // Dentro do painel o foco anda sem fechar.
      mouseClick(rateBtn);
      const move = new dom.window.Event('focusout', { bubbles: true });
      Object.defineProperty(move, 'relatedTarget', { value: q('#ut-pop-rate .ut-rate:last-child') });
      inside.dispatchEvent(move);
      assert.equal(ratePop.hidden, false, 'foco de uma velocidade para outra: aberto');

      // Esc com o painel aberto e o foco fora dele: fecha sem levar o foco para a ilha.
      focused = outside;
      keydown('Escape');
      assert.equal(ratePop.hidden, true);
      assert.equal(focused, outside, 'o Esc não puxou o foco');
      // Com o foco dentro, o Esc devolve ao botão.
      mouseClick(rateBtn);
      focused = inside;
      keydown('Escape');
      assert.equal(focused, rateBtn);
      done();
    } finally {
      undoFocus();
      delete (dom.document as { activeElement?: unknown }).activeElement;
    }
  });

  test('duplo clique: a ilha da esquerda confirma o salto por 2 s, em aria-live', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { q, done } = await mountTab();
    const jumpEl = q('.ut-jump');
    assert.equal(jumpEl.getAttribute('aria-live'), 'polite');
    assert.equal(jumpEl.textContent, '');
    const dbl = (i: number) => q(`.ut-w[data-w="${i}"]`).dispatchEvent(new dom.window.Event('dblclick', { bubbles: true, cancelable: true }));
    dbl(5); // título "Why your mind wanders" = 0..3; 5 = "two"
    assert.equal(jumpEl.textContent, 'Pulou para “two”');
    assert.ok(jumpEl.querySelector('.ut-ico svg'), 'com ícone');
    assert.ok(q('.ut-isl-wrap-left').classList.contains('ut-jumping'));
    t.mock.timers.tick(JUMP_MESSAGE_MS - 1);
    assert.equal(jumpEl.textContent, 'Pulou para “two”');
    t.mock.timers.tick(1);
    assert.equal(jumpEl.textContent, '', 'depois de 2 s volta ao progresso');
    assert.equal(q('.ut-isl-wrap-left').classList.contains('ut-jumping'), false);
    dbl(1);
    assert.equal(jumpEl.textContent, 'Voltou para “your”');
    done();
    t.mock.timers.reset();
    await flushPending();
    saved.delete('settings');
  });

  test('compacto: tocando e longe por 2,5 s; ponteiro perto, foco de teclado ou pausa desfazem', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    // O narrador de verdade precisa de speechSynthesis: aqui só o estado de tocar importa.
    const undo = fakePlayPause();
    const hadHeight = Object.getOwnPropertyDescriptor(dom.window, 'innerHeight');
    Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 800 });
    try {
      const { root, q, done } = await mountTab();
      const compact = () => root.classList.contains('ut-compact');
      const pointer = (type: string, y: number) => {
        const e = new dom.window.Event(type, { bubbles: true });
        Object.defineProperty(e, 'clientY', { value: y });
        q('.ut-text').dispatchEvent(e);
      };
      const focusIn = (el: Element) => el.dispatchEvent(new dom.window.Event('focusin', { bubbles: true }));
      const focusOut = (el: Element) => el.dispatchEvent(new dom.window.Event('focusout', { bubbles: true }));
      const play = q('.ut-play');

      t.mock.timers.tick(COMPACT_DELAY_MS * 2);
      assert.equal(compact(), false, 'pausado nunca compacta');

      click(play);
      t.mock.timers.tick(COMPACT_DELAY_MS - 1);
      assert.equal(compact(), false);
      t.mock.timers.tick(1);
      assert.equal(compact(), true, 'tocando, 2,5 s depois');
      assert.ok(q('.ut-ring-big circle'), 'o anel grande em volta do play');

      pointer('pointermove', 800 - 100);
      assert.equal(compact(), false, 'ponteiro perto da borda de baixo volta na hora');
      pointer('pointermove', 200);
      t.mock.timers.tick(COMPACT_DELAY_MS);
      assert.equal(compact(), true, 'ponteiro longe de novo, 2,5 s depois');

      // Foco do clique do mouse no botão não segura as ilhas; foco de teclado segura.
      pointer('pointerdown', 200);
      focusIn(play);
      t.mock.timers.tick(COMPACT_DELAY_MS);
      assert.equal(compact(), true, 'foco deixado pelo mouse');
      keydown('Tab');
      focusIn(q('.ut-tbtn'));
      assert.equal(compact(), false, 'foco de teclado numa ilha desfaz o compacto');
      t.mock.timers.tick(COMPACT_DELAY_MS * 2);
      assert.equal(compact(), false, 'e não compacta com o foco dentro');
      focusOut(q('.ut-tbtn'));
      t.mock.timers.tick(COMPACT_DELAY_MS);
      assert.equal(compact(), true, 'o foco saiu: compacta de novo');

      // Painel aberto também segura as ilhas.
      click(q('.ut-ratebtn'));
      assert.equal(compact(), false);
      t.mock.timers.tick(COMPACT_DELAY_MS * 2);
      assert.equal(compact(), false, 'com painel aberto não compacta');
      keydown('Escape');
      focusOut(q('.ut-ratebtn'));

      t.mock.timers.tick(COMPACT_DELAY_MS);
      assert.equal(compact(), true);
      click(play); // pausa
      assert.equal(compact(), false, 'pausar volta na hora');
      t.mock.timers.tick(COMPACT_DELAY_MS * 2);
      assert.equal(compact(), false);
      done();
      t.mock.timers.reset();
      await flushPending();
      saved.delete('settings');
    } finally {
      undo();
      if (hadHeight) Object.defineProperty(dom.window, 'innerHeight', hadHeight);
      else delete (dom.window as { innerHeight?: number }).innerHeight;
    }
  });
  async function playingTab(t: TestContext) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let toggles = 0;
    const undoToggle = fakePlayPause(() => void toggles++);
    let focused: Element | null = null;
    const undoFocus = spyOn(dom.HTMLElement.prototype as unknown as { focus(): void }, 'focus', (_o, self) => {
      focused = self as Element;
    });
    Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused });
    const m = await mountTab();
    return {
      ...m,
      toggles: () => toggles,
      focused: () => focused,
      setFocused: (el: Element | null) => (focused = el),
      restore() {
        undoToggle();
        undoFocus();
        delete (dom.document as { activeElement?: unknown }).activeElement;
      },
    };
  }

  test('compacto com foco do mouse num botão que some: o foco vai para a raiz e o Espaço pausa', async (t) => {
    const p = await playingTab(t);
    try {
      const { root, q } = p;
      click(q('.ut-play'));
      assert.equal(p.toggles(), 1);
      // Clique do mouse em "Próxima frase": o foco fica no botão, mas não é de teclado.
      const next = q('.ut-tbtn[aria-label="Próxima frase"]');
      next.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }));
      p.setFocused(next);
      next.dispatchEvent(new dom.window.Event('focusin', { bubbles: true }));
      t.mock.timers.tick(COMPACT_DELAY_MS);
      assert.ok(root.classList.contains('ut-compact'));
      assert.equal(p.focused(), root, 'o foco saiu do botão que sumiu');
      const space = keydown(' ', { target: root });
      assert.equal(space.defaultPrevented, true);
      assert.equal(p.toggles(), 2, 'o Espaço pausou');
      assert.equal(root.classList.contains('ut-compact'), false);

      // Foco no play (que fica à vista) não é mexido.
      click(q('.ut-play'));
      p.setFocused(q('.ut-play'));
      t.mock.timers.tick(COMPACT_DELAY_MS);
      assert.ok(root.classList.contains('ut-compact'));
      assert.equal(p.focused(), q('.ut-play'));
      p.done();
      t.mock.timers.reset();
      await flushPending();
      saved.delete('settings');
    } finally {
      p.restore();
    }
  });

  test('T2: o foco que segura as ilhas é o :focus-visible do navegador (não só o último jeito de interagir)', async (t) => {
    let visible = false;
    const undoMatches = spyOn(dom.Element.prototype as unknown as { matches(s: string): boolean }, 'matches', (orig, self, args) =>
      args[0] === ':focus-visible' ? visible : orig.apply(self, args));
    const p = await playingTab(t);
    try {
      const { root, q } = p;
      const compact = () => root.classList.contains('ut-compact');
      const tbtn = q('.ut-tbtn');
      click(q('.ut-play'));

      // Última tecla foi do teclado, mas o navegador diz que o foco não é visível: não segura.
      keydown('Tab');
      visible = false;
      tbtn.dispatchEvent(new dom.window.Event('focusin', { bubbles: true }));
      t.mock.timers.tick(COMPACT_DELAY_MS);
      assert.equal(compact(), true, ':focus-visible falso manda, mesmo com a última entrada de teclado');

      // Última entrada foi o mouse, mas o navegador diz que o foco é visível: segura.
      tbtn.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }));
      visible = true;
      tbtn.dispatchEvent(new dom.window.Event('focusin', { bubbles: true }));
      assert.equal(compact(), false, ':focus-visible verdadeiro desfaz o compacto');
      t.mock.timers.tick(COMPACT_DELAY_MS * 2);
      assert.equal(compact(), false);
      p.done();
      t.mock.timers.reset();
      await flushPending();
      saved.delete('settings');
    } finally {
      p.restore();
      undoMatches();
    }
  });
});

// ---------------------------------------------------------------- gaveta de ajustes ("Coluna e gaveta")

describe('gaveta de ajustes no linkedom', () => {
  /** Monta com `width` como largura da janela (sem ela, sem medida: estreita) e `settings` já salvas. */
  async function mountTab(opts: { width?: number; settings?: Record<string, unknown> } = {}) {
    await flushPending();
    saved.delete('positions');
    saved.delete('settings');
    if (opts.settings) saved.set('settings', opts.settings);
    const w = dom.window as unknown as { innerWidth?: number };
    if (opts.width === undefined) delete w.innerWidth;
    else w.innerWidth = opts.width;
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const h = await mountReader(host, article(['One two three four.', 'Five six seven.']));
    const root = host.querySelector('.ut-root') as HTMLElement;
    const q = <T extends Element = HTMLElement>(sel: string) => root.querySelector(sel) as unknown as T;
    return {
      host, root, q, h,
      done: () => {
        h.destroy();
        host.remove();
        delete w.innerWidth;
      },
    };
  }
  /** Foco espionado: linkedom não acompanha o foco, então o document devolve o que o espião registrou. */
  function trackFocus() {
    let focused: Element | null = null;
    const undo = spyOn(dom.HTMLElement.prototype as unknown as { focus(): void }, 'focus', (_o, self) => {
      focused = self as Element;
    });
    Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused });
    return {
      get: () => focused,
      set: (el: Element | null) => (focused = el),
      restore() {
        undo();
        delete (dom.document as { activeElement?: unknown }).activeElement;
      },
    };
  }
  const frame = () => new Promise((r) => setTimeout(r, 40)); // raf de reserva: setTimeout de 16 ms
  const rect = (top: number, height: number, left = 0, width = 800) =>
    ({ top, bottom: top + height, height, left, right: left + width, width, x: left, y: top, toJSON() {} }) as DOMRect;
  const selectedTab = (q: (sel: string) => HTMLElement) => q('[role=tab][aria-selected="true"]').id;

  test('"Aa" e o som na ilha da direita; o cartão é um aside à direita do texto, com o segmentado das abas e os painéis', async () => {
    const { root, q, done } = await mountTab();
    const lookBtn = q('.ut-lookbtn');
    assert.equal(lookBtn.tagName, 'BUTTON');
    assert.equal(lookBtn.textContent, 'Aa');
    assert.equal(lookBtn.getAttribute('aria-label'), 'Aparência');
    assert.equal(lookBtn.getAttribute('aria-controls'), 'ut-drawer');
    assert.equal(lookBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(q('.ut-soundbtn').getAttribute('aria-controls'), 'ut-drawer');

    const drawer = q('#ut-drawer');
    const body = q('.ut-body');
    assert.equal(drawer.tagName, 'ASIDE');
    assert.equal(drawer.parentElement, body, 'irmã da área do texto');
    assert.equal(body.firstElementChild, q('.ut-scroll'));
    assert.equal(body.lastElementChild, drawer, 'à direita do texto');
    assert.equal(q('.ut-dock .ut-drawer'), null, 'fora das ilhas');
    assert.equal(drawer.querySelectorAll('h2').length, 0, 'sem títulos: as abas dizem onde se está');
    assert.equal(root.querySelectorAll('.ut-header button').length, 0, 'o cabeçalho segue sem botões: sem pílulas');

    const head = q('.ut-drawer-head');
    assert.equal(drawer.firstElementChild, head, 'o segmentado das abas e o × no topo');
    const tablist = q('[role=tablist]');
    assert.equal(head.firstElementChild, tablist);
    const close = q('.ut-drawer-close');
    assert.equal(head.lastElementChild, close, 'o × na linha do segmentado, à direita dele');
    assert.equal(head.children.length, 2);
    assert.equal(close.tagName, 'BUTTON');
    assert.equal(close.getAttribute('aria-label'), 'Fechar ajustes');
    assert.ok(close.querySelector('.ut-ico svg'), 'o × é um ícone');
    assert.equal(tablist.contains(close), false, 'fora da lista de abas');
    // Os painéis rolam por dentro, abaixo das abas, que ficam fixas.
    const scroll = q('.ut-drawer-scroll');
    assert.equal(scroll.parentElement, drawer);
    assert.equal(drawer.lastElementChild, scroll);

    const tabs = [...tablist.querySelectorAll('[role=tab]')] as HTMLElement[];
    assert.deepEqual(tabs.map((t) => t.textContent), ['Aparência', 'Som']);
    assert.deepEqual(tabs.map((t) => t.id), ['ut-look-title', 'ut-sound-title']);
    for (const t of tabs) {
      assert.equal(t.tagName, 'BUTTON');
      assert.equal(t.querySelector('.ut-ico'), null, 'segmentado só com o nome (P1)');
      const panel = q(`#${t.getAttribute('aria-controls')}`);
      assert.equal(panel.getAttribute('role'), 'tabpanel');
      assert.equal(panel.getAttribute('aria-labelledby'), t.id);
      assert.ok(panel.classList.contains('ut-panel'));
      assert.equal(panel.parentElement, scroll);
    }

    click(lookBtn);
    assert.equal(drawer.hidden, false);
    assert.equal(lookBtn.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(tabs.map((t) => t.getAttribute('aria-selected')), ['true', 'false']);
    assert.deepEqual(tabs.map((t) => t.getAttribute('tabindex')), ['0', '-1'], 'tabindex itinerante');
    click(tabs[1]);
    assert.deepEqual(tabs.map((t) => t.getAttribute('aria-selected')), ['false', 'true']);
    assert.deepEqual(tabs.map((t) => t.getAttribute('tabindex')), ['-1', '0']);
    assert.equal(q('#ut-panel-look').hidden, true);
    assert.equal(q('#ut-panel-sound').hidden, false);
    assert.equal(lookBtn.getAttribute('aria-expanded'), 'true', 'a gaveta segue aberta');
    assert.equal(lookBtn.classList.contains('ut-tab-open'), false, 'na Som, o "Aa" se apaga');
    assert.ok(q('.ut-soundbtn').classList.contains('ut-tab-open'));

    // Aparência, uma coluna (P1): tema, painel (vidro), fonte, os ranges e o cartão do Modo foco.
    const look = [...q('#ut-panel-look').children] as HTMLElement[];
    assert.deepEqual(look.map((c) => c.className), ['ut-group', 'ut-group', 'ut-group', 'ut-ranges', 'ut-switch']);
    assert.ok(look[0].querySelector('.ut-themes'));
    assert.ok(look[1].querySelector('.ut-surfaces'));
    assert.ok(look[2].querySelector('.ut-fonts'));
    assert.equal(look[3].querySelectorAll('input[type=range]').length, 3);
    assert.equal(look[4].getAttribute('role'), 'switch');
    // Limites dos ranges são os do settings.ts; a dica do foco aparece (P1) e é a descrição do switch.
    const inputs = [...root.querySelectorAll('#ut-panel-look input[type=range]')] as HTMLInputElement[];
    assert.deepEqual(inputs.map((i) => [Number(i.getAttribute('min')), Number(i.getAttribute('max')), Number(i.getAttribute('step'))]),
      [SIZE_RANGE, LINE_HEIGHT_RANGE, WIDTH_RANGE].map((r) => [r.min, r.max, r.step]));
    const sw = q('[role=switch]');
    const desc = q(`#${sw.getAttribute('aria-describedby')}`);
    assert.equal(desc.textContent, 'Apaga os parágrafos fora da leitura');
    assert.ok(desc.classList.contains('ut-switch-hint'));
    assert.equal(desc.parentElement?.parentElement, sw, 'dentro do cartão do switch');

    // Som: seções uma embaixo da outra, todas .ut-group (a próxima entra no fim): som de fundo, voz, volumes e
    // nota, e a música (M1).
    const sections = [...q('#ut-panel-sound').children] as HTMLElement[];
    assert.equal(sections.length, 4);
    assert.ok(sections[3].querySelector('#ut-sec-music'));
    assert.ok(sections.every((c) => c.classList.contains('ut-group')));
    assert.ok(sections[0].querySelector('.ut-sounds'));
    assert.ok(sections[1].querySelector('#ut-voice'));
    assert.ok(sections[2].querySelector('.ut-voice-volume'));
    assert.ok(sections[2].querySelector('.ut-sound-volume'));
    assert.equal(sections[2].querySelector('.ut-note')?.textContent, SOUND_NOTE);
    done();
  });

  test('botões da ilha: "Aa" abre na Aparência e o som na Som; o da aba aberta fecha, o da outra troca de aba', async () => {
    const { root, q, done } = await mountTab();
    const drawer = q('#ut-drawer');
    const soundBtn = q('.ut-soundbtn');
    const lookBtn = q('.ut-lookbtn');
    // aria-expanded: a gaveta está aberta (nos dois); ut-tab-open: o botão da aba aberta, aceso.
    const expanded = () => [lookBtn.getAttribute('aria-expanded'), soundBtn.getAttribute('aria-expanded')];
    const lit = () => [lookBtn.classList.contains('ut-tab-open'), soundBtn.classList.contains('ut-tab-open')];

    click(soundBtn);
    assert.equal(drawer.hidden, false);
    assert.equal(selectedTab(q), 'ut-sound-title');
    assert.equal(q('#ut-panel-sound').hidden, false);
    assert.deepEqual(expanded(), ['true', 'true']);
    assert.deepEqual(lit(), [false, true]);
    assert.ok(root.classList.contains('ut-drawer-open'));
    click(soundBtn);
    assert.equal(drawer.hidden, true, 'já na Som: fecha');
    assert.deepEqual(expanded(), ['false', 'false']);
    assert.deepEqual(lit(), [false, false]);
    assert.equal(root.classList.contains('ut-drawer-open'), false);

    click(lookBtn);
    assert.equal(drawer.hidden, false);
    assert.equal(selectedTab(q), 'ut-look-title');
    assert.equal(q('#ut-panel-look').hidden, false);
    assert.deepEqual(expanded(), ['true', 'true']);
    assert.deepEqual(lit(), [true, false]);
    click(soundBtn);
    assert.equal(drawer.hidden, false, 'da Aparência, o som troca para a Som sem fechar');
    assert.equal(selectedTab(q), 'ut-sound-title');
    click(lookBtn);
    assert.equal(drawer.hidden, false, 'da Som, o "Aa" troca para a Aparência sem fechar');
    assert.equal(selectedTab(q), 'ut-look-title');
    click(lookBtn);
    assert.equal(drawer.hidden, true, 'já na Aparência: fecha');
    assert.deepEqual(expanded(), ['false', 'false']);
    assert.deepEqual(lit(), [false, false]);
    done();
  });

  test('fecha pelo Esc e pelo ×, de qualquer aba', async () => {
    const { root, q, done } = await mountTab();
    const drawer = q('#ut-drawer');
    click(q('.ut-lookbtn'));
    const esc = keydown('Escape');
    assert.equal(drawer.hidden, true);
    assert.equal(esc.defaultPrevented, true);
    assert.equal(keydown('Escape').defaultPrevented, false, 'Esc sem nada aberto não é nosso');

    click(q('.ut-soundbtn'));
    click(q('.ut-drawer-close'));
    assert.equal(drawer.hidden, true, '× na Som');
    assert.equal(q('.ut-soundbtn').getAttribute('aria-expanded'), 'false');
    click(q('.ut-lookbtn'));
    click(q('.ut-drawer-close'));
    assert.equal(drawer.hidden, true, '× na Aparência');
    assert.equal(root.classList.contains('ut-drawer-open'), false);
    done();
  });

  test('foco ao abrir pelo mouse não rola a raiz (o deslize começa 24 px à direita); pelo teclado vai à aba', async () => {
    const calls: unknown[] = [];
    const undo = spyOn(dom.HTMLElement.prototype as unknown as { focus(o?: FocusOptions): void }, 'focus', (_o, self, args) => {
      calls.push([(self as Element).id || (self as Element).className, args[0]]);
    });
    try {
      const { q, done } = await mountTab();
      mouseClick(q('.ut-lookbtn'));
      assert.deepEqual(calls.at(-1), ['ut-drawer', { preventScroll: true }], 'pelo mouse: o cartão, sem rolar');
      keyClick(q('.ut-soundbtn'));
      assert.deepEqual(calls.at(-1), ['ut-sound-title', undefined], 'pelo teclado: a aba, como sempre');
      done();
      await flushPending();
      saved.delete('settings');
    } finally {
      undo();
    }
  });

  test('× do cartão: fecha e devolve o foco a quem abriu, pelo mouse e pelo teclado; Espaço e setas nele não são da leitura', async () => {
    const f = trackFocus();
    try {
      const { root, q, done } = await mountTab();
      const close = q('.ut-drawer-close');
      const soundBtn = q('.ut-soundbtn');
      keyClick(soundBtn);
      assert.equal(f.get(), q('#ut-sound-title'));
      // O × vem logo depois das abas na ordem de Tab (na linha do segmentado), antes dos painéis.
      const order = [...root.querySelectorAll('button, [tabindex], main')];
      assert.ok(order.indexOf(close) > order.indexOf(q('#ut-sound-title')), 'depois das abas');
      assert.ok(order.indexOf(close) < order.indexOf(q('.ut-theme')), 'antes dos controles dos painéis');
      f.set(close); // Tab a partir da aba
      assert.equal(keydown(' ', { target: close }).defaultPrevented, false, 'Espaço no × é do botão');
      assert.equal(keydown('ArrowLeft', { target: close }).defaultPrevented, false, 'a seta no × não volta a palavra');
      keyClick(close);
      assert.equal(q('#ut-drawer').hidden, true);
      assert.equal(f.get(), soundBtn, 'o foco volta ao botão do som');
      assert.equal(soundBtn.getAttribute('aria-expanded'), 'false');

      mouseClick(q('.ut-lookbtn'));
      f.set(close);
      mouseClick(close);
      assert.equal(q('#ut-drawer').hidden, true);
      assert.equal(f.get(), q('.ut-lookbtn'), 'pelo mouse também');
      done();
      await flushPending();
      saved.delete('settings');
    } finally {
      f.restore();
    }
  });

  test('foco: pelo teclado vai para a aba aberta, pelo mouse para a gaveta; ao fechar, volta ao botão que abriu', async () => {
    const f = trackFocus();
    try {
      const { q, done } = await mountTab();
      const lookBtn = q('.ut-lookbtn');
      const soundBtn = q('.ut-soundbtn');
      mouseClick(lookBtn);
      assert.equal(f.get(), q('#ut-drawer'), 'mouse: a própria gaveta (o Espaço e as setas seguem da leitura)');
      f.set(q('.ut-drawer-close')); // o clique no × deixa o foco nele
      click(q('.ut-drawer-close'));
      assert.equal(f.get(), lookBtn, '× devolve ao "Aa"');

      keyClick(soundBtn);
      assert.equal(f.get(), q('#ut-sound-title'), 'teclado: a aba Som');
      f.set(q('.ut-sound-toggle[data-id=vento]'));
      keydown('Escape');
      assert.equal(f.get(), soundBtn, 'Esc devolve ao botão do som');

      mouseClick(soundBtn);
      mouseClick(lookBtn); // troca de aba: quem pediu por último é quem recebe o foco de volta
      assert.equal(f.get(), q('#ut-drawer'), 'trocar de aba pelo botão, com o mouse: o foco na gaveta');
      keyClick(soundBtn);
      assert.equal(f.get(), q('#ut-sound-title'), 'trocar de aba pelo botão, com o teclado: o foco na aba');
      keyClick(lookBtn);
      f.set(q('.ut-font'));
      keydown('Escape');
      assert.equal(f.get(), lookBtn);
      done();
    } finally {
      f.restore();
    }
  });

  test('"Aa" pelo mouse: o Espaço pausa e a → avança a palavra, com a gaveta aberta', async () => {
    const f = trackFocus();
    const log: string[] = [];
    const undos = [
      spyOn(Narrator.prototype, 'forwardWord', () => void log.push('forwardWord')),
      fakePlayPause(() => void log.push('toggle')),
    ];
    try {
      const { q, done } = await mountTab();
      click(q('.ut-play'));
      log.length = 0;
      mouseClick(q('.ut-lookbtn'));
      const at = f.get() as Element;
      assert.equal(at, q('#ut-drawer'));
      assert.equal(keydown(' ', { target: at }).defaultPrevented, true);
      assert.equal(keydown('ArrowRight', { target: at }).defaultPrevented, true);
      assert.deepEqual(log, ['toggle', 'forwardWord'], 'pausou e avançou');
      assert.equal(q('#ut-drawer').hidden, false);
      done();
      await flushPending();
      saved.delete('settings');
    } finally {
      for (const u of undos) u();
      f.restore();
    }
  });

  test('fechar pelo × com as ilhas compactas: o foco vai à raiz, e o Espaço pausa (não reabre)', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = trackFocus();
    const log: string[] = [];
    const undo = fakePlayPause(() => void log.push('toggle'));
    try {
      const { root, q, done } = await mountTab();
      click(q('.ut-play'));
      keyClick(q('.ut-lookbtn')); // sem pointerdown: o ponteiro perto seguraria as ilhas inteiras
      t.mock.timers.tick(COMPACT_DELAY_MS);
      assert.ok(root.classList.contains('ut-compact'), 'tocando e longe: compactas');
      const close = q('.ut-drawer-close');
      f.set(close); // o clique no × deixa o foco nele
      mouseClick(close);
      assert.equal(q('#ut-drawer').hidden, true);
      assert.equal(f.get(), root, 'nada de foco no "Aa" invisível');
      log.length = 0;
      assert.equal(keydown(' ', { target: root }).defaultPrevented, true);
      assert.deepEqual(log, ['toggle'], 'o Espaço pausou');
      assert.equal(q('#ut-drawer').hidden, true, 'e a gaveta não reabriu');
      done();
      t.mock.timers.reset();
      await flushPending();
      saved.delete('settings');
    } finally {
      undo();
      f.restore();
    }
  });

  test('←/→ numa aba trocam a aba e não movem a palavra; Home/End vão às pontas', async () => {
    const f = trackFocus();
    const moved: string[] = [];
    const undos = (['backWord', 'forwardWord', 'backSentence', 'forwardSentence'] as const).map((name) =>
      spyOn(Narrator.prototype, name, () => void moved.push(name)));
    try {
      const { q, done } = await mountTab();
      const [look, sound] = [q('#ut-look-title'), q('#ut-sound-title')];
      const word = () => q('.ut-w.on').getAttribute('data-w');
      const before = word();
      keyClick(q('.ut-lookbtn'));
      assert.equal(f.get(), look, 'ao abrir, o foco vai para a aba ativa');

      const right = keydown('ArrowRight', { target: look });
      assert.equal(right.defaultPrevented, true);
      assert.equal(sound.getAttribute('aria-selected'), 'true');
      assert.equal(f.get(), sound, 'o foco acompanha a aba');
      keydown('ArrowRight', { target: sound });
      assert.equal(look.getAttribute('aria-selected'), 'true', 'circula');
      keydown('ArrowLeft', { target: look });
      assert.equal(sound.getAttribute('aria-selected'), 'true');
      keydown('Home', { target: sound });
      assert.equal(look.getAttribute('aria-selected'), 'true');
      keydown('End', { target: look });
      assert.equal(sound.getAttribute('aria-selected'), 'true');
      keydown('ArrowLeft', { target: sound, shiftKey: true });
      assert.equal(look.getAttribute('aria-selected'), 'true', 'Shift+seta numa aba também é da lista');
      assert.deepEqual(moved, [], 'a palavra não andou');
      assert.equal(word(), before);

      // Fora das abas, a seta volta a ser nossa.
      keydown('ArrowRight', { target: q('.ut-play') });
      assert.deepEqual(moved, ['forwardWord']);
      done();
    } finally {
      for (const u of undos) u();
      f.restore();
    }
  });

  test('foco volta a quem abriu só se estava dentro: fechar com o foco fora não o puxa', async () => {
    const f = trackFocus();
    try {
      const { q, done } = await mountTab();
      const lookBtn = q('.ut-lookbtn');
      click(lookBtn);
      keydown('ArrowRight', { target: q('#ut-look-title') }); // troca de aba não muda quem abriu
      keydown('Escape');
      assert.equal(f.get(), lookBtn);

      // Fechada pelo próprio "Aa": o foco fica nele.
      click(lookBtn);
      f.set(lookBtn);
      click(lookBtn);
      assert.equal(f.get(), lookBtn);
      // Esc com o foco fora da gaveta (a leitura seguindo com ela aberta): o foco fica onde está.
      const play = q('.ut-play');
      click(lookBtn);
      f.set(play);
      keydown('Escape');
      assert.equal(f.get(), play, 'foco fora da gaveta: o Esc não o puxa');
      done();
    } finally {
      f.restore();
    }
  });

  test('Esc com o botão do som escondido (< 420 px): o foco vai para o "Aa"', async () => {
    const f = trackFocus();
    try {
      const { q, done } = await mountTab();
      const soundBtn = q('.ut-soundbtn') as HTMLElement & { checkVisibility?: () => boolean };
      soundBtn.checkVisibility = () => false;
      keyClick(soundBtn);
      keydown('Escape');
      assert.equal(f.get(), q('.ut-lookbtn'));
      done();
    } finally {
      f.restore();
    }
  });

  test('não é modal: com o foco num controle da gaveta, Espaço e setas são do controle; fora dela, da leitura', async () => {
    const f = trackFocus();
    const log: string[] = [];
    const undos = [
      ...(['backWord', 'forwardWord', 'backSentence', 'forwardSentence'] as const).map((name) =>
        spyOn(Narrator.prototype, name, () => void log.push(name))),
      fakePlayPause(() => void log.push('toggle')),
    ];
    try {
      const { root, q, done } = await mountTab();
      mouseClick(q('.ut-lookbtn'));
      for (const sel of ['.ut-theme', '.ut-surface', '.ut-font', '[role=switch]', '.ut-drawer-close', '#ut-panel-look input[type=range]']) {
        assert.equal(keydown('ArrowRight', { target: q(sel) }).defaultPrevented, false, `seta em ${sel}`);
        assert.equal(keydown(' ', { target: q(sel) }).defaultPrevented, false, `Espaço em ${sel}`);
      }
      keyClick(q('.ut-soundbtn'));
      keydown('ArrowLeft', { target: q('.ut-sound-toggle'), shiftKey: true });
      keydown(' ', { target: q('.ut-sound-toggle') });
      keydown('ArrowRight', { target: q('#ut-voice') });
      keydown(' ', { target: q('#ut-voice') });
      assert.deepEqual(log, [], 'nenhum controle da gaveta moveu a palavra nem tocou');

      // Na própria gaveta (clique no fundo) e no texto, as teclas são da leitura, com ela aberta.
      const drawer = q('#ut-drawer');
      assert.equal(keydown('ArrowRight', { target: drawer }).defaultPrevented, true);
      assert.equal(keydown(' ', { target: drawer }).defaultPrevented, true);
      assert.equal(keydown('ArrowLeft', { target: root }).defaultPrevented, true);
      assert.deepEqual(log, ['forwardWord', 'toggle', 'backWord']);
      assert.equal(drawer.hidden, false, 'e a gaveta continua aberta');
      done();
    } finally {
      for (const u of undos) u();
      f.restore();
    }
  });

  test('não fecha com clique no texto, com o foco saindo nem com um painel de ilha; abrir a gaveta fecha o da ilha', async () => {
    const { q, done } = await mountTab();
    const drawer = q('#ut-drawer');
    click(q('.ut-lookbtn'));
    q('.ut-w[data-w="1"]').dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }));
    assert.equal(drawer.hidden, false, 'clique no texto não fecha');
    const out = new dom.window.Event('focusout', { bubbles: true });
    Object.defineProperty(out, 'relatedTarget', { value: q('.ut-play') });
    q('#ut-look-title').dispatchEvent(out);
    assert.equal(drawer.hidden, false, 'foco saindo não fecha');

    mouseClick(q('.ut-isl-progress'));
    assert.equal(q('#ut-pop-progress').hidden, false);
    assert.equal(drawer.hidden, false, 'o progresso abre com a gaveta aberta ao lado');
    click(q('.ut-soundbtn'));
    assert.equal(q('#ut-pop-progress').hidden, true, 'trocar a aba da gaveta (o foco vai para ela) fecha o da ilha');
    assert.equal(selectedTab(q), 'ut-sound-title');
    done();
  });

  test('a gaveta aberta não segura as ilhas inteiras: tocando e longe, elas compactam', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const undo = fakePlayPause();
    try {
      const { root, q, done } = await mountTab();
      const compact = () => root.classList.contains('ut-compact');
      click(q('.ut-play'));
      click(q('.ut-lookbtn'));
      t.mock.timers.tick(COMPACT_DELAY_MS);
      assert.equal(compact(), true, 'ela pode ficar aberta a leitura inteira (fica guardada)');
      assert.equal(q('#ut-drawer').hidden, false);
      click(q('.ut-play'));
      assert.equal(compact(), false, 'pausado, inteiras');
      done();
      t.mock.timers.reset();
      await flushPending();
      saved.delete('settings');
    } finally {
      undo();
    }
  });

  test('Settings: abrir, trocar de aba e fechar gravam a gaveta', async () => {
    const { q, done } = await mountTab({ width: 1366 });
    const drawerSaved = async () => {
      await flushPending();
      return (saved.get('settings') as { drawer?: unknown } | undefined)?.drawer;
    };
    click(q('.ut-lookbtn'));
    assert.equal(await drawerSaved(), 'look');
    keydown('ArrowRight', { target: q('#ut-look-title') });
    assert.equal(await drawerSaved(), 'sound', 'a aba conta');
    keydown('Escape');
    assert.equal(await drawerSaved(), null, 'fechada');
    click(q('.ut-soundbtn'));
    click(q('.ut-drawer-close'));
    assert.equal(await drawerSaved(), null);
    done();
    await flushPending();
    saved.delete('settings');
  });

  test('Settings: abrir e fechar a gaveta gravam só o campo dela, sem desfazer o que outra aba do leitor salvou', async () => {
    const { q, done } = await mountTab({ width: 1366, settings: { theme: 'papel', soundVolume: 40 } });
    // Outra aba do leitor muda o tema e o volume depois que esta montou.
    saved.set('settings', { theme: 'noite', soundVolume: 12, rate: 1.2 });
    click(q('.ut-lookbtn'));
    await flushPending();
    assert.deepEqual(saved.get('settings'), { theme: 'noite', soundVolume: 12, rate: 1.2, drawer: 'look' });
    keydown('Escape');
    await flushPending();
    assert.deepEqual(saved.get('settings'), { theme: 'noite', soundVolume: 12, rate: 1.2, drawer: null });
    done();
    await flushPending();
    saved.delete('settings');
  });

  test('reabrir o leitor: a gaveta volta como estava em qualquer largura, sem puxar o foco nem gravar', async () => {
    const f = trackFocus();
    try {
      const wide = await mountTab({ width: 1366, settings: { drawer: 'sound', theme: 'noite' } });
      assert.equal(wide.q('#ut-drawer').hidden, false);
      assert.equal(selectedTab(wide.q), 'ut-sound-title');
      assert.equal(wide.q('#ut-panel-sound').hidden, false);
      assert.equal(wide.q('.ut-soundbtn').getAttribute('aria-expanded'), 'true');
      assert.ok(wide.root.classList.contains('ut-drawer-open'));
      assert.equal(f.get(), wide.root, 'o foco fica na tela do leitor: o Espaço já toca');
      // Sem botão que a abriu, fechar com o foco dentro devolve ao botão da aba.
      f.set(wide.q('.ut-sound-toggle[data-id=chuva]'));
      keydown('Escape');
      assert.equal(f.get(), wide.q('.ut-soundbtn'));
      wide.done();

      // O cartão fica por cima da página: volta também em janela estreita e sem medida.
      for (const width of [760, undefined]) {
        const other = await mountTab({ width, settings: { drawer: 'look' } });
        assert.equal(other.q('#ut-drawer').hidden, false, `largura ${width}: volta aberta`);
        assert.equal(selectedTab(other.q), 'ut-look-title');
        assert.equal(other.q('.ut-lookbtn').getAttribute('aria-expanded'), 'true');
        other.done();
        await flushPending();
      }

      const restored = await mountTab({ width: 1366, settings: { drawer: 'look' } });
      await flushPending();
      assert.deepEqual(saved.get('settings'), { drawer: 'look' }, 'restaurar não grava nada');
      restored.done();
      await flushPending();
      saved.delete('settings');
    } finally {
      f.restore();
    }
  });

  test('sempre por cima: abrir e fechar não refluem a coluna nem rolam, em qualquer largura, e não há classe de layout', async () => {
    for (const width of [1366, 760]) {
      const { root, q, done } = await mountTab({ width });
      await frame(); // a rolagem da montagem passa antes dos falsos
      const scroller = q('.ut-scroll') as HTMLElement & { scrollTo: (o: ScrollToOptions) => void };
      const calls: ScrollToOptions[] = [];
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 744 });
      scroller.getBoundingClientRect = () => rect(56, 744);
      scroller.scrollTo = (o: ScrollToOptions) => void calls.push(o);
      q('.ut-title-block').getBoundingClientRect = () => rect(600, 40);
      keyClick(q('.ut-lookbtn'));
      await frame();
      assert.equal(root.classList.contains('ut-wide') || root.classList.contains('ut-narrow'), false, 'sem classe de layout');
      keydown('Escape');
      await frame();
      assert.deepEqual(calls, [], `${width} px: nada rola`);
      const w = dom.window as unknown as { innerWidth?: number };
      w.innerWidth = 500;
      dom.window.dispatchEvent(new dom.window.Event('resize'));
      assert.equal(root.classList.contains('ut-narrow'), false, 'o resize não mexe em nada do cartão');
      done();
      await flushPending();
      saved.delete('settings');
    }
  });

  test('deslize curto ao abrir e ao fechar; fechada, ela só some no fim dele; reabrir no meio cancela', async () => {
    interface FakeAnim { keyframes: Keyframe[]; options: KeyframeAnimationOptions; onfinish: (() => void) | null; cancelled: boolean; cancel(): void }
    const anims: FakeAnim[] = [];
    const proto = dom.HTMLElement.prototype as unknown as { animate?: (k: Keyframe[], o: KeyframeAnimationOptions) => FakeAnim };
    proto.animate = (keyframes, options) => {
      const a: FakeAnim = { keyframes, options, onfinish: null, cancelled: false, cancel() { a.cancelled = true; } };
      anims.push(a);
      return a;
    };
    try {
      const { root, q, done } = await mountTab({ width: 1366 });
      const drawer = q('#ut-drawer');
      const lookBtn = q('.ut-lookbtn');
      click(lookBtn);
      assert.equal(anims.length, 1);
      assert.equal(anims[0].options.duration, DRAWER_SLIDE_MS);
      assert.notEqual(anims[0].options.fill, 'forwards', 'aberta, ela fica no estilo dela, não no do último quadro');
      assert.deepEqual(anims[0].keyframes.map((k) => k.transform), ['translateX(24px)', 'none'], 'entra da direita');
      click(lookBtn);
      assert.equal(anims.length, 2);
      assert.deepEqual(anims[1].keyframes.map((k) => k.transform), ['none', 'translateX(24px)'], 'sai para a direita');
      assert.equal(anims[1].options.fill, 'forwards', 'o último quadro segura até o hidden: sem piscar inteira');
      assert.equal(drawer.hidden, false, 'ainda deslizando');
      assert.equal(lookBtn.getAttribute('aria-expanded'), 'false', 'o estado já é de fechada');
      anims[1].onfinish?.();
      assert.equal(drawer.hidden, true);
      assert.equal(anims[1].cancelled, true, 'escondida, o fill sai');
      assert.equal(root.classList.contains('ut-drawer-open'), false);

      click(lookBtn);
      click(lookBtn); // começa a fechar
      click(q('.ut-soundbtn')); // e reabre no meio
      assert.equal(anims.length, 4, 'reaberta no meio, sem deslize novo: ela nem saiu');
      assert.equal(anims[3].cancelled, true);
      anims[3].onfinish?.();
      assert.equal(drawer.hidden, false, 'o fim do deslize cancelado não a esconde');
      assert.equal(selectedTab(q), 'ut-sound-title');
      done();
      await flushPending();
      saved.delete('settings');
    } finally {
      delete proto.animate;
    }
  });

  test('com prefers-reduced-motion, sem deslize', async () => {
    let animated = 0;
    const proto = dom.HTMLElement.prototype as unknown as { animate?: () => unknown };
    proto.animate = () => (animated++, { cancel() {} });
    const w = dom.window as unknown as { matchMedia?: (q: string) => { matches: boolean } };
    w.matchMedia = (query) => ({ matches: query.includes('reduce') });
    try {
      const { q, done } = await mountTab({ width: 1366 });
      click(q('.ut-lookbtn'));
      click(q('.ut-lookbtn'));
      assert.equal(animated, 0);
      assert.equal(q('#ut-drawer').hidden, true, 'fecha na hora');
      done();
      await flushPending();
      saved.delete('settings');
    } finally {
      delete proto.animate;
      delete w.matchMedia;
    }
  });

  test('"Ajustes" uma vez só: no aside, não na lista de abas', async () => {
    const { q, done } = await mountTab();
    assert.equal(q('#ut-drawer').getAttribute('aria-label'), 'Ajustes');
    assert.equal(q('[role=tablist]').hasAttribute('aria-label'), false);
    done();
  });

  test('destroy tira o CSS do document', async () => {
    const ours = () => [...dom.document.querySelectorAll('style')].filter((st) => st.textContent?.includes('.ut-root')).length;
    const before = ours();
    const { h, host } = await mountTab();
    assert.equal(ours(), before + 1, 'o CSS entrou no document (no linkedom, pelo <style> de reserva)');
    h.destroy();
    assert.equal(ours(), before, 'e saiu no destroy');
    host.remove();
  });

  test('painel (vidro): seção PAINEL entre TEMA e FONTE, "Sólido" e "Vidro" com a amostra; sólido por padrão', async () => {
    const { root, q, done } = await mountTab();
    const groups = [...q('#ut-panel-look').querySelectorAll('.ut-sec')].map((x) => x.textContent);
    assert.deepEqual(groups, ['Tema', 'Painel', 'Fonte']);
    const group = q('.ut-surfaces');
    assert.equal(group.getAttribute('role'), 'group');
    assert.equal(group.getAttribute('aria-labelledby'), 'ut-sec-panel');
    assert.equal(q('#ut-sec-panel').textContent, 'Painel');
    const btns = [...group.querySelectorAll('button')] as HTMLElement[];
    assert.equal(btns.length, 2);
    assert.deepEqual(btns.map((b) => b.textContent), ['Sólido', 'Vidro'], 'o nome é o nome acessível');
    assert.deepEqual(btns.map((b) => b.getAttribute('type')), ['button', 'button']);
    assert.deepEqual(btns.map((b) => b.getAttribute('aria-pressed')), ['true', 'false']);
    assert.deepEqual(btns.map((b) => b.firstElementChild?.className), ['ut-sample ut-sample-solid', 'ut-sample ut-sample-glass']);
    for (const b of btns) assert.equal(b.firstElementChild?.getAttribute('aria-hidden'), 'true');
    assert.equal(root.classList.contains('ut-glass'), false, 'quem já usa não vê mudança');
    done();
  });

  test('painel: o clique troca na hora (ut-glass na raiz) e grava com as outras preferências', async () => {
    const { root, q, done } = await mountTab();
    const [solid, glass] = [...q('.ut-surfaces').querySelectorAll('button')] as HTMLElement[];
    click(glass);
    assert.ok(root.classList.contains('ut-glass'), 'imediato, sem esperar a gravação');
    assert.deepEqual([solid, glass].map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
    await flushPending();
    assert.equal((saved.get('settings') as { panel: string }).panel, 'glass');
    click(solid);
    assert.equal(root.classList.contains('ut-glass'), false);
    assert.deepEqual([solid, glass].map((b) => b.getAttribute('aria-pressed')), ['true', 'false']);
    await flushPending();
    assert.equal((saved.get('settings') as { panel: string }).panel, 'solid');
    done();
    saved.delete('settings');
  });

  test('painel: o vidro salvo volta ao abrir e não depende do tema (o noite usa o mesmo vidro)', async () => {
    const { root, q, done } = await mountTab({ settings: { panel: 'glass', theme: 'noite' } });
    assert.ok(root.classList.contains('ut-glass'));
    click(q('.ut-theme[data-id=papel]'));
    assert.ok(root.classList.contains('ut-glass'), 'o painel não depende do tema');
    assert.equal(root.classList.contains('ut-dark'), false, 'sem classe de vidro por tema');
    done();
    await flushPending();
    saved.delete('settings');
  });

  test('vidro sem backdrop aninhado: nenhuma superfície com o filtro fica dentro de outra', async () => {
    const { root, done } = await mountTab();
    const SURFACES = '.ut-island,.ut-pop,.ut-jump,.ut-drawer';
    const all = [...root.querySelectorAll(SURFACES)];
    assert.ok(all.length >= 7, `três ilhas, dois painéis, o salto e o cartão: ${all.length}`);
    for (const el of all) assert.equal(el.querySelector(SURFACES), null, el.className);
    done();
  });
});

describe('CSS do cartão de ajustes (prancha P1)', () => {
  // Sem os comentários: o seletor de cada regra fica limpo.
  const css = READER_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const rule = (sel: string): string => rules.find((r) => r.sel === sel)?.body ?? '';
  const block = (max: number) => new RegExp(`@media \\(max-width:${max}px\\)\\{([\\s\\S]*?)\\n\\}`).exec(css)?.[1] ?? '';
  const has = (body: string, parts: string[]) => {
    for (const part of parts) assert.ok(body.includes(part), part);
  };
  const THEME_VAR = /var\(--(bg|text|muted|upcoming|line|chip|sentence|word|word-text|word-line|accent|surface)\)/;

  test('preto em qualquer tema: nenhuma regra do cartão lê variável do tema', () => {
    const own = rules.filter((r) => /\.ut-drawer|\.ut-panel(?![\w-])/.test(r.sel) && !r.sel.includes('.ut-dock')
      && !r.sel.includes('.ut-scroll'));
    assert.ok(own.length > 40, `regras encontradas: ${own.length}`);
    for (const r of own) assert.doesNotMatch(r.body, THEME_VAR, r.sel);
  });

  test('a medida morde: uma regra com var(--accent) ou var(--line) seria pega', () => {
    assert.match('color:var(--accent)', THEME_VAR);
    assert.match('border:1px solid var(--line)', THEME_VAR);
    assert.doesNotMatch('color:var(--isl-accent);background:var(--isl-line)', THEME_VAR);
  });

  test('os tokens das ilhas moram na raiz: valem no cartão, fora da .ut-dock', () => {
    const root = rule('.ut-root');
    for (const [k, val] of Object.entries(ISLAND_VARS)) assert.ok(root.includes(`${k}:${val};`), k);
    assert.equal(ISLAND_VARS['--isl-on'], '#2E3B5E', 'o escolhido da prancha');
    assert.equal(ISLAND_VARS['--isl-on-text'], '#FFFFFF');
  });

  test('cartão: 360 px, solto 16 px da direita e do cabeçalho, raio 28, preto, sombra da prancha, centralizado', () => {
    const d = rule('.ut-drawer');
    has(d, ['position:absolute', 'top:16px', 'right:16px', 'width:360px', 'border-radius:28px', 'background:var(--isl-bg)',
      'color:var(--isl-text)', 'box-shadow:var(--isl-card-shadow)', 'padding:16px 20px 20px',
      'text-align:center', 'color-scheme:dark']);
    assert.equal(Number(/width:(\d+)px/.exec(d)?.[1]), DRAWER_WIDTH_PX);
    // top 16 dentro da .ut-body, que começa embaixo do cabeçalho de 56: os 72 da prancha
    assert.equal(56 + 16, 72);
    assert.doesNotMatch(d, /height:100%|border-left|flex:none/, 'não é mais a faixa de borda a borda');
  });

  test('rolagem por dentro: o cartão termina acima das ilhas; as abas ficam fixas e os painéis rolam, sem cortar o raio', () => {
    const d = rule('.ut-drawer');
    has(d, ['max-height:calc(100% - 116px)', 'overflow:hidden', 'display:flex', 'flex-direction:column']);
    // 16 de cima + 100 embaixo: margem de 24 + ilha do meio de 64 + 12 de respiro
    assert.equal(116 - 16, 24 + 64 + 12);
    has(rule('.ut-drawer-scroll'), ['overflow:auto', 'min-height:0', 'overscroll-behavior:contain', 'scrollbar-gutter:stable both-edges']);
    assert.match(rule('.ut-drawer-head'), /flex:none/);
    // A folga da rolagem (6 px) devolve ao gap do cartão os 18 da prancha.
    assert.match(d, /gap:24px/);
    assert.match(rule('.ut-drawer-scroll'), /margin:-6px -12px;padding:6px 12px/);
  });

  test('sempre por cima: nada reserva lugar para o cartão; a coluna e as ilhas ficam centralizadas na janela inteira', () => {
    assert.doesNotMatch(css, /\.ut-wide|\.ut-narrow/, 'sem modo larga/estreita');
    assert.doesNotMatch(css, /margin-right:392px|right:392px/);
    for (const r of rules.filter((x) => x.sel.includes('.ut-drawer-open'))) {
      assert.doesNotMatch(r.sel, /\.ut-(scroll|dock|text|isl)/, `${r.sel}: abrir o cartão não mexe no texto nem nas ilhas`);
    }
    assert.doesNotMatch(rule('.ut-dock'), /transition:right/, 'as ilhas não andam mais');
    assert.equal(block(1135), '', 'o corte do rótulo do som com o cartão ao lado saiu');
    assert.equal(block(1007), '', 'o corte das ilhas centralizadas com o cartão ao lado saiu');
  });

  test('largura no máximo a janela menos 32 px; altura até acima das ilhas, que ficam por cima dele (z)', () => {
    assert.match(rule('.ut-drawer'), /max-width:calc\(100vw - 32px\)/);
    // o cartão acaba 100 px acima da borda de baixo; a ilha do meio vai de 24 a 88 (16 a 80 abaixo de 700 px)
    assert.match(rule('.ut-drawer'), /max-height:calc\(100% - 116px\)/);
    assert.ok(24 + 64 < 100);
    const z = Number(/z-index:(\d+)/.exec(rule('.ut-drawer'))?.[1]);
    const dockZ = Number(/z-index:(\d+)/.exec(rule('.ut-dock'))?.[1]);
    assert.ok(dockZ > z, 'as ilhas, o aviso e os painéis delas ficam por cima do cartão');
  });

  test('segmentado: pílula #1E1F24 (grade de 2, gap 4, padding 4, raio 20); aba de 32 px, raio 16; a selecionada clara', () => {
    has(rule('.ut-drawer .ut-tabs'), ['display:grid', 'grid-template-columns:repeat(2,minmax(0,1fr))', 'gap:4px', 'padding:4px',
      'border-radius:20px', 'background:var(--isl-raised)']);
    has(rule('.ut-drawer .ut-tab'), ['height:32px', 'border-radius:16px', 'font-size:13px', 'color:var(--isl-text)']);
    has(rule('.ut-drawer .ut-tab[aria-selected="true"],.ut-drawer .ut-tab[aria-selected="true"]:hover'),
      ['background:var(--isl-pale)', 'color:var(--isl-ink)', 'font-weight:600']);
    assert.equal(ISLAND_VARS['--isl-pale'], '#E4E4E7');
    assert.equal(ISLAND_VARS['--isl-ink'], '#0A0A0C');
  });

  test('× no cartão: redondo de 32 px na linha do segmentado (à direita dele), no vocabulário das ilhas; cabeçalho sem pílulas', () => {
    has(rule('.ut-drawer-close'), ['width:32px', 'height:32px', 'border-radius:16px', 'background:var(--isl-raised)',
      'color:var(--isl-text)', 'box-shadow:inset 0 0 0 1px var(--isl-line)']);
    has(rule('.ut-drawer-head'), ['display:flex', 'align-items:center', 'flex:none']);
    assert.match(rule('.ut-drawer-head .ut-tabs'), /flex:1/, 'o segmentado ocupa o resto da linha');
    assert.doesNotMatch(css, /\.ut-head-/, 'as pílulas do cabeçalho saíram');
    assert.doesNotMatch(rule('.ut-header'), /border-bottom/, 'sem fio embaixo do cabeçalho (desvio da prancha, ver a spec)');
  });

  test('rótulos de seção: 11 px, .08em, caixa alta, --isl-muted, centralizados', () => {
    has(rule('.ut-drawer .ut-sec'), ['font-size:11px', 'letter-spacing:.08em', 'text-transform:uppercase', 'color:var(--isl-muted)',
      'text-align:center']);
  });

  test('Aparência: tema em grade de 4 (gap 6, 64 px, raio 16); fonte em pílulas de 40 px (raio 20, #1E1F24)', () => {
    assert.match(rule('.ut-drawer .ut-themes'), /grid-template-columns:repeat\(4,minmax\(0,1fr\)\);gap:6px/);
    has(rule('.ut-drawer .ut-theme'), ['height:64px', 'border-radius:16px']);
    assert.match(rule('.ut-drawer .ut-fonts'), /grid-template-columns:repeat\(3,minmax\(0,1fr\)\);gap:6px/);
    has(rule('.ut-drawer .ut-font'), ['height:40px', 'border-radius:20px', 'background:var(--isl-raised)', 'font-size:14px', 'text-align:center']);
    assert.match(rule('.ut-drawer .ut-panel'), /flex-direction:column/, 'uma coluna');
    assert.match(rule('.ut-drawer .ut-panel'), /gap:18px/);
  });

  test('escolhido (fonte, painel, som que toca): fundo #2E3B5E, texto branco e anel 1 px do acento por dentro', () => {
    has(rule('.ut-drawer .ut-font[aria-pressed="true"],.ut-drawer .ut-surface[aria-pressed="true"],.ut-drawer .ut-sound-toggle[aria-pressed="true"]'),
      ['background:var(--isl-on)', 'color:var(--isl-on-text)', 'box-shadow:inset 0 0 0 1px var(--isl-accent)']);
  });

  test('Modo foco: cartão #1E1F24 raio 20, padding 10/12/10/16; título 13/600, dica 11 --isl-muted; interruptor 44×26', () => {
    has(rule('.ut-drawer .ut-switch'), ['background:var(--isl-raised)', 'border-radius:20px', 'padding:10px 12px 10px 16px', 'text-align:left']);
    has(rule('.ut-drawer .ut-switch-title'), ['font-size:13px', 'font-weight:600']);
    has(rule('.ut-drawer .ut-switch-hint'), ['font-size:11px', 'color:var(--isl-muted)']);
    has(rule('.ut-drawer .ut-track'), ['width:44px', 'height:26px', 'background:var(--isl-muted)']);
    assert.match(rule('.ut-drawer .ut-switch[aria-checked="true"] .ut-track'), /background:var\(--isl-accent-ui\)/);
    // a bolinha (20) anda de 3 a 44 − 20 − 3
    assert.match(rule('.ut-drawer .ut-switch[aria-checked="true"] .ut-knob'), /left:21px/);
  });

  test('Som: sons em grade de botões #1E1F24 raio 16; volumes e música em cartão #1E1F24; "Desconectar" é pílula', () => {
    assert.match(rule('.ut-drawer .ut-sounds'), /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
    has(rule('.ut-drawer .ut-sound-toggle'), ['height:64px', 'border-radius:16px', 'background:var(--isl-raised)']);
    has(rule('.ut-drawer .ut-card'), ['background:var(--isl-raised)', 'border-radius:20px', '--ut-under:var(--isl-under-raised)']);
    has(rule('.ut-drawer .ut-music-text'), ['background:var(--isl-raised)', 'border-radius:20px']);
    has(rule('.ut-drawer .ut-music-off'), ['height:32px', 'border-radius:16px']);
    has(rule('.ut-drawer .ut-select'), ['height:40px', 'border-radius:20px', 'background:var(--isl-raised)', 'text-align:center']);
    for (const sel of ['.ut-drawer .ut-note', '.ut-drawer .ut-voice-hint', '.ut-drawer .ut-music-state', '.ut-drawer .ut-sound-state']) {
      assert.match(rule(sel), /color:var\(--isl-muted\)/, sel);
    }
    assert.equal(ISLAND_VARS['--isl-muted'], '#A0A0A8');
  });

  test('"Aa" aceso com a Aparência aberta e o som com a Som (classe, não aria-expanded)', () => {
    const on = rule('.ut-lookbtn.ut-tab-open,.ut-lookbtn.ut-tab-open:hover');
    assert.match(on, /background:var\(--isl-pale\)/);
    assert.match(on, /color:var\(--isl-ink\)/);
    assert.match(rule('.ut-soundbtn.ut-tab-open'), /box-shadow:inset 0 0 0 1px var\(--isl-accent\)/);
    assert.doesNotMatch(css, /\.ut-(look|sound)btn\[aria-expanded/, 'aria-expanded é "cartão aberto" nos dois: não diz qual acende');
    assert.doesNotMatch(READER_CSS, /\.ut-hbtn/);
  });

  test('rótulo do botão do som: some abaixo de 744 px de coluna (a janela inteira: o cartão não reserva lugar)', () => {
    assert.match(block(743), /\.ut-soundbtn-text\{display:none\}/);
    // A conta do comentário: ilha da direita com o rótulo de referência (226) na coluna 1fr a partir de 700.
    const right = 8 + 8 + 50 + 4 + (14 + 14 + 6 + 64 + 14) + 4 + 40;
    assert.equal(right, 226);
    assert.equal((744 - 32 - 240 - 20) / 2, right, 'em 744 px a coluna 1fr cabe a ilha com o rótulo');
    assert.ok((743 - 32 - 240 - 20) / 2 < right);
    assert.doesNotMatch(css, /\.ut-drawer-open \.ut-soundbtn-text/);
  });

  test('sem as regras do cartão que subia das ilhas (P2) nem da gaveta de borda a borda (M2)', () => {
    assert.equal(rule('.ut-root.ut-drawer-open .ut-notice'), '', 'o aviso fica acima das ilhas: o cartão não ocupa esse lugar');
    assert.equal(rule('.ut-root.ut-drawer-open .ut-text'), '', 'sem a folga de uma tela embaixo do texto');
    assert.doesNotMatch(css, /100vh - 230px/);
    assert.doesNotMatch(css, /\.ut-drawer \.ut-col/);
    assert.doesNotMatch(css, /var\(--surface\)/);
    assert.doesNotMatch(css, /right:340px/);
  });

  test('< 420 px: o botão do som sai da ilha; o cartão aperta o padding e os temas', () => {
    const narrow = block(419);
    assert.match(narrow, /\.ut-soundbtn\{display:none\}/);
    assert.match(narrow, /\.ut-drawer\{padding:16px\}/);
    assert.match(narrow, /\.ut-drawer \.ut-theme\{height:56px\}/);
  });

  test('prefers-reduced-motion: as ilhas não têm transição de posição (o deslize do cartão é do app, e ele também não roda)', () => {
    const reduced = /@media \(prefers-reduced-motion:reduce\)\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    assert.match(reduced, /\.ut-isl-wrap,\.ut-isl-wrap>\*,\.ut-tbtn,\.ut-ring-big\{transition:none\}/, 'o esmaecer do compacto mora nos filhos (vidro)');
    assert.doesNotMatch(rule('.ut-dock'), /transition/, 'o cartão não empurra mais as ilhas');
  });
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

describe('contraste das ilhas (pretas em qualquer tema)', () => {
  const v = ISLAND_VARS;
  test('texto, secundário e acento ≥ 4,5:1', () => {
    const pairs: [string, string, string][] = [
      ['texto/ilha', v['--isl-text'], v['--isl-bg']],
      ['secundário/ilha', v['--isl-muted'], v['--isl-bg']],
      ['acento/ilha (palavra do salto)', v['--isl-accent'], v['--isl-bg']],
      ['texto sobre o acento (play, velocidade escolhida)', v['--isl-on-accent'], v['--isl-accent']],
      ['texto/botão da ilha', v['--isl-text'], v['--isl-raised']],
      ['secundário/botão da ilha', v['--isl-muted'], v['--isl-raised']],
      ['"Aa" aceso', v['--isl-ink'], v['--isl-pale']],
    ];
    for (const [name, fg, bg] of pairs) {
      const c = contrast(channels(fg), channels(bg));
      assert.ok(c >= 4.5, `${name}: ${c.toFixed(2)}:1`);
    }
  });

  test('aba selecionada do segmentado: #0A0A0C sobre #E4E4E7, ≥ 4,5:1 (o cartão é preto em qualquer tema)', () => {
    const rule = /\.ut-tab\[aria-selected="true"\]:hover\{([^}]*)\}/.exec(READER_CSS)?.[1] ?? '';
    assert.match(rule, /background:var\(--isl-pale\)/);
    assert.match(rule, /color:var\(--isl-ink\)/);
    assert.match(/\.ut-drawer \.ut-tab\{([^}]*)\}/.exec(READER_CSS)?.[1] ?? '', /color:var\(--isl-text\)/);
    assert.ok(contrast(channels(v['--isl-ink']), channels(v['--isl-pale'])) >= 4.5);
    assert.ok(contrast(channels(v['--isl-text']), channels(v['--isl-raised'])) >= 4.5, 'a não selecionada, sobre o segmentado');
  });

  test('"indisponível" num som ligado: cor do texto (currentColor) sobre o #2E3B5E do escolhido, não o secundário', () => {
    const on = [...READER_CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => m[1].includes('.ut-sound-state') && m[1].includes('[aria-pressed="true"]'));
    assert.ok(on.length > 0, 'há regra para o estado com o som ligado');
    for (const m of on) {
      assert.match(m[2], /color:currentColor/);
      assert.doesNotMatch(m[2], /--isl-muted/);
    }
    const selected = /\.ut-drawer \.ut-font\[aria-pressed="true"\],[^{]*\{([^}]*)\}/.exec(READER_CSS)?.[1] ?? '';
    assert.match(selected, /background:var\(--isl-on\)/);
    assert.match(selected, /color:var\(--isl-on-text\)/, 'o currentColor do som ligado é o branco do escolhido');
    assert.ok(contrast(channels(v['--isl-on-text']), channels(v['--isl-on'])) >= 4.5);
    assert.ok(contrast(channels(v['--isl-muted']), channels(v['--isl-on'])) < 4.5, 'o secundário ali não passaria');
  });

  test('indicador de carregando: aria-busy com ponto, parado com prefers-reduced-motion', () => {
    assert.match(READER_CSS, /\.ut-sound-toggle\[aria-busy="true"\]::after/);
    assert.doesNotMatch(READER_CSS, /ut-pop-sound/, 'o painel de som da ilha saiu');
    const reduced = /@media \(prefers-reduced-motion:reduce\)\{([\s\S]*?)\n\}/.exec(READER_CSS)?.[1] ?? '';
    assert.match(reduced, /aria-busy="true"\]::after\{animation:none\}/);
  });

  test('os tokens das ilhas estão no CSS e não dependem do tema', () => {
    for (const [k, val] of Object.entries(v)) assert.ok(READER_CSS.includes(`${k}:${val};`), k);
    const dock = /\.ut-dock\{([^}]*)\}/.exec(READER_CSS)?.[1] ?? '';
    assert.ok(!/var\(--(bg|text|accent)\)/.test(dock), 'a ilha não lê as variáveis do tema');
  });

  test('cartão de ajustes: botões de fonte com o texto centralizado', () => {
    const rule = /\.ut-drawer \.ut-font\{([^}]*)\}/.exec(READER_CSS)?.[1] ?? '';
    assert.match(rule, /text-align:center/);
  });
});

// ---------------------------------------------------------------- painel de vidro (10/12/2026)

describe('painel de vidro (CSS)', () => {
  const css = READER_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const rule = (sel: string): string => rules.find((r) => r.sel === sel)?.body ?? '';
  const vars = (body: string, v: Record<string, string>) => {
    for (const [k, val] of Object.entries(v)) assert.ok(body.includes(`${k}:${val};`), `${k}:${val}`);
  };

  test('os tokens do vidro: os da prancha, com brightness(.42) e o secundário #DCDCE2; iguais em todos os temas', () => {
    assert.deepEqual(GLASS_VARS, {
      '--isl-bg': 'rgba(18,18,22,.38)',
      '--isl-filter': 'blur(28px) saturate(170%) brightness(.42)',
      '--isl-raised': 'rgba(255,255,255,.12)',
      '--isl-line': 'rgba(255,255,255,.22)',
      '--isl-text': '#FFFFFF',
      '--isl-muted': '#DCDCE2',
      '--isl-on': 'rgba(46,59,94,.72)',
      '--isl-accent-text': '#B4C6EE',
      '--isl-accent-ui': '#B4C6EE',
      '--isl-shadow': '0 12px 32px rgba(0,0,0,.22),0 0 0 1px rgba(255,255,255,.20),inset 0 1px 0 rgba(255,255,255,.16)',
      '--isl-card-shadow': '0 12px 32px rgba(0,0,0,.22),0 0 0 1px rgba(255,255,255,.20),inset 0 1px 0 rgba(255,255,255,.16)',
      '--isl-under': '#46464A',
      '--isl-under-raised': '#5C5C60',
    });
    assert.doesNotMatch(css, /\.ut-dark/, 'o noite não tem vidro próprio');
    assert.equal(ISLAND_VARS['--isl-filter'], 'none', 'o sólido não filtra nada');
  });

  test('não mudam no vidro: o acento, o texto sobre ele, a aba selecionada e o "Aa" aceso (--isl-pale, --isl-ink)', () => {
    for (const k of ['--isl-accent', '--isl-on-accent', '--isl-on-text', '--isl-pale', '--isl-ink', '--isl-menu']) {
      assert.equal(k in GLASS_VARS, false, k);
    }
    assert.equal(ISLAND_VARS['--isl-accent'], '#8FA8E0');
  });

  test('a classe na raiz troca os tokens; prefers-reduced-transparency e cores forçadas voltam ao sólido', () => {
    vars(rule('.ut-root.ut-glass'), GLASS_VARS);
    const fallback = /@media \(prefers-reduced-transparency:reduce\),\(forced-colors:active\)\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    const back = /\.ut-root\.ut-glass\{([^}]*)\}/.exec(fallback)?.[1] ?? '';
    vars(back, ISLAND_VARS);
  });

  test('cores forçadas: a pílula escolhida (tema, painel, fonte, som, velocidade) ganha borda de 2px em Highlight', () => {
    const block = /@media \(forced-colors:active\)\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    const r = /([^{}]+)\{([^{}]*)\}/.exec(block);
    assert.ok(r, 'regra dentro do @media (forced-colors:active)');
    assert.match(r[2], /border:2px solid Highlight/);
    const sels = r[1].split(',').map((x) => x.trim());
    for (const sel of ['.ut-drawer .ut-theme', '.ut-drawer .ut-surface', '.ut-drawer .ut-font', '.ut-drawer .ut-sound-toggle', '.ut-rate']) {
      assert.ok(sels.includes(`${sel}[aria-pressed="true"]`), sel);
    }
  });

  test('anel da bolinha dos ranges: --ut-under sempre sólido (translúcido, sumia no vidro)', () => {
    assert.match(rule('.ut-drawer'), /--ut-under:var\(--isl-under\)/);
    assert.match(rule('.ut-drawer .ut-card'), /--ut-under:var\(--isl-under-raised\)/);
    for (const v of [ISLAND_VARS, GLASS_VARS]) {
      for (const k of ['--isl-under', '--isl-under-raised'] as const) assert.match(v[k], /^#[0-9A-F]{6}$/, k);
    }
    assert.equal(ISLAND_VARS['--isl-under'], ISLAND_VARS['--isl-bg'], 'no sólido, o preto do cartão');
    assert.equal(ISLAND_VARS['--isl-under-raised'], ISLAND_VARS['--isl-raised'], 'e o #1E1F24 dos cartões de dentro');
  });

  test('as superfícies levam o filtro do painel; o --isl-bg nunca é cor de frente', () => {
    assert.match(rule('.ut-island,.ut-pop,.ut-jump,.ut-drawer'), /backdrop-filter:var\(--isl-filter\)/);
    for (const sel of ['.ut-island', '.ut-jump', '.ut-pop', '.ut-drawer']) assert.match(rule(sel), /background:var\(--isl-bg\)/, sel);
    assert.doesNotMatch(css, /[;{]color:var\(--isl-bg\)/, 'texto em --isl-bg sumiria no vidro');
    assert.match(rule('.ut-mark'), /background:var\(--isl-ink\)/, 'as marcas de parágrafo ficam sólidas');
    assert.match(rule('.ut-drawer .ut-knob'), /background:var\(--isl-ink\)/, 'a bolinha do interruptor também');
    assert.match(rule('.ut-drawer .ut-select option'), /background:var\(--isl-menu\)/, 'a lista nativa do select, sólida');
  });

  test('hover da ilha da esquerda em camada sobre o fundo; no salto, só a confirmação pinta (só no vidro)', () => {
    assert.match(rule('.ut-isl-progress:hover,.ut-isl-progress[aria-expanded="true"]'),
      /background:linear-gradient\(var\(--isl-raised\),var\(--isl-raised\)\) var\(--isl-bg\)/);
    assert.equal(rule('.ut-isl-wrap-left.ut-jumping .ut-isl-progress'), '', 'o sólido fica como era');
    const jumping = rule('.ut-root.ut-glass .ut-isl-wrap-left.ut-jumping .ut-isl-progress');
    for (const part of ['background:transparent', 'box-shadow:none', 'backdrop-filter:none']) assert.ok(jumping.includes(part), part);
  });

  test('compacto: a opacidade vai nos filhos da .ut-isl-wrap (opacidade no ancestral corta o vidro no esmaecer)', () => {
    const wraps = rule('.ut-root.ut-compact .ut-isl-wrap-left,.ut-root.ut-compact .ut-isl-wrap-right,.ut-root.ut-compact .ut-isl-wrap-music');
    assert.match(wraps, /transform:scale\(\.92\)/);
    assert.doesNotMatch(wraps, /opacity/);
    assert.match(rule('.ut-root.ut-compact .ut-isl-wrap-left>*,.ut-root.ut-compact .ut-isl-wrap-right>*,.ut-root.ut-compact .ut-isl-wrap-music>*'), /opacity:0/);
    assert.doesNotMatch(rule('.ut-isl-wrap'), /opacity/);
    assert.match(rule('.ut-isl-wrap>*'), /transition:opacity \.2s ease/);
  });

  test('seletor: 2 pílulas de 40 px (raio 20, 14 px) como as de fonte; amostras de 14 px', () => {
    assert.match(rule('.ut-drawer .ut-surfaces'), /grid-template-columns:repeat\(2,minmax\(0,1fr\)\);gap:6px/);
    const pill = rule('.ut-drawer .ut-surface');
    for (const part of ['height:40px', 'border-radius:20px', 'background:var(--isl-raised)', 'font-size:14px']) assert.ok(pill.includes(part), part);
    assert.match(rule('.ut-drawer .ut-sample'), /width:14px;height:14px/);
    assert.match(rule('.ut-drawer .ut-sample-solid'), /background:#0A0A0C;box-shadow:inset 0 0 0 1px rgba\(255,255,255,\.35\)/);
    assert.match(rule('.ut-drawer .ut-sample-glass'), /rgba\(255,255,255,\.28\);box-shadow:inset 0 0 0 1px rgba\(255,255,255,\.55\)/);
  });
});

// ---------------------------------------------------------------- F9: tema como amostra, ranges da ilha, volumes

describe('tema: o tile é a amostra (F9)', () => {
  const css = READER_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (sel: string): string => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|\\})\\s*${esc}\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  };

  test('sem amostra redonda: o botão tem o fundo e o texto do tema, "Aa" e o nome dentro', async () => {
    await flushPending();
    saved.delete('settings');
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const h = await mountReader(host, article(['One two three.']));
    const tiles = [...host.querySelectorAll('.ut-theme')] as HTMLElement[];
    assert.equal(tiles.length, 4);
    assert.equal(host.querySelector('.ut-swatch'), null, 'a amostra redonda saiu');
    for (const [i, id] of THEME_IDS.entries()) {
      const t = tiles[i];
      assert.equal(t.style.getPropertyValue('background'), THEMES[id].vars['--bg']);
      assert.equal(t.style.getPropertyValue('color'), THEMES[id].vars['--text']);
      assert.equal(t.querySelector('.ut-theme-aa')?.textContent, 'Aa');
      assert.equal(t.querySelector('.ut-theme-aa')?.getAttribute('aria-hidden'), 'true');
      assert.equal(t.querySelector('.ut-theme-name')?.textContent, THEMES[id].name);
      assert.equal(t.getAttribute('aria-label'), `Tema ${THEMES[id].name}`);
    }
    const pressed = () => tiles.filter((t) => t.getAttribute('aria-pressed') === 'true').map((t) => t.dataset.id);
    assert.deepEqual(pressed(), ['sepia']);
    click(tiles[0]);
    assert.deepEqual(pressed(), ['papel']);
    h.destroy();
    host.remove();
    await flushPending();
    saved.delete('settings');
  });

  test('CSS (P1): quadrado de 64 px, raio 16, contorno fino --isl-line, anel de 2 px do acento por fora no escolhido', () => {
    assert.doesNotMatch(css, /\.ut-swatch/);
    const tile = rule('.ut-drawer .ut-theme');
    assert.match(tile, /height:64px/);
    assert.match(tile, /border-radius:16px/);
    assert.match(tile, /border:1px solid var\(--isl-line\)/, 'a amostra Noite não some no preto do cartão');
    assert.doesNotMatch(tile, /background/, 'o fundo é o do tema, inline');
    const on = rule('.ut-drawer .ut-theme[aria-pressed="true"],.ut-drawer .ut-theme[aria-pressed="true"]:hover');
    assert.match(on, /box-shadow:0 0 0 2px var\(--isl-accent\)/, 'anel por fora (sem inset)');
    assert.doesNotMatch(on, /background|color:/, 'escolher não troca as cores da amostra (o #2E3B5E da prancha não pinta o tema)');
    assert.match(rule('.ut-drawer .ut-themes'), /grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
    assert.match(rule('.ut-drawer .ut-theme-aa'), /font-family:'Undertone Literata'/);
    assert.match(READER_CSS, /@media \(max-width:419px\)\{[\s\S]*?\.ut-drawer \.ut-theme\{height:56px\}/);
    // o --isl-on (escolhido da fonte e do som) não pinta o tema
    const shared = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[2].includes('background:var(--isl-on)'));
    assert.ok(shared.length > 0);
    for (const m of shared) assert.doesNotMatch(m[1], /\.ut-theme/, m[1]);
  });

  test('sem amostra redonda (o Cleber pediu; a prancha P1 desenha um círculo): nada de raio 50% nem círculo dentro do tile', async () => {
    for (const r of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!r[1].includes('.ut-theme')) continue;
      assert.doesNotMatch(r[2], /border-radius:(50%|999px)/, r[1]);
      assert.doesNotMatch(r[1], /::(before|after)/, `${r[1]}: nenhum pseudo-elemento desenhando a amostra`);
    }
    await flushPending();
    saved.delete('settings');
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const h = await mountReader(host, article(['One two three.']));
    for (const t of host.querySelectorAll('.ut-theme')) {
      assert.deepEqual([...t.children].map((c) => c.className), ['ut-theme-aa', 'ut-theme-name'], 'só o "Aa" e o nome dentro');
    }
    h.destroy();
    host.remove();
    await flushPending();
    saved.delete('settings');
  });

  test('contraste: "Aa" e o nome (texto do tema sobre o fundo do tema) ≥ 4,5:1 nos 4 temas', () => {
    for (const id of THEME_IDS) {
      const v = THEMES[id].vars;
      const c = contrast(channels(v['--text']), channels(v['--bg']));
      assert.ok(c >= 4.5, `${id}: ${c.toFixed(2)}:1`);
    }
  });

  test('contorno: onde o fundo da amostra quase some no preto do cartão (Noite), o --isl-line separa mais que ele', () => {
    const card = channels(ISLAND_VARS['--isl-bg']);
    const line = contrast(channels(ISLAND_VARS['--isl-line']), card);
    for (const id of THEME_IDS) {
      const bg = contrast(channels(THEMES[id].vars['--bg']), card);
      assert.ok(bg >= 3 || line > bg, `${id}: amostra ${bg.toFixed(2)}:1, contorno ${line.toFixed(2)}:1`);
    }
    assert.ok(contrast(channels(THEMES.noite.vars['--bg']), card) < 3, 'a medida morde: a Noite precisa do contorno');
  });
});

describe('ranges no estilo da ilha (F9)', () => {
  const css = READER_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (sel: string): string => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|\\})\\s*${esc}\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  };
  const R = '.ut-drawer input[type=range]';

  test('appearance none, caixa de 24 px (área de toque), sem accent-color', () => {
    const box = rule(R);
    assert.match(box, /-webkit-appearance:none/);
    assert.match(box, /(?:^|;)appearance:none/);
    assert.match(box, /height:24px/);
    assert.match(box, /--fill:0/, 'tem valor de partida');
    assert.doesNotMatch(css, /accent-color/, 'o desenho é nosso, não o do navegador');
  });

  test('trilho de 6 px, raio 3, --isl-line, preenchido até o centro da bolinha pelo --fill em --isl-accent', () => {
    const track = rule(`${R}::-webkit-slider-runnable-track`);
    assert.match(track, /height:6px/);
    assert.match(track, /border-radius:3px/);
    assert.match(track, /linear-gradient\(to right,var\(--isl-accent-ui\) 0 calc\(9px \+ \(100% - 18px\) \* var\(--fill\)\),var\(--isl-line\) 0\)/);
  });

  test('bolinha de 18 px --isl-accent com anel da cor de baixo (--ut-under), centrada no trilho; anel --isl-text no :focus-visible', () => {
    const thumb = rule(`${R}::-webkit-slider-thumb`);
    assert.match(thumb, /-webkit-appearance:none/);
    assert.match(thumb, /width:18px/);
    assert.match(thumb, /height:18px/);
    assert.match(thumb, /margin-top:-6px/, '(6 − 18) / 2');
    assert.match(thumb, /border-radius:50%/);
    assert.match(thumb, /background:var\(--isl-accent-ui\)/);
    assert.equal(ISLAND_VARS['--isl-accent-ui'], ISLAND_VARS['--isl-accent'], 'no sólido, o próprio acento');
    assert.match(thumb, /box-shadow:0 0 0 2px var\(--ut-under\)/);
    // a cor de baixo: o preto do cartão, ou o #1E1F24 dos cartões de dentro
    assert.match(rule('.ut-drawer'), /--ut-under:var\(--isl-under\)/);
    assert.match(rule('.ut-drawer .ut-card'), /--ut-under:var\(--isl-under-raised\)/);
    const focus = rule(`${R}:focus-visible::-webkit-slider-thumb`);
    assert.match(focus, /0 0 0 4px var\(--isl-text\)/);
    assert.match(rule(`${R}:focus-visible`), /outline:none/, 'o anel vai na bolinha, não na caixa');
  });

  test('rótulo centralizado em cima (P1): "Tamanho do texto · 22 px", o "·" do CSS', () => {
    assert.match(rule('.ut-drawer .ut-range-head'), /display:flex/);
    assert.match(rule('.ut-drawer .ut-range-head'), /justify-content:center/);
    assert.match(rule('.ut-drawer .ut-range'), /flex-direction:column/);
    assert.match(rule('.ut-drawer .ut-range'), /font-size:12px/);
    assert.doesNotMatch(rule('.ut-drawer .ut-range-label'), /flex:1/, 'o rótulo não empurra o valor para a direita');
    assert.match(rule('.ut-drawer .ut-range-value::before'), /content:'·'/);
    assert.match(rule('.ut-drawer .ut-ranges'), /gap:12px/);
  });

  test('a bolinha e o preenchimento ≥ 3:1 contra o cartão, os cartões de dentro e o trilho (componente de interface)', () => {
    const v = ISLAND_VARS;
    for (const bg of [v['--isl-bg'], v['--isl-raised'], v['--isl-line']]) {
      assert.ok(contrast(channels(v['--isl-accent']), channels(bg)) >= 3, bg);
    }
  });
});

describe('volumes na aba Som (F9)', () => {
  async function mountWith(settings: Record<string, unknown> | null) {
    await flushPending();
    saved.delete('settings');
    if (settings) saved.set('settings', settings);
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const h = await mountReader(host, article(['One two three.']));
    const q = (sel: string) => host.querySelector(sel) as HTMLElement;
    return { host, q, done: async () => { h.destroy(); host.remove(); await flushPending(); saved.delete('settings'); } };
  }
  const input = (node: HTMLElement, v: number) => {
    const i = node.querySelector('input') as HTMLInputElement;
    i.value = String(v);
    i.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  };

  test('volume da voz: narrator.setVolume(v/100) na montagem e ao mexer; grava voiceVolume', async () => {
    const calls: number[] = [];
    const undo = spyOn(VoiceNarrator.prototype, 'setVolume', (orig, self, args) => (calls.push(args[0] as number), orig.apply(self, args)));
    try {
      const { q, done } = await mountWith({ voiceVolume: 40 });
      assert.deepEqual(calls, [0.4], 'a preferência salva chega ao narrador');
      assert.equal(q('.ut-voice-volume .ut-range-value').textContent, '40%');
      input(q('.ut-voice-volume'), 75);
      assert.deepEqual(calls, [0.4, 0.75]);
      await flushPending();
      assert.equal((saved.get('settings') as { voiceVolume: number }).voiceVolume, 75);
      await done();
    } finally {
      undo();
    }
  });

  test('som ambiente sem som escolhido: guarda o volume, não liga som nem cria o áudio', async () => {
    const log: string[] = [];
    const undos = [
      spyOn(Ambience.prototype, 'start', () => (log.push('start'), Promise.resolve())),
      spyOn(Ambience.prototype, 'setSound', (orig, self, args) => (log.push(`setSound(${String(args[0])})`), orig.apply(self, args))),
      spyOn(Ambience.prototype, 'setVolume', (orig, self, args) => (log.push(`setVolume(${String(args[0])})`), orig.apply(self, args))),
    ];
    try {
      const { q, done } = await mountWith(null);
      assert.deepEqual(log, ['setVolume(57)', 'setSound(null)'], 'montagem: o volume, depois o som (nenhum)');
      log.length = 0;
      const range = q('.ut-sound-volume');
      assert.equal((range.querySelector('input') as HTMLInputElement).disabled, false, 'habilitado mesmo sem som');
      input(range, 30);
      assert.deepEqual(log, ['setVolume(30)'], 'nem setSound nem start');
      assert.equal(q('.ut-soundbtn-text').textContent, 'Sem som');
      click(q('.ut-sound-toggle[data-id=vento]'));
      assert.deepEqual(log, ['setVolume(30)', 'setSound(vento)', 'start'], 'o som escolhido liga com o volume já guardado');
      log.length = 0;
      input(range, 35);
      assert.deepEqual(log, ['setVolume(35)'], 'o áudio já subiu: só o volume');
      await flushPending();
      const s = saved.get('settings') as Record<string, unknown>;
      assert.equal(s.soundVolume, 35);
      assert.equal(s.sound, 'vento');
      await done();
    } finally {
      for (const u of undos) u();
    }
  });

  test('preferência antiga com várias camadas abre com um som só e o volume convertido', async () => {
    const { q, host, done } = await mountWith({ ambientVolume: 60, layers: { chuva: { on: true, volume: 55 }, ondas: { on: true, volume: 80 } } });
    const pressed = [...host.querySelectorAll('.ut-sound-toggle[aria-pressed="true"]')].map((b) => (b as HTMLElement).dataset.id);
    assert.deepEqual(pressed, ['chuva']);
    assert.equal(q('.ut-sound-volume .ut-range-value').textContent, '57%');
    assert.equal(q('.ut-voice-volume .ut-range-value').textContent, '100%');
    await done();
  });
});

describe('correções do F9 (revisão e QA)', () => {
  const css = READER_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (sel: string): string => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|\\})\\s*${esc}\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  };
  async function mountWith(settings: Record<string, unknown> | null) {
    await flushPending();
    saved.delete('settings');
    if (settings) saved.set('settings', settings);
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const h = await mountReader(host, article(['One two three.']));
    const q = (sel: string) => host.querySelector(sel) as HTMLElement;
    return { host, q, done: async () => { h.destroy(); host.remove(); await flushPending(); saved.delete('settings'); } };
  }
  const input = (node: HTMLElement, v: number) => {
    const i = node.querySelector('input') as HTMLInputElement;
    i.value = String(v);
    i.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  };

  test('tile de tema: foco (contorno --isl-text, afastado 4 px) distinto do escolhido (anel do acento colado); hover --isl-muted', () => {
    const focus = rule('.ut-drawer .ut-theme:focus-visible');
    assert.match(focus, /outline-color:var\(--isl-text\)/);
    assert.match(focus, /outline-offset:4px/);
    assert.doesNotMatch(focus, /accent/, 'o accent é do escolhido');
    assert.match(rule('.ut-drawer .ut-theme[aria-pressed="true"],.ut-drawer .ut-theme[aria-pressed="true"]:hover'), /box-shadow:0 0 0 2px var\(--isl-accent\)/);
    assert.match(rule('.ut-drawer .ut-theme[aria-pressed="true"] .ut-theme-name'), /font-weight:600/);
    assert.match(rule('.ut-drawer .ut-theme:hover'), /box-shadow:0 0 0 2px var\(--isl-muted\)/);
    // o anel de foco (offset 4, 2 px) começa depois do anel do escolhido (0 a 2 px): não viram uma faixa só
    const ring = Number(/0 0 0 (\d+)px/.exec(rule('.ut-drawer .ut-theme[aria-pressed="true"],.ut-drawer .ut-theme[aria-pressed="true"]:hover'))![1]);
    assert.ok(4 > ring);
  });

  test('entrelinha com pelo menos uma casa: "2,0", "1,75", "1,7" (valor e aria-valuetext)', async () => {
    const { host, done } = await mountWith(null);
    const lh = [...host.querySelectorAll('#ut-panel-look .ut-range')].find((l) => l.querySelector('.ut-range-label')?.textContent === 'Entrelinha') as HTMLElement;
    const shown = () => [lh.querySelector('.ut-range-value')?.textContent, lh.querySelector('input')?.getAttribute('aria-valuetext')];
    assert.deepEqual(shown(), ['1,7', '1,7']);
    input(lh, 2);
    assert.deepEqual(shown(), ['2,0', '2,0']);
    input(lh, 1.75);
    assert.deepEqual(shown(), ['1,75', '1,75']);
    input(lh, 1.4000000000000001);
    assert.deepEqual(shown(), ['1,4', '1,4']);
    await done();
  });

  test('desligar o som escolhido não cria o AudioContext', async () => {
    const log: string[] = [];
    const undo = spyOn(Ambience.prototype, 'start', () => (log.push('start'), Promise.resolve()));
    try {
      const { q, done } = await mountWith({ sound: 'chuva' });
      click(q('.ut-sound-toggle[data-id=chuva]'));
      assert.equal(q('.ut-sound-toggle[data-id=chuva]').getAttribute('aria-pressed'), 'false');
      assert.deepEqual(log, [], 'sem start');
      click(q('.ut-sound-toggle[data-id=vento]'));
      assert.deepEqual(log, ['start'], 'ligar outro, sim');
      await done();
    } finally {
      undo();
    }
  });

  test('erro de um som que já foi trocado: "indisponível" no bloco, mas sem aviso', async () => {
    const g = globalThis as unknown as { chrome?: unknown; fetch: unknown };
    const oldChrome = g.chrome;
    const oldFetch = g.fetch;
    const pending = new Map<string, (r: Response) => void>();
    g.chrome = { runtime: { getURL: (p: string) => `chrome-extension://teste/${p}` } };
    g.fetch = (url: string) => new Promise<Response>((r) => pending.set(url.replace(/^.*\//, ''), r));
    try {
      const { q, done } = await mountWith(null);
      click(q('.ut-sound-toggle[data-id=riacho]'));
      await new Promise((r) => setTimeout(r, 30)); // o aquecimento começou a buscar o riacho
      assert.ok(pending.has('riacho.opus'));
      click(q('.ut-sound-toggle[data-id=vento]')); // troca antes de a falha chegar
      await new Promise((r) => setTimeout(r, 30));
      pending.get('riacho.opus')!(new Response(null, { status: 404 }));
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(q('.ut-sound-toggle[data-id=riacho] .ut-sound-state').textContent, 'indisponível');
      assert.doesNotMatch(q('.ut-notice').textContent ?? '', /som/, 'sem aviso de um som que não é o escolhido');
      pending.get('vento.opus')!(new Response(null, { status: 404 }));
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(q('.ut-notice').textContent, 'Não consegui carregar o som Vento.', 'o do escolhido avisa');
      await done();
    } finally {
      g.chrome = oldChrome;
      g.fetch = oldFetch;
    }
  });

  test('voz em 0% não abaixa o fundo; mexer no volume da voz tocando reaplica o ducking', async () => {
    const ducks: boolean[] = [];
    const undos = [
      fakePlayPause(),
      spyOn(Ambience.prototype, 'duck', (_o, _s, args) => void ducks.push(args[0] as boolean)),
      spyOn(Ambience.prototype, 'start', () => Promise.resolve()),
    ];
    try {
      const { q, done } = await mountWith({ voiceVolume: 0 });
      click(q('.ut-play'));
      assert.deepEqual(ducks, [false], 'tocando com a voz muda: fundo cheio');
      input(q('.ut-voice-volume'), 60);
      assert.deepEqual(ducks, [false, true], 'a voz voltou: abaixa');
      input(q('.ut-voice-volume'), 0);
      assert.deepEqual(ducks, [false, true, false]);
      click(q('.ut-play')); // pausa
      input(q('.ut-voice-volume'), 80);
      assert.deepEqual(ducks.slice(-2), [false, false], 'pausado nunca abaixa');
      await done();
    } finally {
      for (const u of undos) u();
    }
  });
});

// ---------------------------------------------------------------- voz neural na aba Som (N4)

describe('voz na aba Som: funções puras (N4)', () => {
  test('value do select: a voz neural, ou browser:<uri>; e o caminho de volta', () => {
    assert.equal(voiceValue('kitten-bella', 'uri-a'), 'kitten-bella', 'a reserva não entra no value da neural');
    assert.equal(voiceValue('browser', 'uri-a'), 'browser:uri-a');
    assert.equal(voiceValue('browser', null), 'browser:');
    assert.deepEqual(parseVoiceValue('piper-kristin'), { choice: 'piper-kristin', browserVoiceURI: null });
    assert.deepEqual(parseVoiceValue('browser:uri:com:dois-pontos'), { choice: 'browser', browserVoiceURI: 'uri:com:dois-pontos' });
    assert.deepEqual(parseVoiceValue('browser:'), { choice: 'browser', browserVoiceURI: null });
    assert.equal(parseVoiceValue('outra'), null);
  });

  test('dica: carregando, pronta, reserva por falha (com "Tentar de novo"), sem suporte, escolhida', () => {
    assert.deepEqual(voiceHint({ state: 'loading', voice: 'kitten-bella' }, 'kitten-bella'), { text: VOICE_LOADING_HINT, retry: false });
    assert.deepEqual(voiceHint({ state: 'ready', voice: 'kitten-bella' }, 'kitten-bella'), { text: '', retry: false });
    for (const reason of ['load-error', 'synth-error', 'slow'] as const) {
      assert.deepEqual(voiceHint({ state: 'browser', reason }, 'piper-kristin'),
        { text: fallbackNotice(reason, 'piper-kristin'), retry: true }, reason);
    }
    assert.deepEqual(voiceHint({ state: 'browser', reason: 'unsupported' }, 'kitten-bella'), { text: VOICE_UNSUPPORTED_HINT, retry: false });
    assert.deepEqual(voiceHint({ state: 'browser', reason: 'chosen' }, 'browser'), { text: '', retry: false });
    assert.deepEqual(voiceHint({ state: 'browser', reason: 'chosen' }, 'browser', true), { text: NO_VOICE_NOTICE, retry: false },
      'sem voz no idioma, a do navegador é a padrão (L11)');
    assert.deepEqual(voiceHint({ state: 'ready', voice: 'kitten-bella' }, 'kitten-bella', true), { text: '', retry: false },
      'com a neural falando, faltar voz do navegador não importa');
  });

  test('nota do som por motor: neural fica por cima; a do navegador, a de antes', () => {
    assert.equal(soundNote({ state: 'loading', voice: 'kitten-bella' }), SOUND_NOTE_NEURAL);
    assert.equal(soundNote({ state: 'ready', voice: 'piper-kristin' }), SOUND_NOTE_NEURAL);
    assert.equal(soundNote({ state: 'browser', reason: 'slow' }), SOUND_NOTE);
    assert.equal(soundNote({ state: 'browser', reason: 'chosen' }), SOUND_NOTE);
  });
});

/** Narrador falso: registra as chamadas num log compartilhado e deixa o teste emitir os eventos. */
class FakeVoice implements ReaderNarrator {
  current = 0;
  playing = false;
  statusValue: VoiceStatus;
  readonly events: NarratorEvents;
  readonly selection: VoiceSelection;
  readonly out: AudioOutApi;
  readonly log: string[];
  /** Como a fachada: o construtor não emite nada (a tela lê o `status`). */
  constructor(log: string[], events: NarratorEvents, selection: VoiceSelection, out: AudioOutApi, status: VoiceStatus) {
    this.log = log;
    this.events = events;
    this.selection = selection;
    this.out = out;
    this.statusValue = status;
  }
  get status(): VoiceStatus { return this.statusValue; }
  play() { this.log.push('play'); this.playing = true; this.events.onPlayState(true); }
  pause() { this.log.push('pause'); this.playing = false; this.events.onPlayState(false); }
  toggle() {
    this.log.push('toggle');
    this.playing = !this.playing;
    this.events.onPlayState(this.playing);
  }
  jumpTo(i: number, play?: boolean) { this.log.push(`jumpTo(${i}${play ? ',play' : ''})`); this.current = i; }
  backWord() { this.log.push('backWord'); }
  forwardWord() { this.log.push('forwardWord'); }
  backSentence() { this.log.push('backSentence'); }
  forwardSentence() { this.log.push('forwardSentence'); }
  setRate(r: number) { this.log.push(`setRate(${r})`); }
  setVolume(v: number) { this.log.push(`setVolume(${v})`); }
  setVoice(sel: VoiceSelection) { this.log.push(`setVoice(${sel.choice},${sel.browserVoice?.voiceURI ?? 'null'})`); }
  retry() { this.log.push('retry'); }
  preload() { this.log.push('preload'); }
  destroy() { this.log.push('narrator.destroy'); }
  /** O que a fachada faria: muda o status e avisa a tela. */
  emitStatus(s: VoiceStatus) { this.statusValue = s; this.events.onVoiceStatus?.(s); }
}

describe('voz neural na aba Som (N4)', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  type FakeSpeechVoice = Pick<SpeechSynthesisVoice, 'voiceURI' | 'name' | 'lang' | 'localService' | 'default'>;
  const VOICES: FakeSpeechVoice[] = [
    { voiceURI: 'uri-a', name: 'Alice', lang: 'en-US', localService: true, default: false },
    { voiceURI: 'uri-b', name: 'Bob', lang: 'en-GB', localService: false, default: false },
    { voiceURI: 'uri-pt', name: 'Paula', lang: 'pt-BR', localService: true, default: false },
  ];
  const g = globalThis as { speechSynthesis?: unknown };

  async function mount(opts: { status?: VoiceStatus; settings?: Record<string, unknown>; voices?: FakeSpeechVoice[] | null; pos?: number } = {}) {
    await flushPending();
    saved.delete('settings');
    saved.delete('positions');
    if (opts.settings) saved.set('settings', opts.settings);
    if (opts.pos !== undefined) saved.set('positions', { 'https://ex.com/artigo': { i: opts.pos, t: 1 } });
    const voices = opts.voices === undefined ? VOICES : opts.voices;
    const oldSynth = g.speechSynthesis;
    if (voices) g.speechSynthesis = { getVoices: () => voices, addEventListener() {}, removeEventListener() {} };
    const log: string[] = [];
    const out: AudioOutApi = {
      ensure() {
        log.push('out.ensure');
        throw new Error('sem Web Audio no Node'); // o Ambience pega a rejeição; a tela pega a exceção
      },
      context: null,
      ambientIn: null,
      voiceIn: null,
      destroy() { log.push('out.destroy'); },
    };
    const made: FakeVoice[] = [];
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const status = opts.status ?? { state: 'loading', voice: 'kitten-bella' };
    const handle = await mountReader(host, article(['One two three four.', 'Five six seven.']), {
      audioOut: out,
      createNarrator: (_m, events, selection, o) => {
        const f = new FakeVoice(log, events, selection, o, status);
        made.push(f);
        return f;
      },
    });
    const q = (sel: string) => host.querySelector(sel) as HTMLElement;
    return {
      host, q, log, out, handle, voice: made[0], made,
      async done() {
        handle.destroy();
        host.remove();
        g.speechSynthesis = oldSynth;
        await flushPending();
        saved.delete('settings');
        saved.delete('positions');
      },
    };
  }

  /**
   * Escolhe uma opção do select e dispara change. No linkedom o selected de outro grupo não sai sozinho, e
   * desmarcar uma opção desmarca a marcada do mesmo grupo: primeiro limpa tudo, depois marca.
   */
  function choose(select: HTMLElement, value: string) {
    const all = [...select.querySelectorAll('option')] as HTMLOptionElement[];
    for (const o of all) if (o.selected) o.selected = false;
    const target = all.find((o) => o.value === value);
    assert.ok(target, value);
    target.selected = true;
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  }
  const selected = (select: HTMLElement) => (select as HTMLSelectElement).value;
  const settingsSaved = async () => {
    await flushPending();
    return saved.get('settings') as Record<string, unknown>;
  };

  test('montagem não emite: a tela lê o status depois do construtor ("Carregando a voz…") e a nota da neural', async () => {
    const m = await mount();
    assert.equal(m.made.length, 1, 'um narrador');
    assert.deepEqual(m.voice.selection, { choice: 'kitten-bella', browserVoice: null }, 'Bella é o padrão; a reserva chega com as vozes');
    assert.equal(m.voice.out, m.out, 'a fachada recebe a saída de áudio do leitor');
    assert.equal(m.q('.ut-voice-hint').hidden, false);
    assert.equal(m.q('.ut-voice-hint-text').textContent, VOICE_LOADING_HINT);
    assert.equal(m.q('.ut-voice-retry').hidden, true);
    assert.equal(m.q('.ut-drawer .ut-note').textContent, SOUND_NOTE_NEURAL);
    m.voice.emitStatus({ state: 'ready', voice: 'kitten-bella' });
    assert.equal(m.q('.ut-voice-hint').hidden, true, 'pronta: a dica some');
    await m.done();
  });

  test('a posição salva vai por jumpTo logo depois do construtor, antes da velocidade e do volume', async () => {
    const m = await mount({ pos: 6, settings: { voiceVolume: 40 } });
    assert.deepEqual(m.log.slice(0, 3), ['jumpTo(6)', 'setRate(0.9)', 'setVolume(0.4)']);
    assert.equal(m.q('.ut-w.on').getAttribute('data-w'), '6');
    await m.done();
  });

  test('select VOZ: "Neste computador" (Bella, Kristin) e "Do navegador" (browser:<uri>, "(online)"); a reserva vai à fachada', async () => {
    const m = await mount();
    const select = m.q('#ut-voice');
    assert.equal((select as HTMLSelectElement).disabled, false, 'a Bella não espera as vozes do navegador');
    const groups = [...select.querySelectorAll('optgroup')];
    assert.deepEqual(groups.map((o) => o.getAttribute('label')), [LOCAL_VOICES_GROUP, BROWSER_VOICES_GROUP]);
    const opts = (grp: Element) => [...grp.querySelectorAll('option')].map((o) => [(o as HTMLOptionElement).value, o.textContent]);
    assert.deepEqual(opts(groups[0]), [['kitten-bella', 'Bella'], ['piper-kristin', 'Kristin']]);
    assert.equal(selected(select), 'kitten-bella');
    await tick();
    assert.deepEqual(opts(groups[1]), [['browser:uri-a', 'Alice'], ['browser:uri-b', 'Bob (online)']], 'só o idioma do artigo');
    assert.equal(selected(select), 'kitten-bella', 'as vozes chegarem não muda a escolha');
    assert.deepEqual(m.log.filter((l) => l.startsWith('setVoice')), ['setVoice(kitten-bella,uri-a)'],
      'mesma escolha: só a reserva (a primeira do idioma, sem gravar)');
    assert.equal((await settingsSaved())?.browserVoiceURI ?? null, null);
    await m.done();
  });

  test('change: voz do navegador grava voice "browser" + browserVoiceURI; Bella/Kristin gravam voice e mantêm a reserva', async () => {
    const m = await mount();
    await tick();
    const select = m.q('#ut-voice');
    m.log.length = 0;
    choose(select, 'browser:uri-b');
    assert.deepEqual(m.log, ['setVoice(browser,uri-b)']);
    let s = await settingsSaved();
    assert.equal(s.voice, 'browser');
    assert.equal(s.browserVoiceURI, 'uri-b');
    assert.equal(selected(select), 'browser:uri-b');

    m.log.length = 0;
    choose(select, 'piper-kristin');
    assert.deepEqual(m.log, ['setVoice(piper-kristin,uri-b)'], 'a do navegador escolhida antes vira a reserva');
    s = await settingsSaved();
    assert.equal(s.voice, 'piper-kristin');
    assert.equal(s.browserVoiceURI, 'uri-b', 'a reserva continua lembrada');
    assert.equal(selected(select), 'piper-kristin');

    m.log.length = 0;
    choose(select, 'kitten-bella');
    assert.deepEqual(m.log, ['setVoice(kitten-bella,uri-b)']);
    assert.equal((await settingsSaved()).voice, 'kitten-bella');
    await m.done();
  });

  test('reserva por falha: o motivo e "Tentar de novo", que chama retry; a nota volta à do navegador', async () => {
    const m = await mount({ status: { state: 'browser', reason: 'load-error' }, settings: { voice: 'piper-kristin' } });
    assert.equal(m.q('.ut-voice-hint-text').textContent, fallbackNotice('load-error', 'piper-kristin'));
    const retry = m.q('.ut-voice-retry');
    assert.equal(retry.tagName, 'BUTTON');
    assert.equal(retry.textContent, RETRY_LABEL);
    assert.equal(retry.hidden, false);
    assert.equal(m.q('.ut-drawer .ut-note').textContent, SOUND_NOTE, 'na reserva, a nota da voz do navegador');
    assert.equal(selected(m.q('#ut-voice')), 'piper-kristin', 'o select continua com a escolha da pessoa');
    click(retry);
    assert.deepEqual(m.log.filter((l) => l === 'retry'), ['retry']);
    m.voice.emitStatus({ state: 'loading', voice: 'piper-kristin' });
    assert.equal(m.q('.ut-voice-hint-text').textContent, VOICE_LOADING_HINT);
    assert.equal(retry.hidden, true);
    assert.equal(m.q('.ut-drawer .ut-note').textContent, SOUND_NOTE_NEURAL);
    m.voice.emitStatus({ state: 'browser', reason: 'slow' });
    assert.equal(m.q('.ut-voice-hint-text').textContent, fallbackNotice('slow', 'piper-kristin'));
    assert.equal(retry.hidden, false);
    await m.done();
  });

  test('"Tentar de novo" com o foco nele: quando ele some, o foco vai ao select', async () => {
    let focused: Element | null = null;
    const undo = spyOn(dom.HTMLElement.prototype as unknown as { focus(): void }, 'focus', (_o, self) => {
      focused = self as Element;
    });
    Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused });
    try {
      const m = await mount({ status: { state: 'browser', reason: 'synth-error' } });
      const retry = m.q('.ut-voice-retry');
      focused = retry;
      m.voice.retry = () => m.voice.emitStatus({ state: 'loading', voice: 'kitten-bella' }); // a fachada avisa dentro do retry
      click(retry);
      assert.equal(retry.hidden, true);
      assert.equal(focused, m.q('#ut-voice'));
      await m.done();
    } finally {
      undo();
      delete (dom.document as { activeElement?: unknown }).activeElement;
    }
  });

  test('sem suporte (sem isolamento, Worker ou WASM): aviso discreto, sem "Tentar de novo"', async () => {
    const m = await mount({ status: { state: 'browser', reason: 'unsupported' } });
    await tick();
    assert.equal(m.q('.ut-voice-hint-text').textContent, VOICE_UNSUPPORTED_HINT);
    assert.equal(m.q('.ut-voice-retry').hidden, true);
    assert.equal(m.q('.ut-notice').textContent, '', 'não é aviso na tela: só a dica');
    await m.done();
  });

  test('esperando o áudio: aria-busy no play (o anel é do CSS); sai com onWaiting(false)', async () => {
    const m = await mount();
    const play = m.q('.ut-play');
    assert.equal(play.hasAttribute('aria-busy'), false);
    m.voice.events.onWaiting?.(true);
    assert.equal(play.getAttribute('aria-busy'), 'true');
    m.voice.events.onWaiting?.(false);
    assert.equal(play.hasAttribute('aria-busy'), false);
    await m.done();
  });

  test('gesto: a voz primeiro, depois out.ensure() síncrono; o Ambience usa a MESMA saída (o segundo ensure é dele)', async () => {
    const m = await mount();
    m.log.length = 0;
    click(m.q('.ut-play'));
    assert.deepEqual(m.log, ['toggle', 'out.ensure', 'out.ensure'], 'tudo dentro do clique');
    m.log.length = 0;
    (m.q('.ut-w[data-w="2"]')).dispatchEvent(new dom.window.Event('dblclick', { bubbles: true, cancelable: true }));
    assert.deepEqual(m.log.slice(0, 2), ['jumpTo(2,play)', 'out.ensure'], 'duplo clique: o salto, depois a saída');
    m.log.length = 0;
    click(m.q('.ut-sound-toggle[data-id=chuva]'));
    assert.equal(m.log[0], 'out.ensure', 'ligar um som também retoma a saída');
    await m.done();
  });

  test('ducking continua: abaixa só com a voz tocando e o volume da voz acima de 0', async () => {
    const ducks: boolean[] = [];
    const undo = spyOn(Ambience.prototype, 'duck', (_o, _s, args) => void ducks.push(args[0] as boolean));
    try {
      const m = await mount();
      click(m.q('.ut-play'));
      click(m.q('.ut-play'));
      assert.deepEqual(ducks, [true, false]);
      await m.done();
    } finally {
      undo();
    }
  });

  test('destroy fecha a fachada (o Worker vai junto) e depois a saída de áudio', async () => {
    const m = await mount();
    m.log.length = 0;
    m.handle.destroy();
    assert.deepEqual(m.log.filter((l) => l.endsWith('destroy')), ['narrator.destroy', 'out.destroy']);
    await m.done();
  });

  test('migração da v0.1: voiceURI salvo abre com a Bella e a voz do navegador lembrada como reserva', async () => {
    const m = await mount({ settings: { voiceURI: 'uri-b' } });
    assert.equal(m.voice.selection.choice, 'kitten-bella');
    assert.equal(selected(m.q('#ut-voice')), 'kitten-bella');
    await tick();
    assert.deepEqual(m.log.filter((l) => l.startsWith('setVoice')), ['setVoice(kitten-bella,uri-b)'], 'a reserva é a voz de antes');
    choose(m.q('#ut-voice'), 'piper-kristin'); // grava: a chave velha sai, a reserva fica
    const s = await settingsSaved();
    assert.equal(s.browserVoiceURI, 'uri-b');
    assert.equal('voiceURI' in s, false);
    await m.done();
  });

  test('voz do navegador escolhida que sumiu: a primeira do idioma no select, sem gravar', async () => {
    const m = await mount({ status: { state: 'browser', reason: 'chosen' }, settings: { voice: 'browser', browserVoiceURI: 'uri-velha' } });
    await tick();
    assert.equal(selected(m.q('#ut-voice')), 'browser:uri-a');
    assert.deepEqual(m.log.filter((l) => l.startsWith('setVoice')), ['setVoice(browser,uri-a)']);
    assert.equal((await settingsSaved())?.browserVoiceURI ?? 'uri-velha', 'uri-velha', 'não grava a troca');
    await m.done();
  });

  test('sem voz do navegador no idioma: "Voz padrão do navegador" no grupo; o aviso L11 só se for ela a falar', async () => {
    const m = await mount({ voices: [VOICES[2]] }); // só uma voz em português: nenhuma no idioma do artigo
    await tick();
    const browserOpts = [...m.q('#ut-voice').querySelectorAll('optgroup')[1].querySelectorAll('option')];
    assert.deepEqual(browserOpts.map((o) => [(o as HTMLOptionElement).value, o.textContent]), [['browser:', 'Voz padrão do navegador']]);
    assert.equal(m.q('.ut-voice-hint-text').textContent, VOICE_LOADING_HINT, 'a Bella carregando não precisa dela');
    assert.equal(m.q('.ut-notice').textContent, '');
    m.voice.emitStatus({ state: 'browser', reason: 'load-error' });
    assert.equal(m.q('.ut-voice-hint-text').textContent, `${fallbackNotice('load-error', 'kitten-bella')} ${NO_VOICE_NOTICE}`);
    await m.done();

    const m2 = await mount({ voices: [VOICES[2]], status: { state: 'browser', reason: 'chosen' }, settings: { voice: 'browser' } });
    await tick();
    assert.equal(m2.q('.ut-notice').textContent, NO_VOICE_NOTICE);
    assert.equal(selected(m2.q('#ut-voice')), 'browser:');
    await m2.done();
  });

  test('a opção provisória ("Carregando vozes…") não apaga a voz do navegador lembrada', async () => {
    const m = await mount({ settings: { browserVoiceURI: 'uri-b' }, voices: [] }); // as vozes não chegam (1,5 s)
    const select = m.q('#ut-voice');
    assert.equal(m.q('#ut-voice optgroup:last-child option').textContent, 'Carregando vozes…');
    choose(select, 'browser:uri-b');
    assert.deepEqual(m.log.filter((l) => l.startsWith('setVoice')), ['setVoice(browser,null)'], 'a padrão do idioma até as vozes chegarem');
    const s = await settingsSaved();
    assert.equal(s.voice, 'browser');
    assert.equal(s.browserVoiceURI, 'uri-b', 'o URI lembrado fica');
    await m.done();
  });

  test('"Tentar de novo" tem a dica como descrição (pelo Tab ele chega com o motivo)', async () => {
    const m = await mount({ status: { state: 'browser', reason: 'slow' } });
    const id = m.q('.ut-voice-retry').getAttribute('aria-describedby');
    assert.ok(id);
    assert.equal(m.q(`#${id}`), m.q('.ut-voice-hint-text'));
    await m.done();
  });

  test('ducking só com a voz soando: na espera do áudio o fundo volta; saindo dela, abaixa', async () => {
    const ducks: boolean[] = [];
    const undo = spyOn(Ambience.prototype, 'duck', (_o, _s, args) => void ducks.push(args[0] as boolean));
    try {
      const m = await mount();
      m.voice.play = function () { // como o motor neural frio: toca, mas espera o áudio
        this.log.push('play'); this.playing = true; this.events.onPlayState(true); this.events.onWaiting?.(true);
      };
      m.voice.toggle = function () { if (this.playing) this.pause(); else this.play(); };
      click(m.q('.ut-play'));
      assert.equal(ducks.at(-1), false, 'tocando sem som ainda: o fundo não abaixa');
      const input = m.q('.ut-voice-volume input') as HTMLInputElement;
      input.value = '80';
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      assert.equal(ducks.at(-1), false, 'mexer no volume na espera também não');
      m.voice.events.onWaiting?.(false);
      assert.equal(ducks.at(-1), true, 'o som chegou: abaixa');
      m.voice.events.onWaiting?.(true);
      assert.equal(ducks.at(-1), false, 'faltou áudio: volta');
      m.voice.events.onWaiting?.(false);
      click(m.q('.ut-play')); // pausa
      assert.equal(ducks.at(-1), false);
      await m.done();
    } finally {
      undo();
    }
  });

  test('carga fria: espera de mais de 1 s depois do play anuncia "Carregando a voz…" uma vez; espera curta não', async (t) => {
    const m = await mount({ status: { state: 'ready', voice: 'kitten-bella' } });
    await tick();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const notice = () => m.q('.ut-notice').textContent;
      click(m.q('.ut-play'));
      m.voice.events.onWaiting?.(true);
      t.mock.timers.tick(WAIT_NOTICE_MS - 50);
      m.voice.events.onWaiting?.(false);
      t.mock.timers.tick(500);
      assert.equal(notice(), '', 'a espera acabou antes: nada a anunciar');
      m.voice.events.onWaiting?.(true);
      t.mock.timers.tick(WAIT_NOTICE_MS);
      assert.equal(notice(), VOICE_LOADING_HINT);
      assert.equal(m.q('.ut-notice').getAttribute('aria-live'), 'polite');
      t.mock.timers.tick(5000); // o aviso some e não volta na mesma espera
      assert.equal(notice(), '');
      m.voice.events.onWaiting?.(false);
      m.voice.events.onWaiting?.(true);
      click(m.q('.ut-play')); // pausar antes de 1 s cancela o anúncio
      t.mock.timers.tick(WAIT_NOTICE_MS * 2);
      assert.equal(notice(), '');
      m.handle.destroy();
    } finally {
      t.mock.timers.reset();
    }
    await m.done();
  });

  test('evento do narrador depois do destroy: não mexe no DOM nem lança', async () => {
    const m = await mount();
    const root = m.q('.ut-root');
    const play = m.q('.ut-play');
    const word = () => root.querySelector('.ut-w.on')?.getAttribute('data-w');
    const before = { word: word(), label: play.getAttribute('aria-label'), hint: m.q('.ut-voice-hint-text').textContent, cls: root.className };
    m.handle.destroy();
    assert.equal(m.host.querySelector('.ut-root'), null);
    const ev = m.voice.events;
    assert.doesNotThrow(() => {
      ev.onWord(5);
      ev.onPlayState(true);
      ev.onWaiting?.(true);
      ev.onVoiceStatus?.({ state: 'browser', reason: 'load-error' });
      ev.onNotice('depois do fim');
      ev.onEnd();
    });
    await new Promise((r) => setTimeout(r, WAIT_NOTICE_MS + 100)); // nem o anúncio da espera
    assert.deepEqual({ word: word(), label: play.getAttribute('aria-label'), hint: root.querySelector('.ut-voice-hint-text')?.textContent, cls: root.className }, before);
    assert.equal(play.hasAttribute('aria-busy'), false);
    assert.equal(root.querySelector('.ut-notice')?.textContent, '');
    await m.done();
  });

  test('CSS: o anel da espera pulsa em volta do play, por fora e sem ocupar lugar; parado com reduced-motion', () => {
    const css = READER_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    const ring = /\.ut-play\[aria-busy="true"\]::before\{([^}]*)\}/.exec(css)?.[1] ?? '';
    assert.match(ring, /position:absolute/);
    assert.match(ring, /pointer-events:none/);
    assert.match(ring, /animation:ut-wait/);
    assert.match(css, /@keyframes ut-wait/);
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion:reduce)'));
    assert.match(reduced, /\.ut-play\[aria-busy="true"\]::before\{animation:none/);
  });
});

// ---------------------------------------------------------------- música (M1)

/** MusicApi falsa: o teste emite os estados e lê as chamadas; a pausa devolve o caminho que o teste mandar. */
class FakeMusic implements MusicApi {
  state: MusicState = { state: 'idle', title: '', origin: '' };
  readonly log: string[] = [];
  readonly volumes: number[] = [];
  readonly ducks: boolean[] = [];
  pausePath: MusicPausePath = 'tab';
  private listeners = new Set<(s: MusicState) => void>();
  onState(l: (s: MusicState) => void) { this.listeners.add(l); return () => void this.listeners.delete(l); }
  emit(s: MusicState) { this.state = s; for (const l of [...this.listeners]) l(s); }
  connectTo(origin = 'https://open.spotify.com', title = 'Lo-fi para ler') {
    this.emit({ state: 'connecting', title, origin });
    this.emit({ state: 'connected', title, origin });
  }
  connect() { return Promise.resolve(true); }
  setVolume(v: number) { this.volumes.push(v); }
  setDucked(d: boolean) { this.ducks.push(d); }
  pause() { this.log.push('pause'); return Promise.resolve(this.pausePath); }
  resume() { this.log.push('resume'); return Promise.resolve<MusicPausePath>('tab'); }
  disconnect() { this.log.push('disconnect'); this.emit({ state: 'idle', title: '', origin: '' }); }
  destroy() { this.log.push('destroy'); }
  listening() { return this.listeners.size; }
  // M3: o que toca e o controle. O teste põe o nowPlaying e chama emitNow; control registra e responde controlResult.
  nowPlaying: MusicNowPlaying | null = null;
  controlResult: MusicControlResult = 'ok';
  readonly controls: MusicControlAction[] = [];
  private nowListeners = new Set<(n: MusicNowPlaying | null) => void>();
  onNowPlaying(l: (n: MusicNowPlaying | null) => void) { this.nowListeners.add(l); return () => void this.nowListeners.delete(l); }
  emitNow(n: MusicNowPlaying | null) { this.nowPlaying = n; for (const l of [...this.nowListeners]) l(n); }
  control(a: MusicControlAction) { this.controls.push(a); return Promise.resolve(this.controlResult); }
}

describe('música: funções puras (M1)', () => {
  test('o botão do som da ilha soma a música: "Chuva + Música", ou só "Música"', () => {
    assert.equal(soundShort(null, {}, true), MUSIC_LABEL);
    assert.equal(soundShort('chuva', {}, true), 'Chuva + Música');
    assert.equal(soundShort('vento', { vento: 'error' }, true), 'Vento indisponível + Música');
    assert.equal(soundSummary(null, {}, true), 'Música');
    assert.equal(soundSummary('chuva', {}, true), 'Chuva + Música');
    assert.equal(soundShort(null), 'Sem som', 'sem música, o de antes');
  });

  test('a fonte numa linha: a origem sem protocolo (sem www.) e o título, se não repetir o site', () => {
    assert.deepEqual(musicSource({ origin: 'https://open.spotify.com', title: ' Lo-fi ' }), { site: 'open.spotify.com', title: 'Lo-fi' });
    assert.deepEqual(musicSource({ origin: 'https://www.youtube.com', title: '' }), { site: 'youtube.com', title: '' });
    assert.deepEqual(musicSource({ origin: 'http://localhost:8768', title: 'localhost:8768' }), { site: 'localhost:8768', title: '' });
  });
});

describe('música na aba Som (M1)', () => {
  async function mount(opts: { settings?: Record<string, unknown>; music?: FakeMusic | null } = {}) {
    await flushPending();
    saved.delete('settings');
    saved.delete('positions');
    if (opts.settings) saved.set('settings', opts.settings);
    const log: string[] = [];
    const out: AudioOutApi = {
      ensure() { throw new Error('sem Web Audio no Node'); },
      context: null,
      ambientIn: null,
      voiceIn: null,
      destroy() {},
    };
    const music = opts.music === undefined ? new FakeMusic() : opts.music;
    const made: FakeVoice[] = [];
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const handle = await mountReader(host, article(['One two three four.', 'Five six seven.']), {
      audioOut: out,
      ...(music ? { music } : {}),
      createNarrator: (_m, events, selection, o) => {
        const f = new FakeVoice(log, events, selection, o, { state: 'ready', voice: 'kitten-bella' });
        made.push(f);
        return f;
      },
    });
    const q = (sel: string) => host.querySelector(sel) as HTMLElement;
    const section = () => q('[aria-labelledby=ut-sec-music]');
    return {
      host, q, section, music: music as FakeMusic, voice: made[0] as FakeVoice, handle,
      async done() {
        handle.destroy();
        host.remove();
        await flushPending();
        saved.delete('settings');
        saved.delete('positions');
      },
    };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const visible = (node: HTMLElement) => !node.hidden;

  test('é a última seção da aba Som, com o rótulo MÚSICA; sem música, o texto de como conectar e nenhum volume', async () => {
    const m = await mount();
    const panel = m.q('#ut-panel-sound');
    assert.equal(panel.lastElementChild, m.section(), 'no fim da pilha de .ut-group');
    assert.ok(m.section().classList.contains('ut-group'));
    assert.equal(m.q('#ut-sec-music').textContent, 'Música', 'o CSS põe em caixa alta');
    assert.equal(visible(m.q('.ut-music-text')), true);
    assert.equal(m.q('.ut-music-text').textContent, MUSIC_IDLE_TEXT);
    assert.equal(m.q('.ut-music').hidden, true, 'o cartão (com o volume e o Desconectar) não aparece');
    assert.equal(m.music.listening(), 1);
    await m.done();
    assert.equal(m.music.listening(), 0, 'destroy cancela a assinatura');
    assert.deepEqual(m.music.log, [], 'a Music é do reader-page: a tela não a destrói');
  });

  test('sem deps.music a seção mostra o texto de como conectar e nada quebra', async () => {
    const m = await mount({ music: null });
    assert.equal(m.q('.ut-music-text').textContent, MUSIC_IDLE_TEXT);
    click(m.q('.ut-play'));
    click(m.q('.ut-play'));
    await m.done();
  });

  test('conectada: site, título, estado, o volume no mesmo componente dos outros e o Desconectar', async () => {
    const m = await mount({ settings: { musicVolume: 40 } });
    assert.deepEqual(m.music.volumes, [40], 'o volume salvo chega à Music na montagem');
    m.music.emit({ state: 'connecting', title: 'Lo-fi para ler', origin: 'https://open.spotify.com' });
    assert.equal(m.q('.ut-music').hidden, false);
    assert.equal(m.q('.ut-music-state').textContent, MUSIC_CONNECTING);
    m.music.emit({ state: 'connected', title: 'Lo-fi para ler', origin: 'https://open.spotify.com' });
    assert.equal(m.q('.ut-music-text').hidden, true);
    assert.equal(m.q('.ut-music-site').textContent, 'open.spotify.com');
    assert.equal(m.q('.ut-music-title').textContent, 'Lo-fi para ler');
    assert.equal(m.q('.ut-music-state').textContent, MUSIC_PLAYING);
    const range = m.q('.ut-music .ut-music-volume');
    assert.ok(range.classList.contains('ut-range'), 'o mesmo componente de "Volume da voz" e "Som ambiente"');
    assert.equal(m.q('.ut-music-volume .ut-range-value').textContent, '40%');
    assert.equal(m.q('.ut-music-off').textContent, 'Desconectar');
    await m.done();
  });

  test('o volume chama setVolume e grava musicVolume', async () => {
    const m = await mount();
    m.music.connectTo();
    const i = m.q('.ut-music-volume input') as HTMLInputElement;
    i.value = '72';
    i.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.equal(m.music.volumes.at(-1), 72);
    await flushPending();
    assert.equal((saved.get('settings') as { musicVolume: number }).musicVolume, 72);
    await m.done();
  });

  test('Desconectar desconecta e volta ao texto de como conectar', async () => {
    const m = await mount();
    m.music.connectTo();
    click(m.q('.ut-music-off'));
    assert.deepEqual(m.music.log, ['disconnect']);
    assert.equal(m.q('.ut-music').hidden, true);
    assert.equal(m.q('.ut-music-text').textContent, MUSIC_IDLE_TEXT);
    await m.done();
  });

  test('fechada com a aba Som aberta: o aviso uma vez, e o texto que volta ao de como conectar em 6 s', async (t: TestContext) => {
    const m = await mount();
    m.music.connectTo();
    click(m.q('.ut-soundbtn')); // aba Som aberta
    t.mock.timers.enable({ apis: ['setTimeout'] });
    m.music.emit({ state: 'disconnected', title: 'Lo-fi para ler', origin: 'https://open.spotify.com' });
    assert.equal(m.q('.ut-notice').textContent, MUSIC_GONE_TEXT, 'pelo role=status também');
    assert.equal(m.q('.ut-music').hidden, true);
    assert.equal(m.q('.ut-music-text').textContent, MUSIC_GONE_TEXT);
    t.mock.timers.tick(MUSIC_GONE_MS - 1);
    assert.equal(m.q('.ut-music-text').textContent, MUSIC_GONE_TEXT);
    t.mock.timers.tick(1);
    assert.equal(m.q('.ut-music-text').textContent, MUSIC_IDLE_TEXT);
    t.mock.timers.reset();
    await m.done();
  });

  test('fechada com a gaveta fechada: o aviso; na abertura da aba Som o texto aparece e só então conta os 6 s', async (t: TestContext) => {
    const m = await mount();
    m.music.connectTo();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    m.music.emit({ state: 'disconnected', title: '', origin: 'https://open.spotify.com' });
    assert.equal(m.q('.ut-notice').textContent, MUSIC_GONE_TEXT);
    t.mock.timers.tick(MUSIC_GONE_MS * 3);
    const group = m.q('.ut-music-text').parentElement as HTMLElement & { scrollIntoView?: (o?: ScrollIntoViewOptions) => void };
    const reveals: unknown[] = [];
    group.scrollIntoView = (o) => void reveals.push(o);
    click(m.q('.ut-soundbtn')); // abre a gaveta na aba Som: ainda não tinha sido visto
    assert.equal(m.q('.ut-music-text').textContent, MUSIC_GONE_TEXT);
    assert.deepEqual(reveals, [{ block: 'nearest', inline: 'nearest', container: 'nearest' }],
      'a seção MÚSICA rola para a vista, só dentro do cartão, enquanto os 6 s correm');
    assert.ok(group.querySelector('#ut-sec-music'));
    click(m.q('.ut-soundbtn')); // fecha
    click(m.q('.ut-soundbtn')); // reabre: já foi visto, sai
    assert.equal(m.q('.ut-music-text').textContent, MUSIC_IDLE_TEXT);
    assert.equal(reveals.length, 1, 'com a mensagem já vista, nada rola');
    t.mock.timers.reset();
    await m.done();
  });

  test('a Music já vem "fechada" na montagem: sem aviso, e a aba Som mostra e arma os 6 s', async (t: TestContext) => {
    const music = new FakeMusic();
    music.state = { state: 'disconnected', title: 'x', origin: 'https://open.spotify.com' };
    const m = await mount({ music });
    assert.notEqual(m.q('.ut-notice').textContent, MUSIC_GONE_TEXT);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    click(m.q('.ut-soundbtn'));
    assert.equal(m.q('.ut-music-text').textContent, MUSIC_GONE_TEXT);
    t.mock.timers.tick(MUSIC_GONE_MS);
    assert.equal(m.q('.ut-music-text').textContent, MUSIC_IDLE_TEXT);
    t.mock.timers.reset();
    await m.done();
  });

  test('o cartão some por estado de fora com o foco nele: o foco vai para a aba Som', async () => {
    const m = await mount();
    m.music.connectTo();
    click(m.q('.ut-soundbtn'));
    const off = m.q('.ut-music-off');
    let focused: Element | null = off;
    const sound = m.q('#ut-sound-title');
    const doc = m.host.ownerDocument as unknown as { activeElement: Element | null };
    const desc = Object.getOwnPropertyDescriptor(doc, 'activeElement');
    Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => focused });
    const oldFocus = (sound as unknown as { focus?: () => void }).focus;
    (sound as unknown as { focus: () => void }).focus = () => { focused = sound; };
    try {
      m.music.emit({ state: 'disconnected', title: '', origin: 'https://open.spotify.com' });
      assert.equal(focused, sound);
    } finally {
      if (desc) Object.defineProperty(doc, 'activeElement', desc);
      else delete (doc as { activeElement?: unknown }).activeElement;
      (sound as unknown as { focus?: () => void }).focus = oldFocus;
    }
    await m.done();
  });

  test('detalhes: o title só na fonte, o Desconectar com nome completo', async () => {
    const m = await mount();
    m.music.connectTo('https://open.spotify.com', 'Lo-fi para ler');
    assert.equal(m.q('.ut-music-src').getAttribute('title'), 'open.spotify.com — Lo-fi para ler');
    assert.equal(m.q('.ut-music').hasAttribute('title'), false);
    assert.equal(m.q('.ut-music-off').getAttribute('aria-label'), 'Desconectar a música');
    await m.done();
  });

  test('erro: a mensagem legível', async () => {
    const m = await mount();
    m.music.emit({ state: 'error', title: '', origin: '', message: 'Não consegui capturar o som dessa aba.' });
    assert.equal(m.q('.ut-music-text').textContent, 'Não consegui capturar o som dessa aba.');
    assert.equal(m.q('.ut-music').hidden, true);
    await m.done();
  });

  test('o botão do som da ilha: "Música" sozinha, "Chuva + Música" com um som', async () => {
    const m = await mount();
    m.music.connectTo();
    assert.equal(m.q('.ut-soundbtn-text').textContent, 'Música');
    assert.equal(m.q('.ut-soundbtn').getAttribute('aria-label'), 'Som de fundo: Música');
    assert.ok(m.q('.ut-soundbtn').classList.contains('on'));
    click(m.q('.ut-sound-toggle[data-id=chuva]'));
    assert.equal(m.q('.ut-soundbtn-text').textContent, 'Chuva + Música');
    m.music.disconnect();
    assert.equal(m.q('.ut-soundbtn-text').textContent, 'Chuva');
    await m.done();
  });

  test('a pausa e a retomada seguem as transições do onPlayState; o estado do cartão acompanha', async () => {
    const m = await mount();
    m.music.connectTo();
    click(m.q('.ut-play'));
    assert.deepEqual(m.music.log, [], 'tocar com a música já tocando: nada');
    click(m.q('.ut-play'));
    assert.deepEqual(m.music.log, ['pause']);
    assert.equal(m.q('.ut-music-state').textContent, MUSIC_HELD);
    m.voice.events.onPlayState(false); // repetido: não é transição
    assert.deepEqual(m.music.log, ['pause']);
    click(m.q('.ut-play'));
    assert.deepEqual(m.music.log, ['pause', 'resume']);
    assert.equal(m.q('.ut-music-state').textContent, MUSIC_PLAYING);
    m.voice.events.onWaiting?.(true); // esperar a voz não pausa
    m.voice.events.onWaiting?.(false);
    assert.deepEqual(m.music.log, ['pause', 'resume']);
    await m.done();
  });

  test('conectar com a leitura parada não pausa a música', async () => {
    const m = await mount();
    click(m.q('.ut-play'));
    click(m.q('.ut-play')); // leitura parada (a pausa antes de conectar também não segura a conexão nova)
    m.music.log.length = 0;
    m.music.connectTo();
    await tick();
    assert.deepEqual(m.music.log, []);
    assert.equal(m.q('.ut-music-state').textContent, MUSIC_PLAYING);
    click(m.q('.ut-play'));
    click(m.q('.ut-play'));
    assert.deepEqual(m.music.log, ['pause'], 'a próxima transição para parado pausa');
    await m.done();
  });

  test('o fim do artigo pausa como uma pausa', async () => {
    const m = await mount();
    m.music.connectTo();
    click(m.q('.ut-play'));
    m.voice.events.onEnd();
    assert.deepEqual(m.music.log, ['pause']);
    m.voice.events.onPlayState(false); // o narrador para depois do fim: já está segura
    assert.deepEqual(m.music.log, ['pause']);
    await m.done();
  });

  test('pausa que só zerou o som (plano B): o aviso uma vez por conexão', async () => {
    const music = new FakeMusic();
    music.pausePath = 'mute';
    const m = await mount({ music });
    music.connectTo();
    click(m.q('.ut-play'));
    click(m.q('.ut-play'));
    await tick();
    assert.equal(m.q('.ut-notice').textContent, MUSIC_MUTE_HINT);
    m.q('.ut-notice').textContent = '';
    click(m.q('.ut-play'));
    click(m.q('.ut-play'));
    await tick();
    assert.notEqual(m.q('.ut-notice').textContent, MUSIC_MUTE_HINT, 'a segunda pausa não repete');
    music.connectTo('https://music.youtube.com', 'Outra');
    click(m.q('.ut-play'));
    click(m.q('.ut-play'));
    await tick();
    assert.equal(m.q('.ut-notice').textContent, MUSIC_MUTE_HINT, 'conexão nova: avisa de novo');
    await m.done();
  });

  test('pausa na aba: sem aviso', async () => {
    const m = await mount();
    m.music.connectTo();
    click(m.q('.ut-play'));
    click(m.q('.ut-play'));
    await tick();
    assert.notEqual(m.q('.ut-notice').textContent, MUSIC_MUTE_HINT);
    await m.done();
  });

  test('setDucked com a mesma condição do ambiente: tocando, fora da espera e com a voz acima de 0', async () => {
    const ambient: boolean[] = [];
    const undo = spyOn(Ambience.prototype, 'duck', (_o, _s, args) => void ambient.push(args[0] as boolean));
    try {
      const m = await mount();
      m.music.connectTo();
      m.music.ducks.length = 0;
      ambient.length = 0;
      click(m.q('.ut-play'));
      m.voice.events.onWaiting?.(true);
      m.voice.events.onWaiting?.(false);
      const i = m.q('.ut-voice-volume input') as HTMLInputElement;
      i.value = '0';
      i.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      click(m.q('.ut-play'));
      assert.ok(m.music.ducks.length >= 4);
      assert.deepEqual(m.music.ducks, ambient, 'cada chamada igual à do ambiente');
      assert.deepEqual(m.music.ducks.slice(0, 3), [true, false, true]);
      assert.equal(m.music.ducks.at(-1), false);
      await m.done();
    } finally {
      undo();
    }
  });
});

// ---------------------------------------------------------------- M3: o controle da música

describe('controle da música: funções puras (M3)', () => {
  test('"título · artista"; sem eles, o site; sem nada, "Música"', () => {
    assert.equal(nowPlayingText({ title: 'Clair de Lune', artist: 'Debussy' }), 'Clair de Lune · Debussy');
    assert.equal(nowPlayingText({ title: 'Só título' }), 'Só título');
    assert.equal(nowPlayingText({ artist: 'Só artista' }), 'Só artista');
    assert.equal(nowPlayingText({ title: '  ', artist: '' }, 'youtube.com'), 'youtube.com');
    assert.equal(nowPlayingText(null), MUSIC_LABEL);
  });

  test('o ⏯ diz o que vai fazer: parada toca; tocando, ou sem saber, pausa', () => {
    assert.equal(playPauseAction({ playing: false }), 'play');
    assert.equal(playPauseAction({ playing: true }), 'pause');
    assert.equal(playPauseAction({}), 'pause');
    assert.equal(playPauseAction(null), 'pause');
  });

  test('o estado no cartão: conectando, pausada com a leitura, pausada (pela pessoa), tocando', () => {
    assert.equal(musicStateText('connecting', null, true), MUSIC_CONNECTING);
    assert.equal(musicStateText('connected', { hold: 'reading', playing: false }, false), MUSIC_HELD);
    assert.equal(musicStateText('connected', { hold: 'person', playing: false }, true), MUSIC_PAUSED);
    assert.equal(musicStateText('connected', { playing: false }, false), MUSIC_PAUSED, 'parada na aba');
    assert.equal(musicStateText('connected', { playing: true }, false), MUSIC_PLAYING);
    assert.equal(musicStateText('connected', null, true), MUSIC_HELD, 'sem o que toca: a pausa da leitura da tela');
  });
});

describe('controle da música na tela: ilha e cartão (M3)', () => {
  async function mount() {
    await flushPending();
    saved.delete('settings');
    saved.delete('positions');
    const out: AudioOutApi = {
      ensure() { throw new Error('sem Web Audio no Node'); },
      context: null,
      ambientIn: null,
      voiceIn: null,
      destroy() {},
    };
    const music = new FakeMusic();
    const made: FakeVoice[] = [];
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const handle = await mountReader(host, article(['One two three four.', 'Five six seven.']), {
      audioOut: out,
      music,
      createNarrator: (_m, events, selection, o) => {
        const f = new FakeVoice([], events, selection, o, { state: 'ready', voice: 'kitten-bella' });
        made.push(f);
        return f;
      },
    });
    const root = host.firstElementChild as HTMLElement;
    const q = (sel: string) => host.querySelector(sel) as HTMLElement;
    return {
      host, root, q, music, voice: made[0] as FakeVoice,
      island: () => q('.ut-isl-wrap-music'),
      async done() {
        handle.destroy();
        host.remove();
        await flushPending();
        saved.delete('settings');
        saved.delete('positions');
      },
    };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const NOW: MusicNowPlaying = { title: 'Clair de Lune', artist: 'Debussy', playing: true, can: { playPause: true, previous: true, next: true } };

  test('a ilha só aparece com música conectada; mora na .ut-dock, num role=group "Música"', async () => {
    const m = await mount();
    assert.equal(m.island().hidden, true, 'sem música');
    assert.equal(m.root.classList.contains('ut-has-music'), false);
    m.music.emit({ state: 'connecting', title: 'Lo-fi', origin: 'https://open.spotify.com' });
    assert.equal(m.island().hidden, true, 'conectando ainda não');
    m.music.emitNow(NOW);
    m.music.emit({ state: 'connected', title: 'Lo-fi', origin: 'https://open.spotify.com' });
    assert.equal(m.island().hidden, false);
    assert.ok(m.root.classList.contains('ut-has-music'), 'a classe que dá a folga da linha a mais');
    assert.ok(m.q('.ut-dock').contains(m.island()));
    const group = m.q('.ut-isl-music');
    assert.equal(group.getAttribute('role'), 'group');
    assert.equal(group.getAttribute('aria-label'), 'Música');
    assert.ok(group.classList.contains('ut-island'), 'o vocabulário das ilhas');
    m.music.disconnect();
    assert.equal(m.island().hidden, true, 'desconectada some');
    m.music.connectTo();
    m.music.emit({ state: 'disconnected', title: '', origin: 'https://open.spotify.com' });
    assert.equal(m.island().hidden, true, 'fechada some');
    await m.done();
  });

  test('"♪ título · artista" na ilha e no cartão, com o title inteiro; texto do site só como texto', async () => {
    const m = await mount();
    m.music.emitNow(NOW);
    m.music.connectTo();
    assert.equal(m.q('.ut-isl-music-text').textContent, 'Clair de Lune · Debussy');
    assert.equal(m.q('.ut-isl-music-now').getAttribute('title'), 'Clair de Lune · Debussy');
    assert.ok(m.q('.ut-isl-music-now .ut-ico svg'), 'a nota é o ícone (aria-hidden)');
    assert.equal(m.q('.ut-music-track').textContent, 'Clair de Lune · Debussy');
    assert.equal(m.q('.ut-music-now').hidden, false);
    assert.equal(m.q('.ut-music-title').hidden, true, 'o título da aba sai da linha do site (está na de baixo)');
    m.music.emitNow({ ...NOW, title: '<img src=x onerror=alert(1)>', artist: '<b>x</b>' });
    assert.equal(m.q('.ut-isl-music-text').textContent, '<img src=x onerror=alert(1)> · <b>x</b>');
    assert.equal(m.q('.ut-isl-music img'), null, 'nada vira elemento');
    assert.equal(m.q('.ut-music b'), null);
    m.music.emitNow({ ...NOW, title: 'Faixa 2', artist: '' });
    assert.equal(m.q('.ut-isl-music-text').textContent, 'Faixa 2', 'o nome atualiza ao trocar de faixa');
    await m.done();
  });

  test('aria-label dos botões; o ⏯ troca o rótulo e o ícone; ⏮ ⏭ aria-disabled quando o player não deixa', async () => {
    const m = await mount();
    m.music.emitNow(NOW);
    m.music.connectTo();
    for (const where of ['.ut-isl-music', '.ut-music-controls']) {
      const labels = [...m.q(where).querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
      assert.deepEqual(labels, ['Música anterior', 'Pausar música', 'Próxima música'], where);
    }
    assert.equal(m.q('.ut-music-controls').getAttribute('role'), 'group');
    m.music.emitNow({ ...NOW, playing: false, hold: 'person' });
    for (const b of m.host.querySelectorAll('.ut-m-toggle')) {
      assert.equal(b.getAttribute('aria-label'), MUSIC_BUTTON_LABELS.play);
      assert.equal(b.getAttribute('title'), 'Tocar música');
      assert.ok(b.querySelector('path[d="M8 5l11 7-11 7z"]'), 'ícone de play');
    }
    assert.equal(m.q('.ut-music-state').textContent, MUSIC_PAUSED);
    m.music.emitNow({ ...NOW, can: { playPause: true, previous: true, next: false } });
    assert.equal(m.q('.ut-isl-music .ut-m-next').getAttribute('aria-disabled'), 'true');
    assert.equal(m.q('.ut-music-controls .ut-m-next').getAttribute('aria-disabled'), 'true');
    assert.equal(m.q('.ut-isl-music .ut-m-prev').hasAttribute('aria-disabled'), false);
    assert.equal(m.q('.ut-isl-music .ut-m-next').hasAttribute('disabled'), false, 'continua no Tab');
    await m.done();
  });

  test('cada botão manda a sua ação; desabilitado não manda; os da ilha e os do cartão são os mesmos', async () => {
    const m = await mount();
    m.music.emitNow(NOW);
    m.music.connectTo();
    click(m.q('.ut-isl-music .ut-m-prev'));
    click(m.q('.ut-isl-music .ut-m-toggle'));
    click(m.q('.ut-isl-music .ut-m-next'));
    m.music.emitNow({ ...NOW, playing: false, can: { playPause: true, previous: false, next: false } });
    click(m.q('.ut-music-controls .ut-m-toggle'));
    click(m.q('.ut-music-controls .ut-m-prev'));
    click(m.q('.ut-music-controls .ut-m-next'));
    assert.deepEqual(m.music.controls, ['previous', 'pause', 'next', 'play']);
    await m.done();
  });

  test('o player não deixa ou a aba não responde: um aviso', async () => {
    const m = await mount();
    m.music.emitNow(NOW);
    m.music.connectTo();
    m.music.controlResult = 'unsupported';
    click(m.q('.ut-isl-music .ut-m-toggle'));
    await tick();
    assert.equal(m.q('.ut-notice').textContent, MUSIC_CONTROL_UNSUPPORTED);
    m.music.controlResult = 'failed';
    click(m.q('.ut-isl-music .ut-m-next'));
    await tick();
    assert.equal(m.q('.ut-notice').textContent, MUSIC_CONTROL_FAILED);
    await m.done();
  });

  test('pausa da pessoa: o play da leitura não chama a retomada; a pausa da leitura segue chamando a pausa', async () => {
    const m = await mount();
    m.music.emitNow(NOW);
    m.music.connectTo();
    click(m.q('.ut-play')); // a leitura toca
    click(m.q('.ut-isl-music .ut-m-toggle')); // a pessoa pausa a música
    assert.deepEqual(m.music.controls, ['pause']);
    click(m.q('.ut-play')); // a leitura pausa: a tela pede a pausa (a Music sabe que é da pessoa)
    m.music.emitNow({ ...NOW, playing: false, hold: 'person' }); // como a Music de verdade responde
    click(m.q('.ut-play')); // a leitura volta
    assert.deepEqual(m.music.log, ['pause'], 'sem resume: a pausa é da pessoa');
    assert.equal(m.q('.ut-music-state').textContent, MUSIC_PAUSED);
    await m.done();
  });

  test('play da pessoa com a leitura parada: a leitura não segura mais (o play dela não chama a retomada)', async () => {
    const m = await mount();
    m.music.emitNow(NOW);
    m.music.connectTo();
    click(m.q('.ut-play'));
    click(m.q('.ut-play')); // a leitura pausou: segurou a música
    assert.deepEqual(m.music.log, ['pause']);
    m.music.emitNow({ ...NOW, playing: false, hold: 'reading' }); // como a Music de verdade responde
    assert.equal(m.q('.ut-music-state').textContent, MUSIC_HELD);
    assert.equal(m.q('.ut-isl-music .ut-m-toggle').getAttribute('aria-label'), 'Tocar música');
    click(m.q('.ut-music-controls .ut-m-toggle')); // "Tocar música"
    assert.deepEqual(m.music.controls, ['play']);
    m.music.emitNow({ ...NOW, playing: true });
    assert.equal(m.q('.ut-music-state').textContent, MUSIC_PLAYING);
    click(m.q('.ut-play')); // a leitura volta
    assert.deepEqual(m.music.log, ['pause'], 'nada a retomar');
    click(m.q('.ut-play')); // e pausa de novo: volta a segurar
    assert.deepEqual(m.music.log, ['pause', 'pause']);
    await m.done();
  });

  test('a Music diz que a pessoa assumiu (play na aba): a leitura solta, e o play dela não chama a retomada', async () => {
    const m = await mount();
    m.music.emitNow(NOW);
    m.music.connectTo();
    click(m.q('.ut-play'));
    click(m.q('.ut-play'));
    m.music.emitNow({ ...NOW, playing: true }); // sem hold: a pessoa deu play lá
    click(m.q('.ut-play'));
    assert.deepEqual(m.music.log, ['pause']);
    await m.done();
  });

  test('Espaço e setas nos botões da ilha não são da leitura; Enter/Espaço ficam com o botão', async () => {
    const m = await mount();
    m.music.emitNow(NOW);
    m.music.connectTo();
    m.voice.log.length = 0;
    for (const b of m.q('.ut-isl-music').querySelectorAll('button')) {
      for (const k of [' ', 'ArrowLeft', 'ArrowRight']) {
        const e = keydown(k, { target: b });
        assert.equal(e.defaultPrevented, false, `${k} em ${b.getAttribute('aria-label')}`);
      }
      assert.equal(keydown('ArrowRight', { target: b, shiftKey: true }).defaultPrevented, false);
    }
    assert.deepEqual(m.voice.log, [], 'nem toggle nem salto');
    assert.equal(keydown('ArrowRight', { target: m.root }).defaultPrevented, true, 'fora dela, a seta é da leitura');
    await m.done();
  });

  test('compacta junto com as laterais; o foco do mouse nela vai para a raiz ao compactar', async (t: TestContext) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let focused: Element | null = null;
    const undoFocus = spyOn(dom.HTMLElement.prototype as unknown as { focus(): void }, 'focus', (_o, self) => {
      focused = self as Element;
    });
    Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused });
    try {
      const m = await mount();
      m.music.emitNow(NOW);
      m.music.connectTo();
      click(m.q('.ut-play'));
      const btn = m.q('.ut-isl-music .ut-m-next');
      btn.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }));
      focused = btn;
      t.mock.timers.tick(COMPACT_DELAY_MS);
      assert.ok(m.root.classList.contains('ut-compact'));
      assert.equal(focused, m.root, 'o foco saiu do botão que sumiu');
      assert.match(READER_CSS, /\.ut-root\.ut-compact \.ut-isl-wrap-music[,{]/, 'o CSS do compacto inclui a ilha da música');
      t.mock.timers.reset();
      await m.done();
    } finally {
      undoFocus();
      delete (dom.document as { activeElement?: unknown }).activeElement;
    }
  });

  test('a ilha some (desconectou) com o foco nela: o foco vai para a raiz', async () => {
    let focused: Element | null = null;
    const undoFocus = spyOn(dom.HTMLElement.prototype as unknown as { focus(): void }, 'focus', (_o, self) => {
      focused = self as Element;
    });
    Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused });
    try {
      const m = await mount();
      m.music.emitNow(NOW);
      m.music.connectTo();
      focused = m.q('.ut-isl-music .ut-m-toggle');
      m.music.disconnect();
      assert.equal(focused, m.root);
      await m.done();
    } finally {
      undoFocus();
      delete (dom.document as { activeElement?: unknown }).activeElement;
    }
  });

  test('CSS: tokens das ilhas; à direita a partir de 1320 px, senão uma linha abaixo; a folga desconta a linha', () => {
    const block = (sel: string) => new RegExp(`(^|\\})${sel.replace(/[.[\]()*+?^$|]/g, (c) => '\\' + c)}\\{([^}]*)\\}`, 'm').exec(READER_CSS)?.[2] ?? '';
    const isl = block('.ut-isl-music');
    assert.ok(isl, 'a regra da ilha existe');
    assert.doesNotMatch(isl, /var\(--(bg|text|accent|muted|line)\)/, 'a ilha não lê o tema');
    assert.match(block('.ut-isl-music-now .ut-ico'), /var\(--isl-accent\)/);
    assert.match(block('.ut-isl-music-text'), /text-overflow:ellipsis/);
    assert.match(block('.ut-isl-wrap-music'), /grid-row:2/);
    assert.match(READER_CSS, new RegExp(`@media \\(min-width:${MUSIC_ISLAND_SIDE_MIN_PX}px\\)\\{[^@]*\\.ut-dock-right\\{display:flex`));
    assert.match(READER_CSS, new RegExp(`\\.ut-root\\.ut-has-music \\.ut-scroll\\{scroll-padding-bottom:${ISLAND_CLEARANCE_PX + MUSIC_ROW_PX}px\\}`));
    assert.match(READER_CSS, /\.ut-isl-wrap\{[^}]*transition/, 'compacta com a mesma transição (e o reduced-motion a tira)');
  });

  test('a rolagem automática desconta a ilha: a área coberta é medida da .ut-dock inteira', async () => {
    const m = await mount();
    m.music.emitNow(NOW);
    m.music.connectTo();
    assert.ok(m.q('.ut-dock').contains(m.q('.ut-isl-music')), 'dentro da dock que coveredByIslands mede');
    await m.done();
  });
});
