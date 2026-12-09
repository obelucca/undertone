// Som ambiente: um som em loop -> fade -> bus -> limitador -> teto de pico -> saída. Um som por vez
// (F9); na troca, o velho faz fade-out enquanto o novo faz fade-in.
import { DECODE_SAMPLE_RATE, FILE_RMS_DBFS, LOUDNESS_TRIM, SoundLoader, soundVolumeGain } from './sounds.ts';
import type { DecodeAudio, FetchBytes, SoundStatus } from './sounds.ts';
import { DEFAULT_SOUND_VOLUME } from './settings.ts';
import type { AmbienceApi, AudioOutApi, SoundId } from './types.ts';

// ---------------------------------------------------------------- níveis (F6, controle único na F9)
//
// A conta, em dBFS RMS na saída:
//
//   saída = arquivo (−26) + 20·log10(trim) + 20·log10(GANHO × (v/100)²) + (falando ? 20·log10(0,7) = −3,1 : 0)
//
// v é o controle "Som ambiente" (0–100) e (v/100)² a curva dele (soundVolumeGain, em sounds.ts).
// GANHO = AMBIENT_NET_GAIN = 2,6 (+8,3 dB) é o ganho líquido do bus com o controle em 100, já contando o
// ganho de compensação que o limitador aplica sozinho (ver LIMITER_MAKEUP):
//
//   padrão (57), voz falando: −26 − 9,8 + 8,3 − 3,1 ≈ −30,6 dBFS
//   padrão (57), voz parada:  −26 − 9,8 + 8,3       ≈ −27,5 dBFS
//   máximo (100), voz parada: −26       + 8,3       ≈ −17,7 dBFS
//
// O padrão 57 é o que soa como o padrão de antes (camada 55 × geral 60 = 0,33 linear; 57² = 0,3249).
// A voz do sistema fica tipicamente entre −20 e −16 dBFS RMS: no padrão o fundo fica 10 a 14 dB
// abaixo dela; no máximo, enquanto ela fala (com o ducking), ≈ −20,8 dBFS, ainda por baixo.
// Na troca de som os dois se cruzam (fade exponencial): no meio, 0,5 + 0,5 em amplitude de ruídos
// independentes dá −3 dB, então a troca nunca soma acima do nível de um som só.

/** RMS linear dos arquivos (−26 dBFS ≈ 0,0501). */
export const FILE_RMS = 10 ** (FILE_RMS_DBFS / 20);

/** Ganho líquido (arquivo → saída) com o controle em 100, sem ducking: +8,3 dB. */
export const AMBIENT_NET_GAIN = 2.6;
/** Ducking enquanto a voz fala: −3,1 dB. */
export const DUCK_FACTOR = 0.7;

/**
 * Limitador (DynamicsCompressorNode). Ratio 20 acima de −6 dBFS, ataque de 3 ms (o Chromium ainda
 * olha 6 ms à frente). Pega os estalos da lareira e os pingos da chuva com o volume alto.
 */
export const LIMITER = { threshold: -6, knee: 0, ratio: 20, attack: 0.003, release: 0.25 } as const;

/**
 * Ganho de compensação que o DynamicsCompressorNode aplica SOZINHO a tudo (spec do Web Audio:
 * (1 / curva(0 dBFS))^0,6). Medido no Chromium: −40 dBFS entram e saem −29,7 com threshold −18
 * (+10,3 dB, o que o limitador antigo somava sem ninguém contar); com −6 são +3,4 dB.
 */
export function limiterMakeup(threshold: number, ratio: number): number {
  const fullRangeDb = threshold * (1 - 1 / ratio); // ganho da curva em 0 dBFS (knee 0)
  return 10 ** ((-0.6 * fullRangeDb) / 20);
}
export const LIMITER_MAKEUP = limiterMakeup(LIMITER.threshold, LIMITER.ratio);

/**
 * Teto de pico: −1 dBFS. O limitador sozinho não garante (é um compressor de ratio 20, não uma parede);
 * depois dele, um WaveShaper que é a identidade até −3 dBFS e satura suave até no máximo −1 dBFS.
 */
