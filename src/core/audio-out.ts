// Saída de áudio da página: um AudioContext de 48 kHz para a voz neural e o som ambiente, com as duas
// entradas somadas num teto final de −1 dBFS (o mesmo WaveShaper do fundo: identidade até −3 dBFS).
//
//   ambientIn ─┐
//              ├─► teto (−1 dBFS) ─► destination
//   voiceIn ───┘
//
// O contexto nasce no `ensure()`, que tem de ser chamado de forma síncrona dentro do gesto da pessoa.
import { ceilingCurve } from './ambience.ts';
import { DECODE_SAMPLE_RATE } from './sounds.ts';
import type { AudioOutApi } from './types.ts';

export interface AudioOutOptions {
  /** Só para teste: cria o contexto (padrão: new AudioContext({ sampleRate: 48000 })). */
  createContext?: () => AudioContext;
}

export class AudioOut implements AudioOutApi {
  private ctx: AudioContext | null = null;
  private ambient: GainNode | null = null;
  private voice: GainNode | null = null;
  private ceiling: WaveShaperNode | null = null;
  private destroyed = false;
  private create: () => AudioContext;

  constructor(opts: AudioOutOptions = {}) {
    this.create = opts.createContext ?? (() => new AudioContext({ sampleRate: DECODE_SAMPLE_RATE }));
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  get ambientIn(): AudioNode | null {
    return this.ambient;
  }

  get voiceIn(): AudioNode | null {
    return this.voice;
  }

  /** Cria (na primeira vez) e retoma o contexto. Depois do destroy, lança. */
  ensure(): AudioContext {
    if (this.destroyed) throw new Error('AudioOut: saída de áudio já encerrada.');
    let ctx = this.ctx;
    if (!ctx) {
      ctx = this.create();
      const ambient = ctx.createGain();
      const voice = ctx.createGain();
      const ceiling = ctx.createWaveShaper();
      ceiling.curve = ceilingCurve();
      ambient.connect(ceiling);
      voice.connect(ceiling);
      ceiling.connect(ctx.destination);
      this.ctx = ctx;
      this.ambient = ambient;
      this.voice = voice;
      this.ceiling = ceiling;
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    return ctx;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.ambient?.disconnect();
    this.voice?.disconnect();
    this.ceiling?.disconnect();
    this.ambient = null;
    this.voice = null;
    this.ceiling = null;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) void ctx.close().catch(() => {});
  }
}
