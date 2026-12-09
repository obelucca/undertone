// Narrador da voz neural: fala o modelo de leitura com o Worker da voz (dist/voice-worker.js) e marca a
// palavra pelo relógio do AudioContext (o instante em que ela é ouvida).
//
// Contrato com a fachada (src/core/voice-narrator.ts, N2), que é quem a tela usa:
//
// - **Construtor barato.** Não cria o Worker nem carrega o modelo: isso só acontece no `preload()` ou no
//   primeiro play (`play`, `toggle`, `jumpTo(i, true)`). A fachada recria o motor ao descarregar por ócio
//   e conta com isso. Um `jumpTo(i)` parado, com o motor frio, só move a palavra (emite `onWord`).
//   **O construtor não emite evento nenhum** (um onEngineError('load') emitido nele faz a fachada descartar
//   o motor e cair na reserva).
// - **Os comandos nunca lançam.** Falha vira `onEngineError('load')`. (A fachada ainda pega exceção de motor
//   neural e trata como erro de carga, mas isso é rede de segurança, não contrato.)
// - **`preload()`**: carrega o modelo e gera a cabeça a partir de `current`, SEM tocar e sem
//   `onPlayState`. A fachada chama em ocioso, depois que a tela já fez `jumpTo(posição salva)`.
//   Já carregado ou tocando: não faz nada.
// - **`onVoiceStatus`**: `{state:'loading', voice}` quando começa a carregar o modelo (no preload ou no
//   play), `{state:'ready', voice}` quando carregou. Nunca `{state:'browser'}`: a reserva é da fachada.
// - **`onPlayState(true)`** sai na hora do play, ANTES de qualquer trabalho que possa falhar, mesmo sem
//   áudio ainda; enquanto não há áudio, `onWaiting(true)`, e `onWaiting(false)` quando o som começa. Pausado,
//   o motor não emite `onWaiting(true)` (a fachada ignora, e desliga a espera no `onPlayState(false)`).
// - **Falta de áudio.** O `onWaiting(true)` causado por um comando (play, salto, velocidade) sai SÍNCRONO,
//   dentro da chamada. Um `onWaiting(true)` que sai depois, com o motor pronto e tocando (o trecho seguinte
//   não chegou a tempo), a fachada conta como falta de áudio: 2 em 60 s viram a reserva `slow`. Só conta
//   depois de um `onChunkStats` posterior ao último comando e ao último `onWaiting(false)`.
// - **`onChunkStats({genMs, duration})`** a cada trecho gerado com sucesso (inclusive no preload):
//   `genMs` é o `genMs` da resposta `audio` do Worker e `duration` a duração do trecho em segundos. A
//   fachada ignora os 2 primeiros (aquecimento) e cai para `slow` com 4 seguidos de `genMs/duração > 0,9`.
//   Também zera a contagem de erros de synth.
// - **`onEngineError(stage, message)`**: `'load'` quando o modelo não carregou (a fachada cai na reserva
//   na hora); `'synth'` quando um trecho falhou (o motor segue para o próximo; 2 seguidos sem trecho bom
//   no meio viram reserva). Emitir ANTES de qualquer `onPlayState(false)`: quem decide o estado é a fachada.
// - A fachada pode chamar `destroy()` de dentro de um evento do próprio motor (é assim que cai na reserva):
//   depois dele, nada de evento. `destroy()` **para na hora o som já agendado** no AudioContext (senão a
//   reserva fala por cima dele), encerra o Worker e não emite evento.
// - A fachada só descarrega por ócio (10 min pausado) o motor que chegou a `ready`.
// - **`setVolume(0–1)`** multiplica o ganho de normalização (VOICE_TARGET_RMS vale com 1). Vale já para o
//   som que está tocando.
//
// Como a palavra fica junto com a voz:
// - cada trecho chega do Worker com o PCM e o início exato de cada palavra (`starts`, em s do PCM) e é
//   agendado na chegada com `AudioBufferSourceNode.start(when, offset)`, sem timer;
// - a palavra k é OUVIDA em `when + starts[k] − offset + VOICE_CHAIN_LATENCY_S` (o pre-delay do limitador),
//   no relógio do AudioContext; o instante ouvido agora vem de `getOutputTimestamp()` (`contextTime + (performance.now() − performanceTime)/1000`, nunca além do
//   `currentTime`), com reserva em `currentTime − outputLatency`;
// - um laço de requestAnimationFrame emite `onWord(k)` no primeiro quadro em que o ouvido passa desse
//   instante (atraso < 1 quadro, nunca antes). Aba escondida: um setTimeout grosso só acompanha a posição.
//
// Como o som não fura (a geração é sequencial no Worker e pode andar perto do tempo real):
// - a geração de um trecho é estimada pelo GenModel (custo fixo por run + RTF × duração, medidos a cada
//   trecho; começa conservador, 0,25 s + 1,4 ×, o do primeiro trecho com o motor frio), e a duração de um
//   trecho pela duração média por palavra, também medida;
// - o próximo trecho é do tamanho que a geração alcança antes de o áudio à frente acabar, com folga
//   (`fit` do ChunkPlanner.next), nunca abaixo de 3 palavras; o plano ainda não pedido se refaz a cada pump;
// - quando nem assim cabe (título de 2 palavras, cabeça de 1 palavra no fim da frase), o PRIMEIRO som da
//   leitura atrasa o necessário para os trechos já pedidos chegarem a tempo: melhor esperar no começo do
//   que furar no meio.
import { ChunkCache, ChunkPlanner, GenModel, type CachedChunk, type WordRange } from './chunks.ts';
import { JUMP_DELAY_MS } from './narrator.ts';
import { VOICE_CHAIN_LATENCY_S, VoiceChain, VoiceLevel, clampVolume } from './voice-level.ts';
import type { AudioOutApi, NarratorCore, NarratorEvents, NeuralVoiceId, ReadingModel, TtsRequest, TtsResponse } from './types.ts';

