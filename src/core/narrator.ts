// STUB do P0 — o pacote P2 (voz) substitui por completo. Assinaturas finais.
// O stub não fala: só mantém a palavra atual e emite os eventos de estado.
import type { NarratorApi, NarratorEvents, ReadingModel } from './types.ts';

export const CHARS_PER_SECOND = 14.5;
export const BLOCK_PAUSE_MS = 300;
export const JUMP_DELAY_MS = 140;
export const ESTIMATE_TICK_MS = 60;

/** Só para teste: injeta um speechSynthesis falso. As globais se leem na chamada, nunca no import. */
export interface NarratorDeps {
  synth?: SpeechSynthesis;
  Utterance?: typeof SpeechSynthesisUtterance;
}

export class Narrator implements NarratorApi {
  current = 0;
  playing = false;
  private model: ReadingModel;
  private events: NarratorEvents;

  constructor(model: ReadingModel, events: NarratorEvents, _deps?: NarratorDeps) {
    this.model = model;
    this.events = events;
  }

  play(): void { this.playing = true; this.events.onPlayState(true); }
  pause(): void { this.playing = false; this.events.onPlayState(false); }
  toggle(): void { if (this.playing) this.pause(); else this.play(); }
  jumpTo(index: number, play?: boolean): void {
    this.current = Math.max(0, Math.min(index, this.model.words.length - 1));
    this.events.onWord(this.current);
    if (play && !this.playing) this.play();
  }
  backWord(): void { this.jumpTo(this.current - 1); }
  forwardWord(): void { this.jumpTo(this.current + 1); }
  backSentence(): void { this.jumpTo(this.current - 1); }
  forwardSentence(): void { this.jumpTo(this.current + 1); }
  setRate(_rate: number): void {}
  setVoice(_voice: SpeechSynthesisVoice | null): void {}
  destroy(): void { this.playing = false; }
}

export function loadVoices(synth?: SpeechSynthesis): Promise<SpeechSynthesisVoice[]> {
  return Promise.resolve((synth ?? globalThis.speechSynthesis)?.getVoices() ?? []);
}

export function sortVoices(voices: readonly SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice[] {
  const primary = lang.toLowerCase().split(/[-_]/)[0];
  return voices.filter((v) => v.lang.toLowerCase().replace('_', '-').split('-')[0] === primary);
}
