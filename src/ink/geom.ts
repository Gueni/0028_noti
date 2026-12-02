import type { El, Pt, StrokeEl, TextEl } from '../core/model';
import { uid } from '../core/model';
import { layoutText } from './render';

export interface Box { x: number; y: number; w: number; h: number }

const boundsCache = new WeakMap<El, Box>();

export function elBounds(el: El): Box {
  const c = boundsCache.get(el);
  if (c) return c;
  let b: Box;
  switch (el.type) {
    case 'stroke': {
      b = ptsBox(el.points);
      const pad = el.size / 2 + 1;
      b = { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
      break;
    }
    case 'shape': {
      b = ptsBox(el.pts);
      const pad = el.size / 2 + (el.kind === 'arrow' ? el.size * 3 + 8 : 1);
      b = { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
      break;
    }
    case 'text': {
      const t = layoutText(el);
      b = { x: el.x, y: el.y, w: el.w, h: t.height };
      break;
    }
    default:
      b = { x: el.x, y: el.y, w: el.w, h: el.h };
  }
  boundsCache.set(el, b);
  return b;
}

function ptsBox(pts: ArrayLike<number>[] | ArrayLike<ArrayLike<number>>): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = (pts as ArrayLike<number>[])[i];
    if (p[0] < x0) x0 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[0] > x1) x1 = p[0];
    if (p[1] > y1) y1 = p[1];
  }
  if (x0 === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function unionBox(boxes: Box[]): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function inBox(b: Box, x: number, y: number, pad = 0) {
  return x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad;
}

export function distToSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function polyline(el: El): [number, number][] {
  if (el.type === 'stroke') return el.points.map((p) => [p[0], p[1]]);
  if (el.type === 'shape') {
    const p = el.pts;
    if (el.kind === 'rect') {
      const [a, b] = p;
      return [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]], [a[0], a[1]]];
    }
    if (el.kind === 'ellipse') {
      const [a, b] = p;
      const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2, rx = Math.abs(b[0] - a[0]) / 2, ry = Math.abs(b[1] - a[1]) / 2;
      const out: [number, number][] = [];
      for (let i = 0; i <= 48; i++) {
        const t = (i / 48) * Math.PI * 2;
        out.push([cx + Math.cos(t) * rx, cy + Math.sin(t) * ry]);
      }
      return out;
    }
    if (el.kind === 'triangle' || el.kind === 'polygon') return [...p, p[0]];
    return p;
  }
  return [];
}

/** Does a circle of radius r at (x,y) touch the element? */
export function hitEl(el: El, x: number, y: number, r: number): boolean {
  const b = elBounds(el);
  if (!inBox(b, x, y, r)) return false;
  if (el.type === 'stroke' || el.type === 'shape') {
    if (el.type === 'shape' && el.fill && inBox(b, x, y)) return true;
    const pl = polyline(el);
    const tol = r + el.size / 2;
    if (pl.length === 1) return Math.hypot(pl[0][0] - x, pl[0][1] - y) <= tol;
    for (let i = 1; i < pl.length; i++) {
      if (distToSeg(x, y, pl[i - 1][0], pl[i - 1][1], pl[i][0], pl[i][1]) <= tol) return true;
    }
    return false;
  }
  return true;
}

/**
 * Partial eraser: removes the parts of a stroke inside the eraser circle.
 * Returns null when untouched, else the remaining pieces (possibly none).
 */
export function eraseStroke(el: StrokeEl, x: number, y: number, r: number): StrokeEl[] | null {
  if (!inBox(elBounds(el), x, y, r)) return null;
  const tol = r + el.size / 3;
  const pieces: Pt[][] = [];
  let cur: Pt[] = [];
  let touched = false;
  for (const p of el.points) {
    if (Math.hypot(p[0] - x, p[1] - y) <= tol) {
      touched = true;
      if (cur.length) pieces.push(cur);
      cur = [];
    } else cur.push(p);
  }
  if (cur.length) pieces.push(cur);
  if (!touched) {
    // A fast stroke may have long segments that pass through the circle between points.
    for (let i = 1; i < el.points.length; i++) {
      const a = el.points[i - 1], b = el.points[i];
      if (distToSeg(x, y, a[0], a[1], b[0], b[1]) <= tol) {
        return [
          { ...el, id: uid(), points: el.points.slice(0, i) },
          { ...el, id: uid(), points: el.points.slice(i) },
        ].filter((s) => s.points.length > 1);
      }
    }
    return null;
  }
  return pieces.filter((ps) => ps.length > 1).map((ps) => ({ ...el, id: uid(), points: ps }));
}

export function pointInPoly(x: number, y: number, poly: [number, number][]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Lasso hit: most of an element's sample points fall inside the polygon. */
export function elInPoly(el: El, poly: [number, number][]): boolean {
  let samples: [number, number][];
  if (el.type === 'stroke' || el.type === 'shape') {
    const pl = polyline(el);
    const step = Math.max(1, Math.floor(pl.length / 24));
    samples = pl.filter((_, i) => i % step === 0);
  } else {
    const b = elBounds(el);
    samples = [[b.x + b.w / 2, b.y + b.h / 2], [b.x + 2, b.y + 2], [b.x + b.w - 2, b.y + b.h - 2]];
  }
  if (!samples.length) return false;
  const n = samples.filter(([x, y]) => pointInPoly(x, y, poly)).length;
  return n / samples.length >= 0.6;
}

/** Apply translate + scale about an origin. */
export function transformEl(el: El, ox: number, oy: number, s: number, dx: number, dy: number): El {
  const tx = (x: number) => ox + (x - ox) * s + dx;
  const ty = (y: number) => oy + (y - oy) * s + dy;
  switch (el.type) {
    case 'stroke':
      return { ...el, size: el.size * s, points: el.points.map((p) => [tx(p[0]), ty(p[1]), p[2]] as Pt) };
    case 'shape':
      return { ...el, size: el.size * s, pts: el.pts.map((p) => [tx(p[0]), ty(p[1])] as [number, number]) };
    case 'text':
      return { ...el, x: tx(el.x), y: ty(el.y), w: el.w * s, size: el.size * s } as TextEl;
    default:
      return { ...el, x: tx(el.x), y: ty(el.y), w: el.w * s, h: el.h * s };
  }
}

export function recolor(el: El, color: string): El {
  if (el.type === 'stroke' || el.type === 'shape' || el.type === 'text' || el.type === 'tape') return { ...el, color };
  return el;
}
