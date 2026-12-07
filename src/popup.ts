// Popup: um botão, "Abrir no Undertone", que pede ao background para abrir o artigo da aba numa aba
// própria. Mostra o título da aba (o activeTab o libera depois do clique no ícone) e o atalho real
// do comando, lido do Chrome (a pessoa pode ter trocado, ou ele pode ter ficado sem atalho).
import type { Message, MessageResult } from './core/types.ts';
import { applyState, setShortcut, setTabTitle } from './popup-view.ts';

const NO_TAB = 'Não encontrei a aba atual.';
const FAILED = 'Não consegui falar com o Undertone. Tente de novo.';
const COMMAND = 'open-reader';

const openBtn = document.getElementById('open') as HTMLButtonElement | null;
let sending = false;

applyState(document, { kind: 'idle' });
void loadTabTitle();
void loadShortcut();
// O mesmo clique serve para o "Abrir no Undertone" e para o "Tentar de novo".
openBtn?.addEventListener('click', () => void open());

async function loadTabTitle(): Promise<void> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    setTabTitle(document, tab?.title);
  } catch {
    setTabTitle(document);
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
