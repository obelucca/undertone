import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { AMBIENT_CEILING, Ambience, busGain, DUCK_FACTOR } from './ambience.ts';

test('busGain: teto, divisão por √camadas, ducking e zero', () => {
  assert.equal(busGain(100, 1, false), AMBIENT_CEILING);
  assert.equal(AMBIENT_CEILING, 0.3);
  assert.ok(Math.abs(busGain(100, 4, false) - 0.15) < 1e-12);
  assert.ok(Math.abs(busGain(100, 1, true) - 0.3 * DUCK_FACTOR) < 1e-12);
  assert.equal(busGain(100, 0, false), 0);
  assert.equal(busGain(0, 3, false), 0);
  for (let m = 0; m <= 150; m += 10) for (let l = 1; l <= 6; l++) {
    for (const d of [false, true]) assert.ok(busGain(m, l, d) <= AMBIENT_CEILING + 1e-12);
  }
});

// ---- AudioContext falso mínimo: registra a ordem das chamadas
const log: string[] = [];
let created = 0;

class FakeParam {
  name: string;
  value = 0;
  constructor(name: string) { this.name = name; }
  setTargetAtTime(v: number, _t: number, tc: number) { log.push(`${this.name}.target ${v.toFixed(4)} tc=${tc}`); }
}
class FakeNode {
  name: string;
  gain = new FakeParam('?');
  constructor(name: string) { this.name = name; this.gain = new FakeParam(`${name}.gain`); }
  connect() {}
  disconnect() {}
}
class FakeSource extends FakeNode {
  buffer: unknown = null;
  loop = false;
  start(_when: number, offset: number) { log.push(`${this.name}.start offset=${offset > 0 ? 'rand' : '0'}`); }
  stop() { log.push(`${this.name}.stop`); }
}
class FakeBuffer {
  duration = 12;
  copyToChannel() {}
}
class FakeContext {
  currentTime = 0;
  sampleRate = 8000;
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
  createBufferSource() { return new FakeSource(`src${++n}`); }
  createBuffer() { log.push('buffer.new'); return new FakeBuffer(); }
}
let n = 0;
(globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeContext;

afterEach(() => { log.length = 0; created = 0; n = 0; mock.timers.reset(); });

test('Ambience: contexto síncrono no start, estado guardado aplicado nele', async () => {
  const a = new Ambience();
  a.setMaster(100);
  a.setLayer('chuva', { on: true, volume: 80 });
  assert.equal(created, 0, 'nada de AudioContext antes do start');
  const p = a.start();
  assert.equal(created, 1, 'AudioContext criado antes de qualquer await');
  await p;
  assert.ok(log.includes('buffer.new'));
  assert.ok(log.some((l) => l.endsWith('.start offset=rand')));
  await a.start();
  assert.equal(created, 1, 'start repetido reaproveita o contexto');
  a.destroy();
  assert.ok(log.includes('ctx.close'));
});

test('Ambience: fade antes do stop, religar cria fonte nova, bus acompanha as camadas', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const a = new Ambience();
  await a.start();
  a.setMaster(100);
  a.setLayer('chuva', { on: true, volume: 50 });
  a.setLayer('rosa', { on: true, volume: 50 });
  assert.ok(log.some((l) => /target 0\.2121/.test(l)), 'bus = 0,3/√2 com duas camadas');
  log.length = 0;
  a.setLayer('rosa', { on: false, volume: 50 });
  assert.ok(log.some((l) => /target 0\.0000 tc=0\.2/.test(l)), 'fade-out da camada');
  assert.ok(!log.some((l) => l.endsWith('.stop')), 'fonte ainda não parou');
  assert.ok(log.some((l) => /target 0\.3000/.test(l)), 'bus volta a 0,3 com uma camada');
  log.length = 0;
  a.setLayer('rosa', { on: true, volume: 50 }); // religa durante o fade-out
  assert.equal(log.filter((l) => l.endsWith('.start offset=rand')).length, 1, 'fonte nova');
  mock.timers.tick(2000);
  assert.equal(log.filter((l) => l.endsWith('.stop')).length, 1, 'só a velha para, depois do fade');
  log.length = 0;
  a.duck(true);
  assert.ok(log.some((l) => /target 0\.1485/.test(l)), 'ducking: 0,3/√2 × 0,7');
  a.destroy();
});
