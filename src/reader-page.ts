// reader.html#<id>: carrega o artigo guardado e monta o leitor na aba.
import { mountReader } from './core/app.ts';
import { ARTICLE_GONE, loadArticle } from './core/library.ts';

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
  await mountReader(app, article, { mode: 'tab' });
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
