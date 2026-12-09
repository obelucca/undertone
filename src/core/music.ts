// Música (M1): o som de uma aba do Chrome (Spotify Web, YouTube Music, qualquer site) tocando pelo leitor.
// O background pede ao tabCapture um streamId para esta aba do leitor; aqui ele vira um MediaStream pelo
// getUserMedia. Enquanto a captura dura, o Chrome para de tocar a aba localmente: o som sai só por aqui,
// no mesmo AudioContext da voz e do ambiente (AudioOut), e o volume e o abaixamento são nossos.
//
//   aba ─► fonte ─┬─► nível ─► volume ─► abaixa ─► pausa ─► limitador ─► out.ambientIn ─► teto ─► saída
//                 └─► medidor (Analyser: RMS de ~2,5 s, antes dos ganhos)
//
// Sem DOM de interface: a tela assina onState e onNowPlaying e chama setVolume, setDucked, pause, resume e
// control (M3: o ⏮ ⏯ ⏭ da pessoa).
//
// Duas pausas (M3, decisão do Cleber): a da LEITURA (pause/resume, que a tela chama nas transições dela) volta
// sozinha com o play da leitura; a da PESSOA (o ⏯ daqui, ou a pausa feita na própria aba, quando dá para ver)
// só volta com o play dela. O play da pessoa toca mesmo com a leitura parada e desfaz a pausa da leitura.
import { AMBIENT_MAX_RMS, FAST_TC, LIMITER, LIMITER_MAKEUP } from './ambience.ts';
import { MUSIC_CAPTURE_FAILED } from './music-protocol.ts';
import { DEFAULT_MUSIC_VOLUME } from './settings.ts';
import { soundVolumeGain } from './sounds.ts';
import type {
  AudioOutApi, MusicApi, MusicControlAction, MusicControlReply, MusicControlResult, MusicMediaResult, MusicNowPlaying,
  MusicPausePath, MusicSource, MusicState, MusicTabNow,
} from './types.ts';

// ---------------------------------------------------------------- níveis
//
// A música de cada site chega num volume diferente (o Spotify normaliza a ~−14 LUFS, o YouTube também,
// mas uma página qualquer pode vir a −30 ou estourando). O nivelamento mede o RMS da música ANTES dos ganhos
// e ajusta um ganho lento para que, no volume 100 e sem abaixar, ela saia no teto do som ambiente
// (AMBIENT_MAX_RMS, ≈ −17,7 dBFS). Daí para baixo vale a mesma conta do ambiente:
//
//   saída = AMBIENT_MAX_RMS × (v/100)² × (voz falando ? MUSIC_DUCK_FACTOR : 1)
//
// Então a música fica onde o ambiente fica (padrão 57: ≈ −27,5 dBFS parada, ≈ −33,5 com a voz) e a voz
// neural, que se normaliza contra o mesmo AMBIENT_MAX_RMS, continua por cima.

/** O alvo do nivelamento, no volume 100 sem abaixar: o teto do som ambiente. */
export const MUSIC_TARGET_RMS = AMBIENT_MAX_RMS;
/** Limites do ganho de nivelamento: não abaixa mais que 24 dB nem sobe mais que 12 dB. */
export const LEVEL_MIN_DB = -24;
export const LEVEL_MAX_DB = 12;
const LEVEL_MIN = 10 ** (LEVEL_MIN_DB / 20);
const LEVEL_MAX = 10 ** (LEVEL_MAX_DB / 20);
/**
 * Antes da primeira medida: o ganho que levaria uma música típica de streaming (−14 dBFS RMS) ao alvo
 * (≈ −3,7 dB). Melhor começar um pouco baixo que estourar no primeiro segundo.
 */
export const TYPICAL_MUSIC_RMS_DBFS = -14;
export const INITIAL_LEVEL = clampLevel(MUSIC_TARGET_RMS / 10 ** (TYPICAL_MUSIC_RMS_DBFS / 20));

/** A cada quanto o medidor lê o Analyser, e o tamanho da leitura (8192 amostras ≈ 170 ms a 48 kHz). */
export const MEASURE_MS = 250;
export const MEASURE_FFT = 8192;
/** A janela da média: ~2,5 s de música (as leituras de silêncio não entram). */
export const MEASURE_WINDOW_MS = 2_500;
/** Só ajusta com pelo menos ~1 s de música na janela. */
export const MIN_READINGS = 4;
/**
 * Abaixo disto a leitura é silêncio (pausa, fim de faixa, aba parada) e não entra na média: o ganho fica
 * onde está, em vez de subir os +12 dB à procura de uma música que não está tocando.
 */
export const SILENCE_DBFS = -50;
const SILENCE_RMS = 10 ** (SILENCE_DBFS / 20);
/**
 * Pancada: a leitura mais recente passa o alvo em mais de 6 dB com o ganho que a média pede (uma intro
 * baixa e o refrão entrando). O ganho desce já pela leitura curta, sem esperar a janela de 2,5 s.
 */
export const BURST_HEADROOM = 2;
/** Constantes de tempo (s) do ganho de nivelamento: desce em ~1 s, sobe em ~6 s. */
export const LEVEL_DOWN_TC = 0.3;
export const LEVEL_UP_TC = 2;
/** Só reprograma o ganho se o alvo mudou mais que isto (dB): o medidor não enche a automação de eventos. */
export const LEVEL_STEP_DB = 0.5;

