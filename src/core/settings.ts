// Preferências e posição de leitura em chrome.storage.local.
// O storage se lê na chamada (nunca no import); os testes trocam por um falso com setStorage().
import { SOUNDS } from './sounds.ts';
import { FONT_IDS, THEME_IDS } from './themes.ts';
import type { FontId, LayerSetting, Settings, SoundId, ThemeId } from './types.ts';

export const RATES: readonly number[] = [0.7, 0.8, 0.9, 1, 1.2];

export const SIZE_RANGE = { min: 16, max: 34, step: 1 } as const;
export const LINE_HEIGHT_RANGE = { min: 1.4, max: 2.1, step: 0.05 } as const;
export const WIDTH_RANGE = { min: 520, max: 960, step: 20 } as const;

export const SETTINGS_KEY = 'settings';
export const SETTINGS_DEBOUNCE_MS = 300;
export const POSITION_DEBOUNCE_MS = 1000;

function defaultLayers(): Record<SoundId, LayerSetting> {
  const layers = {} as Record<SoundId, LayerSetting>;
  for (const s of SOUNDS) layers[s.id] = { on: false, volume: s.id === 'chuva' ? 55 : 50 };
  return layers;
}

export const DEFAULT_SETTINGS: Settings = Object.freeze({
  theme: 'sepia',
  font: 'literata',
  size: 22,
  lineHeight: 1.7,
  width: 720,
  focus: true,
  rate: 0.9,
  voiceURI: null,
  ambientVolume: 60,
  layers: defaultLayers(),
}) as Settings;

/** A velocidade de RATES mais próxima (empate: a menor). Valor não finito → padrão. */
export function nearestRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_SETTINGS.rate;
  let best = RATES[0];
  for (const r of RATES) if (Math.abs(r - rate) < Math.abs(best - rate)) best = r;
  return best;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/**
 * Mescla o que foi salvo com os padrões, campo a campo e camada a camada. Campo ausente ou do tipo
 * errado fica no padrão; número fora da faixa é trazido para dentro; velocidade vai para a de RATES
 * mais próxima. Puro: não toca no storage.
 */
export function mergeSettings(saved: unknown): Settings {
  const d = DEFAULT_SETTINGS;
  const s = isRecord(saved) ? saved : {};
  const layers = {} as Record<SoundId, LayerSetting>;
  const savedLayers = isRecord(s.layers) ? s.layers : {};
  for (const { id } of SOUNDS) {
    const def = d.layers[id];
    const l = isRecord(savedLayers[id]) ? savedLayers[id] : {};
    layers[id] = {
      on: typeof l.on === 'boolean' ? l.on : def.on,
      volume: Math.round(num(l.volume, def.volume, 0, 100)),
    };
  }
  return {
    theme: THEME_IDS.includes(s.theme as ThemeId) ? (s.theme as ThemeId) : d.theme,
    font: FONT_IDS.includes(s.font as FontId) ? (s.font as FontId) : d.font,
    size: Math.round(num(s.size, d.size, SIZE_RANGE.min, SIZE_RANGE.max)),
    lineHeight: num(s.lineHeight, d.lineHeight, LINE_HEIGHT_RANGE.min, LINE_HEIGHT_RANGE.max),
    width: Math.round(num(s.width, d.width, WIDTH_RANGE.min, WIDTH_RANGE.max)),
    focus: typeof s.focus === 'boolean' ? s.focus : d.focus,
    rate: typeof s.rate === 'number' ? nearestRate(s.rate) : d.rate,
    voiceURI: typeof s.voiceURI === 'string' && s.voiceURI !== '' ? s.voiceURI : d.voiceURI,
    ambientVolume: Math.round(num(s.ambientVolume, d.ambientVolume, 0, 100)),
    layers,
  };
}

// ---------------------------------------------------------------- storage

export interface StorageLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

let storageOverride: StorageLike | null = null;

/** Só para teste: troca o chrome.storage.local por um falso (null volta ao real). */
export function setStorage(storage: StorageLike | null): void {
  storageOverride = storage;
}

function storage(): StorageLike | null {
  if (storageOverride) return storageOverride;
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const local = chrome.storage.local;
  return { get: (k) => local.get(k), set: (items) => local.set(items) };
}

async function read(key: string): Promise<unknown> {
  const st = storage();
  if (!st) return undefined;
  try {
    return (await st.get(key))[key];
  } catch {
    return undefined;
  }
}

async function write(items: Record<string, unknown>): Promise<void> {
  const st = storage();
  if (!st) return;
  try {
    await st.set(items);
  } catch {
    // Quota ou contexto invalidado (extensão recarregada): preferência perdida não derruba a leitura.
  }
}

// ---------------------------------------------------------------- preferências

let pendingSettings: Settings | null = null;
let settingsTimer: ReturnType<typeof setTimeout> | null = null;

export async function loadSettings(): Promise<Settings> {
  if (pendingSettings) return mergeSettings(pendingSettings);
  return mergeSettings(await read(SETTINGS_KEY));
}

/** Debounce de 300 ms: só a última chamada da rajada é gravada. */
export function saveSettings(s: Settings): void {
  pendingSettings = mergeSettings(s);
  if (settingsTimer !== null) clearTimeout(settingsTimer);
  settingsTimer = setTimeout(() => {
    settingsTimer = null;
    void writeSettings();
  }, SETTINGS_DEBOUNCE_MS);
}

function writeSettings(): Promise<void> {
  const s = pendingSettings;
  pendingSettings = null;
  return s ? write({ [SETTINGS_KEY]: s }) : Promise.resolve();
}

// ---------------------------------------------------------------- posição

/** Chave da posição: URL sem o #hash (L16). */
export function positionKey(url: string): string {
  const i = url.indexOf('#');
  return `pos:${i === -1 ? url : url.slice(0, i)}`;
}

const pendingPositions = new Map<string, number>();
let positionTimer: ReturnType<typeof setTimeout> | null = null;

function validIndex(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
}

/** Índice salvo, ou null. Quem chama confere se cabe no artigo (L16). */
export async function loadPosition(url: string): Promise<number | null> {
  const key = positionKey(url);
  if (pendingPositions.has(key)) return pendingPositions.get(key) ?? null;
  return validIndex(await read(key));
}

/**
 * Agrupa por 1 s. A janela começa na primeira mudança e não reinicia: tocando sem parar (uma palavra a
 * cada ~0,3 s), um debounce que reiniciasse nunca gravaria; assim grava no máximo uma vez por segundo,
 * sempre o último índice.
 */
export function savePosition(url: string, index: number): void {
  if (validIndex(index) === null) return;
  pendingPositions.set(positionKey(url), index);
  if (positionTimer !== null) return;
  positionTimer = setTimeout(() => {
    positionTimer = null;
    void writePositions();
  }, POSITION_DEBOUNCE_MS);
}

function writePositions(): Promise<void> {
  if (pendingPositions.size === 0) return Promise.resolve();
  const items = Object.fromEntries(pendingPositions);
  pendingPositions.clear();
  return write(items);
}

/** Grava já o que está esperando o debounce (preferências e posições). */
export async function flushPending(): Promise<void> {
  if (settingsTimer !== null) {
    clearTimeout(settingsTimer);
    settingsTimer = null;
  }
  if (positionTimer !== null) {
    clearTimeout(positionTimer);
    positionTimer = null;
  }
  await Promise.all([writeSettings(), writePositions()]);
}
