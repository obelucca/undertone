// As funções injetadas na aba da música rodam aqui contra um DOM falso: document, location e navigator do
// globalThis trocados durante cada teste (elas não recebem nada de fora, de propósito).
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { TAB_MEDIA_KEY, parseTabMediaResult, pauseTabMedia, resumeTabMedia } from './tab-media.ts';

class FakeMedia {
  paused: boolean;
  ended = false;
  muted = false;
  volume = 1;
  isConnected = true;
  currentTime = 0;
  readyState = 4;
  seeking = false;
  currentSrc = 'https://example.com/a.mp3';
  src = 'https://example.com/a.mp3';
  pauses = 0;
  plays = 0;
  private listeners: (() => void)[] = [];
  constructor(playing: boolean) {
    this.paused = !playing;
  }
  pause(): void {
    this.pauses++;
    this.paused = true;
  }
  play(): Promise<void> {
    this.plays++;
    this.paused = false;
    const ls = this.listeners;
    this.listeners = [];
    for (const l of ls) l();
    return Promise.resolve();
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === 'play') this.listeners.push(fn);
  }
}

class FakeButton {
  clicks = 0;
  label: string;
  onClick: () => void = () => {};
  /** O rodapé do player, onde a pausa pelo botão põe o observador. */
  bar: object | null = { id: 'now-playing-bar' };
  constructor(label: string) {
    this.label = label;
  }
  getAttribute(name: string): string | null {
    return name === 'aria-label' ? this.label : null;
  }
  closest(_sel: string): object | null {
    return this.bar;
  }
  click(): void {
    this.clicks++;
    this.onClick();
  }
}

const g = globalThis as unknown as Record<string, unknown>;
const saved = new Map<string, PropertyDescriptor | undefined>();

/** MutationObserver falso: o teste chama `fire()` como se o rodapé do player tivesse mudado. */
class FakeObserver {
  static all: FakeObserver[] = [];
  readonly cb: () => void;
  target: object | null = null;
  options: MutationObserverInit | null = null;
  constructor(cb: () => void) {
    this.cb = cb;
    FakeObserver.all.push(this);
  }
  observe(target: object, options: MutationObserverInit): void {
    this.target = target;
    this.options = options;
  }
  disconnect(): void {
    this.target = null;
  }
  fire(): void {
    if (this.target) this.cb();
  }
}

/** A origem da aba falsa, como o background mandaria por `args`. */
const here = (): string => (globalThis as unknown as { location: { origin: string } }).location.origin;