/**
 * Quanto a música abaixa enquanto a voz fala: −6 dB, o dobro do ambiente (DUCK_FACTOR, −3,1 dB). Música com
 * letra disputa com a fala mais que chuva ou vento: a voz cantada cai na mesma faixa de frequência da voz
 * lida, e o ouvido segue a letra. O ambiente continua com o fator dele.
 */
export const MUSIC_DUCK_DB = -6;
export const MUSIC_DUCK_FACTOR = 10 ** (MUSIC_DUCK_DB / 20);

/** Abaixamento enquanto a voz fala: ~95% em 80 ms para abaixar e em 400 ms para voltar. */
export const DUCK_ATTACK_MS = 80;
export const DUCK_RELEASE_MS = 400;
/** Constante de tempo do setTargetAtTime que chega a ~95% em `ms` (3 constantes). */
export function timeConstant(ms: number): number {
  return ms / 1000 / 3;
}
export const DUCK_ATTACK_TC = timeConstant(DUCK_ATTACK_MS);
export const DUCK_RELEASE_TC = timeConstant(DUCK_RELEASE_MS);

export const MUSIC_NO_AUDIO = 'Sem saída de áudio no leitor.';

/** O polling leve do que toca (título, artista, ⏯): só com música conectada e o leitor visível. */
export const NOW_PLAYING_POLL_MS = 5_000;
/** Depois de uma ação no player, confere de novo nesse tempo (a faixa nova, o estado novo). */
export const CONTROL_REFRESH_MS = 1_500;
/**
 * Leitura do que toca começada menos disto depois de uma ação nossa (o ⏯, a pausa ou a retomada da leitura)
 * pode ser de antes de o player reagir: ela atualiza o título, mas não conta como play ou pausa da pessoa na aba.
 * Conta a partir da RESPOSTA da ação (a ida ao background pode demorar), não do pedido.
 */
export const CONTROL_SETTLE_MS = 1_500;
/**
 * "A pessoa pausou na aba" só com tantas leituras confiáveis seguidas dizendo "parada": o fim de uma faixa e
 * o começo da seguinte (autoplay) passam por um instante parado, e um polling que caísse nele viraria pausa.
 */
export const PERSON_PAUSE_READS = 2;
/**
 * Com a pausa dada como da pessoa, tantas leituras do medidor seguidas com som (~1 s) desmentem a pausa: a
 * música está tocando (a pessoa deu play onde a aba não diz, ou a aba parecia parada e não estava).
 */
export const HEARD_READS = 4;

function clampLevel(g: number): number {
  if (!Number.isFinite(g)) return LEVEL_MAX;
  return Math.min(LEVEL_MAX, Math.max(LEVEL_MIN, g));
}

/**
 * O ganho de nivelamento para a média da janela (`windowRms`) e a leitura mais recente (`latestRms`), em RMS
 * linear antes dos ganhos. O menor entre o que a média pede e o que a pancada permite, dentro dos limites.
 */
export function levelFor(windowRms: number, latestRms: number): number {
  const byWindow = MUSIC_TARGET_RMS / windowRms;
  const byBurst = (MUSIC_TARGET_RMS * BURST_HEADROOM) / latestRms;
  return clampLevel(Math.min(byWindow, byBurst));
}

/** O ganho do nó de volume (0–100): a curva do ambiente, já descontando a compensação do limitador. */
export function musicVolumeGain(volume: number): number {
  return soundVolumeGain(volume) / LIMITER_MAKEUP;
}

// ---------------------------------------------------------------- dependências

/** O caminho até o background (em produção, chrome.runtime.sendMessage; ver music-bridge.ts). */
export interface MusicBridge {
  /** Pausa ou retoma a mídia da aba conectada. Nunca rejeita: falha vem como { ok: false }. */
  media(action: 'pause' | 'resume'): Promise<MusicMediaResult>;
  /** O controle da pessoa no player (M3). Nunca rejeita. */
  control(action: MusicControlAction): Promise<MusicControlReply>;
  /** Só o que toca agora (o polling). Nunca rejeita. */
  now(): Promise<MusicControlReply>;
  /** A captura da aba `tabId` acabou deste lado (o background retoma o que a pausa segurou e esquece a aba). */
  ended(tabId: number): void;
}

export interface MusicOptions {
  out: AudioOutApi;
  bridge: MusicBridge;
  /** Volume inicial, 0–100 (Settings.musicVolume). */
  volume?: number;
  /** Só para teste: o getUserMedia (padrão: navigator.mediaDevices.getUserMedia). */
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  /** Só para teste: o relógio do medidor, em ms (padrão: performance.now). */
  now?: () => number;
  /** Só para teste: roda `fn` a cada `ms`; devolve como parar (padrão: setInterval). */
  every?: (fn: () => void, ms: number) => () => void;
  /** Só para teste: o polling do que toca, a cada `ms`; devolve como parar (padrão: setInterval). */
  poll?: (fn: () => void, ms: number) => () => void;
  /** Só para teste: roda `fn` uma vez depois de `ms`; devolve como cancelar (padrão: setTimeout). */
  later?: (fn: () => void, ms: number) => () => void;
  /** A visibilidade do leitor, que liga e desliga o polling (padrão: o document, se houver). */
  visibility?: MusicVisibility;
}

