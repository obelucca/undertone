# Terceiros na voz neural do Undertone

O que vai dentro do pacote (`dist/`) para a voz neural rodar no próprio computador. Os modelos são baixados
**no build** (`npm run models`), de commits fixos, e conferidos por SHA-256 (lista em
`src/build/models.ts`). A extensão não acessa a rede em tempo de execução.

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

## phonemizer.js 1.2.1

- O wrapper JavaScript é Apache-2.0, mas **embute o espeak-ng, que é GPL-3.0** (compilado para JavaScript com
  wasm2js).
- Aceito porque o Undertone é de uso pessoal e não é distribuído. **Não publicar na Chrome Web Store (nem
  distribuir o pacote) sem rever esta dependência**: distribuir o binário obriga a cumprir a GPL-3.0.
- https://github.com/xenova/phonemizer.js e https://github.com/espeak-ng/espeak-ng

## Kitten TTS nano 0.8 (voz padrão, Bella)

- Licença: Apache-2.0 (KittenML).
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
