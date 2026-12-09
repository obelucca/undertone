// Piper, voz kristin (en_US, medium), 22 050 Hz, com os tempos exatos por palavra: o build acrescenta ao grafo
// a saída do único nó Ceil (/Ceil_output_0, src/build/models.ts), os quadros de cada id; amostras do id =
// quadros × 256, e Σ quadros × 256 == amostras da saída. Os ids são os do piper_phonemize: `^ _ (fonema _)* $`.
import { MODELS_DIR, PIPER_FILES } from './files.ts';
import { fetchPackaged, packagedUrl, type EngineContext, type TtsAudio, type TtsEngine } from './engine.ts';
import { alignPhonemes, exactTimes, spreadTimes, tokensPerWord, type WordTimes } from './align.ts';
import { phonemizerFor, type Phonemize } from './phonemes.ts';
import { activeRms, fadeEdges } from './pcm.ts';
import type { InferenceSession } from 'onnxruntime-web/wasm';
import type { TtsWordSpan } from '../core/types.ts';

export const PIPER_SAMPLE_RATE = 22_050;
/** Amostras por quadro do Ceil: amostras do fonema = w_ceil × PIPER_HOP. */
export const PIPER_HOP = 256;
/** Nome da saída de alinhamento no modelo patcheado. */
export const PIPER_ALIGNMENT_OUTPUT = '/Ceil_output_0';
/** Nome da saída de áudio do Piper. */
export const PIPER_AUDIO_OUTPUT = 'output';
/**
 * O que fica antes do primeiro fonema do texto, depois do corte do silêncio inicial. O Piper tem pouco
 * silêncio inicial (o `^` e o `_` somam de 2 a 10 quadros, 23 a 116 ms, medido em 09/12): o corte quase
 * nunca age. Quando age, deixa isto, porque uma sibilante (s, ʃ) chega a começar ~150 ms antes do id dela
 * (ver PIPER_ONSET_SHIFT_S) e sairia cortada com menos.
 */
export const PIPER_LEAD_S = 0.15;
/** Silêncio que fica depois do último token do texto (a pontuação final, ou a última palavra). */
export const PIPER_TAIL_S = 0.08;
/**
 * O som de cada palavra começa um pouco ANTES do primeiro id dela. Medido no Node com o modelo de verdade
 * (09/12), em ~430 palavras depois de pausa, a 0,8×, 1× e 1,3× (o Piper é estocástico: cada rodada muda),
 * o início acústico (10% do pico local) vem na mediana 12 a 17 ms antes do id (p90 ~65 ms antes). As
 * sibilantes (s, ʃ) adiantam mais, até ~150 ms; 6 a 13% das palavras ("and", "Then", "Finally": ataque fraco,
 * ou respiração antes) começam 40 a 120 ms depois do início devolvido. Bem menos adiantado que o Kitten
 * (65 ms): o decodificador do Piper espalha pouco para o id anterior. Os inícios devolvidos são o do id
 * menos isto.
 */
export const PIPER_ONSET_SHIFT_S = 0.02;
/** Os `inference` do .onnx.json da kristin (e do Piper em geral), se faltarem. */
export const PIPER_DEFAULT_INFERENCE = { noiseScale: 0.667, lengthScale: 1, noiseW: 0.8 } as const;
/** A voz do espeak se o .onnx.json não disser (a kristin diz "en"). */
export const PIPER_DEFAULT_ESPEAK_VOICE = 'en-us';

