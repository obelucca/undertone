import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AMBIENT_MAX_RMS, DUCK_FACTOR, FAST_TC, LIMITER, LIMITER_MAKEUP } from './ambience.ts';
import { FakeContext, FakeOut, type FakeNode } from './audio-test-helpers.ts';
import {
  BURST_HEADROOM, DUCK_ATTACK_TC, DUCK_RELEASE_TC, INITIAL_LEVEL, LEVEL_DOWN_TC, LEVEL_MAX_DB, LEVEL_MIN_DB, LEVEL_UP_TC,
  CONTROL_REFRESH_MS, CONTROL_SETTLE_MS, HEARD_READS, PERSON_PAUSE_READS, MEASURE_FFT, MEASURE_MS, MEASURE_WINDOW_MS, MIN_READINGS, MUSIC_DUCK_DB, NOW_PLAYING_POLL_MS, MUSIC_DUCK_FACTOR, MUSIC_TARGET_RMS, Music, SILENCE_DBFS, levelFor, musicVolumeGain,
  tabConstraints, timeConstant,
} from './music.ts';
import type { MusicBridge } from './music.ts';
import { MUSIC_CAPTURE_FAILED } from './music-protocol.ts';
import { DEFAULT_MUSIC_VOLUME, DEFAULT_SOUND_VOLUME } from './settings.ts';
import { soundVolumeGain } from './sounds.ts';
import type { MusicControlAction, MusicControlReply, MusicMediaResult, MusicNowPlaying, MusicState, MusicTabNow } from './types.ts';

/** O que a aba diz que toca (o padrão das respostas falsas). */
const NOW = (over: Partial<MusicTabNow> = {}): MusicTabNow => ({
  title: 'Faixa 1', artist: 'Tom', playing: true, can: { playPause: true, previous: true, next: true }, ...over,
});

const db = (x: number): number => 20 * Math.log10(x);
const lin = (d: number): number => 10 ** (d / 20);
const close = (a: number, b: number, eps = 1e-9): void => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

// ---------------------------------------------------------------- falsos

class FakeTrack {
  readyState: 'live' | 'ended' = 'live';
  stopped = 0;
  private listeners = new Set<() => void>();
  addEventListener(type: string, fn: () => void): void {
    if (type === 'ended') this.listeners.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    if (type === 'ended') this.listeners.delete(fn);
  }
  get listening(): number {
    return this.listeners.size;
  }
  stop(): void {
    this.stopped++;
    this.readyState = 'ended'; // stop() não dispara 'ended' (spec)
  }
  /** A trilha acaba sozinha (aba fechada). */
  end(): void {
    this.readyState = 'ended';
    for (const fn of [...this.listeners]) fn();
  }
}

