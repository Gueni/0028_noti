// "Draw and hold" shape recognition: turns a rough stroke into a clean line, arrow,
// rectangle, ellipse, triangle or polygon.
import type { Pt, ShapeEl, StrokeEl } from '../core/model';
import { uid } from '../core/model';
import { distToSeg } from './geom';

type P = [number, number];

function simplify(pts: P[], eps: number): P[] {
  if (pts.length < 3) return pts;
  let max = 0, idx = 0;
  const a = pts[0], b = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = distToSeg(pts[i][0], pts[i][1], a[0], a[1], b[0], b[1]);
    if (d > max) { max = d; idx = i; }
  }
  if (max <= eps) return [a, b];
  const l = simplify(pts.slice(0, idx + 1), eps);
  const r = simplify(pts.slice(idx), eps);
  return [...l.slice(0, -1), ...r];
}

const len = (pts: P[]) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);

export function recognize(stroke: StrokeEl): ShapeEl | null {
  const pts: P[] = stroke.points.map((p: Pt) => [p[0], p[1]]);
  if (pts.length < 4) return null;
  const L = len(pts);
  if (L < 20) return null;
  const first = pts[0], last = pts[pts.length - 1];
  const gap = Math.hypot(last[0] - first[0], last[1] - first[1]);
  const base = { id: uid(), type: 'shape' as const, color: stroke.color, size: Math.max(1.5, stroke.size * 0.8), fill: null };

  // Open shapes: straight line (or arrow if there's a hook at the end).
  if (gap > L * 0.25) {
    const simp = simplify(pts, Math.max(6, L * 0.04));
    if (simp.length <= 2 || gap > L * 0.85) return { ...base, kind: 'line', pts: [first, last] };
    // A line with a short "V" flick at the end reads as an arrow.
    const mainEnd = simp[1];
    if (simp.length <= 4 && Math.hypot(mainEnd[0] - first[0], mainEnd[1] - first[1]) > L * 0.55) {
      return { ...base, kind: 'arrow', pts: [first, mainEnd] };
    }
    return null;
  }

  // Closed shapes
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const w = x1 - x0, h = y1 - y0;
  if (w < 10 || h < 10) return null;
  const closed = [...pts, first];
  const simp = simplify(closed, Math.max(8, Math.min(w, h) * 0.12));
  const corners = simp.length - 1; // simplified closed path repeats the first point

  // Ellipse test: how well do points fit the ellipse inscribed in the bounding box?
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = w / 2, ry = h / 2;
  let err = 0;
  for (const [x, y] of pts) err += Math.abs(Math.hypot((x - cx) / rx, (y - cy) / ry) - 1);
  err /= pts.length;

  if (corners === 3) return { ...base, kind: 'triangle', pts: simp.slice(0, 3) };
  if (corners === 4 && err > 0.09) {
    // Axis-aligned enough? Use a clean rectangle, otherwise keep the quadrilateral.
    const quad = simp.slice(0, 4);
    const aligned = quad.every((p, i) => {
      const q = quad[(i + 1) % 4];
      const a = Math.abs(Math.atan2(q[1] - p[1], q[0] - p[0])) % (Math.PI / 2);
      return a < 0.25 || a > Math.PI / 2 - 0.25;
    });
    return aligned ? { ...base, kind: 'rect', pts: [[x0, y0], [x1, y1]] } : { ...base, kind: 'polygon', pts: quad };
  }
  if (err < 0.16) return { ...base, kind: 'ellipse', pts: [[x0, y0], [x1, y1]] };
  if (corners >= 5 && corners <= 8) return { ...base, kind: 'polygon', pts: simp.slice(0, corners) };
  return null;
}
