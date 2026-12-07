// Fachada da voz: o narrador que a tela usa. Escolhe o motor pela VoiceSelection (Kitten ou Piper no
// Worker, ou a voz do navegador), passa a palavra, o estado, a velocidade e o volume de um motor para
// outro na troca, e cai na voz do navegador (a reserva) quando a neural não dá conta: sem isolamento,
// erro na carga, erros de geração seguidos ou lentidão. A reserva vale só para a sessão: não grava nada.
import { Narrator } from './narrator.ts';
import { NeuralNarrator } from './neural-narrator.ts';
import type { ChunkStats, NeuralNarratorEvents } from './neural-narrator.ts';
import type {
  AudioOutApi, FallbackReason, NarratorApi, NarratorCore, NarratorEvents, NeuralVoiceId, ReadingModel,
  VoiceChoice, VoiceSelection, VoiceStatus,
} from './types.ts';

/** Pausado por tanto tempo, o motor neural é destruído (o Worker e o modelo saem da memória). */
export const IDLE_UNLOAD_MS = 10 * 60_000;
/** Trechos do começo que não contam para a lentidão (a primeira sessão do ORT é mais lenta). */
export const WARMUP_CHUNKS = 2;
/** Geração acima desta fração da duração do trecho conta como lenta. */
export const SLOW_RATIO = 0.9;
/** Tantos trechos lentos seguidos viram a reserva `slow`. */
export const SLOW_STREAK = 4;
/** Tantos erros de geração seguidos viram a reserva `synth-error`. */
export const SYNTH_ERROR_LIMIT = 2;
/** Tantas faltas de áudio dentro da janela viram a reserva `slow`. */
export const UNDERRUN_LIMIT = 2;
export const UNDERRUN_WINDOW_MS = 60_000;

export const VOICE_NAMES: Record<NeuralVoiceId, string> = {
  'kitten-bella': 'Bella',
  'piper-kristin': 'Kristin',
};

/** O aviso de quando a voz neural cai na do navegador. `unsupported` e `chosen` não avisam (só status). */
export function fallbackNotice(reason: FallbackReason, voice: NeuralVoiceId): string | null {
  const name = VOICE_NAMES[voice];
  if (reason === 'load-error') return `A voz ${name} não carregou. Seguimos com a voz do navegador.`;
  if (reason === 'synth-error') return `A voz ${name} falhou. Seguimos com a voz do navegador.`;
  if (reason === 'slow') return `A voz ${name} ficou lenta neste computador. Seguimos com a voz do navegador.`;
  return null;
}

/** Motor da voz do navegador (o `Narrator`). `setVolume` chega com o F9; aqui é opcional. */
export interface BrowserEngine extends NarratorCore {
  setVoice(voice: SpeechSynthesisVoice | null): void;
  setVolume?(volume: number): void;
}

/** Motor neural (o `NeuralNarrator`); o contrato completo está no topo de neural-narrator.ts. */
export interface NeuralEngine extends NarratorCore {
  preload(): void;
  setVolume?(volume: number): void;
}

/** O que a página oferece; sem qualquer um dos três, a voz neural não roda (`unsupported`). */
export interface VoiceEnv {
  isolated: boolean;
  hasWorker: boolean;
  hasWasm: boolean;
}

export interface VoiceNarratorDeps {
  /** A saída de áudio da página; sem ela (e sem `createNeural`), a neural é `unsupported`. */
  out?: AudioOutApi;
  createNeural?: (voice: NeuralVoiceId, events: NeuralNarratorEvents) => NeuralEngine;
  createBrowser?: (events: NarratorEvents) => BrowserEngine;
  /** Padrão: crossOriginIsolated, Worker e WebAssembly da página. */
  env?: VoiceEnv;
  /** performance.now() */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Agenda `fn` para quando a página estiver ociosa; devolve o cancelamento. Padrão: requestIdleCallback. */
  idle?: (fn: () => void) => () => void;
}

