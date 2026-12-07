// CSS do leitor. Vai por adoptedStyleSheets (no shadow root do overlay ou no document da aba), com
// <style> de reserva. Regras que valem nos dois modos:
// - as variáveis de tema moram na .ut-root (`:root` não casa dentro do shadow root);
// - nada de `rem` (apontaria para o <html> do site); tudo em px, em, % ou vh;
// - a .ut-root fixa as propriedades herdadas, porque a herança atravessa o shadow root;
// - no texto, só a opacidade tem transição: tamanho animado faria a conta de centralizar errar.
import { UI_FONT } from './themes.ts';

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
.ut-scroll{flex:1;min-width:0;height:100%;overflow:auto;padding:0 32px;overscroll-behavior:contain}
.ut-text{max-width:var(--width);margin:0 auto;padding:28vh 0 50vh;font-family:var(--font);font-size:var(--size);line-height:var(--lh);color:var(--text)}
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

/* ---------------------------------------------------------------- gaveta */
.ut-drawer{flex:none;width:340px;height:100%;overflow:auto;padding:24px;background:var(--surface);border-left:1px solid var(--line)}
.ut-drawer h2{margin:0 0 20px;font-size:16px;font-weight:600;line-height:1.3}
.ut-drawer .ut-note{margin:-14px 0 20px;font-size:12px;color:var(--muted);line-height:1.45}
.ut-sec{font-size:12px;font-weight:600;letter-spacing:.06em;color:var(--muted);margin:0 0 10px}
.ut-themes{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-bottom:24px}
.ut-theme{display:flex;flex-direction:column;align-items:center;gap:6px;padding:8px 4px;border-radius:10px;border:2px solid transparent}
.ut-theme[aria-pressed="true"]{border-color:var(--accent)}
.ut-swatch{width:40px;height:40px;border-radius:8px;border:1px solid rgba(0,0,0,.15);display:grid;place-items:center;font-family:'Undertone Literata',Georgia,serif;font-size:16px}
.ut-theme-name{font-size:12px}
.ut-fonts{display:flex;gap:6px;margin-bottom:24px}
.ut-font{flex:1;height:40px;border-radius:8px;border:1px solid var(--line)}
.ut-font[aria-pressed="true"]{border:2px solid var(--accent)}
.ut-ranges{display:flex;flex-direction:column;gap:16px;margin-bottom:24px}
.ut-range{display:flex;flex-direction:column;gap:6px}
.ut-root input[type=range]{width:100%;accent-color:var(--accent);background:transparent}
.ut-switch{width:100%;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px;border-radius:10px;border:1px solid var(--line);text-align:left}
.ut-switch-title{display:block;font-weight:600}
.ut-switch-desc{display:block;font-size:12px;color:var(--muted)}
.ut-track{width:40px;height:24px;border-radius:999px;background:var(--line);position:relative;flex:none}
.ut-knob{position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:999px;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25)}
.ut-switch[aria-checked="true"] .ut-track{background:var(--accent)}
.ut-switch[aria-checked="true"] .ut-knob{left:19px}
.ut-select{width:100%;height:40px;padding:0 10px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:var(--text);margin-bottom:6px}
.ut-voice-hint{font-size:12px;color:var(--muted);margin:0 0 24px;min-height:0}
.ut-voice-block{margin-bottom:24px}
.ut-master{margin-bottom:16px}
.ut-sounds{display:flex;flex-direction:column;gap:8px}
.ut-sound{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:10px;border:1px solid var(--line)}
.ut-sound.on{border-color:var(--accent)}
.ut-sound-toggle{width:96px;flex:none;text-align:left;font-weight:400;min-height:28px}
.ut-sound.on .ut-sound-toggle{font-weight:600}
.ut-sound input[type=range]{flex:1;width:auto;opacity:.35}
.ut-sound.on input[type=range]{opacity:1}

/* ---------------------------------------------------------------- aviso + rodapé */
.ut-notice{flex:none;align-self:center;max-width:calc(100% - 48px);margin:0 0 8px;padding:6px 14px;border-radius:999px;background:var(--chip);color:var(--text);font-size:13px;text-align:center}
.ut-notice:empty{display:none}
.ut-footer{flex:none;padding:0 24px 20px;background:var(--bg)}
.ut-progress{position:relative;height:6px;border-radius:6px;background:var(--line);margin:0 0 14px;cursor:pointer;touch-action:none}
.ut-progress::before{content:'';position:absolute;left:0;right:0;top:-8px;bottom:-8px}
.ut-progress-fill{position:absolute;left:0;top:0;height:6px;border-radius:6px;background:var(--accent);width:0}
.ut-mark{position:absolute;top:0;width:2px;height:6px;background:var(--bg);pointer-events:none}
.ut-controls{display:flex;flex-wrap:wrap;align-items:center;gap:16px}
.ut-status{flex:1 1 200px;color:var(--muted)}
.ut-transport{display:flex;align-items:center;gap:6px}
.ut-tbtn{width:46px;height:46px;border-radius:999px;display:grid;place-items:center}
.ut-tbtn .ut-ico{width:22px;height:22px}
.ut-tbtn.ut-soft{background:var(--chip)}
.ut-tbtn:hover{background:var(--chip)}
.ut-play{width:60px;height:60px;border-radius:999px;display:grid;place-items:center;background:var(--accent);color:var(--on-accent)}
.ut-play .ut-ico{width:26px;height:26px}
.ut-right{flex:1 1 200px;display:flex;justify-content:flex-end;align-items:center;gap:8px;flex-wrap:wrap}
.ut-rates{display:flex;padding:3px;border-radius:999px;background:var(--chip)}
.ut-rate{height:34px;min-width:44px;padding:0 8px;border-radius:999px;font-weight:600;font-size:13px;text-align:center}
.ut-rate[aria-pressed="true"]{background:var(--accent);color:var(--on-accent)}
.ut-soundbtn{height:40px;max-width:260px;padding:0 14px;border-radius:999px;border:1px solid var(--line);display:flex;align-items:center;gap:8px}
.ut-soundbtn .ut-ico{width:18px;height:18px}
.ut-soundbtn[aria-expanded="true"]{background:var(--sentence)}
.ut-soundbtn-text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}

@media (max-width:899px){
  .ut-drawer{position:absolute;top:0;right:0;bottom:0;max-width:calc(100% - 24px);z-index:2;box-shadow:0 16px 40px rgba(0,0,0,.28)}
}
@media (max-width:699px){
  .ut-hbtn .ut-label{display:none}
  .ut-hbtn{width:36px;padding:0;justify-content:center}
  .ut-header{gap:10px;padding:0 12px}
  .ut-scroll{padding:0 20px}
  .ut-footer{padding:0 12px 14px}
}
@media (prefers-reduced-motion:reduce){
  .ut-text .ut-b,.ut-text .ut-meta{transition:none}
}
`;