function install(opts: { media?: FakeMedia[]; host?: string; button?: FakeButton | null; playback?: string }): void {
  const media = opts.media ?? [];
  const button = opts.button ?? null;
  const set = (name: string, value: unknown): void => {
    if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  let current = button;
  set('document', {
    querySelectorAll: (sel: string) => (sel === 'audio, video' ? media : []),
    // O botão do Spotify é re-renderizado: o teste troca o atual por `swapButton`.
    querySelector: (sel: string) => (sel === '[data-testid="control-button-playpause"]' ? current : null),
    body: { id: 'body' },
  });
  swapButton = (b) => {
    current = b;
  };
  const host = opts.host ?? 'example.com';
  set('location', { hostname: host, origin: `https://${host}` });
  set('MutationObserver', FakeObserver);
  set('navigator', { mediaSession: opts.playback === undefined ? undefined : { playbackState: opts.playback } });
}

let swapButton: (b: FakeButton | null) => void = () => {};

afterEach(() => {
  FakeObserver.all = [];
  for (const [name, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete g[name];
  }
  saved.clear();
  delete g[TAB_MEDIA_KEY];
});

describe('tab-media: <audio>/<video>', () => {
  test('pausa só o que toca com som, e a retomada devolve exatamente esses', () => {
    const playing = new FakeMedia(true);
    const stopped = new FakeMedia(false);
    const muted = Object.assign(new FakeMedia(true), { muted: true });
    const silent = Object.assign(new FakeMedia(true), { volume: 0 });
    install({ media: [playing, stopped, muted, silent] });
    assert.deepEqual(pauseTabMedia(here()), { acted: true, how: 'media' });
    assert.equal(playing.paused, true);
    assert.deepEqual([stopped.pauses, muted.pauses, silent.pauses], [0, 0, 0], 'vídeo mudo de fundo não é a música');
    assert.deepEqual(resumeTabMedia(here()), { acted: true, how: 'media' });
    assert.equal(playing.paused, false);
    assert.equal(stopped.plays, 0, 'a que a pessoa tinha pausado continua pausada');
    assert.deepEqual(resumeTabMedia(here()), { acted: false, how: 'none' }, 'retomar de novo não faz nada');
  });

  test('a pessoa deu play e pausou de novo por conta própria: a retomada não mexe', () => {
    const el = new FakeMedia(true);
    install({ media: [el] });
    pauseTabMedia(here());
    el.play(); // play da pessoa, na aba
    el.pause(); // e pausa
    assert.deepEqual(resumeTabMedia(here()), { acted: false, how: 'none' });
    assert.equal(el.paused, true);
  });

  test('a página tirou o elemento do documento: não volta a tocar escondido', () => {
    const el = new FakeMedia(true);
    install({ media: [el] });
    pauseTabMedia(here());
    el.isConnected = false;
    assert.deepEqual(resumeTabMedia(here()), { acted: false, how: 'none' });
    assert.equal(el.plays, 0);
  });

  test('nada tocando: pausa sem efeito, retomada sem efeito', () => {
    install({ media: [new FakeMedia(false)] });
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none' });
    assert.deepEqual(resumeTabMedia(here()), { acted: false, how: 'none' });
  });

  test('pausa repetida junta as listas', () => {
    const a = new FakeMedia(true);
    const b = new FakeMedia(false);
    install({ media: [a, b] });
    pauseTabMedia(here());
    b.paused = false; // outra começou a tocar
    pauseTabMedia(here());
    resumeTabMedia(here());
    assert.deepEqual([a.paused, b.paused], [false, false]);
  });

  test('global do site com o mesmo nome (DOM clobbering) não é lida como a lista', () => {
    install({ media: [] });
    const proto = Object.getPrototypeOf(globalThis) as object;
    Object.defineProperty(proto, TAB_MEDIA_KEY, {
      value: { media: new Set([{ paused: true, isConnected: true, play: () => assert.fail('tocou') }]) },
      configurable: true,
    });
    try {
      assert.equal(g[TAB_MEDIA_KEY] !== undefined, true, 'visível pela cadeia de protótipos, como a propriedade nomeada');
      assert.deepEqual(resumeTabMedia(here()), { acted: false, how: 'none' });
    } finally {
      delete (proto as Record<string, unknown>)[TAB_MEDIA_KEY];
    }
  });
});

describe('tab-media: Spotify Web (o botão do player)', () => {
  test('sem mídia no DOM e tocando (mediaSession): clica no play/pause; retoma clicando se ainda parado', () => {
    const button = new FakeButton('Pause');
    const session = { playbackState: 'playing' };
    install({ host: 'open.spotify.com', button, playback: 'playing' });
    (navigator as unknown as { mediaSession: typeof session }).mediaSession = session;
    button.onClick = () => {
      session.playbackState = session.playbackState === 'playing' ? 'paused' : 'playing';
    };
    assert.deepEqual(pauseTabMedia(here()), { acted: true, how: 'spotify' });
    assert.equal(button.clicks, 1);
    assert.deepEqual(resumeTabMedia(here()), { acted: true, how: 'spotify' });
    assert.equal(button.clicks, 2);
    assert.equal(session.playbackState, 'playing');
  });

  test('a pessoa já deu play no Spotify durante a pausa: a retomada não clica (não pausaria de novo)', () => {
    const button = new FakeButton('Pause');
    install({ host: 'open.spotify.com', button, playback: 'playing' });
    pauseTabMedia(here());
    // ainda 'playing' no mediaSession falso: como se a pessoa tivesse dado play
    assert.deepEqual(resumeTabMedia(here()), { acted: false, how: 'none' });
    assert.equal(button.clicks, 1);
  });

  test('a pessoa deu play e pausou de novo depois da nossa pausa: a retomada não dá play', () => {
    const button = new FakeButton('Pause');
    const session = { playbackState: 'playing' };
    install({ host: 'open.spotify.com', button, playback: 'playing' });
    (navigator as unknown as { mediaSession: typeof session }).mediaSession = session;
    assert.deepEqual(pauseTabMedia(here()), { acted: true, how: 'spotify' });
    const [watch] = FakeObserver.all;
    assert.ok(watch, 'observa o rodapé do player');
    assert.deepEqual(watch.target, { id: 'now-playing-bar' });
    assert.equal(watch.options?.subtree, true, 'a subárvore: o botão é re-renderizado');
    watch.fire(); // a mudança da barra antes da nossa pausa pegar: ainda "playing", não conta
    session.playbackState = 'paused';
    watch.fire(); // a nossa pausa pegou
    session.playbackState = 'playing';
    swapButton(new FakeButton('Pause')); // a pessoa deu play: botão novo
    watch.fire();
    assert.equal(watch.target, null, 'viu o play da pessoa: desliga');
    session.playbackState = 'paused'; // e pausou de novo
    assert.deepEqual(resumeTabMedia(here()), { acted: false, how: 'none' });
    assert.equal(button.clicks, 1, 'a retomada não clica');
  });

  test('a nossa pausa segue nossa: barra mudando sem play da pessoa não esquece; a retomada desliga o observador', () => {
    const button = new FakeButton('Pause');
    const session = { playbackState: 'playing' };
    install({ host: 'open.spotify.com', button, playback: 'playing' });
    (navigator as unknown as { mediaSession: typeof session }).mediaSession = session;
    button.onClick = () => {
      session.playbackState = session.playbackState === 'playing' ? 'paused' : 'playing';
    };
    pauseTabMedia(here());
    const [watch] = FakeObserver.all;
    watch.fire();
    watch.fire();
    assert.deepEqual(resumeTabMedia(here()), { acted: true, how: 'spotify' });
    assert.equal(watch.target, null, 'retomou: o observador sai');
  });

  test('sem mediaSession: lê o rótulo do botão ("Pausar" em português)', () => {
    const button = new FakeButton('Pausar');
    install({ host: 'open.spotify.com', button });
    assert.deepEqual(pauseTabMedia(here()), { acted: true, how: 'spotify' });
    const idle = new FakeButton('Tocar');
    install({ host: 'open.spotify.com', button: idle });
    delete g[TAB_MEDIA_KEY];
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none', idle: true },
      'parado: não clica (daria play), e diz que já estava parada (pela pessoa: M3)');
    assert.equal(idle.clicks, 0);
  });

  test('fora do Spotify o botão não conta', () => {
    const button = new FakeButton('Pause');
    install({ host: 'example.com', button, playback: 'playing' });
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none' });
    assert.equal(button.clicks, 0);
  });

  test('com <video> tocando no DOM, o Spotify não precisa do botão', () => {
    const button = new FakeButton('Pause');
    install({ host: 'open.spotify.com', button, playback: 'playing', media: [new FakeMedia(true)] });
    assert.deepEqual(pauseTabMedia(here()), { acted: true, how: 'media' });
    assert.equal(button.clicks, 0);
  });
});

describe('tab-media: a origem conferida dentro da aba', () => {
  test('a aba navegou para outro site entre a checagem e a injeção: não pausa nem retoma nada', () => {
    const el = new FakeMedia(true);
    install({ media: [el], host: 'news.example.com' });
    assert.deepEqual(pauseTabMedia('https://open.spotify.com'), { acted: false, how: 'none' });
    assert.equal(el.pauses, 0);
    assert.equal(Object.hasOwn(globalThis, TAB_MEDIA_KEY), false);
    assert.deepEqual(pauseTabMedia(here()), { acted: true, how: 'media' });
    assert.deepEqual(resumeTabMedia('https://open.spotify.com'), { acted: false, how: 'none' });
    assert.equal(el.plays, 0);
    assert.equal(Object.hasOwn(globalThis, TAB_MEDIA_KEY), true, 'a lista fica para a retomada certa');
  });
});

describe('tab-media: resultado da injeção', () => {
  test('formato conferido', () => {
    assert.deepEqual(parseTabMediaResult({ acted: true, how: 'spotify', x: 1 }), { acted: true, how: 'spotify' });
    for (const bad of [null, undefined, 1, {}, { acted: 'sim', how: 'media' }, { acted: true, how: 'outro' }]) {
      assert.equal(parseTabMediaResult(bad), null);
    }
  });

  test('as funções injetadas são autossuficientes (serializadas pelo executeScript)', () => {
    for (const fn of [pauseTabMedia, resumeTabMedia]) {
      const src = fn.toString();
      assert.ok(src.includes(`'${TAB_MEDIA_KEY}'`) || src.includes(`"${TAB_MEDIA_KEY}"`), 'a chave mora dentro da função');
      assert.equal(/TAB_MEDIA_KEY|parseTabMediaResult/.test(src), false, 'nada de fora');
    }
  });
});

describe('tab-media: a pausa da leitura acha a música já parada pela pessoa (M3)', () => {
  test('playbackState "paused" e nada tocando: idle (não é o plano B)', () => {
    install({ media: [], playback: 'paused' });
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none', idle: true });
  });

  test('mídia do DOM que já tocou e está pausada, nenhuma tocando: idle', () => {
    const el = Object.assign(new FakeMedia(false), { currentTime: 31 });
    install({ media: [el] });
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none', idle: true });
  });

  test('fim de faixa com a próxima vindo (autoplay): NÃO é idle, nem com o playbackState dizendo paused (o plano B emudece)', () => {
    const ended = Object.assign(new FakeMedia(false), { currentTime: 200, ended: true });
    install({ media: [ended], playback: 'paused' });
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none' }, 'só acabou');
    const next = Object.assign(new FakeMedia(false), { currentTime: 0, readyState: 1 });
    install({ media: [ended, next], playback: 'paused' });
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none' }, 'a próxima carregando');
    const seeking = Object.assign(new FakeMedia(false), { currentTime: 40, seeking: true });
    install({ media: [seeking] });
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none' }, 'buscando');
    const mid = Object.assign(new FakeMedia(false), { currentTime: 40 });
    install({ media: [ended, mid], playback: 'paused' });
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none', idle: true }, 'parada no meio: aí sim');
  });

  test('sem elemento com som no documento: o playbackState paused decide', () => {
    const muted = Object.assign(new FakeMedia(false), { currentTime: 31, muted: true });
    install({ media: [muted], playback: 'paused' });
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none', idle: true });
  });

  test('a aba diz que toca, mas não achamos o quê (new Audio() fora do DOM): plano B, sem idle', () => {
    const el = Object.assign(new FakeMedia(false), { currentTime: 31 });
    install({ media: [el], playback: 'playing' });
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none' });
    install({ media: [] });
    assert.deepEqual(pauseTabMedia(here()), { acted: false, how: 'none' }, 'sem nenhum sinal: plano B');
  });

  test('parseTabMediaResult guarda o idle só sem acted', () => {
    assert.deepEqual(parseTabMediaResult({ acted: false, how: 'none', idle: true }), { acted: false, how: 'none', idle: true });
    assert.deepEqual(parseTabMediaResult({ acted: true, how: 'media', idle: true }), { acted: true, how: 'media' });
    assert.deepEqual(parseTabMediaResult({ acted: false, how: 'none', idle: 1 }), { acted: false, how: 'none' });
  });
});
