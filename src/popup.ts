// Popup: um botão, "Abrir no Undertone" (num PDF, "Ler este PDF"), que pede ao background para abrir o artigo da aba numa aba
// própria. Mostra o título da aba (o activeTab o libera depois do clique no ícone) e o atalho real
// do comando, lido do Chrome (a pessoa pode ter trocado, ou ele pode ter ficado sem atalho).
//
// Desde a M1, a seção "Música": na aba de um site (Spotify Web, YouTube...), "Usar esta aba como música" manda
// o som dela para o leitor aberto. O clique no ícone é o gesto que o Chrome exige para capturar a aba
// (activeTab), e o clique no botão é o gesto que libera o pedido da permissão daquele site, usada só para
// pausar e retomar a mídia junto com a leitura.
//
// Num PDF (o endereço termina em .pdf, ou o documento da aba é application/pdf), o cartão diz "Nesta aba · PDF" e o
// background abre o leitor de PDF. O PDF do computador precisa do acesso a arquivos (ligado pela pessoa na página da
// extensão) e da permissão file:///*, pedida aqui no clique, que é o gesto que o Chrome exige.
//
// No rodapé, "Apoie o Undertone" abre a página do Buy Me a Coffee numa aba nova e fecha o popup. É só um link:
// a extensão não manda nada para lá.
import { SUPPORT_URL } from './core/links.ts';
import { MUSIC_FAILED, MUSIC_NO_READER, originOf, originPattern, parseMusicStatus, siteName } from './core/music-protocol.ts';
import { FILE_ORIGIN_PATTERN, isFileUrl, isPdfSource, pdfFileName, pdfWhere, tabShowsPdf } from './core/pdf-source.ts';
import type { Message, MessageResult, MusicPopupMessage, MusicSource } from './core/types.ts';
import {
  PDF_PERMISSION_DENIED, applyMusic, applyPdf, applyState, setShortcut, setSupportLink, setTabTitle, type MusicView,
} from './popup-view.ts';

const NO_TAB = 'Não encontrei a aba atual.';
const FAILED = 'Não consegui falar com o Undertone. Tente de novo.';
const COMMAND = 'open-reader';

const openBtn = document.getElementById('open') as HTMLButtonElement | null;
let sending = false;

applyState(document, { kind: 'idle' });
void loadTabTitle();
void loadShortcut();
// O mesmo clique serve para o "Abrir no Undertone", o "Ler este PDF" e o "Tentar de novo".
openBtn?.addEventListener('click', onOpen);
document.getElementById('pdf-ext')?.addEventListener('click', () => {
  chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }).then(() => window.close(), () => {});
});

/** O PDF da aba ativa: o endereço, se é do computador e se a permissão de ler arquivos já está dada. */
let pdfTab: { src: string; file: boolean; granted: boolean } | null = null;

/**
 * SÍNCRONO até o pedido da permissão (o Chrome só pergunta dentro do gesto): no PDF do computador sem ela, pede e só
 * abre se a pessoa deixar.
 */
function onOpen(): void {
  const pdf = pdfTab;
  if (sending || !pdf || !pdf.file || pdf.granted) {
    void open();
    return;
  }
  chrome.permissions
    .request({ origins: [FILE_ORIGIN_PATTERN] })
    .then((granted) => {
      if (!granted) {
        applyState(document, { kind: 'error', message: PDF_PERMISSION_DENIED });
        return;
      }
      pdf.granted = true;
      void open();
    })
    .catch(() => applyState(document, { kind: 'error', message: PDF_PERMISSION_DENIED }));
}

// ---------------------------------------------------------------- apoio

if (setSupportLink(document, SUPPORT_URL)) {
  document.getElementById('support')?.addEventListener('click', (ev) => {
    // chrome.tabs.create (não pede permissão) abre a aba ao lado e o popup fecha; se falhar, o próprio
    // <a target="_blank"> segue o caminho normal.
    ev.preventDefault();
    chrome.tabs.create({ url: SUPPORT_URL }).then(
      () => window.close(),
      () => window.open(SUPPORT_URL, '_blank', 'noopener,noreferrer'),
    );
  });
}

// ---------------------------------------------------------------- música

const music: MusicView = { here: null, noReader: false, connected: null, busy: false, error: null };
/** O background achou leitor aberto (no status). Sem ele, o clique não pede a permissão do site. */
let reader = false;
/** A aba ativa, quando ela serve de música: id, origem e se a permissão do site já está dada. */
let musicTab: { id: number; origin: string; granted: boolean } | null = null;
void loadMusic();
document.getElementById('music-use')?.addEventListener('click', onUseAsMusic);
document.getElementById('music-off')?.addEventListener('click', () => void disconnectMusic());

async function loadMusic(): Promise<void> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const origin = originOf(tab?.url); // a reader.html (chrome-extension:) e o chrome:// não servem
    if (tab?.id !== undefined && origin) {
      let granted = false;
      try {
        granted = await chrome.permissions.contains({ origins: [originPattern(origin)] });
      } catch {
        granted = false;
      }
      musicTab = { id: tab.id, origin, granted };
      music.here = siteName(origin);
    }
    const status = parseMusicStatus(await chrome.runtime.sendMessage({ type: 'music-status' } satisfies MusicPopupMessage));
    reader = status.reader;
    music.connected = status.music ? connectedView(status.music) : null;
  } catch {
    // background fora do ar: a seção fica como está (o clique tenta de novo e mostra o erro)
  }
  applyMusic(document, music);
}

