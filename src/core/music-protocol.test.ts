import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  MAX_MUSIC_TITLE_CHARS, MAX_STREAM_ID_CHARS, isBackgroundSender, isOrigin, isReaderSender, originOf, originPattern,
  parseMediaResult, parseMusicCommand, parseMusicPing, parseMusicPong, parseMusicRequest, parseMusicSource, parseMusicStatus, pickReader, requestFrom,
  siteName,
} from './music-protocol.ts';

const RID = 'abcdefghijklmnop';
const READER = `chrome-extension://${RID}/reader.html`;
const BG = `chrome-extension://${RID}/background.js`;

describe('música: pedidos ao background', () => {
  test('formatos válidos viram cópias limpas (propriedade a mais não atravessa)', () => {
    assert.deepEqual(parseMusicRequest({ type: 'music-status', x: 1 }), { type: 'music-status' });
    assert.deepEqual(parseMusicRequest({ type: 'music-connect', tabId: 4, evil: true }), { type: 'music-connect', tabId: 4 });
    assert.deepEqual(parseMusicRequest({ type: 'music-disconnect' }), { type: 'music-disconnect' });
    assert.deepEqual(parseMusicRequest({ type: 'music-reader' }), { type: 'music-reader' });
    assert.deepEqual(parseMusicRequest({ type: 'music-media', action: 'pause' }), { type: 'music-media', action: 'pause' });
    assert.deepEqual(parseMusicRequest({ type: 'music-media', action: 'resume' }), { type: 'music-media', action: 'resume' });
    assert.deepEqual(parseMusicRequest({ type: 'music-ended', tabId: 0 }), { type: 'music-ended', tabId: 0 });
  });

  test('formato estranho: null', () => {
    for (const bad of [
      null, undefined, 'music-status', [], {}, { type: 'open-reader', tabId: 1 }, { type: 'music-connect' },
      { type: 'music-connect', tabId: -1 }, { type: 'music-connect', tabId: 1.5 }, { type: 'music-connect', tabId: '3' },
      { type: 'music-media', action: 'stop' }, { type: 'music-media' }, { type: 'music-ended', tabId: null },
      { type: 'music-stream', readerTabId: 1 },
    ]) {
      assert.equal(parseMusicRequest(bad), null, JSON.stringify(bad));
    }
  });

  test('remetente de cada pedido: popup conecta, desconecta e consulta; leitor avisa, pausa e encerra', () => {
    assert.equal(requestFrom({ type: 'music-status' }), 'popup');
    assert.equal(requestFrom({ type: 'music-connect', tabId: 1 }), 'popup');
    assert.equal(requestFrom({ type: 'music-disconnect' }), 'popup');
    assert.equal(requestFrom({ type: 'music-reader' }), 'reader');
    assert.equal(requestFrom({ type: 'music-media', action: 'pause' }), 'reader');
    assert.equal(requestFrom({ type: 'music-ended', tabId: 1 }), 'reader');
  });

  test('leitor: a extensão, numa aba, quadro principal, na reader.html', () => {
    const tab = { id: 3 } as chrome.tabs.Tab;
    assert.equal(isReaderSender({ id: RID, tab, frameId: 0, url: `${READER}#abc` }, RID, READER), true);
    assert.equal(isReaderSender({ id: 'outra', tab, frameId: 0, url: `${READER}#abc` }, RID, READER), false);
    assert.equal(isReaderSender({ id: RID, frameId: 0, url: READER }, RID, READER), false, 'sem aba (popup)');
    assert.equal(isReaderSender({ id: RID, tab, frameId: 2, url: READER }, RID, READER), false, 'iframe');
    assert.equal(isReaderSender({ id: RID, tab, frameId: 0, url: `chrome-extension://${RID}/popup.html` }, RID, READER), false);
    assert.equal(isReaderSender({ id: RID, tab, frameId: 0, url: 'https://evil.com/reader.html' }, RID, READER), false);
    assert.equal(isReaderSender({ id: '', tab, url: READER }, '', READER), false);
  });

  test('background: a extensão, sem aba, da URL do background.js', () => {
    assert.equal(isBackgroundSender({ id: RID, url: BG }, RID, BG), true);
    assert.equal(isBackgroundSender({ id: RID, url: READER }, RID, BG), false);
    assert.equal(isBackgroundSender({ id: RID, url: BG, tab: { id: 1 } as chrome.tabs.Tab }, RID, BG), false);
    assert.equal(isBackgroundSender({ id: 'outra', url: BG }, RID, BG), false);
  });
});

