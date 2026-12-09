// Fronteira das mensagens da música (M1): popup ↔ background ↔ leitor. Funções puras, sem DOM e sem
// `chrome` no topo: o background, o popup e o leitor importam este arquivo, e os testes também.
// Toda mensagem é validada campo a campo e copiada (propriedade a mais não atravessa a fronteira).
import type {
  MusicCan, MusicCommand, MusicControlAction, MusicControlReply, MusicMediaResult, MusicRequest, MusicSource, MusicStatus,
} from './types.ts';

/** Teto do título da aba que atravessa as mensagens (é texto do site). */
export const MAX_MUSIC_TITLE_CHARS = 1_000;
/** O streamId do tabCapture é um token curto; isto só barra lixo. */
export const MAX_STREAM_ID_CHARS = 512;
const MAX_ORIGIN_CHARS = 2_048;
/** Teto do título e do artista do que toca agora (M3): texto do site, que vai para uma linha com reticências. */
export const MAX_NOW_TEXT_CHARS = 200;

// Textos que a pessoa vê.
export const MUSIC_NO_READER = 'Abra um artigo no Undertone e clique aqui de novo';
export const MUSIC_READER_ASLEEP = 'A aba do artigo não acordou. Clique nela e tente de novo.';
export const MUSIC_BAD_TAB = 'Esta aba não pode ser usada como música.';
export const MUSIC_CAPTURE_FAILED = 'O Chrome não deixou capturar o som desta aba.';
export const MUSIC_READER_FAILED = 'O leitor não conseguiu receber o som desta aba.';
export const MUSIC_FAILED = 'Não consegui falar com o Undertone. Tente de novo.';

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function isTabId(x: unknown): x is number {
  return typeof x === 'number' && Number.isInteger(x) && x >= 0;
}

