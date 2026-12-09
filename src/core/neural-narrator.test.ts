import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { FakeContext, FakeOut, type FakeNode, type FakeSource } from './audio-test-helpers.ts';
import { BLOCK_GAP_S, SENTENCE_GAP_S } from './chunks.ts';
import { LIMITER_MAKEUP } from './ambience.ts';
import { VOICE_CHAIN_LATENCY_S } from './voice-level.ts';
import { JUMP_DELAY_MS } from './narrator.ts';
import { buildTestModel } from './narrator-test-helpers.ts';
import {
  COARSE_TICK_MS, MAX_IN_FLIGHT, MAX_START_DELAY_S, NeuralNarrator, PAUSE_FADE_S, PREFETCH_S, RESUME_FADE_S, RESUME_LEAD_S, START_LEAD_S,
  type NeuralNarratorEvents, type TtsPort,
} from './neural-narrator.ts';
import type { ReadingModel, TtsRequest, TtsResponse, VoiceStatus } from './types.ts';

const FRAME_MS = 1000 / 60;
/** Duração falsa de cada palavra a 1×, e o silêncio que o motor deixa antes da primeira. */
const WORD_S = 0.3;
const LEAD_S = 0.05;

type Synth = Extract<TtsRequest, { type: 'synth' }>;

/** O Worker falso: guarda os pedidos e responde quando o teste manda (o `drop` descarta como o despachante). */
class FakePort implements TtsPort {
  posts: TtsRequest[] = [];
  handler: ((msg: TtsResponse) => void) | null = null;
  terminated = 0;
  answered = new Set<number>();
  below = -Infinity;
  post(msg: TtsRequest): void {
    this.posts.push(msg);
    if (msg.type === 'drop') this.below = Math.max(this.below, msg.below);
  }
  onMessage(h: (msg: TtsResponse) => void): void {
    this.handler = h;
  }
  terminate(): void {
    this.terminated++;
  }
  get load(): Extract<TtsRequest, { type: 'load' }> | undefined {
    return this.posts.find((p): p is Extract<TtsRequest, { type: 'load' }> => p.type === 'load');
  }
  /** Pedidos de síntese ainda sem resposta e não descartados. */
  pending(): Synth[] {
    return this.posts.filter((p): p is Synth => p.type === 'synth' && !this.answered.has(p.id) && p.id >= this.below);
  }
  synths(): Synth[] {
    return this.posts.filter((p): p is Synth => p.type === 'synth');
  }
  drops(): number[] {
    return this.posts.filter((p) => p.type === 'drop').map((p) => (p as { below: number }).below);
  }
  send(msg: TtsResponse): void {
    this.handler?.(msg);
  }
  loaded(): void {
    this.send({ type: 'loaded', voice: 'kitten-bella', ms: 10, threads: 3, isolated: true });
  }
  /** Responde o pedido (o mais velho pendente, por padrão) com um áudio falso de WORD_S/rate por palavra. */
  answer(req: Synth | undefined = this.pending()[0]): Synth {
    if (!req) throw new Error('nenhum pedido pendente');
    this.answered.add(req.id);
    this.send(fakeAudio(req));
    return req;
  }
  answerAll(): void {
    for (let r = this.pending()[0]; r; r = this.pending()[0]) this.answer(r);
  }
}

/** Áudio falso: a palavra k começa em LEAD_S + k·WORD_S/rate; pcm[0] guarda o id (para achar o trecho na fonte). */
function fakeAudio(req: Synth): TtsResponse {
  const d = WORD_S / req.rate;
  const n = req.words.length;
  const starts = Array.from({ length: n }, (_, k) => LEAD_S + k * d);
  const ends = starts.map((s) => s + d * 0.8);
  const duration = LEAD_S + n * d + 0.08;
  const pcm = new Float32Array(Math.round(duration * 24000));
  pcm[0] = req.id;
  return { type: 'audio', id: req.id, pcm, sampleRate: 24000, starts, ends, duration, rms: 0.1, peak: 0.5, genMs: 100, timing: 'exact' };
}

interface Log {
  events: string[];
  words: Array<{ word: number; heard: number }>;
}

