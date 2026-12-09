import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';
import {
  MUSIC_KEY, MusicHost, PING_MS, READERS_KEY, READER_REPLY_MS, READER_WAKE_MS, SCRIPT_MS, type HostTab, type MusicRecord,
} from './music-host.ts';
import { MUSIC_BAD_TAB, MUSIC_CAPTURE_FAILED, MUSIC_NO_READER, MUSIC_READER_ASLEEP, MUSIC_READER_FAILED, type MusicPing } from './music-protocol.ts';
import { controlInTab, sessionInPage } from './tab-control.ts';
import { pauseTabMedia, resumeTabMedia } from './tab-media.ts';
import type { MusicCommand } from './types.ts';

const READER = 'chrome-extension://abc/reader.html';
const SPOTIFY = 'https://open.spotify.com';

/** Chrome falso: abas, sessão, permissões, tabCapture, a difusão para os leitores e a injeção. */
function setup() {
  const session = new Map<string, unknown>();
  const tabs = new Map<number, HostTab>();
  const granted = new Set<string>();
  const sent: MusicCommand[] = [];
  const injected: { tabId: number; func: (origin: string) => unknown; origin: string }[] = [];
  const scripts: { tabId: number; world: 'MAIN' | 'ISOLATED'; func: (...args: never[]) => unknown; args: unknown[] }[] = [];
  const streamRequests: { targetTabId: number; consumerTabId: number }[] = [];
  const pings: MusicPing[] = [];
  const reloads: number[] = [];
  let clock = 1000;
  const env = {
    session,
    tabs,
    granted,
    sent,
    injected,
    scripts,
    streamRequests,
    pings,
    reloads,
    /** Resposta dos leitores ao ping (padrão: ninguém escutando, o canal não tem destino). */
    pingReply: (_ping: MusicPing): Promise<unknown> => Promise.reject(new Error('Receiving end does not exist.')),
    /** O que a recarga de uma aba faz (padrão: nada). */
    onReload: (_tabId: number): void => {},
    /** Resposta do leitor ao music-stream (padrão: conectou). */
    readerReply: (_cmd: MusicCommand): unknown => ({ ok: true }),
    streamId: async (): Promise<string> => 'stream-1',
    inject: (_func: (origin: string) => unknown): unknown => ({ acted: true, how: 'media' }),
    /** O que as injeções do controle (M3) devolvem: MAIN (sessionInPage) e ISOLATED (controlInTab). */
    script: (world: 'MAIN' | 'ISOLATED', _func: unknown, _args: unknown[]): unknown =>
      world === 'MAIN'
        ? { handled: true, actions: ['play', 'pause', 'nexttrack'] }
        : { result: 'ok', how: 'session', now: { title: 'Faixa', artist: 'Tom', playing: true, can: { playPause: true, previous: false, next: true } } },
    tick(ms = 10) {
      clock += ms;
    },
  };
  const host = new MusicHost({
    session: {
      get: async (key) => (session.has(key) ? { [key]: structuredClone(session.get(key)) } : {}),
      set: async (items) => {
        for (const [k, v] of Object.entries(items)) session.set(k, structuredClone(v));
      },
      remove: async (key) => {
        session.delete(key);
      },
    },
    getTab: async (id) => tabs.get(id) ?? null,
    isReader: (tab) => typeof tab.url === 'string' && tab.url.startsWith(READER),
    getMediaStreamId: async (opts) => {
      streamRequests.push(opts);
      return env.streamId();
    },
    sendToReader: async (cmd) => {
      if (cmd.type === 'music-ping') {
        pings.push(cmd);
        return env.pingReply(cmd);
      }
      sent.push(cmd);
      return env.readerReply(cmd);
    },
    reloadTab: async (tabId) => {
      reloads.push(tabId);
      env.onReload(tabId);
    },
    sleep: async (ms) => {
      clock += ms;
    },
    hasHostPermission: async (pattern) => granted.has(pattern),
    runInTab: async (tabId, func, origin) => {
      injected.push({ tabId, func, origin });
      return env.inject(func);
    },
    runScript: async (tabId, world, func, args) => {
      scripts.push({ tabId, world, func, args });
      return env.script(world, func, args);
    },
    now: () => clock,
  });
  return { host, ...env, env };
}

/** Dois leitores (10 e 11) e a aba do Spotify (7). */
async function withReaders(t: ReturnType<typeof setup>) {
  t.tabs.set(10, { id: 10, url: `${READER}#a`, title: 'Artigo A · Undertone' });
  t.tabs.set(11, { id: 11, url: `${READER}#b`, title: 'Artigo B · Undertone' });
  t.tabs.set(7, { id: 7, url: `${SPOTIFY}/playlist/1`, title: 'Spotify – Web Player' });
  await t.host.handle({ type: 'music-reader' }, 10);
  t.env.tick();
  await t.host.handle({ type: 'music-reader' }, 11);
}