class FakeStream {
  tracks: FakeTrack[];
  constructor(n = 1) {
    this.tracks = Array.from({ length: n }, () => new FakeTrack());
  }
  getAudioTracks(): FakeTrack[] {
    return this.tracks;
  }
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(v: T): void;
  reject(e: unknown): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Ponte falsa: registra os pedidos; responde na hora com `reply`, ou fica pendurada se `hold`. */
class FakeBridge implements MusicBridge {
  calls: ('pause' | 'resume')[] = [];
  endedTabs: number[] = [];
  reply: (action: 'pause' | 'resume') => MusicMediaResult = () => ({ ok: true, acted: true });
  hold = false;
  pending: { action: 'pause' | 'resume'; d: Deferred<MusicMediaResult> }[] = [];
  media(action: 'pause' | 'resume'): Promise<MusicMediaResult> {
    this.calls.push(action);
    if (this.hold) {
      const d = deferred<MusicMediaResult>();
      this.pending.push({ action, d });
      return d.promise;
    }
    return Promise.resolve(this.reply(action));
  }
  ended(tabId: number): void {
    this.endedTabs.push(tabId);
  }
  // M3: o controle e o polling do que toca.
  controls: MusicControlAction[] = [];
  nows = 0;
  controlReply: (action: MusicControlAction) => MusicControlReply = () => ({ ok: true, result: 'ok', now: NOW() });
  nowReply: () => MusicControlReply = () => ({ ok: false, reason: 'no-permission' });
  control(action: MusicControlAction): Promise<MusicControlReply> {
    this.controls.push(action);
    return Promise.resolve(this.controlReply(action));
  }
  now(): Promise<MusicControlReply> {
    this.nows++;
    return Promise.resolve(this.nowReply());
  }
  /** Responde o pedido pendurado mais velho. */
  async answer(): Promise<void> {
    const p = this.pending.shift();
    assert.ok(p, 'nenhum pedido pendurado');
    p.d.resolve(this.reply(p.action));
    await flush();
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const SRC = { tabId: 7, origin: 'https://open.spotify.com', title: 'Spotify – Web Player' };

function setup(opts: { volume?: number; gum?: (c: MediaStreamConstraints) => Promise<MediaStream>; visible?: boolean } = {}) {
  const ctx = new FakeContext();
  const out = new FakeOut(ctx);
  const bridge = new FakeBridge();
  const streams: FakeStream[] = [];
  const constraints: MediaStreamConstraints[] = [];
  let clock = 0;
  const ticks: (() => void)[] = [];
  let stopped = 0;
  const states: MusicState[] = [];
  const polls: { fn: () => void; ms: number }[] = [];
  const laters: { fn: () => void; ms: number }[] = [];
  const vis = { visible: opts.visible ?? true, listeners: new Set<() => void>() };
  const music = new Music({
    out,
    bridge,
    volume: opts.volume,
    getUserMedia:
      opts.gum ??
      ((c) => {
        constraints.push(c);
        const s = new FakeStream();
        streams.push(s);
        return Promise.resolve(s as unknown as MediaStream);
      }),
    now: () => clock,
    poll: (fn, ms) => {
      polls.push({ fn, ms });
      return () => {
        const i = polls.findIndex((x) => x.fn === fn);
        if (i >= 0) polls.splice(i, 1);
      };
    },
    later: (fn, ms) => {
      const t = { fn, ms };
      laters.push(t);
      return () => {
        const i = laters.indexOf(t);
        if (i >= 0) laters.splice(i, 1);
      };
    },
    visibility: {
      visible: () => vis.visible,
      onChange: (fn) => {
        vis.listeners.add(fn);
        return () => vis.listeners.delete(fn);
      },
    },
    every: (fn, ms) => {
      assert.equal(ms, MEASURE_MS);
      ticks.push(fn);
      return () => {
        stopped++;
        const i = ticks.indexOf(fn);
        if (i >= 0) ticks.splice(i, 1);
      };
    },
  });
  music.onState((s) => states.push(s));
  /** Os nós da captura atual: fonte, medidor, nível, volume, abaixa, pausa, limitador. */
  const chain = () => {
    const input = ctx.streamSources.at(-1)!;
    const analyser = ctx.analysers.at(-1)!;
    const [level, volume, duck, mute] = ctx.gains.slice(-4);
    const limiter = mute.outputs[0] as FakeNode;
    return { input, analyser, level, volume, duck, mute, limiter };
  };
  /** Uma leitura do medidor com RMS `rms`, `ms` depois da anterior. */
  const read = (rms: number, ms = MEASURE_MS): void => {
    clock += ms;
    chain().analyser.level = rms;
    for (const t of [...ticks]) t();
  };
  /** Muda a visibilidade do leitor e avisa. */
  const setVisible = (v: boolean): void => {
    vis.visible = v;
    for (const l of [...vis.listeners]) l();
  };
  /** Avança o relógio e roda o polling (como se os 5 s tivessem passado). */
  const pollTick = (ms = 5_000): void => {
    clock += ms;
    for (const p of [...polls]) p.fn();
  };
  /** Roda o "confere de novo daqui a pouco" pendente. */
  const runLater = (ms = 1_500): void => {
    clock += ms;
    const all = laters.splice(0);
    for (const t of all) t.fn();
  };
  return {
    ctx, out, bridge, music, streams, constraints, states, chain, read, ticks, polls, laters, vis, setVisible, pollTick, runLater,
    advance(ms: number) {
      clock += ms;
    },
    get meterStops() {
      return stopped;
    },
  };
}

// ---------------------------------------------------------------- testes

describe('Music: conexão', () => {
  test('captura pelo streamId (chromeMediaSource tab) e liga a cadeia no ambientIn do AudioOut', async () => {
    const t = setup();
    assert.deepEqual(t.music.state, { state: 'idle', title: '', origin: '' });
    const ok = await t.music.connect('stream-123', SRC);
    assert.equal(ok, true);
    assert.deepEqual(t.constraints[0], tabConstraints('stream-123'));
    assert.deepEqual(tabConstraints('x'), {
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: 'x' } },
      video: false,
    });
    assert.equal(t.out.ensured, 1, 'o contexto é o do AudioOut (o mesmo da voz e do ambiente)');
    const c = t.chain();
    assert.equal(c.input.stream, t.streams[0]);
    assert.deepEqual(c.input.outputs, [c.analyser, c.level], 'medidor antes dos ganhos');
    assert.equal(c.analyser.fftSize, MEASURE_FFT);
    assert.deepEqual(c.level.outputs, [c.volume]);
    assert.deepEqual(c.volume.outputs, [c.duck]);
    assert.deepEqual(c.duck.outputs, [c.mute]);
    assert.equal(c.limiter.kind, 'compressor');
    assert.deepEqual(c.limiter.outputs, [t.out.ambient], 'entra na mistura antes do teto de −1 dBFS');
    assert.equal(c.limiter.threshold.value, LIMITER.threshold);
    assert.equal(c.limiter.ratio.value, LIMITER.ratio);
    assert.deepEqual(t.states.map((s) => s.state), ['connecting', 'connected']);
    assert.deepEqual(t.music.state, { state: 'connected', title: SRC.title, origin: SRC.origin });
    assert.equal(c.level.gain.value, INITIAL_LEVEL);
    assert.equal(c.mute.gain.value, 1);
  });

  test('getUserMedia recusado: estado error com a frase, false, nada ligado', async () => {
    const t = setup({ gum: () => Promise.reject(new Error('NotAllowedError')) });
    assert.equal(await t.music.connect('s', SRC), false);
    assert.equal(t.music.state.state, 'error');
    assert.equal(t.music.state.message, MUSIC_CAPTURE_FAILED);
    assert.equal(t.ctx.streamSources.length, 0);
  });

  test('sem saída de áudio (ensure lança): error', async () => {
    const t = setup();
    t.out.fail = true;
    assert.equal(await t.music.connect('s', SRC), false);
    assert.equal(t.music.state.state, 'error');
  });

  test('trocar de aba: a captura velha para (sem avisar o background) e a nova entra', async () => {
    const t = setup();
    await t.music.connect('a', SRC);
    const first = t.streams[0];
    const firstChain = t.chain();
    await t.music.connect('b', { ...SRC, tabId: 9, origin: 'https://music.youtube.com' });
    assert.equal(first.tracks[0].stopped, 1);
    assert.equal(first.tracks[0].listening, 0);
    assert.equal(firstChain.level.disconnected, true);
    assert.deepEqual(t.bridge.endedTabs, [], 'quem trocou foi o background: ele já cuidou da velha');
    assert.equal(t.music.state.origin, 'https://music.youtube.com');
    assert.equal(t.meterStops, 1);
    assert.equal(t.ticks.length, 1, 'um medidor só');
  });

  test('desconectar durante o getUserMedia: a captura que chega depois é parada e não conecta', async () => {
    const d = deferred<MediaStream>();
    const t = setup({ gum: () => d.promise });
    const p = t.music.connect('s', SRC);
    t.music.disconnect();
    const s = new FakeStream();
    d.resolve(s as unknown as MediaStream);
    assert.equal(await p, false);
    assert.equal(s.tracks[0].stopped, 1);
    assert.equal(t.music.state.state, 'idle');
    assert.equal(t.ctx.streamSources.length, 0);
  });
});

describe('Music: fim', () => {
  test('disconnect: para as trilhas (o som volta para a aba), desliga os nós, avisa o background, estado idle', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    const c = t.chain();
    t.music.disconnect();
    assert.equal(t.streams[0].tracks[0].stopped, 1);
    for (const n of [c.input, c.analyser, c.level, c.volume, c.duck, c.mute, c.limiter]) assert.equal(n.disconnected, true);
    assert.deepEqual(t.bridge.endedTabs, [SRC.tabId]);
    assert.equal(t.meterStops, 1);
    assert.deepEqual(t.music.state, { state: 'idle', title: SRC.title, origin: SRC.origin });
    assert.equal(await t.music.pause(), 'none', 'sem música, a pausa não tem o que fazer');
    t.music.disconnect(); // de novo: nada
    assert.deepEqual(t.bridge.endedTabs, [SRC.tabId]);
  });

  test('disconnect(gone): a aba sumiu, disconnected; o fim da trilha antes ou depois não muda nada', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    t.music.disconnect(true);
    assert.deepEqual(t.music.state, { state: 'disconnected', title: SRC.title, origin: SRC.origin });
    assert.deepEqual(t.bridge.endedTabs, [SRC.tabId]);
    t.streams[0].tracks[0].end();
    assert.equal(t.states.filter((s) => s.state === 'disconnected').length, 1);
    // A ordem inversa: a trilha acabou primeiro, o "pare" chega depois e não troca para idle.
    const u = setup();
    await u.music.connect('s', SRC);
    u.streams[0].tracks[0].end();
    u.music.disconnect(true);
    assert.equal(u.music.state.state, 'disconnected');
    assert.equal(u.states.filter((s) => s.state === 'disconnected').length, 1);
  });