function harness(model: ReadingModel, opts: { latency?: number; port?: FakePort; failOut?: boolean; portThrows?: boolean } = {}) {
  const ctx = new FakeContext();
  let perf = 1000;
  ctx.now = () => perf;
  ctx.latency = opts.latency ?? 0;
  const out = new FakeOut(ctx);
  out.fail = opts.failOut ?? false;
  const port = opts.port ?? new FakePort();
  let ports = 0;
  let frames: Array<() => void> = [];
  const timers = new Map<number, { due: number; fn: () => void }>();
  let nextTimer = 1;
  let hidden = false;
  const log: Log = { events: [], words: [] };
  const audio: TtsResponse[] = [];
  const events: NeuralNarratorEvents = {
    onWord: (i) => {
      log.events.push(`word ${i}`);
      log.words.push({ word: i, heard: ctx.currentTime - ctx.latency });
    },
    onPlayState: (p) => log.events.push(`play ${p}`),
    onEnd: () => log.events.push('end'),
    onNotice: (m) => log.events.push(`notice ${m}`),
    onVoiceStatus: (s: VoiceStatus) => log.events.push(`status ${s.state}`),
    onWaiting: (w) => log.events.push(`wait ${w}`),
    onChunkStats: (s) => log.events.push(`stats ${s.genMs} ${s.duration.toFixed(2)}`),
    onEngineError: (stage, m) => log.events.push(`error ${stage} ${m}`),
  };
  const n = new NeuralNarrator(model, events, {
    voice: 'kitten-bella',
    out,
    createPort: () => {
      ports++;
      if (opts.portThrows) throw new Error('sem Worker');
      const p = port;
      const send = p.send.bind(p);
      p.send = (m) => { if (m.type === 'audio') audio.push(m); send(m); };
      return p;
    },
    now: () => perf,
    frame: (cb) => { frames.push(cb); return frames.length; },
    cancelFrame: () => { frames = []; },
    setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { due: perf + ms, fn }); return id; },
    clearTimer: (h) => { timers.delete(h as number); },
    hidden: () => hidden,
    base: 'chrome-extension://abc/',
    trace: null,
  });

  /** Avança o relógio em quadros de 1/60 s (perf e AudioContext juntos), com os timers e os quadros. */
  function advance(ms: number, frameMs = FRAME_MS): void {
    let left = ms;
    while (left > 1e-9) {
      const dt = Math.min(frameMs, left);
      left -= dt;
      perf += dt;
      ctx.currentTime += dt / 1000;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.due <= perf + 1e-9).sort((a, b) => a[1].due - b[1].due)[0];
        if (!due) break;
        timers.delete(due[0]);
        due[1].fn();
      }
      if (!hidden) {
        const run = frames;
        frames = [];
        for (const f of run) f();
      }
    }
  }

  /** O instante (relógio do contexto) em que o começo da palavra w sai do alto-falante, pela fonte que a toca (mais o pre-delay do limitador). */
  function scheduledAt(w: number): number[] {
    const out: number[] = [];
    for (const s of ctx.sources) {
      if (s.startedAt === null || !s.buffer) continue;
      const a = audio.find((x) => x.type === 'audio' && x.id === s.buffer!.data[0]) as Extract<TtsResponse, { type: 'audio' }> | undefined;
      const req = port.synths().find((r) => r.id === a?.id);
      if (!a || !req) continue;
      const first = firstWordOf(model, req);
      const k = w - first;
      if (k < 0 || k >= a.starts.length) continue;
      const t = s.startedAt + a.starts[k] - s.offset + VOICE_CHAIN_LATENCY_S;
      if (a.starts[k] >= s.offset - 1e-9 && (s.stoppedAt === null || s.stoppedAt > t)) out.push(t);
    }
    return out;
  }

  return {
    n, ctx, out, port, log, timers, audio,
    get ports() { return ports; },
    advance, scheduledAt,
    setHidden: (h: boolean) => { hidden = h; },
    get perf() { return perf; },
    get frameCount() { return frames.length; },
  };
}

/** A primeira palavra (índice global) de um pedido: acha pelo texto. */
function firstWordOf(model: ReadingModel, req: Synth): number {
  for (let i = 0; i < model.words.length; i++) {
    const w = model.words[i];
    const block = model.blocks[w.block].text;
    if (block.slice(w.start, w.start + req.text.length) === req.text) return i;
  }
  throw new Error(`trecho não achado: ${req.text}`);
}

const PARA1 = ['One two three four five.', 'Six seven eight nine ten eleven.'];
const PARA2 = ['Twelve thirteen fourteen fifteen.'];
const MODEL = buildTestModel([PARA1, PARA2], 'en', true);
const LAST = MODEL.words.length - 1;

/**
 * Toca do começo: carga, e o Worker responde tudo o que vier, o trecho seguinte antes da cabeça (assim o
 * primeiro som não espera por ele e os tempos dos testes ficam os do START_LEAD_S).
 */
function startPlaying(h: ReturnType<typeof harness>): void {
  h.n.play();
  h.port.loaded();
  for (const r of h.port.pending().reverse()) h.port.answer(r);
  h.port.answerAll();
}

/** Confere a sincronia de todas as palavras emitidas desde `from` no log: 0 ≤ emitido − agendado < 1 quadro. */
function assertSync(h: ReturnType<typeof harness>, from = 0, skip = new Set<number>()): number {
  let checked = 0;
  for (const { word, heard } of h.log.words.slice(from)) {
    if (skip.has(word)) continue;
    const sched = h.scheduledAt(word);
    assert.ok(sched.length > 0, `palavra ${word} sem agendamento`);
    const best = sched.reduce((a, b) => (Math.abs(heard - a) < Math.abs(heard - b) ? a : b));
    const lateMs = (heard - best) * 1000;
    assert.ok(lateMs >= -1, `palavra ${word} emitida ${(-lateMs).toFixed(2)} ms ANTES de ser ouvida`);
    assert.ok(lateMs < FRAME_MS + 1e-6, `palavra ${word} emitida ${lateMs.toFixed(2)} ms depois (mais de um quadro)`);
    checked++;
  }
  return checked;
}

// ---------------------------------------------------------------- contrato

