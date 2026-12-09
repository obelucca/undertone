// Endereços externos do Undertone, num lugar só. A extensão não busca nada neles: são links que a pessoa
// abre com um clique (o de apoio, no rodapé do popup) ou que vão nos textos (README, ficha da loja).

/** Código-fonte (GPL-3.0-or-later), issues e contato. */
export const REPO_URL = 'https://github.com/obelucca/undertone';

/**
 * Apoio pelo Buy Me a Coffee, no rodapé do popup. ENQUANTO a conta não existe, o usuário é o marcador
 * UNDERTONE_BMC_USER: troque só aqui (e no .github/FUNDING.yml). O `npm run package` recusa o marcador.
 */
export const SUPPORT_URL = 'https://www.buymeacoffee.com/UNDERTONE_BMC_USER';

/** Marcador ainda não trocado (`UNDERTONE_<ALGO>` em caixa alta), para o pacote não sair com link quebrado. */
export function hasPlaceholder(url: string): boolean {
  return /UNDERTONE_[A-Z_]+/.test(url);
}

/** URL https absoluta, sem usuário e senha: a única que o popup aceita abrir. */
export function isHttpsUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.username === '' && u.password === '' && u.hostname !== '';
  } catch {
    return false;
  }
}
