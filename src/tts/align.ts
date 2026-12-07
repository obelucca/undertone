// Tempos por palavra a partir das durações por token que o modelo devolve (Kitten: `duration` × 600;
// Piper: /Ceil_output_0 × 256). Stub do P0 com as assinaturas; a implementação e os testes são o N1.

export interface WordTimes {
  /** s, um por palavra, já descontado o corte do silêncio inicial. */
  starts: number[];
  ends: number[];
}

/**
 * Tempos exatos: `owners[i]` é a palavra dona do token i (−1 = pontuação, pad ou silêncio); `samples[i]` são as
 * amostras do token i (duração × hop). `trimStart` são as amostras cortadas do começo do PCM.
 */
export function exactTimes(
  owners: readonly number[],
  samples: ArrayLike<number>,
  wordCount: number,
  sampleRate: number,
  trimStart: number,
): WordTimes {
  void owners; void samples; void wordCount; void sampleRate; void trimStart;
  throw new Error('align.exactTimes: não implementado (N1).');
}

/**
 * Reserva ('spread'): distribui `duration` segundos pelas palavras na proporção dos fonemas de cada uma.
 */
export function spreadTimes(phonemesPerWord: readonly number[], duration: number): WordTimes {
  void phonemesPerWord; void duration;
  throw new Error('align.spreadTimes: não implementado (N1).');
}