  test('a trilha acaba sozinha (aba fechada, navegou, captura encerrada): disconnected, com evento', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    t.streams[0].tracks[0].end();
    assert.equal(t.music.state.state, 'disconnected');
    assert.equal(t.states.at(-1)?.state, 'disconnected');
    assert.equal(t.states.at(-1)?.origin, SRC.origin);
    assert.deepEqual(t.bridge.endedTabs, [SRC.tabId]);
    assert.equal(t.chain().input.disconnected, true);
    t.streams[0].tracks[0].end(); // ouvinte já saiu
    assert.equal(t.states.filter((s) => s.state === 'disconnected').length, 1);
  });

  test('destroy (leitor fechando): solta a captura, avisa o background e não emite mais', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    const n = t.states.length;
    t.music.destroy();
    assert.equal(t.streams[0].tracks[0].stopped, 1);
    assert.deepEqual(t.bridge.endedTabs, [SRC.tabId]);
    assert.equal(t.states.length, n);
    assert.equal(await t.music.connect('s2', SRC), false);
  });

  test('erro de quem escuta o estado não derruba a captura', async () => {
    const t = setup();
    const original = console.error;
    console.error = () => {};
    try {
      t.music.onState(() => {
        throw new Error('tela');
      });
      assert.equal(await t.music.connect('s', SRC), true);
    } finally {
      console.error = original;
    }
    assert.equal(t.music.state.state, 'connected');
  });

  test('onState devolve como cancelar', async () => {
    const t = setup();
    const seen: string[] = [];
    const off = t.music.onState((s) => seen.push(s.state));
    off();
    await t.music.connect('s', SRC);
    assert.deepEqual(seen, []);
  });
});

describe('Music: volume (a curva do ambiente)', () => {
  test('padrão igual ao do som ambiente; volume inicial e setVolume com a curva (v/100)² e o FAST_TC', async () => {
    assert.equal(DEFAULT_MUSIC_VOLUME, DEFAULT_SOUND_VOLUME);
    const t = setup({ volume: 80 });
    await t.music.connect('s', SRC);
    const v = t.chain().volume;
    close(v.gain.value, soundVolumeGain(80) / LIMITER_MAKEUP);
    t.music.setVolume(30);
    assert.equal(v.gain.events.at(-1), `target ${musicVolumeGain(30)} @0 tc=${FAST_TC}`);
    t.music.setVolume(150);
    close(v.gain.value, soundVolumeGain(100) / LIMITER_MAKEUP);
    t.music.setVolume(Number.NaN);
    close(v.gain.value, soundVolumeGain(100) / LIMITER_MAKEUP, 1e-12);
  });

  test('no volume 100, nivelada, a música sai no teto do ambiente; daí para baixo, a mesma conta dele', () => {
    for (const rmsDb of [-29, -20, -14, -8]) { // −29 pede +11,3 dB: dentro do limite
      const rms = lin(rmsDb);
      for (const v of [100, DEFAULT_SOUND_VOLUME, 30, 10]) {
        // saída = música × nível × volume × compensação do limitador (abaixo do threshold)
        const outRms = rms * levelFor(rms, rms) * musicVolumeGain(v) * LIMITER_MAKEUP;
        close(db(outRms), db(AMBIENT_MAX_RMS * soundVolumeGain(v)), 1e-9);
      }
    }
    assert.equal(MUSIC_TARGET_RMS, AMBIENT_MAX_RMS);
    close(db(AMBIENT_MAX_RMS * soundVolumeGain(DEFAULT_SOUND_VOLUME)), -27.5, 0.1);
  });

  test('volume guardado antes da conexão vale nela', async () => {
    const t = setup();
    t.music.setVolume(20);
    await t.music.connect('s', SRC);
    close(t.chain().volume.gain.value, musicVolumeGain(20));
  });
});

describe('Music: nivelamento', () => {
  test('levelFor: o ganho que leva ao alvo, entre −24 e +12 dB', () => {
    close(db(levelFor(lin(-20), lin(-20))), db(MUSIC_TARGET_RMS) + 20, 1e-9);
    assert.equal(LEVEL_MAX_DB, 12);
    assert.equal(LEVEL_MIN_DB, -24);
    close(db(levelFor(lin(-60), lin(-60))), LEVEL_MAX_DB, 1e-9);
    close(db(levelFor(20, 20)), LEVEL_MIN_DB, 1e-9);
    close(db(levelFor(0, 0)), LEVEL_MAX_DB, 1e-9); // divisão por zero não escapa do limite
  });

  test('levelFor: pancada acima da média desce pela leitura curta (+6 dB de folga)', () => {
    const windowRms = lin(-40);
    const latest = lin(-10);
    close(levelFor(windowRms, latest), (MUSIC_TARGET_RMS * BURST_HEADROOM) / latest);
    assert.ok(levelFor(windowRms, latest) < levelFor(windowRms, windowRms));
  });

  test('menos de ~1 s de música na janela: o ganho fica no inicial', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    for (let i = 0; i < MIN_READINGS - 1; i++) t.read(lin(-30));
    assert.deepEqual(t.chain().level.gain.events, []);
    t.read(lin(-30));
    const ev = t.chain().level.gain.events;
    assert.equal(ev.length, 1);
    assert.match(ev[0], new RegExp(`tc=${LEVEL_UP_TC}$`), 'subir é lento');
    close(t.chain().level.gain.value, lin(LEVEL_MAX_DB), 1e-9); // −30 pede +12,3: fica no limite
  });

  test('música alta: desce com a constante rápida até o alvo', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    for (let i = 0; i < MIN_READINGS; i++) t.read(lin(-6));
    const ev = t.chain().level.gain.events;
    assert.match(ev.at(-1)!, new RegExp(`tc=${LEVEL_DOWN_TC}$`));
    close(t.chain().level.gain.value, MUSIC_TARGET_RMS / lin(-6), 1e-6); // o Analyser é float32
  });

  test('silêncio não sobe o ganho (nem entra na média)', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    for (let i = 0; i < 40; i++) t.read(lin(SILENCE_DBFS - 1));
    t.read(0);
    assert.deepEqual(t.chain().level.gain.events, []);
    assert.equal(t.chain().level.gain.value, INITIAL_LEVEL);
    // música, e o silêncio no meio não puxa a média para baixo
    for (let i = 0; i < MIN_READINGS; i++) t.read(lin(-14));
    const settled = t.chain().level.gain.value;
    const n = t.chain().level.gain.events.length;
    for (let i = 0; i < 20; i++) t.read(lin(-70));
    assert.equal(t.chain().level.gain.events.length, n);
    assert.equal(t.chain().level.gain.value, settled);
  });

  test('a janela é de ~2,5 s: leitura velha sai da média', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    for (let i = 0; i < 10; i++) t.read(lin(-26)); // pede ~+8 dB
    const quiet = t.chain().level.gain.value;
    for (let i = 0; i < MEASURE_WINDOW_MS / MEASURE_MS + 1; i++) t.read(lin(-18)); // depois de 2,5 s, só esta
    // o ganho só é reprogramado em passos de meio dB: fica a menos disso do alvo
    assert.ok(Math.abs(db(t.chain().level.gain.value / (MUSIC_TARGET_RMS / lin(-18)))) < 0.5);
    assert.ok(t.chain().level.gain.value < quiet);
  });

  test('mudança menor que meio dB não reprograma o ganho', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    for (let i = 0; i < MIN_READINGS; i++) t.read(lin(-20));
    const n = t.chain().level.gain.events.length;
    for (let i = 0; i < 12; i++) t.read(lin(-20.2));
    assert.equal(t.chain().level.gain.events.length, n);
  });

  test('o medidor para com a desconexão', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    t.music.disconnect();
    assert.equal(t.ticks.length, 0);
  });
});

