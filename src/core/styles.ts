// CSS do leitor. Vai por adoptedStyleSheets no document da reader.html, com <style> de reserva.
// - as variáveis de tema moram na .ut-root (o tema troca só nela);
// - tudo em px, em, % ou vh;
// - a .ut-root fixa as propriedades herdadas: o leitor não depende do que está acima dele;
// - no texto, só a opacidade tem transição: tamanho animado faria a conta de centralizar errar.
import { UI_FONT } from './themes.ts';

/**
 * Tokens das ilhas do controlador (opção C), também os do cartão de ajustes (prancha P1) e dos controles dele
 * no cabeçalho. Pretos como a ilha do iPhone em QUALQUER tema: não vêm do tema. Moram na .ut-root (são
 * constantes; o tema mexe em outras variáveis). Exportados para o teste de contraste.
 * É o painel sólido, o padrão. O vidro (GLASS_VARS) troca parte deles pela classe ut-glass na .ut-root.
 */
export const ISLAND_VARS = {
  /** Fundo das superfícies: ilhas, painéis das ilhas, confirmação do salto e cartão de ajustes. */
  '--isl-bg': '#0A0A0C',
  /** backdrop-filter das mesmas superfícies: nada no sólido. */
  '--isl-filter': 'none',
  /**
   * O preto como COR de frente (texto do "Aa" aceso e da aba selecionada, bolinha do interruptor, marcas de
   * parágrafo na barra): sólido nos dois painéis, para não virar transparente no vidro.
   */
  '--isl-ink': '#0A0A0C',
  /** Fundo claro do "Aa" aceso e da aba selecionada do segmentado: #E4E4E7 nos dois painéis. */
  '--isl-pale': '#E4E4E7',
  /** Fundo das opções do select da voz (a lista nativa não sabe ser transparente). */
  '--isl-menu': '#1E1F24',
  /**
   * --ut-under (o anel da bolinha dos ranges) no cartão e nos cartões de dentro. Sempre sólidos: um anel
   * translúcido some no vidro. No sólido, o próprio preto do cartão e o #1E1F24.
   */
  '--isl-under': '#0A0A0C',
  '--isl-under-raised': '#1E1F24',
  '--isl-text': '#E4E4E7',
  '--isl-muted': '#A0A0A8',
  '--isl-line': '#2A2B30',
  /** Botão de dentro da ilha (o do som) e hover. */
  '--isl-raised': '#1E1F24',
  '--isl-accent': '#8FA8E0',
  /** O acento como TEXTO pequeno (a palavra da confirmação do salto): o próprio acento no sólido. */
  '--isl-accent-text': '#8FA8E0',
  /**
   * O acento como indicador não-texto do cartão de ajustes (bolinha e preenchimento dos ranges, interruptor do
   * Modo foco ligado): o próprio acento no sólido.
   */
  '--isl-accent-ui': '#8FA8E0',
  '--isl-on-accent': '#14181F',
  /** Escolhido no cartão de ajustes (fonte, som que toca): fundo e texto, com o anel 1 px --isl-accent. */
  '--isl-on': '#2E3B5E',
  '--isl-on-text': '#FFFFFF',
  '--isl-shadow': '0 10px 30px rgba(0,0,0,.55),0 0 0 1px #2A2B30',
  /** Sombra do cartão de ajustes (a da prancha P1, maior que a das ilhas). */
  '--isl-card-shadow': '0 14px 40px rgba(0,0,0,.55),0 0 0 1px #2A2B30',
} as const;

/**
 * Painel de vidro (aprovado na prancha do Claude Design, 10/12/2026): escuro em todos os temas, com o que está
 * atrás borrado. O brightness do filtro escurece o fundo para o texto branco seguir legível com pouca
 * opacidade. Os mesmos valores em todos os temas, o noite incluído: o que passa por baixo não é o fundo do tema,
 * e sim o artigo (uma imagem clara, ou o texto claro do noite). Pior caso: uma imagem BRANCA atrás (testado em
 * themes.test.ts, junto com o --bg de cada tema). A prancha tem brightness(.6) (tinta .28 e .95 no noite); aqui
 * é .42, e o secundário um pouco mais claro (#DCDCE2 em vez de #D6D6DC), para todo texto dar 4,5:1 nos cartões
 * de dentro (--isl-raised) sobre o branco (com .6, o secundário ali dava ~3:1).
 * O acento, o texto sobre ele, o "Aa" aceso e a aba selecionada (--isl-pale, --isl-ink) não mudam.
 */
export const GLASS_VARS = {
  '--isl-bg': 'rgba(18,18,22,.38)',
  '--isl-filter': 'blur(28px) saturate(170%) brightness(.42)',
  '--isl-raised': 'rgba(255,255,255,.12)',
  '--isl-line': 'rgba(255,255,255,.22)',
  '--isl-text': '#FFFFFF',
  '--isl-muted': '#DCDCE2',
  '--isl-on': 'rgba(46,59,94,.72)',
  /**
   * O acento como texto: sobre o vidro com o branco atrás, o #8FA8E0 dá 3,8:1 (pior caso, testado), abaixo dos 4,5
   * do texto pequeno. Fica um tom mais claro do mesmo azul; o acento de ícone, anel e preenchimento (≥ 3:1) não muda.
   */
  '--isl-accent-text': '#B4C6EE',
  /**
   * Os indicadores do cartão no mesmo tom claro: o #8FA8E0 nos cartões de dentro, com uma imagem branca atrás,
   * dá 2,7:1, abaixo dos 3:1 de não-texto (testado). Sobre ele, a bolinha do interruptor (#0A0A0C) segue escura.
   */
  '--isl-accent-ui': '#B4C6EE',
  '--isl-shadow': '0 12px 32px rgba(0,0,0,.22),0 0 0 1px rgba(255,255,255,.20),inset 0 1px 0 rgba(255,255,255,.16)',
  '--isl-card-shadow': '0 12px 32px rgba(0,0,0,.22),0 0 0 1px rgba(255,255,255,.20),inset 0 1px 0 rgba(255,255,255,.16)',
  /** Cinzas escuros perto do tom médio do vidro (o cartão sobre o branco fica em ~#494A4B; o de dentro, ~#5F5F60). */
  '--isl-under': '#46464A',
  '--isl-under-raised': '#5C5C60',
} as const;

