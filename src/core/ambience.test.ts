import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import {
  AMBIENT_MAX_RMS, AMBIENT_NET_GAIN, Ambience, busGain, ceilingCurve, DUCK_FACTOR, FILE_RMS, LIMITER, LIMITER_MAKEUP,
  limiterMakeup, PEAK_CEILING,
} from './ambience.ts';
import type { SoundStatus } from './sounds.ts';
import type { SoundId } from './types.ts';

const db = (x: number): number => 20 * Math.log10(x);

/** Saída RMS (dBFS) de uma camada, pela mesma conta da cadeia: arquivo × camada × bus × compensação do limitador. */
const saida = (master: number, camada: number, ducking: boolean, camadas = 1): number =>
  -26 + db(camada / 100) + db(busGain(master, camadas, ducking)) + db(LIMITER_MAKEUP);

test('níveis: padrão ≈ −30 dBFS com a voz falando e ≈ −27 parada; 100/100 ≈ −18', () => {
  const perto = (v: number, alvo: number, msg: string) => assert.ok(Math.abs(v - alvo) <= 0.5, `${msg}: ${v.toFixed(2)} dBFS, alvo ${alvo}`);
  perto(saida(60, 55, true), -30, 'padrão, voz falando');
  perto(saida(60, 55, false), -27, 'padrão, voz parada');
  perto(saida(100, 100, false), -18, 'geral 100, camada 100');
  // abaixo da voz (−20 a −16 dBFS): no padrão com folga; no máximo, falando, ainda abaixo de −20
  assert.ok(saida(60, 55, true) < -20 - 9);
  assert.ok(saida(100, 100, true) < -20);
});

test('busGain: √camadas mantém o total, ducking −3 dB, zero sem camada, cresce com o volume geral', () => {
  assert.equal(FILE_RMS, 10 ** (-26 / 20));
  assert.ok(Math.abs(busGain(100, 4, false) - busGain(100, 1, false) / 2) < 1e-12);
  assert.ok(Math.abs(busGain(100, 1, true) - busGain(100, 1, false) * DUCK_FACTOR) < 1e-12);
  assert.ok(Math.abs(db(DUCK_FACTOR) + 3) < 0.2);
  assert.equal(busGain(100, 0, false), 0);
  assert.equal(busGain(0, 3, false), 0);
  assert.equal(busGain(150, 1, false), busGain(100, 1, false), 'fora da faixa vai para 100');
  for (let m = 10; m <= 100; m += 10) assert.ok(busGain(m, 1, false) > busGain(m - 10, 1, false));
  assert.ok(Math.abs(busGain(100, 1, false) * LIMITER_MAKEUP - AMBIENT_NET_GAIN) < 1e-12);
});

test('limitador: compensação automática do DynamicsCompressor pela fórmula da spec', () => {
  // medido no Chromium: threshold −18, ratio 20 → +10,26 dB; threshold −6 → +3,42 dB
  assert.ok(Math.abs(db(limiterMakeup(-18, 20)) - 10.26) < 0.01);
  assert.ok(Math.abs(db(LIMITER_MAKEUP) - 3.42) < 0.01);
  assert.equal(LIMITER.threshold, -6);
});

test('AMBIENT_MAX_RMS: saída com geral 100, camada 100, sem ducking (referência para a voz)', () => {
  assert.ok(Math.abs(AMBIENT_MAX_RMS - FILE_RMS * busGain(100, 1, false) * LIMITER_MAKEUP) < 1e-12);
  assert.ok(Math.abs(db(AMBIENT_MAX_RMS) - saida(100, 100, false)) < 1e-9);
  assert.ok(Math.abs(db(AMBIENT_MAX_RMS) + 18) <= 0.5, `${db(AMBIENT_MAX_RMS).toFixed(2)} dBFS`);
});

test('teto de pico: nunca passa de −1 dBFS, identidade até −3 dBFS, monótono e simétrico', () => {
  const c = ceilingCurve();
  assert.equal(c.length % 2, 1, 'tamanho ímpar: o 0 cai num ponto');
  let max = 0;
  for (let i = 0; i < c.length; i++) {
    max = Math.max(max, Math.abs(c[i]!));
    if (i > 0) assert.ok(c[i]! >= c[i - 1]!, 'monótona');
    assert.ok(Math.abs(c[i]! + c[c.length - 1 - i]!) < 1e-6, 'simétrica');
    const x = (i / (c.length - 1)) * 2 - 1;
    if (Math.abs(x) <= 10 ** (-3 / 20)) assert.ok(Math.abs(c[i]! - x) < 1e-6, 'identidade abaixo do joelho');
  }
  assert.ok(max <= PEAK_CEILING + 1e-7, `pico ${db(max).toFixed(2)} dBFS`);
  assert.ok(Math.abs(db(PEAK_CEILING) + 1) < 1e-9);
});

