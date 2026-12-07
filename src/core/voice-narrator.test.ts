import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  IDLE_UNLOAD_MS, SLOW_STREAK, UNDERRUN_WINDOW_MS, VoiceNarrator, WARMUP_CHUNKS, fallbackNotice,
} from './voice-narrator.ts';
import type { BrowserEngine, NeuralEngine, VoiceEnv, VoiceNarratorDeps } from './voice-narrator.ts';
import type { NeuralNarratorEvents } from './neural-narrator.ts';
import { buildTestModel, fakeVoice } from './narrator-test-helpers.ts';
import type { NarratorEvents, NeuralVoiceId, VoiceChoice, VoiceStatus } from './types.ts';

const MODEL = buildTestModel([['Hello brave new world.', 'It is late.'], ['Second block here.']]);
const OK_ENV: VoiceEnv = { isolated: true, hasWorker: true, hasWasm: true };

/** Motor falso: registra as chamadas e emite o que um motor de verdade emitiria nos comandos. */
class FakeEngine {
  current = 0;
  playing = false;
  calls: string[] = [];
  destroyed = 0;
  rate = 1;
  volume: number | null = null;
  browserVoice: SpeechSynthesisVoice | null | undefined = undefined;
  /** Comando de tocar emite onWaiting(true) síncrono (sem áudio em cache). */
  waitOnPlay = false;
  /** Não consegue tocar (voz do navegador sem voz, por exemplo). */
  refusePlay = false;
  /** Métodos que lançam (quebra de contrato). */
  throwOn = new Set<string>();
  /** No play, emite onEngineError('load') antes do onPlayState(true). */
  loadErrorOnPlay = false;
  events: NeuralNarratorEvents;
  voice: NeuralVoiceId | null;

  constructor(events: NeuralNarratorEvents, voice: NeuralVoiceId | null) {
    this.events = events;
    this.voice = voice;
  }

  private start(): void {
    if (this.refusePlay || this.playing) return;
    this.playing = true;
    this.events.onPlayState(true);
    if (this.waitOnPlay) this.events.onWaiting?.(true);
  }

  play(): void {
    this.calls.push('play');
    if (this.throwOn.has('play')) throw new Error('play quebrou');
    if (this.loadErrorOnPlay) {
      this.events.onEngineError?.('load', 'sem modelo');
      return;
    }
    this.start();
  }
  pause(): void {
    this.calls.push('pause');
    if (!this.playing) return;
    this.playing = false;
    this.events.onPlayState(false);
  }
  toggle(): void { if (this.playing) this.pause(); else this.play(); }
  jumpTo(index: number, play?: boolean): void {
    this.calls.push(`jumpTo(${index},${play === true})`);
    this.current = index;
    this.events.onWord(index);
    if (play) this.start();
  }
  backWord(): void {
    if (this.throwOn.has('backWord')) throw new Error('backWord quebrou');
    this.jumpTo(this.current - 1);
  }
  forwardWord(): void { this.jumpTo(this.current + 1); }
  backSentence(): void { this.jumpTo(0); }
  forwardSentence(): void { this.jumpTo(4); }
  setRate(rate: number): void { this.rate = rate; }
  setVoice(voice: SpeechSynthesisVoice | null): void { this.browserVoice = voice; }
  setVolume(volume: number): void { this.volume = volume; }
  preload(): void {
    this.calls.push('preload');
    if (this.throwOn.has('preload')) throw new Error('preload quebrou');
    if (this.voice) this.events.onVoiceStatus?.({ state: 'loading', voice: this.voice });
  }
  destroy(): void { this.destroyed++; this.playing = false; }

  // atalhos para o teste fazer o motor "acontecer"
  loaded(): void { if (this.voice) this.events.onVoiceStatus?.({ state: 'ready', voice: this.voice }); }
  chunk(genMs: number, duration = 1): void { this.events.onChunkStats?.({ genMs, duration }); }
}

/** Relógio e timers controlados. */
class Clock {
  t = 0;
  private seq = 0;
  timers = new Map<number, { at: number; fn: () => void }>();
  idles: Array<() => void> = [];
  now = (): number => this.t;
  set = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clear = (h: unknown): void => { this.timers.delete(h as number); };
  idle = (fn: () => void): (() => void) => {
    this.idles.push(fn);
    return () => { this.idles = this.idles.filter((f) => f !== fn); };
  };
  runIdle(): void {
    const fns = this.idles;
    this.idles = [];
    for (const fn of fns) fn();
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of this.timers) if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry;
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].fn();
    }
    this.t = end;
  }
}

interface SetupOpts {
  choice?: VoiceChoice;
  browserVoice?: SpeechSynthesisVoice | null;
  env?: VoiceEnv;
  noVolume?: boolean;
  neuralThrows?: boolean;
  noNeuralFactory?: boolean;
  /** O motor neural emite onEngineError('load') no próprio construtor. */
  birthError?: boolean;
  configure?: (e: FakeEngine) => void;
  /** Os eventos que a tela recebe, para a tela reagir (fechar, trocar a voz) dentro deles. */
  screen?: (narrator: () => VoiceNarrator) => Partial<NarratorEvents>;
}

