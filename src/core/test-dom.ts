// Ajuda de teste: DOM do linkedom no Node. Não é importado por código de produção.
import { parseHTML } from 'linkedom';
import type { Article } from './types.ts';

/** Põe o DOMParser do linkedom no globalThis (o buildModel usa o global). */
export function installDomParser(): void {
  const g = globalThis as unknown as { DOMParser?: unknown };
  if (!g.DOMParser) g.DOMParser = parseHTML('').DOMParser;
}

/** Documento completo a partir de uma página HTML. */
export function pageDocument(html: string): Document {
  return parseHTML(html).document as unknown as Document;
}

/** Artigo de teste com o HTML dado. */
export function makeArticle(contentHtml: string, over: Partial<Article> = {}): Article {
  return {
    id: '',
    url: 'https://example.com/news/story.html',
    title: 'A Test Article',
    byline: null,
    siteName: null,
    lang: 'en',
    contentHtml,
    savedAt: 0,
    ...over,
  };
}

// Fixtures de conteúdo usadas pelos testes do modelo e do render.
export const LONG =
  'When the committee finally met, after months of delay and a dozen postponed sessions, the members ' +
  'found that the report they had commissioned was longer than anyone had expected; it ran to four hundred ' +
  'pages, and nobody had read it all';

export const NO_PUNCT_LONG = Array.from({ length: 50 }, (_, i) => `word${i}`).join(' ');

export const FIXTURES: Record<string, string> = {
  simples: '<p>"Hello," she said. It was late.</p><p>Second paragraph here.</p>',
  estrutura: `<div><h2>Intro</h2><p>First <em>emphasis</em> and <a href="/x">link</a>.</p>
    <ul><li>One item.</li><li><p>Para in item.</p></li></ul>
    <blockquote><p>Quoted words.</p>Loose quote text.</blockquote>
    <figure><img src="/img/a.png" alt="An  image"><figcaption>The caption.</figcaption></figure>
    <pre>  code  line\n  second</pre>
    <table><tr><th>Name</th><th>Age</th></tr><tr><td>Ann</td><td>30</td></tr></table>
    Loose text between blocks. <h3>Sub</h3><h5>Deep</h5><dl><dt>Term</dt><dd>Definition.</dd></dl></div>`,
  longas: `<p>${LONG}. Short one.</p><p>${NO_PUNCT_LONG}.</p>`,
  sujeira: '<p>A\u00A0non\u00ADbreak\u200Bing   space.</p><p>   </p><p>***</p><p>— well-known word—word “quoted” (paren).</p>',
  vazio: '',
};
