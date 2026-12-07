import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_PAUSE_MS, CHARS_PER_SECOND, ESTIMATE_TICK_MS, JUMP_DELAY_MS, Narrator, WATCHDOG_FACTOR,
  WATCHDOG_SLACK_MS, loadVoices, sortVoices,
} from './narrator.ts';
import { FakeSynth, asDeps, buildTestModel, fakeVoice } from './narrator-test-helpers.ts';
import type { ReadingModel } from './types.ts';

// Palavras: 0 Hello(0) 1 brave(6) 2 new(12) 3 world(16) | 4 It(23) 5 is(26) 6 late(29)
//           [bloco 1 é código, não falado] | 7 Second(0) 8 block(7) 9 here(13)
// Frases:   0 = palavras 0–3 (bloco 0), 1 = 4–6 (bloco 0), 2 = 7–9 (bloco 2)
const SPEC = [['Hello brave new world.', 'It is late.'], { code: 'x = 1' }, ['Second block here.']];

function setup(t: TestContext, model: ReadingModel = buildTestModel(SPEC)) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 0 });
  const synth = new FakeSynth();
  const log: string[] = [];
  const n = new Narrator(model, {
    onWord: (i) => log.push('w' + i),
    onPlayState: (p) => log.push(p ? 'play' : 'pause'),
    onEnd: () => log.push('end'),
    onNotice: (m) => log.push('notice:' + m),
  }, asDeps(synth));
  const tick = (ms: number) => t.mock.timers.tick(ms);
  return { n, synth, log, model, tick };
}

test('o modelo de teste tem offsets coerentes', () => {
  const m = buildTestModel(SPEC);
  assert.equal(m.words.length, 10);
  assert.equal(m.sentences.length, 3);
  for (const w of m.words) assert.match(m.blocks[w.block].text.slice(w.start, w.end), /^[\w']+$/);
  assert.equal(m.blocks[0].text.slice(m.words[5].start, m.words[5].end), 'is');
  assert.equal(m.sentences[1].lastWord, 6);
});

test('uma utterance por frase, encadeadas, com pausa só entre blocos, e o fim', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.play();
  assert.deepEqual(log, ['play']);
  assert.equal(synth.spoken.length, 1);
  assert.equal(synth.last.text, 'Hello brave new world.');
  assert.equal(synth.last.lang, 'en');
  assert.equal(synth.last.rate, 1);

  synth.last.end();
  assert.equal(synth.spoken.length, 2, 'mesmo bloco: sem pausa');
  assert.equal(synth.last.text, 'It is late.');
  assert.equal(n.current, 4);

  synth.last.end();
  assert.equal(n.current, 7);
  assert.equal(synth.spoken.length, 2, 'troca de bloco: espera a pausa');
  tick(BLOCK_PAUSE_MS - 1);
  assert.equal(synth.spoken.length, 2);
  tick(1);
  assert.equal(synth.spoken.length, 3);
  assert.equal(synth.last.text, 'Second block here.');

  synth.last.end();
  assert.equal(n.playing, false);
  assert.deepEqual(log, ['play', 'w4', 'w7', 'pause', 'end']);
  tick(10_000);
  assert.equal(synth.spoken.length, 3);
});

test('a utterance começa na palavra atual e vai até o fim da frase', (t) => {
  const { n, synth } = setup(t);
  n.jumpTo(2);
  n.play();
  assert.equal(synth.last.text, 'new world.');
});

test('boundary de palavra: início do trecho + charIndex → última palavra com start <= posição', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.play();
  synth.last.boundary(0);
  assert.deepEqual(log, ['play'], 'a palavra 0 já era a atual');
  synth.last.boundary(6);
  assert.equal(n.current, 1);
  synth.last.boundary(8);
  assert.equal(n.current, 1);
  synth.last.boundary(15, 'sentence');
  assert.equal(n.current, 1, 'boundary que não é de palavra não conta');

  n.jumpTo(5);
  tick(JUMP_DELAY_MS);
  assert.equal(synth.last.text, 'is late.');
  synth.last.boundary(3); // 26 + 3 = 29 → "late"
  assert.equal(n.current, 6);
});

