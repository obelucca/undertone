import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import {
  AMBIENT_MAX_RMS, AMBIENT_NET_GAIN, Ambience, busGain, ceilingCurve, DUCK_FACTOR, FILE_RMS, LIMITER, LIMITER_MAKEUP,
  limiterMakeup, PEAK_CEILING,
} from './ambience.ts';
import { DEFAULT_SOUND_VOLUME, LEGACY_AMBIENT_VOLUME, LEGACY_LAYER_VOLUME } from './settings.ts';
import { soundVolumeGain } from './sounds.ts';
import type { SoundStatus } from './sounds.ts';
import type { SoundId } from './types.ts';
import { FakeOut, type FakeNode as OutNode } from './audio-test-helpers.ts';

const db = (x: number): number => 20 * Math.log10(x);

/**
 * Saída RMS (dBFS) do som, pelos ganhos que o Ambience põe nos nós: arquivo (FILE_RMS) × fade (trim 1) ×
 * bus (busGain do controle "Som ambiente") × compensação do limitador. A compensação NÃO vem da fórmula:
 * é a medida no Chromium (MEDIDO, abaixo), para o teste não conferir a conta com ela mesma.
 */
const saida = (volume: number, ducking: boolean): number =>
  db(FILE_RMS) + db(busGain(volume, ducking)) + MEDIDO.compensacaoDb[LIMITER.threshold]!;

/**
 * A mesma saída pela conta de antes da F9 (dois controles lineares: camada × geral, cada um /100), para
 * conferir que o padrão novo soa como o velho e que o máximo não mudou.
 */
const saidaAntiga = (geral: number, camada: number, ducking: boolean): number =>
  db(FILE_RMS) + db(camada / 100) + db((AMBIENT_NET_GAIN * (geral / 100) * (ducking ? DUCK_FACTOR : 1)) / LIMITER_MAKEUP) +
  MEDIDO.compensacaoDb[LIMITER.threshold]!;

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

test('níveis: padrão ≈ −30 dBFS com a voz falando e ≈ −27 parada; máximo ≈ −18 (e batem com a medida)', () => {
  const perto = (v: number, alvo: number, tol: number, msg: string) =>
    assert.ok(Math.abs(v - alvo) <= tol, `${msg}: ${v.toFixed(2)} dBFS, alvo ${alvo}`);
  const d = DEFAULT_SOUND_VOLUME;
  perto(saida(d, true), -30.5, 0.5, 'padrão, voz falando');
  perto(saida(d, false), -27.5, 0.5, 'padrão, voz parada');
  perto(saida(100, false), -18, 0.5, 'controle em 100');
  perto(saida(d, true), MEDIDO.lareira.padraoFalando, 0.5, 'medido, padrão falando');
  perto(saida(d, false), MEDIDO.lareira.padraoParado, 0.5, 'medido, padrão parado');
  perto(saida(100, false), MEDIDO.lareira.maximo, 0.5, 'medido, máximo');
});

test('controle único: o padrão (57) soa como o padrão antigo (camada 55 × geral 60), o máximo não mudou', () => {
  assert.equal(DEFAULT_SOUND_VOLUME, 57);
  for (const ducking of [false, true]) {
    const novo = saida(DEFAULT_SOUND_VOLUME, ducking);
    const velho = saidaAntiga(LEGACY_AMBIENT_VOLUME, LEGACY_LAYER_VOLUME, ducking);
    assert.ok(Math.abs(novo - velho) <= 0.2, `padrão: ${novo.toFixed(2)} contra ${velho.toFixed(2)} dBFS`);
  }
  assert.ok(Math.abs(saida(100, false) - saidaAntiga(100, 100, false)) < 1e-9, 'máximo: o mesmo de antes');
  // a curva é o quadrado: o ganho do padrão é 0,57² e fica a menos de 0,2 dB de 0,55 × 0,60
  assert.ok(Math.abs(soundVolumeGain(DEFAULT_SOUND_VOLUME) - 0.57 ** 2) < 1e-12);
  assert.ok(Math.abs(db(soundVolumeGain(DEFAULT_SOUND_VOLUME)) - db(0.55 * 0.6)) <= 0.2);
});

