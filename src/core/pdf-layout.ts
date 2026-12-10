// Contas da página do leitor de PDF (puras, testadas no Node): zoom, quais páginas desenhar e as cores por tema.
import type { ThemeId } from './types.ts';

/** px CSS por ponto do PDF no zoom de 100% (96 / 72, o 100% do leitor do Chrome). */
export const CSS_PER_PT = 96 / 72;
export const ZOOM_LEVELS: readonly number[] = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
/** Vão entre as páginas (px) e a folga em cima da primeira. */
export const PAGE_GAP_PX = 16;
/** Teto de pixels de um canvas de página (~ 8 MP, 32 MB de RGBA): acima, a página sai com menos nitidez. */
export const MAX_CANVAS_PIXELS = 8_000_000;
/** Páginas desenhadas: as que estão até NEAR telas da área visível. Liberadas: as que passam de FAR telas. */
export const NEAR_SCREENS = 1;
export const FAR_SCREENS = 3;

/** O próximo nível de zoom para cima (+1) ou para baixo (−1), a partir de qualquer valor. */
export function stepZoom(zoom: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_LEVELS.find((z) => z > zoom + 1e-6) ?? ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
  for (let i = ZOOM_LEVELS.length - 1; i >= 0; i--) if (ZOOM_LEVELS[i] < zoom - 1e-6) return ZOOM_LEVELS[i];
  return ZOOM_LEVELS[0];
}

/** Zoom inicial: 100%, ou o maior nível em que a página mais larga cabe em `availablePx`. */
export function initialZoom(availablePx: number, widestPagePt: number): number {
  if (!(availablePx > 0) || !(widestPagePt > 0)) return 1;
  const fit = availablePx / (widestPagePt * CSS_PER_PT);
  if (fit >= 1) return 1;
  for (let i = ZOOM_LEVELS.length - 1; i >= 0; i--) if (ZOOM_LEVELS[i] <= fit) return ZOOM_LEVELS[i];
  return ZOOM_LEVELS[0];
}

/** "100%", "67%". */
export function zoomLabel(zoom: number): string {
  return `${Math.round(zoom * 100)}%`;
}

/** Escala do canvas sobre o tamanho CSS: o devicePixelRatio (até 2), menor se a página passar do teto de pixels. */
export function outputScale(widthPx: number, heightPx: number, dpr: number): number {
  const want = Math.min(2, Math.max(1, Number.isFinite(dpr) ? dpr : 1));
  const area = widthPx * heightPx;
  if (!(area > 0)) return want;
  return Math.min(want, Math.sqrt(MAX_CANVAS_PIXELS / area));
}

export interface PageBox {
  /** Topo da página, em px a partir do topo do conteúdo que rola. */
  top: number;
  height: number;
}

/** Páginas que cruzam a faixa [from, to] (px no conteúdo), da mais perto do `center` para a mais longe. */
export function pagesBetween(boxes: readonly PageBox[], from: number, to: number, center: number): number[] {
  const out: number[] = [];
  boxes.forEach((b, i) => {
    if (b.top + b.height >= from && b.top <= to) out.push(i);
  });
  const dist = (i: number): number => {
    const b = boxes[i];
    return center < b.top ? b.top - center : center > b.top + b.height ? center - b.top - b.height : 0;
  };
  return out.sort((a, b) => dist(a) - dist(b) || a - b);
}

/** A página no ponto `y` (px no conteúdo): a que o contém, ou a mais perto. -1 sem páginas. */
export function pageAt(boxes: readonly PageBox[], y: number): number {
  let best = -1;
  let bestDist = Infinity;
  boxes.forEach((b, i) => {
    const d = y < b.top ? b.top - y : y > b.top + b.height ? y - b.top - b.height : 0;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return best;
}

/** O número digitado no campo da página: inteiro entre 1 e `count`, ou null. */
export function parsePageInput(text: string, count: number): number | null {
  const t = text.trim();
  if (!/^\d{1,6}$/.test(t)) return null;
  return Math.min(count, Math.max(1, Number(t)));
}

/** Fundo da área (cor do tema) e cor do papel. No Noite o papel não fica branco, para não ofuscar. */
export const PDF_THEME: Record<ThemeId, { bg: string; paper: string; shadow: string }> = {
  papel: { bg: '#E9E6DE', paper: '#FFFFFF', shadow: '0 1px 2px rgba(0,0,0,.10),0 4px 14px rgba(0,0,0,.08)' },
  sepia: { bg: '#E2D7BE', paper: '#FFFFFF', shadow: '0 1px 2px rgba(60,40,10,.12),0 4px 14px rgba(60,40,10,.10)' },
  cinza: { bg: '#D9D9D6', paper: '#FFFFFF', shadow: '0 1px 2px rgba(0,0,0,.12),0 4px 14px rgba(0,0,0,.10)' },
  noite: { bg: '#16171A', paper: '#ECECEA', shadow: '0 1px 2px rgba(0,0,0,.5),0 6px 20px rgba(0,0,0,.45)' },
};
