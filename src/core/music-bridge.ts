// A ponta do leitor nas mensagens da música (M1): a ponte que a Music usa para falar com o background e
// a escuta dos comandos dele (a captura nova, o "pare"). Sem DOM de interface. O `chrome.runtime` vem de
// fora (os testes passam um falso).
import type { MusicBridge } from './music.ts';
import { isBackgroundSender, parseControlReply, parseMediaResult, parseMusicCommand, parseMusicPing } from './music-protocol.ts';
import type { MusicApi, MusicControlReply, MusicMediaResult, MusicReaderMessage } from './types.ts';

/** O pedaço do chrome.runtime que o leitor usa. */
export interface ReaderRuntime {
  id: string;
  getURL(path: string): string;
  sendMessage(msg: unknown): Promise<unknown>;
  onMessage: {
    addListener(fn: (msg: unknown, sender: chrome.runtime.MessageSender, sendResponse: (r: unknown) => void) => boolean | void): void;
    removeListener(fn: (msg: unknown, sender: chrome.runtime.MessageSender, sendResponse: (r: unknown) => void) => boolean | void): void;
  };
}

/** A ponte da Music pelo runtime: pedidos ao background, nunca rejeitam. */
export function runtimeMusicBridge(runtime: ReaderRuntime): MusicBridge {
  return {
    async media(action): Promise<MusicMediaResult> {
      try {
        return parseMediaResult(await runtime.sendMessage({ type: 'music-media', action } satisfies MusicReaderMessage));
      } catch {
        return { ok: false, reason: 'failed' };
      }
    },
    async control(action): Promise<MusicControlReply> {
      try {
        return parseControlReply(await runtime.sendMessage({ type: 'music-control', action } satisfies MusicReaderMessage));
      } catch {
        return { ok: false, reason: 'failed' };
      }
    },
    async now(): Promise<MusicControlReply> {
      try {
        return parseControlReply(await runtime.sendMessage({ type: 'music-now' } satisfies MusicReaderMessage));
      } catch {
        return { ok: false, reason: 'failed' };
      }
    },
    ended(tabId) {
      try {
        runtime.sendMessage({ type: 'music-ended', tabId } satisfies MusicReaderMessage).catch(() => {});
      } catch {
        // contexto invalidado (extensão recarregada)
      }
    },
  };
}

export interface ListenOptions {
  music: MusicApi;
  runtime: ReaderRuntime;
  /** A aba deste leitor (chrome.tabs.getCurrent). Comando para outra aba é ignorado. */
  tabId: number;
  /** Quando este leitor foi usado por último (ms), para a resposta ao ping. Padrão: 0. */
  usedAt?: () => number;
}

/**
 * Escuta os comandos do background para ESTE leitor. O background difunde pelo runtime e todo leitor
 * aberto recebe: só responde quem é o `readerTabId` (os outros não respondem, e o canal fica para o
 * certo). Só aceita do próprio background. Devolve como parar de escutar.
 * O ping ("quem está aí?") é respondido com a aba, o carimbo de uso e a música que toca aqui; o ping com
 * `readerTabId` só por aquele leitor.
 */
export function listenMusicCommands({ music, runtime, tabId, usedAt = () => 0 }: ListenOptions): () => void {
  const backgroundUrl = runtime.getURL('background.js');
  const listener = (raw: unknown, sender: chrome.runtime.MessageSender, sendResponse: (r: unknown) => void): boolean => {
    const ping = parseMusicPing(raw);
    if (ping) {
      if ((ping.readerTabId !== undefined && ping.readerTabId !== tabId) || !isBackgroundSender(sender, runtime.id, backgroundUrl)) return false;
      const playing = music.state.state === 'connected' ? music.state.origin : null;
      sendResponse({ ok: true, tabId, usedAt: usedAt(), music: playing });
      return false;
    }
    const cmd = parseMusicCommand(raw);
    if (!cmd || cmd.readerTabId !== tabId || !isBackgroundSender(sender, runtime.id, backgroundUrl)) return false;
    if (cmd.type === 'music-stop') {
      music.disconnect(cmd.gone === true);
      sendResponse({ ok: true });
      return false;
    }
    void music
      .connect(cmd.streamId, { tabId: cmd.tabId, origin: cmd.origin, title: cmd.title })
      .then((ok) => sendResponse(ok ? { ok: true } : { ok: false, error: music.state.message ?? '' }))
      .catch(() => sendResponse({ ok: false, error: '' }));
    return true; // resposta assíncrona
  };
  runtime.onMessage.addListener(listener);
  return () => runtime.onMessage.removeListener(listener);
}

/**
 * A presença deste leitor: `announce` avisa o background que ele foi usado agora (é o destino da próxima
 * música) e guarda o carimbo, que `usedAt` devolve ao ping.
 */
export function readerPresence(runtime: ReaderRuntime, now: () => number = Date.now): { announce(): void; usedAt(): number } {
  let at = 0;
  return {
    announce() {
      at = now();
      announceReader(runtime);
    },
    usedAt: () => at,
  };
}

/** Avisa o background que este leitor foi usado agora (é o destino da próxima música). */
export function announceReader(runtime: ReaderRuntime): void {
  try {
    runtime.sendMessage({ type: 'music-reader' } satisfies MusicReaderMessage).catch(() => {});
  } catch {
    // contexto invalidado
  }
}