test('busGain: ducking −3 dB, zero no 0, cresce com o controle, fora da faixa vem para dentro', () => {
  assert.ok(Math.abs(db(FILE_RMS) + 26) < 1e-9);
  assert.ok(Math.abs(busGain(100, true) - busGain(100, false) * DUCK_FACTOR) < 1e-12);
  assert.ok(Math.abs(db(DUCK_FACTOR) + 3) < 0.2);
  assert.equal(busGain(0, false), 0);
  assert.equal(busGain(150, false), busGain(100, false), 'fora da faixa vai para 100');
  assert.equal(busGain(-5, false), 0);
  assert.equal(busGain(Number.NaN, false), 0, 'lixo não toca');
  for (let v = 10; v <= 100; v += 10) assert.ok(busGain(v, false) > busGain(v - 10, false));
  assert.ok(Math.abs(busGain(100, false) * LIMITER_MAKEUP - AMBIENT_NET_GAIN) < 1e-12);
  // a curva quadrada espalha o curso em dB: metade do controle = −12 dB, um décimo = −40 dB
  assert.ok(Math.abs(db(busGain(50, false) / busGain(100, false)) + 12.04) < 0.01);
  assert.ok(Math.abs(db(busGain(10, false) / busGain(100, false)) + 40) < 0.01);
});

test('AMBIENT_MAX_RMS: saída com o controle em 100, sem ducking (referência para a voz)', () => {
  assert.ok(Math.abs(AMBIENT_MAX_RMS - FILE_RMS * busGain(100, false) * LIMITER_MAKEUP) < 1e-12);
  assert.ok(Math.abs(db(AMBIENT_MAX_RMS) - saida(100, false)) < 0.05, 'a mesma saída que a cadeia dá');
  assert.ok(Math.abs(db(AMBIENT_MAX_RMS) + 18) <= 0.5, `${db(AMBIENT_MAX_RMS).toFixed(2)} dBFS`);
  assert.ok(Math.abs(AMBIENT_MAX_RMS - 0.13) < 0.001, `${AMBIENT_MAX_RMS.toFixed(4)} (≈ 0,130)`);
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
  a.setVolume(100);
  a.setSound('chuva');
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
  a.setSound('chuva');
  assert.deepEqual(io.fetched, [], 'agendado em ocioso, não síncrono');
  await flush();
  assert.deepEqual(io.fetched, ['chuva'], 'o som escolhido é aquecido');
  assert.equal(created, 0, 'sem AudioContext real');
  assert.equal(a.status('chuva'), 'ready');
  await a.start();
  assert.equal(starts(), 1, 'fonte criada no próprio start, sem esperar a carga');
  await flush();
  assert.deepEqual(io.fetched, ['chuva'], 'sem nova busca: cache');
  a.destroy();
});

test('Ambience: trocar antes do start aquece só o último e solta o aquecido antes', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  a.setSound('chuva');
  a.setSound('ondas'); // o aquecimento da chuva, ainda agendado, é cancelado
  await flush();
  assert.deepEqual(io.fetched, ['ondas']);
  a.setSound('vento');
  assert.equal(a.status('ondas'), 'idle', 'o aquecido que deixou de ser o escolhido sai do cache');
  await flush();
  assert.deepEqual(io.fetched, ['ondas', 'vento']);
  await a.start();
  assert.equal(starts(), 1, 'só o escolhido toca');
  a.destroy();
});

test('Ambience: escolher depois do start busca fora do gesto e a fonte nasce quando decodificar', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  await a.start();
  a.setSound('vento');
  assert.equal(starts(), 0, 'nada toca antes de decodificar');
  await flush();
  assert.equal(starts(), 1);
  assert.deepEqual(io.statuses, ['vento:loading', 'vento:ready']);
  a.destroy();
});

/** Fontes ainda tocando ou no fade-out (iniciadas e não paradas). */
const alive = () => starts() - log.filter((l) => l.endsWith('.stop')).length;

