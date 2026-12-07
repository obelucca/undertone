import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import {
  AMBIENT_MAX_RMS, AMBIENT_NET_GAIN, Ambience, busGain, ceilingCurve, DUCK_FACTOR, FILE_RMS, LIMITER, LIMITER_MAKEUP,
  limiterMakeup, PEAK_CEILING,
} from './ambience.ts';
import type { SoundStatus } from './sounds.ts';
import type { SoundId } from './types.ts';

const db = (x: number): number => 20 * Math.log10(x);

/**
 * Saída RMS (dBFS) de uma camada, pelos ganhos que o Ambience põe nos nós: arquivo (FILE_RMS) × camada
 * (volume/100, trim 1) × bus (busGain) × compensação do limitador. A compensação NÃO vem da fórmula:
 * é a medida no Chromium (MEDIDO, abaixo), para o teste não conferir a conta com ela mesma.
 */
const saida = (master: number, camada: number, ducking: boolean, camadas = 1): number =>
  db(FILE_RMS) + db(camada / 100) + db(busGain(master, camadas, ducking)) + MEDIDO.compensacaoDb[LIMITER.threshold]!;

/**
 * Medido no Chromium 151 (Playwright, 07/12/2026), render offline da cadeia real:
 * - compensação do DynamicsCompressor (knee 0, ratio 20): seno a −40 dBFS com threshold −18 saiu a −29,74;
 *   a −30 dBFS com threshold −6 saiu a −26,58;
 * - saída da cadeia com os .opus de verdade (lareira, arquivo a −26 dBFS RMS e poucos picos).
 */
const MEDIDO = {
  compensacaoDb: { [-18]: 10.26, [-6]: 3.42 } as Record<number, number>,
  lareira: { padraoFalando: -30.2, padraoParado: -27.1, maximo: -17.7 },
};

test('limitador: a compensação calculada bate com a medida no Chromium', () => {
  for (const [thr, medida] of Object.entries(MEDIDO.compensacaoDb)) {
    const calc = db(limiterMakeup(Number(thr), 20));
    assert.ok(Math.abs(calc - medida) <= 0.05, `threshold ${thr}: calculado ${calc.toFixed(2)} dB, medido ${medida}`);
  }
  assert.equal(LIMITER.threshold, -6);
  assert.equal(LIMITER.ratio, 20);
  assert.ok(Math.abs(db(LIMITER_MAKEUP) - MEDIDO.compensacaoDb[-6]!) <= 0.05);
});

test('níveis: padrão ≈ −30 dBFS com a voz falando e ≈ −27 parada; 100/100 ≈ −18 (e batem com a medida)', () => {
  const perto = (v: number, alvo: number, tol: number, msg: string) =>
    assert.ok(Math.abs(v - alvo) <= tol, `${msg}: ${v.toFixed(2)} dBFS, alvo ${alvo}`);
  perto(saida(60, 55, true), -30, 0.5, 'padrão, voz falando');
  perto(saida(60, 55, false), -27, 0.5, 'padrão, voz parada');
  perto(saida(100, 100, false), -18, 0.5, 'geral 100, camada 100');
  perto(saida(60, 55, true), MEDIDO.lareira.padraoFalando, 0.5, 'medido, padrão falando');
  perto(saida(60, 55, false), MEDIDO.lareira.padraoParado, 0.5, 'medido, padrão parado');
  perto(saida(100, 100, false), MEDIDO.lareira.maximo, 0.5, 'medido, máximo');
  // com duas camadas o total não sobe (ruídos independentes somam em potência: +3 dB, e o bus tira 3 dB)
  perto(saida(100, 100, false, 2) + 10 * Math.log10(2), saida(100, 100, false), 0.01, 'duas camadas');
});

