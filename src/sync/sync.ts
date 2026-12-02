// Two-way sync between this device and a "Noti" folder in Google Drive.
//
// Drive layout (all created by the app, scope drive.file):
//   Noti/library.json          notebooks + deletion tombstones
//   Noti/notes/note_<id>.json  one file per note   (appProperties: noteId, rev)
//   Noti/assets/asset_<hash>   images, PDFs, audio (content-addressed, uploaded once)
//   Noti/PDF/<title>.pdf       readable PDF copy of every note (optional)
//
// Each note carries `updatedAt` (its revision). Locally we remember the revision last
// synced; if both sides changed since then, the remote version is kept as a conflict copy.
import { signal } from '@preact/signals';
import * as db from '../core/db';
import type { Note, NoteMeta, Notebook } from '../core/model';
import { assetIdsOf, uid } from '../core/model';
import { settings } from '../core/settings';
import { metas, onLocalChange, openNoteId, refresh } from '../core/store';
import { makeThumb } from '../ink/render';
import { noteToPdf, safeFileName } from '../pdf/pdf';
import * as drive from './drive';
import { isAndroidApp, isDesktopApp, desktop } from '../core/platform';
import { runLocalPull } from './local';

export type SyncState = 'off' | 'idle' | 'syncing' | 'error' | 'auth';
export const syncState = signal<SyncState>(drive.isLinked() || isDesktopApp ? 'idle' : 'off');
export const syncMsg = signal('');
export const lastSync = signal<number>(Number(localStorage.getItem('noti.lastSync') || 0));
export const driveRootId = signal<string | null>(localStorage.getItem('noti.rootId'));
/** Bumped when the open note was replaced by a newer version from Drive. */
export const remoteUpdate = signal<{ id: string; n: number }>({ id: '', n: 0 });

let mode: 'two-way' | 'pull' = 'two-way';
let running: Promise<void> | null = null;
let again = false;
let timer = 0;

interface Library {
  notebooks: Notebook[];
  tombstones: Record<string, number>;
  updatedAt: number;
}

export function initSync(m: 'two-way' | 'pull') {
  mode = m;
  if (m === 'two-way') onLocalChange(() => schedule(15_000));
  desktop?.onChange(() => schedule(1500));
  // Periodic + on-resume sync keeps devices in step.
  setInterval(() => schedule(0), m === 'pull' ? 60_000 : 120_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') schedule(500);
    else if (mode === 'two-way') schedule(0); // push before the tablet sleeps
  });
  window.addEventListener('online', () => schedule(1000));
  // An expired sign-in is renewed on the user's next tap (popups need a gesture).
  document.addEventListener('pointerup', () => {
    if (syncState.value === 'auth' && drive.isLinked() && !isAndroidApp && !drive.getClientSecret() && !openNoteId.value) {
      drive.connect().then(() => schedule(0), () => {});
    }
  }, true);
  if (drive.isLinked() || isDesktopApp) schedule(isDesktopApp ? 100 : 1500);
}

export function schedule(ms: number) {
  if (!isDesktopApp && (!drive.isLinked() || (!isAndroidApp && !settings.value.clientId))) return;
  if (!settings.value.autoSync && ms > 0) return;
  clearTimeout(timer);
  timer = window.setTimeout(() => void syncNow(), ms);
}

export function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        await runSync();
      } while (again);
      syncState.value = 'idle';
      syncMsg.value = '';
      lastSync.value = Date.now();
      localStorage.setItem('noti.lastSync', String(lastSync.value));
    } catch (e) {
      if (e instanceof drive.AuthNeeded) {
        syncState.value = 'auth';
        syncMsg.value = 'Tap to reconnect Google Drive';
      } else {
        syncState.value = navigator.onLine ? 'error' : 'idle';
        syncMsg.value = navigator.onLine ? String((e as Error).message || e) : 'Offline: changes will sync later';
        console.warn('sync failed', e);
      }
    } finally {
      running = null;
    }
  })();
  return running;
}

