// Temas e fontes de leitura. Os valores são os da tabela "Temas" da spec (fonte de verdade).
// As variáveis vão para a `.ut-root` por style.setProperty: o tema troca só nela.
import type { FontId, PanelStyle, ThemeId } from './types.ts';

export type ThemeVar =
  | '--bg'
  | '--text'
  | '--muted'
  | '--upcoming'
  | '--line'
  | '--chip'
  | '--sentence'
  | '--word'
  | '--word-text'
  | '--word-line'
  | '--accent';

// O cartão de ajustes (prancha P1) é preto em qualquer tema, com os tokens das ilhas: a --surface, que era o
// fundo da gaveta da M2, saiu com ela (já tinha saído na F6 e voltado na M2).
export interface Theme {
  name: string;
  /** Esquema de cor do que é nativo fora das ilhas (a barra de rolagem do texto) neste tema. */
  scheme: 'light' | 'dark';
  vars: Record<ThemeVar, string>;
}

export const THEME_VARS: readonly ThemeVar[] = [
  '--bg', '--text', '--muted', '--upcoming', '--line', '--chip',
  '--sentence', '--word', '--word-text', '--word-line', '--accent',
];

export const THEME_IDS: readonly ThemeId[] = ['papel', 'sepia', 'cinza', 'noite'];

export const THEMES: Record<ThemeId, Theme> = {
  papel: {
    name: 'Papel',
    scheme: 'light',
    vars: {
      '--bg': '#FAF8F3', '--text': '#2B2B2B', '--muted': '#66625B',
      '--upcoming': '#8A857C', '--line': '#E6E1D6', '--chip': '#F1EEE6', '--sentence': '#F5ECCF',
      '--word': '#F2C14E', '--word-text': '#2B2B2B', '--word-line': 'transparent',
      '--accent': '#2F4B7C',
    },
  },
  sepia: {
    name: 'Sépia',
    scheme: 'light',
    vars: {
      '--bg': '#F4ECD8', '--text': '#3B3024', '--muted': '#6A5C48',
      '--upcoming': '#8F7E64', '--line': '#E2D5B8', '--chip': '#EFE5CD', '--sentence': '#EADBB3',
      '--word': '#E3AE45', '--word-text': '#2A2118', '--word-line': 'transparent',
      '--accent': '#7A4E2D',
    },
  },
  cinza: {
    name: 'Cinza',
    scheme: 'light',
    vars: {
      '--bg': '#E8E8E6', '--text': '#222222', '--muted': '#56564F',
      '--upcoming': '#737370', '--line': '#D2D2CE', '--chip': '#E0E0DD', '--sentence': '#D6DEE8',
      '--word': '#9EC1E8', '--word-text': '#14202E', '--word-line': 'transparent',
      '--accent': '#2F4B7C',
    },
  },
  noite: {
    name: 'Noite',
    scheme: 'dark',
    vars: {
      '--bg': '#16171A', '--text': '#E4E4E7', '--muted': '#A0A0A8',
      '--upcoming': '#7D7D86', '--line': '#34353B', '--chip': '#2A2B30', '--sentence': '#2C3242',
      '--word': '#2E3B5E', '--word-text': '#FFFFFF', '--word-line': '#8FA8E0',
      '--accent': '#8FA8E0',
    },
  },
};

export const FONT_IDS: readonly FontId[] = ['literata', 'atkinson', 'georgia'];

/** Pilhas iguais às da spec; as famílias "Undertone …" vêm de core/fonts.ts. */
export const FONTS: Record<FontId, { name: string; stack: string }> = {
  literata: { name: 'Literata', stack: "'Undertone Literata', Georgia, serif" },
  atkinson: { name: 'Atkinson', stack: "'Undertone Atkinson', system-ui, sans-serif" },
  georgia: { name: 'Georgia', stack: "Georgia, 'Times New Roman', serif" },
};

/**
 * Painel das ilhas e do cartão de ajustes (vidro, 10/12/2026), na ordem do seletor. Os tokens de cada um estão em
 * styles.ts (ISLAND_VARS e GLASS_VARS); o vidro não depende do tema, só fica mais leve no noite.
 */
export const PANEL_STYLES: readonly PanelStyle[] = ['solid', 'glass'];
export const PANEL_NAMES: Record<PanelStyle, string> = { solid: 'Sólido', glass: 'Vidro' };

/** Fonte da interface (spec: sem baixar Inter). */
export const UI_FONT = "Inter, system-ui, 'Segoe UI', sans-serif";