test('busGain: √camadas, ducking −3 dB, zero sem camada, cresce com o volume geral', () => {
  assert.ok(Math.abs(db(FILE_RMS) + 26) < 1e-9);
  assert.ok(Math.abs(busGain(100, 4, false) - busGain(100, 1, false) / 2) < 1e-12);
  assert.ok(Math.abs(busGain(100, 1, true) - busGain(100, 1, false) * DUCK_FACTOR) < 1e-12);
  assert.ok(Math.abs(db(DUCK_FACTOR) + 3) < 0.2);
  assert.equal(busGain(100, 0, false), 0);
  assert.equal(busGain(0, 3, false), 0);
  assert.equal(busGain(150, 1, false), busGain(100, 1, false), 'fora da faixa vai para 100');
  for (let m = 10; m <= 100; m += 10) assert.ok(busGain(m, 1, false) > busGain(m - 10, 1, false));
  assert.ok(Math.abs(busGain(100, 1, false) * LIMITER_MAKEUP - AMBIENT_NET_GAIN) < 1e-12);
});

test('AMBIENT_MAX_RMS: saída com geral 100, camada 100, sem ducking (referência para a voz)', () => {
  assert.ok(Math.abs(AMBIENT_MAX_RMS - FILE_RMS * busGain(100, 1, false) * LIMITER_MAKEUP) < 1e-12);
  assert.ok(Math.abs(db(AMBIENT_MAX_RMS) - saida(100, 100, false)) < 0.05, 'a mesma saída que a cadeia dá');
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
  constructor(opts?: { sampleRate?: number }) { created++; log.push(`ctx.new sr=${opts?.sampleRate}`); }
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
  assert.ok(log.includes('ctx.new sr=48000'), 'contexto a 48 kHz, a taxa dos buffers');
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

/** Os nós de cada camada, por dentro (só para conferir invariantes). */
const voices = (a: Ambience) =>
  (a as unknown as { layers: Record<SoundId, { setting: { on: boolean }; voice: unknown }> }).layers;
const lastBus = () => {
  const l = [...log].reverse().find((x) => /^gain1\.gain\.target/.test(x));
  return l ? Number(/target ([\d.]+)/.exec(l)![1]) : null;
};

test('Ambience: a √camadas conta só as que soam (indisponível e carregando não abaixam a outra)', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let releaseVento: (() => void) | null = null;
  const io = fakeIo(['lareira']);
  const fetchBytes = io.opts.fetchBytes;
  const a = new Ambience({
    ...io.opts,
    fetchBytes: (id: SoundId) => id === 'vento' ? new Promise<ArrayBuffer>((r) => { releaseVento = () => r(new ArrayBuffer(8)); }) : fetchBytes(id),
  });
  await a.start(); // gain1 é o bus
  a.setMaster(100);
  a.setLayer('chuva', { on: true, volume: 50 });
  a.setLayer('lareira', { on: true, volume: 50 });
  a.setLayer('vento', { on: true, volume: 50 });
  await flush();
  assert.equal(a.status('lareira'), 'error');
  assert.equal(a.status('vento'), 'loading');
  assert.equal(lastBus()!.toFixed(4), busGain(100, 1, false).toFixed(4), 'só a chuva soa: bus de uma camada');
  releaseVento!();
  await flush();
  assert.equal(lastBus()!.toFixed(4), busGain(100, 2, false).toFixed(4), 'o vento nasceu: bus de duas');
  a.destroy();
});

test('Ambience: camada desligada solta o buffer depois do fade-out; religar busca de novo', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  await a.start();
  a.setLayer('ondas', { on: true, volume: 50 });
  a.setLayer('chuva', { on: true, volume: 50 });
  await flush();
  assert.equal(a.status('ondas'), 'ready');
  a.setLayer('ondas', { on: false, volume: 50 });
  assert.equal(a.status('ondas'), 'ready', 'ainda no fade-out');
  mock.timers.tick(999);
  assert.equal(a.status('ondas'), 'ready');
  mock.timers.tick(1);
  assert.equal(a.status('ondas'), 'idle', 'soltou depois do fade');
  assert.equal(a.status('chuva'), 'ready', 'a ligada continua no cache');
  assert.ok(io.statuses.includes('ondas:idle'));
  a.setLayer('ondas', { on: true, volume: 50 });
  await flush();
  assert.deepEqual(io.fetched.filter((x) => x === 'ondas').length, 2, 'religar refaz a busca');
  assert.equal(starts(), 3);
  // religada durante o fade-out: não solta
  a.setLayer('ondas', { on: false, volume: 50 });
  mock.timers.tick(300);
  a.setLayer('ondas', { on: true, volume: 50 });
  mock.timers.tick(2000);
  assert.equal(a.status('ondas'), 'ready');
  a.destroy();
});

