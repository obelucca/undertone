// SOUNDS é final (P0) e o P3 não mexe nela. generateSound é STUB: o pacote P3 (som) substitui.
import type { SoundId } from './types.ts';

/** Os sons, na ordem em que aparecem na tela, com o nome mostrado à pessoa. */
export const SOUNDS: readonly { id: SoundId; name: string }[] = [
  { id: 'chuva', name: 'Chuva' },
  { id: 'lareira', name: 'Lareira' },
  { id: 'marrom', name: 'Ruído marrom' },
  { id: 'ondas', name: 'Ondas' },
  { id: 'vento', name: 'Vento' },
  { id: 'rosa', name: 'Ruído rosa' },
];

export const TARGET_RMS = 0.2;

export function generateSound(
  _id: SoundId,
  sampleRate: number,
  seconds = 12,
  _seed?: number,
): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const n = Math.round(seconds * sampleRate);
  return [new Float32Array(n), new Float32Array(n)];
}
