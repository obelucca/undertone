import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { KITTEN_VOICE_COLS, KITTEN_VOICE_ROWS } from '../tts/files.ts';
import {
  DERIVATIONS, KITTEN_VOICE, MISSING_MODELS_HINT, MODEL_SOURCES, MissingModelsError, PIPER_ALIGNED, deriveModels, ensureModels,
  extractKittenVoice, graphOutputs, modelUrl, patchPiperAlignment, prepareModels, readNpyFloat32, sha256,
  type Derivation, type FetchLike, type ModelSource,
} from './models.ts';

const VENDOR = new URL('../../vendor/models/', import.meta.url);
const vendorFile = (name: string): string | null => {
  const path = fileURLToPath(new URL(name, VENDOR));
  return existsSync(path) ? path : null;
};

// ---------------------------------------------------------------- protobuf de teste

function varint(n: number): number[] {
  const out: number[] = [];
  while (n >= 0x80) {
    out.push((n % 128) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}
const bytes = (...parts: (number[] | Uint8Array)[]): Uint8Array =>
  new Uint8Array(Buffer.concat(parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)))));
const len = (no: number, value: Uint8Array | string): Uint8Array => {
  const v = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return bytes(varint(no * 8 + 2), varint(v.length), v);
};
const vint = (no: number, value: number): Uint8Array => bytes(varint(no * 8), varint(value));

const node = (op: string, input: string, output: string): Uint8Array =>
  len(1, bytes(len(1, input), len(2, output), len(3, `${op}_0`), len(4, op)));
const valueInfo = (name: string): Uint8Array => bytes(len(1, name), len(2, bytes(len(1, bytes(vint(1, 1))))));

/** ModelProto { ir_version, producer, graph { nós, inicializador, entrada, saídas }, opset }. */
function model(nodes: Uint8Array[], outputs: string[], initializerBytes = 16): Uint8Array {
  const graph = bytes(
    ...nodes,
    len(2, 'main_graph'),
    len(5, bytes(len(8, 'w'), len(9, new Uint8Array(initializerBytes).fill(7)))),
    len(11, valueInfo('input')),
    ...outputs.map((o) => len(12, valueInfo(o))),
  );
  return bytes(vint(1, 8), len(2, 'pytorch'), len(7, graph), len(8, bytes(len(1, ''), vint(2, 15))));
}

const PIPER_NODES = [node('Relu', 'input', 'x'), node('Ceil', 'x', '/Ceil_output_0'), node('Mul', '/Ceil_output_0', 'output')];

