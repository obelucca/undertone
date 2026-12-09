// O lado do background da música (M1): escolhe o leitor de destino, pede o streamId da aba, entrega ao
// leitor, e pausa e retoma a mídia na aba conectada. Sem `chrome` aqui: o background passa as funções
// (MusicHostDeps) e os testes passam falsas.
//
// O service worker morre quando ocioso, então nada fica em memória: o estado mora no
// chrome.storage.session (some ao fechar o navegador, não vai para o disco):
//   musicReaders  { [tabId do leitor]: quando foi usado por último (ms) }
//   music         a aba conectada { tabId, origin, title, readerTabId, paused }
import {
  MUSIC_BAD_TAB,
  MUSIC_CAPTURE_FAILED,
  MUSIC_NO_READER,
  MUSIC_READER_FAILED,
  originOf,
  originPattern,
  parseMusicSource,
  pickReader,
} from './music-protocol.ts';
import { parseTabMediaResult, pauseTabMedia, resumeTabMedia } from './tab-media.ts';
import type { MusicCommand, MusicMediaResult, MusicRequest, MusicSource, MusicStatus } from './types.ts';

export const READERS_KEY = 'musicReaders';
export const MUSIC_KEY = 'music';
/** Quanto o background espera o leitor abrir a captura antes de desistir. */
export const READER_REPLY_MS = 10_000;

/** A aba conectada, como o background a guarda. `paused`: a mídia da aba está pausada por nós. */
export interface MusicRecord extends MusicSource {
  readerTabId: number;
  paused: boolean;
}

export interface HostTab {
  id: number;
  url?: string;
  title?: string;
}

export interface MusicHostDeps {
  /** chrome.storage.session. */
  session: {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(key: string): Promise<void>;
  };
  /** A aba, ou null se sumiu. */
  getTab(tabId: number): Promise<HostTab | null>;
  /** A aba é um leitor do Undertone (reader.html). */
  isReader(tab: HostTab): boolean;
  /** chrome.tabCapture.getMediaStreamId. */
  getMediaStreamId(opts: { targetTabId: number; consumerTabId: number }): Promise<string>;
  /** Manda ao leitor (difusão pelo runtime); devolve a resposta dele. */
  sendToReader(cmd: MusicCommand): Promise<unknown>;
  /** chrome.permissions.contains({ origins: [padrão] }). */
  hasHostPermission(pattern: string): Promise<boolean>;
  /**
   * chrome.scripting.executeScript({ target: { tabId }, func, args: [origin] }) → o result do quadro principal.
   * A `func` confere a origem dentro da aba (a aba pode ter navegado entre a checagem e a injeção).
   */
  runInTab(tabId: number, func: (origin: string) => unknown, origin: string): Promise<unknown>;
  now(): number;
}

export type ConnectResult = { ok: true; music: MusicSource } | { ok: false; error: string };

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function parseRecord(x: unknown): MusicRecord | null {
  const src = parseMusicSource(x);
  if (!src || !isRecord(x)) return null;
  const reader = x.readerTabId;
  if (typeof reader !== 'number' || !Number.isInteger(reader) || reader < 0) return null;
  return { ...src, readerTabId: reader, paused: x.paused === true };
}