describe('contrato com a fachada', () => {
  test('construtor barato e mudo: nada de Worker, contexto ou evento', () => {
    const h = harness(MODEL);
    assert.equal(h.ports, 0);
    assert.equal(h.out.ensured, 0);
    assert.deepEqual(h.log.events, []);
    assert.equal(h.n.current, 0);
    assert.equal(h.n.playing, false);
  });

  test('jumpTo parado com o motor frio só move a palavra', () => {
    const h = harness(MODEL);
    h.n.jumpTo(7);
    assert.deepEqual(h.log.events, ['word 7']);
    assert.equal(h.ports, 0);
    assert.equal(h.n.current, 7);
  });

  test('preload: carrega e gera a cabeça na palavra atual, sem tocar; repetido não faz nada', () => {
    const h = harness(MODEL);
    h.n.jumpTo(5);
    h.n.preload();
    assert.deepEqual(h.port.load, { type: 'load', voice: 'kitten-bella', base: 'chrome-extension://abc/', threads: 0 });
    assert.equal(h.port.synths().length, 1, 'a cabeça já vai na fila do Worker (atrás do load)');
    assert.equal(firstWordOf(MODEL, h.port.synths()[0]), 5);
    h.port.loaded();
    h.port.answer();
    h.n.preload();
    assert.equal(h.ports, 1);
    assert.deepEqual(h.log.events, ['word 5', 'status loading', 'status ready', 'stats 100 1.93']);
    assert.equal(h.out.ensured, 0, 'sem contexto: o preload não toca');
    assert.equal(h.n.playing, false);
  });

  test('play frio: onPlayState(true) primeiro, carga, onWaiting(true) síncrono; o som começa e a espera sai', () => {
    const h = harness(MODEL);
    h.n.play();
    assert.deepEqual(h.log.events, ['play true', 'status loading', 'wait true']);
    assert.equal(h.out.ensured, 1, 'contexto pedido dentro do play (gesto)');
    h.port.loaded();
    const [head, second] = h.port.pending();
    h.port.answer(second);
    h.port.answer(head);
    assert.deepEqual(h.log.events.slice(3), ['status ready', 'stats 100 1.03', 'stats 100 1.63', 'wait false']);
    const src = h.ctx.sources[0];
    // o terceiro trecho já foi pedido: o começo pode esperar um pouco por ele (ver o teste seguinte)
    const delay = src.startedAt! - (h.ctx.currentTime + START_LEAD_S);
    assert.ok(delay >= -1e-9 && delay <= MAX_START_DELAY_S, `atraso ${delay}`);
    assert.equal(src.offset, 0);
  });

  test('play frio com só a cabeça pronta: o primeiro som espera o que o trecho seguinte ainda leva, no máximo 2 s', () => {
    const h = harness(MODEL);
    h.n.play();
    h.port.loaded();
    h.port.answer();
    const src = h.ctx.sources[0];
    const delay = src.startedAt! - (h.ctx.currentTime + START_LEAD_S);
    assert.ok(delay > 0.1 && delay <= MAX_START_DELAY_S, `atraso ${delay.toFixed(3)} s`);
    assert.ok(h.log.events.includes('wait false'), 'a espera sai quando o som está agendado');
  });

  test('play com a cabeça em cache (preload): toca na hora, sem espera', () => {
    const h = harness(MODEL);
    h.n.preload();
    h.port.loaded();
    h.port.answer();
    h.log.events.length = 0;
    h.n.play();
    assert.deepEqual(h.log.events, ['play true']);
    assert.equal(h.ctx.sources.length, 1);
  });

  test('os comandos nunca lançam: sem contexto, erro de carga antes do onPlayState(false)', () => {
    const h = harness(MODEL, { failOut: true });
    assert.doesNotThrow(() => h.n.play());
    assert.deepEqual(h.log.events, ['play true', 'error load sem contexto', 'play false']);
    const h2 = harness(MODEL, { portThrows: true });
    assert.doesNotThrow(() => h2.n.jumpTo(3, true));
    assert.deepEqual(h2.log.events, ['word 3', 'play true', 'status loading', 'error load sem Worker', 'play false']);
    assert.equal(h2.n.playing, false);
  });

  test('erro de carga do Worker: onEngineError antes de onPlayState(false); o Worker sai', () => {
    const h = harness(MODEL);
    h.n.play();
    h.port.send({ type: 'error', id: null, stage: 'load', message: 'modelo faltando' });
    assert.deepEqual(h.log.events, ['play true', 'status loading', 'wait true', 'error load modelo faltando', 'wait false', 'play false']);
    assert.equal(h.port.terminated, 1);
  });

  test('a fachada pode destruir de dentro do evento: depois, nada', () => {
    const h = harness(MODEL);
    const orig = h.log.events.push.bind(h.log.events);
    h.log.events.push = (...e: string[]) => {
      const r = orig(...e);
      if (e[0].startsWith('error load')) h.n.destroy();
      return r;
    };
    h.n.play();
    h.port.send({ type: 'error', id: null, stage: 'load', message: 'x' });
    assert.equal(h.log.events.at(-1), 'error load x', 'nenhum evento depois do destroy');
  });
});

// ---------------------------------------------------------------- sincronia

