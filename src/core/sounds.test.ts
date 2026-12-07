import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fetchSoundBytes, FILE_RMS_DBFS, LOUDNESS_TRIM, SoundLoader, soundPath, SOUNDS } from './sounds.ts';
import type { SoundStatus } from './sounds.ts';
import type { SoundId } from './types.ts';

test('SOUNDS: os seis sons reais, na ordem e com os nomes da tela', () => {
  assert.deepEqual(SOUNDS.map((s) => [s.id, s.name]), [
    ['chuva', 'Chuva'], ['lareira', 'Lareira'], ['ondas', 'Ondas'],
    ['vento', 'Vento'], ['riacho', 'Riacho'], ['floresta', 'Floresta'],
  ]);
  assert.deepEqual(Object.keys(LOUDNESS_TRIM).sort(), SOUNDS.map((s) => s.id).sort());
  for (const s of SOUNDS) assert.equal(LOUDNESS_TRIM[s.id], 1, 'trim começa em 1,0');
  assert.equal(FILE_RMS_DBFS, -26);
});

test('cada som tem o seu .opus em assets/sounds e crédito no SOUNDS.md', () => {
  const credits = readFileSync('assets/sounds/SOUNDS.md', 'utf8');
  for (const s of SOUNDS) {
    assert.equal(soundPath(s.id), `sounds/${s.id}.opus`);
    assert.ok(existsSync(`assets/${soundPath(s.id)}`), `falta assets/sounds/${s.id}.opus`);
    assert.match(credits, new RegExp('`' + s.id + '\\.opus`.*CC0'), `crédito de ${s.id}`);
  }
});

test('fetchSoundBytes fora da extensão rejeita (não chama fetch)', async () => {
  await assert.rejects(fetchSoundBytes('chuva'));
});

// ---- carregador com busca e decodificador falsos
const fakeBuffer = (id: string) => ({ id, duration: 60 }) as unknown as AudioBuffer;

function harness(fail: Partial<Record<SoundId, 'fetch' | 'decode'>> = {}) {
  const fetched: string[] = [];
  const decoded: string[] = [];
  const statuses: string[] = [];
  const loader = new SoundLoader({
    fetchBytes: async (id) => {
      fetched.push(id);
      if (fail[id] === 'fetch') throw new Error('404');
      return new TextEncoder().encode(id).buffer as ArrayBuffer;
    },
    decode: async (bytes) => {
      const id = new TextDecoder().decode(bytes);
      decoded.push(id);
      if (fail[id as SoundId] === 'decode') throw new Error('EncodingError');
      return fakeBuffer(id);
    },
    onStatus: (id, st: SoundStatus) => statuses.push(`${id}:${st}`),
  });
  return { loader, fetched, decoded, statuses };
}

test('SoundLoader: busca e decodifica uma vez; pedidos simultâneos e repetidos usam o cache', async () => {
  const { loader, fetched, decoded, statuses } = harness();
  assert.equal(loader.status('chuva'), 'idle');
  const a = loader.load('chuva');
  const b = loader.load('chuva');
  assert.equal(loader.status('chuva'), 'loading');
  assert.equal(a, b, 'a mesma promessa durante a carga');
  const buf = await a;
  assert.equal((buf as unknown as { id: string }).id, 'chuva');
  assert.equal(loader.status('chuva'), 'ready');
  assert.equal(loader.get('chuva'), buf);
  assert.equal(await loader.load('chuva'), buf);
  assert.deepEqual(fetched, ['chuva']);
  assert.deepEqual(decoded, ['chuva']);
  assert.deepEqual(statuses, ['chuva:loading', 'chuva:ready']);
  assert.equal(loader.get('ondas'), null);
});

test('SoundLoader: erro de busca ou de decodificação vira indisponível, sem rejeitar', async () => {
  const { loader, statuses } = harness({ vento: 'fetch', riacho: 'decode' });
  const [v, r, f] = await Promise.all([loader.load('vento'), loader.load('riacho'), loader.load('floresta')]);
  assert.equal(v, null);
  assert.equal(r, null);
  assert.ok(f);
  assert.equal(loader.status('vento'), 'error');
  assert.equal(loader.status('riacho'), 'error');
  assert.equal(loader.status('floresta'), 'ready', 'um som quebrado não derruba os outros');
  assert.ok(statuses.includes('vento:error'));
  assert.ok(statuses.includes('riacho:error'));
});

test('SoundLoader: pedir de novo depois do erro tenta outra vez', async () => {
  const fail: Partial<Record<SoundId, 'fetch'>> = { lareira: 'fetch' };
  const { loader, fetched } = harness(fail);
  assert.equal(await loader.load('lareira'), null);
  delete fail.lareira;
  assert.ok(await loader.load('lareira'));
  assert.equal(loader.status('lareira'), 'ready');
  assert.deepEqual(fetched, ['lareira', 'lareira']);
});

test('SoundLoader: dispose descarta a carga em andamento e o cache', async () => {
  const { loader, statuses } = harness();
  const p = loader.load('ondas');
  loader.dispose();
  assert.equal(await p, null);
  assert.equal(loader.get('ondas'), null);
  assert.equal(await loader.load('ondas'), null, 'depois do dispose não carrega mais');
  assert.deepEqual(statuses, ['ondas:loading'], 'sem aviso depois de fechado');
});

test('SoundLoader: forget solta o buffer (volta a idle) e o próximo load busca de novo', async () => {
  const { loader, fetched, statuses } = harness();
  await loader.load('vento');
  loader.forget('vento');
  assert.equal(loader.status('vento'), 'idle');
  assert.equal(loader.get('vento'), null);
  loader.forget('vento'); // de novo: nada a avisar
  assert.deepEqual(statuses, ['vento:loading', 'vento:ready', 'vento:idle']);
  assert.ok(await loader.load('vento'));
  assert.deepEqual(fetched, ['vento', 'vento']);
});
