import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import {
  DEFAULT_MUSIC_VOLUME, DEFAULT_SETTINGS, DEFAULT_SOUND_VOLUME, legacySoundVolume, MAX_POSITIONS, MAX_POSITION_URL_CHARS, POSITIONS_KEY, RATES, flushPending, loadPosition, loadSettings,
  mergeSettings, nearestRate, positionKey, saveDrawer, savePosition, saveSettings, setStorage, SETTINGS_DEBOUNCE_MS, type StorageLike,
} from './settings.ts';
import { PANEL_STYLES } from './themes.ts';

type FakeStorage = StorageLike & { data: Record<string, unknown>; writes: Record<string, unknown>[]; removed: string[] };

function fakeStorage(initial: Record<string, unknown> = {}): FakeStorage {
  const data: Record<string, unknown> = structuredClone(initial);
  const writes: Record<string, unknown>[] = [];
  const removed: string[] = [];
  return {
    data,
    writes,
    removed,
    async get(key) {
      return key in data ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(items) {
      writes.push(structuredClone(items));
      Object.assign(data, structuredClone(items));
    },
    async remove(keys) {
      for (const k of keys) {
        removed.push(k);
        delete data[k];
      }
    },
    async keys() {
      return Object.keys(data);
    },
  };
}

/** Deixa rodar a fila de gravação (várias Promises encadeadas); o setImmediate não é simulado. */
const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

type Stored = Record<string, { i: number; t: number }>;
const positions = (st: FakeStorage): Stored => st.data[POSITIONS_KEY] as Stored;

describe('mergeSettings', () => {
  test('nada salvo → padrões da spec', () => {
    const s = mergeSettings(undefined);
    assert.deepEqual(s, {
      theme: 'sepia', font: 'literata', size: 22, lineHeight: 1.7, width: 720, focus: true, rate: 0.9,
      voice: 'kitten-bella', browserVoiceURI: null, voiceVolume: 100, sound: null, soundVolume: 57, musicVolume: 57, drawer: null,
      panel: 'solid',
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
    assert.equal(s.voiceVolume, 100);
    assert.equal(s.sound, null);
    assert.equal(s.soundVolume, DEFAULT_SOUND_VOLUME);
  });

  test('valor inválido cai no padrão; número fora da faixa entra na faixa', () => {
    const s = mergeSettings({
      theme: 'roxo', font: 42, size: 'grande', lineHeight: 9, width: 100, focus: 'sim', rate: 0.93,
      voice: 'robo', browserVoiceURI: 7, voiceVolume: 'alto', sound: 'marrom', soundVolume: Number.POSITIVE_INFINITY,
    });
    assert.equal(s.theme, 'sepia');
    assert.equal(s.font, 'literata');
    assert.equal(s.size, 22);
    assert.equal(s.lineHeight, 2.1);
    assert.equal(s.width, 520);
    assert.equal(s.focus, true);
    assert.equal(s.rate, 0.9);
    assert.equal(s.voice, 'kitten-bella');
    assert.equal(s.browserVoiceURI, null);
    assert.equal(s.voiceVolume, 100);
    assert.equal(s.sound, null, 'som que não existe: sem som');
    assert.equal(s.soundVolume, DEFAULT_SOUND_VOLUME);
    assert.equal(mergeSettings({ voiceVolume: 140, soundVolume: -3 }).voiceVolume, 100);
    assert.equal(mergeSettings({ voiceVolume: 140, soundVolume: -3 }).soundVolume, 0);
    assert.equal(mergeSettings({ voiceVolume: 33.6, soundVolume: 70.4 }).voiceVolume, 34, 'inteiro');
    assert.equal(mergeSettings({ size: Number.NaN }).size, 22);
  });

  describe('voz (migração da voz neural)', () => {
    test('voice válido salvo fica, com a reserva que tiver', () => {
      for (const voice of ['kitten-bella', 'piper-kristin', 'browser'] as const) {
        const s = mergeSettings({ voice, browserVoiceURI: 'Microsoft Aria' });
        assert.equal(s.voice, voice);
        assert.equal(s.browserVoiceURI, 'Microsoft Aria');
      }
    });

    test('sem voice, voiceURI velho vira Kitten com a voz do navegador lembrada como reserva', () => {
      const s = mergeSettings({ theme: 'noite', voiceURI: 'Google US English' });
      assert.equal(s.voice, 'kitten-bella');
      assert.equal(s.browserVoiceURI, 'Google US English');
      assert.equal(s.theme, 'noite');
    });

    test('browserVoiceURI salvo fica, e vale mais que um voiceURI velho que sobrou', () => {
      assert.equal(mergeSettings({ voice: 'browser', browserVoiceURI: 'Aria' }).browserVoiceURI, 'Aria');
      const s = mergeSettings({ voice: 'browser', browserVoiceURI: 'Aria', voiceURI: 'Velha' });
      assert.equal(s.voice, 'browser');
      assert.equal(s.browserVoiceURI, 'Aria');
    });

    test('lixo nos campos: voz desconhecida e URI que não é texto caem no padrão', () => {
      for (const voice of [42, 'Kitten-Bella', '', null, {}, ['browser']]) {
        assert.equal(mergeSettings({ voice }).voice, 'kitten-bella');
      }
      for (const v of [7, '', null, {}, ['x'], true]) {
        assert.equal(mergeSettings({ browserVoiceURI: v }).browserVoiceURI, null);
        assert.equal(mergeSettings({ voiceURI: v }).browserVoiceURI, null);
      }
      // browserVoiceURI lixo não esconde o voiceURI velho válido
      assert.equal(mergeSettings({ browserVoiceURI: 3, voiceURI: 'Google UK' }).browserVoiceURI, 'Google UK');
    });

    test('o resultado não carrega a chave voiceURI (some na próxima gravação)', () => {
      const s = mergeSettings({ voiceURI: 'Google US English' });
      assert.equal('voiceURI' in s, false);
    });
  });

  test('formato novo: som e volumes voltam como foram salvos; mesclar de novo não muda nada', () => {
    const s = mergeSettings({ theme: 'cinza', sound: 'riacho', soundVolume: 80, voiceVolume: 45 });
    assert.equal(s.sound, 'riacho');
    assert.equal(s.soundVolume, 80);
    assert.equal(s.voiceVolume, 45);
    assert.deepEqual(mergeSettings(s), s);
    assert.equal(mergeSettings({ sound: null, layers: { chuva: { on: true, volume: 90 } } }).sound, null,
      'sem som salvo no formato novo vale mais que camada velha');
    assert.equal('layers' in s, false);
    assert.equal('ambientVolume' in s, false);
  });

  test('migração F9: de várias camadas fica a primeira ligada na ordem de SOUNDS; volume = camada × geral', () => {
    const antigo = {
      ambientVolume: 80,
      layers: {
        floresta: { on: true, volume: 90 }, ondas: { on: true, volume: 40 }, chuva: { on: false, volume: 100 },
      },
    };
    const s = mergeSettings(antigo);
    assert.equal(s.sound, 'ondas', 'ondas vem antes de floresta em SOUNDS, a ordem salva não importa');
    // ondas 40 × geral 80 = ganho 0,32 → √0,32 = 0,566 → 57
    assert.equal(s.soundVolume, 57);
    assert.equal(s.soundVolume, legacySoundVolume(40, 80));
    assert.equal(s.voiceVolume, 100, 'volume da voz entra com o padrão');
    assert.equal('layers' in s, false, 'o formato velho não volta');
    assert.equal('ambientVolume' in s, false);
    assert.deepEqual(mergeSettings(s), s, 'mesclar de novo não muda nada');
    // o máximo continua o máximo, o mínimo continua mudo
    assert.equal(mergeSettings({ ambientVolume: 100, layers: { vento: { on: true, volume: 100 } } }).soundVolume, 100);
    assert.equal(mergeSettings({ ambientVolume: 0, layers: { vento: { on: true, volume: 100 } } }).soundVolume, 0);
  });

  test('migração F9: o padrão antigo (55 × 60) vira o padrão novo; sem camada ligada, o geral salvo com camada 55', () => {
    assert.equal(legacySoundVolume(55, 60), DEFAULT_SOUND_VOLUME);
    assert.equal(mergeSettings({ ambientVolume: 60, layers: { chuva: { on: true, volume: 55 } } }).soundVolume, DEFAULT_SOUND_VOLUME);
    const nenhuma = mergeSettings({ ambientVolume: 30, layers: { chuva: { on: false, volume: 90 } } });
    assert.equal(nenhuma.sound, null);
    assert.equal(nenhuma.soundVolume, legacySoundVolume(55, 30), 'a camada desligada não conta: 55 × 30');
    assert.equal(mergeSettings({ layers: { chuva: { on: true } } }).soundVolume, DEFAULT_SOUND_VOLUME, 'volume ausente: 55 × 60');
  });

  test('migração F9 com lixo: camada malformada, ruído que saiu na F6 e volumes estranhos', () => {
    // só ruído ligado antes (marrom e rosa saíram na F6): fica sem som (não liga outro no lugar)
    assert.equal(mergeSettings({ layers: { marrom: { on: true, volume: 80 } } }).sound, null);
    const s = mergeSettings({
      ambientVolume: 'muito',
      layers: { chuva: 'x', lareira: { on: 'sim', volume: 70 }, ondas: { on: true, volume: 500 }, vento: null },
    });
    assert.equal(s.sound, 'ondas', 'on precisa ser true de verdade');
    assert.equal(s.soundVolume, legacySoundVolume(100, 60), 'volume fora da faixa entra nela; geral inválido vira 60');
    assert.equal(mergeSettings({ layers: [1, 2] }).sound, null);
    assert.equal(mergeSettings({ layers: null }).soundVolume, DEFAULT_SOUND_VOLUME);
    assert.equal(mergeSettings({ sound: 'ondas', layers: { chuva: { on: true, volume: 10 } }, ambientVolume: 10 }).sound, 'ondas',
      'o formato novo vale primeiro');
  });

  test('migração F9: com sound novo válido e sem soundVolume, o volume vem da camada desse som (nunca de outra)', () => {
    const camadas = { chuva: { on: true, volume: 100 }, ondas: { on: false, volume: 30 } };
    assert.equal(mergeSettings({ sound: 'ondas', ambientVolume: 60, layers: camadas }).soundVolume, legacySoundVolume(30, 60));
    assert.equal(mergeSettings({ sound: 'vento', ambientVolume: 60, layers: camadas }).soundVolume, DEFAULT_SOUND_VOLUME,
      'sem camada do som escolhido: o padrão (55 × 60), não a da chuva');
    assert.equal(mergeSettings({ sound: null, layers: camadas }).soundVolume, DEFAULT_SOUND_VOLUME, 'sem som: o padrão');
  });

  test('as duas migrações juntas: preferência da v0.1 com voiceURI e camadas', () => {
    const s = mergeSettings({ voiceURI: 'Google US English', ambientVolume: 60, layers: { vento: { on: true, volume: 55 }, riacho: { on: true } } });
    assert.equal(s.voice, 'kitten-bella');
    assert.equal(s.browserVoiceURI, 'Google US English');
    assert.equal(s.sound, 'vento');
    assert.equal(s.soundVolume, DEFAULT_SOUND_VOLUME);
    assert.equal(s.voiceVolume, 100);
    for (const k of ['voiceURI', 'layers', 'ambientVolume']) assert.equal(k in s, false, k);
    assert.deepEqual(mergeSettings(s), s);
  });

  test('música (M1): preferência de antes da música ganha o volume padrão, o do som ambiente', () => {
    assert.equal(DEFAULT_MUSIC_VOLUME, DEFAULT_SOUND_VOLUME);
    const velha = { theme: 'noite', sound: 'chuva', soundVolume: 80, voiceVolume: 60 };
    const s = mergeSettings(velha);
    assert.equal(s.musicVolume, DEFAULT_MUSIC_VOLUME, 'não herda o soundVolume salvo, que é de outro controle');
    assert.equal(s.soundVolume, 80);
    assert.equal(s.theme, 'noite');
    assert.deepEqual(mergeSettings(s), s, 'mesclar de novo não muda nada');
  });

  test('música (M1): salvo volta como foi; inválido cai no padrão; fora da faixa entra nela, inteiro', () => {
    assert.equal(mergeSettings({ musicVolume: 35 }).musicVolume, 35);
    assert.equal(mergeSettings({ musicVolume: 0 }).musicVolume, 0);
    assert.equal(mergeSettings({ musicVolume: 140 }).musicVolume, 100);
    assert.equal(mergeSettings({ musicVolume: -3 }).musicVolume, 0);
    assert.equal(mergeSettings({ musicVolume: 41.6 }).musicVolume, 42);
    for (const bad of ['50', null, Number.NaN, Infinity, {}, true]) {
      assert.equal(mergeSettings({ musicVolume: bad }).musicVolume, DEFAULT_MUSIC_VOLUME, String(bad));
    }
  });

  test('gaveta: a aba salva volta; fechada, ausente ou lixo ficam fechadas', () => {
    assert.equal(mergeSettings({ drawer: 'look' }).drawer, 'look');
    assert.equal(mergeSettings({ drawer: 'sound' }).drawer, 'sound');
    assert.equal(mergeSettings({ drawer: null }).drawer, null);
    assert.equal(mergeSettings({ theme: 'noite' }).drawer, null, 'preferência de antes da gaveta: fechada');
    for (const v of ['music', 'Look', '', 1, true, {}, ['look']]) assert.equal(mergeSettings({ drawer: v }).drawer, null, String(v));
    const s = mergeSettings({ drawer: 'sound', theme: 'cinza' });
    assert.deepEqual(mergeSettings(s), s, 'mesclar de novo não muda nada');
  });

  test('painel: sólido ou vidro; ausente (preferência de antes do vidro) ou lixo ficam sólidos', () => {
    assert.equal(mergeSettings({ panel: 'glass' }).panel, 'glass');
    assert.equal(mergeSettings({ panel: 'solid' }).panel, 'solid');
    assert.equal(mergeSettings({ theme: 'noite', drawer: 'look' }).panel, 'solid', 'quem já usa não vê mudança');
    for (const v of ['vidro', 'Glass', '', null, 1, true, {}, ['glass']]) assert.equal(mergeSettings({ panel: v }).panel, 'solid', String(v));
    const s = mergeSettings({ panel: 'glass', theme: 'papel' });
    assert.deepEqual(mergeSettings(s), s, 'mesclar de novo não muda nada');
  });

  test('não compartilha objeto com os padrões', () => {
    const s = mergeSettings(undefined);
    s.sound = 'chuva';
    assert.equal(DEFAULT_SETTINGS.sound, null);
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
    assert.equal(positionKey('https://ex.com/a?b=1#sec-2'), 'https://ex.com/a?b=1');
    assert.equal(positionKey('https://ex.com/a'), 'https://ex.com/a');
  });

  test(`mais de ${MAX_POSITION_URL_CHARS} caracteres sem o hash: null`, () => {
    const base = 'https://ex.com/';
    const atLimit = base + 'a'.repeat(MAX_POSITION_URL_CHARS - base.length);
    assert.equal(positionKey(atLimit), atLimit);
    assert.equal(positionKey(atLimit + 'a'), null);
    assert.equal(positionKey(`${atLimit}#${'h'.repeat(10_000)}`), atLimit, 'o hash não conta');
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

  test('painel: segue o debounce das outras preferências e volta como foi gravado', async () => {
    assert.deepEqual([...PANEL_STYLES], ['solid', 'glass']);
    saveSettings({ ...DEFAULT_SETTINGS, panel: 'glass' });
    assert.equal((await loadSettings()).panel, 'glass', 'pendente');
    mock.timers.tick(SETTINGS_DEBOUNCE_MS);
    await Promise.resolve();
    assert.equal(st.writes.length, 1);
    assert.equal((st.data.settings as { panel: string }).panel, 'glass');
    assert.equal((await loadSettings()).panel, 'glass', 'gravado');
  });

  test('preferência velha com voiceURI: a gravação seguinte já sai no formato novo, sem a chave velha', async () => {
    st.data.settings = { theme: 'noite', voiceURI: 'Google US English' };
    const s = await loadSettings();
    saveSettings({ ...s, size: 24 });
    await flushPending();
    const saved = st.data.settings as Record<string, unknown>;
    assert.equal('voiceURI' in saved, false);
    assert.equal(saved.voice, 'kitten-bella');
    assert.equal(saved.browserVoiceURI, 'Google US English');
  });

  test('loadSettings mescla o que estava salvo', async () => {
    st.data.settings = { theme: 'noite', layers: { chuva: { on: true } } };
    const s = await loadSettings();
    assert.equal(s.theme, 'noite');
    assert.equal(s.sound, 'chuva', 'preferência do formato de camadas migra na leitura');
    assert.equal(s.soundVolume, DEFAULT_SOUND_VOLUME);
  });

  test('saveDrawer grava só o campo da gaveta: o resto fica como outra aba do leitor deixou', async () => {
    st.data.settings = { theme: 'noite', soundVolume: 12 };
    saveDrawer('sound');
    await flushPending();
    assert.deepEqual(st.data.settings, { theme: 'noite', soundVolume: 12, drawer: 'sound' });
    saveDrawer(null);
    await flushPending();
    assert.deepEqual(st.data.settings, { theme: 'noite', soundVolume: 12, drawer: null });
  });

  test('saveDrawer com preferências desta aba no debounce: vai junto com elas, numa gravação só', async () => {
    saveSettings({ ...DEFAULT_SETTINGS, theme: 'cinza' });
    saveDrawer('look');
    await flushPending();
    assert.equal(st.writes.length, 1);
    const saved = st.data.settings as { theme: string; drawer: unknown };
    assert.equal(saved.theme, 'cinza');
    assert.equal(saved.drawer, 'look');
  });

  test('savePosition agrupa por 1 s sem reiniciar a janela (tocando sem parar ainda grava)', async () => {
    savePosition('https://ex.com/a#x', 10);
    mock.timers.tick(400);
    savePosition('https://ex.com/a', 11);
    mock.timers.tick(400);
    savePosition('https://ex.com/a', 12);
    await settle();
    assert.equal(st.writes.length, 0);
    mock.timers.tick(200); // 1 s desde a primeira
    await settle();
    assert.equal(st.writes.length, 1);
    assert.deepEqual(Object.keys(positions(st)), ['https://ex.com/a'], 'o hash não entra na chave');
    assert.equal(positions(st)['https://ex.com/a']!.i, 12);
    savePosition('https://ex.com/a', 13);
    mock.timers.tick(1000);
    await settle();
    assert.equal(st.writes.length, 2);
    assert.equal(positions(st)['https://ex.com/a']!.i, 13);
  });

  test('flushPending grava na hora o que espera, e cancela o timer', async () => {
    saveSettings({ ...DEFAULT_SETTINGS, font: 'georgia' });
    savePosition('https://ex.com/b', 99);
    await flushPending();
    assert.equal(positions(st)['https://ex.com/b']!.i, 99);
    assert.equal((st.data.settings as { font: string }).font, 'georgia');
    const n = st.writes.length;
    mock.timers.tick(2000);
    await settle();
    assert.equal(st.writes.length, n, 'nada é gravado duas vezes');
  });

  test('tudo num objeto só, sem chave por URL', async () => {
    savePosition('https://ex.com/a', 4);
    savePosition('https://ex.com/b', 7);
    await flushPending();
    assert.deepEqual(Object.keys(st.data), [POSITIONS_KEY]);
    const p = positions(st);
    assert.deepEqual(Object.keys(p).sort(), ['https://ex.com/a', 'https://ex.com/b']);
    assert.equal(p['https://ex.com/a']!.i, 4);
    assert.equal(typeof p['https://ex.com/a']!.t, 'number');
  });

  test('loadPosition: pendente, salvo, ausente e inválido', async () => {
    savePosition('https://ex.com/c', 5);
    assert.equal(await loadPosition('https://ex.com/c#outro'), 5);
    await flushPending();
    assert.equal(await loadPosition('https://ex.com/c'), 5);
    assert.equal(await loadPosition('https://ex.com/nada'), null);
    st.data[POSITIONS_KEY] = {
      ...positions(st),
      'https://ex.com/d': { i: -3, t: 1 },
      'https://ex.com/e': { i: 'x', t: 1 },
      'https://ex.com/f': { i: 1.5, t: 1 },
      'https://ex.com/g': 4,
      'https://ex.com/h': { i: 2 },
    };
    for (const u of ['d', 'e', 'f', 'g', 'h']) assert.equal(await loadPosition(`https://ex.com/${u}`), null, u);
    assert.equal(await loadPosition('https://ex.com/c'), 5, 'entrada boa ao lado de lixo continua valendo');
    st.data[POSITIONS_KEY] = 'lixo';
    assert.equal(await loadPosition('https://ex.com/c'), null);
  });

  test('loadPosition espera a gravação em andamento', async () => {
    savePosition('https://ex.com/w', 8);
    const flushing = flushPending(); // o pendente já saiu, o storage ainda não recebeu
    assert.equal(await loadPosition('https://ex.com/w'), 8);
    await flushing;
  });

  test(`no máximo ${MAX_POSITIONS} entradas: despeja as de t mais antigo`, async () => {
    const old: Stored = {};
    for (let n = 0; n < MAX_POSITIONS; n++) old[`https://ex.com/${n}`] = { i: 1, t: 1_000 + n };
    st.data[POSITIONS_KEY] = old;
    savePosition('https://ex.com/novo-1', 3);
    savePosition('https://ex.com/novo-2', 3);
    await flushPending();
    const p = positions(st);
    assert.equal(Object.keys(p).length, MAX_POSITIONS);
    assert.equal(p['https://ex.com/0'], undefined, 'a mais antiga saiu');
    assert.equal(p['https://ex.com/1'], undefined, 'a segunda mais antiga saiu');
    assert.ok(p['https://ex.com/2']);
    assert.equal(p['https://ex.com/novo-1']!.i, 3);
    assert.equal(p['https://ex.com/novo-2']!.i, 3);
  });

  test('regravar uma URL renova o t dela (não é despejada por ser velha)', async () => {
    const old: Stored = {};
    for (let n = 0; n < MAX_POSITIONS; n++) old[`https://ex.com/${n}`] = { i: 1, t: 1_000 + n };
    st.data[POSITIONS_KEY] = old;
    savePosition('https://ex.com/0', 9); // a mais antiga volta a ser lida
    savePosition('https://ex.com/novo', 2);
    await flushPending();
    const p = positions(st);
    assert.equal(p['https://ex.com/0']!.i, 9);
    assert.equal(p['https://ex.com/1'], undefined);
    assert.equal(Object.keys(p).length, MAX_POSITIONS);
  });

  test('URL longa demais não grava nem lê', async () => {
    const long = 'https://ex.com/' + 'a'.repeat(MAX_POSITION_URL_CHARS);
    savePosition(long, 7);
    assert.equal(await loadPosition(long), null, 'nem do pendente');
    await flushPending();
    assert.equal(st.writes.length, 0);
    st.data[POSITIONS_KEY] = { [long]: { i: 7, t: 1 } }; // gravado por outra versão
    assert.equal(await loadPosition(long), null);
    savePosition('https://ex.com/curta', 1);
    await flushPending();
    assert.equal(positions(st)[long], undefined, 'e sai na próxima gravação');
  });

  test('posição 0 sem entrada não grava (abrir e fechar não deixa rastro)', async () => {
    st.data[POSITIONS_KEY] = {};
    savePosition('https://ex.com/z', 0);
    await flushPending();
    assert.equal(st.writes.length, 0);
    assert.deepEqual(positions(st), {});
    assert.equal(await loadPosition('https://ex.com/z'), null);
  });

  test('posição 0 com entrada grava 0 (fim do artigo volta ao início)', async () => {
    st.data[POSITIONS_KEY] = { 'https://ex.com/z': { i: 40, t: 1 } };
    savePosition('https://ex.com/z', 0);
    await flushPending();
    assert.equal(positions(st)['https://ex.com/z']!.i, 0);
    assert.equal(await loadPosition('https://ex.com/z'), 0);
  });

  test('0 depois de um índice na mesma janela, sem entrada guardada: não grava', async () => {
    st.data[POSITIONS_KEY] = {};
    savePosition('https://ex.com/y', 5);
    savePosition('https://ex.com/y', 0);
    await flushPending();
    assert.equal(st.writes.length, 0);
  });

  test('migração: a primeira gravação cria o objeto e apaga as chaves pos:* antigas', async () => {
    st.data['pos:https://ex.com/velho'] = 12;
    st.data['pos:' + 'x'.repeat(100_000)] = 3;
    st.data.settings = { theme: 'noite' };
    st.data['article:abc'] = { title: 'fica' };
    assert.equal(await loadPosition('https://ex.com/velho'), null, 'formato antigo é descartado, não migrado');
    savePosition('https://ex.com/novo', 2);
    await flushPending();
    assert.deepEqual(Object.keys(st.data).sort(), ['article:abc', POSITIONS_KEY, 'settings']);
    assert.equal(st.removed.length, 2);
    // Já migrado: a varredura não roda de novo.
    st.data['pos:https://ex.com/tardio'] = 1;
    savePosition('https://ex.com/novo', 3);
    await flushPending();
    assert.equal(st.removed.length, 2);
  });

  test('migração também quando só havia posição 0 (cria o objeto vazio, uma vez)', async () => {
    st.data['pos:https://ex.com/velho'] = 12;
    savePosition('https://ex.com/a', 0);
    await flushPending();
    assert.deepEqual(st.data, { [POSITIONS_KEY]: {} });
    savePosition('https://ex.com/b', 0);
    await flushPending();
    assert.equal(st.writes.length, 1, 'a segunda abertura sem tocar não grava');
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