function setup(opts: SetupOpts = {}) {
  const clock = new Clock();
  const log: string[] = [];
  const notices: string[] = [];
  const statuses: VoiceStatus[] = [];
  const events: NarratorEvents = {
    onWord: (i) => log.push('w' + i),
    onPlayState: (p) => log.push(p ? 'play' : 'pause'),
    onEnd: () => log.push('end'),
    onNotice: (m) => { log.push('notice'); notices.push(m); },
    onVoiceStatus: (s) => {
      statuses.push(s);
      log.push('status:' + (s.state === 'browser' ? 'browser/' + s.reason : s.state + '/' + s.voice));
    },
    onWaiting: (w) => log.push(w ? 'wait' : 'nowait'),
  };
  for (const [k, fn] of Object.entries(opts.screen?.(() => n) ?? {})) {
    const key = k as keyof NarratorEvents;
    const base = events[key] as (...a: unknown[]) => void;
    (events as unknown as Record<string, (...a: unknown[]) => void>)[key] = (...a: unknown[]) => {
      base(...a);
      (fn as (...a: unknown[]) => void)(...a);
    };
  }
  const neural: FakeEngine[] = [];
  const browser: FakeEngine[] = [];
  const strip = (e: FakeEngine): FakeEngine => {
    if (opts.noVolume) Object.defineProperty(e, 'setVolume', { value: undefined });
    opts.configure?.(e);
    return e;
  };
  const deps: VoiceNarratorDeps = {
    createBrowser: (ev) => {
      const e = strip(new FakeEngine(ev, null));
      browser.push(e);
      return e as unknown as BrowserEngine;
    },
    env: opts.env ?? OK_ENV,
    now: clock.now,
    setTimer: clock.set,
    clearTimer: clock.clear,
    idle: clock.idle,
  };
  if (!opts.noNeuralFactory) {
    deps.createNeural = (voice, ev) => {
      if (opts.neuralThrows) throw new Error('quebrou');
      const e = strip(new FakeEngine(ev, voice));
      neural.push(e);
      if (opts.birthError) ev.onEngineError?.('load', 'nasceu quebrado');
      return e as unknown as NeuralEngine;
    };
  }
  const n: VoiceNarrator = new VoiceNarrator(MODEL, events, { choice: opts.choice ?? 'kitten-bella', browserVoice: opts.browserVoice ?? null }, deps);
  const last = <T>(xs: T[]): T => xs[xs.length - 1];
  return {
    n, clock, log, notices, statuses, neural, browser,
    get engine(): FakeEngine { return n.status.state === 'browser' ? last(browser) : last(neural); },
    /** A voz neural carregada e tocando, com o log limpo. */
    playing(): FakeEngine {
      const e = last(neural);
      n.play();
      e.loaded();
      log.length = 0;
      return e;
    },
  };
}

// ---------------------------------------------------------------- escolha inicial

test('escolha inicial: Bella e Kristin montam o motor neural; browser monta o do navegador', () => {
  const a = setup({ choice: 'kitten-bella' });
  assert.equal(a.neural.length, 1);
  assert.equal(a.neural[0].voice, 'kitten-bella');
  assert.equal(a.browser.length, 0);
  assert.deepEqual(a.n.status, { state: 'loading', voice: 'kitten-bella' });

  const b = setup({ choice: 'piper-kristin' });
  assert.equal(b.neural[0].voice, 'piper-kristin');

  const v = fakeVoice('Samantha', 'en-US');
  const c = setup({ choice: 'browser', browserVoice: v });
  assert.equal(c.neural.length, 0);
  assert.equal(c.browser.length, 1);
  assert.equal(c.browser[0].browserVoice, v);
  assert.deepEqual(c.n.status, { state: 'browser', reason: 'chosen' });
});

test('a montagem não emite nada para a tela (os callbacks dela podem não estar prontos)', () => {
  const s = setup();
  assert.deepEqual(s.log, []);
});

test('carga em ocioso: preload depois do jumpTo da posição salva, e só para a neural', () => {
  const s = setup();
  s.n.jumpTo(5);
  assert.deepEqual(s.neural[0].calls, ['jumpTo(5,false)']);
  s.clock.runIdle();
  assert.deepEqual(s.neural[0].calls, ['jumpTo(5,false)', 'preload']);
  assert.equal(s.neural[0].current, 5);
  // loading já era o status da montagem: não repete
  assert.ok(!s.log.includes('status:loading/kitten-bella'));
  s.neural[0].loaded();
  assert.ok(s.log.includes('status:ready/kitten-bella'));

  const b = setup({ choice: 'browser' });
  assert.equal(b.clock.idles.length, 0);
});

