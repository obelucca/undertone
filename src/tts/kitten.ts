// Kitten TTS nano 0.8, voz Bella (expr-voice-2-f), 24 kHz, com os tempos exatos por palavra: o modelo devolve
// `duration` por token, e Σ duration × 600 == amostras + 5000 (o kittentts corta as 5000 últimas).
import { KITTEN_FILES, KITTEN_SAMPLE_RATE, KITTEN_VOICE_COLS, KITTEN_VOICE_ROWS, MODELS_DIR } from './files.ts';
import { fetchPackaged, packagedUrl, type EngineContext, type TtsAudio, type TtsEngine } from './engine.ts';
import { alignPhonemes, exactTimes, spreadTimes, tokensPerWord, type WordTimes } from './align.ts';
import { phonemizeEnUs, type Phonemize } from './phonemes.ts';
import { activeRms, fadeEdges } from './pcm.ts';
import type { InferenceSession } from 'onnxruntime-web/wasm';
import type { TtsWordSpan } from '../core/types.ts';

export { KITTEN_SAMPLE_RATE };

/** Amostras por unidade de `duration` do modelo: Σ duration × 600 == amostras + 5000 (o corte do fim). */
export const KITTEN_HOP = 600;
/** O Kitten corta as últimas 5000 amostras da saída (`slice(0, -5000)` do kittentts). */
export const KITTEN_TAIL_CUT = 5000;
/**
 * `speed` do modelo com a velocidade 1× da tela: speed = rate × isto. 1,0 de partida (o spike ouviu assim);
 * o speed_priors da Bella no config.json (0,8) deixaria tudo 25% mais lento. Ajustar de ouvido.
 */
export const KITTEN_SPEED_AT_1X = 1.0;
/**
 * O que fica antes do primeiro token do texto, depois do corte do silêncio inicial (o pad). O som da primeira
 * palavra começa até ~110 ms antes do token dela (ver KITTEN_ONSET_SHIFT_S): com menos, o ataque da consoante
 * sairia cortado em todo trecho.
 */
export const KITTEN_LEAD_S = 0.12;
/** Silêncio que fica depois do último token do texto (a pontuação final, ou a última palavra). */
export const KITTEN_TAIL_S = 0.08;
/**
 * O som de cada palavra começa ANTES do primeiro token dela: medido no Node com o modelo de verdade (07/12),
 * nas palavras depois de silêncio, o início acústico (10% do pico local) fica 45 a 75 ms antes (mediana
 * 65 ms; de −110 a +5), a 0,8×, 1× e 1,3×. O decodificador espalha o começo do fonema para dentro do token
 * anterior (o espaço, que tem 2–3 quadros). Os inícios devolvidos são o do token menos isto (2 quadros).
 */
export const KITTEN_ONSET_SHIFT_S = 0.05;

// A tabela de símbolos do Kitten (a do StyleTTS2), na ordem: o índice é o id. Repetidos valem pelo último,
// como no dict do Python.
const SYMBOLS: readonly string[] = [
  '$',
  ...';:,.!?¡¿—…"«»"" ',
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
  ...'ɑɐɒæɓʙβɔɕçɗɖðʤəɘɚɛɜɝɞɟʄɡɠɢʛɦɧħɥʜɨɪʝɭɬɫɮʟɱɯɰŋɳɲɴøɵɸθœɶʘɹɺɾɻʀʁɽʂʃʈʧʉʊʋⱱʌɣɤʍχʎʏʑʐʒʔʡʕʢǀǁǂǃˈˌːˑʼʴʰʱʲʷˠˤ˞↓↑→↗↘\'̩\'ᵻ',
];
const DICT = new Map<string, number>();
SYMBOLS.forEach((s, i) => DICT.set(s, i));
/** O pad (0), o espaço e o "…" (10) que o kittentts põe no fim: [0, …texto, 10, 0]. */
const PAD = 0;
const SPACE = DICT.get(' ')!;
const END_MARK = DICT.get('…')!;

