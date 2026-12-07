// Nomes dos arquivos da voz neural dentro do pacote (dist/). Compartilhado entre o build (que copia) e o
// Worker (que lê com fetch do próprio pacote). Sem import de Node: entra no bundle do Worker.

/** Pasta dos modelos no pacote, relativa à raiz da extensão. */
export const MODELS_DIR = 'models/';
/** Pasta do runtime do onnxruntime-web (o .mjs e o .wasm "simd-threaded"). */
export const ORT_DIR = 'ort/';
/** Os dois arquivos do runtime que o onnxruntime-web/wasm carrega de ORT_DIR. */
export const ORT_FILES: readonly string[] = ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];

export const KITTEN_FILES = {
  onnx: 'kitten_tts_nano_v0_8.onnx',
  config: 'config.json',
  /** Estilos da Bella (expr-voice-2-f) extraídos do voices.npz no build: VOICE_ROWS × VOICE_COLS float32 LE. */
  voice: 'bella.f32',
} as const;

/** Forma do estilo da Bella: uma linha por comprimento de texto, 256 valores por linha. */
export const KITTEN_VOICE_ROWS = 400;
export const KITTEN_VOICE_COLS = 256;
export const KITTEN_SAMPLE_RATE = 24_000;

export const PIPER_FILES = {
  /** O modelo do Piper com a saída de alinhamento (/Ceil_output_0) acrescentada no build. */
  onnx: 'en_US-kristin-medium.aligned.onnx',
  config: 'en_US-kristin-medium.onnx.json',
} as const;

/** Tudo o que vai para dist/models, na ordem da cópia. */
export const PACKAGED_MODEL_FILES: readonly string[] = [
  KITTEN_FILES.onnx,
  KITTEN_FILES.config,
  KITTEN_FILES.voice,
  PIPER_FILES.onnx,
  PIPER_FILES.config,
];
