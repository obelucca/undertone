import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';
import { MUSIC_KEY, MusicHost, READERS_KEY, READER_REPLY_MS, type HostTab, type MusicRecord } from './music-host.ts';
import { MUSIC_BAD_TAB, MUSIC_CAPTURE_FAILED, MUSIC_NO_READER, MUSIC_READER_FAILED } from './music-protocol.ts';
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
  const streamRequests: { targetTabId: number; consumerTabId: number }[] = [];
  let clock = 1000;
  const env = {
    session,
    tabs,
    granted,
    sent,
    injected,
    streamRequests,
    /** Resposta do leitor ao music-stream (padrão: conectou). */
    readerReply: (_cmd: MusicCommand): unknown => ({ ok: true }),
    streamId: async (): Promise<string> => 'stream-1',
    inject: (_func: (origin: string) => unknown): unknown => ({ acted: true, how: 'media' }),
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
      sent.push(cmd);
      return env.readerReply(cmd);
    },
    hasHostPermission: async (pattern) => granted.has(pattern),
    runInTab: async (tabId, func, origin) => {
      injected.push({ tabId, func, origin });
      return env.inject(func);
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
