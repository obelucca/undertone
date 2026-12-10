# Undertone

Listen to English articles with the spoken word highlighted on screen and a soft sound underneath.

Undertone is a Chrome extension (Manifest V3). Click its icon on an article and it opens the text in a clean
reading tab, reads it aloud with a neural voice that runs on your own computer, highlights each word as it is
spoken, and can play rain, waves or your own music from another tab under the voice, always quieter than it.

It is made for people who read in English and lose focus when the text gets hard. The interface is in
Portuguese (Brazil); the articles it reads are in English.

## Features

- **Clean reading view.** The article is separated from the rest of the page (Mozilla Readability) and opened in
  a tab of its own. Toolbar button or `Alt+Shift+U`.
- **Neural voices that run locally.** Bella (Kitten TTS nano) and Kristin (Piper) run inside the extension with
  ONNX Runtime Web and WebAssembly. No account, no API key, no audio sent anywhere. The voices your browser offers
  are also available.
- **Karaoke highlighting.** The spoken word is marked as it is read. Focus mode enlarges the current paragraph
  and dims the others; the text scrolls along. Double-click any word to jump there. Five speeds, 0.7× to 1.2×.
- **Themes and type.** Paper, Sepia, Gray and Night; Literata, Atkinson Hyperlegible or Georgia; text size, line
  height and column width. The controls can be solid or frosted glass.
- **PDFs.** On a tab showing a PDF (from a website or from your computer), "Ler este PDF" opens it in Undertone's
  own viewer (Mozilla PDF.js): the pages look as in the original, with the spoken word highlighted on them.
  Running headers, footers and page numbers are skipped; scanned or password-protected PDFs are not supported.
- **Ambient sound.** Rain, fireplace, waves, wind, creek or forest: real field recordings (CC0), one at a time,
  lowered a little while the voice speaks.
- **Music from a tab.** Works with music playing in a Chrome tab (e.g., Spotify Web, YouTube Music): click the
  Undertone icon on that tab and choose "Usar esta aba como música". The tab's sound plays through the reader,
  lowered under the voice, and pauses with the reading (or is muted, if you do not let Undertone pause it on that
  site).
- **Remembers where you stopped** in each article and PDF.

## Privacy

Everything happens on your computer. Undertone has no server, no analytics and no account; the voices, sounds and
fonts ship inside the extension, and its own pages make no network requests. The one exception: to read a PDF
from a website, a script in that PDF's tab downloads the same file again from the same site. Articles, preferences and reading
positions are kept in Chrome's extension storage on your device. Details in [PRIVACY.md](PRIVACY.md).

## Install

**From the Chrome Web Store:** [Undertone on the Chrome Web Store](https://chromewebstore.google.com/detail/undertone/ehlplkbachghghobjipfkfceajmogmpb)

**From source** (Node.js 24 or newer):

```bash
npm ci
npm run models   # downloads the neural voice models into vendor/models (~125 MB, once; SHA-256 checked)
npm run build    # builds dist/
```

Then open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `dist` folder.
Chrome 116 or newer.

`npm run package` builds and writes `release/undertone-<version>.zip`, the file uploaded to the Chrome Web Store.

## Tests

```bash
npm run typecheck   # tsc --noEmit
npm test            # node --test, DOM from linkedom
```

The design and behavior are specified in [docs/spec.md](docs/spec.md) (in Portuguese).

## Support

Undertone is free. If you would like to support it, there is a "Apoie o Undertone" link (Buy Me a Coffee) at the
bottom of the popup. It is entirely optional and unlocks nothing.

## License

Undertone is free software under the **GNU General Public License v3.0 or later** ([LICENSE](LICENSE)). The
neural voice uses espeak-ng (GPL-3.0-or-later) through phonemizer.js; publishing the full source here, under the
same license, is how the GPL is honored.

## Third-party software

Undertone ships ONNX Runtime Web (MIT), phonemizer.js (Apache-2.0) with espeak-ng (GPL-3.0-or-later), Mozilla
Readability (Apache-2.0), the Kitten TTS (Apache-2.0) and Piper (MIT) voice models, the Literata and Atkinson
Hyperlegible fonts (SIL OFL 1.1) and CC0 sound recordings. Versions, sources and license texts:
[THIRD_PARTY.md](THIRD_PARTY.md) (in Portuguese).

Spotify, YouTube Music and other names are trademarks of their owners. Undertone is not affiliated with them.

---

## Em português

O Undertone é uma extensão do Chrome para ouvir artigos em inglês com a palavra falada marcada na tela e um som
ambiente por baixo, mais baixo que a voz. A interface é em português.

- **Recursos:** leitura limpa do artigo numa aba própria; vozes neurais que rodam no próprio computador (Bella e
  Kristin) ou as vozes do navegador; marcação da palavra (karaokê) e modo foco; temas Papel, Sépia, Cinza e
  Noite, com controles sólidos ou de vidro; leitura de PDFs nas próprias páginas, com a palavra marcada nelas;
  sons de chuva, lareira, ondas, vento, riacho e floresta; e a música de outra aba do Chrome (por exemplo,
  Spotify Web ou YouTube Music), que abaixa sob a voz e pausa junto com a leitura.
- **Privacidade:** tudo fica no computador. Sem servidor, sem telemetria e sem conta. As páginas da extensão não
  acessam a rede; para ler um PDF de um site, um script na aba do PDF baixa de novo o mesmo arquivo do mesmo
  site. Detalhes em [PRIVACY.md](PRIVACY.md).
- **Instalar:** pela [Chrome Web Store](https://chromewebstore.google.com/detail/undertone/ehlplkbachghghobjipfkfceajmogmpb) ou pelo código: `npm ci`, `npm run models`, `npm run build`
  e "Carregar sem compactação" com a pasta `dist` em `chrome://extensions` (modo do desenvolvedor).
- **Testes:** `npm run typecheck` e `npm test`.
- **Apoio:** o Undertone é gratuito. Quem quiser apoiar encontra o link "Apoie o Undertone" (Buy Me a Coffee) no
  rodapé do popup. É opcional e não libera nada.
- **Licença:** GPL-3.0-or-later ([LICENSE](LICENSE)). Terceiros e licenças: [THIRD_PARTY.md](THIRD_PARTY.md).
