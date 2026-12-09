// Nível da voz neural: a voz fica 3 dB acima do fundo no máximo (AMBIENT_MAX_RMS), qualquer que seja a voz
// ou o trecho. O Worker mede o RMS ativo de cada trecho (src/tts/pcm.ts); aqui vira uma média móvel e o
// ganho de normalização, aplicado no `when` de cada trecho, vezes o volume da pessoa.
//
// Cadeia: fonte → ganho do trecho (normalização) → volume (pessoa ÷ compensação do limitador) → limitador
// (o mesmo do fundo) → voiceIn do AudioOut → teto de −1 dBFS da mistura.
import { AMBIENT_MAX_RMS, LIMITER, LIMITER_MAKEUP } from './ambience.ts';

/** RMS alvo da voz com o volume em 100%: 3 dB acima do fundo no máximo (≈ 0,184, −14,7 dBFS). */
export const VOICE_TARGET_RMS = AMBIENT_MAX_RMS * 10 ** (3 / 20);
export const VOICE_GAIN_MIN = 0.25;
export const VOICE_GAIN_MAX = 8;
/** Peso do trecho novo na média móvel do RMS (a primeira medida substitui). */
export const VOICE_LEVEL_ALPHA = 0.3;
/** Constante de tempo da mudança de volume da pessoa (s). */
const VOLUME_TC = 0.02;

/** Média móvel do RMS dos trechos de uma voz e o ganho que leva ao alvo. */
export class VoiceLevel {
  private avg: number | null = null;

  /** Mede mais um trecho (RMS ativo linear). Zero, negativo ou não finito: ignorado. */
  update(rms: number): void {
    if (!(rms > 0) || !Number.isFinite(rms)) return;
    this.avg = this.avg === null ? rms : this.avg + VOICE_LEVEL_ALPHA * (rms - this.avg);
  }

  get average(): number | null {
    return this.avg;
  }

  /** Ganho de normalização, limitado a [0,25, 8]; 1 antes da primeira medida. */
  get gain(): number {
    if (this.avg === null) return 1;
    return Math.max(VOICE_GAIN_MIN, Math.min(VOICE_GAIN_MAX, VOICE_TARGET_RMS / this.avg));
  }
}

/** Volume da pessoa (0–1, fora da faixa vem para dentro; não finito vale 1). */
export function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1;
  return Math.max(0, Math.min(1, volume));
}

/**
 * O atraso da cadeia da voz: o DynamicsCompressorNode do Chromium tem pre-delay fixo (lookahead) de 6 ms.
 * Medido no QA do N1 (Chromium 1234, OfflineAudioContext de 48 kHz, clique e rajada de 220 Hz, volumes 1 e
 * 0,4): a saída começa 288 amostras = 6,0 ms depois da entrada, em todos. O som de uma fonte agendada em
 * `when` sai do alto-falante em `when + isto` (mais a latência de saída, que o relógio ouvido já desconta).
 */
export const VOICE_CHAIN_LATENCY_S = 0.006;

/** A parte fixa da cadeia da voz: volume e limitador, ligados no `voiceIn`. */
export class VoiceChain {
  readonly input: GainNode;
  private limiter: DynamicsCompressorNode;
  private ctx: BaseAudioContext;

  constructor(ctx: BaseAudioContext, voiceIn: AudioNode, volume: number) {
    this.ctx = ctx;
    const input = ctx.createGain();
    input.gain.value = clampVolume(volume) / LIMITER_MAKEUP;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = LIMITER.threshold;
    limiter.knee.value = LIMITER.knee;
    limiter.ratio.value = LIMITER.ratio;
    limiter.attack.value = LIMITER.attack;
    limiter.release.value = LIMITER.release;
    input.connect(limiter);
    limiter.connect(voiceIn);
    this.input = input;
    this.limiter = limiter;
  }

  /** O volume da pessoa vale já para o que está tocando (rampa curta, sem estalo). */
  setVolume(volume: number): void {
    this.input.gain.setTargetAtTime(clampVolume(volume) / LIMITER_MAKEUP, this.ctx.currentTime, VOLUME_TC);
  }

  disconnect(): void {
    this.input.disconnect();
    this.limiter.disconnect();
  }
}
