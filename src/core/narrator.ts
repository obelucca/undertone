// Narrador: fala o modelo de leitura com a Web Speech API, uma Sentence por utterance, e avisa
// qual palavra está sendo falada (pelo boundary da voz ou, quando a voz não manda, por estimativa).
import type { NarratorApi, NarratorEvents, ReadingModel, Sentence } from './types.ts';

export const CHARS_PER_SECOND = 14.5;
export const BLOCK_PAUSE_MS = 300;
export const JUMP_DELAY_MS = 140;
export const ESTIMATE_TICK_MS = 60;
/** Vigia de fala travada: dispara após duração estimada × fator + folga (as vozes Google cortam ~15 s sem onend). */
export const WATCHDOG_FACTOR = 1.6;
export const WATCHDOG_SLACK_MS = 3000;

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

export class Narrator implements NarratorApi {
  current = 0;
  playing = false;

  private model: ReadingModel;
  private events: NarratorEvents;
  private synth: SpeechSynthesis | null;
  private Utterance: typeof SpeechSynthesisUtterance | null;

  private rate = 1;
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

  setVoice(voice: SpeechSynthesisVoice | null): void {
    if (this.destroyed || voice === this.voice) return;
    this.voice = voice;
    if (this.playing) this.restart();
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

  /** Arma (ou rearma) o vigia da utterance `gen`; se disparar sem onend, segue da palavra seguinte. */
  private armWatchdog(gen: number, sIndex: number, chars: number, rate: number): void {
    this.stopWatchdog();
    const ms = (chars / (CHARS_PER_SECOND * rate)) * 1000 * WATCHDOG_FACTOR + WATCHDOG_SLACK_MS;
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

    const u = new Utterance(text);
    u.rate = rate;
    if (this.voice) {
      u.voice = this.voice;
      u.lang = this.voice.lang;
    } else {
      u.lang = this.model.lang;
    }

    u.onstart = () => {
      if (gen !== this.gen) return;
      this.armWatchdog(gen, sIndex, text.length, rate);
      if (this.reliable.has(key)) return;
      const startedAt = Date.now();
      this.stopEstimate();
      this.estimateTimer = setInterval(() => {
        if (gen !== this.gen) return;
        const elapsed = (Date.now() - startedAt) / 1000;
        const idx = this.wordAt(sentence, base + elapsed * CHARS_PER_SECOND * rate);
        if (idx > this.current) this.setWord(idx);
      }, ESTIMATE_TICK_MS);
    };
    u.onboundary = (e: SpeechSynthesisEvent) => {
      if (gen !== this.gen || e.name !== 'word') return;
      this.reliable.add(key);
      this.stopEstimate();
      this.setWord(this.wordAt(sentence, base + e.charIndex));
    };
    u.onend = () => {
      if (gen !== this.gen) return;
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
    this.armWatchdog(gen, sIndex, text.length, rate);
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
