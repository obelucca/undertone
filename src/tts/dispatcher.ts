// Despachante do Worker da voz: recebe os TtsRequest da página, roda um de cada vez (load e synth na ordem
// em que chegaram) e responde com TtsResponse. `drop` é imediato: descarta os synth na fila com id abaixo
// do limite e marca o que está rodando para que o resultado dele seja jogado fora (um run do ORT não se
// interrompe). Puro e sem ORT: o worker.ts liga isto ao `self` e aos motores de verdade.
import type { NeuralVoiceId, TtsRequest, TtsResponse, TtsWordSpan } from '../core/types.ts';
import type { TtsEngine } from './engine.ts';

export interface DispatcherDeps {
  /** Cria o motor da voz (e configura o ORT com estes threads). Pode lançar. */
  createEngine(voice: NeuralVoiceId, base: string, threads: number): TtsEngine;
  post(msg: TtsResponse, transfer?: Transferable[]): void;
  /** crossOriginIsolated do Worker. */
  isolated(): boolean;
  /** navigator.hardwareConcurrency. */
  cores(): number;
  now(): number;
}

/** Teto de threads do ORT: acima de 4 o ganho do Kitten some e a memória cresce. */
export const MAX_THREADS = 4;

/**
 * Threads do ORT. Pedido inteiro ≥ 1 vale (até MAX_THREADS; o QA pede 1 para provocar o 'slow'); senão,
 * min(4, núcleos − 1), deixando um núcleo para a página. Sem isolamento não há SharedArrayBuffer: 1.
 */
export function resolveThreads(requested: number, cores: number, isolated: boolean): number {
  if (!isolated) return 1;
  if (Number.isInteger(requested) && requested >= 1) return Math.min(MAX_THREADS, requested);
  const c = Number.isInteger(cores) && cores > 0 ? cores : 2;
  return Math.max(1, Math.min(MAX_THREADS, c - 1));
}

type Job =
  | { type: 'load'; voice: NeuralVoiceId; base: string; threads: number }
  | { type: 'synth'; id: number; text: string; words: TtsWordSpan[]; rate: number };

export class TtsDispatcher {
  private deps: DispatcherDeps;
  private engine: TtsEngine | null = null;
  private queue: Job[] = [];
  private running = false;
  /** synth com id abaixo disto é descartado (na fila ou ao terminar). */
  private below = Number.NEGATIVE_INFINITY;

  constructor(deps: DispatcherDeps) {
    this.deps = deps;
  }

  handle(msg: TtsRequest): void {
    if (msg.type === 'drop') {
      if (typeof msg.below !== 'number' || Number.isNaN(msg.below)) return;
      this.below = Math.max(this.below, msg.below);
      this.queue = this.queue.filter((j) => j.type !== 'synth' || j.id >= this.below);
      return;
    }
    if (msg.type === 'load' || msg.type === 'synth') {
      this.queue.push(msg);
      void this.pump();
    }
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let job = this.queue.shift(); job; job = this.queue.shift()) {
        if (job.type === 'load') await this.load(job);
        else await this.synth(job);
      }
    } finally {
      this.running = false;
    }
  }

  private async load(job: Extract<Job, { type: 'load' }>): Promise<void> {
    const t0 = this.deps.now();
    const old = this.engine;
    this.engine = null;
    if (old) await old.release().catch(() => {});
    const isolated = this.deps.isolated();
    const threads = resolveThreads(job.threads, this.deps.cores(), isolated);
    try {
      const engine = this.deps.createEngine(job.voice, job.base, threads);
      await engine.load();
      this.engine = engine;
      this.deps.post({ type: 'loaded', voice: job.voice, ms: this.deps.now() - t0, threads, isolated });
    } catch (err) {
      this.deps.post({ type: 'error', id: null, stage: 'load', message: messageOf(err) });
    }
  }

  private async synth(job: Extract<Job, { type: 'synth' }>): Promise<void> {
    if (job.id < this.below) return;
    const engine = this.engine;
    if (!engine) {
      this.deps.post({ type: 'error', id: job.id, stage: 'synth', message: 'A voz não está carregada.' });
      return;
    }
    const t0 = this.deps.now();
    try {
      const audio = await engine.synth(job.text, job.words, job.rate);
      if (job.id < this.below) return; // um drop chegou durante o run
      this.deps.post({ type: 'audio', id: job.id, ...audio, genMs: this.deps.now() - t0 }, [audio.pcm.buffer]);
    } catch (err) {
      if (job.id < this.below) return;
      this.deps.post({ type: 'error', id: job.id, stage: 'synth', message: messageOf(err) });
    }
  }
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return typeof err === 'string' && err ? err : 'erro desconhecido';
}