test('estimativa: liga sem boundary, desliga no primeiro boundary e não volta para a mesma voz', (t) => {
  const { n, synth, tick } = setup(t);
  n.play();
  tick(1000);
  assert.equal(n.current, 0, 'a estimativa só começa no onstart');
  synth.last.start();
  tick(ESTIMATE_TICK_MS);
  assert.equal(n.current, 0);
  tick(480); // 0,54 s × 14,5 = 7,8 caracteres → "brave" (6)
  assert.equal(n.current, 1);
  tick(360); // 0,9 s → 13 caracteres → "new" (12)
  assert.equal(n.current, 2);

  synth.last.boundary(16);
  assert.equal(n.current, 3);
  synth.last.boundary(12); // a voz manda: pode até voltar
  assert.equal(n.current, 2);
  tick(2000);
  assert.equal(n.current, 2, 'estimativa desligada');

  synth.last.end();
  synth.last.start();
  tick(2000);
  assert.equal(n.current, 4, 'voz confiável: sem estimativa na próxima frase');
});

test('estimativa usa a velocidade e não passa da frase', (t) => {
  const { n, synth, tick } = setup(t);
  n.setRate(2);
  n.play();
  assert.equal(synth.last.rate, 2);
  synth.last.start();
  tick(240); // 0,24 s × 29 = 6,96 → "brave"
  assert.equal(n.current, 1);
  tick(3000);
  assert.equal(n.current, 3, 'para na última palavra da frase');
});

test('voz nova sem prova de boundary volta a estimar; voz nula usa default:lang', (t) => {
  const { n, synth, tick } = setup(t);
  n.play();
  assert.equal(synth.last.voice, null);
  assert.equal(synth.last.lang, 'en');
  synth.last.start();
  synth.last.boundary(6); // 'default:en' fica confiável
  n.jumpTo(0);
  tick(JUMP_DELAY_MS);
  synth.last.start();
  tick(2000);
  assert.equal(n.current, 0, 'default:en já é confiável');

  const v = fakeVoice('Google UK English Female', 'en-GB', false, 'google-uk');
  n.setVoice(v);
  tick(JUMP_DELAY_MS);
  assert.equal(synth.last.voice, v);
  assert.equal(synth.last.lang, 'en-GB');
  synth.last.start();
  tick(600);
  assert.equal(n.current, 1, 'voz nova: estima');
});

test('pausar cancela e lembra a palavra; continuar fala dela', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.play();
  synth.last.start();
  synth.last.boundary(12);
  n.pause();
  assert.equal(n.playing, false);
  assert.equal(synth.cancels, 1);
  assert.equal(n.current, 2);
  tick(10_000);
  assert.equal(synth.spoken.length, 1, 'o onend do cancel não encadeia');
  assert.deepEqual(log, ['play', 'w2', 'pause']);

  n.toggle();
  assert.equal(n.playing, true);
  assert.equal(synth.spoken.length, 2);
  assert.equal(synth.last.text, 'new world.');
});

test('eventos de utterance velha são ignorados', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.play();
  const old = synth.last;
  n.jumpTo(4);
  old.start();
  old.boundary(6);
  old.end();
  old.fail('synthesis-failed');
  assert.deepEqual(log, ['play', 'w4']);
  tick(JUMP_DELAY_MS);
  assert.equal(synth.spoken.length, 2);
  assert.equal(synth.last.text, 'It is late.');
  assert.equal(n.playing, true);
});

test('três jumpTo em menos de 140 ms viram um speak só, e tocando não pisca o estado', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.play();
  n.jumpTo(1);
  tick(50);
  n.jumpTo(2);
  tick(50);
  n.jumpTo(5);
  tick(JUMP_DELAY_MS - 1);
  assert.equal(synth.spoken.length, 1);
  tick(1);
  assert.equal(synth.spoken.length, 2);
  assert.equal(synth.last.text, 'is late.');
  tick(1000);
  assert.equal(synth.spoken.length, 2);
  assert.deepEqual(log, ['play', 'w1', 'w2', 'w5']);
});

test('jumpTo com play=true começa a tocar depois do atraso', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.jumpTo(8, true);
  assert.deepEqual(log, ['w8', 'play']);
  assert.equal(synth.spoken.length, 0);
  tick(JUMP_DELAY_MS);
  assert.equal(synth.last.text, 'block here.');
});

