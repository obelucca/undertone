import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_PAUSE_MS, CHARS_PER_SECOND, DEFAULT_SPEED, ESTIMATE_TICK_MS, JUMP_DELAY_MS, LETTER_COST,
  MIN_CALIBRATION_MS, MIN_CALIBRATION_WEIGHT, Narrator, PAUSE_LONG, PAUSE_SHORT, WATCHDOG_FACTOR,
  WATCHDOG_SLACK_MS, loadVoices, sortVoices, syllables, weightTiming, wordAtUnits, wordWeights,
} from './narrator.ts';
import { FakeSynth, asDeps, buildTestModel, fakeVoice, wordSpans } from './narrator-test-helpers.ts';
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
  // Pesos: Hello 2,5 · brave 1,5 · new 1,3 → "brave" começa em 2,5 unidades (0,48 s a 5,2/s),
  // "new" em 4,0 (0,77 s), "world" em 5,3 (1,02 s).
  tick(480); // 0,54 s
  assert.equal(n.current, 1);
  tick(360); // 0,9 s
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
  tick(300); // a 2×, "brave" começa em 2,5 / 10,4 = 0,24 s e "new" em 4,0 / 10,4 = 0,38 s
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

test('setVolume: parado só guarda; a utterance sai com o volume; tocando recomeça da palavra atual', (t) => {
  const { n, synth, tick } = setup(t);
  n.play();
  assert.equal(synth.last.volume, 1, 'padrão: volume cheio');
  n.pause();
  n.setVolume(0.4);
  assert.equal(synth.spoken.length, 1, 'parado não fala');
  n.play();
  assert.equal(synth.last.volume, 0.4);
  synth.last.boundary(12);
  n.setVolume(0.7);
  n.setVolume(0.75); // arrastando: o atraso do restart junta os passos
  assert.equal(synth.spoken.length, 2, 'nada fala antes do atraso');
  tick(JUMP_DELAY_MS);
  assert.equal(synth.spoken.length, 3, 'uma retomada só');
  assert.equal(synth.last.text, 'new world.', 'da palavra atual');
  assert.equal(synth.last.volume, 0.75);
  n.setVolume(0.75); // o mesmo volume não recomeça
  tick(JUMP_DELAY_MS);
  assert.equal(synth.spoken.length, 3);
});

