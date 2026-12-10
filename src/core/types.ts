// Contratos entre os módulos do Undertone. Cada módulo implementa a sua parte contra estes
// tipos; mudar um contrato é decisão de coordenação, não de quem implementa um lado só.

// ---------------------------------------------------------------- artigo

/** Artigo extraído da página pelo Readability. */
export interface Article {
  /** Gerado ao guardar; vazio enquanto não foi guardado. */
  id: string;
  url: string;
  title: string;
  byline: string | null;
  siteName: string | null;
  /** Idioma declarado pela página (ex.: "en", "en-US"), quando houver. */
  lang: string | null;
  /** HTML limpo do Readability. Nunca vai para o DOM como HTML: só se lê o texto e as imagens. */
  contentHtml: string;
  savedAt: number;
}

export type ExtractResult = { ok: true; article: Article } | { ok: false; error: string };

// ---------------------------------------------------------------- modelo de leitura

export type BlockKind = 'title' | 'heading' | 'paragraph' | 'item' | 'quote' | 'caption' | 'code' | 'image';

/**
 * Um bloco do texto. Offsets de frase e palavra são relativos a `text` do bloco.
 * Blocos não falados (caption, code, image) têm sentenceCount = wordCount = 0.
 */
export interface Block {
  kind: BlockKind;
  /** 2–4 para heading; 1 para title; 0 nos demais. */
  level: number;
  /** Texto com espaços normalizados (um espaço, sem nas pontas). Em code, o texto original. */
  text: string;
  /** Só em image: URL absoluta http(s). */
  src: string | null;
  alt: string;
  spoken: boolean;
  firstSentence: number;
  sentenceCount: number;
  firstWord: number;
  wordCount: number;
}

/** Unidade de fala: uma frase, ou um pedaço de frase longa (no máximo ~180 caracteres). */
export interface Sentence {
  block: number;
  /** offset inicial em blocks[block].text */
  start: number;
  /** offset final (exclusivo), sem espaço no fim */
  end: number;
  firstWord: number;
  lastWord: number;
}

export interface Word {
  block: number;
  sentence: number;
  start: number;
  end: number;
}

export interface ReadingModel {
  /** Idioma usado na segmentação e na escolha de voz (ex.: "en"). */
  lang: string;
  blocks: Block[];
  sentences: Sentence[];
  words: Word[];
}

/** Elementos criados pelo render, indexados como no modelo. */
export interface RenderedArticle {
  /** Um por bloco (inclusive os não falados), na ordem do modelo. */
  blockEls: HTMLElement[];
  sentenceEls: HTMLElement[];
  /** span.ut-w com data-w = índice global da palavra */
  wordEls: HTMLElement[];
}

// ---------------------------------------------------------------- narrador (voz)

/** As vozes neurais que vêm no pacote (modelos em dist/models). */
export type NeuralVoiceId = 'kitten-bella' | 'piper-kristin';
/** Preferência da pessoa. 'browser' = voz do navegador (browserVoiceURI). */
export type VoiceChoice = NeuralVoiceId | 'browser';

export interface VoiceSelection {
  choice: VoiceChoice;
  /** A escolhida quando choice === 'browser'; nos outros casos, a reserva. null = padrão do idioma. */
  browserVoice: SpeechSynthesisVoice | null;
}

/** Por que a voz do navegador está tocando no lugar da neural. */
export type FallbackReason = 'chosen' | 'unsupported' | 'load-error' | 'synth-error' | 'slow';

export type VoiceStatus =
  | { state: 'loading'; voice: NeuralVoiceId }
  | { state: 'ready'; voice: NeuralVoiceId }
  | { state: 'browser'; reason: FallbackReason };

export interface NarratorEvents {
  /**
   * A palavra atual mudou (pela voz, pela estimativa ou por um salto). Com voz neural, no instante em
   * que a palavra é OUVIDA (relógio do AudioContext).
   */
  onWord(index: number): void;
  onPlayState(playing: boolean): void;
  /** Chegou ao fim do artigo. */
  onEnd(): void;
  /** Mensagem curta para a pessoa (erro da voz, sem voz no idioma etc.). */
  onNotice(message: string): void;
  /** Situação da voz neural (carregando, pronta, ou caiu para a do navegador e por quê). */
  onVoiceStatus?(status: VoiceStatus): void;
  /** Tocando, mas ainda sem áudio (carga do modelo ou geração atrasada). */
  onWaiting?(waiting: boolean): void;
}