// ---- AudioContext falso mínimo: registra a ordem das chamadas
const log: string[] = [];
let created = 0;
let n = 0;

class FakeParam {
  name: string;
  value = 0;
  constructor(name: string) { this.name = name; }
  setTargetAtTime(v: number, _t: number, tc: number) { log.push(`${this.name}.target ${v.toFixed(4)} tc=${tc}`); }
}
class FakeNode {
  name: string;
  gain: FakeParam;
  curve: Float32Array | null = null;
  constructor(name: string) { this.name = name; this.gain = new FakeParam(`${name}.gain`); }
  connect() {}
  disconnect() {}
}
class FakeSource extends FakeNode {
  buffer: unknown = null;
  loop = false;
  start(_when: number, offset: number) { log.push(`${this.name}.start offset=${offset > 0 ? 'rand' : '0'} loop=${this.loop}`); }
  stop() { log.push(`${this.name}.stop`); }
}
class FakeContext {
  currentTime = 0;
  sampleRate = 44100;
  state = 'suspended';
  destination = {};
  constructor() { created++; log.push('ctx.new'); }
  resume() { this.state = 'running'; log.push('ctx.resume'); return Promise.resolve(); }
  close() { log.push('ctx.close'); return Promise.resolve(); }
  createGain() { return new FakeNode(`gain${++n}`); }
  createDynamicsCompressor() {
    const p = (v: number) => { const o = new FakeParam('c'); o.value = v; return o; };
    return Object.assign(new FakeNode('limiter'), { threshold: p(0), knee: p(0), ratio: p(0), attack: p(0), release: p(0) });
  }
  createWaveShaper() { log.push('shaper.new'); return new FakeNode('shaper'); }
  createBufferSource() { return new FakeSource(`src${++n}`); }
}
(globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeContext;

afterEach(() => { log.length = 0; created = 0; n = 0; mock.timers.reset(); });

/** Deixa rodar os timers e as promessas da busca/decodificação falsas. */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    mock.timers.tick(1);
    await new Promise((r) => setImmediate(r));
  }
}
const starts = () => log.filter((l) => /\.start offset=rand loop=true$/.test(l)).length;

/** Busca e decodificador falsos; `fail` faz a busca daquele som falhar. Sem AudioContext nenhum. */
function fakeIo(fail: SoundId[] = []) {
  const fetched: string[] = [];
  const statuses: string[] = [];
  return {
    fetched,
    statuses,
    opts: {
      fetchBytes: async (id: SoundId) => {
        fetched.push(id);
        if (fail.includes(id)) throw new Error('404');
        return new ArrayBuffer(8);
      },
      decode: async () => ({ duration: 75 }) as unknown as AudioBuffer,
      onStatus: (id: SoundId, st: SoundStatus) => statuses.push(`${id}:${st}`),
    },
  };
}

test('Ambience: contexto síncrono no start, cadeia com limitador e teto, estado guardado aplicado', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  a.setMaster(100);
  a.setLayer('chuva', { on: true, volume: 80 });
  assert.equal(created, 0, 'nada de AudioContext antes do start');
  const p = a.start();
  assert.equal(created, 1, 'AudioContext criado antes de qualquer await');
  assert.ok(log.includes('shaper.new'), 'teto de pico na cadeia');
  await p;
  await flush();
  assert.equal(starts(), 1, 'fonte em loop, offset aleatório');
  await a.start();
  assert.equal(created, 1, 'start repetido reaproveita o contexto');
  a.destroy();
  assert.ok(log.includes('ctx.close'));
});

test('Ambience: pré-aquecimento antes do start() decodifica sem AudioContext; o start() já acha pronto', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  a.setLayer('chuva', { on: true, volume: 50 });
  a.setLayer('ondas', { on: false, volume: 50 });
  assert.deepEqual(io.fetched, [], 'agendado em ocioso, não síncrono');
  await flush();
  assert.deepEqual(io.fetched, ['chuva'], 'só a camada ligada é aquecida');
  assert.equal(created, 0, 'sem AudioContext real');
  assert.equal(a.status('chuva'), 'ready');
  await a.start();
  assert.equal(starts(), 1, 'fonte criada no próprio start, sem esperar a carga');
  await flush();
  assert.deepEqual(io.fetched, ['chuva'], 'sem nova busca: cache');
  a.destroy();
});