test('Ambience: desligada enquanto carregava, o buffer não fica no cache', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  await a.start();
  a.setLayer('floresta', { on: true, volume: 50 });
  a.setLayer('floresta', { on: false, volume: 50 });
  await flush();
  assert.equal(a.status('floresta'), 'idle');
  assert.equal(starts(), 0);
  assert.deepEqual(io.statuses, ['floresta:loading', 'floresta:idle'], 'sem um "ready" velho depois do "idle"');
  a.destroy();
});

test('Ambience: quem escuta o estado falhar não impede a fonte de nascer', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const errors = mock.method(console, 'error', () => {});
  const a = new Ambience({ ...fakeIo().opts, onStatus: () => { throw new Error('tela quebrada'); } });
  await a.start();
  a.setLayer('riacho', { on: true, volume: 50 });
  await flush();
  assert.equal(starts(), 1);
  assert.equal(a.status('riacho'), 'ready');
  assert.equal(errors.mock.callCount(), 2, 'o erro vai para o console (loading e ready)');
  errors.mock.restore();
  a.destroy();
});

test('Ambience: ordem qualquer de ligar, desligar, start e cargas — no fim, ligada e pronta tem fonte', async () => {
  // Procura a corrida do QA (camada ligada sem fonte): sequências aleatórias com cargas que terminam fora
  // de ordem. Invariante ao assentar: ligada ⇔ fonte (todas as cargas dão certo), nada preso em 'loading'.
  mock.timers.enable({ apis: ['setTimeout'] });
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  const ids: SoundId[] = ['chuva', 'lareira', 'ondas', 'vento', 'riacho', 'floresta'];
  for (let round = 0; round < 150; round++) {
    const pending: (() => void)[] = [];
    const a = new Ambience({
      fetchBytes: () => new Promise<ArrayBuffer>((r) => pending.push(() => r(new ArrayBuffer(8)))),
      decode: async () => ({ duration: 75 }) as unknown as AudioBuffer,
    });
    let started = false;
    for (let step = 0; step < 25; step++) {
      const x = rnd();
      if (x < 0.5) {
        a.setLayer(ids[Math.floor(rnd() * ids.length)]!, { on: rnd() < 0.6, volume: 50 });
      } else if (x < 0.6 && !started) {
        started = true;
        void a.start();
      } else if (x < 0.85 && pending.length) {
        pending.splice(Math.floor(rnd() * pending.length), 1)[0]!();
        await new Promise((r) => setImmediate(r));
      } else {
        mock.timers.tick(Math.floor(rnd() * 1200));
        await new Promise((r) => setImmediate(r));
      }
    }
    if (!started) await a.start();
    for (let i = 0; i < 20 && (pending.length || i < 3); i++) {
      while (pending.length) pending.shift()!();
      mock.timers.tick(1500);
      await new Promise((r) => setImmediate(r));
    }
    for (const id of ids) {
      const l = voices(a)[id];
      assert.notEqual(a.status(id), 'loading', `rodada ${round}: ${id} preso em loading`);
      assert.equal(!!l.voice, l.setting.on, `rodada ${round}: ${id} ligada=${l.setting.on} com fonte=${!!l.voice}`);
    }
    a.destroy();
  }
});
