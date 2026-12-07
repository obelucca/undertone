// Kitten TTS nano 0.8, voz Bella (expr-voice-2-f), 24 kHz. A carga já funciona (P0: o QA cria a sessão no
// Chromium); a geração com os tempos exatos por palavra é o N1.
import { KITTEN_FILES, KITTEN_SAMPLE_RATE, KITTEN_VOICE_COLS, KITTEN_VOICE_ROWS, MODELS_DIR } from './files.ts';
import { fetchPackaged, packagedUrl, type EngineContext, type TtsAudio, type TtsEngine } from './engine.ts';
import type { InferenceSession } from 'onnxruntime-web/wasm';
import type { TtsWordSpan } from '../core/types.ts';

export { KITTEN_SAMPLE_RATE };

/** Amostras por unidade de `duration` do modelo: Σ duration × 600 == amostras + 5000 (o corte do fim). */
export const KITTEN_HOP = 600;
/** O Kitten corta as últimas 5000 amostras da saída (`slice(0, -5000)` do kittentts). */
export const KITTEN_TAIL_CUT = 5000;

export class KittenEngine implements TtsEngine {
  readonly voice = 'kitten-bella' as const;
  private ctx: EngineContext;
  private session: InferenceSession | null = null;
  /** KITTEN_VOICE_ROWS linhas de KITTEN_VOICE_COLS: a linha usada é o comprimento do texto (como o kittentts). */
  private styles: Float32Array | null = null;
  /** speed_priors da Bella no config.json (0,8). */
  private speedPrior = 1;

  constructor(ctx: EngineContext) {
    this.ctx = ctx;
  }

  async load(): Promise<void> {
    // Os arquivos pequenos primeiro: se faltar algum, nenhuma sessão do ORT (~60 MB de wasm) fica criada à toa.
    const [styles, config] = await Promise.all([
      fetchPackaged(this.ctx, MODELS_DIR + KITTEN_FILES.voice).then((r) => r.arrayBuffer()),
      fetchPackaged(this.ctx, MODELS_DIR + KITTEN_FILES.config).then((r) => r.json() as Promise<unknown>),
    ]);
    if (styles.byteLength !== KITTEN_VOICE_ROWS * KITTEN_VOICE_COLS * 4) {
      throw new Error(`${KITTEN_FILES.voice}: ${styles.byteLength} bytes, esperava ${KITTEN_VOICE_ROWS * KITTEN_VOICE_COLS * 4}`);
    }
    const session = await this.ctx.ort.InferenceSession.create(packagedUrl(this.ctx, MODELS_DIR + KITTEN_FILES.onnx));
    this.session = session;
    this.styles = new Float32Array(styles);
    this.speedPrior = speedPriorOf(config);
  }

  async synth(text: string, words: TtsWordSpan[], rate: number): Promise<TtsAudio> {
    void text; void words; void rate;
    if (!this.session || !this.styles) throw new Error('Kitten: a voz não está carregada.');
    throw new Error(`Kitten: geração não implementada (N1); speed a 1× = ${this.speedPrior}.`);
  }

  async release(): Promise<void> {
    const s = this.session;
    this.session = null;
    this.styles = null;
    if (s) await s.release();
  }
}

/** speed_priors['expr-voice-2-f'] do config.json; 1 se faltar ou vier estranho. */
export function speedPriorOf(config: unknown): number {
  if (typeof config !== 'object' || config === null) return 1;
  const priors = (config as { speed_priors?: unknown }).speed_priors;
  if (typeof priors !== 'object' || priors === null) return 1;
  const v = (priors as Record<string, unknown>)['expr-voice-2-f'];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 1;
}
