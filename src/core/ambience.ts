// Som ambiente: camadas em loop -> ganho da camada -> bus -> limitador -> saída.
import { generateSound, SOUNDS } from './sounds.ts';
import type { AmbienceApi, LayerSetting, SoundId } from './types.ts';

/** Teto do ambiente em relação à voz: o fundo nunca passa disso, qualquer que seja o controle. */
export const AMBIENT_CEILING = 0.3;
export const DUCK_FACTOR = 0.7;

/** Constante de tempo (s) das mudanças de volume e do ducking: ~95% em 0,3 s. */
const FAST_TC = 0.1;
/** Constante de tempo (s) de ligar/desligar camada: ~98% em 0,8 s. */
const LAYER_TC = 0.2;

/** A fonte só para depois do fade (5 constantes de tempo, 99,3%). */
const LAYER_STOP_MS = Math.round(LAYER_TC * 5 * 1000);

/** Ganho do bus do ambiente. 0 quando não há camada ligada. */
export function busGain(master: number, layersOn: number, ducking: boolean): number {
  if (layersOn <= 0) return 0;
  const m = Math.max(0, Math.min(100, master)) / 100;
  return (AMBIENT_CEILING * m) / Math.sqrt(layersOn) * (ducking ? DUCK_FACTOR : 1);
}

interface Voice {
  source: AudioBufferSourceNode;
  fade: GainNode;
  timer: ReturnType<typeof setTimeout> | null;
}

interface Layer {
  setting: LayerSetting;
  level: GainNode | null;
  voice: Voice | null;
}

export class Ambience implements AmbienceApi {
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private destroyed = false;
  private master = 60;
  private ducking = false;
  private readonly buffers = new Map<string, AudioBuffer>();
  /** Fontes já desligadas que ainda terminam o fade-out; o destroy as para. */
  private readonly retiring = new Set<Voice>();
  private readonly layers: Record<SoundId, Layer>;

  constructor() {
    const layers = {} as Record<SoundId, Layer>;
    for (const s of SOUNDS) layers[s.id] = { setting: { on: false, volume: 50 }, level: null, voice: null };
    this.layers = layers;
  }

  async start(): Promise<void> {
    if (this.destroyed) return;
    // O AudioContext nasce AQUI, de forma síncrona: só vale dentro do gesto da pessoa.
    if (!this.ctx) this.build(new AudioContext());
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
      if (layer.level) layer.level.gain.setTargetAtTime(layer.setting.volume / 100, now, FAST_TC);
      if (layer.setting.on && !wasOn) this.startVoice(id);
      else if (!layer.setting.on && wasOn) this.stopVoice(layer);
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
    this.bus?.disconnect();
    this.limiter?.disconnect();
    this.bus = null;
    this.limiter = null;
    const ctx = this.ctx;
    this.ctx = null;
    this.buffers.clear();
    if (ctx) void ctx.close().catch(() => {});
  }

  // ---------------------------------------------------------------- internos

  private layersOn(): number {
    let n = 0;
    for (const l of Object.values(this.layers)) if (l.setting.on) n++;
    return n;
  }

  private updateBus(immediate: boolean): void {
    if (!this.ctx || !this.bus) return;
    const target = busGain(this.master, this.layersOn(), this.ducking);
    if (immediate) this.bus.gain.value = target;
    else this.bus.gain.setTargetAtTime(target, this.ctx.currentTime, FAST_TC);
  }

  /** Monta a cadeia fixa e aplica o estado guardado antes do start(). */
  private build(ctx: AudioContext): void {
    this.ctx = ctx;
    const bus = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -18;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.25;
    bus.connect(limiter);
    limiter.connect(ctx.destination);
    this.bus = bus;
    this.limiter = limiter;
    this.updateBus(true);
    for (const s of SOUNDS) if (this.layers[s.id].setting.on) this.startVoice(s.id);
  }

  private bufferFor(id: SoundId, ctx: AudioContext): AudioBuffer {
    const key = `${id}@${ctx.sampleRate}`;
    let buf = this.buffers.get(key);
    if (!buf) {
      const [l, r] = generateSound(id, ctx.sampleRate);
      buf = ctx.createBuffer(2, l.length, ctx.sampleRate);
      buf.copyToChannel(l, 0);
      buf.copyToChannel(r, 1);
      this.buffers.set(key, buf);
    }
    return buf;
  }

  private startVoice(id: SoundId): void {
    const ctx = this.ctx;
    const bus = this.bus;
    if (!ctx || !bus) return;
    const layer = this.layers[id];
    if (layer.voice) this.stopVoice(layer); // religada durante o fade-out: a velha termina sozinha
    if (!layer.level) {
      layer.level = ctx.createGain();
      layer.level.gain.value = layer.setting.volume / 100;
      layer.level.connect(bus);
    }
    const buffer = this.bufferFor(id, ctx);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const fade = ctx.createGain();
    fade.gain.value = 0;
    source.connect(fade);
    fade.connect(layer.level);
    source.start(0, Math.random() * buffer.duration);
    fade.gain.setTargetAtTime(1, ctx.currentTime, LAYER_TC);
    layer.voice = { source, fade, timer: null };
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

