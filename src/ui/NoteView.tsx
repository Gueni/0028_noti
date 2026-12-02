import { useEffect, useRef, useState } from 'preact/hooks';
import { Editor, type ScrollMode, type SelectionInfo, type ViewInfo } from '../ink/editor';
import { settings, setSettings } from '../core/settings';
import * as db from '../core/db';
import * as store from '../core/store';
import { openNoteId, readOnlyApp } from '../core/store';
import type { AudioClip, Note, Page, Template } from '../core/model';
import { PAPERS, TEMPLATES, newPage, uid } from '../core/model';
import { tools, setTools, type Tool, PALETTE, HL_PALETTE } from '../core/settings';
import { remoteUpdate, schedule } from '../sync/sync';
import { pdfToPages } from '../pdf/pdf';
import { Icon } from './icons';
import { Menu, Modal, Popover, confirmDlg, pickFile, toast, type MenuItem } from './common';
import { exportNotePdf, canShareFiles } from './Library';
import { drawStroke, makeThumb } from '../ink/render';
import { signal } from '@preact/signals';

const TOOLS: { id: Tool; icon: string; label: string }[] = [
  { id: 'pen', icon: 'pen', label: 'Pen' },
  { id: 'highlighter', icon: 'highlighter', label: 'Highlighter' },
  { id: 'eraser', icon: 'eraser', label: 'Eraser' },
  { id: 'lasso', icon: 'lasso', label: 'Lasso select' },
  { id: 'shape', icon: 'shapes', label: 'Shapes' },
  { id: 'text', icon: 'text', label: 'Text' },
  { id: 'tape', icon: 'tape', label: 'Study tape' },
  { id: 'laser', icon: 'laser', label: 'Laser pointer' },
  { id: 'hand', icon: 'hand', label: 'Scroll' },
];

const PENS = [
  { id: 'ballpoint', name: 'Ballpoint' },
  { id: 'fountain', name: 'Fountain' },
  { id: 'pencil', name: 'Pencil' },
  { id: 'brush', name: 'Brush' },
  { id: 'marker', name: 'Marker' },
] as const;

