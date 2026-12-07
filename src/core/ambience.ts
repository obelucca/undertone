// STUB do P0 — o pacote P3 (som) substitui por completo. Assinaturas finais.
import type { AmbienceApi, LayerSetting, SoundId } from './types.ts';

/** Teto do ambiente em relação à voz: o fundo nunca passa disso, qualquer que seja o controle. */
export const AMBIENT_CEILING = 0.3;
export const DUCK_FACTOR = 0.7;

/** Ganho do bus do ambiente. 0 quando não há camada ligada. */
export function busGain(master: number, layersOn: number, ducking: boolean): number {
  if (layersOn <= 0) return 0;
  return AMBIENT_CEILING * (Math.max(0, Math.min(100, master)) / 100) / Math.sqrt(layersOn) * (ducking ? DUCK_FACTOR : 1);
}

export class Ambience implements AmbienceApi {
  async start(): Promise<void> {}
  setMaster(_volume: number): void {}
  setLayer(_id: SoundId, _setting: LayerSetting): void {}
  duck(_on: boolean): void {}
  destroy(): void {}
}