const record = (t: ReturnType<typeof setup>): MusicRecord | undefined => t.session.get(MUSIC_KEY) as MusicRecord | undefined;

describe('MusicHost: conectar', () => {
  test('pede o streamId para o leitor usado por último e entrega a ele { streamId, tabId, origin, title }', async () => {
    const t = setup();
    await withReaders(t);
    const res = await t.host.handle({ type: 'music-connect', tabId: 7 });
    assert.deepEqual(res, { ok: true, music: { tabId: 7, origin: SPOTIFY, title: 'Spotify – Web Player' } });
    assert.deepEqual(t.streamRequests, [{ targetTabId: 7, consumerTabId: 11 }]);
    assert.deepEqual(t.sent, [
      { type: 'music-stream', readerTabId: 11, streamId: 'stream-1', tabId: 7, origin: SPOTIFY, title: 'Spotify – Web Player' },
    ]);
    assert.deepEqual(record(t), { tabId: 7, origin: SPOTIFY, title: 'Spotify – Web Player', readerTabId: 11, paused: false });
  });

  test('o leitor usado por último é o que avisou por último (foco), e o fechado sai da lista', async () => {
    const t = setup();
    await withReaders(t);
    t.env.tick();
    await t.host.handle({ type: 'music-reader' }, 10); // voltou ao A
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    assert.equal(t.streamRequests[0].consumerTabId, 10);
    // A fecha sem o onRemoved ter chegado: cai no B, e o A sai da lista
    t.tabs.delete(10);
    await t.host.handle({ type: 'music-disconnect' });
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    assert.equal(t.streamRequests[1].consumerTabId, 11);
    assert.deepEqual(Object.keys(t.session.get(READERS_KEY) as object), ['11']);
  });

  test('aba que virou outra coisa (não é mais leitor) não é destino', async () => {
    const t = setup();
    await withReaders(t);
    t.tabs.set(11, { id: 11, url: 'https://example.com' });
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    assert.equal(t.streamRequests[0].consumerTabId, 10);
  });

  test('sem leitor aberto: a frase da dica, sem pedir captura', async () => {
    const t = setup();
    t.tabs.set(7, { id: 7, url: SPOTIFY, title: 'S' });
    assert.deepEqual(await t.host.handle({ type: 'music-connect', tabId: 7 }), { ok: false, error: MUSIC_NO_READER });
    assert.equal(t.streamRequests.length, 0);
    assert.deepEqual(await t.host.handle({ type: 'music-status' }), { ok: true, reader: false, music: null });
  });

  test('aba que não serve (chrome://, o próprio leitor, fechada): recusa', async () => {
    const t = setup();
    await withReaders(t);
    t.tabs.set(8, { id: 8, url: 'chrome://settings' });
    for (const tabId of [8, 10, 99]) {
      assert.deepEqual(await t.host.handle({ type: 'music-connect', tabId }), { ok: false, error: MUSIC_BAD_TAB });
    }
    assert.equal(t.streamRequests.length, 0);
  });

  test('tabCapture recusa: frase própria, nada guardado', async () => {
    const t = setup();
    await withReaders(t);
    t.env.streamId = () => Promise.reject(new Error('Extension has not been invoked for the current page'));
    assert.deepEqual(await t.host.handle({ type: 'music-connect', tabId: 7 }), { ok: false, error: MUSIC_CAPTURE_FAILED });
    assert.equal(record(t), undefined);
  });

  test('o leitor não abre a captura (ou não responde): erro, nada guardado', async () => {
    const t = setup();
    await withReaders(t);
    t.env.readerReply = () => ({ ok: false, error: 'O Chrome não deixou capturar o som desta aba.' });
    assert.deepEqual(await t.host.handle({ type: 'music-connect', tabId: 7 }), { ok: false, error: MUSIC_CAPTURE_FAILED });
    assert.equal(t.sent.at(-1)?.type, 'music-stream', 'recusa explícita: o leitor já está em erro, sem "pare"');
    t.env.readerReply = () => undefined;
    assert.deepEqual(await t.host.handle({ type: 'music-connect', tabId: 7 }), { ok: false, error: MUSIC_READER_FAILED });
    assert.equal(record(t), undefined);
  });

  test('o leitor responde depois do prazo: erro, e o "pare" vai a ele (a captura atrasada não fica sem registro)', async (tc: TestContext) => {
    const t = setup();
    await withReaders(t);
    tc.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      t.env.readerReply = (cmd) => (cmd.type === 'music-stream' ? new Promise(() => {}) : { ok: true });
      const pending = t.host.handle({ type: 'music-connect', tabId: 7 });
      for (let i = 0; i < 50 && t.sent.length === 0; i++) await new Promise((r) => setImmediate(r));
      assert.equal(t.sent.length, 1);
      tc.mock.timers.tick(READER_REPLY_MS);
      assert.deepEqual(await pending, { ok: false, error: MUSIC_READER_FAILED });
      assert.deepEqual(t.sent.map((c) => c.type), ['music-stream', 'music-stop']);
      assert.equal(t.sent[1]?.readerTabId, 11);
      assert.equal(record(t), undefined);
    } finally {
      tc.mock.timers.reset();
    }
  });

  test('a mesma aba no mesmo leitor: já conectada, sem segunda captura', async () => {
    const t = setup();
    await withReaders(t);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    const res = await t.host.handle({ type: 'music-connect', tabId: 7 });
    assert.equal((res as { ok: boolean }).ok, true);
    assert.equal(t.streamRequests.length, 1);
  });

  test('outra aba: a anterior pausada por nós é retomada; noutro leitor, ele recebe o "pare"', async () => {
    const t = setup();
    await withReaders(t);
    t.granted.add(`${SPOTIFY}/*`);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    await t.host.handle({ type: 'music-media', action: 'pause' }, 11);
    t.env.tick();
    await t.host.handle({ type: 'music-reader' }, 10); // agora o A é o último
    t.tabs.set(8, { id: 8, url: 'https://music.youtube.com/watch?v=1', title: 'YT Music' });
    t.injected.length = 0;
    await t.host.handle({ type: 'music-connect', tabId: 8 });
    assert.deepEqual(t.injected.map((i) => [i.tabId, i.func]), [[7, resumeTabMedia]]);
    assert.deepEqual(t.sent.slice(1).map((c) => [c.type, c.readerTabId]), [['music-stop', 11], ['music-stream', 10]]);
    assert.equal(record(t)?.tabId, 8);
  });

  test('a mesma aba indo para outro leitor: a anterior sai ANTES do pedido do streamId', async () => {
    const t = setup();
    await withReaders(t);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    t.env.tick();
    await t.host.handle({ type: 'music-reader' }, 10);
    const order: string[] = [];
    t.env.streamId = async () => {
      order.push('streamId');
      return 'stream-2';
    };
    const readerReply = t.env.readerReply;
    t.env.readerReply = (cmd) => {
      order.push(`${cmd.type}:${cmd.readerTabId}`);
      return readerReply(cmd);
    };
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    assert.deepEqual(order, ['music-stop:11', 'streamId', 'music-stream:10']);
  });
});