export interface MusicVisibility {
  visible(): boolean;
  /** Avisa quando muda; devolve como parar. */
  onChange(fn: () => void): () => void;
}

/** A visibilidade do document (o leitor numa aba escondida não pergunta nada à aba da música). */
function documentVisibility(): MusicVisibility {
  const doc = typeof document === 'undefined' ? null : document;
  if (!doc || typeof doc.addEventListener !== 'function') return { visible: () => true, onChange: () => () => {} };
  return {
    visible: () => doc.visibilityState !== 'hidden',
    onChange(fn) {
      doc.addEventListener('visibilitychange', fn);
      return () => doc.removeEventListener('visibilitychange', fn);
    },
  };
}

/** O pedido do getUserMedia para um streamId do tabCapture (formato legado do Chrome, o único que aceita 'tab'). */
export function tabConstraints(streamId: string): MediaStreamConstraints {
  return {
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  } as unknown as MediaStreamConstraints;
}

interface Link {
  source: MusicSource;
  stream: MediaStream;
  tracks: MediaStreamTrack[];
  onEnded: () => void;
  input: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  level: GainNode;
  volume: GainNode;
  duck: GainNode;
  mute: GainNode;
  limiter: DynamicsCompressorNode;
  stopMeter: () => void;
  /** Leituras (ms, quadrado médio) da janela. */
  readings: { t: number; ms: number }[];
  /** O alvo atual do nível (para o LEVEL_STEP_DB). */
  levelTarget: number;
  /** O alvo atual do nó de pausa (0 ou 1). */
  muteTarget: number;
}

function stopTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const t of stream.getTracks()) {
    try {
      t.stop();
    } catch {
      // já parada
    }
  }
}

export class Music implements MusicApi {
  private readonly out: AudioOutApi;
  private readonly bridge: MusicBridge;
  private readonly getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>;
  private readonly now: () => number;
  private readonly every: (fn: () => void, ms: number) => () => void;
  private readonly listeners = new Set<(s: MusicState) => void>();
  private current: MusicState = { state: 'idle', title: '', origin: '' };
  private link: Link | null = null;
  /** Sobe a cada conexão e desconexão: resposta atrasada de uma captura velha é ignorada. */
  private gen = 0;
  private destroyed = false;
  private volume: number;
  private ducked = false;
  /** A pausa que a tela pediu. Cada conexão começa tocando: conectar com a leitura parada não pausa. */
  private wantPaused = false;
  /** A mídia da aba está pausada por nós (o background confirmou). */
  private tabPaused = false;
  /** Já tentou pausar na aba desde o último pause(): uma tentativa por pedido, sem laço. */
  private pauseAttempted = false;
  /** Como foi a última retomada. */
  private lastResume: 'tab' | 'mute' = 'mute';
  /** As sincronizações da pausa com a aba, uma depois da outra. */
  private chain: Promise<void> = Promise.resolve();
  /** A conexão em andamento (resolve quando o `connect` termina, dê no que der): a pausa pedida nela espera. */
  private connecting: Promise<void> | null = null;

  // ---- M3: o controle da pessoa e o que toca agora
  private readonly poll: (fn: () => void, ms: number) => () => void;
  private readonly later: (fn: () => void, ms: number) => () => void;
  private readonly visibility: MusicVisibility;
  private readonly offVisibility: () => void;
  private readonly nowListeners = new Set<(now: MusicNowPlaying | null) => void>();
  /** A pausa é da pessoa (o ⏯ daqui, ou vista na aba): o play da leitura não a desfaz. */
  private userPaused = false;
  /** Tocando ou não, como a aba disse por último (null: não diz, ou ainda não perguntou). */
  private observed: boolean | null = null;
  /** O que a aba disse que toca (título, artista, o que dá para fazer). */
  private tabNow: MusicTabNow | null = null;
  private stopPoll: (() => void) | null = null;
  private cancelRefresh: (() => void) | null = null;
  /** Sobe a cada ação nossa no player (⏯ da pessoa, pausa e retomada da leitura). */
  private actionSeq = 0;
  private lastActionAt = -Infinity;
  /** A última forma emitida do que toca, para não repetir aviso igual. */
  private lastNowKey = 'null';
  /** Leituras confiáveis seguidas dizendo "parada" (ver PERSON_PAUSE_READS). */
  private stopReads = 0;
  /** A pergunta do polling em andamento (uma por vez); a desconexão a esquece. */
  private refreshing: object | null = null;
  /** A pausa da pessoa veio da pausa da leitura achando a aba parada (`idle`), e não de um gesto dela. */
  private idleHold = false;
  /** O medidor desmentiu um `idle`: até a próxima retomada, `idle` não vale (a pausa da leitura segura). */
  private distrustIdle = false;
  /** Leituras seguidas do medidor com som enquanto a pausa é da pessoa (ver HEARD_READS). */
  private loudReads = 0;
  /**
   * ⏮ ou ⏭ com a aba pausada pela leitura: se a faixa nova começar a tocar sozinha, a leitura segura de novo
   * (pausa na aba, ou mudo). Enquanto isso, o mudo cobre o começo dela.
   */
  private rehold = false;

