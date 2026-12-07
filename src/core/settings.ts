// Preferências e posição de leitura em chrome.storage.local.
// O storage se lê na chamada (nunca no import); os testes trocam por um falso com setStorage().
import { SOUNDS } from './sounds.ts';
import { FONT_IDS, THEME_IDS } from './themes.ts';
import type { FontId, LayerSetting, Settings, SoundId, ThemeId, VoiceChoice } from './types.ts';

export const RATES: readonly number[] = [0.7, 0.8, 0.9, 1, 1.2];

export const SIZE_RANGE = { min: 16, max: 34, step: 1 } as const;
export const LINE_HEIGHT_RANGE = { min: 1.4, max: 2.1, step: 0.05 } as const;
export const WIDTH_RANGE = { min: 520, max: 960, step: 20 } as const;

export const SETTINGS_KEY = 'settings';
export const SETTINGS_DEBOUNCE_MS = 300;
export const POSITION_DEBOUNCE_MS = 1000;

/**
 * Camadas desligadas, todas a 55: os arquivos saem no mesmo nível (−26 dBFS RMS), então nenhum começa
 * mais alto que outro. 55 é o volume da conta de níveis em ambience.ts (≈ −27 dBFS com a voz parada).
 */
export const DEFAULT_LAYER_VOLUME = 55;

