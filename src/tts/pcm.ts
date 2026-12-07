// Pós-processamento do PCM de um trecho, comum aos motores (Kitten e Piper): fades nas pontas e o nível
// medido (RMS ativo e pico), que a página usa para normalizar a voz (src/core/voice-level.ts). Sem import:
// entra no bundle do Worker.

/** Fade de entrada e de saída do trecho (os cortes caem no silêncio, mas sem fade estala). */
export const EDGE_FADE_S = 0.005;
/** Quadros do RMS ativo. */
export const RMS_FRAME_S = 0.02;
/** Quadro ativo: até tantos dB abaixo do quadro mais alto. */
export const ACTIVE_RANGE_DB = 40;

/** Fade linear de `seconds` no começo e no fim, no próprio array. */
export function fadeEdges(pcm: Float32Array, sampleRate: number, seconds = EDGE_FADE_S): void {
  const n = Math.min(Math.floor(pcm.length / 2), Math.round(seconds * sampleRate));
  if (n <= 0) return;
  for (let i = 0; i < n; i++) {
    const g = i / n;
    pcm[i] *= g;
    pcm[pcm.length - 1 - i] *= g;
  }
}

/**
 * Nível do trecho: RMS só dos quadros de 20 ms que ficam a menos de 40 dB do quadro mais alto (as pausas não
 * puxam a média para baixo) e o pico absoluto, em amplitude linear. Silêncio: { rms: 0, peak: 0 }.
 */
export function activeRms(pcm: Float32Array, sampleRate: number): { rms: number; peak: number } {
  const frame = Math.max(1, Math.round(RMS_FRAME_S * sampleRate));
  const energies: number[] = [];
  const sizes: number[] = [];
  let peak = 0;
  for (let at = 0; at < pcm.length; at += frame) {
    const end = Math.min(pcm.length, at + frame);
    let e = 0;
    for (let i = at; i < end; i++) {
      const x = pcm[i];
      e += x * x;
      const a = x < 0 ? -x : x;
      if (a > peak) peak = a;
    }
    energies.push(e);
    sizes.push(end - at);
  }
  let loudest = 0;
  for (let k = 0; k < energies.length; k++) loudest = Math.max(loudest, energies[k] / sizes[k]);
  if (loudest <= 0) return { rms: 0, peak };
  const floor = loudest * 10 ** (-ACTIVE_RANGE_DB / 10); // em energia (potência), não amplitude
  let sum = 0;
  let count = 0;
  for (let k = 0; k < energies.length; k++) {
    if (energies[k] / sizes[k] < floor) continue;
    sum += energies[k];
    count += sizes[k];
  }
  return { rms: Math.sqrt(sum / count), peak };
}