describe('sincronia (quadros falsos de 16,7 ms)', () => {
  test('cada palavra sai no primeiro quadro em que é ouvida: 0 ≤ atraso < 1 quadro, nunca antes; até o fim', () => {
    const h = harness(MODEL);
    startPlaying(h);
    for (let i = 0; i < 400 && h.n.playing; i++) {
      h.port.answerAll();
      h.advance(50);
    }
    assert.ok(!h.n.playing);
    const words = h.log.words.map((w) => w.word);
    assert.deepEqual(words, Array.from({ length: LAST }, (_, i) => i + 1), 'todas, em ordem, uma vez (a 0 já estava)');
    assert.equal(assertSync(h), LAST);
    assert.deepEqual(h.log.events.slice(-2), ['play false', 'end']);
  });

  test('com latência de saída: a palavra espera o som sair do alto-falante', () => {
    const h = harness(MODEL, { latency: 0.08 });
    startPlaying(h);
    h.advance(3000);
    assert.ok(h.log.words.length >= 5);
    assertSync(h);
  });

  test('silêncio agendado entre frases (150 ms) e entre blocos (300 ms)', () => {
    const h = harness(MODEL);
    startPlaying(h);
    h.port.answerAll();
    const starts = h.ctx.sources.map((s) => s.startedAt!);
    const lens = h.ctx.sources.map((s) => s.buffer!.duration);
    const s1 = MODEL.sentences[1].firstWord;
    const s2 = MODEL.sentences[2].firstWord;
    const idx = (w: number) => h.port.synths().findIndex((r) => firstWordOf(MODEL, r) === w);
    const i1 = idx(s1);
    const i2 = idx(s2);
    assert.ok(Math.abs(starts[i1] - (starts[i1 - 1] + lens[i1 - 1] + SENTENCE_GAP_S)) < 1e-9);
    assert.ok(Math.abs(starts[i2] - (starts[i2 - 1] + lens[i2 - 1] + BLOCK_GAP_S)) < 1e-9);
  });

  test('aba escondida: sem quadros, o laço grosso só guarda a última palavra; ao voltar, segue palavra a palavra', () => {
    const h = harness(MODEL);
    startPlaying(h);
    h.advance(400);
    const before = h.log.words.length;
    h.setHidden(true);
    h.advance(2000);
    const hiddenWords = h.log.words.slice(before);
    assert.ok(hiddenWords.length >= 1 && hiddenWords.length <= Math.ceil(2000 / COARSE_TICK_MS), `${hiddenWords.length} palavras escondida`);
    const heardNow = h.ctx.currentTime;
    const due = MODEL.words.findIndex((_, w) => (h.scheduledAt(w)[0] ?? Infinity) > heardNow) - 1;
    assert.ok(h.n.current >= due - 1, 'a posição acompanha (no máximo um tique grosso atrás)');
    h.setHidden(false);
    const back = h.log.words.length;
    h.advance(1500);
    assertSync(h, back + 1);
  });
});

// ---------------------------------------------------------------- pausa, retomada, salto, velocidade

describe('relógio ouvido (getOutputTimestamp)', () => {
  const heardOf = (h: ReturnType<typeof harness>) => (h.n as unknown as { heard(): number }).heard();

  test('carimbo atrasado 10 ms, com latência de 20 ms: extrapola até currentTime − latência', () => {
    const h = harness(MODEL, { latency: 0.02 });
    startPlaying(h);
    h.advance(500);
    h.ctx.stampLagMs = 10;
    assert.ok(Math.abs(heardOf(h) - (h.ctx.currentTime - 0.02)) < 1e-9);
    const from = h.log.words.length;
    h.advance(1500);
    assert.ok(assertSync(h, from) >= 3, 'a sincronia segue com o carimbo atrasado');
  });

  test('carimbo que extrapolaria além do currentTime: fica no currentTime', () => {
    const h = harness(MODEL);
    startPlaying(h);
    h.advance(500);
    h.ctx.stampLagMs = 10;
    h.ctx.stampPerfExtraMs = 50; // o performanceTime do carimbo mais velho que o contextTime dele
    assert.equal(heardOf(h), h.ctx.currentTime);
  });

  test('contexto parado (state ≠ running): sem extrapolar, o ouvido é o do carimbo', () => {
    const h = harness(MODEL, { latency: 0.02 });
    startPlaying(h);
    h.advance(500);
    h.ctx.stampLagMs = 10;
    h.ctx.state = 'suspended';
    assert.ok(Math.abs(heardOf(h) - (h.ctx.currentTime - 0.02 - 0.01)) < 1e-9);
  });

  test('sem carimbo: currentTime − outputLatency', () => {
    const h = harness(MODEL, { latency: 0.02 });
    startPlaying(h);
    h.advance(500);
    h.ctx.noTimestamp = true;
    h.ctx.outputLatency = 0.02;
    assert.ok(Math.abs(heardOf(h) - (h.ctx.currentTime - 0.02)) < 1e-9);
  });
});