describe('patchPiperAlignment', () => {
  test('acrescenta a saída do único Ceil às saídas do grafo, depois das que já havia', () => {
    const m = model(PIPER_NODES, ['output']);
    const patched = patchPiperAlignment(m);
    assert.deepEqual(graphOutputs(m), ['output']);
    assert.deepEqual(graphOutputs(patched), ['output', '/Ceil_output_0']);
  });

  test('o resto do modelo fica byte a byte: só o envelope do grafo muda e o ValueInfo entra no fim dele', () => {
    const m = model(PIPER_NODES, ['output']);
    const patched = patchPiperAlignment(m);
    const head = bytes(vint(1, 8), len(2, 'pytorch'));
    const tail = len(8, bytes(len(1, ''), vint(2, 15)));
    assert.deepEqual(patched.subarray(0, head.length), head);
    assert.deepEqual(patched.subarray(patched.length - tail.length), tail);
    assert.equal(patched.length, m.length + len(12, len(1, '/Ceil_output_0')).length);
  });

  test('comprimento do grafo que cresce de varint de 2 para 3 bytes (passa de 16383)', () => {
    let initializer = 0;
    // acha um inicializador que deixa o grafo logo abaixo de 16384 bytes
    for (let n = 16_000; n < 16_400; n++) {
      const g = model(PIPER_NODES, ['output'], n);
      const graphLen = g.length - bytes(vint(1, 8), len(2, 'pytorch'), len(8, bytes(len(1, ''), vint(2, 15)))).length - 3;
      if (graphLen >= 16_370 && graphLen < 16_384) { initializer = n; break; }
    }
    assert.ok(initializer > 0);
    const m = model(PIPER_NODES, ['output'], initializer);
    const patched = patchPiperAlignment(m);
    assert.deepEqual(graphOutputs(patched), ['output', '/Ceil_output_0']);
    assert.equal(patched.length, m.length + len(12, len(1, '/Ceil_output_0')).length + 1); // +1 do varint
  });

  test('erro sem Ceil, com dois Ceil, ou se a saída já está lá (modelo já alinhado)', () => {
    assert.throws(() => patchPiperAlignment(model([node('Relu', 'input', 'output')], ['output'])), /achei 0/);
    assert.throws(
      () => patchPiperAlignment(model([...PIPER_NODES, node('Ceil', 'output', 'y')], ['output'])),
      /achei 2/,
    );
    assert.throws(() => patchPiperAlignment(model(PIPER_NODES, ['output', '/Ceil_output_0'])), /já é saída/);
    const once = patchPiperAlignment(model(PIPER_NODES, ['output']));
    assert.throws(() => patchPiperAlignment(once), /já é saída/);
  });

  test('protobuf malformado ou sem grafo dá erro, não lixo', () => {
    assert.throws(() => patchPiperAlignment(bytes(vint(1, 8))), /GraphProto/);
    const m = model(PIPER_NODES, ['output']);
    assert.throws(() => patchPiperAlignment(m.subarray(0, m.length - 5)));
    assert.throws(() => patchPiperAlignment(bytes([0x0b, 0x01])), /tipo de fio/);
  });

  test('modelo real do Piper: SHA do patcheado igual ao fixado', { skip: !vendorFile('en_US-kristin-medium.onnx') && 'sem vendor/models (rode npm run models)' }, () => {
    const original = readFileSync(vendorFile('en_US-kristin-medium.onnx')!);
    assert.deepEqual(graphOutputs(original), ['output']);
    const patched = patchPiperAlignment(original);
    assert.deepEqual(graphOutputs(patched), ['output', '/Ceil_output_0']);
    assert.equal(sha256(patched), PIPER_ALIGNED.sha256);
  });
});

// ---------------------------------------------------------------- npz de teste

function npy(shape: number[], values: number[], descr = '<f4', fortran = 'False', major = 1): Uint8Array {
  let header = `{'descr': '${descr}', 'fortran_order': ${fortran}, 'shape': (${shape.join(', ')}${shape.length === 1 ? ',' : ''}), }`;
  const pre = major === 1 ? 10 : 12;
  header += ' '.repeat(63 - ((pre + header.length) % 64)) + '\n';
  const h = new TextEncoder().encode(header);
  const lenBytes = major === 1 ? [h.length & 0xff, h.length >> 8] : [h.length & 0xff, (h.length >> 8) & 0xff, 0, 0];
  return bytes([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, major, 0], lenBytes, h, new Uint8Array(Float32Array.from(values).buffer));
}

interface ZipEntry { name: string; data: Uint8Array; deflate?: boolean; zip64?: boolean }

/** Zip só com cabeçalhos locais (o leitor não usa o diretório central), como o numpy grava. */
function zip(entries: ZipEntry[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const e of entries) {
    const payload = e.deflate ? new Uint8Array(deflateRawSync(e.data)) : e.data;
    const name = new TextEncoder().encode(e.name);
    const extra = e.zip64 ? new Uint8Array(20) : new Uint8Array(0);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(8, e.deflate ? 8 : 0, true);
    h.setUint32(18, e.zip64 ? 0xffffffff : payload.length, true);
    h.setUint32(22, e.zip64 ? 0xffffffff : e.data.length, true);
    h.setUint16(26, name.length, true);
    h.setUint16(28, extra.length, true);
    if (e.zip64) {
      const x = new DataView(extra.buffer);
      x.setUint16(0, 0x0001, true);
      x.setUint16(2, 16, true);
      x.setBigUint64(4, BigInt(e.data.length), true);
      x.setBigUint64(12, BigInt(payload.length), true);
    }
    parts.push(new Uint8Array(h.buffer), name, extra, payload);
  }
  parts.push(bytes([0x50, 0x4b, 0x01, 0x02])); // começo do diretório central: o leitor para aqui
  return bytes(...parts);
}