function defaultLayers(): Record<SoundId, LayerSetting> {
  const layers = {} as Record<SoundId, LayerSetting>;
  for (const s of SOUNDS) layers[s.id] = { on: false, volume: DEFAULT_LAYER_VOLUME };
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
  voice: 'kitten-bella',
  browserVoiceURI: null,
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

export const VOICE_CHOICES: readonly VoiceChoice[] = ['kitten-bella', 'piper-kristin', 'browser'];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function uri(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

function num(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/**
 * Mescla o que foi salvo com os padrões, campo a campo e camada a camada. Campo ausente ou do tipo
 * errado fica no padrão; número fora da faixa é trazido para dentro; velocidade vai para a de RATES
 * mais próxima. Camada que não existe mais (os ruídos `marrom` e `rosa`, que saíram na F6) é descartada
 * e camada nova entra com o padrão. Puro: não toca no storage.
 *
 * Voz (migração da voz neural): `voice` válido fica. Sem ele, quem tinha `voiceURI` (a voz do navegador
 * escolhida até a v0.1) passa para o Kitten, e o `voiceURI` vira `browserVoiceURI`, a reserva lembrada.
 * `browserVoiceURI` salvo tem precedência sobre o `voiceURI` velho. A chave `voiceURI` não sai daqui, então
 * some na próxima gravação.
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
    voice: VOICE_CHOICES.includes(s.voice as VoiceChoice) ? (s.voice as VoiceChoice) : d.voice,
    browserVoiceURI: uri(s.browserVoiceURI) ?? uri(s.voiceURI) ?? d.browserVoiceURI,
    ambientVolume: Math.round(num(s.ambientVolume, d.ambientVolume, 0, 100)),
    layers,
  };
}

// ---------------------------------------------------------------- storage

export interface StorageLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  /** Opcionais: só a migração das chaves `pos:*` antigas usa. Sem eles, a migração é pulada. */
  remove?(keys: string[]): Promise<void>;
  keys?(): Promise<string[]>;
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
  return {
    get: (k) => local.get(k),
    set: (items) => local.set(items),
    remove: (keys) => local.remove(keys),
    // getKeys (Chrome 130+) não lê os valores; o get(null) de reserva lê tudo, mas roda uma vez só.
    keys: async () => (typeof local.getKeys === 'function' ? local.getKeys() : Object.keys(await local.get(null))),
  };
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

/**
 * Todas as posições moram num objeto só, `positions`: `{ [urlSemHash]: { i, t } }`, com no máximo
 * MAX_POSITIONS entradas (sai a de `t` mais antigo). URL é dado do site: sem teto, um
 * `history.replaceState` com URL de megabytes enchia a quota e despejava a biblioteca.
 */
export const POSITIONS_KEY = 'positions';
export const MAX_POSITIONS = 200;
export const MAX_POSITION_URL_CHARS = 2048;
/** Formato antigo (uma chave por URL), descartado na primeira gravação do formato novo. */
const LEGACY_PREFIX = 'pos:';

interface PositionEntry {
  /** Índice da palavra. */
  i: number;
  /** Quando foi gravada (ms), para despejar a mais antiga. */
  t: number;
}

/** Chave da posição: URL sem o #hash (L16), ou null se passa de MAX_POSITION_URL_CHARS (não grava nem lê). */
export function positionKey(url: string): string | null {
  const i = url.indexOf('#');
  const key = i === -1 ? url : url.slice(0, i);
  return key.length > MAX_POSITION_URL_CHARS ? null : key;
}

const pendingPositions = new Map<string, number>();
let positionTimer: ReturnType<typeof setTimeout> | null = null;
/** Gravações de posição em fila: cada uma lê, mescla e grava o objeto; duas juntas perderiam uma. */
let positionWrites: Promise<void> = Promise.resolve();

function validIndex(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
}

/** O que está guardado, só com entradas de formato válido. null se não há objeto (formato novo ainda não gravado). */
function readPositions(raw: unknown): Map<string, PositionEntry> | null {
  if (!isRecord(raw)) return null;
  const out = new Map<string, PositionEntry>();
  for (const [key, e] of Object.entries(raw)) {
    if (key.length > MAX_POSITION_URL_CHARS || !isRecord(e)) continue;
    const i = validIndex(e.i);
    if (i === null || typeof e.t !== 'number' || !Number.isFinite(e.t)) continue;
    out.set(key, { i, t: e.t });
  }
  return out;
}

/** Índice salvo, ou null. Quem chama confere se cabe no artigo (L16). */
export async function loadPosition(url: string): Promise<number | null> {
  const key = positionKey(url);
  if (key === null) return null;
  if (pendingPositions.has(key)) return pendingPositions.get(key) ?? null;
  await positionWrites; // uma gravação em andamento já saiu do pendente mas ainda não chegou ao storage
  return readPositions(await read(POSITIONS_KEY))?.get(key)?.i ?? null;
}

/**
 * Agrupa por 1 s. A janela começa na primeira mudança e não reinicia: tocando sem parar (uma palavra a
 * cada ~0,3 s), um debounce que reiniciasse nunca gravaria; assim grava no máximo uma vez por segundo,
 * sempre o último índice. Posição 0 de URL sem entrada não grava (abrir e fechar sem tocar não deixa
 * rastro); com entrada, grava (fim do artigo volta ao início).
 */
export function savePosition(url: string, index: number): void {
  if (validIndex(index) === null) return;
  const key = positionKey(url);
  if (key === null) return;
  pendingPositions.set(key, index);
  if (positionTimer !== null) return;
  positionTimer = setTimeout(() => {
    positionTimer = null;
    void writePositions();
  }, POSITION_DEBOUNCE_MS);
}

function writePositions(): Promise<void> {
  if (pendingPositions.size > 0) {
    const batch = new Map(pendingPositions);
    pendingPositions.clear();
    positionWrites = positionWrites.then(() => persistPositions(batch));
  }
  return positionWrites;
}

/** Lê, mescla, poda e grava. Nunca rejeita (a fila seguiria travada). */
async function persistPositions(batch: Map<string, number>): Promise<void> {
  const st = storage();
  if (!st) return;
  let stored: Map<string, PositionEntry> | null;
  try {
    stored = readPositions((await st.get(POSITIONS_KEY))[POSITIONS_KEY]);
  } catch {
    return;
  }
  const firstTime = stored === null;
  const entries = stored ?? new Map<string, PositionEntry>();
  const now = Date.now();
  let changed = firstTime; // a primeira gravação cria o objeto, que marca a migração como feita
  for (const [key, i] of batch) {
    if (i === 0 && !entries.has(key)) continue;
    entries.set(key, { i, t: now });
    changed = true;
  }
  if (changed) {
    const kept = [...entries].sort((a, b) => b[1].t - a[1].t).slice(0, MAX_POSITIONS);
    await write({ [POSITIONS_KEY]: Object.fromEntries(kept) });
  }
  if (firstTime) await dropLegacyPositions(st);
}

async function dropLegacyPositions(st: StorageLike): Promise<void> {
  if (!st.keys || !st.remove) return;
  try {
    const legacy = (await st.keys()).filter((k) => k.startsWith(LEGACY_PREFIX));
    if (legacy.length > 0) await st.remove(legacy);
  } catch {
    // Sobra do formato velho não atrapalha: ninguém mais lê `pos:*`. Só ocupa espaço.
  }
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