export const PEAK_CEILING = 10 ** (-1 / 20);
const SHAPER_KNEE = 10 ** (-3 / 20);

/** Curva do teto (entrada −1..1). Pura, para teste. Entrada fora de ±1 usa a ponta: nunca passa do teto. */
export function ceilingCurve(points = 2049): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(points);
  const room = PEAK_CEILING - SHAPER_KNEE;
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1;
    const ax = Math.abs(x);
    const y = ax <= SHAPER_KNEE ? ax : SHAPER_KNEE + room * Math.tanh((ax - SHAPER_KNEE) / room);
    curve[i] = x < 0 ? -y : y;
  }
  return curve;
}

/**
 * Ganho do bus do ambiente (antes do limitador, que soma LIMITER_MAKEUP), pelo controle "Som ambiente"
 * (0–100). Saída = FILE_RMS × trim × busGain × LIMITER_MAKEUP.
 */
export function busGain(volume: number, ducking: boolean): number {
  return (AMBIENT_NET_GAIN * soundVolumeGain(volume) * (ducking ? DUCK_FACTOR : 1)) / LIMITER_MAKEUP;
}

/**
 * Referência de nível para quem põe a voz por cima: RMS linear da saída do fundo com o controle em 100
 * e sem ducking (≈ 0,130, −17,7 dBFS).
 */
export const AMBIENT_MAX_RMS = FILE_RMS * Math.max(...Object.values(LOUDNESS_TRIM)) * busGain(100, false) * LIMITER_MAKEUP;

// ---------------------------------------------------------------- tempos

/** Constante de tempo (s) das mudanças de volume e do ducking: ~95% em 0,3 s. A música usa a mesma no volume. */
export const FAST_TC = 0.1;
/** Constante de tempo (s) do fade de entrada e de saída de um som (e da troca): ~98% em 0,8 s. */
const FADE_TC = 0.2;

/** A fonte só para depois do fade (5 constantes de tempo, 99,3%). */
const FADE_STOP_MS = Math.round(FADE_TC * 5 * 1000);

interface Voice {
  id: SoundId;
  source: AudioBufferSourceNode;
  fade: GainNode;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface AmbienceOptions {
  /** Só para teste: troca a busca dos bytes (em produção, fetch no próprio pacote). */
  fetchBytes?: FetchBytes;
  /** Só para teste: troca o decodificador (em produção, um OfflineAudioContext de 48 kHz). */
  decode?: DecodeAudio;
  /** Mudou o estado de carga de um som (a tela mostra "indisponível" no `error`). */
  onStatus?: (id: SoundId, status: SoundStatus) => void;
  /**
   * A saída compartilhada com a voz neural: o fundo usa o contexto dela e liga o teto em `ambientIn` (a
   * mistura tem o teto final). Sem ela, o Ambience cria e fecha o próprio contexto, como sempre.
   */
  out?: AudioOutApi;
}

export class Ambience implements AmbienceApi {
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private shaper: WaveShaperNode | null = null;
  private destroyed = false;
  /** O som escolhido (null: nenhum). */
  private sound: SoundId | null = null;
  private volume = DEFAULT_SOUND_VOLUME;
  private ducking = false;
  /** A fonte do som escolhido, quando ele está soando (sempre do `sound`; null carregando ou indisponível). */
  private voice: Voice | null = null;
  private readonly loader: SoundLoader;
  /** Pré-aquecimento esperando um momento ocioso: o som e como cancelar. */
  private idle: { id: SoundId; cancel: () => void } | null = null;
  /** Fontes que saíram (troca ou desligar) e ainda terminam o fade-out; o destroy as para. */
  private readonly retiring = new Set<Voice>();
  private readonly onStatus: (id: SoundId, status: SoundStatus) => void;
  private readonly out: AudioOutApi | null;

