// O manifesto não cresce sem decisão (CLAUDE.md): permissões fixas, nada exposto a páginas web e um
// comando só. Desde a F7 não há modo sobre a página: sem web_accessible_resources nem "listen-here".
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const manifest = JSON.parse(readFileSync(new URL('../static/manifest.json', import.meta.url), 'utf8')) as Record<string, unknown>;

test('permissões: exatamente activeTab, scripting e storage; sem host_permissions', () => {
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage']);
  assert.equal('host_permissions' in manifest, false);
  assert.equal('optional_permissions' in manifest, false);
  assert.equal('optional_host_permissions' in manifest, false);
});

test('nenhum recurso exposto a páginas web e nenhum content script fixo', () => {
  assert.equal('web_accessible_resources' in manifest, false);
  assert.equal('content_scripts' in manifest, false);
});

test('comandos: só open-reader (Alt+Shift+U)', () => {
  const commands = manifest.commands as Record<string, { suggested_key?: { default?: string } }>;
  assert.deepEqual(Object.keys(commands), ['open-reader']);
  assert.equal(commands['open-reader'].suggested_key?.default, 'Alt+Shift+U');
});
