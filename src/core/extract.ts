// STUB do P0 — o pacote P1 (texto) substitui por completo. Assinaturas finais.
import { Readability } from '@mozilla/readability';
import type { ExtractResult } from './types.ts';

export const NO_ARTICLE = 'Não encontrei um artigo nesta página.';
export const MIN_TEXT_LENGTH = 200;

/** Nunca lança. id = '', savedAt = Date.now(). O texto de erro é o que a pessoa vê. */
export function extractArticle(doc: Document, url: string): ExtractResult {
  try {
    const parsed = new Readability(doc.cloneNode(true) as Document).parse();
    if (!parsed?.content || (parsed.textContent ?? '').trim().length < MIN_TEXT_LENGTH) {
      return { ok: false, error: NO_ARTICLE };
    }
    return {
      ok: true,
      article: {
        id: '',
        url,
        title: parsed.title || doc.title,
        byline: parsed.byline ?? null,
        siteName: parsed.siteName ?? new URL(url).hostname,
        lang: parsed.lang ?? (doc.documentElement.lang || null),
        contentHtml: parsed.content,
        savedAt: Date.now(),
      },
    };
  } catch {
    return { ok: false, error: NO_ARTICLE };
  }
}