describe('Music: abaixamento', () => {
  test('ataque de ~80 ms e soltura de ~400 ms (95% no tempo), −6 dB: o dobro do ambiente', async () => {
    assert.equal(MUSIC_DUCK_DB, -6);
    close(db(MUSIC_DUCK_FACTOR), -6);
    assert.ok(MUSIC_DUCK_FACTOR < DUCK_FACTOR, 'a música abaixa mais que o ambiente');
    close(DUCK_ATTACK_TC, 0.08 / 3);
    close(DUCK_RELEASE_TC, 0.4 / 3);
    close(timeConstant(300), 0.1);
    const t = setup();
    await t.music.connect('s', SRC);
    t.ctx.currentTime = 2;
    t.music.setDucked(true);
    const d = t.chain().duck.gain;
    assert.equal(d.events.at(-1), `target ${MUSIC_DUCK_FACTOR} @2 tc=${DUCK_ATTACK_TC}`);
    t.music.setDucked(true);
    assert.equal(d.events.length, 1, 'repetido não reprograma');
    t.ctx.currentTime = 3;
    t.music.setDucked(false);
    assert.equal(d.events.at(-1), `target 1 @3 tc=${DUCK_RELEASE_TC}`);
  });

  test('abaixar antes de conectar: a captura já nasce abaixada', async () => {
    const t = setup();
    t.music.setDucked(true);
    await t.music.connect('s', SRC);
    assert.equal(t.chain().duck.gain.value, MUSIC_DUCK_FACTOR);
  });
});

