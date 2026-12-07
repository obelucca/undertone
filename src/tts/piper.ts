// Piper, voz kristin (en_US, medium), 22 050 Hz, com a saída de alinhamento /Ceil_output_0 acrescentada no
// build (src/build/models.ts). Stub do P0: a implementação é o N3.
import type { EngineContext, TtsAudio, TtsEngine } from './engine.ts';
import type { TtsWordSpan } from '../core/types.ts';

export const PIPER_SAMPLE_RATE = 22_050;
/** Amostras por quadro do Ceil: amostras do fonema = w_ceil × PIPER_HOP. */
export const PIPER_HOP = 256;
/** Nome da saída de alinhamento no modelo patcheado. */
export const PIPER_ALIGNMENT_OUTPUT = '/Ceil_output_0';

export class PiperEngine implements TtsEngine {
  readonly voice = 'piper-kristin' as const;
  private ctx: EngineContext;

  constructor(ctx: EngineContext) {
    this.ctx = ctx;
  }

  async load(): Promise<void> {
    void this.ctx;
    throw new Error('Piper: não implementado (N3).');
  }

  async synth(text: string, words: TtsWordSpan[], rate: number): Promise<TtsAudio> {
    void text; void words; void rate;
    throw new Error('Piper: não implementado (N3).');
  }

  async release(): Promise<void> {}
}
