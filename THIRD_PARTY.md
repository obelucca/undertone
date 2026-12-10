# Terceiros no Undertone

O Undertone é software livre, distribuído sob a **GPL-3.0-or-later** (texto em [`LICENSE`](LICENSE), que o build
copia para a raiz do `dist/`). O código-fonte completo, com o `package-lock.json` que fixa a versão de cada
dependência abaixo, está em **https://github.com/obelucca/undertone**.

Este arquivo lista tudo o que vai dentro do pacote (`dist/` e o `.zip` da Chrome Web Store) e não é código do
Undertone, com a licença de cada parte. Os modelos da voz neural são baixados **no build** (`npm run models`), de
commits fixos, e conferidos por SHA-256 (lista em `src/build/models.ts`). As páginas da extensão não acessam a
rede em tempo de execução. Para abrir um PDF da web, um script posto na aba do PDF busca o arquivo de novo no mesmo
site, com os cookies da aba, e passa os bytes para o leitor de PDF; o PDF do computador é lido do disco.

## O que vai no pacote

| no `dist/` | o que é | licença | texto da licença no pacote |
|---|---|---|---|
| `background.js`, `popup.js`, `reader.js`, `pdf.js`, `extract.js`, `voice-worker.js`, `*.html`, `fonts.css`, `icons/` | código e ícones do Undertone | GPL-3.0-or-later | `LICENSE` |
| dentro do `extract.js` | `@mozilla/readability` 0.6 | Apache-2.0 | `licenses/Apache-2.0.txt` |
| dentro do `pdf.js` e em `pdfjs/pdf.worker.min.mjs` | PDF.js 6.5.438 (`pdfjs-dist`, build legacy) | Apache-2.0 | `licenses/Apache-2.0.txt`, e o aviso no começo do `pdfjs/pdf.worker.min.mjs` |
| dentro do `voice-worker.js` | phonemizer.js 1.2.1, com o **espeak-ng** compilado para JavaScript | Apache-2.0 (wrapper) e **GPL-3.0-or-later** (espeak-ng) | `licenses/Apache-2.0.txt` e `LICENSE` |
| dentro do `voice-worker.js` e em `ort/` | onnxruntime-web 1.31.1 | MIT | abaixo, e no aviso no fim do `voice-worker.js` |
| `models/kitten_tts_nano_v0_8.onnx`, `models/config.json`, `models/bella.f32` | Kitten TTS nano 0.8 | Apache-2.0 | `licenses/Apache-2.0.txt` |
| `models/en_US-kristin-medium.aligned.onnx`, `models/en_US-kristin-medium.onnx.json` | Piper, voz kristin | MIT (repositório); gravações em domínio público | abaixo |
| `fonts/literata-*.woff2` | Literata (via `@fontsource/literata`) | SIL OFL 1.1 | `fonts/LICENSE-literata.txt` |
| `fonts/atkinson-*.woff2` | Atkinson Hyperlegible (via `@fontsource/atkinson-hyperlegible`) | SIL OFL 1.1 | `fonts/LICENSE-atkinson-hyperlegible.txt` |
| `sounds/*.opus` | gravações de campo do Freesound | CC0 1.0 | créditos em `sounds/SOUNDS.md` |

O `licenses/Apache-2.0.txt` é o texto da Apache License 2.0 como vem no pacote npm do phonemizer.

## phonemizer.js 1.2.1 e espeak-ng

- O wrapper JavaScript é Apache-2.0; ele **embute o espeak-ng**, compilado para JavaScript com wasm2js, que é
  **GPL-3.0-or-later**. Os dois vão dentro do `voice-worker.js`.
- O Undertone é distribuído sob a **GPL-3.0-or-later**, e é assim que se cumpre a GPL do espeak-ng: o pacote
  inteiro sai sob a mesma licença, com o código-fonte em **https://github.com/obelucca/undertone**. A Apache-2.0
  do wrapper é compatível com a GPL-3.0.
- O código-fonte correspondente da parte do espeak-ng é o do phonemizer.js 1.2.1 (o build e os fontes do
  espeak-ng que ele compila) e o do próprio espeak-ng:
  https://github.com/xenova/phonemizer.js e https://github.com/espeak-ng/espeak-ng
- O espeak-ng é copyright dos seus autores (Jonathan Duddington, Reece H. Dunn e colaboradores). Sem garantia:
  ver as seções 15 e 16 do `LICENSE`.

## @mozilla/readability 0.6

- Separa o texto do artigo do resto da página. Vai dentro do `extract.js`, minificado.
- https://github.com/mozilla/readability