const floatsOf = (data: Uint8Array): number[] => Array.from(new Float32Array(data.slice().buffer));

describe('extractKittenVoice', () => {
  const bella = [0.5, -1.25, 3, 0.125, 7, -2];
  const outra = [9, 9, 9, 9, 9, 9];

  test('lê a voz pedida (entrada guardada sem compressão) e devolve forma e float32 LE', () => {
    const npz = zip([{ name: 'expr-voice-1-m.npy', data: npy([2, 3], outra) }, { name: 'expr-voice-2-f.npy', data: npy([2, 3], bella) }]);
    const v = extractKittenVoice(npz, 'expr-voice-2-f');
    assert.deepEqual(v.shape, [2, 3]);
    assert.equal(v.data.length, 24);
    assert.deepEqual(floatsOf(v.data), bella);
  });

  test('entrada comprimida (deflate) e tamanhos no extra zip64', () => {
    for (const opts of [{ deflate: true }, { zip64: true }, { deflate: true, zip64: true }]) {
      const npz = zip([{ name: 'expr-voice-1-m.npy', data: npy([2, 3], outra), ...opts }, { name: 'expr-voice-2-f.npy', data: npy([2, 3], bella), ...opts }]);
      assert.deepEqual(floatsOf(extractKittenVoice(npz, 'expr-voice-2-f').data), bella, JSON.stringify(opts));
    }
  });

  test('npy versão 2 (comprimento do cabeçalho em 4 bytes)', () => {
    const v = readNpyFloat32(npy([3, 2], bella, '<f4', 'False', 2));
    assert.deepEqual(v.shape, [3, 2]);
    assert.deepEqual(floatsOf(v.data), bella);
  });

  test('erros: voz ausente, dtype errado, ordem Fortran, dados a menos', () => {
    const npz = zip([{ name: 'expr-voice-2-f.npy', data: npy([2, 3], bella) }]);
    assert.throws(() => extractKittenVoice(npz, 'expr-voice-9-x'), /sem a voz/);
    assert.throws(() => readNpyFloat32(npy([2, 3], bella, '<f8')), /dtype <f8/);
    assert.throws(() => readNpyFloat32(npy([2, 3], bella, '>f4')), /dtype >f4/);
    assert.throws(() => readNpyFloat32(npy([2, 3], bella, '<f4', 'True')), /Fortran/);
    assert.throws(() => readNpyFloat32(npy([2, 4], bella)), /esperava 32/);
    assert.throws(() => readNpyFloat32(bytes([1, 2, 3])), /cabeçalho/);
  });

  test('npy só nas versões 1, 2 e 3', () => {
    assert.deepEqual(readNpyFloat32(npy([2, 3], bella, '<f4', 'False', 3)).shape, [2, 3]);
    for (const major of [0, 4, 255]) {
      const raw = npy([2, 3], bella, '<f4', 'False', 2);
      raw[6] = major;
      assert.throws(() => readNpyFloat32(raw), new RegExp(`versão ${major} não suportada`));
    }
  });

  test('entrada cifrada (flag 0x01) é recusada', () => {
    const npz = zip([{ name: 'expr-voice-2-f.npy', data: npy([2, 3], bella) }]);
    npz[6] |= 0x01;
    assert.throws(() => extractKittenVoice(npz, 'expr-voice-2-f'), /cifrado/);
  });

  test('voices.npz real: Bella com 400×256 e o SHA fixado', { skip: !vendorFile('voices.npz') && 'sem vendor/models (rode npm run models)' }, () => {
    const v = extractKittenVoice(readFileSync(vendorFile('voices.npz')!), KITTEN_VOICE.voice);
    assert.deepEqual(v.shape, [KITTEN_VOICE_ROWS, KITTEN_VOICE_COLS]);
    assert.equal(v.data.length, KITTEN_VOICE_ROWS * KITTEN_VOICE_COLS * 4);
    assert.equal(sha256(v.data), KITTEN_VOICE.sha256);
  });
});