describe('Music: pausa e retomada', () => {
  test('com permissão: pausa na aba (caminho tab), o ganho fica; retomada na aba', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    assert.equal(await t.music.pause(), 'tab');
    assert.deepEqual(t.bridge.calls, ['pause']);
    const m = t.chain().mute.gain;
    assert.deepEqual(m.events, [`target 0 @0 tc=${DUCK_ATTACK_TC}`, `target 1 @0 tc=${DUCK_RELEASE_TC}`],
      'silêncio na hora e, com a aba pausada, o ganho volta (a pessoa pode dar play na aba)');
    assert.equal(await t.music.resume(), 'tab');
    assert.deepEqual(t.bridge.calls, ['pause', 'resume']);
    assert.equal(m.value, 1);
  });

  test('sem permissão: plano B, mudo enquanto pausado; a retomada só devolve o som', async () => {
    const t = setup();
    t.bridge.reply = () => ({ ok: false, reason: 'no-permission' });
    await t.music.connect('s', SRC);
    assert.equal(await t.music.pause(), 'mute');
    assert.equal(t.chain().mute.gain.value, 0);
    assert.equal(await t.music.resume(), 'mute');
    assert.deepEqual(t.bridge.calls, ['pause'], 'nada a retomar na aba');
    assert.equal(t.chain().mute.gain.value, 1);
  });

  test('a pausa na aba não achou mídia tocando (acted: false): plano B, mudo, e a retomada não vai à aba', async () => {
    const t = setup();
    t.bridge.reply = () => ({ ok: true, acted: false });
    await t.music.connect('s', SRC);
    assert.equal(await t.music.pause(), 'mute');
    assert.equal(t.chain().mute.gain.value, 0, 'a aba segue tocando: o leitor zera');
    assert.equal(await t.music.resume(), 'mute');
    assert.deepEqual(t.bridge.calls, ['pause']);
    assert.equal(t.chain().mute.gain.value, 1);
  });

  test('a pausa na aba falha (ou o canal cai): plano B', async () => {
    const t = setup();
    t.bridge.media = () => Promise.reject(new Error('canal caiu'));
    await t.music.connect('s', SRC);
    assert.equal(await t.music.pause(), 'mute');
    assert.equal(t.chain().mute.gain.value, 0);
    await t.music.resume();
    assert.equal(t.chain().mute.gain.value, 1);
  });

  test('a retomada na aba falha: o som volta mesmo assim, sem nova tentativa', async () => {
    const t = setup();
    t.bridge.reply = (a) => (a === 'pause' ? { ok: true, acted: true } : { ok: false, reason: 'failed' });
    await t.music.connect('s', SRC);
    await t.music.pause();
    assert.equal(await t.music.resume(), 'mute');
    assert.deepEqual(t.bridge.calls, ['pause', 'resume']);
    assert.equal(t.chain().mute.gain.value, 1);
    await t.music.resume();
    assert.deepEqual(t.bridge.calls, ['pause', 'resume']);
  });

  test('pausa repetida não pede duas vezes; pausa depois de um plano B tenta a aba de novo', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    await t.music.pause();
    await t.music.pause();
    assert.deepEqual(t.bridge.calls, ['pause']);
    await t.music.resume();
    t.bridge.reply = () => ({ ok: false, reason: 'failed' });
    assert.equal(await t.music.pause(), 'mute');
    t.bridge.reply = () => ({ ok: true, acted: true });
    assert.equal(await t.music.pause(), 'tab');
    assert.deepEqual(t.bridge.calls, ['pause', 'resume', 'pause', 'pause']);
    assert.equal(t.chain().mute.gain.value, 1);
  });

  test('fora de ordem: retomar antes da pausa voltar termina tocando, e a aba é retomada', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    t.bridge.hold = true;
    const p = t.music.pause();
    await flush(); // o pedido da pausa já saiu
    const r = t.music.resume();
    assert.equal(t.chain().mute.gain.value, 1, 'o som volta na hora');
    await t.bridge.answer(); // a pausa chega depois: a aba ficou pausada por nós
    await t.bridge.answer(); // e a retomada a devolve
    assert.equal(await p, 'none');
    assert.equal(await r, 'tab');
    assert.deepEqual(t.bridge.calls, ['pause', 'resume']);
    assert.equal(t.chain().mute.gain.value, 1);
  });

  test('sequências aleatórias de pausa e retomada: nunca presa em mudo nem com a aba pausada à toa', async () => {
    let seed = 12345;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let round = 0; round < 60; round++) {
      const t = setup();
      const deny = rnd() < 0.3;
      t.bridge.reply = () => (deny ? { ok: false, reason: 'no-permission' } : { ok: true, acted: true });
      await t.music.connect('s', SRC);
      t.bridge.hold = true;
      let tabPaused = 0; // pausas confirmadas menos retomadas confirmadas
      const all: Promise<unknown>[] = [];
      let last: 'pause' | 'resume' = 'resume';
      for (let i = 0; i < 8; i++) {
        last = rnd() < 0.5 ? 'pause' : 'resume';
        all.push(last === 'pause' ? t.music.pause() : t.music.resume());
        while (t.bridge.pending.length > 0 && rnd() < 0.5) {
          const a = t.bridge.pending[0].action;
          await t.bridge.answer();
          if (!deny) tabPaused += a === 'pause' ? 1 : -1;
        }
      }
      for (;;) {
        await flush();
        if (t.bridge.pending.length === 0) break;
        const a = t.bridge.pending[0].action;
        await t.bridge.answer();
        if (!deny) tabPaused += a === 'pause' ? 1 : -1;
      }
      await Promise.all(all);
      const mute = t.chain().mute.gain.value;
      if (last === 'resume') {
        assert.equal(mute, 1, `rodada ${round}: presa em mudo`);
        assert.equal(tabPaused, 0, `rodada ${round}: a aba ficou pausada`);
      } else if (deny) {
        assert.equal(mute, 0, `rodada ${round}: o plano B tinha de estar mudo`);
      } else {
        assert.equal(tabPaused, 1, `rodada ${round}: a aba devia estar pausada`);
        assert.equal(mute, 1);
      }
      assert.ok(tabPaused === 0 || tabPaused === 1, `rodada ${round}: pausa ou retomada a mais (${tabPaused})`);
    }
  });

  test('conectar com a leitura parada não pausa: cada conexão começa tocando (decisão de 09/12)', async () => {
    const t = setup();
    assert.equal(await t.music.pause(), 'none');
    await t.music.connect('s', SRC);
    await flush();
    assert.equal(t.chain().mute.gain.value, 1);
    assert.deepEqual(t.bridge.calls, []);
    assert.equal(await t.music.pause(), 'tab', 'a transição seguinte da leitura pausa');
  });

  test('a leitura pausa DURANTE o "conectando…": a conexão já entra pausada na aba, e a pausa diz o caminho', async () => {
    let give!: (s: MediaStream) => void;
    const t = setup({ gum: () => new Promise<MediaStream>((r) => { give = r; }) });
    const connecting = t.music.connect('s', SRC);
    assert.equal(t.music.state.state, 'connecting');
    const path = t.music.pause();
    give(new FakeStream() as unknown as MediaStream);
    assert.equal(await connecting, true);
    assert.equal(await path, 'tab', 'espera a conexão e devolve o caminho de verdade');
    assert.deepEqual(t.bridge.calls, ['pause']);
    assert.equal(t.chain().mute.gain.value, 1, 'a aba pausou: o ganho volta (a pessoa pode dar play nela)');
    assert.equal(await t.music.resume(), 'tab');
    assert.deepEqual(t.bridge.calls, ['pause', 'resume']);
  });

  test('pausa durante o "conectando…" sem permissão: mudo e "mute" (a tela avisa o plano B)', async () => {
    let give!: (s: MediaStream) => void;
    const t = setup({ gum: () => new Promise<MediaStream>((r) => { give = r; }) });
    t.bridge.reply = () => ({ ok: false, reason: 'no-permission' });
    const connecting = t.music.connect('s', SRC);
    const path = t.music.pause();
    give(new FakeStream() as unknown as MediaStream);
    await connecting;
    assert.equal(await path, 'mute');
    assert.equal(t.chain().mute.gain.value, 0);
  });

  test('pausa e retomada durante o "conectando…": entra tocando, sem pedido à aba', async () => {
    let give!: (s: MediaStream) => void;
    const t = setup({ gum: () => new Promise<MediaStream>((r) => { give = r; }) });
    const connecting = t.music.connect('s', SRC);
    const path = t.music.pause();
    void t.music.resume();
    give(new FakeStream() as unknown as MediaStream);
    await connecting;
    assert.equal(await path, 'none');
    await flush();
    assert.deepEqual(t.bridge.calls, []);
    assert.equal(t.chain().mute.gain.value, 1);
  });

  test('trocar de aba com a música pausada: a nova começa tocando', async () => {
    const t = setup();
    await t.music.connect('a', SRC);
    await t.music.pause();
    await t.music.connect('b', { ...SRC, tabId: 9 });
    await flush();
    assert.equal(t.chain().mute.gain.value, 1);
    assert.deepEqual(t.bridge.calls, ['pause']);
  });

  test('resposta da aba que chega depois de desconectar é ignorada', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    t.bridge.hold = true;
    const p = t.music.pause();
    await flush();
    t.music.disconnect();
    await t.bridge.answer();
    assert.equal(await p, 'none');
    assert.deepEqual(t.bridge.calls, ['pause']);
  });
});

// ---------------------------------------------------------------- M3: o controle da pessoa e o que toca