test('setVolume: fora da faixa vem para dentro; lixo é ignorado', (t) => {
  const { n, synth } = setup(t);
  n.setVolume(1.5);
  n.play();
  assert.equal(synth.last.volume, 1);
  n.pause();
  n.setVolume(-2);
  n.play();
  assert.equal(synth.last.volume, 0);
  n.pause();
  n.setVolume(Number.NaN);
  n.play();
  assert.equal(synth.last.volume, 0, 'NaN não muda nada');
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

// ------------------------------------------------------------ peso de fala por palavra

const weightsOf = (text: string) => wordWeights(text, wordSpans(text));

test('syllables: grupos de vogais, mudos comuns, números e siglas', () => {
  assert.equal(syllables('cat'), 1);
  assert.equal(syllables('hello'), 2);
  assert.equal(syllables('brave'), 1, 'e mudo');
  assert.equal(syllables('table'), 2, '-le conta');
  assert.equal(syllables('jumped'), 1);
  assert.equal(syllables('played'), 1);
  assert.equal(syllables('wanted'), 2);
  assert.equal(syllables('makes'), 1);
  assert.equal(syllables('boxes'), 2);
  assert.equal(syllables("don't"), 1);
  assert.equal(syllables('extraordinary'), 5);
  assert.equal(syllables('2024'), 5, 'quatro dígitos ≈ "twenty twenty-four"');
  assert.equal(syllables('7'), 1.25);
  assert.equal(syllables('2,400'), 5, 'os dígitos contam, o separador não');
  assert.equal(syllables('IBM'), 3, 'sigla curta em maiúsculas se soletra');
  assert.equal(syllables('WWW'), 9, 'W vale três');
  assert.equal(syllables('NASDAQ'), 2, 'sigla longa se lê como palavra');
  assert.equal(syllables('IBM', false), 1);
  assert.equal(syllables('—'), 1, 'no mínimo 1');
});

test('wordWeights: palavra longa pesa mais que curta; vírgula e ponto põem pausa depois; número', () => {
  // A cat an extraordinary idea Then 2024 came
  const w = weightsOf('A cat, an extraordinary idea. Then 2024 came');
  assert.equal(w.length, 8);
  assert.ok(w[3].speech > 3 * w[1].speech, 'extraordinary pesa mais de três vezes cat');
  assert.equal(w[1].speech, 1 + 3 * LETTER_COST);
  assert.equal(w[0].pause, 0);
  assert.equal(w[1].pause, PAUSE_SHORT, 'vírgula');
  assert.equal(w[2].pause, 0);
  assert.equal(w[4].pause, PAUSE_LONG, 'ponto no meio do texto');
  assert.equal(w[6].speech, 5 + 4 * LETTER_COST, 'número pelos dígitos');
  assert.equal(w[7].pause, 0, 'última palavra sem pontuação');
});

test('wordWeights: travessão, parênteses e reticências pausam; hífen colado e abreviação não', () => {
  // A well known fact really yes e.g this
  const w = weightsOf('A well-known fact — (really) yes... e.g. this; ok: so');
  assert.equal(w[1].pause, 0, 'well-known é uma palavra só na fala');
  assert.equal(w[2].pause, 0);
  assert.equal(w[3].pause, PAUSE_SHORT, 'travessão e parêntese');
  assert.equal(w[4].pause, PAUSE_SHORT, 'fecha parêntese');
  assert.equal(w[5].pause, PAUSE_LONG, 'reticências');
  assert.equal(w[6].pause, 0, '"e.g." não é fim de frase');
  assert.equal(w[7].pause, PAUSE_SHORT, 'ponto-e-vírgula');
  assert.equal(w[8].pause, PAUSE_SHORT, 'dois-pontos');
});

test('wordWeights: pontuação colada na palavra (como o modelo corta) e frase toda em maiúsculas', () => {
  const w = wordWeights('Hi, there.', [{ start: 0, end: 3 }, { start: 4, end: 10 }]);
  assert.equal(w[0].speech, 1 + 2 * LETTER_COST);
  assert.equal(w[0].pause, PAUSE_SHORT);
  assert.equal(w[1].pause, PAUSE_LONG);
  assert.equal(weightsOf('THE END')[0].speech, 1 + 3 * LETTER_COST, 'título gritado não soletra');
  assert.equal(weightsOf('The END is near')[1].speech, 3 + 3 * LETTER_COST, 'sigla no meio de texto normal');
});

test('weightTiming e wordAtUnits: a palavra começa depois de tudo o que veio antes dela', () => {
  const w = wordWeights('Hi, there.', [{ start: 0, end: 3 }, { start: 4, end: 10 }]);
  const t = weightTiming(w);
  assert.deepEqual(t.onsets, [0, w[0].speech + PAUSE_SHORT]);
  assert.equal(t.total, t.onsets[1] + w[1].speech, 'o total não conta a pausa depois da última');
  assert.equal(wordAtUnits(t.onsets, 0), 0);
  assert.equal(wordAtUnits(t.onsets, t.onsets[1] - 0.01), 0);
  assert.equal(wordAtUnits(t.onsets, t.onsets[1]), 1, 'acende no início da palavra');
  assert.equal(wordAtUnits(t.onsets, 1e9), 1);
  assert.deepEqual(weightTiming([]), { onsets: [], total: 0 });
});

// Texto típico de artigo (frases de uma só vez): calibra o padrão e serve de frases longas nos testes.
const TYPICAL = [
  'The city council voted on Tuesday to expand the bike lane network, a plan that has divided residents for years.',
  'Supporters say the new lanes will make streets safer for children walking to school.',
  'Critics, however, argue that the project removes parking spaces that small businesses depend on.',
  'According to the transport department, about 2,400 cyclists use the main avenue every weekday.',
  'The first phase should be finished by next spring, if the weather cooperates.',
  'Officials also promised to publish monthly reports on traffic and accidents along the corridor.',
  'Nobody expects the debate to end soon; both sides have already started collecting signatures.',
  'For now, the mayor says she is simply glad that the city is finally talking about how people move.',
];

test('DEFAULT_SPEED: no texto típico, a estimativa por peso dura o mesmo que 14,5 caracteres/s', () => {
  let chars = 0;
  let units = 0;
  for (const s of TYPICAL) {
    chars += s.length;
    units += weightTiming(weightsOf(s)).total;
  }
  const ratio = units / DEFAULT_SPEED / (chars / CHARS_PER_SECOND);
  assert.ok(Math.abs(ratio - 1) < 0.02, `duração por peso / por caracteres = ${ratio.toFixed(3)}`);
});

test('estimativa: com a velocidade padrão, a palavra certa na hora certa; vírgula atrasa mais que na conta por caracteres', (t) => {
  // Bloco 0: palavras 0–5 com vírgulas. Bloco 1: palavras 6–11 sem.
  const { n, synth, tick } = setup(t, buildTestModel([
    ['Red, green, blue, black, white, pink.'], ['Red green blue black white pink.'],
  ]));
  n.play();
  synth.last.start();
  // Red 1,3 + vírgula 1 → green começa em 2,3 unidades (0,44 s; por caracteres, 5 / 14,5 = 0,34 s).
  // green 1,5 + vírgula 1 → blue em 4,8 (0,92 s; por caracteres, 12 / 14,5 = 0,83 s).
  tick(420);
  assert.equal(n.current, 0, 'por caracteres já seria green');
  tick(60);
  assert.equal(n.current, 1);
  tick(420); // 0,9 s
  assert.equal(n.current, 1, 'por caracteres já seria blue');
  tick(60);
  assert.equal(n.current, 2);

  n.jumpTo(6);
  tick(JUMP_DELAY_MS);
  synth.last.start();
  // Sem vírgula: green em 1,3 (0,25 s), blue em 2,8 (0,54 s).
  tick(300);
  assert.equal(n.current, 7);
  tick(300);
  assert.equal(n.current, 8);
});

// ------------------------------------------------------------ calibração por voz

const NOOP_EVENTS = { onWord: () => {}, onPlayState: () => {}, onEnd: () => {}, onNotice: () => {} };

/**
 * A voz "de verdade" do teste: fala o trecho de `fromWord` ao fim da frase `factor` vezes mais rápido
 * que o padrão, com outro formato que o nosso (cada palavra ±25% e as pausas a 80%, se `jitter`).
 * Devolve o início de cada palavra e a duração, em segundos.
 */
function truthOf(model: ReadingModel, fromWord: number, factor: number, rate = 1, jitter = true) {
  const sIndex = model.words[fromWord].sentence;
  const sentence = model.sentences[sIndex];
  const base = model.words[fromWord].start;
  const text = model.blocks[sentence.block].text.slice(base, sentence.end);
  const spans = model.words.slice(fromWord, sentence.lastWord + 1).map((w) => ({ start: w.start - base, end: w.end - base }));
  const w = wordWeights(text, spans);
  const speed = DEFAULT_SPEED * factor * rate;
  const onsets: number[] = [];
  let at = 0;
  w.forEach((x, i) => {
    onsets.push(at / speed);
    at += jitter ? x.speech * (1 + 0.25 * Math.sin(i * 2.3 + sIndex)) + x.pause * 0.8 : x.speech + x.pause;
  });
  const lastPause = w[w.length - 1].pause * (jitter ? 0.8 : 1);
  return { fromWord, onsets, ms: Math.round(((at - lastPause) / speed) * 1000), total: weightTiming(w).total };
}

/** Fala a utterance atual até o fim como a voz `truth` e devolve o erro médio da marcação, em palavras. */
function sayAndMeasure(synth: FakeSynth, n: Narrator, tick: (ms: number) => void, truth: ReturnType<typeof truthOf>): number {
  synth.last.start();
  let elapsed = 0;
  let err = 0;
  let count = 0;
  while (elapsed + ESTIMATE_TICK_MS <= truth.ms) {
    tick(ESTIMATE_TICK_MS);
    elapsed += ESTIMATE_TICK_MS;
    const want = truth.fromWord + wordAtUnits(truth.onsets, elapsed / 1000);
    err += Math.abs(n.current - want);
    count++;
  }
  tick(truth.ms - elapsed);
  synth.last.end();
  return err / count;
}

test('calibração: voz 30% mais rápida que o padrão; depois de 1–2 frases inteiras a marcação erra bem menos', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 0 });
  const tick = (ms: number) => t.mock.timers.tick(ms);
  const model = buildTestModel([TYPICAL]);
  const voice = fakeVoice('Google US English', 'en-US', false, 'google-us');
  const target = model.sentences[4].firstWord; // "The first phase should be finished by next spring, if…"

  /** Erro médio na frase-alvo depois de `learn` frases inteiras da mesma voz. */
  const errorAfter = (learn: number): { err: number; speed: number } => {
    const synth = new FakeSynth();
    const n = new Narrator(model, NOOP_EVENTS, asDeps(synth));
    n.setVoice(voice);
    n.play();
    for (let s = 0; s < learn; s++) sayAndMeasure(synth, n, tick, truthOf(model, model.sentences[s].firstWord, 1.3));
    n.jumpTo(target);
    tick(JUMP_DELAY_MS);
    const speed = n.speedFor('google-us');
    const err = sayAndMeasure(synth, n, tick, truthOf(model, target, 1.3));
    n.destroy();
    return { err, speed };
  };

  const before = errorAfter(0);
  const one = errorAfter(1);
  const two = errorAfter(2);
  t.diagnostic(
    `erro médio na frase-alvo: sem calibrar ${before.err.toFixed(2)} palavra(s); ` +
    `após 1 frase ${one.err.toFixed(2)}; após 2 frases ${two.err.toFixed(2)} ` +
    `(velocidade ${before.speed} → ${one.speed.toFixed(2)} → ${two.speed.toFixed(2)}; real ≈ ${(DEFAULT_SPEED * 1.3).toFixed(2)})`,
  );
  assert.equal(before.speed, DEFAULT_SPEED);
  assert.ok(before.err >= 1, `sem calibrar a marcação fica para trás (${before.err.toFixed(2)})`);
  assert.ok(one.err < before.err / 2, `após 1 frase: ${one.err.toFixed(2)} vs ${before.err.toFixed(2)}`);
  assert.ok(two.err < before.err / 2, `após 2 frases: ${two.err.toFixed(2)} vs ${before.err.toFixed(2)}`);
  assert.ok(Math.abs(two.speed / (DEFAULT_SPEED * 1.3) - 1) < 0.1, `velocidade aprendida ${two.speed.toFixed(2)}`);
});