export function NoteView(p: { id: string; onBack: () => void }) {
  const ro = readOnlyApp.value;
  const host = useRef<HTMLDivElement>(null);
  const ed = useRef<Editor | null>(null);
  const noteRef = useRef<Note | null>(null);
  const saveT = useRef(0);
  const dirty = useRef(false);
  const [title, setTitle] = useState('');
  const [view, setView] = useState<ViewInfo>({ page: 0, total: 1, zoom: 1 });
  const [hist, setHist] = useState({ u: false, r: false });
  const [sel, setSel] = useState<SelectionInfo | null>(null);
  const [pop, setPop] = useState<{ kind: string; anchor: HTMLElement } | null>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; items: MenuItem[] } | null>(null);
  const [modal, setModal] = useState<'pagestyle' | 'pages' | 'audio' | null>(null);
  const [tapesShown, setTapesShown] = useState(true);
  const [audio, setAudio] = useState<AudioClip[]>([]);
  const [missing, setMissing] = useState(false);
  /** current pages, for the thumbnails sidebar */
  const [pageList, setPageList] = useState<Page[]>([]);
  const mode = settings.value.scrollMode;
  const railOpen = settings.value.thumbsOpen;

  // ---- load note + create editor ----
  useEffect(() => {
    let alive = true;
    openNoteId.value = p.id;
    db.getNote(p.id).then((n) => {
      if (!alive) return;
      if (!n) return setMissing(true);
      noteRef.current = n;
      setTitle(n.title);
      setAudio(n.audio ?? []);
      setPageList(n.pages);
      ed.current = new Editor(host.current!, n.pages, ro, {
        onChange: (pages) => {
          n.pages = pages;
          setPageList(pages);
          queueSave();
        },
        onSelection: setSel,
        onView: setView,
        onHistory: (u, r) => setHist({ u, r }),
      }, settings.value.scrollMode);
    });
    return () => {
      alive = false;
      flushSave();
      ed.current?.dispose();
      ed.current = null;
      openNoteId.value = null;
      if (!ro) schedule(800);
    };
  }, [p.id]);

  // Newer version arrived from Drive while open (edited on another device).
  useEffect(() => {
    const r = remoteUpdate.value;
    if (r.id !== p.id || !ed.current) return;
    db.getNote(p.id).then((n) => {
      if (!n || !ed.current) return;
      noteRef.current = n;
      setTitle(n.title);
      setAudio(n.audio ?? []);
      ed.current.replaceContent(n.pages);
      setPageList(n.pages);
      toast('Updated from another device');
    });
  }, [remoteUpdate.value]);

  const queueSave = () => {
    dirty.current = true;
    clearTimeout(saveT.current);
    saveT.current = window.setTimeout(flushSave, 600);
  };
  const flushSave = () => {
    clearTimeout(saveT.current);
    saveT.current = 0;
    const n = noteRef.current;
    if (n && !ro && dirty.current) {
      dirty.current = false;
      void store.saveNote(n);
    }
  };
  const mutate = (fn: (n: Note) => void) => {
    const n = noteRef.current;
    if (!n || ro) return;
    fn(n);
    queueSave();
  };
  const setPages = (fn: (pages: Page[]) => Page[]) => {
    const e = ed.current;
    if (!e) return;
    e.setPages(fn(e.pages));
  };

  // ---- keyboard shortcuts (handy with a keyboard cover or on PC) ----
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return;
      const e2 = ed.current;
      if (!e2) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z' && !ro) { e.preventDefault(); e.shiftKey ? e2.redo() : e2.undo(); }
      else if (mod && e.key.toLowerCase() === 'y' && !ro) { e.preventDefault(); e2.redo(); }
      else if (mod && e.key.toLowerCase() === 'c') e2.copySelection();
      else if (mod && e.key.toLowerCase() === 'x' && !ro) e2.cutSelection();
      else if (mod && e.key.toLowerCase() === 'v' && !ro) e2.paste();
      else if ((e.key === 'Delete' || e.key === 'Backspace') && !ro) e2.deleteSelection();
      else if (e.key === 'Escape') e2.clearSelection();
      else if (e.key === 'PageDown') e2.nextPage(1);
      else if (e.key === 'PageUp') e2.nextPage(-1);
      else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !mod && e2.scrollMode !== 'vertical') e2.nextPage(e.key === 'ArrowRight' ? 1 : -1);
      else if (!mod && !ro) {
        const map: Record<string, Tool> = { p: 'pen', h: 'highlighter', e: 'eraser', l: 'lasso', s: 'shape', t: 'text' };
        if (map[e.key]) setTools({ tool: map[e.key] });
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  if (missing) {
    return (
      <div class="empty full">
        <p>This note no longer exists.</p>
        <button class="btn" onClick={p.onBack}>Back</button>
      </div>
    );
  }

  const t = tools.value;
  const pickTool = (id: Tool, anchor: HTMLElement) => {
    if (t.tool === id && ['pen', 'highlighter', 'eraser', 'shape', 'text', 'tape'].includes(id)) setPop({ kind: id, anchor });
    else setTools({ tool: id });
    if (id !== 'lasso') ed.current?.clearSelection();
  };
  const useColor = (c: string) => {
    const fav = [c, ...t.favoriteColors.filter((x) => x !== c)].slice(0, 6);
    setTools({ penColor: c, favoriteColors: fav, tool: ['pen', 'shape', 'text'].includes(t.tool) ? t.tool : 'pen' });
    if (sel) ed.current?.recolorSelection(c);
  };

  const addPage = (after = view.page) => {
    const n = noteRef.current!;
    const cur = ed.current!.pages[after];
    const pg = newPage(cur && !cur.bg ? cur.template : n.template, cur && !cur.bg ? cur.paper : n.paper, cur?.w, cur && !cur.bg ? cur.h : undefined);
    setPages((ps) => [...ps.slice(0, after + 1), pg, ...ps.slice(after + 1)]);
    setTimeout(() => ed.current?.scrollToPage(after + 1), 30);
  };

  const insertImage = async () => {
    const files = await pickFile('image/*');
    for (const f of files) {
      const asset = await db.storeBlob(f);
      const img = new Image();
      img.src = URL.createObjectURL(f);
      await img.decode();
      ed.current?.insertImage(asset, img.naturalWidth, img.naturalHeight);
      setTools({ tool: 'lasso' });
    }
  };

  const insertPdf = async () => {
    const [f] = await pickFile('application/pdf');
    if (!f) return;
    toast('Importing PDF…');
    const pages = await pdfToPages(f);
    const at = view.page;
    setPages((ps) => [...ps.slice(0, at + 1), ...pages, ...ps.slice(at + 1)]);
    toast(`Inserted ${pages.length} page(s)`);
  };

  const moreItems = (): MenuItem[] => [
    { label: 'Save as PDF', icon: 'pdf', onClick: () => { flushSave(); setTimeout(() => exportNotePdf(p.id), 50); } },
    { label: 'Share as PDF…', icon: 'share', hidden: ro || !canShareFiles(), onClick: () => { flushSave(); setTimeout(() => exportNotePdf(p.id, true), 50); } },
    { label: tapesShown ? 'Reveal all study tapes' : 'Cover with study tapes again', icon: tapesShown ? 'eye' : 'eyeOff', onClick: () => { ed.current?.toggleTapes(!tapesShown); setTapesShown(!tapesShown); } },
    { label: 'Add page', icon: 'plus', onClick: () => addPage(), hidden: ro },
    { label: 'Pages…', icon: 'pages', onClick: () => setModal('pages'), hidden: ro },
    { label: 'Page style (template & paper)…', icon: 'notes', onClick: () => setModal('pagestyle'), hidden: ro },
    { label: 'Insert image', icon: 'image', onClick: insertImage, hidden: ro },
    { label: 'Insert PDF pages', icon: 'import', onClick: insertPdf, hidden: ro },
    { label: 'Voice recordings', icon: 'mic', onClick: () => setModal('audio') },
    { label: 'Focus timer (25 min)', icon: 'timer', onClick: () => startFocus(), hidden: ro },
    { label: noteRef.current?.favorite ? 'Remove from favorites' : 'Add to favorites', icon: 'star', onClick: () => mutate((n) => (n.favorite = !n.favorite)), hidden: ro },
    { label: 'Clear this page', icon: 'eraser', danger: true, hidden: ro, onClick: async () => { if (await confirmDlg('Erase everything on this page?', 'Clear')) setPages((ps) => ps.map((pg, i) => (i === view.page ? { ...pg, els: [] } : pg))); } },
    { label: 'Move note to trash', icon: 'trash', danger: true, hidden: ro, onClick: async () => { flushSave(); await store.trashNote(p.id); p.onBack(); } },
  ];

  const MODES: { id: ScrollMode; label: string; icon: string }[] = [
    { id: 'vertical', label: 'Continuous, vertical', icon: 'scrollV' },
    { id: 'horizontal', label: 'Continuous, horizontal', icon: 'scrollH' },
    { id: 'single', label: 'One page at a time', icon: 'single' },
    { id: 'double', label: 'Two pages side by side', icon: 'double' },
  ];
  const setMode = (m: ScrollMode) => {
    setSettings({ scrollMode: m });
    ed.current?.setScrollMode(m);
  };
  const modeItems = (): MenuItem[] => MODES.map((m) => ({ label: m.label, icon: m.icon, checked: mode === m.id, onClick: () => setMode(m.id) }));
  const step = mode === 'double' ? 2 : 1;

  const pageBadge = (
    <div class="page-nav">
      <button onClick={() => ed.current?.nextPage(-1)} disabled={view.page === 0} aria-label="Previous page"><Icon name="left" size={18} /></button>
      <span>{view.page + 1}{mode === 'double' && view.page + 1 < view.total ? `–${view.page + 2}` : ''} / {view.total} · {Math.round(view.zoom * 100)}%</span>
      <button onClick={() => ed.current?.nextPage(1)} disabled={view.page + step >= view.total} aria-label="Next page"><Icon name="right" size={18} /></button>
    </div>
  );

  return (
    <div class="note-screen">
      <header class="note-top">
        <button class="ib" onClick={p.onBack} aria-label="Back"><Icon name="back" /></button>
        <button class={'ib' + (railOpen ? ' on' : '')} onClick={() => setSettings({ thumbsOpen: !railOpen })} aria-label="Page thumbnails" title="Page thumbnails"><Icon name="sidebar" /></button>
        <input
          class="title-input"
          value={title}
          readOnly={ro}
          onInput={(e) => setTitle((e.target as HTMLInputElement).value)}
          onBlur={() => mutate((n) => (n.title = title.trim() || 'Untitled note'))}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <FocusTimer />
        {!ro && (
          <>
            <button class="ib" disabled={!hist.u} onClick={() => ed.current?.undo()} aria-label="Undo"><Icon name="undo" /></button>
            <button class="ib" disabled={!hist.r} onClick={() => ed.current?.redo()} aria-label="Redo"><Icon name="redo" /></button>
          </>
        )}
        <button class="ib hide-narrow" onClick={() => ed.current?.zoomBy(1 / 1.25)} aria-label="Zoom out"><Icon name="zoomOut" /></button>
        <button class="ib hide-narrow" onClick={() => ed.current?.zoomBy(1.25)} aria-label="Zoom in"><Icon name="zoomIn" /></button>
        <button class="ib" onClick={() => ed.current?.fitWidth()} aria-label="Fit width"><Icon name="fit" /></button>
        <button class="ib" onClick={(e) => setMenu({ anchor: e.currentTarget as HTMLElement, items: modeItems() })} aria-label="Page scrolling" title="Page scrolling"><Icon name={MODES.find((m) => m.id === mode)?.icon ?? 'scrollV'} /></button>
        {!ro && <button class="ib" onClick={() => addPage()} aria-label="Add page"><Icon name="plus" /></button>}
        {ro && <button class="ib" onClick={() => exportNotePdf(p.id)} aria-label="Save as PDF"><Icon name="pdf" /></button>}
        <button class="ib" onClick={(e) => setMenu({ anchor: e.currentTarget as HTMLElement, items: moreItems() })} aria-label="More"><Icon name="more" /></button>
      </header>

      {!ro && (
        <div class="toolbar">
          <div class="tools">
            {TOOLS.map((x) => (
              <button class={'tool' + (t.tool === x.id ? ' on' : '')} title={x.label} aria-label={x.label} onClick={(e) => pickTool(x.id, e.currentTarget as HTMLElement)}>
                <Icon name={x.icon} />
                {x.id === 'pen' && <span class="tool-dot" style={{ background: t.penColor }} />}
                {x.id === 'highlighter' && <span class="tool-dot" style={{ background: t.hlColor }} />}
              </button>
            ))}
            <span class="tb-sep" />
            <button class="tool" title="Insert image" onClick={insertImage}><Icon name="image" /></button>
            <button class="tool" title="Voice recording" onClick={() => setModal('audio')}><Icon name="mic" /></button>
          </div>
          <div class="quick-colors">
            {t.favoriteColors.slice(0, 6).map((c) => (
              <button class={'swatch' + (t.penColor === c && ['pen', 'shape', 'text'].includes(t.tool) ? ' on' : '')} style={{ background: c }} onClick={() => useColor(c)} aria-label={'Color ' + c} />
            ))}
            <button class="swatch more" onClick={(e) => setPop({ kind: 'pen', anchor: e.currentTarget as HTMLElement })} aria-label="More colors"><Icon name="palette" size={16} /></button>
          </div>
        </div>
      )}

      <div class="note-body">
      {railOpen && (
        <ThumbRail
          pages={pageList}
          current={view.page}
          pair={mode === 'double'}
          onGo={(i) => {
            ed.current?.scrollToPage(i);
            if (window.innerWidth <= 560) setSettings({ thumbsOpen: false });
          }}
          onAdd={ro ? undefined : () => addPage(pageList.length - 1)}
        />
      )}
      <div class="canvas-wrap">
        <div class="canvas-host" ref={host} />
        {pageBadge}
        {sel && !ro && (
          <div class="sel-bar" style={{ left: `clamp(150px, ${sel.rect.x + sel.rect.w / 2}px, calc(100% - 150px))`, top: `${sel.rect.y > 64 ? sel.rect.y - 56 : sel.rect.y + sel.rect.h + 14}px` }}>
            <button onClick={() => ed.current?.cutSelection()} title="Cut"><Icon name="cut" size={18} /></button>
            <button onClick={() => ed.current?.copySelection()} title="Copy"><Icon name="copy" size={18} /></button>
            <button onClick={() => ed.current?.duplicateSelection()} title="Duplicate"><Icon name="plus" size={18} /></button>
            <button onClick={(e) => setPop({ kind: 'recolor', anchor: e.currentTarget as HTMLElement })} title="Change color"><Icon name="palette" size={18} /></button>
            <button onClick={() => ed.current?.orderSelection(true)} title="Bring to front"><Icon name="front" size={18} /></button>
            <button onClick={() => ed.current?.deleteSelection()} title="Delete" class="danger"><Icon name="trash" size={18} /></button>
          </div>
        )}
        {!sel && !ro && t.tool === 'lasso' && ed.current?.canPaste() && (
          <button class="paste-chip" onClick={() => ed.current?.paste()}><Icon name="paste" size={16} /> Paste</button>
        )}
      </div>
      </div>

      {pop && <ToolPopover kind={pop.kind} anchor={pop.anchor} onClose={() => setPop(null)} onColor={useColor} onRecolor={(c) => ed.current?.recolorSelection(c)} onClearPage={() => setPages((ps) => ps.map((pg, i) => (i === view.page ? { ...pg, els: [] } : pg)))} />}
      {menu && <Menu anchor={menu.anchor} items={menu.items} onClose={() => setMenu(null)} />}
      {modal === 'pagestyle' && ed.current && (
        <PageStyleModal
          page={ed.current.pages[view.page]}
          onClose={() => setModal(null)}
          onApply={(tpl, paper, all) => {
            setPages((ps) => ps.map((pg, i) => (all || i === view.page ? { ...pg, template: tpl, paper } : pg)));
            mutate((n) => { n.template = tpl; n.paper = paper; });
          }}
        />
      )}
      {modal === 'pages' && ed.current && (
        <PagesModal pages={ed.current.pages} current={view.page} onClose={() => setModal(null)} onGo={(i) => { ed.current?.scrollToPage(i); setModal(null); }} onChange={(ps) => ed.current?.setPages(ps)} />
      )}
      {modal === 'audio' && (
        <AudioModal
          clips={audio}
          readOnly={ro}
          onClose={() => setModal(null)}
          onChange={(clips) => { setAudio(clips); mutate((n) => (n.audio = clips)); }}
        />
      )}
    </div>
  );
}

