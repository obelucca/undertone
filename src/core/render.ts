// STUB do P0 — o pacote P1 (texto) substitui por completo. Assinaturas finais.
import type { ReadingModel, RenderedArticle } from './types.ts';

export interface RenderMeta {
  byline: string | null;
  siteName: string | null;
  minutes: number;
}

export function renderArticle(doc: Document, model: ReadingModel, container: HTMLElement, meta: RenderMeta): RenderedArticle {
  const blockEls: HTMLElement[] = [];
  const sentenceEls: HTMLElement[] = [];
  const wordEls: HTMLElement[] = [];
  model.blocks.forEach((block, b) => {
    const el = doc.createElement(block.kind === 'title' ? 'h1' : 'p');
    el.className = block.kind === 'title' ? 'ut-b ut-title-block' : 'ut-b';
    const s = doc.createElement('span');
    s.className = 'ut-s';
    s.dataset.s = String(block.firstSentence);
    sentenceEls.push(s);
    for (let i = 0; i < block.wordCount; i++) {
      const w = model.words[block.firstWord + i];
      if (i > 0) s.appendChild(doc.createTextNode(' '));
      const span = doc.createElement('span');
      span.className = 'ut-w';
      span.dataset.w = String(block.firstWord + i);
      span.textContent = block.text.slice(w.start, w.end);
      s.appendChild(span);
      wordEls.push(span);
    }
    el.appendChild(s);
    container.appendChild(el);
    blockEls.push(el);
    if (b === 0) {
      const p = doc.createElement('p');
      p.className = 'ut-meta';
      p.textContent = [meta.byline, meta.siteName, `${meta.minutes} min`].filter(Boolean).join(' · ');
      container.appendChild(p);
    }
  });
  return { blockEls, sentenceEls, wordEls };
}
