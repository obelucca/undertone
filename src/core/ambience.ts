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

/**
 * Taxa em que os sons são gerados, sempre. O AudioBuffer nasce com ela e o Web Audio reamostra se o
 * contexto rodar noutra taxa (44,1 kHz, por ex.): assim o pré-aquecimento antes do start(), quando ainda
 * não se sabe a taxa do contexto, nunca se perde nem se gera duas vezes.
 */
export const GEN_SAMPLE_RATE = 48000;

type Generator = typeof generateSound;
type Stereo = ReturnType<Generator>;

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
  /** Amostras geradas, por `id@taxa`. Gerar custa 100–400 ms de DSP: nunca dentro de um gesto. */
  private readonly samples = new Map<string, Stereo>();
  private readonly buffers = new Map<string, AudioBuffer>();
  /** Sons esperando geração; um por tarefa, com yield entre eles. */
  private readonly queue: SoundId[] = [];
  private pump: { cancel: () => void } | null = null;
  private readonly generate: Generator;
  /** Fontes já desligadas que ainda terminam o fade-out; o destroy as para. */
  private readonly retiring = new Set<Voice>();
  private readonly layers: Record<SoundId, Layer>;

  /** `generate` só existe para teste (espiar/trocar o gerador); em produção é o `generateSound`. */
  constructor(generate: Generator = generateSound) {
    this.generate = generate;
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
    } else if (layer.setting.on && !this.destroyed) {
      this.request(id, true); // preferência salva: aquece em ocioso, para o primeiro play já achar pronto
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
    this.samples.clear();
    this.queue.length = 0;
    this.pump?.cancel();
    this.pump = null;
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

  private key(id: SoundId): string {
    return `${id}@${GEN_SAMPLE_RATE}`;
  }

  /** Pede a geração do som (sem bloquear). `idle`: pode esperar um momento ocioso do navegador. */
  private request(id: SoundId, idle: boolean): void {
    if (this.samples.has(this.key(id))) return;
    if (!this.queue.includes(id)) this.queue.push(id);
    if (this.pump && !idle) {
      this.pump.cancel(); // quem espera ocioso é adiantado: já há alguém ouvindo
      this.pump = null;
    }
    if (!this.pump) this.schedule(idle);
  }

  private schedule(idle: boolean): void {
    const run = () => {
      this.pump = null;
      this.step();
    };
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    const cic = (globalThis as { cancelIdleCallback?: (h: number) => void }).cancelIdleCallback;
    if (idle && typeof ric === 'function') {
      const h = ric(run);
      this.pump = { cancel: () => cic?.(h) };
    } else {
      const h = setTimeout(run, 0);
      this.pump = { cancel: () => clearTimeout(h) };
    }
  }

  /** Uma geração por tarefa; depois liga as camadas que estavam esperando por ela. */
  private step(): void {
    if (this.destroyed) return;
    const id = this.queue.shift();
    if (id === undefined) return;
    if (!this.samples.has(this.key(id))) this.samples.set(this.key(id), this.generate(id, GEN_SAMPLE_RATE));
    this.fillVoices();
    if (this.queue.length > 0) this.schedule(this.ctx === null);
  }

  /** Cria a fonte das camadas ligadas que ainda não tem, se o som já está pronto. */
  private fillVoices(): void {
    if (!this.ctx || !this.bus) return;
    for (const s of SOUNDS) {
      const layer = this.layers[s.id];
      if (layer.setting.on && !layer.voice && this.samples.has(this.key(s.id))) this.startVoice(s.id);
    }
  }

  private bufferFor(id: SoundId, ctx: AudioContext): AudioBuffer | null {
    const key = this.key(id);
    let buf = this.buffers.get(key);
    if (!buf) {
      const st = this.samples.get(key);
      if (!st) return null;
      buf = ctx.createBuffer(2, st[0].length, GEN_SAMPLE_RATE);
      buf.copyToChannel(st[0], 0);
      buf.copyToChannel(st[1], 1);
      this.buffers.set(key, buf);
    }
    return buf;
  }

  private startVoice(id: SoundId): void {
    const ctx = this.ctx;
    const bus = this.bus;
    if (!ctx || !bus) return;
    const layer = this.layers[id];
    const buffer = this.bufferFor(id, ctx);
    if (!buffer) {
      this.request(id, false); // gera fora do handler; fillVoices cria a fonte quando ficar pronto
      return;
    }
    if (layer.voice) this.stopVoice(layer); // religada durante o fade-out: a velha termina sozinha
    if (!layer.level) {
      layer.level = ctx.createGain();
      layer.level.gain.value = layer.setting.volume / 100;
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