test('play antes do ocioso cancela o preload agendado', () => {
  const s = setup();
  s.n.play();
  s.clock.runIdle();
  assert.deepEqual(s.neural[0].calls, ['play']);
});

// ---------------------------------------------------------------- sem suporte

test('sem crossOriginIsolated, sem Worker ou sem WebAssembly: navegador com unsupported, sem aviso', async () => {
  for (const env of [
    { isolated: false, hasWorker: true, hasWasm: true },
    { isolated: true, hasWorker: false, hasWasm: true },
    { isolated: true, hasWorker: true, hasWasm: false },
  ]) {
    const s = setup({ env });
    assert.equal(s.neural.length, 0);
    assert.equal(s.browser.length, 1);
    assert.deepEqual(s.n.status, { state: 'browser', reason: 'unsupported' });
    await Promise.resolve();
    assert.deepEqual(s.notices, []);
    // escolher a outra neural também não roda, e não recria o motor do navegador
    s.n.setVoice({ choice: 'piper-kristin', browserVoice: null });
    assert.equal(s.browser.length, 1);
    assert.deepEqual(s.notices, []);
  }
});

test('sem saída de áudio nem fábrica neural (o node): unsupported', () => {
  const s = setup({ noNeuralFactory: true });
  assert.deepEqual(s.n.status, { state: 'browser', reason: 'unsupported' });
});

test('motor neural que nem nasce na montagem: load-error, e o aviso sai depois da montagem', async () => {
  const s = setup({ neuralThrows: true });
  assert.deepEqual(s.n.status, { state: 'browser', reason: 'load-error' });
  assert.deepEqual(s.notices, []);
  await Promise.resolve();
  assert.deepEqual(s.notices, [fallbackNotice('load-error', 'kitten-bella')]);
});

// ---------------------------------------------------------------- troca de motor

test('troca neural → navegador tocando: mesma palavra, tocando, velocidade e volume, sem pausa falsa', () => {
  const v = fakeVoice('Daniel', 'en-GB');
  const s = setup();
  const old = s.playing();
  s.n.jumpTo(6);
  s.n.setRate(1.5);
  s.n.setVolume(0.4);
  s.log.length = 0;
  s.n.setVoice({ choice: 'browser', browserVoice: v });
  assert.equal(old.destroyed, 1);
  const b = s.browser[0];
  assert.deepEqual(b.calls, ['jumpTo(6,true)']);
  assert.equal(b.rate, 1.5);
  assert.equal(b.volume, 0.4);
  assert.equal(b.browserVoice, v);
  assert.equal(s.n.playing, true);
  assert.equal(s.n.current, 6);
  assert.deepEqual(s.log, ['status:browser/chosen']);
});

test('troca navegador → neural parado: mesma palavra, parado, e preload em ocioso', () => {
  const s = setup({ choice: 'browser' });
  s.n.setRate(0.8);
  s.n.jumpTo(3);
  s.log.length = 0;
  s.n.setVoice({ choice: 'piper-kristin', browserVoice: null });
  assert.equal(s.browser[0].destroyed, 1);
  const e = s.neural[0];
  assert.deepEqual(e.calls, ['jumpTo(3,false)']);
  assert.equal(e.rate, 0.8);
  assert.equal(e.volume, 1);
  assert.deepEqual(s.log, ['status:loading/piper-kristin']);
  s.clock.runIdle();
  assert.deepEqual(e.calls, ['jumpTo(3,false)', 'preload']);
});

test('troca de voz neural destrói o motor velho (que encerra o Worker) e carrega a nova tocando', () => {
  const s = setup();
  const bella = s.playing();
  bella.jumpTo(2);
  s.log.length = 0;
  s.n.setVoice({ choice: 'piper-kristin', browserVoice: null });
  assert.equal(bella.destroyed, 1);
  const kristin = s.neural[1];
  assert.equal(kristin.voice, 'piper-kristin');
  assert.deepEqual(kristin.calls, ['jumpTo(2,true)']);
  assert.deepEqual(s.log, ['status:loading/piper-kristin']);
  assert.equal(s.clock.idles.length, 0); // tocando: o play já carrega
});

test('motor novo que não consegue tocar: aí sim a pausa vai para a tela', () => {
  const s = setup({ configure: (e) => { if (!e.voice) e.refusePlay = true; } });
  s.playing();
  s.n.jumpTo(2); // a tela já viu a palavra 2: o onWord dela no motor novo não se repete
  s.log.length = 0;
  s.n.setVoice({ choice: 'browser', browserVoice: null });
  assert.deepEqual(s.log, ['status:browser/chosen', 'pause']);
  assert.equal(s.n.playing, false);
});

test('a troca desliga o "esperando" do motor velho', () => {
  const s = setup({ configure: (e) => { if (e.voice) e.waitOnPlay = true; } });
  s.n.play();
  assert.deepEqual(s.log, ['play', 'wait']);
  s.log.length = 0;
  s.n.setVoice({ choice: 'browser', browserVoice: null });
  assert.deepEqual(s.log, ['status:browser/chosen', 'nowait']);
});