test('setRate tocando recomeça da palavra atual com a velocidade nova', (t) => {
  const { n, synth, tick } = setup(t);
  n.play();
  synth.last.boundary(12);
  n.setRate(1.2);
  tick(JUMP_DELAY_MS);
  assert.equal(synth.spoken.length, 2);
  assert.equal(synth.last.text, 'new world.');
  assert.equal(synth.last.rate, 1.2);
});

test('pausar na pausa entre blocos cancela o timer', (t) => {
  const { n, synth, tick } = setup(t);
  n.jumpTo(4, true);
  tick(JUMP_DELAY_MS);
  synth.last.end();
  n.pause();
  tick(10_000);
  assert.equal(synth.spoken.length, 1);
  assert.equal(n.current, 7);
});

test('erro de síntese para e avisa; not-allowed vira aviso amigável', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.play();
  synth.last.start();
  synth.last.fail('synthesis-failed');
  assert.equal(n.playing, false);
  assert.equal(log[1], 'pause');
  assert.match(log[2], /^notice:/);
  tick(10_000);
  assert.equal(synth.spoken.length, 1);
  assert.equal(n.current, 0, 'sem estimativa pendente');

  n.play();
  synth.last.fail('not-allowed');
  assert.match(log[log.length - 1], /^notice:.*play/);
  assert.equal(n.playing, false);
});

test('nosso próprio cancel (pausa, salto) segue ignorado: sem aviso e sem pausa dupla', (t) => {
  const { n, log, tick } = setup(t);
  n.play();
  n.pause(); // o FakeSynth dispara interrupted + end da utterance cancelada
  n.play();
  n.jumpTo(4);
  tick(JUMP_DELAY_MS);
  assert.equal(n.playing, true);
  assert.deepEqual(log, ['play', 'pause', 'play', 'w4']);
});

test('interrupted/canceled da geração atual vem de fora: para sem aviso e o play continua da palavra', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.play();
  synth.last.start();
  synth.last.boundary(12);
  synth.last.fail('interrupted');
  assert.equal(n.playing, false);
  assert.deepEqual(log, ['play', 'w2', 'pause']);
  synth.last.end(); // o onend que vem atrás do cancel externo já é de geração velha
  tick(60_000);
  assert.deepEqual(log, ['play', 'w2', 'pause']);
  assert.equal(synth.spoken.length, 1);

  n.play();
  assert.equal(synth.last.text, 'new world.');
  synth.last.fail('canceled');
  assert.equal(n.playing, false);
  assert.ok(!log.some((l) => l.startsWith('notice:')));
});

// Vigia: a frase 0 tem 22 caracteres a 1×: 22 / 14,5 s × 1,6 + 3 s.
const dog = (chars: number, rate = 1) => Math.ceil((chars / (CHARS_PER_SECOND * rate)) * 1000 * WATCHDOG_FACTOR + WATCHDOG_SLACK_MS);

test('vigia: sem onend, cancela e continua da palavra seguinte à atual', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.play();
  synth.last.start();
  synth.last.boundary(6); // palavra 1
  tick(dog(22) - 1);
  assert.equal(synth.spoken.length, 1);
  tick(1);
  assert.equal(synth.cancels, 1);
  assert.equal(synth.spoken.length, 2);
  assert.equal(synth.last.text, 'new world.');
  assert.equal(n.current, 2);
  assert.equal(n.playing, true);
  assert.deepEqual(log, ['play', 'w1', 'w2']);
});

test('vigia: a duração conta o trecho falado e a velocidade', (t) => {
  const { n, synth, tick } = setup(t);
  n.setRate(0.5);
  n.jumpTo(2);
  n.play(); // "new world." = 10 caracteres
  synth.last.start();
  tick(dog(10, 0.5) - 1);
  assert.equal(synth.spoken.length, 1);
  tick(1);
  assert.equal(synth.spoken.length, 2);
});

test('vigia: sem onstart também dispara (armado no speak)', (t) => {
  const { n, synth, tick } = setup(t);
  n.play();
  tick(dog(22));
  assert.equal(synth.spoken.length, 2);
  assert.equal(synth.last.text, 'brave new world.');
});

