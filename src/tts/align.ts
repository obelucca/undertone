// Fonemas → palavras, e durações por token → tempo por palavra. Comum ao Kitten (`duration` × 600) e ao
// Piper (/Ceil_output_0 × 256, N3): os dois montam os ids a partir de `alignPhonemes` e devolvem
// `exactTimes` (ou `spreadTimes`, a reserva).
//
// Como cada palavra fonética ganha um dono (por parte de texto entre pontuações, ver phonemes.ts):
// 1. o número de palavras fonéticas da parte bate com o de palavras do modelo nela: 1 para 1;
// 2. não bate: fonemiza cada pedaço de palavra sozinho, só para contar quantas palavras fonéticas ele dá,
//    e agrupa na ordem ("2024" dá 4);
// 3. a contagem também não bate ("of the" junto dá 1, separado dá 2): a entrada daquela parte passa a ser a
//    fonemização palavra por palavra (a prosódia muda pouco e o dono de cada fonema fica certo por construção).
import { phoneticWords, splitPunctuation, type Phonemize } from './phonemes.ts';
import type { TtsWordSpan } from '../core/types.ts';

export type { Phonemize };

export interface WordTimes {
  /** s, um por palavra, já descontado o corte do silêncio inicial. */
  starts: number[];
  ends: number[];
}

/** Como uma parte de texto foi atribuída (diagnóstico e teste). */
export type AlignMode = 'one-to-one' | 'grouped' | 'per-word' | 'no-words';

export interface PhonemeAlignment {
  /** Os fonemas do trecho com a pontuação no lugar: é isto que o motor tokeniza. */
  phonemes: string;
  /** Dono de cada unidade UTF-16 de `phonemes`: índice da palavra no pedido, ou −1 (pontuação, espaço). */
  owners: number[];
  /** Um por parte de texto, na ordem. */
  modes: AlignMode[];
}

/** Pedaço de uma palavra dentro de uma parte de texto (a palavra "3.5" tem dois, um em cada parte). */
interface Fragment {
  word: number;
  text: string;
}

function fragmentsIn(text: string, words: readonly TtsWordSpan[], a: number, b: number): Fragment[] {
  const out: Fragment[] = [];
  words.forEach((w, i) => {
    const s = Math.max(a, w.start);
    const e = Math.min(b, w.end);
    if (e <= s) return;
    const piece = text.slice(s, e).trim();
    if (piece) out.push({ word: i, text: piece });
  });
  return out;
}

type Piece = [phonemes: string, owner: number];

/** Acumula texto e donos lado a lado. */
class Builder {
  text = '';
  owners: number[] = [];
  add(s: string, owner: number): void {
    this.text += s;
    for (let i = 0; i < s.length; i++) this.owners.push(owner);
  }
  /** Separador: um espaço, se já há algo e ainda não termina em espaço. */
  space(): void {
    if (this.text && !this.text.endsWith(' ')) this.add(' ', -1);
  }
}

async function alignPart(text: string, words: readonly TtsWordSpan[], start: number, end: number, phonemize: Phonemize): Promise<{ mode: AlignMode; pieces: Piece[] }> {
  const raw = text.slice(start, end);
  if (!raw.trim()) return { mode: 'no-words', pieces: [] };
  const ph = phoneticWords(await phonemize(raw));
  const frags = fragmentsIn(text, words, start, end);
  if (!frags.length) return { mode: 'no-words', pieces: ph.map((p): Piece => [p, -1]) };
  if (ph.length === frags.length) return { mode: 'one-to-one', pieces: ph.map((p, k): Piece => [p, frags[k].word]) };
  const each = await Promise.all(frags.map(async (f) => phoneticWords(await phonemize(f.text))));
  const total = each.reduce((n, e) => n + e.length, 0);
  const pieces: Piece[] = [];
  if (total === ph.length) {
    let k = 0;
    each.forEach((e, i) => {
      for (let j = 0; j < e.length; j++) pieces.push([ph[k++], frags[i].word]);
    });
    return { mode: 'grouped', pieces };
  }
  each.forEach((e, i) => {
    for (const p of e) pieces.push([p, frags[i].word]);
  });
  return { mode: 'per-word', pieces };
}

