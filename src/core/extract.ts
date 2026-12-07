// Extração do artigo da página com o Readability, sempre sobre um clone: o Readability mexe no
// documento que recebe, e a página da pessoa não pode mudar.
import { Readability } from '@mozilla/readability';
import { NO_ARTICLE } from './library.ts';
import type { ExtractResult } from './types.ts';

// A frase mora em library.ts: o popup a compara com o erro que volta para escolher a dica.
export { NO_ARTICLE };
export const MIN_TEXT_LENGTH = 200;

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** Espaços colapsados; vazio vira null. */
function cleanOrNull(s: string | null | undefined): string | null {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t ? t : null;
}

/** Nunca lança. id = '', savedAt = Date.now(). O texto de erro é o que a pessoa vê. */
export function extractArticle(doc: Document, url: string): ExtractResult {
  try {
    const clone = doc.cloneNode(true) as Document;
    if (!clone?.documentElement) return { ok: false, error: NO_ARTICLE };
    const parsed = new Readability(clone).parse();
    if (!parsed?.content || (parsed.textContent ?? '').trim().length < MIN_TEXT_LENGTH) {
      return { ok: false, error: NO_ARTICLE };
    }
    const htmlLang = doc.documentElement?.getAttribute('lang') ?? null;
    return {
      ok: true,
      article: {
        id: '',
        url,
        title: cleanOrNull(parsed.title) ?? cleanOrNull(doc.title) ?? '',
        byline: cleanOrNull(parsed.byline),
        siteName: cleanOrNull(parsed.siteName) ?? hostnameOf(url),
        lang: cleanOrNull(parsed.lang) ?? cleanOrNull(htmlLang),
        contentHtml: parsed.content,
        savedAt: Date.now(),
      },
    };
  } catch {
    return { ok: false, error: NO_ARTICLE };
  }
}
