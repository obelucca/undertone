// STUB do P0 — o pacote P4b (casca) substitui por completo.
// reader.html#<id>: carrega o artigo guardado e monta o leitor na aba.
import { mountReader } from './core/app.ts';
import type { Article } from './core/types.ts';

const id = location.hash.slice(1);
const app = document.getElementById('app');
if (app && id) {
  void chrome.storage.local.get(`article:${id}`).then((r) => {
    const article = r[`article:${id}`] as Article | undefined;
    if (article) void mountReader(app, article, { mode: 'tab' });
  });
}