```
Copyright (c) 2010 Arc90 Inc

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

   http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## PDF.js 6.5.438 (pdfjs-dist)

- Abre e desenha os PDFs no leitor de PDF (`pdf.html`). Vai minificado dentro do `pdf.js` (a biblioteca da página;
  o nome do arquivo é do Undertone, não do projeto) e, como vem do npm, em `pdfjs/pdf.worker.min.mjs` (o worker,
  com o aviso de licença no começo do arquivo). É o build `legacy`, que roda no Chrome 116 do manifesto.
- Só a biblioteca e o worker: as fontes padrão (`standard_fonts/`), os CMaps e os decodificadores em WASM do pacote
  npm não vão para o pacote.
- O CSS da camada de texto em `src/core/pdf-styles.ts` é uma redução do `web/pdf_viewer.css` do mesmo pacote
  (Apache-2.0).
- https://github.com/mozilla/pdf.js

```
Copyright 2024 Mozilla Foundation

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## onnxruntime-web 1.31.1

- Licença: MIT (Microsoft Corporation), texto abaixo.
- No pacote: o bundle do Worker (`voice-worker.js`, com o aviso do ORT no fim do arquivo) e
  `ort/ort-wasm-simd-threaded.{mjs,wasm}`, copiados como vêm do npm (o `.mjs` não traz aviso de licença).
- O pacote npm não traz `LICENSE` nem `ThirdPartyNotices`. Os avisos das bibliotecas que o runtime do ORT
  embute (compiladas no `.wasm`) estão no ThirdPartyNotices do repositório, na versão usada:
  https://github.com/microsoft/onnxruntime/blob/v1.31.1/ThirdPartyNotices.txt
- https://github.com/microsoft/onnxruntime

```
MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Kitten TTS nano 0.8 (voz padrão, Bella)

- Licença: Apache-2.0 (KittenML). Texto em `licenses/Apache-2.0.txt`.
- Repositório `KittenML/kitten-tts-nano-0.8-fp32`, commit `e73cfb095bd949c786ccdcf3b8ab04eb36c47442`.
- No pacote: `models/kitten_tts_nano_v0_8.onnx`, `models/config.json` e `models/bella.f32`. O `bella.f32` são os
  estilos da voz `expr-voice-2-f` tirados do `voices.npz` no build, como float32 (400 × 256), sem outra mudança.

## Piper, voz kristin (en_US, medium)

- Gravações do LibriVox, em domínio público; o repositório `rhasspy/piper-voices` é MIT.
- Commit `7e394cbe8861b97c4b4bccbae60f2ce57dcd916f`, arquivos `en/en_US/kristin/medium/en_US-kristin-medium.onnx`
  e `.onnx.json`.
- No pacote: `models/en_US-kristin-medium.aligned.onnx` e `models/en_US-kristin-medium.onnx.json`.

### Nota sobre o patch de alinhamento

O `en_US-kristin-medium.aligned.onnx` é o modelo original com **uma saída a mais**: o tensor do único nó `Ceil`
do grafo (`/Ceil_output_0`), que dá quantos quadros de 256 amostras cada fonema dura. Os pesos e os nós não
mudam. É a técnica do `patch_voice_with_alignment` do piper1-gpl (GPL-3.0), **reimplementada** em
`src/build/models.ts` (`patchPiperAlignment`), sem código de lá: o build acrescenta um `ValueInfoProto` com o
nome do tensor ao campo `output` do `GraphProto`. O SHA-256 do resultado também é fixado.

## Fontes: Literata e Atkinson Hyperlegible

- As duas são **SIL Open Font License 1.1**, empacotadas pelo Fontsource (`@fontsource/literata` e
  `@fontsource/atkinson-hyperlegible`), no subconjunto latin, em `.woff2`. Lista dos arquivos em
  `src/core/fonts.ts`.
- Literata: Copyright 2017 The Literata Project Authors (https://github.com/googlefonts/literata).
- Atkinson Hyperlegible: Copyright 2020 Braille Institute of America, Inc.
- O texto da OFL de cada uma vai junto das fontes: `fonts/LICENSE-literata.txt` e
  `fonts/LICENSE-atkinson-hyperlegible.txt` (os `LICENSE` dos pacotes do Fontsource, copiados pelo build). A OFL
  permite embutir e redistribuir as fontes com o software, desde que não sejam vendidas sozinhas. Os arquivos vão
  como vêm do Fontsource; o prefixo "Undertone" no nome da família fica só no `@font-face` do `fonts.css`.

## Sons de fundo

- Seis gravações de campo do Freesound, todas **CC0 1.0** (domínio público): permitem redistribuir e modificar
  sem atribuição. Autor, página e receita de cada uma em [`assets/sounds/SOUNDS.md`](assets/sounds/SOUNDS.md),
  copiado para `dist/sounds/SOUNDS.md`.
