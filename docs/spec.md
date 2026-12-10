# Undertone — especificação do MVP (v0.1)

Extensão do Chrome (Manifest V3) para quem lê artigos em inglês e perde a atenção quando o texto
fica difícil: o artigo vira áudio, a palavra falada é marcada na tela e um som ambiente toca por
baixo da voz, mais baixo que ela (como isso é garantido: seção do som ambiente).

Design aprovado: canvas https://claude.ai/artifact/D7xnRS22pq9M97fa8usL3q — **o texto da opção B
("Foco total") com a gaveta da opção A ("Coluna e gaveta")**. Desde a F5, o controlador é a **opção C
("Ilha partida")** do canvas "Undertone — ilha do controlador", e a gaveta segue a prancha "Gaveta
centralizada" do mesmo canvas. Desde a F7, o painel de ajustes seguia a prancha P2 e o popup a prancha
Popup de abertura; o modo sobre a página foi removido. Na M2, os ajustes viraram uma gaveta na lateral
direita (prancha "Coluna e gaveta" do canvas "Undertone — tela de leitura e controlador"). Desde 09/12/2026,
por escolha do Cleber, são um **cartão preto flutuando à direita, sempre por cima da página**, na prancha
**"P1 · Cartão flutuante à direita"** do canvas "Undertone — ilha do controlador" (sem as pílulas do
cabeçalho e com o × dentro do cartão, também pedidos dele).

## Decisões tomadas

| tema | decisão |
|---|---|
| voz | Web Speech API do navegador (grátis). Voz paga fica para a v0.2, atrás da mesma interface |
| música | **aba do Chrome por `tabCapture`**, decidido pelo Cleber em 09/12/2026: o som de uma aba (Spotify Web, YouTube Music, Deezer, SoundCloud, qualquer site), tocado pelo leitor (M1, ver "Música"). Sem login nem API de terceiros |
| empacotamento | TypeScript + esbuild (IIFE por entrada), sem framework de UI |
| testes | `node --test` com type stripping do Node 24 e `linkedom` para DOM |

## Abrir no Undertone

O background injeta `extract.js` na aba (`activeTab`), recebe o `Article`, grava em
`chrome.storage.local` como `article:<id>` e abre `reader.html#<id>` numa aba nova. Guardar no máximo os
30 artigos mais recentes (lista `articles` com os ids). A página do leitor monta a tela com
`mountReader(host, article)` (o terceiro argumento, `deps`, é só dos testes).

O modo "Ouvir nesta página" (leitor por cima do site, num shadow root) existiu até a F6 e foi
**removido na F7**, com o `content.ts`, a trava de scroll, o comando `Alt+Shift+L`, a mensagem
`open-article` e os `web_accessible_resources`.

