// Popup: dois botões que pedem ao background para abrir o leitor (aba própria ou por cima do site).
import type { Message, MessageResult } from './core/types.ts';

const NO_TAB = 'Não encontrei a aba atual.';
const FAILED = 'Não consegui falar com o Undertone. Tente de novo.';

const openBtn = document.getElementById('open') as HTMLButtonElement | null;
const hereBtn = document.getElementById('here') as HTMLButtonElement | null;
const errorEl = document.getElementById('error');

openBtn?.addEventListener('click', () => void send('open-reader'));
hereBtn?.addEventListener('click', () => void send('listen-here'));

async function send(type: 'open-reader' | 'listen-here'): Promise<void> {
  setBusy(true);
  showError(null);
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) {
      showError(NO_TAB);
      return;
    }
    const msg: Message = { type, tabId: tab.id };
    let res: MessageResult;
    try {
      res = (await chrome.runtime.sendMessage(msg)) as MessageResult;
    } catch (err) {
      // A aba nova tira o foco e o popup pode fechar antes da resposta: o canal cai e a
      // rejeição chega a um popup que já está indo embora. Não é erro para mostrar.
      if (isClosedPort(err)) return;
      showError(FAILED);
      return;
    }
    if (res && res.ok === true) {
      window.close();
      return;
    }
    showError(res && typeof res.error === 'string' && res.error ? res.error : FAILED);
  } finally {
    setBusy(false);
  }
}

function isClosedPort(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /port closed|Receiving end/i.test(text);
}

function setBusy(busy: boolean): void {
  if (openBtn) openBtn.disabled = busy;
  if (hereBtn) hereBtn.disabled = busy;
}

function showError(message: string | null): void {
  if (!errorEl) return;
  errorEl.textContent = message ?? '';
  errorEl.hidden = message === null;
}
