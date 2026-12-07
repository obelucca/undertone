// Som ambiente: camadas em loop -> ganho da camada -> bus -> limitador -> teto de pico -> saída.
import { DECODE_SAMPLE_RATE, FILE_RMS_DBFS, LOUDNESS_TRIM, SOUNDS, SoundLoader } from './sounds.ts';
import type { DecodeAudio, FetchBytes, SoundStatus } from './sounds.ts';
import type { AmbienceApi, LayerSetting, SoundId } from './types.ts';

// ---------------------------------------------------------------- níveis (F6)
//
// A conta, em dBFS RMS na saída, com uma camada:
//
//   saída = arquivo (−26) + 20·log10(trim × camada/100) + 20·log10(GANHO × geral/100)
//           − 10·log10(camadas ligadas) + (falando ? 20·log10(0,7) = −3,1 : 0)
//
// GANHO = AMBIENT_NET_GAIN = 2,6 (+8,3 dB) é o ganho líquido do bus com o volume geral em 100, já
// contando o ganho de compensação que o limitador aplica sozinho (ver LIMITER_MAKEUP):
//
//   padrão (geral 60, camada 55), voz falando: −26 − 5,2 + 8,3 − 4,4 − 3,1 ≈ −30,4 dBFS
//   padrão, voz parada:                        −26 − 5,2 + 8,3 − 4,4       ≈ −27,3 dBFS
//   geral 100, camada 100, voz parada:         −26       + 8,3             ≈ −17,7 dBFS
//
// A voz do sistema fica tipicamente entre −20 e −16 dBFS RMS: no padrão o fundo fica 10 a 14 dB
// abaixo dela; no máximo, enquanto ela fala (com o ducking), ≈ −20,8 dBFS, ainda por baixo.
// Duas ou mais camadas dividem por √camadas: ruídos independentes somam em potência, então o total
// fica no mesmo nível de uma camada só.

/** RMS linear dos arquivos (−26 dBFS ≈ 0,0501). */
export const FILE_RMS = 10 ** (FILE_RMS_DBFS / 20);

/** Ganho líquido (arquivo → saída) com volume geral 100, uma camada, sem ducking: +8,3 dB. */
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
 * Ganho do bus do ambiente (antes do limitador, que soma LIMITER_MAKEUP). 0 sem camada ligada.
 * Saída de uma camada = FILE_RMS × trim × camada/100 × busGain × LIMITER_MAKEUP.
 */
export function busGain(master: number, layersOn: number, ducking: boolean): number {
  if (layersOn <= 0) return 0;
  const m = Math.max(0, Math.min(100, master)) / 100;
  return ((AMBIENT_NET_GAIN * m) / Math.sqrt(layersOn)) * (ducking ? DUCK_FACTOR : 1) / LIMITER_MAKEUP;
}

/**
 * Referência de nível para quem põe a voz por cima: RMS linear da saída do fundo com volume geral 100,
 * camada a 100 e sem ducking (≈ 0,130, −17,7 dBFS). Vale para qualquer número de camadas (√camadas).
 */
export const AMBIENT_MAX_RMS = FILE_RMS * Math.max(...Object.values(LOUDNESS_TRIM)) * busGain(100, 1, false) * LIMITER_MAKEUP;

// ---------------------------------------------------------------- tempos

/** Constante de tempo (s) das mudanças de volume e do ducking: ~95% em 0,3 s. */
const FAST_TC = 0.1;
/** Constante de tempo (s) de ligar/desligar camada: ~98% em 0,8 s. */
const LAYER_TC = 0.2;

/** A fonte só para depois do fade (5 constantes de tempo, 99,3%). */
const LAYER_STOP_MS = Math.round(LAYER_TC * 5 * 1000);

interface Voice {
  id: SoundId;
  source: AudioBufferSourceNode;
  fade: GainNode;
  timer: ReturnType<typeof setTimeout> | null;
}

interface Layer {
  setting: LayerSetting;
  level: GainNode | null;
  voice: Voice | null;
}

export interface AmbienceOptions {
  /** Só para teste: troca a busca dos bytes (em produção, fetch no próprio pacote). */
  fetchBytes?: FetchBytes;
  /** Só para teste: troca o decodificador (em produção, um OfflineAudioContext de 48 kHz). */
  decode?: DecodeAudio;
  /** Mudou o estado de carga de um som (a tela mostra "indisponível" no `error`). */
  onStatus?: (id: SoundId, status: SoundStatus) => void;
}