describe('MusicHost: pausa e retomada na aba', () => {
  async function connected(perm: boolean) {
    const t = setup();
    await withReaders(t);
    if (perm) t.granted.add(`${SPOTIFY}/*`);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    return t;
  }

  test('com a permissão do site: injeta a pausa SÓ na aba da música, e lembra que pausou', async () => {
    const t = await connected(true);
    assert.deepEqual(await t.host.handle({ type: 'music-media', action: 'pause' }, 11), { ok: true, acted: true });
    assert.deepEqual(t.injected.map((i) => [i.tabId, i.func, i.origin]), [[7, pauseTabMedia, SPOTIFY]], 'a origem esperada vai por args');
    assert.equal(record(t)?.paused, true);
    t.env.inject = () => ({ acted: false, how: 'none' });
    assert.deepEqual(await t.host.handle({ type: 'music-media', action: 'resume' }, 11), { ok: true, acted: false });
    assert.equal(t.injected[1].func, resumeTabMedia);
    assert.equal(record(t)?.paused, false);
  });

  test('pausa que não achou mídia (acted: false): não fica marcada como pausada (nada a retomar ao soltar)', async () => {
    const t = await connected(true);
    t.env.inject = () => ({ acted: false, how: 'none' });
    assert.deepEqual(await t.host.handle({ type: 'music-media', action: 'pause' }, 11), { ok: true, acted: false });
    assert.equal(record(t)?.paused, false);
    await t.host.handle({ type: 'music-disconnect' });
    assert.equal(t.injected.length, 1, 'o Desconectar não injeta retomada');
  });

  test('sem a permissão: no-permission, nada injetado (a tela cai no plano B)', async () => {
    const t = await connected(false);
    assert.deepEqual(await t.host.handle({ type: 'music-media', action: 'pause' }, 11), { ok: false, reason: 'no-permission' });
    assert.equal(t.injected.length, 0);
    assert.equal(record(t)?.paused, false);
  });

  test('a aba saiu do site conectado: não injeta (a permissão é do site, não da aba)', async () => {
    const t = await connected(true);
    t.tabs.set(7, { id: 7, url: 'https://evil.example/', title: 'x' });
    assert.deepEqual(await t.host.handle({ type: 'music-media', action: 'pause' }, 11), { ok: false, reason: 'no-permission' });
    assert.equal(t.injected.length, 0);
  });

  test('a injeção falha ou devolve lixo: failed', async () => {
    const t = await connected(true);
    t.env.inject = () => {
      throw new Error('Frame with ID 0 was removed');
    };
    assert.deepEqual(await t.host.handle({ type: 'music-media', action: 'pause' }, 11), { ok: false, reason: 'failed' });
    t.env.inject = () => ({ how: 'x' });
    assert.deepEqual(await t.host.handle({ type: 'music-media', action: 'pause' }, 11), { ok: false, reason: 'failed' });
    assert.equal(record(t)?.paused, false);
  });

  test('pedido de outro leitor (ou sem música): no-music', async () => {
    const t = await connected(true);
    assert.deepEqual(await t.host.handle({ type: 'music-media', action: 'pause' }, 10), { ok: false, reason: 'no-music' });
    assert.deepEqual(await t.host.handle({ type: 'music-media', action: 'pause' }), { ok: false, reason: 'no-music' });
    assert.equal(t.injected.length, 0);
  });
});