test('troca entre duas neurais tocando e esperando: sem "nowait" seguido de "wait"', () => {
  const s = setup({ configure: (e) => { if (e.voice) e.waitOnPlay = true; } });
  s.n.play();
  s.log.length = 0;
  s.n.setVoice({ choice: 'piper-kristin', browserVoice: null });
  assert.deepEqual(s.log, ['status:loading/piper-kristin']);
  s.neural[1].events.onWaiting?.(false);
  assert.deepEqual(s.log, ['status:loading/piper-kristin', 'nowait']);
});

test('troca entre duas neurais quando a nova já tem áudio: a espera sai', () => {
  const s = setup({ configure: (e) => { if (e.voice === 'kitten-bella') e.waitOnPlay = true; } });
  s.n.play();
  s.log.length = 0;
  s.n.setVoice({ choice: 'piper-kristin', browserVoice: null });
  assert.deepEqual(s.log, ['status:loading/piper-kristin', 'nowait']);
});

test('eventos do motor velho depois da troca são ignorados', () => {
  const s = setup();
  const old = s.playing();
  s.n.setVoice({ choice: 'piper-kristin', browserVoice: null });
  s.log.length = 0;
  old.events.onWord(9);
  old.events.onPlayState(false);
  old.events.onEnd();
  old.events.onNotice('velho');
  old.events.onWaiting?.(true);
  old.events.onVoiceStatus?.({ state: 'ready', voice: 'kitten-bella' });
  old.events.onEngineError?.('load', 'x');
  assert.deepEqual(s.log, []);
  assert.equal(s.neural.length, 2);
  assert.equal(s.browser.length, 0);
});

test('onVoiceStatus, onWaiting, onWord, onEnd e onNotice do motor atual chegam à tela', () => {
  const s = setup();
  const e = s.neural[0];
  e.events.onVoiceStatus?.({ state: 'loading', voice: 'kitten-bella' }); // repetido: engolido
  e.loaded();
  s.n.play();
  s.log.length = 0;
  e.loaded();
  e.events.onWaiting?.(true);
  e.events.onWaiting?.(false);
  e.events.onWord(4);
  e.events.onEnd();
  e.events.onNotice('oi');
  assert.deepEqual(s.log, ['wait', 'nowait', 'w4', 'end', 'notice']);
});

// ---------------------------------------------------------------- volume

test('setVolume: guarda, limita a 0–1, repassa ao motor e aplica ao motor novo', () => {
  const s = setup();
  s.n.setVolume(0.3);
  assert.equal(s.neural[0].volume, 0.3);
  s.n.setVolume(7);
  assert.equal(s.neural[0].volume, 1);
  s.n.setVolume(-1);
  assert.equal(s.neural[0].volume, 0);
  s.n.setVolume(Number.NaN);
  assert.equal(s.neural[0].volume, 0);
  s.n.setVolume(0.6);
  s.n.setVoice({ choice: 'browser', browserVoice: null });
  assert.equal(s.browser[0].volume, 0.6);
  s.n.setVoice({ choice: 'kitten-bella', browserVoice: null });
  assert.equal(s.neural[1].volume, 0.6);
});

test('setVolume com motor sem o método (o Narrator antes do F9): guarda e não quebra', () => {
  const s = setup({ choice: 'browser', noVolume: true });
  s.n.setVolume(0.5);
  assert.equal(s.browser[0].volume, null);
});

// ---------------------------------------------------------------- reserva

test('erro no load: aviso, load-error, e a voz do navegador segue da mesma palavra tocando', () => {
  const s = setup();
  const e = s.neural[0];
  s.n.play();
  e.jumpTo(5);
  s.log.length = 0;
  e.events.onEngineError?.('load', 'sem modelo');
  assert.equal(e.destroyed, 1);
  assert.deepEqual(s.notices, [fallbackNotice('load-error', 'kitten-bella')]);
  assert.deepEqual(s.browser[0].calls, ['jumpTo(5,true)']);
  assert.deepEqual(s.n.status, { state: 'browser', reason: 'load-error' });
  assert.ok(!s.log.includes('pause'));
});

test('erro no load durante o preload (parado): reserva parada, com aviso', () => {
  const s = setup();
  s.clock.runIdle();
  s.neural[0].events.onEngineError?.('load', 'x');
  assert.deepEqual(s.browser[0].calls, []);
  assert.equal(s.n.playing, false);
  assert.equal(s.notices.length, 1);
});

test('dois erros de synth seguidos: synth-error; com um trecho bom no meio, não', () => {
  const s = setup();
  const e = s.playing();
  e.events.onEngineError?.('synth', 'x');
  e.chunk(100);
  e.events.onEngineError?.('synth', 'x');
  assert.equal(s.browser.length, 0);
  e.events.onEngineError?.('synth', 'x');
  assert.equal(s.browser.length, 1);
  assert.deepEqual(s.n.status, { state: 'browser', reason: 'synth-error' });
  assert.deepEqual(s.notices, [fallbackNotice('synth-error', 'kitten-bella')]);
});

