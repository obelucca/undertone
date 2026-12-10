# Undertone

Extensão do Chrome (MV3) que lê artigos em voz alta marcando a palavra na tela, com som ambiente por
baixo. Projeto pessoal. A especificação é [docs/spec.md](docs/spec.md); os contratos entre módulos são
[src/core/types.ts](src/core/types.ts).

## Regras do projeto (valem para todo agente)

**Regras de outros projetos não valem aqui.** Se uma skill de regras de outro repositório vier
carregada, ignore-a neste repositório e siga estas.

- Tudo em português: comentários, mensagens de commit, textos da interface. O texto lido (artigo) é em inglês.
- TypeScript estrito, sem framework de UI. **Só sintaxe apagável** (`erasableSyntaxOnly`): sem `enum`,
  sem `namespace`, sem parameter properties (`constructor(private x)`). Imports relativos **com `.ts`**.
- Cada entrada vira um IIFE pelo esbuild: script injetado não pode depender de import em tempo de execução.
- **Conteúdo do artigo é não confiável**: nunca vai para `innerHTML`. Só `textContent`/`createTextNode`
  e `src` http(s) em `<img>`. SVG de ícone constante pode usar `innerHTML`.
- Permissões do manifesto não crescem sem decisão: `activeTab`, `scripting`, `storage` e `tabCapture` (música, M1);
  host só opcional (`optional_host_permissions` http/https), pedido site a site no clique de conectar a música;
  PDF do computador não usa permissão: depende só do "Permitir acesso a URLs de arquivo" do Chrome e do
  `connect-src file:` (v1.1; `file:///*` em optional_host_permissions foi medido e não mudava nada).
- Sem rede própria e sem telemetria. Rede só no **build**, para baixar os modelos da voz neural
  (`npm run models`); em tempo de execução tudo vem do próprio pacote. A única exceção é o PDF da web: o script
  posto na aba do PDF busca de novo o mesmo arquivo no mesmo site (com os cookies da aba); as páginas da
  extensão seguem com `connect-src 'self' file:` (sem rede). Mudou isso? Atualize `PRIVACY.md` e
  `store/privacy-tab.md` no mesmo commit.
- Contrato em `src/core/types.ts` não muda sem combinar com o coordenador; se precisar, diga no relatório.
- Teste novo acompanha comportamento novo: `src/**/*.test.ts` com `node:test` e `node:assert/strict`.
  DOM nos testes vem do `linkedom` (`parseHTML`), não de jsdom.
- Interface: o texto segue a opção B ("Foco total") do canvas
  (https://claude.ai/artifact/D7xnRS22pq9M97fa8usL3q); o controlador é a **ilha partida (opção C)**; os
  ajustes são o **cartão preto flutuante da prancha "P1 · Cartão flutuante à direita"** (09/12/2026; antes, a
  gaveta "Coluna e gaveta" da M2 e, da F7 até ela, o painel P2 que subia das ilhas), sempre por cima da
  página (não empurra o texto nem as ilhas), sem pílulas no cabeçalho, com o × dentro do cartão e os temas em
  tile quadrado sem círculo; o popup segue as ilhas pretas.
  Medidas, cores e textos da spec.
- Acessível: `<button>` de verdade, `aria-label` em botão só com ícone, `aria-pressed`/`role="switch"`
  nos alternadores, contraste 4,5:1 no texto pequeno.

## Comandos

```bash
npm run models      # baixa os modelos da voz neural para vendor/models (uma vez; ~120 MB)
npm run build       # dist/ pronto para "Carregar sem compactação" em chrome://extensions
npm run dev         # build em modo watch
npm run package     # build + release/undertone-<versão>.zip para a Chrome Web Store (ver store/checklist.md)
npm run typecheck   # tsc --noEmit
npm test            # node --test "src/**/*.test.ts"
```

### Modelos da voz neural

- `npm run models` baixa do Hugging Face, de **commits fixos**, o Kitten nano 0.8 e o Piper kristin para
  `vendor/models/` (fora do git), conferindo o **SHA-256** de cada arquivo (lista em `src/build/models.ts`).
  O download vai para `<arquivo>.part` e só é renomeado depois de conferido. Só baixa o que falta ou não bate.
- Ele também grava os derivados, sem rede: `en_US-kristin-medium.aligned.onnx` (o Piper com a saída de
  alinhamento `/Ceil_output_0`) e `bella.f32` (os estilos da Bella, 400×256 float32). Os SHA-256 deles também
  são fixados.
- `npm run build` **não baixa nada**: confere os modelos e, se faltar algum, falha com "rode npm run models".
  Não há build sem voz: o pacote sempre leva os modelos (`dist` com ~135 MB).
- Num worktree, `UNDERTONE_MODELS_DIR=<repo>/vendor/models npm run build` usa os modelos já baixados.
- Licenças e o aviso da GPL do espeak-ng: [THIRD_PARTY.md](THIRD_PARTY.md), copiado para o `dist/` junto com o
  `LICENSE` (GPL-3.0-or-later), `licenses/Apache-2.0.txt` e a OFL de cada fonte em `fonts/`.

### Publicação

- Código aberto em `https://github.com/obelucca/undertone`, GPL-3.0-or-later. Política: [PRIVACY.md](PRIVACY.md);
  material da ficha e passo a passo em `store/`.
- `npm run package` falha se a versão do `manifest.json` não for a do `package.json`, ou se o `SUPPORT_URL` de
  `src/core/links.ts` ainda tiver o marcador do Buy Me a Coffee. O build normal não confere nenhum dos dois.
