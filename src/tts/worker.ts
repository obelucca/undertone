// Entrada do Worker da voz neural (dist/voice-worker.js), criado pelo reader.html com
// `new Worker(chrome.runtime.getURL('voice-worker.js'))`. A aba é crossOriginIsolated (COOP/COEP do
// manifesto), então o ORT roda com threads. Tudo é lido do próprio pacote: nenhuma rede de fora.
import * as ort from 'onnxruntime-web/wasm';
import type { NeuralVoiceId, TtsRequest, TtsResponse } from '../core/types.ts';
import { TtsDispatcher } from './dispatcher.ts';
import type { EngineContext, TtsEngine } from './engine.ts';
import { ORT_DIR } from './files.ts';
import { KittenEngine } from './kitten.ts';
import { PiperEngine } from './piper.ts';

function createEngine(voice: NeuralVoiceId, base: string, threads: number): TtsEngine {
  // Os arquivos vêm só da extensão: base de outra origem é recusada (o connect-src 'self' também barraria).
  if (new URL(base).origin !== self.location.origin) throw new Error('base fora da extensão');
  // O ORT lê o env na primeira sessão; depois disso, mudar threads não vale (um Worker por voz).
  ort.env.wasm.wasmPaths = base + ORT_DIR;
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.proxy = false;
  const ctx: EngineContext = { ort, base, fetch: (url) => fetch(url) };
  if (voice === 'kitten-bella') return new KittenEngine(ctx);
  if (voice === 'piper-kristin') return new PiperEngine(ctx);
  throw new Error(`voz desconhecida: ${String(voice)}`);
}

const dispatcher = new TtsDispatcher({
  createEngine,
  post: (msg: TtsResponse, transfer: Transferable[] = []) => self.postMessage(msg, { transfer }),
  isolated: () => self.crossOriginIsolated === true,
  cores: () => navigator.hardwareConcurrency,
  now: () => performance.now(),
});

self.onmessage = (e: MessageEvent<TtsRequest>) => {
  const msg = e.data;
  if (typeof msg !== 'object' || msg === null || typeof msg.type !== 'string') return;
  dispatcher.handle(msg);
};
