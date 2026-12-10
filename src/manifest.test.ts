// O manifesto não cresce sem decisão (CLAUDE.md): permissões fixas, nada exposto a páginas web e um
// comando só. Desde a F7 não há modo sobre a página: sem web_accessible_resources nem "listen-here".
// Desde a voz neural (0.2.0): páginas isoladas (COOP/COEP, para o SharedArrayBuffer do ORT com threads),
// WASM permitido sem abrir eval, Worker só do pacote e nenhuma rede além do próprio pacote.
// Desde a música (M1): `tabCapture` para capturar o som da aba da música, e a permissão de host como
// OPCIONAL (pedida site a site, no clique de conectar) só para pausar e retomar a mídia naquela aba.
// Desde o leitor de PDF: o PDF da web vem da própria aba dele (script posto com o activeTab), sem rede nas páginas
// da extensão; só o PDF do computador é buscado pela página, com `file:` no connect-src (não é rede) e a permissão
// opcional file:///*, pedida no clique de "Ler este PDF".
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const manifest = JSON.parse(readFileSync(new URL('../static/manifest.json', import.meta.url), 'utf8')) as Record<string, unknown>;

test('permissões: exatamente activeTab, scripting, storage e tabCapture; sem host_permissions fixas', () => {
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage', 'tabCapture']);
  assert.equal('host_permissions' in manifest, false);
  assert.equal('optional_permissions' in manifest, false);
});

test('host só opcional: http(s) site a site no clique de conectar a música, e file:///* no clique de ler um PDF do computador', () => {
  assert.deepEqual(manifest.optional_host_permissions, ['https://*/*', 'http://*/*', 'file:///*']);
  const perms = manifest.permissions as string[];
  assert.equal(perms.some((p) => p.includes('://') || p === '<all_urls>'), false, 'host não entra nas permissões fixas');
});

test('nenhum recurso exposto a páginas web e nenhum content script fixo', () => {
  assert.equal('web_accessible_resources' in manifest, false);
  assert.equal('content_scripts' in manifest, false);
  assert.equal('externally_connectable' in manifest, false, 'nenhuma página nem extensão de fora fala com a nossa');
});

test('Chrome 116 no mínimo: o getMediaStreamId com consumerTabId vindo do service worker (M1)', () => {
  assert.equal(manifest.minimum_chrome_version, '116');
});

test('comandos: só open-reader (Alt+Shift+U)', () => {
  const commands = manifest.commands as Record<string, { suggested_key?: { default?: string } }>;
  assert.deepEqual(Object.keys(commands), ['open-reader']);
  assert.equal(commands['open-reader'].suggested_key?.default, 'Alt+Shift+U');
});

test('versão 1.0.0 (primeira publicação na Chrome Web Store)', () => {
  assert.equal(manifest.version, '1.0.0');
});

test('nome, descrição, título e atalho vêm de _locales (en padrão e pt_BR), com descrição de até 132 caracteres', () => {
  assert.equal(manifest.default_locale, 'en');
  assert.equal(manifest.name, '__MSG_extName__');
  assert.equal(manifest.description, '__MSG_extDescription__');
  for (const locale of ['en', 'pt_BR']) {
    const messages = JSON.parse(readFileSync(new URL(`../static/_locales/${locale}/messages.json`, import.meta.url), 'utf8')) as Record<string, { message: string }>;
    for (const key of ['extName', 'extDescription', 'actionTitle', 'cmdOpenReader']) {
      assert.ok(messages[key]?.message, `${locale}: ${key}`);
    }
    assert.equal(messages.extName.message, 'Undertone');
    assert.ok(messages.extDescription.message.length <= 132, `${locale}: descrição curta com ${messages.extDescription.message.length}`);
  }
});

test('isolamento: COOP same-origin e COEP credentialless, exatos', () => {
  assert.deepEqual(manifest.cross_origin_opener_policy, { value: 'same-origin' });
  assert.deepEqual(manifest.cross_origin_embedder_policy, { value: 'credentialless' });
});

test('permissões sem offscreen nem unlimitedStorage', () => {
  const perms = manifest.permissions as string[];
  assert.equal(perms.includes('offscreen'), false);
  assert.equal(perms.includes('unlimitedStorage'), false);
});

const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; object-src 'none'; " +
  "img-src 'self' http: https: data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' file:; " +
  "base-uri 'none'; frame-ancestors 'none'";

test('CSP das páginas: exatamente a combinada', () => {
  const csp = manifest.content_security_policy as Record<string, string>;
  assert.deepEqual(Object.keys(csp), ['extension_pages']);
  assert.equal(csp.extension_pages, CSP);
});

test("CSP: WASM sim, eval e blob: não; worker só do pacote; rede só do pacote (e arquivo local, para o PDF do computador)", () => {
  const directives = new Map(
    (manifest.content_security_policy as Record<string, string>).extension_pages
      .split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values] as const),
  );
  assert.deepEqual(directives.get('script-src'), ["'self'", "'wasm-unsafe-eval'"]);
  assert.deepEqual(directives.get('worker-src'), ["'self'"]);
  assert.deepEqual(directives.get('connect-src'), ["'self'", 'file:']);
  for (const values of directives.values()) {
    assert.equal(values.includes("'unsafe-eval'"), false);
    assert.equal(values.includes('blob:'), false);
  }
});