describe('Music: o que toca agora e o polling (M3)', () => {
  test('conectada e visível: pergunta já e a cada 5 s; o que a aba diz chega em onNowPlaying', async () => {
    const t = setup();
    t.bridge.nowReply = () => ({ ok: true, result: 'ok', now: NOW() });
    const seen: (MusicNowPlaying | null)[] = [];
    t.music.onNowPlaying((n) => seen.push(n));
    assert.equal(t.music.nowPlaying as MusicNowPlaying | null, null, 'sem música: null');
    await t.music.connect('s', SRC);
    await flush();
    assert.equal(t.bridge.nows, 1, 'ao conectar');
    assert.deepEqual(t.polls.map((x) => x.ms), [NOW_PLAYING_POLL_MS]);
    assert.deepEqual(t.music.nowPlaying, { title: 'Faixa 1', artist: 'Tom', playing: true, can: { playPause: true, previous: true, next: true } });
    assert.deepEqual(seen.at(-1), t.music.nowPlaying);
    t.bridge.nowReply = () => ({ ok: true, result: 'ok', now: NOW({ title: 'Faixa 2' }) });
    t.pollTick();
    await flush();
    assert.equal(t.bridge.nows, 2);
    assert.equal(t.music.nowPlaying?.title, 'Faixa 2', 'o nome muda ao trocar de faixa');
    const n = seen.length;
    t.pollTick();
    await flush();
    assert.equal(seen.length, n, 'nada mudou: não avisa de novo');
  });

  test('sem o que a aba diz (sem permissão): o título da aba da conexão, nada a controlar', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    await flush();
    assert.deepEqual(t.music.nowPlaying, { title: SRC.title, can: { playPause: false, previous: false, next: false } });
  });

  test('o polling para escondido e volta (perguntando já) visível; para ao desconectar e no destroy', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    await flush();
    t.setVisible(false);
    assert.equal(t.polls.length, 0, 'escondido: sem polling');
    t.runLater();
    assert.equal(t.bridge.nows, 1);
    t.setVisible(true);
    assert.equal(t.polls.length, 1);
    assert.equal(t.bridge.nows, 2, 'visível de novo: pergunta já');
    t.setVisible(true);
    assert.equal(t.polls.length, 1, 'não liga dois');
    t.music.disconnect();
    assert.equal(t.polls.length, 0, 'desconectada: sem polling');
    assert.equal(t.music.nowPlaying, null);
    t.setVisible(false);
    t.setVisible(true);
    assert.equal(t.polls.length, 0, 'visível sem música: nada');
    await t.music.connect('s', SRC);
    assert.equal(t.polls.length, 1);
    t.music.destroy();
    assert.equal(t.polls.length, 0);
    assert.equal(t.vis.listeners.size, 0, 'destroy solta a visibilidade');
  });

  test('conectar com o leitor escondido não liga o polling', async () => {
    const t = setup({ visible: false });
    await t.music.connect('s', SRC);
    assert.equal(t.polls.length, 0);
    assert.equal(t.bridge.nows, 0);
  });

  test('a trilha acaba sozinha: o polling para e o que toca vira null', async () => {
    const t = setup();
    const seen: (MusicNowPlaying | null)[] = [];
    t.music.onNowPlaying((n) => seen.push(n));
    await t.music.connect('s', SRC);
    t.streams[0].tracks[0].end();
    assert.equal(t.polls.length, 0);
    assert.equal(seen.at(-1), null);
  });

  test('resposta do polling que chega depois de desconectar é largada', async () => {
    const t = setup();
    await t.music.connect('s', SRC);
    await flush(); // a pergunta da conexão já voltou (uma por vez)
    let answer!: (r: MusicControlReply) => void;
    t.bridge.now = () => new Promise((r) => (answer = r));
    t.pollTick();
    t.music.disconnect();
    answer({ ok: true, result: 'ok', now: NOW() });
    await flush();
    assert.equal(t.music.nowPlaying, null);
  });
});

describe('Music: o controle da pessoa (M3)', () => {
  async function playing(over: Partial<MusicTabNow> = {}) {
    const t = setup();
    t.bridge.nowReply = () => ({ ok: true, result: 'ok', now: NOW(over) });
    await t.music.connect('s', SRC);
    await flush();
    return t;
  }

  test('cada ação vai ao background na ordem; depois confere de novo em 1,5 s', async () => {
    const t = await playing();
    for (const a of ['previous', 'next', 'pause', 'play'] as const) assert.equal(await t.music.control(a), 'ok');
    assert.deepEqual(t.bridge.controls, ['previous', 'next', 'pause', 'play']);
    assert.deepEqual(t.laters.map((x) => x.ms), [CONTROL_REFRESH_MS], 'um só pendente (o último)');
    const before = t.bridge.nows;
    t.runLater();
    await flush();
    assert.equal(t.bridge.nows, before + 1);
  });

  test('pausa da pessoa: o play da leitura NÃO a retoma; a pausa da leitura não mexe nem emudece', async () => {
    const t = await playing();
    assert.equal(await t.music.control('pause'), 'ok');
    assert.deepEqual({ hold: t.music.nowPlaying?.hold, playing: t.music.nowPlaying?.playing }, { hold: 'person', playing: false });
    assert.equal(await t.music.pause(), 'tab', 'a leitura parou: sem plano B (sem aviso)');
    assert.equal(await t.music.resume(), 'mute');
    await flush();
    assert.deepEqual(t.bridge.calls, [], 'nem pausa nem retomada na aba: a música é da pessoa');
    assert.equal(t.chain().mute.gain.value, 1, 'nunca muda');
    assert.equal(t.music.nowPlaying?.hold, 'person', 'continua pausada pela pessoa');
  });

  test('play da pessoa com a leitura parada: toca, e a pausa da leitura sai (a retomada dela não vai à aba)', async () => {
    const t = await playing();
    assert.equal(await t.music.pause(), 'tab');
    assert.equal(t.music.nowPlaying?.hold, 'reading');
    assert.equal(await t.music.control('play'), 'ok');
    assert.deepEqual({ hold: t.music.nowPlaying?.hold, playing: t.music.nowPlaying?.playing }, { hold: undefined, playing: true });
    await t.music.resume();
    assert.deepEqual(t.bridge.calls, ['pause'], 'a retomada da leitura não tem mais o que retomar');
    assert.equal(await t.music.pause(), 'tab', 'a próxima pausa da leitura segura de novo');
    assert.deepEqual(t.bridge.calls, ['pause', 'pause']);
  });

  test('play da pessoa durante o plano B (mudo): o som volta já', async () => {
    const t = await playing();
    t.bridge.reply = () => ({ ok: false, reason: 'no-permission' });
    assert.equal(await t.music.pause(), 'mute');
    assert.equal(t.chain().mute.gain.value, 0);
    t.bridge.controlReply = () => ({ ok: false, reason: 'no-permission' });
    assert.equal(await t.music.control('play'), 'ok', 'tirar o mudo É o play: a aba tocava o tempo todo (sem aviso)');
    assert.equal(t.chain().mute.gain.value, 1, 'o play da pessoa tira o mudo mesmo sem chegar ao player');
    assert.equal(t.music.nowPlaying?.hold, undefined);
  });

  test('pausa que não chegou ao player: unsupported ou failed, e a pausa não vira da pessoa', async () => {
    const t = await playing();
    t.bridge.controlReply = () => ({ ok: false, reason: 'no-permission' });
    assert.equal(await t.music.control('pause'), 'unsupported');
    assert.equal(t.music.nowPlaying?.hold, undefined);
    t.bridge.controlReply = () => ({ ok: true, result: 'unsupported', now: NOW() });
    assert.equal(await t.music.control('next'), 'unsupported');
    t.bridge.controlReply = () => ({ ok: false, reason: 'failed' });
    assert.equal(await t.music.control('pause'), 'failed');
    assert.equal(t.music.nowPlaying?.hold, undefined);
    t.bridge.control = () => Promise.reject(new Error('x'));
    assert.equal(await t.music.control('next'), 'failed');
  });

  test('sem música: unsupported, sem pedido', async () => {
    const t = setup();
    assert.equal(await t.music.control('play'), 'unsupported');
    assert.deepEqual(t.bridge.controls, []);
  });

  test('desconectou no meio do pedido: failed, e a resposta velha é largada', async () => {
    const t = await playing();
    let answer!: (r: MusicControlReply) => void;
    t.bridge.control = () => new Promise((r) => (answer = r));
    const p = t.music.control('pause');
    await flush();
    t.music.disconnect();
    answer({ ok: true, result: 'ok', now: NOW() });
    assert.equal(await p, 'failed');
    assert.equal(t.music.nowPlaying, null);
  });
});

