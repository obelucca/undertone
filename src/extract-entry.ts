// STUB do P0 — o pacote P4b (casca) substitui por completo.
// Injetado na aba; deixa o resultado numa global do mundo isolado para o background ler.
import { extractArticle } from './core/extract.ts';

(globalThis as { __undertoneExtract?: unknown }).__undertoneExtract = extractArticle(document, location.href);
