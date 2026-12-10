// De onde vem o PDF e como os bytes chegam à página do leitor de PDF (pdf.html).
//
// A CSP das páginas da extensão (e do service worker, que segue a mesma: medido em 10/12/2026) só deixa buscar o
// próprio pacote (connect-src 'self'). Para um PDF da web, quem busca é um script posto na aba do PDF, com o
// activeTab que o clique no ícone (ou o atalho) dá: ele está na origem do PDF, então o fetch é do mesmo site (vai
// com os cookies do site, e sem CORS) e não abre a rede para as páginas da extensão. Os bytes atravessam em
// pedaços de base64 pelo resultado do executeScript, como o artigo atravessa do extract.js.
// O PDF do computador (file://) não dá para ler da aba (o fetch e o XHR do script posto falham); ali a própria
// página busca, com o acesso a arquivos ligado pela pessoa e a permissão file:///* pedida no clique; para isso a
// CSP ganha `file:` no connect-src, que não é rede.
// Sem `chrome` no topo: o background importa as funções puras daqui.

/** Maior PDF que o Undertone abre (bytes). */
export const MAX_PDF_BYTES = 100 * 1024 * 1024;
/** Tamanho de cada pedaço lido da aba (bytes; vira ~5,3 MB de base64). */
export const PDF_CHUNK_BYTES = 4 * 1024 * 1024;
/** Começo do nome da global (no mundo isolado da aba do PDF) onde o script posto guarda os bytes; cada carga põe um UUID depois. */
export const PDF_GLOBAL = '__undertonePdf';
/** Se o leitor sumir no meio da leitura dos pedaços, a aba do PDF apaga os bytes guardados depois disto (ms). */
export const PDF_TAB_TTL_MS = 60_000;
/** A permissão pedida para ler PDF do computador. */
export const FILE_ORIGIN_PATTERN = 'file:///*';

// Textos que a pessoa vê.
export const PDF_ALREADY_OPEN = 'Este PDF já está aberto no Undertone.';
export const PDF_FILE_ACCESS = 'Para ler PDFs do seu computador, ligue “Permitir acesso a URLs de arquivo” na página do Undertone no Chrome.';
export const PDF_FILE_PERMISSION = 'O Undertone precisa da sua permissão para ler arquivos do computador. Abra o Undertone pelo ícone e clique em “Ler este PDF”.';

/** O PDF não chegou: por quê (cada um vira uma mensagem na página). */
export type PdfLoadError = 'tab' | 'network' | 'http' | 'too-big' | 'file';

export class PdfLoadFailure extends Error {
  readonly reason: PdfLoadError;
  constructor(reason: PdfLoadError) {
    super(`pdf: ${reason}`);
    this.reason = reason;
  }
}

// ---------------------------------------------------------------- endereço