/** Narrador com o texto típico (voz nula: chave 'default:en'). */
function setupTypical(t: TestContext) {
  const ctx = setup(t, buildTestModel([TYPICAL]));
  const speed = () => ctx.n.speedFor('default:en');
  return { ...ctx, speed };
}

test('calibração: fala cortada não ensina (pausa, salto, velocidade, erro, cancel de fora, vigia, sem onstart)', (t) => {
  const { n, synth, tick, model, speed } = setupTypical(t);
  const s0 = model.sentences[0];

  n.play();
  synth.last.start();
  tick(3000);
  n.pause();
  assert.equal(speed(), DEFAULT_SPEED, 'pausa');

  n.play();
  synth.last.start();
  tick(3000);
  n.jumpTo(s0.firstWord + 2);
  assert.equal(speed(), DEFAULT_SPEED, 'salto');
  tick(JUMP_DELAY_MS);

  synth.last.start();
  tick(3000);
  n.setRate(1.5);
  assert.equal(speed(), DEFAULT_SPEED, 'troca de velocidade no meio');
  tick(JUMP_DELAY_MS);

  let u = synth.last;
  u.start();
  tick(3000);
  u.fail('synthesis-failed');
  u.end(); // um onend atrasado da mesma utterance já é de geração velha
  assert.equal(speed(), DEFAULT_SPEED, 'erro');

  n.play();
  u = synth.last;
  u.start();
  tick(3000);
  u.fail('interrupted');
  u.end();
  assert.equal(speed(), DEFAULT_SPEED, 'cancel de fora');

  n.setRate(1);
  n.play();
  synth.last.start();
  const cut = synth.spoken.length;
  tick(60_000); // o vigia corta e segue
  assert.ok(synth.spoken.length > cut, 'o vigia disparou');
  assert.equal(speed(), DEFAULT_SPEED, 'vigia');

  n.jumpTo(s0.firstWord);
  tick(JUMP_DELAY_MS);
  tick(5000);
  synth.last.end(); // terminou sem onstart: não há de onde medir
  assert.equal(speed(), DEFAULT_SPEED, 'sem onstart');
});