/** O lado da página da conversa com o Worker (injetável: no node não há Worker). */
export interface TtsPort {
  post(msg: TtsRequest): void;
  onMessage(handler: (msg: TtsResponse) => void): void;
  terminate(): void;
}

/** Um registro do trace de depuração (`localStorage['ut-debug']`, lido em `globalThis.__utTrace`). */
export type TraceEntry =
  | { type: 'word'; word: number; scheduled: number; heard: number; at: number }
  | { type: 'request'; id: number; first: number; last: number; rate: number; at: number }
  | { type: 'chunk'; id: number; first: number; last: number; genMs: number; duration: number; timing: string; at: number }
  | { type: 'schedule'; first: number; last: number; from: number; when: number; offset: number; end: number; currentTime: number; heard: number; gain: number; at: number }
  | { type: 'wait'; on: boolean; at: number; heard: number | null }
  | { type: 'state'; what: string; word: number; at: number };

export interface NeuralNarratorDeps {
  voice: NeuralVoiceId;
  out: AudioOutApi;
  /** Cria o Worker da voz já embrulhado; padrão: new Worker(chrome.runtime.getURL('voice-worker.js')). */
  createPort?: () => TtsPort;
  /** performance.now() */
  now?: () => number;
  /** requestAnimationFrame */
  frame?: (cb: () => void) => number;
  cancelFrame?: (handle: number) => void;
  /** setTimeout/clearTimeout (o atraso do salto e o laço grosso da aba escondida). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** A aba está escondida (padrão: document.visibilityState). */
  hidden?: () => boolean;
  /** Raiz da extensão com a barra; padrão: chrome.runtime.getURL(''). */
  base?: string;
  /** Threads do ORT no Worker; 0 (padrão) = o Worker decide. O QA usa 1 para provocar o 'slow'. */
  threads?: number;
  /** Trace de depuração; padrão: ligado com localStorage['ut-debug'], em globalThis.__utTrace. null desliga. */
  trace?: ((entry: TraceEntry) => void) | null;
}

/** Medida de um trecho gerado: a fachada usa para decidir se a voz está lenta demais neste computador. */
export interface ChunkStats {
  /** Tempo de geração no Worker, em ms (o `genMs` da resposta `audio`). */
  genMs: number;
  /** Duração do áudio do trecho, em segundos. */
  duration: number;
}

/** Os eventos da tela, mais o que só a fachada escuta (métricas e erros do motor). */
export interface NeuralNarratorEvents extends NarratorEvents {
  onChunkStats?(stats: ChunkStats): void;
  onEngineError?(stage: 'load' | 'synth', message: string): void;
}

/**
 * Retomada e salto em cache começam tanto antes do início da palavra. Pouco: os inícios já vêm adiantados
 * para o ataque da consoante (KITTEN_ONSET_SHIFT_S); mais que isto tocaria o fim da palavra anterior.
 */
export const RESUME_LEAD_S = 0.01;
/** Fade de entrada quando o som começa no meio do PCM (retomada, salto em cache): sem estalo. */
export const RESUME_FADE_S = 0.005;
/** Fade da pausa, do salto e da troca de velocidade. */
export const PAUSE_FADE_S = 0.015;
/** O primeiro trecho de uma leitura começa tanto depois do currentTime (o render precisa de folga). */
export const START_LEAD_S = 0.03;
/** Geração adiantada: manter pelo menos tanto de áudio à frente do que se ouve. */
export const PREFETCH_S = 12;
/** Pedidos no Worker ao mesmo tempo (ele roda um por vez; o segundo só evita o Worker parado entre um e outro). */
export const MAX_IN_FLIGHT = 2;
/** Laço grosso (aba escondida, ou quadros parados). */
export const COARSE_TICK_MS = 250;
/** Estimativa inicial da duração de uma palavra a 1× (depois, a média medida). */
export const EST_WORD_S = 0.36;
/** Peso da medida nova na média móvel da duração por palavra. */
export const WORD_S_ALPHA = 0.3;
/** O silêncio que o motor deixa nas bordas de cada trecho (Kitten: 120 ms antes, 80 ms depois). */
export const CHUNK_PAD_S = 0.2;
/** Folga entre a geração estimada de um trecho e o fim do áudio à frente. */
export const FIT_MARGIN_S = 0.25;
/** O primeiro som de uma leitura nunca atrasa mais que isto à espera dos trechos seguintes. */
export const MAX_START_DELAY_S = 2;
const TRACE_MAX = 50_000;
/** Pedidos descartados por um salto cujo resultado ainda pode chegar (para o cache). */
const DROPPED_MAX = 4;

interface Segment {
  when: number;
  offset: number;
  /** Instante (contexto) em que o áudio do trecho acaba. */
  end: number;
  source: AudioBufferSourceNode;
  gain: GainNode;
}

/** Um trecho do plano de uma leitura. */
interface Item extends WordRange {
  /** A primeira palavra que toca (maior que `first` quando a leitura começa no meio do trecho). */
  from: number;
  entry: CachedChunk | null;
  reqId: number | null;
  failed: boolean;
  /** Falhou e foi pulado no agendamento. */
  skipped: boolean;
  seg: Segment | null;
}

