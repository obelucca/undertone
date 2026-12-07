// CSS do leitor. Vai por adoptedStyleSheets (no shadow root do overlay ou no document da aba), com
// <style> de reserva. Regras que valem nos dois modos:
// - as variáveis de tema moram na .ut-root (`:root` não casa dentro do shadow root);
// - nada de `rem` (apontaria para o <html> do site); tudo em px, em, % ou vh;
// - a .ut-root fixa as propriedades herdadas, porque a herança atravessa o shadow root;
// - no texto, só a opacidade tem transição: tamanho animado faria a conta de centralizar errar.
import { UI_FONT } from './themes.ts';

/**
 * Tokens das ilhas do controlador (opção C). Pretas como a ilha do iPhone em QUALQUER tema: não vêm do
 * tema. Exportados para o teste de contraste.
 */
export const ISLAND_VARS = {
  '--isl-bg': '#0A0A0C',
  '--isl-text': '#E4E4E7',
  '--isl-muted': '#A0A0A8',
  '--isl-line': '#2A2B30',
  /** Botão de dentro da ilha (o do som, os sons do painel) e hover. */
  '--isl-raised': '#1E1F24',
  '--isl-accent': '#8FA8E0',
  '--isl-on-accent': '#14181F',
  /** Som ligado no painel da ilha. */
  '--isl-on': '#2E3B5E',
  '--isl-on-text': '#FFFFFF',
  '--isl-shadow': '0 10px 30px rgba(0,0,0,.55),0 0 0 1px #2A2B30',
} as const;

/**
 * Folga, em px, que as ilhas pedem na borda de baixo da área de rolagem (24 de margem + 64 da ilha do
 * meio + respiro). Vai no scroll-padding-bottom e é a reserva da rolagem automática quando não dá para medir.
 */
export const ISLAND_CLEARANCE_PX = 112;

const ISLAND_CSS_VARS = Object.entries(ISLAND_VARS).map(([k, v]) => `${k}:${v};`).join('');

