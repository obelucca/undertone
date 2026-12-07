// Narrador: fala o modelo de leitura com a Web Speech API, uma Sentence por utterance, e avisa
// qual palavra está sendo falada (pelo boundary da voz ou, quando a voz não manda, por estimativa
// com peso de fala por palavra e velocidade calibrada por voz).
import type { NarratorCore, NarratorEvents, ReadingModel, Sentence } from './types.ts';

/** Velocidade antiga, em caracteres por segundo a 1×: ainda mede o vigia e calibra `DEFAULT_SPEED`. */
export const CHARS_PER_SECOND = 14.5;
export const BLOCK_PAUSE_MS = 300;
export const JUMP_DELAY_MS = 140;
export const ESTIMATE_TICK_MS = 60;
/** Vigia de fala travada: dispara após duração estimada × fator + folga (as vozes Google cortam ~15 s sem onend). */
export const WATCHDOG_FACTOR = 1.6;
export const WATCHDOG_SLACK_MS = 3000;


// ------------------------------------------------------------ peso de fala por palavra
// A estimativa (vozes sem boundary) não anda por caracteres: anda por "unidades de fala", que
// somam sílabas estimadas, um pouco do tamanho da palavra e a pausa da pontuação depois dela.

/** Custo de cada letra ou dígito, por cima das sílabas (encontro consonantal também demora). */
export const LETTER_COST = 0.1;
/** Sílabas por dígito de um número ("2024" ≈ "twenty twenty-four"). */
export const DIGIT_SYLLABLES = 1.25;
/** Pausa depois de vírgula, ponto-e-vírgula, dois-pontos, travessão ou parêntese. */
export const PAUSE_SHORT = 1;
/** Pausa depois de ponto, interrogação, exclamação ou reticências no meio da frase. */
export const PAUSE_LONG = 2;
/**
 * Unidades de fala por segundo a 1× para voz ainda sem calibração. Vem de 14,5 caracteres/s aplicado
 * ao texto típico do teste ("o padrão equivale a 14,5 caracteres/s"): a primeira frase não piora.
 */
export const DEFAULT_SPEED = 5.2;
/** Peso da medida nova na média móvel, depois das três primeiras (que fazem média simples). */
export const SPEED_EMA_ALPHA = 0.3;
/** Frase curta demais não ensina: o começo e o fim pesam mais que a velocidade. */
export const MIN_CALIBRATION_WEIGHT = 12;
export const MIN_CALIBRATION_MS = 1500;
/** Medida fora de [atual ÷ 2, atual × 2] é descartada (fim antecipado, aba congelada, voz travada). */
export const SPEED_SANITY = 2;

export interface WordSpan {
  start: number;
  end: number;
}

export interface WordWeight {
  /** Custo de falar a palavra. */
  speech: number;
  /** Pausa depois dela, pela pontuação até a palavra seguinte (ou até o fim do texto). */
  pause: number;
}

const ALNUM = /[\p{L}\p{N}]/u;

/** Sílabas de um trecho só de letras (inglês: grupos de vogais, com os mudos mais comuns). */
function letterSyllables(run: string, spellAcronyms: boolean): number {
  // NFD separa o acento da letra; o filtro de letras tira o acento e o apóstrofo.
  const plain = run.normalize('NFD').replace(/[^\p{L}]/gu, '');
  if (!plain) return 0;
  // Sigla curta em maiúsculas se soletra: IBM, USA, AI. O W vale três ("double-u").
  if (spellAcronyms && plain.length >= 2 && plain.length <= 4 && plain === plain.toUpperCase() && plain !== plain.toLowerCase()) {
    let n = 0;
    for (const c of plain) n += c === 'W' ? 3 : 1;
    return n;
  }
  const w = plain.toLowerCase();
  let n = (w.match(/[aeiouy]+/g) ?? []).length;
  if (n > 1 && /[^aeiouy]e$/.test(w) && !/[^aeiouy]le$/.test(w)) n--; // brave, make (não table)
  if (n > 1 && /[^aeioutd]ed$/.test(w)) n--; // jumped, played (não wanted)
  if (n > 1 && /[^aeiouysxzhgc]es$/.test(w)) n--; // makes, times (não boxes, pages)
  return Math.max(1, n);
}

