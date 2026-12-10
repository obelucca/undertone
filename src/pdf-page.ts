// pdf.html?src=<url do PDF>&tab=<aba do PDF>: o leitor de PDF numa aba própria.
// Pega os bytes (da aba do PDF, ou do disco no file://: ver core/pdf-source.ts), abre no pdf.js com o worker do
// próprio pacote, monta o modelo de leitura a partir do texto das páginas (core/pdf-model.ts) e põe a tela do
// leitor (core/app.ts) sobre a superfície do PDF (core/pdf-view.ts). A música chega como no leitor de artigos.
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { mountSurface } from './core/app.ts';
import { AudioOut } from './core/audio-out.ts';
import { el } from './core/dom.ts';
import { PDF_THEME } from './core/pdf-layout.ts';
import { buildPdfModel, lacksText, type PdfPageText } from './core/pdf-model.ts';
import {
  PdfLoadFailure, loadPdfBytes, parsePdfPageParams, pdfFileName, type PdfLoadError, type PdfSourceApi,
} from './core/pdf-source.ts';
import { PDF_CSS } from './core/pdf-styles.ts';
import { OPEN_ORIGINAL_LABEL, pdfSurface, type ItemGeom, type PdfPageData } from './core/pdf-view.ts';
import { loadSettings } from './core/settings.ts';
import { startMusic } from './reader-music.ts';

/** O worker do pdf.js, do próprio pacote (build.mjs copia o legacy/build/pdf.worker.min.mjs). */
export const PDF_WORKER = 'pdfjs/pdf.worker.min.mjs';

interface DialogText {
  title: string;
  text: string;
}

export const NO_TEXT: DialogText = {
  title: 'Este PDF não tem texto para ler',
  text: 'As páginas são imagens, como num documento digitalizado. O Undertone só lê PDFs com texto que dá para selecionar.',
};
export const PASSWORD: DialogText = {
  title: 'Este PDF está protegido por senha',
  text: 'O Undertone ainda não abre PDFs com senha. No leitor do Chrome você digita a senha e lê normalmente.',
};
export const LOAD_ERRORS: Record<PdfLoadError | 'invalid' | 'address', DialogText> = {
  network: { title: 'Não consegui baixar este PDF', text: 'A conexão falhou no meio do caminho. Tente de novo, ou abra no leitor do Chrome.' },
  // O Undertone busca o PDF de novo no site: um PDF que veio de um formulário ou de um link que só vale uma vez não volta.
  http: {
    title: 'Não consegui baixar este PDF',
    text: 'O site não entregou o arquivo de novo (alguns PDFs só abrem uma vez). Leia no leitor do Chrome, ou baixe o PDF e abra o arquivo baixado no Chrome.',
  },
  tab: { title: 'Não consegui pegar o PDF', text: 'Volte para a aba do PDF e clique de novo em “Ler este PDF” no Undertone.' },
  'too-big': { title: 'Este PDF é grande demais', text: 'O Undertone abre PDFs de até 100 MB. No leitor do Chrome ele abre normalmente.' },
  file: {
    title: 'Não consegui abrir este arquivo',
    text: 'Confira se “Permitir acesso a URLs de arquivo” está ligado na página do Undertone no Chrome e tente de novo.',
  },
  invalid: {
    title: 'Não consegui abrir este PDF',
    text: 'O arquivo parece estar corrompido, ou o site não entregou o PDF de novo. Leia no leitor do Chrome, ou baixe o PDF e abra o arquivo baixado no Chrome.',
  },
  address: { title: 'Não encontrei o PDF', text: 'Abra o PDF no Chrome e clique em “Ler este PDF” no Undertone.' },
};

const app = document.getElementById('app');
if (app) void start(app);

async function start(app: HTMLElement): Promise<void> {
  const style = document.createElement('style');
  style.textContent = PDF_CSS;
  document.head.appendChild(style);
  const settings = await loadSettings().catch(() => null);
  const theme = PDF_THEME[settings?.theme ?? 'papel'] ?? PDF_THEME.papel;
  document.body.style.background = theme.bg;
  document.body.style.setProperty('--pdf-muted', settings?.theme === 'noite' ? '#A0A0A8' : '#56524B');

  const params = parsePdfPageParams(location.search);
  if (!params) {
    showDialog(app, LOAD_ERRORS.address, null);
    return;
  }
  const { src, tabId } = params;
  const name = pdfFileName(src);
  document.title = `${name} · Undertone`;
  const status = el(document, 'p', { class: 'ut-pdf-status', role: 'status' }, 'Abrindo o PDF…');
  app.replaceChildren(status);

  let bytes: Uint8Array;
  try {
    bytes = await loadPdfBytes(src, tabId, chromeSource());
  } catch (err) {
    showDialog(app, LOAD_ERRORS[err instanceof PdfLoadFailure ? err.reason : 'network'], src);
    return;
  }

  GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(PDF_WORKER);
  let pdfDoc: PDFDocumentProxy;
  const loading = getDocument({ data: bytes, useSystemFonts: true, stopAtErrors: false });
  try {
    // Sem rede: os bytes já vieram; sem fontes padrão, CMaps nem WASM de fora (o pdf.js usa as do sistema). O pdf.js 6
    // não tem mais o isEvalSupported: ele não gera código em tempo de execução, e a CSP (sem 'unsafe-eval') garante.
    pdfDoc = await loading.promise;
  } catch (err) {
    const passwordy = (err as { name?: string } | null)?.name === 'PasswordException';
    void loading.destroy();
    showDialog(app, passwordy ? PASSWORD : LOAD_ERRORS.invalid, src);
    return;
  }

  const pages: PdfPageData[] = [];
  const texts: PdfPageText[] = [];
  try {
    await readPages(pdfDoc, status, pages, texts);
  } catch {
    void loading.destroy();
    showDialog(app, LOAD_ERRORS.invalid, src);
    return;
  }

  const lang = await pdfLanguage(pdfDoc);
  const pdf = buildPdfModel(texts, lang);
  if (lacksText(pdf, pages.length)) {
    void loading.destroy();
    showDialog(app, NO_TEXT, src);
    return;
  }

  const out = new AudioOut();
  const music = await startMusic(out);
  app.replaceChildren();
  document.body.style.removeProperty('background');
  await mountSurface(app, pdfSurface({ src, name, pages, pdf, openOriginal: () => openOriginal(src) }), {
    audioOut: out,
    music: music ?? undefined,
  });
  window.addEventListener('pagehide', () => void loading.destroy());
}