function connectedView(src: MusicSource): MusicView['connected'] {
  return { site: siteName(src.origin), title: src.title, isHere: musicTab?.id === src.tabId };
}

/**
 * SÍNCRONO até o pedido da permissão: o Chrome só mostra o pedido dentro do gesto. A conexão vai junto, sem
 * esperar a resposta: negar a permissão não impede a música (só a pausa cai no plano B), e o pedido pode
 * fechar o popup antes de ele ver a resposta; o background termina sozinho.
 * Sem leitor no status, não pede a permissão (seria pedir à toa) e pergunta ao background mesmo assim: ele
 * procura os leitores de novo e, sem nenhum, a resposta vira a dica de abrir um artigo.
 */
function onUseAsMusic(): void {
  const tab = musicTab;
  if (!tab || music.busy) return;
  if (reader && !tab.granted) {
    chrome.permissions
      .request({ origins: [originPattern(tab.origin)] })
      .then((granted) => {
        tab.granted = granted;
      })
      .catch(() => {});
  }
  void connectMusic(tab.id);
}

async function connectMusic(tabId: number): Promise<void> {
  music.busy = true;
  music.error = null;
  music.noReader = false;
  applyMusic(document, music);
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'music-connect', tabId } satisfies MusicPopupMessage)) as unknown;
    const r = res as { ok?: unknown; music?: unknown; error?: unknown } | null;
    if (r && r.ok === true) {
      const status = parseMusicStatus({ ok: true, reader: true, music: r.music });
      music.connected = status.music ? connectedView(status.music) : null;
      reader = true;
    } else if (r && r.error === MUSIC_NO_READER) {
      music.noReader = true;
      reader = false;
    } else {
      music.error = r && typeof r.error === 'string' && r.error ? r.error : MUSIC_FAILED;
    }
  } catch (err) {
    if (!isClosedPort(err)) music.error = MUSIC_FAILED;
  } finally {
    music.busy = false;
  }
  applyMusic(document, music);
}

async function disconnectMusic(): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ type: 'music-disconnect' } satisfies MusicPopupMessage);
    music.connected = null;
    music.error = null;
  } catch {
    music.error = MUSIC_FAILED;
  }
  applyMusic(document, music);
  const use = document.getElementById('music-use') as HTMLButtonElement | null;
  if (use && !use.hidden && typeof use.focus === 'function') use.focus(); // o "Desconectar" sumiu com o foco
}

async function loadTabTitle(): Promise<void> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    setTabTitle(document, tab?.title);
    const url = tab?.url;
    if (tab?.id === undefined || !isPdfSource(url)) return;
    if (!tabShowsPdf(url, await documentType(tab.id))) return;
    const file = isFileUrl(url);
    const access = file ? await chrome.extension.isAllowedFileSchemeAccess().catch(() => false) : true;
    const granted = file ? await chrome.permissions.contains({ origins: [FILE_ORIGIN_PATTERN] }).catch(() => false) : true;
    pdfTab = { src: url, file, granted };
    applyPdf(document, { name: pdfFileName(url), where: pdfWhere(url), needsFileAccess: file && !access, asksPermission: !granted });
  } catch {
    setTabTitle(document);
  }
}

/** O tipo do documento da aba (o leitor do Chrome mostra o PDF em application/pdf), ou null se o script não roda. */
async function documentType(tabId: number): Promise<string | null> {
  try {
    const [first] = await chrome.scripting.executeScript({ target: { tabId }, func: () => document.contentType });
    return typeof first?.result === 'string' ? first.result : null;
  } catch {
    return null;
  }
}

async function loadShortcut(): Promise<void> {
  try {
    const commands = await chrome.commands.getAll();
    setShortcut(document, commands.find((c) => c.name === COMMAND)?.shortcut ?? '');
  } catch {
    setShortcut(document, '');
  }
}

async function open(): Promise<void> {
  if (sending) return;
  sending = true;
  applyState(document, { kind: 'busy' });
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) {
      applyState(document, { kind: 'error', message: NO_TAB });
      return;
    }
    const msg: Message = { type: COMMAND, tabId: tab.id };
    let res: MessageResult;
    try {
      res = (await chrome.runtime.sendMessage(msg)) as MessageResult;
    } catch (err) {
      // A aba nova tira o foco e o popup pode fechar antes da resposta: o canal cai e a
      // rejeição chega a um popup que já está indo embora. Não é erro para mostrar.
      if (isClosedPort(err)) applyState(document, { kind: 'idle' });
      else applyState(document, { kind: 'error', message: FAILED });
      return;
    }
    if (res && res.ok === true) {
      window.close();
      return;
    }
    const message = res && typeof res.error === 'string' && res.error ? res.error : FAILED;
    applyState(document, { kind: 'error', message });
  } catch {
    applyState(document, { kind: 'error', message: FAILED });
  } finally {
    sending = false;
  }
}

function isClosedPort(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /port closed|Receiving end/i.test(text);
}
