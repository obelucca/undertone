import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_PDF_BYTES, PDF_CHUNK_BYTES, PDF_GLOBAL, PdfLoadFailure, fetchInTab, forgetInTab, fromBase64, isFileUrl, isPdfSource,
  isPdfUrl, loadPdfBytes, parsePdfPageParams, pdfFileName, pdfPageUrl, pdfWhere, readChunkInTab, sameDocument, tabShowsPdf,
  type PdfSourceApi,
} from './pdf-source.ts';

test('isPdfUrl: o caminho termina em .pdf (sem query nem #), em http, https e file', () => {
  assert.equal(isPdfUrl('https://example.com/papers/On%20Rain.pdf'), true);
  assert.equal(isPdfUrl('https://example.com/a.PDF?download=1#page=3'), true);
  assert.equal(isPdfUrl('file:///C:/Users/x/Documents/notes.pdf'), true);
  assert.equal(isPdfUrl('https://example.com/view?file=a.pdf'), false);
  assert.equal(isPdfUrl('https://example.com/a.pdf.html'), false);
  assert.equal(isPdfUrl('chrome://settings/a.pdf'), false);
  assert.equal(isPdfUrl(undefined), false);
  assert.equal(isPdfSource('ftp://x/a.pdf'), false);
  assert.equal(isFileUrl('file:///a.pdf'), true);
  assert.equal(isFileUrl('https://a/a.pdf'), false);
});

test('nome do arquivo e onde ele está', () => {
  assert.equal(pdfFileName('https://www.example.com/docs/Relat%C3%B3rio%20anual.pdf?x=1'), 'Relatório anual.pdf');
  assert.equal(pdfFileName('file:///C:/Users/x/My%20notes.pdf'), 'My notes.pdf');
  assert.equal(pdfFileName('https://example.com/'), 'example.com');
  assert.equal(pdfFileName('https://example.com/a%E2%80%AEfdp.exe'), 'a fdp.exe', 'caractere de direção vira espaço');
  assert.equal(pdfFileName('https://example.com/%E0%A4%A'), '%E0%A4%A', 'percent quebrado fica como veio');
  assert.equal(pdfWhere('https://www.example.com/a.pdf'), 'example.com');
  assert.equal(pdfWhere('http://localhost:8765/a.pdf'), 'localhost:8765');
  assert.equal(pdfWhere('file:///C:/a.pdf'), 'No seu computador');
});

test('endereço da página do leitor de PDF: ida e volta', () => {
  const src = 'https://example.com/a b.pdf?x=1&y=2#page=2';
  const url = pdfPageUrl('chrome-extension://id/pdf.html', src, 42);
  assert.equal(url, `chrome-extension://id/pdf.html?src=${encodeURIComponent(src)}&tab=42`);
  assert.deepEqual(parsePdfPageParams(new URL(url).search), { src, tabId: 42 });
  assert.deepEqual(parsePdfPageParams('?src=file%3A%2F%2F%2FC%3A%2Fa.pdf'), { src: 'file:///C:/a.pdf', tabId: null });
  assert.equal(parsePdfPageParams('?src=javascript%3Aalert(1)&tab=1'), null);
  assert.equal(parsePdfPageParams(''), null);
  assert.equal(sameDocument('https://a/x.pdf#page=2', 'https://a/x.pdf'), true);
  assert.equal(sameDocument('https://a/x.pdf?a', 'https://a/x.pdf'), false);
});

test('base64 → bytes', () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 255, 37, 80, 68, 70]);
  assert.deepEqual(fromBase64(Buffer.from(bytes).toString('base64')), bytes);
});

/**
 * Uma aba falsa: executa as funções postas com um globalThis próprio (o mundo isolado), com uma espera entre uma
 * chamada e outra para dois leitores se intercalarem. `bytes` por endereço do PDF.
 */
function fakeTab(bytes: Uint8Array | null | Record<string, Uint8Array>, opts: { failAt?: number; gone?: boolean } = {}): PdfSourceApi & { calls: string[]; names: Set<string>; scope: Record<string, unknown> } {
  const scope: Record<string, unknown> = {};
  const calls: string[] = [];
  const names = new Set<string>();
  let reads = 0;
  return {
    calls,
    names,
    scope,
    async run(_tabId, func, args) {
      if (opts.gone) throw new Error('No tab with id');
      await new Promise((r) => setImmediate(r));
      calls.push(func.name);
      const name = (args as unknown[])[0] as string;
      names.add(name);
      if (func === (fetchInTab as unknown)) {
        const src = (args as unknown[])[1] as string;
        const b = bytes instanceof Uint8Array || bytes === null ? bytes : bytes[src];
        if (!b) return { ok: false, reason: 'network' } as never;
        scope[name] = b;
        return { ok: true, size: b.length } as never;
      }
      if (func === (readChunkInTab as unknown)) {
        if (opts.failAt !== undefined && reads++ === opts.failAt) return null;
        const [, start, end] = args as unknown as [string, number, number];
        const all = scope[name] as Uint8Array;
        return Buffer.from(all.subarray(start, end)).toString('base64') as never;
      }
      delete scope[name];
      return null;
    },
    fetch: async () => {
      throw new Error('sem fetch');
    },
  };
}

