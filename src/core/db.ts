import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Asset, Note, NoteMeta, Notebook } from './model';
import { noteSearchText } from './model';

interface NotiDB extends DBSchema {
  notes: { key: string; value: Note };
  metas: { key: string; value: NoteMeta };
  notebooks: { key: string; value: Notebook };
  assets: { key: string; value: Asset };
  kv: { key: string; value: unknown };
}

let dbp: Promise<IDBPDatabase<NotiDB>> | null = null;

/** The PC viewer uses its own database so it can never push anything back. */
export function initDB(name: string) {
  dbp = openDB<NotiDB>(name, 1, {
    upgrade(db) {
      db.createObjectStore('notes', { keyPath: 'id' });
      db.createObjectStore('metas', { keyPath: 'id' });
      db.createObjectStore('notebooks', { keyPath: 'id' });
      db.createObjectStore('assets', { keyPath: 'id' });
      db.createObjectStore('kv');
    },
  });
  // Ask the browser not to evict our data under storage pressure.
  navigator.storage?.persist?.().catch(() => {});
}

function db() {
  if (!dbp) throw new Error('DB not initialised');
  return dbp;
}

export async function getNote(id: string) {
  return (await db()).get('notes', id);
}

export async function getMeta(id: string) {
  return (await db()).get('metas', id);
}

export async function allMetas() {
  return (await db()).getAll('metas');
}

/** Save a note body and refresh its listing record (thumbnail is kept unless given). */
export async function putNote(note: Note, extra: Partial<NoteMeta> = {}) {
  const d = await db();
  const tx = d.transaction(['notes', 'metas'], 'readwrite');
  const prev = await tx.objectStore('metas').get(note.id);
  const meta: NoteMeta = {
    thumb: null,
    ...prev,
    id: note.id,
    title: note.title,
    notebookId: note.notebookId,
    favorite: note.favorite,
    trashedAt: note.trashedAt,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    pageCount: note.pages.length,
    searchText: noteSearchText(note),
    ...extra,
  };
  await tx.objectStore('notes').put(note);
  await tx.objectStore('metas').put(meta);
  await tx.done;
  return meta;
}

export async function patchMeta(id: string, patch: Partial<NoteMeta>) {
  const d = await db();
  const m = await d.get('metas', id);
  if (m) await d.put('metas', { ...m, ...patch });
}

export async function deleteNote(id: string) {
  const d = await db();
  const tx = d.transaction(['notes', 'metas'], 'readwrite');
  await tx.objectStore('notes').delete(id);
  await tx.objectStore('metas').delete(id);
  await tx.done;
}

export async function allNotebooks() {
  return (await db()).getAll('notebooks');
}

export async function putNotebook(nb: Notebook) {
  await (await db()).put('notebooks', nb);
}

export async function getAsset(id: string) {
  return (await db()).get('assets', id);
}

export async function putAsset(a: Asset) {
  await (await db()).put('assets', a);
}

export async function hasAsset(id: string) {
  return (await (await db()).getKey('assets', id)) !== undefined;
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get('kv', key)) as T | undefined;
}

export async function kvSet(key: string, value: unknown) {
  await (await db()).put('kv', value, key);
}

/** Content-addressed asset id, so identical files are stored and uploaded once. */
export async function hashBlob(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h).slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function storeBlob(blob: Blob): Promise<string> {
  const id = await hashBlob(blob);
  if (!(await hasAsset(id))) await putAsset({ id, mime: blob.type || 'application/octet-stream', blob });
  return id;
}
