// The note canvas: renders a vertical stack of pages and turns pen / touch / mouse input
// into edits. Two canvases are used: `main` holds committed content and is only redrawn
// when the view or content changes; `overlay` holds the live stroke, lasso, selection
// handles and laser trail so that drawing stays smooth on long notes.
import type { El, Page, Pt, ShapeEl, StrokeEl, TapeEl, TextEl } from '../core/model';
import { PAGE_GAP, isDarkPaper, uid } from '../core/model';
import { settings, tools, type Tool } from '../core/settings';
import { setAssetReadyHandler } from './assets';
import { drawEl, drawPage, drawShape, drawStroke, fontCss } from './render';
import { elBounds, elInPoly, eraseStroke, hitEl, inBox, recolor, transformEl, unionBox, type Box } from './geom';
import { recognize } from './shapes';

export interface SelectionInfo {
  rect: { x: number; y: number; w: number; h: number };
  count: number;
}

export type ScrollMode = 'vertical' | 'horizontal' | 'single' | 'double';

export interface ViewInfo {
  page: number;
  total: number;
  zoom: number;
}

export interface EditorCallbacks {
  onChange?(pages: Page[]): void;
  onSelection?(s: SelectionInfo | null): void;
  onView?(v: ViewInfo): void;
  onHistory?(canUndo: boolean, canRedo: boolean): void;
}

type Gesture =
  | { kind: 'draw'; pid: number; pi: number; el: StrokeEl; t0: number; anchor: [number, number]; hold: number; shape?: ShapeEl }
  | { kind: 'erase'; pid: number; pi: number; before: Page[]; changed: boolean }
  | { kind: 'lasso'; pid: number; pi: number; poly: [number, number][] }
  | { kind: 'sel'; pid: number; mode: 'move' | 'scale'; start: [number, number]; box: Box; ox: number; oy: number; dx: number; dy: number; s: number }
  | { kind: 'shape'; pid: number; pi: number; start: [number, number]; el: ShapeEl }
  | { kind: 'tape'; pid: number; pi: number; start: [number, number]; el: TapeEl }
  | { kind: 'laser'; pid: number }
  | { kind: 'pan'; pid: number; last: [number, number]; vel: [number, number]; t: number; tap: { t: number; x: number; y: number } }
  | { kind: 'pinch'; ids: [number, number]; d0: number; z0: number; mid0: [number, number]; t0: number; moved: boolean };

let clipboard: El[] = [];
const HANDLE = 16;

export class Editor {
  pages: Page[];
  private host: HTMLElement;
  private main: HTMLCanvasElement;
  private over: HTMLCanvasElement;
  private mctx: CanvasRenderingContext2D;
  private octx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private x = 0;
  private y = 0;
  private z = 1;
  private tops: number[] = [];
  private lefts: number[] = [];
  /** content bounds in doc units */
  private bx0 = 0;
  private by0 = 0;
  private bx1 = 0;
  private by1 = 0;
  /** width that "fit width" fits: one page, or two side by side */
  private unitW = 400;
  private maxW = 0;
  private mode: ScrollMode = 'vertical';
  /** single-page mode: the page shown */
  private cur = 0;
  /** single-page mode: how far a drag pulled past the page edge (screen px) */
  private pull: [number, number] = [0, 0];
  private wheelPull = 0;
  private wheelT = 0;
  /** zoom is "fit width" (not zoomed by hand), so it follows size changes such as the sidebar */
  private fitted = true;
  private g: Gesture | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private undoStack: Page[][] = [];
  private redoStack: Page[][] = [];
  private sel: { pi: number; ids: Set<string> } | null = null;
  private revealed = new Set<string>();
  private laser: { x: number; y: number; t: number }[][] = [];
  private textEdit: { ta: HTMLTextAreaElement; pi: number; el: TextEl; isNew: boolean } | null = null;
  private dirtyMain = true;
  private dirtyOver = true;
  private raf = 0;
  private inertia = 0;
  private eraserAt: [number, number] | null = null;
  private ro: ResizeObserver;
  private bg = '#e9eaee';
  private lastView = '';
  private disposed = false;

  constructor(host: HTMLElement, pages: Page[], private readOnly: boolean, private cb: EditorCallbacks = {}, mode: ScrollMode = 'vertical') {
    this.host = host;
    this.pages = pages;
    this.mode = mode;
    host.classList.add('ed-host');
    this.main = document.createElement('canvas');
    this.over = document.createElement('canvas');
    this.main.className = 'ed-canvas';
    this.over.className = 'ed-canvas ed-over';
    host.append(this.main, this.over);
    this.mctx = this.main.getContext('2d', { alpha: false })!;
    this.octx = this.over.getContext('2d')!;
    this.layout();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    this.fitWidth();

    const o = this.over;
    o.addEventListener('pointerdown', this.onDown);
    o.addEventListener('pointermove', this.onMove);
    o.addEventListener('pointerup', this.onUp);
    o.addEventListener('pointercancel', this.onCancel);
    o.addEventListener('pointerleave', this.onLeave);
    o.addEventListener('wheel', this.onWheel, { passive: false });
    o.addEventListener('contextmenu', (e) => e.preventDefault());
    setAssetReadyHandler(() => this.invalidate());
    this.emitHistory();
  }

