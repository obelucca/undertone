// Pausa e retomada da mídia na aba da música (M1). As duas funções são injetadas pelo background com
// `chrome.scripting.executeScript({ target: { tabId }, func })`, só na aba conectada e só com a permissão
// do site concedida. Rodam no mundo isolado da extensão, que dura o documento: a lista do que foi pausado
// fica numa global de lá entre a pausa e a retomada.
//
// As `func` são SERIALIZADAS: não podem usar nada de fora delas (nem import, nem constante do módulo,
// nem outra função daqui). Tudo o que precisam está dentro de cada uma; a origem esperada chega por `args`.
//
// A origem é conferida de novo DENTRO da aba: entre o background olhar a URL da aba e a injeção rodar, a aba
// pode ter navegado para outro site (com a permissão `<all_urls>` opcional concedida para os dois, o
// executeScript iria). Origem diferente: não faz nada.

/** O que a injeção devolve. `acted`: havia mídia tocando (pausa) ou pausada por nós (retomada). */
export interface TabMediaResult {
  acted: boolean;
  /** media: `<audio>`/`<video>` · spotify: o botão do player do Spotify Web · none: nada a fazer. */
  how: 'media' | 'spotify' | 'none';
  /**
   * Só na pausa sem nada a pausar: a aba diz que a música já estava parada. Com `<audio>`/`<video>` com som
   * no documento, só eles decidem: nenhum tocando e algum parado NO MEIO (pausado, sem ter acabado, com dados
   * e sem busca), com o `playbackState` sem dizer 'playing'. Faixa que acabou ou a próxima carregando
   * (autoplay) não é pausa: aí é o plano B, e a música fica muda. Sem elemento com som no documento, o
   * `playbackState` 'paused' do mediaSession ou o player do Spotify parado. Foi a pessoa: não é o plano B, e a
   * retomada da leitura não a toca (M3).
   */
  idle?: boolean;
}

/**
 * Global do mundo isolado com o que a pausa segurou. `spotify`: a pausa foi pelo botão do player; `watch`
 * desliga o observador que esquece essa pausa se a pessoa der play por conta própria.
 */
export const TAB_MEDIA_KEY = '__undertoneMusicHold';

/**
 * Pausa o que está tocando e lembra o quê. Mídia tocando é `<audio>`/`<video>` sem pausa, sem fim e com
 * som (mudo ou volume 0 não conta: vídeo de fundo não é a música). Se a pessoa der play numa delas por conta
 * própria antes da retomada, ela sai da lista (o evento `play`), e a retomada não mexe nela.
 *
 * Sem mídia tocando no DOM e no Spotify Web, que toca por um elemento fora do documento: clica no
 * play/pause do player, se ele está tocando.
 */
