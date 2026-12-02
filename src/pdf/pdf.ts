import { jsPDF } from 'jspdf';
import type { Note, Page } from '../core/model';
import { PAGE_W, uid } from '../core/model';
import { storeBlob } from '../core/db';
import { pdfjs } from '../ink/assets';
import { renderPageCanvas } from '../ink/render';
import { android, desktop, blobToBase64 } from '../core/platform';

/** Turn a PDF file into annotatable pages (each PDF page becomes a page background). */
export async function pdfToPages(file: Blob): Promise<Page[]> {
  const asset = await storeBlob(file.type ? file : new Blob([file], { type: 'application/pdf' }));
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages: Page[] = [];
  for (let i = 0; i < doc.numPages; i++) {
    const p = await doc.getPage(i + 1);
    const vp = p.getViewport({ scale: 1 });
    pages.push({ id: uid(), w: PAGE_W, h: Math.round((PAGE_W * vp.height) / vp.width), template: 'blank', paper: '#ffffff', bg: { asset, page: i }, els: [] });
  }
  await doc.destroy();
  return pages;
}

export interface ExportOpts {
  /** print tapes (true) or reveal everything under them (false) */
  tapes?: boolean;
  quality?: 'standard' | 'high';
  onProgress?: (done: number, total: number) => void;
}

/** Render a note to a PDF. A4 width; each page keeps its own aspect ratio. */
export async function noteToPdf(note: Note, o: ExportOpts = {}): Promise<Blob> {
  const px = o.quality === 'high' ? 2400 : 1600;
  const ptW = 595.28;
  let doc: jsPDF | null = null;
  for (let i = 0; i < note.pages.length; i++) {
    const page = note.pages[i];
    const ptH = (ptW * page.h) / page.w;
    const fmt: [number, number] = [ptW, ptH];
    if (!doc) doc = new jsPDF({ unit: 'pt', format: fmt, orientation: ptH >= ptW ? 'portrait' : 'landscape', compress: true });
    else doc.addPage(fmt, ptH >= ptW ? 'portrait' : 'landscape');
    const c = await renderPageCanvas(page, px, { tapes: o.tapes ?? true });
    doc.addImage(c, 'JPEG', 0, 0, ptW, ptH, undefined, 'FAST');
    c.width = c.height = 0; // free memory on tablets
    o.onProgress?.(i + 1, note.pages.length);
  }
  doc ??= new jsPDF();
  doc.setProperties({ title: note.title, creator: 'Noti' });
  return doc.output('blob');
}

export function safeFileName(title: string) {
  return (title.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'note').slice(0, 120);
}

export async function downloadBlob(blob: Blob, name: string): Promise<string> {
  if (android) {
    android.saveFile(name, blob.type || 'application/pdf', await blobToBase64(blob));
    return 'Downloads/Noti';
  }
  if (desktop) {
    const where = await desktop.savePdf(name, await blob.arrayBuffer());
    return where ?? '';
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  return 'Downloads';
}

/** Share sheet on Android (send to Drive, email, WhatsApp…), download elsewhere. */
export async function shareOrDownload(blob: Blob, name: string) {
  if (android) {
    android.shareFile(name, blob.type || 'application/pdf', await blobToBase64(blob));
    return;
  }
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return;
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return;
    }
  }
  await downloadBlob(blob, name);
}
