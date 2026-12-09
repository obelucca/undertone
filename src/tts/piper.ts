// Piper, voz kristin (en_US, medium), 22 050 Hz, com os tempos exatos por palavra: o build acrescenta ao grafo
// a saída do único nó Ceil (/Ceil_output_0, src/build/models.ts), os quadros de cada id; amostras do id =
// quadros × 256, e Σ quadros × 256 == amostras da saída. Os ids são os do piper_phonemize: `^ _ (fonema _)* $`.
import { MODELS_DIR, PIPER_FILES } from './files.ts';
import { clampRate, fetchPackagedJson, packagedUrl, type EngineContext, type TtsAudio, type TtsEngine } from './engine.ts';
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
 * Silêncio que fica depois do último token do texto (a pontuação final, ou a última palavra). O começo não é
 * aparado: o `^` e o `_` somam de 2 a 10 quadros (23 a 116 ms, medido em 09/12 a 0,8–1,3×), menos que o
 * adiantamento de uma sibilante (até ~150 ms), então qualquer corte ali só arriscaria comer o ataque. A 0,25×
 * esse silêncio chega a ~0,5 s, e fica: tudo já é 4× mais lento.
 */
export const PIPER_TAIL_S = 0.08;
/**
 * O som de cada palavra depois da primeira começa um pouco ANTES do primeiro id dela. Medido no Node com o
 * modelo de verdade (09/12), em ~430 palavras depois de pausa, a 0,8×, 1× e 1,3× (o Piper é estocástico: cada
 * rodada muda), o início acústico (10% do pico local) vem na mediana 12 a 17 ms antes do id (p90 ~65 ms antes).
 * As sibilantes (s, ʃ) adiantam mais, até ~150 ms; 6 a 13% das palavras ("and", "Then", "Finally": ataque
 * fraco, ou respiração antes) começam 40 a 120 ms depois do início devolvido. Bem menos adiantado que o Kitten
 * (65 ms): o decodificador do Piper espalha pouco para o id anterior. Os inícios devolvidos são o do id menos
 * isto. A PRIMEIRA palavra do trecho não tem o desconto: no começo da onda o Piper ataca devagar, e o som
 * chega na mediana ~10 ms depois do id dela. Com o desconto ela era marcada antes de soar (mediana +32 ms do
 * início devolvido, 1/3 acima de +40 ms); sem ele, +8 ms, e 2 a 4 em 24 acima de +40 ms.
 */
export const PIPER_ONSET_SHIFT_S = 0.02;
/** Os `inference` do .onnx.json da kristin (e do Piper em geral), se faltarem. */
export const PIPER_DEFAULT_INFERENCE = { noiseScale: 0.667, lengthScale: 1, noiseW: 0.8 } as const;
/** A voz do espeak se o .onnx.json não disser (a kristin diz "en"). */
export const PIPER_DEFAULT_ESPEAK_VOICE = 'en-us';

/**
 * A pontuação que o piper_phonemize mantém (os terminadores de oração do espeak), e o que ela vira: o
 * travessão vira `;`. O resto some (aspas, parênteses, reticências).
 */
const CLAUSE_PUNCT: ReadonlyMap<string, string> = new Map([
  ['.', '.'], [',', ','], [';', ';'], [':', ':'], ['!', '!'], ['?', '?'], ['—', ';'], ['–', ';'],
]);
/** Só depois destas vem espaço ("Tuesday, after" → `tjˈuːzdeɪ, ˈaftə`), também no fim do trecho. */
const CLAUSE_PAUSE = /[,;:]/;
/**
 * Fim de frase: o piper_phonemize fecha a frase e abre outra ("Yes. No." → `^ jˈɛs. $ ^ nˈəʊ. $`), sem espaço.
 */
