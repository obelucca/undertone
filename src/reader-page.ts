// reader.html#<id>: carrega o artigo guardado e monta o leitor na aba.
// Desde a M1, também recebe a música: a saída de áudio nasce aqui e é dividida entre a tela (voz e
// ambiente, pelo `deps.audioOut`) e a Music, que escuta os comandos do background. A tela recebe a Music
// pelo `deps.music`: mostra a seção Música da aba Som, pausa junto com a leitura e abaixa na fala.
import { mountReader } from './core/app.ts';
import { AudioOut } from './core/audio-out.ts';
import { ARTICLE_GONE, loadArticle } from './core/library.ts';
import { Music } from './core/music.ts';
import { listenMusicCommands, readerPresence, runtimeMusicBridge, type ReaderRuntime } from './core/music-bridge.ts';
import { loadSettings } from './core/settings.ts';

const app = document.getElementById('app');
if (app) void start(app);

async function start(app: HTMLElement): Promise<void> {
  let id = '';
  try {
    id = decodeURIComponent(location.hash.slice(1));
  } catch {
    id = '';
  }
  const article = id ? await loadArticle(id).catch(() => null) : null;
  if (!article) {
    showGone(app);
    return;
  }
  // O título vem do artigo (não confiável), mas document.title é texto puro.
  document.title = `${article.title || 'Artigo'} · Undertone`;
  const out = new AudioOut();
  const music = await startMusic(out);
  await mountReader(app, article, { audioOut: out, music: music ?? undefined });
}

/**
 * A música deste leitor: a Music no mesmo AudioOut da tela, a escuta dos comandos do background e o aviso
 * "fui usado" (ao abrir, ao ganhar o foco e ao voltar a ficar visível), que faz deste o destino da próxima
 * música. O carimbo do aviso fica aqui também: é a resposta ao ping, quando o background perde a lista. Fechar a aba encerra a captura (as trilhas morrem com o documento); o pagehide ainda avisa o
 * background, que retoma o que a pausa segurou na aba da música (e ele confere de novo no tabs.onRemoved).
 */
async function startMusic(out: AudioOut): Promise<Music | null> {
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

/** L13: id inexistente ou podado. Só texto, sem HTML. */
function showGone(app: HTMLElement): void {
  const box = document.createElement('main');
  box.style.cssText =
    'max-width:520px;margin:20vh auto 0;padding:0 24px;font:18px/1.6 Inter,system-ui,"Segoe UI",sans-serif;color:#2B2B2B';
  const p = document.createElement('p');
  p.textContent = ARTICLE_GONE;
  box.appendChild(p);
  app.replaceChildren(box);
  document.body.style.background = '#FAF8F3';
}
