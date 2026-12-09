import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { REPO_URL, SUPPORT_URL, hasPlaceholder, isHttpsUrl } from './links.ts';

describe('links', () => {
  test('os dois são https absolutos', () => {
    assert.equal(isHttpsUrl(REPO_URL), true);
    assert.equal(isHttpsUrl(SUPPORT_URL), true);
    assert.equal(new URL(REPO_URL).hostname, 'github.com');
    assert.equal(new URL(SUPPORT_URL).hostname, 'www.buymeacoffee.com');
  });

  test('isHttpsUrl recusa http, javascript:, relativo e usuário na URL', () => {
    for (const bad of ['http://www.buymeacoffee.com/x', 'javascript:alert(1)', '/apoio', '', 'https://a:b@www.buymeacoffee.com/x']) {
      assert.equal(isHttpsUrl(bad), false, bad);
    }
  });

  test('hasPlaceholder acha o marcador e deixa passar um usuário de verdade', () => {
    assert.equal(hasPlaceholder('https://www.buymeacoffee.com/UNDERTONE_BMC_USER'), true);
    assert.equal(hasPlaceholder('https://www.buymeacoffee.com/obelucca'), false);
  });

  test('o package.json aponta para o mesmo repositório', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      homepage?: string; repository?: { url?: string }; bugs?: { url?: string };
    };
    assert.ok(pkg.homepage?.startsWith(REPO_URL), pkg.homepage);
    assert.equal(pkg.repository?.url, `git+${REPO_URL}.git`);
    assert.equal(pkg.bugs?.url, `${REPO_URL}/issues`);
  });
});
