// Só para teste: um AudioContext falso com o relógio na mão do teste, que registra as ligações, os
// parâmetros e as fontes agendadas (start/stop), e uma saída (AudioOutApi) em cima dele.
import type { AudioOutApi } from './types.ts';

export class FakeParam {
  value: number;
  events: string[] = [];
  constructor(value = 1) {
    this.value = value;
  }
  setTargetAtTime(v: number, t: number, tc: number): void {
    this.events.push(`target ${v} @${t} tc=${tc}`);
    this.value = v;
  }
  setValueAtTime(v: number, t: number): void {
    this.events.push(`set ${v} @${t}`);
  }
  linearRampToValueAtTime(v: number, t: number): void {
    this.events.push(`ramp ${v} @${t}`);
    this.value = v;
  }
  cancelScheduledValues(t: number): void {
    this.events.push(`cancel @${t}`);
  }
}

export class FakeNode {
  kind: string;
  outputs: FakeNode[] = [];
  disconnected = false;
  gain = new FakeParam(1);
  threshold = new FakeParam(0);
  knee = new FakeParam(0);
  ratio = new FakeParam(0);
  attack = new FakeParam(0);
  release = new FakeParam(0);
  curve: Float32Array | null = null;
  constructor(kind: string) {
    this.kind = kind;
  }
  connect(n: FakeNode): FakeNode {
    this.outputs.push(n);
    return n;
  }
  disconnect(): void {
    this.disconnected = true;
    this.outputs = [];
  }
}

export class FakeBuffer {
  data: Float32Array;
  sampleRate: number;
  constructor(length: number, sampleRate: number) {
    this.data = new Float32Array(length);
    this.sampleRate = sampleRate;
  }
  get duration(): number {
    return this.data.length / this.sampleRate;
  }
  getChannelData(): Float32Array {
    return this.data;
  }
}

export class FakeSource extends FakeNode {
  buffer: FakeBuffer | null = null;
  startedAt: number | null = null;
  offset = 0;
  stoppedAt: number | null = null;
  onended: (() => void) | null = null;
  constructor() {
    super('source');
  }
  start(when = 0, offset = 0): void {
    this.startedAt = when;
    this.offset = offset;
  }
  stop(when = 0): void {
    this.stoppedAt = when;
  }
  /** Soa no instante t (contexto): começou, não parou e não acabou o buffer. */
  soundsAt(t: number): boolean {
    if (this.startedAt === null || !this.buffer || this.disconnected) return false;
    if (this.stoppedAt !== null && this.stoppedAt <= Math.max(t, this.startedAt)) return false;
    return t >= this.startedAt && t < this.startedAt + this.buffer.duration - this.offset;
  }
}

/** Analyser falso: devolve um sinal constante de amplitude `level` (RMS = |level|). */
export class FakeAnalyser extends FakeNode {
  fftSize = 2048;
  level = 0;
  reads = 0;
  constructor() {
    super('analyser');
  }
  getFloatTimeDomainData(buf: Float32Array): void {
    this.reads++;
    buf.fill(this.level);
  }
}

/** Fonte de MediaStream falsa: guarda o stream de onde veio. */
export class FakeStreamSource extends FakeNode {
  stream: unknown;
  constructor(stream: unknown) {
    super('mediaStream');
    this.stream = stream;
  }
}

export class FakeContext {
  currentTime = 0;
  /** Atraso da saída: o que se ouve agora é currentTime − isto (getOutputTimestamp devolve isso). */
  latency = 0;
  outputLatency = 0;
  state: 'running' | 'suspended' | 'closed' = 'running';
  sampleRate = 48000;
  destination = new FakeNode('destination');
  sources: FakeSource[] = [];
  gains: FakeNode[] = [];
  closed = 0;
  resumed = 0;
  /** performance.now() do teste, para o getOutputTimestamp. */
  now: () => number = () => 0;
  /** Sem getOutputTimestamp (reserva: currentTime − outputLatency). */
  noTimestamp = false;
  /** O carimbo do getOutputTimestamp é de tantos ms atrás (o contextTime e o performanceTime dele). */
  stampLagMs = 0;
  /** O performanceTime do carimbo mais velho ainda, tantos ms (extrapolaria além do currentTime). */
  stampPerfExtraMs = 0;

  createGain(): FakeNode {
    const g = new FakeNode('gain');
    this.gains.push(g);
    return g;
  }
  createDynamicsCompressor(): FakeNode {
    return new FakeNode('compressor');
  }
  analysers: FakeAnalyser[] = [];
  streamSources: FakeStreamSource[] = [];
  createAnalyser(): FakeAnalyser {
    const a = new FakeAnalyser();
    this.analysers.push(a);
    return a;
  }
  createMediaStreamSource(stream: unknown): FakeStreamSource {
    const s = new FakeStreamSource(stream);
    this.streamSources.push(s);
    return s;
  }
  createWaveShaper(): FakeNode {
    return new FakeNode('shaper');
  }
  createBuffer(_channels: number, length: number, sampleRate: number): FakeBuffer {
    if (length <= 0) throw new Error('NotSupportedError: buffer vazio');
    return new FakeBuffer(length, sampleRate);
  }
  createBufferSource(): FakeSource {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  getOutputTimestamp(): { contextTime?: number; performanceTime?: number } {
    if (this.noTimestamp) return {};
    return {
      contextTime: this.currentTime - this.latency - this.stampLagMs / 1000,
      performanceTime: this.now() - this.stampLagMs - this.stampPerfExtraMs,
    };
  }
  resume(): Promise<void> {
    this.resumed++;
    this.state = 'running';
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.closed++;
    this.state = 'closed';
    return Promise.resolve();
  }
  /** As fontes que soam no instante t. */
  soundingAt(t: number): FakeSource[] {
    return this.sources.filter((s) => s.soundsAt(t));
  }
}

/** AudioOut falso: o contexto falso, com voiceIn e ambientIn. */
export class FakeOut implements AudioOutApi {
  ctx: FakeContext;
  ensured = 0;
  destroyed = 0;
  voice = new FakeNode('voiceIn');
  ambient = new FakeNode('ambientIn');
  /** ensure() lança (sem gesto, contexto fechado...). */
  fail = false;
  private made = false;
  constructor(ctx = new FakeContext()) {
    this.ctx = ctx;
  }
  ensure(): AudioContext {
    this.ensured++;
    if (this.fail) throw new Error('sem contexto');
    this.made = true;
    return this.ctx as unknown as AudioContext;
  }
  get context(): AudioContext | null {
    return this.made ? (this.ctx as unknown as AudioContext) : null;
  }
  get ambientIn(): AudioNode | null {
    return this.made ? (this.ambient as unknown as AudioNode) : null;
  }
  get voiceIn(): AudioNode | null {
    return this.made ? (this.voice as unknown as AudioNode) : null;
  }
  destroy(): void {
    this.destroyed++;
  }
}