  dispose() {
    this.disposed = true;
    this.commitText();
    this.ro.disconnect();
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.inertia);
    setAssetReadyHandler(() => {});
    this.main.remove();
    this.over.remove();
  }

  // ---------------- public API ----------------

  /** Replace pages (e.g. page add/delete from the UI). Records undo by default. */
  setPages(pages: Page[], history = true) {
    this.commitText();
    if (history) this.pushHistory(this.pages);
    this.pages = pages;
    this.clearSelection();
    this.layout();
    this.invalidate();
    if (history) this.cb.onChange?.(this.pages);
  }

  /** Load a different version of the note without recording history (e.g. after a sync). */
  replaceContent(pages: Page[]) {
    this.pages = pages;
    this.undoStack = [];
    this.redoStack = [];
    this.clearSelection();
    this.layout();
    this.invalidate();
    this.emitHistory();
  }

  undo() {
    this.commitText();
    const p = this.undoStack.pop();
    if (!p) return;
    this.redoStack.push(this.pages);
    this.pages = p;
    this.afterHistoryJump();
  }

  redo() {
    this.commitText();
    const p = this.redoStack.pop();
    if (!p) return;
    this.undoStack.push(this.pages);
    this.pages = p;
    this.afterHistoryJump();
  }

  get currentPage() {
    if (this.mode === 'single') return Math.min(this.cur, Math.max(0, this.pages.length - 1));
    // The page nearest the middle of the screen (first one wins ties). Sideways, several pages fit
    // on screen, so look where the first page of the screen sits instead.
    const vw = this.w / this.z;
    const cx = this.x + (this.mode === 'horizontal' ? Math.min(vw / 2, this.maxW / 2 + 16 / this.z) : vw / 2);
    const cy = this.y + this.h / this.z / 2;
    let best = 0, bd = Infinity;
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i], l = this.lefts[i], t = this.tops[i];
      const dx = Math.max(l - cx, 0, cx - (l + p.w)), dy = Math.max(t - cy, 0, cy - (t + p.h));
      const d = dx * dx + dy * dy;
      if (d < bd - 1e-6) { bd = d; best = i; }
    }
    // Two-page mode works in pairs: 1-2, 3-4, …
    return this.mode === 'double' ? best - (best % 2) : best;
  }

  get scrollMode() {
    return this.mode;
  }

  setScrollMode(m: ScrollMode) {
    if (m === this.mode) return;
    const cp = this.currentPage;
    this.mode = m;
    this.cur = cp;
    this.pull = [0, 0];
    this.layout();
    this.fitWidth();
    this.scrollToPage(cp);
  }

  scrollToPage(i: number) {
    if (!this.pages.length) return;
    i = Math.max(0, Math.min(this.pages.length - 1, i));
    if (this.mode === 'double') i -= i % 2;
    const vw = this.w / this.z;
    if (this.mode === 'single') {
      this.cur = i;
      this.pull = [0, 0];
      this.x = this.lefts[i] + this.pages[i].w / 2 - vw / 2;
      this.y = this.tops[i] - 12 / this.z;
    } else if (this.mode === 'horizontal') {
      this.x = this.lefts[i] - 16 / this.z;
      this.y = this.tops[i] - 12 / this.z;
    } else {
      this.y = this.tops[i] - 16 / this.z;
    }
    this.clampView();
    this.invalidate();
  }

  /** Next / previous page (or pair of pages in two-page mode). */
  nextPage(d = 1) {
    this.scrollToPage(this.currentPage + (this.mode === 'double' ? 2 * d : d));
  }

  fitWidth() {
    if (!this.w) return;
    const cp = this.pages.length ? this.currentPage : 0;
    this.z = this.fitZoom();
    this.fitted = true;
    this.x = (this.lefts[cp] ?? 0) + (this.pages[cp]?.w ?? 0) / 2 - this.w / this.z / 2;
    this.scrollToPage(cp);
  }

  private fitZoom() {
    if (this.mode === 'horizontal') {
      // Whole pages side by side: also fit the tallest page into the screen height.
      const maxH = Math.max(400, ...this.pages.map((p) => p.h));
      return Math.min(2, (this.w - 24) / this.unitW, (this.h - 24) / maxH);
    }
    return Math.min(2, (this.w - 24) / this.unitW);
  }

  zoomBy(f: number) {
    this.zoomAt(this.w / 2, this.h / 2, this.z * f);
  }

  toggleTapes(show: boolean) {
    this.revealed.clear();
    if (!show) for (const p of this.pages) for (const e of p.els) if (e.type === 'tape') this.revealed.add(e.id);
    this.invalidate();
  }

  insertImage(asset: string, nw: number, nh: number) {
    const pi = this.currentPage;
    const p = this.pages[pi];
    const w = Math.min(nw, p.w * 0.6), h = (nh / nw) * w;
    const cy = Math.max(20, Math.min(p.h - h - 20, this.y + this.h / this.z / 2 - this.tops[pi] - h / 2));
    const el: El = { id: uid(), type: 'image', x: (p.w - w) / 2, y: cy, w, h, asset };
    this.edit(pi, [...p.els, el]);
    this.select(pi, [el.id]);
  }

  hasSelection() {
    return !!this.sel;
  }

  canPaste() {
    return clipboard.length > 0;
  }

  deleteSelection() {
    if (!this.sel) return;
    const { pi, ids } = this.sel;
    this.edit(pi, this.pages[pi].els.filter((e) => !ids.has(e.id)));
    this.clearSelection();
  }

  copySelection() {
    if (!this.sel) return;
    const { pi, ids } = this.sel;
    clipboard = this.pages[pi].els.filter((e) => ids.has(e.id));
  }

  cutSelection() {
    this.copySelection();
    this.deleteSelection();
  }

  duplicateSelection() {
    this.copySelection();
    if (this.sel) this.pasteInto(this.sel.pi, 24);
  }

  paste() {
    this.pasteInto(this.currentPage, 24);
  }

  recolorSelection(color: string) {
    if (!this.sel) return;
    const { pi, ids } = this.sel;
    this.edit(pi, this.pages[pi].els.map((e) => (ids.has(e.id) ? recolor(e, color) : e)));
  }

  /** Bring selection to front / send to back. */
  orderSelection(front: boolean) {
    if (!this.sel) return;
    const { pi, ids } = this.sel;
    const els = this.pages[pi].els;
    const s = els.filter((e) => ids.has(e.id)), r = els.filter((e) => !ids.has(e.id));
    this.edit(pi, front ? [...r, ...s] : [...s, ...r]);
  }

  clearSelection() {
    if (!this.sel) return;
    this.sel = null;
    this.cb.onSelection?.(null);
    this.invalidate();
  }

  // ---------------- internals: layout & view ----------------

  private layout() {
    const ps = this.pages, n = ps.length;
    this.maxW = Math.max(400, ...ps.map((p) => p.w));
    this.tops = new Array(n);
    this.lefts = new Array(n);
    if (this.mode === 'horizontal' || this.mode === 'single') {
      // Pages in a row (single-page mode shows one of them at a time).
      let x = 0;
      ps.forEach((p, i) => {
        this.lefts[i] = x;
        this.tops[i] = 0;
        x += p.w + PAGE_GAP;
      });
      this.unitW = this.maxW;
    } else if (this.mode === 'double') {
      // Two pages side by side, rows going down.
      let y = 0;
      for (let i = 0; i < n; i += 2) {
        const a = ps[i], b = ps[i + 1];
        this.lefts[i] = -PAGE_GAP / 2 - a.w;
        this.tops[i] = y;
        if (b) {
          this.lefts[i + 1] = PAGE_GAP / 2;
          this.tops[i + 1] = y;
        }
        y += Math.max(a.h, b?.h ?? 0) + PAGE_GAP;
      }
      this.unitW = 2 * this.maxW + PAGE_GAP;
    } else {
      let y = 0;
      ps.forEach((p, i) => {
        this.lefts[i] = -p.w / 2;
        this.tops[i] = y;
        y += p.h + PAGE_GAP;
      });
      this.unitW = this.maxW;
    }
    this.cur = Math.min(this.cur, Math.max(0, n - 1));
    this.computeBounds();
  }

  private computeBounds() {
    const ps = this.pages;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const idx = this.mode === 'single' ? (ps.length ? [this.cur] : []) : ps.map((_, i) => i);
    for (const i of idx) {
      x0 = Math.min(x0, this.lefts[i]);
      y0 = Math.min(y0, this.tops[i]);
      x1 = Math.max(x1, this.lefts[i] + ps[i].w);
      y1 = Math.max(y1, this.tops[i] + ps[i].h);
    }
    if (!isFinite(x0)) [x0, y0, x1, y1] = [-200, 0, 200, 400];
    [this.bx0, this.by0, this.bx1, this.by1] = [x0, y0, x1, y1];
  }

  private resize() {
    const r = this.host.getBoundingClientRect();
    const first = !this.w;
    const oldW = this.w;
    this.w = r.width;
    this.h = r.height;
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    for (const c of [this.main, this.over]) {
      c.width = Math.round(this.w * this.dpr);
      c.height = Math.round(this.h * this.dpr);
      c.style.width = this.w + 'px';
      c.style.height = this.h + 'px';
    }
    this.bg = getComputedStyle(this.host).getPropertyValue('--canvas-bg').trim() || '#e9eaee';
    if (first) this.fitWidth();
    else if (oldW && this.fitted && oldW !== this.w) {
      // Re-fit, keeping the same spot at the top middle of the screen.
      const cx = this.x + oldW / this.z / 2;
      this.z = this.fitZoom();
      this.x = cx - this.w / this.z / 2;
    } else if (oldW) this.x += (oldW - this.w) / this.z / 2; // keep content centered on rotate
    this.clampView();
    this.invalidate();
  }

  private clampView() {
    if (this.mode === 'single') this.computeBounds();
    const vw = this.w / this.z, vh = this.h / this.z;
    const pad = 20 / this.z;
    // Along the scroll direction you can go a little past the ends; across it, content that fits
    // is centered. A single page is centered both ways when it fits.
    const single = this.mode === 'single';
    const axis = (pos: number, v: number, lo: number, hi: number, main: boolean) => {
      if (v >= hi - lo + 2 * pad && (!main || single)) return (lo + hi) / 2 - v / 2;
      const slack = main && !single ? v * 0.4 : pad;
      return Math.max(lo - slack, Math.min(hi + slack - v, pos));
    };
    const horiz = this.mode === 'horizontal';
    this.x = axis(this.x, vw, this.bx0, this.bx1, horiz);
    this.y = axis(this.y, vh, this.by0, this.by1, !horiz);
  }

  /** Moves the view by a screen delta. In single-page mode, pushing past the page edge builds up a pull. */
  private panBy(ddx: number, ddy: number) {
    if (this.mode !== 'single') {
      this.x -= ddx / this.z;
      this.y -= ddy / this.z;
      this.clampView();
      this.invalidate();
      return;
    }
    const d = [-ddx, -ddy];
    for (const k of [0, 1]) {
      // Moving back first releases the pull.
      if (!this.pull[k]) continue;
      const np = this.pull[k] + d[k];
      if (Math.sign(np) === Math.sign(this.pull[k])) { this.pull[k] = np; d[k] = 0; }
      else { this.pull[k] = 0; d[k] = np; }
    }
    const tx = this.x + d[0] / this.z, ty = this.y + d[1] / this.z;
    this.x = tx;
    this.y = ty;
    this.clampView();
    this.pull[0] += (tx - this.x) * this.z;
    this.pull[1] += (ty - this.y) * this.z;
    this.invalidate();
  }

  /** Single-page mode: a long enough pull past the edge turns the page. */
  private flipIfPulled() {
    const [px, py] = this.pull;
    this.pull = [0, 0];
    const d = Math.abs(px) > Math.abs(py) ? (Math.abs(px) > 90 ? Math.sign(px) : 0) : Math.abs(py) > 130 ? Math.sign(py) : 0;
    if (d) this.turnPage(d, Math.abs(py) > Math.abs(px));
    else this.invalidate();
  }

  private turnPage(d: number, vertical: boolean) {
    const to = this.cur + d;
    if (to < 0 || to >= this.pages.length) return this.invalidate();
    this.scrollToPage(to);
    // Going back by scrolling up lands at the bottom of the previous page.
    if (d < 0 && vertical) {
      this.y = this.by1;
      this.clampView();
    }
  }

  private zoomAt(sx: number, sy: number, z: number) {
    z = Math.max(0.25, Math.min(8, z));
    this.fitted = false;
    const [dx, dy] = this.toDoc(sx, sy);
    this.z = z;
    this.x = dx - sx / z;
    this.y = dy - sy / z;
    this.clampView();
    this.invalidate();
  }

  private toDoc(sx: number, sy: number): [number, number] {
    return [sx / this.z + this.x, sy / this.z + this.y];
  }

  private pageLeft(pi: number) {
    return this.lefts[pi];
  }

  /** Page index under a doc point (with optional slack), or -1. */
  private pageAt(dx: number, dy: number, slack = 0) {
    for (let i = 0; i < this.pages.length; i++) {
      if (this.mode === 'single' && i !== this.cur) continue;
      const p = this.pages[i], l = this.pageLeft(i), t = this.tops[i];
      if (dx >= l - slack && dx <= l + p.w + slack && dy >= t - slack && dy <= t + p.h + slack) return i;
    }
    return -1;
  }

  /** Doc point -> page-local point */
  private local(pi: number, dx: number, dy: number): [number, number] {
    return [dx - this.pageLeft(pi), dy - this.tops[pi]];
  }

  private screenOf(pi: number, lx: number, ly: number): [number, number] {
    return [(lx + this.pageLeft(pi) - this.x) * this.z, (ly + this.tops[pi] - this.y) * this.z];
  }

  private evPos(e: PointerEvent | WheelEvent): [number, number] {
    const r = this.over.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  // ---------------- edits & history ----------------

  private pushHistory(prev: Page[]) {
    this.undoStack.push(prev);
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack = [];
    this.emitHistory();
  }

  private emitHistory() {
    this.cb.onHistory?.(this.undoStack.length > 0, this.redoStack.length > 0);
  }

  private afterHistoryJump() {
    this.clearSelection();
    this.layout();
    this.invalidate();
    this.emitHistory();
    this.cb.onChange?.(this.pages);
  }

  private withEls(pi: number, els: El[]): Page[] {
    const pages = this.pages.slice();
    pages[pi] = { ...pages[pi], els };
    return pages;
  }

  /** One undoable edit of a page's elements. */
  private edit(pi: number, els: El[]) {
    this.pushHistory(this.pages);
    this.pages = this.withEls(pi, els);
    this.invalidate();
    this.cb.onChange?.(this.pages);
    if (this.sel) this.emitSelection();
  }

  private select(pi: number, ids: string[]) {
    this.sel = ids.length ? { pi, ids: new Set(ids) } : null;
    this.emitSelection();
    this.invalidate();
  }

  private selBox(): Box | null {
    if (!this.sel) return null;
    const { pi, ids } = this.sel;
    const els = this.pages[pi]?.els.filter((e) => ids.has(e.id)) ?? [];
    if (!els.length) return null;
    return unionBox(els.map(elBounds));
  }

  private emitSelection() {
    const b = this.selBox();
    if (!b || !this.sel) {
      this.sel = null;
      this.cb.onSelection?.(null);
      return;
    }
    const [x, y] = this.screenOf(this.sel.pi, b.x, b.y);
    this.cb.onSelection?.({ rect: { x, y, w: b.w * this.z, h: b.h * this.z }, count: this.sel.ids.size });
  }

  private pasteInto(pi: number, off: number) {
    if (!clipboard.length) return;
    const page = this.pages[pi];
    const b = unionBox(clipboard.map(elBounds));
    let dx = off, dy = off;
    // Pasting onto a different page: drop it in the middle of what's visible.
    if (!this.sel || this.sel.pi !== pi) {
      const cy = this.y + this.h / this.z / 2 - this.tops[pi];
      dx = page.w / 2 - (b.x + b.w / 2);
      dy = Math.max(10, Math.min(page.h - b.h - 10, cy - b.h / 2)) - b.y;
    }
    const copies = clipboard.map((e) => ({ ...transformEl(e, 0, 0, 1, dx, dy), id: uid() }));
    this.edit(pi, [...page.els, ...copies]);
    this.select(pi, copies.map((c) => c.id));
  }

  // ---------------- rendering ----------------

  invalidate(overOnly = false) {
    if (!overOnly) this.dirtyMain = true;
    this.dirtyOver = true;
    if (!this.raf && !this.disposed) this.raf = requestAnimationFrame(this.frame);
  }

  private frame = () => {
    this.raf = 0;
    if (this.dirtyMain) {
      this.dirtyMain = false;
      this.drawMain();
      this.dirtyOver = true;
      this.emitView();
      if (this.sel) this.emitSelection();
      this.positionTextEditor();
    }
    if (this.dirtyOver) {
      this.dirtyOver = false;
      this.drawOver();
    }
    if (this.laser.length) this.invalidate(true);
  };

  private emitView() {
    const v = { page: this.currentPage, total: this.pages.length, zoom: this.z };
    const k = `${v.page}/${v.total}/${v.zoom.toFixed(2)}`;
    if (k !== this.lastView) {
      this.lastView = k;
      this.cb.onView?.(v);
    }
  }

  private pageTransform(ctx: CanvasRenderingContext2D, pi: number) {
    const s = this.dpr * this.z;
    // Rubber-band feedback while pulling to turn a page.
    const ox = -this.pull[0] * 0.35 * this.dpr, oy = -this.pull[1] * 0.35 * this.dpr;
    ctx.setTransform(s, 0, 0, s, (this.pageLeft(pi) - this.x) * s + ox, (this.tops[pi] - this.y) * s + oy);
  }

  private drawMain() {
    const ctx = this.mctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, 0, this.main.width, this.main.height);
    const vy0 = this.y, vy1 = this.y + this.h / this.z;
    const vx0 = this.x - 200, vx1 = this.x + this.w / this.z + 200;
    const hidden = new Set<string>();
    if (this.g?.kind === 'sel' && this.sel) this.sel.ids.forEach((i) => hidden.add(i));
    if (this.textEdit) hidden.add(this.textEdit.el.id);
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i], t = this.tops[i], l = this.lefts[i];
      if (this.mode === 'single' && i !== this.cur) continue;
      if (t + p.h < vy0 - 200 || t > vy1 + 200 || l + p.w < vx0 || l > vx1) continue;
      this.pageTransform(ctx, i);
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.18)';
      ctx.shadowBlur = 10 * this.dpr;
      ctx.shadowOffsetY = 2 * this.dpr;
      ctx.fillStyle = p.paper;
      ctx.fillRect(0, 0, p.w, p.h);
      ctx.restore();
      drawPage(ctx, p, { pxPerUnit: this.dpr * this.z, revealed: this.revealed, hidden });
    }
  }

  private drawOver() {
    const ctx = this.octx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.over.width, this.over.height);
    const g = this.g;
    if (g && 'pi' in g && g.pi >= 0) {
      this.pageTransform(ctx, g.pi);
      const dark = isDarkPaper(this.pages[g.pi].paper);
      if (g.kind === 'draw') {
        if (g.shape) drawShape(ctx, g.shape);
        else drawStroke(ctx, g.el, dark, true);
      } else if (g.kind === 'shape') drawShape(ctx, g.el);
      else if (g.kind === 'tape') drawEl(ctx, g.el, dark);
      else if (g.kind === 'lasso' && g.poly.length > 1) {
        ctx.save();
        ctx.setLineDash([6 / this.z, 6 / this.z]);
        ctx.lineWidth = 1.5 / this.z;
        ctx.strokeStyle = '#2563eb';
        ctx.fillStyle = 'rgba(37,99,235,0.06)';
        ctx.beginPath();
        g.poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }
    // Selection being transformed: draw the moving copy.
    if (this.sel) {
      const { pi, ids } = this.sel;
      this.pageTransform(ctx, pi);
      let b = this.selBox();
      if (b && g?.kind === 'sel') {
        const dark = isDarkPaper(this.pages[pi].paper);
        for (const e of this.pages[pi].els) if (ids.has(e.id)) drawEl(ctx, transformEl(e, g.ox, g.oy, g.s, g.dx, g.dy), dark);
        b = { x: g.ox + (b.x - g.ox) * g.s + g.dx, y: g.oy + (b.y - g.oy) * g.s + g.dy, w: b.w * g.s, h: b.h * g.s };
      }
      if (b) {
        const pad = 6 / this.z;
        ctx.save();
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 1.5 / this.z;
        ctx.setLineDash([6 / this.z, 4 / this.z]);
        ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
        ctx.setLineDash([]);
        ctx.fillStyle = '#fff';
        const hs = HANDLE / this.z;
        for (const [hx, hy] of this.handles(b)) {
          ctx.beginPath();
          ctx.arc(hx, hy, hs / 2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    // Eraser cursor
    if (this.eraserAt) {
      const s = this.dpr;
      ctx.setTransform(s, 0, 0, s, 0, 0);
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(this.eraserAt[0], this.eraserAt[1], tools.value.eraserSize * this.z / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    // Laser trails (screen space, fade out)
    if (this.laser.length) {
      const now = performance.now();
      const s = this.dpr;
      ctx.setTransform(s, 0, 0, s, 0, 0);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      this.laser = this.laser
        .map((tr) => tr.filter((p) => now - p.t < 900))
        .filter((tr) => tr.length > 0 || this.g?.kind === 'laser');
      for (const tr of this.laser) {
        for (let i = 1; i < tr.length; i++) {
          const a = 1 - (now - tr[i].t) / 900;
          ctx.strokeStyle = `rgba(255,40,60,${a})`;
          ctx.lineWidth = 5;
          ctx.shadowColor = 'rgba(255,40,60,0.8)';
          ctx.shadowBlur = 10;
          ctx.beginPath();
          ctx.moveTo(tr[i - 1].x, tr[i - 1].y);
          ctx.lineTo(tr[i].x, tr[i].y);
          ctx.stroke();
        }
      }
      ctx.shadowBlur = 0;
    }
  }

  private handles(b: Box): [number, number][] {
    const pad = 6 / this.z;
    return [
      [b.x - pad, b.y - pad],
      [b.x + b.w + pad, b.y - pad],
      [b.x + b.w + pad, b.y + b.h + pad],
      [b.x - pad, b.y + b.h + pad],
    ];
  }

  // ---------------- input ----------------

  private effectiveTool(e: PointerEvent): Tool {
    if (this.readOnly) return 'hand';
    if (e.button === 5 || e.buttons & 32) return 'eraser'; // stylus eraser end
    if (e.pointerType === 'pen' && (e.button === 2 || e.buttons & 2)) {
      const b = settings.value.barrel;
      if (b === 'eraser') return 'eraser';
      if (b === 'lasso') return 'lasso';
    }
    if (e.pointerType === 'mouse' && e.button === 1) return 'hand';
    return tools.value.tool;
  }

  private onDown = (e: PointerEvent) => {
    e.preventDefault();
    this.commitText();
    cancelAnimationFrame(this.inertia);
    const [sx, sy] = this.evPos(e);

    if (e.pointerType === 'touch') {
      this.touches.set(e.pointerId, { x: sx, y: sy });
      if (this.touches.size >= 2) {
        // Second finger: abandon any finger stroke and start pinch-zoom.
        if (this.g && this.g.kind !== 'pinch' && this.g.pid !== undefined && this.isTouchGesture()) this.g = null;
        if (!this.g || this.g.kind === 'pan') {
          const [a, b] = [...this.touches.keys()];
          const pa = this.touches.get(a)!, pb = this.touches.get(b)!;
          const mid: [number, number] = [(pa.x + pb.x) / 2, (pa.y + pb.y) / 2];
          this.pull = [0, 0];
          this.g = { kind: 'pinch', ids: [a, b], d0: Math.hypot(pa.x - pb.x, pa.y - pb.y) || 1, z0: this.z, mid0: this.toDoc(...mid), t0: performance.now(), moved: false };
          this.invalidate();
        }
        return;
      }
      if (this.g) return; // a pen is active: ignore the palm
      const fingerDraws = settings.value.fingerDraws && !this.readOnly;
      if (!fingerDraws || this.effectiveTool(e) === 'hand') {
        this.startPan(e.pointerId, sx, sy);
        return;
      }
    } else if (this.g) {
      // Pen arriving while a finger is panning / drawing: the pen wins (palm rejection).
      if (this.isTouchGesture()) this.g = null;
      else return;
    }

    try { this.over.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    const tool = this.effectiveTool(e);
    if (tool === 'hand') {
      if (this.readOnly) this.tapTape(sx, sy, e.pointerId);
      this.startPan(e.pointerId, sx, sy);
      return;
    }
    const [dx, dy] = this.toDoc(sx, sy);

    // Interacting with an existing selection?
    if (this.sel && (tool === 'lasso' || tools.value.tool === 'lasso')) {
      const b = this.selBox();
      if (b) {
        const [lx, ly] = this.local(this.sel.pi, dx, dy);
        const hs = HANDLE / this.z;
        const hi = this.handles(b).findIndex(([hx, hy]) => Math.hypot(hx - lx, hy - ly) <= hs);
        if (hi >= 0) {
          const opp = this.handles(b)[(hi + 2) % 4];
          this.g = { kind: 'sel', pid: e.pointerId, mode: 'scale', start: [lx, ly], box: b, ox: opp[0], oy: opp[1], dx: 0, dy: 0, s: 1 };
          this.invalidate();
          return;
        }
        if (inBox(b, lx, ly, 8 / this.z)) {
          this.g = { kind: 'sel', pid: e.pointerId, mode: 'move', start: [lx, ly], box: b, ox: 0, oy: 0, dx: 0, dy: 0, s: 1 };
          this.invalidate();
          return;
        }
      }
    }
    if (this.sel) this.clearSelection();

    if (tool === 'laser') {
      this.g = { kind: 'laser', pid: e.pointerId };
      this.laser.push([{ x: sx, y: sy, t: performance.now() }]);
      this.invalidate(true);
      return;
    }

    const pi = this.pageAt(dx, dy);
    if (pi < 0) {
      this.startPan(e.pointerId, sx, sy);
      return;
    }
    const [lx, ly] = this.local(pi, dx, dy);
    const t = tools.value;
    switch (tool) {
      case 'pen':
      case 'highlighter': {
        const hl = tool === 'highlighter';
        const el: StrokeEl = {
          id: uid(),
          type: 'stroke',
          pen: hl ? 'highlighter' : t.pen,
          color: hl ? t.hlColor : t.penColor,
          size: hl ? t.hlSize : t.penSize,
          points: [[lx, ly, this.pressure(e)]],
          pr: e.pointerType === 'pen' && !hl,
        };
        this.g = { kind: 'draw', pid: e.pointerId, pi, el, t0: performance.now(), anchor: [lx, ly], hold: 0 };
        this.armHold();
        break;
      }
      case 'eraser':
        this.g = { kind: 'erase', pid: e.pointerId, pi, before: this.pages, changed: false };
        this.eraserAt = [sx, sy];
        this.eraseAt(sx, sy);
        break;
      case 'lasso':
        this.g = { kind: 'lasso', pid: e.pointerId, pi, poly: [[lx, ly]] };
        break;
      case 'shape':
        this.g = {
          kind: 'shape', pid: e.pointerId, pi, start: [lx, ly],
          el: { id: uid(), type: 'shape', kind: t.shape, color: t.penColor, size: Math.max(2, t.penSize), fill: t.shapeFill ? t.penColor + '33' : null, pts: [[lx, ly], [lx, ly]] },
        };
        break;
      case 'tape': {
        const hit = this.tapeAt(pi, lx, ly);
        if (hit) {
          this.toggleReveal(hit.id);
          return;
        }
        this.g = { kind: 'tape', pid: e.pointerId, pi, start: [lx, ly], el: { id: uid(), type: 'tape', x: lx, y: ly, w: 0, h: 0, color: t.tapeColor } };
        break;
      }
      case 'text':
        this.startText(pi, lx, ly);
        return;
    }
    this.invalidate(true);
  };

  private isTouchGesture() {
    const g = this.g;
    if (!g) return false;
    if (g.kind === 'pinch') return true;
    return this.touches.has(g.pid);
  }

  private pressure(e: PointerEvent) {
    if (e.pointerType !== 'pen') return 0.5;
    return Math.max(0.05, Math.min(1, e.pressure || 0.5));
  }

  private startPan(pid: number, sx: number, sy: number) {
    this.g = { kind: 'pan', pid, last: [sx, sy], vel: [0, 0], t: performance.now(), tap: { t: performance.now(), x: sx, y: sy } };
  }

  private armHold() {
    const g = this.g;
    if (g?.kind !== 'draw' || !settings.value.holdToShape || g.el.pen === 'highlighter') return;
    clearTimeout(g.hold);
    g.hold = window.setTimeout(() => {
      if (this.g !== g || g.el.points.length < 6) return;
      const s = recognize(g.el);
      if (s) {
        g.shape = s;
        navigator.vibrate?.(12);
        this.invalidate(true);
      }
    }, 550);
  }

  private onMove = (e: PointerEvent) => {
    const [sx, sy] = this.evPos(e);
    if (e.pointerType === 'touch' && this.touches.has(e.pointerId)) this.touches.set(e.pointerId, { x: sx, y: sy });
    const g = this.g;

    // Eraser hover cursor
    if (!g && tools.value.tool === 'eraser' && e.pointerType !== 'touch' && !this.readOnly) {
      this.eraserAt = [sx, sy];
      this.invalidate(true);
    }
    if (!g) return;

    if (g.kind === 'pinch') {
      const pa = this.touches.get(g.ids[0]), pb = this.touches.get(g.ids[1]);
      if (!pa || !pb) return;
      const d = Math.hypot(pa.x - pb.x, pa.y - pb.y);
      const mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2;
      const z = Math.max(0.25, Math.min(8, g.z0 * (d / g.d0)));
      if (Math.abs(d / g.d0 - 1) > 0.04 || Math.hypot(...this.screenDelta(g.mid0, mx, my, z)) > 8) g.moved = true;
      if (Math.abs(d / g.d0 - 1) > 0.04) this.fitted = false;
      this.z = z;
      this.x = g.mid0[0] - mx / z;
      this.y = g.mid0[1] - my / z;
      this.clampView();
      this.invalidate();
      return;
    }
    if (e.pointerId !== g.pid) return;

    if (g.kind === 'pan') {
      const now = performance.now();
      const ddx = sx - g.last[0], ddy = sy - g.last[1];
      const dt = Math.max(1, now - g.t);
      g.vel = [0.8 * (ddx / dt) + 0.2 * g.vel[0], 0.8 * (ddy / dt) + 0.2 * g.vel[1]];
      g.t = now;
      g.last = [sx, sy];
      this.panBy(ddx, ddy);
      return;
    }
    if (g.kind === 'laser') {
      this.laser[this.laser.length - 1].push({ x: sx, y: sy, t: performance.now() });
      this.invalidate(true);
      return;
    }

    const evs = (e.getCoalescedEvents?.() ?? []).length ? e.getCoalescedEvents() : [e];
    for (const ev of evs) {
      const [px, py] = this.evPos(ev);
      const [dx, dy] = this.toDoc(px, py);
      if (g.kind === 'erase') {
        this.eraserAt = [px, py];
        this.eraseAt(px, py);
        continue;
      }
      if (g.kind === 'sel') {
        const [lx, ly] = this.local(this.sel!.pi, dx, dy);
        if (g.mode === 'move') {
          g.dx = lx - g.start[0];
          g.dy = ly - g.start[1];
        } else {
          const d0 = Math.hypot(g.start[0] - g.ox, g.start[1] - g.oy) || 1;
          g.s = Math.max(0.05, Math.hypot(lx - g.ox, ly - g.oy) / d0);
        }
        continue;
      }
      const [lx, ly] = this.local(g.pi, dx, dy);
      if (g.kind === 'draw') {
        if (g.shape) {
          // After snapping, lines/arrows keep following the pen.
          if (g.shape.kind === 'line' || g.shape.kind === 'arrow') g.shape = { ...g.shape, pts: [g.shape.pts[0], [lx, ly]] };
          continue;
        }
        g.el.points.push([lx, ly, this.pressure(ev)] as Pt);
        if (Math.hypot(lx - g.anchor[0], ly - g.anchor[1]) > 4) {
          g.anchor = [lx, ly];
          this.armHold();
        }
      } else if (g.kind === 'lasso') g.poly.push([lx, ly]);
      else if (g.kind === 'shape') g.el = { ...g.el, pts: this.shapePts(g.el.kind, g.start, [lx, ly]) };
      else if (g.kind === 'tape') {
        const [x0, y0] = g.start;
        g.el = { ...g.el, x: Math.min(x0, lx), y: Math.min(y0, ly), w: Math.abs(lx - x0), h: Math.abs(ly - y0) };
      }
    }
    if (g.kind === 'sel') this.invalidate();
    else this.invalidate(true);
  };

  private screenDelta(doc: [number, number], sx: number, sy: number, z: number): [number, number] {
    return [(doc[0] - this.x) * z - sx, (doc[1] - this.y) * z - sy];
  }

  private shapePts(kind: ShapeEl['kind'], a: [number, number], b: [number, number]): [number, number][] {
    if (kind === 'triangle') return [[(a[0] + b[0]) / 2, a[1]], [b[0], b[1]], [a[0], b[1]]];
    return [a, b];
  }

  private onUp = (e: PointerEvent) => {
    const g = this.g;
    if (e.pointerType === 'touch') {
      this.touches.delete(e.pointerId);
      if (g?.kind === 'pinch') {
        if (!this.touches.size) {
          // Quick two-finger tap = undo
          if (!g.moved && performance.now() - g.t0 < 280 && !this.readOnly) this.undo();
          this.g = null;
        }
        return;
      }
    }
    if (!g || !('pid' in g) || g.pid !== e.pointerId) return;
    this.g = null;
    switch (g.kind) {
      case 'pan': {
        const [sx, sy] = this.evPos(e);
        const isTap = performance.now() - g.tap.t < 250 && Math.hypot(sx - g.tap.x, sy - g.tap.y) < 8;
        if (isTap) this.tapTape(sx, sy, e.pointerId);
        else if (this.pull[0] || this.pull[1]) this.flipIfPulled();
        else this.startInertia(g.vel);
        break;
      }
      case 'draw': {
        clearTimeout(g.hold);
        const p = this.pages[g.pi];
        if (g.shape) {
          this.edit(g.pi, [...p.els, g.shape]);
          break;
        }
        const b = elBounds(g.el);
        const quick = performance.now() - g.t0 < 220;
        if (b.w < g.el.size + 6 && b.h < g.el.size + 6) {
          // A tap with the pen on a study tape reveals it instead of leaving a dot.
          const tape = this.tapeAt(g.pi, g.el.points[0][0], g.el.points[0][1]);
          if (tape && quick) {
            this.toggleReveal(tape.id);
            break;
          }
          if (g.el.points.length === 1) g.el.points.push([g.el.points[0][0] + 0.1, g.el.points[0][1] + 0.1, g.el.points[0][2]]);
        }
        this.edit(g.pi, [...p.els, g.el]);
        break;
      }
      case 'erase':
        this.eraserAt = e.pointerType === 'touch' ? null : this.eraserAt;
        if (g.changed) {
          this.pushHistory(g.before);
          this.cb.onChange?.(this.pages);
        }
        break;
      case 'lasso': {
        if (g.poly.length < 3) break;
        const ids = this.pages[g.pi].els.filter((el) => elInPoly(el, g.poly)).map((el) => el.id);
        this.select(g.pi, ids);
        break;
      }
      case 'sel': {
        const { pi, ids } = this.sel!;
        if (g.dx || g.dy || g.s !== 1) {
          this.edit(pi, this.pages[pi].els.map((el) => (ids.has(el.id) ? transformEl(el, g.ox, g.oy, g.s, g.dx, g.dy) : el)));
        }
        break;
      }
      case 'shape': {
        const [a, b] = [g.el.pts[0], g.el.pts[g.el.pts.length - 1]];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 4 || g.el.kind === 'triangle') this.edit(g.pi, [...this.pages[g.pi].els, g.el]);
        break;
      }
      case 'tape':
        if (g.el.w > 8 && g.el.h > 8) this.edit(g.pi, [...this.pages[g.pi].els, g.el]);
        break;
      case 'laser':
        break;
    }
    this.invalidate();
  };

  private onCancel = (e: PointerEvent) => {
    this.touches.delete(e.pointerId);
    const g = this.g;
    if (g && g.kind !== 'pinch' && g.pid === e.pointerId) {
      if (g.kind === 'draw') clearTimeout(g.hold);
      if (g.kind === 'erase' && g.changed) {
        this.pushHistory(g.before);
        this.cb.onChange?.(this.pages);
      }
      this.g = null;
    }
    if (g?.kind === 'pinch' && this.touches.size < 2) this.g = null;
    this.invalidate();
  };

  private onLeave = (e: PointerEvent) => {
    if (e.pointerType !== 'touch' && !this.g && this.eraserAt) {
      this.eraserAt = null;
      this.invalidate(true);
    }
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const [sx, sy] = this.evPos(e);
    if (e.ctrlKey || e.metaKey) {
      this.zoomAt(sx, sy, this.z * Math.exp(-e.deltaY * 0.0025));
    } else {
      const k = e.deltaMode === 1 ? 30 : 1;
      let ddx = (e.shiftKey ? e.deltaY : e.deltaX) * k, ddy = (e.shiftKey ? 0 : e.deltaY) * k;
      // A plain mouse wheel scrolls sideways in horizontal mode.
      if (this.mode === 'horizontal' && !e.shiftKey && Math.abs(e.deltaX) < 1) [ddx, ddy] = [ddy, 0];
      if (this.mode !== 'single') return this.panBy(-ddx, -ddy);
      const x0 = this.x, y0 = this.y;
      this.panBy(-ddx, -ddy);
      this.pull = [0, 0];
      if (this.x !== x0 || this.y !== y0) {
        this.wheelPull = 0;
        return;
      }
      // Keep scrolling at the end of a page to turn it.
      if (performance.now() - this.wheelT > 400) this.wheelPull = 0;
      this.wheelT = performance.now();
      this.wheelPull += Math.abs(ddy) >= Math.abs(ddx) ? ddy : ddx;
      if (Math.abs(this.wheelPull) > 240) {
        const d = Math.sign(this.wheelPull);
        this.wheelPull = 0;
        this.turnPage(d, Math.abs(ddy) >= Math.abs(ddx));
      }
    }
  };

  private startInertia(vel: [number, number]) {
    let [vx, vy] = vel;
    if (Math.hypot(vx, vy) < 0.15) return;
    let last = performance.now();
    const step = () => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      this.x -= (vx * dt) / this.z;
      this.y -= (vy * dt) / this.z;
      const f = Math.pow(0.995, dt);
      vx *= f;
      vy *= f;
      this.clampView();
      this.invalidate();
      if (Math.hypot(vx, vy) > 0.02) this.inertia = requestAnimationFrame(step);
    };
    this.inertia = requestAnimationFrame(step);
  }

  private eraseAt(sx: number, sy: number) {
    const g = this.g;
    if (g?.kind !== 'erase') return;
    const [dx, dy] = this.toDoc(sx, sy);
    const pi = this.pageAt(dx, dy, 20);
    if (pi < 0) return;
    const [lx, ly] = this.local(pi, dx, dy);
    const r = tools.value.eraserSize / 2;
    const partial = tools.value.eraserMode === 'partial';
    const els = this.pages[pi].els;
    let changed = false;
    const out: El[] = [];
    for (const el of els) {
      if (partial && el.type === 'stroke') {
        const pieces = eraseStroke(el, lx, ly, r);
        if (pieces) {
          changed = true;
          out.push(...pieces);
          continue;
        }
      } else if (hitEl(el, lx, ly, r)) {
        changed = true;
        continue;
      }
      out.push(el);
    }
    if (changed) {
      this.pages = this.withEls(pi, out);
      g.changed = true;
      this.invalidate();
    } else this.invalidate(true);
  }

  private tapeAt(pi: number, lx: number, ly: number) {
    const els = this.pages[pi].els;
    for (let i = els.length - 1; i >= 0; i--) {
      const e = els[i];
      if (e.type === 'tape' && inBox(e, lx, ly)) return e;
    }
    return null;
  }

  private tapTape(sx: number, sy: number, _pid: number) {
    const [dx, dy] = this.toDoc(sx, sy);
    const pi = this.pageAt(dx, dy);
    if (pi < 0) return;
    const t = this.tapeAt(pi, ...this.local(pi, dx, dy));
    if (t) this.toggleReveal(t.id);
  }

  private toggleReveal(id: string) {
    if (this.revealed.has(id)) this.revealed.delete(id);
    else this.revealed.add(id);
    this.invalidate();
  }

  // ---------------- text boxes ----------------

  private startText(pi: number, lx: number, ly: number) {
    const page = this.pages[pi];
    let el: TextEl | undefined;
    for (let i = page.els.length - 1; i >= 0; i--) {
      const e = page.els[i];
      if (e.type === 'text' && inBox(elBounds(e), lx, ly, 6)) {
        el = e;
        break;
      }
    }
    const isNew = !el;
    if (!el) {
      const t = tools.value;
      const x = Math.min(lx, page.w - 120);
      el = { id: uid(), type: 'text', x, y: ly - t.textSize * 0.6, w: Math.min(460, page.w - x - 24), text: '', size: t.textSize, color: t.penColor, font: t.textFont };
    }
    const ta = document.createElement('textarea');
    ta.className = 'ed-text';
    ta.value = el.text;
    ta.spellcheck = true;
    this.host.append(ta);
    this.textEdit = { ta, pi, el, isNew };
    this.positionTextEditor();
    ta.addEventListener('input', () => this.positionTextEditor());
    ta.addEventListener('blur', () => this.commitText());
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') ta.blur();
    });
    setTimeout(() => ta.focus(), 0);
    this.invalidate();
  }

  private positionTextEditor() {
    const te = this.textEdit;
    if (!te) return;
    const [x, y] = this.screenOf(te.pi, te.el.x, te.el.y);
    const s = te.ta.style;
    s.left = x + 'px';
    s.top = y + 'px';
    s.width = te.el.w * this.z + 'px';
    s.font = fontCss({ ...te.el, size: te.el.size * this.z });
    s.lineHeight = '1.3';
    s.color = te.el.color;
    s.height = 'auto';
    s.height = Math.max(te.el.size * 1.4 * this.z, te.ta.scrollHeight) + 'px';
  }

  private commitText() {
    const te = this.textEdit;
    if (!te) return;
    this.textEdit = null;
    const text = te.ta.value.replace(/\s+$/, '');
    te.ta.remove();
    const els = this.pages[te.pi].els;
    if (te.isNew) {
      if (text) this.edit(te.pi, [...els, { ...te.el, text }]);
    } else if (!text) this.edit(te.pi, els.filter((e) => e.id !== te.el.id));
    else if (text !== te.el.text) this.edit(te.pi, els.map((e) => (e.id === te.el.id ? { ...te.el, text } : e)));
    this.invalidate();
  }
}