  constructor(opts: MusicOptions) {
    this.out = opts.out;
    this.bridge = opts.bridge;
    this.volume = clampVolume(opts.volume ?? DEFAULT_MUSIC_VOLUME);
    this.getUserMedia = opts.getUserMedia ?? ((c) => navigator.mediaDevices.getUserMedia(c));
    this.now = opts.now ?? (() => performance.now());
    this.every = opts.every ?? ((fn, ms) => {
      const h = setInterval(fn, ms);
      return () => clearInterval(h);
    });
    this.poll = opts.poll ?? ((fn, ms) => {
      const h = setInterval(fn, ms);
      return () => clearInterval(h);
    });
    this.later = opts.later ?? ((fn, ms) => {
      const h = setTimeout(fn, ms);
      return () => clearTimeout(h);
    });
    this.visibility = opts.visibility ?? documentVisibility();
    // Escondido, o polling para; visível de novo, pergunta já e volta a perguntar.
    this.offVisibility = this.visibility.onChange(() => {
      if (this.destroyed) return;
      if (this.visibility.visible()) this.startPolling();
      else this.stopPolling();
    });
  }

  get nowPlaying(): MusicNowPlaying | null {
    const link = this.link;
    if (!link || this.current.state !== 'connected') return null;
    const t = this.tabNow;
    const hold: MusicNowPlaying['hold'] = this.userPaused ? 'person' : this.wantPaused ? 'reading' : undefined;
    const now: MusicNowPlaying = { can: t ? { ...t.can } : { playPause: false, previous: false, next: false } };
    // Sem o título da faixa, o da aba (o que veio na conexão, ou o que a aba diz agora).
    const title = t?.title || link.source.title.trim();
    if (title) now.title = title;
    if (t?.artist) now.artist = t.artist;
    if (hold) {
      now.hold = hold;
      now.playing = false;
    } else if (this.observed !== null) {
      now.playing = this.observed;
    }
    return now;
  }

  onNowPlaying(listener: (now: MusicNowPlaying | null) => void): () => void {
    this.nowListeners.add(listener);
    return () => this.nowListeners.delete(listener);
  }

  /**
   * O ⏮ ⏯ ⏭ da pessoa. A pausa vira da pessoa (o play da leitura não a desfaz) e o play desfaz qualquer pausa,
   * a da leitura também (toca com a leitura parada). Vai pela mesma fila da pausa da leitura: o background vê
   * os pedidos na ordem. 'unsupported': sem permissão do site ou sem como mandar; 'failed': deu erro.
   *
   * ⏮ e ⏭ não mexem em pausa nenhuma. Com a aba pausada pela leitura, a faixa nova pode começar a tocar
   * sozinha: o mudo cobre o começo e, se a aba disser "tocando", a leitura segura de novo (`rehold`).
   *
   * Play com a música só emudecida pela leitura (o plano B: a aba nunca parou) é tirar o mudo: dá certo mesmo
   * que o player não responda, e vale 'ok'. Qualquer outro play que não chegou ao player desfaz o que mudou aqui.
   */
  async control(action: MusicControlAction): Promise<MusicControlResult> {
    const link = this.link;
    if (!link || this.destroyed) return 'unsupported';
    const gen = this.gen;
    this.markAction();
    const was = {
      userPaused: this.userPaused, wantPaused: this.wantPaused, tabPaused: this.tabPaused,
      pauseAttempted: this.pauseAttempted, idleHold: this.idleHold, rehold: this.rehold,
    };
    const onlyMuted = this.wantPaused && !this.tabPaused && !this.personHolds();
    const skip = action === 'previous' || action === 'next';
    if (action === 'play' || action === 'pause') {
      // O ⏯ da pessoa manda mais que a pausa da leitura: a aba a esquece (tab-control.ts), e daqui também.
      this.tabPaused = false;
      this.pauseAttempted = false;
      this.idleHold = false;
      this.rehold = false;
      this.stopReads = 0;
      this.loudReads = 0;
      if (action === 'play') {
        this.userPaused = false;
        this.wantPaused = false;
        this.distrustIdle = false;
        this.applyMute(); // o som volta já (o plano B, se havia, sai)
      } else {
        // O mudo do plano B, se havia, fica até a resposta: sai se o controle chegou ao player (o handler ou o
        // botão foi acionado; o player pode reagir um pouco depois) e fica se não chegou.
        this.userPaused = true;
      }
      this.emitNow();
    } else if (skip && this.wantPaused && this.tabPaused && !this.userPaused) {
      this.rehold = true;
      this.applyMute(); // a faixa nova pode já sair tocando
    }
    const run = this.chain.then(() => this.bridge.control(action));
    this.chain = run.then(() => undefined, () => undefined);
    let reply: MusicControlReply;
    try {
      reply = await run;
    } catch {
      reply = { ok: false, reason: 'failed' };
    }
    if (gen !== this.gen || this.link !== link) return 'failed';
    this.markAction(); // a calma do CONTROL_SETTLE_MS conta da resposta
    let ok = reply.ok && reply.result === 'ok';
    if (reply.ok) this.tabNow = reply.now;
    if (!ok && action === 'pause') {
      // Não pausou: a pausa não é da pessoa.
      this.userPaused = was.userPaused;
      this.idleHold = was.idleHold;
    } else if (!ok && action === 'play') {
      if (onlyMuted) {
        ok = true; // o som já voltou ao tirar o mudo: a aba tocava o tempo todo
      } else {
        // A aba segue como estava: a pausa da leitura (e a retomada dela) e a da pessoa voltam a valer.
        this.userPaused = was.userPaused;
        this.wantPaused = was.wantPaused;
        this.tabPaused = was.tabPaused;
        this.pauseAttempted = was.pauseAttempted;
        this.idleHold = was.idleHold;
        this.rehold = was.rehold;
      }
    } else if (!ok && skip) {
      this.rehold = was.rehold; // a faixa não mudou: nada novo a segurar
    }
    if (ok && action === 'play') this.observed = true;
    if (ok && action === 'pause') this.observed = false;
    this.applyMute();
    this.emitNow();
    if (reply.ok && reply.now.playing === true) this.reholdIfPlaying();
    this.refreshSoon();
    if (ok) return 'ok';
    return reply.ok || reply.reason !== 'failed' ? 'unsupported' : 'failed';
  }