describe('MusicHost: fim', () => {
  test('o leitor encerra a captura: retoma o que pausou e esquece a aba', async () => {
    const t = setup();
    await withReaders(t);
    t.granted.add(`${SPOTIFY}/*`);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    await t.host.handle({ type: 'music-media', action: 'pause' }, 11);
    await t.host.handle({ type: 'music-ended', tabId: 7 }, 10); // outro leitor: ignorado
    assert.ok(record(t));
    await t.host.handle({ type: 'music-ended', tabId: 7 }, 11);
    assert.equal(record(t), undefined);
    assert.equal(t.injected.at(-1)?.func, resumeTabMedia);
  });

  test('o leitor fecha (tabs.onRemoved): retoma o que pausou e esquece; o leitor sai da lista', async () => {
    const t = setup();
    await withReaders(t);
    t.granted.add(`${SPOTIFY}/*`);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    await t.host.handle({ type: 'music-media', action: 'pause' }, 11);
    t.tabs.delete(11);
    await t.host.tabRemoved(11);
    assert.equal(record(t), undefined);
    assert.equal(t.injected.at(-1)?.func, resumeTabMedia);
    assert.deepEqual(Object.keys(t.session.get(READERS_KEY) as object), ['10']);
  });

  test('não pausada: fechar o leitor não injeta nada', async () => {
    const t = setup();
    await withReaders(t);
    t.granted.add(`${SPOTIFY}/*`);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    await t.host.tabRemoved(11);
    assert.equal(t.injected.length, 0);
  });

  test('a aba da música fecha: o leitor recebe o "pare"', async () => {
    const t = setup();
    await withReaders(t);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    t.tabs.delete(7);
    await t.host.tabRemoved(7);
    assert.deepEqual(t.sent.at(-1), { type: 'music-stop', readerTabId: 11, gone: true }, 'a tela diz "foi fechada"');
    assert.equal(record(t), undefined);
  });

  test('a aba da música vai para outro site: "pare"; no mesmo site (outra faixa), continua', async () => {
    const t = setup();
    await withReaders(t);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    await t.host.tabUpdated(7, `${SPOTIFY}/album/2`);
    assert.ok(record(t));
    await t.host.tabUpdated(99, 'https://other.com/');
    assert.ok(record(t));
    await t.host.tabUpdated(7, 'https://news.example.com/');
    assert.equal(record(t), undefined);
    assert.deepEqual(t.sent.at(-1), { type: 'music-stop', readerTabId: 11, gone: true });
  });

  test('leitor que recarrega ou sai da reader.html: perde a captura; retoma a mídia e sai da lista', async () => {
    const t = setup();
    await withReaders(t);
    t.granted.add(`${SPOTIFY}/*`);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    await t.host.handle({ type: 'music-media', action: 'pause' }, 11);
    await t.host.tabUpdated(11); // status 'loading', sem URL (não temos a permissão "tabs")
    assert.equal(record(t), undefined);
    assert.equal(t.injected.at(-1)?.func, resumeTabMedia);
    assert.deepEqual(Object.keys(t.session.get(READERS_KEY) as object), ['10']);
  });

  test('sem a permissão "tabs" o Chrome não dá a URL do leitor: a aba que avisou e existe é destino', async () => {
    const t = setup();
    t.tabs.set(10, { id: 10 });
    t.tabs.set(7, { id: 7, url: SPOTIFY, title: 'S' });
    await t.host.handle({ type: 'music-reader' }, 10);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    assert.equal(t.streamRequests[0]?.consumerTabId, 10);
  });

  test('Desconectar no popup: o leitor recebe o "pare" e a mídia pausada é retomada', async () => {
    const t = setup();
    await withReaders(t);
    t.granted.add(`${SPOTIFY}/*`);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    await t.host.handle({ type: 'music-media', action: 'pause' }, 11);
    assert.deepEqual(await t.host.handle({ type: 'music-disconnect' }), { ok: true });
    assert.deepEqual(t.sent.at(-1), { type: 'music-stop', readerTabId: 11 });
    assert.equal(t.injected.at(-1)?.func, resumeTabMedia);
    assert.equal(record(t), undefined);
  });

  test('status: leitor aberto e a música conectada; aba sumida sai do status', async () => {
    const t = setup();
    await withReaders(t);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    assert.deepEqual(await t.host.handle({ type: 'music-status' }), {
      ok: true, reader: true, music: { tabId: 7, origin: SPOTIFY, title: 'Spotify – Web Player' },
    });
    t.tabs.delete(7);
    assert.deepEqual(await t.host.handle({ type: 'music-status' }), { ok: true, reader: true, music: null });
  });

  test('estado guardado corrompido não derruba: vira "sem música"', async () => {
    const t = setup();
    await withReaders(t);
    t.session.set(MUSIC_KEY, { tabId: 'x' });
    assert.deepEqual(await t.host.handle({ type: 'music-status' }), { ok: true, reader: true, music: null });
    assert.deepEqual(await t.host.handle({ type: 'music-media', action: 'pause' }, 11), { ok: false, reason: 'no-music' });
  });
});

