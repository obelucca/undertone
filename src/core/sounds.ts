// Geradores puros (sem Web Audio) dos seis sons de fundo. SOUNDS é final (P0).
import type { SoundId } from './types.ts';

/** Os sons, na ordem em que aparecem na tela, com o nome mostrado à pessoa. */
export const SOUNDS: readonly { id: SoundId; name: string }[] = [
  { id: 'chuva', name: 'Chuva' },
  { id: 'lareira', name: 'Lareira' },
  { id: 'marrom', name: 'Ruído marrom' },
  { id: 'ondas', name: 'Ondas' },
  { id: 'vento', name: 'Vento' },
  { id: 'rosa', name: 'Ruído rosa' },
];

export const TARGET_RMS = 0.2;

/**
 * Ajuste perceptivo sobre o RMS alvo: a 0,2 de RMS os graves soam mais baixos que o chiado agudo, então
 * marrom e ondas saem acima; a chuva, rica em agudos, um pouco abaixo. RMS final = TARGET_RMS × fator.
 */
export const LOUDNESS_TRIM: Record<SoundId, number> = {
  chuva: 0.95,
  lareira: 1.05,
  marrom: 1.35,
  ondas: 1.25,
  vento: 1.0,
  rosa: 1.0,
};

// ---------------------------------------------------------------- utilitários

type Rng = () => number;