  get state(): MusicState {
    return { ...this.current };
  }

  onState(listener: (state: MusicState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  connect(streamId: string, source: MusicSource): Promise<boolean> {
    const run = this.connectNow(streamId, source);
    const wait = run.then(() => undefined, () => undefined);
    this.connecting = wait;
    void wait.then(() => {
      if (this.connecting === wait) this.connecting = null;
    });
    return run;
  }

  private async connectNow(streamId: string, source: MusicSource): Promise<boolean> {
    if (this.destroyed) return false;
    // Troca: a anterior sai sem avisar o background (foi ele quem mandou a nova e já cuidou da velha).
    this.teardown(false);
    const gen = ++this.gen;
    this.wantPaused = false; // decisão do Cleber (09/12): a música conectada toca até a leitura pausar
    this.userPaused = false;
    this.observed = null;
    this.tabNow = null;
    this.resetHolds();
    const src: MusicSource = { tabId: source.tabId, origin: source.origin, title: source.title };
    this.emit({ state: 'connecting', title: src.title, origin: src.origin });

    let ctx: AudioContext;
    try {
      ctx = this.out.ensure();
    } catch {
      this.emit({ state: 'error', title: src.title, origin: src.origin, message: MUSIC_NO_AUDIO });
      return false;
    }
    let stream: MediaStream;
    try {
      stream = await this.getUserMedia(tabConstraints(streamId));
    } catch {
      if (gen === this.gen && !this.destroyed) {
        this.emit({ state: 'error', title: src.title, origin: src.origin, message: MUSIC_CAPTURE_FAILED });
      }
      return false;
    }
    const tracks = stream.getAudioTracks();
    const ambientIn = this.out.ambientIn;
    if (gen !== this.gen || this.destroyed || tracks.length === 0 || !ambientIn || ctx.state === 'closed') {
      stopTracks(stream);
      if (gen === this.gen && !this.destroyed) {
        this.emit({ state: 'error', title: src.title, origin: src.origin, message: MUSIC_CAPTURE_FAILED });
      }
      return false;
    }

    const input = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = MEASURE_FFT;
    const level = ctx.createGain();
    const volume = ctx.createGain();
    const duck = ctx.createGain();
    const mute = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = LIMITER.threshold;
    limiter.knee.value = LIMITER.knee;
    limiter.ratio.value = LIMITER.ratio;
    limiter.attack.value = LIMITER.attack;
    limiter.release.value = LIMITER.release;
    level.gain.value = INITIAL_LEVEL;
    volume.gain.value = musicVolumeGain(this.volume);
    duck.gain.value = this.ducked ? MUSIC_DUCK_FACTOR : 1;
    const muteTarget = 1;
    mute.gain.value = muteTarget;
    input.connect(analyser);
    input.connect(level);
    level.connect(volume);
    volume.connect(duck);
    duck.connect(mute);
    mute.connect(limiter);
    limiter.connect(ambientIn);

    const onEnded = (): void => this.trackEnded(gen);
    for (const t of tracks) t.addEventListener('ended', onEnded);
    const link: Link = {
      source: src, stream, tracks, onEnded, input, analyser, level, volume, duck, mute, limiter,
      stopMeter: () => {}, readings: [], levelTarget: INITIAL_LEVEL, muteTarget,
    };
    this.link = link;
    this.tabPaused = false;
    this.pauseAttempted = false;
    const buf = new Float32Array(MEASURE_FFT);
    link.stopMeter = this.every(() => this.measure(link, buf), MEASURE_MS);
    // A trilha pode ter acabado entre o getUserMedia e aqui (aba fechada nesse meio-tempo).
    if (tracks.every((t) => t.readyState === 'ended')) {
      this.trackEnded(gen);
      return false;
    }
    // A leitura pausou DURANTE o "conectando…" (o pedido de antes dele foi zerado acima): a pausa vale para
    // esta conexão, pelo caminho de sempre (aba ou mudo).
    if (this.wantPaused) {
      this.applyMute();
      void this.sync();
    }
    this.emit({ state: 'connected', title: src.title, origin: src.origin });
    this.emitNow();
    this.startPolling();
    return true;
  }

  setVolume(volume: number): void {
    if (!Number.isFinite(volume)) return;
    this.volume = clampVolume(volume);
    const link = this.link;
    const ctx = this.out.context;
    if (link && ctx) link.volume.gain.setTargetAtTime(musicVolumeGain(this.volume), ctx.currentTime, FAST_TC);
  }

  setDucked(ducked: boolean): void {
    if (ducked === this.ducked) return;
    this.ducked = ducked;
    const link = this.link;
    const ctx = this.out.context;
    if (!link || !ctx) return;
    link.duck.gain.setTargetAtTime(ducked ? MUSIC_DUCK_FACTOR : 1, ctx.currentTime, ducked ? DUCK_ATTACK_TC : DUCK_RELEASE_TC);
  }

  pause(): Promise<MusicPausePath> {
    this.wantPaused = true;
    this.pauseAttempted = false;
    this.markAction();
    if (!this.link) {
      // Conectando: o fim do connect aplica a pausa; a resposta (aba ou mudo) espera por ele.
      const wait = this.current.state === 'connecting' ? this.connecting : null;
      if (!wait) return Promise.resolve('none');
      return wait.then(() => this.chain).then(() => {
        if (!this.link || !this.wantPaused) return 'none';
        return this.tabPaused ? 'tab' : 'mute';
      });
    }
    this.emitNow();
    // A pessoa já pausou e a aba confirmou: a leitura não mexe na aba e não precisa do mudo. Sem a confirmação
    // (o ⏯ ainda a caminho, ou a aba disse "tocando" depois), a pausa da leitura age como sempre.
    if (this.personHolds()) return Promise.resolve('tab');
    this.applyMute(); // silêncio já, sem esperar a volta do background
    return this.sync().then(() => {
      if (!this.link || !this.wantPaused) return 'none';
      return this.tabPaused || this.personHolds() ? 'tab' : 'mute';
    });
  }

  resume(): Promise<MusicPausePath> {
    this.wantPaused = false;
    this.lastResume = 'mute';
    this.rehold = false;
    this.distrustIdle = false;
    this.markAction();
    if (!this.link) return Promise.resolve('none');
    this.emitNow();
    // A pausa da pessoa fica: o play da leitura não a desfaz (a aba não tem nada nosso a retomar).
    this.applyMute();
    return this.sync().then(() => (this.link ? this.lastResume : 'none'));
  }

  disconnect(gone = false): void {
    if (this.destroyed) return;
    const had = this.link !== null || this.current.state === 'connecting';
    const source = this.link?.source ?? this.current;
    this.teardown(true);
    this.gen++; // conexão em andamento: a resposta dela chega velha e é largada
    if (gone) {
      // A aba sumiu: o "pare" do background e o fim da trilha chegam em qualquer ordem; os dois dão disconnected.
      if (had) this.emit({ state: 'disconnected', title: source.title, origin: source.origin });
      return;
    }
    if (had || this.current.state !== 'idle') {
      this.emit({ state: 'idle', title: this.current.title, origin: this.current.origin });
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.teardown(true);
    this.gen++;
    this.destroyed = true;
    this.offVisibility();
    this.listeners.clear();
    this.nowListeners.clear();
  }

  // ---------------------------------------------------------------- internos

  private emit(state: MusicState): void {
    this.current = state;
    for (const l of [...this.listeners]) {
      try {
        l({ ...state });
      } catch (e) {
        console.error(e); // erro da tela não volta para o áudio
      }
    }
  }

  /** Solta a captura: tira os ouvintes, para as trilhas (o som volta para a aba) e desliga os nós. */
  private teardown(notify: boolean): void {
    const link = this.link;
    if (!link) return;
    this.link = null;
    this.gen++;
    link.stopMeter();
    for (const t of link.tracks) t.removeEventListener('ended', link.onEnded);
    stopTracks(link.stream);
    for (const n of [link.input, link.analyser, link.level, link.volume, link.duck, link.mute, link.limiter]) n.disconnect();
    this.tabPaused = false;
    this.pauseAttempted = false;
    this.userPaused = false;
    this.observed = null;
    this.tabNow = null;
    this.resetHolds();
    this.refreshing = null;
    this.stopPolling();
    this.cancelRefresh?.();
    this.cancelRefresh = null;
    this.emitNow();
    if (notify) {
      try {
        this.bridge.ended(link.source.tabId);
      } catch {
        // background fora do ar: ele também sabe pelo fechamento das abas
      }
    }
  }

  /** A trilha acabou sozinha: aba fechada, navegou, captura encerrada pelo Chrome. */
  private trackEnded(gen: number): void {
    const link = this.link;
    if (!link || gen !== this.gen) return;
    this.teardown(true);
    this.emit({ state: 'disconnected', title: link.source.title, origin: link.source.origin });
  }

  /** O ganho da pausa: zero enquanto a pausa foi pedida e a aba não a confirmou (plano B, ou a caminho). */
  private applyMute(): void {
    const link = this.link;
    const ctx = this.out.context;
    if (!link || !ctx) return;
    // A pausa da pessoa não é muda: ela pausou na aba (o ⏯ daqui ou lá). O ⏮/⏭ com a aba pausada pela
    // leitura emudece até saber se a faixa nova saiu tocando (`rehold`).
    const target = this.wantPaused && !this.personHolds() && (!this.tabPaused || this.rehold) ? 0 : 1;
    if (target === link.muteTarget) return;
    link.muteTarget = target;
    link.mute.gain.setTargetAtTime(target, ctx.currentTime, target === 0 ? DUCK_ATTACK_TC : DUCK_RELEASE_TC);
  }

  /** Enfileira uma sincronização; cada uma roda até a aba bater com o pedido mais recente. */
  private sync(): Promise<void> {
    const run = this.chain.then(() => this.drain());
    this.chain = run.catch(() => undefined);
    return this.chain;
  }

  /**
   * Leva a aba ao estado pedido. Pedidos que chegam durante uma ida ao background são vistos na volta
   * (o laço relê `wantPaused`), então pausa e retomada repetidas ou fora de ordem terminam no último pedido.
   * A retomada só retoma o que a pausa segurou (tab-media.ts); a pausa tenta uma vez por pedido.
   */
  private async drain(): Promise<void> {
    for (;;) {
      if (!this.link) return;
      const gen = this.gen;
      let action: 'pause' | 'resume';
      if (this.wantPaused && !this.tabPaused && !this.pauseAttempted && !this.personHolds()) {
        action = 'pause';
        this.pauseAttempted = true;
      } else if (!this.wantPaused && this.tabPaused) {
        action = 'resume';
      } else {
        return;
      }
      let res: MusicMediaResult;
      try {
        res = await this.bridge.media(action);
      } catch {
        res = { ok: false, reason: 'failed' };
      }
      if (gen !== this.gen || !this.link) return; // desconectou ou trocou no meio
      this.markAction(); // a calma do CONTROL_SETTLE_MS conta da resposta
      if (action === 'pause') {
        // Só conta a pausa que achou o que pausar: sem mídia tocando no DOM (`new Audio()` solto, iframe, botão
        // do Spotify mudado) a aba segue tocando, e o certo é o plano B.
        if (res.ok && res.acted) {
          this.tabPaused = true;
          this.observed = false;
          this.userPaused = false; // achou música tocando: a pausa da pessoa, se havia, não valia mais
          this.idleHold = false;
        } else if (res.ok && res.idle && !this.distrustIdle) {
          // A aba já estava parada, pela pessoa (o play da leitura não a retoma): sem plano B, sem aviso.
          this.userPaused = true;
          this.idleHold = true;
          this.observed = false;
        }
      } else {
        this.tabPaused = false; // retomada que falhou não tem outra tentativa: a aba é da pessoa
        this.lastResume = res.ok ? 'tab' : 'mute';
        if (res.ok && res.acted) this.observed = true;
      }
      this.applyMute();
      this.emitNow();
    }
  }

  // ---------------------------------------------------------------- o que toca agora (M3)

  /** Uma ação nossa no player: leituras do que toca começadas antes dela não contam como da pessoa. */
  private markAction(): void {
    this.actionSeq++;
    this.lastActionAt = this.now();
  }

  /** Avisa a tela se o que toca mudou (título, artista, estado do ⏯, quem segura a pausa, o que dá para fazer). */
  private emitNow(): void {
    const now = this.nowPlaying;
    const key = JSON.stringify(now);
    if (key === this.lastNowKey) return;
    this.lastNowKey = key;
    for (const l of [...this.nowListeners]) {
      try {
        l(now ? { ...now, can: { ...now.can } } : null);
      } catch (e) {
        console.error(e);
      }
    }
  }

  /** Liga o polling: só conectada e com o leitor visível. Pergunta já e a cada NOW_PLAYING_POLL_MS. */
  private startPolling(): void {
    if (this.stopPoll || !this.link || this.current.state !== 'connected' || !this.visibility.visible()) return;
    this.stopPoll = this.poll(() => this.refresh(), NOW_PLAYING_POLL_MS);
    this.refresh();
  }

  private stopPolling(): void {
    this.stopPoll?.();
    this.stopPoll = null;
  }

  /** Confere de novo daqui a pouco (depois de uma ação: a faixa e o estado novos). */
  private refreshSoon(): void {
    this.cancelRefresh?.();
    this.cancelRefresh = this.later(() => {
      this.cancelRefresh = null;
      if (this.visibility.visible()) this.refresh();
    }, CONTROL_REFRESH_MS);
  }

  /** Pergunta à aba o que toca. Fora da fila da pausa: só lê (e instala o gancho do mediaSession). */
  private refresh(): void {
    const link = this.link;
    if (!link || this.destroyed || this.refreshing) return; // uma pergunta por vez
    const token = {};
    this.refreshing = token;
    const gen = this.gen;
    const seq = this.actionSeq;
    const startedAt = this.now();
    void this.bridge.now().then((reply) => {
      if (gen !== this.gen || this.link !== link || this.destroyed) return;
      this.applyTabReply(reply, seq === this.actionSeq && startedAt - this.lastActionAt >= CONTROL_SETTLE_MS);
    }, () => {}).finally(() => {
      if (this.refreshing === token) this.refreshing = null;
    });
  }

  /**
   * A resposta do polling. Com `trusted` (nenhuma ação nossa no meio nem logo antes), o play e a pausa feitos
   * na própria aba contam como da pessoa: pausou lá (tocava e parou sem ser por nós, em PERSON_PAUSE_READS
   * leituras seguidas) vira a pausa da pessoa; deu play lá desfaz a pausa dela, e também a da leitura (a música
   * é dela de novo). Depois de um ⏮/⏭ com a aba pausada pela leitura, "tocando" é a faixa nova saindo sozinha,
   * e a leitura segura de novo.
   */
  private applyTabReply(reply: MusicControlReply, trusted: boolean): void {
    if (!reply.ok) {
      this.tabNow = null; // sem permissão ou fora do ar: o título da aba e nada a controlar
      this.stopReads = 0;
      this.emitNow();
      return;
    }
    const before = this.observed;
    const seen = reply.now.playing;
    this.tabNow = reply.now;
    if (seen === true && this.rehold) {
      this.stopReads = 0;
      this.reholdIfPlaying();
      return;
    }
    let stopRead = false;
    if (trusted && seen !== null) {
      if (seen && (this.userPaused || (this.wantPaused && this.tabPaused))) {
        // Play na aba, com a música parada pela pessoa ou pela leitura: a música é dela de novo, e nenhuma das
        // duas pausas vale mais (a leitura só volta a segurar na próxima pausa dela).
        this.userPaused = false;
        this.idleHold = false;
        this.wantPaused = false;
        this.tabPaused = false;
        this.pauseAttempted = false;
      } else if (!seen && !this.wantPaused && !this.userPaused && (before === true || this.stopReads > 0)) {
        stopRead = true;
        if (++this.stopReads >= PERSON_PAUSE_READS) this.userPaused = true; // pausou na aba, sem ser por nós
      }
    }
    if (!stopRead || this.userPaused) this.stopReads = 0;
    if (seen !== null) this.observed = seen; // a aba não diz: fica o último que ela disse
    this.applyMute();
    this.emitNow();
  }

  /**
   * A pausa é da pessoa E a aba confirmou parada. Sem a confirmação (a aba disse "tocando" depois, ou o ⏯
   * ainda está a caminho), a pausa da leitura não confia nela: emudece e pausa como sempre.
   */
  private personHolds(): boolean {
    return this.userPaused && this.observed === false;
  }

  /** Zera o que só vale dentro de uma conexão. */
  private resetHolds(): void {
    this.stopReads = 0;
    this.idleHold = false;
    this.distrustIdle = false;
    this.loudReads = 0;
    this.rehold = false;
  }

  /** Depois de um ⏮/⏭ com a leitura segurando: a faixa nova saiu tocando, então a leitura pausa de novo. */
  private reholdIfPlaying(): void {
    if (!this.rehold) return;
    this.rehold = false;
    this.observed = true;
    if (!this.wantPaused || this.userPaused) {
      this.applyMute();
      this.emitNow();
      return;
    }
    this.tabPaused = false; // o que a pausa segurou tocou de novo; a pausa nova guarda o que tocar agora
    this.pauseAttempted = false;
    this.applyMute(); // mudo até a aba confirmar (ou para sempre, no plano B)
    this.emitNow();
    void this.sync();
  }

  /**
   * Uma leitura do medidor com som. Com a pausa dada como da pessoa, som por HEARD_READS leituras seguidas (fora
   * da calma depois de uma ação nossa) desmente a pausa. Se ela veio de um `idle` com a leitura parada, a aba
   * só parecia parada: a leitura volta a segurar (pausa de novo, sem confiar em `idle` até a retomada). Senão,
   * a pessoa deu play onde a aba não diz: é como o play visto na aba, e a música é dela de novo.
   */
  private heard(loud: boolean): void {
    if (!loud || !this.userPaused || this.now() - this.lastActionAt < CONTROL_SETTLE_MS) {
      this.loudReads = 0;
      return;
    }
    if (++this.loudReads < HEARD_READS) return;
    this.loudReads = 0;
    this.stopReads = 0;
    this.userPaused = false;
    this.observed = true;
    if (this.idleHold && this.wantPaused) {
      this.idleHold = false;
      this.distrustIdle = true;
      this.tabPaused = false;
      this.pauseAttempted = false;
      this.applyMute();
      this.emitNow();
      void this.sync();
      return;
    }
    this.idleHold = false;
    this.wantPaused = false;
    this.tabPaused = false;
    this.pauseAttempted = false;
    this.applyMute();
    this.emitNow();
  }

  /** Uma leitura do medidor e, com música bastante na janela, o ajuste do ganho de nivelamento. */
  private measure(link: Link, buf: Float32Array<ArrayBuffer>): void {
    if (this.link !== link) return;
    const ctx = this.out.context;
    if (!ctx) return;
    link.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const ms = sum / buf.length;
    const rms = Math.sqrt(ms);
    const loud = rms >= SILENCE_RMS;
    this.heard(loud);
    if (this.link !== link) return;
    if (!loud) return; // silêncio (ou NaN): segura o ganho
    const now = this.now();
    link.readings.push({ t: now, ms });
    while (link.readings.length > 0 && link.readings[0].t <= now - MEASURE_WINDOW_MS) link.readings.shift();
    if (link.readings.length < MIN_READINGS) return;
    const windowRms = Math.sqrt(link.readings.reduce((a, r) => a + r.ms, 0) / link.readings.length);
    const want = levelFor(windowRms, rms);
    if (Math.abs(20 * Math.log10(want / link.levelTarget)) < LEVEL_STEP_DB) return;
    const tc = want < link.levelTarget ? LEVEL_DOWN_TC : LEVEL_UP_TC;
    link.levelTarget = want;
    link.level.gain.setTargetAtTime(want, ctx.currentTime, tc);
  }
}

function clampVolume(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : DEFAULT_MUSIC_VOLUME;
}
