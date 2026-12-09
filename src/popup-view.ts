// Vista do popup: funções puras sobre o DOM de static/popup.html, testáveis no linkedom. Texto entra
// só por textContent/createTextNode (o título da aba vem do site); nada de innerHTML aqui.
import { NO_ARTICLE } from './core/library.ts';
import { isHttpsUrl } from './core/links.ts';
import { MUSIC_NO_READER } from './core/music-protocol.ts';

export type PopupState = { kind: 'idle' } | { kind: 'busy' } | { kind: 'error'; message: string };

export const OPEN_LABEL = 'Abrir no Undertone';
export const BUSY_LABEL = 'Abrindo…';
export const RETRY_LABEL = 'Tentar de novo';
export const BUSY_HINT = 'Separando o texto do resto do site';
export const NO_ARTICLE_HINT = 'Funciona em páginas de texto longo: notícias, blogs, artigos';

/** Aplica um dos três estados: normal, abrindo (ocupado) e erro. */
export function applyState(doc: Document, state: PopupState): void {
  const main = doc.querySelector('main');
  const button = byId(doc, 'open');
  const error = byId(doc, 'error');
  main?.setAttribute('data-state', state.kind);

  const busy = state.kind === 'busy';
  if (button) {
    (button as HTMLButtonElement).disabled = busy;
    if (busy) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
    setHidden(button.querySelector('.play'), state.kind !== 'idle');
    setHidden(button.querySelector('.spin'), !busy);
    const label = button.querySelector('.label');
    if (label) label.textContent = busy ? BUSY_LABEL : state.kind === 'error' ? RETRY_LABEL : OPEN_LABEL;
  }

  if (error) {
    error.textContent = state.kind === 'error' ? state.message : '';
    setHidden(error, state.kind !== 'error');
  }
  syncChip(doc);

  if (busy) showTextHint(doc, BUSY_HINT);
  else if (state.kind === 'error') {
    const fixed = hintFor(state.message);
    if (fixed === null) showShortcutHint(doc);
    else showTextHint(doc, fixed);
    // O disabled do estado ocupado tirou o foco do botão: devolve para o "Tentar de novo".
    if (button && typeof (button as HTMLElement).focus === 'function') (button as HTMLElement).focus();
  } else showShortcutHint(doc);
}

/** Título da aba no chip "Nesta aba". Vazio ou ausente (ex.: chrome://) esconde o chip. */
export function setTabTitle(doc: Document, title?: string): void {
  const target = byId(doc, 'tab-title');
  if (target) target.textContent = (title ?? '').trim();
  syncChip(doc);
}

/**
 * Atalho real do comando open-reader, como o Chrome o devolve. 'Alt+Shift+U' vira
 * "Atalho <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>U</kbd>"; sem '+' (Mac: '⌥⇧U') vira um <kbd> só;
 * vazio (sem atalho atribuído) esconde a dica.
 */
export function setShortcut(doc: Document, shortcut: string): void {
  const hint = byId(doc, 'hint');
  if (!hint) return;
  hint.setAttribute('data-shortcut', shortcut.trim());
  // Estado ocupado ou erro de "sem artigo" têm dica própria: o atalho espera a volta à dica normal.
  if (!hint.hasAttribute('data-fixed')) showShortcutHint(doc);
}

/** Dica própria de um erro; null quando a dica volta a ser a do atalho. */
export function hintFor(error: string): string | null {
  return error === NO_ARTICLE ? NO_ARTICLE_HINT : null;
}

/** Partes do atalho para os <kbd>. */
export function shortcutKeys(shortcut: string): string[] {
  const text = shortcut.trim();
  if (!text) return [];
  if (!text.includes('+')) return [text];
  return text.split('+').map((k) => k.trim()).filter(Boolean);
}

function showShortcutHint(doc: Document): void {
  const hint = byId(doc, 'hint');
  if (!hint) return;
  hint.removeAttribute('data-fixed');
  hint.textContent = '';
  const keys = shortcutKeys(hint.getAttribute('data-shortcut') ?? '');
  setHidden(hint, keys.length === 0);
  if (keys.length === 0) return;
  hint.append(doc.createTextNode('Atalho '));
  keys.forEach((key, i) => {
    if (i > 0) hint.append(doc.createTextNode(' + '));
    const kbd = doc.createElement('kbd');
    kbd.textContent = key;
    hint.append(kbd);
  });
}