function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mistura duas palavras de 32 bits (sementes diferentes por canal e por som, sem fluxos sobrepostos). */
function mix32(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 1, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

const white = (rng: Rng): number => rng() * 2 - 1;

/** Corte dos filtros sempre abaixo de 0,45·fs. */
const clampFc = (fc: number, sr: number): number => Math.max(1, Math.min(fc, 0.45 * sr));

/** Passa-baixa de um polo, no lugar. */
function lowpass(arr: Float32Array, fc: number, sr: number): Float32Array {
  const a = Math.exp((-2 * Math.PI * clampFc(fc, sr)) / sr);
  const b = 1 - a;
  let y = 0;
  for (let i = 0; i < arr.length; i++) {
    y = b * arr[i]! + a * y;
    arr[i] = y;
  }
  return arr;
}

/** Passa-alta de um polo, no lugar. */
function highpass(arr: Float32Array, fc: number, sr: number): Float32Array {
  const a = Math.exp((-2 * Math.PI * clampFc(fc, sr)) / sr);
  const b = 1 - a;
  let y = 0;
  for (let i = 0; i < arr.length; i++) {
    const x = arr[i]!;
    y = b * x + a * y;
    arr[i] = x - y;
  }
  return arr;
}

/** Ruído marrom: integrador com vazamento. */
function brownNoise(len: number, rng: Rng): Float32Array {
  const out = new Float32Array(len);
  let y = 0;
  for (let i = 0; i < len; i++) {
    y = (y + 0.02 * white(rng)) / 1.02;
    out[i] = y;
  }
  return out;
}

/** Ruído rosa: filtro de Paul Kellet. */
function pinkNoise(len: number, rng: Rng): Float32Array {
  const out = new Float32Array(len);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < len; i++) {
    const w = white(rng);
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  return out;
}

function whiteNoise(len: number, rng: Rng): Float32Array {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = white(rng);
  return out;
}

function rmsOf(arr: Float32Array, from = 0, to = arr.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += arr[i]! * arr[i]!;
  return Math.sqrt(s / Math.max(1, to - from));
}

/** Escala `arr` para o RMS `target` (no lugar). */
function setRms(arr: Float32Array, target: number): Float32Array {
  const r = rmsOf(arr);
  const g = r > 1e-12 ? target / r : 0;
  for (let i = 0; i < arr.length; i++) arr[i] = arr[i]! * g;
  return arr;
}

/** Ciclos inteiros de um LFO dentro de `seconds`, o mais perto de um período de `period` s. */
const cycles = (seconds: number, period: number): number => Math.max(1, Math.round(seconds / period));

/** Rajadas curtas de ruído com decaimento exponencial, espalhadas por um processo de Poisson. */
function bursts(
  len: number,
  sr: number,
  rng: Rng,
  ratePerSec: number,
  minMs: number,
  maxMs: number,
  amp: () => number,
): Float32Array {
  const pad = Math.ceil((maxMs / 1000) * sr) + 2;
  const out = new Float32Array(len + pad);
  const p = ratePerSec / sr;
  for (let i = 0; i < len; i++) {
    if (rng() >= p) continue;
    const dur = Math.max(2, Math.round(((minMs + (maxMs - minMs) * rng()) / 1000) * sr));
    const decay = Math.exp(-3 / dur);
    let env = amp();
    for (let j = 0; j < dur; j++, env *= decay) out[i + j] = out[i + j]! + env * white(rng);
  }
  return out.subarray(0, len);
}

// ---------------------------------------------------------------- os seis sons (um canal, `len` = n + f amostras)

function chuva(len: number, sr: number, rng: Rng): Float32Array {
  const bed = pinkNoise(len, rng);
  highpass(bed, 500, sr);
  lowpass(bed, 7000, sr);
  setRms(bed, 1);
  // gotas: ~260/s, 2–8 ms, amplitude com cauda longa
  const drops = bursts(len, sr, rng, 260, 2, 8, () => 0.15 + 1.5 * Math.pow(rng(), 4));
  highpass(drops, 1500, sr);
  setRms(drops, 0.55);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = bed[i]! + drops[i]!;
  return out;
}

function lareira(len: number, sr: number, rng: Rng): Float32Array {
  const rumble = brownNoise(len, rng);
  lowpass(rumble, 300, sr);
  setRms(rumble, 1);
  // estalos: ~12 eventos/s, cada um com 1–5 cliques de 0,5–3 ms
  const crackle = new Float32Array(len + Math.ceil(0.1 * sr));
  const p = 12 / sr;
  for (let i = 0; i < len; i++) {
    if (rng() >= p) continue;
    const clicks = 1 + Math.floor(rng() * 5);
    let pos = i;
    for (let c = 0; c < clicks; c++) {
      const dur = Math.max(2, Math.round(((0.5 + 2.5 * rng()) / 1000) * sr));
      const decay = Math.exp(-3 / dur);
      const r = rng();
      let env = 0.2 + r * r;
      for (let j = 0; j < dur && pos + j < crackle.length; j++, env *= decay) {
        crackle[pos + j] = crackle[pos + j]! + env * white(rng);
      }
      pos += Math.round((0.002 + 0.015 * rng()) * sr);
    }
  }
  const cr = crackle.subarray(0, len);
  highpass(cr, 800, sr);
  setRms(cr, 0.5);
  const hiss = whiteNoise(len, rng);
  lowpass(hiss, 3000, sr);
  setRms(hiss, 0.1);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = rumble[i]! + cr[i]! + hiss[i]!;
  return out;
}

function marrom(len: number, sr: number, rng: Rng): Float32Array {
  return highpass(brownNoise(len, rng), 20, sr);
}

function ondas(len: number, sr: number, rng: Rng, seconds: number, n: number): Float32Array {
  const brown = setRms(brownNoise(len, rng), 1);
  const pink = setRms(pinkNoise(len, rng), 0.3);
  const period = n / cycles(seconds, 6); // amostras por onda: divide n, então o envelope fecha no laço
  const out = new Float32Array(len);
  let y = 0;
  let a = 0;
  let amp = 0;
  for (let i = 0; i < len; i++) {
    if ((i & 15) === 0) {
      // envelope e coeficiente do filtro atualizados a cada 16 amostras (1/3 ms): inaudível e bem mais barato
      const ph = (i % period) / period;
      const b = 0.5 - 0.5 * Math.cos(2 * Math.PI * ph);
      const e = b * Math.sqrt(b);
      a = Math.exp((-2 * Math.PI * clampFc(200 + 1800 * e, sr)) / sr);
      amp = 0.3 + 0.7 * e;
    }
    y = (1 - a) * (brown[i]! + pink[i]!) + a * y;
    out[i] = y * amp;
  }
  return out;
}

function vento(len: number, sr: number, rng: Rng, seconds: number, n: number): Float32Array {
  const src = whiteNoise(len, rng);
  const c1 = cycles(seconds, 9);
  const c2 = cycles(seconds, 5);
  const ph1 = rng() * 2 * Math.PI;
  const ph2 = rng() * 2 * Math.PI;
  const k = 1 / 2; // 1/Q, Q ≈ 2
  let ic1 = 0;
  let ic2 = 0;
  const out = new Float32Array(len);
  let amp = 0;
  let a1 = 0;
  let a2 = 0;
  let a3 = 0;
  for (let i = 0; i < len; i++) {
    if ((i & 15) === 0) {
      const u = i / n;
      const fc = clampFc(575 + 225 * Math.sin(2 * Math.PI * c1 * u + ph1), sr);
      amp = 0.55 + 0.45 * Math.sin(2 * Math.PI * c2 * u + ph2);
      const g = Math.tan((Math.PI * fc) / sr);
      a1 = 1 / (1 + g * (g + k));
      a2 = g * a1;
      a3 = g * a2;
    }
    const v3 = src[i]! - ic2;
    const v1 = a1 * ic1 + a2 * v3;
    const v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1;
    ic2 = 2 * v2 - ic2;
    out[i] = v1 * amp;
  }
  return out;
}

function rosa(len: number, _sr: number, rng: Rng): Float32Array {
  return pinkNoise(len, rng);
}

// ---------------------------------------------------------------- saída

function softClip(x: number): number {
  const t = 0.99;
  const ax = Math.abs(x);
  if (ax <= t) return x;
  const y = t + (1 - t) * Math.tanh((ax - t) / (1 - t));
  return x < 0 ? -y : y;
}

function defaultSeed(id: SoundId): number {
  return mix32(SOUNDS.findIndex((s) => s.id === id) + 1, 0x756e6465);
}

/**
 * Gera um som estéreo em loop (`seconds` s). Puro e determinístico: a mesma `seed` dá a mesma saída;
 * cada canal usa uma semente derivada, então os canais são descorrelacionados.
 */
export function generateSound(
  id: SoundId,
  sampleRate: number,
  seconds = 12,
  seed?: number,
): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const n = Math.max(2, Math.round(seconds * sampleRate));
  const f = Math.min(Math.round(sampleRate), n >> 1);
  const base = seed === undefined ? defaultSeed(id) : seed >>> 0;
  const make = (channel: number): Float32Array<ArrayBuffer> => {
    const rng = mulberry32(mix32(base, channel));
    const len = n + f;
    let x: Float32Array;
    switch (id) {
      case 'chuva': x = chuva(len, sampleRate, rng); break;
      case 'lareira': x = lareira(len, sampleRate, rng); break;
      case 'marrom': x = marrom(len, sampleRate, rng); break;
      case 'ondas': x = ondas(len, sampleRate, rng, seconds, n); break;
      case 'vento': x = vento(len, sampleRate, rng, seconds, n); break;
      case 'rosa': x = rosa(len, sampleRate, rng); break;
    }
    // emenda: o fim (amostras n..n+f) entra em equal power sobre o começo
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = x[i]!;
    for (let i = 0; i < f; i++) {
      const th = (i / f) * (Math.PI / 2);
      out[i] = x[i]! * Math.sin(th) + x[n + i]! * Math.cos(th);
    }
    setRms(out, TARGET_RMS * LOUDNESS_TRIM[id]);
    for (let i = 0; i < n; i++) out[i] = softClip(out[i]!);
    return out;
  };
  return [make(0), make(1)];
}