export function pauseTabMedia(expectedOrigin: string): TabMediaResult {
  if (location.origin !== expectedOrigin) return { acted: false, how: 'none' };
  const KEY = '__undertoneMusicHold';
  type Hold = { media: Set<HTMLMediaElement>; spotify: boolean; watch?: MutationObserver | null };
  const scope = globalThis as unknown as Record<string, unknown>;
  // Propriedade própria só: um <img name="__undertoneMusicHold"> do site é propriedade nomeada da Window.
  const prev = Object.hasOwn(scope, KEY) ? (scope[KEY] as Hold) : null;
  const hold: Hold = prev && prev.media instanceof Set ? prev : { media: new Set(), spotify: false };

  let paused = 0;
  for (const el of Array.from(document.querySelectorAll('audio, video')) as HTMLMediaElement[]) {
    if (el.paused || el.ended || el.muted || el.volume === 0) continue;
    try {
      el.pause();
    } catch {
      continue;
    }
    hold.media.add(el);
    paused++;
    // Play que não é o nosso (a pessoa, na aba): a mídia não é mais "pausada pelo Undertone".
    el.addEventListener('play', () => hold.media.delete(el), { once: true });
  }

  let how: TabMediaResult['how'] = paused > 0 ? 'media' : 'none';
  if (paused === 0 && location.hostname === 'open.spotify.com') {
    // ESPECÍFICO DO SPOTIFY WEB. O áudio sai de um <video> que não está no documento, então não dá para
    // achar pelo DOM; o caminho é o botão do player. `data-testid` é o atributo estável deles (o aria-label
    // muda com a língua). Tocando: o mediaSession diz 'playing'; sem ele, o rótulo "Pause"/"Pausar".
    const BUTTON = '[data-testid="control-button-playpause"]';
    const isPlaying = (): boolean => {
      const b = document.querySelector<HTMLElement>(BUTTON);
      const state = navigator.mediaSession?.playbackState;
      const label = b?.getAttribute('aria-label') ?? '';
      return state === 'playing' || ((state === undefined || state === 'none') && /^paus/i.test(label));
    };
    const button = document.querySelector<HTMLElement>(BUTTON);
    if (button && isPlaying()) {
      button.click();
      hold.spotify = true;
      how = 'spotify';
      // A pessoa pode dar play (e pausar de novo) no player antes da nossa retomada: aí a pausa não é mais
      // nossa e a retomada não pode dar play. O botão é re-renderizado a cada troca, então o observador fica
      // no rodapé do player (subárvore inteira). Só vale "tocando" depois de ver a nossa pausa pegar: o
      // rótulo ainda diz "Pause" logo depois do clique.
      hold.watch?.disconnect();
      const bar = button.closest('footer, [data-testid="now-playing-bar"]') ?? document.body;
      if (bar && typeof MutationObserver === 'function') {
        let sawPaused = !isPlaying();
        const watch = new MutationObserver(() => {
          if (!isPlaying()) {
            sawPaused = true;
          } else if (sawPaused) {
            hold.spotify = false;
            hold.watch = null;
            watch.disconnect();
          }
        });
        watch.observe(bar, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label'] });
        hold.watch = watch;
      }
    }
  }

  scope[KEY] = hold;
  if (how !== 'none') return { acted: true, how };
  // Nada a pausar: parada pela pessoa (a aba diz) ou tocando por onde não achamos (o plano B, mudo).
  const state = navigator.mediaSession?.playbackState;
  const heard = (Array.from(document.querySelectorAll('audio, video')) as HTMLMediaElement[])
    .filter((el) => !el.muted && el.volume > 0 && !!(el.currentSrc || el.src));
  let idle: boolean;
  if (heard.length > 0) {
    // Parada no meio: não acabou (`ended` é fim de faixa, talvez com a próxima vindo), tem dados e não busca.
    const stoppedMid = (el: HTMLMediaElement): boolean =>
      el.paused && !el.ended && !el.seeking && el.readyState >= 3 && el.currentTime > 0;
    idle = state !== 'playing' && !heard.some((el) => !el.paused) && heard.some(stoppedMid);
  } else {
    idle = state === 'paused';
  }
  if (!idle && location.hostname === 'open.spotify.com') {
    // ESPECÍFICO DO SPOTIFY WEB: o botão existe e diz "Play"/"Tocar".
    const b = document.querySelector<HTMLElement>('[data-testid="control-button-playpause"]');
    idle = !!b && state !== 'playing' && !/^paus/i.test(b.getAttribute('aria-label') ?? '');
  }
  return idle ? { acted: false, how: 'none', idle: true } : { acted: false, how: 'none' };
}

/**
 * Retoma só o que a pausa segurou e que continua pausado e no documento. A lista é esquecida: retomar de
 * novo não faz nada. No Spotify Web, só clica se a pausa ainda é nossa (a pessoa não deu play desde ela) e o
 * player não está tocando.
 */
export function resumeTabMedia(expectedOrigin: string): TabMediaResult {
  if (location.origin !== expectedOrigin) return { acted: false, how: 'none' };
  const KEY = '__undertoneMusicHold';
  type Hold = { media: Set<HTMLMediaElement>; spotify: boolean; watch?: MutationObserver | null };
  const scope = globalThis as unknown as Record<string, unknown>;
  if (!Object.hasOwn(scope, KEY)) return { acted: false, how: 'none' };
  const hold = scope[KEY] as Hold;
  delete scope[KEY];
  if (!hold || !(hold.media instanceof Set)) return { acted: false, how: 'none' };
  try {
    hold.watch?.disconnect();
  } catch {
    // observador de um documento que já foi: nada a desligar
  }

  let resumed = 0;
  for (const el of hold.media) {
    if (!el.isConnected || !el.paused || el.ended) continue;
    try {
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
      resumed++;
    } catch {
      // a página tirou a fonte: fica pausada
    }
  }
  if (resumed > 0) return { acted: true, how: 'media' };

  if (hold.spotify && location.hostname === 'open.spotify.com') {
    // ESPECÍFICO DO SPOTIFY WEB (ver pauseTabMedia).
    const button = document.querySelector<HTMLElement>('[data-testid="control-button-playpause"]');
    const state = navigator.mediaSession?.playbackState;
    const label = button?.getAttribute('aria-label') ?? '';
    const playing = state === 'playing' || ((state === undefined || state === 'none') && /^paus/i.test(label));
    if (button && !playing) {
      button.click();
      return { acted: true, how: 'spotify' };
    }
  }
  return { acted: false, how: 'none' };
}

/** Lê o que a injeção devolveu (vem de outro mundo: confere o formato). */
export function parseTabMediaResult(x: unknown): TabMediaResult | null {
  if (typeof x !== 'object' || x === null) return null;
  const r = x as Record<string, unknown>;
  if (typeof r.acted !== 'boolean') return null;
  if (r.how !== 'media' && r.how !== 'spotify' && r.how !== 'none') return null;
  return r.idle === true && !r.acted ? { acted: false, how: r.how, idle: true } : { acted: r.acted, how: r.how };
}
