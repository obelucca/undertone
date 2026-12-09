// O controle do player na aba da música (M3): ⏯, ⏮ e ⏭, e o que toca agora. O background injeta duas funções,
// uma depois da outra, só na aba conectada, só com a permissão do site concedida e conferindo a origem DENTRO da
// aba (como tab-media.ts):
//
//   1. `sessionInPage`, no mundo MAIN (o da página): embrulha o `navigator.mediaSession.setActionHandler` para
//      guardar os handlers que o site registrar DAÍ EM DIANTE (muitos players registram de novo a cada faixa ou
//      play), e dispara o handler guardado da ação pedida. É o caminho principal: o que o próprio site faz com as
//      teclas de mídia do teclado.
//   2. `controlInTab`, no mundo isolado da extensão: esquece a pausa da leitura (o ⏯ da pessoa manda mais que
//      ela), cai no plano B quando o handler não foi capturado (o botão do player, por site, e por fim o
//      elemento de mídia) e lê o que toca agora (`mediaSession.metadata`, que o mundo isolado enxerga, e o
//      `playbackState`; sem eles, o título da aba e o estado dos `<audio>`/`<video>`).
//
// MUNDO MAIN NÃO É NOSSO: a página pode ter trocado qualquer global (Map, Object, Symbol, o próprio
// mediaSession) e pode ler o que deixarmos nela. Por isso: lá só vai a `sessionInPage`, sem nada da extensão
// (nem id, nem URL, nem mensagem); o que ela devolve é tratado como lixo possível (`parseSessionResult`), e
// nenhuma decisão de segurança depende dela. A leitura do que toca é feita no mundo isolado, onde a página não
// troca as nossas globais; o texto continua sendo do site e é limpo e cortado aqui e de novo no leitor. Capa
// (artwork) não é lida: a tela não a mostra.
//
// As `func` são SERIALIZADAS: não usam nada de fora delas (nem import, nem constante do módulo).
import { cleanNowText } from './music-protocol.ts';
import type { MusicCan, MusicTabNow } from './types.ts';

/** A ação que o background pede às injeções: as do controle e 'probe' (só instalar o gancho e ler). */
export type TabControlAction = 'play' | 'pause' | 'previous' | 'next' | 'probe';

/** O que a `sessionInPage` devolve, validado: o handler da ação foi chamado, e as ações que o site registrou. */
export interface SessionResult {
  handled: boolean;
  actions: string[];
}

/** O que a `controlInTab` devolve, validado. `how`: por onde a ação foi (ou 'none'). */
export interface ControlResult {
  result: 'ok' | 'unsupported';
  how: 'session' | 'site' | 'media' | 'none';
  now: MusicTabNow;
}

/** As ações do mediaSession que o leitor conhece (a ordem não importa). */
export const SESSION_ACTIONS = ['play', 'pause', 'previoustrack', 'nexttrack'] as const;

/**
 * MUNDO MAIN. Instala (uma vez por documento) o gancho no `setActionHandler` e, para uma ação de controle,
 * chama o handler que o site registrou depois do gancho. A origem é conferida aqui dentro: a aba pode ter
 * navegado entre a checagem do background e a injeção.
 */
export function sessionInPage(expectedOrigin: string, action: string): unknown {
  if (location.origin !== expectedOrigin) return null;
  const ms = navigator.mediaSession as (MediaSession & Record<symbol, unknown>) | undefined;
  if (!ms || typeof ms.setActionHandler !== 'function') return { handled: false, actions: [] };
  // Symbol.for: a mesma chave a cada injeção no mesmo documento. A página também a vê (é o mundo dela) e pode
  // forjar o guardado: o pior que consegue é chamarmos uma função dela, o que ela já faz sozinha.
  const KEY = Symbol.for('undertone.mediaSession.handlers');
  let handlers = ms[KEY] as Map<string, (details: MediaSessionActionDetails) => unknown> | undefined;
  if (!(handlers instanceof Map)) {
    const store = new Map<string, (details: MediaSessionActionDetails) => unknown>();
    const original = ms.setActionHandler;
    const wrapped = function (this: MediaSession, name: MediaSessionAction, handler: MediaSessionActionHandler | null): void {
      try {
        if (typeof handler === 'function') store.set(String(name), handler as (d: MediaSessionActionDetails) => unknown);
        else store.delete(String(name));
      } catch {
        // guardar é bônus: o registro do site segue igual
      }
      return original.call(this, name, handler);
    };
    try {
      Object.defineProperty(ms, 'setActionHandler', { value: wrapped, configurable: true, writable: true });
      Object.defineProperty(ms, KEY, { value: store, configurable: true });
    } catch {
      return { handled: false, actions: [] };
    }
    handlers = store;
  }
  const NAMES: Record<string, string> = { play: 'play', pause: 'pause', previous: 'previoustrack', next: 'nexttrack' };
  let handled = false;
  const name = NAMES[action];
  const handler = name ? handlers.get(name) : undefined;
  if (name && typeof handler === 'function') {
    try {
      const r = handler.call(ms, { action: name as MediaSessionAction });
      if (r && typeof (r as Promise<unknown>).catch === 'function') (r as Promise<unknown>).catch(() => {});
      handled = true;
    } catch {
      handled = false; // o handler do site quebrou: o plano B tenta
    }
  }
  return { handled, actions: Array.from(handlers.keys()).slice(0, 16) };
}

