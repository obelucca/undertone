// Vista do popup: funções puras sobre o DOM de static/popup.html, testáveis no linkedom. Texto entra
// só por textContent/createTextNode (o título da aba vem do site); nada de innerHTML aqui.
import { NO_ARTICLE } from './core/library.ts';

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

function byId(doc: Document, id: string): Element | null {
  return doc.getElementById(id);
}

// Atributo, e não a propriedade `hidden`: vale igual para HTML e para os <svg> dos ícones.
function setHidden(node: Element | null, hidden: boolean): void {
  if (!node) return;
  if (hidden) node.setAttribute('hidden', '');
  else node.removeAttribute('hidden');
}