  constructor(opts: AmbienceOptions = {}) {
    this.onStatus = opts.onStatus ?? (() => {});
    this.out = opts.out ?? null;
    this.loader = new SoundLoader({
      fetchBytes: opts.fetchBytes,
      decode: opts.decode,
      onStatus: (id, status) => {
        if (this.destroyed) return;
        // Primeiro o áudio, depois a tela: um erro em quem escuta não pode impedir a fonte de nascer.
        if (status === 'ready') this.onReady(id);
        // onReady pode ter soltado o buffer (som trocado): o 'idle' já foi avisado, este ficou velho.
        if (this.loader.status(id) !== status) return;
        try {
          this.onStatus(id, status);
        } catch (e) {
          console.error(e); // erro da tela não volta para o áudio (nem deixa a carga presa)
        }
      },
    });
  }

  /** Estado de carga do som (`error` = indisponível). */
  status(id: SoundId): SoundStatus {
    return this.loader.status(id);
  }

  async start(): Promise<void> {
    if (this.destroyed) return;
    // O AudioContext nasce AQUI, de forma síncrona: só vale dentro do gesto da pessoa. A 48 kHz, a taxa
    // dos buffers: a fonte toca sem reamostrar, e se a placa rodar a 44,1 kHz quem reamostra é a saída.
    // Com a saída compartilhada, o contexto é dela (o ensure() também nasce síncrono, no gesto).
    if (!this.ctx) this.build(this.out ? this.out.ensure() : new AudioContext({ sampleRate: DECODE_SAMPLE_RATE }));
    const ctx = this.ctx;
    if (ctx && ctx.state === 'suspended') await ctx.resume();
  }

  setVolume(volume: number): void {
    if (!Number.isFinite(volume)) return;
    this.volume = Math.max(0, Math.min(100, volume));
    this.updateBus(false);
  }

  /**
   * Troca o som. O que tocava sai com fade-out (e solta o buffer depois dele); o novo entra com fade-in
   * assim que tiver buffer (do cache na hora; senão, quando decodificar). null: nenhum.
   */
  setSound(id: SoundId | null): void {
    if (this.destroyed || id === this.sound) return;
    const old = this.sound;
    this.sound = id;
    this.cancelIdle();
    if (this.ctx) {
      this.stopVoice();
      if (id) this.startVoice(id);
    } else if (id) {
      this.prewarm(id); // preferência salva: carrega em ocioso, para o primeiro play já achar pronto
    }
    if (old) this.release(old);
  }

  duck(on: boolean): void {
    this.ducking = on;
    this.updateBus(false);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.voice) this.killVoice(this.voice);
    this.voice = null;
    for (const v of this.retiring) this.killVoice(v);
    this.retiring.clear();
    this.cancelIdle();
    this.bus?.disconnect();
    this.limiter?.disconnect();
    this.shaper?.disconnect();
    this.bus = null;
    this.limiter = null;
    this.shaper = null;
    const ctx = this.ctx;
    this.ctx = null;
    this.loader.dispose();
    // O contexto da saída compartilhada não é do Ambience: quem fecha é o dono (a voz pode estar tocando).
    if (ctx && !this.out) void ctx.close().catch(() => {});
  }

  // ---------------------------------------------------------------- internos

  private updateBus(immediate: boolean): void {
    if (!this.ctx || !this.bus) return;
    const target = busGain(this.volume, this.ducking);
    if (immediate) this.bus.gain.value = target;
    else this.bus.gain.setTargetAtTime(target, this.ctx.currentTime, FAST_TC);
  }

  /** Monta a cadeia fixa e aplica o estado guardado antes do start(). */
  private build(ctx: AudioContext): void {
    this.ctx = ctx;
    const bus = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = LIMITER.threshold;
    limiter.knee.value = LIMITER.knee;
    limiter.ratio.value = LIMITER.ratio;
    limiter.attack.value = LIMITER.attack;
    limiter.release.value = LIMITER.release;
    const shaper = ctx.createWaveShaper();
    shaper.curve = ceilingCurve();
    bus.connect(limiter);
    limiter.connect(shaper);
    shaper.connect(this.out?.ambientIn ?? ctx.destination);
    this.bus = bus;
    this.limiter = limiter;
    this.shaper = shaper;
    this.updateBus(true);
    if (this.sound) this.startVoice(this.sound);
  }

