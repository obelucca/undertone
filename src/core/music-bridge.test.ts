import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { announceReader, listenMusicCommands, readerPresence, runtimeMusicBridge, type ReaderRuntime } from './music-bridge.ts';
import type { MusicApi, MusicSource, MusicState } from './types.ts';

const RID = 'abcdefghijklmnop';
const BG = { id: RID, url: `chrome-extension://${RID}/background.js` };

type Listener = (msg: unknown, sender: chrome.runtime.MessageSender, sendResponse: (r: unknown) => void) => boolean | void;

function fakeRuntime(reply: (msg: unknown) => Promise<unknown> = async () => ({ ok: true })) {
  const sent: unknown[] = [];
  const listeners = new Set<Listener>();
  const runtime: ReaderRuntime = {
    id: RID,
    getURL: (p) => `chrome-extension://${RID}/${p}`,
    sendMessage: (msg) => {
      sent.push(msg);
      return reply(msg);
    },
    onMessage: {
      addListener: (fn) => void listeners.add(fn),
      removeListener: (fn) => void listeners.delete(fn),
    },
  };
  /** Entrega uma mensagem aos ouvintes; devolve se algum ficou de responder e a resposta. */
  const deliver = async (msg: unknown, sender: chrome.runtime.MessageSender = BG) => {
    let response: unknown;
    let async = false;
    for (const l of listeners) {
      if (l(msg, sender, (r) => (response = r)) === true) async = true;
    }
    await new Promise((r) => setTimeout(r, 0));
    return { async, response };
  };
  return { runtime, sent, listeners, deliver };
}

class FakeMusic implements MusicApi {
  connects: [string, MusicSource][] = [];
  disconnects = 0;
  gone: boolean[] = [];
  ok = true;
  state: MusicState = { state: 'idle', title: '', origin: '' };
  onState(): () => void {
    return () => {};
  }
  async connect(id: string, src: MusicSource): Promise<boolean> {
    this.connects.push([id, src]);
    if (!this.ok) this.state = { state: 'error', title: '', origin: '', message: 'O Chrome não deixou capturar o som desta aba.' };
    return this.ok;
  }
  setVolume(): void {}
  setDucked(): void {}
  async pause(): Promise<'none'> {
    return 'none';
  }
  async resume(): Promise<'none'> {
    return 'none';
  }
  disconnect(gone = false): void {
    this.gone.push(gone);
    this.disconnects++;
  }
  destroy(): void {}
  nowPlaying = null;
  onNowPlaying(): () => void {
    return () => {};
  }
  async control(): Promise<'ok'> {
    return 'ok';
  }
}

const STREAM = { type: 'music-stream', readerTabId: 4, streamId: 's1', tabId: 7, origin: 'https://open.spotify.com', title: 'Spotify' };

describe('leitor: escuta dos comandos do background', () => {
  test('music-stream para esta aba: conecta e responde ok', async () => {
    const f = fakeRuntime();
    const music = new FakeMusic();
    listenMusicCommands({ music, runtime: f.runtime, tabId: 4 });
    const r = await f.deliver(STREAM);
    assert.equal(r.async, true);
    assert.deepEqual(r.response, { ok: true });
    assert.deepEqual(music.connects, [['s1', { tabId: 7, origin: 'https://open.spotify.com', title: 'Spotify' }]]);
  });

  test('captura recusada: responde com a frase do erro', async () => {
    const f = fakeRuntime();
    const music = new FakeMusic();
    music.ok = false;
    listenMusicCommands({ music, runtime: f.runtime, tabId: 4 });
    const r = await f.deliver(STREAM);
    assert.deepEqual(r.response, { ok: false, error: 'O Chrome não deixou capturar o som desta aba.' });
  });

  test('comando para outro leitor: não responde (o canal fica para o certo)', async () => {
    const f = fakeRuntime();
    const music = new FakeMusic();
    listenMusicCommands({ music, runtime: f.runtime, tabId: 5 });
    const r = await f.deliver(STREAM);
    assert.equal(r.async, false);
    assert.equal(r.response, undefined);
    assert.equal(music.connects.length, 0);
  });

  test('só do background: popup, página de site e outra extensão são ignorados; formato estranho também', async () => {
    const f = fakeRuntime();
    const music = new FakeMusic();
    listenMusicCommands({ music, runtime: f.runtime, tabId: 4 });
    for (const sender of [
      { id: RID, url: `chrome-extension://${RID}/popup.html` },
      { id: RID, url: BG.url, tab: { id: 1 } as chrome.tabs.Tab },
      { id: 'outra', url: BG.url },
    ]) {
      assert.equal((await f.deliver(STREAM, sender)).async, false);
    }
    assert.equal((await f.deliver({ ...STREAM, origin: 'chrome://settings' })).async, false);
    assert.equal(music.connects.length, 0);
  });

  test('music-stop: desconecta; parar de escutar tira o ouvinte', async () => {
    const f = fakeRuntime();
    const music = new FakeMusic();
    const off = listenMusicCommands({ music, runtime: f.runtime, tabId: 4 });
    const r = await f.deliver({ type: 'music-stop', readerTabId: 4 });
    assert.deepEqual(r.response, { ok: true });
    assert.equal(music.disconnects, 1);
    await f.deliver({ type: 'music-stop', readerTabId: 4, gone: true });
    assert.deepEqual(music.gone, [false, true], 'aba sumida: a tela mostra "foi fechada"');
    off();
    assert.equal(f.listeners.size, 0);
  });
});

