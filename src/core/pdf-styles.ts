// CSS da página do leitor de PDF, somado ao do leitor (READER_CSS) só no pdf.html. Fica num arquivo próprio para
// o leitor de artigos não carregar nada disto.
// - a camada de texto é a do pdf.js (web/pdf_viewer.css, Apache-2.0), reduzida ao que a página usa;
// - a marca é ::highlight(), sobre a camada em mix-blend-mode multiply: tinge o papel e deixa a tinta preta;
// - o fundo da área e o papel vêm do tema, pelas variáveis --pdf-bg, --pdf-paper e --pdf-shadow (pdf-view.ts).
import { ISLAND_CLEARANCE_PX, MUSIC_ROW_PX } from './styles.ts';
import { SENTENCE_HIGHLIGHT, WORD_HIGHLIGHT } from './pdf-view.ts';

/** Marca-texto da palavra falada e o fundo da frase atual (prancha do PDF). */
export const PDF_WORD_COLOR = 'rgba(242,193,78,.75)';
export const PDF_SENTENCE_COLOR = 'rgba(143,168,224,.18)';

export const PDF_CSS = `
.ut-root.ut-pdf{background:var(--pdf-bg,#E9E6DE)}
.ut-pdf .ut-scroll{padding:0 24px}

/* ---------------------------------------------------------------- barra de cima */
.ut-pdf .ut-header{gap:12px}
.ut-pdf-nav,.ut-pdf-zoom{display:flex;align-items:center;gap:2px;flex:none}
.ut-pdf-btn,.ut-pdf-zoom-value{height:32px;border-radius:16px;display:grid;place-items:center;color:var(--text);font-size:16px;line-height:1}
.ut-pdf-btn{width:32px}
.ut-pdf-btn .ut-ico{width:18px;height:18px}
.ut-pdf-btn:hover:not(:disabled),.ut-pdf-zoom-value:hover{background:var(--chip)}
.ut-pdf-btn:disabled{opacity:.35;cursor:default}
.ut-pdf-zoom-value{min-width:52px;padding:0 6px;font-size:13px;font-variant-numeric:tabular-nums}
.ut-pdf-page-input{width:3.4em;height:30px;padding:0 4px;text-align:center;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--text);font-size:13px;font-variant-numeric:tabular-nums}
.ut-pdf-of{color:var(--muted);white-space:nowrap;margin:0 6px 0 6px;font-size:13px}
.ut-pdf-open{color:var(--accent);text-decoration:none;white-space:nowrap;font-weight:600;font-size:13px;flex:none;border-radius:6px;padding:2px 4px}
.ut-pdf-open:hover{text-decoration:underline}
@media (max-width:960px){.ut-pdf-open{display:none}}
@media (max-width:640px){.ut-pdf-zoom{display:none}}

/* ---------------------------------------------------------------- páginas */
.ut-pdf-pages{display:flex;flex-direction:column;align-items:center;gap:16px;width:max-content;min-width:100%;margin:0 auto;padding:16px 0 max(45vh,${ISLAND_CLEARANCE_PX + 48}px)}
/* A página é o documento: em cores forçadas ela fica como no original (o papel, o canvas e a camada de texto
   herdam), senão o papel vira a cor de fundo do sistema e a tinta escura do canvas some. As ilhas e o cartão seguem
   as cores do sistema. */
.ut-pdf-page{position:relative;flex:none;background:var(--pdf-paper,#FFFFFF);box-shadow:var(--pdf-shadow,0 1px 2px rgba(0,0,0,.1),0 4px 14px rgba(0,0,0,.08));isolation:isolate;overflow:hidden;forced-color-adjust:none}
.ut-pdf-canvas{position:absolute;inset:0;width:100%;height:100%;display:block}

/* camada de texto do pdf.js (texto transparente por cima do canvas) */
.ut-pdf .textLayer{
  color-scheme:only light;position:absolute;text-align:initial;inset:0;overflow:clip;opacity:1;line-height:1;
  letter-spacing:normal;word-spacing:normal;text-size-adjust:none;forced-color-adjust:none;transform-origin:0 0;
  caret-color:CanvasText;z-index:0;mix-blend-mode:multiply;
  --min-font-size:1;--text-scale-factor:calc(var(--total-scale-factor) * var(--min-font-size));
  --min-font-size-inv:calc(1 / var(--min-font-size));
}
.ut-pdf .textLayer :is(span,br){color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0% 0%;user-select:text}
.ut-pdf .textLayer>:not(.markedContent),.ut-pdf .textLayer .markedContent span:not(.markedContent){
  z-index:1;--font-height:0;font-size:calc(var(--text-scale-factor) * var(--font-height));--scale-x:1;--rotate:0deg;
  transform:rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
}
.ut-pdf .textLayer .markedContent{display:contents}
.ut-pdf .textLayer ::selection{background:rgba(0,0,255,.25);color:transparent}
::highlight(${SENTENCE_HIGHLIGHT}){background-color:${PDF_SENTENCE_COLOR};color:transparent}
::highlight(${WORD_HIGHLIGHT}){background-color:${PDF_WORD_COLOR};color:transparent}

/* Aparência: no PDF saem a fonte, os ranges (tamanho, entrelinha, largura) e o modo foco, que são do texto do
   artigo. O tema e os outros grupos (o painel sólido ou de vidro, por exemplo) ficam. */
.ut-pdf #ut-panel-look>.ut-group:has(.ut-fonts),.ut-pdf #ut-panel-look>.ut-ranges,.ut-pdf #ut-panel-look>.ut-switch{display:none}

/* ---------------------------------------------------------------- "Voltar para a leitura" */
/* Acima das ilhas, no centro da área do texto, no vocabulário delas (preto em qualquer tema). */
.ut-return{
  position:absolute;left:50%;bottom:${ISLAND_CLEARANCE_PX}px;transform:translateX(-50%);z-index:2;
  height:40px;padding:0 18px 0 14px;border-radius:20px;display:flex;align-items:center;gap:8px;white-space:nowrap;
  background:var(--isl-bg);color:var(--isl-text);box-shadow:var(--isl-shadow);font-size:14px;font-weight:600;
}
.ut-return .ut-ico{width:18px;height:18px;color:var(--isl-accent)}
.ut-return:hover{background:var(--isl-raised)}
.ut-root .ut-return:focus-visible{outline-color:var(--isl-accent)}
.ut-root.ut-has-music .ut-return{bottom:${ISLAND_CLEARANCE_PX + MUSIC_ROW_PX}px}

/* ---------------------------------------------------------------- abrindo e erros */
.ut-pdf-status{max-width:520px;margin:30vh auto 0;padding:0 24px;text-align:center;font:15px/1.6 Inter,system-ui,'Segoe UI',sans-serif;color:var(--pdf-muted,#66625B)}
.ut-pdf-dialog{
  border:0;padding:24px;border-radius:20px;max-width:420px;width:calc(100% - 48px);
  background:#0A0A0C;color:#E4E4E7;box-shadow:0 10px 30px rgba(0,0,0,.55),0 0 0 1px #2A2B30;
  font:14px/1.5 Inter,system-ui,'Segoe UI',sans-serif;
}
.ut-pdf-dialog::backdrop{background:rgba(0,0,0,.35)}
.ut-pdf-dialog h2{margin:0 0 8px;font-size:17px;font-weight:600;line-height:1.35}
.ut-pdf-dialog p{margin:0 0 20px;color:#A0A0A8}
.ut-pdf-dialog .ut-pdf-actions{display:flex;flex-direction:column;gap:8px}
.ut-pdf-dialog button{font:inherit;font-size:15px;font-weight:600;height:48px;border:0;border-radius:24px;cursor:pointer}
.ut-pdf-dialog .ut-pdf-primary{background:#8FA8E0;color:#14181F}
.ut-pdf-dialog .ut-pdf-primary:hover{filter:brightness(1.06)}
.ut-pdf-dialog .ut-pdf-secondary{background:#1E1F24;color:#E4E4E7;box-shadow:inset 0 0 0 1px #2A2B30}
.ut-pdf-dialog .ut-pdf-secondary:hover{background:#2A2B30}
.ut-pdf-dialog :focus-visible{outline:2px solid #8FA8E0;outline-offset:2px}
`;