test('calibração: retomar do meio ensina com o peso só do trecho falado; pausa não conta como fala', (t) => {
  const { n, synth, tick, model, speed } = setupTypical(t);
  n.play();
  synth.last.start();
  tick(2000);
  n.pause();
  tick(30_000); // parado: o tempo não vale para nada
  const from = n.current;
  assert.ok(from > 0 && from < model.sentences[0].lastWord);
  n.play();
  const truth = truthOf(model, from, 1.3, 1, false);
  assert.ok(truth.total >= MIN_CALIBRATION_WEIGHT, 'o trecho que sobrou ainda ensina');
  sayAndMeasure(synth, n, tick, truth);
  assert.ok(Math.abs(speed() / (DEFAULT_SPEED * 1.3) - 1) < 0.01, `aprendeu ${speed().toFixed(3)}`);
});

test('calibração: frase curta, fala curta e medida absurda são descartadas', (t) => {
  const { n, synth, tick, model } = setup(t, buildTestModel([
    ['It is late.'],
    ['Supporters say the new lanes will make streets safer for children.'],
    ['Supporters say the new lanes are safer.'],
  ]));
  const speed = () => n.speedFor('default:en');
  /** Fala a frase `s` inteira, do começo, em `ms`. */
  const sayAll = (s: number, ms: number) => {
    n.jumpTo(model.sentences[s].firstWord, true);
    tick(JUMP_DELAY_MS);
    synth.last.start();
    tick(ms);
    synth.last.end();
  };

  sayAll(0, 2500); // inteira e devagar, mas com peso abaixo do mínimo
  assert.equal(speed(), DEFAULT_SPEED, 'frase curta');

  // Rápida demais (2,5×) e lenta demais (0,45×, com o onend ainda antes do vigia).
  const long = model.sentences[1];
  for (const factor of [2.5, 0.45]) {
    const truth = truthOf(model, long.firstWord, factor, 1, false);
    assert.ok(truth.total >= MIN_CALIBRATION_WEIGHT && truth.ms >= MIN_CALIBRATION_MS);
    assert.ok(truth.ms < dog(long.end - long.start));
    sayAll(1, truth.ms);
    assert.equal(speed(), DEFAULT_SPEED, `medida a ${factor}× descartada`);
  }

  // A 2×, a frase média leva menos de 1,5 s: curta demais para medir.
  n.setRate(2);
  const fast = truthOf(model, model.sentences[2].firstWord, 1, 2, false);
  assert.ok(fast.total >= MIN_CALIBRATION_WEIGHT && fast.ms < MIN_CALIBRATION_MS);
  sayAll(2, fast.ms);
  assert.equal(speed(), DEFAULT_SPEED, 'fala curta demais');

  // E uma medida boa ainda entra.
  n.setRate(1);
  sayAll(1, truthOf(model, long.firstWord, 1.2, 1, false).ms);
  assert.ok(Math.abs(speed() / (DEFAULT_SPEED * 1.2) - 1) < 0.01, `aprendeu ${speed().toFixed(3)}`);
});

