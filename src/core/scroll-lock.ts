// Trava do scroll da página enquanto o overlay está aberto (modo "Ouvir nesta página").
// Fica fora do content.ts para ser testável sem o Chrome: só usa a interface de estilo inline.

/** O pedaço de CSSStyleDeclaration que a trava usa. */
export interface InlineStyle {
  getPropertyValue(prop: string): string;
  getPropertyPriority(prop: string): string;
  setProperty(prop: string, value: string, priority?: string): void;
  removeProperty(prop: string): string;
}

/**
 * Trava pelos longhands, não pelo shorthand: `overflow` é só atalho para `overflow-x` e `overflow-y`,
 * e salvar só ele perdia um `overflow-x:hidden` inline do site ao fechar.
 */
const PROPS = ['overflow-x', 'overflow-y'] as const;
const LOCK_VALUE = 'hidden';
const LOCK_PRIORITY = 'important';

/**
 * Trava o scroll dos estilos dados e devolve a função que destrava (idempotente).
 *
 * Ao destravar, cada propriedade volta ao valor e à prioridade de antes, **mas só se ainda está com o
 * valor da trava**: se o próprio site mudou aquela propriedade com o overlay aberto, a mudança dele
 * fica. Por isso não se guarda o atributo `style` inteiro: restaurá-lo desfaria tudo o que o site
 * tivesse mexido no inline (cor, padding, transform...) enquanto o leitor estava por cima.
 */
export function lockScroll(styles: readonly InlineStyle[]): () => void {
  const saved = styles.map((style) => ({
    style,
    props: PROPS.map((prop) => ({
      prop,
      value: style.getPropertyValue(prop),
      priority: style.getPropertyPriority(prop),
    })),
  }));
  for (const style of styles) {
    for (const prop of PROPS) style.setProperty(prop, LOCK_VALUE, LOCK_PRIORITY);
  }
  let unlocked = false;
  return () => {
    if (unlocked) return;
    unlocked = true;
    for (const { style, props } of saved) {
      for (const { prop, value, priority } of props) {
        const untouched =
          style.getPropertyValue(prop) === LOCK_VALUE && style.getPropertyPriority(prop) === LOCK_PRIORITY;
        if (!untouched) continue;
        if (value) style.setProperty(prop, value, priority);
        else style.removeProperty(prop);
      }
    }
  };
}
