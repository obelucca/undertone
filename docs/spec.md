# Undertone — especificação do MVP (v0.1)

Extensão do Chrome (Manifest V3) para quem lê artigos em inglês e perde a atenção quando o texto
fica difícil: o artigo vira áudio, a palavra falada é marcada na tela e um som ambiente toca por
baixo da voz, mais baixo que ela (como isso é garantido: seção do som ambiente).

Design aprovado: canvas https://claude.ai/artifact/D7xnRS22pq9M97fa8usL3q — **o texto da opção B
("Foco total") com a gaveta da opção A ("Coluna e gaveta")**. Desde a F5, o controlador é a **opção C
("Ilha partida")** do canvas "Undertone — ilha do controlador", e a gaveta segue a prancha "Gaveta
centralizada" do mesmo canvas.

## Decisões tomadas

| tema | decisão |
|---|---|
| voz | Web Speech API do navegador (grátis). Voz paga fica para a v0.2, atrás da mesma interface |
| música | Spotify **Web** (aba). Fica para a v0.2; o MVP só tem som ambiente |
| empacotamento | TypeScript + esbuild (IIFE por entrada), sem framework de UI |
| testes | `node --test` com type stripping do Node 24 e `linkedom` para DOM |

## Os dois modos

1. **Abrir no Undertone** (principal): o background injeta `extract.js` na aba (`activeTab`), recebe o
   `Article`, grava em `chrome.storage.local` como `article:<id>` e abre `reader.html#<id>` numa aba nova.
   Guardar no máximo os 30 artigos mais recentes (lista `articles` com os ids).
2. **Ouvir nesta página**: o background injeta `content.js`, que extrai o artigo e abre o leitor por
   cima do site, num shadow root fechado preso a um `div[data-undertone-reader]` (um `div`, para o site não
   poder registrá-lo como custom element), `position: fixed; inset: 0`, z-index máximo.
   Botão "Abrir no Undertone" no cabeçalho manda o artigo ao background (`open-article`) e fecha o
   overlay. `Esc` fecha. Injetar de novo com o overlay aberto fecha (toggle). Trava o scroll da página
   enquanto aberto e devolve ao fechar.

Os dois modos montam a mesma UI: `mountReader(host, article, { mode, onClose?, onOpenExternal? })`.

Entradas: popup (dois botões) e atalhos `Alt+Shift+U` (abrir no Undertone) e `Alt+Shift+L` (ouvir aqui).
Página onde não dá para injetar (chrome://, Web Store, PDF) ou sem artigo: mensagem clara no popup
("Não encontrei um artigo nesta página." / "O Chrome não deixa extensões lerem esta página.").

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
- Saltos (palavra, frase, duplo clique, barra de progresso, troca de velocidade ou voz): cancela e
  recomeça da palavra nova com atraso de 140 ms, que absorve cliques repetidos.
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
multiplica o ganho da camada; todos em 1,0) e o carregador.

- **Carga**: `fetch(chrome.runtime.getURL('sounds/<id>.opus'))` → `decodeAudioData` num
  `OfflineAudioContext` (48 kHz, 2 canais), criado na primeira decodificação. `SoundLoader` guarda um
  `AudioBuffer` por som (o buffer não pertence a um contexto: serve ao `AudioContext` real, também de
  48 kHz), junta pedidos simultâneos numa promessa só e nunca rejeita: erro de busca ou de
  decodificação deixa o som `error` (**indisponível**) e a próxima tentativa (ligar de novo) busca outra vez.
  Busca e decodificador são injetáveis (teste).
- **Pré-aquecimento**: camada salva como ligada é carregada antes do play, num momento ocioso
  (`requestIdleCallback`, ou `setTimeout` 0), sem `AudioContext` — por isso o decodificador é offline. O
  `AudioContext` continua nascendo síncrono no gesto (`start()`), e o primeiro play já acha o buffer pronto.
  Camada ligada depois do play busca na hora (fora do gesto, assíncrono) e a fonte nasce quando decodificar.
- Memória: o PCM decodificado ocupa ~23 MB por minuto de som (estéreo, float, 48 kHz; os seis juntos,
  ~150 MB, no renderer do site quando é o overlay). Só fica no cache o que está ligado (ou pré-aquecido):
  camada desligada solta o buffer quando a fonte termina o fade-out (`forget`), e a que foi desligada durante
  a carga solta ao decodificar. Religar refaz busca e decodificação, local: 0,2–0,7 s medidos no Chromium.
  Fechar o leitor solta tudo.