test('calibração: cada voz aprende a sua; a medida se normaliza pela velocidade de leitura', (t) => {
  const { n, synth, tick, model } = setupTypical(t);
  const a = fakeVoice('Google US English', 'en-US', false, 'google-us');
  const b = fakeVoice('Google UK English Female', 'en-GB', false, 'google-uk');
  n.setVoice(a);
  n.play();
  sayAndMeasure(synth, n, tick, truthOf(model, 0, 1.3, 1, false));
  const learnedA = n.speedFor('google-us');
  assert.ok(Math.abs(learnedA / (DEFAULT_SPEED * 1.3) - 1) < 0.01);
  assert.equal(n.speedFor('google-uk'), DEFAULT_SPEED, 'a outra voz não aprendeu nada');
  assert.equal(n.speedFor('default:en'), DEFAULT_SPEED);

  n.setVoice(b);
  n.setRate(2);
  n.jumpTo(model.sentences[3].firstWord);
  tick(JUMP_DELAY_MS);
  sayAndMeasure(synth, n, tick, truthOf(model, model.sentences[3].firstWord, 0.8, 2, false));
  assert.ok(Math.abs(n.speedFor('google-uk') / (DEFAULT_SPEED * 0.8) - 1) < 0.01, 'a 2×, guarda a velocidade a 1×');
  assert.equal(n.speedFor('google-us'), learnedA, 'a primeira voz ficou como estava');
});