test('lento: os trechos de aquecimento não contam; 4 lentos seguidos viram slow', () => {
  const s = setup();
  const e = s.playing();
  e.jumpTo(7);
  for (let i = 0; i < WARMUP_CHUNKS; i++) e.chunk(5000, 1); // aquecimento: lentíssimo, mas não conta
  for (let i = 0; i < SLOW_STREAK - 1; i++) e.chunk(950, 1);
  e.chunk(900, 1); // 0,9 exato não é lento: zera a sequência
  for (let i = 0; i < SLOW_STREAK - 1; i++) e.chunk(950, 1);
  assert.equal(s.browser.length, 0);
  e.chunk(1900, 2); // 0,95
  assert.equal(s.browser.length, 1);
  assert.deepEqual(s.n.status, { state: 'browser', reason: 'slow' });
  assert.deepEqual(s.notices, [fallbackNotice('slow', 'kitten-bella')]);
  assert.deepEqual(s.browser[0].calls, ['jumpTo(7,true)']); // continua da mesma palavra
  assert.ok(!s.log.includes('pause'));
});

test('lento: 2 faltas de áudio em 60 s viram slow; espaçadas, não', () => {
  const s = setup();
  const e = s.playing();
  e.chunk(100);
  e.events.onWaiting?.(true);
  e.events.onWaiting?.(false);
  e.chunk(100);
  s.clock.advance(UNDERRUN_WINDOW_MS);
  e.events.onWaiting?.(true); // a primeira já saiu da janela
  e.events.onWaiting?.(false);
  e.chunk(100);
  assert.equal(s.browser.length, 0);
  s.clock.advance(UNDERRUN_WINDOW_MS - 1);
  e.events.onWaiting?.(true);
  assert.equal(s.browser.length, 1);
  assert.deepEqual(s.n.status, { state: 'browser', reason: 'slow' });
  assert.ok(!s.log.includes('pause'));
});

test('falta de áudio: espera causada por comando, carga ou pausa não conta', () => {
  const s = setup({ configure: (e) => { e.waitOnPlay = true; } });
  const e = s.neural[0];
  s.n.play(); // espera da carga (status loading), síncrona no comando
  e.events.onWaiting?.(false);
  e.events.onWaiting?.(true); // ainda loading
  e.events.onWaiting?.(false);
  e.loaded();
  s.n.pause();
  s.n.jumpTo(3, true); // espera do salto, dentro do comando
  e.events.onWaiting?.(false);
  s.n.pause();
  e.events.onWaiting?.(true); // pausado
  e.events.onWaiting?.(false);
  assert.equal(s.browser.length, 0);
});

test('a reserva vale para a sessão: mesma escolha só troca a voz do navegador; outra escolha tenta de novo', () => {
  const v1 = fakeVoice('Daniel', 'en-GB');
  const v2 = fakeVoice('Samantha', 'en-US');
  const s = setup({ browserVoice: v1 });
  s.neural[0].events.onEngineError?.('load', 'x');
  assert.equal(s.browser[0].browserVoice, v1); // a reserva usa a voz do navegador da seleção

  s.n.setVoice({ choice: 'kitten-bella', browserVoice: v2 });
  assert.equal(s.neural.length, 1);
  assert.equal(s.browser.length, 1);
  assert.equal(s.browser[0].browserVoice, v2);
  assert.deepEqual(s.n.status, { state: 'browser', reason: 'load-error' });

  s.log.length = 0;
  s.n.setVoice({ choice: 'browser', browserVoice: v2 });
  assert.equal(s.browser.length, 1); // não recria
  assert.deepEqual(s.log, ['status:browser/chosen']);

  s.n.setVoice({ choice: 'kitten-bella', browserVoice: v2 });
  assert.equal(s.neural.length, 2); // tenta de novo
  assert.equal(s.browser[0].destroyed, 1);
  assert.deepEqual(s.n.status, { state: 'loading', voice: 'kitten-bella' });
});

test('da reserva direto para a outra voz neural: tenta a outra', () => {
  const s = setup();
  s.neural[0].events.onEngineError?.('load', 'x');
  s.n.setVoice({ choice: 'piper-kristin', browserVoice: null });
  assert.equal(s.neural.length, 2);
  assert.equal(s.neural[1].voice, 'piper-kristin');
});

test('a nova tentativa recomeça as contas (aquecimento e erros)', () => {
  const s = setup();
  const e = s.playing();
  e.events.onEngineError?.('synth', 'x');
  s.n.setVoice({ choice: 'piper-kristin', browserVoice: null });
  const k = s.neural[1];
  k.events.onEngineError?.('synth', 'x');
  assert.equal(s.browser.length, 0);
});

// ---------------------------------------------------------------- ócio