/**
 * Folga, em px, que as ilhas pedem na borda de baixo da área de rolagem (24 de margem + 64 da ilha do
 * meio + respiro). Vai no scroll-padding-bottom e é a reserva da rolagem automática quando não dá para medir.
 */
export const ISLAND_CLEARANCE_PX = 112;

/**
 * Ilha da música (M3). A partir desta largura ela fica à direita da ilha da direita, na mesma linha (e fora da
 * coluna do texto de 720 px): a coluna 1fr ao lado do transporte tem (largura − 292) / 2, e ela pede a ilha da
 * direita (226 com o rótulo do som) + 10 + a da música (padding 16 + 8, nota 14 + 6, 3 botões de 36 + 2 × 2, folga
 * 4 = 164, mais uns 130 de texto): 530, ou seja, 1352 px; com o texto a encolher com reticências, 1320 basta.
 * Abaixo disso, uma linha abaixo das três ilhas, centralizada, de 44 px (+ 8 de vão): as ilhas sobem 52 px.
 */
export const MUSIC_ISLAND_SIDE_MIN_PX = 1320;
/** Quanto a linha da ilha da música soma embaixo, quando ela fica abaixo das outras (44 + 8 de vão). */
export const MUSIC_ROW_PX = 52;

const cssVars = (vars: Record<string, string>): string => Object.entries(vars).map(([k, v]) => `${k}:${v};`).join('');
const ISLAND_CSS_VARS = cssVars(ISLAND_VARS);