describe('pausa e retomada', () => {
  test('pausa: a palavra fica a ouvida, fade de 15 ms na fonte que soa, as futuras nem começam', () => {
    const h = harness(MODEL);
    startPlaying(h);
    h.advance(1000);
    const word = h.n.current;
    const t = h.ctx.currentTime;
    h.log.events.length = 0;
    h.n.pause();
    assert.deepEqual(h.log.events, ['play false']);
    assert.equal(h.n.current, word);
    const sounding = h.ctx.sources[0];
    const gain = sounding.outputs[0] as FakeNode;
    assert.ok(gain.gain.events.some((e) => e === `ramp 0 @${t + PAUSE_FADE_S}`), gain.gain.events.join());
    assert.equal(sounding.stoppedAt, t + PAUSE_FADE_S);
    for (const s of h.ctx.sources.slice(1)) assert.equal(s.stoppedAt, 0, 'agendada para depois: parada já');
    h.advance(1000);
    assert.deepEqual(h.log.events, ['play false'], 'pausado, nada de palavra nem de espera');
  });

  test('retomada em cache: imediata, do início da palavra menos 10 ms, e a sincronia segue', () => {
    const h = harness(MODEL);
    startPlaying(h);
    h.advance(1100);
    h.n.pause();
    const w = h.n.current;
    const sources = h.ctx.sources.length;
    h.log.events.length = 0;
    const from = h.log.words.length;
    h.n.play();
    assert.deepEqual(h.log.events, ['play true'], 'sem espera');
    const src = h.ctx.sources[sources];
    assert.ok(Math.abs(src.offset - (LEAD_S + w * WORD_S - RESUME_LEAD_S)) < 1e-9, `offset ${src.offset}`);
    assert.ok(Math.abs(src.startedAt! - (h.ctx.currentTime + START_LEAD_S)) < 1e-9);
    // começa no meio do PCM: fade de entrada de 5 ms, do zero ao nível
    const gain = src.outputs[0] as FakeNode;
    const level = gain.gain.value;
    assert.deepEqual(gain.gain.events, [`set 0 @${src.startedAt}`, `ramp ${level} @${src.startedAt! + RESUME_FADE_S}`]);
    h.port.answerAll();
    h.advance(1500);
    assert.equal(h.log.words[from].word, w + 1, 'a palavra retomada não repete');
    assert.ok(assertSync(h, from) >= 3);
  });

  test('trecho que começa do início do PCM (offset 0): sem fade de entrada (o PCM já tem o dele)', () => {
    const h = harness(MODEL);
    startPlaying(h);
    const gain = h.ctx.sources[0].outputs[0] as FakeNode;
    assert.equal(h.ctx.sources[0].offset, 0);
    assert.deepEqual(gain.gain.events, []);
  });

  test('pausa antes do áudio chegar: o pedido segue e a retomada usa ele (sem pedir de novo)', () => {
    const h = harness(MODEL);
    h.n.play();
    h.port.loaded();
    const asked = h.port.synths().length;
    assert.ok(asked >= 1);
    h.n.pause();
    assert.equal(h.port.drops().length, 0, 'pausa não descarta o que o Worker gera');
    h.port.answerAll();
    h.n.play();
    assert.equal(h.port.synths().filter((s) => firstWordOf(MODEL, s) === 0).length, 1, 'a cabeça não é pedida de novo');
    assert.ok(h.ctx.sources.length >= 1, 'tocou do cache');
    assert.equal(h.ctx.sources[0].offset, 0);
  });
});

describe('salto e velocidade', () => {
  test('salto sem cache: fade, drop do que o Worker gerava, espera síncrona, cabeça nova depois de 140 ms', () => {
    const h = harness(MODEL);
    h.n.play();
    h.port.loaded();
    h.port.answer();
    h.advance(200);
    const inFlight = h.port.pending();
    assert.ok(inFlight.length > 0, 'prefetch rodando');
    const nextId = Math.max(...h.port.synths().map((s) => s.id)) + 1;
    h.log.events.length = 0;
    h.n.jumpTo(13);
    assert.deepEqual(h.log.events, ['word 13', 'wait true']);
    assert.deepEqual(h.port.drops(), [nextId], 'drop de tudo que estava na fila ou rodando');
    for (const s of h.ctx.sources) assert.notEqual(s.stoppedAt, null, 'o som velho parou');
    // a resposta velha que chega depois não toca, mas fica no cache (o run não para no Worker)
    const sourcesBefore = h.ctx.sources.length;
    const eventsBefore = h.log.events.length;
    h.port.send(fakeAudio(inFlight[0]));
    assert.equal(h.ctx.sources.length, sourcesBefore);
    assert.equal(h.log.events.length, eventsBefore, 'nem stats nem espera');
    const cached = (h.n as unknown as { cache: { size: number } }).cache.size;
    assert.ok(cached >= 2, `no cache: ${cached}`);
    h.advance(JUMP_DELAY_MS - 20);
    assert.equal(h.port.pending().length, 0, 'nada pedido durante o atraso');
    h.advance(40);
    const head = h.port.pending()[0];
    assert.equal(firstWordOf(MODEL, head), 13);
    const from = h.log.words.length;
    h.port.answerAll();
    assert.equal(h.log.events.at(-1), 'wait false');
    h.advance(2000);
    assertSync(h, from);
  });

  test('salto para trás em cache: sem espera, toca do início da palavra depois do atraso', () => {
    const h = harness(MODEL);
    startPlaying(h);
    h.advance(1500);
    h.log.events.length = 0;
    h.n.jumpTo(2);
    assert.deepEqual(h.log.events, ['word 2']);
    const n = h.ctx.sources.length;
    h.advance(JUMP_DELAY_MS + 1);
    const src = h.ctx.sources[n];
    assert.ok(src, 'agendado depois do atraso');
    assert.ok(Math.abs(src.offset - (LEAD_S + 2 * WORD_S - RESUME_LEAD_S)) < 1e-9);
  });

  test('backWord, forwardWord, backSentence, forwardSentence', () => {
    const h = harness(MODEL);
    h.n.forwardWord();
    h.n.forwardWord();
    h.n.forwardWord();
    h.n.backWord();
    assert.equal(h.n.current, 2);
    h.n.forwardSentence();
    assert.equal(h.n.current, MODEL.sentences[1].firstWord);
    h.n.backSentence();
    assert.equal(h.n.current, MODEL.sentences[0].firstWord, 'no começo da frase: vai à anterior');
    h.n.jumpTo(MODEL.sentences[1].firstWord + 3);
    h.n.backSentence();
    assert.equal(h.n.current, MODEL.sentences[1].firstWord);
    h.n.jumpTo(0);
    h.log.events.length = 0;
    h.n.backWord();
    assert.deepEqual(h.log.events, [], 'na ponta, nada');
  });

  test('troca de velocidade: age como salto na palavra ouvida, com a velocidade nova (chave nova no cache)', () => {
    const h = harness(MODEL);
    startPlaying(h);
    h.advance(1000);
    const w = h.n.current;
    h.log.events.length = 0;
    h.n.setRate(1.5);
    assert.deepEqual(h.log.events, ['wait true'], 'a velocidade nova não está em cache');
    for (const s of h.ctx.sources) assert.notEqual(s.stoppedAt, null, 'o som na velocidade velha parou');
    h.advance(JUMP_DELAY_MS + 1);
    const req = h.port.pending()[0];
    assert.equal(req.rate, 1.5);
    assert.equal(firstWordOf(MODEL, req), w);
    const from = h.log.words.length;
    h.port.answerAll();
    h.advance(1500);
    assertSync(h, from);
    const asked = h.port.synths().length;
    const sources = h.ctx.sources.length;
    h.n.setRate(1.5);
    h.advance(JUMP_DELAY_MS + 1);
    assert.deepEqual([h.port.synths().length, h.ctx.sources.length], [asked, sources], 'a mesma velocidade não faz nada');
  });

  test('troca de velocidade parado, motor frio: só guarda', () => {
    const h = harness(MODEL);
    h.n.setRate(1.2);
    assert.equal(h.ports, 0);
    h.n.play();
    h.port.loaded();
    assert.equal(h.port.pending()[0].rate, 1.2);
  });
});

