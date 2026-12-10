// Preferências e posição de leitura em chrome.storage.local.
// O storage se lê na chamada (nunca no import); os testes trocam por um falso com setStorage().
import { SOUNDS, soundVolumeForGain } from './sounds.ts';
import { FONT_IDS, PANEL_STYLES, THEME_IDS } from './themes.ts';
import type { DrawerTab, FontId, PanelStyle, Settings, SoundId, ThemeId, VoiceChoice } from './types.ts';

export const RATES: readonly number[] = [0.7, 0.8, 0.9, 1, 1.2];

export const SIZE_RANGE = { min: 16, max: 34, step: 1 } as const;
export const LINE_HEIGHT_RANGE = { min: 1.4, max: 2.1, step: 0.05 } as const;
export const WIDTH_RANGE = { min: 520, max: 960, step: 20 } as const;

export const SETTINGS_KEY = 'settings';
export const SETTINGS_DEBOUNCE_MS = 300;
export const POSITION_DEBOUNCE_MS = 1000;

/**
 * Volumes do formato antigo (até a F8: uma camada por som, cada uma com volume, e o volume geral do
 * fundo, `ambientVolume`). Só a migração usa: o padrão de então era camada 55 × geral 60.
 */
export const LEGACY_LAYER_VOLUME = 55;
export const LEGACY_AMBIENT_VOLUME = 60;

/**
 * A posição do controle único "Som ambiente" que dá o mesmo ganho que camada × geral davam (os dois
 * eram lineares: ganho = camada/100 × geral/100; o controle novo tem a curva de `soundVolumeGain`).
 */
export function legacySoundVolume(layer: number, ambient: number): number {
  return soundVolumeForGain((layer / 100) * (ambient / 100));
}

/**
 * Padrão do "Som ambiente": 57, a posição que soa como o padrão antigo (camada 55 × geral 60 = ganho
 * 0,33; 57² = 0,3249, −0,13 dB de diferença, abaixo do que se ouve).
 */
export const DEFAULT_SOUND_VOLUME = legacySoundVolume(LEGACY_LAYER_VOLUME, LEGACY_AMBIENT_VOLUME);
export const DEFAULT_VOICE_VOLUME = 100;
/** Padrão da música (M1): o mesmo do som ambiente, que tem a mesma curva e o mesmo teto. */
export const DEFAULT_MUSIC_VOLUME = DEFAULT_SOUND_VOLUME;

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
  voiceVolume: DEFAULT_VOICE_VOLUME,
  sound: null,
  soundVolume: DEFAULT_SOUND_VOLUME,
  musicVolume: DEFAULT_MUSIC_VOLUME,
  drawer: null,
  panel: 'solid',
}) as Settings;

/** A velocidade de RATES mais próxima (empate: a menor). Valor não finito → padrão. */
export function nearestRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_SETTINGS.rate;
  let best = RATES[0];
  for (const r of RATES) if (Math.abs(r - rate) < Math.abs(best - rate)) best = r;
  return best;
}

export const VOICE_CHOICES: readonly VoiceChoice[] = ['kitten-bella', 'piper-kristin', 'browser'];
export const DRAWER_TABS: readonly DrawerTab[] = ['look', 'sound'];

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

function isSoundId(v: unknown): v is SoundId {
  return SOUNDS.some((s) => s.id === v);
}

/**
 * O som e o volume dele. Formato novo (`sound`, `soundVolume`) vale primeiro. Formato antigo (`layers`,
 * `ambientVolume`, até a F8): fica a primeira camada ligada na ordem de SOUNDS (as que saíram, como
 * `marrom` e `rosa`, não contam), e o volume é o que soa igual a camada × geral salvos (camada da que
 * ficou, ou 55 se nenhuma estava ligada; geral salvo, ou 60). Sem nada salvo, dá o padrão.
 */
