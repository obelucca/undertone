// As funções do controle do player (M3) rodam aqui contra uma aba falsa: document, location e navigator do
// globalThis trocados durante cada teste. Elas são SERIALIZADAS pelo executeScript, então os testes rodam a
// cópia recriada do texto delas (`fresh`): qualquer referência de fora quebraria aqui como quebraria na aba.
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import {
  SESSION_ACTIONS, controlInTab, parseCan, parseControlResult, parseSessionResult, parseTabNow, sessionInPage,
} from './tab-control.ts';
import { TAB_MEDIA_KEY } from './tab-media.ts';

/** A função recriada do próprio texto, como o executeScript faz (sem o escopo do módulo). */
function fresh<F extends (...args: never[]) => unknown>(fn: F): F {
  return new Function(`return (${fn.toString()})`)() as F;
}
const session = fresh(sessionInPage);
const control = fresh(controlInTab);

class FakeMedia {
  paused: boolean;
  ended = false;
  muted = false;
  volume = 1;
  readyState = 4;
  seeking = false;
  currentTime = 0;
  currentSrc = 'https://example.com/a.mp3';
  src = 'https://example.com/a.mp3';
  plays = 0;
  pauses = 0;
  constructor(playing: boolean, time = 0) {
    this.paused = !playing;
    this.currentTime = time;
  }
  play(): Promise<void> {
    this.plays++;
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.pauses++;
    this.paused = true;
  }
}

