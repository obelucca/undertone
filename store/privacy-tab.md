# Aba "Privacy practices" (Práticas de privacidade)

Respostas para colar no painel. O painel é em inglês: os textos a colar estão em inglês, com a explicação em
português. Conferidas contra o código (`static/manifest.json`, `src/core/library.ts`, `src/core/settings.ts`,
`src/core/music-host.ts`, `src/popup.ts`) e a spec em 09/12/2026. A política inteira está em `PRIVACY.md`.

## Single purpose (propósito único)

> Undertone reads English articles aloud in a clean reading tab, highlighting each spoken word, with optional
> background audio (an ambient sound, or the music of another Chrome tab) kept quieter than the voice.

Por que assim: a política pede um propósito "estreito e fácil de entender", e que todo recurso sirva a ele. O som
ambiente e a música de outra aba entram como **o fundo da leitura em voz alta** (abaixam sob a voz e pausam com
ela), e não como um player à parte. Ver a dúvida 1 no fim.

## Permission justification (justificativa por permissão)

**activeTab**

> When the user clicks the Undertone icon (or presses its shortcut) on a tab, activeTab lets Undertone read that
> tab's article once, to open it in the reader. For the music feature, the same click is the user gesture Chrome
> requires before tabCapture can capture that tab's audio. No access to any other tab.

**scripting**

> Used with activeTab to inject the article extractor (Mozilla Readability, bundled in the package) into the tab
> the user chose, and, for the music feature, to inject a small function into the connected music tab that pauses
> and resumes its audio/video elements together with the reading. All injected code is part of the package.

**storage**

> Saves, only on the user's device: the articles the user opened (last 30), preferences (theme, font, voice,
> volumes) and where they stopped reading, in chrome.storage.local; and the state of the music connection in
> chrome.storage.session, cleared when the browser closes. Nothing is synced or sent anywhere.

**tabCapture**

> Plays the sound of the tab the user chose as music (for example, a music site in another tab) inside the reader
> tab, mixed under the voice and lowered while the voice speaks. The stream is played locally only; it is never
> recorded, saved or transmitted. Only the tab where the user clicked the icon can be captured.

**Host permissions: optional_host_permissions `https://*/*` and `http://*/*`**

> Optional: nothing is granted at install. When the user connects a tab as music, the popup asks, inside that
> click, for access to that one site only (for example https://open.spotify.com/*). It is used only to pause and
> resume the media in that tab when the reading pauses and resumes. If the user refuses, the music still plays and
> is muted instead of paused. Both schemes are listed because music can come from any site, including http radio
> streams and local players.

## Remote code (código remoto)

Resposta: **No, I am not using remote code.**

Se pedir explicação:

> All code is in the package. The WebAssembly of ONNX Runtime Web (ort/ort-wasm-simd-threaded.wasm) and the
> JavaScript build of espeak-ng (inside voice-worker.js) come from the npm packages and are bundled at build time.
> The voice models are files inside the package. The extension pages use the CSP
> "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'", so no script, worker or fetch can
> come from outside the package. There is no eval of strings. The source is public at
> https://github.com/obelucca/undertone.

Por que é "não": a política só considera código remoto o que é baixado e executado de fora do pacote. O
`'wasm-unsafe-eval'` só permite compilar WebAssembly, e o único `.wasm` vem do próprio pacote (`'self'`).

## Data usage (uso de dados)

A FAQ de dados do usuário diz que é preciso declarar o tratamento **mesmo quando o dado só é processado ou
guardado no computador da pessoa** ("even when data is processed or stored locally on a user's device and is not
transmitted to external servers or third parties"). Por isso marcamos o que a extensão guarda localmente, mesmo
sem nada sair da máquina.

| categoria | marcar? | por quê |
|---|---|---|
| Personally identifiable information | **Não** | não pede nem guarda nome, e-mail, endereço ou documento. O texto de um artigo pode ter nomes, mas é conteúdo do site (ver "Website content") |
| Health information | **Não** | nada |
| Financial and payment information | **Não** | nada. O link de apoio só abre a página do Buy Me a Coffee numa aba nova; a extensão não manda nada para lá e não vê o pagamento |
| Authentication information | **Não** | sem conta, senha, token ou cookie |
| Personal communications | **Não** | nada |
| Location | **Não** | nada (nem IP: a extensão não acessa a rede) |
| Web history | **Sim** | guarda, no `chrome.storage.local`, o endereço, o título e a hora de abertura de cada artigo que a pessoa abre no Undertone (até 30) e o endereço das páginas com posição de leitura (até 200). É só das páginas que ela pediu para abrir, não o histórico de navegação, mas é lista de páginas com título e hora |
| User activity | **Não** | não registra cliques, teclas, rolagem nem ponteiro. A posição de leitura (o número da palavra) está coberta em "Web history"/"Website content" |
| Website content | **Sim** | o texto do artigo (HTML limpo pelo Readability), o título e o autor, guardados no `chrome.storage.local` para a tela de leitura. Também o título da aba da música, no `chrome.storage.session` |

Texto para o campo de justificativa, se o painel pedir:

> Website content and web history are handled only on the user's device: the article the user chose to open
> (address, title, author, cleaned text, time opened; last 30) and the reading position per page address (up to
> 200) are stored in chrome.storage.local so the reader can show them. Nothing is transmitted to the developer or
> to anyone else; there is no server.

### As três certificações (marcar as três)

- [x] I do not sell or transfer user data to third parties, outside of the approved use cases.
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes.

As três são verdade: não há transferência nenhuma, e o que fica guardado serve só à leitura.

## Privacy policy URL

`https://github.com/obelucca/undertone/blob/main/PRIVACY.md` (depois de criar o repositório e subir a `main`).

## Link de apoio (Buy Me a Coffee)

O link "Apoie o Undertone" do rodapé do popup só abre a página do Buy Me a Coffee numa aba nova quando a pessoa
clica nele (`chrome.tabs.create`, que não pede permissão). A extensão não manda dado nenhum para lá, não carrega
nada de lá e não sabe se houve pagamento. Por isso nada muda nas respostas acima.

## Dúvidas

1. **Propósito único.** Um revisor pode ler "leitura em voz alta" + "som ambiente" + "música de outra aba" como
   recursos sem relação. A defesa está no texto: o fundo existe para a leitura (abaixa sob a voz, pausa com ela).
   Se recusarem, o caminho é reforçar isso na descrição, não separar a extensão.
2. **Web history: sim ou não.** Marquei "sim" por honestidade: a lista dos 30 artigos (endereço, título, hora) e as
   200 posições por endereço são dados de páginas visitadas, ainda que só das escolhidas. Marcar "não" deixa a
   ficha mais limpa, mas fica em desacordo com a `PRIVACY.md` se alguém olhar. Decisão sua.
3. **Vozes "(online)" do navegador.** Se a pessoa escolher uma voz remota do Chrome (as "Google ..."), é o Chrome
   que manda o texto ao Google. Não é a extensão que transmite, então não entra como "transfer" nas certificações,
   mas está declarado na `PRIVACY.md`.
4. **Imagens do artigo.** A tela de leitura mostra as imagens a partir do site de origem (sem referrer e sem
   cookies, pelo COEP `credentialless`). É uma requisição ao site do próprio artigo, e não a um servidor nosso;
   também está declarado na `PRIVACY.md`.
