// reader.html#<id>: carrega o artigo guardado e monta o leitor na aba.
// Desde a M1, também recebe a música: a saída de áudio nasce aqui e é dividida entre a tela (voz e
// ambiente, pelo `deps.audioOut`) e a Music, que escuta os comandos do background. A tela recebe a Music
// pelo `deps.music`: mostra a seção Música da aba Som, pausa junto com a leitura e abaixa na fala.
import { mountReader } from './core/app.ts';
import { AudioOut } from './core/audio-out.ts';
import { ARTICLE_GONE, loadArticle } from './core/library.ts';
import { startMusic } from './reader-music.ts';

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