describe('leitor: a ponte da Music até o background', () => {
  test('media: manda o pedido e devolve a resposta conferida', async () => {
    const f = fakeRuntime(async () => ({ ok: true, acted: true }));
    const bridge = runtimeMusicBridge(f.runtime);
    assert.deepEqual(await bridge.media('pause'), { ok: true, acted: true });
    assert.deepEqual(f.sent, [{ type: 'music-media', action: 'pause' }]);
  });

  test('media: canal caído ou resposta estranha viram falha, sem rejeitar', async () => {
    const down = runtimeMusicBridge(fakeRuntime(() => Promise.reject(new Error('Extension context invalidated.'))).runtime);
    assert.deepEqual(await down.media('resume'), { ok: false, reason: 'failed' });
    const weird = runtimeMusicBridge(fakeRuntime(async () => 'x').runtime);
    assert.deepEqual(await weird.media('pause'), { ok: false, reason: 'failed' });
  });

  test('control e now (M3): mandam o pedido e devolvem a resposta conferida; canal caído vira falha', async () => {
    const now = { title: 'Faixa', artist: 'Tom', playing: true, can: { playPause: true, previous: true, next: false } };
    const f = fakeRuntime(async () => ({ ok: true, result: 'ok', now: { ...now, evil: '<x>' } }));
    const bridge = runtimeMusicBridge(f.runtime);
    assert.deepEqual(await bridge.control('next'), { ok: true, result: 'ok', now });
    assert.deepEqual(await bridge.now(), { ok: true, result: 'ok', now });
    assert.deepEqual(f.sent, [{ type: 'music-control', action: 'next' }, { type: 'music-now' }]);
    const down = runtimeMusicBridge(fakeRuntime(() => Promise.reject(new Error('Extension context invalidated.'))).runtime);
    assert.deepEqual(await down.control('play'), { ok: false, reason: 'failed' });
    assert.deepEqual(await down.now(), { ok: false, reason: 'failed' });
    const weird = runtimeMusicBridge(fakeRuntime(async () => ({ ok: true, result: 'ok' })).runtime);
    assert.deepEqual(await weird.control('pause'), { ok: false, reason: 'failed' });
  });

  test('ended e o aviso "fui usado": mandam e engolem a rejeição', async () => {
    const f = fakeRuntime(() => Promise.reject(new Error('sem background')));
    runtimeMusicBridge(f.runtime).ended(7);
    announceReader(f.runtime);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(f.sent, [{ type: 'music-ended', tabId: 7 }, { type: 'music-reader' }]);
  });
});

describe('leitor: o ping do background ("quem está aí?")', () => {
  test('em difusão: responde com a aba, o carimbo de uso e a música que toca aqui', async () => {
    const f = fakeRuntime();
    const music = new FakeMusic();
    listenMusicCommands({ music, runtime: f.runtime, tabId: 4, usedAt: () => 1234 });
    let r = await f.deliver({ type: 'music-ping' });
    assert.deepEqual(r.response, { ok: true, tabId: 4, usedAt: 1234, music: null });
    music.state = { state: 'connected', title: 'S', origin: 'https://open.spotify.com' };
    r = await f.deliver({ type: 'music-ping', readerTabId: 4 });
    assert.deepEqual(r.response, { ok: true, tabId: 4, usedAt: 1234, music: 'https://open.spotify.com' });
    assert.equal(music.connects.length, 0);
  });

  test('ping para outro leitor, de quem não é o background ou malformado: não responde', async () => {
    const f = fakeRuntime();
    listenMusicCommands({ music: new FakeMusic(), runtime: f.runtime, tabId: 4 });
    assert.equal((await f.deliver({ type: 'music-ping', readerTabId: 5 })).response, undefined);
    assert.equal((await f.deliver({ type: 'music-ping', readerTabId: 'x' })).response, undefined);
    assert.equal((await f.deliver({ type: 'music-ping' }, { id: RID, url: `chrome-extension://${RID}/popup.html` })).response, undefined);
    assert.equal((await f.deliver({ type: 'music-ping' }, { id: RID, url: BG.url, tab: { id: 1 } as chrome.tabs.Tab })).response, undefined);
  });

  test('sem o carimbo passado: responde 0', async () => {
    const f = fakeRuntime();
    listenMusicCommands({ music: new FakeMusic(), runtime: f.runtime, tabId: 4 });
    assert.deepEqual((await f.deliver({ type: 'music-ping' })).response, { ok: true, tabId: 4, usedAt: 0, music: null });
  });

  test('readerPresence: o aviso "fui usado" grava o carimbo que o ping devolve', async () => {
    const f = fakeRuntime();
    let clock = 50;
    const p = readerPresence(f.runtime, () => clock);
    assert.equal(p.usedAt(), 0);
    p.announce();
    clock = 80;
    assert.equal(p.usedAt(), 50);
    p.announce();
    assert.equal(p.usedAt(), 80);
    assert.deepEqual(f.sent, [{ type: 'music-reader' }, { type: 'music-reader' }]);
  });
});