test('loadPdfBytes da aba: pedaços de 4 MB remontados na ordem, e a global apagada no fim', async () => {
  const bytes = new Uint8Array(PDF_CHUNK_BYTES * 2 + 123).map((_, i) => (i * 7) & 255);
  const tab = fakeTab(bytes);
  const out = await loadPdfBytes('https://example.com/a.pdf', 3, tab);
  assert.deepEqual(out, bytes);
  assert.deepEqual(tab.calls, ['fetchInTab', 'readChunkInTab', 'readChunkInTab', 'readChunkInTab', 'forgetInTab']);
  assert.equal(tab.names.size, 1, 'a mesma global nas três funções');
  const [name] = tab.names;
  assert.ok(name.startsWith(PDF_GLOBAL) && name.length > PDF_GLOBAL.length, 'nome por carga');
  assert.deepEqual(Object.keys(tab.scope), []);
});

test('loadPdfBytes: dois leitores da mesma aba ao mesmo tempo, cada um com os próprios bytes', async () => {
  const a = new Uint8Array(PDF_CHUNK_BYTES + 10).fill(1);
  const b = new Uint8Array(PDF_CHUNK_BYTES + 20).fill(2);
  const tab = fakeTab({ 'https://e.com/a.pdf': a, 'https://e.com/b.pdf': b });
  const [outA, outB] = await Promise.all([loadPdfBytes('https://e.com/a.pdf', 3, tab), loadPdfBytes('https://e.com/b.pdf', 3, tab)]);
  assert.deepEqual(outA, a);
  assert.deepEqual(outB, b);
  assert.equal(tab.names.size, 2);
  assert.deepEqual(Object.keys(tab.scope), []);
});

test('loadPdfBytes: aba fechada, rede, pedaço perdido e sem aba viram PdfLoadFailure; a global sai mesmo na falha', async () => {
  const reason = async (p: Promise<unknown>): Promise<string> => {
    try {
      await p;
    } catch (err) {
      assert.ok(err instanceof PdfLoadFailure);
      return err.reason;
    }
    return 'ok';
  };
  assert.equal(await reason(loadPdfBytes('https://e.com/a.pdf', 3, fakeTab(new Uint8Array(10), { gone: true }))), 'tab');
  assert.equal(await reason(loadPdfBytes('https://e.com/a.pdf', 3, fakeTab(null))), 'network');
  const lost = fakeTab(new Uint8Array(PDF_CHUNK_BYTES + 1), { failAt: 1 });
  assert.equal(await reason(loadPdfBytes('https://e.com/a.pdf', 3, lost)), 'tab');
  assert.equal(lost.calls[lost.calls.length - 1], 'forgetInTab');
  assert.equal(await reason(loadPdfBytes('https://e.com/a.pdf', null, fakeTab(new Uint8Array(1)))), 'tab');
});

/** Corpo em pedaços de `chunk` bytes, `count` vezes (sem content-length); `failAfter` pedaços e dá erro. */
function streamBody(chunk: number, count: number, failAfter?: number): { body: ReadableStream<Uint8Array>; cancelled: () => boolean } {
  const piece = new Uint8Array(chunk);
  let sent = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (failAfter !== undefined && sent === failAfter) c.error(new TypeError('network error'));
      else if (sent++ < count) c.enqueue(piece);
      else c.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return { body, cancelled: () => cancelled };
}

const fileApi = (res: () => Response): PdfSourceApi => ({
  run: async () => {
    throw new Error('não deveria pôr script');
  },
  fetch: async () => res(),
});

const reasonOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof PdfLoadFailure, String(err));
    return err.reason;
  }
  return 'ok';
};

test('loadPdfBytes de file://: grande demais pelo content-length e pela contagem; leitura que falha é do arquivo', async () => {
  const declared = fileApi(() => new Response('x', { headers: { 'content-length': String(MAX_PDF_BYTES + 1) } }));
  assert.equal(await reasonOf(loadPdfBytes('file:///C:/a.pdf', null, declared)), 'too-big');
  const mb = 1024 * 1024;
  const big = streamBody(mb, MAX_PDF_BYTES / mb + 5);
  assert.equal(await reasonOf(loadPdfBytes('file:///C:/a.pdf', null, fileApi(() => new Response(big.body)))), 'too-big');
  assert.equal(big.cancelled(), true, 'parou de ler ao passar do máximo');
  const broken = streamBody(10, 5, 2);
  assert.equal(await reasonOf(loadPdfBytes('file:///C:/a.pdf', null, fileApi(() => new Response(broken.body)))), 'file');
  const ok = streamBody(10, 3);
  assert.equal((await loadPdfBytes('file:///C:/a.pdf', null, fileApi(() => new Response(ok.body)))).length, 30);
});

