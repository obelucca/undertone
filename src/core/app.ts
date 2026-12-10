// A tela do leitor (reader.html, aba própria): monta cabeçalho, texto (opção B), o controlador em três
// ilhas (opção C, "ilha partida") e o cartão de ajustes flutuando à direita (prancha "P1 · Cartão flutuante
// à direita"; no código ele segue sendo a "gaveta", nome que vem da M2), e liga texto, voz e som.
// Nada do artigo entra por innerHTML: o texto vem do render (textContent) e dos rótulos via dom.ts.
import { Ambience } from './ambience.ts';
import { AudioOut } from './audio-out.ts';
import { el, icon, setIcon, svgEl } from './dom.ts';
import type { IconName } from './icons.ts';
import { buildModel } from './model.ts';
import { siteName } from './music-protocol.ts';
import { loadVoices, sortVoices } from './narrator.ts';
import { renderArticle } from './render.ts';
import {
  DRAWER_TABS, LINE_HEIGHT_RANGE, RATES, SIZE_RANGE, WIDTH_RANGE, flushPending, loadPosition, loadSettings,
  nearestRate, saveDrawer, savePosition, saveSettings,
} from './settings.ts';
import { SOUNDS } from './sounds.ts';
import type { SoundStatus } from './sounds.ts';
import { ISLAND_CLEARANCE_PX, READER_CSS } from './styles.ts';
import { FONTS, FONT_IDS, PANEL_NAMES, PANEL_STYLES, THEMES, THEME_IDS, THEME_VARS } from './themes.ts';
import type {
  Article, AudioOutApi, DrawerTab, MusicApi, MusicControlAction, MusicControlResult, MusicNowPlaying, MusicState, NarratorApi, NarratorEvents, NeuralVoiceId, ReadingModel, Settings,
  SoundId, VoiceChoice, VoiceSelection, VoiceStatus,
} from './types.ts';
import { VOICE_NAMES, VoiceNarrator, fallbackNotice } from './voice-narrator.ts';

export interface ReaderHandle {
  /** Para voz e som, tira listeners, grava a posição e limpa o DOM. */
  destroy(): void;
}

/** O narrador que a tela usa: a fachada da voz (`VoiceNarrator`), com o que só ela tem (status, retry, preload). */
export type ReaderNarrator = NarratorApi & Pick<VoiceNarrator, 'status' | 'retry' | 'preload'>;

/** Dependências da tela, trocáveis nos testes. Sem elas, a fachada da voz e um `AudioOut` de verdade. */
export interface ReaderDeps {
  /** Cria o narrador (padrão: `new VoiceNarrator(model, events, selection, { out })`). */
  createNarrator?: (model: ReadingModel, events: NarratorEvents, selection: VoiceSelection, out: AudioOutApi) => ReaderNarrator;
  /** A saída de áudio do leitor, uma só para a voz neural e o som ambiente (padrão: `new AudioOut()`). */
  audioOut?: AudioOutApi;
  /**
   * A música da aba do Chrome (M1), criada pelo reader-page no mesmo `audioOut` e dona da captura (ela a
   * encerra no pagehide). Sem ela, a seção "Música" só explica como conectar.
   */
  music?: MusicApi;
}

export { nearestRate };

// ---------------------------------------------------------------- funções puras (testadas no Node)

export const WORDS_PER_MINUTE = 150;
export const NOTICE_MS = 4000;
export const USER_SCROLL_PAUSE_MS = 4000;
export const NO_VOICE_NOTICE = 'Não encontrei voz em inglês neste navegador.';
/**
 * Nota da aba Som da gaveta sobre o volume do fundo, fiel à conta de ambience.ts: no padrão o fundo fica 10 a 14 dB
 * abaixo da voz; no máximo, com a voz falando (ducking), ≈ −21 dBFS, perto da voz (−20 a −16 dBFS).
 */
export const SOUND_NOTE = 'Enquanto a voz fala, o fundo abaixa um pouco. No padrão ele fica bem abaixo da voz; no máximo, chega perto dela.';
/** A mesma nota com a voz neural, que se normaliza acima do fundo (VOICE_TARGET_RMS, 3 dB acima do fundo no máximo). */
export const SOUND_NOTE_NEURAL = 'Enquanto a voz fala, o fundo abaixa um pouco; a voz fica sempre por cima dele.';
export const VOICE_LOADING_HINT = 'Carregando a voz…';
export const VOICE_UNSUPPORTED_HINT = 'A voz neural não roda neste navegador; usando a do navegador.';
export const RETRY_LABEL = 'Tentar de novo';
/** Espera de áudio mais longa que isto (carga fria do modelo) é anunciada uma vez pelo aviso. */
export const WAIT_NOTICE_MS = 1000;
/** Rótulos dos grupos do select VOZ. */
export const LOCAL_VOICES_GROUP = 'Neste computador';
export const BROWSER_VOICES_GROUP = 'Do navegador';
/** Prefixo do value das vozes do navegador no select (`browser:<voiceURI>`; vazio = a padrão do idioma). */
export const BROWSER_VALUE_PREFIX = 'browser:';
/** As vozes neurais do select, na ordem (a primeira é a padrão). */
export const NEURAL_VOICES: readonly NeuralVoiceId[] = ['kitten-bella', 'piper-kristin'];
/** Tocando, sem o ponteiro perto nem foco de teclado nas ilhas por este tempo: ilhas compactas. */
export const COMPACT_DELAY_MS = 2500;
/** Ponteiro a menos disto da borda de baixo conta como "perto das ilhas". */
export const POINTER_NEAR_PX = 160;
/** Quanto tempo a ilha da esquerda mostra "Voltou para …" depois do duplo clique. */
export const JUMP_MESSAGE_MS = 2000;
/**
 * Largura do cartão de ajustes (px; prancha P1 · Cartão flutuante à direita), a mesma do CSS. Ele fica sempre
 * por cima da página (pedido do Cleber, 09/12/2026): abrir e fechar não mexem na coluna do texto nem nas ilhas.
 */
export const DRAWER_WIDTH_PX = 360;
/** Folga (px) do cartão até a borda direita da janela e até o cabeçalho. */
export const DRAWER_GAP_PX = 16;
/** Duração do deslize da gaveta ao abrir e ao fechar (nenhum com prefers-reduced-motion). */
export const DRAWER_SLIDE_MS = 180;

interface ParagraphIndex {
  /** Por bloco: posição 1-based entre os contados (L7), ou 0 se o bloco não conta. */
  ordinal: number[];
  total: number;
  /** firstWord de cada bloco contado, em ordem. */
  starts: number[];
}

const paragraphCache = new WeakMap<ReadingModel, ParagraphIndex>();

/** Blocos contados em "Parágrafo X de N" e nas marcas da barra: falados, sem o título (L7). */
function paragraphIndex(model: ReadingModel): ParagraphIndex {
  let idx = paragraphCache.get(model);
  if (idx) return idx;
  const ordinal: number[] = [];
  const starts: number[] = [];
  let n = 0;
  for (const b of model.blocks) {
    const counts = b.spoken && b.kind !== 'title' && b.wordCount > 0;
    if (counts) {
      n++;
      starts.push(b.firstWord);
    }
    ordinal.push(counts ? n : 0);
  }
  idx = { ordinal, total: n, starts };
  paragraphCache.set(model, idx);
  return idx;
}

/** Índice da primeira palavra de cada parágrafo contado (marcas da barra, PageUp/PageDown). */
export function paragraphStarts(model: ReadingModel): readonly number[] {
  return paragraphIndex(model).starts;
}

/** "Título", "Parágrafo X de N" ou "Fim do artigo". */
export function progressLabel(model: ReadingModel, wordIndex: number, ended = false): string {
  const w = model.words[wordIndex];
  if (ended || !w) return 'Fim do artigo';
  if (model.blocks[w.block]?.kind === 'title') return 'Título';
  const idx = paragraphIndex(model);
  // Palavra num bloco que não conta (não deveria acontecer): vale o último contado antes dela.
  let x = idx.ordinal[w.block] ?? 0;
  for (let b = w.block; x === 0 && b >= 0; b--) x = idx.ordinal[b] ?? 0;
  return `Parágrafo ${Math.max(1, x)} de ${idx.total}`;
}

/** Minutos que faltam da palavra atual até o fim: ceil(palavras restantes / (150 × velocidade)). */
export function minutesLeft(model: ReadingModel, wordIndex: number, rate: number): number {
  const remaining = Math.max(0, model.words.length - Math.max(0, wordIndex));
  const r = rate > 0 && Number.isFinite(rate) ? rate : 1;
  return Math.ceil(remaining / (WORDS_PER_MINUTE * r));
}

/** "N min" da linha de meta (L8): a 1×, no mínimo 1. */
export function metaMinutes(wordCount: number): number {
  return Math.max(1, Math.ceil(wordCount / WORDS_PER_MINUTE));
}

/**
 * Texto da esquerda do rodapé. `label` é o rótulo do progresso (padrão: o do artigo, por parágrafo; o PDF passa o
 * dele, por página).
 */
export function statusText(model: ReadingModel, wordIndex: number, rate: number, ended = false, label = progressLabel(model, wordIndex, ended)): string {
  if (ended || !model.words[wordIndex]) return label;
  const m = minutesLeft(model, wordIndex, rate);
  return `${label} · ${m} min ${m === 1 ? 'restante' : 'restantes'}`;
}

/**
 * Linhas da ilha da esquerda: "¶ 2 de 38" e "11 min"; no título, "Título"; no fim, "Fim" sem minutos. No PDF,
 * "Pág. 3 de 24" (o rótulo dele é "Página 3 de 24").
 */
export function islandProgress(
  model: ReadingModel, wordIndex: number, rate: number, ended = false, label = progressLabel(model, wordIndex, ended),
): { top: string; bottom: string } {
  if (ended || !model.words[wordIndex]) return { top: 'Fim', bottom: '' };
  const top = label.startsWith('Parágrafo ') ? `¶ ${label.slice('Parágrafo '.length)}`
    : label.startsWith('Página ') ? `Pág. ${label.slice('Página '.length)}`
    : label;
  return { top, bottom: `${minutesLeft(model, wordIndex, rate)} min` };
}

/** Estado de carga de cada som, como o Ambience avisa (ausente = nunca pedido). */
export type SoundStatuses = Partial<Record<SoundId, SoundStatus>>;

function soundName(id: SoundId): string {
  return SOUNDS.find((s) => s.id === id)?.name ?? id;
}

/**
 * Botão do som na ilha: o nome do som escolhido ("Chuva"), "Chuva indisponível" se ele não carregou, ou
 * "Sem som". Carregando conta como tocando (o botão do som na aba Som mostra o carregando).
 */
export function soundShort(sound: SoundId | null, statuses: SoundStatuses = {}, music = false): string {
  if (!sound) return music ? MUSIC_LABEL : 'Sem som';
  const name = statuses[sound] === 'error' ? `${soundName(sound)} indisponível` : soundName(sound);
  return music ? `${name} + ${MUSIC_LABEL}` : name;
}

// ---------------------------------------------------------------- música (M1)

/** Como a música aparece no botão do som da ilha: "Chuva + Música", ou só "Música". */
export const MUSIC_LABEL = 'Música';
export const MUSIC_IDLE_TEXT =
  'Toque música numa aba do Chrome (Spotify, YouTube Music…), clique no ícone do Undertone nela e escolha Usar esta aba como música.';
export const MUSIC_GONE_TEXT = 'A aba da música foi fechada ou mudou de site.';
/** O plano B (sem permissão do site, ou a pausa na aba falhou), avisado uma vez por conexão. */
export const MUSIC_MUTE_HINT = 'Não consegui pausar a música nesse site; ela fica sem som enquanto a leitura está parada.';
export const MUSIC_PLAYING = 'tocando';
export const MUSIC_HELD = 'pausada com a leitura';
export const MUSIC_CONNECTING = 'conectando…';
/** Quanto o "foi fechada ou mudou de site" fica antes de voltar ao texto de como conectar. */
export const MUSIC_GONE_MS = 6000;
/** A música parada pela pessoa (o ⏯ daqui ou a pausa na própria aba): o play da leitura não a retoma (M3). */
export const MUSIC_PAUSED = 'pausada';
/** O controle não chegou ao player: sem a permissão do site, ou o site não deixa. */
export const MUSIC_CONTROL_UNSUPPORTED = 'Não consigo controlar a música nesse site.';
export const MUSIC_CONTROL_FAILED = 'Não consegui falar com a aba da música. Tente de novo.';

/** Os botões do controle da música (M3), na ilha e no cartão: o nome acessível de cada um. */
export const MUSIC_BUTTON_LABELS = {
  previous: 'Música anterior',
  play: 'Tocar música',
  pause: 'Pausar música',
  next: 'Próxima música',
} as const;

/**
 * A linha "título · artista" do que toca, sem o "♪" (que é ícone). Sem título nem artista, o site; sem nada,
 * "Música". O texto vem do site e só vai para textContent.
 */
export function nowPlayingText(now: Pick<MusicNowPlaying, 'title' | 'artist'> | null, site = ''): string {
  const parts = [now?.title ?? '', now?.artist ?? ''].map((x) => x.trim()).filter(Boolean);
  return parts.join(' · ') || site || MUSIC_LABEL;
}

/** O ⏯ diz o que vai fazer: tocando (ou sem saber) pausa; parada toca. */
export function playPauseAction(now: Pick<MusicNowPlaying, 'playing'> | null): 'play' | 'pause' {
  return now?.playing === false ? 'play' : 'pause';
}