/** Um leitor vivo que responde ao ping (em difusão, ou só ao ping para ele) com a aba, o carimbo e a música. */
function answering(tabId: number, usedAt: number, music: string | null = null) {
  return async (ping: MusicPing): Promise<unknown> => {
    if (ping.readerTabId !== undefined && ping.readerTabId !== tabId) throw new Error('The message port closed before a response was received.');
    return { ok: true, tabId, usedAt, music };
  };
}

describe('MusicHost: o leitor some da lista, mas está aberto', () => {
  test('lista com leitor: não pergunta nada (o ping é só para quando a lista falha)', async () => {
    const t = setup();
    await withReaders(t);
    assert.deepEqual(await t.host.handle({ type: 'music-status' }), { ok: true, reader: true, music: null });
    assert.equal(t.pings.length, 0);
  });

  test('sessão limpa (ou aviso perdido): o ping acha o leitor vivo, refaz a lista e a música vai para ele', async () => {
    const t = setup();
    t.tabs.set(10, { id: 10 }); // sem a URL: não temos a permissão "tabs"
    t.tabs.set(7, { id: 7, url: SPOTIFY, title: 'S' });
    t.env.pingReply = answering(10, 900);
    assert.deepEqual(await t.host.handle({ type: 'music-status' }), { ok: true, reader: true, music: null });
    assert.deepEqual(t.pings, [{ type: 'music-ping' }]);
    assert.deepEqual(t.session.get(READERS_KEY), { 10: 900 });
    const res = await t.host.handle({ type: 'music-connect', tabId: 7 });
    assert.equal((res as { ok: boolean }).ok, true);
    assert.equal(t.streamRequests[0]?.consumerTabId, 10);
  });

  test('o mesmo pelo "Usar esta aba como música", sem status antes', async () => {
    const t = setup();
    t.tabs.set(10, { id: 10 });
    t.tabs.set(7, { id: 7, url: SPOTIFY, title: 'S' });
    t.env.pingReply = answering(10, 900);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    assert.equal(t.streamRequests[0]?.consumerTabId, 10);
  });

  test('troca de fragmento (status loading sem documento novo) tira da lista; o ping o devolve', async () => {
    const t = setup();
    await withReaders(t);
    await t.host.tabUpdated(10);
    await t.host.tabUpdated(11);
    assert.deepEqual(t.session.get(READERS_KEY), {});
    t.env.pingReply = answering(11, 1010);
    assert.deepEqual(await t.host.handle({ type: 'music-status' }), { ok: true, reader: true, music: null });
  });

  test('resposta ao ping é validada: lixo, aba inexistente, aba que não é leitor, carimbo do futuro', async () => {
    const t = setup();
    t.tabs.set(7, { id: 7, url: SPOTIFY, title: 'S' });
    t.tabs.set(12, { id: 12 });
    const replies: unknown[] = [
      undefined, null, 'ok', { ok: true }, { ok: true, tabId: -1, usedAt: 1 }, { ok: true, tabId: 12, usedAt: Number.NaN },
      { ok: true, tabId: 12, usedAt: '5' }, { ok: false, tabId: 12, usedAt: 5 },
      { ok: true, tabId: 99, usedAt: 5 }, // aba que não existe
      { ok: true, tabId: 7, usedAt: 5 }, // aba do Spotify: o Chrome dá a URL, e não é a reader.html
    ];
    for (const r of replies) {
      t.env.pingReply = async () => r;
      assert.deepEqual(await t.host.handle({ type: 'music-status' }), { ok: true, reader: false, music: null }, JSON.stringify(r));
    }
    t.env.pingReply = async () => ({ ok: true, tabId: 12, usedAt: 9e15, extra: '<x>' });
    assert.deepEqual(await t.host.handle({ type: 'music-status' }), { ok: true, reader: true, music: null });
    assert.deepEqual(t.session.get(READERS_KEY), { 12: 1000 }, 'carimbo do futuro vira agora');
  });

  test('leitor que não responde (congelado): o status não espera mais que o prazo do ping', async (tc: TestContext) => {
    const t = setup();
    tc.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      t.env.pingReply = () => new Promise(() => {});
      const pending = t.host.handle({ type: 'music-status' });
      for (let i = 0; i < 50 && t.pings.length === 0; i++) await new Promise((r) => setImmediate(r));
      tc.mock.timers.tick(PING_MS);
      assert.deepEqual(await pending, { ok: true, reader: false, music: null });
    } finally {
      tc.mock.timers.reset();
    }
  });

  test('extensão recarregada: sessão vazia e nenhum leitor responde (aba fechada ou morta): sem leitor', async () => {
    const t = setup();
    t.tabs.set(10, { id: 10 }); // a aba ainda na barra, sem ninguém escutando nela
    t.tabs.set(7, { id: 7, url: SPOTIFY, title: 'S' });
    assert.deepEqual(await t.host.handle({ type: 'music-status' }), { ok: true, reader: false, music: null });
    assert.deepEqual(await t.host.handle({ type: 'music-connect', tabId: 7 }), { ok: false, error: MUSIC_NO_READER });
    assert.equal(t.streamRequests.length, 0);
  });

  test('o leitor da música recebe um "loading" mas diz que está com ela (fragmento): a música continua', async () => {
    const t = setup();
    await withReaders(t);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    t.env.pingReply = answering(11, 1010, SPOTIFY);
    await t.host.tabUpdated(11);
    assert.ok(record(t));
    assert.deepEqual(t.pings, [{ type: 'music-ping', readerTabId: 11 }]);
    t.env.pingReply = answering(11, 1010, null); // documento novo, sem a captura
    await t.host.tabUpdated(11);
    assert.equal(record(t), undefined);
  });
});

