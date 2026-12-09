# Undertone privacy policy

*Last updated: December 9, 2026. Versão em português abaixo.*

Undertone is a Chrome extension that reads English articles aloud, highlights the spoken word and can play an
ambient sound or the music of another tab under the voice. This policy describes everything it does with your
data. The full source code is public at https://github.com/obelucca/undertone.

## In short

- **Nothing leaves your computer.** Undertone has no server, no analytics or telemetry, no ads and no account.
  The extension makes no network requests of its own: the voices, sounds and fonts are inside the extension
  package.
- **We do not collect, sell or share any data**, because nothing is sent to us or to anyone else.

## What is stored, and where

Everything below stays in Chrome's storage for this extension, on your device. Nobody else, including the
developer, can see it.

**In `chrome.storage.local`** (kept until you uninstall the extension):

- **The articles you open in Undertone**: the address of the page, the title, author and site name, the
  language, the article text as cleaned-up HTML, and when it was opened. Only the **30 most recent** are kept;
  opening the same address again replaces its old copy, and if Chrome's storage limit is reached the oldest
  articles are deleted first.
- **Your preferences**: theme, font, text size, line height, column width, focus mode, speed, chosen voice,
  volumes, ambient sound and whether the settings card is open.
- **Where you stopped reading**: for up to **200** articles, the page address (without the `#` part) and the
  number of the word you were on. The oldest are removed first.

**In `chrome.storage.session`** (memory only, cleared when you close Chrome):

- **The music connection**: which tab is connected as music (its tab number, site and title), which reader
  tabs are open, and whether Undertone paused that tab's media.

Uninstalling Undertone deletes all of it.

## When Undertone reads a page

Undertone reads the content of a page **only when you ask**: when you click "Abrir no Undertone" in its popup or
press its keyboard shortcut (`Alt+Shift+U`) on that tab. It then extracts the article text from that one tab and
stores it as described above. It never reads pages in the background and keeps no browsing history.

## Music from another tab

When you choose "Usar esta aba como música" on a tab, Undertone uses Chrome's tab capture to play that tab's
sound through the reader, mixed under the voice. **The audio is played locally and is never recorded, saved or
sent anywhere.** The capture ends when you disconnect, close the tab or close the reader.

## Things that can involve the network (and are not Undertone)

- **Images inside an article** are shown from the address where the site published them, as the original page
  would show them. They are requested without sending the address of the page you were on (no referrer) and
  without cookies.
- **Browser voices.** Undertone's own voices (Bella and Kristin) run on your computer. If you choose instead one of
  the voices that Chrome provides and that are marked "(online)" in the voice list, Chrome itself sends the text
  being read to that voice's provider (for example, Google) to synthesize it. That is Chrome's feature, under
  the provider's privacy policy; Undertone does not choose those voices for you.
- **The support link.** The "Apoie o Undertone" link at the bottom of the popup only opens the Buy Me a Coffee
  page in a new tab when you click it. Undertone sends nothing to that site; anything you do there is between you
  and Buy Me a Coffee.

## Permissions

- **`activeTab`**: lets Undertone read the article of the tab you are on, and capture its sound for the music
  feature, only after you click the Undertone icon on it.
- **`scripting`**: runs the article extractor in that tab, and pauses or resumes the media in the music tab.
- **`storage`**: keeps the articles, preferences and reading positions listed above, on your device.
- **`tabCapture`**: plays the sound of the tab you chose as music inside the reader.
- **Site access (optional, `http://*/*` and `https://*/*`)**: nothing is granted at install. When you connect a
  tab as music, Undertone asks for access to **that site only** (for example, `https://open.spotify.com`), and
  uses it only to pause and resume the media in that tab together with the reading. If you refuse, the music
  still plays and is muted instead of paused. You can remove the access at any time on the extension's details
  page in `chrome://extensions`.

## Children

Undertone is not directed at children and, since it collects nothing, holds no data about anyone.

## Changes

Any change to this policy is published in this file in the public repository, with a new date at the top.

## Contact

Questions and requests: open an issue at https://github.com/obelucca/undertone/issues.

---

# Política de privacidade do Undertone

*Atualizada em 9 de dezembro de 2026.*

O Undertone é uma extensão do Chrome que lê artigos em inglês em voz alta, marca a palavra falada e pode tocar
um som ambiente ou a música de outra aba por baixo da voz. Esta política descreve tudo o que ele faz com os seus
dados. O código-fonte completo é público em https://github.com/obelucca/undertone.

## Em resumo