describe('música: comandos ao leitor e respostas', () => {
  const stream = { type: 'music-stream', readerTabId: 2, streamId: 'abc', tabId: 7, origin: 'https://open.spotify.com', title: 'Spotify' };

  test('music-stream e music-stop válidos', () => {
    assert.deepEqual(parseMusicCommand({ ...stream, extra: 1 }), stream);
    assert.deepEqual(parseMusicCommand({ type: 'music-stop', readerTabId: 2 }), { type: 'music-stop', readerTabId: 2 });
    assert.deepEqual(parseMusicCommand({ type: 'music-stop', readerTabId: 2, gone: true }), { type: 'music-stop', readerTabId: 2, gone: true });
    assert.deepEqual(parseMusicCommand({ type: 'music-stop', readerTabId: 2, gone: 'sim' }), { type: 'music-stop', readerTabId: 2 });
    const long = parseMusicCommand({ ...stream, title: 'x'.repeat(MAX_MUSIC_TITLE_CHARS + 50) });
    assert.equal(long?.type === 'music-stream' && long.title.length, MAX_MUSIC_TITLE_CHARS);
  });

  test('music-stream inválido: null', () => {
    for (const over of [
      { readerTabId: -1 }, { streamId: '' }, { streamId: 'x'.repeat(MAX_STREAM_ID_CHARS + 1) }, { streamId: 3 },
      { tabId: 'a' }, { origin: 'chrome://settings' }, { origin: 'https://a.com/path' }, { origin: 'javascript:alert(1)' },
      { title: null }, { type: 'outro' },
    ]) {
      assert.equal(parseMusicCommand({ ...stream, ...over }), null, JSON.stringify(over));
    }
  });

  test('resposta do music-media: formato estranho e canal caído viram falha (plano B)', () => {
    assert.deepEqual(parseMediaResult({ ok: true, acted: false }), { ok: true, acted: false });
    assert.deepEqual(parseMediaResult({ ok: false, reason: 'no-permission' }), { ok: false, reason: 'no-permission' });
    for (const bad of [undefined, null, { ok: true }, { ok: false, reason: 'x' }, 'ok']) {
      assert.deepEqual(parseMediaResult(bad), { ok: false, reason: 'failed' });
    }
  });

  test('status e fonte', () => {
    const music = { tabId: 7, origin: 'https://music.youtube.com', title: 'YT' };
    assert.deepEqual(parseMusicStatus({ ok: true, reader: true, music }), { reader: true, music });
    assert.deepEqual(parseMusicStatus({ ok: true, reader: true, music: null }), { reader: true, music: null });
    assert.deepEqual(parseMusicStatus({ ok: false, reader: true }), { reader: false, music: null });
    assert.deepEqual(parseMusicStatus(undefined), { reader: false, music: null });
    assert.equal(parseMusicSource({ ...music, origin: 'file:///c:/x' }), null);
  });
});

describe('música: origem e site', () => {
  test('originOf: só http(s)', () => {
    assert.equal(originOf('https://open.spotify.com/playlist/1?x#y'), 'https://open.spotify.com');
    assert.equal(originOf('http://localhost:8080/a'), 'http://localhost:8080');
    for (const bad of ['chrome://settings', `chrome-extension://${RID}/reader.html`, 'file:///c:/a', 'nada', '', undefined, 3]) {
      assert.equal(originOf(bad), null, String(bad));
    }
    assert.equal(isOrigin('https://a.com'), true);
    assert.equal(isOrigin('https://a.com/'), false);
  });

  test('padrão da permissão e nome do site', () => {
    assert.equal(originPattern('https://open.spotify.com'), 'https://open.spotify.com/*');
    assert.equal(siteName('https://www.youtube.com'), 'youtube.com');
    assert.equal(siteName('https://open.spotify.com'), 'open.spotify.com');
    assert.equal(siteName('http://127.0.0.1:8768'), '127.0.0.1:8768');
    assert.equal(siteName('lixo'), '');
  });
});

describe('música: o leitor de destino', () => {
  test('o usado por último entre os abertos', () => {
    const all = () => true;
    assert.equal(pickReader({ 3: 100, 5: 300, 9: 200 }, all), 5);
    assert.equal(pickReader({ 3: 100, 5: 300, 9: 200 }, (id) => id !== 5), 9, 'o último fechou: o anterior');
    assert.equal(pickReader({}, all), null);
    assert.equal(pickReader({ 3: 100 }, () => false), null);
    assert.equal(pickReader({ 3: 100, 4: 100 }, all), 4, 'empate: o aberto depois');
    assert.equal(pickReader({ x: 900, 2: Number.NaN, 6: 50 } as unknown as Record<string, number>, all), 6);
  });
});

describe('música: o ping', () => {
  test('parseMusicPing: em difusão ou para um leitor; o resto é null', () => {
    assert.deepEqual(parseMusicPing({ type: 'music-ping' }), { type: 'music-ping' });
    assert.deepEqual(parseMusicPing({ type: 'music-ping', readerTabId: 3, x: 1 }), { type: 'music-ping', readerTabId: 3 });
    for (const bad of [null, 'music-ping', { type: 'music-ping', readerTabId: -1 }, { type: 'music-ping', readerTabId: 1.5 }, { type: 'music-stop', readerTabId: 1 }]) {
      assert.equal(parseMusicPing(bad), null, JSON.stringify(bad));
    }
    assert.equal(parseMusicCommand({ type: 'music-ping', readerTabId: 3 }), null, 'ping não é comando');
    assert.equal(parseMusicRequest({ type: 'music-ping' }), null, 'nem pedido ao background');
  });

  test('parseMusicPong: valida e copia; carimbo do futuro vira agora; música só origem http(s)', () => {
    assert.deepEqual(parseMusicPong({ ok: true, tabId: 4, usedAt: 10, music: 'https://open.spotify.com', x: 1 }, 100), { tabId: 4, usedAt: 10, music: 'https://open.spotify.com' });
    assert.deepEqual(parseMusicPong({ ok: true, tabId: 4, usedAt: 500 }, 100), { tabId: 4, usedAt: 100, music: null });
    assert.deepEqual(parseMusicPong({ ok: true, tabId: 4, usedAt: 0, music: 'javascript:alert(1)' }, 100), { tabId: 4, usedAt: 0, music: null });
    for (const bad of [null, {}, { ok: true }, { ok: false, tabId: 4, usedAt: 1 }, { ok: true, tabId: '4', usedAt: 1 }, { ok: true, tabId: 4, usedAt: -1 }, { ok: true, tabId: 4, usedAt: Infinity }]) {
      assert.equal(parseMusicPong(bad, 100), null, JSON.stringify(bad));
    }
  });
});