type Target = { kind: 'neural'; voice: NeuralVoiceId } | { kind: 'browser'; reason: FallbackReason };
type Engine = NeuralEngine | BrowserEngine;

function defaultEnv(): VoiceEnv {
  return {
    isolated: globalThis.crossOriginIsolated === true,
    hasWorker: typeof globalThis.Worker === 'function',
    hasWasm: typeof globalThis.WebAssembly === 'object' && globalThis.WebAssembly !== null,
  };
}

function defaultIdle(fn: () => void): () => void {
  const g = globalThis as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  if (typeof g.requestIdleCallback === 'function') {
    const handle = g.requestIdleCallback(fn, { timeout: 3000 });
    return () => g.cancelIdleCallback?.(handle);
  }
  const t = setTimeout(fn, 0);
  return () => clearTimeout(t);
}

function sameStatus(a: VoiceStatus | null, b: VoiceStatus): boolean {
  if (!a || a.state !== b.state) return false;
  return a.state === 'browser' ? a.reason === (b as { reason: FallbackReason }).reason : a.voice === (b as { voice: NeuralVoiceId }).voice;
}

export class VoiceNarrator implements NarratorApi {
  private model: ReadingModel;
  private events: NarratorEvents;
  private makeNeural: ((voice: NeuralVoiceId, events: NeuralNarratorEvents) => NeuralEngine) | null;
  private makeBrowser: (events: NarratorEvents) => BrowserEngine;
  private env: VoiceEnv;
  private now: () => number;
  private setTimer: (fn: () => void, ms: number) => unknown;
  private clearTimer: (handle: unknown) => void;
  private idle: (fn: () => void) => () => void;

  private selection: VoiceSelection;
  private engine: Engine | null = null;
  private active: Target = { kind: 'browser', reason: 'chosen' };
  /** Sobe a cada motor novo e no destroy: evento de motor velho é ignorado. */
  private gen = 0;
  private rate = 1;
  private volume = 1;

  /** O que a tela já ouviu: a troca de motor não repete nem desmente nada disso. */
  private statusValue: VoiceStatus | null = null;
  private reportedPlaying = false;
  private reportedWaiting = false;
  private lastWord = -1;
  /** Montando o primeiro motor: nada vai para a tela (os callbacks dela podem nem estar prontos). */
  private quiet = true;
  /** Dentro de uma troca de motor (o onWord repetido da mesma palavra é engolido). */
  private internal = 0;
  /** Dentro de um comando da tela: o onWaiting que ele causa não é falta de áudio. */
  private commanding = 0;

  /** O motor neural atual já carregou (ou está carregando): entra na conta do ócio. */
  private warm = false;
  private chunks = 0;
  private slowStreak = 0;
  private synthErrors = 0;
  private underruns: number[] = [];
  private unloadTimer: unknown = null;
  private cancelIdle: (() => void) | null = null;
  private destroyed = false;

  constructor(model: ReadingModel, events: NarratorEvents, selection: VoiceSelection, deps: VoiceNarratorDeps = {}) {
    this.model = model;
    this.events = events;
    const out = deps.out;
    this.makeNeural = deps.createNeural
      ?? (out ? (voice, ev) => new NeuralNarrator(model, ev, { voice, out }) : null);
    this.makeBrowser = deps.createBrowser ?? ((ev) => new Narrator(this.model, ev));
    this.env = deps.env ?? defaultEnv();
    this.now = deps.now ?? (() => performance.now());
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.idle = deps.idle ?? defaultIdle;
    this.selection = { choice: selection.choice, browserVoice: selection.browserVoice };
    this.install(this.targetFor(selection.choice), 0, false, { preload: true, keepStatus: false });
    this.quiet = false;
  }

  /** Situação da voz agora (a montagem não emite onVoiceStatus: a tela lê daqui depois do construtor). */
  get status(): VoiceStatus {
    return this.statusValue ?? { state: 'browser', reason: 'chosen' };
  }

