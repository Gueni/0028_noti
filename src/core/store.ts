// App-wide state and the actions that change notes and notebooks.
import { signal } from '@preact/signals';
import * as db from './db';
import type { Note, NoteMeta, Notebook, Page } from './model';
import { newNote, uid } from './model';
import { settings } from './settings';
import { makeThumb } from '../ink/render';

export const metas = signal<NoteMeta[]>([]);
export const notebooks = signal<Notebook[]>([]);
/** Note currently open in the editor (sync won't overwrite it under the user's pen). */
export const openNoteId = signal<string | null>(null);
export const readOnlyApp = signal(false);

let changeListener: () => void = () => {};
/** The sync engine registers here to hear about local edits. */
export const onLocalChange = (fn: () => void) => (changeListener = fn);

export async function refresh() {
  const [m, nb] = await Promise.all([db.allMetas(), db.allNotebooks()]);
  metas.value = m;
  notebooks.value = nb.filter((n) => !n.deleted).sort((a, b) => a.name.localeCompare(b.name));
}

export async function createNote(notebookId: string | null, pages?: Page[], title?: string): Promise<Note> {
  const n = newNote(notebookId, settings.value.defaultTemplate, settings.value.defaultPaper);
  if (pages?.length) n.pages = pages;
  if (title) n.title = title;
  await saveNote(n, true);
  return n;
}

const thumbTimers = new Map<string, number>();

/** Persist a note. Thumbnails are regenerated a little later to keep writing smooth. */
export async function saveNote(n: Note, thumbNow = false) {
  n.updatedAt = Math.max(Date.now(), n.updatedAt + 1);
  await db.putNote(n);
  clearTimeout(thumbTimers.get(n.id));
  const doThumb = async () => {
    try {
      const thumb = await makeThumb(n.pages[0]);
      await db.patchMeta(n.id, { thumb });
      await refresh();
    } catch { /* thumbnail is best effort */ }
  };
  if (thumbNow) await doThumb();
  else thumbTimers.set(n.id, window.setTimeout(doThumb, 1500));
  await refresh();
  changeListener();
}

export async function updateNote(id: string, fn: (n: Note) => void) {
  const n = await db.getNote(id);
  if (!n) return;
  fn(n);
  await saveNote(n);
}

export const trashNote = (id: string) => updateNote(id, (n) => (n.trashedAt = Date.now()));
export const restoreNote = (id: string) => updateNote(id, (n) => (n.trashedAt = null));
export const toggleFavorite = (id: string) => updateNote(id, (n) => (n.favorite = !n.favorite));
export const renameNote = (id: string, title: string) => updateNote(id, (n) => (n.title = title.trim() || 'Untitled note'));
export const moveNote = (id: string, notebookId: string | null) => updateNote(id, (n) => (n.notebookId = notebookId));

export async function duplicateNote(id: string) {
  const n = await db.getNote(id);
  if (!n) return;
  const copy: Note = { ...structuredClone(n), id: uid(), title: n.title + ' (copy)', createdAt: Date.now(), favorite: false };
  await saveNote(copy, true);
}

/** Permanently delete; the tombstone tells other devices to delete it too. */
export async function deleteForever(id: string) {
  const t = (await db.kvGet<Record<string, number>>('tombstones')) ?? {};
  t[id] = Date.now();
  await db.kvSet('tombstones', t);
  await db.deleteNote(id);
  await refresh();
  changeListener();
}

export async function emptyTrash() {
  for (const m of metas.value.filter((m) => m.trashedAt)) await deleteForever(m.id);
}

export async function saveNotebook(nb: Partial<Notebook> & { name: string }) {
  const full: Notebook = { ...nb, id: nb.id ?? uid(), color: nb.color ?? '#2563eb', updatedAt: Date.now() };
  await db.putNotebook(full);
  await refresh();
  changeListener();
  return full;
}

export async function deleteNotebook(id: string) {
  const nb = notebooks.value.find((n) => n.id === id);
  if (!nb) return;
  // Notes inside move to "No notebook" rather than being deleted.
  for (const m of metas.value.filter((m) => m.notebookId === id)) await moveNote(m.id, null);
  await db.putNotebook({ ...nb, deleted: true, updatedAt: Date.now() });
  await refresh();
  changeListener();
}