/**
 * MUNDO ISOLADO. Para play e pausa, esquece a pausa da leitura guardada por tab-media.ts (a da pessoa manda
 * mais). Sem o handler (`handled` false), o plano B: o botão do player por site e, por fim, o elemento de
 * mídia (⏯ tocar e pausar; ⏮ volta ao início; ⏭ não tem). Depois lê o que toca agora.
 */
export function controlInTab(expectedOrigin: string, action: string, handled: boolean, actions: unknown): unknown {
  if (location.origin !== expectedOrigin) return null;
  const host = location.hostname;
  const registered = Array.isArray(actions) ? actions.filter((a): a is string => typeof a === 'string') : [];

  // ESPECÍFICOS POR SITE (seletores do player de cada um; mudam quando o site muda, e o mediaSession vem antes):
  // Spotify Web: os `data-testid` do rodapé do player (o aria-label muda com a língua).
  // YouTube Music: os botões da `ytmusic-player-bar`.
  // YouTube: só o "próximo" do player (o "anterior" volta ao início, pelo elemento de mídia).
  type Site = { previous?: string; playPause?: string; next?: string };
  let site: Site = {};
  if (host === 'open.spotify.com') {
    site = {
      previous: '[data-testid="control-button-skip-back"]',
      playPause: '[data-testid="control-button-playpause"]',
      next: '[data-testid="control-button-skip-forward"]',
    };
  } else if (host === 'music.youtube.com') {
    site = { previous: 'ytmusic-player-bar .previous-button', next: 'ytmusic-player-bar .next-button' };
  } else if (host === 'www.youtube.com' || host === 'youtube.com' || host === 'm.youtube.com') {
    site = { next: '.ytp-next-button' };
  }
  const button = (sel: string | undefined): HTMLElement | null => {
    if (!sel) return null;
    const b = document.querySelector<HTMLElement>(sel);
    if (!b || b.hasAttribute('disabled') || b.getAttribute('aria-disabled') === 'true') return null;
    return b;
  };

  const media = Array.from(document.querySelectorAll('audio, video')) as HTMLMediaElement[];
  const audible = (el: HTMLMediaElement): boolean => !el.muted && el.volume > 0;
  // A mídia principal: a que toca com som; senão a que já tocou e parou; senão a primeira com fonte.
  const main = media.find((el) => !el.paused && !el.ended && audible(el))
    ?? media.find((el) => el.paused && el.currentTime > 0 && !el.ended)
    ?? media.find((el) => !!(el.currentSrc || el.src)) ?? null;

  const sessionState = (): string | undefined => navigator.mediaSession?.playbackState;
  const spotifyPlaying = (): boolean | null => {
    const b = site.playPause ? document.querySelector<HTMLElement>(site.playPause) : null;
    if (!b) return null;
    return /^paus/i.test(b.getAttribute('aria-label') ?? '');
  };
  const playingNow = (): boolean | null => {
    const s = sessionState();
    if (s === 'playing') return true;
    if (s === 'paused') return false;
    if (media.some((el) => !el.paused && !el.ended && audible(el))) return true;
    const sp = spotifyPlaying();
    if (sp !== null) return sp;
    if (media.some((el) => el.paused && (el.currentTime > 0 || !!el.currentSrc))) return false;
    return null;
  };

  // O ⏯ da pessoa manda mais que a pausa da leitura: a lista do que ela segurou é esquecida (a retomada da
  // leitura não toca mais nada, e o background não retoma ao soltar a aba).
  if (action === 'play' || action === 'pause') {
    const KEY = '__undertoneMusicHold';
    const scope = globalThis as unknown as Record<string, unknown>;
    if (Object.hasOwn(scope, KEY)) {
      try {
        (scope[KEY] as { watch?: MutationObserver | null } | null)?.watch?.disconnect();
      } catch {
        // observador de um documento que já foi
      }
      delete scope[KEY];
    }
  }

  let result: 'ok' | 'unsupported' = 'ok';
  let how: 'session' | 'site' | 'media' | 'none' = handled ? 'session' : 'none';
  if (!handled && action !== 'probe') {
    const now = playingNow();
    if (action === 'play' || action === 'pause') {
      const want = action === 'play';
      const b = button(site.playPause);
      if (b && now !== null) {
        if (now !== want) b.click();
        how = 'site';
      } else if (want && main) {
        if (main.paused) {
          try {
            const p = main.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {
            // a página tirou a fonte
          }
        }
        how = 'media';
      } else if (!want && media.some((el) => !el.paused && !el.ended)) {
        for (const el of media) {
          if (el.paused || el.ended) continue;
          try {
            el.pause();
          } catch {
            // segue com as outras
          }
        }
        how = 'media';
      } else if (!want && now === false) {
        how = 'media'; // já parada: nada a fazer
      } else {
        result = 'unsupported';
      }
    } else if (action === 'next') {
      const b = button(site.next);
      if (b) {
        b.click();
        how = 'site';
      } else {
        result = 'unsupported';
      }
    } else if (action === 'previous') {
      const b = button(site.previous);
      if (b) {
        b.click();
        how = 'site';
      } else if (main) {
        try {
          main.currentTime = 0; // sem lista: o "anterior" volta ao início da faixa
          how = 'media';
        } catch {
          result = 'unsupported';
        }
      } else {
        result = 'unsupported';
      }
    } else {
      result = 'unsupported';
    }
  }

  // O que toca agora. Texto do site: sem HTML (é string, e a tela só usa textContent), limpo e cortado.
  const clean = (x: unknown): string =>
    typeof x === 'string'
      ? x.slice(0, 2_000).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
      : '';
  let title = '';
  let artist = '';
  try {
    const md = navigator.mediaSession?.metadata;
    title = clean(md?.title);
    artist = clean(md?.artist);
  } catch {
    // metadata estranha: fica o título da aba
  }
  if (!title) title = clean(document.title);
  const has = (a: string): boolean => registered.includes(a);
  const can = {
    playPause: has('play') || has('pause') || !!button(site.playPause) || !!main,
    previous: has('previoustrack') || !!button(site.previous) || !!main,
    next: has('nexttrack') || !!button(site.next),
  };
  // Depois de uma ação, o estado lido aqui pode ser o de antes dela (o player reage depois): o leitor confere
  // de novo em seguida.
  return { result, how, now: { title, artist: artist === title ? '' : artist, playing: playingNow(), can } };
}

// ---------------------------------------------------------------- o que volta das injeções (não confiável)

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** Lê o que a `sessionInPage` devolveu: veio do mundo da página, então só os campos esperados, conferidos. */
export function parseSessionResult(x: unknown): SessionResult | null {
  if (!isRecord(x) || typeof x.handled !== 'boolean') return null;
  const list = Array.isArray(x.actions) ? x.actions : [];
  const actions = (SESSION_ACTIONS as readonly string[]).filter((a) => list.slice(0, 32).includes(a));
  return { handled: x.handled, actions };
}

/** O que o player deixa fazer, conferido (qualquer coisa que não seja `true` é não). */
export function parseCan(x: unknown): MusicCan {
  const r = isRecord(x) ? x : {};
  return { playPause: r.playPause === true, previous: r.previous === true, next: r.next === true };
}

/** O que toca agora, conferido: textos limpos e cortados, `playing` só booleano ou null. */
export function parseTabNow(x: unknown): MusicTabNow | null {
  if (!isRecord(x)) return null;
  const title = cleanNowText(x.title);
  const artist = cleanNowText(x.artist);
  return {
    title,
    artist: artist === title ? '' : artist,
    playing: typeof x.playing === 'boolean' ? x.playing : null,
    can: parseCan(x.can),
  };
}

/** Lê o que a `controlInTab` devolveu. */
export function parseControlResult(x: unknown): ControlResult | null {
  if (!isRecord(x)) return null;
  if (x.result !== 'ok' && x.result !== 'unsupported') return null;
  const how = x.how === 'session' || x.how === 'site' || x.how === 'media' ? x.how : 'none';
  const now = parseTabNow(x.now);
  if (!now) return null;
  return { result: x.result, how, now };
}
