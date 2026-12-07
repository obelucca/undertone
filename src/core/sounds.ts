// Os sons de fundo (F6): gravações reais em dist/sounds/<id>.opus (CC0; créditos em sounds/SOUNDS.md)
// e o carregador que as busca e decodifica. Nada de saída de áudio aqui: só bytes → AudioBuffer.
import type { SoundId } from './types.ts';

/** Os sons, na ordem em que aparecem na tela, com o nome mostrado à pessoa. */
export const SOUNDS: readonly { id: SoundId; name: string }[] = [
  { id: 'chuva', name: 'Chuva' },
  { id: 'lareira', name: 'Lareira' },
  { id: 'ondas', name: 'Ondas' },
  { id: 'vento', name: 'Vento' },
  { id: 'riacho', name: 'Riacho' },
  { id: 'floresta', name: 'Floresta' },
];

/**
 * Nível RMS de todos os arquivos, em dBFS: o make_loops.py iguala os seis a −26 dBFS (ver
 * assets/sounds/SOUNDS.md). É a referência da conta de volume em ambience.ts.
 */
export const FILE_RMS_DBFS = -26;

/**
 * Curva do controle "Som ambiente" (F9): o ganho é o quadrado da posição, (v/100)². Até a F8 eram dois
 * controles lineares multiplicados (volume da camada × volume do fundo); um controle só e linear
 * espremeria o uso real: o padrão (ganho 0,33) cairia em 33, e do padrão para baixo o som iria de −10 dB
 * a −∞ em um terço do curso. O quadrado espalha o curso em dB: 100 → 0 dB, 57 → −9,8 dB (o padrão),
 * 30 → −21 dB, 10 → −40 dB.
 */
export function soundVolumeGain(volume: number): number {
  if (!Number.isFinite(volume)) return 0;
  const v = Math.max(0, Math.min(100, volume)) / 100;
  return v * v;
}

/** O inverso da curva, arredondado: a posição inteira (0–100) mais perto da que dá o ganho `gain` (0–1). */
export function soundVolumeForGain(gain: number): number {
  if (!Number.isFinite(gain) || gain <= 0) return 0;
  return Math.min(100, Math.round(100 * Math.sqrt(gain)));
}

/**
 * Ajuste fino de ouvido por som, multiplicando o ganho do som. Os arquivos já saem com o mesmo RMS,
 * então todos começam em 1,0; mexer aqui só se um deles soar mais alto ou mais baixo que os outros.
 */
export const LOUDNESS_TRIM: Record<SoundId, number> = {
  chuva: 1.0,
  lareira: 1.0,
  ondas: 1.0,
  vento: 1.0,
  riacho: 1.0,
  floresta: 1.0,
};

/** Caminho do arquivo dentro do pacote (o build copia assets/sounds/*.opus para dist/sounds/). */
export function soundPath(id: SoundId): string {
  return `sounds/${id}.opus`;
}

/**
 * Taxa em que os arquivos são decodificados, sempre (é a do Opus). O AudioBuffer não pertence a um
 * contexto: o mesmo serve ao AudioContext real, que reamostra se rodar noutra taxa (44,1 kHz, por ex.).
 */
export const DECODE_SAMPLE_RATE = 48000;

export type FetchBytes = (id: SoundId) => Promise<ArrayBuffer>;
export type DecodeAudio = (bytes: ArrayBuffer) => Promise<AudioBuffer>;

/**
 * Busca os bytes no próprio pacote: `chrome-extension://<id>/sounds/<id>.opus`, da mesma origem da
 * reader.html (a CSP das páginas da extensão libera com `connect-src 'self'`).
 */
export const fetchSoundBytes: FetchBytes = async (id) => {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) throw new Error('fora da extensão');
  const res = await fetch(chrome.runtime.getURL(soundPath(id)));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.arrayBuffer();
};

/**
 * Decodificador num OfflineAudioContext (48 kHz, 2 canais), criado na primeira chamada. Não precisa
 * de gesto da pessoa: é o que deixa decodificar antes do play (pré-aquecimento).
 */
export function offlineDecoder(): DecodeAudio {
  let ctx: OfflineAudioContext | null = null;
  return (bytes) => {
    ctx ??= new OfflineAudioContext(2, 1, DECODE_SAMPLE_RATE);
    return ctx.decodeAudioData(bytes);
  };
}

/** idle: nunca pedido · loading: buscando/decodificando · ready: no cache · error: indisponível. */
export type SoundStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface SoundLoaderOptions {
  fetchBytes?: FetchBytes;
  decode?: DecodeAudio;
  /** Chamado a cada mudança de estado de um som. */
  onStatus?: (id: SoundId, status: SoundStatus) => void;
}

/**
 * Busca e decodifica cada som uma vez só e guarda o AudioBuffer. Pedidos repetidos durante a carga
 * esperam a mesma promessa. Erro de rede ou de decodificação nunca rejeita: o som fica `error`
 * (indisponível) e `load()` devolve null. Pedir de novo depois de um erro tenta outra vez.
 */
export class SoundLoader {
  private readonly buffers = new Map<SoundId, AudioBuffer>();
  private readonly pending = new Map<SoundId, Promise<AudioBuffer | null>>();
  private readonly failed = new Set<SoundId>();
  private readonly fetchBytes: FetchBytes;
  private readonly decode: DecodeAudio;
  private readonly onStatus: (id: SoundId, status: SoundStatus) => void;
  private disposed = false;

  constructor(opts: SoundLoaderOptions = {}) {
    this.fetchBytes = opts.fetchBytes ?? fetchSoundBytes;
    this.decode = opts.decode ?? offlineDecoder();
    this.onStatus = opts.onStatus ?? (() => {});
  }

  status(id: SoundId): SoundStatus {
    if (this.buffers.has(id)) return 'ready';
    if (this.pending.has(id)) return 'loading';
    return this.failed.has(id) ? 'error' : 'idle';
  }

  /** O buffer, se já está no cache. */
  get(id: SoundId): AudioBuffer | null {
    return this.buffers.get(id) ?? null;
  }

  load(id: SoundId): Promise<AudioBuffer | null> {
    const cached = this.buffers.get(id);
    if (cached) return Promise.resolve(cached);
    const inFlight = this.pending.get(id);
    if (inFlight) return inFlight;
    if (this.disposed) return Promise.resolve(null);
    this.failed.delete(id);
    const p = this.run(id);
    this.pending.set(id, p);
    this.onStatus(id, 'loading');
    return p;
  }

  /**
   * Solta o buffer de um som já carregado (volta a `idle`; o próximo `load` busca e decodifica de novo).
   * Carga em andamento não é cancelada: quem pediu ainda espera por ela.
   */
  forget(id: SoundId): void {
    if (this.disposed || !this.buffers.delete(id)) return;
    this.onStatus(id, 'idle');
  }

  /** Esquece tudo e ignora as cargas em andamento (fechar o leitor). */
  dispose(): void {
    this.disposed = true;
    this.buffers.clear();
    this.pending.clear();
    this.failed.clear();
  }

  private async run(id: SoundId): Promise<AudioBuffer | null> {
    let buf: AudioBuffer | null;
    try {
      buf = await this.decode(await this.fetchBytes(id));
    } catch {
      buf = null;
    }
    if (this.disposed) return null;
    this.pending.delete(id);
    if (buf) this.buffers.set(id, buf);
    else this.failed.add(id);
    this.onStatus(id, buf ? 'ready' : 'error');
    return buf;
  }
}
