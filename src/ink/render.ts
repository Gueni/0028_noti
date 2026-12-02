import { getStroke } from 'perfect-freehand';
import type { El, Page, ShapeEl, StrokeEl, TextEl, FontKind } from '../core/model';
import { PAPERS, isDarkPaper } from '../core/model';
import { getImage, getPdfPageBitmap, loadImage, renderPdfPage } from './assets';

// ---------- strokes ----------

export function penOptions(el: Pick<StrokeEl, 'pen' | 'size' | 'pr'>, last = true) {
  const sim = !el.pr;
  const base = { size: el.size, smoothing: 0.55, streamline: 0.4, simulatePressure: sim, last };
  switch (el.pen) {
    case 'fountain':
      return { ...base, thinning: 0.65, end: { taper: el.size * 2 } };
    case 'brush':
      return { ...base, thinning: 0.85, streamline: 0.5, start: { taper: el.size * 2 }, end: { taper: el.size * 3 } };
    case 'pencil':
      return { ...base, thinning: 0.3, smoothing: 0.4 };
    case 'marker':
      return { ...base, thinning: 0, simulatePressure: false };
    case 'highlighter':
      return { ...base, thinning: 0, simulatePressure: false, smoothing: 0.7 };
    default:
      return { ...base, thinning: 0.35 };
  }
}

function outlineToPath(pts: number[][]): Path2D {
  const p = new Path2D();
  if (pts.length < 2) return p;
  p.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
    p.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
  }
  p.closePath();
  return p;
}

const pathCache = new WeakMap<StrokeEl, Path2D>();

export function strokePath(el: StrokeEl, live = false): Path2D {
  if (!live) {
    const c = pathCache.get(el);
    if (c) return c;
  }
  const outline = getStroke(el.points, penOptions(el, !live));
  const p = outlineToPath(outline);
  if (!live) pathCache.set(el, p);
  return p;
}

export function strokeAlpha(pen: StrokeEl['pen']) {
  return pen === 'highlighter' ? 0.38 : pen === 'pencil' ? 0.82 : 1;
}

export function drawStroke(ctx: CanvasRenderingContext2D, el: StrokeEl, darkPaper: boolean, live = false) {
  ctx.save();
  ctx.globalAlpha = strokeAlpha(el.pen);
  if (el.pen === 'highlighter' && !darkPaper) ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = el.color;
  ctx.fill(strokePath(el, live));
  ctx.restore();
}

// ---------- shapes ----------

export function drawShape(ctx: CanvasRenderingContext2D, el: ShapeEl) {
  const p = el.pts;
  ctx.save();
  ctx.strokeStyle = el.color;
  ctx.lineWidth = el.size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const path = new Path2D();
  switch (el.kind) {
    case 'line':
    case 'arrow':
      path.moveTo(p[0][0], p[0][1]);
      path.lineTo(p[1][0], p[1][1]);
      if (el.kind === 'arrow') {
        const ang = Math.atan2(p[1][1] - p[0][1], p[1][0] - p[0][0]);
        const L = Math.max(14, el.size * 4);
        for (const s of [-1, 1]) {
          path.moveTo(p[1][0], p[1][1]);
          path.lineTo(p[1][0] - L * Math.cos(ang + s * 0.45), p[1][1] - L * Math.sin(ang + s * 0.45));
        }
      }
      break;
    case 'rect': {
      const [a, b] = p;
      path.rect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      break;
    }
    case 'ellipse': {
      const [a, b] = p;
      path.ellipse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0]) / 2, Math.abs(b[1] - a[1]) / 2, 0, 0, Math.PI * 2);
      break;
    }
    default:
      path.moveTo(p[0][0], p[0][1]);
      for (let i = 1; i < p.length; i++) path.lineTo(p[i][0], p[i][1]);
      path.closePath();
  }
  if (el.fill) {
    ctx.fillStyle = el.fill;
    ctx.fill(path);
  }
  ctx.stroke(path);
  ctx.restore();
}

// ---------- text ----------

export const FONT_FAMILY: Record<FontKind, string> = {
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Noto Serif", "Times New Roman", serif',
  mono: '"Cascadia Code", "Roboto Mono", Consolas, monospace',
  hand: '"Segoe Print", "Bradley Hand", "Comic Sans MS", "Comic Neue", cursive',
};

