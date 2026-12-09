import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AudioOut } from './audio-out.ts';
import { FakeContext, type FakeNode } from './audio-test-helpers.ts';
import { PEAK_CEILING } from './ambience.ts';

function make() {
  const contexts: FakeContext[] = [];
  const out = new AudioOut({
    createContext: () => {
      const c = new FakeContext();
      c.state = 'suspended';
      contexts.push(c);
      return c as unknown as AudioContext;
    },
  });
  return { out, contexts };
}

test('AudioOut: nada antes do ensure; o ensure cria o contexto na hora (síncrono) e o retoma', () => {
  const { out, contexts } = make();
  assert.equal(out.context, null);
  assert.equal(out.voiceIn, null);
  assert.equal(out.ambientIn, null);
  const ctx = out.ensure() as unknown as FakeContext;
  assert.equal(contexts.length, 1, 'criado dentro da chamada');
  assert.equal(ctx.resumed, 1);
  assert.equal(out.context, ctx as unknown as AudioContext);
  assert.equal(out.ensure() as unknown, ctx, 'o mesmo contexto depois');
  assert.equal(contexts.length, 1);
});

test('AudioOut: voz e fundo somam num teto de −1 dBFS ligado à saída', () => {
  const { out } = make();
  const ctx = out.ensure() as unknown as FakeContext;
  const voice = out.voiceIn as unknown as FakeNode;
  const ambient = out.ambientIn as unknown as FakeNode;
  assert.notEqual(voice, ambient);
  const ceiling = voice.outputs[0];
  assert.equal(ceiling.kind, 'shaper');
  assert.deepEqual(ambient.outputs, [ceiling]);
  assert.deepEqual(ceiling.outputs, [ctx.destination]);
  const max = Math.max(...Array.from(ceiling.curve!, Math.abs));
  assert.ok(max <= PEAK_CEILING + 1e-7);
});

test('AudioOut: destroy desliga e fecha; ensure depois lança; destroy repetido não faz nada', () => {
  const { out } = make();
  const ctx = out.ensure() as unknown as FakeContext;
  const voice = out.voiceIn as unknown as FakeNode;
  out.destroy();
  out.destroy();
  assert.equal(ctx.closed, 1);
  assert.ok(voice.disconnected);
  assert.equal(out.context, null);
  assert.throws(() => out.ensure(), /encerrada/);
});

test('AudioOut: destroy antes do ensure não cria contexto', () => {
  const { out, contexts } = make();
  out.destroy();
  assert.equal(contexts.length, 0);
});
