// Build da extensão: esbuild empacota cada entrada como IIFE independente (script injetado não
// aceita import), copia os arquivos estáticos, as licenças, as fontes, os sons de fundo, o runtime do ORT e os
// modelos da voz neural, e gera os ícones PNG.
//   node build.mjs           build único em dist/ (sem rede: os modelos têm de estar em vendor/models)
//   node build.mjs --watch   reconstrói a cada mudança (recarregar a extensão em chrome://extensions)
//   node build.mjs --models  baixa os modelos (commits fixos, SHA-256 conferido) e grava os derivados; não builda
//   node build.mjs --package build e depois release/undertone-<versão>.zip para a Chrome Web Store
//                            (falha se a versão do manifest.json não for a do package.json)
// A pasta dos modelos é vendor/models, ou a de UNDERTONE_MODELS_DIR (útil num worktree, para não baixar de novo).
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { ICON_SIZES, iconPng } from './src/build/icon.ts';
import { MissingModelsError, prepareModels } from './src/build/models.ts';
import { checkVersions, packageFileName, packageSources, writeZip } from './src/build/zip.ts';
import { FONT_FILES, fontFaceCss } from './src/core/fonts.ts';
import { SUPPORT_URL, hasPlaceholder } from './src/core/links.ts';
import { MODELS_DIR, ORT_DIR, ORT_FILES, PACKAGED_MODEL_FILES } from './src/tts/files.ts';

const watch = process.argv.includes('--watch');
const modelsOnly = process.argv.includes('--models');
const pack = process.argv.includes('--package');
const modelsDir = process.env.UNDERTONE_MODELS_DIR || 'vendor/models';
const out = 'dist';
const require = createRequire(import.meta.url);

if (pack && (watch || modelsOnly)) {
  console.error('--package não combina com --watch nem com --models');
  process.exit(1);
}
// Antes de buildar: o pacote só sai com a versão do manifest.json igual à do package.json e com o link de
// apoio de verdade (o marcador da conta do Buy Me a Coffee viraria um link quebrado na loja). O build normal
// não confere nada disso.
let version = '';
if (pack) {
  try {
    const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
    version = checkVersions(readJson('package.json').version, readJson('static/manifest.json').version);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  if (hasPlaceholder(SUPPORT_URL)) {
    console.error(
      `o link de apoio ainda tem o marcador: ${SUPPORT_URL}\n` +
        'Troque o usuário do Buy Me a Coffee no SUPPORT_URL de src/core/links.ts (e no .github/FUNDING.yml) antes de empacotar.',
    );
    process.exit(1);
  }
}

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
// Licenças: a GPL-3.0 do Undertone na raiz, os avisos de terceiros, o texto da Apache-2.0 (Readability,
// wrapper do phonemizer, Kitten TTS) e a OFL de cada fonte junto das fontes. Ver THIRD_PARTY.md.
cpSync('LICENSE', `${out}/LICENSE`);
cpSync('THIRD_PARTY.md', `${out}/THIRD_PARTY.md`);
mkdirSync(`${out}/licenses`, { recursive: true });
// O phonemizer não exporta o LICENSE: sobe de dist/ até a pasta do pacote. O @fontsource exporta "./LICENSE".
cpSync(join(dirname(require.resolve('phonemizer')), '..', 'LICENSE'), `${out}/licenses/Apache-2.0.txt`);
const fontPackages = [...new Set(FONT_FILES.map((f) => f.source.split('/').slice(0, 2).join('/')))];
for (const pkg of fontPackages) {
  cpSync(require.resolve(`${pkg}/LICENSE`), `${out}/fonts/LICENSE-${pkg.split('/')[1]}.txt`);
}
// Voz neural: o runtime do ORT (carregado pelo Worker de ort/) e os modelos, lidos do próprio pacote.
for (const f of ORT_FILES) cpSync(require.resolve(`onnxruntime-web/${f}`), `${out}/${ORT_DIR}${f}`);
for (const f of PACKAGED_MODEL_FILES) cpSync(`${modelsDir}/${f}`, `${out}/${MODELS_DIR}${f}`);
for (const f of FONT_FILES) cpSync(require.resolve(f.source), `${out}/fonts/${f.file}`);
// Leitor de PDF: o worker do pdf.js (build legacy, que roda no Chrome 116 do manifesto), do próprio pacote. Só o
// worker: sem fontes padrão, CMaps nem WASM (o pdf.js usa as fontes do sistema). O aviso da licença vai no
// THIRD_PARTY.md; o texto da Apache-2.0 já está em licenses/.
mkdirSync(`${out}/pdfjs`, { recursive: true });
cpSync(require.resolve('pdfjs-dist/legacy/build/pdf.worker.min.mjs'), `${out}/pdfjs/pdf.worker.min.mjs`);
writeFileSync(`${out}/fonts.css`, fontFaceCss('fonts/') + '\n');
// Sons de fundo (F6): os .opus e os créditos (SOUNDS.md) vão juntos; o make_loops.py fica de fora.
for (const f of readdirSync('assets/sounds')) {
  if (f.endsWith('.opus') || f === 'SOUNDS.md') cpSync(`assets/sounds/${f}`, `${out}/sounds/${f}`);
}
// O de 128 leva 16 px de margem transparente (arte de 96×96): é também o ícone da Web Store. Ver src/build/icon.ts.
for (const [size, inset] of ICON_SIZES) writeFileSync(`${out}/icons/icon-${size}.png`, iconPng(size, inset));

const options = {
  entryPoints: {
    background: 'src/background.ts',
    extract: 'src/extract-entry.ts',
    reader: 'src/reader-page.ts',
    popup: 'src/popup.ts',
    pdf: 'src/pdf-page.ts',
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

// Pacote da Web Store: o conteúdo do dist/ com o manifest.json na raiz do ZIP.
if (pack) {
  const zipPath = `release/${packageFileName(version)}`;
  const { entries, bytes, rawBytes } = writeZip(zipPath, packageSources(out));
  const mb = (n) => (n / 1024 / 1024).toFixed(1);
  console.log(`${zipPath}: ${entries} arquivos, ${mb(bytes)} MB (${mb(rawBytes)} MB sem compressão)`);
}