// ---------------------------------------------------------------- derivados

describe('deriveModels', () => {
  let dir = '';
  const source = new TextEncoder().encode('fonte');
  const upper = (b: Uint8Array): Uint8Array => new TextEncoder().encode(new TextDecoder().decode(b).toUpperCase());
  const good: Derivation = { model: { file: 'd.bin', from: 'src.bin', sha256: sha256(upper(source)) }, make: upper };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'undertone-derive-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('a lista real tem o Piper alinhado e a Bella', () => {
    assert.deepEqual(DERIVATIONS.map((d) => d.model), [PIPER_ALIGNED, KITTEN_VOICE]);
  });

  test('grava o derivado que falta; íntegro não é refeito', () => {
    writeFileSync(join(dir, 'src.bin'), source);
    let runs = 0;
    const counted: Derivation = { model: good.model, make: (b) => { runs++; return upper(b); } };
    deriveModels({ dir, derived: [counted] });
    assert.equal(readFileSync(join(dir, 'd.bin'), 'utf8'), 'FONTE');
    deriveModels({ dir, derived: [counted] });
    assert.equal(runs, 1);
  });

  test('derivado com SHA errado é regerado', () => {
    writeFileSync(join(dir, 'src.bin'), source);
    writeFileSync(join(dir, 'd.bin'), 'velho e corrompido');
    deriveModels({ dir, derived: [good] });
    assert.equal(readFileSync(join(dir, 'd.bin'), 'utf8'), 'FONTE');
  });

  test('transformação que dá outro SHA lança e não deixa arquivo nem .part', () => {
    writeFileSync(join(dir, 'src.bin'), source);
    const drifted: Derivation = { model: good.model, make: (b) => bytes(upper(b), [0x21]) };
    assert.throws(() => deriveModels({ dir, derived: [drifted] }), /d\.bin: SHA-256 .* não confere/);
    assert.deepEqual(readdirSync(dir), ['src.bin']);
  });

  test('fonte ausente no modo offline: MissingModelsError com "rode npm run models", sem arquivo', async () => {
    await assert.rejects(prepareModels({ dir, offline: true, sources: [], derived: [good] }), (err: unknown) => {
      assert.ok(err instanceof MissingModelsError);
      assert.match(err.message, /src\.bin \(fonte de d\.bin\) falta/);
      assert.ok(err.message.toLowerCase().includes(MISSING_MODELS_HINT));
      return true;
    });
    assert.deepEqual(readdirSync(dir), []);
  });
});

// ---------------------------------------------------------------- download

