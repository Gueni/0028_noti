import { signal, effect } from '@preact/signals';
import type { PenKind, ShapeKind, Template } from './model';

export type Tool = 'pen' | 'highlighter' | 'eraser' | 'lasso' | 'shape' | 'text' | 'tape' | 'laser' | 'hand';
export type EraserMode = 'stroke' | 'partial';
export type BarrelAction = 'eraser' | 'lasso' | 'none';

export interface ToolState {
  tool: Tool;
  pen: PenKind;
  penColor: string;
  penSize: number;
  hlColor: string;
  hlSize: number;
  eraserMode: EraserMode;
  eraserSize: number;
  shape: ShapeKind;
  shapeFill: boolean;
  textSize: number;
  textFont: 'sans' | 'serif' | 'mono' | 'hand';
  tapeColor: string;
  favoriteColors: string[];
}

export interface Settings {
  fingerDraws: boolean;
  barrel: BarrelAction;
  holdToShape: boolean;
  theme: 'system' | 'light' | 'dark';
  defaultTemplate: Template;
  defaultPaper: string;
  /** how the pages of a note are laid out and scrolled */
  scrollMode: 'vertical' | 'horizontal' | 'single' | 'double';
  /** page thumbnails sidebar in the note view */
  thumbsOpen: boolean;
  clientId: string;
  autoSync: boolean;
  pdfCopies: boolean;
}

function persisted<T extends object>(key: string, defaults: T) {
  let init = defaults;
  try {
    const raw = localStorage.getItem(key);
    if (raw) init = { ...defaults, ...JSON.parse(raw) };
  } catch { /* ignore corrupt settings */ }
  const s = signal<T>(init);
  effect(() => localStorage.setItem(key, JSON.stringify(s.value)));
  return s;
}

export const tools = persisted<ToolState>('noti.tools', {
  tool: 'pen',
  pen: 'ballpoint',
  penColor: '#1d1d1f',
  penSize: 3,
  hlColor: '#ffe24a',
  hlSize: 22,
  eraserMode: 'stroke',
  eraserSize: 18,
  shape: 'rect',
  shapeFill: false,
  textSize: 24,
  textFont: 'sans',
  tapeColor: '#f4a261',
  favoriteColors: ['#1d1d1f', '#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c'],
});

export const settings = persisted<Settings>('noti.settings', {
  fingerDraws: false,
  barrel: 'eraser',
  holdToShape: true,
  theme: 'system',
  defaultTemplate: 'lined',
  defaultPaper: '#ffffff',
  scrollMode: 'vertical',
  thumbsOpen: false,
  clientId: (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) ?? '',
  autoSync: true,
  pdfCopies: true,
});

export const setTools = (p: Partial<ToolState>) => (tools.value = { ...tools.value, ...p });
export const setSettings = (p: Partial<Settings>) => (settings.value = { ...settings.value, ...p });

export const PALETTE = [
  '#1d1d1f', '#5f6368', '#9aa0a6', '#ffffff',
  '#dc2626', '#ea580c', '#f59e0b', '#eab308',
  '#16a34a', '#0d9488', '#0891b2', '#2563eb',
  '#4f46e5', '#9333ea', '#db2777', '#7c2d12',
];

export const HL_PALETTE = ['#ffe24a', '#a7f070', '#7fdcff', '#ff9ecf', '#ffb36b', '#c9a7ff'];