interface Mark {
  /** Instante ouvido (relógio do contexto) do começo da palavra. */
  t: number;
  word: number;
}

/** Uma leitura contínua: começa no play, num salto ou na troca de velocidade; acaba na pausa ou no próximo. */
interface Session {
  rate: number;
  items: Item[];
  marks: Mark[];
  /** Próxima marca a emitir. */
  next: number;
  /** Fim do áudio já agendado (null: nada agendado ainda). */
  cursor: number | null;
  /** Última palavra do último trecho agendado ou pulado. */
  lastLast: number | null;
}

interface Req extends WordRange {
  id: number;
  rate: number;
  /** now() do envio. */
  sentAt: number;
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return typeof err === 'string' && err ? err : 'erro desconhecido';
}

function defaultPort(): TtsPort {
  const worker = new Worker(chrome.runtime.getURL('voice-worker.js'));
  let handler: ((msg: TtsResponse) => void) | null = null;
  worker.onmessage = (e: MessageEvent<TtsResponse>) => handler?.(e.data);
  worker.onerror = (e: ErrorEvent) => {
    e.preventDefault();
    handler?.({ type: 'error', id: null, stage: 'load', message: e.message || 'o Worker da voz falhou' });
  };
  return {
    post: (msg) => worker.postMessage(msg),
    onMessage: (h) => { handler = h; },
    terminate: () => worker.terminate(),
  };
}

function defaultTrace(): ((entry: TraceEntry) => void) | null {
  try {
    if (!globalThis.localStorage?.getItem('ut-debug')) return null;
  } catch {
    return null;
  }
  const g = globalThis as { __utTrace?: TraceEntry[] };
  g.__utTrace ??= [];
  return (entry) => {
    const t = g.__utTrace!;
    if (t.length < TRACE_MAX) t.push(entry);
  };
}

export class NeuralNarrator implements NarratorCore {
  private model: ReadingModel;
  private events: NeuralNarratorEvents;
  private voice: NeuralVoiceId;
  private out: AudioOutApi;
  private makePort: () => TtsPort;
  private now: () => number;
  private frame: (cb: () => void) => number;
  private cancelFrame: (handle: number) => void;
  private setTimer: (fn: () => void, ms: number) => unknown;
  private clearTimer: (handle: unknown) => void;
  private hidden: () => boolean;
  private baseUrl: string | undefined;
  private threads: number;
  private trace: ((entry: TraceEntry) => void) | null;

  private planner: ChunkPlanner;
  private cache = new ChunkCache();
  private level = new VoiceLevel();
  private ctx: AudioContext | null = null;
  private chain: VoiceChain | null = null;
  private port: TtsPort | null = null;
  private nextId = 1;
  private requests = new Map<number, Req>();
  /** Descartados por um salto: o resultado, se chegar, vai só para o cache. */
  private dropped = new Map<number, Req>();
  private session: Session | null = null;

  private word = 0;
  private isPlaying = false;
  private waiting = false;
  private ended = false;
  private destroyed = false;
  private rate = 1;
  private volume = 1;
  private frameHandle: number | null = null;
  private coarseTimer: unknown = null;
  private jumpTimer: unknown = null;
  private lastPump = -Infinity;
  /** Geração medida (custo fixo + RTF × duração) e duração por palavra a 1× (sem as bordas). */
  private gen = new GenModel();
  private wordS = EST_WORD_S;
  /** now() da última resposta de síntese: o Worker começou o pedido seguinte ali (ou no envio, se depois). */
  private lastReplyAt = -Infinity;