/** A pontuação que o piper_phonemize mantém (os terminadores de oração do espeak); a outra some. */
const CLAUSE_PUNCT = /[.,;:!?]/;
/** Depois destas o piper_phonemize deixa um espaço mesmo no fim ("Tuesday, " → `, ` antes do `$`). */
const CLAUSE_PAUSE = /[,;:]/;
/** Uma corrida de pontuação como o align.ts a deixa (a mesma de PUNCTUATION_RUN). */
const PUNCT_ONLY = /^[;:,.!?—…"()]+$/;

export interface PiperConfig {
  sampleRate: number;
  /** phoneme_id_map: fonema (um ponto de código) → ids. */
  idMap: ReadonlyMap<string, readonly number[]>;
  noiseScale: number;
  lengthScale: number;
  noiseW: number;
  /** A voz do espeak com que a voz foi treinada (`espeak.voice`). */
  espeakVoice: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const positive = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback);

/** O .onnx.json do Piper, conferido. Lança com mensagem legível se não servir. */
export function parsePiperConfig(json: unknown): PiperConfig {
  const name = PIPER_FILES.config;
  if (!isObj(json)) throw new Error(`${name}: não é um objeto JSON`);
  const audio = json.audio;
  const sampleRate = isObj(audio) ? audio.sample_rate : undefined;
  if (sampleRate !== PIPER_SAMPLE_RATE) throw new Error(`${name}: sample_rate ${String(sampleRate)}, esperava ${PIPER_SAMPLE_RATE}`);
  const raw = json.phoneme_id_map;
  if (!isObj(raw)) throw new Error(`${name}: sem phoneme_id_map`);
  const idMap = new Map<string, number[]>();
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v) && v.length > 0 && v.every((x) => Number.isInteger(x) && x >= 0)) idMap.set(k, v as number[]);
  }
  for (const k of ['^', '_', '$']) if (!idMap.has(k)) throw new Error(`${name}: phoneme_id_map sem "${k}"`);
  const inf = isObj(json.inference) ? json.inference : {};
  const espeak = isObj(json.espeak) ? json.espeak.voice : undefined;
  return {
    sampleRate,
    idMap,
    noiseScale: positive(inf.noise_scale, PIPER_DEFAULT_INFERENCE.noiseScale),
    lengthScale: positive(inf.length_scale, PIPER_DEFAULT_INFERENCE.lengthScale),
    noiseW: positive(inf.noise_w, PIPER_DEFAULT_INFERENCE.noiseW),
    espeakVoice: typeof espeak === 'string' && /^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(espeak) ? espeak : PIPER_DEFAULT_ESPEAK_VOICE,
  };
}

export interface PiperTokens {
  ids: number[];
  /** Dono de cada id: a palavra do pedido, ou −1 (^, $, espaço, pontuação, e o _ depois deles). */
  owners: number[];
  /** O primeiro id do texto (fonema ou pontuação) e o último (o _ depois do último), inclusive; −1 sem texto. */
  first: number;
  last: number;
  /** Caracteres fora do phoneme_id_map (descartados, como no piper_phonemize). */
  missing: string[];
}

/**
 * Os ids como o piper_phonemize monta (`^ _ (fonema _)* $`), a partir dos fonemas do align.ts, com o dono de
 * cada um. O align põe a pontuação solta entre espaços ("tˈuːzdeɪ , ˈaftə"); o espeak do Piper a cola na
 * palavra anterior, com um espaço depois ("tˈuːzdeɪ, ˈaftə"), e só mantém . , ; : ! ? (uma por corrida).
 * Cada fonema em NFD, um id por ponto de código, como o piper_phonemize.
 */
