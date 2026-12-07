// O que um motor de voz neural faz dentro do Worker. O despachante (dispatcher.ts) só conhece esta interface;
// o Kitten (kitten.ts) e o Piper (piper.ts) a implementam.
import type * as OrtModule from 'onnxruntime-web/wasm';
import type { NeuralVoiceId, TtsWordSpan } from '../core/types.ts';

/** O módulo onnxruntime-web/wasm (injetável: os testes do node não carregam o ORT). */
export type Ort = typeof OrtModule;

/** O áudio de um trecho, como volta na mensagem `audio` (sem id e genMs, que o despachante põe). */
export interface TtsAudio {
  pcm: Float32Array;
  sampleRate: number;
  /** s, já depois do corte do silêncio inicial; um por palavra pedida. */
  starts: number[];
  ends: number[];
  /** s, igual a pcm.length / sampleRate. */
  duration: number;
  /** RMS ativo (quadros de 20 ms acima de −40 dB do mais alto) e pico, em amplitude linear. */
  rms: number;
  peak: number;
  /** 'exact' = tempos das durações do modelo; 'spread' = distribuídos pelos fonemas (reserva). */
  timing: 'exact' | 'spread';
}

export interface TtsEngine {
  readonly voice: NeuralVoiceId;
  /** Cria a sessão do ORT e lê os arquivos da voz do próprio pacote. Rejeita com mensagem legível. */
  load(): Promise<void>;
  /** Gera o trecho `text`; `words` são as palavras dele (offsets em `text`); `rate` é a velocidade (1 = normal). */
  synth(text: string, words: TtsWordSpan[], rate: number): Promise<TtsAudio>;
  /** Solta a sessão do ORT. */
  release(): Promise<void>;
}

/** O que os motores recebem do Worker. */
export interface EngineContext {
  ort: Ort;
  /** Raiz da extensão, já validada pelo despachante (packageRoot): chrome-extension://<id>/. */
  base: string;
  fetch: (url: string) => Promise<Response>;
}

/** URL de um arquivo do pacote, relativa à raiz (nunca por concatenação de texto). */
export function packagedUrl(ctx: EngineContext, path: string): string {
  return new URL(path, ctx.base).href;
}

/** Busca um arquivo do pacote; HTTP com erro vira exceção com o nome do arquivo. */
export async function fetchPackaged(ctx: EngineContext, path: string): Promise<Response> {
  const res = await ctx.fetch(packagedUrl(ctx, path));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res;
}