test('Ambience: ligar depois do start busca fora do gesto e a fonte nasce quando decodificar', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  await a.start();
  a.setLayer('vento', { on: true, volume: 50 });
  a.setLayer('riacho', { on: true, volume: 50 });
  assert.equal(starts(), 0, 'nada toca antes de decodificar');
  await flush();
  assert.equal(starts(), 2);
  assert.deepEqual(io.statuses, ['vento:loading', 'riacho:loading', 'vento:ready', 'riacho:ready']);
  a.destroy();
});

test('Ambience: fade antes do stop, religar cria fonte nova (do cache), bus acompanha as camadas', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  await a.start();
  a.setMaster(100);
  a.setLayer('chuva', { on: true, volume: 50 });
  a.setLayer('floresta', { on: true, volume: 50 });
  await flush();
  const dois = busGain(100, 2, false).toFixed(4);
  assert.ok(log.some((l) => l.includes(`target ${dois}`)), 'bus dividido por √2 com duas camadas');
  log.length = 0;
  a.setLayer('floresta', { on: false, volume: 50 });
  assert.ok(log.some((l) => /target 0\.0000 tc=0\.2/.test(l)), 'fade-out da camada');
  assert.ok(!log.some((l) => l.endsWith('.stop')), 'fonte ainda não parou');
  assert.ok(log.some((l) => l.includes(`target ${busGain(100, 1, false).toFixed(4)}`)), 'bus volta ao de uma camada');
  log.length = 0;
  a.setLayer('floresta', { on: true, volume: 50 }); // religa durante o fade-out
  assert.equal(starts(), 1, 'fonte nova na hora, do cache');
  mock.timers.tick(2000);
  assert.equal(log.filter((l) => l.endsWith('.stop')).length, 1, 'só a velha para, depois do fade');
  log.length = 0;
  a.duck(true);
  assert.ok(log.some((l) => l.includes(`target ${busGain(100, 2, true).toFixed(4)}`)), 'ducking');
  assert.deepEqual(io.fetched, ['chuva', 'floresta'], 'cada som buscado uma vez');
  a.destroy();
});

test('Ambience: som que não carrega fica indisponível e não derruba os outros; ligar de novo tenta outra vez', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const fail: SoundId[] = ['lareira'];
  const io = fakeIo(fail);
  const a = new Ambience(io.opts);
  a.setLayer('lareira', { on: true, volume: 50 });
  a.setLayer('chuva', { on: true, volume: 50 });
  await a.start();
  await flush();
  assert.equal(a.status('lareira'), 'error');
  assert.ok(io.statuses.includes('lareira:error'));
  assert.equal(starts(), 1, 'a chuva toca');
  fail.length = 0;
  a.setLayer('lareira', { on: false, volume: 50 });
  a.setLayer('lareira', { on: true, volume: 50 });
  await flush();
  assert.equal(a.status('lareira'), 'ready');
  assert.equal(starts(), 2);
  a.destroy();
});

test('Ambience: ligar e desligar antes da carga não cria fonte; ligar-desligar-ligar cria uma só', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const a = new Ambience(fakeIo().opts);
  await a.start();
  a.setLayer('ondas', { on: true, volume: 50 });
  a.setLayer('ondas', { on: false, volume: 50 });
  await flush();
  assert.equal(starts(), 0);
  a.setLayer('vento', { on: true, volume: 50 });
  a.setLayer('vento', { on: false, volume: 50 });
  a.setLayer('vento', { on: true, volume: 50 });
  await flush();
  assert.equal(starts(), 1, 'uma fonte só');
  a.destroy();
});

test('Ambience: destroy antes da carga não cria nada nem avisa', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  a.setLayer('riacho', { on: true, volume: 50 }); // aquecimento agendado
  const p = a.start(); // o contexto já existe; a busca da riacho começou
  a.setLayer('ondas', { on: true, volume: 50 }); // busca em andamento
  a.destroy();
  await p;
  await flush();
  assert.equal(starts(), 0);
  assert.ok(!io.statuses.some((s) => s.endsWith(':ready')), 'nada de aviso depois de fechado');
});