export class Ambience implements AmbienceApi {
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private shaper: WaveShaperNode | null = null;
  private destroyed = false;
  private master = 60;
  private ducking = false;
  private readonly loader: SoundLoader;
  /** Pré-aquecimentos esperando um momento ocioso, por som. */
  private readonly idle = new Map<SoundId, () => void>();
  /** Fontes já desligadas que ainda terminam o fade-out; o destroy as para. */
  private readonly retiring = new Set<Voice>();
  private readonly layers: Record<SoundId, Layer>;
  private readonly onStatus: (id: SoundId, status: SoundStatus) => void;

  constructor(opts: AmbienceOptions = {}) {
    this.onStatus = opts.onStatus ?? (() => {});
    this.loader = new SoundLoader({
      fetchBytes: opts.fetchBytes,
      decode: opts.decode,
      onStatus: (id, status) => {
        if (this.destroyed) return;
        // Primeiro o áudio, depois a tela: um erro em quem escuta não pode impedir a fonte de nascer.
        if (status === 'ready') this.onReady(id);
        // onReady pode ter soltado o buffer (camada desligada): o 'idle' já foi avisado, este ficou velho.
        if (this.loader.status(id) !== status) return;
        try {
          this.onStatus(id, status);
        } catch (e) {
          console.error(e); // erro da tela não volta para o áudio (nem deixa a carga presa)
        }
      },
    });
    const layers = {} as Record<SoundId, Layer>;
    for (const s of SOUNDS) layers[s.id] = { setting: { on: false, volume: 50 }, level: null, voice: null };
    this.layers = layers;
  }

  /** Estado de carga do som (`error` = indisponível). */
  status(id: SoundId): SoundStatus {
    return this.loader.status(id);
  }

  async start(): Promise<void> {
    if (this.destroyed) return;
    // O AudioContext nasce AQUI, de forma síncrona: só vale dentro do gesto da pessoa. A 48 kHz, a taxa
    // dos buffers: a fonte toca sem reamostrar, e se a placa rodar a 44,1 kHz quem reamostra é a saída.
    if (!this.ctx) this.build(new AudioContext({ sampleRate: DECODE_SAMPLE_RATE }));
    const ctx = this.ctx;
    if (ctx && ctx.state === 'suspended') await ctx.resume();
  }

  setMaster(volume: number): void {
    this.master = Math.max(0, Math.min(100, volume));
    this.updateBus(false);
  }

  setLayer(id: SoundId, setting: LayerSetting): void {
    const layer = this.layers[id];
    const wasOn = layer.setting.on;
    layer.setting = { on: setting.on, volume: Math.max(0, Math.min(100, setting.volume)) };
    if (this.ctx && !this.destroyed) {
      const now = this.ctx.currentTime;
      if (layer.level) layer.level.gain.setTargetAtTime(this.levelGain(id), now, FAST_TC);
      if (layer.setting.on && !wasOn) this.startVoice(id);
      else if (!layer.setting.on && wasOn) this.stopVoice(layer);
    } else if (layer.setting.on && !this.destroyed) {
      this.prewarm(id); // preferência salva: carrega em ocioso, para o primeiro play já achar pronto
    }
    this.updateBus(false);
  }

  duck(on: boolean): void {
    this.ducking = on;
    this.updateBus(false);
  }

  destroy(): void {
    this.destroyed = true;
    for (const layer of Object.values(this.layers)) {
      if (layer.voice) this.killVoice(layer.voice);
      layer.voice = null;
      layer.level?.disconnect();
      layer.level = null;
    }
    for (const v of this.retiring) this.killVoice(v);
    this.retiring.clear();
    for (const cancel of this.idle.values()) cancel();
    this.idle.clear();
    this.bus?.disconnect();
    this.limiter?.disconnect();
    this.shaper?.disconnect();
    this.bus = null;
    this.limiter = null;
    this.shaper = null;
    const ctx = this.ctx;
    this.ctx = null;
    this.loader.dispose();
    if (ctx) void ctx.close().catch(() => {});
  }

  // ---------------------------------------------------------------- internos