// ---------------------------------------------------------------- geração adiantada, falta de áudio, fim

describe('geração e falta de áudio', () => {
  test('adiantamento: pede trechos até ≥ 12 s à frente, no máximo 2 de cada vez', () => {
    const long = buildTestModel([Array.from({ length: 30 }, (_, i) => `Sentence ${i} has exactly six words.`)], 'en', true);
    const h = harness(long);
    h.n.play();
    h.port.loaded();
    for (let i = 0; i < 20; i++) {
      assert.ok(h.port.pending().length <= MAX_IN_FLIGHT);
      if (h.port.pending().length) h.port.answer();
    }
    const scheduledEnd = Math.max(...h.ctx.sources.map((s) => s.startedAt! + s.buffer!.duration));
    const ahead = scheduledEnd - h.ctx.currentTime;
    assert.ok(ahead >= PREFETCH_S, `${ahead.toFixed(1)} s à frente`);
    assert.ok(ahead < PREFETCH_S + 6, 'e não muito além');
  });

  test('o trecho seguinte atrasado: onWaiting(true) quando o som acaba, onWaiting(false) quando chega', () => {
    const h = harness(MODEL);
    h.n.play();
    h.port.loaded();
    h.port.answer(); // só a cabeça
    const head = h.ctx.sources[0];
    const end = head.startedAt! + head.buffer!.duration;
    h.log.events.length = 0;
    h.advance((end - h.ctx.currentTime) * 1000 - 50);
    assert.ok(!h.log.events.includes('wait true'), 'ainda tocando a cabeça');
    h.advance(400);
    assert.ok(h.log.events.includes('wait true'), 'falta de áudio avisada');
    h.port.answer();
    assert.equal(h.log.events.at(-1), 'wait false');
    const next = h.ctx.sources[1];
    assert.ok(next.startedAt! >= h.ctx.currentTime + START_LEAD_S - 1e-9, 'entra logo, no futuro');
  });

  test('erro de geração: avisa a fachada e segue para o trecho seguinte', () => {
    const h = harness(MODEL);
    h.n.play();
    h.port.loaded();
    const first = h.port.pending()[0];
    h.port.answered.add(first.id);
    h.port.send({ type: 'error', id: first.id, stage: 'synth', message: 'run falhou' });
    assert.ok(h.log.events.includes('error synth run falhou'));
    const next = h.port.pending()[0];
    assert.ok(next && firstWordOf(MODEL, next) > first.words.length - 1, 'pediu o trecho seguinte');
    h.port.answerAll();
    assert.ok(h.ctx.sources.length >= 1);
    const err = h.log.events.indexOf('error synth run falhou');
    assert.ok(h.log.events.indexOf('wait false') > err, 'o som seguinte começa');
    assert.ok(h.log.words.length === 0 || h.log.words[0].word >= first.words.length);
  });

  test('o resultado de um pedido descartado por salto vai para o cache: o salto de volta toca dele sem pedir', () => {
    const h = harness(MODEL);
    h.n.play();
    h.port.loaded();
    const [head, second] = h.port.pending();
    h.port.answer(head);
    h.n.jumpTo(13);
    h.advance(JUMP_DELAY_MS + 20);
    h.port.answer(second); // chega depois do salto
    h.port.answerAll();
    const asked = h.port.synths().length;
    const w = firstWordOf(MODEL, second);
    h.n.jumpTo(w);
    h.advance(JUMP_DELAY_MS + 20);
    assert.ok(!h.port.synths().slice(asked).some((r) => firstWordOf(MODEL, r) === w), 'não pediu de novo');
    assert.ok(h.log.events.at(-1) !== 'wait true', 'tocou do cache');
  });

  test('trecho que falhou não adia o plano seguinte: o próximo é pedido na hora', () => {
    const h = harness(TITLED);
    h.n.play();
    h.port.loaded();
    const [head] = h.port.pending();
    h.port.answer(head);
    const second = h.port.pending()[0];
    const before = h.port.synths().length;
    h.port.answered.add(second.id);
    h.port.send({ type: 'error', id: second.id, stage: 'synth', message: 'run falhou' });
    assert.ok(h.port.synths().length > before, 'pediu o seguinte na mesma volta, sem esperar o laço grosso');
    // o que falhou não conta como áudio à frente: dá o mesmo que se ele tivesse sido pulado
    const n = h.n as unknown as { aheadSeconds(s: unknown): number; session: { items: Array<{ failed: boolean; skipped: boolean }> } };
    const failed = n.session.items.find((it) => it.failed);
    assert.ok(failed, 'o trecho que falhou ainda está no plano');
    const counted = n.aheadSeconds(n.session);
    failed.skipped = true;
    assert.ok(Math.abs(n.aheadSeconds(n.session) - counted) < 1e-9);
  });

  test('fim do artigo: onPlayState(false) e onEnd; o play seguinte recomeça da palavra 0', () => {
    const h = harness(MODEL);
    startPlaying(h);
    for (let i = 0; i < 300 && h.n.playing; i++) {
      h.port.answerAll();
      h.advance(50);
    }
    assert.deepEqual(h.log.events.slice(-2), ['play false', 'end']);
    assert.equal(h.n.current, LAST);
    h.log.events.length = 0;
    h.n.play();
    assert.deepEqual(h.log.events.slice(0, 2), ['word 0', 'play true']);
  });

  test('onChunkStats a cada trecho gerado, com genMs e a duração', () => {
    const h = harness(MODEL);
    startPlaying(h);
    h.port.answerAll();
    const stats = h.log.events.filter((e) => e.startsWith('stats'));
    assert.equal(stats.length, h.port.synths().length);
    assert.match(stats[0], /^stats 100 \d+\.\d\d$/);
  });
});