export const READER_CSS = `
.ut-root{
  ${ISLAND_CSS_VARS}
  --font:'Undertone Literata',Georgia,serif;--size:22px;--lh:1.7;--width:720px;
  position:relative;display:flex;flex-direction:column;width:100%;height:100%;overflow:hidden;
  box-sizing:border-box;margin:0;padding:0;background:var(--bg);color:var(--text);
  font-family:${UI_FONT};font-size:14px;font-weight:400;font-style:normal;font-variant:normal;
  font-stretch:normal;line-height:1.4;letter-spacing:normal;word-spacing:normal;text-align:left;
  text-transform:none;text-indent:0;text-shadow:none;text-decoration:none;white-space:normal;
  direction:ltr;visibility:visible;cursor:auto;quotes:auto;
  -webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;
}
.ut-root:focus{outline:none}
/* Painel de vidro: a classe ut-glass troca os tokens. Com prefers-reduced-transparency ou em cores forçadas
   (alto contraste do sistema), volta ao sólido. O popup não tem .ut-root: segue sólido. */
.ut-root.ut-glass{${cssVars(GLASS_VARS)}}
@media (prefers-reduced-transparency:reduce),(forced-colors:active){
  .ut-root.ut-glass{${ISLAND_CSS_VARS}}
}
.ut-root *,.ut-root *::before,.ut-root *::after{box-sizing:border-box}
.ut-root [hidden]{display:none !important}
:where(.ut-root) button,:where(.ut-root) select,:where(.ut-root) input{font:inherit;color:inherit;margin:0;letter-spacing:inherit}
:where(.ut-root) button{cursor:pointer;background:transparent;border:0;padding:0;text-align:inherit}
.ut-root :focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.ut-ico{display:inline-grid;place-items:center;flex:none;width:20px;height:20px}
.ut-ico svg{width:100%;height:100%;display:block}
.ut-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}

/* ---------------------------------------------------------------- cabeçalho: só marca e título */
.ut-header{height:56px;flex:none;display:flex;align-items:center;gap:16px;padding:0 20px}
.ut-brand{display:flex;align-items:center;gap:8px;font-weight:600;font-size:15px;flex:none}
.ut-brand .ut-ico{width:22px;height:22px;color:var(--accent)}
.ut-doc-title{flex:1;min-width:0;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

/* ---------------------------------------------------------------- corpo: texto e cartão de ajustes */
/* A área do texto (que rola sozinha) e, flutuando à direita, o cartão de ajustes (position absolute). */
.ut-body{flex:1;min-height:0;display:flex;position:relative}
.ut-scroll{flex:1;min-width:0;height:100%;overflow:auto;padding:0 32px;overscroll-behavior:contain;scroll-padding-bottom:${ISLAND_CLEARANCE_PX}px}
.ut-text{max-width:var(--width);margin:0 auto;padding:28vh 0 max(50vh,120px);font-family:var(--font);font-size:var(--size);line-height:var(--lh);color:var(--text)}
.ut-text .ut-b{--k:1;font-size:calc(var(--size) * var(--k));margin:0 0 .9em;padding:0;font-weight:400;transition:opacity .25s ease}
.ut-text .ut-title-block{--k:1.45;line-height:1.25;font-weight:600;margin:0 0 .3em}
.ut-text h2.ut-b{--k:1.2;font-weight:600;line-height:1.35;margin:1.4em 0 .5em}
.ut-text h3.ut-b{--k:1.08;font-weight:600;line-height:1.4;margin:1.3em 0 .5em}
.ut-text h4.ut-b{--k:1;font-weight:600;margin:1.2em 0 .5em}
.ut-text .ut-caption{--k:.7;color:var(--muted);line-height:1.5}
.ut-text pre.ut-b{--k:.7;font-family:ui-monospace,'Cascadia Mono',Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.5;padding:.8em 1em;border-radius:8px;background:var(--chip)}
.ut-text blockquote.ut-b{border-left:3px solid var(--line);padding-left:1em;margin-left:0;margin-right:0;font-style:italic}
.ut-text .ut-item{position:relative;padding-left:1.2em;margin-bottom:.5em}
.ut-text .ut-item::before{content:'\\2022';position:absolute;left:.3em;color:var(--muted)}
.ut-text figure.ut-b{margin:0 0 1em}
.ut-text figure.ut-b img{display:block;max-width:100%;height:auto;border-radius:6px}
.ut-text .ut-meta{font-family:${UI_FONT};font-size:14px;line-height:1.4;color:var(--muted);margin:0 0 32px;transition:opacity .25s ease}
.ut-text .ut-w{border-radius:4px;cursor:default}
/* Palavra atual: o padding horizontal é compensado na margem para a linha não pular. */
.ut-root .ut-text .ut-w.on{background:var(--word);color:var(--word-text);box-shadow:inset 0 -3px 0 var(--word-line);padding:0 .12em;margin:0 -.12em;-webkit-box-decoration-break:clone;box-decoration-break:clone}
/* Sem modo foco: a frase atual em --sentence (opção A). */
.ut-root:not(.ut-focus) .ut-s.on{background:var(--sentence);border-radius:4px;-webkit-box-decoration-break:clone;box-decoration-break:clone}
/* Modo foco (opção B): bloco atual ×1,18 e nítido, os outros ×0,82 e apagados; karaokê no atual. */
.ut-root.ut-focus .ut-text .ut-b{font-size:calc(var(--size) * var(--k) * .82)}
.ut-root.ut-focus .ut-text .ut-b.on{font-size:calc(var(--size) * var(--k) * 1.18);color:var(--upcoming)}
/* Só os blocos se apagam: a meta (14 px, --muted) é texto pequeno e precisa dos 4,5:1 sem opacidade. */
.ut-root.ut-focus .ut-text .ut-b:not(.on){opacity:.38}
/* Karaokê: palavra lida e frase terminada (com a pontuação solta dela, fora de .ut-w) em --text. */
.ut-root.ut-focus .ut-text .ut-b.on .ut-w.read,.ut-root.ut-focus .ut-text .ut-b.on .ut-s.read{color:var(--text)}

/* ---------------------------------------------------------------- ilhas (opção C) */
/* Sempre pretas, em qualquer tema: tokens próprios, não os do tema. */
.ut-dock{
  position:absolute;left:0;right:0;bottom:24px;z-index:3;padding:0 16px;
  display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:10px;row-gap:8px;
  pointer-events:none;color:var(--isl-text);color-scheme:dark;
}
.ut-dock>*{pointer-events:auto}
.ut-dock :focus-visible{outline-color:var(--isl-accent)}
/* max-width: sem ele a ilha teria ao menos o min-content (o texto inteiro do som, que não quebra) e vazaria
   da tela; com ele, a ilha encolhe com a coluna e o texto do som ganha reticências. */
.ut-isl-wrap{position:relative;min-width:0;max-width:100%;display:flex;transition:transform .2s ease}
.ut-isl-wrap>*{transition:opacity .2s ease}
.ut-isl-wrap-left{justify-self:end;transform-origin:right center}
.ut-isl-wrap-right{justify-self:start;transform-origin:left center}
.ut-island{background:var(--isl-bg);color:var(--isl-text);box-shadow:var(--isl-shadow);display:flex;align-items:center}
/* As superfícies que mostram o --isl-bg levam o filtro do painel (none no sólido). Nenhuma fica dentro de outra:
   um backdrop-filter faz do elemento a "backdrop root" dos filhos, e um filho com vidro só enxergaria o pai.
   Os painéis (.ut-pop) e a confirmação do salto são IRMÃOS da ilha dentro da .ut-isl-wrap, e o cartão de
   ajustes mora fora da .ut-dock. Pelo mesmo motivo, a opacidade do compacto vai nos filhos da .ut-isl-wrap e não
   nela: uma opacidade < 1 no ancestral também corta o que o vidro enxerga, e o vidro sumia durante o esmaecer. */
.ut-island,.ut-pop,.ut-jump,.ut-drawer{backdrop-filter:var(--isl-filter)}
.ut-ring,.ut-ring-big{display:block;flex:none}
.ut-ring{width:36px;height:36px}
.ut-ring-track{stroke:var(--isl-line)}
.ut-ring-fill{stroke:var(--isl-accent)}

.ut-isl-progress{height:56px;border-radius:28px;gap:10px;padding:0 18px 0 10px;max-width:100%;text-align:left}
/* O hover vem em camada sobre o --isl-bg: no vidro, o --isl-raised sozinho perderia a tinta escura do fundo. */
.ut-isl-progress:hover,.ut-isl-progress[aria-expanded="true"]{background:linear-gradient(var(--isl-raised),var(--isl-raised)) var(--isl-bg)}
.ut-isl-lines{display:flex;flex-direction:column;line-height:1.2;min-width:0;white-space:nowrap}
.ut-isl-top{font-size:12px;font-weight:600}
.ut-isl-bottom{font-size:11px;color:var(--isl-muted)}
.ut-isl-bottom:empty{display:none}
.ut-jump{position:absolute;right:0;top:0;height:56px;min-width:100%;border-radius:28px;display:flex;align-items:center;gap:10px;padding:0 18px 0 14px;background:var(--isl-bg);color:var(--isl-text);box-shadow:var(--isl-shadow);font-size:13px;white-space:nowrap;pointer-events:none}
.ut-jump:empty{display:none}
.ut-jump .ut-ico{width:16px;height:16px;color:var(--isl-accent)}
.ut-jump-word{color:var(--isl-accent-text)}
.ut-isl-wrap-left.ut-jumping .ut-isl-progress>*{opacity:0}
/* A confirmação cobre a ilha: no vidro, as duas tintas se somariam (e a da ilha seria borrada duas vezes). */
.ut-root.ut-glass .ut-isl-wrap-left.ut-jumping .ut-isl-progress{background:transparent;box-shadow:none;backdrop-filter:none}

.ut-isl-transport{position:relative;height:64px;border-radius:32px;gap:6px;padding:0 9px}
.ut-tbtn{width:38px;height:38px;border-radius:19px;display:grid;place-items:center;color:var(--isl-text);flex:none;overflow:hidden;transition:width .2s ease,opacity .2s ease}
.ut-tbtn .ut-ico{width:16px;height:16px}
.ut-tbtn:hover{background:var(--isl-raised)}
.ut-play{position:relative;z-index:1;width:46px;height:46px;border-radius:23px;display:grid;place-items:center;flex:none;background:var(--isl-accent);color:var(--isl-on-accent)}
.ut-play .ut-ico{width:18px;height:18px}
.ut-ring-big{position:absolute;left:0;top:0;width:64px;height:64px;opacity:0;pointer-events:none;transition:opacity .2s ease}
/* Esperando o áudio (carga da voz neural ou geração atrasada): aria-busy no play e um anel do acento que
   pulsa em volta dele, por fora e sem ocupar lugar (cabe nos 64 px da ilha). Parado com reduced-motion. */
.ut-play[aria-busy="true"]::before{content:'';position:absolute;inset:-5px;border-radius:50%;border:2px solid var(--isl-accent);pointer-events:none;animation:ut-wait 1.2s ease-in-out infinite}
@keyframes ut-wait{0%,100%{opacity:.25;transform:scale(.94)}50%{opacity:.9;transform:scale(1.04)}}

.ut-isl-right{height:56px;border-radius:28px;gap:4px;padding:0 8px;min-width:0}
.ut-ratebtn{height:40px;padding:0 12px;border-radius:20px;font-size:12px;font-weight:600;white-space:nowrap;flex:none}
.ut-ratebtn:hover,.ut-ratebtn[aria-expanded="true"]{background:var(--isl-raised)}
.ut-soundbtn{height:40px;max-width:220px;min-width:0;padding:0 14px;border-radius:20px;background:var(--isl-raised);font-size:12px;display:flex;align-items:center;gap:6px}
.ut-soundbtn .ut-ico{width:14px;height:14px;color:var(--isl-muted)}
.ut-soundbtn.on .ut-ico{color:var(--isl-accent)}
/* Aceso com a aba Som aberta (ut-tab-open). aria-expanded é "cartão de ajustes aberto", nos dois botões. */
.ut-soundbtn.ut-tab-open{box-shadow:inset 0 0 0 1px var(--isl-accent)}
.ut-soundbtn-text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
/* "Aa": abre o cartão de ajustes na aba Aparência; aceso enquanto ela está aberta (ut-tab-open). */
.ut-lookbtn{width:40px;height:40px;border-radius:20px;flex:none;display:grid;place-items:center;text-align:center;font-family:'Undertone Literata',Georgia,serif;font-size:14px;font-weight:600;line-height:1}
.ut-lookbtn:hover{background:var(--isl-raised)}
.ut-lookbtn.ut-tab-open,.ut-lookbtn.ut-tab-open:hover{background:var(--isl-pale);color:var(--isl-ink)}

/* Painéis: abrem para cima, ancorados na ilha. */
.ut-pop:focus{outline:none}
.ut-pop{position:absolute;bottom:calc(100% + 10px);z-index:2;background:var(--isl-bg);color:var(--isl-text);box-shadow:var(--isl-shadow);border-radius:28px;padding:14px;max-width:calc(100vw - 32px)}
.ut-pop-progress{left:0;width:340px;display:flex;flex-direction:column;gap:12px;padding:16px 18px 18px}
.ut-status{font-size:12px;color:var(--isl-muted);text-align:center}
.ut-progress{position:relative;height:6px;border-radius:6px;background:var(--isl-line);cursor:pointer;touch-action:none}
.ut-progress::before{content:'';position:absolute;left:0;right:0;top:-10px;bottom:-10px}
.ut-progress-fill{position:absolute;left:0;top:0;height:6px;border-radius:6px;background:var(--isl-accent);width:0}
.ut-mark{position:absolute;top:0;width:2px;height:6px;background:var(--isl-ink);pointer-events:none}
.ut-pop-rate{left:0;display:flex;flex-direction:column;gap:2px;padding:6px;border-radius:24px}
.ut-rate{height:36px;min-width:72px;padding:0 12px;border-radius:18px;font-size:13px;font-weight:600;text-align:center}
.ut-rate:hover{background:var(--isl-raised)}
.ut-rate[aria-pressed="true"]{background:var(--isl-accent);color:var(--isl-on-accent)}

/* ---------------------------------------------------------------- ilha da música (M3) */
/* "♪ título · artista" e ⏮ ⏯ ⏭, só com música conectada. Estreita: uma linha abaixo das três ilhas,
   centralizada (a .ut-dock-right some do layout e a ilha vai para a linha 2 da grade). Larga (≥ 1320 px): à
   direita da ilha da direita, na mesma linha, fora da coluna do texto (a .ut-dock-right vira uma fila). */
.ut-dock-right{display:contents}
.ut-isl-wrap-music{grid-column:1 / -1;grid-row:2;justify-self:center;transform-origin:center top}
.ut-isl-music{height:44px;border-radius:22px;gap:2px;padding:0 6px 0 14px;min-width:0;max-width:100%}
.ut-isl-music-now{display:flex;align-items:center;gap:6px;min-width:0;margin-right:4px;font-size:12px}
.ut-isl-music-now .ut-ico{width:14px;height:14px;color:var(--isl-accent)}
.ut-isl-music-text{min-width:0;max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ut-mbtn{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;flex:none;color:var(--isl-text)}
.ut-mbtn .ut-ico{width:14px;height:14px}
.ut-mbtn:hover{background:var(--isl-raised)}
.ut-mbtn.ut-m-toggle{background:var(--isl-raised)}
.ut-mbtn.ut-m-toggle:hover{background:var(--isl-line)}
.ut-mbtn[aria-disabled="true"],.ut-drawer .ut-music-btn[aria-disabled="true"]{opacity:.4;cursor:default;background:transparent}
/* Com a ilha numa linha a mais, o texto ganha a folga dela embaixo e o cartão de ajustes acaba acima dela. */
.ut-root.ut-has-music .ut-scroll{scroll-padding-bottom:${ISLAND_CLEARANCE_PX + MUSIC_ROW_PX}px}
.ut-root.ut-has-music .ut-drawer{max-height:calc(100% - ${116 + MUSIC_ROW_PX}px)}
@media (min-width:${MUSIC_ISLAND_SIDE_MIN_PX}px){
  .ut-dock-right{display:flex;align-items:center;gap:10px;justify-self:start;min-width:0;max-width:100%}
  .ut-dock-right>.ut-isl-wrap-right{flex:none}
  .ut-isl-wrap-music{grid-column:auto;grid-row:auto;justify-self:auto;flex:0 1 auto;transform-origin:left center}
  .ut-isl-music{height:56px;border-radius:28px;padding:0 8px 0 16px}
  .ut-root.ut-has-music .ut-scroll{scroll-padding-bottom:${ISLAND_CLEARANCE_PX}px}
  .ut-root.ut-has-music .ut-drawer{max-height:calc(100% - 116px)}
}

/* ---------------------------------------------------------------- cartão de ajustes (prancha P1) */
/* "P1 · Cartão flutuante à direita": um cartão preto (o vocabulário das ilhas, em qualquer tema) solto das
   bordas, 16 px abaixo do cabeçalho e 16 px da direita, 360 px, raio 28, padding 16/20/20, tudo centralizado.
   SEMPRE por cima da página, em qualquer largura (pedido do Cleber, 09/12/2026): abrir e fechar não mexem na
   coluna do texto nem nas ilhas, que seguem centralizadas na janela inteira. Na largura, no máximo a janela
   menos 32 px. Na altura, termina no máximo 100 px acima da borda de baixo (24 + 64 da ilha do meio + 12 de
   respiro), nunca por cima das ilhas: passou disso, os painéis rolam por dentro (.ut-drawer-scroll), com as
   abas e o × fixos no topo e o raio intacto. A .ut-dock (z 3) fica acima dele, com o aviso e os painéis das
   ilhas.
   --ut-under é a cor de baixo de um controle (o anel da bolinha do range): o preto do cartão, ou o #1E1F24
   dos cartões de dentro (--isl-under e --isl-under-raised: no vidro, cinzas sólidos no tom médio dele). */
.ut-drawer{position:absolute;top:16px;right:16px;z-index:2;width:360px;max-width:calc(100vw - 32px);max-height:calc(100% - 116px);display:flex;flex-direction:column;gap:24px;padding:16px 20px 20px;border-radius:28px;overflow:hidden;background:var(--isl-bg);color:var(--isl-text);box-shadow:var(--isl-card-shadow);text-align:center;color-scheme:dark;--ut-under:var(--isl-under)}
.ut-drawer:focus{outline:none}
.ut-drawer :focus-visible{outline-color:var(--isl-accent)}
/* A rolagem de dentro sobra 6 px em cima e embaixo e 12 dos lados, para o anel do escolhido e o contorno do
   foco não serem cortados; o gap de 24 do cartão menos esses 6 dá os 18 da prancha. scrollbar-gutter stable
   both-edges: o lugar da barra fica reservado dos dois lados, e o conteúdo não pula nem descentraliza quando
   ela aparece (a aba Som rola, a Aparência quase nunca). */
/* Topo: o segmentado e, à direita dele, o × redondo de 32 px (pílula preta das ilhas, anel 1 px --isl-line). */
.ut-drawer-head{flex:none;display:flex;align-items:center;gap:8px}
.ut-drawer-head .ut-tabs{flex:1;min-width:0}
.ut-drawer-close{flex:none;width:32px;height:32px;border-radius:16px;display:grid;place-items:center;background:var(--isl-raised);color:var(--isl-text);box-shadow:inset 0 0 0 1px var(--isl-line)}
.ut-drawer-close .ut-ico{width:16px;height:16px}
.ut-drawer-close:hover{background:var(--isl-line)}
.ut-drawer-scroll{flex:1 1 auto;min-height:0;overflow:auto;scrollbar-gutter:stable both-edges;overscroll-behavior:contain;margin:-6px -12px;padding:6px 12px;scrollbar-width:thin;scrollbar-color:var(--isl-line) transparent}
/* Abas: segmentado em pílula (grade de 2, gap 4, padding 4, raio 20, #1E1F24); cada aba 32 px, raio 16, 13 px;
   a selecionada clara (#E4E4E7, texto #0A0A0C, 600). */
.ut-drawer .ut-tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;padding:4px;border-radius:20px;background:var(--isl-raised)}
.ut-drawer .ut-tab{height:32px;border-radius:16px;font-size:13px;color:var(--isl-text);text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 8px}
.ut-drawer .ut-tab:hover{background:var(--isl-line)}
.ut-drawer .ut-tab[aria-selected="true"],.ut-drawer .ut-tab[aria-selected="true"]:hover{background:var(--isl-pale);color:var(--isl-ink);font-weight:600}
/* Uma coluna de seções, gap 18. Rótulo de seção: 11 px, .08em, caixa alta, --isl-muted, centralizado. */
.ut-drawer .ut-panel{display:flex;flex-direction:column;gap:18px}
.ut-drawer .ut-group{display:flex;flex-direction:column;gap:8px;min-width:0}
.ut-drawer .ut-sec{display:block;margin:0;font-size:11px;font-weight:400;letter-spacing:.08em;text-transform:uppercase;color:var(--isl-muted);text-align:center}
/* Cartão de dentro: #1E1F24, raio 20. */
.ut-drawer .ut-card{--ut-under:var(--isl-under-raised);background:var(--isl-raised);border-radius:20px;padding:12px 16px;display:flex;flex-direction:column;gap:12px}
.ut-drawer .ut-themes{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
/* Tema (F9): o tile é a amostra, quadrado e sem círculo dentro (a prancha P1 tem uma amostra redonda num botão
   #1E1F24; o Cleber pediu o quadrado). Fundo e texto do tema vêm inline (style.setProperty, do THEMES); aqui só
   a forma (64 px, raio 16), o contorno fino --isl-line (o tile Noite quase some no preto) e o anel do escolhido,
   de 2 px --isl-accent por fora (o #2E3B5E da prancha apagaria a amostra). */
.ut-drawer .ut-theme{height:64px;border-radius:16px;border:1px solid var(--isl-line);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font-size:11px;line-height:1.2;text-align:center}
.ut-drawer .ut-theme-aa{display:block;font-family:'Undertone Literata',Georgia,serif;font-size:16px;font-weight:400;line-height:1.1}
.ut-drawer .ut-theme-name{display:block;text-align:center}
.ut-drawer .ut-theme:hover{box-shadow:0 0 0 2px var(--isl-muted)}
.ut-drawer .ut-theme[aria-pressed="true"],.ut-drawer .ut-theme[aria-pressed="true"]:hover{box-shadow:0 0 0 2px var(--isl-accent)}
.ut-drawer .ut-theme[aria-pressed="true"] .ut-theme-name{font-weight:600}
/* Foco distinto do escolhido: contorno na cor do texto e mais afastado (o escolhido é o anel --isl-accent colado). */
.ut-drawer .ut-theme:focus-visible{outline-color:var(--isl-text);outline-offset:4px}
/* Fonte: 3 pílulas de 40 px, raio 20, 14 px na própria família. */
.ut-drawer .ut-fonts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.ut-drawer .ut-font{height:40px;border-radius:20px;background:var(--isl-raised);color:var(--isl-text);font-size:14px;text-align:center;padding:0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* Painel (vidro, 10/12/2026): 2 pílulas como as de fonte (40 px, raio 20, 14 px), cada uma com um quadradinho de
   14 px antes do nome, a amostra do painel: o preto sólido com anel branco a 35%, ou o vidro (branco a 28%, anel
   branco a 55% e um brilho no topo). As amostras são constantes: mostram o painel, não o que está escolhido. */
.ut-drawer .ut-surfaces{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.ut-drawer .ut-surface{height:40px;border-radius:20px;background:var(--isl-raised);color:var(--isl-text);font-size:14px;display:flex;align-items:center;justify-content:center;gap:8px;padding:0 10px;white-space:nowrap;overflow:hidden}
.ut-drawer .ut-sample{flex:none;width:14px;height:14px;border-radius:4px}
.ut-drawer .ut-sample-solid{background:#0A0A0C;box-shadow:inset 0 0 0 1px rgba(255,255,255,.35)}
.ut-drawer .ut-sample-glass{background:linear-gradient(rgba(255,255,255,.5),rgba(255,255,255,0) 55%),rgba(255,255,255,.28);box-shadow:inset 0 0 0 1px rgba(255,255,255,.55)}
/* Ranges: o rótulo centralizado em cima ("Tamanho do texto · 22 px", 12 px; o "·" é daqui), 12 px entre eles. */
.ut-drawer .ut-ranges{display:flex;flex-direction:column;gap:12px}
.ut-drawer .ut-range{display:flex;flex-direction:column;gap:4px;font-size:12px;text-align:center}
.ut-drawer .ut-range-head{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;min-width:0}
.ut-drawer .ut-range-head .ut-ico{width:14px;height:14px;color:var(--isl-muted)}
.ut-drawer .ut-range-label{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ut-drawer .ut-range-value{flex:none;color:var(--isl-muted);font-variant-numeric:tabular-nums}
.ut-drawer .ut-range-value::before{content:'·';margin-right:6px}
/* Range (F9, no vocabulário das ilhas): trilho de 6 px (raio 3) em --isl-line, preenchido até o valor em
   --isl-accent pela variável --fill (0–1, posta pelo app a cada mudança), bolinha de 18 px --isl-accent com um
   anel da cor de baixo (--ut-under). O preenchimento acaba no centro da bolinha: 9 px + (largura − 18 px) ×
   fill. A caixa tem 24 px de altura (área de toque). */
.ut-drawer input[type=range]{--fill:0;-webkit-appearance:none;appearance:none;display:block;width:100%;height:24px;margin:0;padding:0;background:transparent;cursor:pointer}
.ut-drawer input[type=range]::-webkit-slider-runnable-track{height:6px;border-radius:3px;background:linear-gradient(to right,var(--isl-accent-ui) 0 calc(9px + (100% - 18px) * var(--fill)),var(--isl-line) 0)}
.ut-drawer input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:18px;height:18px;margin-top:-6px;border:0;border-radius:50%;background:var(--isl-accent-ui);box-shadow:0 0 0 2px var(--ut-under),0 1px 3px 2px rgba(0,0,0,.25)}
.ut-drawer input[type=range]:focus-visible{outline:none}
.ut-drawer input[type=range]:focus-visible::-webkit-slider-thumb{box-shadow:0 0 0 2px var(--ut-under),0 0 0 4px var(--isl-text)}
/* Modo foco: cartão #1E1F24, raio 20, padding 10/12/10/16; título (13/600) e dica (11, --isl-muted) à
   esquerda, interruptor de 44×26 à direita (desligado em --isl-muted, ligado em --isl-accent). */
.ut-drawer .ut-switch{width:100%;display:flex;align-items:center;gap:12px;padding:10px 12px 10px 16px;border-radius:20px;background:var(--isl-raised);color:var(--isl-text);text-align:left}
.ut-drawer .ut-switch-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.ut-drawer .ut-switch-title{display:block;font-size:13px;font-weight:600}
.ut-drawer .ut-switch-hint{display:block;font-size:11px;line-height:1.3;color:var(--isl-muted)}
.ut-drawer .ut-track{width:44px;height:26px;border-radius:13px;background:var(--isl-muted);position:relative;flex:none}
.ut-drawer .ut-knob{position:absolute;top:3px;left:3px;width:20px;height:20px;border-radius:10px;background:var(--isl-ink)}
.ut-drawer .ut-switch[aria-checked="true"] .ut-track{background:var(--isl-accent-ui)}
.ut-drawer .ut-switch[aria-checked="true"] .ut-knob{left:21px}
/* VOZ: o select é uma pílula #1E1F24 de 40 px, o texto centralizado. */
.ut-drawer .ut-select{width:100%;height:40px;padding:0 14px;border-radius:20px;border:0;background:var(--isl-raised);color:var(--isl-text);font-size:13px;text-align:center;text-align-last:center}
.ut-drawer .ut-select optgroup{color:var(--isl-muted);font-style:normal;background:var(--isl-menu)}
.ut-drawer .ut-select option{color:var(--isl-text);background:var(--isl-menu)}
.ut-drawer .ut-voice-hint{font-size:12px;line-height:1.45;color:var(--isl-muted);margin:0;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px 10px}
.ut-drawer .ut-voice-hint-text:empty{display:none}
/* "Tentar de novo" e "Desconectar": pílulas pequenas (28 e 32 px; o toque passa de 24 px), anel --isl-line. */
.ut-drawer .ut-voice-retry{height:28px;padding:0 12px;border-radius:14px;background:var(--isl-raised);color:var(--isl-text);font-size:12px;font-weight:600;white-space:nowrap;box-shadow:inset 0 0 0 1px var(--isl-line)}
.ut-drawer .ut-sounds{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.ut-drawer .ut-sound-toggle{height:64px;border-radius:16px;background:var(--isl-raised);color:var(--isl-text);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;padding:0 4px;font-size:12px;text-align:center}
.ut-drawer .ut-sound-toggle .ut-ico{width:18px;height:18px;color:var(--isl-muted)}
.ut-drawer .ut-sound-toggle[aria-pressed="true"] .ut-ico{color:var(--isl-accent)}
.ut-drawer .ut-sound-state{font-size:11px;line-height:1;color:var(--isl-muted);font-weight:400}
.ut-drawer .ut-sound-state:empty{display:none}
/* Ligado, o fundo é --isl-on: o secundário cairia para ~4,4:1. O "indisponível" vai na cor do texto, como o nome. */
.ut-drawer .ut-sound-toggle[aria-pressed="true"] .ut-sound-state{color:currentColor}
.ut-drawer .ut-note{margin:0;font-size:12px;color:var(--isl-muted);line-height:1.45;text-align:center}
/* Música (M1), sempre num cartão #1E1F24: sem música, o texto de como conectar; conectada, a fonte (site em 600
   e título, cortados com reticências) e o estado embaixo, o volume e o "Desconectar". */
.ut-drawer .ut-music-text{background:var(--isl-raised);border-radius:20px;padding:12px 16px}
.ut-drawer .ut-music-head{display:flex;flex-direction:column;align-items:center;gap:2px;min-width:0}
.ut-drawer .ut-music-src{max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13px}
.ut-drawer .ut-music-site{font-weight:600}
.ut-drawer .ut-music-title{color:var(--isl-muted);margin-left:6px}
.ut-drawer .ut-music-state{font-size:12px;color:var(--isl-muted)}
.ut-drawer .ut-music-actions{display:flex;justify-content:center}
/* M3: "♪ título · artista" (13 px, a nota no acento) e ⏮ ⏯ ⏭: o ⏯ de 40 px no acento, os outros de 36 px
   no preto do cartão com o anel, como o "Desconectar". */
.ut-drawer .ut-music-now{display:flex;align-items:center;justify-content:center;gap:6px;min-width:0;font-size:13px}
.ut-drawer .ut-music-now .ut-ico{width:14px;height:14px;color:var(--isl-accent)}
.ut-drawer .ut-music-track{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ut-drawer .ut-music-controls{display:flex;align-items:center;justify-content:center;gap:12px}
.ut-drawer .ut-music-btn{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;background:var(--isl-bg);color:var(--isl-text);box-shadow:inset 0 0 0 1px var(--isl-line)}
.ut-drawer .ut-music-btn .ut-ico{width:14px;height:14px}
.ut-drawer .ut-music-btn:hover{box-shadow:inset 0 0 0 1px var(--isl-accent)}
.ut-drawer .ut-music-btn.ut-m-toggle{width:40px;height:40px;border-radius:20px;background:var(--isl-accent);color:var(--isl-on-accent);box-shadow:none}
.ut-drawer .ut-music-btn.ut-m-toggle .ut-ico{width:16px;height:16px}
.ut-drawer .ut-music-off{height:32px;padding:0 16px;border-radius:16px;background:var(--isl-bg);color:var(--isl-text);font-size:12px;font-weight:600;white-space:nowrap;box-shadow:inset 0 0 0 1px var(--isl-line)}
/* Hover antes do escolhido: o escolhido vale por cima. Escolhido (fonte, painel, som que toca): fundo #2E3B5E (--isl-on),
   texto branco e anel 1 px --isl-accent por dentro. O tema tem regra própria. */
.ut-drawer .ut-font:hover,.ut-drawer .ut-surface:hover,.ut-drawer .ut-sound-toggle:hover,.ut-drawer .ut-switch:hover{background:var(--isl-line)}
.ut-drawer .ut-voice-retry:hover,.ut-drawer .ut-music-off:hover{box-shadow:inset 0 0 0 1px var(--isl-accent)}
.ut-drawer .ut-font[aria-pressed="true"],.ut-drawer .ut-surface[aria-pressed="true"],.ut-drawer .ut-sound-toggle[aria-pressed="true"]{background:var(--isl-on);color:var(--isl-on-text);box-shadow:inset 0 0 0 1px var(--isl-accent)}
.ut-drawer .ut-sound-toggle[aria-busy="true"]::after{content:'';display:inline-block;width:5px;height:5px;border-radius:50%;background:currentColor;opacity:.7;animation:ut-busy 1s ease-in-out infinite alternate}
@keyframes ut-busy{from{opacity:.25}to{opacity:.9}}

/* Compacto: tocando e longe. As laterais somem e o centro vira só o play com o anel em volta.
   Nada sai da ordem do Tab: um foco de teclado nas ilhas desfaz o compacto. */
.ut-root.ut-compact .ut-isl-wrap-left,.ut-root.ut-compact .ut-isl-wrap-right,.ut-root.ut-compact .ut-isl-wrap-music{transform:scale(.92);pointer-events:none}
.ut-root.ut-compact .ut-isl-wrap-left>*,.ut-root.ut-compact .ut-isl-wrap-right>*,.ut-root.ut-compact .ut-isl-wrap-music>*{opacity:0}
.ut-root.ut-compact .ut-isl-transport{gap:0}
.ut-root.ut-compact .ut-tbtn{width:0;opacity:0;pointer-events:none}
.ut-root.ut-compact .ut-ring-big{opacity:1}

/* Aviso (L10): logo acima das ilhas, centrado na coluna do texto. Se o cartão de ajustes chegar até ali (janela
   estreita), a dock (z 3) fica acima dele, e o aviso também. */
.ut-notice{position:absolute;left:50%;bottom:calc(100% + 14px);transform:translateX(-50%);max-width:calc(100% - 48px);padding:6px 14px;border-radius:999px;background:var(--chip);color:var(--text);font-size:13px;text-align:center;pointer-events:none;box-shadow:0 4px 14px rgba(0,0,0,.18)}
.ut-notice:empty{display:none}

/* O rótulo do botão do som só aparece quando cabe inteiro. Referência: "Floresta + 1" (63 px a 12 px), o
   rótulo mais longo até a F8; desde a F9 (um som só) os rótulos são o nome ou "Sem som", menores, e o
   corte ficou onde estava, com folga. "Floresta indisponível" ganha reticências. A ilha da direita pede então
     padding 8 + 8 + velocidade 50 ("0,9×" 25 + 12 + 12) + 4 + som (14 + ícone 14 + 6 + 64 + 14 = 112)
     + 4 + "Aa" 40 = 226 px,
   e a coluna 1fr ao lado do transporte (240) tem (largura − 32 − 240 − 20) / 2 a partir de 700 px
   (padding 16, gap 10): 226 pede 744 px. Abaixo de 700 (padding 8, gap 6) seria (largura − 268) / 2,
   que só chega a 226 em 720 px: também não cabe. Então abaixo de 744 px fica só o ícone; o aria-label
   continua com o resumo inteiro. */
@media (max-width:743px){
  .ut-soundbtn-text{display:none}
}
@media (max-width:699px){
  .ut-header{gap:10px;padding:0 12px}
  .ut-scroll{padding:0 20px}
  .ut-dock{bottom:16px;gap:6px;padding:0 8px}
  .ut-isl-progress{padding:0 14px 0 10px}
  .ut-soundbtn{max-width:120px}
}
@media (max-width:599px){
  /* Sem folga para centralizar só o do meio (com o "Aa", a ilha da direita pede ≥ 162 px, e a coluna
     1fr só chega a isso a partir de 592 px): o conjunto todo centraliza. Aqui ele mede
     56 + 208 + 154 (padding 16 + velocidade 50 + 4 + som 40 + 4 + "Aa" 40) + 12 = 430 px. */
  .ut-dock{grid-template-columns:auto auto auto;justify-content:center}
  .ut-isl-lines,.ut-soundbtn-text{display:none}
  .ut-isl-progress{padding:0 10px}
  .ut-soundbtn{padding:0 13px}
  .ut-isl-transport{gap:2px;padding:0 9px}
  .ut-tbtn{width:34px;height:34px}
  /* A ilha da esquerda fica perto da borda: a confirmação do salto cresce para a direita. */
  .ut-jump{left:0;right:auto}
}
@media (max-width:459px){
  /* Ilhas encolhidas. Entre 420 e 459 px (404 a 443 úteis), com o som ainda à vista, a conta dá
     52 + 180 + 138 (padding 12 + velocidade 42 + 4 + som 36 + 4 + "Aa" 40) + 12 = 382 ≤ 404. */
  .ut-isl-progress{padding:0 8px}
  .ut-isl-transport{padding:0 6px}
  .ut-tbtn{width:30px;height:30px}
  .ut-play{width:40px;height:40px}
  .ut-isl-right{padding:0 6px}
  .ut-ratebtn{padding:0 8px}
  .ut-soundbtn{padding:0 11px}
}
@media (max-width:419px){
  /* Telas de 360 px: 344 px úteis (padding 8 + 8). A conta, com gap 6 entre as ilhas (2 × 6 = 12):
     esquerda  = anel 36 + padding 8 + 8                                  =  52
     centro    = play 40 + 4 botões × 30 + 4 gaps × 2 + padding 6 + 6     = 180
     direita   = padding 6 + 6 + velocidade (8 + ~26 do "1,2×" + 8 = 42)
                 + gap 4 + "Aa" 40                                         =  98
     total     = 52 + 180 + 98 + 12                                       = 342 ≤ 344
     O botão do som sai: o "Aa" fica no lugar e o som está na aba Som do cartão. A velocidade fica: ela
     não está no cartão nem tem atalho. */
  .ut-soundbtn{display:none}
  .ut-drawer{padding:16px}
  .ut-drawer .ut-theme{height:56px}
}
/* Cores forçadas (alto contraste do sistema): o fundo e a sombra das pílulas somem, e a escolhida não se distinguia.
   Borda de 2px na cor de seleção do sistema. */
@media (forced-colors:active){
  .ut-drawer .ut-theme[aria-pressed="true"],.ut-drawer .ut-font[aria-pressed="true"],.ut-drawer .ut-surface[aria-pressed="true"],
  .ut-drawer .ut-sound-toggle[aria-pressed="true"],.ut-rate[aria-pressed="true"]{border:2px solid Highlight}
}
@media (prefers-reduced-motion:reduce){
  .ut-text .ut-b,.ut-text .ut-meta{transition:none}
  .ut-isl-wrap,.ut-isl-wrap>*,.ut-tbtn,.ut-ring-big{transition:none}
  .ut-drawer .ut-sound-toggle[aria-busy="true"]::after{animation:none}
  .ut-play[aria-busy="true"]::before{animation:none;opacity:.8}
}
`;
