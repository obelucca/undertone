// Render do modelo de leitura em elementos. O texto do artigo entra só por textContent e
// createTextNode; a única coisa do artigo que vira atributo é o src http(s) da imagem e o alt.
import type { Block, ReadingModel, RenderedArticle } from './types.ts';

export interface RenderMeta {
  byline: string | null;
  siteName: string | null;
  minutes: number;
}

function tagFor(block: Block): string {
  switch (block.kind) {
    case 'title':
      return 'h1';
    case 'heading':
      return `h${Math.min(4, Math.max(2, block.level || 2))}`;
    case 'quote':
      return 'blockquote';
    case 'code':
      return 'pre';
    case 'image':
      return 'figure';
    default:
      return 'p';
  }
}

function classFor(block: Block): string {
  if (block.kind === 'title') return 'ut-b ut-title-block';
  if (block.kind === 'item') return 'ut-b ut-item';
  if (block.kind === 'caption') return 'ut-b ut-caption';
  return 'ut-b';
}

/** Confere de novo (L3): só http(s) absoluto vai para o src. */
function safeImageSrc(src: string | null): string | null {
  if (!src) return null;
  try {
    const u = new URL(src);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

function metaText(meta: RenderMeta): string {
  const parts = [meta.byline, meta.siteName]
    .map((p) => (p ?? '').trim())
    .filter((p) => p.length > 0);
  parts.push(`${meta.minutes} min`);
  return parts.join(' · ');
}

export function renderArticle(doc: Document, model: ReadingModel, container: HTMLElement, meta: RenderMeta): RenderedArticle {
  const blockEls: HTMLElement[] = [];
  const sentenceEls: HTMLElement[] = [];
  const wordEls: HTMLElement[] = [];

  const metaEl = doc.createElement('p');
  metaEl.className = 'ut-meta';
  metaEl.textContent = metaText(meta);
  // Logo depois do título; sem título, abre o artigo.
  if (model.blocks[0]?.kind !== 'title') container.appendChild(metaEl);

  model.blocks.forEach((block, b) => {
    const el = doc.createElement(tagFor(block)) as HTMLElement;
    el.className = classFor(block);

    if (block.kind === 'image') {
      const src = safeImageSrc(block.src);
      if (src) {
        const img = doc.createElement('img');
        img.setAttribute('loading', 'lazy');
        img.setAttribute('referrerpolicy', 'no-referrer');
        img.setAttribute('alt', block.alt);
        img.setAttribute('src', src);
        el.appendChild(img);
      }
    } else if (!block.spoken || block.sentenceCount === 0) {
      el.textContent = block.text;
    } else {
      const text = block.text;
      let cursor = 0;
      for (let si = block.firstSentence; si < block.firstSentence + block.sentenceCount; si++) {
        const sent = model.sentences[si];
        if (sent.start > cursor) el.appendChild(doc.createTextNode(text.slice(cursor, sent.start)));
        const sEl = doc.createElement('span') as HTMLElement;
        sEl.className = 'ut-s';
        sEl.setAttribute('data-s', String(si));
        let pos = sent.start;
        for (let wi = sent.firstWord; wi <= sent.lastWord; wi++) {
          const w = model.words[wi];
          if (w.start > pos) sEl.appendChild(doc.createTextNode(text.slice(pos, w.start)));
          const wEl = doc.createElement('span') as HTMLElement;
          wEl.className = 'ut-w';
          wEl.setAttribute('data-w', String(wi));
          wEl.textContent = text.slice(w.start, w.end);
          sEl.appendChild(wEl);
          wordEls.push(wEl);
          pos = w.end;
        }
        if (sent.end > pos) sEl.appendChild(doc.createTextNode(text.slice(pos, sent.end)));
        el.appendChild(sEl);
        sentenceEls.push(sEl);
        cursor = sent.end;
      }
      if (cursor < text.length) el.appendChild(doc.createTextNode(text.slice(cursor)));
    }

    container.appendChild(el);
    blockEls.push(el);
    if (b === 0 && block.kind === 'title') container.appendChild(metaEl);
  });

  return { blockEls, sentenceEls, wordEls };
}
