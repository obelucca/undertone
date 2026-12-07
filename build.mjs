// Build da extensão: esbuild empacota cada entrada como IIFE independente (script injetado não
// aceita import), copia os arquivos estáticos, as fontes, os sons de fundo, o runtime do ORT e os modelos da
// voz neural, e gera os ícones PNG.
//   node build.mjs           build único em dist/ (sem rede: os modelos têm de estar em vendor/models)
//   node build.mjs --watch   reconstrói a cada mudança (recarregar a extensão em chrome://extensions)
//   node build.mjs --models  baixa os modelos (commits fixos, SHA-256 conferido) e grava os derivados; não builda
// A pasta dos modelos é vendor/models, ou a de UNDERTONE_MODELS_DIR (útil num worktree, para não baixar de novo).
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';
import { MissingModelsError, prepareModels } from './src/build/models.ts';
import { FONT_FILES, fontFaceCss } from './src/core/fonts.ts';
import { MODELS_DIR, ORT_DIR, ORT_FILES, PACKAGED_MODEL_FILES } from './src/tts/files.ts';

const watch = process.argv.includes('--watch');
const modelsOnly = process.argv.includes('--models');
const modelsDir = process.env.UNDERTONE_MODELS_DIR || 'vendor/models';
const out = 'dist';
const require = createRequire(import.meta.url);

// Modelos: `--models` baixa o que faltar; o build normal só confere (offline) e falha com "rode npm run models".
try {
  await prepareModels({ dir: modelsDir, offline: !modelsOnly, log: (m) => console.log(m) });
} catch (err) {
  if (!(err instanceof MissingModelsError)) throw err;
  console.error(err.message);
  process.exit(1);
}
if (modelsOnly) {
  console.log(`modelos prontos em ${modelsDir}`);
  process.exit(0);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/fonts`, { recursive: true });
mkdirSync(`${out}/icons`, { recursive: true });
mkdirSync(`${out}/sounds`, { recursive: true });
mkdirSync(`${out}/${ORT_DIR}`, { recursive: true });
mkdirSync(`${out}/${MODELS_DIR}`, { recursive: true });

cpSync('static', out, { recursive: true });
cpSync('THIRD_PARTY.md', `${out}/THIRD_PARTY.md`);
// Voz neural: o runtime do ORT (carregado pelo Worker de ort/) e os modelos, lidos do próprio pacote.
for (const f of ORT_FILES) cpSync(require.resolve(`onnxruntime-web/${f}`), `${out}/${ORT_DIR}${f}`);
for (const f of PACKAGED_MODEL_FILES) cpSync(`${modelsDir}/${f}`, `${out}/${MODELS_DIR}${f}`);
for (const f of FONT_FILES) cpSync(require.resolve(f.source), `${out}/fonts/${f.file}`);
writeFileSync(`${out}/fonts.css`, fontFaceCss('fonts/') + '\n');
// Sons de fundo (F6): os .opus e os créditos (SOUNDS.md) vão juntos; o make_loops.py fica de fora.
for (const f of readdirSync('assets/sounds')) {
  if (f.endsWith('.opus') || f === 'SOUNDS.md') cpSync(`assets/sounds/${f}`, `${out}/sounds/${f}`);
}
for (const size of [16, 32, 48, 128]) writeFileSync(`${out}/icons/icon-${size}.png`, icon(size));

const options = {
  entryPoints: {
    background: 'src/background.ts',
    extract: 'src/extract-entry.ts',
    reader: 'src/reader-page.ts',
    popup: 'src/popup.ts',
  },
  outdir: out,
  bundle: true,
  format: 'iife',
  target: 'chrome120',
  sourcemap: watch ? 'inline' : false,
  minify: !watch,
  legalComments: 'none',
  logLevel: 'info',
};

// O Worker da voz é outro build: o onnxruntime-web com o .wasm de fora (ort/, não embutido em base64) e os
// módulos do Node, que o ORT e o phonemizer só tocam quando rodam no Node, de fora do bundle. Os avisos de
// licença dos pacotes de terceiros vão no fim do arquivo (legalComments: 'eof'); ver THIRD_PARTY.md.
const workerOptions = {
  ...options,
  entryPoints: { 'voice-worker': 'src/tts/worker.ts' },
  legalComments: 'eof',
  conditions: ['onnxruntime-web-use-extern-wasm'],
  external: [...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
};

if (watch) {
  for (const o of [options, workerOptions]) await (await esbuild.context(o)).watch();
} else {
  await Promise.all([esbuild.build(options), esbuild.build(workerOptions)]);
}

// Ícone: quadrado arredondado azul-tinta com as barras de onda do logo, desenhado com
// supersampling 4x e codificado num PNG mínimo (sem dependência de canvas).
function icon(size) {
  const ss = 4, n = size * ss;
  const bars = [[0.22, 0.10], [0.36, 0.34], [0.50, 0.58], [0.64, 0.26], [0.78, 0.10]]; // [x central, altura]
  const barW = 0.085, radius = 0.22;
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bg = 0, fg = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x * ss + sx + 0.5) / n, v = (y * ss + sy + 0.5) / n;
          if (!insideRounded(u, v, radius)) continue;
          bg++;
          for (const [cx, h] of bars) {
            // cápsula vertical: distância até o segmento central menor que meia largura
            const dy = Math.max(0, Math.abs(v - 0.5) - h / 2);
            if (Math.hypot(u - cx, dy) <= barW / 2) { fg++; break; }
          }
        }
      }
      const total = ss * ss, a = bg / total, f = bg ? fg / bg : 0;
      const i = (y * size + x) * 4;
      px[i] = Math.round(0x2f + (0xff - 0x2f) * f);
      px[i + 1] = Math.round(0x4b + (0xff - 0x4b) * f);
      px[i + 2] = Math.round(0x7c + (0xff - 0x7c) * f);
      px[i + 3] = Math.round(255 * a);
    }
  }
  return png(size, size, px);
}

function insideRounded(u, v, r) {
  const cx = Math.min(Math.max(u, r), 1 - r), cy = Math.min(Math.max(v, r), 1 - r);
  return Math.hypot(u - cx, v - cy) <= r;
}

function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function crc32(buf) {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