/** O que todo motor de voz faz (Web Speech e neural). */
export interface NarratorCore {
  readonly current: number;
  readonly playing: boolean;
  play(): void;
  pause(): void;
  toggle(): void;
  /** Vai para a palavra i. Se estiver tocando, continua dali; se play=true, começa a tocar. */
  jumpTo(index: number, play?: boolean): void;
  backWord(): void;
  forwardWord(): void;
  /** Volta ao início da frase atual; se já está no começo dela, à frase anterior. */
  backSentence(): void;
  forwardSentence(): void;
  setRate(rate: number): void;
  /**
   * Volume da voz, 0–1 (todo motor implementa). Na voz do navegador vai em utterance.volume e, tocando,
   * recomeça da palavra atual (como setRate); na neural, multiplica o ganho de normalização.
   */
  setVolume(volume: number): void;
  destroy(): void;
}

/** A fachada que a tela usa: escolhe o motor pela VoiceSelection e cai na voz do navegador quando precisa. */
export interface NarratorApi extends NarratorCore {
  setVoice(selection: VoiceSelection): void;
}

// ---------------------------------------------------------------- saída de áudio (um AudioContext p/ voz e fundo)

export interface AudioOutApi {
  /** Cria (síncrono, dentro do gesto) ou devolve o contexto de 48 kHz e o retoma. */
  ensure(): AudioContext;
  readonly context: AudioContext | null;
  /** Entradas da mistura, antes do teto final de −1 dBFS. null antes do ensure(). */
  readonly ambientIn: AudioNode | null;
  readonly voiceIn: AudioNode | null;
  destroy(): void;
}

// ---------------------------------------------------------------- voz neural (worker ↔ página)

/** Uma palavra do trecho: offsets (início, fim exclusivo) no texto do trecho. */
export interface TtsWordSpan {
  start: number;
  end: number;
}

/**
 * Página → Worker. Os `id` do synth crescem dentro de cada Worker (um Worker por voz): `drop { below }`
 * descarta os synth com id < below, na fila ou rodando, e o limite nunca baixa; um `load` o zera.
 * `base` é a raiz da extensão com a barra (chrome.runtime.getURL('')); outra coisa é recusada.
 */
export type TtsRequest =
  | { type: 'load'; voice: NeuralVoiceId; base: string; threads: number }
  | { type: 'synth'; id: number; text: string; words: TtsWordSpan[]; rate: number }
  | { type: 'drop'; below: number };

export type TtsResponse =
  | { type: 'loaded'; voice: NeuralVoiceId; ms: number; threads: number; isolated: boolean }
  | {
      type: 'audio';
      id: number;
      pcm: Float32Array;
      sampleRate: number;
      /** s, já depois do corte do silêncio inicial; um por palavra do pedido. */
      starts: number[];
      ends: number[];
      duration: number;
      rms: number;
      peak: number;
      genMs: number;
      timing: 'exact' | 'spread';
    }
  | { type: 'error'; id: number | null; stage: 'load' | 'synth'; message: string };

// ---------------------------------------------------------------- som ambiente

export type SoundId = 'chuva' | 'lareira' | 'ondas' | 'vento' | 'riacho' | 'floresta';

export interface AmbienceApi {
  /** Cria/retoma o AudioContext. Só funciona dentro de um gesto da pessoa (clique, tecla). */
  start(): Promise<void>;
  /** O som que toca (um só), ou null para nenhum. Trocar faz crossfade: o velho sai, o novo entra. */
  setSound(id: SoundId | null): void;
  /** Volume do som ambiente, 0–100 (posição do controle; a curva de ganho está em sounds.ts). */
  setVolume(volume: number): void;
  /** Abaixa o fundo enquanto a voz fala. */
  duck(on: boolean): void;
  destroy(): void;
}

// ---------------------------------------------------------------- preferências

export type ThemeId = 'papel' | 'sepia' | 'cinza' | 'noite';
export type FontId = 'literata' | 'atkinson' | 'georgia';
/** As abas da gaveta de ajustes. */
export type DrawerTab = 'look' | 'sound';
/** O fundo das ilhas e do cartão de ajustes: o preto sólido ou o vidro escuro (blur do que está atrás). */
export type PanelStyle = 'solid' | 'glass';

