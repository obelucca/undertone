// Ícones SVG de traço, constantes do código (os `path` vêm do canvas). Só estas strings podem ir por
// innerHTML (ver `icon()` em dom.ts); nada do artigo passa por aqui. O tamanho vem do CSS.
// Sons: chuva, lareira, ondas e vento vêm da prancha "Gaveta centralizada" (F5); riacho (duas margens
// sinuosas) e floresta (dois pinheiros) entraram na F6 e foram desenhados aqui, no mesmo traço.
// "voltou" vem da prancha de estados da ilha C; "pulou" é o espelho dele.
// "alto-falante" e "voz" (microfone) marcam os dois volumes da aba Som (F9), no mesmo traço.
// "linhas" (aba Aparência) vem da prancha "Coluna e gaveta", que usa o "som" (fone) na aba Som; "fechar" é o
// × do topo da gaveta, no mesmo traço.

const stroke = (d: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="${d}"></path></svg>`;

/** Traço com junção redonda (os ícones de som e do salto, como no canvas). */
const strokeRound = (d: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${d}"></path></svg>`;

export const ICONS = {
  logo: stroke('M3 12h2M7 8v8M11 5v14M15 9v6M19 11v2'),
  som: stroke('M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H4zM17 14h3v6h-3z'),
  voltarFrase: stroke('M6 5v14M18 6l-8 6 8 6z'),
  voltarPalavra: stroke('M15 6l-6 6 6 6'),
  avancarPalavra: stroke('M9 6l6 6-6 6'),
  proximaFrase: stroke('M18 5v14M6 6l8 6-8 6z'),
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 5l11 7-11 7z"></path></svg>',
  pausa:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect></svg>',
  chuva: stroke('M7 15l-1 3M12 15l-1 3M17 15l-1 3M6 12a4 4 0 0 1 .5-8A5 5 0 0 1 16 5a4 4 0 0 1 1 7.9'),
  lareira: strokeRound('M12 3c1 3 5 5 5 10a5 5 0 0 1-10 0c0-3 2-4 2-7 2 1 3 3 3 5'),
  ondas: stroke('M2 9c2-2 4-2 6 0s4 2 6 0 4-2 6 0M2 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0'),
  vento: stroke('M3 8h11a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h7'),
  riacho: strokeRound('M7 3c-2 4 6 6 4 10s-6 5-4 8M15 3c-2 4 6 6 4 10s-6 5-4 8'),
  floresta: strokeRound('M8 3L4 10h2.5L3 16h10L9.5 10H12zM8 16v5M17 8l-3 5h2l-2.5 4h7L18 13h2zM17 17v4'),
  voltou: strokeRound('M9 14l-4-4 4-4M5 10h9a5 5 0 0 1 0 10h-2'),
  pulou: strokeRound('M15 14l4-4-4-4M19 10h-9a5 5 0 0 0 0 10h2'),
  altoFalante: strokeRound('M11 5L6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13'),
  linhas: stroke('M4 7h16M4 12h10M4 17h7'),
  fechar: stroke('M6 6l12 12M18 6L6 18'),
  voz: strokeRound('M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3'),
  // Música (M1): a nota do popup, no mesmo traço.
  nota: strokeRound('M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'),
} as const;

export type IconName = keyof typeof ICONS;
