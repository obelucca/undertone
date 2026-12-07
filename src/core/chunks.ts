// Trechos da voz neural (puro): como o texto vira pedidos ao Worker, e o cache do áudio gerado.
//
// - Peças fixas por Sentence: no máximo ~14 palavras ou ~90 caracteres, cortadas de preferência depois de
//   `, ; : —`. São estáveis (dependem só da frase), então a chave do cache se repete de uma leitura para outra.
// - Começo ou salto sem áudio pronto: uma cabeça curta (até 6 palavras, ou até uma pontuação entre a 3ª e a
//   8ª), para o primeiro som sair logo; depois o resto, com rampa: cada trecho tem no máximo 1,3× as palavras
//   do anterior (a geração do seguinte cabe na duração do atual), até voltar às peças fixas.
// - Silêncio agendado entre trechos: 150 ms entre frases, 300 ms entre blocos, nada dentro da frase.
// - Cache LRU do PCM por `voz|rate|primeira-última`, com teto de ~32 MB.
import type { NeuralVoiceId, ReadingModel } from './types.ts';

export const PIECE_MAX_WORDS = 14;
export const PIECE_MAX_CHARS = 90;
/** Peça (ou trecho da rampa) que sobra com menos que isto é evitada: frase de 1–2 palavras soa mal. */
export const MIN_PIECE_WORDS = 3;
export const HEAD_WORDS = 6;
/** A cabeça corta na primeira pontuação entre a 3ª e a 8ª palavra (contadas de 1). */
export const HEAD_PUNCT_FROM = 3;
export const HEAD_PUNCT_TO = 8;
/** Cada trecho tem no máximo tanto × as palavras do anterior. */
export const RAMP = 1.3;
export const SENTENCE_GAP_S = 0.15;
export const BLOCK_GAP_S = 0.3;
export const CACHE_MAX_BYTES = 32 * 1024 * 1024;

export interface WordRange {
  first: number;
  last: number;
}

