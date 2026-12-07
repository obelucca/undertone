// Contratos entre os módulos do Undertone. Cada módulo implementa a sua parte contra estes
// tipos; mudar um contrato é decisão de coordenação, não de quem implementa um lado só.

// ---------------------------------------------------------------- artigo

/** Artigo extraído da página pelo Readability. */
export interface Article {
  /** Gerado ao guardar; vazio enquanto não foi guardado. */
  id: string;
  url: string;
  title: string;
  byline: string | null;
  siteName: string | null;
  /** Idioma declarado pela página (ex.: "en", "en-US"), quando houver. */
  lang: string | null;
  /** HTML limpo do Readability. Nunca vai para o DOM como HTML: só se lê o texto e as imagens. */
  contentHtml: string;
  savedAt: number;
}

export type ExtractResult = { ok: true; article: Article } | { ok: false; error: string };

// ---------------------------------------------------------------- modelo de leitura

export type BlockKind = 'title' | 'heading' | 'paragraph' | 'item' | 'quote' | 'caption' | 'code' | 'image';

/**
 * Um bloco do texto. Offsets de frase e palavra são relativos a `text` do bloco.
 * Blocos não falados (caption, code, image) têm sentenceCount = wordCount = 0.
 */
export interface Block {
  kind: BlockKind;
  /** 2–4 para heading; 1 para title; 0 nos demais. */
  level: number;
  /** Texto com espaços normalizados (um espaço, sem nas pontas). Em code, o texto original. */
  text: string;
  /** Só em image: URL absoluta http(s). */
  src: string | null;
  alt: string;
  spoken: boolean;
  firstSentence: number;
  sentenceCount: number;
  firstWord: number;
  wordCount: number;
}

/** Unidade de fala: uma frase, ou um pedaço de frase longa (no máximo ~180 caracteres). */
export interface Sentence {
  block: number;
  /** offset inicial em blocks[block].text */
  start: number;
  /** offset final (exclusivo), sem espaço no fim */
  end: number;
  firstWord: number;
  lastWord: number;
}

export interface Word {
  block: number;
  sentence: number;
  start: number;
  end: number;
}

export interface ReadingModel {
  /** Idioma usado na segmentação e na escolha de voz (ex.: "en"). */
  lang: string;
  blocks: Block[];
  sentences: Sentence[];
  words: Word[];
}

/** Elementos criados pelo render, indexados como no modelo. */
export interface RenderedArticle {
  /** Um por bloco (inclusive os não falados), na ordem do modelo. */
  blockEls: HTMLElement[];
  sentenceEls: HTMLElement[];
  /** span.ut-w com data-w = índice global da palavra */
  wordEls: HTMLElement[];
}

// ---------------------------------------------------------------- narrador (voz)

export interface NarratorEvents {
  /** A palavra atual mudou (pela voz, pela estimativa ou por um salto). */
  onWord(index: number): void;
  onPlayState(playing: boolean): void;
  /** Chegou ao fim do artigo. */
  onEnd(): void;
  /** Mensagem curta para a pessoa (erro da voz, sem voz no idioma etc.). */
  onNotice(message: string): void;
}

export interface NarratorApi {
  readonly current: number;
  readonly playing: boolean;
  play(): void;
  pause(): void;
  toggle(): void;
  /** Vai para a palavra i. Se estiver tocando, continua dali; se play=true, começa a tocar. */
  jumpTo(index: number, play?: boolean): void;
  backWord(): void;
  forwardWord(): void;
  /** Volta ao início da frase atual; se já está no começo dela, à frase anterior. */
  backSentence(): void;
  forwardSentence(): void;
  setRate(rate: number): void;
  setVoice(voice: SpeechSynthesisVoice | null): void;
  /** Volume da voz, 0–1. Tocando, recomeça da palavra atual com o volume novo (como setRate). */
  setVolume(volume: number): void;
  destroy(): void;
}

// ---------------------------------------------------------------- som ambiente

export type SoundId = 'chuva' | 'lareira' | 'ondas' | 'vento' | 'riacho' | 'floresta';

export interface AmbienceApi {
  /** Cria/retoma o AudioContext. Só funciona dentro de um gesto da pessoa (clique, tecla). */
  start(): Promise<void>;
  /** O som que toca (um só), ou null para nenhum. Trocar faz crossfade: o velho sai, o novo entra. */
  setSound(id: SoundId | null): void;
  /** Volume do som ambiente, 0–100 (posição do controle; a curva de ganho está em sounds.ts). */
  setVolume(volume: number): void;
  /** Abaixa o fundo enquanto a voz fala. */
  duck(on: boolean): void;
  destroy(): void;
}

// ---------------------------------------------------------------- preferências

export type ThemeId = 'papel' | 'sepia' | 'cinza' | 'noite';
export type FontId = 'literata' | 'atkinson' | 'georgia';

export interface Settings {
  theme: ThemeId;
  font: FontId;
  /** px do texto base */
  size: number;
  lineHeight: number;
  /** px da largura máxima da coluna */
  width: number;
  /** modo foco: parágrafo atual grande, os outros apagados, karaokê */
  focus: boolean;
  rate: number;
  voiceURI: string | null;
  /** 0–100, volume da voz (a utterance recebe voiceVolume/100). */
  voiceVolume: number;
  /** Som ambiente escolhido (um só), ou null: sem som. */
  sound: SoundId | null;
  /** 0–100, volume do som ambiente (posição do controle; a curva de ganho está em sounds.ts). */
  soundVolume: number;
}

// ---------------------------------------------------------------- mensagens (popup/página → background)

export type Message = { type: 'open-reader'; tabId: number };

export type MessageResult = { ok: true } | { ok: false; error: string };