/**
 * Os runs do tokenizador do kittentts (`\w+|[^\w\s]` do Python): palavra fonética ou um sinal solto. O `\w`
 * do Python é letra, número ou _ (isalnum): marca combinante (Mn, como o U+0329 do "n̩" de "button") não é
 * `\w` e vira um run sozinho, separado por espaço.
 */
const TOKEN_RUN = /[\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]/gu;

export interface KittenTokens {
  ids: number[];
  /** Dono de cada id: a palavra do pedido, ou −1 (pad, espaço, pontuação, o … do fim). */
  owners: number[];
  /** Caracteres fora da tabela (descartados, como no kittentts). */
  missing: string[];
}

/** Os ids como o kittentts monta (`[0, …, 10, 0]`, runs separados por espaço), com o dono de cada um. */
export function kittenTokens(phonemes: string, owners: readonly number[]): KittenTokens {
  const ids: number[] = [PAD];
  const own: number[] = [-1];
  const missing: string[] = [];
  let firstRun = true;
  for (const m of phonemes.matchAll(TOKEN_RUN)) {
    if (!firstRun) {
      ids.push(SPACE);
      own.push(-1);
    }
    firstRun = false;
    const at = m.index ?? 0;
    for (let i = 0; i < m[0].length;) {
      const ch = String.fromCodePoint(m[0].codePointAt(i)!);
      const id = DICT.get(ch);
      if (id === undefined) missing.push(ch);
      else {
        ids.push(id);
        own.push(owners[at + i] ?? -1);
      }
      i += ch.length;
    }
  }
  ids.push(END_MARK, PAD);
  own.push(-1, -1);
  return { ids, owners: own, missing };
}

/**
 * Do que o modelo devolveu ao áudio do trecho: confere Σ duration × 600 == onda (antes do corte das 5000),
 * corta as 5000 do fim como o kittentts, apara o silêncio inicial deixando 120 ms e o fim 80 ms depois do
 * último token do texto, faz os fades de 5 ms e mede o nível. Sem a conferência, os tempos são 'spread'
 * (espalhados pelos tokens de cada palavra), depois do mesmo corte inicial pelo pad, se a duração dele veio.
 */
export function finishKitten(wave: Float32Array, durations: ArrayLike<number | bigint>, owners: readonly number[], wordCount: number): TtsAudio {
  const sr = KITTEN_SAMPLE_RATE;
  const samples: number[] = Array.from({ length: durations.length }, (_, i) => Number(durations[i]) * KITTEN_HOP);
  const sum = samples.reduce((a, b) => a + b, 0);
  const nSamples = Math.max(0, wave.length - KITTEN_TAIL_CUT);
  const exact = sum === wave.length && samples.length === owners.length && samples.length >= 3;
  let end = nSamples;
  // o pad inicial (~0,6 s) sai mesmo sem a conferência, se a duração dele veio: senão a palavra marcaria antes do som
  const pad = samples.length >= 3 && Number.isFinite(samples[0]) && samples[0] > 0 ? samples[0] : 0;
  const trimStart = Math.max(0, Math.min(nSamples, pad - Math.round(KITTEN_LEAD_S * sr)));
  if (exact) {
    // o último token do texto é o antepenúltimo (depois dele vêm o … e o pad que o kittentts acrescenta)
    let cumText = 0;
    for (let i = 0; i < samples.length - 2; i++) cumText += samples[i];
    end = Math.max(trimStart, Math.min(nSamples, cumText + Math.round(KITTEN_TAIL_S * sr)));
  }
  const pcm = wave.slice(trimStart, end);
  fadeEdges(pcm, sr);
  const duration = pcm.length / sr;
  let times: WordTimes;
  if (exact) {
    times = exactTimes(owners, samples, wordCount, sr, trimStart);
    for (let w = 0; w < wordCount; w++) {
      times.starts[w] = Math.min(Math.max(0, times.starts[w] - KITTEN_ONSET_SHIFT_S), duration);
      times.ends[w] = Math.min(times.ends[w], duration);
    }
  } else {
    // espalhados depois do que sobrou do pad, até o fim
    const lead = Math.min(duration, (pad - trimStart) / sr);
    times = spreadTimes(tokensPerWord(owners, wordCount), duration - lead);
    for (let w = 0; w < wordCount; w++) {
      times.starts[w] += lead;
      times.ends[w] += lead;
    }
  }
  const { rms, peak } = activeRms(pcm, sr);
  return { pcm, sampleRate: sr, starts: times.starts, ends: times.ends, duration, rms, peak, timing: exact ? 'exact' : 'spread' };
}