// ---------------------------------------------------------------- RTF alto: a rampa pelo RTF medido

/**
 * O Worker simulado: um pedido por vez, cada um levando `fixedS` + `rtf(k)` × a duração do áudio (k = 0 no
 * primeiro, o do motor frio). Um pedido descartado por drop ainda ocupa o Worker até acabar (o run do ORT não para).
 */
function simulatedWorker(h: ReturnType<typeof harness>, rtf: (k: number) => number, fixedS = 0) {
  const started = new Set<number>();
  let running: { req: Synth; doneAt: number; genMs: number } | null = null;
  let k = 0;
  return (): void => {
    if (running && h.perf >= running.doneAt - 1e-9) {
      const { req, genMs } = running;
      running = null;
      h.port.answered.add(req.id);
      if (req.id >= h.port.below) {
        const a = fakeAudio(req) as Extract<TtsResponse, { type: 'audio' }>;
        h.port.send({ ...a, genMs });
      }
    }
    if (!running) {
      const next = h.port.pending().find((r) => !started.has(r.id));
      if (next) {
        started.add(next.id);
        const a = fakeAudio(next) as Extract<TtsResponse, { type: 'audio' }>;
        const genMs = (fixedS + rtf(k++) * a.duration) * 1000;
        running = { req: next, doneAt: h.perf + genMs, genMs };
      }
    }
  };
}

/** Avança quadro a quadro com o Worker simulado; para no fim do artigo. */
function runWith(h: ReturnType<typeof harness>, tick: () => void, ms: number): void {
  for (let t = 0; t < ms && !h.log.events.includes('end'); t += FRAME_MS) {
    tick();
    h.advance(FRAME_MS);
  }
  tick();
}

/** As faltas de áudio (wait true) depois do primeiro som de cada leitura (o wait false que segue um comando). */
function underrunsAfterStart(events: string[], from = 0): number {
  let started = false;
  let count = 0;
  for (const e of events.slice(from)) {
    if (e === 'wait false') started = true;
    else if (e === 'wait true' && started) count++;
  }
  return count;
}

/** O som agendado é contínuo: entre um trecho e o seguinte, no máximo o silêncio entre blocos. */
function assertNoHoles(h: ReturnType<typeof harness>, after = -Infinity): void {
  const segs = h.ctx.sources
    .filter((x) => x.startedAt !== null && x.buffer && x.stoppedAt === null && x.startedAt >= after)
    .map((x) => ({ start: x.startedAt!, end: x.startedAt! + x.buffer!.duration - x.offset }))
    .sort((a, b) => a.start - b.start);
  for (let i = 1; i < segs.length; i++) {
    const gap = segs[i].start - segs[i - 1].end;
    // 1 ms de folga: o buffer falso tem amostras inteiras e a duração do trecho não
    assert.ok(gap <= BLOCK_GAP_S + 1e-3, `buraco de ${(gap * 1000).toFixed(3)} ms antes do trecho ${i}`);
  }
}

const TITLED = buildTestModel([
  ['Quiet hours'],
  ['The town woke slowly that morning, as it always did in the last weeks of autumn.', 'Smoke rose from the chimneys, and the baker opened his shutters with a sigh.'],
  ['Down by the river, a small boat drifted past the old mill.', 'Nobody seemed to own it; nobody seemed to care.', 'It carried a red scarf, a tin cup, and a folded letter.'],
], 'en', true);

