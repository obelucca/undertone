// STUB do P0 — o pacote P4a (tela) substitui o corpo. Os tipos exportados são finais (o P4b usa).
import type { Article, MessageResult } from './types.ts';

export type ReaderMode = 'overlay' | 'tab';

export interface ReaderOptions {
  mode: ReaderMode;
  /** × ou Esc no overlay. O app já se destruiu antes de chamar. */
  onClose?: () => void;
  /**
   * Presente => botão "Abrir no Undertone" no cabeçalho. O app grava a posição pendente ANTES de
   * chamar (para a aba nova abrir na palavra certa). Erro devolvido vira aviso na tela.
   */
  onOpenExternal?: () => Promise<MessageResult>;
}

export interface ReaderHandle {
  /** Para voz e som, tira listeners, grava a posição e limpa o DOM. */
  destroy(): void;
}

export async function mountReader(host: HTMLElement | ShadowRoot, article: Article, _options: ReaderOptions): Promise<ReaderHandle> {
  const h1 = document.createElement('h1');
  h1.textContent = article.title;
  host.appendChild(h1);
  return { destroy: () => h1.remove() };
}