export const fontCss = (el: Pick<TextEl, 'size' | 'font' | 'bold'>) =>
  `${el.bold ? 'bold ' : ''}${el.size}px ${FONT_FAMILY[el.font]}`;

let measureCtx: CanvasRenderingContext2D | null = null;
const textCache = new WeakMap<TextEl, { lines: string[]; height: number }>();

export function layoutText(el: TextEl) {
  const c = textCache.get(el);
  if (c) return c;
  measureCtx ??= document.createElement('canvas').getContext('2d')!;
  measureCtx.font = fontCss(el);
  const lines: string[] = [];
  for (const para of el.text.split('\n')) {
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const t = line + w;
      if (line && measureCtx.measureText(t).width > el.w) {
        lines.push(line.trimEnd());
        line = w.trimStart();
      } else line = t;
    }
    lines.push(line);
  }
  const r = { lines, height: Math.max(1, lines.length) * el.size * 1.3 };
  textCache.set(el, r);
  return r;
}

export function drawText(ctx: CanvasRenderingContext2D, el: TextEl) {
  const { lines } = layoutText(el);
  ctx.save();
  ctx.font = fontCss(el);
  ctx.fillStyle = el.color;
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, el.x, el.y + i * el.size * 1.3 + el.size * 0.12));
  ctx.restore();
}

// ---------- page background templates ----------

export function drawTemplate(ctx: CanvasRenderingContext2D, page: Page) {
  const { w, h, template } = page;
  const ink = PAPERS.find((p) => p.id === page.paper)?.ink ?? (isDarkPaper(page.paper) ? '#4a4e57' : '#c9d3e0');
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = 1;
  const hlines = (gap: number, top: number, x0 = 0, x1 = w, y1 = h - 40) => {
    ctx.beginPath();
    for (let y = top; y < y1; y += gap) {
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
    }
    ctx.stroke();
  };
  const grid = (gap: number) => {
    ctx.beginPath();
    for (let x = gap; x < w; x += gap) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = gap; y < h; y += gap) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();
  };
  const margin = (x: number) => {
    ctx.save();
    ctx.strokeStyle = isDarkPaper(page.paper) ? '#7a3b45' : '#f2a7b0';
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
    ctx.restore();
  };
  switch (template) {
    case 'lined':
      hlines(36, 110);
      margin(90);
      break;
    case 'narrow':
      hlines(28, 96);
      margin(80);
      break;
    case 'grid':
      grid(25);
      break;
    case 'smallgrid':
      ctx.globalAlpha = 0.55;
      grid(12.5);
      ctx.globalAlpha = 1;
      grid(50);
      break;
    case 'dots':
      for (let x = 25; x < w; x += 25) for (let y = 25; y < h; y += 25) ctx.fillRect(x - 1.2, y - 1.2, 2.4, 2.4);
      break;
    case 'cornell': {
      const sumTop = h - 220;
      hlines(32, 130, 0, w, sumTop);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, 100); ctx.lineTo(w, 100);
      ctx.moveTo(220, 100); ctx.lineTo(220, sumTop);
      ctx.moveTo(0, sumTop); ctx.lineTo(w, sumTop);
      ctx.stroke();
      ctx.font = '600 13px system-ui, sans-serif';
      ctx.fillText('CUES', 16, 118);
      ctx.fillText('NOTES', 236, 118);
      ctx.fillText('SUMMARY', 16, sumTop + 24);
      break;
    }
    case 'todo':
      hlines(44, 110);
      for (let y = 110; y < h - 40; y += 44) ctx.strokeRect(40, y - 30, 20, 20);
      break;
    case 'music':
      ctx.beginPath();
      for (let top = 100; top + 40 < h - 60; top += 96) {
        for (let i = 0; i < 5; i++) {
          ctx.moveTo(60, top + i * 10);
          ctx.lineTo(w - 60, top + i * 10);
        }
      }
      ctx.stroke();
      break;
    case 'isometric': {
      ctx.globalAlpha = 0.8;
      const g = 30, t = Math.tan(Math.PI / 6);
      ctx.beginPath();
      for (let x = 0; x <= w; x += g * Math.cos(Math.PI / 6)) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let c = -w * t; c < h + w * t; c += g) {
        ctx.moveTo(0, c); ctx.lineTo(w, c + w * t);
        ctx.moveTo(0, c); ctx.lineTo(w, c - w * t);
      }
      ctx.stroke();
      break;
    }
  }
  ctx.restore();
}