async function runSync() {
  if (isDesktopApp) {
    syncState.value = 'syncing';
    syncMsg.value = 'Reading Google Drive folder…';
    await runLocalPull((m) => (syncMsg.value = m));
    await refresh();
    return;
  }
  syncState.value = 'syncing';
  syncMsg.value = 'Syncing…';
  await drive.getToken();

  const root = await drive.ensureFolder('Noti', 'root');
  driveRootId.value = root;
  localStorage.setItem('noti.rootId', root);
  const [notesDir, assetsDir] = await Promise.all([
    drive.ensureFolder('notes', 'notes', root),
    drive.ensureFolder('assets', 'assets', root),
  ]);
  const pdfDir = mode === 'two-way' && settings.value.pdfCopies ? await drive.ensureFolder('PDF', 'pdf', root) : null;

  const [rootFiles, noteFiles, assetFiles, pdfFiles] = await Promise.all([
    drive.listChildren(root),
    drive.listChildren(notesDir),
    drive.listChildren(assetsDir),
    pdfDir ? drive.listChildren(pdfDir) : Promise.resolve([]),
  ]);

  // ---- library: notebooks + tombstones ----
  const libFile = rootFiles.find((f) => f.appProperties?.kind === 'library');
  let remoteLib: Library = { notebooks: [], tombstones: {}, updatedAt: 0 };
  if (libFile) {
    try {
      remoteLib = JSON.parse(await (await drive.download(libFile.id)).text());
    } catch { /* corrupt or empty: rebuild */ }
  }
  const localTomb = (await db.kvGet<Record<string, number>>('tombstones')) ?? {};
  const tomb: Record<string, number> = { ...remoteLib.tombstones };
  for (const [k, v] of Object.entries(localTomb)) tomb[k] = Math.max(tomb[k] ?? 0, v);
  // Forget tombstones after 90 days.
  for (const [k, v] of Object.entries(tomb)) if (Date.now() - v > 90 * 864e5) delete tomb[k];

  const localNbs = await db.allNotebooks();
  const nbMap = new Map<string, Notebook>();
  for (const nb of [...remoteLib.notebooks, ...localNbs]) {
    const cur = nbMap.get(nb.id);
    if (!cur || nb.updatedAt > cur.updatedAt) nbMap.set(nb.id, nb);
  }
  for (const nb of nbMap.values()) {
    const l = localNbs.find((x) => x.id === nb.id);
    if (!l || l.updatedAt !== nb.updatedAt) await db.putNotebook(nb);
  }
  await db.kvSet('tombstones', tomb);

  // ---- notes ----
  const remoteById = new Map(noteFiles.filter((f) => f.appProperties?.noteId).map((f) => [f.appProperties!.noteId, f]));
  const localMetas = await db.allMetas();
  const localById = new Map(localMetas.map((m) => [m.id, m]));
  const remoteAssets = new Map(assetFiles.map((f) => [f.appProperties?.assetId ?? f.name.replace(/^asset_/, '').replace(/.w+$/, ''), f]));
  const ids = new Set([...remoteById.keys(), ...localById.keys()]);
  let done = 0;
  const toPdf: Note[] = [];

  for (const id of ids) {
    done++;
    syncMsg.value = `Syncing ${done}/${ids.size}…`;
    let r = remoteById.get(id);
    let l = localById.get(id);
    const t = tomb[id];

    if (t) {
      // Deleted on some device: remove everywhere unless edited after the deletion.
      if (l && l.updatedAt <= t) {
        await db.deleteNote(id);
        l = undefined;
      }
      if (r && Number(r.appProperties?.rev ?? 0) <= t) {
        if (mode === 'two-way') await drive.remove(r.id);
        r = undefined;
      }
      const pdf = pdfFiles.find((f) => f.appProperties?.noteId === id);
      if (pdf && !l && mode === 'two-way') await drive.remove(pdf.id);
      if (!l && !r) continue;
    }

    const rRev = r ? Number(r.appProperties?.rev ?? 0) : 0;
    const lRev = l?.updatedAt ?? 0;
    const base = l?.syncedRev ?? 0;

    if (r && (!l || rRev > lRev || (mode === 'pull' && rRev !== lRev))) {
      if (l && mode === 'two-way' && lRev > base && rRev > base) {
        // Both changed: keep ours, save theirs as a separate copy.
        await pullNote(r, remoteAssets, { asCopy: true });
        await pushNote(id, r.id, notesDir, remoteAssets, assetsDir, toPdf);
      } else if (openNoteId.value === id && mode === 'two-way' && lRev > base) {
        // Being edited right now and only we changed it: push instead.
        await pushNote(id, r.id, notesDir, remoteAssets, assetsDir, toPdf);
      } else {
        await pullNote(r, remoteAssets);
        if (openNoteId.value === id) remoteUpdate.value = { id, n: remoteUpdate.value.n + 1 };
      }
    } else if (l && mode === 'two-way' && (!r || lRev > rRev)) {
      await pushNote(id, r?.id, notesDir, remoteAssets, assetsDir, toPdf);
    } else if (l && !r && mode === 'pull') {
      // Viewer: the note no longer exists in Drive.
      await db.deleteNote(id);
    }
  }

  // ---- PDF copies (throttled for the note being written in) ----
  if (pdfDir) {
    const pdfRevs = (await db.kvGet<Record<string, { rev: number; at: number }>>('pdfRevs')) ?? {};
    const allMetas = await db.allMetas();
    for (const m of allMetas) {
      const existing = pdfFiles.find((f) => f.appProperties?.noteId === m.id);
      if (m.trashedAt) {
        if (existing) await drive.remove(existing.id);
        delete pdfRevs[m.id];
        continue;
      }
      const pr = pdfRevs[m.id];
      if (pr && pr.rev === m.updatedAt && existing) continue;
      if (openNoteId.value === m.id && pr && Date.now() - pr.at < 10 * 60_000) continue;
      const note = toPdf.find((n) => n.id === m.id) ?? (await db.getNote(m.id));
      if (!note) continue;
      syncMsg.value = `Saving PDF: ${note.title}`;
      const blob = await noteToPdf(note);
      await drive.upload({
        id: existing?.id, name: safeFileName(note.title) + '.pdf', parent: pdfDir, mime: 'application/pdf',
        appProperties: { noteId: note.id }, body: blob,
      });
      pdfRevs[m.id] = { rev: m.updatedAt, at: Date.now() };
      await db.kvSet('pdfRevs', pdfRevs);
    }
    await db.kvSet('pdfRevs', pdfRevs);
  }

  // ---- push library ----
  if (mode === 'two-way') {
    const lib: Library = { notebooks: [...nbMap.values()], tombstones: tomb, updatedAt: Date.now() };
    const changed = JSON.stringify({ n: lib.notebooks, t: lib.tombstones }) !== JSON.stringify({ n: remoteLib.notebooks, t: remoteLib.tombstones });
    if (changed || !libFile) {
      await drive.upload({ id: libFile?.id, name: 'library.json', parent: root, mime: 'application/json', appProperties: { kind: 'library' }, body: new Blob([JSON.stringify(lib)]) });
    }
  }
  await refresh();
}