test('Ambience: trocar de som faz crossfade — o velho sai com fade-out (e só então para), o novo entra', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  await a.start();
  a.setSound('chuva');
  await flush();
  assert.equal(starts(), 1);
  a.setSound('floresta');
  await flush();
  assert.equal(starts(), 2, 'a floresta nasceu');
  assert.ok(log.some((l) => /target 0\.0000 tc=0\.2/.test(l)), 'fade-out da chuva');
  assert.ok(log.some((l) => /target 1\.0000 tc=0\.2/.test(l)), 'fade-in da floresta (até o trim)');
  assert.equal(alive(), 2, 'as duas se cruzam durante o fade');
  mock.timers.tick(1000);
  assert.equal(alive(), 1, 'a chuva parou depois do fade');
  assert.equal(a.status('chuva'), 'idle', 'e soltou o buffer');
  assert.equal(a.status('floresta'), 'ready');
  a.destroy();
});

test('Ambience: null desliga com fade-out; voltar durante o fade cria fonte nova do cache e não solta', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  await a.start();
  a.setSound('ondas');
  await flush();
  log.length = 0;
  a.setSound(null);
  assert.ok(log.some((l) => /target 0\.0000 tc=0\.2/.test(l)), 'fade-out');
  assert.ok(!log.some((l) => l.endsWith('.stop')), 'fonte ainda não parou');
  mock.timers.tick(300);
  a.setSound('ondas'); // volta durante o fade-out
  assert.equal(starts(), 1, 'fonte nova na hora, do cache');
  mock.timers.tick(2000);
  assert.equal(log.filter((l) => l.endsWith('.stop')).length, 1, 'só a velha para, depois do fade');
  assert.equal(a.status('ondas'), 'ready', 'o escolhido não sai do cache');
  assert.deepEqual(io.fetched, ['ondas'], 'buscado uma vez');
  a.setSound(null);
  mock.timers.tick(1000);
  assert.equal(a.status('ondas'), 'idle', 'desligado, solta depois do fade');
  a.setSound('ondas');
  await flush();
  assert.deepEqual(io.fetched, ['ondas', 'ondas'], 'voltar depois refaz a busca');
  a.destroy();
});

test('Ambience: volume e ducking mexem só no bus, pela curva do controle', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const a = new Ambience(fakeIo().opts);
  await a.start(); // gain1 é o bus
  a.setSound('chuva');
  await flush();
  a.setVolume(80);
  assert.equal(lastBus()!.toFixed(4), busGain(80, false).toFixed(4));
  a.duck(true);
  assert.equal(lastBus()!.toFixed(4), busGain(80, true).toFixed(4), 'ducking');
  a.setVolume(Number.NaN);
  assert.equal(lastBus()!.toFixed(4), busGain(80, true).toFixed(4), 'lixo é ignorado');
  a.setSound(null);
  assert.equal(lastBus()!.toFixed(4), busGain(80, true).toFixed(4), 'desligar não corta o bus: o fade-out do som é que some');
  a.destroy();
});

test('Ambience: som que não carrega fica indisponível; escolher de novo tenta outra vez', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const fail: SoundId[] = ['lareira'];
  const io = fakeIo(fail);
  const a = new Ambience(io.opts);
  a.setSound('lareira');
  await a.start();
  await flush();
  assert.equal(a.status('lareira'), 'error');
  assert.ok(io.statuses.includes('lareira:error'));
  assert.equal(starts(), 0);
  a.setSound('chuva');
  await flush();
  assert.equal(starts(), 1, 'trocar para outro toca');
  fail.length = 0;
  a.setSound('lareira');
  await flush();
  assert.equal(a.status('lareira'), 'ready');
  assert.equal(starts(), 2);
  a.destroy();
});

test('Ambience: som indisponível escolhido antes do start busca uma vez só no primeiro gesto (QA)', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo(['riacho']);
  const a = new Ambience(io.opts);
  a.setSound('riacho'); // sem contexto: pré-aquecimento agendado em ocioso
  await a.start(); // o gesto: build → startVoice busca na hora
  await flush();
  assert.equal(a.status('riacho'), 'error');
  assert.deepEqual(io.fetched, ['riacho'], 'o agendado foi cancelado: nada de segunda busca');
  a.destroy();
});

test('Ambience: trocar antes da carga não cria fonte do velho; ir e voltar cria uma só', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  await a.start();
  a.setSound('ondas');
  a.setSound(null);
  await flush();
  assert.equal(starts(), 0);
  assert.equal(a.status('ondas'), 'idle', 'desligado durante a carga: o buffer não fica');
  assert.deepEqual(io.statuses, ['ondas:loading', 'ondas:idle'], 'sem um "ready" velho depois do "idle"');
  a.setSound('vento');
  a.setSound('riacho');
  a.setSound('vento');
  await flush();
  assert.equal(starts(), 1, 'uma fonte só, a do vento');
  assert.equal(a.status('riacho'), 'idle');
  a.destroy();
});