/** Corte bom: a palavra termina em , ; : — – (com aspas ou parêntese depois, se houver). */
const SOFT_CUT = /[,;:—–]["'”’)\]]*$/;
/** Pontuação que serve para a cabeça: as de corte e as de fim de frase. */
const HEAD_CUT = /[,;:—–.!?…]["'”’)\]]*$/;

export class ChunkPlanner {
  private model: ReadingModel;
  /** Peças por Sentence, calculadas na primeira vez. */
  private memo = new Map<number, WordRange[]>();

  constructor(model: ReadingModel) {
    this.model = model;
  }

  get wordCount(): number {
    return this.model.words.length;
  }

  private wordText(i: number): string {
    const w = this.model.words[i];
    return this.model.blocks[w.block].text.slice(w.start, w.end);
  }

  private chars(first: number, last: number): number {
    return this.model.words[last].end - this.model.words[first].start;
  }

  /** As peças fixas da frase `s`. */
  pieces(s: number): WordRange[] {
    const cached = this.memo.get(s);
    if (cached) return cached;
    const sentence = this.model.sentences[s];
    const out: WordRange[] = [];
    if (sentence && sentence.lastWord >= sentence.firstWord) {
      const e = sentence.lastWord;
      let i = sentence.firstWord;
      while (i <= e) {
        // o mais longe que cabe nos limites
        let j = i;
        while (j + 1 <= e && j + 2 - i <= PIECE_MAX_WORDS && this.chars(i, j + 1) <= PIECE_MAX_CHARS) j++;
        if (j === e) {
          out.push({ first: i, last: e });
          break;
        }
        // quantas peças o resto pede, e o tamanho que as deixa parecidas
        const rest = e - i + 1;
        const count = Math.ceil(rest / (j - i + 1));
        const target = Math.ceil(rest / count);
        let cut = -1;
        let best = Infinity;
        for (let p = i + MIN_PIECE_WORDS - 1; p <= j; p++) {
          if (e - p < MIN_PIECE_WORDS || !SOFT_CUT.test(this.wordText(p))) continue;
          const dist = Math.abs(p - i + 1 - target);
          if (dist < best) {
            best = dist;
            cut = p;
          }
        }
        if (cut < 0) {
          cut = Math.min(j, i + target - 1);
          if (e - cut < MIN_PIECE_WORDS) cut = Math.max(i + MIN_PIECE_WORDS - 1, e - MIN_PIECE_WORDS);
          cut = Math.min(cut, j);
        }
        out.push({ first: i, last: cut });
        i = cut + 1;
      }
    }
    this.memo.set(s, out);
    return out;
  }

  /** A peça fixa que contém a palavra `w`. */
  pieceOf(w: number): WordRange {
    const word = this.model.words[w];
    for (const p of this.pieces(word.sentence)) if (w >= p.first && w <= p.last) return p;
    return { first: w, last: w };
  }

  /**
   * A cabeça a partir de `w` (começo ou salto sem áudio pronto): até a primeira pontuação entre a 3ª e a 8ª
   * palavra; sem ela, 6 palavras. Dentro da peça; se o resto dela couber em 8 palavras, vai tudo.
   */
  head(w: number): WordRange {
    const piece = this.pieceOf(w);
    if (piece.last - w + 1 <= HEAD_PUNCT_TO) return { first: w, last: piece.last };
    for (let k = HEAD_PUNCT_FROM; k <= HEAD_PUNCT_TO; k++) {
      const p = w + k - 1;
      if (p > piece.last) break;
      if (HEAD_CUT.test(this.wordText(p))) return { first: w, last: p };
    }
    return this.shapeCut(w, Math.min(piece.last, w + HEAD_WORDS - 1), piece.last);
  }

  /**
   * O trecho que começa em `w`, depois de um de `prevWords` palavras (a rampa): no máximo
   * max(6, ⌊1,3 × prevWords⌋) palavras, dentro da peça. Começando numa peça que cabe, é a peça (chave estável).
   */
  next(w: number, prevWords: number): WordRange {
    const piece = this.pieceOf(w);
    const limit = Math.max(HEAD_WORDS, Math.floor(prevWords * RAMP));
    if (piece.last - w + 1 <= limit) return { first: w, last: piece.last };
    // corte na última pontuação boa da segunda metade do limite, se houver
    const end = w + limit - 1;
    for (let p = end; p >= w + Math.ceil(limit / 2) - 1; p--) {
      if (piece.last - p >= MIN_PIECE_WORDS && SOFT_CUT.test(this.wordText(p))) return { first: w, last: p };
    }
    return this.shapeCut(w, end, piece.last);
  }

  /** Não deixa sobrar menos de MIN_PIECE_WORDS na peça depois de `end`. */
  private shapeCut(w: number, end: number, pieceLast: number): WordRange {
    let last = end;
    if (pieceLast - last < MIN_PIECE_WORDS && pieceLast > last) last = Math.max(w + MIN_PIECE_WORDS - 1, pieceLast - MIN_PIECE_WORDS);
    return { first: w, last: Math.min(last, pieceLast) };
  }

  /** Silêncio agendado antes do trecho que começa em `nextFirst`, vindo de um que terminou em `prevLast`. */
  gapBefore(prevLast: number, nextFirst: number): number {
    const a = this.model.words[prevLast];
    const b = this.model.words[nextFirst];
    if (!a || !b || a.sentence === b.sentence) return 0;
    return a.block === b.block ? SENTENCE_GAP_S : BLOCK_GAP_S;
  }

  /** O texto do trecho e as palavras dele, em offsets desse texto (o pedido ao Worker). */
  request(range: WordRange): { text: string; words: Array<{ start: number; end: number }> } {
    const words = this.model.words;
    const base = words[range.first].start;
    const block = this.model.blocks[words[range.first].block].text;
    const text = block.slice(base, words[range.last].end);
    const spans: Array<{ start: number; end: number }> = [];
    for (let i = range.first; i <= range.last; i++) spans.push({ start: words[i].start - base, end: words[i].end - base });
    return { text, words: spans };
  }
}

// ---------------------------------------------------------------- cache

export interface CachedChunk {
  voice: NeuralVoiceId;
  rate: number;
  first: number;
  last: number;
  pcm: Float32Array;
  sampleRate: number;
  /** s, um por palavra do trecho (first..last). */
  starts: number[];
  ends: number[];
  duration: number;
  rms: number;
  peak: number;
}

export function chunkKey(voice: NeuralVoiceId, rate: number, first: number, last: number): string {
  return `${voice}|${rate}|${first}-${last}`;
}

/** LRU do áudio gerado, por chave; o teto é em bytes de PCM. */
export class ChunkCache {
  private map = new Map<string, CachedChunk>();
  private bytes = 0;
  private max: number;

  constructor(maxBytes = CACHE_MAX_BYTES) {
    this.max = maxBytes;
  }

  get size(): number {
    return this.map.size;
  }

  get totalBytes(): number {
    return this.bytes;
  }

  put(entry: CachedChunk): void {
    const key = chunkKey(entry.voice, entry.rate, entry.first, entry.last);
    const old = this.map.get(key);
    if (old) {
      this.map.delete(key);
      this.bytes -= old.pcm.byteLength;
    }
    this.map.set(key, entry);
    this.bytes += entry.pcm.byteLength;
    for (const [k, e] of this.map) {
      if (this.bytes <= this.max || k === key) break;
      this.map.delete(k);
      this.bytes -= e.pcm.byteLength;
    }
  }

  private touch(key: string, e: CachedChunk): CachedChunk {
    this.map.delete(key);
    this.map.set(key, e);
    return e;
  }

  get(voice: NeuralVoiceId, rate: number, first: number, last: number): CachedChunk | null {
    const key = chunkKey(voice, rate, first, last);
    const e = this.map.get(key);
    return e ? this.touch(key, e) : null;
  }

  /** O trecho que contém a palavra `w` e vai mais longe depois dela. */
  containing(voice: NeuralVoiceId, rate: number, w: number): CachedChunk | null {
    let best: CachedChunk | null = null;
    for (const e of this.map.values()) {
      if (e.voice !== voice || e.rate !== rate || w < e.first || w > e.last) continue;
      if (!best || e.last > best.last) best = e;
    }
    return best ? this.touch(chunkKey(voice, rate, best.first, best.last), best) : null;
  }

  /** O trecho que começa na palavra `w` (o mais longo). */
  startingAt(voice: NeuralVoiceId, rate: number, w: number): CachedChunk | null {
    let best: CachedChunk | null = null;
    for (const e of this.map.values()) {
      if (e.voice !== voice || e.rate !== rate || e.first !== w) continue;
      if (!best || e.last > best.last) best = e;
    }
    return best ? this.touch(chunkKey(voice, rate, best.first, best.last), best) : null;
  }

  clear(): void {
    this.map.clear();
    this.bytes = 0;
  }
}
