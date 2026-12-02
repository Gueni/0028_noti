// Windows viewer: reads notes straight from the Noti folder that Google Drive for Desktop
// keeps on this PC (no Google sign-in needed, same idea as Pika's desktop app).
import * as db from '../core/db';
import type { Note, Notebook } from '../core/model';
import { assetIdsOf } from '../core/model';
import { desktop } from '../core/platform';
import { makeThumb } from '../ink/render';

const dec = new TextDecoder();

function sniffMime(b: Uint8Array, name: string): string {
  const ext = name.split('.').pop()?.toLowerCase();
  const byExt: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', webm: 'audio/webm', ogg: 'audio/ogg', m4a: 'audio/mp4', mp3: 'audio/mpeg' };
  if (ext && byExt[ext]) return byExt[ext];
  const h = (n: number) => b[n];
  if (h(0) === 0x25 && h(1) === 0x50 && h(2) === 0x44 && h(3) === 0x46) return 'application/pdf';
  if (h(0) === 0x89 && h(1) === 0x50) return 'image/png';
  if (h(0) === 0xff && h(1) === 0xd8) return 'image/jpeg';
  if (h(0) === 0x52 && h(1) === 0x49 && h(8) === 0x57) return 'image/webp';
  if (h(0) === 0x1a && h(1) === 0x45) return 'audio/webm';
  if (h(0) === 0x4f && h(1) === 0x67) return 'audio/ogg';
  return 'application/octet-stream';
}

export async function runLocalPull(progress: (m: string) => void) {
  const d = desktop!;
  const root = await d.notiRoot();
  if (!root) throw new Error('No "Noti" folder found in Google Drive on this PC yet. It appears after the tablet syncs for the first time.');

  // Notebooks
  try {
    const lib = JSON.parse(dec.decode(await d.read('library.json'))) as { notebooks: Notebook[] };
    const local = new Map((await db.allNotebooks()).map((n) => [n.id, n]));
    for (const nb of lib.notebooks ?? []) if (local.get(nb.id)?.updatedAt !== nb.updatedAt) await db.putNotebook(nb);
  } catch { /* no library yet */ }

  const noteFiles = (await d.list('notes').catch(() => [])).filter((f) => /^note_.+\.json$/.test(f.name));
  const assetFiles = await d.list('assets').catch(() => []);
  const assetName = new Map(assetFiles.map((f) => [f.name.replace(/^asset_/, '').replace(/\.\w+$/, ''), f.name]));
  const mtimes = (await db.kvGet<Record<string, number>>('localMtimes')) ?? {};
  const seen = new Set<string>();

  let i = 0;
  for (const f of noteFiles) {
    i++;
    const id = f.name.slice(5, -5);
    seen.add(id);
    if (mtimes[id] === f.mtime && (await db.getMeta(id))) continue;
    progress(`Loading notes ${i}/${noteFiles.length}…`);
    let note: Note;
    try {
      note = JSON.parse(dec.decode(await d.read('notes/' + f.name)));
    } catch {
      continue; // still being written by Drive; next pass picks it up
    }
    for (const aid of assetIdsOf(note)) {
      if (await db.hasAsset(aid)) continue;
      const name = assetName.get(aid);
      if (!name) continue;
      const buf = new Uint8Array(await d.read('assets/' + name));
      await db.putAsset({ id: aid, mime: sniffMime(buf, name), blob: new Blob([buf], { type: sniffMime(buf, name) }) });
    }
    let thumb: string | null = null;
    try {
      thumb = await makeThumb(note.pages[0]);
    } catch { /* best effort */ }
    await db.putNote(note, { thumb, syncedRev: note.updatedAt });
    mtimes[id] = f.mtime;
  }
  // Notes deleted on the tablet disappear here too.
  for (const m of await db.allMetas()) {
    if (!seen.has(m.id)) {
      await db.deleteNote(m.id);
      delete mtimes[m.id];
    }
  }
  await db.kvSet('localMtimes', mtimes);
}