async function pushNote(id: string, fileId: string | undefined, notesDir: string, remoteAssets: Map<string, drive.DFile>, assetsDir: string, toPdf: Note[]) {
  const note = await db.getNote(id);
  if (!note) return;
  for (const aid of assetIdsOf(note)) {
    if (remoteAssets.has(aid)) continue;
    const a = await db.getAsset(aid);
    if (!a) continue;
    const f = await drive.upload({ name: 'asset_' + aid + extFor(a.mime), parent: assetsDir, mime: a.mime, appProperties: { assetId: aid }, body: a.blob });
    remoteAssets.set(aid, f);
  }
  const f = await drive.upload({
    id: fileId, name: `note_${id}.json`, parent: notesDir, mime: 'application/json',
    appProperties: { noteId: id, rev: String(note.updatedAt), title: note.title.slice(0, 100) },
    body: new Blob([JSON.stringify(note)], { type: 'application/json' }),
  });
  await db.patchMeta(id, { syncedRev: note.updatedAt, driveId: f.id });
  toPdf.push(note);
}

async function pullNote(f: drive.DFile, remoteAssets: Map<string, drive.DFile>, o: { asCopy?: boolean } = {}) {
  const note = JSON.parse(await (await drive.download(f.id)).text()) as Note;
  for (const aid of assetIdsOf(note)) {
    if (await db.hasAsset(aid)) continue;
    const rf = remoteAssets.get(aid);
    if (!rf) continue;
    const blob = await drive.download(rf.id);
    await db.putAsset({ id: aid, mime: rf.mimeType, blob: blob.type ? blob : new Blob([blob], { type: rf.mimeType }) });
  }
  let extra: Partial<NoteMeta> = { syncedRev: note.updatedAt, driveId: f.id };
  if (o.asCopy) {
    note.id = uid();
    note.title += ' (conflict copy)';
    note.updatedAt = Date.now();
    extra = {};
  }
  let thumb: string | null = null;
  try {
    thumb = await makeThumb(note.pages[0]);
  } catch { /* best effort */ }
  await db.putNote(note, { ...extra, thumb });
}

export function extFor(mime: string) {
  const m: Record<string, string> = { 'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'audio/webm': '.webm', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3' };
  return m[mime.split(';')[0]] ?? '';
}

/** For the settings screen. */
export function notesPendingUpload() {
  return metas.value.filter((m) => (m.syncedRev ?? 0) < m.updatedAt).length;
}