describe('MusicHost: leitor descartado pelo Chrome (Economia de memória)', () => {
  test('o descarte troca o id (tabs.onReplaced): o carimbo vai para o id novo e o leitor segue no status', async () => {
    const t = setup();
    await withReaders(t);
    t.tabs.delete(11);
    t.tabs.set(12, { id: 12, discarded: true });
    await t.host.tabReplaced(12, 11);
    assert.deepEqual(t.session.get(READERS_KEY), { 10: 1000, 12: 1010 });
    assert.deepEqual(await t.host.handle({ type: 'music-status' }), { ok: true, reader: true, music: null });
    assert.equal(t.pings.length, 0);
  });

  test('conectar a um leitor descartado: recarrega, espera ele escutar e entrega a música a ele', async () => {
    const t = setup();
    await withReaders(t);
    t.tabs.delete(11);
    t.tabs.set(12, { id: 12, discarded: true });
    await t.host.tabReplaced(12, 11);
    let pingsUntilUp = 3;
    t.env.onReload = (id) => t.tabs.set(id, { id });
    t.env.pingReply = async (ping) => {
      if (--pingsUntilUp > 0) throw new Error('Receiving end does not exist.');
      return answering(12, 5)(ping);
    };
    const res = await t.host.handle({ type: 'music-connect', tabId: 7 });
    assert.equal((res as { ok: boolean }).ok, true);
    assert.deepEqual(t.reloads, [12]);
    assert.ok(t.pings.every((p) => p.readerTabId === 12), 'pergunta só ao acordado');
    assert.deepEqual(t.streamRequests, [{ targetTabId: 7, consumerTabId: 12 }]);
    assert.equal(record(t)?.readerTabId, 12);
    // o "loading" da recarga chega depois da conexão: o leitor novo diz que está com a música, e ela fica
    t.env.pingReply = answering(12, 5, SPOTIFY);
    await t.host.tabUpdated(12);
    assert.equal(record(t)?.readerTabId, 12);
  });

  test('o descartado não volta no prazo: frase própria, sem pedir captura', async () => {
    const t = setup();
    t.tabs.set(12, { id: 12, discarded: true });
    t.tabs.set(7, { id: 7, url: SPOTIFY, title: 'S' });
    await t.host.handle({ type: 'music-reader' }, 12);
    const started = Date.now();
    assert.deepEqual(await t.host.handle({ type: 'music-connect', tabId: 7 }), { ok: false, error: MUSIC_READER_ASLEEP });
    assert.ok(Date.now() - started < 1000, 'o prazo corre no relógio falso');
    assert.equal(t.streamRequests.length, 0);
    assert.ok(t.pings.length >= READER_WAKE_MS / 1000, 'perguntou várias vezes');
  });

  test('a recarga do descartado falha: mesma frase', async () => {
    const t = setup();
    t.tabs.set(12, { id: 12, discarded: true });
    t.tabs.set(7, { id: 7, url: SPOTIFY, title: 'S' });
    await t.host.handle({ type: 'music-reader' }, 12);
    t.env.onReload = () => {
      throw new Error('No tab with id: 12.');
    };
    assert.deepEqual(await t.host.handle({ type: 'music-connect', tabId: 7 }), { ok: false, error: MUSIC_READER_ASLEEP });
  });

  test('o leitor da música é descartado: a captura morreu com ele; retoma a mídia e esquece', async () => {
    const t = setup();
    await withReaders(t);
    t.granted.add(`${SPOTIFY}/*`);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    await t.host.handle({ type: 'music-media', action: 'pause' }, 11);
    await t.host.tabReplaced(12, 11);
    assert.equal(record(t), undefined);
    assert.equal(t.injected.at(-1)?.func, resumeTabMedia);
  });

  test('a aba da música troca de id: o leitor recebe o "pare"', async () => {
    const t = setup();
    await withReaders(t);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    await t.host.tabReplaced(8, 7);
    assert.equal(record(t), undefined);
    assert.deepEqual(t.sent.at(-1), { type: 'music-stop', readerTabId: 11, gone: true });
  });

  test('troca de id de outra aba qualquer: nada muda', async () => {
    const t = setup();
    await withReaders(t);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    await t.host.tabReplaced(51, 50);
    assert.ok(record(t));
    assert.deepEqual(t.session.get(READERS_KEY), { 10: 1000, 11: 1010 });
  });
});