class FakeButton {
  clicks = 0;
  label: string;
  attrs = new Map<string, string>();
  constructor(label = '') {
    this.label = label;
  }
  getAttribute(name: string): string | null {
    if (name === 'aria-label') return this.label;
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  click(): void {
    this.clicks++;
  }
}

/** O mediaSession do navegador: o setActionHandler do protótipo registra (é o que o Chrome guarda). */
class FakeSession {
  metadata: unknown = null;
  playbackState: string = 'none';
  registered = new Map<string, unknown>();
  originalCalls = 0;
  setActionHandler(name: string, handler: unknown): void {
    this.originalCalls++;
    if (handler === null) this.registered.delete(name);
    else this.registered.set(name, handler);
  }
}

const g = globalThis as unknown as Record<string, unknown>;
const saved = new Map<string, PropertyDescriptor | undefined>();

interface Env {
  host?: string;
  media?: FakeMedia[];
  buttons?: Record<string, FakeButton>;
  title?: string;
  /** null: sem mediaSession. */
  session?: FakeSession | null;
}

function install(env: Env = {}): { ms: FakeSession | null; origin: string } {
  const set = (name: string, value: unknown): void => {
    if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  const media = env.media ?? [];
  const buttons = env.buttons ?? {};
  const host = env.host ?? 'example.com';
  set('document', {
    title: env.title ?? 'Aba da música',
    querySelectorAll: (sel: string) => (sel === 'audio, video' ? media : []),
    querySelector: (sel: string) => buttons[sel] ?? null,
  });
  set('location', { hostname: host, origin: `https://${host}` });
  const ms = env.session === undefined ? new FakeSession() : env.session;
  set('navigator', { mediaSession: ms ?? undefined });
  return { ms, origin: `https://${host}` };
}

afterEach(() => {
  for (const [name, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete g[name];
  }
  saved.clear();
  delete g[TAB_MEDIA_KEY];
});

const SPOTIFY = {
  back: '[data-testid="control-button-skip-back"]',
  pp: '[data-testid="control-button-playpause"]',
  fwd: '[data-testid="control-button-skip-forward"]',
};

type Reply = { result: string; how: string; now: { title: string; artist: string; playing: boolean | null; can: Record<string, boolean> } };

describe('tab-control: o gancho do mediaSession (mundo MAIN)', () => {
  test('guarda os handlers registrados depois do gancho, e o registro do site segue para o navegador', () => {
    const { ms, origin } = install();
    assert.deepEqual(session(origin, 'probe'), { handled: false, actions: [] }, 'nada registrado depois do gancho ainda');
    const calls: unknown[] = [];
    const page = ms as unknown as { setActionHandler(n: string, h: unknown): void };
    page.setActionHandler('nexttrack', (d: unknown) => void calls.push(d));
    page.setActionHandler('play', () => {});
    assert.equal(ms?.registered.size, 2, 'o original do navegador recebeu os dois');
    const r = session(origin, 'next') as { handled: boolean; actions: string[] };
    assert.equal(r.handled, true);
    assert.deepEqual(calls, [{ action: 'nexttrack' }], 'o handler do site, com { action }');
    assert.deepEqual([...r.actions].sort(), ['nexttrack', 'play']);
  });

  test('cada ação chama o handler certo: play, pause, previoustrack, nexttrack', () => {
    const { ms, origin } = install();
    session(origin, 'probe');
    const got: string[] = [];
    const page = ms as unknown as { setActionHandler(n: string, h: unknown): void };
    for (const a of SESSION_ACTIONS) page.setActionHandler(a, (d: { action: string }) => void got.push(d.action));
    for (const a of ['play', 'pause', 'previous', 'next']) assert.equal((session(origin, a) as { handled: boolean }).handled, true, a);
    assert.deepEqual(got, ['play', 'pause', 'previoustrack', 'nexttrack']);
    assert.equal((session(origin, 'probe') as { handled: boolean }).handled, false, 'probe só lê');
    assert.equal((session(origin, 'seekto') as { handled: boolean }).handled, false, 'ação desconhecida não chama nada');
  });

  test('handler removido (null) sai; handler que quebra não conta como feito', () => {
    const { ms, origin } = install();
    session(origin, 'probe');
    const page = ms as unknown as { setActionHandler(n: string, h: unknown): void };
    page.setActionHandler('nexttrack', () => {});
    page.setActionHandler('nexttrack', null);
    assert.equal((session(origin, 'next') as { handled: boolean }).handled, false);
    page.setActionHandler('pause', () => {
      throw new Error('quebrou');
    });
    assert.equal((session(origin, 'pause') as { handled: boolean }).handled, false, 'o plano B tenta');
    page.setActionHandler('play', () => Promise.reject(new Error('async')));
    assert.equal((session(origin, 'play') as { handled: boolean }).handled, true, 'a promessa rejeitada é engolida');
  });

  test('o gancho entra uma vez por documento (injeções repetidas não embrulham de novo)', () => {
    const { ms, origin } = install();
    session(origin, 'probe');
    session(origin, 'probe');
    session(origin, 'probe');
    const page = ms as unknown as { setActionHandler(n: string, h: unknown): void };
    page.setActionHandler('play', () => {});
    assert.equal(ms?.originalCalls, 1, 'o original foi chamado uma vez, não três');
  });

  test('Map forjado pela página com iterador sem fim: no máximo 16 passos, só strings, sem travar', () => {
    const { ms, origin } = install();
    let steps = 0;
    class Evil extends Map<string, unknown> {
      override keys(): MapIterator<string> {
        const it = {
          next: () => {
            steps++;
            return { done: false, value: steps % 2 ? 'nexttrack' : (42 as unknown as string) };
          },
          [Symbol.iterator]() {
            return it;
          },
        };
        return it as unknown as MapIterator<string>;
      }
    }
    Object.defineProperty(ms, Symbol.for('undertone.mediaSession.handlers'), { value: new Evil(), configurable: true });
    const r = session(origin, 'probe') as { handled: boolean; actions: unknown[] };
    assert.equal(steps, 16);
    assert.ok(r.actions.length <= 16);
    assert.ok(r.actions.every((a) => a === 'nexttrack'));
    const broken = new Map<string, unknown>();
    broken.keys = () => {
      throw new Error('hostil');
    };
    Object.defineProperty(ms, Symbol.for('undertone.mediaSession.handlers'), { value: broken, configurable: true });
    assert.deepEqual(session(origin, 'probe'), { handled: false, actions: [] });
  });

  test('a aba navegou para outra origem: não instala nem chama nada', () => {
    const { ms } = install();
    assert.equal(session('https://open.spotify.com', 'next'), null);
    const page = ms as unknown as { setActionHandler: unknown };
    assert.equal(Object.hasOwn(page as object, 'setActionHandler'), false, 'sem gancho');
  });

  test('sem mediaSession: nada a fazer, sem erro', () => {
    const { origin } = install({ session: null });
    assert.deepEqual(session(origin, 'play'), { handled: false, actions: [] });
  });
});

describe('tab-control: o plano B por site e genérico (mundo isolado)', () => {
  test('com o handler do site (handled), não clica em nada nem mexe na mídia', () => {
    const fwd = new FakeButton();
    const el = new FakeMedia(true);
    const { origin } = install({ host: 'open.spotify.com', buttons: { [SPOTIFY.fwd]: fwd }, media: [el] });
    const r = control(origin, 'next', true, ['nexttrack']) as Reply;
    assert.equal(r.result, 'ok');
    assert.equal(r.how, 'session');
    assert.equal(fwd.clicks, 0);
  });

  test('Spotify Web: ⏮ e ⏭ pelos botões do rodapé; ⏯ só clica se o estado é o outro', () => {
    const back = new FakeButton();
    const fwd = new FakeButton();
    const pp = new FakeButton('Pause');
    const { origin, ms } = install({ host: 'open.spotify.com', buttons: { [SPOTIFY.back]: back, [SPOTIFY.fwd]: fwd, [SPOTIFY.pp]: pp } });
    assert.equal((control(origin, 'next', false, []) as Reply).how, 'site');
    assert.equal(fwd.clicks, 1);
    control(origin, 'previous', false, []);
    assert.equal(back.clicks, 1);
    control(origin, 'play', false, []); // o rótulo "Pause": já toca
    assert.equal(pp.clicks, 0, 'play com a música tocando não clica (pausaria)');
    control(origin, 'pause', false, []);
    assert.equal(pp.clicks, 1);
    if (ms) ms.playbackState = 'paused';
    control(origin, 'pause', false, []);
    assert.equal(pp.clicks, 1, 'parada: a pausa não clica (tocaria)');
    control(origin, 'play', false, []);
    assert.equal(pp.clicks, 2);
    const r = control(origin, 'probe', false, []) as Reply;
    assert.deepEqual(r.now.can, { playPause: true, previous: true, next: true });
  });

  test('botão desabilitado (fim da fila) não conta', () => {
    const fwd = new FakeButton();
    fwd.attrs.set('aria-disabled', 'true');
    const { origin } = install({ host: 'open.spotify.com', buttons: { [SPOTIFY.fwd]: fwd } });
    const r = control(origin, 'next', false, []) as Reply;
    assert.equal(r.result, 'unsupported');
    assert.equal(fwd.clicks, 0);
    assert.equal(r.now.can.next, false);
  });

  test('YouTube: ⏭ pelo botão do player; ⏮ volta ao início do vídeo', () => {
    const next = new FakeButton();
    const video = new FakeMedia(true, 83);
    const { origin } = install({ host: 'www.youtube.com', buttons: { '.ytp-next-button': next }, media: [video] });
    control(origin, 'next', false, []);
    assert.equal(next.clicks, 1);
    const r = control(origin, 'previous', false, []) as Reply;
    assert.equal(r.how, 'media');
    assert.equal(video.currentTime, 0);
  });

  test('YouTube Music: ⏮ e ⏭ da barra do player', () => {
    const prev = new FakeButton();
    const next = new FakeButton();
    const { origin } = install({
      host: 'music.youtube.com',
      buttons: { 'ytmusic-player-bar .previous-button': prev, 'ytmusic-player-bar .next-button': next },
    });
    control(origin, 'previous', false, []);
    control(origin, 'next', false, []);
    assert.deepEqual([prev.clicks, next.clicks], [1, 1]);
  });

  test('genérico: ⏯ pelo elemento de mídia, ⏮ volta ao início, ⏭ sem como', () => {
    const el = new FakeMedia(true, 40);
    const { origin } = install({ media: [el] });
    assert.equal((control(origin, 'pause', false, []) as Reply).how, 'media');
    assert.equal(el.paused, true);
    assert.equal((control(origin, 'play', false, []) as Reply).result, 'ok');
    assert.equal(el.paused, false);
    control(origin, 'previous', false, []);
    assert.equal(el.currentTime, 0);
    const r = control(origin, 'next', false, []) as Reply;
    assert.equal(r.result, 'unsupported');
    assert.deepEqual(r.now.can, { playPause: true, previous: true, next: false }, '⏭ desabilitado no genérico');
  });

  test('sem mídia, sem botão e sem handler: unsupported', () => {
    const { origin } = install({ session: null });
    for (const a of ['play', 'previous', 'next']) assert.equal((control(origin, a, false, []) as Reply).result, 'unsupported', a);
    const r = control(origin, 'probe', false, []) as Reply;
    assert.deepEqual(r.now.can, { playPause: false, previous: false, next: false });
    assert.equal(r.now.playing, null, 'sem como saber');
  });

  test('o handler registrado também liga o "pode": ⏭ sem botão, mas com nexttrack', () => {
    const { origin } = install();
    const r = control(origin, 'probe', false, ['nexttrack', 'previoustrack']) as Reply;
    assert.deepEqual(r.now.can, { playPause: false, previous: true, next: true });
    assert.deepEqual((control(origin, 'probe', false, 'lixo') as Reply).now.can, { playPause: false, previous: false, next: false });
  });

  test('o ⏯ da pessoa esquece a pausa da leitura guardada na aba (e desliga o observador); ⏮ ⏭ não', () => {
    const { origin } = install({ media: [new FakeMedia(false, 10)] });
    let disconnected = 0;
    const hold = () => ({ media: new Set(), spotify: true, watch: { disconnect: () => void disconnected++ } });
    g[TAB_MEDIA_KEY] = hold();
    control(origin, 'previous', false, []);
    assert.equal(Object.hasOwn(globalThis, TAB_MEDIA_KEY), true, '⏮ não mexe na pausa da leitura');
    install({ media: [] }); // sem como tocar: o play não chega ao player
    assert.equal((control(origin, 'play', false, []) as Reply).result, 'unsupported');
    assert.equal(Object.hasOwn(globalThis, TAB_MEDIA_KEY), true, 'play que não chegou: a pausa da leitura continua valendo');
    install({ media: [new FakeMedia(false, 10)] });
    control(origin, 'play', false, []);
    assert.equal(Object.hasOwn(globalThis, TAB_MEDIA_KEY), false);
    assert.equal(disconnected, 1);
    g[TAB_MEDIA_KEY] = hold();
    control(origin, 'pause', false, []);
    assert.equal(Object.hasOwn(globalThis, TAB_MEDIA_KEY), false);
  });

  test('a aba navegou para outra origem: não toca em nada', () => {
    const el = new FakeMedia(true);
    install({ media: [el] });
    assert.equal(control('https://open.spotify.com', 'pause', false, []), null);
    assert.equal(el.pauses, 0);
  });
});

describe('tab-control: o que toca agora', () => {
  test('título e artista do mediaSession.metadata; o estado do playbackState', () => {
    const ms = new FakeSession();
    ms.metadata = { title: 'Clair de Lune', artist: 'Debussy', artwork: [{ src: 'https://evil.example/x.png' }] };
    ms.playbackState = 'playing';
    const { origin } = install({ session: ms });
    const r = control(origin, 'probe', false, []) as Reply;
    assert.deepEqual(r.now, { title: 'Clair de Lune', artist: 'Debussy', playing: true, can: { playPause: false, previous: false, next: false } });
    assert.equal(JSON.stringify(r).includes('evil'), false, 'a capa não é lida');
  });

  test('sem metadata: o título da aba; sem playbackState: o estado da mídia', () => {
    const { origin } = install({ title: 'Lo-fi para ler - YouTube', media: [new FakeMedia(false, 12)] });
    const r = control(origin, 'probe', false, []) as Reply;
    assert.equal(r.now.title, 'Lo-fi para ler - YouTube');
    assert.equal(r.now.artist, '');
    assert.equal(r.now.playing, false, 'parada depois de tocar');
  });

  test('metadata adulterada: strings enormes cortadas, controle e direção viram espaço, tipos errados viram vazio', () => {
    const ms = new FakeSession();
    const rlo = String.fromCharCode(0x202e);
    const zw = String.fromCharCode(0x200b);
    const nul = String.fromCharCode(0);
    ms.metadata = { title: `${'A'.repeat(5000)}`, artist: `Ar${rlo}tista${zw}\n${nul}<b>x</b>` };
    const { origin } = install({ session: ms });
    const r = control(origin, 'probe', false, []) as Reply;
    assert.equal(r.now.title.length, 200);
    assert.equal(r.now.artist, 'Ar tista <b>x</b>', 'HTML fica texto (a tela só usa textContent)');
    ms.metadata = { title: 42, artist: { toString: () => 'obj' } };
    const r2 = control(origin, 'probe', false, []) as Reply;
    assert.equal(r2.now.title, 'Aba da música', 'título que não é string: o da aba');
    assert.equal(r2.now.artist, '');
    ms.metadata = {
      get title(): string {
        throw new Error('getter hostil');
      },
    };
    assert.equal((control(origin, 'probe', false, []) as Reply).now.title, 'Aba da música');
  });

  test('elemento com som manda mais que o playbackState; acabado ou carregando não é "parado"', () => {
    const ms = new FakeSession();
    ms.playbackState = 'paused';
    install({ session: ms, media: [new FakeMedia(true, 3)] });
    assert.equal((control('https://example.com', 'probe', false, []) as Reply).now.playing, true, 'o site esqueceu de dizer playing');
    ms.playbackState = 'playing';
    install({ session: ms, media: [new FakeMedia(false, 40)] });
    assert.equal((control('https://example.com', 'probe', false, []) as Reply).now.playing, false, 'parado no meio, com dados');
    const mutedPlaying = Object.assign(new FakeMedia(true, 3), { muted: true });
    install({ session: ms, media: [mutedPlaying, new FakeMedia(false, 40)] });
    assert.equal((control('https://example.com', 'probe', false, []) as Reply).now.playing, false, 'vídeo mudo de fundo não conta');

    // Fim de faixa e a próxima carregando (autoplay): o elemento não decide; fica o mediaSession, ou "não sei".
    const ended = Object.assign(new FakeMedia(false, 200), { ended: true });
    const loading = Object.assign(new FakeMedia(false, 0), { readyState: 1 });
    const seeking = Object.assign(new FakeMedia(false, 50), { seeking: true });
    install({ session: null, media: [ended, loading, seeking] });
    assert.equal((control('https://example.com', 'probe', false, []) as Reply).now.playing, null);
    ms.playbackState = 'playing';
    install({ session: ms, media: [ended, loading] });
    assert.equal((control('https://example.com', 'probe', false, []) as Reply).now.playing, true);
  });

  test('artista igual ao título não se repete', () => {
    const ms = new FakeSession();
    ms.metadata = { title: 'Rádio', artist: 'Rádio' };
    const { origin } = install({ session: ms });
    assert.equal((control(origin, 'probe', false, []) as Reply).now.artist, '');
  });
});

describe('tab-control: o que volta das injeções é conferido', () => {
  test('parseSessionResult: só o booleano e as ações conhecidas', () => {
    assert.deepEqual(parseSessionResult({ handled: true, actions: ['nexttrack', 'seekto', 7, 'play'], x: 1 }), { handled: true, actions: ['play', 'nexttrack'] });
    assert.deepEqual(parseSessionResult({ handled: false, actions: 'nexttrack' }), { handled: false, actions: [] });
    for (const bad of [null, undefined, 'x', [], { handled: 'true' }]) assert.equal(parseSessionResult(bad), null);
  });

  test('parseControlResult e parseTabNow: tipos errados, campos a mais e textos sujos', () => {
    const tab = String.fromCharCode(9);
    const r = parseControlResult({
      result: 'ok', how: 'hack', extra: '<script>',
      now: { title: `  Faixa${tab}1  `, artist: 99, playing: 'yes', can: { playPause: 1, previous: true, next: 'true' } },
    });
    assert.deepEqual(r, { result: 'ok', how: 'none', now: { title: 'Faixa 1', artist: '', playing: null, can: { playPause: false, previous: true, next: false } } });
    for (const bad of [null, {}, { result: 'talvez', now: {} }, { result: 'ok' }, { result: 'ok', now: 'x' }]) {
      assert.equal(parseControlResult(bad), null);
    }
    assert.deepEqual(parseCan(null), { playPause: false, previous: false, next: false });
    assert.equal(parseTabNow([]), null);
  });

  test('as funções injetadas não dependem do módulo (serializáveis)', () => {
    for (const fn of [sessionInPage, controlInTab]) {
      const src = fn.toString();
      assert.equal(/cleanNowText|SESSION_ACTIONS|parse[A-Z]|TAB_MEDIA_KEY/.test(src), false, fn.name);
    }
    assert.ok(controlInTab.toString().includes(`'${TAB_MEDIA_KEY}'`), 'a chave da pausa da leitura mora dentro da função');
  });
});
