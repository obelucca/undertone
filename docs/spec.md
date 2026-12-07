# Undertone — especificação do MVP (v0.1)

Extensão do Chrome (Manifest V3) para quem lê artigos em inglês e perde a atenção quando o texto
fica difícil: o artigo vira áudio, a palavra falada é marcada na tela e um som ambiente toca por
baixo da voz, sempre mais baixo que ela.

Design aprovado: canvas https://claude.ai/artifact/D7xnRS22pq9M97fa8usL3q — **o texto da opção B
("Foco total") com a gaveta da opção A ("Coluna e gaveta")**. O controlador é o rodapé da B.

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
  se a voz ainda não provou que manda boundary, um timer de 60 ms estima a posição por
  `14,5 caracteres/s × rate`. O primeiro boundary real desliga a estimativa e marca a voz como
  confiável (mapa por `voiceURI`).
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

**`sounds.ts`: geradores puros**, testáveis no Node, sem Web Audio:
`generateSound(id: SoundId, sampleRate: number, seconds = 12): [Float32Array, Float32Array]` (estéreo,
canais descorrelacionados).

| id | nome na tela | como |
|---|---|---|
| chuva | Chuva | cama de ruído rosa filtrada (passa-alta ~500 Hz, passa-baixa ~7 kHz) + gotas: rajadas curtas de ruído (2–8 ms, decaimento exponencial, amplitude aleatória com cauda longa), ~260/s, passa-alta ~1,5 kHz |
| lareira | Lareira | ronco de ruído marrom (passa-baixa ~300 Hz) + estalos em rajadas (1–5 cliques de 0,5–3 ms, ~12 eventos/s, passa-alta ~800 Hz) + chiado baixo |
| marrom | Ruído marrom | ruído marrom com passa-alta de 20 Hz (tira a deriva DC) |
| ondas | Ondas | ruído marrom + um pouco de rosa, passa-baixa variável (200→2000 Hz) e envelope periódico de 6 s |
| vento | Vento | ruído branco por passa-banda (SVF, Q≈2) com centro variando devagar (350–800 Hz) e amplitude lenta |
| rosa | Ruído rosa | filtro de Paul Kellet |

- **Loop sem emenda**: gerar `n + f` amostras (f = 1 s) e cruzar as `f` do fim sobre as `f` do começo
  (equal power). Envelopes e LFOs com período que divide `seconds`.
- **Volume agradável**: cada som sai normalizado para o mesmo RMS (0,2) com um ajuste perceptivo por som
  (graves soam mais baixos: marrom e ondas um pouco acima) e soft clip acima de 0,99.

**`ambience.ts`: `class Ambience implements AmbienceApi`.**

- Cadeia: camada (BufferSource em loop, começa num ponto aleatório) → Gain da camada (volume/100) →
  bus → DynamicsCompressor como limitador (threshold −18 dB, ratio 20, attack 3 ms, release 250 ms) → saída.
- **Regra de volume (a voz sempre por cima):** ganho do bus =
  `TETO_AMBIENTE (0,3) × master/100 × 1/√(camadas ligadas) × (ducking ? 0,7 : 1)`.
  O teto garante por construção que o fundo nunca chega ao volume da voz, qualquer que seja o controle.
- Mudanças de ganho com `setTargetAtTime` (fade ~0,3 s; ligar/desligar camada ~0,8 s, e a fonte para
  depois do fade). Buffers gerados sob demanda e guardados em cache.
- Configurar antes do `start()` só guarda o estado; o `start()` (gesto da pessoa) aplica.

## Preferências (`core/settings.ts`)

`chrome.storage.local`, chave `settings`. Padrões: tema `sepia`, fonte `literata`, tamanho 22 px,
entrelinha 1,7, largura 720 px, foco ligado, velocidade 0,9, voz nula, ambiente 60, camadas todas
desligadas com volume 50 (chuva 55). `loadSettings()` mescla o salvo com os padrões (campo novo não
quebra preferência velha); `saveSettings(s)` com debounce de 300 ms.
Posição por URL num objeto só, `positions` = `{ [urlSemHash]: { i, t } }`, com no máximo 200 entradas
(sai a de `t` mais antigo); URL com mais de 2048 caracteres não grava nem lê; posição 0 sem entrada
não grava (`loadPosition(url)`, `savePosition(url, i)`, janela de 1 s que não reinicia). Ao abrir de
novo o mesmo artigo, começa parado na palavra salva.