/** Origem http(s) de uma URL (`https://open.spotify.com`), ou null para qualquer outra coisa. */
export function originOf(url: unknown): string | null {
  if (typeof url !== 'string' || url === '' || url.length > 8_192) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** A string já é uma origem http(s) normalizada (o que `originOf` devolveria para ela mesma). */
export function isOrigin(x: unknown): x is string {
  return typeof x === 'string' && x.length <= MAX_ORIGIN_CHARS && originOf(x) === x;
}

/** Padrão da permissão de host pedida para pausar a aba: `https://open.spotify.com/*`. */
export function originPattern(origin: string): string {
  return `${origin}/*`;
}

/** Nome do site para a tela: o host sem o `www.` (`open.spotify.com`, `youtube.com`, `localhost:8080`). */
export function siteName(origin: string): string {
  try {
    return new URL(origin).host.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Texto do que toca agora (título, artista), vindo da aba da música: não confiável. Só string; os caracteres de
 * controle, de largura zero e de direção (que embaralhariam a linha) viram espaço; espaços juntos viram um; e
 * corta em MAX_NOW_TEXT_CHARS. A tela só o usa por textContent.
 */
export function cleanNowText(x: unknown): string {
  if (typeof x !== 'string') return '';
  const flat = x
    .slice(0, MAX_NOW_TEXT_CHARS * 10)
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Corte por code point (Array.from): não parte um par substituto (emoji) ao meio.
  return Array.from(flat).slice(0, MAX_NOW_TEXT_CHARS).join('');
}

const CONTROL_ACTIONS: readonly MusicControlAction[] = ['play', 'pause', 'previous', 'next'];

function isControlAction(x: unknown): x is MusicControlAction {
  return typeof x === 'string' && (CONTROL_ACTIONS as readonly string[]).includes(x);
}

function title(x: unknown): string {
  return typeof x === 'string' ? x.slice(0, MAX_MUSIC_TITLE_CHARS) : '';
}

/** Popup ou leitor → background. Formato estranho: null. */
export function parseMusicRequest(x: unknown): MusicRequest | null {
  if (!isRecord(x)) return null;
  switch (x.type) {
    case 'music-status':
    case 'music-disconnect':
    case 'music-reader':
      return { type: x.type };
    case 'music-connect':
      return isTabId(x.tabId) ? { type: 'music-connect', tabId: x.tabId } : null;
    case 'music-media':
      return x.action === 'pause' || x.action === 'resume' ? { type: 'music-media', action: x.action } : null;
    case 'music-ended':
      return isTabId(x.tabId) ? { type: 'music-ended', tabId: x.tabId } : null;
    case 'music-control':
      return isControlAction(x.action) ? { type: 'music-control', action: x.action } : null;
    case 'music-now':
      return { type: 'music-now' };
    default:
      return null;
  }
}

/** Quem pode mandar cada pedido: o popup (página da extensão sem aba) ou o leitor (reader.html numa aba). */
export function requestFrom(req: MusicRequest): 'popup' | 'reader' {
  return req.type === 'music-status' || req.type === 'music-connect' || req.type === 'music-disconnect' ? 'popup' : 'reader';
}

/**
 * O leitor: a própria extensão, numa aba, no quadro principal, na reader.html. Página de site (script
 * injetado, iframe) ou outra página da extensão não passa.
 */
export function isReaderSender(sender: chrome.runtime.MessageSender, runtimeId: string, readerUrl: string): boolean {
  if (!runtimeId || sender.id !== runtimeId) return false;
  if (!sender.tab || !isTabId(sender.tab.id)) return false;
  if (sender.frameId !== undefined && sender.frameId !== 0) return false;
  return typeof sender.url === 'string' && sender.url.startsWith(readerUrl);
}

/** O background (service worker): a própria extensão, sem aba, da URL do background.js. */
export function isBackgroundSender(sender: chrome.runtime.MessageSender, runtimeId: string, backgroundUrl: string): boolean {
  if (!runtimeId || sender.id !== runtimeId) return false;
  if (sender.tab !== undefined) return false;
  return sender.url === backgroundUrl;
}

/** Background → leitor. Formato estranho: null. */
export function parseMusicCommand(x: unknown): MusicCommand | null {
  if (!isRecord(x) || !isTabId(x.readerTabId)) return null;
  if (x.type === 'music-stop') {
    return x.gone === true ? { type: 'music-stop', readerTabId: x.readerTabId, gone: true } : { type: 'music-stop', readerTabId: x.readerTabId };
  }
  if (x.type !== 'music-stream') return null;
  const ok =
    typeof x.streamId === 'string' && x.streamId !== '' && x.streamId.length <= MAX_STREAM_ID_CHARS &&
    isTabId(x.tabId) && isOrigin(x.origin) && typeof x.title === 'string';
  if (!ok) return null;
  return {
    type: 'music-stream',
    readerTabId: x.readerTabId,
    streamId: x.streamId as string,
    tabId: x.tabId as number,
    origin: x.origin as string,
    title: title(x.title),
  };
}

/** A aba conectada, validada (o que o background guarda e devolve no status). */
export function parseMusicSource(x: unknown): MusicSource | null {
  if (!isRecord(x) || !isTabId(x.tabId) || !isOrigin(x.origin) || typeof x.title !== 'string') return null;
  return { tabId: x.tabId, origin: x.origin, title: title(x.title) };
}

/** Resposta do `music-status`. Formato estranho: sem leitor e sem música. */
export function parseMusicStatus(x: unknown): MusicStatus {
  if (!isRecord(x) || x.ok !== true) return { reader: false, music: null };
  return { reader: x.reader === true, music: x.music == null ? null : parseMusicSource(x.music) };
}

/** Resposta do `music-media`. Formato estranho ou canal caído vira falha (a tela cai no plano B). */
export function parseMediaResult(x: unknown): MusicMediaResult {
  if (isRecord(x)) {
    if (x.ok === true && typeof x.acted === 'boolean') {
      return x.idle === true && !x.acted ? { ok: true, acted: false, idle: true } : { ok: true, acted: x.acted };
    }
    if (x.ok === false && (x.reason === 'no-music' || x.reason === 'no-permission' || x.reason === 'failed')) {
      return { ok: false, reason: x.reason };
    }
  }
  return { ok: false, reason: 'failed' };
}

function parseCan(x: unknown): MusicCan {
  const r = isRecord(x) ? x : {};
  return { playPause: r.playPause === true, previous: r.previous === true, next: r.next === true };
}

/**
 * Resposta do `music-control` e do `music-now` (M3), lida pelo leitor. O que toca veio da página da música, passou
 * pelo background e é conferido de novo aqui: textos limpos e cortados, `playing` só booleano ou null, `can` só
 * `true` explícito. Formato estranho ou canal caído vira falha.
 */
export function parseControlReply(x: unknown): MusicControlReply {
  if (isRecord(x)) {
    if (x.ok === true && (x.result === 'ok' || x.result === 'unsupported') && isRecord(x.now)) {
      const t = cleanNowText(x.now.title);
      const a = cleanNowText(x.now.artist);
      return {
        ok: true,
        result: x.result,
        now: {
          title: t,
          artist: a === t ? '' : a,
          playing: typeof x.now.playing === 'boolean' ? x.now.playing : null,
          can: parseCan(x.now.can),
        },
      };
    }
    if (x.ok === false && (x.reason === 'no-music' || x.reason === 'no-permission' || x.reason === 'failed')) {
      return { ok: false, reason: x.reason };
    }
  }
  return { ok: false, reason: 'failed' };
}

/**
 * Quem foi o leitor usado por último, entre os que ainda estão abertos. `seen` guarda quando cada aba de
 * leitor avisou que foi usada (`music-reader`); `alive` diz se a aba ainda é um leitor. Empate: a de id
 * maior (a aberta depois). Nenhum: null.
 */
export function pickReader(seen: Record<string, number>, alive: (tabId: number) => boolean): number | null {
  let best: { id: number; at: number } | null = null;
  for (const [key, at] of Object.entries(seen)) {
    const id = Number(key);
    if (!isTabId(id) || typeof at !== 'number' || !Number.isFinite(at) || !alive(id)) continue;
    if (!best || at > best.at || (at === best.at && id > best.id)) best = { id, at };
  }
  return best ? best.id : null;
}

// ---------------------------------------------------------------- o ping (quem está aí?)

/**
 * Background → leitores: "quem está aí?". Serve para achar os leitores vivos quando a lista guardada não
 * acha nenhum (a sessão foi limpa, uma navegação no próprio documento o tirou da lista, um aviso se perdeu),
 * e para saber quando um leitor acordado por recarga já escuta. Sem `readerTabId`, todo leitor vivo
 * responde e vale a primeira resposta (o `runtime.sendMessage` entrega só uma); com ele, só aquele leitor.
 * Fica fora do `MusicCommand` de types.ts: é conversa interna do background com o leitor.
 */
export type MusicPing = { type: 'music-ping'; readerTabId?: number };

/** A resposta do leitor ao ping: a aba dele, quando foi usado por último (ms) e a origem da música que toca nele. */
export interface MusicPong {
  tabId: number;
  usedAt: number;
  /** Origem da aba cuja captura está aberta neste documento (estado "connected"), ou null. */
  music: string | null;
}

/** Ping do background. Formato estranho: null. */
export function parseMusicPing(x: unknown): MusicPing | null {
  if (!isRecord(x) || x.type !== 'music-ping') return null;
  if (x.readerTabId === undefined) return { type: 'music-ping' };
  return isTabId(x.readerTabId) ? { type: 'music-ping', readerTabId: x.readerTabId } : null;
}

/**
 * Resposta ao ping, validada: `{ ok: true, tabId, usedAt, music }`. O carimbo vem do relógio do leitor: um do
 * futuro (relógio adiantado, lixo) vira `now`, para não passar à frente de quem foi usado de fato depois.
 * `music` que não é origem http(s) vira null.
 */
export function parseMusicPong(x: unknown, now: number): MusicPong | null {
  if (!isRecord(x) || x.ok !== true || !isTabId(x.tabId)) return null;
  const at = x.usedAt;
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) return null;
  return { tabId: x.tabId, usedAt: Math.min(at, now), music: isOrigin(x.music) ? x.music : null };
}
