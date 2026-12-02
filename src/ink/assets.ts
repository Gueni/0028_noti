// Loads and caches images and rendered PDF page backgrounds for drawing.
// The "legacy" build carries polyfills (e.g. Promise.withResolvers) that the tablet's
// Chrome 114 WebView needs; the regular build fails there.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { getAsset } from '../core/db';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
export { pdfjs };

const images = new Map<string, HTMLImageElement | 'loading' | 'error'>();
const pdfDocs = new Map<string, Promise<pdfjs.PDFDocumentProxy>>();
const pdfPages = new Map<string, HTMLCanvasElement | 'loading' | 'error'>();
let onReady: () => void = () => {};

/** Called whenever an async asset finishes loading, so the view can redraw. */
export function setAssetReadyHandler(fn: () => void) {
  onReady = fn;
}

export function getImage(asset: string): HTMLImageElement | null {
  const c = images.get(asset);
  if (c instanceof HTMLImageElement) return c;
  if (!c) {
    images.set(asset, 'loading');
    loadImage(asset).then(
      (img) => { images.set(asset, img); onReady(); },
      () => images.set(asset, 'error'),
    );
  }
  return null;
}

export async function loadImage(asset: string): Promise<HTMLImageElement> {
  const c = images.get(asset);
  if (c instanceof HTMLImageElement) return c;
  const a = await getAsset(asset);
  if (!a) throw new Error('missing asset ' + asset);
  const img = new Image();
  img.src = URL.createObjectURL(a.blob);
  await img.decode();
  images.set(asset, img);
  return img;
}

export function getPdfDoc(asset: string) {
  let p = pdfDocs.get(asset);
  if (!p) {
    p = (async () => {
      const a = await getAsset(asset);
      if (!a) throw new Error('missing pdf ' + asset);
      return pdfjs.getDocument({ data: new Uint8Array(await a.blob.arrayBuffer()) }).promise;
    })();
    pdfDocs.set(asset, p);
    p.catch(() => pdfDocs.delete(asset));
  }
  return p;
}

/** Resolution buckets keep the cache small while staying sharp when zoomed. */
function bucket(pxWidth: number) {
  const b = [600, 1200, 2000, 3000];
  return b.find((x) => x >= pxWidth) ?? b[b.length - 1];
}

export async function renderPdfPage(asset: string, page: number, pxWidth: number): Promise<HTMLCanvasElement> {
  const doc = await getPdfDoc(asset);
  const p = await doc.getPage(page + 1);
  const vp1 = p.getViewport({ scale: 1 });
  const vp = p.getViewport({ scale: pxWidth / vp1.width });
  const c = document.createElement('canvas');
  c.width = Math.ceil(vp.width);
  c.height = Math.ceil(vp.height);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  await p.render({ canvasContext: ctx, viewport: vp }).promise;
  return c;
}

/**
 * Best available rendering of a PDF page for an on-screen width. Returns a lower-resolution
 * cached copy (or null) right away and schedules the sharper one.
 */
export function getPdfPageBitmap(asset: string, page: number, pxWidth: number): HTMLCanvasElement | null {
  const want = bucket(pxWidth);
  const key = `${asset}:${page}:${want}`;
  const c = pdfPages.get(key);
  if (c instanceof HTMLCanvasElement) return c;
  if (!c) {
    pdfPages.set(key, 'loading');
    renderPdfPage(asset, page, want).then(
      (cv) => { pdfPages.set(key, cv); trimPdfCache(); onReady(); },
      () => pdfPages.set(key, 'error'),
    );
  }
  for (const b of [3000, 2000, 1200, 600]) {
    const f = pdfPages.get(`${asset}:${page}:${b}`);
    if (f instanceof HTMLCanvasElement) return f;
  }
  return null;
}

function trimPdfCache() {
  // Keep memory bounded on tablets: drop the oldest large renders.
  const keys = [...pdfPages.keys()];
  let big = keys.filter((k) => !k.endsWith(':600'));
  while (big.length > 24) {
    pdfPages.delete(big[0]);
    big = big.slice(1);
  }
}
