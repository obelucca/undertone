import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_PDF_BYTES, PDF_CHUNK_BYTES, PDF_GLOBAL, PdfLoadFailure, fetchInTab, forgetInTab, fromBase64, isFileUrl, isPdfSource,
  isPdfUrl, loadPdfBytes, parsePdfPageParams, pdfFileName, pdfPageUrl, pdfWhere, readChunkInTab, sameDocument, type PdfSourceApi,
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

/** Uma aba falsa: executa as funções postas com um globalThis próprio (o mundo isolado). */
function fakeTab(bytes: Uint8Array | null, opts: { failAt?: number; gone?: boolean } = {}): PdfSourceApi & { calls: string[]; scope: Record<string, unknown> } {
  const scope: Record<string, unknown> = {};
  const calls: string[] = [];
  let reads = 0;
  return {
    calls,
    scope,
    async run(_tabId, func, args) {
      if (opts.gone) throw new Error('No tab with id');
      calls.push(func.name);
      if (func === (fetchInTab as unknown)) {
        if (!bytes) return { ok: false, reason: 'network' } as never;
        scope[PDF_GLOBAL] = bytes;
        return { ok: true, size: bytes.length } as never;
      }
      if (func === (readChunkInTab as unknown)) {
        if (opts.failAt !== undefined && reads++ === opts.failAt) return null;
        const [, start, end] = args as unknown as [string, number, number];
        const all = scope[PDF_GLOBAL] as Uint8Array;
        return Buffer.from(all.subarray(start, end)).toString('base64') as never;
      }
      delete scope[PDF_GLOBAL];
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
  assert.equal(PDF_GLOBAL in tab.scope, false);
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
    assert.deepEqual(await fetchInTab(name, 'https://example.com/a.pdf', MAX_PDF_BYTES), { ok: true, size: 5 });
    assert.equal(readChunkInTab(name, 1, 4), Buffer.from([2, 3, 4]).toString('base64'));
    assert.deepEqual(await fetchInTab(name, 'https://example.com/b.pdf', MAX_PDF_BYTES), { ok: false, reason: 'tab' });
    assert.equal(readChunkInTab(name, 0, 1), null, 'a busca recusada apagou o que havia');
    assert.deepEqual(await fetchInTab(name, 'https://example.com/a.pdf', 4), { ok: false, reason: 'too-big' });
    await fetchInTab(name, 'https://example.com/a.pdf', MAX_PDF_BYTES);
    forgetInTab(name);
    assert.equal(name in g, false);
  } finally {
    globalThis.fetch = realFetch;
    if (!hadLocation) delete g.location;
  }
});
