// Injetado na aba pelo "Abrir no Undertone". O executeScript({files}) não devolve o valor do IIFE,
// então o resultado fica numa global do mundo isolado e o background lê com uma segunda injeção.
// A global se escreve sempre, inclusive no erro (o background a zera antes de injetar).
import { extractArticle } from './core/extract.ts';
import { NO_ARTICLE } from './core/library.ts';
import type { ExtractResult } from './core/types.ts';

const g = globalThis as { __undertoneExtract?: ExtractResult };
try {
  g.__undertoneExtract = extractArticle(document, location.href);
} catch {
  g.__undertoneExtract = { ok: false, error: NO_ARTICLE };
}