Entradas: o popup (um botão) e o atalho `Alt+Shift+U`; a única mensagem é `open-reader`, e só a aceita
quem é página da extensão sem aba (o popup). Página onde não dá para injetar (chrome://, Web Store, PDF)
ou sem artigo: mensagem clara no popup ("Não achei um artigo nesta página. Abra a página do texto e tente
de novo." / "O Chrome não deixa extensões lerem esta página.").

### Popup

O popup é um cartão preto no estilo das ilhas do leitor; numa janela de popup, o próprio body faz o papel de cartão. Fundo `#0A0A0C`, 320 px de largura, padding de 18, intervalo de 14 entre os blocos. No topo fica a marca centralizada: o logo em `#8FA8E0` e "Undertone" em 15/600, cor `#E4E4E7`.

**Chip "Nesta aba".** Fundo `#1E1F24`, raio 16.
- O rótulo tem 11 px, caixa alta, cor `#A0A0A8`.
- O título da aba tem 13 px e é cortado em duas linhas. Ele vem de `chrome.tabs.query({active:true, currentWindow:true})`: o `activeTab` libera o `title` depois do clique no ícone.
- Sem título (em `chrome://`, por exemplo), o chip some.
- O título entra só por `textContent`.

**Botão.** O botão principal é "Abrir no Undertone": 52 px de altura, raio 26, fundo `#8FA8E0`, texto `#14181F`, ícone de play. Ele manda `{type:'open-reader', tabId}` ao background.

**Música (M1).** Abaixo da dica, separada por um fio `#1E1F24`, a seção "Música" (rótulo como o do chip). Some
quando a aba ativa não serve (o próprio leitor, `chrome://`) e nada está conectado.
- "Usar esta aba como música": 44 px, raio 22, no tom do "Tentar de novo" (fundo `#1E1F24`, contorno
  `#2A2B30`), ícone de nota; embaixo, o nome do site (host sem `www.`) em 11 px `#A0A0A8`. No clique, pede a
  permissão daquele site (dentro do gesto) e manda `music-connect` sem esperar a resposta do pedido.
  Conectando: `disabled`, `aria-busy`, "Conectando…".
- Sem leitor aberto, a ação segue habilitada: o clique é que avisa, numa linha, "Abra um artigo no Undertone e clique aqui de novo". Antes de dizer que não há leitor, o background pergunta aos leitores vivos (ping), e um leitor descartado pela Economia de memória é recarregado ao conectar.
- Com uma aba conectada: um cartão `#1E1F24` com o site, o título da aba e "Desconectar" (`#8FA8E0`). Se a
  conectada é a aba ativa, a ação some; se é outra, a ativa pode tomar o lugar.
- Erro da música: na dica da seção, em `#F4C7C3`. Títulos e erros só por `textContent`.

**Dica.** Fica embaixo, com `aria-live="polite"`, 11 px, cor `#A0A0A8`.
- Mostra o atalho real do comando `open-reader`, lido de `chrome.commands.getAll()` (não pede permissão nova), em `<kbd>`.
- Se a pessoa trocou o atalho, aparece o novo.
- Se o Chrome não atribuiu atalho, a dica some.

**Estados.** São três:
- **Normal**: como descrito acima.
- **Abrindo…**:
  - o botão fica `disabled` e `aria-busy="true"`, com fundo `#2E3B5E` e texto branco;
  - um arco `#8FA8E0` gira em 0,9 s e fica parado com `prefers-reduced-motion: reduce`;
  - a dica vira "Separando o texto do resto do site".
- **Erro**:
  - o chip some;
  - aparece um alerta (`role="alert"`, fundo `#2A1A1C`, contorno `#5C2B30`, texto `#F4C7C3`) com a frase devolvida;
  - o botão vira "Tentar de novo" (fundo `#1E1F24`, contorno `#2A2B30`), recebe o foco de volta e repete o pedido.

**O que leva ao estado de erro.**
- Todas as respostas `ok:false` do background: `NO_ARTICLE`, `INJECTION_ERROR`, `ALREADY_OPEN`, `TOO_BIG`, `STORE_FAILED`, `URL_TOO_LONG` e `REJECTED`.
- As duas frases do próprio popup: "Não encontrei a aba atual." e "Não consegui falar com o Undertone. Tente de novo.".
- Só no `NO_ARTICLE` a dica muda, para "Funciona em páginas de texto longo: notícias, blogs, artigos". Nos outros erros ela volta ao atalho.

**Fechamento.** Com `ok:true`, o popup fecha. Se o canal cair porque o popup fechou antes da resposta, isso não conta como erro.

**Acessibilidade.** O foco é visível, com contorno de 2 px `#8FA8E0`. Todos os pares de texto passam de 4,5:1.

## Extração (`core/extract.ts`)

`extractArticle(doc: Document, url: string): ExtractResult` com `@mozilla/readability` sobre um
**clone** do documento. Falha quando o resultado é nulo ou tem menos de 200 caracteres de texto.
`siteName` cai para o hostname; `lang` vem do Readability ou do `<html lang>`.

## Modelo de leitura (`core/model.ts`)

`buildModel(article: Article): ReadingModel` (usa o `DOMParser` global; nos testes, o do linkedom).

- Primeiro bloco: `title` com o título do artigo. Um heading igual ao título (comparação sem caixa e
  sem pontuação nas pontas) entre os 3 primeiros blocos do conteúdo é descartado.
- Varredura do HTML: `p`, `h1–h6` (level 2–4: h1/h2→2, h3→3, h4+→4), `li` (item), `blockquote` (quote),
  `figcaption` (caption), `dt/dd` (paragraph), `pre` e `table` (code, texto original), `img` (image, só
  `src` http/https absoluto). Elemento de bloco que contém outros blocos é percorrido por dentro; texto
  solto entre blocos vira parágrafo. `script/style/noscript/svg/button/form/iframe` são ignorados.
- Espaços normalizados (inclui NBSP). Bloco vazio sai.
- Falados: title, heading, paragraph, item, quote. Não falados: caption, code, image.
- Frases com `Intl.Segmenter(lang, { granularity: 'sentence' })`; palavras com
  `granularity: 'word'` e `isWordLike`. Frase sem palavra não vira Sentence.
- Frase com mais de 180 caracteres se parte em pedaços: corta no último `, ; : — –` seguido de espaço
  entre 80 e 180 caracteres; sem isso, no último espaço antes de 180. (A voz do Google no Chrome corta
  falas longas.)
- `lang`: `article.lang` se o Intl aceitar, senão `"en"`.

## Render (`core/render.ts`)

`renderArticle(doc, model, container, meta: { byline: string | null; siteName: string | null; minutes: number }): RenderedArticle`

- Cada bloco vira um elemento `.ut-b` (title → `h1.ut-b.ut-title-block`, heading → `h2/h3/h4.ut-b`,
  paragraph → `p.ut-b`, item → `p.ut-b.ut-item`, quote → `blockquote.ut-b`, caption → `p.ut-b.ut-caption`,
  code → `pre.ut-b`, image → `figure.ut-b > img` com `loading="lazy"`, `referrerpolicy="no-referrer"`, `alt`).
- Logo depois do título, `p.ut-meta` com "byline · site · N min" (partes ausentes somem).
- Dentro do bloco falado: cada frase num `span.ut-s` e cada palavra num `span.ut-w` com `data-w`.
  **Pontuação gruda na palavra** (vírgula, ponto, aspas que fecham vão no span da palavra anterior;
  aspas que abrem, no da seguinte), para o karaokê não deixar pontuação cinza solta.
  Espaços entre palavras ficam como nó de texto fora dos spans.
- **Só `textContent`/`createTextNode`.** Nada do artigo entra via `innerHTML`.

## Narrador (`core/narrator.ts`)

`class Narrator implements NarratorApi`, `constructor(model, events)`; e
`loadVoices(): Promise<SpeechSynthesisVoice[]>` (espera `voiceschanged`, no máximo 1,5 s) e
`sortVoices(voices, lang)` (só as do idioma; locais primeiro; depois `en-US`; depois nome).

- Fala **uma Sentence por utterance**, do offset da palavra atual até o fim da frase; no `onend`, a
  próxima. Entre blocos, pausa de 300 ms.
- `onboundary` (`name === 'word'`): posição = início do trecho + `charIndex` → última palavra da frase
  com `start <= posição` → `onWord`.
- **Estimativa quando a voz não manda boundary** (vozes "Google" do Chrome): ao começar a utterance,
  se a voz ainda não provou que manda boundary, um timer de 60 ms estima a posição pelo tempo desde o
  `onstart` × velocidade da voz × `rate`, em **unidades de fala**. O primeiro boundary real desliga a
  estimativa e marca a voz como confiável (mapa por `voiceURI`, ou `'default:' + lang`); daí em diante
  ela não estima mais nem aprende velocidade.
- **Peso de fala por palavra** (`wordWeights(text, spans)`, função pura): cada palavra custa as sílabas
  estimadas (grupos de vogais do inglês, com `e` mudo, `-ed` e `-es` mudos; mínimo 1; número = 1,25 por
  dígito; sigla de 2–4 maiúsculas se soletra, W vale 3, salvo se a frase toda está em maiúsculas) mais
  0,1 por letra ou dígito, e leva **depois** dela a pausa da pontuação até a próxima palavra: 1 unidade
  para `, ; : — – ( ) [ ]`, hífen solto ou `--`; 2 para `. ! ? …` no meio da frase (o ponto final de
  abreviação com ponto dentro, "e.g.", "U.S.", não conta; hífen colado, "well-known", também não).
  A palavra acende quando a soma de tudo antes dela é alcançada (o **início** da palavra, como o
  boundary). O total da frase não conta a pausa depois da última palavra.
- **Velocidade padrão**: `DEFAULT_SPEED = 5,2` unidades/s a 1×, tirada de 14,5 caracteres/s aplicados a
  um texto típico de artigo (o teste confere: a duração por peso fica a menos de 2% da antiga).
- **Calibração por voz** (só vozes sem boundary, só em memória, por narrador; sem storage nem rede):
  no `onend` de uma utterance que **terminou sozinha** e teve `onstart`, mede-se peso total ÷ duração ÷
  `rate` e atualiza-se a velocidade da voz: as três primeiras medidas fazem média simples (a primeira
  já substitui o padrão), depois média móvel com peso 0,3. **Não aprende** com: utterance cortada
  (pausa, salto, troca de velocidade ou voz, vigia, erro, cancel de fora — todos sobem a geração e o
  `onend` deles é ignorado), utterance sem `onstart`, trecho com peso < 12 unidades, fala < 1,5 s, ou
  medida fora de [atual ÷ 2, atual × 2]. A utterance retomada do meio da frase ensina com o peso só do
  trecho falado. A velocidade é lida no `onstart` e vale para a utterance inteira. Não há atraso
  inicial calibrável: sem evidência de que o `onstart` das vozes remotas venha antes do áudio; se vier,
  a média absorve parte dele como velocidade menor.
- **Pausa não conta como fala**: pausar cancela (não há `resume` nativo), e a fala retomada mede do
  `onstart` dela.
- **Vigia** de fala travada (as vozes Google cortam ~15 s sem `onend`): armado no `speak` e rearmado no
  `onstart`, dispara em `caracteres ÷ (14,5 × rate) × 1,6 + 3 s` e segue da palavra seguinte à atual.
  Voz calibrada mais lenta que o padrão alonga o prazo na mesma proporção; mais rápida não encurta.
- **Pausar = cancelar** e lembrar a palavra; **continuar = falar de novo a partir dela** (o `pause()`
  nativo do Chrome trava com algumas vozes).
- Saltos (palavra, frase, duplo clique, barra de progresso, troca de velocidade, voz ou volume): cancela e
  recomeça da palavra nova com atraso de 140 ms, que absorve cliques repetidos.
- **Volume da voz** (F9): `setVolume(volume)` (0–1, fora da faixa vem para dentro, não finito é ignorado)
  vai em `utterance.volume`. A Web Speech API não muda o volume de uma utterance que já fala, então,
  tocando, a troca **recomeça a frase da palavra atual**, como a de velocidade. Escolhido em vez de "vale
  na próxima utterance" porque a frase pode durar 10 s e quem mexe num volume precisa ouvir o efeito na
  hora; o atraso de 140 ms junta os passos de quem arrasta o controle numa retomada só. (Para a voz
  neural, que virá depois: o volume da voz multiplica o ganho de normalização dela.)
- Contador de geração: todo evento de utterance velha (o `cancel()` dispara `onend`/`onerror`
  `interrupted`) é ignorado.
- Guardar a utterance atual num campo (o Chrome perde eventos de utterance coletada pelo GC).
- `onerror` diferente de `interrupted`/`canceled`: para e avisa por `onNotice`.
- `backSentence`: se já passou mais de 1 palavra do início da frase, volta ao início dela; senão, à anterior.

## Som ambiente (`core/sounds.ts` + `core/ambience.ts`)

Desde a F6 os sons de fundo são **gravações de campo reais** (CC0 1.0, do Freesound), aprovadas de
ouvido, e não mais ruído gerado por código. Os arquivos ficam em `assets/sounds/<id>.opus` (Opus 96 kbps
estéreo, 48 kHz, loops sem emenda, todos igualados a **−26 dBFS RMS**); o build os copia para
`dist/sounds/` junto com os créditos, `dist/sounds/SOUNDS.md` (autor, página e licença de cada um, e a
receita do `make_loops.py`). O pacote fica com ~4,4 MB de som.

| id | nome na tela | gravação |
|---|---|---|
| chuva | Chuva | steady night rain, 75 s |
| lareira | Lareira | Lit Fireplace, 75 s |
| ondas | Ondas | Seawash (calm), 90 s |
| vento | Vento | Dry grass rustling in the wind, 75 s |
| riacho | Riacho | Creek 06 (loop), 29 s |
| floresta | Floresta | Forest, Winter, Light Wind, 49 s |

**`sounds.ts`**: `SOUNDS` (id e nome, nesta ordem), `LOUDNESS_TRIM` (ajuste fino de ouvido por som,
multiplica o ganho do som; todos em 1,0), `soundVolumeGain` (a curva do controle "Som ambiente") e o carregador.

- **Carga**: `fetch(chrome.runtime.getURL('sounds/<id>.opus'))` → `decodeAudioData` num
  `OfflineAudioContext` (48 kHz, 2 canais), criado na primeira decodificação. `SoundLoader` guarda um
  `AudioBuffer` por som (o buffer não pertence a um contexto: serve ao `AudioContext` real, também de
  48 kHz), junta pedidos simultâneos numa promessa só e nunca rejeita: erro de busca ou de
  decodificação deixa o som `error` (**indisponível**) e a próxima tentativa (ligar de novo) busca outra vez.
  Busca e decodificador são injetáveis (teste).
- **Pré-aquecimento**: o som salvo como escolhido é carregado antes do play, num momento ocioso
  (`requestIdleCallback`, ou `setTimeout` 0), sem `AudioContext` — por isso o decodificador é offline. O
  `AudioContext` continua nascendo síncrono no gesto (`start()`), e o primeiro play já acha o buffer pronto.
  Trocar de som antes do play cancela o aquecimento agendado e solta o já aquecido. Som escolhido depois do
  play busca na hora (fora do gesto, assíncrono) e a fonte nasce quando decodificar.
- Memória: o PCM decodificado ocupa ~23 MB por minuto de som (estéreo, float, 48 kHz). Só fica no cache o
  som escolhido (e, por 1 s, o que acabou de sair e ainda faz o fade-out): o que saiu solta o buffer quando a
  fonte termina o fade-out (`forget`), e o que deixou de ser o escolhido durante a carga solta ao
  decodificar. Voltar a ele refaz busca e decodificação, local: 0,2–0,7 s medidos no Chromium. Fechar o
  leitor solta tudo.

**`ambience.ts`: `class Ambience implements AmbienceApi`.** **Um som por vez** (F9; até a F8 eram camadas
somadas): `setSound(id | null)` escolhe o som (null: nenhum) e `setVolume(v)` (0–100) é o controle "Som
ambiente"; `duck(on)`, `start()` e `destroy()` como antes. Opções do construtor: `fetchBytes` e `decode`
(teste) e `onStatus(id, status)`, que a tela usa para "carregando" e "indisponível" (erro de quem escuta não
volta para o áudio: vai para o console). `status(id)` devolve o estado. O `AudioContext` nasce com
`sampleRate: 48000`, a taxa dos buffers: a fonte toca sem reamostrar, e se a placa rodar a 44,1 kHz quem
reamostra é a saída.

- Cadeia: som (`AudioBufferSourceNode`, `loop = true`, começa num ponto aleatório) → fade (Gain de 0 até o
  trim do som) → bus (ganho do controle e do ducking) → limitador (DynamicsCompressor: threshold −6 dB,
  knee 0, ratio 20, attack 3 ms, release 250 ms) → teto de pico (WaveShaper: identidade até −3 dBFS, satura
  suave até no máximo −1 dBFS) → saída.
- **Troca com crossfade**: escolher outro som põe a fonte que tocava em fade-out (~0,8 s; ela só para
  depois dele) e a nova em fade-in ao mesmo tempo. Os dois são ruídos independentes e se cruzam em 0,5 +
  0,5 de amplitude: no meio da troca o total fica 3 dB **abaixo** de um som só, nunca acima. Escolher o mesmo
  som não faz nada; null faz só o fade-out. Voltar ao som que ainda faz o fade-out cria uma fonte nova (do
  cache) e a velha termina de sair.
- **O DynamicsCompressor soma um ganho de compensação sozinho** (spec do Web Audio:
  `(1 / curva(0 dBFS))^0,6`): +3,4 dB com threshold −6 (o limitador antigo, threshold −18, somava +10,3 dB
  sem estar na conta). `busGain` já desconta isso.
- **Níveis** (dBFS RMS na saída): `−26 + 20·log10(trim) + 20·log10(2,6 × (v/100)²) + (voz falando ? −3,1 : 0)`,
  em que v é o controle "Som ambiente" e **(v/100)² a curva dele** (`soundVolumeGain` em `sounds.ts`): metade
  do curso é −12 dB, um décimo é −40 dB. A curva quadrada substitui os dois controles lineares de antes
  (camada × geral); um controle só e linear espremeria o uso real (o padrão cairia em 33 e, dali para baixo,
  o som iria de −10 dB a −∞ em um terço do curso).
- **A conta do padrão**: antes, camada 55 × geral 60 = ganho 0,33 (−9,63 dB). Agora, o padrão é **57**:
  0,57² = 0,3249 (−9,77 dB), **0,13 dB** abaixo, menos do que se ouve (`DEFAULT_SOUND_VOLUME =
  legacySoundVolume(55, 60)`, testado). Com o padrão: ≈ −30,6 com a voz falando e ≈ −27,5 com ela parada;
  controle em 100 sem ducking: ≈ −17,7, o mesmo máximo de antes. A voz do sistema fica tipicamente entre −20
  e −16 dBFS RMS: no padrão o fundo fica 10 a 14 dB abaixo dela; no máximo, com a voz falando, ≈ −21. Picos
  nunca passam de −1 dBFS. A divisão por √camadas saiu com as camadas.
- **"A voz por cima do fundo" é garantido pela voz neural** (pacote seguinte): ela normaliza o próprio
  nível contra `AMBIENT_MAX_RMS` (RMS linear da saída do fundo com o controle em 100 e sem ducking,
  ≈ 0,130, −17,7 dBFS; o mesmo valor de antes da F9). **Com a voz do navegador, o nível dela não é medido** (a Web Speech API não passa
  pelo Web Audio): o que vale é a conta acima — no padrão o fundo fica bem abaixo de uma voz típica; no
  máximo pode chegar perto dela.
  Medido no Chromium com os arquivos (render offline da mesma cadeia, F6, padrão antigo 55 × 60, 0,13 dB
  acima do novo): padrão falando −31,0 a −30,2; padrão parado −27,9 a −27,1; máximo −20,7 (chuva, a mais
  cheia de picos, perde no limitador) a −17,5; pico máximo −1,1 dBFS.
- Mudanças de ganho com `setTargetAtTime` (volume e ducking ~0,3 s; entrada e saída de som ~0,8 s, e a
  fonte para depois do fade). Desligar o som não zera o bus: quem some é o fade do som.
- Configurar antes do `start()` só guarda o estado (e pré-aquece); o `start()` (gesto da pessoa) aplica.

## Música (M1: `core/music.ts`, `core/music-host.ts`, `core/music-protocol.ts`, `core/tab-media.ts`, `core/music-bridge.ts`)

A música vem de **uma aba do Chrome**. Na aba da música, a pessoa clica no ícone do Undertone e o popup mostra
"Usar esta aba como música" com o nome do site; o clique no ícone é o gesto que o Chrome exige para capturar
a aba. Nada sai da máquina.

- **Destino**: o leitor (`reader.html`) usado por último. Cada leitor avisa o background (`music-reader`) ao
  abrir, ao ganhar o foco e ao voltar a ficar visível; o background guarda em `chrome.storage.session`
  (`musicReaders`) e escolhe o mais recente que ainda está aberto (`pickReader`). Sem a permissão `tabs`, o
  Chrome não dá ao background a URL da própria `reader.html`: vale a aba que avisou (remetente conferido) e
  ainda existe; navegar (recarregar, sair do leitor) a tira da lista, e o leitor avisa de novo ao carregar.
- **Conexão**: popup → `music-connect {tabId}` → o background pede
  `chrome.tabCapture.getMediaStreamId({ targetTabId, consumerTabId: leitor })` e difunde
  `music-stream { readerTabId, streamId, tabId, origin, title }`; só o leitor daquela aba responde, depois
  do `getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId } } })`. O background
  guarda a aba (`music` na sessão) só com a resposta ok. Uma música por vez: conectar outra solta a anterior.
  Leitor que não responde em `READER_REPLY_MS` (10 s), ou responde algo estranho, recebe um `music-stop`: se a
  captura abrir depois, ela é largada em vez de tocar sem registro no background.
- **Áudio**: com a captura, o Chrome para de tocar a aba localmente e o som sai pelo `AudioOut` do leitor:
  fonte → nível → volume → abaixa → pausa → limitador (o do ambiente) → `ambientIn` → teto de −1 dBFS.
- **Volume**: `setVolume(0..100)`, curva `soundVolumeGain` ((v/100)²), já descontando a compensação do
  limitador; `Settings.musicVolume`.
- **Nivelamento**: um Analyser antes dos ganhos lê ~170 ms a cada 250 ms; leituras abaixo de −50 dBFS são
  silêncio e não entram. Com ≥ 4 leituras na janela de 2,5 s, o ganho de nível leva o RMS ao teto do ambiente
  (`AMBIENT_MAX_RMS`, −17,7 dBFS) no volume 100: desce em ~1 s, sobe em ~6 s, limitado a −24..+12 dB, só
  reprogramado em passos de 0,5 dB. Leitura curta 6 dB acima do alvo desce já (intro baixa e refrão).
  Antes da primeira medida, −3,7 dB (música típica a −14 dBFS). Resultado: no volume 100 a música fica onde
  o ambiente máximo fica, e a voz neural, normalizada contra o mesmo teto, por cima.
- **Abaixamento**: `setDucked(on)`, fator próprio `MUSIC_DUCK_DB` (**−6 dB**; o ambiente segue no
  `DUCK_FACTOR`, −3,1 dB): música tem letra e melodia que disputam com a voz lida, chuva não. Ataque ~80 ms e
  soltura ~400 ms (95% no tempo, `setTargetAtTime`). A tela chama com a **mesma condição do ambiente**:
  tocando, fora da espera da voz e com o volume da voz acima de 0.
- **Pausa**: `pause()`/`resume()` pedem ao background `music-media`; com a permissão do site, ele injeta na aba
  `pauseTabMedia`/`resumeTabMedia`: pausa os `<audio>`/`<video>` que tocam com som, lembra quais, e retoma
  exatamente esses (se a pessoa deu play numa delas, sai da lista). No Spotify Web, sem mídia no DOM, clica no
  `[data-testid="control-button-playpause"]` se está tocando, e observa o rodapé do player
  (`MutationObserver` na subárvore: o botão é re-renderizado): se a pessoa der play depois da nossa pausa pegar,
  a pausa deixa de ser nossa e a retomada não clica. A origem conectada vai por `args` às duas funções, que a
  conferem dentro da aba (`location.origin`): a aba que navegou entre a checagem e a injeção não é tocada. Só
  conta como pausa na aba a que achou o que pausar (`acted`); sem mídia tocando (`new Audio()` fora do DOM,
  iframe, botão do Spotify mudado), sem permissão ou com falha: **plano B**, ganho 0 enquanto pausado. `pause()` devolve `'tab' | 'mute' | 'none'`. Pedidos repetidos ou fora de ordem
  terminam no último pedido; o mudo é função do pedido mais recente, então nunca fica preso. **Cada conexão
  nova começa tocando**: uma pausa pedida antes não vale para ela. A pedida durante o "conectando…" vale: o
  fim do `connect` a aplica (aba ou mudo) e o `pause()` responde o caminho depois disso.
- **Pausa junto com a leitura** (a tela, `app.ts`, decisão do Cleber em 09/12/2026): a música segue as
  **transições** da leitura depois de conectada. A leitura parou (`onPlayState(false)`) → `pause()`; voltou
  (`onPlayState(true)`) → `resume()`; o fim do artigo (`onEnd`) pausa como uma pausa. **Conectar com a
  leitura parada não pausa** (quem conecta quer ouvir), e esperar a voz (`onWaiting`) não é transição. Se a
  pausa cair no plano B (`'mute'`), o aviso "Não consegui pausar a música nesse site; ela fica sem som
  enquanto a leitura está parada." sai **uma vez por conexão**. A pausa feita pela pessoa (o ⏯ da tela, ou na
  própria aba) não é desfeita pelo `resume()` da leitura (M3, "Controle da música" abaixo).
- **Fim**: `disconnect()` para as trilhas (o som volta para a aba) e o background retoma o que a pausa segurou.
  Trilha encerrada vira `disconnected`. Medido no Chromium 151: fechar a aba da música e navegar para outro
  site encerram a trilha pelo próprio Chrome (navegar no mesmo site, não); com a permissão do site o
  background também vê a URL nova e manda o leitor parar. Fechar ou recarregar o leitor mata a captura com o
  documento, e o background retoma a mídia pausada (`tabs.onRemoved`/`onUpdated`). O "pare" do background
  por aba fechada ou outro site vai com `gone: true` (`disconnect(true)`): o estado é `disconnected`, chegue
  ele antes ou depois do fim da trilha; o "Desconectar" (popup ou gaveta) dá `idle`.
- **Estado para a tela**: `onState(state)` com `idle | connecting | connected | disconnected | error` e
  `{ title, origin }`.

### Controle da música (M3: `core/tab-control.ts`, pedido do Cleber em 09/12/2026)

⏮ voltar, ⏯ tocar/pausar e ⏭ passar, mais o nome da música e do artista que tocam, em dois lugares da tela (o
cartão MÚSICA e a ilha da música, abaixo em "A tela"). A `MusicApi` ganha `control(action)` (`'play' |
'pause' | 'previous' | 'next'` → `'ok' | 'unsupported' | 'failed'`), `nowPlaying` e `onNowPlaying`
(`{ title?, artist?, playing?, hold?, can: { playPause, previous, next } }`; `null` sem música conectada).

- **Pausa da pessoa × pausa da leitura**: a pausa da LEITURA (a de "Pausa junto com a leitura") volta sozinha com
  o play da leitura. A pausa da PESSOA (o ⏯ daqui) **não**: dar play na leitura não retoma a música. O play da
  pessoa toca **mesmo com a leitura parada** e desfaz a pausa da leitura (a próxima pausa da leitura segura de
  novo). ⏮ e ⏭ não mexem em pausa nenhuma (vão ao player). Com a aba pausada pela leitura, a faixa nova pode
  sair tocando sozinha: o mudo cobre o começo dela e, se a aba disser "tocando" (na resposta do ⏮/⏭ ou no
  polling), a leitura segura de novo (pausa na aba, ou mudo no plano B); se não sair tocando, a retomada da
  leitura a retoma como antes. `hold` diz quem segura: `'reading'` ou `'person'`.
- **O ⏯ que não chegou ao player** (`'unsupported'` ou `'failed'`): a pausa não vira da pessoa, e o play
  devolve as pausas como estavam (a da leitura, a retomada dela e a da pessoa; a aba só esquece a pausa da
  leitura quando o ⏯ chegou). Exceção: play com a música **só emudecida** pela leitura (o plano B: a aba nunca
  parou) é tirar o mudo, que já faz a música voltar; vale `'ok'`, sem aviso, mesmo sem permissão do site.
- **A pausa da pessoa só segura com a aba confirmando parada** (a resposta do ⏯ ou a leitura da aba). Enquanto
  o ⏯ ainda vai, ou se a aba disse "tocando" depois, a pausa da leitura age como sempre (emudece e pausa).
- **O que a pessoa faz na própria aba da música também conta**, quando dá para ver:
  - a pausa da leitura que acha a música **já parada** (`pauseTabMedia` devolve `idle`) vira pausa da pessoa:
    sem plano B, sem o aviso dele, e o play da leitura não a retoma. Com `<audio>`/`<video>` com som no
    documento, só eles decidem: nenhum tocando e algum **parado no meio** (pausado, sem `ended`, com
    `readyState >= 3` e sem `seeking`), com o `playbackState` sem dizer 'playing'. **Fim de faixa** (`ended`)
    e a próxima carregando (autoplay) **não são** `idle`: a pausa da leitura que cai nesse instante vai para o
    plano B (a música fica muda até o play da leitura). Sem elemento com som no documento (o Spotify toca por um
    fora dele), o `playbackState` 'paused' ou o player do Spotify parado;
  - pelo polling (abaixo): tocava e passou a parada sem ser por nós, em **duas leituras confiáveis seguidas**
    (`PERSON_PAUSE_READS`: uma só pode ser o instante entre duas faixas) → pausa da pessoa; deu play lá com a
    música parada pela pessoa ou pela leitura → a música é dela de novo (nenhuma das duas pausas vale). Leitura
    do polling começada até `CONTROL_SETTLE_MS` (1,5 s) depois da **resposta** de uma ação nossa (o ⏯, ⏮/⏭, a
    pausa ou a retomada da leitura) só atualiza o nome: o player pode não ter reagido ainda;
  - pelo **medidor** (o RMS que já nivela o volume): com a pausa dada como da pessoa, som acima de
    `SILENCE_DBFS` por `HEARD_READS` leituras seguidas (~1 s, fora da calma acima) desmente a pausa. Se ela
    veio de um `idle` com a leitura parada, a aba só parecia parada: a leitura volta a segurar (pausa de novo, e
    até a retomada um novo `idle` não vale, então fica mudo em vez de entrar em laço). Senão, foi play da
    pessoa onde a aba não diz (`playing` nulo): como o play visto na aba, a música é dela de novo.
  - Isso usa o mecanismo de antes (a lista do que a pausa da leitura segurou e o observador do Spotify em
    `tab-media.ts`): o ⏯ da pessoa **esquece** essa lista na aba (e o background marca `paused: false`), então
    nem a retomada da leitura nem o soltar da aba tocam o que a pessoa pausou.
- **Caminho principal, Media Session**: o background injeta, só na aba conectada a este leitor, só com a
  permissão do site e com a aba ainda nele (a origem conferida de novo dentro da aba), duas funções:
  1. `sessionInPage`, no **mundo MAIN** (`chrome.scripting.executeScript({ world: 'MAIN' })`): embrulha
     `navigator.mediaSession.setActionHandler` (uma vez por documento) para guardar os handlers que o site
     registrar **daí em diante**, e chama o guardado da ação (`play`, `pause`, `previoustrack`, `nexttrack`)
     com `{ action }`. Handler registrado antes do gancho não é visto: o gancho entra no primeiro polling (logo
     ao conectar), e muitos players registram de novo a cada faixa ou play.
  2. `controlInTab`, no **mundo isolado**: esquece a pausa da leitura (só no ⏯ que chegou ao player), cai nos planos B se o handler
     não foi chamado, e lê o que toca: `navigator.mediaSession.metadata` (`title`, `artist`; o mundo isolado
     enxerga o mesmo objeto, medido no Chromium 151) e se toca. Elemento de mídia **com som** manda mais que o
     `playbackState` (o site pode esquecer de atualizá-lo): algum tocando é "tocando"; nenhum tocando e algum
     parado no meio é "parada". Sem elemento que decida (só mudos, acabados ou carregando), o `playbackState`,
     o rótulo do botão do Spotify e, por fim, "não sei" (`null`). Sem metadata, o título da aba.
  Cada injeção tem **tempo limite** de `SCRIPT_MS` (2 s): aba travada dá `'failed'`. O MAIN que só demorou
  também dá `'failed'` (sem plano B por cima: o handler ainda pode rodar, e seria a ação duas vezes).
- **Plano B por site** (seletores comentados como específicos no código, depois do Media Session):
  - Spotify Web: `[data-testid="control-button-skip-back"]`, `control-button-playpause` (só clica se o estado
    é o outro) e `control-button-skip-forward`;
  - YouTube Music: `ytmusic-player-bar .previous-button` e `.next-button`;
  - YouTube: `.ytp-next-button`; o "anterior" volta ao início do vídeo.
  - Botão com `disabled` ou `aria-disabled="true"` não conta.
- **Plano B genérico**: ⏯ pelo elemento de mídia (play na principal; pausa nas que tocam); ⏮ volta ao início
  (`currentTime = 0`); ⏭ não tem (fica desabilitado). Sem nada disso, `'unsupported'`. `can` diz o que dá:
  handler registrado, botão do site ou mídia no DOM.
- **Metadados e polling**: ao conectar, a cada ação (e de novo 1,5 s depois, `CONTROL_REFRESH_MS`, para pegar a
  faixa nova) e a cada `NOW_PLAYING_POLL_MS` (5 s) **só enquanto há música conectada e o leitor está visível**
  (`visibilitychange`): conectar com o leitor escondido não pergunta nada até ele aparecer, e escondido ou
  desconectado, o polling para. Uma pergunta por vez: com uma em andamento, o tique seguinte não pergunta. Sem a permissão do site, `nowPlaying` fica
  com o título da aba da conexão e nada a controlar. O ⏯ reflete o estado real (`playbackState` ou a mídia) e as
  nossas pausas: segurada pela leitura ou pela pessoa, mostra "Tocar música".
- **Precauções do mundo MAIN** (a página pode trocar qualquer global e ler o que deixarmos lá): lá só vai a
  `sessionInPage`, sem nada da extensão (nem id, nem URL, nem mensagem); a chave dos handlers é um
  `Symbol.for` que a página também vê (o pior que ela consegue é nos fazer chamar uma função dela, o que ela já
  faz sozinha); o que volta de lá é conferido (`parseSessionResult`: um booleano e as quatro ações conhecidas) e
  nenhuma decisão de segurança depende dele. A leitura do que toca é no mundo isolado. Título e artista são texto
  do site: só string, sem caracteres de controle, de largura zero, de direção, hífen suave (U+00AD) e marca
  árabe (U+061C), espaços juntos, no máximo 200 code points (o corte não parte um emoji ao meio; `cleanNowText`), limpos na aba, no background e de novo no leitor (`parseControlReply`), e a tela
  só os usa por `textContent`. O Map dos handlers pode ser forjado pela página: a lista das ações sai dele num
  laço de no máximo 16 passos, sem `Array.from` (um iterador sem fim não trava a injeção). **Risco aceito: a
  página pode saber que o Undertone está ali.** Ela vê o `setActionHandler` embrulhado (o `toString` dele não
  é o nativo) e a chave `Symbol.for('undertone.mediaSession.handlers')` depois do primeiro polling; um site pode
  então se comportar diferente com a extensão. Não expõe nada da extensão (id, mensagem, artigo) e só acontece
  nas abas que a pessoa conectou como música. **Sem capa**: a CSP do leitor tem `img-src 'self' http: https: data:`, mas a
  tela não mostra a capa, e ela não é lida (nada de URL de artwork atravessa).
- **Mensagens**: `music-control { action }` e `music-now`, do leitor ao background, com o remetente conferido
  (`isReaderSender`) e o formato validado (`parseMusicRequest`: só as quatro ações), como as outras; só o leitor
  da música conectada recebe resposta (`no-music` para os outros). Resposta: `{ ok: true, result, now }` ou
  `{ ok: false, reason: 'no-music' | 'no-permission' | 'failed' }`.

## Preferências (`core/settings.ts`)

`chrome.storage.local`, chave `settings`. Padrões: tema `sepia`, fonte `literata`, tamanho 22 px,
entrelinha 1,7, largura 720 px, foco ligado, velocidade 0,9, voz `kitten-bella` com `browserVoiceURI` nulo (migração da voz neural no P0), **volume da voz 100**
(`voiceVolume`), **sem som** (`sound: null`), **som ambiente 57** (`soundVolume`), **gaveta fechada**
(`drawer: null`; aberta, a aba: `'look'` ou `'sound'`; qualquer outro valor lê como fechada) e, desde a M1,
**música 57** (`musicVolume`, o mesmo padrão e a mesma curva do som ambiente; preferência de antes ganha o
padrão, sem herdar o `soundVolume`) e, desde o vidro (10/12/2026), **painel sólido** (`panel: 'solid'`; o
outro valor é `'glass'`, e qualquer outro, ou nada salvo, lê como sólido: quem já usa não vê mudança). `loadSettings()` mescla o
salvo com os padrões (campo novo não quebra preferência velha; número fora da faixa entra nela, os volumes
inteiros de 0 a 100); `saveSettings(s)` com debounce de 300 ms.

**Migração do formato de camadas (F9).** Até a F8 a preferência guardava `layers` (`{ on, volume }` por
som) e `ambientVolume` (o volume geral). Na leitura:
- `sound` e `soundVolume` do formato novo valem primeiro (`sound: null` salvo vale mais que camada velha).
- Sem `sound` válido: fica a **primeira camada ligada na ordem de `SOUNDS`** (chuva, lareira, ondas, vento,
  riacho, floresta), não a ordem em que foram salvas; `on` precisa ser `true`. Camada que não existe mais
  (os ruídos `marrom` e `rosa`, que saíram na F6) não conta: só ruído ligado vira "sem som".
- Sem `soundVolume` válido: a posição que soa igual a camada × geral salvos, `round(100 × √(camada/100 ×
  geral/100))` (`legacySoundVolume`), com a camada **do som que ficou** (o `sound` novo, se válido, ou a
  primeira ligada; nunca a de outro som; 55 se ele não tem camada salva ou se não há som) e o geral salvo
  (ou 60). Nada salvo dá 57, o padrão; 100 × 100 dá 100; geral 0 dá 0.
- `voiceVolume` ausente entra com 100. `layers` e `ambientVolume` não voltam: a próxima gravação já sai no
  formato novo.
Posição por URL num objeto só, `positions` = `{ [urlSemHash]: { i, t } }`, com no máximo 200 entradas
(sai a de `t` mais antigo); URL com mais de 2048 caracteres não grava nem lê; posição 0 sem entrada
não grava (`loadPosition(url)`, `savePosition(url, i)`, janela de 1 s que não reinicia). Ao abrir de
novo o mesmo artigo, começa parado na palavra salva.

## A tela (`core/app.ts`, `core/styles.ts`, `core/themes.ts`, `core/icons.ts`, `core/dom.ts`)

Referência visual: artboard B (texto) do canvas; controlador na prancha "C · Ilha partida" (F5); ajustes na
prancha **"P1 · Cartão flutuante à direita"** (escolhida pelo Cleber em 09/12/2026; antes, a gaveta "Coluna e
gaveta" da M2 e, da F7 até ela, o "P2 · Painel que sobe das ilhas"). Fonte da interface: `Inter,
system-ui, 'Segoe UI', sans-serif` (sem baixar Inter). Ícones: SVG de traço, iguais aos do canvas.

**Cabeçalho (56 px):** só a marca (logo em barras + "Undertone") e o título do artigo em cinza, cortado com
reticências. Sem botões e sem borda embaixo (a prancha P1 tem um fio de 1 px; aqui fica sem, como no resto da
leitura). Os ajustes abrem pelo "Aa" e pelo som da ilha da direita. A prancha P1 põe no cabeçalho as pílulas
"Aparência" e "Som" e o ×; elas saíram a pedido do Cleber (o segmentado dentro do cartão já troca a aba), e o
× foi para dentro do cartão.

**Texto (opção B):**
- Coluna central com largura máxima `--width`, fonte `--font`, tamanho `--size`, entrelinha `--lh`.
- **Modo foco ligado** (padrão): o bloco atual fica grande (×1,18) e nítido; os outros menores (×0,82)
  e apagados (opacidade 0,38, transição só de opacidade); a linha de meta não apaga, para manter 4,5:1. No bloco atual, **karaokê**: palavras já
  lidas na cor do texto, as que faltam em `--upcoming`; a palavra atual com fundo `--word`,
  texto `--word-text` e sublinhado interno `--word-line`. Respiro em cima (28vh) e embaixo (50vh) para o
  primeiro e o último parágrafo poderem ficar no centro.
- **Modo foco desligado**: leitura normal (opção A) com a frase atual em fundo `--sentence` e a palavra
  em `--word`.
- Tamanhos por tipo via variável: título ×1,45, h2 ×1,2, h3 ×1,08, legenda e código ×0,7.
- **Rolagem automática**: na troca de bloco, centraliza o bloco (se ele couber em 60% da altura;
  senão, a palavra). A cada palavra, se ela sair da faixa 15–85% da altura (o limite de baixo desconta as ilhas), centraliza a palavra.
  Rolagem da pessoa (wheel/touch) suspende a automática por 4 s. Salto explícito sempre rola.
- **Duplo clique numa palavra** vai para ela e começa a tocar; o duplo clique não pode selecionar o texto
  (mousedown com `detail > 1` → preventDefault). Clique simples não faz nada (reservado para tradução na v0.3).

**Controlador: três ilhas (opção C, "ilha partida"):**
- Três ilhas flutuando no centro de baixo, 24 px acima da borda (16 px abaixo de 700 px), 10 px entre
  elas, sem faixa de fundo atrás. Grade `1fr auto 1fr`: a ilha do meio fica no centro da área do texto
  (no centro da janela, com o cartão de ajustes aberto ou fechado: ele fica por cima e não reserva lugar).
  Abaixo de 600 px o conjunto todo centraliza e os textos das ilhas laterais somem (ficam o anel e o
  ícone, com `aria-label`); abaixo de 460 px os botões encolhem, e abaixo de 420 px o botão do som sai da
  ilha (o "Aa" fica no lugar; o som está na aba Som do cartão), para caber em 360 px. (Os cortes eram 540
  e 420 até a F6; o "Aa" alargou a ilha da direita e as contas estão em `styles.ts`.) O texto ganha folga
  embaixo (`scroll-padding-bottom` e respiro ≥ 120 px), e a rolagem automática desconta a altura das
  ilhas no limite de baixo da faixa visível.
- **Sempre pretas, em qualquer tema**, com tokens próprios (`ISLAND_VARS` em `styles.ts`, variáveis
  `--isl-*` na `.ut-dock`): fundo #0A0A0C, texto #E4E4E7, secundário #A0A0A8, linha #2A2B30, botão de
  dentro #1E1F24, acento #8FA8E0 com texto #14181F sobre ele, e o escolhido do cartão de ajustes #2E3B5E com
  texto #FFFFFF (`--isl-on`, `--isl-on-text`; saíram na M2 e voltaram com a P1); sombra `0 10px 30px
  rgba(0,0,0,.55)` + anel 1 px #2A2B30. Os tokens moram na `.ut-root` (são constantes): valem nas ilhas, no
  cartão de ajustes. Todos os pares de texto ≥ 4,5:1 (testado). Onde o preto é cor de FRENTE ou precisa
  continuar sólido, há tokens próprios, iguais nos dois painéis: `--isl-ink` #0A0A0C (texto do "Aa" aceso e da
  aba selecionada, bolinha do interruptor, marcas de parágrafo na barra), `--isl-pale` #E4E4E7 (fundo do "Aa"
  aceso e da aba selecionada) e `--isl-menu` #1E1F24 (fundo das opções do select da voz, a lista nativa).
- **Painel de vidro** (preferência `panel`, prancha do Claude Design aprovada em 10/12/2026): a classe
  `ut-glass` na `.ut-root` troca os tokens (`GLASS_VARS`), e a troca é imediata no clique. **Escuro em todos os
  temas**, com o que está atrás borrado por `backdrop-filter` (`--isl-filter`, `none` no sólido):

  | token | vidro (igual em todos os temas, o noite incluído) |
  |---|---|
  | `--isl-bg` (fundo das superfícies) | `rgba(18,18,22,.38)` |
  | `--isl-filter` | `blur(28px) saturate(170%) brightness(.42)` |
  | `--isl-raised` | `rgba(255,255,255,.12)` |
  | `--isl-line` | `rgba(255,255,255,.22)` |
  | `--isl-text` | #FFFFFF |
  | `--isl-muted` | #DCDCE2 |
  | `--isl-on` | `rgba(46,59,94,.72)` (com o anel 1 px #8FA8E0 de sempre) |
  | `--isl-accent-text` | #B4C6EE (a palavra do salto; no sólido, #8FA8E0) |
  | `--isl-accent-ui` | #B4C6EE (bolinha e preenchimento dos ranges, Modo foco ligado; no sólido, #8FA8E0) |
  | `--isl-shadow`, `--isl-card-shadow` | `0 12px 32px rgba(0,0,0,.22)` + anel 1 px `rgba(255,255,255,.20)` + `inset 0 1px 0 rgba(255,255,255,.16)` |
  | `--isl-under`, `--isl-under-raised` (o `--ut-under` dos ranges) | #46464A e #5C5C60, sólidos (no sólido, #0A0A0C e #1E1F24) |

  O acento #8FA8E0, o texto sobre ele e a aba selecionada (#E4E4E7 com texto #0A0A0C) não mudam. O `brightness`
  escurece o que está atrás para o texto branco seguir legível com pouca opacidade. **Pior caso: uma imagem
  branca do artigo passando por baixo**, em qualquer tema (no noite também: o que passa por baixo é o texto claro
  e as imagens, não o fundo escuro). A prancha tem `brightness(.6)`, e no noite tinta .28 com `brightness(.95)`;
  sobre o branco, o secundário daria ~3:1 nos cartões de dentro, e o texto do noite ~2,1:1. Ficou um vidro só,
  com **.42** e o secundário um pouco mais claro (#DCDCE2 em vez do #D6D6DC da prancha): todo par de texto ≥ 4,5:1
  sobre o branco e sobre o `--bg` de cada tema (o mais justo, o secundário nos cartões de dentro com o branco
  atrás, 4,67:1). A conta está em `themes.test.ts`: saturate e brightness em sRGB sobre o fundo liso, a tinta
  por cima, e o `--isl-raised`, o hover e o escolhido por cima dela. Pelo mesmo motivo a palavra da confirmação
  do salto, texto de 13 px, usa `--isl-accent-text` (o #8FA8E0 puro dá 3,8:1 com o branco atrás), e os
  indicadores não-texto do cartão (bolinha e preenchimento dos ranges, fundo do interruptor do Modo foco ligado)
  usam `--isl-accent-ui`, no mesmo tom claro: o #8FA8E0 nos cartões de dentro dava 2,7:1 com o branco atrás; o
  #B4C6EE dá 3,7:1 (≥ 3:1, testado), e a bolinha #0A0A0C do interruptor sobre ele, 11,5:1. Medida no navegador
  pendente.
  - Vale para as três ilhas, a da música, os painéis que sobem delas (`.ut-pop`), a confirmação do salto
    (`.ut-jump`) e o cartão de ajustes. O **popup continua sólido** (não tem `.ut-root`).
  - **Sem `backdrop-filter` aninhado**: um elemento com o filtro vira "backdrop root" dos filhos, e um filho com
    vidro só enxergaria o pai. As superfícies nunca ficam uma dentro da outra (testado): os painéis e a
    confirmação do salto são irmãos da ilha na `.ut-isl-wrap`, e o cartão mora fora da `.ut-dock`. Opacidade
    < 1 num ancestral também corta o que o vidro enxerga: o esmaecer do compacto vai nos filhos da
    `.ut-isl-wrap`, e não nela.
  - No vidro, durante o salto, a ilha da esquerda fica sem fundo, sombra e filtro (só a confirmação pinta: as
    duas tintas se somariam); o sólido fica como era. O hover dela é o `--isl-raised` em camada sobre o
    `--isl-bg`, não no lugar dele.
  - O anel da bolinha dos ranges (`--ut-under`) é sempre sólido: translúcido, sumia no vidro.
  - Com `prefers-reduced-transparency: reduce` ou em cores forçadas (`forced-colors: active`), o vidro volta
    ao sólido (os tokens do sólido por cima).
- **Esquerda** (56 px, raio 28): anel de progresso (SVG 36 px, traço 3) + "¶ X de N" (12 px, 600) e
  "Y min" (11 px, secundário); no título, "Título"; no fim, "Fim". É um **botão** ("Progresso: …") que
  abre, para cima, o painel com o status completo ("Parágrafo X de N · Y min restantes") e a **barra de
  progresso clicável** (6 px, marcas no início de cada parágrafo, `role="slider"` com `aria-valuenow`,
  Home/End/PageUp/PageDown; mesma escala `wordFraction`/`fractionToWord`).
- **Centro** (64 px, raio 32): voltar frase, voltar palavra, play/pausa (46 px, acento), avançar
  palavra, próxima frase (38 px cada), com `aria-label` e `title` com o atalho.
  **Esperando o áudio** (N4: tocando, mas a voz neural ainda carrega o modelo ou o trecho atrasou;
  `onWaiting`): `aria-busy="true"` no play e um anel de 2 px do acento que pulsa em volta dele (5 px por
  fora, `::before` absoluto: não mexe no layout e cabe nos 64 px da ilha); com `prefers-reduced-motion`,
  o anel fica parado. Espera que passa de 1 s (`WAIT_NOTICE_MS`, a carga fria do modelo) é anunciada **uma
  vez** pelo aviso (L10, `aria-live`): "Carregando a voz…". Se a espera acaba antes (ou a pessoa pausa), nada
  é anunciado.
- **Direita** (56 px, raio 28): `[velocidade][som][Aa]`. O botão da velocidade mostra o valor ("0,9×") e
  abre um painel com as 5 velocidades `0,7× 0,8× 0,9× 1× 1,2×` (`aria-pressed`; escolher fecha o
  painel). O botão do som mostra o som escolhido ("Chuva" ou "Sem som", com o ícone do som; `aria-label`
  "Som de fundo: Chuva" ou "Som de fundo: Sem som de fundo") e **abre a gaveta de ajustes na aba Som** (fechada ou na
  Aparência, abre ou troca para a Som; já na Som, fecha); `aria-controls="ut-drawer"` e `aria-expanded`
  verdadeiro com a gaveta aberta (em qualquer aba); com a aba Som aberta, fica aceso (classe `ut-tab-open`,
  anel 1 px no acento das ilhas). Carregando conta como tocando; o escolhido que não carregou
  vira "Vento indisponível" (e o ícone volta ao genérico, sem o acento). O rótulo só aparece a partir de
  744 px (a conta, feita para o "Floresta + 1" da F8, está em `styles.ts` e ficou com folga); abaixo, fica
  só o ícone. O **"Aa"** (40×40, raio 20, Literata 14/600,
  `aria-label="Aparência"`, `aria-controls="ut-drawer"`) é o par dele: fechada ou na Som, abre (ou troca)
  para a Aparência; já na Aparência, fecha. Com a Aparência aberta fica aceso (fundo #E4E4E7, texto #0A0A0C;
  classe `ut-tab-open`). Nos dois, `aria-expanded` diz "gaveta aberta" (os dois a controlam); qual aba está
  aberta é a classe, que acende o botão dela, e a aba selecionada dentro da gaveta.
- **Painéis das ilhas** (progresso e velocidade): só um aberto por vez, para cima, ancorado na sua ilha;
  `aria-expanded` e `aria-controls` nos botões. Fecham com `Esc`, com clique fora, ao abrir outro, ao
  abrir a gaveta de ajustes (ou trocar a aba dela pelos botões) e quando o foco sai do painel e do botão
  dele. Abrir um painel de ilha **não** fecha a gaveta: ela mora ao lado das ilhas, não em cima delas. Ao abrir, o foco vai para o
  painel (velocidade: a escolhida; progresso: pelo teclado a barra, pelo mouse o próprio painel); ao fechar,
  volta ao botão se estava dentro do painel. O valor do slider (`aria-valuenow`/`aria-valuetext`) só
  anda com o painel do progresso aberto (e é posto uma vez ao abrir), para o leitor de tela não o
  repetir a cada palavra. O nome do botão do progresso começa pelo texto visível ("¶ 2 de 38, 11 min — …").
- **Compacto**: tocando, sem o ponteiro a menos de 160 px da borda de baixo, sem foco de teclado nas
  ilhas, sem painel de ilha aberto e sem a confirmação do salto por **2,5 s**, as ilhas laterais somem (opacidade
  + escala 0,92, 200 ms) e a do centro encolhe para só o play com o anel de progresso em volta (64 px).
  Volta na hora ao chegar o ponteiro perto, ao focar pelo teclado ou ao pausar; pausado nunca compacta.
  Nada sai da ordem do Tab (os botões só encolhem; focar um deles desfaz o compacto). Se o foco deixado
  pelo mouse estiver num botão que some, ao compactar ele vai para a raiz (o Espaço continua pausando). Foco deixado pelo
  clique do mouse não segura as ilhas (vale o `:focus-visible`). `prefers-reduced-motion`: troca sem animação.
- **Duplo clique numa palavra**: a ilha da esquerda mostra por 2 s "Voltou para “palavra”" (ou "Pulou
  para “palavra”" se o salto foi para frente), com ícone, em `aria-live="polite"`; depois volta ao progresso.
  A gaveta aberta não segura as ilhas inteiras (até a M2 segurava): ela pode ficar aberta a leitura
  inteira, e fica guardada entre uma abertura e outra.
- O aviso (L10) fica logo acima das ilhas, centrado na coluna do texto, também com a gaveta aberta (ao
  lado, a dock encolhe com a coluna; por cima, a dock passa por cima dela).
- **Ilha da música** (M3), **só com música conectada**: `div.ut-isl-music[role=group][aria-label="Música"]`,
  no vocabulário das ilhas (`--isl-*`, preta em qualquer tema, raio de pílula, a sombra delas): a nota (ícone 14
  px no acento) e "título · artista" (12 px, cortado com reticências, `title` com o texto inteiro; sem título nem
  artista, o site), e ⏮ ⏯ ⏭ de 36 px (o ⏯ em #1E1F24). **Posição** (escolhida pelo coordenador do M3): a partir
  de **1320 px** (`MUSIC_ISLAND_SIDE_MIN_PX`) ela fica **à direita da ilha da direita**, na mesma linha, 56 px de
  altura, fora da coluna do texto de 720 px (em 1366×768 não cobre nada do texto a mais); mais estreita, **numa
  linha abaixo das três**, centralizada, de 44 px (+ 8 de vão: as ilhas sobem 52 px, `MUSIC_ROW_PX`). Nessa
  linha a mais, o texto ganha a folga dela (`scroll-padding-bottom` 164 px) e o cartão de ajustes acaba acima
  dela; a rolagem automática já desconta, porque mede a `.ut-dock` inteira. **Compacta junto** com as laterais
  (opacidade + escala 0,92), e o foco do mouse nela vai para a raiz ao compactar. Some com o foco nela
  (desconectou): o foco vai para a raiz.

**Cartão de ajustes (prancha "P1 · Cartão flutuante à direita", 09/12/2026):** um `aside#ut-drawer`
(`aria-label="Ajustes"`, `tabindex="-1"`; no código segue o nome "gaveta", da M2), irmão da área de rolagem
dentro da `.ut-body`, **flutuando à direita**: `position: absolute`, 16 px da direita e 16 px abaixo do
cabeçalho (72 px do topo da tela), **360 px** de largura (no máximo `calc(100vw − 32px)`), raio 28, fundo
**#0A0A0C**, sombra `0 14px 40px rgba(0,0,0,.55)` + anel 1 px #2A2B30, padding 16/20/20, **tudo centralizado**.
É o vocabulário das ilhas, **preto em todos os temas**: nenhuma regra do cartão lê variável do tema (testado). Superfícies de dentro #1E1F24, texto #E4E4E7, secundário #A0A0A8,
destaque #8FA8E0, escolhido #2E3B5E com anel 1 px #8FA8E0 por dentro e texto branco.
- **Altura e rolagem**: o cartão acaba no máximo **100 px acima da borda de baixo** (24 de margem + 64 da
  ilha do meio + 12 de respiro; `max-height: calc(100% − 116px)` da `.ut-body`). Passou disso, os painéis
  rolam por dentro (`.ut-drawer-scroll`, `overflow: auto`, `overscroll-behavior: contain`, barra fina), com as
  abas e o × fixos no topo e o raio intacto (o cartão é `overflow: hidden`; a barra não chega aos cantos). A área
  que rola sobra 6 px em cima e embaixo e 12 dos lados, para o anel do escolhido e o contorno do foco não
  serem cortados, e reserva o lugar da barra dos dois lados (`scrollbar-gutter: stable both-edges`): o
  conteúdo não pula nem sai do centro quando a barra aparece.
- **Sempre por cima da página, em qualquer largura** (pedido do Cleber, 09/12/2026; da P1 até ele, em janela
  de 936 px ou mais o cartão ficava ao lado do texto e empurrava a coluna e as ilhas). Abrir e fechar **não
  mexem** na coluna do texto nem nas ilhas: nada de `margin-right`, de reflow ou de recentralizar; o texto e as
  ilhas ficam centralizados na janela inteira, como com ele fechado. Não há corte larga/estreita nem classe de
  layout, e o `resize` não é nosso. O cartão cobre o que estiver à direita do texto, e a rolagem automática não
  tenta desviar dele (a palavra lida pode ficar embaixo). A `.ut-dock` fica acima dele (`z-index` 3 contra 2),
  com o aviso e os painéis das ilhas, e ele acaba acima das ilhas, nunca por cima delas.
- **Topo**: as duas **abas** (`div[role=tablist]` sem `aria-label`, com dois `button[role=tab]`, só o nome)
  num **segmentado em pílula**: grade de 2 colunas, gap 4, padding 4, raio 20, fundo #1E1F24; cada aba com 32 px
  de altura, raio 16, 13 px, texto #E4E4E7; a **selecionada clara** (fundo #E4E4E7, texto #0A0A0C, peso 600).
  `aria-selected`, `aria-controls`, tabindex itinerante (só a selecionada no Tab); `←`/`→` trocam de aba
  (circulando), `Home`/`End` vão às pontas, e o foco acompanha. Na mesma linha, à direita do segmentado (que
  ocupa o resto dela), o **×**: `button.ut-drawer-close`, redondo de 32 px, #1E1F24 com anel 1 px #2A2B30 por
  dentro e ícone #E4E4E7 de 16 px, `aria-label="Fechar ajustes"`. Fora da lista de abas: na ordem de Tab vem
  logo depois da aba selecionada. Sem `h2`: a aba aberta já diz onde se está.
- Cada aba controla um `section[role=tabpanel]`, **uma coluna** de seções com 18 px entre elas. Rótulos de
  seção (TEMA, FONTE, SOM DE FUNDO, VOZ, MÚSICA): 11 px, `letter-spacing .08em`, caixa alta por CSS, #A0A0A8,
  centralizados. **Cartão de dentro** (`.ut-card`): #1E1F24, raio 20, padding 12/16.
- **Aparência**, de cima para baixo: TEMA em grade de 4 (gap 6); PAINEL (vidro, 10/12/2026) em 2 pílulas
  lado a lado, "Sólido" e "Vidro", no estilo das de fonte (40 px, raio 20, 14 px, `--isl-raised`; a escolhida
  com o fundo `--isl-on` e o anel 1 px do acento), cada uma com uma amostra de 14 px (raio 4, `aria-hidden`)
  antes do nome: sólido #0A0A0C com anel branco a 35%; vidro branco a 28% com anel branco a 55% e um brilho no
  topo. `button[aria-pressed]` num `role=group` com `aria-labelledby` no rótulo, na ordem de Tab como as de
  fonte (as setas nelas não andam a palavra); FONTE em 3 pílulas de 40 px (raio 20,
  #1E1F24, 14 px na própria família: Literata, Atkinson, Georgia); os ranges Tamanho do texto (16–34 px),
  Entrelinha (1,4–2,1) e Largura da coluna (520–960 px), 12 px entre eles; e o cartão **Modo foco** (#1E1F24,
  raio 20, padding 10/12/10/16; o `role="switch"` é o cartão inteiro): à esquerda o título (13/600) e a dica
  "Apaga os parágrafos fora da leitura" (11 px, #A0A0A8, que é também o `aria-describedby`), à direita o
  interruptor de 44×26 (desligado #A0A0A8, ligado #8FA8E0, bolinha de 20 px #0A0A0C).
- **Escolhido** (fonte, painel, som que toca): fundo #2E3B5E, texto #FFFFFF e anel 1 px #8FA8E0 por dentro; hover
  #2A2B30. O tema tem desenho próprio (abaixo).
- **Ranges** (F9, os que o Cleber aprovou, agora no vocabulário escuro; todos os do cartão: Tamanho do texto,
  Entrelinha, Largura da coluna, Volume da voz, Som ambiente, Volume da música), desenhados por nós, sem o
  `accent-color` do navegador: `appearance: none`, caixa de 24 px de altura (área de toque); trilho de 6 px,
  raio 3, #2A2B30, preenchido até o valor em #8FA8E0 por um `linear-gradient` que lê a variável `--fill` (0–1),
  posta pelo app a cada mudança e acabando no centro da bolinha (`9px + (100% − 18px) × fill`); bolinha de
  18 px #8FA8E0 com um anel de 2 px da cor de baixo (`--ut-under`: #0A0A0C no cartão, #1E1F24 nos cartões de
  dentro; no vidro, os cinzas sólidos #46464A e #5C5C60) e, no `:focus-visible`, um anel #E4E4E7 por fora. Regras para `::-webkit-slider-thumb` e
  `::-webkit-slider-runnable-track` (só Chrome). O acento ≥ 3:1 contra #0A0A0C, #1E1F24 e o trilho
  (testado). **Rótulo centralizado em cima** (P1), 12 px: ícone de 14 px #A0A0A8 (só nos volumes: microfone
  na voz, alto-falante no som ambiente, nota na música), o rótulo e o valor em #A0A0A8 depois de um "·" do
  CSS ("Tamanho do texto · 22 px", "1,7", "80%"; a entrelinha sempre com pelo menos uma casa: "2,0", "1,75").
  O valor é `aria-hidden` e vai no `aria-valuetext`; o nome do range vem do `<label>` que o envolve.
- **Tema como amostra** (F9): o próprio botão é a amostra, **quadrado e sem círculo dentro**. **Desvio da
  prancha P1**, que desenha uma amostra redonda dentro de um botão #1E1F24 (escolhido em #2E3B5E): o Cleber
  pediu o quadrado sem círculo (já tinha pedido na F9), e o #2E3B5E apagaria a amostra. Fundo na cor de fundo
  do tema e texto na cor de texto dele (inline, dos valores de `THEMES`), "Aa" em Literata 16 px e o nome
  (11 px) embaixo; **64 px** de altura (56 abaixo de 420 px), **raio 16** (as medidas da prancha). Contorno fino
  1 px #2A2B30, para a amostra Noite não sumir no preto do cartão (testado); escolhido com **anel de 2 px
  #8FA8E0 por fora** (`box-shadow`, sem trocar as cores da amostra), nome em peso 600 e `aria-pressed`; hover,
  anel de 2 px #A0A0A8. O **foco** do tile é outro: contorno #E4E4E7 afastado 4 px (`outline-offset`), para não
  se fundir com o anel do escolhido. "Aa" e nome sobre o fundo do tema ≥ 4,5:1 nos 4 temas (testado). O nome
  acessível segue "Tema Sépia"; o "Aa" é `aria-hidden`.
- **Som**, uma coluna de seções (`.ut-group`), nesta ordem: SOM DE FUNDO em grade 3×2 (botões de 64 px,
  raio 16, #1E1F24, ícone de traço #A0A0A8 em cima do nome; o que toca no escolhido, com o ícone em #8FA8E0);
  VOZ (select em pílula #1E1F24 de 40 px, raio 20, texto centralizado) com a dica embaixo; e um cartão #1E1F24
  com **"Volume da voz"** (0–100, padrão 100%), **"Som ambiente"** (0–100, padrão 57%) e a nota; por último,
  MÚSICA (M1), mais um `.ut-group` filho do painel, **sempre num cartão #1E1F24**:
  - **sem música** (`idle`): só o texto "Toque música numa aba do Chrome (Spotify, YouTube Music…), clique no
    ícone do Undertone nela e escolha Usar esta aba como música." (`.ut-note` num fundo #1E1F24, raio 20),
    sem controle de volume;
  - **conectando/conectada**: um cartão (`.ut-card`). Primeira linha, centralizada: o site (origem sem
    protocolo nem `www.`, peso 600) e, só conectando, o título da aba em #A0A0A8, cortados com reticências;
    embaixo o estado em 12 px #A0A0A8 ("conectando…", "tocando", "pausada com a leitura" ou "pausada", esta a da
    pessoa). **Conectada (M3)**, acima do volume: a linha "♪ título · artista" (13 px, nota no acento,
    reticências, `title` inteiro; sem metadados, o título da aba) e os botões ⏮ ⏯ ⏭ (`role=group`
    "Controles da música"; ⏮ ⏭ de 36 px no preto do cartão com anel #2A2B30, o ⏯ de 40 px no acento). Depois **"Volume da música"** (0–100,
    padrão 57%), o mesmo range dos outros volumes, que chama `music.setVolume(v)` e grava `musicVolume`; e o
    botão **"Desconectar"**, uma pílula de 32 px (raio 16, #0A0A0C com anel #2A2B30; nome acessível
    "Desconectar a música"). O `title` com site e título completos fica na linha da fonte;
  - **fechada** (`disconnected`): "A aba da música foi fechada ou mudou de site.", uma vez pelo aviso
    (`role=status`, para quem está com a gaveta fechada) e no lugar do cartão. O texto volta ao de sem música
    6 s (`MUSIC_GONE_MS`) depois de ficar à vista na aba Som: se a aba Som estava fechada, os 6 s contam da
    abertura dela; aberta de novo depois de visto, já volta. Abrindo a aba Som nesse estado, a seção MÚSICA
    (a última, que pode estar abaixo da dobra do cartão) rola para a vista (`scrollIntoView({ block:
    'nearest', container: 'nearest' })`: só a rolagem do cartão anda), para a mensagem ficar à vista
    enquanto os 6 s correm. Se o foco estava no cartão, ele vai para a aba Som;
  - **erro**: a mensagem legível do estado.
  - O botão do som na ilha soma a música: "Chuva + Música", ou só "Música" (ícone de nota) sem som de fundo.
- **Select VOZ** (N4), com dois `optgroup`: **"Neste computador"**, as vozes neurais do pacote, "Bella"
  (`kitten-bella`, a padrão) e "Kristin" (`piper-kristin`); e **"Do navegador"**, as vozes do idioma na
  ordem do `sortVoices`, as online marcadas "(online)", com value `browser:<voiceURI>`. Até o `loadVoices`
  terminar, o grupo do navegador diz "Carregando vozes…" (o select já fica habilitado: a Bella não espera);
  sem nenhuma voz no idioma, "Voz padrão do navegador" (`browser:`). Só o `change` do select grava: uma voz
  do navegador da lista grava `voice: 'browser'` e `browserVoiceURI`; a opção provisória ("Carregando
  vozes…") e a "Voz padrão do navegador" gravam só `voice: 'browser'` (o `browserVoiceURI` lembrado fica);
  Bella ou Kristin gravam `voice` e **mantêm o `browserVoiceURI`**, que é a reserva. A do navegador escolhida que sumiu (ou sem preferência) aparece como
  a primeira do idioma, sem gravar.
- **Dica embaixo do select** (`.ut-voice-hint`, 12 px, #A0A0A8, centralizada): carregando, "Carregando a voz…"; pronta, nada; na reserva
  por falha (`load-error`, `synth-error`, `slow`), o motivo (`fallbackNotice`: "A voz Bella não carregou.
  Seguimos com a voz do navegador.") e um botão **"Tentar de novo"** (pílula de 28 px, raio 14, #1E1F24 com anel #2A2B30;
  `retry()` da fachada, da mesma palavra e no mesmo estado; `aria-describedby` no texto da dica, para quem
  chega pelo Tab ouvir o motivo; se o foco estava nele quando some, vai para o select); sem isolamento,
  Worker ou WASM (`unsupported`), "A voz neural não roda neste navegador; usando a do navegador.", discreto,
  sem aviso na tela. Sem voz do navegador no idioma, "Não encontrei voz em inglês neste navegador." se soma
  à dica quando é a do navegador que fala (e o aviso L11 só sai nesse caso).
- **Nota por motor**: com a voz neural (carregando ou pronta), "Enquanto a voz fala, o fundo abaixa um pouco;
  a voz fica sempre por cima dele." (ela se normaliza 3 dB acima do fundo no máximo); com a do navegador
  (escolhida ou reserva), a de antes: "Enquanto a voz fala, o fundo abaixa um pouco. No padrão ele fica bem
  abaixo da voz; no máximo, chega perto dela."
- **Um som por vez** (F9): tocar num som liga ele e desliga o que tocava (troca com crossfade); tocar de
  novo no que toca desliga ("Sem som"). Os seis são `button` com `aria-pressed`, num `role="group"` rotulado
  "Som de fundo", com no máximo um apertado. Não é `radiogroup`: rádio não se desmarca, e aqui "nenhum" é um
  estado real e se chega a ele tocando de novo no escolhido; o botão alternado diz exatamente isso ("Chuva,
  apertado" / "não apertado"), sem precisar de uma opção "Sem som" a mais nem de setas com foco itinerante.
- O "Som ambiente" fica **visível e habilitado** mesmo sem som: mexer nele só guarda o volume (não liga som
  nem cria o `AudioContext`); com um som escolhido, ele também vale como gesto que destrava o áudio.
  Desligar o som (tocar de novo no escolhido) também não cria o `AudioContext`.
- O aviso (L10) "Não consegui carregar o som …" é só do som escolhido; o que falhou depois de a pessoa
  trocar fica só com o "indisponível" no bloco.
- Som que não carregou: "indisponível" (11 px, #A0A0A8) embaixo do nome, só no bloco do cartão; com o som
  escolhido (fundo #2E3B5E, onde o secundário ficaria abaixo de 4,5:1) ele vai na cor do texto. O bloco mantém o `aria-pressed` (é a intenção da
  pessoa) e escolher de novo (ou trocar e voltar) tenta carregar outra vez. O aviso (L10) "Não consegui
  carregar o som Riacho." aparece acima das ilhas.
- Som carregando (a primeira vez leva 0,2–0,7 s): `aria-busy="true"` no bloco e um ponto pequeno que
  pulsa; com `prefers-reduced-motion`, o ponto fica parado.
- **Abre e fecha** (o comportamento da M2 fica, com "gaveta" querendo dizer o cartão): o "Aa" abre na
  Aparência e o botão do som na Som; tocar no botão da aba que está aberta fecha a gaveta, e no da outra troca
  de aba (ver as ilhas); o segmentado troca a aba. Fecham também o **`Esc`** (depois do painel de
  ilha, se houver um aberto) e o **×** do cartão. **Não fecha com clique fora nem quando o foco sai**: a pessoa mexe
  e olha o texto. Abrir a gaveta (ou trocar a aba pelos botões) fecha o painel de ilha aberto; abrir um
  painel de ilha não fecha a gaveta.
- **Foco**: aberta (ou trocada de aba) por um botão **pelo teclado**, o foco vai para a **aba aberta**;
  **pelo mouse**, para a **própria gaveta** (`tabindex="-1"`, com `preventScroll`: no primeiro quadro do
  deslize ela está 24 px à direita, e o foco não pode rolar a raiz), e o Espaço e as setas seguem comandando a
  leitura (o mesmo dos painéis das ilhas). Clicar numa aba, ou as setas nela, leva o foco à aba. Ao fechar
  com o foco dentro da gaveta (nela, num controle, numa aba, ou no ×), ele volta ao botão que a abriu ("Aa" ou
  som; se o do som estiver escondido, abaixo de 420 px, ao "Aa"; aberta pela restauração, ao botão da aba);
  **com as ilhas compactas, vai à raiz** (`preventScroll`): o botão está lá, mas invisível, e o Espaço nele
  reabriria a gaveta em vez de pausar. Fechada com o foco fora dela (no texto, numa ilha), o foco fica onde
  está.
- **Não é modal**: o foco não fica preso nela, e a leitura e os atalhos continuam com ela aberta. Com o foco
  num controle da gaveta (tema, fonte, som, Modo foco, ranges, select, abas, ×), o Espaço e as setas são do
  controle e não tocam nem saltam palavra; no texto (e na própria gaveta, focada por um clique no fundo
  dela), são da leitura.
- **Guardada em `Settings`** (`drawer`: a aba aberta ou `null`): abrir, trocar de aba e fechar gravam
  **só esse campo** (`saveDrawer`: lê o que está salvo, troca o `drawer` e grava o resto como estava), para
  não desfazer o tema ou o volume que outra aba do leitor acabou de mudar; com preferências desta aba ainda
  no debounce, vai junto com elas. Ao
  reabrir o leitor, ela volta como estava, **em qualquer largura** (fica por cima), sem deslizar, sem puxar o
  foco (que fica na tela do leitor) e sem gravar.
- **Deslize**: ao abrir e ao fechar, 180 ms (`DRAWER_SLIDE_MS`; a prancha pede ≤ 200), 24 px na horizontal
  com opacidade, pela Web Animations API. Ao fechar, a gaveta só some
  no fim do deslize, que segura o último quadro (`fill: forwards`) até o `hidden` e só então é cancelado:
  sem isso, ela voltaria inteira por um quadro; reaberta no meio, ele é cancelado. As ilhas não se mexem. Com
  `prefers-reduced-motion`, nada anima.
- **Sem reflow**: abrir, fechar e trocar de aba não mudam a largura da coluna e não rolam o texto.
- Abaixo de 420 px: padding 16 e temas de 56 px.
- **Outros desvios da prancha P1**: o cabeçalho sem o fio de 1 px embaixo e sem as pílulas (acima); o × dentro
  do cartão, na linha do segmentado; o cartão sempre por cima; o select da VOZ e os volumes não estão num
  cartão só (o select é uma pílula #1E1F24 e os volumes, com a nota, um cartão), para o rótulo VOZ continuar
  sendo o `<label>` do select; o segmentado sem ícone.

**Teclado** (ignora quando o foco está em input/select/textarea; setas não são capturadas num range):
`Espaço` play/pausa · `←`/`→` palavra · `Shift+←`/`Shift+→` frase · `Esc` fecha o painel da ilha, depois a
gaveta de ajustes. Numa aba da gaveta (`role=tab`), `←`/`→` trocam a aba e não movem a palavra; num outro
controle da gaveta, as setas não fazem nada nosso. Com o foco na própria gaveta (um clique no fundo dela), as
setas e o Espaço são da leitura. Nos botões da **ilha da música** (M3), como nos controles da gaveta, o Espaço é do
botão e as setas não são da leitura (`inPanel`). Sem atalho novo para a música. O listener é de captura na
`window`.

**Botões do controle da música** (M3), na ilha e no cartão: `aria-label` "Música anterior", "Tocar música" /
"Pausar música" (o ⏯ troca o rótulo, o `title` e o ícone conforme o que vai fazer; sem `aria-pressed`, que
somado ao rótulo que muda confundiria) e "Próxima música". ⏮ e ⏭ que o player não deixa ficam
`aria-disabled="true"` (opacidade .4), continuando no Tab. O ⏯ fica sempre habilitado: o que não chega ao player
dá um aviso (L10): "Não consigo controlar a música nesse site." (sem permissão, sem player) ou "Não consegui
falar com a aba da música. Tente de novo.".

**Voz e saída de áudio (N4):** `mountReader(host, article, deps?)`, com `deps { createNarrator?, audioOut? }`
para os testes. Cada leitor cria **um** `AudioOut` e o passa ao `Ambience` (`{ out }`) e à fachada
(`new VoiceNarrator(model, events, selection, { out })`): voz e fundo no mesmo `AudioContext`. A seleção
inicial é `{ choice: settings.voice, browserVoice: null }`; a montagem não emite evento, e a tela lê
`narrator.status` logo depois do construtor e chama `jumpTo(posição salva)` no mesmo tick (a carga em ócio
da voz neural prepara a cabeça dali). Quando o `loadVoices` termina **com pelo menos uma voz no idioma**,
`setVoice` com a **mesma** `choice` (a de `settings.voice` naquele momento) e a voz do navegador (a do
`browserVoiceURI` se ela está na lista, senão a primeira do idioma): só a reserva, ou a do navegador
escolhida, muda; o motor não é trocado. Sem nenhuma voz no idioma, ou com o `loadVoices` falhando, não há
`setVoice`: a voz do navegador segue a padrão do `lang` (`browserVoice: null`). Fechar o leitor destrói a
fachada (que encerra o Worker), o ambiente e, por último, o `AudioOut`.

**Ambiente e gestos:** o primeiro play, duplo clique, toque num som ou mexida no "Som ambiente" com um som
escolhido chama `ambience.start()`; antes dele, ainda síncrono no gesto, `out.ensure()` cria ou retoma o
contexto (em todo gesto desses, não só no primeiro). A voz vem antes: `narrator.toggle()` e depois a saída.
Ducking
liga só com a voz **soando**: tocando, sem espera de áudio (`onWaiting`) e com o volume da voz acima de 0%.
Ao pausar ou entrar em espera (carga fria da voz neural, trecho atrasado) o fundo volta; ao sair da espera,
abaixa de novo (mexer no volume da voz tocando reaplica). Pausar a voz **não** para o ambiente. Fechar o leitor para tudo.

### Temas (variáveis CSS na raiz `.ut-root`)

O cartão de ajustes e as ilhas não usam estas variáveis: são pretos em qualquer tema (`ISLAND_VARS`), ou o
vidro escuro (`GLASS_VARS`, ver "Painel de vidro"), igual em todos os temas. A `--surface`, fundo da gaveta da M2, saiu com ela (P1).

| var | papel | sepia | cinza | noite |
|---|---|---|---|---|
| --bg | #FAF8F3 | #F4ECD8 | #E8E8E6 | #16171A |
| --text | #2B2B2B | #3B3024 | #222222 | #E4E4E7 |
| --muted | #66625B | #6A5C48 | #56564F | #A0A0A8 |
| --upcoming | #8A857C | #8F7E64 | #737370 | #7D7D86 |
| --line | #E6E1D6 | #E2D5B8 | #D2D2CE | #34353B |
| --chip | #F1EEE6 | #EFE5CD | #E0E0DD | #2A2B30 |
| --sentence | #F5ECCF | #EADBB3 | #D6DEE8 | #2C3242 |
| --word | #F2C14E | #E3AE45 | #9EC1E8 | #2E3B5E |
| --word-text | #2B2B2B | #2A2118 | #14202E | #FFFFFF |
| --word-line | transparent | transparent | transparent | #8FA8E0 |
| --accent | #2F4B7C | #7A4E2D | #2F4B7C | #8FA8E0 |

Fontes de leitura: `'Undertone Literata', Georgia, serif` · `'Undertone Atkinson', system-ui, sans-serif` ·
`Georgia, 'Times New Roman', serif` (ver `core/fonts.ts`).

## Segurança

- O conteúdo do artigo é **não confiável**: só texto (`textContent`) e `src` de imagem http(s). Nada de
  `innerHTML` com dado do artigo. Os SVG de ícone são constantes do código e podem usar `innerHTML`.
- Permissões: `activeTab`, `scripting`, `storage` e, desde a M1, `tabCapture`. **Nenhuma host permission
  fixa** e, desde a F7, sem `web_accessible_resources`: a `reader.html` carrega fontes (`fonts.css`) e sons
  (`fetch` de `chrome.runtime.getURL`) da própria origem. `src/manifest.test.ts` confere permissões e comandos.
  O porquê de cada uma:
  - `activeTab`: ler o artigo da aba (injetar o `extract.js`) e, desde a M1, ser a aba que o `tabCapture`
    pode capturar — o clique no ícone é o gesto que o Chrome exige para as duas coisas.
  - `scripting`: a injeção do `extract.js` e, na música, a pausa e a retomada da mídia (`core/tab-media.ts`).
  - `storage`: artigos, preferências e posição (`local`); o estado da música (`session`, some ao fechar o navegador).
  - `tabCapture` (M1): `getMediaStreamId` da aba da música para a `reader.html` abrir com `getUserMedia`.
    Sem aviso extra na instalação além do de `activeTab`; só captura a aba em que a pessoa clicou no ícone.
  - `optional_host_permissions: ["https://*/*", "http://*/*"]` (M1): **opcional**, nada é concedido na
    instalação. No clique de "Usar esta aba como música", o popup pede (`chrome.permissions.request`, dentro
    do gesto) só a origem daquela aba (`https://open.spotify.com/*`). Serve para pausar e retomar a mídia
    na aba junto com a leitura. Negada, a música toca igual, e a pausa cai no plano B (ganho 0 no leitor).
    **A permissão do site fica concedida depois do "Desconectar"**, de propósito: conectar a mesma música de
    novo não pergunta outra vez. Quem quiser tirar, tira nos detalhes da extensão. O `http://*/*` fica
    (rádio e player local em http).
- `minimum_chrome_version: "116"` (M1): o `tabCapture.getMediaStreamId` com `consumerTabId`, chamado do
  service worker, é do Chrome 116. Sem `externally_connectable` (travado no teste do manifesto).
- `tabs.onUpdated` sem filtro: o Chrome não aceita filtro nesse evento (o `{ properties }` é do Firefox). O
  ouvinte só age com `status: 'loading'` ou URL nova, e o resto volta na hora.
- CSP e isolamento com a música: o `getUserMedia` de aba não passa pela CSP (não é rede nem `media-src`; o
  stream vai direto para o Web Audio) nem pelo COOP/COEP (`credentialless` só afeta subrecursos de outra
  origem). A CSP e o isolamento continuam os mesmos.
- CSP das páginas da extensão com `connect-src 'self'` (desde a F6, era `'none'`): `'self'` ali é só o
  próprio pacote, `chrome-extension://<id>/`, para a `reader.html` buscar os sons. Continua sem rede:
  `fetch` para qualquer outro endereço é recusado.
- Mensagens no background: aceitar só de `sender.id === chrome.runtime.id`; validar o formato. Desde a M1,
  cada mensagem da música tem remetente certo (`core/music-protocol.ts`): conectar, desconectar e consultar
  só do popup (página da extensão sem aba); avisar uso, pausar/retomar e encerrar só da `reader.html` numa
  aba, no quadro principal. O leitor só aceita comandos do `background.js`. A injeção de pausa vai **só na
  aba conectada**, só no quadro principal, só se a permissão do site estiver concedida e a aba ainda estiver
  nele.
- Nada sai da máquina: sem rede própria, sem telemetria. A voz é a do sistema/navegador.

### Licença e publicação (09/12/2026)

- **Licença:** desde 09/12/2026 o Undertone é GPL-3.0-or-later, com o código em
  https://github.com/obelucca/undertone. A GPL vem do espeak-ng, que o phonemizer embute.
- **O que o `dist` leva:** `LICENSE`, `THIRD_PARTY.md`, `licenses/Apache-2.0.txt` e a OFL das fontes em `fonts/`.
- **Ícone:** o de 128 tem a arte em 96×96 com 16 px de margem transparente, que é o formato da loja.
- **Link de apoio:** o popup ganhou no rodapé o link "Apoie o Undertone", para o Buy Me a Coffee, definido em
  `src/core/links.ts`. Ele só abre a página numa aba nova; a extensão não manda nada para lá.
- **Pacote:** `npm run package` gera o ZIP da loja e recusa a geração se a versão do manifesto divergir da do
  `package.json` ou se o link de apoio ainda tiver o marcador.
- **Material da ficha:** está em `store/`; a política de privacidade fica em `PRIVACY.md`.

## Fora do MVP

Voz paga com ducking pelo volume real (v0.2), biblioteca de artigos (v0.3),
tradução por clique e vocabulário (v0.3), outros sons em arquivo como café e lo-fi.

## Decisões da integração (P0, 07/12/2026)

Respostas às lacunas que o plano do arquiteto levantou. Valem como parte da spec.

| # | assunto | decisão |
|---|---|---|
| L1 | `<p>` dentro de `li`/`blockquote` | herda o tipo do ancestral mais próximo: dentro de `li` vira `item`, dentro de `blockquote` vira `quote` |
| L2 | bloco "falado" sem palavra ("—", "***") | fica com `spoken:false` e contagens 0; renderiza como texto simples |
| L3 | `img` com `src` relativo | `buildModel` resolve com `new URL(src, article.url)` e só aceita http(s) depois de resolvido; o render confere de novo |
| L4 | `firstSentence`/`firstWord` de bloco não falado | o índice corrente (`sentences.length`, `words.length`) com contagem 0 |
| L5 | `Sentence.lastWord` | **inclusivo** |
| L6 | mesmo URL aberto duas vezes | id novo a cada vez; a lista `articles` tira a entrada antiga do mesmo URL e apaga a chave dela |
| L7 | "Parágrafo X de N" | N = blocos falados sem o título (heading, paragraph, item, quote); no título, "Título". As marcas da barra usam o mesmo conjunto |
| L8 | "N min" na meta | `max(1, ceil(palavras / 150))`, a 1×; só o "restantes" do rodapé usa a velocidade |
| L9 | Espaço com foco num botão | se o alvo é `button`, `[role=switch]` ou `[role=slider]`, deixar o comportamento nativo; não é play/pausa |
| L10 | onde aparece o aviso (`onNotice`) | linha acima do rodapé (desde a F5, logo acima das ilhas; da F7 à M2, com o painel de ajustes aberto, ia para o alto da tela; desde a M2, sempre acima das ilhas, centrado na coluna do texto), `role="status"`, some em 4 s |
| L11 | nenhuma voz no idioma | o play segue com a voz padrão do `lang`. Desde o N4, o aviso "Não encontrei voz em inglês neste navegador." (e o mesmo texto na dica da voz) só sai quando é a voz do navegador que fala (escolhida ou reserva); com a neural falando, nada |
| L12 | `play()` depois do fim | recomeça da palavra 0 |
| L13 | `reader.html` com id inexistente/podado | tela "Este artigo não está mais guardado. Abra de novo a partir da página." |
| L14 | erro vindo de atalho (sem popup) | `chrome.action.setBadgeText({tabId, text:'!'})` + `setTitle` com a mensagem, por 4 s |
| L15 | popup/atalho na própria `reader.html` | "Este artigo já está aberto no Undertone." |
| L16 | chave da posição | URL sem `#hash`; índice fora do intervalo é ignorado |
| L17 | `table` como code | linhas separadas por `\n`, células por ` · `; não falado |
| L18 | nomes dos temas | Papel, Sépia, Cinza, Noite |
| L19 | quota do `storage.local` | no erro de quota, despejar o mais antigo e tentar de novo; sem permissão nova |
| L20 | contraste de `--upcoming` (~3,4:1) | **exceção registrada**: só aparece no bloco atual do modo foco, a ×1,18 do tamanho (26 px no padrão), que é texto grande (3:1). Não entra no teste de 4,5:1; `--muted` entra, contra `--bg` (até a F6 entrava `--on-accent`, que saiu do tema com a gaveta antiga; a `--surface` saiu junto, voltou na M2 com a gaveta lateral e saiu de novo com o cartão P1, que usa os tokens das ilhas, testados à parte em `themes.test.ts`) |
| L21 | chave de "voz confiável" com voz nula | `'default:' + lang` |
| — | gravar a posição antes de "Abrir no Undertone" | **removida na F7**, com o modo sobre a página (era: o app chamava o flush da posição antes de `onOpenExternal`) |

### Pacotes e donos de arquivo

Ninguém edita `types.ts`, `fonts.ts`, `package.json`, `build.mjs`, `static/*` nem arquivo de outro pacote;
necessidade vai no relatório. Assinaturas exportadas: as dos stubs do P0 (finais) e as do plano.

| pacote | arquivos |
|---|---|
| P1 texto | `core/extract.ts`, `core/model.ts`, `core/render.ts` (+ testes) |
| P2 voz | `core/narrator.ts` (+ testes) |
| P3 som | `core/sounds.ts` (menos `SOUNDS`, que é final), `core/ambience.ts` (+ testes) |
| P4a tela | `core/settings.ts`, `core/themes.ts`, `core/icons.ts`, `core/dom.ts`, `core/styles.ts`, `core/app.ts` (+ testes) |
| P4b casca | `background.ts`, `extract-entry.ts`, `reader-page.ts`, `popup.ts`, `core/library.ts` (+ testes) |
| F7 painel e casca | remoção do overlay (`content.ts`, `core/scroll-lock.ts`, `listen-here`, `open-article`, `web_accessible_resources`), `Message` em `types.ts`, `core/library.ts`, `background.ts`, `build.mjs`, `static/manifest.json` (+ `manifest.test.ts`); painel de ajustes P2 em `core/app.ts`, `core/styles.ts`, `core/icons.ts` (+ testes). O popup (`popup.ts`, `popup-view.ts`, `static/popup.html`) é pacote à parte |
| F9 som e volumes | tema como amostra (`core/app.ts`, `core/styles.ts`); um som por vez com crossfade e controle único (`core/ambience.ts`, `core/sounds.ts`: curva do volume); volume da voz (`core/narrator.ts`, `setVolume` no `NarratorCore`, que todo motor implementa); `Settings` com `voiceVolume`, `sound` e `soundVolume` no lugar de `layers`/`ambientVolume`, e `AmbienceApi` com `setSound`/`setVolume` no lugar de `setLayer`/`setMaster` (`core/types.ts`, aprovado pelo coordenador), migração em `core/settings.ts`; ranges no estilo da ilha e ícones de voz e alto-falante (`core/icons.ts`) (+ testes) |
| M2 gaveta | gaveta lateral "Coluna e gaveta" em `core/app.ts`, `core/styles.ts`, `core/icons.ts` (ícones "linhas" e "fechar"), `--surface` de volta em `core/themes.ts`; `Settings.drawer` e o tipo `DrawerTab` em `core/types.ts` (pedido pelo coordenador), mesclagem em `core/settings.ts` (+ testes) |
| P1 cartão | cartão de ajustes flutuante (prancha "P1 · Cartão flutuante à direita") em `core/app.ts` e `core/styles.ts` (`--isl-on` e `--isl-on-text` de volta, tokens das ilhas na `.ut-root`), corte larga/estreita em 936 px e pílulas e × no cabeçalho (os dois saíram depois: o cartão ficou sempre por cima e o × foi para dentro dele); `--surface` fora de `core/themes.ts`; ícone "linhas" fora de `core/icons.ts` (+ testes, contraste do cartão em `themes.test.ts`) |
| F6 sons reais | `core/sounds.ts` (lista nova e carregador), `core/ambience.ts` (carga, níveis, limitador e teto), `SoundId` em `types.ts`, `build.mjs` (copia `assets/sounds/*.opus` e `SOUNDS.md` para `dist/sounds/`), `static/manifest.json` (`sounds/*` acessível e `connect-src 'self'`), ícones de riacho e floresta, nota e estado "indisponível" na tela, migração das preferências (+ testes) |
