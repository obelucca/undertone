import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { NeuralVoiceId, TtsResponse, TtsWordSpan } from '../core/types.ts';
import { MAX_THREADS, TtsDispatcher, packageRoot, resolveThreads, type DispatcherDeps } from './dispatcher.ts';
import type { TtsAudio, TtsEngine } from './engine.ts';

/** Promessa que o teste resolve na hora que quiser. */
function deferred<T>(): { promise: Promise<T>; resolve(v: T): void; reject(e: unknown): void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

function audio(n = 4): TtsAudio {
  return { pcm: new Float32Array(n), sampleRate: 24_000, starts: [0], ends: [n / 24_000], duration: n / 24_000, rms: 0.1, peak: 0.5, timing: 'exact' };
}

class FakeEngine implements TtsEngine {
  readonly voice: NeuralVoiceId;
  loads = 0;
  released = 0;
  calls: { text: string; words: TtsWordSpan[]; rate: number }[] = [];
  pending: ReturnType<typeof deferred<TtsAudio>>[] = [];
  loadResult: Promise<void> = Promise.resolve();
  constructor(voice: NeuralVoiceId) {
    this.voice = voice;
  }
  async load(): Promise<void> {
    this.loads++;
    return this.loadResult;
  }
  synth(text: string, words: TtsWordSpan[], rate: number): Promise<TtsAudio> {
    this.calls.push({ text, words, rate });
    const d = deferred<TtsAudio>();
    this.pending.push(d);
    return d.promise;
  }
  async release(): Promise<void> {
    this.released++;
  }
}

function setup(over: { [K in keyof DispatcherDeps]?: DispatcherDeps[K] } = {}) {
  const posted: { msg: TtsResponse; transfer?: Transferable[] }[] = [];
  const engines: FakeEngine[] = [];
  const created: { voice: NeuralVoiceId; base: string; threads: number }[] = [];
  let clock = 1000;
  const d = new TtsDispatcher({
    createEngine(voice, base, threads) {
      created.push({ voice, base, threads });
      const e = new FakeEngine(voice);
      engines.push(e);
      return e;
    },
    post: (msg, transfer) => posted.push({ msg, transfer }),
    origin: () => 'chrome-extension://abc',
    isolated: () => true,
    cores: () => 8,
    now: () => (clock += 10),
    // padrão dos testes: a volta ao laço é só uma microtarefa (o flush cobre); o teste da volta injeta a dele
    yieldTask: () => Promise.resolve(),
    ...over,
  });
  return { d, posted, engines, created, msgs: () => posted.map((p) => p.msg) };
}

const BASE = 'chrome-extension://abc/';
const words = [{ start: 0, end: 5 }];

describe('resolveThreads', () => {
  test('pedido inteiro ≥ 1 vale, até o teto', () => {
    assert.equal(resolveThreads(1, 8, true), 1);
    assert.equal(resolveThreads(3, 8, true), 3);
    assert.equal(resolveThreads(16, 32, true), MAX_THREADS);
  });
  test('sem pedido válido: min(4, núcleos − 1), no mínimo 1', () => {
    assert.equal(resolveThreads(0, 8, true), 4);
    assert.equal(resolveThreads(0, 4, true), 3);
    assert.equal(resolveThreads(Number.NaN, 2, true), 1);
    assert.equal(resolveThreads(-2, 1, true), 1);
    assert.equal(resolveThreads(2.5, 0, true), 1); // núcleos desconhecidos contam como 2
  });
  test('sem isolamento (sem SharedArrayBuffer): sempre 1', () => {
    assert.equal(resolveThreads(4, 8, false), 1);
    assert.equal(resolveThreads(0, 8, false), 1);
  });
});

describe('packageRoot', () => {
  const ORIGIN = 'chrome-extension://abc';
  test('aceita só a raiz da própria extensão, com a barra', () => {
    assert.equal(packageRoot('chrome-extension://abc/', ORIGIN), 'chrome-extension://abc/');
  });
  test('recusa sem a barra, outro id, outra origem, subpasta e lixo', () => {
    for (const base of [
      'chrome-extension://abc', 'chrome-extension://abc.evil/', 'chrome-extension://abcd/', 'https://x/',
      'chrome-extension://abc/ort/', 'chrome-extension://abc/?x', 'chrome-extension://abc/#x', '/', '', 'lixo', ' chrome-extension://abc/',
      42, null, undefined, {}, ['chrome-extension://abc/'],
    ]) {
      assert.equal(packageRoot(base, ORIGIN), null, JSON.stringify(base));
    }
  });
});

describe('TtsDispatcher', () => {
  test('load cria o motor com base e threads, carrega e responde loaded com o tempo e o isolamento', async () => {
    const { d, created, engines, msgs } = setup();
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 0 });
    await flush();
    assert.deepEqual(created, [{ voice: 'kitten-bella', base: BASE, threads: 4 }]);
    assert.equal(engines[0].loads, 1);
    assert.deepEqual(msgs(), [{ type: 'loaded', voice: 'kitten-bella', ms: 10, threads: 4, isolated: true }]);
  });

  test('erro na carga (no createEngine ou no load) vira error de stage load, sem id', async () => {
    const { d, msgs } = setup({ createEngine: () => { throw new Error('modelo sumiu'); } });
    d.handle({ type: 'load', voice: 'piper-kristin', base: BASE, threads: 1 });
    await flush();
    assert.deepEqual(msgs(), [{ type: 'error', id: null, stage: 'load', message: 'modelo sumiu' }]);

    const failing = new FakeEngine('kitten-bella');
    failing.loadResult = Promise.reject(new Error('wasm recusado'));
    failing.loadResult.catch(() => {});
    const s = setup({ createEngine: () => failing });
    s.d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 1 });
    await flush();
    assert.deepEqual(s.msgs(), [{ type: 'error', id: null, stage: 'load', message: 'wasm recusado' }]);
    // e o synth seguinte não tem motor
    s.d.handle({ type: 'synth', id: 1, text: 'Hello', words, rate: 1 });
    await flush();
    assert.deepEqual(s.msgs()[1], { type: 'error', id: 1, stage: 'synth', message: 'A voz não está carregada.' });
  });

  test('load que lança depois de criar o motor: o motor é solto antes do erro', async () => {
    const failing = new FakeEngine('kitten-bella');
    failing.loadResult = Promise.reject(new Error('sessão criada, depois falhou'));
    failing.loadResult.catch(() => {});
    const { d, msgs } = setup({ createEngine: () => failing });
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 0 });
    await flush();
    assert.equal(failing.released, 1);
    assert.deepEqual(msgs(), [{ type: 'error', id: null, stage: 'load', message: 'sessão criada, depois falhou' }]);
  });

  test('base que não é a raiz da extensão: erro de load sem criar motor', async () => {
    for (const base of ['chrome-extension://abc', 'chrome-extension://abc.evil/', 'https://x/', 'lixo']) {
      const { d, created, msgs } = setup();
      d.handle({ type: 'load', voice: 'kitten-bella', base, threads: 0 });
      await flush();
      assert.deepEqual(created, [], base);
      assert.deepEqual(msgs(), [{ type: 'error', id: null, stage: 'load', message: 'base fora da extensão' }]);
    }
  });

  test('synth antes de load: erro com o id', async () => {
    const { d, msgs } = setup();
    d.handle({ type: 'synth', id: 7, text: 'Hello', words, rate: 1 });
    await flush();
    assert.deepEqual(msgs(), [{ type: 'error', id: 7, stage: 'synth', message: 'A voz não está carregada.' }]);
  });

  test('synth em fila, um de cada vez, na ordem; o PCM vai transferido e com genMs', async () => {
    const { d, engines, posted } = setup();
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 0 });
    d.handle({ type: 'synth', id: 1, text: 'Hello', words, rate: 1 });
    d.handle({ type: 'synth', id: 2, text: 'world', words, rate: 0.9 });
    await flush();
    const e = engines[0];
    assert.deepEqual(e.calls.map((c) => c.text), ['Hello']); // o segundo espera o primeiro
    const a1 = audio();
    e.pending[0].resolve(a1);
    await flush();
    assert.deepEqual(e.calls.map((c) => [c.text, c.rate]), [['Hello', 1], ['world', 0.9]]);
    const p = posted[1];
    assert.equal(p.msg.type, 'audio');
    if (p.msg.type !== 'audio') return;
    assert.equal(p.msg.id, 1);
    assert.equal(p.msg.pcm, a1.pcm);
    assert.equal(p.msg.genMs, 10);
    assert.equal(p.msg.timing, 'exact');
    assert.deepEqual(p.transfer, [a1.pcm.buffer]);
  });

  test('drop tira da fila os synth abaixo do limite; o que estava rodando ainda responde (para o cache da página)', async () => {
    const { d, engines, msgs } = setup();
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 0 });
    for (const id of [1, 2, 3, 4]) d.handle({ type: 'synth', id, text: `t${id}`, words, rate: 1 });
    await flush();
    const e = engines[0];
    d.handle({ type: 'drop', below: 4 }); // 1 está rodando; 2 e 3 saem da fila
    e.pending[0].resolve(audio());
    await flush();
    assert.deepEqual(e.calls.map((c) => c.text), ['t1', 't4']);
    e.pending[1].resolve(audio());
    await flush();
    const audios = msgs().filter((m) => m.type === 'audio').map((m) => (m.type === 'audio' ? m.id : -1));
    assert.deepEqual(audios, [1, 4]);
  });

  test('cada job começa depois de uma volta ao laço: o drop que chega junto (ou durante o run) vale antes', async () => {
    const yields: Array<() => void> = [];
    const { d, engines, msgs } = setup({ yieldTask: () => new Promise<void>((r) => { yields.push(r); }) });
    const turn = async () => {
      while (yields.length) {
        yields.shift()!();
        await flush();
      }
    };
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 0 });
    d.handle({ type: 'synth', id: 1, text: 't1', words, rate: 1 });
    d.handle({ type: 'synth', id: 2, text: 't2', words, rate: 1 });
    assert.equal(engines.length, 0, 'nada começa dentro do handle');
    await turn();
    const e = engines[0];
    assert.deepEqual(e.calls.map((c) => c.text), ['t1']);
    e.pending[0].resolve(audio()); // o run 1 acaba; o 2 espera a volta
    await flush();
    assert.deepEqual(e.calls.map((c) => c.text), ['t1'], 'o 2 não começou antes da volta');
    d.handle({ type: 'drop', below: 3 }); // as mensagens que esperavam o run
    d.handle({ type: 'synth', id: 3, text: 't3', words, rate: 1 });
    await turn();
    assert.deepEqual(e.calls.map((c) => c.text), ['t1', 't3'], 'o 2 saiu da fila');
    e.pending[1].resolve(audio());
    await flush();
    // parado: o synth e o drop que chegam juntos (o Worker estava preso no run) — o velho não começa
    d.handle({ type: 'synth', id: 4, text: 'velho', words, rate: 1 });
    d.handle({ type: 'drop', below: 5 });
    d.handle({ type: 'synth', id: 5, text: 'salto', words, rate: 1 });
    await turn();
    assert.deepEqual(e.calls.map((c) => c.text), ['t1', 't3', 'salto']);
    assert.deepEqual(msgs().filter((m) => m.type === 'audio').map((m) => (m.type === 'audio' ? m.id : -1)), [1, 3]);
  });

  test('a volta ao laço padrão é um setTimeout 0 (macrotarefa)', async () => {
    const { d, engines } = setup({ yieldTask: undefined });
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 0 });
    d.handle({ type: 'synth', id: 1, text: 'a', words, rate: 1 });
    await Promise.resolve();
    assert.equal(engines.length, 0, 'microtarefa não basta');
    // duas voltas (antes do load e antes do synth); com a máquina carregada um timer fixo chega antes delas
    for (let i = 0; i < 200 && !engines[0]?.calls.length; i++) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(engines[0].calls.map((c) => c.text), ['a']);
  });

  test('erro de synth descartado por drop não é avisado; o não descartado é', async () => {
    const { d, engines, msgs } = setup();
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 0 });
    d.handle({ type: 'synth', id: 1, text: 'a', words, rate: 1 });
    d.handle({ type: 'synth', id: 2, text: 'b', words, rate: 1 });
    await flush();
    d.handle({ type: 'drop', below: 2 });
    engines[0].pending[0].reject(new Error('run 1'));
    await flush();
    engines[0].pending[1].reject(new Error('run 2'));
    await flush();
    assert.deepEqual(msgs().slice(1), [{ type: 'error', id: 2, stage: 'synth', message: 'run 2' }]);
  });

  test('drop nunca baixa o limite, e drop inválido é ignorado', async () => {
    const { d, engines, msgs } = setup();
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 0 });
    d.handle({ type: 'drop', below: 5 });
    d.handle({ type: 'drop', below: 2 });
    d.handle({ type: 'drop', below: Number.NaN });
    d.handle({ type: 'drop', below: Number.POSITIVE_INFINITY }); // recusado: mataria tudo o que viesse depois
    d.handle({ type: 'synth', id: 4, text: 'velho', words, rate: 1 });
    d.handle({ type: 'synth', id: 5, text: 'novo', words, rate: 1 });
    await flush();
    assert.deepEqual(engines[0].calls.map((c) => c.text), ['novo']);
    engines[0].pending[0].resolve(audio());
    await flush();
    assert.equal(msgs().filter((m) => m.type === 'audio').length, 1);
  });

  test('load zera o limite do drop: o Worker com motor novo aceita ids pequenos de novo', async () => {
    const { d, engines, msgs } = setup();
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 0 });
    d.handle({ type: 'drop', below: 50 });
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 0 });
    d.handle({ type: 'synth', id: 1, text: 'de novo', words, rate: 1 });
    await flush();
    assert.deepEqual(engines[1].calls.map((c) => c.text), ['de novo']);
    engines[1].pending[0].resolve(audio());
    await flush();
    assert.equal(msgs().filter((m) => m.type === 'audio').length, 1);
  });

  test('segundo load solta o motor anterior antes de criar o novo', async () => {
    const { d, engines, msgs } = setup();
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 0 });
    d.handle({ type: 'load', voice: 'piper-kristin', base: BASE, threads: 1 });
    await flush();
    assert.equal(engines.length, 2);
    assert.equal(engines[0].released, 1);
    assert.deepEqual(msgs().map((m) => (m.type === 'loaded' ? [m.voice, m.threads] : m.type)), [['kitten-bella', 4], ['piper-kristin', 1]]);
  });

  test('sem isolamento, o loaded diz isolated: false e threads 1', async () => {
    const { d, msgs } = setup({ isolated: () => false });
    d.handle({ type: 'load', voice: 'kitten-bella', base: BASE, threads: 4 });
    await flush();
    assert.deepEqual(msgs(), [{ type: 'loaded', voice: 'kitten-bella', ms: 10, threads: 1, isolated: false }]);
  });
});