  /**
   * Camadas que estão de fato soando (com fonte). Ligada mas carregando ou indisponível não conta: senão
   * a √camadas abaixaria 3 dB a que toca por causa de uma que não toca.
   */
  private layersSounding(): number {
    let n = 0;
    for (const l of Object.values(this.layers)) if (l.voice) n++;
    return n;
  }

  private levelGain(id: SoundId): number {
    return (this.layers[id].setting.volume / 100) * LOUDNESS_TRIM[id];
  }

  private updateBus(immediate: boolean): void {
    if (!this.ctx || !this.bus) return;
    const target = busGain(this.master, this.layersSounding(), this.ducking);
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
    shaper.connect(ctx.destination);
    this.bus = bus;
    this.limiter = limiter;
    this.shaper = shaper;
    for (const s of SOUNDS) if (this.layers[s.id].setting.on) this.startVoice(s.id);
    this.updateBus(true);
  }

  /** Carrega o som num momento ocioso (antes do start, sem contexto: decodifica no OfflineAudioContext). */
  private prewarm(id: SoundId): void {
    const st = this.loader.status(id);
    if (this.idle.has(id) || st === 'loading' || st === 'ready') return; // 'error' tenta de novo
    const run = () => {
      this.idle.delete(id);
      if (!this.destroyed && this.layers[id].setting.on) void this.loader.load(id);
    };
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const cic = (globalThis as { cancelIdleCallback?: (h: number) => void }).cancelIdleCallback;
    if (typeof ric === 'function') {
      const h = ric(run, { timeout: 2000 });
      this.idle.set(id, () => cic?.(h));
    } else {
      const h = setTimeout(run, 0);
      this.idle.set(id, () => clearTimeout(h));
    }
  }

  /**
   * O som acabou de decodificar. Desligada (a pessoa desistiu durante a carga): o buffer não fica
   * ocupando memória. Ligada e com contexto: a fonte nasce agora. Ligada sem contexto é o
   * pré-aquecimento, e o buffer espera o start().
   */
  private onReady(id: SoundId): void {
    const layer = this.layers[id];
    if (!layer.setting.on) {
      if (!this.isRetiring(id)) this.loader.forget(id);
      return;
    }
    if (this.ctx && this.bus && !layer.voice) this.startVoice(id);
  }

  private isRetiring(id: SoundId): boolean {
    for (const v of this.retiring) if (v.id === id) return true;
    return false;
  }

  private startVoice(id: SoundId): void {
    const ctx = this.ctx;
    const bus = this.bus;
    if (!ctx || !bus) return;
    const layer = this.layers[id];
    const buffer = this.loader.get(id);
    if (!buffer) {
      // Busca fora do gesto (fetch + decodeAudioData são assíncronos); onReady cria a fonte depois.
      this.idle.get(id)?.();
      this.idle.delete(id);
      void this.loader.load(id);
      return;
    }
    // Aqui layer.voice é sempre null: setLayer só chama ao ligar (desligar já tirou a fonte, que termina o
    // fade-out em `retiring`), onReady só sem fonte, e build parte de um contexto novo.
    if (!layer.level) {
      layer.level = ctx.createGain();
      layer.level.gain.value = this.levelGain(id);
      layer.level.connect(bus);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const fade = ctx.createGain();
    fade.gain.value = 0;
    source.connect(fade);
    fade.connect(layer.level);
    source.start(0, Math.random() * buffer.duration);
    fade.gain.setTargetAtTime(1, ctx.currentTime, LAYER_TC);
    layer.voice = { id, source, fade, timer: null };
    this.updateBus(false);
  }

  /** Fade-out e, só depois dele, para a fonte. */
  private stopVoice(layer: Layer): void {
    const ctx = this.ctx;
    const voice = layer.voice;
    layer.voice = null;
    if (!ctx || !voice || voice.timer) return;
    voice.fade.gain.setTargetAtTime(0, ctx.currentTime, LAYER_TC);
    this.retiring.add(voice);
    voice.timer = setTimeout(() => {
      voice.timer = null;
      this.killVoice(voice);
      this.retiring.delete(voice);
      // Continua desligada depois do fade: solta o PCM (até ~150 MB com os seis no renderer do site).
      // Religar refaz a busca e a decodificação, local, em 0,1–0,7 s.
      if (!this.destroyed && !this.layers[voice.id].setting.on && !this.isRetiring(voice.id)) this.loader.forget(voice.id);
    }, LAYER_STOP_MS);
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
