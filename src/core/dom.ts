// Ajudantes de DOM do leitor. Texto entra só por createTextNode; atributo, só por setAttribute.
// O único innerHTML é o de `icon()`, que aceita apenas o NOME de um ícone constante de icons.ts.
import { ICONS, type IconName } from './icons.ts';

export type AttrValue = string | number | boolean | null | undefined;
export type Attrs = Record<string, AttrValue>;
export type Child = Node | string | null | undefined | false;

/**
 * Cria um elemento. Atributo com valor null/undefined/false sai; true vira atributo vazio
 * (para ARIA use as strings 'true'/'false'). `style` e `on*` são recusados: estilo dinâmico vai
 * por style.setProperty (CSP do site) e evento por addEventListener.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs?: Attrs | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (attrs) {
    for (const [name, value] of Object.entries(attrs)) {
      const lower = name.toLowerCase();
      if (lower === 'style' || lower.startsWith('on')) throw new Error(`atributo proibido em el(): ${name}`);
      if (value === null || value === undefined || value === false) continue;
      node.setAttribute(name, value === true ? '' : String(value));
    }
  }
  append(node, ...children);
  return node;
}

export function append(parent: Node, ...children: Child[]): void {
  const doc = parent.ownerDocument ?? (parent as Document);
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    parent.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
  }
}

/** `<span class="ut-ico">` com o SVG constante do ícone. */
export function icon(doc: Document, name: IconName, extraClass?: string): HTMLSpanElement {
  const span = doc.createElement('span');
  span.className = extraClass ? `ut-ico ${extraClass}` : 'ut-ico';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = ICONS[name];
  return span;
}

/** Troca o ícone de um span criado por icon(). */
export function setIcon(span: HTMLElement, name: IconName): void {
  span.innerHTML = ICONS[name];
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Elemento SVG (o anel de progresso das ilhas). Mesmas regras de el(): atributo por setAttribute,
 * sem `style` nem `on*`, filhos só elementos SVG.
 */
export function svgEl(doc: Document, tag: 'svg' | 'circle', attrs?: Attrs | null, ...children: SVGElement[]): SVGElement {
  const node = doc.createElementNS(SVG_NS, tag) as SVGElement;
  if (attrs) {
    for (const [name, value] of Object.entries(attrs)) {
      const lower = name.toLowerCase();
      if (lower === 'style' || lower.startsWith('on')) throw new Error(`atributo proibido em svgEl(): ${name}`);
      if (value === null || value === undefined || value === false) continue;
      node.setAttribute(name, value === true ? '' : String(value));
    }
  }
  for (const c of children) node.appendChild(c);
  return node;
}
