import { useMemo, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import * as store from '../core/store';
import { metas, notebooks, readOnlyApp } from '../core/store';
import type { NoteMeta } from '../core/model';
import { getNote } from '../core/db';
import { android, desktop } from '../core/platform';
import { Icon } from './icons';
import { Menu, ask, confirmDlg, pickFile, timeAgo, toast, type MenuItem } from './common';
import { SyncBadge } from './Settings';
import { pdfToPages, noteToPdf, safeFileName, shareOrDownload, downloadBlob } from '../pdf/pdf';

/** Note title from a PDF file name, without the date stamp other note apps add on export ("Bert_202612022343_25705.pdf" → "Bert"). */
function pdfTitle(name: string) {
  return name.replace(/\.pdf$/i, '').replace(/_\d{8,14}(_\d+)?$/, '').trim() || 'Imported PDF';
}


type Filter = { kind: 'all' } | { kind: 'fav' } | { kind: 'trash' } | { kind: 'nb'; id: string };
const filter = signal<Filter>({ kind: 'all' });
const sortBy = signal<'updated' | 'created' | 'title'>((localStorage.getItem('noti.sort') as 'updated') || 'updated');
const NB_COLORS = ['#2563eb', '#16a34a', '#dc2626', '#ea580c', '#9333ea', '#db2777', '#0891b2', '#5f6368'];

/** Save (download) a note as PDF, or hand it to the system share sheet. */
export async function exportNotePdf(id: string, share = false) {
  const n = await getNote(id);
  if (!n) return;
  toast('Creating PDF…');
  try {
    const blob = await noteToPdf(n);
    const name = safeFileName(n.title) + '.pdf';
    if (share) await shareOrDownload(blob, name);
    else {
      const where = await downloadBlob(blob, name);
      if (where && !android) toast('Saved ' + name + (where === 'Downloads' ? ' to Downloads' : ''));
    }
  } catch (e) {
    toast('PDF export failed: ' + (e as Error).message, 5000);
  }
}

export const canShareFiles = () => {
  if (android) return true;
  if (desktop) return false;
  try {
    return !!navigator.canShare?.({ files: [new File([''], 'x.pdf', { type: 'application/pdf' })] });
  } catch {
    return false;
  }
};

export function Library(p: { onOpen: (id: string) => void; onSettings: () => void }) {
  const ro = readOnlyApp.value;
  const [q, setQ] = useState('');
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; items: MenuItem[] } | null>(null);
  const f = filter.value;

  const list = useMemo(() => {
    const qq = q.trim().toLowerCase();
    let l = metas.value.filter((m) => (f.kind === 'trash' ? m.trashedAt : !m.trashedAt));
    if (f.kind === 'fav') l = l.filter((m) => m.favorite);
    if (f.kind === 'nb') l = l.filter((m) => m.notebookId === f.id);
    if (qq) l = l.filter((m) => m.searchText.includes(qq));
    const s = sortBy.value;
    return l.sort((a, b) => (s === 'title' ? a.title.localeCompare(b.title) : s === 'created' ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt));
  }, [metas.value, f, q, sortBy.value]);

  const heading = f.kind === 'all' ? 'All notes' : f.kind === 'fav' ? 'Favorites' : f.kind === 'trash' ? 'Recently deleted' : notebooks.value.find((n) => n.id === f.id)?.name ?? 'Notebook';
  const currentNb = f.kind === 'nb' ? f.id : null;

  const newNote = async () => {
    const n = await store.createNote(currentNb);
    p.onOpen(n.id);
  };

  /** Import one or more PDFs, each as its own note. */
  const importPdf = async () => {
    const files = await pickFile('application/pdf', true);
    if (!files.length) return;
    let last: string | null = null, done = 0;
    for (const file of files) {
      toast(files.length > 1 ? `Importing ${done + 1} of ${files.length}…` : 'Importing PDF…');
      try {
        const pages = await pdfToPages(file);
        const n = await store.createNote(currentNb, pages, pdfTitle(file.name));
        last = n.id;
        done++;
      } catch (e) {
        toast(`Could not import ${file.name}: ${(e as Error).message}`);
      }
    }
    if (files.length === 1 && last) p.onOpen(last);
    else if (done) toast(`Imported ${done} PDF${done > 1 ? 's' : ''} as notes`);
  };

  const newNotebook = async () => {
    const name = await ask('New notebook', '', 'Create');
    if (!name?.trim()) return;
    const nb = await store.saveNotebook({ name: name.trim(), color: NB_COLORS[notebooks.value.length % NB_COLORS.length] });
    filter.value = { kind: 'nb', id: nb.id };
  };

  const noteMenu = (m: NoteMeta, anchor: HTMLElement) => {
    const items: MenuItem[] = m.trashedAt
      ? [
          { label: 'Restore', icon: 'restore', onClick: () => store.restoreNote(m.id), hidden: ro },
          { label: 'Delete forever', icon: 'trash', danger: true, hidden: ro, onClick: async () => (await confirmDlg(`Delete "${m.title}" forever?`)) && store.deleteForever(m.id) },
        ]
      : [
          { label: 'Save as PDF', icon: 'pdf', onClick: () => exportNotePdf(m.id) },
          { label: 'Share as PDF…', icon: 'share', onClick: () => exportNotePdf(m.id, true), hidden: ro || !canShareFiles() },
          { label: m.favorite ? 'Remove from favorites' : 'Add to favorites', icon: 'star', onClick: () => store.toggleFavorite(m.id), hidden: ro },
          { label: 'Rename', icon: 'text', hidden: ro, onClick: async () => { const t = await ask('Rename note', m.title, 'Rename'); if (t != null) store.renameNote(m.id, t); } },
          { label: 'Move to notebook…', icon: 'folder', hidden: ro, onClick: () => setMenu({ anchor, items: moveItems(m) }) },
          { label: 'Duplicate', icon: 'copy', onClick: () => store.duplicateNote(m.id), hidden: ro },
          { label: 'Move to trash', icon: 'trash', danger: true, onClick: () => store.trashNote(m.id), hidden: ro },
        ];
    setMenu({ anchor, items });
  };

  const moveItems = (m: NoteMeta): MenuItem[] => [
    { label: 'No notebook', icon: 'notes', onClick: () => store.moveNote(m.id, null) },
    ...notebooks.value.map((nb) => ({ label: nb.name, icon: 'folder', onClick: () => store.moveNote(m.id, nb.id) })),
  ];

  const nbMenu = (id: string, anchor: HTMLElement) => {
    const nb = notebooks.value.find((n) => n.id === id)!;
    setMenu({
      anchor,
      items: [
        { label: 'Rename', icon: 'text', onClick: async () => { const t = await ask('Rename notebook', nb.name, 'Rename'); if (t?.trim()) store.saveNotebook({ ...nb, name: t.trim() }); } },
        { label: 'Change color', icon: 'palette', onClick: () => store.saveNotebook({ ...nb, color: NB_COLORS[(NB_COLORS.indexOf(nb.color) + 1) % NB_COLORS.length] }) },
        { label: 'Delete notebook', icon: 'trash', danger: true, onClick: async () => { if (await confirmDlg(`Delete notebook "${nb.name}"? Its notes are kept.`)) { store.deleteNotebook(id); filter.value = { kind: 'all' }; } } },
      ],
    });
  };

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: 0, fav: 0, trash: 0 };
    for (const m of metas.value) {
      if (m.trashedAt) { c.trash++; continue; }
      c.all++;
      if (m.favorite) c.fav++;
      if (m.notebookId) c[m.notebookId] = (c[m.notebookId] ?? 0) + 1;
    }
    return c;
  }, [metas.value]);

  const navItem = (fl: Filter, label: string, icon: string, count: number, color?: string, onMore?: (a: HTMLElement) => void) => {
    const active = JSON.stringify(fl) === JSON.stringify(f);
    return (
      <div class={'nav-item' + (active ? ' active' : '')} onClick={() => { filter.value = fl; setDrawer(false); }}>
        <span class="nav-ic" style={color ? { color } : undefined}><Icon name={icon} size={19} fill={!!color} /></span>
        <span class="nav-label">{label}</span>
        <span class="nav-count">{count || ''}</span>
        {onMore && !ro && (
          <button class="ib sm" onClick={(e) => { e.stopPropagation(); onMore(e.currentTarget as HTMLElement); }} aria-label="Notebook options"><Icon name="more" size={16} /></button>
        )}
      </div>
    );
  };

  return (
    <div class="library">
      <aside class={'sidebar' + (drawer ? ' open' : '')}>
        <div class="brand">
          <img src="./icon.svg" alt="" width={30} height={30} />
          <span>Noti{ro ? ' Viewer' : ''}</span>
        </div>
        <nav>
          {navItem({ kind: 'all' }, 'All notes', 'notes', counts.all)}
          {navItem({ kind: 'fav' }, 'Favorites', 'star', counts.fav)}
          <div class="nav-head">
            <span>Notebooks</span>
            {!ro && <button class="ib sm" onClick={newNotebook} aria-label="New notebook"><Icon name="plus" size={16} /></button>}
          </div>
          {notebooks.value.map((nb) => navItem({ kind: 'nb', id: nb.id }, nb.name, 'folder', counts[nb.id] ?? 0, nb.color, (a) => nbMenu(nb.id, a)))}
          {!notebooks.value.length && <div class="nav-empty">{ro ? 'No notebooks' : 'Tap + to add a notebook'}</div>}
          <div class="nav-sep" />
          {navItem({ kind: 'trash' }, 'Recently deleted', 'trash', counts.trash)}
        </nav>
        <div class="sidebar-foot">
          <SyncBadge onClick={p.onSettings} />
          <button class="ib" onClick={p.onSettings} aria-label="Settings"><Icon name="settings" /></button>
        </div>
      </aside>
      {drawer && <div class="drawer-scrim" onClick={() => setDrawer(false)} />}

      <main class="lib-main">
        <header class="lib-top">
          <button class="ib only-narrow" onClick={() => setDrawer(true)} aria-label="Menu"><Icon name="menu" /></button>
          <h1>{heading}</h1>
          <div class="search">
            <Icon name="search" size={18} />
            <input placeholder="Search notes" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
            {q && <button class="ib sm" onClick={() => setQ('')} aria-label="Clear"><Icon name="x" size={16} /></button>}
          </div>
          <select class="sort" value={sortBy.value} onChange={(e) => { sortBy.value = (e.target as HTMLSelectElement).value as 'updated'; localStorage.setItem('noti.sort', sortBy.value); }}>
            <option value="updated">Date modified</option>
            <option value="created">Date created</option>
            <option value="title">Title</option>
          </select>
          {f.kind === 'trash' && counts.trash > 0 && !ro && (
            <button class="btn danger" onClick={async () => (await confirmDlg('Empty Recently deleted? This cannot be undone.', 'Empty')) && store.emptyTrash()}>Empty</button>
          )}
        </header>

        {list.length === 0 ? (
          <div class="empty">
            <Icon name={f.kind === 'trash' ? 'trash' : 'notes'} size={48} />
            <p>{q ? 'No notes match your search.' : f.kind === 'trash' ? 'Nothing here. Notes you delete stay here until you empty it.' : ro ? 'No notes yet. Notes you write on the tablet appear here after they sync.' : 'No notes yet. Tap + to start writing.'}</p>
          </div>
        ) : (
          <div class="grid">
            {list.map((m) => (
              <div class="card" key={m.id} onClick={() => !m.trashedAt && p.onOpen(m.id)} onContextMenu={(e) => { e.preventDefault(); noteMenu(m, e.currentTarget as HTMLElement); }}>
                <div class="thumb">
                  {m.thumb ? <img src={m.thumb} alt="" loading="lazy" /> : <div class="thumb-blank" />}
                  {m.favorite && <span class="fav"><Icon name="star" size={16} fill /></span>}
                  {m.pageCount > 1 && <span class="pc">{m.pageCount}</span>}
                </div>
                <div class="card-info">
                  <div class="card-text">
                    <div class="card-title">{m.title}</div>
                    <div class="card-date">
                      {timeAgo(m.updatedAt)}
                      {m.notebookId && f.kind !== 'nb' && <> · {notebooks.value.find((n) => n.id === m.notebookId)?.name}</>}
                    </div>
                  </div>
                  <button class="ib sm" onClick={(e) => { e.stopPropagation(); noteMenu(m, e.currentTarget as HTMLElement); }} aria-label="Note options"><Icon name="more" size={18} /></button>
                </div>
              </div>
            ))}
          </div>
        )}

        {!ro && f.kind !== 'trash' && (
          <div class="fab-wrap">
            <button class="fab secondary" onClick={importPdf} title="Import PDF"><Icon name="import" /></button>
            <button class="fab" onClick={newNote} title="New note"><Icon name="pen" size={26} /></button>
          </div>
        )}
      </main>
      {menu && <Menu anchor={menu.anchor} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