/** Sílabas estimadas de uma palavra (letras e números); no mínimo 1. */
export function syllables(word: string, spellAcronyms = true): number {
  let n = 0;
  for (const m of word.matchAll(/(\p{N}+)|([\p{L}'’]+)/gu)) {
    if (m[1]) n += Math.max(1, m[1].length * DIGIT_SYLLABLES);
    else n += letterSyllables(m[2], spellAcronyms);
  }
  return Math.max(1, n);
}

/** Pausa pela pontuação entre o fim de uma palavra e o começo da próxima. */
function pauseOf(gap: string, core: string): number {
  if (/[.!?…]/.test(gap)) {
    // Abreviação com ponto dentro ("e.g.", "U.S."): o ponto final dela não é fim de frase.
    const abbreviation = /^\.[\s"'”’)]*$/.test(gap) && core.includes('.');
    if (!abbreviation) return PAUSE_LONG;
  }
  // Hífen colado ("well-known") não pausa; solto (" - ") ou duplo ("--") faz as vezes de travessão.
  if (/[,;:—–()[\]]/.test(gap) || /\s-+|-+\s/.test(gap) || gap.includes('--')) return PAUSE_SHORT;
  return 0;
}

/**
 * Peso de fala de cada palavra do texto de uma utterance. `spans` são as palavras do modelo em
 * offsets do próprio `text` (podem trazer pontuação colada; o núcleo é do primeiro ao último
 * caractere de letra ou dígito).
 */
export function wordWeights(text: string, spans: readonly WordSpan[]): WordWeight[] {
  // Frase toda em maiúsculas é título gritado, não sigla: não soletra.
  const spell = /\p{Ll}/u.test(text);
  const cores = spans.map((s) => {
    let a = s.start;
    let b = s.end;
    while (a < b && !ALNUM.test(text[a])) a++;
    while (b > a && !ALNUM.test(text[b - 1])) b--;
    return a < b ? [a, b] : [s.start, s.start];
  });
  return cores.map(([a, b], i) => {
    const core = text.slice(a, b);
    const letters = (core.match(/[\p{L}\p{N}]/gu) ?? []).length;
    const next = i + 1 < cores.length ? cores[i + 1][0] : text.length;
    return {
      speech: syllables(core, spell) + LETTER_COST * letters,
      pause: pauseOf(text.slice(b, Math.max(b, next)), core),
    };
  });
}

/** Onde cada palavra começa, em unidades de fala, e o total falado (sem a pausa depois da última). */
export function weightTiming(weights: readonly WordWeight[]): { onsets: number[]; total: number } {
  const onsets: number[] = [];
  let at = 0;
  for (const w of weights) {
    onsets.push(at);
    at += w.speech + w.pause;
  }
  const last = weights[weights.length - 1];
  return { onsets, total: last ? at - last.pause : 0 };
}

/** Índice da última palavra com início <= `units` (0 se nenhuma). */
export function wordAtUnits(onsets: readonly number[], units: number): number {
  let found = 0;
  for (let i = 0; i < onsets.length; i++) {
    if (onsets[i] <= units) found = i;
    else break;
  }
  return found;
}

/** Só para teste: injeta um speechSynthesis falso. As globais se leem na chamada, nunca no import. */
export interface NarratorDeps {
  synth?: SpeechSynthesis;
  Utterance?: typeof SpeechSynthesisUtterance;
}

type Timer = ReturnType<typeof setTimeout>;
type Interval = ReturnType<typeof setInterval>;

const VOICES_TIMEOUT_MS = 1500;
const NO_VOICE = 'Este navegador não tem voz para ler o texto.';

function noticeFor(error: string): string {
  if (error === 'not-allowed') {
    return 'O navegador não deixou a voz começar sozinha. Toque em play para ouvir.';
  }
  if (error === 'language-unavailable' || error === 'voice-unavailable') {
    return 'Esta voz não está disponível agora. Escolha outra na aba Som.';
  }
  return 'A voz parou por um erro do navegador. Toque em play para tentar de novo.';
}

export class Narrator implements NarratorCore {
  current = 0;
  playing = false;

  private model: ReadingModel;
  private events: NarratorEvents;
  private synth: SpeechSynthesis | null;
  private Utterance: typeof SpeechSynthesisUtterance | null;

  private rate = 1;
  /** Volume da voz, 0–1 (utterance.volume). */
  private volume = 1;
  private voice: SpeechSynthesisVoice | null = null;
  /** Sobe a cada fala nova ou parada: evento de utterance de geração velha é ignorado. */
  private gen = 0;
  /** Referência forte à utterance em curso (o Chrome perde eventos de utterance coletada pelo GC). */
  private utterance: SpeechSynthesisUtterance | null = null;
  private jumpTimer: Timer | null = null;
  private blockTimer: Timer | null = null;
  private estimateTimer: Interval | null = null;
  private watchdogTimer: Timer | null = null;
  /** Vozes que já mandaram boundary de palavra (chave: voiceURI, ou 'default:' + lang). */
  private reliable = new Set<string>();
  /**
   * Velocidade aprendida das vozes sem boundary, em unidades de fala por segundo a 1× (mesma chave).
   * Só em memória: some com o narrador.
   */
  private speeds = new Map<string, { speed: number; samples: number }>();
  /** Chegou ao fim: o próximo play() recomeça da palavra 0. */
  private ended = false;
  private destroyed = false;

  constructor(model: ReadingModel, events: NarratorEvents, deps?: NarratorDeps) {
    this.model = model;
    this.events = events;
    this.synth = deps?.synth ?? globalThis.speechSynthesis ?? null;
    this.Utterance = deps?.Utterance ?? globalThis.SpeechSynthesisUtterance ?? null;
  }

  play(): void {
    if (this.destroyed || this.playing || this.model.words.length === 0) return;
    if (!this.synth || !this.Utterance) {
      this.events.onNotice(NO_VOICE);
      return;
    }
    if (this.ended) {
      this.ended = false;
      this.current = 0;
      this.events.onWord(0);
    }
    this.playing = true;
    this.events.onPlayState(true);
    this.speakFrom(this.current);
  }

  pause(): void {
    if (this.destroyed || !this.playing) return;
    this.stopSpeech();
    this.playing = false;
    this.events.onPlayState(false);
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  jumpTo(index: number, play?: boolean): void {
    if (this.destroyed || this.model.words.length === 0) return;
    this.ended = false;
    this.current = this.clamp(index);
    this.events.onWord(this.current);
    if (play && !this.playing) {
      if (!this.synth || !this.Utterance) {
        this.events.onNotice(NO_VOICE);
        return;
      }
      this.playing = true;
      this.events.onPlayState(true);
    }
    if (this.playing) this.restart();
  }

  backWord(): void {
    this.go(this.current - 1);
  }

  forwardWord(): void {
    this.go(this.current + 1);
  }

  backSentence(): void {
    const s = this.sentenceOf(this.current);
    if (!s) return;
    if (this.current - s.sentence.firstWord > 1) {
      this.go(s.sentence.firstWord);
      return;
    }
    const prev = this.model.sentences[s.index - 1];
    this.go(prev ? prev.firstWord : s.sentence.firstWord);
  }

  forwardSentence(): void {
    const s = this.sentenceOf(this.current);
    if (!s) return;
    const next = this.model.sentences[s.index + 1];
    if (next) this.go(next.firstWord);
  }

  setRate(rate: number): void {
    if (this.destroyed || !(rate > 0) || rate === this.rate) return;
    this.rate = rate;
    if (this.playing) this.restart();
  }

  /** Voz do navegador (não é a VoiceSelection da fachada: esta classe é o motor Web Speech). */
  setVoice(voice: SpeechSynthesisVoice | null): void {
    if (this.destroyed || voice === this.voice) return;
    this.voice = voice;
    if (this.playing) this.restart();
  }

  /**
   * Volume da voz (0–1; fora da faixa vem para dentro). A Web Speech API não muda o volume de uma
   * utterance que já está falando: tocando, recomeça da palavra atual, como a troca de velocidade (o
   * atraso do restart junta os passos de quem arrasta o controle numa retomada só).
   */
  setVolume(volume: number): void {
    if (this.destroyed || !Number.isFinite(volume)) return;
    const v = Math.max(0, Math.min(1, volume));
    if (v === this.volume) return;
    this.volume = v;
    if (this.playing) this.restart();
  }

  /**
   * Velocidade que a estimativa usa para a voz `key` (voiceURI, ou 'default:' + lang), em unidades
   * de fala por segundo a 1×: a aprendida, ou `DEFAULT_SPEED`. Para diagnóstico e teste.
   */
  speedFor(key: string): number {
    return this.speeds.get(key)?.speed ?? DEFAULT_SPEED;
  }

  /** Para tudo sem emitir evento; depois disso o narrador não faz mais nada. */
  destroy(): void {
    if (this.destroyed) return;
    this.stopSpeech();
    this.playing = false;
    this.destroyed = true;
  }

  // ------------------------------------------------------------ internos

  private clamp(index: number): number {
    if (!Number.isFinite(index)) return this.current;
    return Math.max(0, Math.min(Math.trunc(index), this.model.words.length - 1));
  }

  /** Salto de navegação (palavra/frase): nas pontas, sem efeito. */
  private go(index: number): void {
    if (this.destroyed || this.model.words.length === 0) return;
    const target = this.clamp(index);
    if (target === this.current) return;
    this.jumpTo(target);
  }

  private sentenceOf(wordIndex: number): { index: number; sentence: Sentence } | null {
    const w = this.model.words[wordIndex];
    if (!w) return null;
    const sentence = this.model.sentences[w.sentence];
    return sentence ? { index: w.sentence, sentence } : null;
  }

  private voiceKey(): string {
    return this.voice ? this.voice.voiceURI : 'default:' + this.model.lang;
  }

  /** Cancela a fala e todos os timers; eventos da utterance cancelada passam a ser ignorados. */
  private stopSpeech(): void {
    this.gen++;
    if (this.jumpTimer !== null) clearTimeout(this.jumpTimer);
    if (this.blockTimer !== null) clearTimeout(this.blockTimer);
    this.jumpTimer = null;
    this.blockTimer = null;
    this.stopEstimate();
    this.stopWatchdog();
    if (this.utterance) {
      this.utterance = null;
      this.synth?.cancel();
    }
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer !== null) clearTimeout(this.watchdogTimer);
    this.watchdogTimer = null;
  }

  /**
   * Arma (ou rearma) o vigia da utterance `gen`; se disparar sem onend, segue da palavra seguinte.
   * Voz que se mostrou mais lenta que o padrão alonga o prazo na mesma proporção; voz mais rápida não
   * encurta (cortar fala boa é pior que demorar a destravar).
   */
  private armWatchdog(gen: number, sIndex: number, chars: number, rate: number, key: string): void {
    this.stopWatchdog();
    const slow = Math.min(1, this.speedFor(key) / DEFAULT_SPEED);
    const ms = (chars / (CHARS_PER_SECOND * rate * slow)) * 1000 * WATCHDOG_FACTOR + WATCHDOG_SLACK_MS;
    this.watchdogTimer = setTimeout(() => {
      this.watchdogTimer = null;
      if (gen !== this.gen || !this.playing) return;
      const sentence = this.model.sentences[sIndex];
      const word = this.current;
      this.stopSpeech();
      if (word < sentence.lastWord) {
        this.setWord(word + 1);
        this.speakFrom(word + 1);
      } else {
        this.next(sIndex);
      }
    }, ms);
  }

  private stopEstimate(): void {
    if (this.estimateTimer !== null) clearInterval(this.estimateTimer);
    this.estimateTimer = null;
  }

  /** Recomeço depois de um salto: o atraso absorve cliques repetidos. */
  private restart(): void {
    this.stopSpeech();
    const gen = this.gen;
    this.jumpTimer = setTimeout(() => {
      this.jumpTimer = null;
      if (gen !== this.gen || !this.playing) return;
      this.speakFrom(this.current);
    }, JUMP_DELAY_MS);
  }

  /**
   * Aprende com uma utterance que tocou inteira, sem boundary: `weight` unidades em `seconds` a
   * `rate`. As três primeiras medidas fazem média simples (a primeira já substitui o padrão), depois
   * média móvel. Frase curta, duração curta e medida absurda não entram.
   */
  private learnSpeed(key: string, weight: number, seconds: number, rate: number): void {
    if (weight < MIN_CALIBRATION_WEIGHT || seconds * 1000 < MIN_CALIBRATION_MS) return;
    const measured = weight / seconds / rate;
    const prev = this.speeds.get(key);
    const current = prev?.speed ?? DEFAULT_SPEED;
    if (!(measured >= current / SPEED_SANITY && measured <= current * SPEED_SANITY)) return;
    const samples = (prev?.samples ?? 0) + 1;
    const alpha = Math.max(SPEED_EMA_ALPHA, 1 / samples);
    this.speeds.set(key, { speed: current + alpha * (measured - current), samples });
  }

  private setWord(index: number): void {
    if (index === this.current) return;
    this.current = index;
    this.events.onWord(index);
  }

  /** Última palavra da frase com start <= pos (offset no texto do bloco). */
  private wordAt(sentence: Sentence, pos: number): number {
    const words = this.model.words;
    let found = sentence.firstWord;
    for (let i = sentence.firstWord; i <= sentence.lastWord; i++) {
      if (words[i].start <= pos) found = i;
      else break;
    }
    return found;
  }

  private speakFrom(wordIndex: number): void {
    const synth = this.synth;
    const Utterance = this.Utterance;
    const s = this.sentenceOf(wordIndex);
    if (!synth || !Utterance || !s) return;
    this.stopSpeech();
    const gen = this.gen;
    const { index: sIndex, sentence } = s;
    const base = this.model.words[wordIndex].start;
    const text = this.model.blocks[sentence.block].text.slice(base, sentence.end);
    const rate = this.rate;
    const key = this.voiceKey();
    const spans: WordSpan[] = [];
    for (let i = wordIndex; i <= sentence.lastWord; i++) {
      const w = this.model.words[i];
      spans.push({ start: w.start - base, end: w.end - base });
    }
    const timing = weightTiming(wordWeights(text, spans));
    /** Hora do onstart enquanto a estimativa vale para esta utterance (null: não estima). */
    let startedAt: number | null = null;

    const u = new Utterance(text);
    u.rate = rate;
    u.volume = this.volume;
    if (this.voice) {
      u.voice = this.voice;
      u.lang = this.voice.lang;
    } else {
      u.lang = this.model.lang;
    }

    u.onstart = () => {
      if (gen !== this.gen) return;
      this.armWatchdog(gen, sIndex, text.length, rate, key);
      if (this.reliable.has(key)) return;
      const t0 = Date.now();
      startedAt = t0;
      // Velocidade lida uma vez por utterance: a calibração só muda entre frases.
      const unitsPerSecond = this.speedFor(key) * rate;
      this.stopEstimate();
      this.estimateTimer = setInterval(() => {
        if (gen !== this.gen) return;
        const elapsed = (Date.now() - t0) / 1000;
        const idx = wordIndex + wordAtUnits(timing.onsets, elapsed * unitsPerSecond);
        if (idx > this.current) this.setWord(idx);
      }, ESTIMATE_TICK_MS);
    };
    u.onboundary = (e: SpeechSynthesisEvent) => {
      if (gen !== this.gen || e.name !== 'word') return;
      this.reliable.add(key);
      startedAt = null;
      this.stopEstimate();
      this.setWord(this.wordAt(sentence, base + e.charIndex));
    };
    u.onend = () => {
      if (gen !== this.gen) return;
      // Só chega aqui a utterance que terminou sozinha: cancel, salto, troca de velocidade ou voz,
      // erro e vigia sobem `gen` antes, e o onend delas cai no teste acima.
      if (startedAt !== null && !this.reliable.has(key)) {
        this.learnSpeed(key, timing.total, (Date.now() - startedAt) / 1000, rate);
      }
      this.stopEstimate();
      this.stopWatchdog();
      this.utterance = null;
      this.next(sIndex);
    };
    u.onerror = (e: SpeechSynthesisErrorEvent) => {
      if (gen !== this.gen) return;
      this.stopSpeech();
      this.playing = false;
      this.events.onPlayState(false);
      // Nosso cancel sobe `gen` antes, então 'interrupted' da geração atual veio de fora (site ou
      // navegador): para sem aviso e a palavra atual fica onde estava.
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      this.events.onNotice(noticeFor(e.error));
    };

    this.utterance = u;
    synth.speak(u);
    // Se o onstart não vier, o vigia armado aqui ainda pega a fala que nunca começou.
    this.armWatchdog(gen, sIndex, text.length, rate, key);
  }

  /** A frase sIndex acabou: entra na seguinte (com pausa entre blocos) ou termina. */
  private next(sIndex: number): void {
    const done = this.model.sentences[sIndex];
    const next = this.model.sentences[sIndex + 1];
    if (!next) {
      this.stopSpeech();
      this.playing = false;
      this.ended = true;
      this.events.onPlayState(false);
      this.events.onEnd();
      return;
    }
    this.current = next.firstWord;
    this.events.onWord(next.firstWord);
    if (next.block === done.block) {
      this.speakFrom(next.firstWord);
      return;
    }
    const gen = this.gen;
    this.blockTimer = setTimeout(() => {
      this.blockTimer = null;
      if (gen !== this.gen || !this.playing) return;
      this.speakFrom(this.current);
    }, BLOCK_PAUSE_MS);
  }
}

/** Vozes do navegador: na hora, se já carregaram; senão espera `voiceschanged` por até 1,5 s. */
export function loadVoices(synth?: SpeechSynthesis): Promise<SpeechSynthesisVoice[]> {
  const s = synth ?? globalThis.speechSynthesis;
  if (!s) return Promise.resolve([]);
  const now = s.getVoices();
  if (now.length > 0) return Promise.resolve(now);
  return new Promise((resolve) => {
    let timer: Timer | null = null;
    const finish = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      s.removeEventListener('voiceschanged', onChange);
      resolve(s.getVoices() ?? []);
    };
    const onChange = (): void => {
      if (s.getVoices().length > 0) finish();
    };
    s.addEventListener('voiceschanged', onChange);
    timer = setTimeout(finish, VOICES_TIMEOUT_MS);
  });
}

function normLang(lang: string): string {
  return lang.replace(/_/g, '-').toLowerCase();
}

/** Só as vozes do idioma primário de `lang`: locais primeiro, depois en-US (se inglês), depois nome. */
export function sortVoices(voices: readonly SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice[] {
  const primary = normLang(lang).split('-')[0];
  const preferred = primary === 'en' ? 'en-us' : null;
  const rank = (v: SpeechSynthesisVoice): number =>
    (v.localService ? 0 : 2) + (preferred !== null && normLang(v.lang) === preferred ? 0 : 1);
  return voices
    .filter((v) => normLang(v.lang).split('-')[0] === primary)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
