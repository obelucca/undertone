# Checklist da publicação na Chrome Web Store

Painel: https://chrome.google.com/webstore/devconsole (a conta de desenvolvedor já está paga).
Requisitos conferidos em 09/12/2026 nas páginas listadas em "Fontes", no fim.

## Antes de abrir o painel

- [ ] **Repositório público** `obelucca/undertone` criado, com a `main` no ar. A política de privacidade aponta
      para `https://github.com/obelucca/undertone/blob/main/PRIVACY.md`, e a GPL pede o código-fonte acessível.
- [ ] **Link de apoio**: trocar o marcador `UNDERTONE_BMC_USER` pelo usuário do Buy Me a Coffee no `SUPPORT_URL`
      de `src/core/links.ts` e no `.github/FUNDING.yml`. Enquanto o marcador estiver lá, o `npm run package` recusa.
- [ ] **Idioma e descrição curta** (decisão pendente, ver abaixo).
- [ ] `npm run package` → `release/undertone-<versão>.zip` (0.2.0: ~115 MB). Ele confere que a versão do
      `manifest.json` é a do `package.json` e põe o `manifest.json` na raiz do ZIP. Limite da loja: 2 GB.
- [ ] Carregar o `dist/` sem compactação num perfil limpo e passar o caminho feliz: abrir um artigo, tocar com a
      Bella, trocar tema, ligar um som, conectar uma aba de música, pausar.
- [ ] **Capturas de tela** 1280×800 (ou 640×400), cantos retos, sem margem: no mínimo 1, até 5. Sugestão: a leitura
      com a palavra marcada (tema Papel), o modo foco no tema Noite, o cartão de ajustes na aba Som, o popup com a
      música conectada. Depois que os controles de música entrarem.
- [ ] **Bloco promocional pequeno** 440×280 (opcional, mas a loja mostra primeiro os itens que têm). O grande,
      1400×560, só serve para destaque na vitrine; dá para deixar sem.

### Idioma e descrição curta

O nome e a descrição curta da ficha vêm do `manifest.json` (`name` e `description`, este com no máximo 132
caracteres). Hoje o manifesto não tem `_locales` e a descrição é em português ("Ouça artigos com a palavra marcada
na tela e um som ambiente por baixo."). Duas saídas:

1. **Publicar em português (Brasil)** como está: a interface é em português, e a ficha fica coerente. A descrição
   detalhada vai a de `listing-pt-BR.md`. Nada muda no código.
2. **Ficha em inglês e português**: acrescentar `_locales/en/messages.json` e `_locales/pt_BR/messages.json`,
   `default_locale` e `__MSG_...__` no `name`/`description` do manifesto (com o teste do manifesto). Aí a loja
   aceita uma descrição detalhada por idioma (`listing-en.md` e `listing-pt-BR.md`). A interface continua em
   português; a ficha em inglês já avisa isso.

## No painel

1. **Add new item** → escolher `release/undertone-0.2.0.zip` → **Upload**. Se o manifesto e o ZIP forem válidos,
   abre a edição do item. (Conta nova publica no máximo dois itens.)
2. **Store listing**
   - Descrição detalhada: `listing-pt-BR.md` (e `listing-en.md`, se a opção 2 acima).
   - **Categoria sugerida: Accessibility** ("Extensions designed to enhance the browsing experience for
     individuals with visual impairments, hearing loss…"; leitura em voz alta, palavra marcada, fonte Atkinson
     Hyperlegible). Alternativa: **Education** (aprender inglês lendo e ouvindo).
   - **Idioma**: Português (Brasil) na opção 1; English e Português (Brasil) na opção 2.
   - Ícone da loja 128×128: `dist/icons/icon-128.png` (arte de 96×96 com 16 px de margem transparente, como a loja
     pede; gerado pelo `build.mjs`, ver `src/build/icon.ts`).
   - Capturas e bloco promocional (acima).
   - Homepage URL: `https://github.com/obelucca/undertone`. Support URL: `https://github.com/obelucca/undertone/issues`.
   - Mature content: não.
3. **Privacy practices**: tudo em `privacy-tab.md` (propósito único, justificativa de cada permissão, código remoto
   "No", categorias de dados, as três certificações e a URL da política).
4. **Distribution**
   - Pagamento: **gratuito**.
   - Países: todos.
   - Visibilidade: **Public**. Se quiser testar a instalação pela loja antes, **Unlisted** (só quem tem o link
     acha) e depois trocar para Public; **Private** é só para testadores escolhidos.
5. **Test instructions**: sem login nem credencial. Texto sugerido:
   > No account needed. Open any long English article (e.g., a Wikipedia page), click the Undertone icon and
   > "Abrir no Undertone". Press Space to play. For the music feature, play audio in another tab, click the
   > Undertone icon there and choose "Usar esta aba como música". The interface is in Portuguese.
6. **Submit for review**. Dá para desmarcar a publicação automática e publicar à mão depois. Aprovado, há **30
   dias** para publicar; depois disso volta a rascunho. Ligar as notificações por e-mail na página da conta.

## Link de doação (Buy Me a Coffee)

As políticas do programa **não proíbem** link de doação, e não há regra específica sobre ele. O que vale:

- "Accepting Payment From Users" trata de quem **coleta** dados de pagamento; aqui o pagamento acontece todo no
  Buy Me a Coffee, numa aba dele, e a extensão não vê nada.
- "Misleading or Unexpected Behavior": nada de enganar. O link é opcional, discreto, diz o que é e não libera
  recurso nenhum; a ficha e a `PRIVACY.md` dizem isso.
- "Affiliate Ads" não se aplica (não há link de afiliado nem cupom).

## O que falta

- [ ] Repositório público e `main` no ar (o link da política depende disso).
- [ ] Usuário do Buy Me a Coffee no lugar do marcador.
- [ ] Decidir o idioma da ficha (opção 1 ou 2).
- [ ] Capturas de tela 1280×800 e o bloco promocional 440×280, depois dos controles de música.
- [ ] Link da loja no `README.md` (está `TODO`) depois de publicado.

## Fontes

- Publicar: https://developer.chrome.com/docs/webstore/publish
- Ficha da loja (campos, imagens exigidas): https://developer.chrome.com/docs/webstore/cws-dashboard-listing
- Imagens (ícone 128 com arte 96×96, capturas, blocos): https://developer.chrome.com/docs/webstore/images
- Aba de privacidade: https://developer.chrome.com/docs/webstore/cws-dashboard-privacy
- Políticas do programa (código remoto, minificação permitida, pagamento, comportamento enganoso, afiliados):
  https://developer.chrome.com/docs/webstore/program-policies/policies
- Dados do usuário (FAQ; declarar mesmo o que só fica no computador):
  https://developer.chrome.com/docs/webstore/program-policies/user-data-faq
- Uso limitado (as certificações): https://developer.chrome.com/docs/webstore/program-policies/limited-use
- Propósito único: https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines-faq
- Categorias: https://developer.chrome.com/docs/webstore/best-practices
- Descrição do manifesto (132 caracteres): https://developer.chrome.com/docs/extensions/reference/manifest/description