export const READER_CSS = `
:host{all:initial;display:block;position:fixed;inset:0;z-index:2147483647}
.ut-root{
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
.ut-root *,.ut-root *::before,.ut-root *::after{box-sizing:border-box}
.ut-root [hidden]{display:none !important}
:where(.ut-root) button,:where(.ut-root) select,:where(.ut-root) input{font:inherit;color:inherit;margin:0;letter-spacing:inherit}
:where(.ut-root) button{cursor:pointer;background:transparent;border:0;padding:0;text-align:inherit}
.ut-root :focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.ut-ico{display:inline-grid;place-items:center;flex:none;width:20px;height:20px}
.ut-ico svg{width:100%;height:100%;display:block}
.ut-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}

/* ---------------------------------------------------------------- cabeçalho */
.ut-header{height:56px;flex:none;display:flex;align-items:center;gap:16px;padding:0 20px;border-bottom:1px solid var(--line)}
.ut-brand{display:flex;align-items:center;gap:8px;font-weight:600;font-size:15px;flex:none}
.ut-brand .ut-ico{width:22px;height:22px;color:var(--accent)}
.ut-doc-title{flex:1;min-width:0;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ut-hbtn{display:flex;align-items:center;gap:6px;height:36px;padding:0 12px;border-radius:8px;border:1px solid var(--line);flex:none;white-space:nowrap}
.ut-hbtn .ut-ico{width:16px;height:16px}
.ut-hbtn[aria-expanded="true"]{background:var(--sentence)}
.ut-hbtn:hover{background:var(--chip)}
.ut-hbtn[aria-expanded="true"]:hover{background:var(--sentence)}
.ut-hbtn.ut-icon-only{width:36px;padding:0;justify-content:center}

/* ---------------------------------------------------------------- corpo: texto + gaveta */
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

/* ---------------------------------------------------------------- gaveta (painel centralizado) */
.ut-drawer{flex:none;width:340px;height:100%;overflow:auto;padding:24px 24px 32px;background:var(--surface);border-left:1px solid var(--line);text-align:center}
.ut-panel{display:flex;flex-direction:column;align-items:center;gap:22px}
.ut-drawer h2{margin:0;font-size:16px;font-weight:600;line-height:1.3;text-align:center}
.ut-group{width:100%;display:flex;flex-direction:column;align-items:center;gap:10px}
.ut-sec{display:block;font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:0;text-align:center}
.ut-themes{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;width:100%}
.ut-theme{height:72px;border-radius:12px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;font-size:12px;text-align:center}
.ut-theme:hover{background:var(--chip)}
.ut-theme[aria-pressed="true"]{background:var(--chip);box-shadow:inset 0 0 0 2px var(--accent);font-weight:600}
.ut-swatch{width:36px;height:36px;border-radius:10px;box-shadow:0 0 0 1px var(--line);display:grid;place-items:center;font-family:'Undertone Literata',Georgia,serif;font-size:14px;font-weight:400}
.ut-theme-name{display:block;text-align:center}
.ut-fonts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;width:100%}
.ut-root .ut-font{height:44px;border-radius:10px;background:var(--chip);font-size:15px;text-align:center;justify-content:center;padding:0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ut-font[aria-pressed="true"]{box-shadow:inset 0 0 0 2px var(--accent)}
.ut-ranges{width:100%;display:flex;flex-direction:column;gap:14px}
.ut-range{width:100%;display:flex;flex-direction:column;align-items:center;gap:6px;font-size:13px}
.ut-range-label{text-align:center}
.ut-root input[type=range]{width:100%;accent-color:var(--accent);background:transparent}
.ut-switch{width:100%;display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:14px;border:1px solid var(--line);text-align:left}
.ut-switch-text{flex:1;min-width:0}
.ut-switch-title{display:block;font-size:13px;font-weight:600}
.ut-switch-desc{display:block;font-size:12px;color:var(--muted);margin-top:2px}
.ut-track{width:44px;height:26px;border-radius:999px;background:var(--line);position:relative;flex:none}
.ut-knob{position:absolute;top:3px;left:3px;width:20px;height:20px;border-radius:999px;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25)}
.ut-switch[aria-checked="true"] .ut-track{background:var(--accent)}
.ut-switch[aria-checked="true"] .ut-knob{left:21px;background:var(--on-accent)}
.ut-select{width:100%;height:44px;padding:0 12px;border-radius:10px;border:1px solid var(--line);background:var(--chip);color:var(--text);font-size:14px;text-align:center;text-align-last:center}
.ut-voice-hint{font-size:12px;color:var(--muted);margin:0}
.ut-sounds{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;width:100%}
.ut-sound-toggle{height:72px;border-radius:14px;background:var(--chip);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:0 4px;font-size:12px;text-align:center}
.ut-sound-toggle .ut-ico{width:20px;height:20px;color:var(--muted)}
.ut-sound-toggle[aria-pressed="true"]{background:var(--sentence);box-shadow:inset 0 0 0 2px var(--accent);font-weight:600}
.ut-sound-toggle[aria-pressed="true"] .ut-ico{color:var(--accent)}
.ut-sound-state{font-size:11px;line-height:1;color:var(--muted);font-weight:400}
.ut-sound-state:empty{display:none}
.ut-drawer .ut-note{margin:0;font-size:12px;color:var(--muted);line-height:1.45;text-align:center}

/* ---------------------------------------------------------------- ilhas (opção C) */
/* Sempre pretas, em qualquer tema: tokens próprios, não os do tema. */
.ut-dock{
  ${ISLAND_CSS_VARS}
  position:absolute;left:0;right:0;bottom:24px;z-index:1;padding:0 16px;
  display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:10px;
  pointer-events:none;color:var(--isl-text);color-scheme:dark;
}
.ut-dock>*{pointer-events:auto}
.ut-dock :focus-visible{outline-color:var(--isl-accent)}
.ut-isl-wrap{position:relative;min-width:0;display:flex;transition:opacity .2s ease,transform .2s ease}
.ut-isl-wrap-left{justify-self:end;transform-origin:right center}
.ut-isl-wrap-right{justify-self:start;transform-origin:left center}
.ut-island{background:var(--isl-bg);color:var(--isl-text);box-shadow:var(--isl-shadow);display:flex;align-items:center}
.ut-ring,.ut-ring-big{display:block;flex:none}
.ut-ring{width:36px;height:36px}
.ut-ring-track{stroke:var(--isl-line)}
.ut-ring-fill{stroke:var(--isl-accent)}

.ut-isl-progress{height:56px;border-radius:28px;gap:10px;padding:0 18px 0 10px;max-width:100%;text-align:left}
.ut-isl-progress:hover,.ut-isl-progress[aria-expanded="true"]{background:var(--isl-raised)}
.ut-isl-lines{display:flex;flex-direction:column;line-height:1.2;min-width:0;white-space:nowrap}
.ut-isl-top{font-size:12px;font-weight:600}
.ut-isl-bottom{font-size:11px;color:var(--isl-muted)}
.ut-isl-bottom:empty{display:none}
.ut-jump{position:absolute;right:0;top:0;height:56px;min-width:100%;border-radius:28px;display:flex;align-items:center;gap:10px;padding:0 18px 0 14px;background:var(--isl-bg);color:var(--isl-text);box-shadow:var(--isl-shadow);font-size:13px;white-space:nowrap;pointer-events:none}
.ut-jump:empty{display:none}
.ut-jump .ut-ico{width:16px;height:16px;color:var(--isl-accent)}
.ut-jump-word{color:var(--isl-accent)}
.ut-isl-wrap-left.ut-jumping .ut-isl-progress>*{opacity:0}

.ut-isl-transport{position:relative;height:64px;border-radius:32px;gap:6px;padding:0 9px}
.ut-tbtn{width:38px;height:38px;border-radius:19px;display:grid;place-items:center;color:var(--isl-text);flex:none;overflow:hidden;transition:width .2s ease,opacity .2s ease}
.ut-tbtn .ut-ico{width:16px;height:16px}
.ut-tbtn:hover{background:var(--isl-raised)}
.ut-play{position:relative;z-index:1;width:46px;height:46px;border-radius:23px;display:grid;place-items:center;flex:none;background:var(--isl-accent);color:var(--isl-on-accent)}
.ut-play .ut-ico{width:18px;height:18px}
.ut-ring-big{position:absolute;left:0;top:0;width:64px;height:64px;opacity:0;pointer-events:none;transition:opacity .2s ease}

.ut-isl-right{height:56px;border-radius:28px;gap:4px;padding:0 8px;min-width:0}
.ut-ratebtn{height:40px;padding:0 12px;border-radius:20px;font-size:12px;font-weight:600;white-space:nowrap;flex:none}
.ut-ratebtn:hover,.ut-ratebtn[aria-expanded="true"]{background:var(--isl-raised)}
.ut-soundbtn{height:40px;max-width:220px;min-width:0;padding:0 14px;border-radius:20px;background:var(--isl-raised);font-size:12px;display:flex;align-items:center;gap:6px}
.ut-soundbtn .ut-ico{width:14px;height:14px;color:var(--isl-muted)}
.ut-soundbtn.on .ut-ico{color:var(--isl-accent)}
.ut-soundbtn[aria-expanded="true"]{box-shadow:inset 0 0 0 1px var(--isl-accent)}
.ut-soundbtn-text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}

/* Painéis: abrem para cima, ancorados na ilha. */
.ut-pop:focus{outline:none}
.ut-pop{position:absolute;bottom:calc(100% + 10px);z-index:2;background:var(--isl-bg);color:var(--isl-text);box-shadow:var(--isl-shadow);border-radius:28px;padding:14px;max-width:calc(100vw - 32px)}
.ut-pop-progress{left:0;width:340px;display:flex;flex-direction:column;gap:12px;padding:16px 18px 18px}
.ut-status{font-size:12px;color:var(--isl-muted);text-align:center}
.ut-progress{position:relative;height:6px;border-radius:6px;background:var(--isl-line);cursor:pointer;touch-action:none}
.ut-progress::before{content:'';position:absolute;left:0;right:0;top:-10px;bottom:-10px}
.ut-progress-fill{position:absolute;left:0;top:0;height:6px;border-radius:6px;background:var(--isl-accent);width:0}
.ut-mark{position:absolute;top:0;width:2px;height:6px;background:var(--isl-bg);pointer-events:none}
.ut-pop-rate{left:0;display:flex;flex-direction:column;gap:2px;padding:6px;border-radius:24px}
.ut-rate{height:36px;min-width:72px;padding:0 12px;border-radius:18px;font-size:13px;font-weight:600;text-align:center}
.ut-rate:hover{background:var(--isl-raised)}
.ut-rate[aria-pressed="true"]{background:var(--isl-accent);color:var(--isl-on-accent)}
.ut-pop-sound{right:0;width:320px;display:flex;flex-direction:column;gap:10px}
.ut-pop-sounds{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.ut-pop-sound-toggle{height:36px;border-radius:18px;background:var(--isl-raised);font-size:12px;text-align:center;padding:0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ut-pop-sound-toggle[aria-pressed="true"]{background:var(--isl-on);color:var(--isl-on-text);box-shadow:inset 0 0 0 1px var(--isl-accent)}
.ut-pop-sound-toggle.ut-unavailable{text-decoration:line-through}
.ut-pop-sound-note{margin:0;font-size:12px;color:var(--isl-text);text-align:center}
.ut-sound-toggle[aria-busy="true"]::after,.ut-pop-sound-toggle[aria-busy="true"]::after{content:'';display:inline-block;width:5px;height:5px;border-radius:50%;background:currentColor;opacity:.7;animation:ut-busy 1s ease-in-out infinite alternate}
.ut-pop-sound-toggle[aria-busy="true"]::after{margin-left:6px;vertical-align:middle}
@keyframes ut-busy{from{opacity:.25}to{opacity:.9}}
.ut-fundo{display:flex;align-items:center;gap:10px;font-size:12px;color:var(--isl-muted)}
.ut-root .ut-fundo input[type=range]{flex:1;width:auto;min-width:0;accent-color:var(--isl-accent)}
.ut-fundo-value{color:var(--isl-text);min-width:3.2em;text-align:right}

/* Compacto: tocando e longe. As laterais somem e o centro vira só o play com o anel em volta.
   Nada sai da ordem do Tab: um foco de teclado nas ilhas desfaz o compacto. */
.ut-root.ut-compact .ut-isl-wrap-left,.ut-root.ut-compact .ut-isl-wrap-right{opacity:0;transform:scale(.92);pointer-events:none}
.ut-root.ut-compact .ut-isl-transport{gap:0}
.ut-root.ut-compact .ut-tbtn{width:0;opacity:0;pointer-events:none}
.ut-root.ut-compact .ut-ring-big{opacity:1}

/* Aviso (L10): logo acima das ilhas. */
.ut-notice{position:absolute;left:50%;bottom:calc(100% + 14px);transform:translateX(-50%);max-width:calc(100% - 48px);padding:6px 14px;border-radius:999px;background:var(--chip);color:var(--text);font-size:13px;text-align:center;pointer-events:none;box-shadow:0 4px 14px rgba(0,0,0,.18)}
.ut-notice:empty{display:none}

@media (min-width:900px){
  /* Gaveta encostada: as ilhas centralizam no espaço do texto, sem passar por baixo dela. */
  .ut-root.ut-drawer-open .ut-dock{right:340px}
}
@media (max-width:899px){
  .ut-drawer{position:absolute;top:0;right:0;bottom:0;max-width:calc(100% - 24px);z-index:2;box-shadow:0 16px 40px rgba(0,0,0,.28)}
}
@media (max-width:699px){
  .ut-hbtn .ut-label{display:none}
  .ut-hbtn{width:36px;padding:0;justify-content:center}
  .ut-header{gap:10px;padding:0 12px}
  .ut-scroll{padding:0 20px}
  .ut-dock{bottom:16px;gap:6px;padding:0 8px}
  .ut-isl-progress{padding:0 14px 0 10px}
  .ut-soundbtn{max-width:120px}
}
@media (max-width:540px){
  /* Sem folga para centralizar só o do meio: o conjunto todo centraliza. */
  .ut-dock{grid-template-columns:auto auto auto;justify-content:center}
  .ut-isl-lines,.ut-soundbtn-text{display:none}
  .ut-isl-progress{padding:0 10px}
  .ut-soundbtn{padding:0 13px}
  .ut-isl-transport{gap:2px;padding:0 9px}
  .ut-tbtn{width:34px;height:34px}
  /* A ilha da esquerda fica perto da borda: a confirmação do salto cresce para a direita. */
  .ut-jump{left:0;right:auto}
}
@media (max-width:419px){
  /* Telas de 360 px: 344 px úteis (padding 8 + 8). A conta, com gap 6 entre as ilhas (2 × 6 = 12):
     esquerda  = anel 36 + padding 8 + 8                                  =  52
     centro    = play 40 + 4 botões × 30 + 4 gaps × 2 + padding 6 + 6     = 180
     direita   = padding 6 + 6 + velocidade (8 + ~26 do "1,2×" + 8 = 42)
                 + gap 4 + som só com ícone (11 + 14 + 11 = 36)           =  94
     total     = 52 + 180 + 94 + 12                                       = 338 ≤ 344
     A velocidade fica: ela não está na gaveta nem tem atalho. */
  .ut-isl-progress{padding:0 8px}
  .ut-isl-transport{padding:0 6px}
  .ut-tbtn{width:30px;height:30px}
  .ut-play{width:40px;height:40px}
  .ut-isl-right{padding:0 6px}
  .ut-ratebtn{padding:0 8px}
  .ut-soundbtn{padding:0 11px}
}
@media (prefers-reduced-motion:reduce){
  .ut-text .ut-b,.ut-text .ut-meta{transition:none}
  .ut-isl-wrap,.ut-tbtn,.ut-ring-big{transition:none}
  .ut-sound-toggle[aria-busy="true"]::after,.ut-pop-sound-toggle[aria-busy="true"]::after{animation:none}
}
`;