describe('Music: play e pausa feitos na própria aba (M3)', () => {
  async function playing() {
    const t = setup();
    t.bridge.nowReply = () => ({ ok: true, result: 'ok', now: NOW({ playing: true }) });
    await t.music.connect('s', SRC);
    await flush();
    return t;
  }
  const say = (t: Awaited<ReturnType<typeof playing>>, playingNow: boolean | null) => {
    t.bridge.nowReply = () => ({ ok: true, result: 'ok', now: NOW({ playing: playingNow }) });
  };

  test('tocava e o polling viu parada sem ser por nós DUAS vezes seguidas: a pausa é da pessoa, e o play da leitura não a desfaz', async () => {
    const t = await playing();
    say(t, false);
    t.pollTick();
    await flush();
    assert.equal(t.music.nowPlaying?.hold, undefined, 'uma leitura só pode ser troca de faixa');
    t.pollTick();
    await flush();
    assert.equal(t.music.nowPlaying?.hold, 'person');
    await t.music.pause();
    await t.music.resume();
    assert.deepEqual(t.bridge.calls, []);
    say(t, true); // a pessoa deu play lá
    t.pollTick();
    await flush();
    assert.equal(t.music.nowPlaying?.hold, undefined);
    assert.equal(t.music.nowPlaying?.playing, true);
  });

  test('play na aba durante a pausa da leitura: a música é dela de novo (sem mudo, e a retomada não vai à aba)', async () => {
    const t = await playing();
    await t.music.pause();
    assert.equal(t.music.nowPlaying?.hold, 'reading');
    t.advance(CONTROL_SETTLE_MS);
    say(t, true);
    t.pollTick();
    await flush();
    assert.equal(t.music.nowPlaying?.hold, undefined);
    assert.equal(t.chain().mute.gain.value, 1);
    await t.music.resume();
    assert.deepEqual(t.bridge.calls, ['pause']);
  });

  test('leitura começada logo depois de uma ação nossa não conta (o player ainda não reagiu)', async () => {
    const t = await playing();
    await t.music.pause(); // a leitura pausou agora
    say(t, true); // a resposta ainda diz "tocando"
    t.pollTick(CONTROL_SETTLE_MS - 1);
    await flush();
    assert.equal(t.music.nowPlaying?.hold, 'reading', 'não virou "a pessoa deu play"');
    await t.music.resume();
    say(t, false); // ainda "parada", de antes da retomada
    t.pollTick(10);
    await flush();
    assert.equal(t.music.nowPlaying?.hold, undefined, 'não virou "a pessoa pausou"');
  });

  test('a aba não diz (playing null): nada se deduz', async () => {
    const t = await playing();
    say(t, null);
    t.pollTick();
    await flush();
    assert.equal(t.music.nowPlaying?.hold, undefined);
    assert.equal(t.music.nowPlaying?.playing, true, 'fica o último que ela disse');
  });

  test('a pausa da leitura acha a música já parada pela pessoa (idle): sem plano B, e o play da leitura não a retoma', async () => {
    const t = await playing();
    t.bridge.reply = (a) => (a === 'pause' ? { ok: true, acted: false, idle: true } : { ok: true, acted: true });
    assert.equal(await t.music.pause(), 'tab');
    assert.equal(t.chain().mute.gain.value, 1);
    assert.equal(t.music.nowPlaying?.hold, 'person');
    await t.music.resume();
    assert.deepEqual(t.bridge.calls, ['pause']);
  });
});

