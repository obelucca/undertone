// Injetado na aba pelo "Abrir no Undertone". O executeScript({files}) não devolve o valor do IIFE,
// então o resultado fica numa global do mundo isolado e o background lê com uma segunda injeção.
// A global se escreve sempre, inclusive no erro (o background a zera antes de injetar e a apaga ao ler).
import { extractArticle } from './core/extract.ts';
import { NO_ARTICLE, URL_TOO_LONG, articleUrl } from './core/library.ts';
import type { ExtractResult } from './core/types.ts';

const g = globalThis as { __undertoneExtract?: ExtractResult };
try {
  // URL gigante (history.replaceState do site) vira só origem + caminho; nem assim cabendo, recusa.
  const url = articleUrl(location.href);
  g.__undertoneExtract = url === null ? { ok: false, error: URL_TOO_LONG } : extractArticle(document, url);
} catch {
  g.__undertoneExtract = { ok: false, error: NO_ARTICLE };
}