**`ambience.ts`: `class Ambience implements AmbienceApi`.** Opções do construtor: `fetchBytes` e `decode`
(teste) e `onStatus(id, status)`, que a tela usa para "carregando" e "indisponível" (erro de quem escuta não
volta para o áudio: vai para o console). `status(id)` devolve o estado. O `AudioContext` nasce com
`sampleRate: 48000`, a taxa dos buffers: a fonte toca sem reamostrar, e se a placa rodar a 44,1 kHz quem
reamostra é a saída.

- Cadeia: camada (`AudioBufferSourceNode`, `loop = true`, começa num ponto aleatório) → Gain da camada
  (volume/100 × trim) → bus → limitador (DynamicsCompressor: threshold −6 dB, knee 0, ratio 20, attack
  3 ms, release 250 ms) → teto de pico (WaveShaper: identidade até −3 dBFS, satura suave até no máximo
  −1 dBFS) → saída.
- **O DynamicsCompressor soma um ganho de compensação sozinho** (spec do Web Audio:
  `(1 / curva(0 dBFS))^0,6`): +3,4 dB com threshold −6 (o limitador antigo, threshold −18, somava +10,3 dB
  sem estar na conta). `busGain` já desconta isso.
- **Níveis** (dBFS RMS na saída, uma camada): `−26 + 20·log10(trim × camada/100) + 20·log10(2,6 × geral/100)
  − 10·log10(camadas) + (voz falando ? −3,1 : 0)`, em que "camadas" são as que **estão soando** (com
  fonte): ligada carregando ou indisponível não conta, senão abaixaria 3 dB a que toca. Com os padrões (geral 60, camada 55): ≈ −30 com a voz
  falando e ≈ −27 com ela parada; geral 100 e camada 100 sem ducking: ≈ −18. A voz do sistema fica
  tipicamente entre −20 e −16 dBFS RMS: no padrão o fundo fica 10 a 14 dB abaixo dela; no máximo, com a voz
  falando, ≈ −21. Picos nunca passam de −1 dBFS.
- **"A voz por cima do fundo" é garantido pela voz neural** (pacote seguinte): ela normaliza o próprio
  nível contra `AMBIENT_MAX_RMS` (RMS linear da saída do fundo com geral 100, camada 100 e sem ducking,
  ≈ 0,130, −17,7 dBFS). **Com a voz do navegador, o nível dela não é medido** (a Web Speech API não passa
  pelo Web Audio): o que vale é a conta acima — no padrão o fundo fica bem abaixo de uma voz típica; no
  máximo pode chegar perto dela.
  Medido no Chromium com os arquivos (render offline da mesma cadeia): padrão falando −31,0 a −30,2;
  padrão parado −27,9 a −27,1; 100/100 −20,7 (chuva, a mais cheia de picos, perde no limitador) a −17,5;
  seis camadas a 100 −17,9; pico máximo −1,1 dBFS.
- Mudanças de ganho com `setTargetAtTime` (fade ~0,3 s; ligar/desligar camada ~0,8 s, e a fonte para
  depois do fade).
- Configurar antes do `start()` só guarda o estado (e pré-aquece); o `start()` (gesto da pessoa) aplica.

## Preferências (`core/settings.ts`)

`chrome.storage.local`, chave `settings`. Padrões: tema `sepia`, fonte `literata`, tamanho 22 px,
entrelinha 1,7, largura 720 px, foco ligado, velocidade 0,9, voz nula, ambiente 60, camadas todas
desligadas com volume 55. Camada salva que não existe mais (os ruídos `marrom` e `rosa`, que saíram na
F6) é descartada; camada nova entra com o padrão. `loadSettings()` mescla o salvo com os padrões (campo novo não
quebra preferência velha); `saveSettings(s)` com debounce de 300 ms.
Posição por URL num objeto só, `positions` = `{ [urlSemHash]: { i, t } }`, com no máximo 200 entradas
(sai a de `t` mais antigo); URL com mais de 2048 caracteres não grava nem lê; posição 0 sem entrada
não grava (`loadPosition(url)`, `savePosition(url, i)`, janela de 1 s que não reinicia). Ao abrir de
novo o mesmo artigo, começa parado na palavra salva.

## A tela (`core/app.ts`, `core/styles.ts`, `core/themes.ts`, `core/icons.ts`, `core/dom.ts`)

Referência visual: artboard B (texto) do canvas; controlador e gaveta nas pranchas "C · Ilha partida" e
"Gaveta centralizada" (F5). Fonte da interface: `Inter,
system-ui, 'Segoe UI', sans-serif` (sem baixar Inter). Ícones: SVG de traço, iguais aos do canvas.