test('vigia: palavra atual é a última da frase, vai à primeira da próxima', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.jumpTo(3);
  n.play();
  synth.last.start();
  tick(dog(6));
  assert.equal(synth.last.text, 'It is late.');
  assert.equal(n.current, 4);
  assert.deepEqual(log, ['w3', 'play', 'w4']);
});

test('vigia: na última palavra do artigo termina como no fim normal', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.jumpTo(9);
  n.play();
  synth.last.start();
  tick(dog(5));
  assert.equal(n.playing, false);
  assert.deepEqual(log, ['w9', 'play', 'pause', 'end']);
  tick(60_000);
  assert.equal(synth.spoken.length, 1);
  n.play();
  assert.equal(n.current, 0);
});

test('vigia: não dispara quando o onend chega a tempo', (t) => {
  const { n, synth, tick } = setup(t);
  n.play();
  synth.last.start();
  tick(5000);
  synth.last.end();
  assert.equal(synth.spoken.length, 2);
  assert.equal(synth.last.text, 'It is late.');
  assert.equal(synth.cancels, 0);
  tick(dog(22) - 5000 - 1); // o vigia da frase 0 não pode cortar a frase 1
  assert.equal(synth.cancels, 0);
});

test('vigia: limpo em pause, salto e destroy', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.play();
  synth.last.start();
  n.pause();
  tick(60_000);
  assert.equal(synth.spoken.length, 1);

  n.play();
  synth.last.start();
  n.jumpTo(4);
  tick(JUMP_DELAY_MS);
  assert.equal(synth.last.text, 'It is late.');
  const spoken = synth.spoken.length;
  synth.last.start();
  n.destroy();
  const cancels = synth.cancels;
  tick(60_000);
  assert.equal(synth.spoken.length, spoken);
  assert.equal(synth.cancels, cancels);
  assert.ok(!log.includes('end'));
});

test('vigia: erro de síntese também o limpa', (t) => {
  const { n, synth, tick } = setup(t);
  n.play();
  synth.last.start();
  synth.last.fail('synthesis-failed');
  tick(60_000);
  assert.equal(synth.spoken.length, 1);
});

test('backSentence, forwardSentence e as pontas', (t) => {
  const { n, synth, log } = setup(t);
  n.jumpTo(6);
  n.backSentence();
  assert.equal(n.current, 4, 'passou mais de uma palavra: início da frase');
  n.backSentence();
  assert.equal(n.current, 0, 'no início: frase anterior');
  n.jumpTo(5);
  n.backSentence();
  assert.equal(n.current, 0, 'só uma palavra depois do início: frase anterior');
  n.jumpTo(1);
  n.backSentence();
  assert.equal(n.current, 0, 'primeira frase: vai ao início');

  log.length = 0;
  n.backSentence();
  n.backWord();
  assert.deepEqual(log, [], 'na primeira palavra, voltar não faz nada');

  n.forwardSentence();
  assert.equal(n.current, 4);
  n.forwardSentence();
  assert.equal(n.current, 7, 'pula o bloco não falado');
  n.forwardWord();
  assert.equal(n.current, 8);
  n.jumpTo(9);
  log.length = 0;
  n.forwardSentence();
  n.forwardWord();
  assert.deepEqual(log, [], 'na última palavra, avançar não faz nada');

  n.jumpTo(99);
  assert.equal(n.current, 9);
  n.jumpTo(-3);
  assert.equal(n.current, 0);
  assert.equal(synth.spoken.length, 0, 'parado, salto não fala');
});

test('play depois do fim recomeça da palavra 0', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.jumpTo(8, true);
  tick(JUMP_DELAY_MS);
  synth.last.end();
  assert.deepEqual(log.slice(-2), ['pause', 'end']);
  assert.equal(n.current, 8);
  n.play();
  assert.equal(n.current, 0);
  assert.deepEqual(log.slice(-2), ['w0', 'play']);
  assert.equal(synth.last.text, 'Hello brave new world.');
});

test('destroy não deixa evento nem timer pendente', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.play();
  synth.last.start();
  synth.last.end();
  synth.last.start(); // frase 1, com estimativa ligada
  const before = log.length;
  const cancels = synth.cancels;
  n.destroy();
  assert.equal(synth.cancels, cancels + 1);
  tick(60_000);
  assert.equal(log.length, before);
  assert.equal(synth.spoken.length, 2);
  n.play();
  n.jumpTo(3, true);
  n.forwardWord();
  tick(1000);
  assert.equal(log.length, before);
  assert.equal(synth.spoken.length, 2);
});

