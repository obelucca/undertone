// Modelos da voz neural, só em tempo de BUILD: a extensão nunca acessa a rede. Aqui ficam a lista fixa
// (repositório, commit, caminho e SHA-256), o download para vendor/models e os dois arquivos derivados
// que o build grava a partir deles:
//   - o Piper com a saída de alinhamento (patchPiperAlignment);
//   - os estilos da Bella em float32 puro (extractKittenVoice), para o Worker não precisar ler .npz.
// Só Node: nunca entra num bundle da extensão.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { KITTEN_FILES, KITTEN_VOICE_COLS, KITTEN_VOICE_ROWS, PIPER_FILES } from '../tts/files.ts';

/** Um arquivo baixado de um repositório do Hugging Face num commit fixo. */
export interface ModelSource {
  /** Nome em vendor/models. */
  file: string;
  repo: string;
  commit: string;
  path: string;
  sha256: string;
}

const KITTEN_REPO = 'KittenML/kitten-tts-nano-0.8-fp32';
const KITTEN_COMMIT = 'e73cfb095bd949c786ccdcf3b8ab04eb36c47442';
const PIPER_REPO = 'rhasspy/piper-voices';
const PIPER_COMMIT = '7e394cbe8861b97c4b4bccbae60f2ce57dcd916f';
const PIPER_DIR = 'en/en_US/kristin/medium/';

export const MODEL_SOURCES: readonly ModelSource[] = [
  {
    file: KITTEN_FILES.onnx, repo: KITTEN_REPO, commit: KITTEN_COMMIT, path: 'kitten_tts_nano_v0_8.onnx',
    sha256: '320564d2615f235de972ca27a7f39551c94185cfa24ca85b07a29084135f1e5e',
  },
  {
    file: 'voices.npz', repo: KITTEN_REPO, commit: KITTEN_COMMIT, path: 'voices.npz',
    sha256: '8aa7cee235abb0739cb51e6559685f65a4dacd95568833d05699b1633f519b3f',
  },
  {
    file: KITTEN_FILES.config, repo: KITTEN_REPO, commit: KITTEN_COMMIT, path: 'config.json',
    sha256: 'b66006ccbeccd4de5fc3c9272059c47f5725df7215fd889785c03602652fab64',
  },
  {
    file: 'en_US-kristin-medium.onnx', repo: PIPER_REPO, commit: PIPER_COMMIT, path: PIPER_DIR + 'en_US-kristin-medium.onnx',
    sha256: '5849957f929cbf720c258f8458692d6103fff2f0e3d3b19c8259474bb06a18d4',
  },
  {
    file: PIPER_FILES.config, repo: PIPER_REPO, commit: PIPER_COMMIT, path: PIPER_DIR + 'en_US-kristin-medium.onnx.json',
    sha256: '5681426d4aead22195de70531eeeeddb46493cfaffc5764b2ea3db73428b651c',
  },
];

/** Arquivo que o build grava a partir de um baixado. O SHA-256 fixo prova que a transformação não mudou. */
export interface DerivedModel {
  file: string;
  from: string;
  sha256: string;
}

/**
 * Piper com /Ceil_output_0 como saída do grafo. Conferido no P0 carregando no onnxruntime-web 1.31.1:
 * `outputNames` = ["output", "/Ceil_output_0"] e Σ ceil × 256 == amostras da saída em duas frases.
 */
export const PIPER_ALIGNED: DerivedModel = {
  file: PIPER_FILES.onnx,
  from: 'en_US-kristin-medium.onnx',
  sha256: 'bf8a757979c976f0295e00aad9871daede2598b77f5410e01e9986b9288b912c',
};

/**
 * A Bella (expr-voice-2-f) do voices.npz, KITTEN_VOICE_ROWS × KITTEN_VOICE_COLS float32 little-endian.
 * Conferida no P0 contra o estilo que o spike passou ao modelo (4 linhas iguais bit a bit).
 */