export function piperTokens(phonemes: string, owners: readonly number[], idMap: ReadonlyMap<string, readonly number[]>): PiperTokens {
  // 1. as corridas (palavras fonéticas e pontuação) com o dono de cada ponto de código
  type Unit = { ch: string; owner: number };
  const runs: Unit[][] = [];
  let run: Unit[] = [];
  for (let i = 0; i < phonemes.length;) {
    const ch = String.fromCodePoint(phonemes.codePointAt(i)!);
    if (/\s/.test(ch)) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push({ ch, owner: owners[i] ?? -1 });
    i += ch.length;
  }
  if (run.length) runs.push(run);

  // 2. a sequência do espeak do Piper: palavras separadas por espaço, pontuação colada e seguida de espaço
  const seq: Unit[] = [];
  const space: Unit = { ch: ' ', owner: -1 };
  for (const r of runs) {
    const text = r.map((u) => u.ch).join('');
    if (PUNCT_ONLY.test(text)) {
      const p = r.find((u) => CLAUSE_PUNCT.test(u.ch));
      if (!p || !seq.length) continue;
      if (seq[seq.length - 1].ch === ' ') seq.pop();
      seq.push({ ch: p.ch, owner: -1 }, space);
      continue;
    }
    if (seq.length && seq[seq.length - 1].ch !== ' ') seq.push(space);
    seq.push(...r);
  }
  // no fim, o espaço só fica depois de , ; : (como o piper_phonemize)
  if (seq.length >= 2 && seq[seq.length - 1].ch === ' ' && !CLAUSE_PAUSE.test(seq[seq.length - 2].ch)) seq.pop();

  // 3. os ids
  const pad = idMap.get('_')!;
  const ids: number[] = [...idMap.get('^')!, ...pad];
  const own: number[] = ids.map(() => -1);
  const missing: string[] = [];
  let first = -1;
  let last = -1;
  for (const u of seq) {
    for (const c of u.ch.normalize('NFD')) {
      const id = idMap.get(c);
      if (!id) {
        missing.push(c);
        continue;
      }
      const at = ids.length;
      ids.push(...id, ...pad);
      for (let k = at; k < ids.length; k++) own.push(u.owner);
      if (c !== ' ') {
        if (first < 0) first = at;
        last = ids.length - 1;
      }
    }
  }
  const eos = idMap.get('$')!;
  ids.push(...eos);
  for (let k = 0; k < eos.length; k++) own.push(-1);
  return { ids, owners: own, first, last, missing };
}

/**
 * Do que o modelo devolveu ao áudio do trecho: confere Σ quadros × 256 == onda (exact), apara o silêncio
 * inicial deixando PIPER_LEAD_S antes do primeiro id do texto e o fim PIPER_TAIL_S depois do último, faz os
 * fades de 5 ms e mede o nível. Sem a conferência (ou sem a saída de alinhamento), os tempos são 'spread'
 * (espalhados pelos ids de cada palavra) sobre a onda inteira.
 */
export function finishPiper(wave: Float32Array, frames: ArrayLike<number | bigint> | null, tokens: PiperTokens, wordCount: number, sampleRate = PIPER_SAMPLE_RATE): TtsAudio {
  const sr = sampleRate;
  const { owners } = tokens;
  const samples = frames ? Array.from({ length: frames.length }, (_, i) => Number(frames[i]) * PIPER_HOP) : [];
  const valid = samples.every((s) => Number.isFinite(s) && s >= 0);
  const sum = samples.reduce((a, b) => a + b, 0);
  const exact = frames !== null && valid && samples.length === owners.length && sum === wave.length && tokens.first >= 0;
  let trimStart = 0;
  let end = wave.length;
  if (exact) {
    let cumFirst = 0;
    for (let i = 0; i < tokens.first; i++) cumFirst += samples[i];
    let cumLast = cumFirst;
    for (let i = tokens.first; i <= tokens.last; i++) cumLast += samples[i];
    trimStart = Math.max(0, cumFirst - Math.round(PIPER_LEAD_S * sr));
    end = Math.max(trimStart, Math.min(wave.length, cumLast + Math.round(PIPER_TAIL_S * sr)));
  }
  const pcm = wave.slice(trimStart, end);
  fadeEdges(pcm, sr);
  const duration = pcm.length / sr;
  let times: WordTimes;
  if (exact) {
    times = exactTimes(owners, samples, wordCount, sr, trimStart);
    for (let w = 0; w < wordCount; w++) {
      times.starts[w] = Math.min(Math.max(0, times.starts[w] - PIPER_ONSET_SHIFT_S), duration);
      times.ends[w] = Math.min(times.ends[w], duration);
    }
  } else {
    times = spreadTimes(tokensPerWord(owners, wordCount), duration);
  }
  const { rms, peak } = activeRms(pcm, sr);
  return { pcm, sampleRate: sr, starts: times.starts, ends: times.ends, duration, rms, peak, timing: exact ? 'exact' : 'spread' };
}