**Cabeçalho (56 px):** logo (barras) + "Undertone"; título do artigo em cinza, cortado com reticências;
botões "Aparência" e "Som" (abrem a gaveta na aba; clicar na aba aberta fecha); no overlay, também
"Abrir no Undertone" (ícone de abrir fora) e fechar (×, `Esc`). Abaixo de 700 px os rótulos somem e
ficam os ícones com `aria-label`.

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
  (com a gaveta encostada, acima de 900 px, as ilhas centralizam no espaço que sobra à esquerda dela).
  Abaixo de 540 px o conjunto todo centraliza e os textos das ilhas laterais somem (ficam o anel e o
  ícone, com `aria-label`); abaixo de 420 px os botões encolhem para caber em 360 px. O texto ganha folga
  embaixo (`scroll-padding-bottom` e respiro ≥ 120 px), e a rolagem automática desconta a altura das
  ilhas no limite de baixo da faixa visível.
- **Sempre pretas, em qualquer tema**, com tokens próprios (`ISLAND_VARS` em `styles.ts`, variáveis
  `--isl-*` na `.ut-dock`): fundo #0A0A0C, texto #E4E4E7, secundário #A0A0A8, linha #2A2B30, botão de
  dentro #1E1F24, acento #8FA8E0 com texto #14181F sobre ele, som ligado #2E3B5E com texto #FFFFFF;
  sombra `0 10px 30px rgba(0,0,0,.55)` + anel 1 px #2A2B30. Todos os pares de texto ≥ 4,5:1 (testado).
- **Esquerda** (56 px, raio 28): anel de progresso (SVG 36 px, traço 3) + "¶ X de N" (12 px, 600) e
  "Y min" (11 px, secundário); no título, "Título"; no fim, "Fim". É um **botão** ("Progresso: …") que
  abre, para cima, o painel com o status completo ("Parágrafo X de N · Y min restantes") e a **barra de
  progresso clicável** (6 px, marcas no início de cada parágrafo, `role="slider"` com `aria-valuenow`,
  Home/End/PageUp/PageDown; mesma escala `wordFraction`/`fractionToWord`).
- **Centro** (64 px, raio 32): voltar frase, voltar palavra, play/pausa (46 px, acento), avançar
  palavra, próxima frase (38 px cada), com `aria-label` e `title` com o atalho.