describe('MusicHost: o controle do player (M3)', () => {
  async function connected(perm: boolean) {
    const t = setup();
    await withReaders(t);
    if (perm) t.granted.add(`${SPOTIFY}/*`);
    await t.host.handle({ type: 'music-connect', tabId: 7 });
    return t;
  }

  test('music-control: primeiro o MAIN (gancho e handler), depois o isolado com o que o MAIN disse; só na aba da música', async () => {
    const t = await connected(true);
    const res = await t.host.handle({ type: 'music-control', action: 'next' }, 11);
    assert.deepEqual(res, {
      ok: true, result: 'ok', now: { title: 'Faixa', artist: 'Tom', playing: true, can: { playPause: true, previous: false, next: true } },
    });
    assert.deepEqual(t.scripts.map((x) => [x.tabId, x.world, x.func, x.args]), [
      [7, 'MAIN', sessionInPage, [SPOTIFY, 'next']],
      [7, 'ISOLATED', controlInTab, [SPOTIFY, 'next', true, ['play', 'pause', 'nexttrack']]],
    ]);
  });

  test('music-now: o mesmo caminho, com a ação probe (só instala o gancho e lê)', async () => {
    const t = await connected(true);
    await t.host.handle({ type: 'music-now' }, 11);
    assert.deepEqual(t.scripts.map((x) => x.args[1]), ['probe', 'probe']);
  });

  test('o ⏯ da pessoa esquece a pausa da leitura também aqui: soltar a aba não retoma; ⏮ ⏭ não mexem', async () => {
    const t = await connected(true);
    await t.host.handle({ type: 'music-media', action: 'pause' }, 11);
    assert.equal(record(t)?.paused, true);
    await t.host.handle({ type: 'music-control', action: 'next' }, 11);
    assert.equal(record(t)?.paused, true, '⏭ não é play nem pausa da pessoa');
    await t.host.handle({ type: 'music-control', action: 'pause' }, 11);
    assert.equal(record(t)?.paused, false);
    await t.host.handle({ type: 'music-disconnect' });
    assert.deepEqual(t.injected.map((i) => i.func), [pauseTabMedia], 'o Desconectar não retoma o que a pessoa pausou');
  });

  test('sem a permissão do site, ou a aba fora do site: no-permission, nada injetado', async () => {
    const t = await connected(false);
    assert.deepEqual(await t.host.handle({ type: 'music-control', action: 'play' }, 11), { ok: false, reason: 'no-permission' });
    const u = await connected(true);
    u.tabs.set(7, { id: 7, url: 'https://evil.example/', title: 'x' });
    assert.deepEqual(await u.host.handle({ type: 'music-now' }, 11), { ok: false, reason: 'no-permission' });
    assert.equal(t.scripts.length + u.scripts.length, 0);
  });

  test('outro leitor, ou sem aba de leitor: no-music', async () => {
    const t = await connected(true);
    assert.deepEqual(await t.host.handle({ type: 'music-control', action: 'play' }, 10), { ok: false, reason: 'no-music' });
    assert.deepEqual(await t.host.handle({ type: 'music-control', action: 'play' }), { ok: false, reason: 'no-music' });
    assert.equal(t.scripts.length, 0);
  });

  test('o MAIN falha (ou devolve lixo): o isolado roda mesmo assim, com handled false (o plano B)', async () => {
    const t = await connected(true);
    t.env.script = (world) => {
      if (world === 'MAIN') throw new Error('No tab with id');
      return { result: 'ok', how: 'site', now: { title: 'x', artist: '', playing: null, can: {} } };
    };
    const res = await t.host.handle({ type: 'music-control', action: 'play' }, 11);
    assert.equal((res as { ok: boolean }).ok, true);
    assert.deepEqual(t.scripts[1].args, [SPOTIFY, 'play', false, []]);
    t.env.script = (world) => (world === 'MAIN' ? { handled: 'sim', actions: 'tudo' } : { result: 'ok', how: 'media', now: {} });
    await t.host.handle({ type: 'music-control', action: 'pause' }, 11);
    assert.deepEqual(t.scripts[3].args, [SPOTIFY, 'pause', false, []], 'lixo do mundo da página vira "sem handler"');
  });

  test('o isolado falha ou devolve lixo: failed; o adulterado volta limpo', async () => {
    const t = await connected(true);
    t.env.script = (world) => (world === 'MAIN' ? { handled: false, actions: [] } : { result: 'hack' });
    assert.deepEqual(await t.host.handle({ type: 'music-control', action: 'play' }, 11), { ok: false, reason: 'failed' });
    t.env.script = (world) => {
      if (world === 'MAIN') return null;
      throw new Error('Frame removed');
    };
    assert.deepEqual(await t.host.handle({ type: 'music-now' }, 11), { ok: false, reason: 'failed' });
    t.env.script = (world) => (world === 'MAIN' ? null : {
      result: 'ok', how: 'media', now: { title: 'Z'.repeat(5000), artist: ['x'], playing: 'yes', can: { next: 'true', previous: true } },
    });
    const res = await t.host.handle({ type: 'music-now' }, 11) as { ok: true; now: { title: string; artist: string; playing: unknown; can: unknown } };
    assert.equal(res.now.title.length, 200);
    assert.equal(res.now.artist, '');
    assert.equal(res.now.playing, null);
    assert.deepEqual(res.now.can, { playPause: false, previous: true, next: false });
  });

  test('injeção que não volta: failed em SCRIPT_MS; o MAIN atrasado não cai no plano B (seria a ação duas vezes)', async (tc: TestContext) => {
    const t = await connected(true);
    tc.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      t.env.script = () => new Promise(() => {}); // a aba travou
      const p = t.host.handle({ type: 'music-control', action: 'next' }, 11);
      for (let i = 0; i < 50 && t.scripts.length === 0; i++) await new Promise((r) => setImmediate(r));
      tc.mock.timers.tick(SCRIPT_MS);
      assert.deepEqual(await p, { ok: false, reason: 'failed' });
      assert.deepEqual(t.scripts.map((x) => x.world), ['MAIN'], 'o isolado (plano B) não roda depois do MAIN que só demorou');

      t.env.script = (world) => (world === 'MAIN' ? { handled: false, actions: [] } : new Promise(() => {}));
      const q = t.host.handle({ type: 'music-now' }, 11);
      for (let i = 0; i < 50 && t.scripts.length < 3; i++) await new Promise((r) => setImmediate(r));
      tc.mock.timers.tick(SCRIPT_MS);
      assert.deepEqual(await q, { ok: false, reason: 'failed' }, 'o isolado travado também');
    } finally {
      tc.mock.timers.reset();
    }
  });

  test('music-media: a pausa que achou a música parada pela pessoa (idle) volta com idle', async () => {
    const t = await connected(true);
    t.env.inject = () => ({ acted: false, how: 'none', idle: true });
    assert.deepEqual(await t.host.handle({ type: 'music-media', action: 'pause' }, 11), { ok: true, acted: false, idle: true });
    assert.equal(record(t)?.paused, false);
  });
});