function source(r: MusicRecord): MusicSource {
  return { tabId: r.tabId, origin: r.origin, title: r.title };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('tempo esgotado')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export class MusicHost {
  private readonly d: MusicHostDeps;
  /** Uma operação por vez: cada uma lê, mexe e grava o estado da sessão. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: MusicHostDeps) {
    this.d = deps;
  }

  /** Atende um pedido já validado e de remetente conferido. `senderTab`: a aba do leitor (pedidos do leitor). */
  handle(req: MusicRequest, senderTab?: number): Promise<unknown> {
    switch (req.type) {
      case 'music-status':
        return this.serial(() => this.status()).then((status) => ({ ok: true, ...status }));
      case 'music-connect':
        return this.serial(() => this.connect(req.tabId));
      case 'music-disconnect':
        return this.serial(() => this.disconnect()).then(() => ({ ok: true }));
      case 'music-reader':
        return senderTab === undefined ? Promise.resolve({ ok: false }) : this.serial(() => this.readerSeen(senderTab)).then(() => ({ ok: true }));
      case 'music-media':
        return senderTab === undefined
          ? Promise.resolve({ ok: false, reason: 'no-music' } satisfies MusicMediaResult)
          : this.serial(() => this.media(req.action, senderTab));
      case 'music-ended':
        return senderTab === undefined ? Promise.resolve({ ok: false }) : this.serial(() => this.ended(senderTab, req.tabId)).then(() => ({ ok: true }));
    }
  }

  /** chrome.tabs.onRemoved: um leitor fechou (a captura acaba com ele) ou a aba da música fechou. */
  tabRemoved(tabId: number): Promise<void> {
    return this.serial(async () => {
      const readers = await this.readers();
      if (tabId in readers) {
        delete readers[tabId];
        await this.d.session.set({ [READERS_KEY]: readers });
      }
      const music = await this.music();
      if (!music) return;
      if (music.readerTabId === tabId) {
        // O leitor fechou: a captura acabou com o documento dele. O que a pausa segurou volta a tocar.
        await this.release(music);
      } else if (music.tabId === tabId) {
        await this.clearMusic();
        await this.tell({ type: 'music-stop', readerTabId: music.readerTabId, gone: true });
      }
    });
  }

  /**
   * chrome.tabs.onUpdated com navegação (status 'loading') ou URL nova. Um leitor que navega (recarregou, saiu
   * da reader.html) perdeu a captura com o documento: sai da lista (se ainda for leitor, avisa de novo ao
   * carregar) e o que a pausa segurou volta a tocar. A aba da música indo para outro site encerra a música;
   * mesmo site (outra faixa, outro vídeo) continua. A URL só vem com a permissão do site: sem ela, a captura
   * segue até a trilha acabar.
   */
  tabUpdated(tabId: number, url?: string): Promise<void> {
    return this.serial(async () => {
      const readers = await this.readers();
      if (tabId in readers) {
        delete readers[tabId];
        await this.d.session.set({ [READERS_KEY]: readers });
      }
      const music = await this.music();
      if (!music) return;
      if (music.readerTabId === tabId) {
        await this.release(music);
        return;
      }
      if (music.tabId !== tabId || url === undefined || originOf(url) === music.origin) return;
      await this.clearMusic();
      await this.tell({ type: 'music-stop', readerTabId: music.readerTabId, gone: true });
    });
  }

  // ---------------------------------------------------------------- operações

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async status(): Promise<MusicStatus> {
    const reader = await this.reader();
    let music = await this.music();
    if (music && !(await this.d.getTab(music.tabId))) {
      await this.clearMusic();
      music = null;
    }
    return { reader: reader !== null, music: music ? source(music) : null };
  }

  private async readerSeen(tabId: number): Promise<void> {
    const readers = await this.readers();
    readers[tabId] = this.d.now();
    await this.d.session.set({ [READERS_KEY]: readers });
  }

  private async connect(tabId: number): Promise<ConnectResult> {
    const tab = await this.d.getTab(tabId);
    const origin = tab ? originOf(tab.url) : null;
    if (!tab || !origin || this.d.isReader(tab)) return { ok: false, error: MUSIC_BAD_TAB };
    const readerTabId = await this.reader();
    if (readerTabId === null) return { ok: false, error: MUSIC_NO_READER };

    const old = await this.music();
    // A mesma aba no mesmo leitor: já está conectada (o tabCapture recusaria uma segunda captura).
    if (old && old.tabId === tabId && old.readerTabId === readerTabId && (await this.d.getTab(old.tabId))) {
      return { ok: true, music: source(old) };
    }

    // A anterior sai: o que a pausa segurou nela volta a tocar, e o leitor dela (se for outro) solta a captura.
    // No mesmo leitor quem troca é o próprio leitor, ao receber a nova. A mesma aba indo para outro leitor
    // sai ANTES do pedido do streamId (o tabCapture recusa uma aba que já está sendo capturada); nos outros
    // casos, depois, para um pedido recusado não derrubar a música que tocava.
    let replaced = false;
    const retire = async (): Promise<void> => {
      if (!old || replaced) return;
      replaced = true;
      await this.release(old);
      if (old.readerTabId !== readerTabId) await this.tell({ type: 'music-stop', readerTabId: old.readerTabId });
    };
    if (old && old.tabId === tabId) await retire();

    let streamId: string;
    try {
      streamId = await this.d.getMediaStreamId({ targetTabId: tabId, consumerTabId: readerTabId });
    } catch {
      return { ok: false, error: MUSIC_CAPTURE_FAILED };
    }
    if (typeof streamId !== 'string' || streamId === '') return { ok: false, error: MUSIC_CAPTURE_FAILED };
    await retire();

    const title = (tab.title ?? '').slice(0, 1_000);
    let reply: unknown;
    try {
      reply = await withTimeout(
        this.d.sendToReader({ type: 'music-stream', readerTabId, streamId, tabId, origin, title }),
        READER_REPLY_MS,
      );
    } catch {
      reply = null;
    }
    if (!isRecord(reply) || reply.ok !== true) {
      // Sem resposta (prazo, canal caído, resposta estranha): o leitor pode ainda abrir a captura depois, e
      // ela ficaria tocando sem registro aqui. O "pare" larga a conexão atrasada (a Music descarta a resposta
      // velha). Sem esperar: o leitor já não respondeu uma vez, e a fila não fica presa por ele. Uma recusa
      // explícita (`ok: false`) não precisa: o leitor já está em erro e mostra a mensagem.
      if (!isRecord(reply) || reply.ok !== false) void this.tell({ type: 'music-stop', readerTabId });
      const error = isRecord(reply) && typeof reply.error === 'string' && reply.error ? reply.error : MUSIC_READER_FAILED;
      return { ok: false, error: error.slice(0, 300) };
    }
    const record: MusicRecord = { tabId, origin, title, readerTabId, paused: false };
    await this.d.session.set({ [MUSIC_KEY]: record });
    return { ok: true, music: source(record) };
  }

  private async disconnect(): Promise<void> {
    const music = await this.music();
    if (!music) return;
    await this.release(music);
    await this.tell({ type: 'music-stop', readerTabId: music.readerTabId });
  }

  /** O leitor diz que a captura da aba `tabId` acabou do lado dele. */
  private async ended(readerTabId: number, tabId: number): Promise<void> {
    const music = await this.music();
    if (!music || music.readerTabId !== readerTabId || music.tabId !== tabId) return;
    await this.release(music);
  }

  private async media(action: 'pause' | 'resume', readerTabId: number): Promise<MusicMediaResult> {
    const music = await this.music();
    if (!music || music.readerTabId !== readerTabId) return { ok: false, reason: 'no-music' };
    if (!(await this.allowed(music))) return { ok: false, reason: 'no-permission' };
    const result = await this.run(music, action);
    if (!result) return { ok: false, reason: 'failed' };
    // Só há o que retomar ao soltar a aba se a pausa achou mídia (acted).
    await this.d.session.set({ [MUSIC_KEY]: { ...music, paused: action === 'pause' ? result.acted : false } });
    return { ok: true, acted: result.acted };
  }

  // ---------------------------------------------------------------- internos

  /** A aba deixa de ser a da música: retoma o que a pausa segurou (se der) e esquece. */
  private async release(music: MusicRecord): Promise<void> {
    await this.clearMusic();
    if (music.paused && (await this.allowed(music))) await this.run(music, 'resume');
  }

  /** Permissão do site concedida E a aba ainda nele (a injeção só vai para a origem conectada). */
  private async allowed(music: MusicRecord): Promise<boolean> {
    let granted = false;
    try {
      granted = await this.d.hasHostPermission(originPattern(music.origin));
    } catch {
      granted = false;
    }
    if (!granted) return false;
    const tab = await this.d.getTab(music.tabId);
    return !!tab && originOf(tab.url) === music.origin;
  }

  private async run(music: MusicRecord, action: 'pause' | 'resume'): Promise<ReturnType<typeof parseTabMediaResult>> {
    try {
      const func = action === 'pause' ? pauseTabMedia : resumeTabMedia;
      return parseTabMediaResult(await this.d.runInTab(music.tabId, func, music.origin));
    } catch {
      return null;
    }
  }

  private async tell(cmd: MusicCommand): Promise<void> {
    try {
      await withTimeout(this.d.sendToReader(cmd), READER_REPLY_MS);
    } catch {
      // leitor fechado: a captura já acabou com ele
    }
  }

  /** O leitor de destino: o usado por último entre os que ainda estão abertos. */
  private async reader(): Promise<number | null> {
    const readers = await this.readers();
    const alive = new Set<number>();
    let dropped = false;
    for (const key of Object.keys(readers)) {
      const id = Number(key);
      const tab = Number.isInteger(id) ? await this.d.getTab(id) : null;
      // Sem a permissão "tabs", o Chrome não dá a URL de outra aba, nem da reader.html: a aba que avisou
      // (remetente conferido) e ainda existe conta como leitor; navegar a tira da lista (tabUpdated).
      if (tab && (tab.url === undefined || this.d.isReader(tab))) alive.add(id);
      else {
        delete readers[key];
        dropped = true;
      }
    }
    if (dropped) await this.d.session.set({ [READERS_KEY]: readers });
    return pickReader(readers, (id) => alive.has(id));
  }

  private async readers(): Promise<Record<string, number>> {
    const raw = (await this.d.session.get(READERS_KEY))[READERS_KEY];
    const out: Record<string, number> = {};
    if (isRecord(raw)) for (const [k, v] of Object.entries(raw)) if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    return out;
  }

  private async music(): Promise<MusicRecord | null> {
    return parseRecord((await this.d.session.get(MUSIC_KEY))[MUSIC_KEY]);
  }

  private clearMusic(): Promise<void> {
    return this.d.session.remove(MUSIC_KEY);
  }
}