/** O texto e a geometria de cada página, na ordem. */
async function readPages(pdfDoc: PDFDocumentProxy, status: HTMLElement, pages: PdfPageData[], texts: PdfPageText[]): Promise<void> {
  for (let n = 1; n <= pdfDoc.numPages; n++) {
    if (n === 1 || n % 5 === 0) status.textContent = `Lendo o PDF… página ${n} de ${pdfDoc.numPages}`;
    const proxy = await pdfDoc.getPage(n);
    const text = await proxy.getTextContent();
    const [vx, vy, vx1, vy1] = proxy.view;
    const geom: ItemGeom[] = [];
    const items: PdfPageText['items'] = [];
    // Só os itens com texto, na ordem: é a mesma conta da camada de texto do pdf.js (um span por item com str).
    for (const it of text.items) {
      if (!('str' in it)) continue;
      const [, , c, d, e, f] = it.transform as number[];
      const h = Math.hypot(c, d) || it.height;
      geom.push({ x: e, y: f, w: it.width, h, len: it.str.length });
      items.push({ str: it.str, x: e - vx, y: f - vy, w: it.width, h, eol: it.hasEOL });
    }
    const base = proxy.getViewport({ scale: 1 });
    pages.push({ proxy, widthPt: base.width, heightPt: base.height, text, geom });
    texts.push({ width: vx1 - vx, height: vy1 - vy, items });
    proxy.cleanup();
  }
}

/** O idioma que o PDF declara (o /Lang do catálogo, que o pdf.js dá como info.Language), ou inglês. */
async function pdfLanguage(pdfDoc: PDFDocumentProxy): Promise<string> {
  try {
    const meta = await pdfDoc.getMetadata();
    const lang = (meta.info as { Language?: unknown } | undefined)?.Language;
    return typeof lang === 'string' && lang.trim() ? lang.trim() : 'en';
  } catch {
    return 'en';
  }
}

function chromeSource(): PdfSourceApi {
  return {
    async run(tabId, func, args) {
      const [first] = await chrome.scripting.executeScript({
        target: { tabId },
        func: func as (...a: unknown[]) => unknown,
        args,
      } as chrome.scripting.ScriptInjection<unknown[], unknown>);
      return (first?.result ?? null) as never;
    },
    fetch: (url) => fetch(url),
  };
}

/** A aba do leitor volta para o endereço do PDF (o leitor do Chrome). */
function openOriginal(src: string): void {
  void chrome.tabs.getCurrent().then((tab) => {
    if (tab?.id !== undefined) return chrome.tabs.update(tab.id, { url: src });
    location.href = src;
    return undefined;
  }).catch(() => {
    location.href = src;
  });
}

function closeTab(): void {
  void chrome.tabs.getCurrent().then((tab) => {
    if (tab?.id !== undefined) return chrome.tabs.remove(tab.id);
    window.close();
    return undefined;
  }).catch(() => window.close());
}

/**
 * Diálogo de erro, no vocabulário das ilhas: título, explicação, "Abrir no leitor do Chrome" (principal, quando há
 * o endereço) e "Fechar" (fecha a aba). Só texto constante; o endereço só vai para o chrome.tabs.update.
 */
function showDialog(app: HTMLElement, msg: DialogText, src: string | null): void {
  const dialog = el(document, 'dialog', { class: 'ut-pdf-dialog', 'aria-labelledby': 'ut-pdf-dialog-title', 'aria-describedby': 'ut-pdf-dialog-text' });
  const primary = src ? el(document, 'button', { type: 'button', class: 'ut-pdf-primary' }, OPEN_ORIGINAL_LABEL) : null;
  const close = el(document, 'button', { type: 'button', class: src ? 'ut-pdf-secondary' : 'ut-pdf-primary' }, 'Fechar');
  primary?.addEventListener('click', () => openOriginal(src ?? ''));
  close.addEventListener('click', closeTab);
  dialog.append(
    el(document, 'h2', { id: 'ut-pdf-dialog-title' }, msg.title),
    el(document, 'p', { id: 'ut-pdf-dialog-text' }, msg.text),
    el(document, 'div', { class: 'ut-pdf-actions' }, primary, close),
  );
  // O Esc do diálogo modal fecharia só o diálogo e deixaria a aba vazia: ele fecha a aba, como o "Fechar".
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeTab();
  });
  app.replaceChildren(dialog);
  dialog.showModal();
}