/**
 * Fonemas do trecho `text` e o dono de cada caractere. `words` são as palavras do pedido (offsets em
 * `text`, na ordem, sem sobreposição). Palavra só de pontuação fica sem fonema nenhum.
 */
export async function alignPhonemes(text: string, words: readonly TtsWordSpan[], phonemize: Phonemize): Promise<PhonemeAlignment> {
  const parts = splitPunctuation(text);
  // As partes de texto são independentes: fonemiza todas juntas.
  const resolved = await Promise.all(parts.map((part) =>
    part.kind === 'punct' ? null : alignPart(text, words, part.start, part.end, phonemize)));

  const b = new Builder();
  const modes: AlignMode[] = [];
  parts.forEach((part, i) => {
    const r = resolved[i];
    if (!r) {
      // a pontuação como veio, sem o espaço (o tokenizador do motor separa os tokens do jeito dele)
      b.space();
      b.add(text.slice(part.start, part.end).trim(), -1);
      return;
    }
    modes.push(r.mode);
    for (const [p, owner] of r.pieces) {
      b.space();
      b.add(p, owner);
    }
  });
  const phonemes = b.text.trimEnd();
  return { phonemes, owners: b.owners.slice(0, phonemes.length), modes };
}

/**
 * Tempos exatos: `owners[i]` é a palavra dona do token i (−1 = pontuação, pad ou silêncio); `samples[i]` são as
 * amostras do token i (duração × hop). `trimStart` são as amostras cortadas do começo do PCM. Palavra sem
 * token fica com início e fim no fim da anterior (ou no 0).
 */
export function exactTimes(
  owners: readonly number[],
  samples: ArrayLike<number>,
  wordCount: number,
  sampleRate: number,
  trimStart: number,
): WordTimes {
  const first = new Array<number>(wordCount).fill(-1);
  const last = new Array<number>(wordCount).fill(-1);
  const cum = new Array<number>(owners.length + 1);
  cum[0] = 0;
  for (let i = 0; i < owners.length; i++) {
    cum[i + 1] = cum[i] + Number(samples[i] ?? 0);
    const w = owners[i];
    if (w >= 0 && w < wordCount) {
      if (first[w] < 0) first[w] = i;
      last[w] = i;
    }
  }
  const starts: number[] = [];
  const ends: number[] = [];
  let prevEnd = 0;
  for (let w = 0; w < wordCount; w++) {
    if (first[w] < 0) {
      starts.push(prevEnd);
      ends.push(prevEnd);
      continue;
    }
    const s = Math.max(0, (cum[first[w]] - trimStart) / sampleRate);
    const e = Math.max(s, (cum[last[w] + 1] - trimStart) / sampleRate);
    starts.push(s);
    ends.push(e);
    prevEnd = e;
  }
  return { starts, ends };
}

/**
 * Reserva ('spread'): distribui `duration` segundos pelas palavras na proporção dos fonemas de cada uma
 * (nenhuma com fonema: partes iguais).
 */
export function spreadTimes(phonemesPerWord: readonly number[], duration: number): WordTimes {
  const n = phonemesPerWord.length;
  const weights = phonemesPerWord.map((p) => (Number.isFinite(p) && p > 0 ? p : 0));
  let total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) {
    weights.fill(1);
    total = n;
  }
  const d = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const starts: number[] = [];
  const ends: number[] = [];
  let at = 0;
  for (let i = 0; i < n; i++) {
    starts.push((at / total) * d);
    at += weights[i];
    ends.push((at / total) * d);
  }
  return { starts, ends };
}

/** Quantos tokens cada palavra tem (entrada do spreadTimes a partir dos donos dos tokens). */
export function tokensPerWord(owners: readonly number[], wordCount: number): number[] {
  const out = new Array<number>(wordCount).fill(0);
  for (const w of owners) if (w >= 0 && w < wordCount) out[w]++;
  return out;
}