// ---------------- tool options ----------------

function ToolPopover(p: { kind: string; anchor: HTMLElement; onClose: () => void; onColor: (c: string) => void; onRecolor: (c: string) => void; onClearPage: () => void }) {
  const t = tools.value;
  const colorGrid = (cur: string, set: (c: string) => void, pal = PALETTE) => (
    <div class="palette">
      {pal.map((c) => <button class={'swatch' + (cur === c ? ' on' : '')} style={{ background: c }} onClick={() => set(c)} aria-label={c} />)}
      <label class="swatch custom" title="Custom color">
        <input type="color" value={cur} onInput={(e) => set((e.target as HTMLInputElement).value)} />
      </label>
    </div>
  );
  const slider = (label: string, v: number, min: number, max: number, step: number, set: (n: number) => void) => (
    <label class="slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={v} onInput={(e) => set(Number((e.target as HTMLInputElement).value))} />
      <b>{v}</b>
    </label>
  );
  let body;
  switch (p.kind) {
    case 'pen':
      body = (
        <>
          <div class="seg">
            {PENS.map((x) => <button class={t.pen === x.id ? 'on' : ''} onClick={() => setTools({ pen: x.id, tool: 'pen' })}>{x.name}</button>)}
          </div>
          <PenPreview />
          {slider('Size', t.penSize, 0.5, 30, 0.5, (n) => setTools({ penSize: n }))}
          {colorGrid(t.penColor, p.onColor)}
        </>
      );
      break;
    case 'highlighter':
      body = (
        <>
          {slider('Size', t.hlSize, 6, 60, 1, (n) => setTools({ hlSize: n }))}
          {colorGrid(t.hlColor, (c) => setTools({ hlColor: c, tool: 'highlighter' }), HL_PALETTE)}
        </>
      );
      break;
    case 'eraser':
      body = (
        <>
          <div class="seg">
            <button class={t.eraserMode === 'stroke' ? 'on' : ''} onClick={() => setTools({ eraserMode: 'stroke' })}>Whole stroke</button>
            <button class={t.eraserMode === 'partial' ? 'on' : ''} onClick={() => setTools({ eraserMode: 'partial' })}>Partial</button>
          </div>
          {slider('Size', t.eraserSize, 4, 80, 1, (n) => setTools({ eraserSize: n }))}
          <button class="btn danger subtle full" onClick={async () => { p.onClose(); if (await confirmDlg('Erase everything on this page?', 'Clear')) p.onClearPage(); }}>Clear page</button>
        </>
      );
      break;
    case 'shape':
      body = (
        <>
          <div class="seg wrap">
            {(['line', 'arrow', 'rect', 'ellipse', 'triangle'] as const).map((k) => (
              <button class={t.shape === k ? 'on' : ''} onClick={() => setTools({ shape: k })}>{{ line: 'Line', arrow: 'Arrow', rect: 'Rectangle', ellipse: 'Ellipse', triangle: 'Triangle' }[k]}</button>
            ))}
          </div>
          <label class="row toggle"><span>Filled</span><input type="checkbox" checked={t.shapeFill} onChange={(e) => setTools({ shapeFill: (e.target as HTMLInputElement).checked })} /></label>
          {slider('Line width', t.penSize, 0.5, 20, 0.5, (n) => setTools({ penSize: n }))}
          {colorGrid(t.penColor, p.onColor)}
          <p class="hint">Tip: with the pen, draw a shape and hold still to snap it.</p>
        </>
      );
      break;
    case 'text':
      body = (
        <>
          <div class="seg">
            {(['sans', 'serif', 'mono', 'hand'] as const).map((f) => <button class={t.textFont === f ? 'on' : ''} onClick={() => setTools({ textFont: f })}>{{ sans: 'Sans', serif: 'Serif', mono: 'Mono', hand: 'Hand' }[f]}</button>)}
          </div>
          {slider('Size', t.textSize, 10, 72, 1, (n) => setTools({ textSize: n }))}
          {colorGrid(t.penColor, p.onColor)}
        </>
      );
      break;
    case 'tape':
      body = (
        <>
          <p class="hint">Drag to cover answers, key terms or translations. Tap a tape to peek; tap again to hide.</p>
          {colorGrid(t.tapeColor, (c) => setTools({ tapeColor: c }), ['#f4a261', '#e76f51', '#2a9d8f', '#457b9d', '#8d99ae', '#6d597a'])}
        </>
      );
      break;
    case 'recolor':
      body = colorGrid('', (c) => { p.onRecolor(c); p.onClose(); });
      break;
  }
  return <Popover anchor={p.anchor} onClose={p.onClose} class="tool-pop">{body}</Popover>;
}

