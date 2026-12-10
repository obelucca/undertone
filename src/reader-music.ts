// A música de um leitor numa aba (reader.html e pdf.html): a Music no mesmo AudioOut da tela, a escuta dos comandos
// do background e o aviso "fui usado". Saiu do reader-page.ts quando o leitor de PDF passou a receber música também.
import type { AudioOut } from './core/audio-out.ts';
import { Music } from './core/music.ts';
import { listenMusicCommands, readerPresence, runtimeMusicBridge, type ReaderRuntime } from './core/music-bridge.ts';
import { loadSettings } from './core/settings.ts';

/**
 * A música deste leitor: a Music no mesmo AudioOut da tela, a escuta dos comandos do background e o aviso
 * "fui usado" (ao abrir, ao ganhar o foco e ao voltar a ficar visível), que faz deste o destino da próxima
 * música. O carimbo do aviso fica aqui também: é a resposta ao ping, quando o background perde a lista. Fechar a aba encerra a captura (as trilhas morrem com o documento); o pagehide ainda avisa o
 * background, que retoma o que a pausa segurou na aba da música (e ele confere de novo no tabs.onRemoved).
 */
export async function startMusic(out: AudioOut): Promise<Music | null> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.id) return null;
  const runtime = chrome.runtime as unknown as ReaderRuntime;
  const settings = await loadSettings();
  const music = new Music({ out, bridge: runtimeMusicBridge(runtime), volume: settings.musicVolume });
  let tabId: number | undefined;
  try {
    tabId = (await chrome.tabs.getCurrent())?.id;
  } catch {
    tabId = undefined;
  }
  if (tabId === undefined) return music; // fora de uma aba: não recebe música
  const presence = readerPresence(runtime);
  listenMusicCommands({ music, runtime, tabId, usedAt: presence.usedAt });
  presence.announce();
  window.addEventListener('focus', () => presence.announce());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') presence.announce();
  });
  window.addEventListener('pagehide', () => music.destroy());
  return music;
}
