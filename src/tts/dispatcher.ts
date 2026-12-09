// Despachante do Worker da voz: recebe os TtsRequest da página, roda um de cada vez (load e synth na ordem
// em que chegaram, cada um depois de uma volta ao laço de eventos) e responde com TtsResponse. `drop` é
// imediato: descarta os synth na fila com id abaixo do limite. O que já está rodando termina (um run do ORT
// não se interrompe) e o áudio dele ainda vai para a página, que o guarda no cache sem tocar (um salto de
// volta usa); o erro dele não é avisado. Puro e sem ORT: o worker.ts liga isto ao `self` e aos motores.
import type { NeuralVoiceId, TtsRequest, TtsResponse, TtsWordSpan } from '../core/types.ts';
import type { TtsEngine } from './engine.ts';

export interface DispatcherDeps {
  /** Cria o motor da voz (e configura o ORT com estes threads). `root` já validado por packageRoot. Pode lançar. */
  createEngine(voice: NeuralVoiceId, root: string, threads: number): TtsEngine;
  /** Origem do próprio Worker (`protocolo//host`): a `base` do load tem de ser a raiz dela. */
  origin(): string;
  post(msg: TtsResponse, transfer?: Transferable[]): void;
  /** crossOriginIsolated do Worker. */
  isolated(): boolean;
  /** navigator.hardwareConcurrency. */
  cores(): number;
  now(): number;
  /**
   * Devolve o controle ao laço de eventos antes de começar um job (padrão: setTimeout 0). Um run do ORT segura
   * a thread do Worker e as mensagens se acumulam; se o job começasse na hora, dentro do handle da primeira
   * delas, o `drop` logo atrás só seria lido depois de um run inteiro já descartado (medido no QA do N1: um
   * salto para a frente esperava ~2 s a mais). Com a volta, todas as mensagens pendentes entram antes.
   */
  yieldTask?(): Promise<void>;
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

/**
 * A raiz do pacote a partir da `base` do load, ou null se ela não for exatamente a raiz da origem do Worker
 * (`chrome-extension://<id>/`, com a barra). Sem a barra, `base + 'ort/'` viraria `chrome-extension://<id>ort/`.
 * Compara `protocolo//host` em vez de URL.origin: para esquemas não especiais (chrome-extension) o WHATWG
 * dá origem "null".
 */
export function packageRoot(base: unknown, workerOrigin: string): string | null {
  if (typeof base !== 'string') return null;
  let root: URL;
  try {
    root = new URL('/', base);
  } catch {
    return null;
  }
  if (root.href !== base || `${root.protocol}//${root.host}` !== workerOrigin) return null;
  return root.href;
}

type Job =
  | { type: 'load'; voice: NeuralVoiceId; base: string; threads: number }
  | { type: 'synth'; id: number; text: string; words: TtsWordSpan[]; rate: number };

export class TtsDispatcher {
  private deps: DispatcherDeps;
  private engine: TtsEngine | null = null;
  private queue: Job[] = [];
  private running = false;
  /** Um pump já foi marcado para depois da volta ao laço. */
  private scheduled = false;
  /** synth com id abaixo disto é descartado (na fila ou ao terminar). */
  private below = Number.NEGATIVE_INFINITY;

  constructor(deps: DispatcherDeps) {
    this.deps = deps;
  }

  private yieldTask(): Promise<void> {
    return this.deps.yieldTask ? this.deps.yieldTask() : new Promise((r) => setTimeout(r, 0));
  }

  handle(msg: TtsRequest): void {
    if (msg.type === 'drop') {
      if (typeof msg.below !== 'number' || !Number.isFinite(msg.below)) return;
      this.below = Math.max(this.below, msg.below);
      this.queue = this.queue.filter((j) => j.type !== 'synth' || j.id >= this.below);
      return;
    }
    if (msg.type === 'load' || msg.type === 'synth') {
      // motor novo, ids novos: o limite do drop recomeça na ordem das mensagens (o load roda depois)
      if (msg.type === 'load') this.below = Number.NEGATIVE_INFINITY;
      this.queue.push(msg);
      this.schedule();
    }
  }

  private schedule(): void {
    if (this.running || this.scheduled) return;
    this.scheduled = true;
    void this.yieldTask().then(() => {
      this.scheduled = false;
      return this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let job = this.queue.shift(); job; job = this.queue.shift()) {
        if (job.type === 'load') await this.load(job);
        else await this.synth(job);
        if (this.queue.length) await this.yieldTask();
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
    const root = packageRoot(job.base, this.deps.origin());
    if (root === null) {
      this.deps.post({ type: 'error', id: null, stage: 'load', message: 'base fora da extensão' });
      return;
    }
    const isolated = this.deps.isolated();
    const threads = resolveThreads(job.threads, this.deps.cores(), isolated);
    let engine: TtsEngine | null = null;
    try {
      engine = this.deps.createEngine(job.voice, root, threads);
      await engine.load();
      this.engine = engine;
      this.deps.post({ type: 'loaded', voice: job.voice, ms: this.deps.now() - t0, threads, isolated });
    } catch (err) {
      // a carga pode ter criado a sessão do ORT antes de falhar: solta, senão fica a memória presa
      await engine?.release().catch(() => {});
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
      // mesmo com um drop durante o run: o áudio já custou e a página guarda no cache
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