function PenPreview() {
  const ref = useRef<HTMLCanvasElement>(null);
  const t = tools.value;
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    const dpr = window.devicePixelRatio || 1;
    c.width = 260 * dpr;
    c.height = 50 * dpr;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, 260, 50);
    const pts: [number, number, number][] = [];
    for (let i = 0; i <= 40; i++) {
      const x = 16 + i * 5.7;
      pts.push([x, 25 + Math.sin(i / 6.5) * 12, 0.25 + 0.7 * Math.sin((i / 40) * Math.PI)]);
    }
    drawStroke(ctx, { id: 'preview', type: 'stroke', pen: t.pen, color: t.penColor, size: t.penSize, points: pts, pr: true }, false);
  }, [t.pen, t.penColor, t.penSize]);
  return <canvas ref={ref} class="pen-preview" style={{ width: '260px', height: '50px' }} />;
}

// ---------------- page thumbnails sidebar ----------------

/** Thumbnails by page object. Pages are immutable, so an edited page is a new object and gets redrawn. */
const thumbCache = new WeakMap<Page, string>();

function ThumbRail(p: { pages: Page[]; current: number; pair: boolean; onGo: (i: number) => void; onAdd?: () => void }) {
  const [, bump] = useState(0);
  const rail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    // Wait for a pause in writing, then draw the missing thumbnails one at a time.
    const t = setTimeout(async () => {
      for (const pg of p.pages) {
        if (!alive) return;
        if (thumbCache.has(pg)) continue;
        try {
          thumbCache.set(pg, await makeThumb(pg));
        } catch { continue; }
        if (alive) bump((x) => x + 1);
        await new Promise((r) => setTimeout(r, 0));
      }
    }, p.pages.some((pg) => thumbCache.has(pg)) ? 700 : 0);
    return () => { alive = false; clearTimeout(t); };
  }, [p.pages]);
  // Keep the current page in view in the sidebar.
  useEffect(() => {
    rail.current?.querySelector<HTMLElement>(`[data-i="${p.current}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [p.current]);
  const on = (i: number) => i === p.current || (p.pair && i === p.current + 1);
  return (
    <aside class="thumb-rail" ref={rail}>
      {p.pages.map((pg, i) => {
        const src = thumbCache.get(pg);
        return (
          <div data-i={i}>
            <button class={'rail-thumb' + (on(i) ? ' on' : '')} onClick={() => p.onGo(i)} aria-label={`Page ${i + 1}`}>
              {src ? <img src={src} alt="" style={{ aspectRatio: `${pg.w} / ${pg.h}` }} /> : <div class="thumb-blank" style={{ aspectRatio: `${pg.w} / ${pg.h}` }} />}
            </button>
            <span class="rail-num">{i + 1}</span>
          </div>
        );
      })}
      {p.onAdd && <button class="rail-add" onClick={p.onAdd} aria-label="Add page"><Icon name="plus" /></button>}
    </aside>
  );
}

// ---------------- page style / pages / audio ----------------

function PageStyleModal(p: { page: Page; onClose: () => void; onApply: (t: Template, paper: string, all: boolean) => void }) {
  const [tpl, setTpl] = useState<Template>(p.page.template);
  const [paper, setPaper] = useState(p.page.paper);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  useEffect(() => {
    (async () => {
      const out: Record<string, string> = {};
      for (const t of TEMPLATES) out[t.id] = await makeThumb({ ...newPage(t.id, paper) });
      setThumbs(out);
    })();
  }, [paper]);
  return (
    <Modal title="Page style" onClose={p.onClose} wide>
      <div class="tpl-grid">
        {TEMPLATES.map((t) => (
          <button class={'tpl' + (tpl === t.id ? ' on' : '')} onClick={() => setTpl(t.id)}>
            {thumbs[t.id] ? <img src={thumbs[t.id]} alt="" /> : <div class="thumb-blank" />}
            <span>{t.name}</span>
          </button>
        ))}
      </div>
      <div class="row">
        <span>Paper</span>
        <div class="swatches">
          {PAPERS.map((pp) => <button class={'swatch paper' + (paper === pp.id ? ' on' : '')} style={{ background: pp.id }} title={pp.name} onClick={() => setPaper(pp.id)} />)}
        </div>
      </div>
      {p.page.bg && <p class="hint">This page is a PDF page; the template only shows on regular pages.</p>}
      <footer>
        <button class="btn" onClick={() => { p.onApply(tpl, paper, false); p.onClose(); }}>Apply to this page</button>
        <button class="btn primary" onClick={() => { p.onApply(tpl, paper, true); p.onClose(); }}>Apply to all pages</button>
      </footer>
    </Modal>
  );
}

function PagesModal(p: { pages: Page[]; current: number; onClose: () => void; onGo: (i: number) => void; onChange: (ps: Page[]) => void }) {
  const [pages, setPages] = useState(p.pages);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    (async () => {
      for (const pg of pages) {
        if (thumbs[pg.id] || !alive) continue;
        const t = await makeThumb(pg);
        if (alive) setThumbs((o) => ({ ...o, [pg.id]: t }));
      }
    })();
    return () => { alive = false; };
  }, [pages]);
  const update = (ps: Page[]) => {
    setPages(ps);
    p.onChange(ps);
  };
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= pages.length) return;
    const ps = pages.slice();
    [ps[i], ps[j]] = [ps[j], ps[i]];
    update(ps);
  };
  return (
    <Modal title={`Pages (${pages.length})`} onClose={p.onClose} wide>
      <div class="pages-grid">
        {pages.map((pg, i) => (
          <div class={'page-card' + (i === p.current ? ' on' : '')}>
            <button class="page-thumb" onClick={() => p.onGo(i)}>
              {thumbs[pg.id] ? <img src={thumbs[pg.id]} alt="" /> : <div class="thumb-blank" />}
              <span>{i + 1}</span>
            </button>
            <div class="page-actions">
              <button class="ib sm" onClick={() => move(i, -1)} disabled={i === 0} title="Move up"><Icon name="up" size={16} /></button>
              <button class="ib sm" onClick={() => move(i, 1)} disabled={i === pages.length - 1} title="Move down"><Icon name="down" size={16} /></button>
              <button class="ib sm" title="Duplicate" onClick={() => update([...pages.slice(0, i + 1), { ...structuredClone(pg), id: uid() }, ...pages.slice(i + 1)])}><Icon name="copy" size={16} /></button>
              <button class="ib sm danger" title="Delete page" disabled={pages.length === 1} onClick={() => update(pages.filter((_, k) => k !== i))}><Icon name="trash" size={16} /></button>
            </div>
          </div>
        ))}
      </div>
      <p class="hint">Deleting a page can be undone with Undo.</p>
    </Modal>
  );
}

function AudioModal(p: { clips: AudioClip[]; readOnly: boolean; onClose: () => void; onChange: (c: AudioClip[]) => void }) {
  const [rec, setRec] = useState<{ mr: MediaRecorder; t0: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    (async () => {
      for (const c of p.clips) {
        if (urls[c.id]) continue;
        const a = await db.getAsset(c.asset);
        if (a && alive) setUrls((u) => ({ ...u, [c.id]: URL.createObjectURL(a.blob) }));
      }
    })();
    return () => { alive = false; };
  }, [p.clips]);
  useEffect(() => {
    if (!rec) return;
    const i = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(i);
  }, [rec]);

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      const t0 = Date.now();
      mr.ondataavailable = (e) => chunks.push(e.data);
      mr.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
        const asset = await db.storeBlob(blob);
        const d = new Date();
        p.onChange([...p.clips, { id: uid(), asset, name: `Recording ${d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}`, duration: (Date.now() - t0) / 1000, createdAt: Date.now() }]);
      };
      mr.start(1000);
      setRec({ mr, t0 });
    } catch {
      toast('Microphone permission is needed to record');
    }
  };
  const stop = () => {
    rec?.mr.stop();
    setRec(null);
  };
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  return (
    <Modal title="Voice recordings" onClose={() => { stop(); p.onClose(); }}>
      {!p.readOnly && (
        <div class="rec-row">
          {rec ? (
            <button class="btn danger" onClick={stop}><Icon name="stop" size={18} /> Stop · {fmt((now - rec.t0) / 1000)}</button>
          ) : (
            <button class="btn primary" onClick={start}><Icon name="mic" size={18} /> Record</button>
          )}
          <span class="hint">Recordings are saved with the note and synced to Drive.</span>
        </div>
      )}
      {!p.clips.length && <p class="hint">No recordings in this note.</p>}
      {p.clips.map((c) => (
        <div class="clip">
          <div class="clip-name">{c.name} <span class="hint">({fmt(c.duration)})</span></div>
          {urls[c.id] && <audio controls src={urls[c.id]} preload="metadata" />}
          {!p.readOnly && (
            <button class="ib sm danger" onClick={async () => (await confirmDlg('Delete this recording?')) && p.onChange(p.clips.filter((x) => x.id !== c.id))}><Icon name="trash" size={16} /></button>
          )}
        </div>
      ))}
    </Modal>
  );
}

// ---------------- focus timer ----------------

const focusEnd = signal<number>(Number(localStorage.getItem('noti.focusEnd') || 0));
function startFocus(min = 25) {
  focusEnd.value = Date.now() + min * 60_000;
  localStorage.setItem('noti.focusEnd', String(focusEnd.value));
  toast(`Focus timer started: ${min} minutes`);
}

function FocusTimer() {
  const [, tick] = useState(0);
  const end = focusEnd.value;
  useEffect(() => {
    if (!end) return;
    const i = setInterval(() => {
      tick((x) => x + 1);
      if (Date.now() >= end) {
        focusEnd.value = 0;
        localStorage.removeItem('noti.focusEnd');
        navigator.vibrate?.([200, 100, 200]);
        toast('Focus session done. Take a 5 minute break!', 6000);
      }
    }, 1000);
    return () => clearInterval(i);
  }, [end]);
  if (!end || end < Date.now()) return null;
  const s = Math.max(0, Math.round((end - Date.now()) / 1000));
  return (
    <button class="focus-pill" title="Tap to stop" onClick={() => { focusEnd.value = 0; localStorage.removeItem('noti.focusEnd'); }}>
      <Icon name="timer" size={16} /> {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
    </button>
  );
}