## A tela (`core/app.ts`, `core/styles.ts`, `core/themes.ts`, `core/icons.ts`, `core/dom.ts`)

Referência visual: artboards B (texto e rodapé) e A (gaveta) do canvas. Fonte da interface: `Inter,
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
  senão, a palavra). A cada palavra, se ela sair da faixa 15–85% da altura, centraliza a palavra.
  Rolagem da pessoa (wheel/touch) suspende a automática por 4 s. Salto explícito sempre rola.
- **Duplo clique numa palavra** vai para ela e começa a tocar; o duplo clique não pode selecionar o texto
  (mousedown com `detail > 1` → preventDefault). Clique simples não faz nada (reservado para tradução na v0.3).

**Rodapé / controlador (opção B):**
- Barra de progresso (6 px, clicável → salto para a palavra proporcional) com marcas no início de cada
  parágrafo; `role="slider"` com `aria-valuenow`.
- Esquerda: "Parágrafo X de N · Y min restantes" (título conta como "Título"; Y = palavras restantes /
  (150 × velocidade), arredondado para cima; no fim, "Fim do artigo").
- Centro: voltar frase, voltar palavra (fundo suave), play/pausa (60 px, `--accent`), avançar palavra
  (fundo suave), próxima frase. Botões de 46 px, `aria-label` e `title` com o atalho.
- Direita: velocidade em botões segmentados `0,7× 0,8× 0,9× 1× 1,2×` (`aria-pressed`) e o botão de som com
  o resumo ("Chuva + Ruído marrom" ou "Sem som de fundo"), que abre a gaveta na aba Som.

**Gaveta (opção A), 340 px à direita, `--surface`:** abas **Aparência** e **Som**.
- Aparência: TEMA (4 amostras "Aa" com nome, `aria-pressed`), FONTE (Literata, Atkinson, Georgia),
  Tamanho do texto (16–34), Entrelinha (1,4–2,1), Largura da coluna (520–960), e o interruptor
  **Modo foco** ("Apaga os parágrafos fora da leitura", `role="switch"`).
- Som: nota "A voz fica sempre por cima: o ambiente vai no máximo a 30% do volume dela."; VOZ (select
  com as vozes do idioma; as online marcadas "(online)"); AMBIENTE: volume geral e a lista dos 6 sons,
  cada um com botão liga/desliga (`aria-pressed`) e controle de volume (apagado quando desligado).
- Abaixo de 900 px a gaveta flutua sobre o texto, com sombra.

**Teclado** (ignora quando o foco está em input/select/textarea; setas não são capturadas num range):
`Espaço` play/pausa · `←`/`→` palavra · `Shift+←`/`Shift+→` frase · `Esc` fecha a gaveta, depois o overlay.
No overlay, o listener é de captura na `window` e para a propagação das teclas tratadas (o site não
recebe). Para pegar o alvo real dentro do shadow root, usar `composedPath()[0]`.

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
- Permissões mínimas: `activeTab`, `scripting`, `storage`. **Sem host permissions.** Fontes como
  `web_accessible_resources` (necessário no overlay).
- Mensagens no background: aceitar só de `sender.id === chrome.runtime.id`; validar o formato.
- Nada sai da máquina: sem rede própria, sem telemetria. A voz é a do sistema/navegador.

## Fora do MVP

Spotify Web (v0.2), voz paga com ducking pelo volume real (v0.2), biblioteca de artigos (v0.3),
tradução por clique e vocabulário (v0.3), sons em arquivo como café e lo-fi.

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
| L10 | onde aparece o aviso (`onNotice`, erro do "Abrir no Undertone") | linha acima do rodapé, `role="status"`, some em 4 s |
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
