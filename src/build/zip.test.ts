import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { crc32, inflateRawSync } from 'node:zlib';
import {
  METHOD_DEFLATE, METHOD_STORE, checkVersions, isSafeZipName, listFiles, packageFileName, packageSources, writeZip,
  type ZipSource,
} from './zip.ts';

// ---------------------------------------------------------------- leitor de ZIP do teste
// Feito à parte do gravador, pela especificação (APPNOTE): acha o EOCD, percorre o diretório central e,
// para cada entrada, confere o cabeçalho local, descomprime e confere o CRC.

interface ReadEntry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  csize: number;
  data: Buffer;
}

function readZip(zip: Buffer): ReadEntry[] {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.ok(eocd >= 0, 'EOCD não encontrado');
  const count = zip.readUInt16LE(eocd + 10);
  assert.equal(zip.readUInt16LE(eocd + 8), count, 'entradas neste disco = total');
  const cdSize = zip.readUInt32LE(eocd + 12);
  const cdOffset = zip.readUInt32LE(eocd + 16);
  assert.equal(cdOffset + cdSize, eocd, 'o diretório central acaba onde começa o EOCD');

  const out: ReadEntry[] = [];
  let p = cdOffset;
  for (let k = 0; k < count; k++) {
    assert.equal(zip.readUInt32LE(p), 0x02014b50, 'assinatura do diretório central');
    const flags = zip.readUInt16LE(p + 8);
    const method = zip.readUInt16LE(p + 10);
    const crc = zip.readUInt32LE(p + 16);
    const csize = zip.readUInt32LE(p + 20);
    const usize = zip.readUInt32LE(p + 24);
    const nlen = zip.readUInt16LE(p + 28);
    const xlen = zip.readUInt16LE(p + 30);
    const clen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.subarray(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + xlen + clen;

    assert.equal(zip.readUInt32LE(local), 0x04034b50, `assinatura local de ${name}`);
    assert.equal(zip.readUInt16LE(local + 8), method, `método local de ${name}`);
    assert.equal(zip.readUInt32LE(local + 14), crc, `CRC local de ${name}`);
    assert.equal(zip.readUInt32LE(local + 18), csize, `tamanho comprimido local de ${name}`);
    assert.equal(zip.readUInt32LE(local + 22), usize, `tamanho local de ${name}`);
    const lnlen = zip.readUInt16LE(local + 26);
    const lxlen = zip.readUInt16LE(local + 28);
    assert.equal(zip.subarray(local + 30, local + 30 + lnlen).toString('utf8'), name, 'nome local = nome central');
    const start = local + 30 + lnlen + lxlen;
    const raw = zip.subarray(start, start + csize);
    const data = method === METHOD_DEFLATE ? inflateRawSync(raw) : Buffer.from(raw);
    assert.ok(method === METHOD_DEFLATE || method === METHOD_STORE, `método conhecido em ${name}`);
    assert.equal(data.length, usize, `tamanho descomprimido de ${name}`);
    assert.equal(crc32(data), crc, `CRC de ${name}`);
    out.push({ name, method, flags, crc, csize, data });
  }
  assert.equal(p, cdOffset + cdSize, 'o diretório central tem o tamanho declarado');
  return out;
}

/** bsdtar, que lê ZIP: o do Windows (System32) ou um `bsdtar` no PATH. O `tar` do Git Bash é GNU e não lê. */
function bsdtar(): string | null {
  if (process.platform === 'win32') {
    const sys = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    return existsSync(sys) ? sys : null;
  }
  try {
    execFileSync('bsdtar', ['--version'], { stdio: 'ignore' });
    return 'bsdtar';
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- testes

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'undertone-zip-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function file(rel: string, content: Buffer | string): ZipSource {
  const path = join(dir, 'src', ...rel.split('/'));
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  return { name: rel, path };
}

describe('writeZip', () => {
  test('lê de volta: nomes, ordem, CRC e conteúdo; texto vai com deflate, aleatório vai guardado', () => {
    const text = 'Undertone '.repeat(5000);
    const noise = randomBytes(64 * 1024);
    const sources = [
      file('manifest.json', '{"manifest_version":3,"version":"9.9.9"}'),
      file('fonts/LICENSE-literata.txt', text),
      file('models/ruido.bin', noise),
      file('vazio.txt', ''),
      file('sons/canção.txt', 'nome com acento'),
    ];
    const out = join(dir, 'out', 'pacote.zip');
    const summary = writeZip(out, sources);
    const zip = readFileSync(out);
    assert.equal(summary.bytes, zip.length);
    assert.equal(summary.entries, 5);
    assert.equal(summary.rawBytes, sources.reduce((n, s) => n + readFileSync(s.path).length, 0));

    const entries = readZip(zip);
    assert.deepEqual(entries.map((e) => e.name), sources.map((s) => s.name));
    for (const [i, e] of entries.entries()) {
      assert.deepEqual(e.data, readFileSync(sources[i].path), `conteúdo de ${e.name}`);
      assert.equal(e.flags & 0x0800, 0x0800, 'nome marcado como UTF-8');
    }
    assert.equal(entries[1].method, METHOD_DEFLATE);
    assert.ok(entries[1].csize < text.length / 10, 'o texto repetido encolheu');
    assert.equal(entries[2].method, METHOD_STORE, 'o deflate não ganha nada com bytes aleatórios');
    assert.equal(entries[2].csize, noise.length);
    assert.equal(entries[3].data.length, 0);
    assert.equal(readdirSync(join(dir, 'out')).join(), 'pacote.zip', 'o .part some depois do rename');
  });

  test('o mesmo conteúdo dá o mesmo ZIP, byte a byte (data fixa)', () => {
    const sources = [file('manifest.json', '{}'), file('a/b.txt', 'abc'.repeat(100))];
    writeZip(join(dir, '1.zip'), sources);
    writeZip(join(dir, '2.zip'), sources);
    assert.deepEqual(readFileSync(join(dir, '1.zip')), readFileSync(join(dir, '2.zip')));
  });

  test('recusa nome inseguro ou repetido, sem deixar arquivo para trás', () => {
    const ok = file('a.txt', 'a');
    const out = join(dir, 'x.zip');
    assert.throws(() => writeZip(out, [{ name: '../fora.txt', path: ok.path }]), /nome inválido/);
    assert.throws(() => writeZip(out, [ok, { ...ok }]), /nome repetido/);
    assert.equal(existsSync(out), false);
    assert.equal(existsSync(`${out}.part`), false);
  });

  test('arquivo que some no meio: erro, e nem o .zip nem o .part ficam', () => {
    const out = join(dir, 'x.zip');
    assert.throws(() => writeZip(out, [file('a.txt', 'a'), { name: 'b.txt', path: join(dir, 'nao-existe') }]));
    assert.equal(existsSync(out), false);
    assert.equal(existsSync(`${out}.part`), false);
  });

  test('o bsdtar lê o ZIP e lista os mesmos nomes', (t) => {
    const tar = bsdtar();
    if (!tar) { t.skip('sem bsdtar nesta máquina'); return; }
    const sources = [file('manifest.json', '{}'), file('fonts/x.woff2', randomBytes(2048)), file('ort/y.mjs', 'export {};\n'.repeat(50))];
    const out = join(dir, 'tar.zip');
    writeZip(out, sources);
    const listed = execFileSync(tar, ['-tf', out], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
    assert.deepEqual(listed, sources.map((s) => s.name));
  });
});

describe('isSafeZipName', () => {
  test('relativo com / passa; absoluto, .., barra invertida, drive e pasta vazia não', () => {
    for (const ok of ['manifest.json', 'fonts/a.woff2', 'a/b/c.txt']) assert.equal(isSafeZipName(ok), true, ok);
    for (const bad of ['', '/abs', 'a/../b', '..', './a', 'a\\b', 'C:/x', 'a//b', 'pasta/']) {
      assert.equal(isSafeZipName(bad), false, bad);
    }
  });
});

describe('packageSources', () => {
  test('o manifest.json vai primeiro, o resto em ordem estável, com / nos nomes', () => {
    file('ort/z.wasm', 'z');
    file('background.js', 'b');
    file('manifest.json', '{}');
    file('fonts/a.woff2', 'a');
    const sources = packageSources(join(dir, 'src'));
    assert.deepEqual(sources.map((s) => s.name), ['manifest.json', 'background.js', 'fonts/a.woff2', 'ort/z.wasm']);
    assert.deepEqual(listFiles(join(dir, 'src')), ['background.js', 'fonts/a.woff2', 'manifest.json', 'ort/z.wasm']);
    assert.equal(readFileSync(sources[2].path, 'utf8'), 'a');
  });

  test('sem manifest.json, falha pedindo o build', () => {
    file('a.txt', 'a');
    assert.throws(() => packageSources(join(dir, 'src')), /manifest\.json não existe/);
  });
});

describe('checkVersions', () => {
  test('iguais: devolve a versão; diferentes ou ausentes: erro com as duas', () => {
    assert.equal(checkVersions('0.2.0', '0.2.0'), '0.2.0');
    assert.throws(() => checkVersions('0.3.0', '0.2.0'), /package\.json 0\.3\.0, manifest\.json 0\.2\.0/);
    assert.throws(() => checkVersions(undefined, '0.2.0'), /package\.json sem "version"/);
    assert.throws(() => checkVersions('0.2.0', ''), /manifest\.json sem "version"/);
  });

  test('o package.json e o manifest.json do repositório estão na mesma versão', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: unknown };
    const manifest = JSON.parse(readFileSync(new URL('../../static/manifest.json', import.meta.url), 'utf8')) as { version?: unknown };
    checkVersions(pkg.version, manifest.version);
  });

  test('nome do pacote', () => {
    assert.equal(packageFileName('0.2.0'), 'undertone-0.2.0.zip');
  });
});
