// Só para teste: modelo de leitura montado à mão e um speechSynthesis falso que registra as
// utterances e dispara os eventos quando o teste mandar.
import type { Block, ReadingModel, Sentence, Word } from './types.ts';

/**
 * Cada item é um bloco: lista de frases (bloco falado, parágrafo) ou `{ code }` (não falado).
 * As frases de um bloco se juntam com um espaço; palavras são sequências de letras/dígitos/apóstrofo
 * (com `glued`, corridas sem espaço: a pontuação fica colada, como no modelo de verdade).
 */
export function buildTestModel(spec: Array<string[] | { code: string }>, lang = 'en', glued = false): ReadingModel {
  const wordRe = glued ? /\S+/g : /[\p{L}\p{N}']+/gu;
  const blocks: Block[] = [];
  const sentences: Sentence[] = [];
  const words: Word[] = [];
  spec.forEach((item, b) => {
    if (!Array.isArray(item)) {
      blocks.push({
        kind: 'code', level: 0, text: item.code, src: null, alt: '', spoken: false,
        firstSentence: sentences.length, sentenceCount: 0, firstWord: words.length, wordCount: 0,
      });
      return;
    }
    const text = item.join(' ');
    const firstSentence = sentences.length;
    const firstWord = words.length;
    let offset = 0;
    for (const s of item) {
      const sIndex = sentences.length;
      const sFirst = words.length;
      for (const m of s.matchAll(wordRe)) {
        const start = offset + (m.index ?? 0);
        words.push({ block: b, sentence: sIndex, start, end: start + m[0].length });
      }
      sentences.push({ block: b, start: offset, end: offset + s.length, firstWord: sFirst, lastWord: words.length - 1 });
      offset += s.length + 1;
    }
    blocks.push({
      kind: 'paragraph', level: 0, text, src: null, alt: '', spoken: true,
      firstSentence, sentenceCount: sentences.length - firstSentence,
      firstWord, wordCount: words.length - firstWord,
    });
  });
  return { lang, blocks, sentences, words };
}

export class FakeUtterance {
  text: string;
  rate = 1;
  volume = 1;
  lang = '';
  voice: unknown = null;
  onstart: ((ev: unknown) => void) | null = null;
  onend: ((ev: unknown) => void) | null = null;
  onerror: ((ev: { error: string }) => void) | null = null;
  onboundary: ((ev: { name: string; charIndex: number }) => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
  start(): void { this.onstart?.({}); }
  end(): void { this.onend?.({}); }
  boundary(charIndex: number, name = 'word'): void { this.onboundary?.({ name, charIndex }); }
  fail(error: string): void { this.onerror?.({ error }); }
}

/** Imita o Chrome: cancel() dispara onerror 'interrupted' na utterance que estava falando. */
export class FakeSynth {
  spoken: FakeUtterance[] = [];
  cancels = 0;
  voices: unknown[] = [];
  private listeners = new Set<() => void>();
  private active: FakeUtterance | null = null;

  speak(u: FakeUtterance): void {
    this.spoken.push(u);
    this.active = u;
  }
  cancel(): void {
    this.cancels++;
    const u = this.active;
    this.active = null;
    u?.fail('interrupted');
    u?.end();
  }
  getVoices(): unknown[] { return this.voices; }
  addEventListener(_type: string, fn: () => void): void { this.listeners.add(fn); }
  removeEventListener(_type: string, fn: () => void): void { this.listeners.delete(fn); }
  fireVoicesChanged(): void { for (const fn of [...this.listeners]) fn(); }
  get listenerCount(): number { return this.listeners.size; }
  get last(): FakeUtterance {
    const u = this.spoken[this.spoken.length - 1];
    if (!u) throw new Error('nenhuma utterance falada');
    return u;
  }
}

export function fakeVoice(name: string, lang: string, localService = true, voiceURI = name): SpeechSynthesisVoice {
  return { name, lang, localService, voiceURI, default: false } as unknown as SpeechSynthesisVoice;
}

export function asDeps(synth: FakeSynth): { synth: SpeechSynthesis; Utterance: typeof SpeechSynthesisUtterance } {
  return {
    synth: synth as unknown as SpeechSynthesis,
    Utterance: FakeUtterance as unknown as typeof SpeechSynthesisUtterance,
  };
}

/** Palavras de um texto como o modelo corta (Intl.Segmenter, só `isWordLike`), em offsets do texto. */
export function wordSpans(text: string, lang = 'en'): Array<{ start: number; end: number }> {
  const seg = new Intl.Segmenter(lang, { granularity: 'word' });
  return [...seg.segment(text)]
    .filter((s) => s.isWordLike)
    .map((s) => ({ start: s.index, end: s.index + s.segment.length }));
}