export class KittenEngine implements TtsEngine {
  readonly voice = 'kitten-bella' as const;
  private ctx: EngineContext;
  private phonemize: Phonemize;
  private session: InferenceSession | null = null;
  /** KITTEN_VOICE_ROWS linhas de KITTEN_VOICE_COLS: a linha usada é o comprimento do texto (como o kittentts). */
  private styles: Float32Array | null = null;
  /** speed_priors da Bella no config.json (0,8): só informativo, ver KITTEN_SPEED_AT_1X. */
  private prior = 1;

  constructor(ctx: EngineContext, phonemize: Phonemize = phonemizeEnUs) {
    this.ctx = ctx;
    this.phonemize = phonemize;
  }

  /** O speed_priors da Bella lido do config.json na carga (1 antes dela). */
  get speedPrior(): number {
    return this.prior;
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
    // O espeak inicializa na primeira fonemização (~0,3 s): junto com a sessão, e não no primeiro trecho.
    const warm = this.phonemize('a').catch(() => '');
    const session = await this.ctx.ort.InferenceSession.create(packagedUrl(this.ctx, MODELS_DIR + KITTEN_FILES.onnx));
    await warm;
    this.session = session;
    this.styles = new Float32Array(styles);
    this.prior = speedPriorOf(config);
  }

  async synth(text: string, words: TtsWordSpan[], rate: number): Promise<TtsAudio> {
    const session = this.session;
    const styles = this.styles;
    if (!session || !styles) throw new Error('Kitten: a voz não está carregada.');
    if (!(rate > 0) || !Number.isFinite(rate)) throw new Error(`Kitten: velocidade inválida (${rate}).`);
    const aligned = await alignPhonemes(text, words, this.phonemize);
    const tokens = kittenTokens(aligned.phonemes, aligned.owners);
    if (!tokens.owners.some((o) => o >= 0)) throw new Error('Kitten: trecho sem fonema.');
    const ort = this.ctx.ort;
    const row = Math.min(text.length, KITTEN_VOICE_ROWS - 1);
    const feeds = {
      input_ids: new ort.Tensor('int64', BigInt64Array.from(tokens.ids, (i) => BigInt(i)), [1, tokens.ids.length]),
      style: new ort.Tensor('float32', styles.slice(row * KITTEN_VOICE_COLS, (row + 1) * KITTEN_VOICE_COLS), [1, KITTEN_VOICE_COLS]),
      speed: new ort.Tensor('float32', Float32Array.from([rate * KITTEN_SPEED_AT_1X]), [1]),
    };
    const out = await session.run(feeds);
    try {
      const durName = session.outputNames.includes('duration') ? 'duration' : session.outputNames[1];
      const waveName = session.outputNames.find((n) => n !== durName) ?? session.outputNames[0];
      const wave = out[waveName]?.data;
      const durations = durName ? out[durName]?.data : undefined;
      if (!(wave instanceof Float32Array)) throw new Error('Kitten: saída de áudio inesperada.');
      const dur = durations && typeof durations === 'object' && 'length' in durations ? (durations as ArrayLike<number | bigint>) : [];
      return finishKitten(wave, dur, tokens.owners, words.length);
    } finally {
      for (const t of Object.values(out)) t.dispose();
    }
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