  get current(): number {
    return this.engine ? this.engine.current : Math.max(0, this.lastWord);
  }

  get playing(): boolean {
    return this.engine ? this.engine.playing : false;
  }

  // ------------------------------------------------------------ comandos da tela

  play(): void { this.command((e) => e.play()); }
  pause(): void { this.command((e) => e.pause()); }
  toggle(): void { this.command((e) => e.toggle()); }
  jumpTo(index: number, play?: boolean): void { this.command((e) => e.jumpTo(index, play)); }
  backWord(): void { this.command((e) => e.backWord()); }
  forwardWord(): void { this.command((e) => e.forwardWord()); }
  backSentence(): void { this.command((e) => e.backSentence()); }
  forwardSentence(): void { this.command((e) => e.forwardSentence()); }

  setRate(rate: number): void {
    if (this.destroyed || !(rate > 0)) return;
    this.rate = rate;
    this.command((e) => e.setRate(rate));
  }

  /** Volume da voz, de 0 a 1 (o NarratorApi ganha este método no F9). */
  setVolume(volume: number): void {
    if (this.destroyed || !Number.isFinite(volume)) return;
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.engine) this.applyVolume(this.engine);
  }

  /**
   * Troca a voz. Mesma `choice` de antes: só a voz do navegador (a escolhida, ou a da reserva) muda; isso
   * também vale durante a reserva, que segue até o fim da sessão. `choice` diferente: monta o motor dela,
   * e uma voz neural é tentada de novo mesmo que outra (ou ela) tenha caído na reserva antes.
   */
  setVoice(selection: VoiceSelection): void {
    if (this.destroyed) return;
    const prev = this.selection.choice;
    this.selection = { choice: selection.choice, browserVoice: selection.browserVoice };
    if (selection.choice === prev) {
      if (this.active.kind === 'browser') (this.engine as BrowserEngine | null)?.setVoice(selection.browserVoice);
      return;
    }
    const target = this.targetFor(selection.choice);
    if (target.kind === 'browser' && this.active.kind === 'browser' && this.engine) {
      // Já é a voz do navegador (reserva → escolhida, por exemplo): não recria, só ajusta.
      this.active = target;
      (this.engine as BrowserEngine).setVoice(selection.browserVoice);
      this.setStatus({ state: 'browser', reason: target.reason });
      return;
    }
    this.replace(target, { preload: true, keepStatus: false });
  }

  /**
   * Carrega o modelo neural e prepara a cabeça na palavra atual, sem tocar. Já agendado em ocioso pela
   * montagem e pela troca de voz; a tela pode chamar antes, se quiser.
   */
  preload(): void {
    if (this.destroyed || this.active.kind !== 'neural' || !this.engine || this.reportedPlaying) return;
    this.cancelIdlePreload();
    this.warm = true;
    this.internal++;
    try {
      (this.engine as NeuralEngine).preload();
    } finally {
      this.internal--;
    }
    this.armUnload();
  }

  /** Para tudo sem emitir evento; idempotente. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.gen++;
    this.cancelIdlePreload();
    this.disarmUnload();
    const old = this.engine;
    if (old) {
      try { old.destroy(); } catch { /* motor velho quebrado não segura o fechamento */ }
    }
  }

  // ------------------------------------------------------------ motor

  private targetFor(choice: VoiceChoice): Target {
    if (choice === 'browser') return { kind: 'browser', reason: 'chosen' };
    const { isolated, hasWorker, hasWasm } = this.env;
    if (!isolated || !hasWorker || !hasWasm || !this.makeNeural) return { kind: 'browser', reason: 'unsupported' };
    return { kind: 'neural', voice: choice };
  }

  private command(fn: (engine: Engine) => void): void {
    if (this.destroyed || !this.engine) return;
    this.commanding++;
    try {
      fn(this.engine);
    } finally {
      this.commanding--;
    }
  }

  /** Troca o motor atual pelo `target`, da mesma palavra e no mesmo estado que a tela vê. */
  private replace(target: Target, opts: { preload: boolean; keepStatus: boolean }): void {
    const at = this.current;
    const wasPlaying = this.reportedPlaying;
    this.install(target, at, wasPlaying, opts);
  }

  private install(target: Target, at: number, wasPlaying: boolean, opts: { preload: boolean; keepStatus: boolean }): void {
    const old = this.engine;
    const gen = ++this.gen;
    this.engine = null;
    this.cancelIdlePreload();
    this.disarmUnload();
    if (old) {
      try { old.destroy(); } catch { /* idem */ }
    }
    this.warm = false;
    this.chunks = 0;
    this.slowStreak = 0;
    this.synthErrors = 0;
    this.underruns = [];
    if (this.reportedWaiting) this.emitWaiting(false);

    let engine: Engine;
    if (target.kind === 'neural') {
      try {
        engine = this.makeNeural!(target.voice, this.wire(gen, target.voice));
      } catch {
        // O motor nem nasceu: é a mesma coisa que não carregar.
        this.notify(fallbackNotice('load-error', target.voice));
        this.install({ kind: 'browser', reason: 'load-error' }, at, wasPlaying, opts);
        return;
      }
    } else {
      engine = this.makeBrowser(this.wire(gen, null));
      (engine as BrowserEngine).setVoice(this.selection.browserVoice);
    }
    this.engine = engine;
    this.active = target;
    engine.setRate(this.rate);
    this.applyVolume(engine);
    if (target.kind === 'browser') this.setStatus({ state: 'browser', reason: target.reason });
    else if (!opts.keepStatus) this.setStatus({ state: 'loading', voice: target.voice });

    if (at > 0 || wasPlaying) {
      this.lastWord = at; // é a palavra que a tela já mostra: o onWord dela no motor novo é engolido
      this.internal++;
      try {
        engine.jumpTo(at, wasPlaying);
      } finally {
        this.internal--;
      }
      if (gen !== this.gen) return; // o motor novo já caiu na reserva dentro do jumpTo
    }
    if (wasPlaying && !engine.playing) this.emitPlaying(false); // não conseguiu tocar: aí a pausa é real
    if (target.kind === 'neural' && opts.preload && !this.reportedPlaying) this.schedulePreload();
  }

  private applyVolume(engine: Engine): void {
    if (typeof engine.setVolume === 'function') engine.setVolume(this.volume);
  }

  /** Os eventos de um motor, presos à geração dele. `voice` null = motor do navegador. */
  private wire(gen: number, voice: NeuralVoiceId | null): NeuralNarratorEvents {
    const live = (): boolean => !this.destroyed && gen === this.gen;
    return {
      onWord: (i) => { if (live()) this.emitWord(i); },
      onPlayState: (p) => { if (live()) this.emitPlaying(p); },
      onEnd: () => { if (live()) this.events.onEnd(); },
      onNotice: (m) => { if (live()) this.notify(m); },
      onWaiting: (w) => { if (live()) this.engineWaiting(w, voice !== null); },
      onVoiceStatus: (s) => {
        if (!live() || voice === null || s.state === 'browser' || s.voice !== voice) return;
        this.warm = true;
        this.setStatus(s);
        this.armUnload();
      },
      onChunkStats: (stats) => { if (live() && voice !== null) this.chunkDone(stats); },
      onEngineError: (stage) => { if (live() && voice !== null) this.engineError(stage); },
    };
  }

  // ------------------------------------------------------------ reserva

  private fallBack(reason: 'load-error' | 'synth-error' | 'slow'): void {
    if (this.active.kind !== 'neural') return;
    this.notify(fallbackNotice(reason, this.active.voice));
    this.replace({ kind: 'browser', reason }, { preload: false, keepStatus: false });
  }

  private engineError(stage: 'load' | 'synth'): void {
    if (stage === 'load') {
      this.fallBack('load-error');
      return;
    }
    this.synthErrors++;
    if (this.synthErrors >= SYNTH_ERROR_LIMIT) this.fallBack('synth-error');
  }

  private chunkDone(stats: ChunkStats): void {
    this.synthErrors = 0;
    this.chunks++;
    if (this.chunks <= WARMUP_CHUNKS || !(stats.duration > 0) || !Number.isFinite(stats.genMs)) return;
    const ratio = stats.genMs / (stats.duration * 1000);
    this.slowStreak = ratio > SLOW_RATIO ? this.slowStreak + 1 : 0;
    if (this.slowStreak >= SLOW_STREAK) this.fallBack('slow');
  }

  private engineWaiting(waiting: boolean, neural: boolean): void {
    const underrun = waiting && neural && !this.reportedWaiting && this.commanding === 0 && this.internal === 0
      && this.reportedPlaying && this.statusValue?.state === 'ready';
    if (underrun) {
      const t = this.now();
      this.underruns = this.underruns.filter((u) => t - u < UNDERRUN_WINDOW_MS);
      this.underruns.push(t);
      if (this.underruns.length >= UNDERRUN_LIMIT) {
        this.fallBack('slow');
        return;
      }
    }
    this.emitWaiting(waiting);
  }

  // ------------------------------------------------------------ ócio

  private schedulePreload(): void {
    this.cancelIdlePreload();
    this.cancelIdle = this.idle(() => {
      this.cancelIdle = null;
      this.preload();
    });
  }

  private cancelIdlePreload(): void {
    const cancel = this.cancelIdle;
    this.cancelIdle = null;
    cancel?.();
  }

  private armUnload(): void {
    this.disarmUnload();
    if (this.destroyed || this.active.kind !== 'neural' || !this.warm || this.reportedPlaying) return;
    this.unloadTimer = this.setTimer(() => {
      this.unloadTimer = null;
      this.unload();
    }, IDLE_UNLOAD_MS);
  }

  private disarmUnload(): void {
    if (this.unloadTimer !== null) this.clearTimer(this.unloadTimer);
    this.unloadTimer = null;
  }

  /**
   * Pausado há IDLE_UNLOAD_MS: o motor neural sai (com o Worker) e entra um novo, frio, na mesma palavra.
   * O status fica como está; o próximo play recarrega e o motor avisa `loading` e `onWaiting`.
   */
  private unload(): void {
    if (this.destroyed || this.active.kind !== 'neural' || this.reportedPlaying) return;
    this.replace(this.active, { preload: false, keepStatus: true });
  }

  // ------------------------------------------------------------ para a tela

  private emitWord(index: number): void {
    if (this.internal > 0 && index === this.lastWord) return;
    this.lastWord = index;
    if (!this.quiet) this.events.onWord(index);
  }

  private emitPlaying(playing: boolean): void {
    if (playing === this.reportedPlaying) return;
    this.reportedPlaying = playing;
    if (playing) {
      this.disarmUnload();
      this.cancelIdlePreload();
    } else {
      this.armUnload();
    }
    if (!this.quiet) this.events.onPlayState(playing);
  }

  private emitWaiting(waiting: boolean): void {
    if (waiting === this.reportedWaiting) return;
    this.reportedWaiting = waiting;
    if (!this.quiet) this.events.onWaiting?.(waiting);
  }

  private setStatus(status: VoiceStatus): void {
    if (sameStatus(this.statusValue, status)) return;
    this.statusValue = status;
    if (!this.quiet) this.events.onVoiceStatus?.(status);
  }

  /** Aviso da montagem sai depois dela (os callbacks da tela podem ainda não estar prontos). */
  private notify(message: string | null): void {
    if (message === null) return;
    if (!this.quiet) {
      this.events.onNotice(message);
      return;
    }
    queueMicrotask(() => {
      if (!this.destroyed) this.events.onNotice(message);
    });
  }
}