export class PiperEngine implements TtsEngine {
  readonly voice = 'piper-kristin' as const;
  private ctx: EngineContext;
  /** Injetado nos testes; senão, o espeak na voz do .onnx.json, criado na carga. */
  private injected: Phonemize | null;
  private phonemize: Phonemize | null = null;
  private session: InferenceSession | null = null;
  private config: PiperConfig | null = null;

  constructor(ctx: EngineContext, phonemize?: Phonemize) {
    this.ctx = ctx;
    this.injected = phonemize ?? null;
  }

  /** A configuração lida do .onnx.json (null antes da carga). */
  get settings(): PiperConfig | null {
    return this.config;
  }

  /** O modelo da sessão tem a saída de alinhamento (null antes da carga). */
  get aligned(): boolean | null {
    return this.session ? this.session.outputNames.includes(PIPER_ALIGNMENT_OUTPUT) : null;
  }

  async load(): Promise<void> {
    // O .onnx.json primeiro: se faltar ou não servir, nenhuma sessão do ORT (~60 MB) fica criada à toa.
    const json = await fetchPackaged(this.ctx, MODELS_DIR + PIPER_FILES.config).then((r) => r.json() as Promise<unknown>);
    const config = parsePiperConfig(json);
    const phonemize = this.injected ?? phonemizerFor(config.espeakVoice);
    // O espeak inicializa na primeira fonemização (~0,3 s): junto com a sessão, e não no primeiro trecho.
    const warm = phonemize('a').catch(() => '');
    const session = await this.ctx.ort.InferenceSession.create(packagedUrl(this.ctx, MODELS_DIR + PIPER_FILES.onnx));
    try {
      if (!session.outputNames.includes(PIPER_AUDIO_OUTPUT)) {
        throw new Error(`Piper: o modelo não tem a saída "${PIPER_AUDIO_OUTPUT}" (tem ${session.outputNames.join(', ')})`);
      }
      await warm;
    } catch (err) {
      await session.release().catch(() => {});
      throw err;
    }
    this.session = session;
    this.config = config;
    this.phonemize = phonemize;
  }

  async synth(text: string, words: TtsWordSpan[], rate: number): Promise<TtsAudio> {
    const session = this.session;
    const config = this.config;
    const phonemize = this.phonemize;
    if (!session || !config || !phonemize) throw new Error('Piper: a voz não está carregada.');
    if (!(rate > 0) || !Number.isFinite(rate)) throw new Error(`Piper: velocidade inválida (${rate}).`);
    const aligned = await alignPhonemes(text, words, phonemize);
    const tokens = piperTokens(aligned.phonemes, aligned.owners, config.idMap);
    if (!tokens.owners.some((o) => o >= 0)) throw new Error('Piper: trecho sem fonema.');
    const ort = this.ctx.ort;
    const n = tokens.ids.length;
    const feeds = {
      input: new ort.Tensor('int64', BigInt64Array.from(tokens.ids, (i) => BigInt(i)), [1, n]),
      input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(n)]), [1]),
      // noise, length (a velocidade: 2× fala na metade do tempo), noise_w
      scales: new ort.Tensor('float32', Float32Array.from([config.noiseScale, config.lengthScale / rate, config.noiseW]), [3]),
    };
    const out = await session.run(feeds);
    try {
      const wave = out[PIPER_AUDIO_OUTPUT]?.data;
      if (!(wave instanceof Float32Array)) throw new Error('Piper: saída de áudio inesperada.');
      const ceil = session.outputNames.includes(PIPER_ALIGNMENT_OUTPUT) ? out[PIPER_ALIGNMENT_OUTPUT]?.data : undefined;
      const frames = ceil && typeof ceil === 'object' && 'length' in ceil ? (ceil as ArrayLike<number | bigint>) : null;
      return finishPiper(wave, frames, tokens, words.length, config.sampleRate);
    } finally {
      for (const t of Object.values(out)) t.dispose();
    }
  }

  async release(): Promise<void> {
    const s = this.session;
    this.session = null;
    this.config = null;
    this.phonemize = null;
    if (s) await s.release();
  }
}
