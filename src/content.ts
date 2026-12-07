// STUB do P0 — o pacote P4b (casca) substitui por completo.
// Injetado por chrome.scripting.executeScript no modo "Ouvir nesta página".
import { extractArticle } from './core/extract.ts';
import { mountReader } from './core/app.ts';

const result = extractArticle(document, location.href);
if (result.ok) {
  const host = document.createElement('undertone-reader');
  document.documentElement.appendChild(host);
  void mountReader(host.attachShadow({ mode: 'closed' }), result.article, { mode: 'overlay' });
}
