// Data model. All element coordinates are in page units (a page is PAGE_W units wide).
// Elements and pages are treated as immutable: edits create new objects, which keeps
// undo/redo cheap (history entries share unchanged pages/elements).

export const PAGE_W = 800;
export const A4_H = Math.round(PAGE_W * Math.SQRT2); // 1131
export const PAGE_GAP = 28;

/** x, y, pressure (0..1) */
export type Pt = [number, number, number];

export type PenKind = 'ballpoint' | 'fountain' | 'pencil' | 'brush' | 'marker' | 'highlighter';

export interface StrokeEl {
  id: string;
  type: 'stroke';
  pen: PenKind;
  color: string;
  size: number;
  points: Pt[];
  /** true when points carry real stylus pressure */
  pr?: boolean;
}

export type ShapeKind = 'line' | 'arrow' | 'rect' | 'ellipse' | 'triangle' | 'polygon';

export interface ShapeEl {
  id: string;
  type: 'shape';
  kind: ShapeKind;
  color: string;
  size: number;
  fill: string | null;
  /** line/arrow: 2 points; rect/ellipse: 2 opposite corners; triangle/polygon: vertices */
  pts: [number, number][];
}

export type FontKind = 'sans' | 'serif' | 'mono' | 'hand';

export interface TextEl {
  id: string;
  type: 'text';
  x: number;
  y: number;
  w: number;
  text: string;
  size: number;
  color: string;
  font: FontKind;
  bold?: boolean;
}

export interface ImageEl {
  id: string;
  type: 'image';
  x: number;
  y: number;
  w: number;
  h: number;
  asset: string;
}

/** Study tape: covers content; tap to reveal. */
export interface TapeEl {
  id: string;
  type: 'tape';
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

export type El = StrokeEl | ShapeEl | TextEl | ImageEl | TapeEl;

export type Template =
  | 'blank'
  | 'lined'
  | 'narrow'
  | 'grid'
  | 'smallgrid'
  | 'dots'
  | 'cornell'
  | 'todo'
  | 'music'
  | 'isometric';

export const TEMPLATES: { id: Template; name: string }[] = [
  { id: 'blank', name: 'Blank' },
  { id: 'lined', name: 'Lined' },
  { id: 'narrow', name: 'Narrow lined' },
  { id: 'grid', name: 'Grid' },
  { id: 'smallgrid', name: 'Small grid' },
  { id: 'dots', name: 'Dotted' },
  { id: 'cornell', name: 'Cornell' },
  { id: 'todo', name: 'To-do' },
  { id: 'music', name: 'Music staff' },
  { id: 'isometric', name: 'Isometric' },
];

export const PAPERS: { id: string; name: string; ink: string }[] = [
  { id: '#ffffff', name: 'White', ink: '#c9d3e0' },
  { id: '#fbf6e9', name: 'Cream', ink: '#d9cfb4' },
  { id: '#fff9c4', name: 'Yellow', ink: '#e0d58a' },
  { id: '#e8f4fd', name: 'Blue', ink: '#b5cfe6' },
  { id: '#eef7ee', name: 'Green', ink: '#bcd9bc' },
  { id: '#2b2d31', name: 'Dark', ink: '#4a4e57' },
  { id: '#111418', name: 'Black', ink: '#2e333b' },
];

export interface Page {
  id: string;
  w: number;
  h: number;
  template: Template;
  paper: string;
  /** Background from an imported PDF page */
  bg?: { asset: string; page: number };
  els: El[];
}

export interface AudioClip {
  id: string;
  asset: string;
  name: string;
  duration: number;
  createdAt: number;
}

export interface Note {
  id: string;
  title: string;
  notebookId: string | null;
  pages: Page[];
  audio: AudioClip[];
  favorite: boolean;
  trashedAt: number | null;
  createdAt: number;
  updatedAt: number;
  template: Template;
  paper: string;
}

/** Lightweight listing record kept separately from the (possibly large) note body. */
export interface NoteMeta {
  id: string;
  title: string;
  notebookId: string | null;
  favorite: boolean;
  trashedAt: number | null;
  createdAt: number;
  updatedAt: number;
  pageCount: number;
  searchText: string;
  thumb: string | null;
  /** updatedAt value last pushed to / pulled from Drive */
  syncedRev?: number;
  driveId?: string;
}

export interface Notebook {
  id: string;
  name: string;
  color: string;
  updatedAt: number;
  deleted?: boolean;
}

export interface Asset {
  id: string;
  mime: string;
  blob: Blob;
  driveId?: string;
}

export const uid = (): string =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

export function newPage(template: Template, paper: string, w = PAGE_W, h = A4_H): Page {
  return { id: uid(), w, h, template, paper, els: [] };
}

export function newNote(notebookId: string | null, template: Template = 'lined', paper = '#ffffff'): Note {
  const now = Date.now();
  return {
    id: uid(),
    title: 'Untitled note',
    notebookId,
    pages: [newPage(template, paper)],
    audio: [],
    favorite: false,
    trashedAt: null,
    createdAt: now,
    updatedAt: now,
    template,
    paper,
  };
}

export function noteSearchText(n: Note): string {
  const parts = [n.title];
  for (const p of n.pages) for (const e of p.els) if (e.type === 'text') parts.push(e.text);
  return parts.join('\n').toLowerCase();
}

export function assetIdsOf(n: Note): string[] {
  const s = new Set<string>();
  for (const p of n.pages) {
    if (p.bg) s.add(p.bg.asset);
    for (const e of p.els) if (e.type === 'image') s.add(e.asset);
  }
  for (const a of n.audio) s.add(a.asset);
  return [...s];
}

export function isDarkPaper(paper: string): boolean {
  const c = paper.replace('#', '');
  const r = parseInt(c.slice(0, 2), 16), g = parseInt(c.slice(2, 4), 16), b = parseInt(c.slice(4, 6), 16);
  return r * 0.299 + g * 0.587 + b * 0.114 < 110;
}