describe('ensureModels', () => {
  let dir = '';
  const a = new TextEncoder().encode('modelo a');
  const b = new TextEncoder().encode('modelo b');
  const sources: ModelSource[] = [
    { file: 'a.onnx', repo: 'org/a', commit: 'c0ffee', path: 'a.onnx', sha256: sha256(a) },
    { file: 'b.json', repo: 'org/b', commit: 'beef', path: 'sub/b.json', sha256: sha256(b) },
  ];
  const served = new Map([['https://huggingface.co/org/a/resolve/c0ffee/a.onnx', a], ['https://huggingface.co/org/b/resolve/beef/sub/b.json', b]]);

  function fakeFetch(overrides: Map<string, Uint8Array | number> = new Map()): FetchLike & { calls: string[] } {
    const calls: string[] = [];
    const f = async (url: string) => {
      calls.push(url);
      const body = overrides.get(url) ?? served.get(url);
      if (body === undefined || typeof body === 'number') {
        return { ok: false, status: typeof body === 'number' ? body : 404, arrayBuffer: async () => new ArrayBuffer(0) };
      }
      return { ok: true, status: 200, arrayBuffer: async () => body.slice().buffer };
    };
    return Object.assign(f, { calls });
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'undertone-models-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('a lista real aponta para commits fixos (40 hex) com SHA-256 (64 hex)', () => {
    for (const m of MODEL_SOURCES) {
      assert.match(m.commit, /^[0-9a-f]{40}$/);
      assert.match(m.sha256, /^[0-9a-f]{64}$/);
      assert.ok(modelUrl(m).startsWith(`https://huggingface.co/${m.repo}/resolve/${m.commit}/`));
    }
    assert.match(PIPER_ALIGNED.sha256, /^[0-9a-f]{64}$/);
    assert.match(KITTEN_VOICE.sha256, /^[0-9a-f]{64}$/);
  });

  test('o download vai com prazo (AbortSignal)', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const f = fakeFetch();
    const spy: FetchLike = (url, init) => { signals.push(init?.signal); return f(url, init); };
    await ensureModels({ dir, sources, fetch: spy });
    assert.equal(signals.length, 2);
    assert.ok(signals.every((s) => s instanceof AbortSignal && !s.aborted));
  });

  test('baixa o que falta, do commit fixo, e confere o SHA', async () => {
    const f = fakeFetch();
    await ensureModels({ dir, sources, fetch: f });
    assert.deepEqual(f.calls, [...served.keys()]);
    assert.deepEqual(readFileSync(join(dir, 'a.onnx')), Buffer.from(a));
    assert.deepEqual(readFileSync(join(dir, 'b.json')), Buffer.from(b));
    assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith('.part')), []);
  });

  test('arquivo presente e íntegro não baixa de novo; corrompido baixa só ele', async () => {
    await ensureModels({ dir, sources, fetch: fakeFetch() });
    writeFileSync(join(dir, 'b.json'), 'mexido');
    const f = fakeFetch();
    await ensureModels({ dir, sources, fetch: f });
    assert.deepEqual(f.calls, ['https://huggingface.co/org/b/resolve/beef/sub/b.json']);
    assert.deepEqual(readFileSync(join(dir, 'b.json')), Buffer.from(b));
  });

  test('SHA que não confere: apaga o .part, não cria o arquivo e lança', async () => {
    const f = fakeFetch(new Map([['https://huggingface.co/org/a/resolve/c0ffee/a.onnx', new TextEncoder().encode('trocado')]]));
    await assert.rejects(ensureModels({ dir, sources, fetch: f }), /a\.onnx: SHA-256 .* não confere/);
    assert.deepEqual(readdirSync(dir), []);
  });

  test('HTTP com erro lança com o código e a URL', async () => {
    const f = fakeFetch(new Map([['https://huggingface.co/org/a/resolve/c0ffee/a.onnx', 503]]));
    await assert.rejects(ensureModels({ dir, sources, fetch: f }), /HTTP 503 em https:\/\/huggingface\.co\/org\/a/);
  });

  test('offline: não toca na rede e o que falta vira erro com "rode npm run models"', async () => {
    const f = fakeFetch();
    await assert.rejects(ensureModels({ dir, sources, fetch: f, offline: true }), (err: unknown) => {
      assert.ok(err instanceof MissingModelsError);
      assert.match(err.message, /a\.onnx falta/);
      assert.ok(err.message.toLowerCase().includes(MISSING_MODELS_HINT));
      return true;
    });
    assert.deepEqual(f.calls, []);
    await ensureModels({ dir, sources, fetch: f });
    writeFileSync(join(dir, 'a.onnx'), 'mexido');
    await assert.rejects(ensureModels({ dir, sources, offline: true }), /a\.onnx o SHA-256 não confere/);
    writeFileSync(join(dir, 'a.onnx'), a);
    await ensureModels({ dir, sources, offline: true }); // tudo íntegro: passa sem rede
  });
});