test('10 min pausado: o motor neural sai e entra um frio na mesma palavra; o play recarrega', () => {
  const s = setup();
  const e = s.neural[0];
  s.n.jumpTo(4);
  s.clock.runIdle();
  e.loaded();
  s.log.length = 0;
  s.clock.advance(IDLE_UNLOAD_MS - 1);
  assert.equal(e.destroyed, 0);
  s.clock.advance(1);
  assert.equal(e.destroyed, 1);
  assert.equal(s.neural.length, 2);
  const cold = s.neural[1];
  assert.deepEqual(cold.calls, ['jumpTo(4,false)']); // sem preload: frio
  assert.equal(s.clock.idles.length, 0);
  assert.deepEqual(s.log, []); // nada na tela
  assert.equal(s.n.current, 4);

  cold.waitOnPlay = true;
  s.n.play();
  cold.events.onVoiceStatus?.({ state: 'loading', voice: 'kitten-bella' });
  assert.deepEqual(s.log, ['play', 'wait', 'status:loading/kitten-bella']);
  cold.loaded();
  // e o motor frio não descarrega sozinho enquanto não for usado
  s.clock.advance(IDLE_UNLOAD_MS * 3);
  assert.equal(cold.destroyed, 0);
});

test('o tempo de ócio conta da última pausa', () => {
  const s = setup();
  const e = s.playing();
  s.clock.advance(IDLE_UNLOAD_MS * 2); // tocando: não descarrega
  assert.equal(e.destroyed, 0);
  s.n.pause();
  s.clock.advance(IDLE_UNLOAD_MS / 2);
  s.n.play();
  s.n.pause();
  s.clock.advance(IDLE_UNLOAD_MS - 1);
  assert.equal(e.destroyed, 0);
  s.clock.advance(1);
  assert.equal(e.destroyed, 1);
});

test('voz do navegador não descarrega', () => {
  const s = setup({ choice: 'browser' });
  s.clock.advance(IDLE_UNLOAD_MS * 2);
  assert.equal(s.browser[0].destroyed, 0);
  assert.equal(s.clock.timers.size, 0);
});

// ---------------------------------------------------------------- destroy

test('destroy idempotente, sem evento, e depois dele nada acontece', () => {
  const s = setup();
  const e = s.playing();
  s.n.destroy();
  s.n.destroy();
  assert.equal(e.destroyed, 1);
  assert.deepEqual(s.log, []);
  s.n.play();
  s.n.jumpTo(3);
  s.n.setVoice({ choice: 'browser', browserVoice: null });
  s.n.setRate(2);
  s.n.preload();
  e.events.onWord(5);
  e.events.onEngineError?.('load', 'x');
  s.clock.advance(IDLE_UNLOAD_MS * 2);
  s.clock.runIdle();
  assert.deepEqual(s.log, []);
  assert.equal(s.browser.length, 0);
  assert.deepEqual(e.calls, ['play']);
  assert.equal(s.clock.timers.size, 0);
});

test('destroy cancela o preload em ocioso e o descarregamento agendado', () => {
  const s = setup();
  s.n.destroy();
  assert.equal(s.clock.idles.length, 0);
  const t = setup();
  t.clock.runIdle();
  t.neural[0].loaded();
  assert.equal(t.clock.timers.size, 1);
  t.n.destroy();
  assert.equal(t.clock.timers.size, 0);
});

// ---------------------------------------------------------------- avisos

test('fallbackNotice: frase curta para as três razões ruidosas, nada para chosen e unsupported', () => {
  assert.match(fallbackNotice('load-error', 'kitten-bella') ?? '', /Bella não carregou/);
  assert.match(fallbackNotice('synth-error', 'piper-kristin') ?? '', /Kristin falhou/);
  assert.match(fallbackNotice('slow', 'kitten-bella') ?? '', /lenta/);
  assert.equal(fallbackNotice('chosen', 'kitten-bella'), null);
  assert.equal(fallbackNotice('unsupported', 'kitten-bella'), null);
});

// ---------------------------------------------------------------- revisão: reentrância

test('a tela fecha dentro do onNotice da reserva: nenhum motor do navegador nasce nem toca', () => {
  const s = setup({ screen: (n) => ({ onNotice: () => n().destroy() }) });
  const e = s.playing();
  e.events.onEngineError?.('load', 'x');
  assert.equal(e.destroyed, 1);
  assert.equal(s.browser.length, 0);
  assert.deepEqual(s.log, ['notice']);
  assert.equal(s.clock.idles.length, 0);
  assert.equal(s.clock.timers.size, 0);
});

test('a tela fecha dentro do onVoiceStatus da troca: o motor novo sai, sem preload nem pausa', () => {
  const s = setup({
    choice: 'browser',
    configure: (e) => { if (e.voice) e.refusePlay = true; },
    screen: (n) => ({ onVoiceStatus: (st) => { if (st.state === 'loading') n().destroy(); } }),
  });
  s.n.play();
  s.log.length = 0;
  s.n.setVoice({ choice: 'kitten-bella', browserVoice: null });
  assert.deepEqual(s.log, ['status:loading/kitten-bella']);
  assert.equal(s.neural[0].destroyed, 1);
  assert.deepEqual(s.neural[0].calls, []);
  assert.equal(s.clock.idles.length, 0);
});