test('calibração: voz com boundary não aprende nem volta a estimar', (t) => {
  const { n, synth, tick, model, speed } = setupTypical(t);
  n.play();
  synth.last.start();
  tick(600);
  assert.ok(n.current > 0, 'primeira frase de voz desconhecida: estima');
  synth.last.boundary(0);
  tick(6000);
  synth.last.end();
  assert.equal(speed(), DEFAULT_SPEED);
  assert.equal(n.current, model.sentences[1].firstWord);
  synth.last.start();
  tick(6000);
  synth.last.end();
  assert.equal(speed(), DEFAULT_SPEED);
  assert.equal(n.current, model.sentences[2].firstWord, 'sem estimativa: só o encadeamento move a palavra');
});

test('vigia: voz calibrada mais lenta alonga o prazo; mais rápida não encurta', (t) => {
  const { n, synth, tick, model, speed } = setupTypical(t);
  n.play();
  sayAndMeasure(synth, n, tick, truthOf(model, 0, 0.7, 1, false)); // frase 0 a 0,7×
  const slow = speed() / DEFAULT_SPEED;
  assert.ok(Math.abs(slow - 0.7) < 0.01);
  const chars = TYPICAL[1].length;
  const longer = Math.ceil((chars / (CHARS_PER_SECOND * slow)) * 1000 * WATCHDOG_FACTOR + WATCHDOG_SLACK_MS);
  const spoken = synth.spoken.length;
  synth.last.start();
  tick(dog(chars));
  assert.equal(synth.spoken.length, spoken, 'o prazo antigo não corta a voz lenta');
  tick(longer - dog(chars) - 1);
  assert.equal(synth.spoken.length, spoken);
  tick(1);
  assert.equal(synth.spoken.length, spoken + 1);
});

test('vigia: voz calibrada mais rápida mantém o prazo padrão', (t) => {
  const { n, synth, tick, model, speed } = setupTypical(t);
  n.play();
  sayAndMeasure(synth, n, tick, truthOf(model, 0, 1.3, 1, false));
  assert.ok(speed() > DEFAULT_SPEED);
  const spoken = synth.spoken.length;
  synth.last.start();
  tick(dog(TYPICAL[1].length) - 1);
  assert.equal(synth.spoken.length, spoken);
  tick(1);
  assert.equal(synth.spoken.length, spoken + 1);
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