function showTextHint(doc: Document, text: string): void {
  const hint = byId(doc, 'hint');
  if (!hint) return;
  hint.setAttribute('data-fixed', '');
  hint.textContent = text;
  setHidden(hint, false);
}

/** O chip aparece quando há título e o popup não está em erro (no erro, o alerta toma o lugar). */
function syncChip(doc: Document): void {
  const chip = byId(doc, 'chip');
  if (!chip) return;
  const hasTitle = (byId(doc, 'tab-title')?.textContent ?? '') !== '';
  const inError = doc.querySelector('main')?.getAttribute('data-state') === 'error';
  setHidden(chip, !hasTitle || inError);
}

// ---------------------------------------------------------------- música (M1)

export const MUSIC_USE_LABEL = 'Usar esta aba como música';
export const MUSIC_BUSY_LABEL = 'Conectando…';
export const MUSIC_NO_READER_HINT = MUSIC_NO_READER;

/** O que a seção "Música" mostra. */
export interface MusicView {
  /** O site da aba ativa, se ela pode virar a música (http/https e não é o leitor); senão null. */
  here: string | null;
  /** A pessoa clicou em "Usar esta aba como música" e não havia leitor aberto: a dica de abrir um artigo. */
  noReader: boolean;
  /** A aba conectada: o site, o título dela e se é a aba ativa. */
  connected: { site: string; title: string; isHere: boolean } | null;
  /** Conectando. */
  busy: boolean;
  /** Frase do último erro (conectar, desconectar), ou null. */
  error: string | null;
}

/**
 * A seção "Música": some quando não há nada a mostrar (a aba não serve e nada está conectado). Com uma aba
 * conectada, mostra qual é e o "Desconectar". "Usar esta aba como música" aparece quando a aba ativa serve
 * e não é a que já toca, e só fica desabilitada enquanto conecta: sem leitor aberto, o clique é que mostra a
 * dica de abrir um artigo (um botão apagado não diz o que fazer). Texto só por textContent.
 */
export function applyMusic(doc: Document, view: MusicView): void {
  const section = byId(doc, 'music');
  if (!section) return;
  setHidden(section, view.here === null && view.connected === null);

  const now = byId(doc, 'music-now');
  setHidden(now, view.connected === null);
  const site = byId(doc, 'music-now-site');
  const title = byId(doc, 'music-now-title');
  if (site) site.textContent = view.connected?.site ?? '';
  if (title) {
    const t = (view.connected?.title ?? '').trim();
    title.textContent = t;
    setHidden(title, t === '' || t === view.connected?.site);
  }

  const use = byId(doc, 'music-use') as HTMLButtonElement | null;
  const offerHere = view.here !== null && !view.connected?.isHere;
  if (use) {
    setHidden(use, !offerHere);
    use.disabled = view.busy;
    if (view.busy) use.setAttribute('aria-busy', 'true');
    else use.removeAttribute('aria-busy');
    const label = use.querySelector('.label');
    if (label) label.textContent = view.busy ? MUSIC_BUSY_LABEL : MUSIC_USE_LABEL;
  }
  const where = byId(doc, 'music-site');
  if (where) {
    where.textContent = offerHere ? (view.here ?? '') : '';
    setHidden(where, !offerHere);
  }

  const hint = byId(doc, 'music-hint');
  if (hint) {
    const text = view.error ?? (offerHere && view.noReader ? MUSIC_NO_READER_HINT : '');
    hint.textContent = text;
    if (view.error) hint.setAttribute('data-tone', 'error');
    else hint.removeAttribute('data-tone');
    setHidden(hint, text === '');
  }
}

// ---------------------------------------------------------------- rodapé: apoio

export const SUPPORT_LABEL = 'Apoie o Undertone';

/**
 * O link "Apoie o Undertone" do rodapé: aparece com o endereço quando ele é https; com qualquer outra coisa,
 * fica escondido e sem destino. Devolve se ficou à mostra.
 */
export function setSupportLink(doc: Document, url: string): boolean {
  const link = byId(doc, 'support');
  if (!link) return false;
  const ok = isHttpsUrl(url);
  link.setAttribute('href', ok ? url : '#');
  setHidden(link, !ok);
  return ok;
}

function byId(doc: Document, id: string): Element | null {
  return doc.getElementById(id);
}

// Atributo, e não a propriedade `hidden`: vale igual para HTML e para os <svg> dos ícones.
function setHidden(node: Element | null, hidden: boolean): void {
  if (!node) return;
  if (hidden) node.setAttribute('hidden', '');
  else node.removeAttribute('hidden');
}