export interface Settings {
  theme: ThemeId;
  font: FontId;
  /** px do texto base */
  size: number;
  lineHeight: number;
  /** px da largura máxima da coluna */
  width: number;
  /** modo foco: parágrafo atual grande, os outros apagados, karaokê */
  focus: boolean;
  rate: number;
  /** Voz preferida; padrão 'kitten-bella'. */
  voice: VoiceChoice;
  /** A voz do navegador escolhida (a usada com voice === 'browser' e na reserva). null = padrão do idioma. */
  browserVoiceURI: string | null;
  /** 0–100, volume da voz (o motor recebe voiceVolume/100). */
  voiceVolume: number;
  /** Som ambiente escolhido (um só), ou null: sem som. */
  sound: SoundId | null;
  /** 0–100, volume do som ambiente (posição do controle; a curva de ganho está em sounds.ts). */
  soundVolume: number;
  /** 0–100, volume da música da aba capturada (a mesma curva do som ambiente). */
  musicVolume: number;
  /**
   * A gaveta de ajustes ao fechar o leitor: a aba aberta, ou null se estava fechada. Ao abrir de novo, ela
   * volta assim só em janela larga; em janela estreita começa fechada.
   */
  drawer: DrawerTab | null;
  /** Painel: ilhas e cartão de ajustes em preto sólido (padrão) ou em vidro. O popup é sempre sólido. */
  panel: PanelStyle;
}

// ---------------------------------------------------------------- mensagens (popup/página → background)

export type Message = { type: 'open-reader'; tabId: number };

export type MessageResult = { ok: true } | { ok: false; error: string };

// ---------------------------------------------------------------- música (o som de uma aba do Chrome)

/** A aba que toca a música: id, origem http(s) (`https://open.spotify.com`) e título na hora de conectar. */
export interface MusicSource {
  tabId: number;
  origin: string;
  title: string;
}

/**
 * idle: nada conectado (ou a pessoa desconectou) · connecting: abrindo a captura · connected: tocando pelo
 * leitor · disconnected: a captura acabou sozinha (aba fechada, navegou para outro site, captura encerrada)
 * · error: não deu para capturar (`message` diz por quê).
 */
export type MusicStateKind = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error';

export interface MusicState {
  state: MusicStateKind;
  /** Da aba atual ou da última (vazios em idle sem nada antes). */
  title: string;
  origin: string;
  /** Só em error. */
  message?: string;
}

/**
 * Como a pausa da leitura segurou a música. tab: a mídia foi pausada na aba dela · mute: plano B, a aba
 * segue tocando e o leitor zera o ganho (sem permissão do site, ou a pausa na aba falhou) · none: sem
 * música conectada.
 */
export type MusicPausePath = 'tab' | 'mute' | 'none';

/** O controle do player pela tela (M3): ⏯ tocar e pausar, ⏮ anterior, ⏭ próxima. */
export type MusicControlAction = 'play' | 'pause' | 'previous' | 'next';

/** ok: o pedido chegou ao player · unsupported: não há como (sem permissão do site, sem player) · failed: deu erro. */
export type MusicControlResult = 'ok' | 'unsupported' | 'failed';

/** O que o player deixa fazer daqui: ⏯, ⏮ e ⏭. */
export interface MusicCan {
  playPause: boolean;
  previous: boolean;
  next: boolean;
}

/**
 * O que toca agora, para a tela (M3). Texto do site: não confiável, já limpo e cortado. `playing`: o estado do
 * ⏯ (undefined: sem como saber). `hold`: quem segura a pausa, a leitura (volta sozinha com o play dela) ou a
 * pessoa (só volta com o play dela). `can`: o que o player deixa fazer daqui.
 */
export interface MusicNowPlaying {
  title?: string;
  artist?: string;
  playing?: boolean;
  hold?: 'reading' | 'person';
  can: MusicCan;
}

/** O que toca agora, como a aba da música diz (a resposta das injeções, já validada pelo background). */
export interface MusicTabNow {
  title: string;
  artist: string;
  /** null: a aba não diz. */
  playing: boolean | null;
  can: MusicCan;
}