test('a tela troca a voz dentro do onNotice da reserva: vale a escolha da tela', () => {
  const s = setup({
    screen: (n) => ({ onNotice: () => n().setVoice({ choice: 'browser', browserVoice: null }) }),
  });
  const e = s.playing();
  e.jumpTo(3);
  e.events.onEngineError?.('load', 'x');
  assert.equal(s.browser.length, 1);
  assert.deepEqual(s.browser[0].calls, ['jumpTo(3,true)']);
  assert.deepEqual(s.n.status, { state: 'browser', reason: 'chosen' });
});

test('a tela troca a voz dentro do onVoiceStatus da troca: um motor só fica, o da tela', () => {
  let once = false;
  const s = setup({
    choice: 'browser',
    screen: (n) => ({
      onVoiceStatus: (st) => {
        if (st.state === 'loading' && !once) {
          once = true;
          n().setVoice({ choice: 'piper-kristin', browserVoice: null });
        }
      },
    }),
  });
  s.n.play();
  s.n.jumpTo(2);
  s.n.setVoice({ choice: 'kitten-bella', browserVoice: null });
  assert.equal(s.neural.length, 2);
  assert.equal(s.neural[0].destroyed, 1);
  assert.deepEqual(s.neural[0].calls, []);
  assert.deepEqual(s.neural[1].calls, ['jumpTo(2,true)']);
  assert.deepEqual(s.n.status, { state: 'loading', voice: 'piper-kristin' });
});

// ---------------------------------------------------------------- revisão: espera e pausa

test('pausar desliga a espera; onWaiting(true) pausado é ignorado', () => {
  const s = setup({ configure: (e) => { e.waitOnPlay = true; } });
  s.n.play();
  s.log.length = 0;
  s.n.pause();
  assert.deepEqual(s.log, ['pause', 'nowait']);
  s.neural[0].events.onWaiting?.(true);
  assert.deepEqual(s.log, ['pause', 'nowait']);
});

test('dois saltos com 5 s de intervalo, cada um seguido de falta de áudio, não viram reserva', () => {
  const s = setup();
  const e = s.playing();
  e.chunk(100);
  for (let i = 0; i < 2; i++) {
    s.n.jumpTo(3 + i);
    s.clock.advance(500);
    e.events.onWaiting?.(true); // a cabeça do salto ainda não chegou: não é falta
    e.events.onWaiting?.(false);
    s.clock.advance(4500);
  }
  assert.equal(s.browser.length, 0);
  assert.deepEqual(s.n.status, { state: 'ready', voice: 'kitten-bella' });
});

test('falta logo depois de uma retomada do som não conta até o próximo trecho', () => {
  const s = setup();
  const e = s.playing();
  e.chunk(100);
  e.events.onWaiting?.(true); // conta: 1
  e.events.onWaiting?.(false);
  e.events.onWaiting?.(true); // sem trecho novo desde a retomada: não conta
  e.events.onWaiting?.(false);
  assert.equal(s.browser.length, 0);
});

// ---------------------------------------------------------------- revisão: palavra

test('a palavra que a tela não viu não é engolida na troca', () => {
  const s = setup();
  const e = s.playing();
  e.current = 7; // o motor andou sem onWord (aba escondida, por exemplo)
  s.n.setVoice({ choice: 'browser', browserVoice: null });
  assert.deepEqual(s.log, ['status:browser/chosen', 'w7']);
});

// ---------------------------------------------------------------- revisão: erros dentro de comandos

test('comando do motor neural que lança: reserva load-error, tocando se o comando era tocar', () => {
  const s = setup({ configure: (e) => { if (e.voice) e.throwOn.add('play'); } });
  s.n.jumpTo(4);
  s.n.play();
  assert.deepEqual(s.n.status, { state: 'browser', reason: 'load-error' });
  assert.deepEqual(s.browser[0].calls, ['jumpTo(4,true)']);
  assert.ok(s.log.includes('play'));
  assert.equal(s.notices.length, 1);
});

test('navegação do motor neural que lança: reserva parada', () => {
  const s = setup({ configure: (e) => { if (e.voice) e.throwOn.add('backWord'); } });
  s.n.jumpTo(4);
  s.n.backWord();
  assert.deepEqual(s.browser[0].calls, ['jumpTo(4,false)']);
  assert.equal(s.n.playing, false);
});

test('preload que lança: reserva parada, com aviso', () => {
  const s = setup({ configure: (e) => { if (e.voice) e.throwOn.add('preload'); } });
  s.clock.runIdle();
  assert.deepEqual(s.n.status, { state: 'browser', reason: 'load-error' });
  assert.equal(s.n.playing, false);
  assert.equal(s.notices.length, 1);
});