- **Nada sai do seu computador.** O Undertone não tem servidor, análise de uso, telemetria, anúncios nem conta.
  A extensão não faz nenhum acesso à rede por conta própria: as vozes, os sons e as fontes vêm dentro do pacote.
- **Não coletamos, vendemos nem compartilhamos dados**, porque nada é enviado para nós nem para ninguém.

## O que fica guardado, e onde

Tudo abaixo fica no armazenamento do Chrome desta extensão, no seu computador. Ninguém mais, nem o
desenvolvedor, tem acesso.

**No `chrome.storage.local`** (fica até você desinstalar a extensão):

- **Os artigos que você abre no Undertone**: o endereço da página, o título, o autor e o nome do site, o idioma,
  o texto do artigo em HTML limpo e quando ele foi aberto. Ficam só os **30 mais recentes**; abrir o mesmo
  endereço de novo substitui a cópia antiga, e se o limite de armazenamento do Chrome for atingido os mais
  antigos são apagados primeiro.
- **Suas preferências**: tema, fonte, tamanho do texto, entrelinha, largura da coluna, modo foco, velocidade, voz
  escolhida, volumes, som ambiente e se o cartão de ajustes está aberto.
- **Onde você parou de ler**: para até **200** artigos, o endereço da página (sem a parte depois do `#`) e o
  número da palavra em que você estava. Os mais antigos saem primeiro.

**No `chrome.storage.session`** (só na memória, apagado quando você fecha o Chrome):

- **A conexão da música**: qual aba está conectada como música (o número da aba, o site e o título), quais abas
  do leitor estão abertas e se o Undertone pausou a mídia daquela aba.

Desinstalar o Undertone apaga tudo isso.

## Quando o Undertone lê uma página

O Undertone lê o conteúdo de uma página **só quando você pede**: quando você clica em "Abrir no Undertone" no
popup ou usa o atalho (`Alt+Shift+U`) naquela aba. Ele então extrai o texto do artigo daquela aba e o guarda como
descrito acima. Ele nunca lê páginas em segundo plano e não guarda histórico de navegação.

## Música de outra aba

Quando você escolhe "Usar esta aba como música" numa aba, o Undertone usa a captura de aba do Chrome para tocar o
som dela no leitor, misturado por baixo da voz. **O áudio toca só no seu computador e nunca é gravado, salvo ou
enviado.** A captura acaba quando você desconecta, fecha a aba ou fecha o leitor.

## O que pode envolver a rede (e não é o Undertone)

- **As imagens do artigo** são mostradas a partir do endereço em que o site as publicou, como a página original
  mostraria. O pedido vai sem o endereço da página em que você estava (sem referrer) e sem cookies.
- **Vozes do navegador.** As vozes do próprio Undertone (Bella e Kristin) rodam no seu computador. Se você
  escolher, em vez delas, uma das vozes que o Chrome oferece e que aparecem marcadas "(online)" na lista, o
  próprio Chrome envia o texto lido ao fornecedor daquela voz (por exemplo, o Google) para sintetizá-lo. Isso é
  um recurso do Chrome, sob a política de privacidade do fornecedor; o Undertone não escolhe essas vozes por você.
- **O link de apoio.** O link "Apoie o Undertone", no rodapé do popup, só abre a página do Buy Me a Coffee numa
  aba nova quando você clica nele. O Undertone não envia nada a esse site; o que você fizer lá é entre você e o
  Buy Me a Coffee.

## Permissões

- **`activeTab`**: deixa o Undertone ler o artigo da aba em que você está, e capturar o som dela para a música,
  só depois que você clica no ícone do Undertone nela.
- **`scripting`**: roda o extrator do artigo naquela aba e pausa ou retoma a mídia da aba da música.
- **`storage`**: guarda os artigos, as preferências e as posições de leitura descritos acima, no seu computador.
- **`tabCapture`**: toca no leitor o som da aba que você escolheu como música.
- **Acesso a sites (opcional, `http://*/*` e `https://*/*`)**: nada é concedido na instalação. Quando você conecta
  uma aba como música, o Undertone pede acesso **só àquele site** (por exemplo, `https://open.spotify.com`), e o
  usa só para pausar e retomar a mídia daquela aba junto com a leitura. Se você recusar, a música toca igual e
  fica sem som em vez de pausar. Você pode tirar o acesso quando quiser, nos detalhes da extensão em
  `chrome://extensions`.

## Crianças

O Undertone não é voltado a crianças e, como não coleta nada, não tem dado de ninguém.

## Mudanças

Qualquer mudança nesta política é publicada neste arquivo, no repositório público, com a data nova no topo.

## Contato

Dúvidas e pedidos: abra uma issue em https://github.com/obelucca/undertone/issues.
