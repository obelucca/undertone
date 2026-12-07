import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import {
  DEFAULT_SETTINGS, RATES, flushPending, loadPosition, loadSettings, mergeSettings, nearestRate, positionKey,
  savePosition, saveSettings, setStorage, type StorageLike,
} from './settings.ts';

function fakeStorage(initial: Record<string, unknown> = {}): StorageLike & { data: Record<string, unknown>; writes: Record<string, unknown>[] } {
  const data: Record<string, unknown> = structuredClone(initial);
  const writes: Record<string, unknown>[] = [];
  return {
    data,
    writes,
    async get(key) {
      return key in data ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(items) {
      writes.push(structuredClone(items));
      Object.assign(data, structuredClone(items));
    },
  };
}

describe('mergeSettings', () => {
  test('nada salvo → padrões da spec', () => {
    const s = mergeSettings(undefined);
    assert.deepEqual(s, {
      theme: 'sepia', font: 'literata', size: 22, lineHeight: 1.7, width: 720, focus: true, rate: 0.9,
      voiceURI: null, ambientVolume: 60,
      layers: {
        chuva: { on: false, volume: 55 }, lareira: { on: false, volume: 50 }, marrom: { on: false, volume: 50 },
        ondas: { on: false, volume: 50 }, vento: { on: false, volume: 50 }, rosa: { on: false, volume: 50 },
      },
    });
    assert.deepEqual(mergeSettings(null), s);
    assert.deepEqual(mergeSettings('lixo'), s);
    assert.deepEqual(mergeSettings([1, 2]), s);
  });

  test('preferência velha sem campo novo mantém o que tinha e ganha o padrão do resto', () => {
    const s = mergeSettings({ theme: 'noite', size: 28 });
    assert.equal(s.theme, 'noite');
    assert.equal(s.size, 28);
    assert.equal(s.font, 'literata');
    assert.equal(s.focus, true);
    assert.equal(s.layers.chuva.volume, 55);
  });

  test('valor inválido cai no padrão; número fora da faixa entra na faixa', () => {
    const s = mergeSettings({
      theme: 'roxo', font: 42, size: 'grande', lineHeight: 9, width: 100, focus: 'sim', rate: 0.93,
      voiceURI: 7, ambientVolume: -5,
    });
    assert.equal(s.theme, 'sepia');
    assert.equal(s.font, 'literata');
    assert.equal(s.size, 22);
    assert.equal(s.lineHeight, 2.1);
    assert.equal(s.width, 520);
    assert.equal(s.focus, true);
    assert.equal(s.rate, 0.9);
    assert.equal(s.voiceURI, null);
    assert.equal(s.ambientVolume, 0);
    assert.equal(mergeSettings({ size: Number.NaN }).size, 22);
    assert.equal(mergeSettings({ voiceURI: 'Google US English' }).voiceURI, 'Google US English');
  });

  test('camadas: mescla som a som, e campo a campo dentro do som', () => {
    const s = mergeSettings({ layers: { chuva: { on: true }, marrom: { volume: 80 }, vento: 'x', inexistente: { on: true } } });
    assert.deepEqual(s.layers.chuva, { on: true, volume: 55 });
    assert.deepEqual(s.layers.marrom, { on: false, volume: 80 });
    assert.deepEqual(s.layers.vento, { on: false, volume: 50 });
    assert.equal('inexistente' in s.layers, false);
    assert.deepEqual(mergeSettings({ layers: null }).layers, DEFAULT_SETTINGS.layers);
  });

  test('não compartilha objeto com os padrões', () => {
    const s = mergeSettings(undefined);
    s.layers.chuva.on = true;
    assert.equal(DEFAULT_SETTINGS.layers.chuva.on, false);
  });
});

describe('nearestRate', () => {
  test('vai para a de RATES mais próxima', () => {
    assert.deepEqual([...RATES], [0.7, 0.8, 0.9, 1, 1.2]);
    assert.equal(nearestRate(0.9), 0.9);
    assert.equal(nearestRate(0.5), 0.7);
    assert.equal(nearestRate(1.12), 1.2);
    assert.equal(nearestRate(1.05), 1);
    assert.equal(nearestRate(3), 1.2);
    assert.equal(nearestRate(Number.NaN), 0.9);
  });
});

describe('positionKey', () => {
  test('URL sem #hash (L16)', () => {
    assert.equal(positionKey('https://ex.com/a?b=1#sec-2'), 'pos:https://ex.com/a?b=1');
    assert.equal(positionKey('https://ex.com/a'), 'pos:https://ex.com/a');
  });
});

describe('gravação com debounce', () => {
  let st: ReturnType<typeof fakeStorage>;
  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout'] });
    st = fakeStorage();
    setStorage(st);
  });
  afterEach(async () => {
    await flushPending();
    mock.timers.reset();
    setStorage(null);
  });

  test('saveSettings grava só a última de uma rajada, 300 ms depois da última', async () => {
    saveSettings({ ...DEFAULT_SETTINGS, size: 20 });
    mock.timers.tick(200);
    saveSettings({ ...DEFAULT_SETTINGS, size: 24 });
    mock.timers.tick(299);
    await Promise.resolve();
    assert.equal(st.writes.length, 0);
    mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(st.writes.length, 1);
    assert.equal((st.data.settings as { size: number }).size, 24);
  });

  test('loadSettings enxerga a preferência ainda pendente', async () => {
    saveSettings({ ...DEFAULT_SETTINGS, theme: 'cinza' });
    assert.equal((await loadSettings()).theme, 'cinza');
  });

  test('loadSettings mescla o que estava salvo', async () => {
    st.data.settings = { theme: 'noite', layers: { chuva: { on: true } } };
    const s = await loadSettings();
    assert.equal(s.theme, 'noite');
    assert.deepEqual(s.layers.chuva, { on: true, volume: 55 });
  });

  test('savePosition agrupa por 1 s sem reiniciar a janela (tocando sem parar ainda grava)', async () => {
    savePosition('https://ex.com/a#x', 10);
    mock.timers.tick(400);
    savePosition('https://ex.com/a', 11);
    mock.timers.tick(400);
    savePosition('https://ex.com/a', 12);
    await Promise.resolve();
    assert.equal(st.writes.length, 0);
    mock.timers.tick(200); // 1 s desde a primeira
    await Promise.resolve();
    assert.deepEqual(st.writes, [{ 'pos:https://ex.com/a': 12 }]);
    savePosition('https://ex.com/a', 13);
    mock.timers.tick(1000);
    await Promise.resolve();
    assert.equal(st.writes.length, 2);
    assert.equal(st.data['pos:https://ex.com/a'], 13);
  });

  test('flushPending grava na hora o que espera, e cancela o timer', async () => {
    saveSettings({ ...DEFAULT_SETTINGS, font: 'georgia' });
    savePosition('https://ex.com/b', 99);
    await flushPending();
    assert.equal(st.data['pos:https://ex.com/b'], 99);
    assert.equal((st.data.settings as { font: string }).font, 'georgia');
    const n = st.writes.length;
    mock.timers.tick(2000);
    await Promise.resolve();
    assert.equal(st.writes.length, n, 'nada é gravado duas vezes');
  });

  test('loadPosition: pendente, salvo, ausente e inválido', async () => {
    savePosition('https://ex.com/c', 5);
    assert.equal(await loadPosition('https://ex.com/c#outro'), 5);
    await flushPending();
    assert.equal(await loadPosition('https://ex.com/c'), 5);
    assert.equal(await loadPosition('https://ex.com/nada'), null);
    st.data['pos:https://ex.com/d'] = -3;
    st.data['pos:https://ex.com/e'] = 'x';
    st.data['pos:https://ex.com/f'] = 1.5;
    assert.equal(await loadPosition('https://ex.com/d'), null);
    assert.equal(await loadPosition('https://ex.com/e'), null);
    assert.equal(await loadPosition('https://ex.com/f'), null);
  });

  test('erro do storage não derruba', async () => {
    setStorage({
      get: () => Promise.reject(new Error('contexto invalidado')),
      set: () => Promise.reject(new Error('QUOTA_BYTES')),
    });
    assert.deepEqual(await loadSettings(), mergeSettings(undefined));
    assert.equal(await loadPosition('https://ex.com/a'), null);
    savePosition('https://ex.com/a', 3);
    await flushPending();
  });
});

describe('sem chrome.storage', () => {
  test('lê padrões e não lança', async () => {
    setStorage(null);
    assert.equal(typeof (globalThis as { chrome?: unknown }).chrome, 'undefined');
    assert.equal((await loadSettings()).theme, 'sepia');
    assert.equal(await loadPosition('https://ex.com/x'), null);
  });
});
