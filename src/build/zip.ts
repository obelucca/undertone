// Pacote da Chrome Web Store (`npm run package`): um ZIP com o conteúdo do dist/ e o manifest.json na raiz.
// Gravador de ZIP próprio, sem dependência: cabeçalho local + dados (deflate, ou guardado quando o deflate
// não ganha nada, como nos .onnx e .opus), diretório central e EOCD. Sem ZIP64: o pacote tem ~135 MB e
// arquivos bem abaixo de 4 GiB; passar de qualquer limite do formato clássico é erro.
//
// Memória: um arquivo por vez. Lê, calcula o CRC, comprime, grava e solta; o que fica para o fim é só o
// diretório central (46 bytes + nome por arquivo). O pico é ~2× o maior arquivo (o Piper, ~64 MB), e não o
// pacote inteiro. Só Node: nunca entra num bundle da extensão.
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

/** Um arquivo do pacote: o nome dentro do ZIP (com `/`) e o caminho no disco. */
export interface ZipSource {
  name: string;
  path: string;
}

export interface ZipSummary {
  entries: number;
  /** Tamanho do .zip em bytes. */
  bytes: number;
  /** Soma dos arquivos sem compressão. */
  rawBytes: number;
}

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const MAX_U32 = 0xffffffff;
const MAX_U16 = 0xffff;
/** Bit 11 do "general purpose flag": nome em UTF-8. */
const FLAG_UTF8 = 0x0800;
export const METHOD_STORE = 0;
export const METHOD_DEFLATE = 8;
/**
 * Data fixa em todas as entradas (1980-01-01 00:00, o início do relógio do DOS): o mesmo dist/ dá
 * sempre o mesmo .zip, byte a byte.
 */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

/** Nome válido dentro do ZIP: relativo, com `/`, sem `.`/`..`, sem barra invertida nem barra no fim. */
export function isSafeZipName(name: string): boolean {
  if (name.length === 0 || name.startsWith('/') || name.endsWith('/') || name.includes('\\')) return false;
  if (/^[A-Za-z]:/.test(name)) return false;
  return name.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** Arquivos de `dir`, recursivo, como nomes relativos com `/`, em ordem estável. */
export function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    const abs = rel ? join(dir, rel) : dir;
    const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(child);
      else if (e.isFile()) out.push(child);
      else throw new Error(`${join(dir, child)}: só arquivos comuns entram no pacote`);
    }
  };
  walk('');
  return out;
}

/** As entradas do dist/ para o pacote: o manifest.json primeiro, o resto na ordem de `listFiles`. */
export function packageSources(dir: string): ZipSource[] {
  const names = listFiles(dir);
  if (!names.includes('manifest.json')) throw new Error(`${dir}/manifest.json não existe: rode o build antes`);
  const ordered = ['manifest.json', ...names.filter((n) => n !== 'manifest.json')];
  return ordered.map((name) => ({ name, path: join(dir, ...name.split('/')) }));
}

/** A versão do manifest.json tem de ser a do package.json; diferente, o pacote não sai. */
export function checkVersions(packageVersion: unknown, manifestVersion: unknown): string {
  if (typeof packageVersion !== 'string' || packageVersion === '') throw new Error('package.json sem "version"');
  if (typeof manifestVersion !== 'string' || manifestVersion === '') throw new Error('manifest.json sem "version"');
  if (packageVersion !== manifestVersion) {
    throw new Error(
      `versões diferentes: package.json ${packageVersion}, manifest.json ${manifestVersion}. Acerte as duas antes de empacotar.`,
    );
  }
  return packageVersion;
}

/** Nome do pacote em release/. */
export function packageFileName(version: string): string {
  return `undertone-${version}.zip`;
}

/**
 * Grava o ZIP em `outPath`. Escreve primeiro em `<outPath>.part` e só renomeia no fim: um pacote pela metade
 * nunca fica com o nome final.
 */
export function writeZip(outPath: string, sources: readonly ZipSource[]): ZipSummary {
  if (sources.length > MAX_U16) throw new Error(`${sources.length} arquivos: o ZIP sem ZIP64 aceita até ${MAX_U16}`);
  const seen = new Set<string>();
  for (const s of sources) {
    if (!isSafeZipName(s.name)) throw new Error(`nome inválido no ZIP: ${JSON.stringify(s.name)}`);
    if (seen.has(s.name)) throw new Error(`nome repetido no ZIP: ${s.name}`);
    seen.add(s.name);
  }

  mkdirSync(dirname(outPath), { recursive: true });
  const part = `${outPath}.part`;
  const fd = openSync(part, 'w');
  const central: Buffer[] = [];
  let offset = 0;
  let rawBytes = 0;
  const write = (buf: Buffer): void => {
    let done = 0;
    while (done < buf.length) done += writeSync(fd, buf, done, buf.length - done);
    offset += buf.length;
  };

  try {
    for (const s of sources) {
      if (statSync(s.path).size > MAX_U32) throw new Error(`${s.path}: maior que 4 GiB, precisa de ZIP64`);
      const data = readFileSync(s.path);
      const crc = crc32(data);
      let method = METHOD_DEFLATE;
      let payload = deflateRawSync(data, { level: 9 });
      if (payload.length >= data.length) {
        method = METHOD_STORE;
        payload = data;
      }
      const name = Buffer.from(s.name, 'utf8');
      const headerOffset = offset;
      if (headerOffset > MAX_U32) throw new Error('o pacote passou de 4 GiB: precisa de ZIP64');

      const local = Buffer.alloc(30);
      local.writeUInt32LE(LOCAL_SIG, 0);
      local.writeUInt16LE(20, 4); // versão necessária: 2.0 (deflate)
      local.writeUInt16LE(FLAG_UTF8, 6);
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(DOS_TIME, 10);
      local.writeUInt16LE(DOS_DATE, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(payload.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28); // campo extra
      write(local);
      write(name);
      write(payload);

      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(CENTRAL_SIG, 0);
      entry.writeUInt16LE(20, 4); // feito por: 2.0, MS-DOS (sem permissões Unix)
      entry.writeUInt16LE(20, 6);
      entry.writeUInt16LE(FLAG_UTF8, 8);
      entry.writeUInt16LE(method, 10);
      entry.writeUInt16LE(DOS_TIME, 12);
      entry.writeUInt16LE(DOS_DATE, 14);
      entry.writeUInt32LE(crc, 16);
      entry.writeUInt32LE(payload.length, 20);
      entry.writeUInt32LE(data.length, 24);
      entry.writeUInt16LE(name.length, 28);
      // extra (30), comentário (32), disco (34), atributos internos (36) e externos (38): zero
      entry.writeUInt32LE(headerOffset, 42);
      central.push(entry, name);
      rawBytes += data.length;
    }

    const centralOffset = offset;
    for (const b of central) write(b);
    const centralSize = offset - centralOffset;
    if (centralOffset > MAX_U32 || centralSize > MAX_U32) throw new Error('o pacote passou de 4 GiB: precisa de ZIP64');

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(EOCD_SIG, 0);
    // disco atual (4) e disco do diretório (6): zero
    eocd.writeUInt16LE(sources.length, 8);
    eocd.writeUInt16LE(sources.length, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(centralOffset, 16);
    // comentário (20): zero
    write(eocd);
  } catch (err) {
    closeSync(fd);
    rmSync(part, { force: true });
    throw err;
  }
  closeSync(fd);
  rmSync(outPath, { force: true });
  renameSync(part, outPath);
  return { entries: sources.length, bytes: offset, rawBytes };
}
