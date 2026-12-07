// Narrador da voz neural: fala o modelo de leitura com o Worker da voz (dist/voice-worker.js) e marca a
// palavra pelo relógio do AudioContext (o instante em que ela é ouvida). Stub do P0 com a assinatura;
// a implementação é o N1.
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

const NOT_YET = 'NeuralNarrator: não implementado (N1).';

export class NeuralNarrator implements NarratorCore {
  readonly current: number = 0;
  readonly playing: boolean = false;

  constructor(model: ReadingModel, events: NeuralNarratorEvents, deps: NeuralNarratorDeps) {
    void model; void events; void deps;
    throw new Error(NOT_YET);
  }

  /** Carrega o modelo e gera a cabeça na palavra atual, sem tocar. */
  preload(): void { throw new Error(NOT_YET); }
  play(): void { throw new Error(NOT_YET); }
  pause(): void { throw new Error(NOT_YET); }
  toggle(): void { throw new Error(NOT_YET); }
  jumpTo(index: number, play?: boolean): void { void index; void play; throw new Error(NOT_YET); }
  backWord(): void { throw new Error(NOT_YET); }
  forwardWord(): void { throw new Error(NOT_YET); }
  backSentence(): void { throw new Error(NOT_YET); }
  forwardSentence(): void { throw new Error(NOT_YET); }
  setRate(rate: number): void { void rate; throw new Error(NOT_YET); }
  /** Volume da pessoa, de 0 a 1. */
  setVolume(volume: number): void { void volume; throw new Error(NOT_YET); }
  destroy(): void { throw new Error(NOT_YET); }
}