// ---------- full page ----------

export interface DrawOpts {
  /** device pixels per page unit, picks the PDF background resolution */
  pxPerUnit: number;
  revealed?: Set<string>;
  hidden?: Set<string>;
  /** draw tapes covering content (false in the PDF export when "reveal tapes" is chosen) */
  tapes?: boolean;
}

/** Draws a page with the context already transformed so (0,0) is the page's top-left. */
export function drawPage(ctx: CanvasRenderingContext2D, page: Page, o: DrawOpts, bgOverride?: CanvasImageSource) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, page.w, page.h);
  ctx.clip();
  ctx.fillStyle = page.paper;
  ctx.fillRect(0, 0, page.w, page.h);
  if (page.bg) {
    const bmp = bgOverride ?? getPdfPageBitmap(page.bg.asset, page.bg.page, page.w * o.pxPerUnit);
    if (bmp) ctx.drawImage(bmp, 0, 0, page.w, page.h);
  } else drawTemplate(ctx, page);
  const dark = isDarkPaper(page.paper);
  for (const el of page.els) {
    if (o.hidden?.has(el.id)) continue;
    drawEl(ctx, el, dark, o);
  }
  ctx.restore();
}

export function drawEl(ctx: CanvasRenderingContext2D, el: El, dark: boolean, o: Pick<DrawOpts, 'revealed' | 'tapes'> = {}) {
  switch (el.type) {
    case 'stroke':
      drawStroke(ctx, el, dark);
      break;
    case 'shape':
      drawShape(ctx, el);
      break;
    case 'text':
      drawText(ctx, el);
      break;
    case 'image': {
      const img = getImage(el.asset);
      if (img) ctx.drawImage(img, el.x, el.y, el.w, el.h);
      else {
        ctx.fillStyle = '#8882';
        ctx.fillRect(el.x, el.y, el.w, el.h);
      }
      break;
    }
    case 'tape': {
      if (o.tapes === false) break;
      const open = o.revealed?.has(el.id);
      ctx.save();
      ctx.globalAlpha = open ? 0.18 : 1;
      ctx.fillStyle = el.color;
      roundRect(ctx, el.x, el.y, el.w, el.h, 6);
      ctx.fill();
      if (!open) {
        ctx.globalAlpha = 0.18;
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 6;
        ctx.beginPath();
        for (let x = el.x - el.h; x < el.x + el.w; x += 22) {
          ctx.moveTo(Math.max(x, el.x), el.y + Math.max(0, el.x - x));
          ctx.lineTo(Math.min(x + el.h, el.x + el.w), el.y + el.h - Math.max(0, x + el.h - el.x - el.w));
        }
        ctx.stroke();
      }
      ctx.restore();
      break;
    }
  }
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** Fully loads every asset a page needs, then renders it to a new canvas. */
export async function renderPageCanvas(page: Page, pxWidth: number, opts: { tapes?: boolean } = {}) {
  const s = pxWidth / page.w;
  const c = document.createElement('canvas');
  c.width = Math.round(page.w * s);
  c.height = Math.round(page.h * s);
  const ctx = c.getContext('2d')!;
  await Promise.all(page.els.filter((e) => e.type === 'image').map((e) => loadImage((e as { asset: string }).asset).catch(() => null)));
  let bg: HTMLCanvasElement | undefined;
  if (page.bg) bg = await renderPdfPage(page.bg.asset, page.bg.page, c.width).catch(() => undefined);
  ctx.scale(s, s);
  drawPage(ctx, page, { pxPerUnit: s, tapes: opts.tapes }, bg);
  return c;
}

export async function makeThumb(page: Page): Promise<string> {
  const c = await renderPageCanvas(page, 260);
  return c.toDataURL('image/webp', 0.7);
}
