// Ícones SVG de traço, constantes do código (os `path` vêm do canvas). Só estas strings podem ir por
// innerHTML (ver `icon()` em dom.ts); nada do artigo passa por aqui. O tamanho vem do CSS.
// "fechar" e "abrir fora" não existem no canvas: desenhados no mesmo traço (2 px, ponta redonda).

const stroke = (d: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="${d}"></path></svg>`;

export const ICONS = {
  logo: stroke('M3 12h2M7 8v8M11 5v14M15 9v6M19 11v2'),
  aparencia: stroke('M4 7h16M4 12h10M4 17h7'),
  som: stroke('M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H4zM17 14h3v6h-3z'),
  voltarFrase: stroke('M6 5v14M18 6l-8 6 8 6z'),
  voltarPalavra: stroke('M15 6l-6 6 6 6'),
  avancarPalavra: stroke('M9 6l6 6-6 6'),
  proximaFrase: stroke('M18 5v14M6 6l8 6-8 6z'),
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 5l11 7-11 7z"></path></svg>',
  pausa:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect></svg>',
  fechar: stroke('M6 6l12 12M18 6L6 18'),
  abrirFora: stroke('M14 4h6v6M20 4l-9 9M19 14v5H5V5h5'),
} as const;

export type IconName = keyof typeof ICONS;
