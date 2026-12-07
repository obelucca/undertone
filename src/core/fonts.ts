// Fontes de leitura embutidas na extensão (OFL, via @fontsource, subconjunto latin).
// Os nomes levam o prefixo "Undertone" para não colidir com fontes da página onde o leitor abre.

export interface FontFile {
  /** Caminho dentro de node_modules, usado pelo build para copiar. */
  source: string;
  /** Nome do arquivo em dist/fonts. */
  file: string;
  family: string;
  weight: number;
  style: 'normal' | 'italic';
}

export const FONT_FILES: FontFile[] = [
  { source: '@fontsource/literata/files/literata-latin-400-normal.woff2', file: 'literata-400.woff2', family: 'Undertone Literata', weight: 400, style: 'normal' },
  { source: '@fontsource/literata/files/literata-latin-400-italic.woff2', file: 'literata-400-italic.woff2', family: 'Undertone Literata', weight: 400, style: 'italic' },
  { source: '@fontsource/literata/files/literata-latin-600-normal.woff2', file: 'literata-600.woff2', family: 'Undertone Literata', weight: 600, style: 'normal' },
  { source: '@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2', file: 'atkinson-400.woff2', family: 'Undertone Atkinson', weight: 400, style: 'normal' },
  { source: '@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2', file: 'atkinson-700.woff2', family: 'Undertone Atkinson', weight: 700, style: 'normal' },
];

/**
 * CSS com os @font-face. `base` é o prefixo das URLs: "fonts/" na página do leitor,
 * chrome.runtime.getURL('fonts/') no modo sobre a página (o @font-face precisa morar no
 * documento, porque o Chrome ignora @font-face declarado dentro de shadow root).
 */
export function fontFaceCss(base: string): string {
  return FONT_FILES.map(
    (f) =>
      `@font-face{font-family:'${f.family}';font-style:${f.style};font-weight:${f.weight};font-display:swap;src:url('${base}${f.file}') format('woff2');}`,
  ).join('\n');
}