test('destroy com salto pendente', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.play();
  n.jumpTo(5);
  const before = log.length;
  n.destroy();
  tick(10_000);
  assert.equal(synth.spoken.length, 1);
  assert.equal(log.length, before);
});

test('destroy na pausa entre blocos', (t) => {
  const { n, synth, log, tick } = setup(t);
  n.jumpTo(4, true);
  tick(JUMP_DELAY_MS);
  synth.last.end();
  const before = log.length;
  n.destroy();
  tick(10_000);
  assert.equal(synth.spoken.length, 1);
  assert.equal(log.length, before);
});

test('modelo sem palavras: play e saltos não fazem nada', (t) => {
  const { n, synth, log } = setup(t, buildTestModel([{ code: 'x' }]));
  n.play();
  n.jumpTo(3, true);
  n.forwardSentence();
  assert.deepEqual(log, []);
  assert.equal(synth.spoken.length, 0);
});

test('sem speechSynthesis no ambiente: avisa e não toca', () => {
  const log: string[] = [];
  const n = new Narrator(buildTestModel(SPEC), {
    onWord: () => {}, onPlayState: (p) => log.push(String(p)), onEnd: () => {}, onNotice: (m) => log.push(m),
  });
  n.play();
  assert.equal(n.playing, false);
  assert.equal(log.length, 1);
});

test('sortVoices: só o idioma; locais, depois en-US, depois nome', () => {
  const voices = [
    fakeVoice('Zed', 'en-GB', true),
    fakeVoice('Google US English', 'en-US', false),
    fakeVoice('Alex', 'en_US', true),
    fakeVoice('Google UK English Male', 'en-GB', false),
    fakeVoice('Amélie', 'fr-FR', true),
    fakeVoice('Bob', 'EN-us', true),
    fakeVoice('Ana', 'en-AU', true),
  ];
  assert.deepEqual(sortVoices(voices, 'en').map((v) => v.name),
    ['Alex', 'Bob', 'Ana', 'Zed', 'Google US English', 'Google UK English Male']);
  assert.deepEqual(sortVoices(voices, 'en_GB').map((v) => v.name).length, 6);
  assert.deepEqual(sortVoices(voices, 'FR').map((v) => v.name), ['Amélie']);
  assert.deepEqual(sortVoices(voices, 'de'), []);
  assert.equal(voices[0].name, 'Zed', 'não muda a lista original');
});

test('sortVoices em outro idioma: só local e depois nome', () => {
  const voices = [fakeVoice('B', 'pt-PT', false), fakeVoice('C', 'pt-BR', true), fakeVoice('A', 'pt-BR', false)];
  assert.deepEqual(sortVoices(voices, 'pt-BR').map((v) => v.name), ['C', 'A', 'B']);
});

test('loadVoices: resolve na hora quando já há vozes', async () => {
  const synth = new FakeSynth();
  synth.voices = [fakeVoice('A', 'en-US')];
  const voices = await loadVoices(asDeps(synth).synth);
  assert.equal(voices.length, 1);
  assert.equal(synth.listenerCount, 0);
});

test('loadVoices: espera voiceschanged', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const synth = new FakeSynth();
  const p = loadVoices(asDeps(synth).synth);
  synth.fireVoicesChanged(); // ainda vazio: segue esperando
  synth.voices = [fakeVoice('A', 'en-US'), fakeVoice('B', 'en-GB')];
  synth.fireVoicesChanged();
  const voices = await p;
  assert.equal(voices.length, 2);
  assert.equal(synth.listenerCount, 0);
});

test('loadVoices: desiste em 1,5 s com o que houver', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const synth = new FakeSynth();
  let done = false;
  const p = loadVoices(asDeps(synth).synth).then((v) => { done = true; return v; });
  t.mock.timers.tick(1499);
  await Promise.resolve();
  assert.equal(done, false);
  t.mock.timers.tick(1);
  assert.deepEqual(await p, []);
  assert.equal(synth.listenerCount, 0);
});

test('loadVoices sem speechSynthesis no ambiente: lista vazia', async () => {
  assert.deepEqual(await loadVoices(), []);
});