test('loadPdfBytes de file:// usa o fetch da página', async () => {
  const api: PdfSourceApi = {
    run: async () => {
      throw new Error('não deveria pôr script');
    },
    fetch: async () => new Response(new Uint8Array([37, 80, 68, 70])),
  };
  assert.deepEqual(await loadPdfBytes('file:///C:/a.pdf', null, api), new Uint8Array([37, 80, 68, 70]));
  const fail: PdfSourceApi = { run: api.run, fetch: async () => Promise.reject(new TypeError('Failed to fetch')) };
  await assert.rejects(loadPdfBytes('file:///C:/a.pdf', null, fail), (e: unknown) => e instanceof PdfLoadFailure && e.reason === 'file');
});

test('funções postas na aba: guardam, leem em base64 e apagam a global', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const name = '__undertonePdfTeste';
  const realFetch = globalThis.fetch;
  const hadLocation = 'location' in g;
  g.location = { href: 'https://example.com/a.pdf#page=2' };
  globalThis.fetch = (async () => new Response(new Uint8Array([1, 2, 3, 4, 5]))) as typeof fetch;
  try {
    const ttl = 60_000;
    assert.deepEqual(await fetchInTab(name, 'https://example.com/a.pdf', MAX_PDF_BYTES, 5), { ok: true, size: 5 });
    assert.equal(readChunkInTab(name, 1, 4), Buffer.from([2, 3, 4]).toString('base64'));
    assert.equal(name in g, true, 'pedaço do meio não apaga');
    assert.equal(readChunkInTab(name, 4, 5), Buffer.from([5]).toString('base64'));
    assert.equal(name in g, false, 'o último pedaço apaga a global');
    await fetchInTab(name, 'https://example.com/a.pdf', MAX_PDF_BYTES, 5);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(name in g, false, 'autolimpeza: o leitor sumiu e a global se apagou sozinha');
    assert.deepEqual(await fetchInTab(name, 'https://example.com/a.pdf', MAX_PDF_BYTES, 5), { ok: true, size: 5 });
    assert.deepEqual(await fetchInTab(name, 'https://example.com/b.pdf', MAX_PDF_BYTES, ttl), { ok: false, reason: 'tab' });
    assert.equal(readChunkInTab(name, 0, 1), null, 'a busca recusada apagou o que havia');
    assert.deepEqual(await fetchInTab(name, 'https://example.com/a.pdf', 4, ttl), { ok: false, reason: 'too-big' });
    // Grande demais pelo content-length (sem ler o corpo) e pela contagem (sem content-length).
    globalThis.fetch = (async () => new Response('x', { headers: { 'content-length': '999' } })) as typeof fetch;
    assert.deepEqual(await fetchInTab(name, 'https://example.com/a.pdf', 100, ttl), { ok: false, reason: 'too-big' });
    const big = streamBody(64, 10);
    globalThis.fetch = (async () => new Response(big.body)) as typeof fetch;
    assert.deepEqual(await fetchInTab(name, 'https://example.com/a.pdf', 300, ttl), { ok: false, reason: 'too-big' });
    assert.equal(big.cancelled(), true);
    assert.equal(name in g, false);
    // Uma página no lugar do PDF (link de uso único, sessão vencida) não é o PDF.
    globalThis.fetch = (async () => new Response('<html></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })) as typeof fetch;
    assert.deepEqual(await fetchInTab(name, 'https://example.com/a.pdf', MAX_PDF_BYTES, ttl), { ok: false, reason: 'http' });
    globalThis.fetch = (async () => new Response(streamBody(10, 5, 2).body)) as typeof fetch;
    assert.deepEqual(await fetchInTab(name, 'https://example.com/a.pdf', MAX_PDF_BYTES, ttl), { ok: false, reason: 'network' });
    globalThis.fetch = (async () => new Response(new Uint8Array([1, 2, 3]))) as typeof fetch;
    await fetchInTab(name, 'https://example.com/a.pdf', MAX_PDF_BYTES, 5);
    forgetInTab(name);
    assert.equal(name in g, false);
  } finally {
    globalThis.fetch = realFetch;
    if (!hadLocation) delete g.location;
  }
});

test('tabShowsPdf: o tipo do documento manda; o .pdf do endereço só vale quando o script não roda', () => {
  assert.equal(tabShowsPdf('https://e.com/x.pdf', 'text/html'), false, 'página HTML em /x.pdf é artigo');
  assert.equal(tabShowsPdf('https://e.com/view?id=3', 'application/pdf'), true);
  assert.equal(tabShowsPdf('https://e.com/x.pdf', 'application/pdf'), true);
  assert.equal(tabShowsPdf('file:///C:/a.pdf', null), true, 'file:// sem acesso: vale o endereço');
  assert.equal(tabShowsPdf('https://e.com/page', null), false);
  assert.equal(tabShowsPdf('chrome://settings/a.pdf', 'application/pdf'), false);
});