function parse(url: unknown): URL | null {
  if (typeof url !== 'string' || url === '' || url.length > 8_192) return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** http, https ou file: o que o leitor de PDF aceita. */
export function isPdfSource(url: unknown): url is string {
  const u = parse(url);
  return !!u && (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'file:');
}

/** O endereço termina em .pdf (no caminho, sem contar a query e o #). */
export function isPdfUrl(url: unknown): boolean {
  const u = parse(url);
  if (!u || !isPdfSource(url)) return false;
  return /\.pdf$/i.test(u.pathname);
}

export function isFileUrl(url: unknown): boolean {
  return parse(url)?.protocol === 'file:';
}

/** O nome do arquivo para a tela: o último trecho do caminho, decodificado ("Relatório anual.pdf"). */
export function pdfFileName(url: string): string {
  const u = parse(url);
  if (!u) return 'PDF';
  const last = u.pathname.split('/').filter(Boolean).pop() ?? '';
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    name = last;
  }
  name = name.replace(/[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim();
  return name.slice(0, 200) || u.host || 'PDF';
}

/** Onde o PDF está: o site (sem "www.") ou "No seu computador". */
export function pdfWhere(url: string): string {
  const u = parse(url);
  if (!u) return '';
  if (u.protocol === 'file:') return 'No seu computador';
  return u.host.replace(/^www\./, '');
}

/** A página do leitor de PDF para `src`, lido da aba `tabId`. */
export function pdfPageUrl(base: string, src: string, tabId: number): string {
  return `${base}?src=${encodeURIComponent(src)}&tab=${tabId}`;
}

/** O inverso de pdfPageUrl, a partir do `location.search`. null se o endereço não serve. */
export function parsePdfPageParams(search: string): { src: string; tabId: number | null } | null {
  const q = new URLSearchParams(search);
  const src = q.get('src') ?? '';
  if (!isPdfSource(src)) return null;
  const raw = q.get('tab');
  const t = raw && /^\d{1,10}$/.test(raw) ? Number(raw) : NaN;
  return { src, tabId: Number.isSafeInteger(t) ? t : null };
}

/** Mesmo documento: iguais sem o #hash. */
export function sameDocument(a: string, b: string): boolean {
  const strip = (s: string): string => {
    const i = s.indexOf('#');
    return i === -1 ? s : s.slice(0, i);
  };
  return strip(a) === strip(b);
}

// ---------------------------------------------------------------- base64

/** Base64 → bytes (Uint8Array.fromBase64 onde houver; senão atob). */
export function fromBase64(b64: string): Uint8Array {
  const U = Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array };
  if (typeof U.fromBase64 === 'function') return U.fromBase64(b64);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- funções postas na aba do PDF
// Serializadas pelo executeScript: só usam os próprios argumentos. Leem e escrevem só propriedade própria da
// global (um <embed name="__undertonePdf..."> do documento não conta). O nome da global é por carga
// (PDF_GLOBAL + um UUID): dois leitores da mesma aba não se atrapalham.

type Scope = Record<string, unknown>;

/**
 * Na aba: confere que ela ainda mostra o PDF, busca de novo o endereço dela (mesmo site, com os cookies), guarda os
 * bytes na global `name` e diz o tamanho. Lê aos poucos e desiste ao passar de `max` bytes. Se o leitor sumir no
 * meio, a global se apaga sozinha depois de `ttl` ms.
 */
export async function fetchInTab(name: string, src: string, max: number, ttl: number): Promise<{ ok: true; size: number } | { ok: false; reason: string }> {
  const scope = globalThis as unknown as Scope;
  delete scope[name];
  const strip = (s: string): string => s.split('#')[0];
  if (strip(location.href) !== strip(src)) return { ok: false, reason: 'tab' };
  let res: Response;
  try {
    res = await fetch(location.href, { credentials: 'include' });
  } catch {
    return { ok: false, reason: 'network' };
  }
  // Uma página no lugar do PDF (link de uso único, sessão que acabou, PDF que veio de um formulário): não é o PDF.
  if (!res.ok || /text\/html/i.test(res.headers.get('content-type') ?? '')) return { ok: false, reason: 'http' };
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return { ok: false, reason: 'too-big' };
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > max) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, reason: 'too-big' };
        }
        parts.push(value);
      }
    } else {
      const all = new Uint8Array(await res.arrayBuffer());
      if (all.length > max) return { ok: false, reason: 'too-big' };
      parts.push(all);
      size = all.length;
    }
  } catch {
    return { ok: false, reason: 'network' };
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  scope[name] = bytes;
  setTimeout(() => {
    if (scope[name] === bytes) delete scope[name];
  }, ttl);
  return { ok: true, size };
}

/**
 * Na aba: o pedaço [start, end) dos bytes guardados, em base64 (null se não há nada guardado). Ao servir o último
 * pedaço, apaga a global.
 */