const SENTENCE_END = /[.!?]/;
/** Marca interna da troca de frase na sequência (vira os ids de `$ ^ _`). */
const SENTENCE_BREAK = '\n';
/** Uma corrida de pontuação como o align.ts a deixa (a de PUNCTUATION_RUN, mais o meia-risca). */
const PUNCT_ONLY = /^[;:,.!?—–…"()]+$/;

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
/** O ruído pode ser 0 (sem variação: o Piper fica determinístico). */
const nonNegative = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);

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
    noiseScale: nonNegative(inf.noise_scale, PIPER_DEFAULT_INFERENCE.noiseScale),
    lengthScale: positive(inf.length_scale, PIPER_DEFAULT_INFERENCE.lengthScale),
    noiseW: nonNegative(inf.noise_w, PIPER_DEFAULT_INFERENCE.noiseW),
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
 * palavra anterior e só mantém . , ; : ! ? (uma por corrida; o travessão vira `;`). Depois de , ; : vem um
 * espaço, também no fim ("tˈuːzdeɪ, ˈaftə"); depois de . ! ? no meio do trecho, a frase fecha e outra abre,
 * como o piper_phonemize devolve várias frases: `. _ $ ^ _` ("Yes. No." → `^ _ j … . _ $ ^ _ n … . _ $`).
 * Cada fonema em NFD, um id por ponto de código, como o piper_phonemize.
 *
 * Diferença de propósito: o piper_phonemize descarta as reticências e cola as palavras dos dois lados
 * ("wˈeɪtðˈɛn"); aqui elas somem mas o espaço entre as palavras fica.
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

  // 2. a sequência do espeak do Piper: palavras separadas por espaço, pontuação colada na anterior
  const seq: Unit[] = [];
  const space: Unit = { ch: ' ', owner: -1 };
  for (const r of runs) {
    const text = r.map((u) => u.ch).join('');
    if (PUNCT_ONLY.test(text)) {
      const p = r.map((u) => CLAUSE_PUNCT.get(u.ch)).find((c) => c !== undefined);
      if (!p || !seq.length) continue;
      if (seq[seq.length - 1].ch === ' ') seq.pop();
      seq.push({ ch: p, owner: -1 });
      if (CLAUSE_PAUSE.test(p)) seq.push(space);
      continue;
    }
    const prev = seq.length ? seq[seq.length - 1].ch : ' ';
    if (SENTENCE_END.test(prev)) seq.push({ ch: SENTENCE_BREAK, owner: -1 });
    else if (prev !== ' ') seq.push(space);
    seq.push(...r);
  }

  // 3. os ids
  const pad = idMap.get('_')!;
  const bos = idMap.get('^')!;
  const eos = idMap.get('$')!;
  const ids: number[] = [...bos, ...pad];
  const own: number[] = ids.map(() => -1);
  const missing: string[] = [];
  let first = -1;
  let last = -1;
  for (const u of seq) {
    if (u.ch === SENTENCE_BREAK) {
      const at = ids.length;
      ids.push(...eos, ...bos, ...pad);
      for (let k = at; k < ids.length; k++) own.push(-1);
      continue;
    }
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
  ids.push(...eos);
  for (let k = 0; k < eos.length; k++) own.push(-1);
  return { ids, owners: own, first, last, missing };
}

/**
 * Do que o modelo devolveu ao áudio do trecho: confere Σ quadros × 256 == onda (exact), apara o fim
 * PIPER_TAIL_S depois do último id do texto (o começo fica: ver PIPER_TAIL_S), faz os fades de 5 ms e mede o
 * nível. Sem a conferência, os tempos são 'spread' sobre a onda inteira: na proporção dos quadros, se eles
 * vieram um por id, ou dos ids de cada palavra, se não (modelo sem a saída de alinhamento).
 */
export function finishPiper(wave: Float32Array, frames: ArrayLike<number | bigint> | null, tokens: PiperTokens, wordCount: number, sampleRate = PIPER_SAMPLE_RATE): TtsAudio {
  const sr = sampleRate;
  const { owners } = tokens;
  const samples = frames ? Array.from({ length: frames.length }, (_, i) => Number(frames[i]) * PIPER_HOP) : [];
  const sum = samples.reduce((a, b) => a + b, 0);
  const usable = frames !== null && samples.length === owners.length && samples.every((s) => Number.isFinite(s) && s >= 0) && sum > 0;
  const exact = usable && sum === wave.length && tokens.first >= 0;
  let end = wave.length;
  if (exact) {
    let cumLast = 0;
    for (let i = 0; i <= tokens.last; i++) cumLast += samples[i];
    end = Math.min(wave.length, cumLast + Math.round(PIPER_TAIL_S * sr));
  }
  const pcm = wave.slice(0, end);
  fadeEdges(pcm, sr);
  const duration = pcm.length / sr;
  let times: WordTimes;
  if (exact) {
    times = exactTimes(owners, samples, wordCount, sr, 0);
    let textStart = 0;
    for (let i = 0; i < tokens.first; i++) textStart += samples[i];
    const firstAt = textStart / sr;
    for (let w = 0; w < wordCount; w++) {
      // a primeira palavra com som fica no início do id dela (PIPER_ONSET_SHIFT_S)
      const shift = times.starts[w] > firstAt + 1e-9 ? PIPER_ONSET_SHIFT_S : 0;
      times.starts[w] = Math.min(Math.max(0, times.starts[w] - shift), duration);
      times.ends[w] = Math.min(times.ends[w], duration);
    }
  } else if (usable) {
    // os quadros não somam a onda, mas ainda dizem a proporção de cada id
    const scale = wave.length / sum;
    times = exactTimes(owners, samples.map((x) => x * scale), wordCount, sr, 0);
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
    const json = await fetchPackagedJson(this.ctx, MODELS_DIR + PIPER_FILES.config);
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
    const speed = clampRate('Piper', rate);
    const aligned = await alignPhonemes(text, words, phonemize);
    const tokens = piperTokens(aligned.phonemes, aligned.owners, config.idMap);
    if (!tokens.owners.some((o) => o >= 0)) throw new Error('Piper: trecho sem fonema.');
    const ort = this.ctx.ort;
    const n = tokens.ids.length;
    const feeds = {
      input: new ort.Tensor('int64', BigInt64Array.from(tokens.ids, (i) => BigInt(i)), [1, n]),
      input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(n)]), [1]),
      // noise, length (a velocidade, em [0,25, 4]: 2× fala na metade do tempo), noise_w
      scales: new ort.Tensor('float32', Float32Array.from([config.noiseScale, config.lengthScale / speed, config.noiseW]), [3]),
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