test('comando do motor do navegador que lança: o erro sobe', () => {
  const s = setup({ choice: 'browser', configure: (e) => { e.throwOn.add('backWord'); } });
  assert.throws(() => s.n.backWord(), /backWord quebrou/);
});

test('cenário E: erro de carga dentro do play, antes do onPlayState(true): a reserva sai tocando', () => {
  const s = setup({ configure: (e) => { if (e.voice) e.loadErrorOnPlay = true; } });
  s.n.jumpTo(2);
  s.log.length = 0;
  s.n.play();
  assert.deepEqual(s.browser[0].calls, ['jumpTo(2,true)']);
  assert.equal(s.n.playing, true);
  assert.deepEqual(s.log, ['notice', 'status:browser/load-error', 'play']);
});

test('cenário E com toggle: o mesmo', () => {
  const s = setup({ configure: (e) => { if (e.voice) e.loadErrorOnPlay = true; } });
  s.n.toggle();
  assert.equal(s.n.playing, true);
});

test('cenário F: erro emitido no construtor do motor: ele não entra, e a reserva assume', async () => {
  const s = setup({ choice: 'browser', birthError: true });
  s.n.jumpTo(3);
  s.n.setVoice({ choice: 'kitten-bella', browserVoice: null });
  assert.equal(s.neural[0].destroyed, 1);
  assert.deepEqual(s.neural[0].calls, []);
  assert.deepEqual(s.n.status, { state: 'browser', reason: 'load-error' });
  assert.equal(s.browser.length, 2);
  assert.deepEqual(s.browser[1].calls, ['jumpTo(3,false)']);
  assert.equal(s.notices.length, 1);

  const t = setup({ birthError: true }); // na montagem também
  assert.deepEqual(t.n.status, { state: 'browser', reason: 'load-error' });
  assert.equal(t.neural[0].destroyed, 1);
  await Promise.resolve();
  assert.equal(t.notices.length, 1);
});

// ---------------------------------------------------------------- revisão: tentar de novo

test('retry: na reserva por falha tenta a neural da escolha atual, da mesma palavra e tocando', () => {
  const s = setup();
  const e = s.playing();
  e.jumpTo(5);
  e.events.onEngineError?.('load', 'x');
  s.log.length = 0;
  s.n.retry();
  assert.equal(s.neural.length, 2);
  assert.equal(s.browser[0].destroyed, 1);
  assert.deepEqual(s.neural[1].calls, ['jumpTo(5,true)']);
  assert.deepEqual(s.log, ['status:loading/kitten-bella']);
});

test('retry fora da reserva por falha não faz nada', () => {
  const a = setup();
  a.n.retry();
  assert.equal(a.neural.length, 1);
  const b = setup({ choice: 'browser' });
  b.n.retry();
  assert.equal(b.browser.length, 1);
  assert.equal(b.neural.length, 0);
  const c = setup({ env: { isolated: false, hasWorker: true, hasWasm: true } });
  c.n.retry();
  assert.equal(c.browser.length, 1);
  assert.deepEqual(c.n.status, { state: 'browser', reason: 'unsupported' });
});

// ---------------------------------------------------------------- revisão: ócio durante a carga

test('carga travada em loading não descarrega nem recria o motor', () => {
  const s = setup();
  s.clock.runIdle(); // preload: loading
  s.clock.advance(IDLE_UNLOAD_MS * 3);
  assert.equal(s.neural.length, 1);
  assert.equal(s.neural[0].destroyed, 0);
  assert.deepEqual(s.n.status, { state: 'loading', voice: 'kitten-bella' });
});

// ---------------------------------------------------------------- revisão: fim do artigo

test('fim do artigo atravessa a troca: o play no motor novo recomeça da palavra 0', () => {
  const s = setup();
  const e = s.playing();
  e.current = 9;
  e.events.onWord(9);
  e.playing = false;
  e.events.onEnd();
  e.events.onPlayState(false);
  s.n.setVoice({ choice: 'browser', browserVoice: null });
  s.n.play();
  assert.deepEqual(s.browser[0].calls, ['jumpTo(9,false)', 'jumpTo(0,true)']);
});

test('fim do artigo no próprio motor: o play é dele; e navegar depois do fim esquece o fim', () => {
  const s = setup();
  const e = s.playing();
  e.events.onEnd();
  e.playing = false;
  e.events.onPlayState(false);
  e.calls.length = 0;
  s.n.play();
  assert.deepEqual(e.calls, ['play']);

  const t = setup();
  const f = t.playing();
  f.events.onEnd();
  f.playing = false;
  f.events.onPlayState(false);
  t.n.jumpTo(4);
  t.n.setVoice({ choice: 'browser', browserVoice: null });
  t.n.play();
  assert.deepEqual(t.browser[0].calls, ['jumpTo(4,false)', 'play']);
});
