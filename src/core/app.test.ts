import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { parseHTML } from 'linkedom';
import {
  NO_VOICE_NOTICE, createHighlighter, formatRate, keyAction, metaMinutes, minutesLeft, mountReader, nearestRate,
  paragraphStarts, progressLabel, soundSummary, statusText, type KeyTarget,
} from './app.ts';
import { DEFAULT_SETTINGS, flushPending, setStorage, type StorageLike } from './settings.ts';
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

function keydown(key: string, init: { shiftKey?: boolean } = {}) {
  const e = new dom.window.Event('keydown', { bubbles: true, cancelable: true }) as Event & { key: string; shiftKey: boolean };
  Object.defineProperty(e, 'key', { value: key });
  Object.defineProperty(e, 'shiftKey', { value: !!init.shiftKey });
  dom.window.dispatchEvent(e);
  return e;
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
    saved.set('pos:https://ex.com/salvo', 6);
    const h1 = await mountReader(host, article(['One two three four.', 'Five six seven.'], 'https://ex.com/salvo#ancora'), { mode: 'tab' });
    const on = host.querySelector('.ut-w.on');
    assert.equal(on?.getAttribute('data-w'), '6');
    assert.equal(host.querySelector('[role=slider]')?.getAttribute('aria-valuenow'), '6');
    assert.equal(host.querySelector('.ut-play')?.getAttribute('aria-label'), 'Ouvir (Espaço)', 'parado');
    h1.destroy();

    saved.set('pos:https://ex.com/longe', 9999);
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
    saved.set('pos:https://ex.com/ext', 3);
    let handle: { destroy(): void } | null = null;
    let posAtCall: unknown;
    let result: { ok: true } | { ok: false; error: string } = { ok: false, error: 'Falhou ao abrir.' };
    let closes = 0;
    handle = await mountReader(shadow, article(['One two three four five.'], 'https://ex.com/ext'), {
      mode: 'overlay',
      onClose: () => closes++,
      onOpenExternal: async () => {
        posAtCall = saved.get('pos:https://ex.com/ext');
        if (result.ok) handle?.destroy(); // como a casca faz no sucesso
        return result;
      },
    });
    saved.delete('pos:https://ex.com/ext');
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