describe('RTF alto (o Worker perto do tempo real): sem falta de áudio no meio', () => {
  const profiles: Array<[string, (k: number) => number, number?]> = [
    ['1,4 no primeiro trecho, depois 1,0', (k) => (k === 0 ? 1.4 : 1.0)],
    ['1,0 do começo ao fim', () => 1.0],
    ['1,4 nos dois primeiros, depois 0,9', (k) => (k < 2 ? 1.4 : 0.9)],
    ['0,25 s por run + 1,2 no primeiro, depois + 0,75 (o Kitten do QA)', (k) => (k === 0 ? 1.2 : 0.75), 0.25],
  ];
  for (const [name, rtf, fixedS] of profiles) {
    test(`título curto e leitura até o fim, RTF ${name}: nenhuma falta depois do primeiro som`, () => {
      const h = harness(TITLED);
      const tick = simulatedWorker(h, rtf, fixedS);
      h.n.play();
      h.port.loaded();
      runWith(h, tick, 90_000);
      assert.ok(h.log.events.includes('end'), 'chegou ao fim');
      assert.equal(underrunsAfterStart(h.log.events), 0, h.log.events.filter((e) => e.startsWith('wait')).join(' '));
      assertNoHoles(h);
      assert.ok(assertSync(h) > 40, 'a sincronia continua exata');
      const first = h.ctx.sources[0].startedAt!;
      assert.ok(first <= 1.4 * 1.5 + 2.1, `o primeiro som em ${first.toFixed(2)} s`);
    });
  }

  test('troca de velocidade no meio, RTF 1,0: depois do som novo, nenhuma falta', () => {
    const h = harness(TITLED);
    const tick = simulatedWorker(h, (k) => (k === 0 ? 1.4 : 1.0));
    h.n.play();
    h.port.loaded();
    runWith(h, tick, 9000);
    const from = h.log.events.length;
    const at = h.ctx.currentTime;
    h.n.setRate(1.3);
    runWith(h, tick, 90_000);
    assert.ok(h.log.events.includes('end'));
    assert.equal(underrunsAfterStart(h.log.events, from), 0, h.log.events.slice(from).filter((e) => e.startsWith('wait')).join(' '));
    assertNoHoles(h, at);
  });

  test('salto para a última palavra de uma frase (cabeça de 1 palavra), RTF 1,0: o começo espera, o meio não fura', () => {
    const h = harness(TITLED);
    const tick = simulatedWorker(h, (k) => (k === 0 ? 1.4 : 1.0));
    h.n.play();
    h.port.loaded();
    runWith(h, tick, 6000);
    const target = TITLED.sentences[3].lastWord; // "mill." — a frase acaba nela
    const from = h.log.events.length;
    const at = h.ctx.currentTime;
    h.n.jumpTo(target);
    runWith(h, tick, 90_000);
    assert.ok(h.log.events.includes('end'));
    assert.equal(underrunsAfterStart(h.log.events, from), 0, h.log.events.slice(from).filter((e) => e.startsWith('wait')).join(' '));
    assertNoHoles(h, at);
    const head = h.port.synths().find((r) => r.text === 'mill.');
    assert.ok(head, 'a cabeça é a palavra que sobra da frase');
  });

  test('a cabeça no fim de uma peça com a frase seguindo entra na peça seguinte até 3 palavras', () => {
    const h = harness(TITLED);
    h.n.jumpTo(TITLED.sentences[1].firstWord + 5); // "morning," fecha a primeira peça da frase longa
    h.n.play();
    h.port.loaded();
    assert.equal(h.port.synths()[0].text, 'morning, as it');
  });
});

// ---------------------------------------------------------------- volume e destroy

describe('volume e destroy', () => {
  test('setVolume multiplica o ganho de normalização e vale já para o que toca; lixo é ignorado', () => {
    const h = harness(MODEL);
    h.n.setVolume(0.5);
    startPlaying(h);
    const segGain = h.ctx.sources[0].outputs[0] as FakeNode;
    assert.ok(Math.abs(segGain.gain.value - 0.184 / 0.1) < 0.02, 'normalização: alvo ÷ RMS do trecho');
    const input = segGain.outputs[0] as FakeNode;
    assert.ok(Math.abs(input.gain.value - 0.5 / LIMITER_MAKEUP) < 1e-12);
    h.n.setVolume(0.25);
    assert.ok(Math.abs(input.gain.value - 0.25 / LIMITER_MAKEUP) < 1e-12);
    h.n.setVolume(Number.NaN);
    assert.ok(Math.abs(input.gain.value - 0.25 / LIMITER_MAKEUP) < 1e-12);
    assert.deepEqual((input.outputs[0] as FakeNode).outputs, [h.out.voice], 'limitador → voiceIn');
  });

  test('destroy: para na hora todo o som agendado, encerra o Worker, sem evento, reentrante e idempotente', () => {
    const h = harness(MODEL);
    startPlaying(h);
    h.advance(500);
    h.log.events.length = 0;
    h.n.destroy();
    h.n.destroy();
    for (const s of h.ctx.sources as FakeSource[]) assert.equal(s.stoppedAt, 0);
    assert.equal(h.port.terminated, 1);
    h.port.loaded();
    h.port.send(fakeAudio(h.port.synths()[0]));
    h.advance(2000);
    for (const cmd of ['play', 'pause', 'toggle', 'backWord', 'forwardWord', 'backSentence', 'forwardSentence', 'preload'] as const) h.n[cmd]();
    h.n.jumpTo(3, true);
    h.n.setRate(2);
    h.n.setVolume(0.1);
    assert.deepEqual(h.log.events, []);
    assert.equal(h.ctx.soundingAt(h.ctx.currentTime).length, 0);
  });

  test('destroy de dentro do onWord: nada depois', () => {
    const h = harness(MODEL);
    const push = h.log.events.push.bind(h.log.events);
    h.log.events.push = (...e: string[]) => {
      const r = push(...e);
      if (e[0] === 'word 2') h.n.destroy();
      return r;
    };
    startPlaying(h);
    h.advance(3000);
    assert.equal(h.log.events.at(-1), 'word 2');
  });
});