  constructor(model: ReadingModel, events: NeuralNarratorEvents, deps: NeuralNarratorDeps) {
    // Barato e mudo: nada de Worker, modelo, contexto ou evento aqui (contrato acima).
    this.model = model;
    this.events = events;
    this.voice = deps.voice;
    this.out = deps.out;
    this.makePort = deps.createPort ?? defaultPort;
    this.now = deps.now ?? (() => performance.now());
    this.frame = deps.frame ?? ((cb) => requestAnimationFrame(() => cb()));
    this.cancelFrame = deps.cancelFrame ?? ((h) => cancelAnimationFrame(h));
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.hidden = deps.hidden ?? (() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
    this.baseUrl = deps.base;
    this.threads = deps.threads ?? 0;
    this.trace = deps.trace === undefined ? defaultTrace() : deps.trace;
    this.planner = new ChunkPlanner(model);
  }

  get current(): number {
    return this.word;
  }

  get playing(): boolean {
    return this.isPlaying;
  }

  // ------------------------------------------------------------ comandos

  /** Carrega o modelo e gera a cabeça na palavra atual, sem tocar. */
  preload(): void {
    if (this.destroyed || this.isPlaying || this.port || !this.model.words.length) return;
    this.guard(() => {
      this.ensureEngine();
      if (this.destroyed || !this.port) return;
      this.begin(this.word, 0);
    });
  }

  play(): void {
    if (this.destroyed || this.isPlaying || !this.model.words.length) return;
    this.guard(() => {
      if (this.ended) {
        this.ended = false;
        this.word = 0;
        this.events.onWord(0);
        if (this.destroyed) return;
      }
      this.startPlaying(() => this.begin(this.word, 0));
    });
  }

  pause(): void {
    if (this.destroyed || !this.isPlaying) return;
    this.guard(() => {
      const s = this.session;
      if (s && this.ctx) this.emitDue(s, this.heard(), false); // a palavra fica a que se ouviu
      if (this.destroyed) return;
      this.stopAudio(PAUSE_FADE_S);
      this.clearJump();
      this.session = null;
      this.stopLoop();
      this.isPlaying = false;
      this.traceState('pause');
      this.setWaiting(false);
      if (this.destroyed) return;
      this.events.onPlayState(false);
    });
  }

  toggle(): void {
    if (this.isPlaying) this.pause();
    else this.play();
  }

  jumpTo(index: number, play?: boolean): void {
    if (this.destroyed || !this.model.words.length) return;
    this.guard(() => {
      this.ended = false;
      const i = this.clamp(index);
      this.word = i;
      this.events.onWord(i);
      if (this.destroyed) return;
      if (play && !this.isPlaying) {
        this.startPlaying(() => this.restartAt(i));
        return;
      }
      // Tocando: recomeça dali. Parado com o motor quente: descarta o que gerava e prepara a cabeça nova.
      if (this.isPlaying || this.port) this.restartAt(i);
    });
  }

  backWord(): void {
    this.go(this.word - 1);
  }

  forwardWord(): void {
    this.go(this.word + 1);
  }

  backSentence(): void {
    const w = this.model.words[this.word];
    if (!w) return;
    const sentence = this.model.sentences[w.sentence];
    if (this.word - sentence.firstWord > 1) {
      this.go(sentence.firstWord);
      return;
    }
    const prev = this.model.sentences[w.sentence - 1];
    this.go(prev ? prev.firstWord : sentence.firstWord);
  }

  forwardSentence(): void {
    const w = this.model.words[this.word];
    if (!w) return;
    const next = this.model.sentences[w.sentence + 1];
    if (next) this.go(next.firstWord);
  }

  /** A velocidade vai no `speed` do modelo (o tom não muda); trocar age como um salto para a palavra atual. */
  setRate(rate: number): void {
    if (this.destroyed || !(rate > 0) || !Number.isFinite(rate) || rate === this.rate) return;
    this.guard(() => {
      this.rate = rate;
      const s = this.session;
      if (this.isPlaying && s && this.ctx) this.emitDue(s, this.heard(), false);
      if (this.destroyed) return;
      if (this.isPlaying || this.port) this.restartAt(this.word);
    });
  }

  /** Volume da pessoa, de 0 a 1. */
  setVolume(volume: number): void {
    if (this.destroyed || !Number.isFinite(volume)) return;
    this.volume = clampVolume(volume);
    try {
      this.chain?.setVolume(this.volume);
    } catch {
      // contexto fechado: vale na próxima cadeia
    }
  }

  /** Para tudo na hora, sem evento: o som agendado, os laços, o Worker. Pode ser chamado de dentro de um evento. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    try { this.stopAudio(0); } catch { /* contexto fechado */ }
    this.session = null;
    this.clearJump();
    this.stopLoop();
    const port = this.port;
    this.port = null;
    this.requests.clear();
    this.dropped.clear();
    try { port?.terminate(); } catch { /* já encerrado */ }
    try { this.chain?.disconnect(); } catch { /* idem */ }
    this.chain = null;
    this.cache.clear();
  }

  // ------------------------------------------------------------ motor

  /** Os comandos nunca lançam: o que falhar vira erro de carga. */
  private guard(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.failLoad(messageOf(err));
    }
  }

  private clamp(index: number): number {
    if (!Number.isFinite(index)) return this.word;
    return Math.max(0, Math.min(Math.trunc(index), this.model.words.length - 1));
  }

  private go(index: number): void {
    if (this.destroyed || !this.model.words.length) return;
    const target = this.clamp(index);
    if (target !== this.word) this.jumpTo(target);
  }

  /** onPlayState(true) antes de tudo o que pode falhar; depois o contexto, o Worker e o laço. */
  private startPlaying(then: () => void): void {
    this.isPlaying = true;
    this.traceState('play');
    this.events.onPlayState(true);
    if (this.destroyed || !this.isPlaying) return;
    this.ctx = this.out.ensure();
    this.ensureEngine();
    if (this.destroyed || !this.isPlaying) return;
    this.startLoop();
    then();
  }

  private ensureEngine(): void {
    if (this.port) return;
    this.events.onVoiceStatus?.({ state: 'loading', voice: this.voice });
    if (this.destroyed) return;
    const base = this.baseUrl ?? chrome.runtime.getURL('');
    const port = this.makePort();
    this.port = port;
    port.onMessage((msg) => this.onMessage(port, msg));
    port.post({ type: 'load', voice: this.voice, base, threads: this.threads });
  }

  private failLoad(message: string): void {
    if (this.destroyed) return;
    const port = this.port;
    this.port = null;
    this.requests.clear();
    this.dropped.clear();
    try { port?.terminate(); } catch { /* já encerrado */ }
    this.events.onEngineError?.('load', message);
    if (this.destroyed) return;
    try { this.stopAudio(0); } catch { /* idem */ }
    this.clearJump();
    this.session = null;
    this.stopLoop();
    if (!this.isPlaying) return;
    this.isPlaying = false;
    this.setWaiting(false);
    if (this.destroyed) return;
    this.events.onPlayState(false);
  }

  /** Salto (ou troca de velocidade): descarta o que o Worker gerava e recomeça da palavra `i` depois do atraso. */
  private restartAt(i: number): void {
    if (this.port && this.requests.size) this.port.post({ type: 'drop', below: this.nextId });
    // o que o Worker já está rodando ainda chega (o run não para): vai para o cache, sem agendar
    for (const r of this.requests.values()) this.dropped.set(r.id, r);
    while (this.dropped.size > DROPPED_MAX) this.dropped.delete(this.dropped.keys().next().value!);
    this.requests.clear();
    this.begin(i, JUMP_DELAY_MS);
  }

  /** Nova leitura a partir de `w`: para o som da anterior; com atraso, espera antes de pedir e agendar. */
  private begin(w: number, delayMs: number): void {
    this.stopAudio(PAUSE_FADE_S);
    this.clearJump();
    const s: Session = { rate: this.rate, items: [], marks: [], next: 0, cursor: null, lastLast: null };
    this.session = s;
    if (delayMs > 0) {
      // O onWaiting do comando sai agora; o áudio em cache toca no fim do atraso, sem espera.
      if (this.isPlaying && !this.cache.containing(this.voice, s.rate, w)) this.setWaiting(true);
      if (this.destroyed || this.session !== s) return;
      this.jumpTimer = this.setTimer(() => {
        this.jumpTimer = null;
        if (this.destroyed || this.session !== s) return;
        this.guard(() => {
          this.planHead(s, w);
          this.pump();
        });
      }, delayMs);
      return;
    }
    this.planHead(s, w);
    if (this.isPlaying && !s.items[0].entry) this.setWaiting(true);
    if (this.destroyed || this.session !== s) return;
    this.pump();
  }

  private planHead(s: Session, w: number): void {
    const cached = this.cache.containing(this.voice, s.rate, w);
    if (cached) {
      s.items.push(this.item(cached, w, cached, null));
      return;
    }
    for (const r of this.requests.values()) {
      if (r.rate === s.rate && w >= r.first && w <= r.last) {
        s.items.push(this.item(r, w, null, r.id));
        return;
      }
    }
    s.items.push(this.item(this.planner.head(w), w, null, null));
  }

  private item(range: WordRange, from: number, entry: CachedChunk | null, reqId: number | null): Item {
    return { first: range.first, last: range.last, from, entry, reqId, failed: false, skipped: false, seg: null };
  }

  /** Estende o plano até PREFETCH_S à frente (tocando; parado, fica só a cabeça), pede e agenda o que der. */
  private pump(): void {
    const s = this.session;
    if (!s || this.destroyed || this.jumpTimer !== null || !s.items.length) return;
    this.lastPump = this.now();
    this.extend(s);
    this.requestItems(s);
    this.scheduleReady(s);
  }

  private extend(s: Session): void {
    if (!this.isPlaying) return;
    // o fim do plano ainda não pedido se refaz com o RTF de agora
    while (s.items.length > 1) {
      const t = s.items[s.items.length - 1];
      if (t.entry || t.reqId !== null || t.seg || t.failed || t.skipped) break;
      s.items.pop();
    }
    const n = this.model.words.length;
    for (;;) {
      const last = s.items[s.items.length - 1];
      const start = last.last + 1;
      if (start >= n || this.aheadSeconds(s) >= PREFETCH_S) return;
      const prevWords = last.last - last.from + 1;
      const cached = this.cache.startingAt(this.voice, s.rate, start);
      if (cached) {
        s.items.push(this.item(cached, start, cached, null));
        continue;
      }
      let req: Req | null = null;
      for (const r of this.requests.values()) if (r.rate === s.rate && r.first === start) req = r;
      if (req) s.items.push(this.item(req, start, null, req.id));
      else s.items.push(this.item(this.planner.next(start, prevWords, this.wordsThatFit(s, start)), start, null, null));
    }
  }

  /** Segundos de áudio à frente do que se ouve: o agendado que falta, mais o planejado (estimado sem áudio). */
  private aheadSeconds(s: Session): number {
    const heard = this.ctx ? this.heard() : 0;
    // o agendado conta uma vez só, até o fim do último trecho (somar trecho a trecho contava o mesmo tempo várias vezes)
    let total = s.cursor !== null ? Math.max(0, s.cursor + VOICE_CHAIN_LATENCY_S - heard) : 0;
    for (const it of s.items) {
      if (it.skipped || it.seg || it.failed) continue; // o que falhou não tem som: não adia o plano seguinte
      if (it.entry) total += it.entry.duration - this.offsetOf(it, it.entry);
      else total += this.durEst(it.last - it.from + 1, s.rate);
    }
    return total;
  }

  /** Duração estimada de um trecho de `words` palavras. */
  private durEst(words: number, rate: number): number {
    return CHUNK_PAD_S + (words * this.wordS) / rate;
  }

  /** Geração estimada de um trecho de `words` palavras, em s. */
  private genEst(words: number, rate: number): number {
    return this.gen.estimate(this.durEst(words, rate));
  }

  /**
   * Simula o plano a partir de agora: quando o Worker termina o que falta gerar (`gen`, s) e quando acaba o
   * áudio do último trecho (`audio`, s), com cada trecho tocando assim que o anterior acaba e ele está pronto.
   * `from` (índice em s.items) e `audioAt` deixam simular só os seguintes a um trecho que começa em `audioAt`.
   */
  private simulate(s: Session, from = 0, audioAt: number | null = null, onlyRequested = false): { gen: number; audio: number | null; lastLast: number | null; worst: number } {
    const nowS = this.now() / 1000;
    const cursor = from === 0 && s.cursor !== null && this.ctx ? Math.max(0, s.cursor - this.ctx.currentTime) : null;
    let audio = audioAt ?? cursor;
    let gen = 0;
    let lastLast = from === 0 ? s.lastLast : s.items[from - 1]?.last ?? s.lastLast;
    let first = true;
    /** O pior atraso de um trecho pronto depois da hora de tocar (positivo = buraco). */
    let worst = Number.NEGATIVE_INFINITY;
    for (let i = from; i < s.items.length; i++) {
      const it = s.items[i];
      if (it.seg || it.skipped || it.failed) continue;
      if (onlyRequested && !it.entry && it.reqId === null) break;
      let ready = 0;
      let dur: number;
      if (it.entry) {
        dur = it.entry.duration - this.offsetOf(it, it.entry);
      } else {
        let g = this.genEst(it.last - it.first + 1, s.rate);
        const r = it.reqId !== null ? this.requests.get(it.reqId) : undefined;
        if (first && r) g = Math.max(0, g - (nowS - Math.max(r.sentAt, this.lastReplyAt) / 1000));
        first = false;
        gen += g;
        ready = gen;
        dur = this.durEst(it.last - it.from + 1, s.rate);
      }
      const gap = lastLast === null ? 0 : this.planner.gapBefore(lastLast, it.first);
      const due = audio === null ? ready : audio + gap;
      worst = Math.max(worst, ready - due);
      audio = Math.max(due, ready) + dur;
      lastLast = it.last;
    }
    return { gen, audio, lastLast, worst };
  }

  /** Quantas palavras o trecho que começa em `start` pode ter para a geração acabar antes do áudio à frente. */
  private wordsThatFit(s: Session, start: number): number {
    const sim = this.simulate(s);
    const gap = sim.lastLast === null ? 0 : this.planner.gapBefore(sim.lastLast, start);
    const budget = (sim.audio ?? sim.gen) + gap - sim.gen - FIT_MARGIN_S;
    return ((this.gen.durationFor(budget) - CHUNK_PAD_S) * s.rate) / this.wordS;
  }

  /** Quanto o primeiro som da leitura (o trecho `index`) atrasa para os trechos já pedidos chegarem a tempo. */
  private startDelay(s: Session, index: number, duration: number): number {
    const sim = this.simulate(s, index + 1, duration, true);
    if (!Number.isFinite(sim.worst)) return 0;
    return Math.min(MAX_START_DELAY_S, Math.max(0, sim.worst + FIT_MARGIN_S));
  }

  private requestItems(s: Session): void {
    const port = this.port;
    if (!port) return;
    for (const it of s.items) {
      if (it.entry || it.reqId !== null || it.failed || it.seg || it.skipped) continue;
      if (this.requests.size >= MAX_IN_FLIGHT) return;
      const id = this.nextId++;
      const { text, words } = this.planner.request(it);
      this.requests.set(id, { id, first: it.first, last: it.last, rate: s.rate, sentAt: this.now() });
      it.reqId = id;
      this.trace?.({ type: 'request', id, first: it.first, last: it.last, rate: s.rate, at: this.now() });
      port.post({ type: 'synth', id, text, words, rate: s.rate });
    }
  }

  private offsetOf(it: Item, e: CachedChunk): number {
    if (it.from <= it.first) return 0;
    return Math.max(0, (e.starts[it.from - it.first] ?? 0) - RESUME_LEAD_S);
  }

  /** Agenda, em ordem, os trechos que já têm áudio: cada um logo depois do anterior (mais o silêncio entre frases). */
  private scheduleReady(s: Session): void {
    const ctx = this.ctx;
    if (!this.isPlaying || !ctx || this.jumpTimer !== null || this.session !== s) return;
    let scheduled = false;
    for (let index = 0; index < s.items.length; index++) {
      const it = s.items[index];
      if (it.seg || it.skipped) continue;
      if (it.failed || (it.entry && it.entry.pcm.length === 0)) {
        it.skipped = true;
        s.lastLast = it.last;
        continue;
      }
      const e = it.entry;
      if (!e) break;
      const chain = this.ensureChain(ctx);
      const gap = s.lastLast === null ? 0 : this.planner.gapBefore(s.lastLast, it.first);
      const earliest = ctx.currentTime + START_LEAD_S;
      const offset = this.offsetOf(it, e);
      const when = s.cursor === null
        ? earliest + this.startDelay(s, index, e.duration - offset)
        : Math.max(s.cursor + gap, earliest);
      const buffer = ctx.createBuffer(1, e.pcm.length, e.sampleRate);
      buffer.getChannelData(0).set(e.pcm);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      const level = this.level.gain;
      gain.gain.value = level;
      if (offset > 0) {
        // começa no meio do PCM: fade curto de entrada
        gain.gain.setValueAtTime(0, when);
        gain.gain.linearRampToValueAtTime(level, when + RESUME_FADE_S);
      }
      source.connect(gain);
      gain.connect(chain.input);
      source.onended = () => {
        source.disconnect();
        gain.disconnect();
      };
      source.start(when, offset);
      const end = when + Math.max(0, e.duration - offset);
      it.seg = { when, offset, end, source, gain };
      s.cursor = end;
      s.lastLast = it.last;
      // a palavra sai do alto-falante depois do limitador da voz (o pre-delay fixo dele)
      const heardAt = when - offset + VOICE_CHAIN_LATENCY_S;
      for (let k = it.from; k <= it.last; k++) s.marks.push({ t: heardAt + (e.starts[k - it.first] ?? 0), word: k });
      scheduled = true;
      this.trace?.({
        type: 'schedule', first: it.first, last: it.last, from: it.from, when, offset, end,
        currentTime: ctx.currentTime, heard: this.heard(), gain: gain.gain.value, at: this.now(),
      });
    }
    if (scheduled) this.setWaiting(false);
  }

  private ensureChain(ctx: AudioContext): VoiceChain {
    if (!this.chain) {
      const voiceIn = this.out.voiceIn;
      if (!voiceIn) throw new Error('saída de áudio sem a entrada da voz');
      this.chain = new VoiceChain(ctx, voiceIn, this.volume);
    }
    return this.chain;
  }

  /** Para o som da leitura atual: o que soa sai com fade; o que ainda vai tocar nem começa. */
  private stopAudio(fade: number): void {
    const s = this.session;
    const ctx = this.ctx;
    if (!s || !ctx) return;
    const t = ctx.currentTime;
    for (const it of s.items) {
      const seg = it.seg;
      if (!seg) continue;
      it.seg = null;
      try {
        if (fade > 0 && seg.when < t + fade && seg.end > t) {
          const g = seg.gain.gain;
          g.cancelScheduledValues(t);
          g.setValueAtTime(g.value, t);
          g.linearRampToValueAtTime(0, t + fade);
          seg.source.stop(t + fade);
        } else {
          seg.source.onended = null;
          seg.source.stop();
          seg.source.disconnect();
          seg.gain.disconnect();
        }
      } catch {
        // fonte já parada
      }
    }
  }

  private clearJump(): void {
    if (this.jumpTimer !== null) this.clearTimer(this.jumpTimer);
    this.jumpTimer = null;
  }

  // ------------------------------------------------------------ Worker

  private onMessage(port: TtsPort, msg: TtsResponse): void {
    if (this.destroyed || port !== this.port || typeof msg !== 'object' || msg === null) return;
    try {
      if (msg.type === 'loaded') {
        this.events.onVoiceStatus?.({ state: 'ready', voice: this.voice });
        if (!this.destroyed) this.pump();
      } else if (msg.type === 'audio') {
        this.onAudio(msg);
      } else if (msg.type === 'error') {
        if (msg.stage === 'load') this.failLoad(msg.message);
        else this.onSynthError(msg.id, msg.message);
      }
    } catch (err) {
      this.failLoad(messageOf(err));
    }
  }

  private onAudio(msg: Extract<TtsResponse, { type: 'audio' }>): void {
    const dropped = this.dropped.get(msg.id);
    const req = this.requests.get(msg.id) ?? dropped;
    if (!req) return;
    const n = req.last - req.first + 1;
    const ok = msg.pcm instanceof Float32Array && msg.sampleRate > 0 && Array.isArray(msg.starts) && msg.starts.length === n
      && Array.isArray(msg.ends) && msg.ends.length === n && Number.isFinite(msg.duration);
    if (!ok) {
      if (dropped) this.dropped.delete(msg.id);
      else this.onSynthError(msg.id, 'resposta de áudio inválida');
      return;
    }
    this.lastReplyAt = this.now();
    this.learn(msg.genMs, msg.duration, n, req.rate);
    const entry: CachedChunk = {
      voice: this.voice, rate: req.rate, first: req.first, last: req.last, pcm: msg.pcm, sampleRate: msg.sampleRate,
      starts: msg.starts, ends: msg.ends, duration: msg.duration, rms: msg.rms, peak: msg.peak,
    };
    this.cache.put(entry);
    if (dropped) {
      // gerado para uma leitura que um salto descartou: fica no cache (um salto de volta toca dele), sem agendar
      this.dropped.delete(msg.id);
      this.trace?.({ type: 'chunk', id: msg.id, first: req.first, last: req.last, genMs: msg.genMs, duration: msg.duration, timing: `${msg.timing} (descartado)`, at: this.now() });
      return;
    }
    this.requests.delete(msg.id);
    this.level.update(msg.rms);
    this.trace?.({ type: 'chunk', id: msg.id, first: req.first, last: req.last, genMs: msg.genMs, duration: msg.duration, timing: msg.timing, at: this.now() });
    this.events.onChunkStats?.({ genMs: msg.genMs, duration: msg.duration });
    if (this.destroyed) return;
    const s = this.session;
    if (s) {
      for (const it of s.items) {
        if (it.reqId !== msg.id) continue;
        it.entry = entry;
        it.reqId = null;
      }
    }
    this.pump();
  }

  /** Mede a geração (GenModel) e a duração por palavra a 1× (sem as bordas); medida estranha não entra. */
  private learn(genMs: number, duration: number, words: number, rate: number): void {
    if (!(duration > 0) || !Number.isFinite(duration)) return;
    this.gen.update(duration, genMs / 1000);
    const w = ((duration - CHUNK_PAD_S) * rate) / words;
    if (Number.isFinite(w) && w > 0.05 && w < 2) this.wordS += WORD_S_ALPHA * (w - this.wordS);
  }

  /** O trecho falhou: avisa a fachada e segue para o próximo (as palavras dele ficam sem som). */
  private onSynthError(id: number | null, message: string): void {
    if (id !== null && this.dropped.delete(id)) {
      this.lastReplyAt = this.now();
      return;
    }
    if (id === null || !this.requests.has(id)) return;
    this.requests.delete(id);
    this.lastReplyAt = this.now();
    const s = this.session;
    if (s) for (const it of s.items) if (it.reqId === id) { it.reqId = null; it.failed = true; }
    this.events.onEngineError?.('synth', message);
    if (this.destroyed) return;
    this.pump();
  }

  // ------------------------------------------------------------ relógio

  /** O instante (relógio do contexto) que está saindo no alto-falante agora. */
  private heard(): number {
    const ctx = this.ctx;
    if (!ctx) return 0;
    const ts = typeof ctx.getOutputTimestamp === 'function' ? ctx.getOutputTimestamp() : null;
    if (ts && typeof ts.contextTime === 'number' && typeof ts.performanceTime === 'number' && ts.performanceTime > 0) {
      const running = ctx.state === 'running';
      const t = ts.contextTime + (running ? Math.max(0, this.now() - ts.performanceTime) / 1000 : 0);
      return Math.min(t, ctx.currentTime);
    }
    return ctx.currentTime - (Number.isFinite(ctx.outputLatency) ? ctx.outputLatency : 0);
  }

  private startLoop(): void {
    if (this.frameHandle === null) this.frameHandle = this.frame(this.onFrame);
    if (this.coarseTimer === null) this.coarseTimer = this.setTimer(this.onCoarse, COARSE_TICK_MS);
  }

  private stopLoop(): void {
    if (this.frameHandle !== null) this.cancelFrame(this.frameHandle);
    this.frameHandle = null;
    if (this.coarseTimer !== null) this.clearTimer(this.coarseTimer);
    this.coarseTimer = null;
  }

  private onFrame = (): void => {
    this.frameHandle = null;
    if (this.destroyed || !this.isPlaying) return;
    this.guard(() => this.tick(false));
    if (!this.destroyed && this.isPlaying && this.frameHandle === null) this.frameHandle = this.frame(this.onFrame);
  };

  private onCoarse = (): void => {
    this.coarseTimer = null;
    if (this.destroyed || !this.isPlaying) return;
    this.guard(() => this.tick(true));
    if (!this.destroyed && this.isPlaying && this.coarseTimer === null) this.coarseTimer = this.setTimer(this.onCoarse, COARSE_TICK_MS);
  };

  private tick(coarse: boolean): void {
    const s = this.session;
    if (!s || !this.ctx) return;
    const heard = this.heard();
    // Escondida, a aba só guarda a posição (a última palavra ouvida); visível, emite palavra a palavra.
    this.emitDue(s, heard, coarse && this.hidden());
    if (this.destroyed || this.session !== s || !this.isPlaying) return;
    if (this.jumpTimer !== null || !s.items.length) return;
    if (this.reachedEnd(s, heard)) {
      this.finish();
      return;
    }
    if (!this.waiting && s.cursor !== null) {
      const next = s.items.find((it) => !it.seg && !it.skipped);
      if (next && !next.entry && !next.failed) {
        const gap = s.lastLast === null ? 0 : this.planner.gapBefore(s.lastLast, next.first);
        if (heard >= s.cursor + gap + VOICE_CHAIN_LATENCY_S) this.setWaiting(true); // falta de áudio: o trecho seguinte não chegou
        if (this.destroyed || this.session !== s) return;
      }
    }
    this.prune(s, heard);
    if (this.now() - this.lastPump >= COARSE_TICK_MS) this.pump();
  }

  private emitDue(s: Session, heard: number, onlyLast: boolean): void {
    const due: Mark[] = [];
    while (s.next < s.marks.length && s.marks[s.next].t <= heard) due.push(s.marks[s.next++]);
    if (!due.length) return;
    for (const m of onlyLast ? due.slice(-1) : due) {
      if (m.word === this.word) continue;
      this.word = m.word;
      this.trace?.({ type: 'word', word: m.word, scheduled: m.t, heard, at: this.now() });
      this.events.onWord(m.word);
      if (this.destroyed || this.session !== s) return;
    }
  }

  private reachedEnd(s: Session, heard: number): boolean {
    const last = s.items[s.items.length - 1];
    if (last.last < this.model.words.length - 1) return false;
    if (s.items.some((it) => !it.seg && !it.skipped)) return false;
    return s.cursor === null || heard >= s.cursor + VOICE_CHAIN_LATENCY_S;
  }

  /** O áudio todo já saiu (as fontes acabaram sozinhas e se desligam no onended). */
  private finish(): void {
    this.session = null;
    this.stopLoop();
    this.isPlaying = false;
    this.ended = true;
    this.traceState('end');
    this.setWaiting(false);
    if (this.destroyed) return;
    this.events.onPlayState(false);
    if (this.destroyed) return;
    this.events.onEnd();
  }

  /** Solta o que já tocou (o plano e as marcas de uma leitura longa não crescem sem fim). */
  private prune(s: Session, heard: number): void {
    let drop = 0;
    while (drop < s.items.length - 1) {
      const it = s.items[drop];
      if (it.skipped || (it.seg && it.seg.end < heard - 1)) drop++;
      else break;
    }
    if (drop) s.items.splice(0, drop);
    if (s.next > 512) {
      s.marks.splice(0, s.next);
      s.next = 0;
    }
  }

  private setWaiting(on: boolean): void {
    if (on === this.waiting || (on && !this.isPlaying)) return;
    this.waiting = on;
    this.trace?.({ type: 'wait', on, at: this.now(), heard: this.ctx ? this.heard() : null });
    this.events.onWaiting?.(on);
  }

  private traceState(what: string): void {
    this.trace?.({ type: 'state', what, word: this.word, at: this.now() });
  }
}
