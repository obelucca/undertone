// STUB do P0 — o pacote P1 (texto) substitui por completo. Assinaturas finais.
// O stub faz um bloco por <p>, uma frase por bloco e palavras por /\S+/: só para a tela funcionar.
import type { Article, Block, ReadingModel, Sentence, Word } from './types.ts';

export const MAX_SENTENCE_CHARS = 180;

export function normalizeSpace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Usa o DOMParser global (nos testes, o do linkedom). */
export function buildModel(article: Article): ReadingModel {
  const doc = new DOMParser().parseFromString(article.contentHtml, 'text/html');
  const texts = [normalizeSpace(article.title), ...Array.from(doc.querySelectorAll('p'), (p) => normalizeSpace(p.textContent ?? ''))];
  const blocks: Block[] = [];
  const sentences: Sentence[] = [];
  const words: Word[] = [];
  texts.forEach((text, i) => {
    if (!text) return;
    const b = blocks.length;
    const firstWord = words.length;
    for (const m of text.matchAll(/\S+/g)) {
      words.push({ block: b, sentence: sentences.length, start: m.index, end: m.index + m[0].length });
    }
    sentences.push({ block: b, start: 0, end: text.length, firstWord, lastWord: words.length - 1 });
    blocks.push({
      kind: i === 0 ? 'title' : 'paragraph', level: i === 0 ? 1 : 0, text, src: null, alt: '', spoken: true,
      firstSentence: sentences.length - 1, sentenceCount: 1, firstWord, wordCount: words.length - firstWord,
    });
  });
  return { lang: 'en', blocks, sentences, words };
}
