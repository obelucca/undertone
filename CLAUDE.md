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
- Permissões do manifesto não crescem sem decisão: `activeTab`, `scripting`, `storage`.
- Sem rede própria e sem telemetria.
- Contrato em `src/core/types.ts` não muda sem combinar com o coordenador; se precisar, diga no relatório.
- Teste novo acompanha comportamento novo: `src/**/*.test.ts` com `node:test` e `node:assert/strict`.
  DOM nos testes vem do `linkedom` (`parseHTML`), não de jsdom.
- Interface: o texto segue a opção B ("Foco total") do canvas
  (https://claude.ai/artifact/D7xnRS22pq9M97fa8usL3q); o controlador é a **ilha partida (opção C)**; os
  ajustes são o **painel P2, que sobe das ilhas** (decisão do dono na F7); o popup segue as ilhas pretas.
  Medidas, cores e textos da spec.
- Acessível: `<button>` de verdade, `aria-label` em botão só com ícone, `aria-pressed`/`role="switch"`
  nos alternadores, contraste 4,5:1 no texto pequeno.

## Comandos

```bash
npm run build       # dist/ pronto para "Carregar sem compactação" em chrome://extensions
npm run dev         # build em modo watch
npm run typecheck   # tsc --noEmit
npm test            # node --test "src/**/*.test.ts"
```