  private cancelIdle(): void {
    this.idle?.cancel();
    this.idle = null;
  }

  /** Carrega o som num momento ocioso (antes do start, sem contexto: decodifica no OfflineAudioContext). */
  private prewarm(id: SoundId): void {
    const st = this.loader.status(id);
    if (st === 'loading' || st === 'ready') return; // 'error' tenta de novo
    const run = () => {
      this.idle = null;
      if (!this.destroyed && this.sound === id) void this.loader.load(id);
    };
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const cic = (globalThis as { cancelIdleCallback?: (h: number) => void }).cancelIdleCallback;
    if (typeof ric === 'function') {
      const h = ric(run, { timeout: 2000 });
      this.idle = { id, cancel: () => cic?.(h) };
    } else {
      const h = setTimeout(run, 0);
      this.idle = { id, cancel: () => clearTimeout(h) };
    }
  }

  /**
   * O som acabou de decodificar. Não é mais o escolhido (a pessoa trocou durante a carga): o buffer não
   * fica ocupando memória. É o escolhido e há contexto: a fonte nasce agora. Sem contexto é o
   * pré-aquecimento, e o buffer espera o start().
   */
  private onReady(id: SoundId): void {
    if (this.sound !== id) {
      this.release(id);
      return;
    }
    if (this.ctx && this.bus && !this.voice) this.startVoice(id);
  }

  /** Solta o buffer de um som que não é o escolhido, se nenhuma fonte dele ainda termina o fade-out. */
  private release(id: SoundId): void {
    if (this.destroyed || this.sound === id) return;
    for (const v of this.retiring) if (v.id === id) return;
    this.loader.forget(id);
  }

  private startVoice(id: SoundId): void {
    const ctx = this.ctx;
    const bus = this.bus;
    if (!ctx || !bus) return;
    const buffer = this.loader.get(id);
    if (!buffer) {
      // Busca fora do gesto (fetch + decodeAudioData são assíncronos); onReady cria a fonte depois. O
      // pré-aquecimento agendado sai: se esta busca falhar antes de ele rodar, ele buscaria de novo.
      this.cancelIdle();
      void this.loader.load(id);
      return;
    }
    // Aqui this.voice é sempre null: setSound tirou a fonte do anterior antes (ela termina o fade-out em
    // `retiring`), onReady só chama sem fonte, e build parte de um contexto novo.
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const fade = ctx.createGain();
    fade.gain.value = 0;
    source.connect(fade);
    fade.connect(bus);
    source.start(0, Math.random() * buffer.duration);
    // O trim de ouvido do som é o alvo do fade (1,0 em todos hoje).
    fade.gain.setTargetAtTime(LOUDNESS_TRIM[id], ctx.currentTime, FADE_TC);
    this.voice = { id, source, fade, timer: null };
  }

  /** Fade-out da fonte que toca e, só depois dele, para a fonte e solta o buffer (se não voltou a ser o escolhido). */
  private stopVoice(): void {
    const ctx = this.ctx;
    const voice = this.voice;
    this.voice = null;
    if (!ctx || !voice) return;
    voice.fade.gain.setTargetAtTime(0, ctx.currentTime, FADE_TC);
    this.retiring.add(voice);
    voice.timer = setTimeout(() => {
      voice.timer = null;
      this.killVoice(voice);
      this.retiring.delete(voice);
      // Solta o PCM (~23 MB por minuto de som no renderer). Voltar a ele refaz a busca e a
      // decodificação, local, em 0,1–0,7 s.
      this.release(voice.id);
    }, FADE_STOP_MS);
  }

  private killVoice(voice: Voice): void {
    if (voice.timer) clearTimeout(voice.timer);
    voice.timer = null;
    try {
      voice.source.stop();
    } catch {
      // já parada
    }
    voice.source.disconnect();
    voice.fade.disconnect();
  }
}