- **Direita** (56 px, raio 28): botão da velocidade com o valor ("0,9×"), que abre um painel com as 5
  velocidades `0,7× 0,8× 0,9× 1× 1,2×` (`aria-pressed`; escolher fecha o painel); e o botão do som
  ("Chuva", "Chuva + 1" ou "Sem som", com o ícone do primeiro som que toca; `aria-label` com o resumo
  inteiro), que abre um painel com os 6 sons em grade de 3 colunas (`aria-pressed`; ligado = fundo
  #2E3B5E com anel #8FA8E0) e o controle "Fundo" (volume geral, o mesmo da gaveta). Tocar num som chama
  `ambience.start()` síncrono no clique. O botão conta só os sons que tocam ou carregam: ligado que não
  carregou fica de fora ("Vento indisponível" se é o único; "Sons indisponíveis" se são vários; no
  `aria-label`, "Chuva; Vento indisponível").
- **Painéis das ilhas**: só um aberto por vez, para cima, ancorado na sua ilha; `aria-expanded` e
  `aria-controls` nos botões. Fecham com `Esc`, com clique fora, ao abrir outro, ao abrir a gaveta e
  quando o foco sai do painel e do botão dele. Ao abrir, o foco vai para o painel (velocidade: a
  escolhida; som: o primeiro; progresso: pelo teclado a barra, pelo mouse o próprio painel); ao fechar,
  volta ao botão se estava dentro do painel. O valor do slider (`aria-valuenow`/`aria-valuetext`) só
  anda com o painel do progresso aberto (e é posto uma vez ao abrir), para o leitor de tela não o
  repetir a cada palavra. O nome do botão do progresso começa pelo texto visível ("¶ 2 de 38, 11 min — …").
- **Compacto**: tocando, sem o ponteiro a menos de 160 px da borda de baixo, sem foco de teclado nas
  ilhas, sem painel aberto e sem a confirmação do salto por **2,5 s**, as ilhas laterais somem (opacidade
  + escala 0,92, 200 ms) e a do centro encolhe para só o play com o anel de progresso em volta (64 px).
  Volta na hora ao chegar o ponteiro perto, ao focar pelo teclado ou ao pausar; pausado nunca compacta.
  Nada sai da ordem do Tab (os botões só encolhem; focar um deles desfaz o compacto). Se o foco deixado
  pelo mouse estiver num botão que some, ao compactar ele vai para a raiz (o Espaço continua pausando). Foco deixado pelo
  clique do mouse não segura as ilhas (vale o `:focus-visible`). `prefers-reduced-motion`: troca sem animação.
- **Duplo clique numa palavra**: a ilha da esquerda mostra por 2 s "Voltou para “palavra”" (ou "Pulou
  para “palavra”" se o salto foi para frente), com ícone, em `aria-live="polite"`; depois volta ao progresso.
- O aviso (L10) fica logo acima das ilhas.

**Gaveta (opção A, conteúdo centralizado), 340 px à direita, `--surface`:** abas **Aparência** e **Som**.
- Títulos e rótulos de seção centralizados (rótulo em caixa alta por CSS, 11 px, `--muted`).
- Aparência: TEMA em grade de 4 colunas (amostra "Aa" de 36 px em cima do nome, botão de 72 px,
  `aria-pressed`, escolhido com anel `--accent`), FONTE em grade de 3 (Literata, Atkinson, Georgia, texto
  centralizado), os ranges com o rótulo centralizado em cima no formato "Tamanho do texto · 22 px"
  (16–34), "Entrelinha · 1,7" (1,4–2,1) e "Largura da coluna · 720 px" (520–960) — o valor muda ao mexer e
  é `aria-hidden` (vai no `aria-valuetext`) —, e o cartão **Modo foco** (texto à esquerda, switch à
  direita; "Apaga os parágrafos fora da leitura", `role="switch"`).
- Som: VOZ (select centralizado com as vozes do idioma; as online marcadas "(online)"); SOM DE FUNDO em
  blocos 3×2 com o ícone de traço em cima do nome (`aria-pressed`); embaixo, o volume de cada camada
  ligada ("Chuva · 55%", só aparece ligada) e "Volume do fundo · 60%"; no fim, a nota "Enquanto a voz
  fala, o fundo abaixa um pouco. No padrão ele fica bem abaixo da voz; no máximo, chega perto dela."
- Som que não carregou: "indisponível" (11 px, `--muted`) embaixo do nome no bloco da gaveta; no painel da
  ilha o botão fica riscado (a cor continua a do estado, ligado ou não, pelo contraste), com "Riacho:
  indisponível" no `title` e ", indisponível" no nome acessível, e uma linha sob a grade do painel
  ("Riacho não carregou.", "Vento e Riacho não carregaram.", `role="status"`), porque o aviso (L10) "Não
  consegui carregar o som Riacho." fica atrás do painel aberto. O botão mantém o `aria-pressed` (é a
  intenção da pessoa) e ligar de novo tenta carregar outra vez.
- Som carregando (a primeira vez leva 0,2–0,7 s): `aria-busy="true"` nos dois botões dele (gaveta e ilha)
  e um ponto pequeno que pulsa; com `prefers-reduced-motion`, o ponto fica parado.
- Abaixo de 900 px a gaveta flutua sobre o texto (e sobre as ilhas), com sombra.

**Teclado** (ignora quando o foco está em input/select/textarea; setas não são capturadas num range):
`Espaço` play/pausa · `←`/`→` palavra · `Shift+←`/`Shift+→` frase · `Esc` fecha o painel da ilha, depois a
gaveta, depois o overlay.
No overlay, o listener é de captura na `window` e para a propagação das teclas tratadas. Além disso,
**nenhuma tecla nascida dentro do leitor sai para o site** (keydown, keyup e keypress param no host, desde a
F3), e isso é intencional: atalhos do site (o `k` do YouTube, o `s` do GitHub) não podem disparar por baixo
do leitor. Sem `preventDefault` nesse ponto: o comportamento nativo dos nossos campos continua. Para pegar o
alvo real dentro do shadow root, usar `composedPath()[0]`.

**Ambiente e gestos:** o primeiro play, duplo clique ou toque num som chama `ambience.start()`. Ducking
liga quando a voz toca e desliga ao pausar. Pausar a voz **não** para o ambiente. Fechar o leitor para tudo.

### Temas (variáveis CSS na raiz `.ut-root`)

| var | papel | sepia | cinza | noite |
|---|---|---|---|---|
| --bg | #FAF8F3 | #F4ECD8 | #E8E8E6 | #16171A |
| --surface | #FFFFFF | #FBF6EA | #F4F4F2 | #222327 |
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
| --on-accent | #FFFFFF | #FFFFFF | #FFFFFF | #14181F |

Fontes de leitura: `'Undertone Literata', Georgia, serif` · `'Undertone Atkinson', system-ui, sans-serif` ·
`Georgia, 'Times New Roman', serif` (ver `core/fonts.ts`).

## Segurança

- O conteúdo do artigo é **não confiável**: só texto (`textContent`) e `src` de imagem http(s). Nada de
  `innerHTML` com dado do artigo. Os SVG de ícone são constantes do código e podem usar `innerHTML`.
- Permissões mínimas: `activeTab`, `scripting`, `storage`. **Sem host permissions.** Fontes e sons
  (`fonts/*`, `sounds/*`) como `web_accessible_resources` (necessário no overlay: o content script busca
  os `.opus` por `chrome.runtime.getURL`; a CSP do site não se aplica a ele — conferido no Chromium com um
  site de `default-src 'none'`).
- CSP das páginas da extensão com `connect-src 'self'` (desde a F6, era `'none'`): `'self'` ali é só o
  próprio pacote, `chrome-extension://<id>/`, para a `reader.html` buscar os sons. Continua sem rede:
  `fetch` para qualquer outro endereço é recusado.
- Mensagens no background: aceitar só de `sender.id === chrome.runtime.id`; validar o formato.
- Nada sai da máquina: sem rede própria, sem telemetria. A voz é a do sistema/navegador.

## Fora do MVP

Spotify Web (v0.2), voz paga com ducking pelo volume real (v0.2), biblioteca de artigos (v0.3),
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
| L10 | onde aparece o aviso (`onNotice`, erro do "Abrir no Undertone") | linha acima do rodapé (desde a F5, logo acima das ilhas), `role="status"`, some em 4 s |
| L11 | nenhuma voz no idioma | aviso "Não encontrei voz em inglês neste navegador." e o play segue com a voz padrão do `lang` |
| L12 | `play()` depois do fim | recomeça da palavra 0 |
| L13 | `reader.html` com id inexistente/podado | tela "Este artigo não está mais guardado. Abra de novo a partir da página." |
| L14 | erro vindo de atalho (sem popup) | `chrome.action.setBadgeText({tabId, text:'!'})` + `setTitle` com a mensagem, por 4 s |
| L15 | popup/atalho na própria `reader.html` | "Este artigo já está aberto no Undertone." |
| L16 | chave da posição | URL sem `#hash`; índice fora do intervalo é ignorado |
| L17 | `table` como code | linhas separadas por `\n`, células por ` · `; não falado |
| L18 | nomes dos temas | Papel, Sépia, Cinza, Noite |
| L19 | quota do `storage.local` | no erro de quota, despejar o mais antigo e tentar de novo; sem permissão nova |
| L20 | contraste de `--upcoming` (~3,4:1) | **exceção registrada**: só aparece no bloco atual do modo foco, a ×1,18 do tamanho (26 px no padrão), que é texto grande (3:1). Não entra no teste de 4,5:1; `--muted` e `--on-accent` entram |
| L21 | chave de "voz confiável" com voz nula | `'default:' + lang` |
| — | gravar a posição antes de "Abrir no Undertone" | **o app** (P4a) chama o flush da posição antes de `onOpenExternal`; a casca não importa `settings.ts` |

### Pacotes e donos de arquivo

Ninguém edita `types.ts`, `fonts.ts`, `package.json`, `build.mjs`, `static/*` nem arquivo de outro pacote;
necessidade vai no relatório. Assinaturas exportadas: as dos stubs do P0 (finais) e as do plano.

| pacote | arquivos |
|---|---|
| P1 texto | `core/extract.ts`, `core/model.ts`, `core/render.ts` (+ testes) |
| P2 voz | `core/narrator.ts` (+ testes) |
| P3 som | `core/sounds.ts` (menos `SOUNDS`, que é final), `core/ambience.ts` (+ testes) |
| P4a tela | `core/settings.ts`, `core/themes.ts`, `core/icons.ts`, `core/dom.ts`, `core/styles.ts`, `core/app.ts` (+ testes) |
| P4b casca | `background.ts`, `content.ts`, `extract-entry.ts`, `reader-page.ts`, `popup.ts`, `core/library.ts` (+ testes) |
| F6 sons reais | `core/sounds.ts` (lista nova e carregador), `core/ambience.ts` (carga, níveis, limitador e teto), `SoundId` em `types.ts`, `build.mjs` (copia `assets/sounds/*.opus` e `SOUNDS.md` para `dist/sounds/`), `static/manifest.json` (`sounds/*` acessível e `connect-src 'self'`), ícones de riacho e floresta, nota e estado "indisponível" na tela, migração das preferências (+ testes) |