/** O estado da música no cartão: conectando, pausada com a leitura, pausada (pela pessoa) ou tocando. */
export function musicStateText(state: MusicState['state'], now: Pick<MusicNowPlaying, 'playing' | 'hold'> | null, heldByReading: boolean): string {
  if (state === 'connecting') return MUSIC_CONNECTING;
  if (now ? now.hold === 'reading' : heldByReading) return MUSIC_HELD;
  if (now && (now.hold === 'person' || now.playing === false)) return MUSIC_PAUSED;
  return MUSIC_PLAYING;
}

/** A fonte da música numa linha: o site (origem sem protocolo) e, se houver, o título da aba. */
export function musicSource(state: Pick<MusicState, 'origin' | 'title'>): { site: string; title: string } {
  const site = siteName(state.origin) || state.origin.replace(/^[a-z]+:\/\//i, '');
  const title = state.title.trim();
  return { site, title: title === site ? '' : title };
}

/** Texto da palavra i como está no bloco (sem a pontuação que o render gruda nela). */
export function wordText(model: ReadingModel, i: number): string {
  const w = model.words[i];
  return w ? (model.blocks[w.block]?.text.slice(w.start, w.end) ?? '') : '';
}

/** "Voltou para “quietly”" (salto para trás ou para a mesma palavra) ou "Pulou para “quietly”". */
export function jumpMessage(from: number, to: number, word: string): string {
  return `${to > from ? 'Pulou' : 'Voltou'} para “${word}”`;
}

export interface CompactInput {
  playing: boolean;
  /** Ponteiro a menos de POINTER_NEAR_PX da borda de baixo. */
  pointerNear: boolean;
  /** Foco de teclado em algum elemento das ilhas. */
  focusInside: boolean;
  /** Algum painel de ilha aberto (a gaveta de ajustes não conta: ela fica por cima, à direita, e pode ficar aberta). */
  panelOpen: boolean;
  /** A ilha da esquerda está mostrando a confirmação do duplo clique. */
  message: boolean;
}

/** Pode compactar? Só tocando, e nada pedindo as ilhas inteiras (o tempo de 2,5 s fica com quem chama). */
export function canCompact(s: CompactInput): boolean {
  return s.playing && !s.pointerNear && !s.focusInside && !s.panelOpen && !s.message;
}

/**
 * A palavra (topo e base em px a partir do topo da área de rolagem de altura `height`) está na faixa
 * visível? Faixa: de 15% a 85% da altura, e o limite de baixo desconta o que as ilhas cobrem
 * (`coveredBottom` px a partir da borda de baixo).
 */
export function wordInView(top: number, bottom: number, height: number, coveredBottom: number): boolean {
  if (height <= 0) return false;
  const limit = Math.min(0.85 * height, height - Math.max(0, coveredBottom));
  return top >= 0.15 * height && bottom <= limit;
}

/** Nome acessível do botão de progresso: começa pelo texto visível (Label in Name) e segue com o status completo. */
export function progressButtonLabel(lines: { top: string; bottom: string }, status: string): string {
  const visible = lines.bottom ? `${lines.top}, ${lines.bottom}` : lines.top;
  return `${visible} — ${status}`;
}

/** Ponteiro perto das ilhas: a menos de POINTER_NEAR_PX da borda de baixo da tela do leitor. */
export function isPointerNear(clientY: number, bottom: number): boolean {
  return bottom - clientY < POINTER_NEAR_PX;
}

/** Resumo do som para o nome acessível do botão da ilha: como o rótulo, mas "Sem som de fundo". */
export function soundSummary(sound: SoundId | null, statuses: SoundStatuses = {}, music = false): string {
  return sound || music ? soundShort(sound, statuses, music) : 'Sem som de fundo';
}

/** A voz neural está (ou vai estar) falando: carregando ou pronta. Na reserva e na voz escolhida do navegador, não. */
export function isNeural(status: VoiceStatus): boolean {
  return status.state !== 'browser';
}

/** A nota da aba Som conforme o motor: a neural fica por cima do fundo; a do navegador, depende do volume. */
export function soundNote(status: VoiceStatus): string {
  return isNeural(status) ? SOUND_NOTE_NEURAL : SOUND_NOTE;
}

/** O value do select VOZ para a escolha: a voz neural, ou `browser:<uri>` (uri vazio = a padrão do idioma). */
export function voiceValue(choice: VoiceChoice, browserVoiceURI: string | null): string {
  return choice === 'browser' ? `${BROWSER_VALUE_PREFIX}${browserVoiceURI ?? ''}` : choice;
}

/** O inverso de voiceValue: o que o select escolheu. null = value desconhecido. */
export function parseVoiceValue(value: string): { choice: VoiceChoice; browserVoiceURI: string | null } | null {
  if (value.startsWith(BROWSER_VALUE_PREFIX)) {
    const uri = value.slice(BROWSER_VALUE_PREFIX.length);
    return { choice: 'browser', browserVoiceURI: uri || null };
  }
  return (NEURAL_VOICES as readonly string[]).includes(value) ? { choice: value as NeuralVoiceId, browserVoiceURI: null } : null;
}

/**
 * A dica embaixo do select VOZ: "Carregando a voz…", o motivo da reserva (com "Tentar de novo" quando a
 * falha pode passar), "não roda neste navegador", ou nada. Sem voz do navegador no idioma (L11), a voz do
 * navegador que fala é a padrão: isso se soma à dica.
 */
export function voiceHint(status: VoiceStatus, choice: VoiceChoice, noBrowserVoice = false): { text: string; retry: boolean } {
  if (status.state === 'loading') return { text: VOICE_LOADING_HINT, retry: false };
  if (status.state === 'ready') return { text: '', retry: false };
  const join = (t: string): string => (noBrowserVoice ? (t ? `${t} ${NO_VOICE_NOTICE}` : NO_VOICE_NOTICE) : t);
  if (status.reason === 'unsupported') return { text: join(VOICE_UNSUPPORTED_HINT), retry: false };
  if (status.reason === 'chosen' || choice === 'browser') return { text: join(''), retry: false };
  return { text: join(fallbackNotice(status.reason, choice) ?? ''), retry: true };
}

/** "0,7×", "1×", "1,2×". */
export function formatRate(rate: number): string {
  return `${String(rate).replace('.', ',')}×`;
}

/**
 * Posição (0..1) da palavra i na barra. É a escala única do preenchimento, das marcas de parágrafo e
 * do clique: a palavra 0 fica em 0 e a última em 1. Com uma palavra só (ou nenhuma), tudo fica em 0.
 */
export function wordFraction(i: number, total: number): number {
  if (total <= 1) return 0;
  return Math.min(1, Math.max(0, i / (total - 1)));
}

/** Palavra do ponto f (0..1) da barra: o inverso de wordFraction, arredondado para a mais próxima. */
export function fractionToWord(f: number, total: number): number {
  if (total <= 1) return 0;
  return Math.round(Math.min(1, Math.max(0, f)) * (total - 1));
}

export type KeyAction = 'toggle' | 'backWord' | 'forwardWord' | 'backSentence' | 'forwardSentence' | 'escape';

export interface KeyInput {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

/** O elemento que tem o foco quando a tecla chega (o alvo real da tecla). */
export interface KeyTarget {
  tag: string;
  type?: string | null;
  role?: string | null;
  editable?: boolean;
  /** Controle DENTRO da gaveta de ajustes (tema, fonte, som, switch, aba, ×). A própria gaveta não conta. */
  inPanel?: boolean;
}

/**
 * Tecla → ação, ou null para deixar a tecla em paz.
 * - Com Ctrl/Alt/Meta: nada (atalhos do navegador e do sistema).
 * - Esc: sempre (fecha o painel da ilha, depois a gaveta de ajustes).
 * - input de texto, select, textarea, contenteditable: nada além do Esc.
 * - Espaço em button, [role=switch], [role=slider] ou range: nativo (L9).
 * - Setas num range: nativas.
 * - Setas numa aba ([role=tab]): da lista de abas, que troca a aba (a palavra não anda).
 * - Setas num controle da gaveta de ajustes: nada (a pessoa está ajustando, não lendo). Com o foco na
 *   própria gaveta (um clique no fundo dela), as setas continuam saltando palavra.
 */
export function keyAction(k: KeyInput, target: KeyTarget | null): KeyAction | null {
  if (k.ctrlKey || k.altKey || k.metaKey) return null;
  if (k.key === 'Escape' || k.key === 'Esc') return 'escape';
  const tag = (target?.tag ?? '').toLowerCase();
  const type = (target?.type ?? '').toLowerCase();
  const role = (target?.role ?? '').toLowerCase();
  const isRange = tag === 'input' && type === 'range';
  const isTextual = tag === 'textarea' || tag === 'select' || (tag === 'input' && !isRange) || target?.editable === true;
  if (isTextual) return null;
  if (k.key === ' ' || k.key === 'Spacebar') {
    if (tag === 'button' || role === 'switch' || role === 'slider' || isRange) return null;
    return 'toggle';
  }
  if (k.key === 'ArrowLeft' || k.key === 'ArrowRight') {
    if (isRange || role === 'tab' || target?.inPanel === true) return null;
    const back = k.key === 'ArrowLeft';
    if (k.shiftKey) return back ? 'backSentence' : 'forwardSentence';
    return back ? 'backWord' : 'forwardWord';
  }
  return null;
}

export interface Highlighter {
  /** Bloco marcado agora (-1 antes do primeiro show). */
  readonly block: number;
  /**
   * Marca bloco, frase e palavra i (classes .on) e o karaokê (.read nas palavras já lidas e nas frases
   * já terminadas do bloco atual). Devolve true se o bloco mudou.
   */
  show(i: number): boolean;
}

/**
 * Destaque e karaokê sobre os elementos do render. Incremental: cada chamada só mexe nas palavras (e
 * frases) entre a marca anterior e a nova. Ao trocar de bloco, limpa as lidas do bloco velho e o novo
 * começa todo "a vir"; num salto para trás, desmarca só o trecho daquele bloco. Nunca varre o artigo.
 * A frase terminada também ganha .read: é o que pinta a pontuação solta dela (um " — " fora de .ut-w).
 */
export function createHighlighter(
  model: ReadingModel,
  blockEls: readonly (HTMLElement | undefined)[],
  sentenceEls: readonly (HTMLElement | undefined)[],
  wordEls: readonly (HTMLElement | undefined)[],
): Highlighter {
  let curBlock = -1;
  let curSentence = -1;
  let curWordEl: HTMLElement | null = null;
  let karaokeBlock = -1;
  let readUpTo = 0;
  let sentencesReadUpTo = 0; // frases [firstSentence do bloco, sentencesReadUpTo) estão com .read

  function karaoke(i: number, block: number, sentence: number): void {
    if (block !== karaokeBlock) {
      if (karaokeBlock >= 0) {
        const old = model.blocks[karaokeBlock];
        for (let k = old.firstWord; k < readUpTo; k++) wordEls[k]?.classList.remove('read');
        for (let s = old.firstSentence; s < sentencesReadUpTo; s++) sentenceEls[s]?.classList.remove('read');
      }
      karaokeBlock = block;
      readUpTo = model.blocks[block].firstWord;
      sentencesReadUpTo = model.blocks[block].firstSentence;
    }
    if (i > readUpTo) for (let k = readUpTo; k < i; k++) wordEls[k]?.classList.add('read');
    else for (let k = i; k < readUpTo; k++) wordEls[k]?.classList.remove('read');
    readUpTo = i;
    // Terminadas: as frases do bloco antes da frase da palavra atual.
    if (sentence > sentencesReadUpTo) for (let s = sentencesReadUpTo; s < sentence; s++) sentenceEls[s]?.classList.add('read');
    else for (let s = sentence; s < sentencesReadUpTo; s++) sentenceEls[s]?.classList.remove('read');
    sentencesReadUpTo = sentence;
  }

  return {
    get block() {
      return curBlock;
    },
    show(i) {
      const w = model.words[i];
      if (!w) return false;
      const blockChanged = w.block !== curBlock;
      if (blockChanged) {
        if (curBlock >= 0) blockEls[curBlock]?.classList.remove('on');
        blockEls[w.block]?.classList.add('on');
        curBlock = w.block;
      }
      if (w.sentence !== curSentence) {
        if (curSentence >= 0) sentenceEls[curSentence]?.classList.remove('on');
        sentenceEls[w.sentence]?.classList.add('on');
        curSentence = w.sentence;
      }
      const wordEl = wordEls[i] ?? null;
      if (wordEl !== curWordEl) {
        curWordEl?.classList.remove('on');
        wordEl?.classList.add('on');
        curWordEl = wordEl;
      }
      karaoke(i, w.block, w.sentence);
      return blockChanged;
    },
  };
}

// ---------------------------------------------------------------- superfície (artigo ou PDF)

/**
 * O que a tela mostra na área de rolagem. O artigo (o padrão, `articleSurface`) é o texto do render; o PDF
 * (pdf-view.ts) são as páginas desenhadas com a camada de texto por cima. As ilhas, o cartão de ajustes, a voz, o
 * som e a música são os mesmos para os dois.
 */
export interface ReaderSurface {
  /** Chave da posição guardada: a URL do artigo ou do PDF. */
  key: string;
  model: ReadingModel;
  /** Classe a mais na .ut-root (o PDF usa 'ut-pdf'). */
  rootClass?: string;
  /** O que vem depois da marca no cabeçalho (o título do artigo; a barra do PDF). */
  header(doc: Document): Node[];
  /** Monta o conteúdo da área de rolagem (que já existe, ainda fora do documento). */
  mount(ctx: SurfaceContext): SurfaceView;
  /** Rótulo do progresso (padrão: "Parágrafo 2 de 38" / "Título" / "Fim do artigo"). */
  progressLabel?(wordIndex: number, ended: boolean): string;
  /** Primeira palavra de cada trecho marcado na barra e pulado no PageUp/PageDown (padrão: os parágrafos). */
  marks?: readonly number[];
  /**
   * Rolagem à mão: 'pause' (padrão) para de seguir a leitura por USER_SCROLL_PAUSE_MS; 'detach' para de seguir até
   * a pessoa pedir ("Voltar para a leitura", ou um salto dela).
   */
  manualScroll?: 'pause' | 'detach';
}

export interface SurfaceContext {
  doc: Document;
  scroller: HTMLElement;
  /** O tamanho do conteúdo mudou (zoom do PDF): recentraliza na palavra, se a tela está seguindo a leitura. */
  relayout(): void;
  /** A pessoa foi para outro lugar (página do PDF pelo cabeçalho): a tela para de seguir a leitura. */
  detach(): void;
}

export interface SurfaceView {
  content: HTMLElement;
  highlight: Highlighter;
  /** Retângulo da palavra i na tela, ou null (não desenhada). */
  wordRect(i: number): DOMRect | null;
  /** Retângulo do bloco b, para centralizar o bloco inteiro quando ele cabe; null centraliza só a palavra. */
  blockRect(b: number): DOMRect | null;
  /** A palavra do duplo clique, ou null. */
  wordAt(e: MouseEvent): number | null;
  /** As preferências mudaram (o tema, para o fundo do PDF). */
  applySettings?(settings: Settings): void;
  destroy?(): void;
}

/** O artigo do Readability: o texto do render (opção B), com o destaque por classes. */
export function articleSurface(article: Article): ReaderSurface {
  const model = buildModel(article);
  const total = model.words.length;
  return {
    key: article.url,
    model,
    header: (doc) => [el(doc, 'div', { class: 'ut-doc-title', title: article.title }, article.title)],
    mount({ doc }) {
      const articleEl = el(doc, 'article', { class: 'ut-text', lang: model.lang });
      const rendered = renderArticle(doc, model, articleEl, {
        byline: article.byline,
        siteName: article.siteName,
        minutes: metaMinutes(total),
      });
      const blockEls = rendered.blockEls;
      const wordEls: (HTMLElement | undefined)[] = new Array(total);
      for (const w of rendered.wordEls) {
        const i = Number(w.dataset.w);
        if (Number.isInteger(i) && i >= 0 && i < total) wordEls[i] = w;
      }
      const sentenceEls: (HTMLElement | undefined)[] = new Array(model.sentences.length);
      for (const s of rendered.sentenceEls) {
        const i = Number(s.dataset.s);
        if (Number.isInteger(i) && i >= 0 && i < sentenceEls.length && !sentenceEls[i]) sentenceEls[i] = s;
      }
      return {
        content: articleEl,
        highlight: createHighlighter(model, blockEls, sentenceEls, wordEls),
        wordRect: (i) => wordEls[i]?.getBoundingClientRect() ?? null,
        blockRect: (b) => blockEls[b]?.getBoundingClientRect() ?? null,
        wordAt(e) {
          const t = e.target as Element | null;
          const w = t && typeof t.closest === 'function' ? (t.closest('.ut-w') as HTMLElement | null) : null;
          if (!w) return null;
          const i = Number(w.dataset.w);
          return Number.isInteger(i) && i >= 0 && i < total ? i : null;
        },
      };
    },
  };
}

// ---------------------------------------------------------------- montagem

type PopId = 'progress' | 'rate';

/** Os três botões do controle da música (M3) num lugar (cartão ou ilha). */
interface MusicButtons {
  prev: HTMLButtonElement;
  toggle: HTMLButtonElement;
  toggleIcon: HTMLSpanElement;
  next: HTMLButtonElement;
}

/** Põe o CSS do leitor no document: adoptedStyleSheets, com <style> de reserva. */
function installStyles(doc: Document): () => void {
  const Sheet = (globalThis as { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet;
  if (Sheet && Array.isArray(doc.adoptedStyleSheets) && typeof Sheet.prototype.replaceSync === 'function') {
    try {
      const sheet = new Sheet();
      sheet.replaceSync(READER_CSS);
      doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
      return () => {
        doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== sheet);
      };
    } catch {
      // cai no <style>
    }
  }
  const style = el(doc, 'style');
  style.textContent = READER_CSS;
  (doc.head ?? doc.documentElement).appendChild(style);
  return () => style.remove();
}

export async function mountReader(host: HTMLElement, article: Article, deps: ReaderDeps = {}): Promise<ReaderHandle> {
  return mountSurface(host, articleSurface(article), deps);
}

/** Monta a tela do leitor sobre uma superfície (o artigo, ou o PDF). */
export async function mountSurface(host: HTMLElement, surface: ReaderSurface, deps: ReaderDeps = {}): Promise<ReaderHandle> {
  const doc: Document = host.ownerDocument ?? document;
  const win = (doc.defaultView ?? globalThis) as Window & typeof globalThis;

  const [loaded, savedPos] = await Promise.all([loadSettings(), loadPosition(surface.key)]);
  const settings: Settings = loaded;
  const model = surface.model;
  const total = model.words.length;
  const marks = surface.marks ?? paragraphIndex(model).starts;
  const detachOnScroll = surface.manualScroll === 'detach';
  const labelAt = (i: number, end: boolean): string =>
    surface.progressLabel ? surface.progressLabel(i, end) : progressLabel(model, i, end);

  // ---------------------------------------------------------------- estado
  let current = 0;
  let ended = false;
  let destroyed = false;
  let drawerTab: DrawerTab | null = null;
  /** Botão que abriu a gaveta de ajustes ("Aa" ou o do som): o foco volta a ele ao fechar. */
  let drawerOpener: HTMLElement | null = null;
  /** O deslize de fechar em curso: a gaveta só some quando ele acaba. */
  let drawerAnim: Animation | null = null;
  let audioStarted = false;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let openPop: PopId | null = null;
  let playing = false;
  /** Tocando, mas sem áudio ainda (carga da voz neural ou trecho atrasado). */
  let waiting = false;
  let waitNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  // Música (M1): o estado que a Music avisa, se a leitura a segurou, a dica do plano B (uma por conexão),
  // a última transição da leitura que a música seguiu, e o "foi fechada" que volta ao texto de como conectar.
  const music: MusicApi | null = deps.music ?? null;
  let musicState: MusicState = music ? music.state : { state: 'idle', title: '', origin: '' };
  let musicHeld = false;
  let musicMuteHinted = false;
  let readingPlaying = false;
  let musicGoneTimer: ReturnType<typeof setTimeout> | null = null;
  /** O "foi fechada" já esteve à vista na aba Som (só então a próxima abertura dela o esquece). */
  let musicGoneSeen = false;
  let pointerNear = false;
  let focusInDock = false;
  let compact = false;
  let compactTimer: ReturnType<typeof setTimeout> | null = null;
  let jumpTimer: ReturnType<typeof setTimeout> | null = null;
  /** Último jeito de interagir: decide se o foco nas ilhas é de teclado (onde o :focus-visible não existe). */
  let lastInput: 'keyboard' | 'pointer' = 'pointer';
  let userScrollUntil = 0;
  let forceNextScroll = false;
  let scrollScheduled = false;
  let scrollBlock = false;
  let scrollSmooth = true;
  /** Rolou à mão numa superfície 'detach': a tela não segue a leitura até "Voltar para a leitura" ou um salto. */
  let detached = false;
  const reducedMotion = typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const raf: (cb: () => void) => void =
    typeof win.requestAnimationFrame === 'function' ? (cb) => void win.requestAnimationFrame(cb) : (cb) => void setTimeout(cb, 16);

  // ---------------------------------------------------------------- estrutura
  const uninstallStyles = installStyles(doc);

  const root = el(doc, 'div', { class: 'ut-root', lang: 'pt-BR', tabindex: '-1' });
  if (surface.rootClass) root.classList.add(surface.rootClass);

  const header = el(doc, 'header', { class: 'ut-header' },
    el(doc, 'div', { class: 'ut-brand' }, icon(doc, 'logo'), 'Undertone'),
    ...surface.header(doc));

  // Texto (ou as páginas do PDF): a superfície monta o conteúdo dentro da área de rolagem.
  const scroller = el(doc, 'main', { class: 'ut-scroll' });
  const view = surface.mount({
    doc,
    scroller,
    relayout: () => {
      if (!destroyed && !detached) scheduleScroll(true, false);
    },
    detach: () => setDetached(true),
  });
  const content = view.content;
  scroller.appendChild(content);
  const highlight = view.highlight;

  // Cartão de ajustes (P1): aba Aparência
  // O tile é a própria amostra (F9): fundo e texto do tema, "Aa" em Literata e o nome embaixo. A prancha P1
  // desenha uma amostra redonda dentro de um botão cinza; aqui fica o tile quadrado sem círculo (pedido do Cleber).
  const themeBtns = THEME_IDS.map((id) => {
    const t = THEMES[id];
    const b = el(doc, 'button', { type: 'button', class: 'ut-theme', 'aria-label': `Tema ${t.name}`, 'aria-pressed': 'false', 'data-id': id },
      el(doc, 'span', { class: 'ut-theme-aa', 'aria-hidden': 'true' }, 'Aa'), el(doc, 'span', { class: 'ut-theme-name' }, t.name));
    b.style.setProperty('background', t.vars['--bg']);
    b.style.setProperty('color', t.vars['--text']);
    b.addEventListener('click', () => update({ theme: id }));
    return b;
  });
  // Painel (vidro, 10/12/2026): pílulas como as de fonte, com a amostra de 14 px antes do nome. A troca é
  // imediata: a classe ut-glass na .ut-root troca os tokens das ilhas e do cartão.
  const panelBtns = PANEL_STYLES.map((id) => {
    const b = el(doc, 'button', { type: 'button', class: 'ut-surface', 'aria-pressed': 'false', 'data-id': id },
      el(doc, 'span', { class: `ut-sample ut-sample-${id}`, 'aria-hidden': 'true' }), PANEL_NAMES[id]);
    b.addEventListener('click', () => update({ panel: id }));
    return b;
  });
  const fontBtns = FONT_IDS.map((id) => {
    const b = el(doc, 'button', { type: 'button', class: 'ut-font', 'aria-pressed': 'false', 'data-id': id }, FONTS[id].name);
    b.style.setProperty('font-family', FONTS[id].stack);
    b.addEventListener('click', () => update({ font: id }, true)); // fonte nova muda as linhas: recentraliza
    return b;
  });

  /**
   * Range com o rótulo centralizado em cima: ícone (opcional), rótulo e valor ("Tamanho do texto · 22 px"; o
   * "·" é do CSS).
   * O valor é aria-hidden: o nome acessível fica só o rótulo, e o valor vai no aria-valuetext. O trecho
   * preenchido do trilho vem da variável --fill (0–1), posta a cada mudança.
   */
  interface RangeControl {
    label: HTMLLabelElement;
    input: HTMLInputElement;
    /** Mostra o valor das preferências (applySettings), sem disparar o onInput. */
    show(v: number): void;
  }
  const rangeInput = (
    label: string,
    range: { min: number; max: number; step: number },
    value: number,
    valueText: (v: number) => string,
    onInput: (v: number) => void,
    iconName: IconName | null = null,
  ): RangeControl => {
    const valueEl = el(doc, 'span', { class: 'ut-range-value', 'aria-hidden': 'true' });
    const input = el(doc, 'input', { type: 'range', min: range.min, max: range.max, step: range.step, value });
    const paint = (v: number): void => {
      input.setAttribute('aria-valuetext', valueText(v));
      valueEl.textContent = valueText(v);
      const f = range.max > range.min ? (v - range.min) / (range.max - range.min) : 0;
      input.style.setProperty('--fill', String(Math.round(Math.min(1, Math.max(0, f)) * 10000) / 10000));
    };
    paint(value);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      if (!Number.isFinite(v)) return;
      paint(v);
      onInput(v);
    });
    const head = el(doc, 'span', { class: 'ut-range-head' },
      iconName ? icon(doc, iconName) : null, el(doc, 'span', { class: 'ut-range-label' }, label), valueEl);
    const labelEl = el(doc, 'label', { class: 'ut-range' }, head, input);
    return {
      label: labelEl,
      input,
      show(v) {
        if (Number(input.value) !== v) input.value = String(v);
        paint(v);
      },
    };
  };
  const px = (v: number): string => `${v} px`;
  /** Pelo menos uma casa: "2,0", "1,75", "1,7". */
  const decimal = (v: number): string => {
    const r = Math.round(v * 100) / 100;
    return r.toFixed(Number.isInteger(Math.round(r * 100) / 10) ? 1 : 2).replace('.', ',');
  };
  const percent = (v: number): string => `${v}%`;
  const sizeRange = rangeInput('Tamanho do texto', SIZE_RANGE, settings.size, px, (v) => update({ size: v }, true));
  const lhRange = rangeInput('Entrelinha', LINE_HEIGHT_RANGE, settings.lineHeight, decimal, (v) => update({ lineHeight: v }, true));
  const widthRange = rangeInput('Largura da coluna', WIDTH_RANGE, settings.width, px, (v) => update({ width: v }, true));

  // Cartão do modo foco: o cartão inteiro é o switch. Título e dica à esquerda (a dica é a descrição,
  // aria-describedby), o interruptor à direita.
  const focusSwitch = el(doc, 'button',
    { type: 'button', class: 'ut-switch', role: 'switch', 'aria-checked': 'false', 'aria-labelledby': 'ut-focus-title', 'aria-describedby': 'ut-focus-desc' },
    el(doc, 'span', { class: 'ut-switch-text' },
      el(doc, 'span', { class: 'ut-switch-title', id: 'ut-focus-title' }, 'Modo foco'),
      el(doc, 'span', { class: 'ut-switch-hint', id: 'ut-focus-desc' }, 'Apaga os parágrafos fora da leitura')),
    el(doc, 'span', { class: 'ut-track', 'aria-hidden': 'true' }, el(doc, 'span', { class: 'ut-knob' })));
  focusSwitch.addEventListener('click', () => update({ focus: !settings.focus }, true));

  // Uma coluna centralizada, de cima para baixo (prancha P1): tema, painel, fonte, os ranges e o cartão do modo foco.
  const lookPanel = el(doc, 'section', { class: 'ut-panel', id: 'ut-panel-look', role: 'tabpanel', 'aria-labelledby': 'ut-look-title', hidden: true },
    el(doc, 'div', { class: 'ut-group' },
      el(doc, 'div', { class: 'ut-sec', id: 'ut-sec-theme' }, 'Tema'),
      el(doc, 'div', { class: 'ut-themes', role: 'group', 'aria-labelledby': 'ut-sec-theme' }, ...themeBtns)),
    el(doc, 'div', { class: 'ut-group' },
      el(doc, 'div', { class: 'ut-sec', id: 'ut-sec-panel' }, 'Painel'),
      el(doc, 'div', { class: 'ut-surfaces', role: 'group', 'aria-labelledby': 'ut-sec-panel' }, ...panelBtns)),
    el(doc, 'div', { class: 'ut-group' },
      el(doc, 'div', { class: 'ut-sec', id: 'ut-sec-font' }, 'Fonte'),
      el(doc, 'div', { class: 'ut-fonts', role: 'group', 'aria-labelledby': 'ut-sec-font' }, ...fontBtns)),
    el(doc, 'div', { class: 'ut-ranges' }, sizeRange.label, lhRange.label, widthRange.label),
    focusSwitch);

  // Cartão de ajustes: aba Som
  // VOZ: as neurais do pacote ("Neste computador") e as do navegador ("Do navegador", value browser:<uri>).
  // As do navegador chegam depois (loadVoices); até lá o grupo diz "Carregando vozes…".
  const voiceByURI = new Map<string, SpeechSynthesisVoice>();
  /** As vozes do navegador no idioma, na ordem do sortVoices (vazia antes de carregar e se não houver). */
  let browserVoices: SpeechSynthesisVoice[] = [];
  /** loadVoices terminou sem nenhuma voz no idioma (L11). */
  let noBrowserVoice = false;
  const browserGroup = el(doc, 'optgroup', { label: BROWSER_VOICES_GROUP },
    el(doc, 'option', { value: voiceValue('browser', settings.browserVoiceURI) }, 'Carregando vozes…'));
  const voiceSelect = el(doc, 'select', { class: 'ut-select', id: 'ut-voice' },
    el(doc, 'optgroup', { label: LOCAL_VOICES_GROUP },
      ...NEURAL_VOICES.map((id) => el(doc, 'option', { value: id }, VOICE_NAMES[id]))),
    browserGroup);
  voiceSelect.addEventListener('change', () => {
    const picked = parseVoiceValue(voiceSelect.value);
    if (!picked) return;
    if (picked.choice === 'browser') {
      const v = picked.browserVoiceURI ? voiceByURI.get(picked.browserVoiceURI) ?? null : null;
      // O browserVoiceURI só muda com uma voz de verdade da lista. A opção provisória ("Carregando
      // vozes…", antes do loadVoices) e a "Voz padrão do navegador" não apagam a voz lembrada.
      if (v) update({ voice: 'browser', browserVoiceURI: v.voiceURI });
      else update({ voice: 'browser' });
      narrator.setVoice({ choice: 'browser', browserVoice: v ?? reserveVoice() });
    } else {
      // A voz do navegador escolhida antes fica guardada: é a reserva.
      update({ voice: picked.choice });
      narrator.setVoice({ choice: picked.choice, browserVoice: reserveVoice() });
    }
    renderVoice();
  });
  // A dica: um texto e, na reserva por falha, o botão "Tentar de novo".
  const voiceHintText = el(doc, 'span', { class: 'ut-voice-hint-text', id: 'ut-voice-hint-text' });
  // Pelo Tab, o botão chega sozinho: a descrição é o motivo da reserva.
  const retryBtn = el(doc, 'button',
    { type: 'button', class: 'ut-voice-retry', 'aria-describedby': 'ut-voice-hint-text', hidden: true }, RETRY_LABEL);
  // O botão some com o status novo (renderVoice): se o foco estava nele, vai para o select.
  retryBtn.addEventListener('click', () => narrator.retry());
  const voiceHintEl = el(doc, 'p', { class: 'ut-voice-hint', hidden: true }, voiceHintText, retryBtn);
  const soundNoteEl = el(doc, 'p', { class: 'ut-note' }, SOUND_NOTE_NEURAL);

  /** Volume da voz (0–100 no controle; o narrador recebe 0–1). */
  const voiceVolumeRange = rangeInput('Volume da voz', { min: 0, max: 100, step: 1 }, settings.voiceVolume, percent, (v) => {
    narrator.setVolume(v / 100);
    update({ voiceVolume: v });
    applyDuck(); // voz muda não abaixa o fundo
  }, 'voz');
  voiceVolumeRange.label.classList.add('ut-voice-volume');

  /**
   * Volume do som ambiente (um controle só desde a F9). Sem som escolhido continua habilitado: mexer
   * nele só guarda o volume, não liga som nem cria o AudioContext.
   */
  const soundVolumeRange = rangeInput('Som ambiente', { min: 0, max: 100, step: 1 }, settings.soundVolume, percent, (v) => {
    ambience.setVolume(v);
    update({ soundVolume: v });
    if (settings.sound) ensureAudio(); // depois do estado novo: o start() já sobe com ele
  }, 'altoFalante');
  soundVolumeRange.label.classList.add('ut-sound-volume');

  /**
   * Um som por vez: tocar num som troca para ele (o anterior sai com fade-out enquanto ele entra); tocar
   * no que está escolhido desliga (sem som). Primeiro o estado novo, depois o start(): ele já sobe com o som.
   */
  function chooseSound(id: SoundId): void {
    const next = settings.sound === id ? null : id;
    ambience.setSound(next);
    update({ sound: next });
    if (next) ensureAudio(); // síncrono: o clique é o gesto que destrava o áudio (desligar não cria o contexto)
  }

  /** Estado de carga de cada som (onStatus do Ambience): "indisponível", "carregando" e o rótulo do botão da ilha. */
  const soundStatus: SoundStatuses = {};

  // Botões com aria-pressed (só um apertado por vez), num grupo: "nenhum" é um estado possível e
  // tocar de novo desliga, o que um radiogroup não diz (rádio não se desmarca).
  const soundToggles = SOUNDS.map(({ id, name }) => {
    // "indisponível" embaixo do nome quando o arquivo não carregou (fica vazio no resto do tempo)
    const state = el(doc, 'span', { class: 'ut-sound-state' });
    const b = el(doc, 'button', { type: 'button', class: 'ut-sound-toggle', 'aria-pressed': 'false', 'data-id': id },
      icon(doc, id), el(doc, 'span', null, name), state);
    b.addEventListener('click', () => chooseSound(id));
    return { id, b, state };
  });

  // Uma coluna de seções (.ut-group), uma embaixo da outra: som de fundo, voz, os dois volumes num cartão e
  // a nota. Uma seção nova entra no fim: soundPanel.append(el(doc, 'div', { class: 'ut-group' }, …)).
  const soundPanel = el(doc, 'section', { class: 'ut-panel', id: 'ut-panel-sound', role: 'tabpanel', 'aria-labelledby': 'ut-sound-title', hidden: true },
    el(doc, 'div', { class: 'ut-group', role: 'group', 'aria-labelledby': 'ut-sec-amb' },
      el(doc, 'div', { class: 'ut-sec', id: 'ut-sec-amb' }, 'Som de fundo'),
      el(doc, 'div', { class: 'ut-sounds' }, ...soundToggles.map((t) => t.b))),
    el(doc, 'div', { class: 'ut-group' },
      el(doc, 'label', { class: 'ut-sec', for: 'ut-voice' }, 'Voz'),
      voiceSelect,
      voiceHintEl),
    el(doc, 'div', { class: 'ut-group ut-card' },
      el(doc, 'div', { class: 'ut-ranges' }, voiceVolumeRange.label, soundVolumeRange.label),
      soundNoteEl));

  // MÚSICA (M1), no fim da aba Som: o cartão da prancha (fonte e estado na primeira linha, o volume, e o
  // "Desconectar"), ou uma linha de texto sem música conectada.
  const musicVolumeRange = rangeInput('Volume da música', { min: 0, max: 100, step: 1 }, settings.musicVolume, percent, (v) => {
    music?.setVolume(v);
    update({ musicVolume: v });
  }, 'nota');
  musicVolumeRange.label.classList.add('ut-music-volume');
  const musicSiteEl = el(doc, 'span', { class: 'ut-music-site' });
  const musicTitleEl = el(doc, 'span', { class: 'ut-music-title' });
  const musicStateEl = el(doc, 'span', { class: 'ut-music-state' });
  const musicSrcEl = el(doc, 'span', { class: 'ut-music-src' }, musicSiteEl, musicTitleEl);
  const musicOffBtn = el(doc, 'button', { type: 'button', class: 'ut-music-off', 'aria-label': 'Desconectar a música' }, 'Desconectar');
  // Controle da música (M3): ⏮ ⏯ ⏭, aqui no cartão e na ilha da música, com os mesmos nomes acessíveis. O ⏯
  // troca o rótulo ("Tocar música" / "Pausar música") e o ícone; ⏮ e ⏭ ficam aria-disabled quando o player não
  // deixa (continuam no Tab, para o foco não sumir quando o player muda).
  const musicButtons = (cls: string): MusicButtons => {
    const mk = (name: IconName, label: string, extra: string): [HTMLButtonElement, HTMLSpanElement] => {
      const ic = icon(doc, name);
      return [el(doc, 'button', { type: 'button', class: `${cls} ${extra}`, 'aria-label': label, title: label }, ic), ic];
    };
    const [prev] = mk('voltarFrase', MUSIC_BUTTON_LABELS.previous, 'ut-m-prev');
    const [toggle, toggleIcon] = mk('pausa', MUSIC_BUTTON_LABELS.pause, 'ut-m-toggle');
    const [next] = mk('proximaFrase', MUSIC_BUTTON_LABELS.next, 'ut-m-next');
    return { prev, toggle, toggleIcon, next };
  };
  const cardMusicBtns = musicButtons('ut-music-btn');
  const musicNowText = el(doc, 'span', { class: 'ut-music-track' });
  const musicNowEl = el(doc, 'div', { class: 'ut-music-now', hidden: true }, icon(doc, 'nota'), musicNowText);
  const musicControls = el(doc, 'div', { class: 'ut-music-controls', role: 'group', 'aria-label': 'Controles da música', hidden: true },
    cardMusicBtns.prev, cardMusicBtns.toggle, cardMusicBtns.next);
  musicOffBtn.addEventListener('click', () => {
    // O botão some com o estado novo: o foco vai para a aba Som, que fica.
    const hadFocus = activeElement() === musicOffBtn;
    music?.disconnect();
    if (hadFocus && typeof tabBtns.sound.focus === 'function') tabBtns.sound.focus();
  });
  const musicCard = el(doc, 'div', { class: 'ut-card ut-music', hidden: true },
    el(doc, 'div', { class: 'ut-music-head' },
      musicSrcEl, musicStateEl),
    musicNowEl,
    musicControls,
    musicVolumeRange.label,
    el(doc, 'div', { class: 'ut-music-actions' }, musicOffBtn));
  const musicText = el(doc, 'p', { class: 'ut-note ut-music-text' }, MUSIC_IDLE_TEXT);
  const musicGroup = el(doc, 'div', { class: 'ut-group', role: 'group', 'aria-labelledby': 'ut-sec-music' },
    el(doc, 'div', { class: 'ut-sec', id: 'ut-sec-music' }, 'Música'),
    musicCard,
    musicText);
  soundPanel.append(musicGroup);

  // Abas no topo do cartão, num segmentado em pílula (prancha P1): a selecionada é a única no Tab (tabindex
  // itinerante); ←/→, Home e End trocam.
  const tabBtns: Record<DrawerTab, HTMLButtonElement> = {
    look: el(doc, 'button', { type: 'button', class: 'ut-tab', role: 'tab', id: 'ut-look-title', 'aria-selected': 'true', 'aria-controls': 'ut-panel-look', tabindex: '0' },
      'Aparência'),
    sound: el(doc, 'button', { type: 'button', class: 'ut-tab', role: 'tab', id: 'ut-sound-title', 'aria-selected': 'false', 'aria-controls': 'ut-panel-sound', tabindex: '-1' },
      'Som'),
  };
  // Sem aria-label: o nome "Ajustes" já é do aside que contém a lista.
  const tablist = el(doc, 'div', { class: 'ut-tabs', role: 'tablist' }, tabBtns.look, tabBtns.sound);
  // O × na linha do segmentado, à direita dele: redondo, 32 px, no vocabulário das ilhas.
  const closeBtn = el(doc, 'button',
    { type: 'button', class: 'ut-drawer-close', 'aria-label': 'Fechar ajustes', title: 'Fechar ajustes (Esc)' },
    icon(doc, 'fechar'));

  // O cartão é irmão da área do texto e flutua à direita, SEMPRE por cima da página e preto em qualquer tema
  // (o vocabulário das ilhas): abrir e fechar não mexem na coluna nem nas ilhas. As abas e o × ficam fixos no
  // topo e os painéis rolam por dentro (.ut-drawer-scroll), sem a barra cortar o raio. Não é modal: o foco não
  // fica preso nele e a leitura segue com ele aberto. tabindex -1: um clique no fundo dele o foca, e aí o
  // Espaço e as setas continuam sendo da leitura.
  const drawer = el(doc, 'aside', { class: 'ut-drawer', id: 'ut-drawer', 'aria-label': 'Ajustes', tabindex: '-1', hidden: true },
    el(doc, 'div', { class: 'ut-drawer-head' }, tablist, closeBtn),
    el(doc, 'div', { class: 'ut-drawer-scroll' }, lookPanel, soundPanel));
  // "Voltar para a leitura" (só na superfície 'detach'): aparece quando a pessoa rola à mão e a tela para de seguir.
  const returnBtn = detachOnScroll
    ? el(doc, 'button', { type: 'button', class: 'ut-return', hidden: true }, icon(doc, 'voltou'), 'Voltar para a leitura')
    : null;
  const body = el(doc, 'div', { class: 'ut-body' }, scroller, drawer, returnBtn);

  // ---------------------------------------------------------------- ilhas (opção C)
  // Três ilhas pretas no centro de baixo da coluna do texto: progresso, controles, e velocidade, som e "Aa".
  // O progresso e a velocidade abrem, para cima, um painel da própria ilha (um aberto por vez); o som e o
  // "Aa" abrem a gaveta de ajustes.

  const noticeEl = el(doc, 'div', { class: 'ut-notice', role: 'status', 'aria-live': 'polite' });

  /** Anel de progresso em SVG (pathLength 100: o traço é a porcentagem). */
  const progressRing = (size: number, cls: string): { svg: SVGElement; fill: SVGElement } => {
    const c = size / 2;
    const r = c - 3;
    const track = svgEl(doc, 'circle', { class: 'ut-ring-track', cx: c, cy: c, r, fill: 'none', 'stroke-width': 3 });
    const fillC = svgEl(doc, 'circle', {
      class: 'ut-ring-fill', cx: c, cy: c, r, fill: 'none', 'stroke-width': 3, 'stroke-linecap': 'round',
      pathLength: 100, 'stroke-dasharray': '0 100', transform: `rotate(-90 ${c} ${c})`, visibility: 'hidden',
    });
    const svg = svgEl(doc, 'svg', { class: cls, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true', focusable: 'false' }, track, fillC);
    return { svg, fill: fillC };
  };

  // Esquerda: anel + "¶ 2 de 38" / "11 min". É um botão: abre o painel com a barra clicável.
  const smallRing = progressRing(36, 'ut-ring');
  const islandTop = el(doc, 'span', { class: 'ut-isl-top' });
  const islandBottom = el(doc, 'span', { class: 'ut-isl-bottom' });
  const progressBtn = el(doc, 'button',
    { type: 'button', class: 'ut-island ut-isl-progress', 'aria-expanded': 'false', 'aria-controls': 'ut-pop-progress', title: 'Progresso da leitura' },
    smallRing.svg, el(doc, 'span', { class: 'ut-isl-lines' }, islandTop, islandBottom));

  const fill = el(doc, 'div', { class: 'ut-progress-fill' });
  const progress = el(doc, 'div', {
    class: 'ut-progress', role: 'slider', tabindex: '0', 'aria-label': 'Progresso da leitura',
    'aria-valuemin': '0', 'aria-valuemax': String(Math.max(0, total - 1)), 'aria-valuenow': '0',
  }, fill);
  if (total > 0) {
    for (const start of marks) {
      const mark = el(doc, 'span', { class: 'ut-mark', 'aria-hidden': 'true' });
      // Mesma escala do preenchimento e do clique (wordFraction / fractionToWord).
      mark.style.setProperty('left', `${(wordFraction(start, total) * 100).toFixed(3)}%`);
      progress.appendChild(mark);
    }
  }
  const statusEl = el(doc, 'div', { class: 'ut-status' });
  const progressPop = el(doc, 'div', { class: 'ut-pop ut-pop-progress', id: 'ut-pop-progress', role: 'group', 'aria-label': 'Progresso', tabindex: '-1', hidden: true },
    statusEl, progress);
  // Confirmação do duplo clique: ocupa a ilha por 2 s e é lida pelo leitor de tela.
  const jumpEl = el(doc, 'span', { class: 'ut-jump', 'aria-live': 'polite' });
  const leftWrap = el(doc, 'div', { class: 'ut-isl-wrap ut-isl-wrap-left' }, progressPop, progressBtn, jumpEl);

  // Centro: transporte. No compacto, sobra só o play com o anel grande em volta.
  const transportButton = (iconName: IconName, label: string, shortcut: string, keys: string): HTMLButtonElement =>
    el(doc, 'button',
      { type: 'button', class: 'ut-tbtn', 'aria-label': label, title: `${label} (${shortcut})`, 'aria-keyshortcuts': keys },
      icon(doc, iconName));
  const backSentenceBtn = transportButton('voltarFrase', 'Voltar a frase', 'Shift + ←', 'Shift+ArrowLeft');
  const backWordBtn = transportButton('voltarPalavra', 'Voltar uma palavra', '←', 'ArrowLeft');
  const playIcon = icon(doc, 'play');
  const playBtn = el(doc, 'button', { type: 'button', class: 'ut-play', 'aria-label': 'Ouvir (Espaço)', title: 'Ouvir (Espaço)', 'aria-keyshortcuts': 'Space' }, playIcon);
  const forwardWordBtn = transportButton('avancarPalavra', 'Avançar uma palavra', '→', 'ArrowRight');
  const forwardSentenceBtn = transportButton('proximaFrase', 'Próxima frase', 'Shift + →', 'Shift+ArrowRight');
  const bigRing = progressRing(64, 'ut-ring-big');
  const transport = el(doc, 'div', { class: 'ut-island ut-isl-transport ut-transport', role: 'group', 'aria-label': 'Controles da leitura' },
    bigRing.svg, backSentenceBtn, backWordBtn, playBtn, forwardWordBtn, forwardSentenceBtn);

  // Direita: velocidade (com o seu painel), som e "Aa" (os dois abrem a gaveta de ajustes).
  const rateText = el(doc, 'span', null);
  const rateBtn = el(doc, 'button', { type: 'button', class: 'ut-ratebtn', 'aria-expanded': 'false', 'aria-controls': 'ut-pop-rate', title: 'Velocidade' }, rateText);
  const rateBtns = RATES.map((r) => {
    const b = el(doc, 'button', { type: 'button', class: 'ut-rate', 'aria-pressed': 'false', 'aria-label': `Velocidade ${formatRate(r)}` }, formatRate(r));
    b.addEventListener('click', () => {
      narrator.setRate(r);
      update({ rate: r });
      setPop(null, true);
    });
    return { r, b };
  });
  const ratePop = el(doc, 'div', { class: 'ut-pop ut-pop-rate', id: 'ut-pop-rate', role: 'group', 'aria-label': 'Velocidade', hidden: true },
    ...rateBtns.map((x) => x.b));

  const soundIcon = icon(doc, 'som');
  const soundText = el(doc, 'span', { class: 'ut-soundbtn-text' });
  const soundBtn = el(doc, 'button', { type: 'button', class: 'ut-soundbtn', 'aria-expanded': 'false', 'aria-controls': 'ut-drawer', title: 'Som de fundo' },
    soundIcon, soundText);
  const lookBtn = el(doc, 'button',
    { type: 'button', class: 'ut-lookbtn', 'aria-label': 'Aparência', title: 'Aparência', 'aria-controls': 'ut-drawer', 'aria-expanded': 'false' }, 'Aa');
  const rightWrap = el(doc, 'div', { class: 'ut-isl-wrap ut-isl-wrap-right' },
    ratePop, el(doc, 'div', { class: 'ut-island ut-isl-right' }, rateBtn, soundBtn, lookBtn));

  // Ilha da música (M3), só com música conectada: "♪ título · artista" e ⏮ ⏯ ⏭. Em janela larga fica à direita
  // da ilha da direita (fora da coluna do texto); mais estreita, numa linha abaixo das três, centralizada (CSS).
  // Compacta junto com as laterais, e o Espaço e as setas nos botões dela não são da leitura.
  const islMusicBtns = musicButtons('ut-mbtn');
  const islMusicText = el(doc, 'span', { class: 'ut-isl-music-text' });
  const islMusicNow = el(doc, 'span', { class: 'ut-isl-music-now' }, icon(doc, 'nota'), islMusicText);
  const musicIsland = el(doc, 'div', { class: 'ut-island ut-isl-music', role: 'group', 'aria-label': 'Música' },
    islMusicNow, islMusicBtns.prev, islMusicBtns.toggle, islMusicBtns.next);
  const musicWrap = el(doc, 'div', { class: 'ut-isl-wrap ut-isl-wrap-music', hidden: true }, musicIsland);
  const dockRight = el(doc, 'div', { class: 'ut-dock-right' }, rightWrap, musicWrap);

  const dock = el(doc, 'footer', { class: 'ut-dock' }, noticeEl, leftWrap, transport, dockRight);

  root.append(header, body, dock);

  // ---------------------------------------------------------------- voz e som
  // Uma saída de áudio por leitor: a voz neural e o som ambiente no mesmo AudioContext (nasce no gesto).
  const out: AudioOutApi = deps.audioOut ?? new AudioOut();
  const createNarrator = deps.createNarrator
    ?? ((m: ReadingModel, ev: NarratorEvents, sel: VoiceSelection, o: AudioOutApi) => new VoiceNarrator(m, ev, sel, { out: o }));
  const events: NarratorEvents = {
    onWord(i) {
      if (destroyed) return;
      ended = false;
      const blockChanged = showWord(i);
      updateProgress();
      followScroll(blockChanged, true);
      savePosition(surface.key, i);
    },
    onPlayState(isPlaying) {
      if (destroyed) return;
      updatePlay(isPlaying);
      if (!isPlaying) showWaiting(false); // pausado não espera áudio
      applyDuck();
      // A música segue as TRANSIÇÕES da leitura (a espera da voz não conta: ela não muda o playing).
      if (isPlaying !== readingPlaying) {
        readingPlaying = isPlaying;
        if (isPlaying) releaseMusic();
        else holdMusic();
      }
    },
    onEnd() {
      if (destroyed) return;
      holdMusic(); // o fim do artigo pausa a música, como uma pausa
      ended = true;
      updateProgress();
      // Terminou: a próxima abertura começa do início.
      savePosition(surface.key, 0);
    },
    onNotice(message) {
      if (!destroyed) notice(message);
    },
    onVoiceStatus(status) {
      if (destroyed) return;
      voiceStatus = status;
      renderVoice();
    },
    onWaiting(w) {
      if (destroyed) return;
      showWaiting(w);
    },
  };
  // A voz do navegador ainda não carregou: a reserva (ou a escolhida) é a padrão do idioma até o loadVoices.
  const narrator: ReaderNarrator = createNarrator(model, events, { choice: settings.voice, browserVoice: null }, out);
  // A montagem não emite nada: o status se lê aqui. A posição salva vai já, no mesmo tick: a carga em
  // ocioso da voz neural prepara a cabeça a partir dela.
  let voiceStatus: VoiceStatus = narrator.status;
  const startAt = savedPos !== null && savedPos < total ? savedPos : 0;
  if (startAt > 0) narrator.jumpTo(startAt); // parado: o narrador só guarda a palavra
  narrator.setRate(settings.rate);
  narrator.setVolume(settings.voiceVolume / 100);

  const ambience = new Ambience({ onStatus: (id, status) => showSoundStatus(id, status), out });
  music?.setVolume(settings.musicVolume);
  const offMusic = music?.onState(onMusicState) ?? null;
  const offNowPlaying = music?.onNowPlaying(onNowPlaying) ?? null;
  ambience.setVolume(settings.soundVolume);
  ambience.setSound(settings.sound);

  /**
   * Chamado SÍNCRONO dentro do gesto (play, duplo clique, toque num som). A saída de áudio é retomada a
   * cada gesto (o ensure() cria o contexto na primeira vez); o ambiente sobe uma vez.
   */
  function ensureAudio(): void {
    if (destroyed) return;
    try {
      out.ensure();
    } catch {
      // sem Web Audio (testes no Node): a voz do navegador não precisa dele
    }
    if (audioStarted) return;
    audioStarted = true;
    ambience.start().catch(() => {
      audioStarted = false; // o próximo gesto tenta de novo
    });
  }

  /** A voz do navegador para a reserva: a escolhida (browserVoiceURI) ou, sem ela, a primeira do idioma. */
  function reserveVoice(): SpeechSynthesisVoice | null {
    return (settings.browserVoiceURI ? voiceByURI.get(settings.browserVoiceURI) : undefined) ?? browserVoices[0] ?? null;
  }

  /** Select, dica e nota da aba Som conforme a escolha e o status da voz. */
  function renderVoice(): void {
    selectVoiceOption(voiceValue(settings.voice, settings.browserVoiceURI));
    const hint = voiceHint(voiceStatus, settings.voice, noBrowserVoice);
    voiceHintText.textContent = hint.text;
    const hadFocus = activeElement() === retryBtn;
    retryBtn.hidden = !hint.retry;
    voiceHintEl.hidden = hint.text === '' && !hint.retry;
    if (hadFocus && retryBtn.hidden && typeof voiceSelect.focus === 'function') voiceSelect.focus();
    soundNoteEl.textContent = soundNote(voiceStatus);
  }

  /**
   * Marca a opção do select. A do navegador escolhida que sumiu (ou sem preferência, ou sem nenhuma no
   * idioma): a primeira do grupo "Do navegador", sem gravar. Pelo `selected` das opções, que vale também
   * entre grupos; desmarca as outras antes de marcar a certa.
   */
  function selectVoiceOption(value: string): void {
    const options = Array.from(voiceSelect.querySelectorAll('option'));
    const target = options.find((o) => o.value === value)
      ?? (settings.voice === 'browser' ? browserGroup.querySelector('option') : null);
    for (const o of options) if (o !== target && o.selected) o.selected = false;
    if (target && !target.selected) target.selected = true;
  }

  /**
   * Esperando o áudio: aria-busy no play e o anel que pulsa (CSS), sem mexer no layout. O fundo volta ao
   * normal enquanto não há voz; espera que passa de WAIT_NOTICE_MS (carga fria) é anunciada uma vez.
   */
  function showWaiting(w: boolean): void {
    if (w === waiting) return;
    waiting = w;
    if (w) playBtn.setAttribute('aria-busy', 'true');
    else playBtn.removeAttribute('aria-busy');
    clearWaitNotice();
    if (w) {
      waitNoticeTimer = setTimeout(() => {
        waitNoticeTimer = null;
        if (!destroyed && waiting) notice(VOICE_LOADING_HINT);
      }, WAIT_NOTICE_MS);
    }
    applyDuck();
  }

  function clearWaitNotice(): void {
    if (waitNoticeTimer !== null) clearTimeout(waitNoticeTimer);
    waitNoticeTimer = null;
  }

  /** O fundo e a música só abaixam com a voz soando: tocando, sem espera de áudio e com o volume dela acima de 0. */
  function applyDuck(): void {
    const speaking = playing && !waiting && settings.voiceVolume > 0;
    ambience.duck(speaking);
    music?.setDucked(speaking);
  }

  // ---------------------------------------------------------------- música (M1)

  /** A leitura parou (pausa ou fim): a música pausa na aba dela, ou fica muda (plano B, avisado uma vez). */
  function holdMusic(): void {
    if (!music || musicHeld) return;
    musicHeld = true;
    renderMusic();
    void music.pause().then((path) => {
      if (destroyed || path !== 'mute' || musicMuteHinted || !musicHeld) return;
      musicMuteHinted = true;
      notice(MUSIC_MUTE_HINT);
    }).catch(() => {});
  }

  /** A leitura voltou: a música volta com ela. */
  function releaseMusic(): void {
    if (!music || !musicHeld) return;
    musicHeld = false;
    renderMusic();
    void music.resume().catch(() => {});
  }

  /** `initial`: o estado que a Music já tinha na montagem (sem aviso: não é uma mudança que a pessoa viu). */
  function onMusicState(state: MusicState, initial = false): void {
    if (destroyed) return;
    // Conexão nova começa tocando (decisão de 09/12), mesmo com a leitura parada; e ganha a dica de novo.
    if (state.state === 'connecting') {
      musicHeld = false;
      musicMuteHinted = false;
    }
    const wasGone = musicState.state === 'disconnected' && !initial;
    clearMusicGone();
    musicGoneSeen = false;
    musicState = state;
    renderMusic();
    renderSounds();
    if (state.state === 'disconnected') {
      // Uma vez pelo aviso (role=status), para quem está com a gaveta fechada; na aba Som, o texto fica 6 s.
      if (!initial && !wasGone) notice(MUSIC_GONE_TEXT);
      if (drawerTab === 'sound') showMusicGone();
    }
  }

  /** O "foi fechada" está à vista: some depois de MUSIC_GONE_MS. */
  function showMusicGone(): void {
    clearMusicGone();
    musicGoneSeen = true;
    musicGoneTimer = setTimeout(() => {
      musicGoneTimer = null;
      forgetMusicGone();
    }, MUSIC_GONE_MS);
  }

  function clearMusicGone(): void {
    if (musicGoneTimer !== null) clearTimeout(musicGoneTimer);
    musicGoneTimer = null;
  }

  /** O "foi fechada ou mudou de site" já foi visto: volta ao texto de como conectar. */
  function forgetMusicGone(): void {
    clearMusicGone();
    musicGoneSeen = false;
    if (musicState.state !== 'disconnected') return;
    musicState = { state: 'idle', title: musicState.title, origin: musicState.origin };
    renderMusic();
  }

  /** O cartão (conectando, conectada) ou a linha de texto (sem música, fechada, erro). */
  function renderMusic(): void {
    const st = musicState.state;
    const live = st === 'connected' || st === 'connecting';
    // O cartão some por um estado de fora (aba fechada, erro): o foco que estava nele vai para a aba Som.
    const active = activeElement();
    if (!live && !musicCard.hidden && active && musicCard.contains(active) && typeof tabBtns.sound.focus === 'function') {
      tabBtns.sound.focus();
    }
    musicCard.hidden = !live;
    musicText.hidden = live;
    if (live) {
      const src = musicSource(musicState);
      musicSiteEl.textContent = src.site;
      musicTitleEl.textContent = src.title;
      // Conectada, o título vai na linha "♪ título · artista" embaixo (a da faixa, ou o da aba sem ela).
      musicTitleEl.hidden = src.title === '' || st === 'connected';
      musicSrcEl.setAttribute('title', src.title ? `${src.site} — ${src.title}` : src.site);
      musicStateEl.textContent = musicStateText(st, music?.nowPlaying ?? null, musicHeld);
    } else {
      musicText.textContent = st === 'disconnected' ? MUSIC_GONE_TEXT
        : st === 'error' ? musicState.message || MUSIC_IDLE_TEXT
        : MUSIC_IDLE_TEXT;
    }
    renderMusicNow();
  }

  /**
   * O controle da música (M3), no cartão e na ilha: só com música conectada. A linha "título · artista", o ⏯
   * com o rótulo do que vai fazer, e ⏮ ⏭ conforme o player deixa.
   */
  function renderMusicNow(): void {
    const connected = musicState.state === 'connected';
    const now = connected ? (music?.nowPlaying ?? null) : null;
    const text = nowPlayingText(now, musicSource(musicState).site);
    musicNowEl.hidden = !connected;
    musicControls.hidden = !connected;
    // A ilha some com o foco nela (desconectou): o foco vai para a raiz, e o Espaço continua pausando a leitura.
    const active = activeElement();
    if (!connected && !musicWrap.hidden && active && musicWrap.contains(active) && typeof root.focus === 'function') {
      root.focus({ preventScroll: true });
    }
    musicWrap.hidden = !connected;
    root.classList.toggle('ut-has-music', connected);
    musicNowText.textContent = text;
    musicNowEl.setAttribute('title', text);
    islMusicText.textContent = text;
    islMusicNow.setAttribute('title', text);
    const action = playPauseAction(now);
    for (const b of [cardMusicBtns, islMusicBtns]) {
      b.toggle.setAttribute('aria-label', MUSIC_BUTTON_LABELS[action]);
      b.toggle.setAttribute('title', MUSIC_BUTTON_LABELS[action]);
      setIcon(b.toggleIcon, action === 'play' ? 'play' : 'pausa');
      setMusicDisabled(b.prev, !now?.can.previous);
      setMusicDisabled(b.next, !now?.can.next);
    }
    refreshCompact();
  }

  function setMusicDisabled(b: HTMLButtonElement, off: boolean): void {
    if (off) b.setAttribute('aria-disabled', 'true');
    else b.removeAttribute('aria-disabled');
  }

  /** A Music avisou o que toca. A pausa que deixou de ser da leitura (a pessoa assumiu) não segura mais nada. */
  function onNowPlaying(now: MusicNowPlaying | null): void {
    if (destroyed) return;
    if (now && musicHeld && now.hold !== 'reading') musicHeld = false;
    renderMusic();
  }

  /**
   * O ⏮ ⏯ ⏭ da pessoa. Play e pausa por aqui são da pessoa: a leitura não segura mais a música (o play da
   * leitura não retoma a pausa dela, e o play daqui toca com a leitura parada). O clique é gesto: retoma a saída
   * de áudio, se o Chrome a suspendeu.
   */
  function musicControl(action: MusicControlAction): void {
    if (!music || destroyed || musicState.state !== 'connected') return;
    try {
      out.ensure();
    } catch {
      // sem Web Audio (testes no Node)
    }
    if (action === 'play' || action === 'pause') musicHeld = false;
    void music.control(action).then((r: MusicControlResult) => {
      if (destroyed || r === 'ok') return;
      notice(r === 'failed' ? MUSIC_CONTROL_FAILED : MUSIC_CONTROL_UNSUPPORTED);
    }).catch(() => {});
    renderMusic();
  }

  /** O Ambience mudou o estado de carga de um som: guarda, redesenha e, se não carregou, avisa. */
  function showSoundStatus(id: SoundId, status: SoundStatus): void {
    if (destroyed) return;
    soundStatus[id] = status;
    renderSounds();
    // O aviso é só do som escolhido: o erro de um que a pessoa já trocou fica no "indisponível" do bloco.
    if (status === 'error' && id === settings.sound) notice(`Não consegui carregar o som ${soundName(id)}.`);
  }

  /** Carregando (aria-busy + ponto), indisponível (texto no bloco) e o botão da ilha. */
  function renderSounds(): void {
    for (const t of soundToggles) {
      if (soundStatus[t.id] === 'loading') t.b.setAttribute('aria-busy', 'true');
      else t.b.removeAttribute('aria-busy');
      t.state.textContent = soundStatus[t.id] === 'error' ? 'indisponível' : '';
    }
    const withMusic = musicState.state === 'connected';
    soundText.textContent = soundShort(settings.sound, soundStatus, withMusic);
    soundBtn.setAttribute('aria-label', `Som de fundo: ${soundSummary(settings.sound, soundStatus, withMusic)}`);
    const playingId = settings.sound && soundStatus[settings.sound] !== 'error' ? settings.sound : null;
    setIcon(soundIcon, playingId ?? (withMusic ? 'nota' : 'som'));
    soundBtn.classList.toggle('on', playingId !== null || withMusic);
  }

  // ---------------------------------------------------------------- aparência e preferências

  function update(patch: Partial<Settings>, recenter = false): void {
    if (destroyed) return;
    Object.assign(settings, patch);
    applySettings();
    saveSettings(settings);
    if (recenter) scheduleScroll(true, false);
  }

  function applySettings(): void {
    const theme = THEMES[settings.theme];
    for (const v of THEME_VARS) root.style.setProperty(v, theme.vars[v]);
    root.style.setProperty('color-scheme', theme.scheme);
    root.style.setProperty('--font', FONTS[settings.font].stack);
    root.style.setProperty('--size', `${settings.size}px`);
    root.style.setProperty('--lh', String(settings.lineHeight));
    root.style.setProperty('--width', `${settings.width}px`);
    root.classList.toggle('ut-focus', settings.focus);
    root.classList.toggle('ut-glass', settings.panel === 'glass');

    for (const b of themeBtns) b.setAttribute('aria-pressed', String(b.dataset.id === settings.theme));
    for (const b of panelBtns) b.setAttribute('aria-pressed', String(b.dataset.id === settings.panel));
    for (const b of fontBtns) b.setAttribute('aria-pressed', String(b.dataset.id === settings.font));
    focusSwitch.setAttribute('aria-checked', String(settings.focus));
    for (const { r, b } of rateBtns) b.setAttribute('aria-pressed', String(r === settings.rate));
    rateText.textContent = formatRate(settings.rate);
    rateBtn.setAttribute('aria-label', `Velocidade: ${formatRate(settings.rate)}`);
    for (const { id, b } of soundToggles) b.setAttribute('aria-pressed', String(id === settings.sound));
    voiceVolumeRange.show(settings.voiceVolume);
    soundVolumeRange.show(settings.soundVolume);
    musicVolumeRange.show(settings.musicVolume);
    sizeRange.show(settings.size);
    lhRange.show(settings.lineHeight);
    widthRange.show(settings.width);
    renderSounds();
    updateProgress();
    view.applySettings?.(settings);
  }

  function showWord(i: number): boolean {
    if (!model.words[i]) return false;
    current = i;
    return highlight.show(i);
  }

  function setRing(c: SVGElement, frac: number): void {
    const p = Math.round(Math.min(1, Math.max(0, frac)) * 1000) / 10;
    c.setAttribute('stroke-dasharray', `${p} 100`);
    // Com 0 a ponta redonda desenharia um ponto: some.
    c.setAttribute('visibility', p > 0 ? 'visible' : 'hidden');
  }

  function updateProgress(): void {
    const text = statusText(model, current, settings.rate, ended, labelAt(current, ended));
    statusEl.textContent = text;
    const frac = ended ? 1 : wordFraction(current, total);
    fill.style.setProperty('width', `${(frac * 100).toFixed(3)}%`);
    // O valor do slider só anda com o painel aberto: fechado, o leitor de tela não o ouve a cada palavra.
    if (openPop === 'progress') updateSliderValue(text);
    const lines = islandProgress(model, current, settings.rate, ended, labelAt(current, ended));
    islandTop.textContent = lines.top;
    islandBottom.textContent = lines.bottom;
    progressBtn.setAttribute('aria-label', progressButtonLabel(lines, text));
    setRing(smallRing.fill, frac);
    setRing(bigRing.fill, frac);
  }

  function updateSliderValue(text = statusText(model, current, settings.rate, ended, labelAt(current, ended))): void {
    progress.setAttribute('aria-valuenow', String(ended ? Math.max(0, total - 1) : current));
    progress.setAttribute('aria-valuetext', text);
  }

  function updatePlay(isPlaying: boolean): void {
    const label = isPlaying ? 'Pausar (Espaço)' : 'Ouvir (Espaço)';
    playBtn.setAttribute('aria-label', label);
    playBtn.setAttribute('title', label);
    setIcon(playIcon, isPlaying ? 'pausa' : 'play');
    root.classList.toggle('ut-playing', isPlaying);
    playing = isPlaying;
    refreshCompact();
  }

  // ---------------------------------------------------------------- ilhas: painéis, compacto, salto

  /** Como o painel foi aberto: pelo teclado o foco vai a um controle; pelo mouse, ao painel. */
  type OpenedBy = 'keyboard' | 'pointer';
  /** Clique de teclado (Enter/Espaço) chega com `detail` 0. */
  const openedBy = (e: Event): OpenedBy => ((e as MouseEvent).detail === 0 ? 'keyboard' : 'pointer');
  const pops: Record<PopId, { panel: HTMLElement; opener: HTMLButtonElement; focusTarget: (by: OpenedBy) => HTMLElement }> = {
    progress: { panel: progressPop, opener: progressBtn, focusTarget: (by) => (by === 'keyboard' ? progress : progressPop) },
    rate: { panel: ratePop, opener: rateBtn, focusTarget: () => rateBtns.find((x) => x.r === settings.rate)?.b ?? rateBtns[0].b },
  };
  const POP_IDS: readonly PopId[] = ['progress', 'rate'];

  /**
   * Abre um painel de ilha (fechando o que estiver aberto) ou fecha (null). A gaveta de ajustes fica: ela
   * mora ao lado das ilhas, não em cima delas. Ao abrir, o foco vai para o painel; ao fechar, volta ao botão
   * que o abriu se `returnFocus` ou se o foco estava dentro do painel.
   */
  function setPop(id: PopId | null, returnFocus = false, by: OpenedBy = 'keyboard'): void {
    const prev = openPop;
    if (prev === id) return;
    const active = activeElement();
    const focusWasInside = !!prev && !!active && pops[prev].panel.contains(active);
    openPop = id;
    for (const k of POP_IDS) {
      pops[k].panel.hidden = k !== id;
      pops[k].opener.setAttribute('aria-expanded', String(k === id));
    }
    if (id === 'progress') updateSliderValue(); // uma vez ao abrir; depois, a cada palavra só com ele aberto
    refreshCompact();
    if (id) {
      const t = pops[id].focusTarget(by);
      if (typeof t.focus === 'function') t.focus();
    } else if (prev && (returnFocus || focusWasInside)) {
      const o = pops[prev].opener;
      if (typeof o.focus === 'function') o.focus();
    }
  }
  /** Clique no botão de um painel. */
  const togglePop = (id: PopId, e?: Event): void => {
    setPop(openPop === id ? null : id, true, e ? openedBy(e) : 'pointer');
  };

  function setCompact(on: boolean): void {
    if (compact === on) return;
    compact = on;
    root.classList.toggle('ut-compact', on);
    if (on) {
      // Foco deixado pelo mouse num botão que some (o de teclado nem deixa compactar): vai para a raiz,
      // senão o Espaço acionaria o botão invisível em vez de pausar.
      const a = activeElement();
      if (a && (leftWrap.contains(a) || rightWrap.contains(a) || musicWrap.contains(a) || a.classList?.contains('ut-tbtn'))) {
        if (typeof root.focus === 'function') root.focus({ preventScroll: true });
      }
    }
  }

  function clearCompactTimer(): void {
    if (compactTimer !== null) clearTimeout(compactTimer);
    compactTimer = null;
  }

  function compactInput(): CompactInput {
    return { playing, pointerNear, focusInside: focusInDock, panelOpen: openPop !== null, message: jumpTimer !== null };
  }

  /** Recalcula o compacto: qualquer motivo para mostrar tudo mostra na hora; compactar espera 2,5 s. */
  function refreshCompact(): void {
    if (destroyed) return;
    if (!canCompact(compactInput())) {
      clearCompactTimer();
      setCompact(false);
      return;
    }
    if (compact || compactTimer !== null) return;
    compactTimer = setTimeout(() => {
      compactTimer = null;
      if (!destroyed && canCompact(compactInput())) setCompact(true);
    }, COMPACT_DELAY_MS);
  }

  function onPointer(e: PointerEvent): void {
    if (destroyed) return;
    lastInput = 'pointer';
    const r = typeof root.getBoundingClientRect === 'function' ? root.getBoundingClientRect() : null;
    const bottom = r && r.height > 0 ? r.bottom : (win.innerHeight || 0);
    const near = isPointerNear(e.clientY, bottom);
    if (near === pointerNear) return;
    pointerNear = near;
    refreshCompact();
  }
  const onPointerLeave = (): void => {
    if (destroyed || !pointerNear) return;
    pointerNear = false;
    refreshCompact();
  };

  /** Foco de teclado (o anel de foco aparece), não o que o clique do mouse deixa no botão. */
  function keyboardFocus(t: Element): boolean {
    try {
      return t.matches(':focus-visible');
    } catch {
      return lastInput === 'keyboard';
    }
  }
  const onDockFocusIn = (e: Event): void => {
    const t = e.target as Element | null;
    focusInDock = !!t && t.nodeType === 1 && keyboardFocus(t);
    refreshCompact();
  };
  const onDockFocusOut = (e: Event): void => {
    const next = (e as FocusEvent).relatedTarget as Node | null;
    // O foco saiu do painel aberto (e do botão dele) para outro lugar nosso: o painel fecha, sem puxar o foco.
    if (openPop && next) {
      const { panel, opener } = pops[openPop];
      if (!panel.contains(next) && !opener.contains(next)) setPop(null);
    }
    if (next && dock.contains(next)) return;
    focusInDock = false;
    refreshCompact();
  };

  /** Clique fora do painel aberto (e fora do botão dele) fecha o painel. */
  const onRootPointerDown = (e: Event): void => {
    if (destroyed || !openPop) return;
    const t = e.target as Node | null;
    const { panel, opener } = pops[openPop];
    if (t && (panel.contains(t) || opener.contains(t))) return;
    setPop(null);
  };

  /** "Voltou para “palavra”" na ilha da esquerda por 2 s, lido em aria-live polite. */
  function showJump(from: number, to: number): void {
    const quoted = `“${wordText(model, to)}”`;
    const text = jumpMessage(from, to, wordText(model, to));
    // A regra (voltou/pulou) é a do jumpMessage; a palavra citada no fim ganha a cor do acento.
    jumpEl.replaceChildren(icon(doc, to > from ? 'pulou' : 'voltou'),
      el(doc, 'span', null, text.slice(0, text.length - quoted.length), el(doc, 'span', { class: 'ut-jump-word' }, quoted)));
    leftWrap.classList.add('ut-jumping');
    if (jumpTimer !== null) clearTimeout(jumpTimer);
    jumpTimer = setTimeout(() => {
      jumpTimer = null;
      if (destroyed) return;
      jumpEl.replaceChildren();
      leftWrap.classList.remove('ut-jumping');
      refreshCompact();
    }, JUMP_MESSAGE_MS);
    refreshCompact(); // a mensagem precisa da ilha à vista
  }

  // ---------------------------------------------------------------- rolagem automática

  /** Salto explícito da pessoa: rola sempre, mesmo com a rolagem dela em curso. */
  function explicitJump(): void {
    userScrollUntil = 0;
    forceNextScroll = true;
    setDetached(false);
  }

  /** A tela para (ou volta a) seguir a leitura na superfície 'detach'; o botão de voltar aparece junto. */
  function setDetached(on: boolean): void {
    if (!detachOnScroll || detached === on || destroyed) return;
    detached = on;
    if (!returnBtn) return;
    // O botão some com o foco nele (voltou): o foco vai para a raiz, e o Espaço continua sendo da leitura.
    if (!on && activeElement() === returnBtn && typeof root.focus === 'function') root.focus({ preventScroll: true });
    returnBtn.hidden = !on;
  }

  function followScroll(blockChanged: boolean, smooth: boolean): void {
    const force = forceNextScroll;
    forceNextScroll = false;
    if (!force && (detached || Date.now() < userScrollUntil)) return;
    scheduleScroll(blockChanged || force, smooth);
  }

  /** Centraliza depois do layout (o tamanho do bloco muda com a classe .on no modo foco). */
  function scheduleScroll(block: boolean, smooth: boolean): void {
    scrollBlock = scrollBlock || block;
    scrollSmooth = scrollSmooth && smooth;
    if (scrollScheduled) return;
    scrollScheduled = true;
    raf(() => {
      const b = scrollBlock;
      const s = scrollSmooth;
      scrollScheduled = false;
      scrollBlock = false;
      scrollSmooth = true;
      if (!destroyed) doScroll(b, s);
    });
  }

  function doScroll(block: boolean, smooth: boolean): void {
    if (typeof scroller.scrollTo !== 'function' || typeof scroller.getBoundingClientRect !== 'function') return;
    const h = scroller.clientHeight;
    if (!h) return;
    const cr = scroller.getBoundingClientRect();
    const behavior: ScrollBehavior = smooth && !reducedMotion ? 'smooth' : 'auto';
    const center = (r: DOMRect): void => {
      const top = scroller.scrollTop + (r.top - cr.top) - (h - r.height) / 2;
      scroller.scrollTo({ top: Math.max(0, top), behavior });
    };
    const br = block && highlight.block >= 0 ? view.blockRect(highlight.block) : null;
    if (br && br.height <= 0.6 * h) return center(br);
    const wr = view.wordRect(current);
    if (!wr) return;
    if (!block && wordInView(wr.top - cr.top, wr.bottom - cr.top, h, coveredByIslands(cr))) return;
    center(wr);
  }

  /** Quanto as ilhas cobrem da área de rolagem, de baixo para cima (medido; sem layout, a folga do CSS). */
  function coveredByIslands(cr: DOMRect): number {
    const dr = typeof dock.getBoundingClientRect === 'function' ? dock.getBoundingClientRect() : null;
    if (!dr || dr.height <= 0) return ISLAND_CLEARANCE_PX;
    return Math.max(0, cr.bottom - dr.top) + 12; // 12 px de respiro acima das ilhas
  }

  const suspendAutoScroll = (): void => {
    if (detachOnScroll) setDetached(true);
    else userScrollUntil = Date.now() + USER_SCROLL_PAUSE_MS;
  };
  scroller.addEventListener('wheel', suspendAutoScroll, { passive: true });
  scroller.addEventListener('touchmove', suspendAutoScroll, { passive: true });
  // Na superfície 'detach', arrastar a barra de rolagem também é rolar à mão (o clique cai na própria área).
  if (detachOnScroll) {
    scroller.addEventListener('pointerdown', (e) => {
      if (e.target === scroller) suspendAutoScroll();
    });
  }
  returnBtn?.addEventListener('click', () => {
    explicitJump();
    scheduleScroll(true, true);
  });

  // ---------------------------------------------------------------- ações

  /**
   * A voz vem antes do som: narrator.toggle() primeiro (a fala começa sem esperar o AudioContext) e só
   * então ensureAudio(), ainda síncrono dentro do gesto.
   */
  function togglePlay(): void {
    if (!narrator.playing) explicitJump();
    narrator.toggle();
    ensureAudio();
  }

  function jump(fn: () => void): void {
    explicitJump();
    fn();
  }

  interface DrawerOptions {
    /** O botão que pediu ("Aa" ou o do som): ao fechar com o foco dentro, ele volta para lá. */
    opener?: HTMLElement | null;
    /** Foco ao abrir ou trocar (padrão). A gaveta restaurada na montagem não puxa o foco. */
    focus?: boolean;
    /**
     * Quem abriu: pelo teclado (padrão) o foco vai à aba; pelo mouse, à própria gaveta (tabindex -1), e o
     * Espaço e as setas seguem comandando a leitura.
     */
    by?: OpenedBy;
    /** Grava a aba (ou null) em Settings (padrão). A restauração da montagem não grava. */
    persist?: boolean;
    /** Desliza ao abrir (padrão). A restauração da montagem já entra aberta. */
    slide?: boolean;
  }

  /** O botão de cada aba (o do som some abaixo de 420 px: aí, o "Aa", que está sempre à vista). */
  function openerFor(tab: DrawerTab): HTMLElement {
    const visible = (soundBtn as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility?.() !== false;
    return tab === 'sound' && visible ? soundBtn : lookBtn;
  }

  /**
   * Abre a gaveta de ajustes na aba `tab` (fechando o painel de ilha que estiver aberto), troca de aba, ou
   * fecha (null). Ao abrir ou trocar, o foco vai para a aba ativa (teclado) ou para a gaveta (mouse); ao
   * fechar com o foco dentro, volta ao botão que abriu, ou à raiz se as ilhas estão compactas (o botão está
   * invisível). Não fecha com clique fora nem com o foco saindo: a pessoa mexe e olha o texto.
   */
  function setDrawer(tab: DrawerTab | null, opts: DrawerOptions = {}): void {
    if (destroyed) return;
    const prev = drawerTab;
    if (tab !== null) setPop(null); // o Esc fecha um por vez, e o painel da ilha some com o foco indo para a aba
    const active = activeElement();
    const hadFocusInside = !!active && inDrawer(active);
    if (opts.opener) drawerOpener = opts.opener;
    drawerTab = tab;
    lookPanel.hidden = tab !== 'look';
    soundPanel.hidden = tab !== 'sound';
    // A aba Som abrindo: o "foi fechada" que já esteve à vista sai; o que ainda não foi visto aparece e arma os 6 s.
    let revealMusic = false;
    if (tab === 'sound' && prev !== 'sound' && musicState.state === 'disconnected') {
      if (musicGoneSeen) forgetMusicGone();
      else {
        showMusicGone();
        revealMusic = true;
      }
    }
    if (tab !== null) {
      for (const t of DRAWER_TABS) {
        tabBtns[t].setAttribute('aria-selected', String(t === tab));
        tabBtns[t].setAttribute('tabindex', t === tab ? '0' : '-1');
      }
    }
    // aria-expanded diz "gaveta aberta" nos dois botões (os dois a controlam); qual aba está aberta é a classe
    // ut-tab-open, que acende o botão daquela aba.
    lookBtn.setAttribute('aria-expanded', String(tab !== null));
    soundBtn.setAttribute('aria-expanded', String(tab !== null));
    lookBtn.classList.toggle('ut-tab-open', tab === 'look');
    soundBtn.classList.toggle('ut-tab-open', tab === 'sound');
    if (opts.persist !== false && settings.drawer !== tab) {
      settings.drawer = tab;
      saveDrawer(tab); // só o campo da gaveta: o resto do que está salvo pode ser de outra aba do leitor
    }
    if (tab !== null) {
      if (prev === null) showDrawer(opts.slide !== false);
      // O "foi fechada" fica à vista enquanto os 6 s correm: a seção MÚSICA é a última e pode estar abaixo da
      // dobra do cartão. container 'nearest' (Chrome 140+): só a rolagem do cartão anda, nunca a raiz, que o
      // primeiro quadro do deslize (translateX) empurraria para o lado.
      if (revealMusic && typeof musicGroup.scrollIntoView === 'function') {
        musicGroup.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' } as ScrollIntoViewOptions);
      }
      const to = opts.by === 'pointer' ? drawer : tabBtns[tab];
      // Pelo mouse, o foco vai ao cartão sem rolar nada: no primeiro quadro do deslize ele está 24 px à direita.
      if (opts.focus !== false && typeof to.focus === 'function') to.focus(opts.by === 'pointer' ? { preventScroll: true } : undefined);
    } else if (prev !== null) {
      const back = drawerOpener ?? openerFor(prev);
      drawerOpener = null;
      hideDrawer();
      if (hadFocusInside) {
        const visible = (back as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility?.() !== false;
        // Ilhas compactas: o botão está lá, mas invisível, e o Espaço nele reabriria a gaveta.
        if (compact) {
          if (typeof root.focus === 'function') root.focus({ preventScroll: true });
        } else {
          const to = visible ? back : lookBtn;
          if (typeof to.focus === 'function') to.focus();
        }
      }
    }
  }

  /** O cartão (com o × dentro). */
  function inDrawer(node: Node): boolean {
    return drawer.contains(node);
  }

  /** Deslize curto (DRAWER_SLIDE_MS) da gaveta; null sem animação (prefers-reduced-motion, ou sem Web Animations). */
  function slideDrawer(open: boolean): Animation | null {
    if (reducedMotion || typeof drawer.animate !== 'function') return null;
    const out: Keyframe = { transform: 'translateX(24px)', opacity: 0 };
    const at: Keyframe = { transform: 'none', opacity: 1 };
    // Ao fechar, o último quadro fica (fill) até o hidden: sem ele, a gaveta volta inteira por um quadro.
    return drawer.animate(open ? [out, at] : [at, out], {
      duration: DRAWER_SLIDE_MS, easing: open ? 'ease-out' : 'ease-in', fill: open ? 'none' : 'forwards',
    });
  }

  function showDrawer(slide: boolean): void {
    // Reaberta no meio do deslize de fechar: ela nem chegou a sumir.
    const closing = drawerAnim;
    drawerAnim = null;
    closing?.cancel();
    if (!drawer.hidden) return;
    drawer.hidden = false;
    root.classList.add('ut-drawer-open');
    if (slide) slideDrawer(true);
  }

  /** Some depois do deslize (o cartão está por cima: o texto não reflui). */
  function hideDrawer(): void {
    const anim = slideDrawer(false);
    const done = (): void => {
      drawerAnim = null;
      drawer.hidden = true;
      anim?.cancel(); // já escondida: solta o último quadro do fill, para a próxima abertura partir do zero
      root.classList.remove('ut-drawer-open');
    };
    if (!anim) return done();
    drawerAnim = anim;
    anim.onfinish = () => {
      if (drawerAnim === anim && !destroyed) done();
    };
  }

  /** Botão do som: fechada ou na Aparência, abre (ou troca) para a aba Som; já na Som, fecha. */
  const onSoundBtn = (e: Event): void =>
    setDrawer(drawerTab === 'sound' ? null : 'sound', { opener: soundBtn, by: openedBy(e) });
  /** "Aa": fechada ou na Som, abre (ou troca) para a Aparência; já na Aparência, fecha. */
  const onLookBtn = (e: Event): void =>
    setDrawer(drawerTab === 'look' ? null : 'look', { opener: lookBtn, by: openedBy(e) });

  /** ←/→ circulam pelas abas, Home e End vão às pontas; a aba nova abre e recebe o foco. */
  function onTabKey(e: KeyboardEvent): void {
    if (e.ctrlKey || e.altKey || e.metaKey || drawerTab === null) return;
    const i = DRAWER_TABS.indexOf(drawerTab);
    const n = DRAWER_TABS.length;
    let next: DrawerTab | null = null;
    if (e.key === 'ArrowRight') next = DRAWER_TABS[(i + 1) % n];
    else if (e.key === 'ArrowLeft') next = DRAWER_TABS[(i - 1 + n) % n];
    else if (e.key === 'Home') next = DRAWER_TABS[0];
    else if (e.key === 'End') next = DRAWER_TABS[n - 1];
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    setDrawer(next);
  }

  function notice(message: string): void {
    if (destroyed) return;
    noticeEl.textContent = message;
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      noticeEl.textContent = '';
    }, NOTICE_MS);
  }

  function activeElement(): Element | null {
    return doc.activeElement;
  }

  /** Alvo real da tecla (quem escuta é a window, em captura). */
  function keyTarget(e: KeyboardEvent): Element | null {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const t = (path[0] ?? e.target) as Node | null;
    return t && t.nodeType === 1 ? (t as Element) : null;
  }

  /** Ação da tecla, olhando o alvo real (L9: Espaço em botão, setas num range, campos de texto). */
  function actionFor(e: KeyboardEvent): KeyAction | null {
    const t = keyTarget(e);
    return keyAction(e, t
      ? {
        tag: t.tagName, type: t.getAttribute('type'), role: t.getAttribute('role'), editable: (t as HTMLElement).isContentEditable === true,
        // A ilha da música conta como controle de painel: Espaço e setas nos botões dela não são da leitura.
        inPanel: (t !== drawer && inDrawer(t)) || musicWrap.contains(t),
      }
      : null);
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (destroyed) return;
    lastInput = 'keyboard';
    const action = actionFor(e);
    if (!action) return;
    if (action === 'escape') {
      // Primeiro o painel da ilha, depois a gaveta de ajustes.
      if (openPop) setPop(null); // o foco volta ao botão só se estava dentro do painel
      else if (drawerTab) setDrawer(null);
      else return; // Esc sem nada aberto não é nosso
    } else if (action === 'toggle') {
      if (!e.repeat) togglePlay();
    } else if (action === 'backWord') jump(() => narrator.backWord());
    else if (action === 'forwardWord') jump(() => narrator.forwardWord());
    else if (action === 'backSentence') jump(() => narrator.backSentence());
    else jump(() => narrator.forwardSentence());
    e.preventDefault();
    e.stopPropagation();
  }

  const onPageHide = (): void => {
    if (destroyed) return;
    savePosition(surface.key, ended ? 0 : current);
    void flushPending();
  };
  const onVisibility = (): void => {
    if (doc.visibilityState === 'hidden') onPageHide();
  };

  // ---------------------------------------------------------------- ligações

  lookBtn.addEventListener('click', onLookBtn);
  soundBtn.addEventListener('click', onSoundBtn);
  for (const t of DRAWER_TABS) {
    tabBtns[t].addEventListener('click', () => setDrawer(t));
  }
  tablist.addEventListener('keydown', onTabKey);
  closeBtn.addEventListener('click', () => setDrawer(null));
  progressBtn.addEventListener('click', (e) => togglePop('progress', e));
  rateBtn.addEventListener('click', (e) => togglePop('rate', e));
  root.addEventListener('pointerdown', onRootPointerDown);
  root.addEventListener('pointermove', onPointer);
  root.addEventListener('pointerdown', onPointer);
  root.addEventListener('pointerleave', onPointerLeave);
  dock.addEventListener('focusin', onDockFocusIn);
  dock.addEventListener('focusout', onDockFocusOut);

  for (const b of [cardMusicBtns, islMusicBtns]) {
    b.prev.addEventListener('click', () => {
      if (b.prev.getAttribute('aria-disabled') !== 'true') musicControl('previous');
    });
    b.toggle.addEventListener('click', () => musicControl(playPauseAction(music?.nowPlaying ?? null)));
    b.next.addEventListener('click', () => {
      if (b.next.getAttribute('aria-disabled') !== 'true') musicControl('next');
    });
  }

  playBtn.addEventListener('click', togglePlay);
  backSentenceBtn.addEventListener('click', () => jump(() => narrator.backSentence()));
  backWordBtn.addEventListener('click', () => jump(() => narrator.backWord()));
  forwardWordBtn.addEventListener('click', () => jump(() => narrator.forwardWord()));
  forwardSentenceBtn.addEventListener('click', () => jump(() => narrator.forwardSentence()));

  progress.addEventListener('pointerdown', (e) => {
    if (total === 0 || typeof progress.getBoundingClientRect !== 'function') return;
    const r = progress.getBoundingClientRect();
    if (!r.width) return;
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    e.preventDefault();
    progress.focus();
    jump(() => narrator.jumpTo(fractionToWord(f, total)));
  });
  progress.addEventListener('keydown', (e) => {
    if (total === 0) return;
    let target: number | null = null;
    if (e.key === 'Home') target = 0;
    else if (e.key === 'End') target = total - 1;
    else if (e.key === 'PageDown') target = marks.find((s) => s > current) ?? total - 1;
    else if (e.key === 'PageUp') {
      const before = marks.filter((s) => s < current);
      target = before.length ? before[before.length - 1] : 0;
    }
    if (target === null) return;
    const to = target;
    e.preventDefault();
    e.stopPropagation();
    jump(() => narrator.jumpTo(to));
  });

  // Duplo clique numa palavra: vai para ela e toca. O mousedown repetido não seleciona texto.
  content.addEventListener('mousedown', (e) => {
    if (e.detail > 1) e.preventDefault();
  });
  content.addEventListener('dblclick', (e) => {
    const i = view.wordAt(e);
    if (i === null || !Number.isInteger(i) || i < 0 || i >= total) return;
    e.preventDefault();
    const from = current;
    jump(() => narrator.jumpTo(i, true)); // a voz primeiro, como no play
    ensureAudio(); // síncrono, dentro do gesto
    showJump(from, i);
  });

  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('pagehide', onPageHide);
  doc.addEventListener('visibilitychange', onVisibility);

  const handle: ReaderHandle = {
    /** Idempotente: chamar de novo não tem efeito. */
    destroy() {
      if (destroyed) return;
      destroyed = true;
      savePosition(surface.key, ended ? 0 : current);
      void flushPending();
      if (noticeTimer !== null) clearTimeout(noticeTimer);
      noticeTimer = null;
      clearWaitNotice();
      clearCompactTimer();
      if (jumpTimer !== null) clearTimeout(jumpTimer);
      jumpTimer = null;
      win.removeEventListener('keydown', onKeyDown, true);
      win.removeEventListener('pagehide', onPageHide);
      drawerAnim?.cancel();
      drawerAnim = null;
      doc.removeEventListener('visibilitychange', onVisibility);
      clearMusicGone();
      offMusic?.(); // a captura é do reader-page (ele a encerra no pagehide); a tela só para de ouvir
      offNowPlaying?.();
      view.destroy?.();
      narrator.destroy(); // encerra o Worker da voz neural e para o som já agendado
      ambience.destroy();
      out.destroy(); // fecha o AudioContext (o do fundo e o da voz são o mesmo)
      root.remove();
      uninstallStyles();
    },
  };

  // ---------------------------------------------------------------- vozes (sem travar a montagem)

  // Chegaram as vozes do navegador: o grupo "Do navegador" se preenche e a fachada recebe a voz dele com a
  // MESMA escolha (só a reserva, ou a do navegador escolhida, muda; o motor não é trocado).
  const defaultBrowserOption = (): HTMLOptionElement =>
    el(doc, 'option', { value: voiceValue('browser', null) }, 'Voz padrão do navegador');
  void loadVoices()
    .then((all) => {
      if (destroyed) return;
      const voices = sortVoices(all, model.lang);
      browserVoices = voices;
      voiceByURI.clear();
      if (voices.length === 0) {
        // L11: o play segue com a voz padrão do lang; o aviso só quando é ela que vai falar.
        noBrowserVoice = true;
        browserGroup.replaceChildren(defaultBrowserOption());
        renderVoice();
        if (voiceStatus.state === 'browser') notice(NO_VOICE_NOTICE);
        return;
      }
      browserGroup.replaceChildren(...voices.map((v) => {
        voiceByURI.set(v.voiceURI, v);
        return el(doc, 'option', { value: voiceValue('browser', v.voiceURI) }, v.localService ? v.name : `${v.name} (online)`);
      }));
      renderVoice();
      narrator.setVoice({ choice: settings.voice, browserVoice: reserveVoice() });
    })
    .catch(() => {
      if (destroyed) return;
      browserGroup.replaceChildren(defaultBrowserOption());
      renderVoice();
    });

  // ---------------------------------------------------------------- entra na tela, parado

  applySettings();
  renderVoice();
  onMusicState(musicState, true); // desenha a seção e, se já veio "fechada", arma o tempo dela
  renderSounds();
  host.appendChild(root);
  // O cartão volta como estava, em qualquer largura (ele fica por cima da página).
  if (settings.drawer !== null) setDrawer(settings.drawer, { focus: false, persist: false, slide: false });
  showWord(startAt);
  updateProgress();
  updatePlay(false);
  scheduleScroll(true, false);
  if (typeof root.focus === 'function') root.focus({ preventScroll: true });

  return handle;
}
