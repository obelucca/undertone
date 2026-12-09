// Fonemas en-us pelo phonemizer.js (espeak-ng compilado para JS; licença em THIRD_PARTY.md). O espeak
// descarta a pontuação, então o texto é partido nela, cada parte de texto é fonemizada sozinha e a
// pontuação volta no lugar (é o `preserve_punctuation` do kittentts, e o `phon()` do experimento E0).
// Compartilhado pelo Kitten e pelo Piper (N3), via align.ts.
import { phonemize } from 'phonemizer';

/** Texto → fonemas (as frases que o espeak devolve, juntas por espaço). Injetável nos testes. */
export type Phonemize = (text: string) => Promise<string>;

/** O espeak-ng en-us do pacote. A primeira chamada inicializa o espeak (~0,3 s no Node). */
export const phonemizeEnUs: Phonemize = async (text) => (await phonemize(text, 'en-us')).join(' ');

/** O espeak-ng numa voz qualquer (o Piper usa a do `espeak.voice` do .onnx.json dele). */
export function phonemizerFor(voice: string): Phonemize {
  return async (text) => (await phonemize(text, voice)).join(' ');
}

/** A pontuação onde o texto é partido, com o espaço em volta (a mesma do phon() do E0). */
export const PUNCTUATION_RUN = /\s*[;:,.!?—…"()]+\s*/g;

export interface TextPart {
  kind: 'text' | 'punct';
  /** offsets no texto (fim exclusivo) */
  start: number;
  end: number;
}

/** O texto em partes alternadas de texto e de pontuação, cobrindo tudo, sem partes vazias. */
export function splitPunctuation(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let pos = 0;
  for (const m of text.matchAll(PUNCTUATION_RUN)) {
    const at = m.index ?? 0;
    if (at > pos) parts.push({ kind: 'text', start: pos, end: at });
    parts.push({ kind: 'punct', start: at, end: at + m[0].length });
    pos = at + m[0].length;
  }
  if (pos < text.length) parts.push({ kind: 'text', start: pos, end: text.length });
  return parts;
}

/** As palavras fonéticas de uma saída do espeak (separadas por espaço). */
export function phoneticWords(phonemes: string): string[] {
  return phonemes.split(/\s+/).filter(Boolean);
}