export function readChunkInTab(name: string, start: number, end: number): string | null {
  const scope = globalThis as unknown as Scope;
  if (!Object.hasOwn(scope, name)) return null;
  const all = scope[name];
  if (!(all instanceof Uint8Array)) return null;
  if (end >= all.length) delete scope[name];
  const part = all.subarray(start, end) as Uint8Array & { toBase64?: () => string };
  if (typeof part.toBase64 === 'function') return part.toBase64();
  let bin = '';
  for (let i = 0; i < part.length; i += 0x8000) bin += String.fromCharCode(...part.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Na aba: apaga os bytes guardados. */
export function forgetInTab(name: string): void {
  delete (globalThis as unknown as Scope)[name];
}

/**
 * A aba mostra um PDF? Pelo tipo do documento, que o script posto na aba lê (o leitor do Chrome mostra o PDF com
 * document.contentType 'application/pdf'): uma página HTML em /x.pdf segue o caminho do artigo. Só quando o script
 * não pode rodar (`contentType` null: file:// sem acesso, por exemplo) vale o endereço terminar em .pdf.
 */
export function tabShowsPdf(url: unknown, contentType: string | null): boolean {
  if (!isPdfSource(url)) return false;
  if (contentType === null) return isPdfUrl(url);
  return contentType === 'application/pdf';
}

// ---------------------------------------------------------------- leitura

/** O que o carregador usa do Chrome (trocável nos testes). */
export interface PdfSourceApi {
  /** chrome.scripting.executeScript numa aba, devolvendo o resultado do quadro principal. */
  run<A extends unknown[], R>(tabId: number, func: (...args: A) => R | Promise<R>, args: A): Promise<R | null>;
  /** fetch da própria página (só para file://). */
  fetch(url: string): Promise<Response>;
}

/** Os bytes do PDF `src`: da aba `tabId` (http/https) ou do disco (file://). Falha com PdfLoadFailure. */
export async function loadPdfBytes(src: string, tabId: number | null, api: PdfSourceApi): Promise<Uint8Array> {
  if (isFileUrl(src)) return readFile(src, api);
  if (tabId === null) throw new PdfLoadFailure('tab');
  const name = PDF_GLOBAL + crypto.randomUUID().replace(/-/g, '');
  let head: Awaited<ReturnType<typeof fetchInTab>> | null;
  try {
    head = await api.run(tabId, fetchInTab, [name, src, MAX_PDF_BYTES, PDF_TAB_TTL_MS]);
  } catch {
    throw new PdfLoadFailure('tab'); // aba fechada, navegou, ou o activeTab acabou
  }
  if (!head) throw new PdfLoadFailure('tab');
  if (!head.ok) {
    const r = head.reason;
    throw new PdfLoadFailure(r === 'network' || r === 'http' || r === 'too-big' ? r : 'tab');
  }
  const out = new Uint8Array(head.size);
  try {
    for (let start = 0; start < head.size; start += PDF_CHUNK_BYTES) {
      const end = Math.min(head.size, start + PDF_CHUNK_BYTES);
      const b64 = await api.run(tabId, readChunkInTab, [name, start, end]);
      if (typeof b64 !== 'string') throw new PdfLoadFailure('tab');
      const part = fromBase64(b64);
      if (part.length !== end - start) throw new PdfLoadFailure('tab');
      out.set(part, start);
    }
  } catch (err) {
    throw err instanceof PdfLoadFailure ? err : new PdfLoadFailure('tab');
  } finally {
    await api.run(tabId, forgetInTab, [name]).catch(() => null);
  }
  return out;
}

/** O PDF do computador, lido pela própria página; qualquer falha da leitura é do arquivo, e não da rede. */
async function readFile(src: string, api: PdfSourceApi): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await api.fetch(src);
  } catch {
    throw new PdfLoadFailure('file');
  }
  if (!res.ok && res.status !== 0) throw new PdfLoadFailure('file');
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_PDF_BYTES) throw new PdfLoadFailure('too-big');
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_PDF_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new PdfLoadFailure('too-big');
        }
        parts.push(value);
      }
    } else {
      const all = new Uint8Array(await res.arrayBuffer());
      if (all.length > MAX_PDF_BYTES) throw new PdfLoadFailure('too-big');
      parts.push(all);
      size = all.length;
    }
  } catch (err) {
    throw err instanceof PdfLoadFailure ? err : new PdfLoadFailure('file');
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  return bytes;
}
