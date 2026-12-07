// Narrador da voz neural: fala o modelo de leitura com o Worker da voz (dist/voice-worker.js) e marca a
// palavra pelo relógio do AudioContext (o instante em que ela é ouvida). Stub do P0 com a assinatura;
// a implementação é o N1.
import type { AudioOutApi, NarratorCore, NarratorEvents, NeuralVoiceId, ReadingModel, TtsRequest, TtsResponse } from './types.ts';

/** O lado da página da conversa com o Worker (injetável: no node não há Worker). */
export interface TtsPort {
  post(msg: TtsRequest): void;
  onMessage(handler: (msg: TtsResponse) => void): void;
  terminate(): void;
}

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
}

const NOT_YET = 'NeuralNarrator: não implementado (N1).';

export class NeuralNarrator implements NarratorCore {
  readonly current: number = 0;
  readonly playing: boolean = false;

  constructor(model: ReadingModel, events: NarratorEvents, deps: NeuralNarratorDeps) {
    void model; void events; void deps;
    throw new Error(NOT_YET);
  }

  play(): void { throw new Error(NOT_YET); }
  pause(): void { throw new Error(NOT_YET); }
  toggle(): void { throw new Error(NOT_YET); }
  jumpTo(index: number, play?: boolean): void { void index; void play; throw new Error(NOT_YET); }
  backWord(): void { throw new Error(NOT_YET); }
  forwardWord(): void { throw new Error(NOT_YET); }
  backSentence(): void { throw new Error(NOT_YET); }
  forwardSentence(): void { throw new Error(NOT_YET); }
  setRate(rate: number): void { void rate; throw new Error(NOT_YET); }
  /** 0–1; multiplica o ganho de normalização da voz (F9 deixou no contrato, o N1 implementa). */
  setVolume(volume: number): void { void volume; throw new Error(NOT_YET); }
  destroy(): void { throw new Error(NOT_YET); }
}