export const KITTEN_VOICE: DerivedModel & { voice: string } = {
  file: KITTEN_FILES.voice,
  from: 'voices.npz',
  voice: 'expr-voice-2-f',
  sha256: '0f56274d033abbb4103140ff346e4f343c31dd0d2d3a45269a0988245291330e',
};

export const MISSING_MODELS_HINT = 'rode npm run models';

export function modelUrl(m: ModelSource): string {
  return `https://huggingface.co/${m.repo}/resolve/${m.commit}/${m.path}`;
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** O pedaço do fetch que o download usa (injetável nos testes). */
export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

/** Prazo de cada download (o maior arquivo tem ~64 MB): rede travada vira erro, não build parado. */
export const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

/** Um derivado e a transformação que o produz a partir do arquivo `from`. */
export interface Derivation {
  model: DerivedModel;
  make: (source: Uint8Array) => Uint8Array;
}

export interface PrepareOptions {
  /** Pasta dos modelos (vendor/models). */
  dir: string;
  /** Sem rede: o que faltar (ou não bater o SHA) é erro com a dica "rode npm run models". */
  offline?: boolean;
  fetch?: FetchLike;
  log?: (message: string) => void;
  /** Só para teste: outra lista no lugar de MODEL_SOURCES. */
  sources?: readonly ModelSource[];
  /** Só para teste: outra lista no lugar de DERIVATIONS. */
  derived?: readonly Derivation[];
}

/** Arquivo que faltou no modo offline; a mensagem já diz o que fazer. */
export class MissingModelsError extends Error {}

function hashFile(path: string): string | null {
  return existsSync(path) ? sha256(readFileSync(path)) : null;
}

/** Grava em <path>.part e só renomeia depois de conferir o SHA-256; se não bater, apaga o .part e lança. */
function writeChecked(path: string, bytes: Uint8Array, expected: string, what: string): void {
  const part = path + '.part';
  writeFileSync(part, bytes);
  const got = sha256(readFileSync(part));
  if (got !== expected) {
    rmSync(part, { force: true });
    throw new Error(`${what}: SHA-256 ${got} não confere com o fixado ${expected}`);
  }
  renameSync(part, path);
}

/**
 * Garante os arquivos de MODEL_SOURCES em `dir`: baixa só o que falta ou não bate o SHA-256, de commit fixo,
 * para <arquivo>.part, e renomeia depois de conferir. Com `offline`, não baixa: falha com a dica.
 */
export async function ensureModels(opts: PrepareOptions): Promise<void> {
  const log = opts.log ?? (() => {});
  mkdirSync(opts.dir, { recursive: true });
  for (const m of opts.sources ?? MODEL_SOURCES) {
    const path = join(opts.dir, m.file);
    const current = hashFile(path);
    if (current === m.sha256) continue;
    if (opts.offline) {
      const why = current === null ? 'falta' : 'o SHA-256 não confere';
      throw new MissingModelsError(`Modelo da voz neural: ${m.file} ${why} em ${opts.dir}. ${capitalize(MISSING_MODELS_HINT)}.`);
    }
    const url = modelUrl(m);
    log(`baixando ${m.file} de ${m.repo}@${m.commit.slice(0, 7)}…`);
    const fetchImpl: FetchLike = opts.fetch ?? ((u, init) => fetch(u, init));
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${m.file}: HTTP ${res.status} em ${url}`);
    writeChecked(path, new Uint8Array(await res.arrayBuffer()), m.sha256, m.file);
    log(`  ${m.file} ok`);
  }
}

/**
 * Grava os derivados (Piper alinhado e bella.f32) se faltarem ou não baterem o SHA-256 fixado. Não usa rede:
 * roda também no build offline.
 */
export function deriveModels(opts: Pick<PrepareOptions, 'dir' | 'log' | 'derived'>): void {
  const log = opts.log ?? (() => {});
  for (const { model: d, make } of opts.derived ?? DERIVATIONS) {
    const path = join(opts.dir, d.file);
    if (hashFile(path) === d.sha256) continue;
    const source = join(opts.dir, d.from);
    if (!existsSync(source)) {
      throw new MissingModelsError(`Modelo da voz neural: ${d.from} (fonte de ${d.file}) falta em ${opts.dir}. ${capitalize(MISSING_MODELS_HINT)}.`);
    }
    log(`gerando ${d.file} a partir de ${d.from}…`);
    writeChecked(path, make(readFileSync(source)), d.sha256, d.file);
  }
}

export const DERIVATIONS: readonly Derivation[] = [
  { model: PIPER_ALIGNED, make: patchPiperAlignment },
  {
    model: KITTEN_VOICE,
    make: (npz) => {
      const { shape, data } = extractKittenVoice(npz, KITTEN_VOICE.voice);
      if (shape.length !== 2 || shape[0] !== KITTEN_VOICE_ROWS || shape[1] !== KITTEN_VOICE_COLS) {
        throw new Error(`${KITTEN_VOICE.voice}: forma ${JSON.stringify(shape)}, esperava [${KITTEN_VOICE_ROWS}, ${KITTEN_VOICE_COLS}]`);
      }
      return data;
    },
  },
];

/** ensureModels + deriveModels: o que `npm run models` (online) e `npm run build` (offline) chamam. */
export async function prepareModels(opts: PrepareOptions): Promise<void> {
  await ensureModels(opts);
  deriveModels(opts);
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------------------------------------------------------------- protobuf mínimo (ONNX ModelProto)

const WIRE_VARINT = 0;
const WIRE_I64 = 1;
const WIRE_LEN = 2;
const WIRE_I32 = 5;

interface Field {
  no: number;
  wire: number;
  /** Início da tag. */
  start: number;
  /** Fim do campo inteiro. */
  end: number;
  /** Só em WIRE_LEN: o conteúdo. */
  valueStart: number;
  valueEnd: number;
}

function readVarint(buf: Uint8Array, pos: number, end: number): [value: number, next: number] {
  let value = 0;
  let mult = 1;
  for (let i = 0; i < 10; i++) {
    if (pos >= end) throw new Error('protobuf: varint cortado');
    const b = buf[pos++];
    value += (b & 0x7f) * mult; // aritmética, não bits: passa de 32 bits sem virar negativo
    if ((b & 0x80) === 0) return [value, pos];
    mult *= 128;
  }
  throw new Error('protobuf: varint longo demais');
}

function encodeVarint(n: number): Uint8Array {
  const out: number[] = [];
  let v = n;
  while (v >= 0x80) {
    out.push((v % 128) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return Uint8Array.from(out);
}

/** Os campos de uma mensagem em buf[start, end), sem descer neles. */
function fields(buf: Uint8Array, start = 0, end = buf.length): Field[] {
  const out: Field[] = [];
  let pos = start;
  while (pos < end) {
    const fieldStart = pos;
    const [tag, afterTag] = readVarint(buf, pos, end);
    const no = Math.floor(tag / 8);
    const wire = tag % 8;
    pos = afterTag;
    let valueStart = pos;
    if (wire === WIRE_VARINT) pos = readVarint(buf, pos, end)[1];
    else if (wire === WIRE_I64) pos += 8;
    else if (wire === WIRE_I32) pos += 4;
    else if (wire === WIRE_LEN) {
      const [len, afterLen] = readVarint(buf, pos, end);
      valueStart = afterLen;
      pos = afterLen + len;
    } else throw new Error(`protobuf: tipo de fio ${wire} não suportado (campo ${no})`);
    if (pos > end || no === 0) throw new Error('protobuf: mensagem malformada');
    out.push({ no, wire, start: fieldStart, end: pos, valueStart, valueEnd: wire === WIRE_LEN ? pos : valueStart });
  }
  return out;
}

const utf8 = new TextDecoder();

function str(buf: Uint8Array, f: Field): string {
  return utf8.decode(buf.subarray(f.valueStart, f.valueEnd));
}

function lenField(no: number, value: Uint8Array): Uint8Array {
  return Buffer.concat([encodeVarint(no * 8 + WIRE_LEN), encodeVarint(value.length), value]);
}

// ModelProto.graph = 7; GraphProto.node = 1, .output = 12; NodeProto.output = 2, .op_type = 4; ValueInfoProto.name = 1.
const MODEL_GRAPH = 7;
const GRAPH_NODE = 1;
const GRAPH_OUTPUT = 12;
const NODE_OUTPUT = 2;
const NODE_OP_TYPE = 4;
const VALUE_INFO_NAME = 1;

function graphField(model: Uint8Array): Field {
  const graphs = fields(model).filter((f) => f.no === MODEL_GRAPH && f.wire === WIRE_LEN);
  if (graphs.length !== 1) throw new Error(`ONNX: esperava um GraphProto, achei ${graphs.length}`);
  return graphs[0];
}

/** Nomes das saídas do grafo (GraphProto.output), na ordem. */
export function graphOutputs(model: Uint8Array): string[] {
  const g = graphField(model);
  return fields(model, g.valueStart, g.valueEnd)
    .filter((f) => f.no === GRAPH_OUTPUT && f.wire === WIRE_LEN)
    .map((f) => {
      const name = fields(model, f.valueStart, f.valueEnd).find((x) => x.no === VALUE_INFO_NAME && x.wire === WIRE_LEN);
      return name ? str(model, name) : '';
    });
}

/**
 * Acrescenta a saída do único nó `Ceil` do grafo às saídas do modelo: o vetor de quadros por fonema que o
 * Piper calcula e que dá a duração exata de cada fonema (quadros × 256 amostras). É a mesma técnica do
 * `patch_voice_with_alignment` do piper1-gpl, reescrita aqui (sem código de lá): um `ValueInfoProto` só com o
 * nome, anexado ao campo 12 (`output`) do GraphProto, com os comprimentos dos envelopes refeitos.
 * Erro se houver 0 ou mais de um Ceil, ou se a saída dele já for saída do grafo.
 */
export function patchPiperAlignment(model: Uint8Array): Uint8Array {
  const g = graphField(model);
  const graph = model.subarray(g.valueStart, g.valueEnd);
  const ceils: string[][] = [];
  for (const f of fields(graph)) {
    if (f.no !== GRAPH_NODE || f.wire !== WIRE_LEN) continue;
    const node = fields(graph, f.valueStart, f.valueEnd);
    const op = node.find((x) => x.no === NODE_OP_TYPE && x.wire === WIRE_LEN);
    if (op && str(graph, op) === 'Ceil') {
      ceils.push(node.filter((x) => x.no === NODE_OUTPUT && x.wire === WIRE_LEN).map((x) => str(graph, x)));
    }
  }
  if (ceils.length !== 1) throw new Error(`Piper: esperava um nó Ceil, achei ${ceils.length}`);
  const out = ceils[0][0];
  if (!out) throw new Error('Piper: o nó Ceil não tem saída');
  if (graphOutputs(model).includes(out)) throw new Error(`Piper: ${out} já é saída do grafo (modelo já alinhado?)`);
  const valueInfo = lenField(VALUE_INFO_NAME, new TextEncoder().encode(out));
  const newGraph = Buffer.concat([graph, lenField(GRAPH_OUTPUT, valueInfo)]);
  return new Uint8Array(Buffer.concat([model.subarray(0, g.start), lenField(MODEL_GRAPH, newGraph), model.subarray(g.end)]));
}

// ---------------------------------------------------------------- .npz (zip de .npy)

export interface NpyArray {
  shape: number[];
  /** Os bytes dos dados, float32 little-endian. */
  data: Uint8Array;
}

const ZIP_LOCAL = 0x04034b50;
const ZIP64_EXTRA = 0x0001;
const U32_MAX = 0xffffffff;

/** As entradas de um zip pelos cabeçalhos locais (é como o numpy grava: sem descritor de dados). */
function zipEntries(zip: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const out = new Map<string, Uint8Array>();
  let off = 0;
  while (off + 30 <= zip.length && view.getUint32(off, true) === ZIP_LOCAL) {
    const flags = view.getUint16(off + 6, true);
    const method = view.getUint16(off + 8, true);
    let csize = view.getUint32(off + 18, true);
    let usize = view.getUint32(off + 22, true);
    const nlen = view.getUint16(off + 26, true);
    const xlen = view.getUint16(off + 28, true);
    const name = utf8.decode(zip.subarray(off + 30, off + 30 + nlen));
    if (flags & 0x01) throw new Error(`npz: ${name} cifrado, não suportado`);
    if (flags & 0x08) throw new Error(`npz: ${name} usa descritor de dados, não suportado`);
    // Zip64: os tamanhos 0xFFFFFFFF vêm no extra 0x0001, nesta ordem: descomprimido, depois comprimido.
    let x = off + 30 + nlen;
    const xEnd = x + xlen;
    while (x + 4 <= xEnd) {
      const id = view.getUint16(x, true);
      const size = view.getUint16(x + 2, true);
      if (id === ZIP64_EXTRA) {
        let p = x + 4;
        if (usize === U32_MAX) { usize = Number(view.getBigUint64(p, true)); p += 8; }
        if (csize === U32_MAX) { csize = Number(view.getBigUint64(p, true)); }
      }
      x += 4 + size;
    }
    const start = xEnd;
    const raw = zip.subarray(start, start + csize);
    if (raw.length !== csize) throw new Error(`npz: ${name} cortado`);
    let data: Uint8Array;
    if (method === 0) data = raw;
    else if (method === 8) data = new Uint8Array(inflateRawSync(raw));
    else throw new Error(`npz: ${name} com compressão ${method}, não suportada`);
    if (data.length !== usize) throw new Error(`npz: ${name} com ${data.length} bytes, esperava ${usize}`);
    out.set(name, data);
    off = start + csize;
  }
  return out;
}

/** Lê um .npy de float32 little-endian em ordem C. */
export function readNpyFloat32(npy: Uint8Array): NpyArray {
  const magic = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]; // \x93NUMPY
  if (npy.length < 10 || magic.some((b, i) => npy[i] !== b)) throw new Error('npy: cabeçalho inválido');
  const major = npy[6];
  if (major !== 1 && major !== 2 && major !== 3) throw new Error(`npy: versão ${major} não suportada`);
  const view = new DataView(npy.buffer, npy.byteOffset, npy.byteLength);
  const [hlen, hstart] = major === 1 ? [view.getUint16(8, true), 10] : [view.getUint32(8, true), 12];
  const header = new TextDecoder('latin1').decode(npy.subarray(hstart, hstart + hlen));
  const descr = /'descr':\s*'([^']*)'/.exec(header)?.[1];
  const fortran = /'fortran_order':\s*(True|False)/.exec(header)?.[1];
  const shapeText = /'shape':\s*\(([^)]*)\)/.exec(header)?.[1];
  if (descr !== '<f4') throw new Error(`npy: dtype ${descr ?? '?'}, esperava <f4`);
  if (fortran !== 'False') throw new Error('npy: ordem Fortran não suportada');
  if (shapeText === undefined) throw new Error('npy: sem shape');
  const shape = shapeText.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
  if (shape.some((n) => !Number.isInteger(n) || n < 0)) throw new Error(`npy: shape inválida (${shapeText})`);
  const data = npy.subarray(hstart + hlen);
  const expected = shape.reduce((a, b) => a * b, 1) * 4;
  if (data.length !== expected) throw new Error(`npy: ${data.length} bytes de dados, esperava ${expected}`);
  return { shape, data };
}

/** Uma voz do voices.npz do Kitten (entrada `<voz>.npy`), como float32 LE pronto para gravar. */
export function extractKittenVoice(npz: Uint8Array, voice: string): NpyArray {
  const entry = zipEntries(npz).get(`${voice}.npy`);
  if (!entry) throw new Error(`npz: sem a voz ${voice}`);
  const arr = readNpyFloat32(entry);
  return { shape: arr.shape, data: new Uint8Array(arr.data) }; // cópia: não segura o npz inteiro
}