test('Ambience: destroy antes da carga não cria nada nem avisa', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const io = fakeIo();
  const a = new Ambience(io.opts);
  a.setSound('riacho'); // aquecimento agendado
  const p = a.start(); // o contexto já existe; a busca da riacho começou
  a.setSound('ondas'); // busca em andamento
  a.destroy();
  await p;
  await flush();
  assert.equal(starts(), 0);
  assert.ok(!io.statuses.some((s) => s.endsWith(':ready')), 'nada de aviso depois de fechado');
});

/** O estado de dentro (só para conferir invariantes). */
const inner = (a: Ambience) => a as unknown as { sound: SoundId | null; voice: { id: SoundId } | null; retiring: Set<unknown> };
const lastBus = () => {
  const l = [...log].reverse().find((x) => /^gain1\.gain\.target/.test(x));
  return l ? Number(/target ([\d.]+)/.exec(l)![1]) : null;
};

test('Ambience: quem escuta o estado falhar não impede a fonte de nascer', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const errors = mock.method(console, 'error', () => {});
  const a = new Ambience({ ...fakeIo().opts, onStatus: () => { throw new Error('tela quebrada'); } });
  await a.start();
  a.setSound('riacho');
  await flush();
  assert.equal(starts(), 1);
  assert.equal(a.status('riacho'), 'ready');
  assert.equal(errors.mock.callCount(), 2, 'o erro vai para o console (loading e ready)');
  errors.mock.restore();
  a.destroy();
});

test('Ambience: ordem qualquer de trocar, start e cargas — no fim, o escolhido toca e só ele está no cache', async () => {
  // Procura corridas (som escolhido sem fonte, fonte de outro som, buffer esquecido no cache): sequências
  // aleatórias com cargas que terminam fora de ordem. Invariantes ao assentar: fonte ⇔ há som escolhido
  // (todas as cargas dão certo) e é dele; nada no fade-out; só o escolhido 'ready'; nada preso em 'loading'.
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
        a.setSound(rnd() < 0.2 ? null : ids[Math.floor(rnd() * ids.length)]!);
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
    const st = inner(a);
    assert.equal(st.retiring.size, 0, `rodada ${round}: fade-out pendurado`);
    assert.equal(st.voice?.id ?? null, st.sound, `rodada ${round}: escolhido ${st.sound}, fonte de ${st.voice?.id ?? null}`);
    for (const id of ids) {
      assert.notEqual(a.status(id), 'loading', `rodada ${round}: ${id} preso em loading`);
      assert.equal(a.status(id) === 'ready', id === st.sound, `rodada ${round}: ${id} ${a.status(id)} (escolhido ${st.sound})`);
    }
    a.destroy();
  }
});

test('Ambience com a saída compartilhada (AudioOut): usa o contexto dela, liga o teto em ambientIn e não o fecha', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const out = new FakeOut();
  const io = fakeIo();
  const a = new Ambience({ ...io.opts, out });
  a.setVolume(100);
  a.setSound('chuva');
  await a.start();
  assert.equal(created, 0, 'nenhum AudioContext próprio');
  assert.equal(out.ensured, 1, 'o contexto vem do ensure() da saída, dentro do start');
  const bus = out.ctx.gains[0];
  const limiter = bus.outputs[0] as OutNode;
  const shaper = limiter.outputs[0] as OutNode;
  assert.equal(limiter.kind, 'compressor');
  assert.equal(shaper.kind, 'shaper');
  assert.deepEqual(shaper.outputs, [out.ambient], 'o teto do fundo entra na mistura, não na saída direto');
  assert.equal(bus.gain.value, busGain(100, false), 'os níveis do fundo não mudam');
  assert.equal(limiter.threshold.value, LIMITER.threshold);
  await flush();
  assert.equal(out.ctx.sources.length, 1, 'o som toca no contexto da saída');
  a.destroy();
  assert.equal(out.ctx.closed, 0, 'o contexto é da saída: o Ambience não fecha');
  assert.ok(shaper.disconnected && bus.disconnected);
});
