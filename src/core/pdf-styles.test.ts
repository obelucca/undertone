import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseHTML } from 'linkedom';
import { PDF_CSS } from './pdf-styles.ts';

test('Aparência no PDF: some só a fonte, os ranges e o modo foco; o tema e os outros grupos (o Painel) ficam', () => {
  // A aba Aparência como o app.ts monta (tema, fonte, ranges, modo foco), com um grupo a mais depois do tema, como o
  // "Painel" (Sólido/Vidro) da branch vidro.
  const { document } = parseHTML(`<!doctype html><html><body><div class="ut-root ut-pdf">
    <section id="ut-panel-look">
      <div class="ut-group" id="tema"><div class="ut-themes"></div></div>
      <div class="ut-group" id="painel"><div class="ut-sec">Painel</div></div>
      <div class="ut-group" id="fonte"><div class="ut-fonts"></div></div>
      <div class="ut-ranges" id="ranges"></div>
      <button class="ut-switch" id="foco"></button>
    </section></div></body></html>`);
  const rule = /([^{}]*#ut-panel-look[^{}]*)\{display:none\}/.exec(PDF_CSS);
  assert.ok(rule, 'a regra que esconde parte da Aparência');
  const hidden = [...document.querySelectorAll(rule[1].replace(/\/\*[\s\S]*?\*\//g, '').trim())].map((e) => e.id).sort();
  assert.deepEqual(hidden, ['foco', 'fonte', 'ranges']);
});

test('cores forçadas: a página do PDF fica como no original; as ilhas e o cartão seguem o sistema', () => {
  const css = PDF_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const page = rules.find((r) => r.sel === '.ut-pdf-page');
  assert.match(page?.body ?? '', /forced-color-adjust:none/, 'o papel, o canvas e a camada de texto herdam');
  const off = rules.filter((r) => /forced-color-adjust:none/.test(r.body)).map((r) => r.sel);
  for (const sel of off) assert.doesNotMatch(sel, /ut-island|ut-isl|ut-drawer|ut-return|ut-header|ut-pdf-bar/, sel);
});