describe('Music: troca de faixa, pausa que não confirmou e ⏮/⏭ com a leitura segurando (M3)', () => {
  async function playing() {
    const t = setup();
    t.bridge.nowReply = () => ({ ok: true, result: 'ok', now: NOW({ playing: true }) });
    await t.music.connect('s', SRC);
    await flush();
    return t;
  }
  const say = (t: Awaited<ReturnType<typeof playing>>, playingNow: boolean | null) => {
    t.bridge.nowReply = () => ({ ok: true, result: 'ok', now: NOW({ playing: playingNow }) });
  };
  const LOUD = lin(-20);

  test('fim de faixa com autoplay e a leitura pausa nessa hora: a música fica muda, e a faixa nova tocando não a desfaz', async () => {
    const t = await playing();
    t.bridge.reply = () => ({ ok: true, acted: false }); // tab-media: acabou/carregando não é idle
    assert.equal(await t.music.pause(), 'mute');
    assert.equal(t.chain().mute.gain.value, 0);
    assert.equal(t.music.nowPlaying?.hold, 'reading');
    t.advance(CONTROL_SETTLE_MS);
    t.pollTick(); // a faixa nova saiu tocando
    await flush();
    assert.equal(t.chain().mute.gain.value, 0, 'continua muda');
    assert.equal(t.music.nowPlaying?.hold, 'reading');
    await t.music.resume();
    assert.equal(t.chain().mute.gain.value, 1);
  });

  test(`"parada" só vira pausa da pessoa com ${PERSON_PAUSE_READS} leituras seguidas: o instante parado entre faixas não conta`, async () => {
    const t = await playing();
    say(t, false);
    t.pollTick();
    await flush();
    say(t, true); // a próxima começou
    t.pollTick();
    await flush();
    say(t, false);
    t.pollTick();
    await flush();
    assert.equal(t.music.nowPlaying?.hold, undefined, 'nunca duas seguidas');
    t.pollTick();
    await flush();
    assert.equal(t.music.nowPlaying?.hold, 'person');
  });

  test('a calma depois de uma ação conta da RESPOSTA dela (o background pode demorar)', async () => {
    const t = await playing();
    let answer!: (r: MusicControlReply) => void;
    t.bridge.control = () => new Promise((r) => (answer = r));
    const p = t.music.control('pause');
    t.advance(3_000); // a ida ao background demorou
    await flush();
    answer({ ok: true, result: 'ok', now: NOW({ playing: false }) });
    assert.equal(await p, 'ok');
    say(t, true); // o player ainda não reagiu
    t.pollTick(CONTROL_SETTLE_MS - 1);
    await flush();
    assert.equal(t.music.nowPlaying?.hold, 'person', 'contada do pedido, esta leitura teria virado "deu play na aba"');
  });

  test('o polling não pergunta de novo com uma pergunta em andamento', async () => {
    const t = await playing();
    let n = 0;
    t.bridge.now = () => {
      n++;
      return new Promise(() => {});
    };
    t.pollTick();
    t.pollTick();
    t.runLater();
    assert.equal(n, 1);
  });

  test('pausa da leitura com o ⏯ da pessoa ainda a caminho: emudece já; se o ⏯ não chegou, a leitura pausa a aba', async () => {
    const t = await playing();
    let answer!: (r: MusicControlReply) => void;
    t.bridge.control = () => new Promise((r) => (answer = r));
    const c = t.music.control('pause');
    const p = t.music.pause();
    assert.equal(t.chain().mute.gain.value, 0, 'sem a confirmação, a pausa da pessoa não segura nada');
    await flush();
    answer({ ok: false, reason: 'no-permission' });
    assert.equal(await c, 'unsupported');
    assert.equal(await p, 'tab');
    assert.deepEqual(t.bridge.calls, ['pause'], 'não ficou presa: a leitura pausou a aba');
    assert.equal(t.music.nowPlaying?.hold, 'reading');
  });

  test('pausa da pessoa que a aba não confirma (playing null): o medidor ouvindo música a desfaz, e a leitura volta a segurar', async () => {
    const t = await playing();
    t.bridge.controlReply = () => ({ ok: true, result: 'ok', now: NOW({ playing: null }) });
    say(t, null);
    assert.equal(await t.music.control('pause'), 'ok');
    assert.equal(t.music.nowPlaying?.hold, 'person');
    for (let i = 0; i < HEARD_READS; i++) t.read(LOUD); // ~1 s, ainda dentro da calma: pode ser o rabo do som
    assert.equal(t.music.nowPlaying?.hold, 'person');
    t.advance(CONTROL_SETTLE_MS);
    for (let i = 0; i < HEARD_READS - 1; i++) t.read(LOUD);
    t.read(lin(SILENCE_DBFS - 10)); // um silêncio zera a conta
    for (let i = 0; i < HEARD_READS - 1; i++) t.read(LOUD);
    assert.equal(t.music.nowPlaying?.hold, 'person');
    t.read(LOUD);
    assert.equal(t.music.nowPlaying?.hold, undefined, 'a pessoa deu play onde a aba não diz');
    assert.equal(t.music.nowPlaying?.playing, true);
    assert.equal(await t.music.pause(), 'tab');
    assert.deepEqual(t.bridge.calls, ['pause'], 'a pausa da leitura agiu');
  });

  test('idle que o medidor desmente: a leitura volta a segurar, e idle não vale até a retomada (mudo, sem laço)', async () => {
    const t = await playing();
    t.bridge.reply = (a) => (a === 'pause' ? { ok: true, acted: false, idle: true } : { ok: true, acted: true });
    assert.equal(await t.music.pause(), 'tab');
    assert.equal(t.music.nowPlaying?.hold, 'person');
    t.advance(CONTROL_SETTLE_MS);
    for (let i = 0; i < HEARD_READS; i++) t.read(LOUD);
    await flush();
    assert.deepEqual(t.bridge.calls, ['pause', 'pause'], 'tentou pausar de novo');
    assert.equal(t.music.nowPlaying?.hold, 'reading');
    assert.equal(t.chain().mute.gain.value, 0, 'a aba disse idle de novo: não vale, fica mudo');
    t.advance(CONTROL_SETTLE_MS);
    for (let i = 0; i < HEARD_READS * 3; i++) t.read(LOUD);
    await flush();
    assert.deepEqual(t.bridge.calls, ['pause', 'pause'], 'sem laço');
    await t.music.resume();
    assert.equal(t.chain().mute.gain.value, 1);
  });

  test('play da pessoa que não chegou ao player, com a aba pausada pela leitura: as pausas voltam a valer', async () => {
    const t = await playing();
    assert.equal(await t.music.pause(), 'tab');
    t.bridge.controlReply = () => ({ ok: false, reason: 'failed' });
    assert.equal(await t.music.control('play'), 'failed');
    assert.equal(t.music.nowPlaying?.hold, 'reading');
    assert.equal(t.chain().mute.gain.value, 1, 'a aba segue pausada: sem mudo');
    await t.music.resume();
    assert.deepEqual(t.bridge.calls, ['pause', 'resume'], 'a retomada da leitura ainda retoma');
  });

  test('⏭ com a aba pausada pela leitura: não mexe na pausa; a faixa nova saindo tocando é segurada de novo', async () => {
    const t = await playing();
    assert.equal(await t.music.pause(), 'tab');
    t.bridge.controlReply = () => ({ ok: true, result: 'ok', now: NOW({ playing: false }) });
    assert.equal(await t.music.control('next'), 'ok');
    assert.equal(t.music.nowPlaying?.hold, 'reading');
    assert.equal(t.chain().mute.gain.value, 0, 'o mudo cobre o começo da faixa nova');
    say(t, true);
    t.runLater();
    await flush();
    assert.deepEqual(t.bridge.calls, ['pause', 'pause'], 'pausou de novo na aba');
    assert.equal(t.chain().mute.gain.value, 1);
    assert.equal(t.music.nowPlaying?.hold, 'reading');
    await t.music.resume();
    assert.deepEqual(t.bridge.calls, ['pause', 'pause', 'resume']);
  });

  test('⏮ com a aba pausada pela leitura e a faixa que NÃO sai tocando: a retomada da leitura a retoma', async () => {
    const t = await playing();
    assert.equal(await t.music.pause(), 'tab');
    t.bridge.controlReply = () => ({ ok: true, result: 'ok', now: NOW({ playing: false }) });
    assert.equal(await t.music.control('previous'), 'ok');
    say(t, false);
    t.runLater();
    await flush();
    assert.deepEqual(t.bridge.calls, ['pause']);
    await t.music.resume();
    assert.deepEqual(t.bridge.calls, ['pause', 'resume']);
    assert.equal(t.chain().mute.gain.value, 1);
  });

  test('⏭ já respondendo "tocando": a leitura segura de novo sem esperar o polling; plano B fica mudo', async () => {
    const t = await playing();
    assert.equal(await t.music.pause(), 'tab');
    t.bridge.reply = () => ({ ok: true, acted: false }); // a pausa nova não acha o que pausar
    t.bridge.controlReply = () => ({ ok: true, result: 'ok', now: NOW({ playing: true }) });
    assert.equal(await t.music.control('next'), 'ok');
    await flush();
    assert.deepEqual(t.bridge.calls, ['pause', 'pause']);
    assert.equal(t.chain().mute.gain.value, 0, 'plano B: mudo');
    assert.equal(t.music.nowPlaying?.hold, 'reading');
  });
});