function mergeSound(s: Record<string, unknown>): { sound: SoundId | null; soundVolume: number } {
  const layers = isRecord(s.layers) ? s.layers : {};
  const legacy = SOUNDS.find(({ id }) => isRecord(layers[id]) && layers[id].on === true)?.id ?? null;
  let sound: SoundId | null;
  if (isSoundId(s.sound)) sound = s.sound;
  else if (s.sound === null) sound = null;
  else sound = legacy;
  let soundVolume: number;
  if (typeof s.soundVolume === 'number' && Number.isFinite(s.soundVolume)) {
    soundVolume = Math.round(num(s.soundVolume, DEFAULT_SOUND_VOLUME, 0, 100));
  } else {
    // A camada do som que ficou (o do formato novo, se válido; senão a primeira ligada), nunca a de outro.
    const entry = sound ? layers[sound] : undefined;
    const l = isRecord(entry) ? entry : {};
    const layer = num(l.volume, LEGACY_LAYER_VOLUME, 0, 100);
    soundVolume = legacySoundVolume(layer, num(s.ambientVolume, LEGACY_AMBIENT_VOLUME, 0, 100));
  }
  return { sound, soundVolume };
}

/**
 * Mescla o que foi salvo com os padrões, campo a campo. Campo ausente ou do tipo errado fica no padrão;
 * número fora da faixa é trazido para dentro; velocidade vai para a de RATES mais próxima. Som e volume
 * do som migram do formato de camadas (ver mergeSound); `layers` e `ambientVolume` não voltam. Puro: não
 * toca no storage.
 *
 * Voz (migração da voz neural): `voice` válido fica. Sem ele, quem tinha `voiceURI` (a voz do navegador
 * escolhida até a v0.1) passa para o Kitten, e o `voiceURI` vira `browserVoiceURI`, a reserva lembrada.
 * `browserVoiceURI` salvo tem precedência sobre o `voiceURI` velho. A chave `voiceURI` não sai daqui, então
 * some na próxima gravação.
 *
 * Música (M1): `musicVolume` ausente (preferência de antes da música) ou inválido entra com o padrão, que é o
 * do som ambiente; não herda o `soundVolume` salvo, que é de outro controle.
 *
 * Gaveta: `drawer` é 'look', 'sound' ou null (fechada); qualquer outra coisa, ou nada salvo, é fechada.
 *
 * Painel: `panel` é 'solid' ou 'glass'; qualquer outra coisa, ou nada salvo (preferência de antes do vidro),
 * é 'solid': quem já usa não vê mudança.
 */
export function mergeSettings(saved: unknown): Settings {
  const d = DEFAULT_SETTINGS;
  const s = isRecord(saved) ? saved : {};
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
    voiceVolume: Math.round(num(s.voiceVolume, d.voiceVolume, 0, 100)),
    ...mergeSound(s),
    musicVolume: Math.round(num(s.musicVolume, d.musicVolume, 0, 100)),
    drawer: DRAWER_TABS.includes(s.drawer as DrawerTab) ? (s.drawer as DrawerTab) : d.drawer,
    panel: PANEL_STYLES.includes(s.panel as PanelStyle) ? (s.panel as PanelStyle) : d.panel,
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

let drawerWrites: Promise<void> = Promise.resolve();

/**
 * Grava só a aba da gaveta (ou null, fechada): lê o que está salvo, troca o campo `drawer` e grava o resto
 * como estava. Abrir ou fechar a gaveta num leitor não desfaz o tema ou o volume que outra aba do leitor
 * acabou de mudar. Com preferências desta aba ainda no debounce, a aba vai junto com elas.
 */
export function saveDrawer(tab: DrawerTab | null): void {
  if (pendingSettings) {
    pendingSettings = { ...pendingSettings, drawer: tab };
    return;
  }
  drawerWrites = drawerWrites.then(() => persistDrawer(tab));
}

/** Nunca rejeita (a fila seguiria travada). */
async function persistDrawer(tab: DrawerTab | null): Promise<void> {
  const st = storage();
  if (!st) return;
  let stored: unknown;
  try {
    stored = (await st.get(SETTINGS_KEY))[SETTINGS_KEY];
  } catch {
    return;
  }
  await write({ [SETTINGS_KEY]: { ...(isRecord(stored) ? stored : {}), drawer: tab } });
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
  await Promise.all([writeSettings(), writePositions(), drawerWrites]);
}