/** Resposta do background ao `music-control` e ao `music-now`. */
export type MusicControlReply =
  | { ok: true; result: 'ok' | 'unsupported'; now: MusicTabNow }
  | { ok: false; reason: 'no-music' | 'no-permission' | 'failed' };

/** O que a tela usa da música (src/core/music.ts). */
export interface MusicApi {
  readonly state: MusicState;
  /** Assina as mudanças de estado; devolve como cancelar. */
  onState(listener: (state: MusicState) => void): () => void;
  /** O que toca agora; null sem música conectada. */
  readonly nowPlaying: MusicNowPlaying | null;
  /** Assina as mudanças do que toca agora (título, artista, estado do ⏯); devolve como cancelar. */
  onNowPlaying(listener: (now: MusicNowPlaying | null) => void): () => void;
  /**
   * Controle da pessoa (M3). A pausa por aqui é da pessoa: o play da leitura não a desfaz. O play por aqui
   * toca mesmo com a leitura parada. ⏮ e ⏭ vão ao player.
   */
  control(action: MusicControlAction): Promise<MusicControlResult>;
  /** Captura a aba pelo streamId do chrome.tabCapture. Troca a anterior, se houver. true se conectou. */
  connect(streamId: string, source: MusicSource): Promise<boolean>;
  /** 0–100, a mesma curva do som ambiente (soundVolumeGain). */
  setVolume(volume: number): void;
  /** Abaixa a música enquanto a voz fala (−6 dB, ataque ~80 ms, soltura ~400 ms). */
  setDucked(ducked: boolean): void;
  /**
   * Pausa a mídia na aba dela; sem como, zera o ganho (plano B). Cada conexão nova começa tocando; a pausa
   * pedida durante o "conectando…" vale para ela e responde depois que a conexão termina.
   */
  pause(): Promise<MusicPausePath>;
  /** Retoma o que a pausa segurou: 'tab' se retomou na aba, 'mute' se só voltou o som, 'none' sem música. */
  resume(): Promise<MusicPausePath>;
  /**
   * Para a captura: o som volta para a aba dela (e o que a pausa segurou é retomado). Estado idle; com `gone`
   * (a aba fechou ou foi para outro site), disconnected, como a trilha que acaba sozinha.
   */
  disconnect(gone?: boolean): void;
  destroy(): void;
}

/** Popup → background. */
export type MusicPopupMessage =
  | { type: 'music-status' }
  | { type: 'music-connect'; tabId: number }
  | { type: 'music-disconnect' };

/** Leitor (reader.html numa aba) → background. */
export type MusicReaderMessage =
  /** "Fui usado agora" (abriu, ganhou foco, ficou visível): o destino da música é o leitor usado por último. */
  | { type: 'music-reader' }
  | { type: 'music-media'; action: 'pause' | 'resume' }
  /** O controle da pessoa (M3): o background aciona o player na aba da música e diz o que toca. */
  | { type: 'music-control'; action: MusicControlAction }
  /** Só o que toca agora (o polling leve do leitor visível). */
  | { type: 'music-now' }
  /** A captura da aba `tabId` acabou deste lado (desconectou, trilha encerrada, leitor fechando). */
  | { type: 'music-ended'; tabId: number };

export type MusicRequest = MusicPopupMessage | MusicReaderMessage;

/** Background → leitores (difusão pelo runtime; só o leitor da aba `readerTabId` responde). */
export type MusicCommand =
  | { type: 'music-stream'; readerTabId: number; streamId: string; tabId: number; origin: string; title: string }
  /** `gone`: a aba da música fechou ou foi para outro site (a tela diz isso); sem ele, foi desconectada. */
  | { type: 'music-stop'; readerTabId: number; gone?: true };

/** Resposta do background ao `music-status`. */
export interface MusicStatus {
  /** Há leitor aberto para receber a música. */
  reader: boolean;
  /** A aba conectada, se houver. */
  music: MusicSource | null;
}

/** Resposta do background ao `music-media`. `acted`: havia o que pausar ou retomar na aba. */
export type MusicMediaResult =
  /** `idle` (só na pausa, sem nada a pausar): a aba diz que a música já estava parada, então pela pessoa. */
  | { ok: true; acted: boolean; idle?: boolean }
  | { ok: false; reason: 'no-music' | 'no-permission' | 'failed' };
