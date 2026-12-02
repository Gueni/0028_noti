// Noti Viewer for Windows: shows the notes that Google Drive for Desktop syncs into
// "<My Drive>/Noti", using the same web viewer as the tablet app. Read-only.
const { app, BrowserWindow, ipcMain, protocol, net, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const { pathToFileURL } = require('url');

if (process.env.NOTI_USERDATA) app.setPath('userData', process.env.NOTI_USERDATA);

protocol.registerSchemesAsPrivileged([
  { scheme: 'noti', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const WEB = path.join(__dirname, 'web');
const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
const readCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch { return {}; } };
const writeCfg = (c) => fs.writeFileSync(cfgFile(), JSON.stringify(c));

/** Finds "<My Drive>/Noti": Drive for Desktop mirror folders in the user's home, or the G: style drive. */
function findRoot() {
  if (process.env.NOTI_ROOT) return process.env.NOTI_ROOT;
  const c = readCfg();
  if (c.root && fs.existsSync(c.root)) return c.root;
  const candidates = [];
  const home = os.homedir();
  try {
    for (const n of fs.readdirSync(home)) if (/^(My Drive|Mon Drive|Mi unidad|Meine Ablage|Google Drive)/i.test(n)) candidates.push(path.join(home, n));
  } catch {}
  for (const l of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
    for (const n of ['My Drive', 'Mon Drive', 'Mi unidad', 'Meine Ablage']) candidates.push(`${l}:\${n}`);
  }
  for (const c of candidates) {
    const p = path.join(c, 'Noti');
    if (fs.existsSync(path.join(p, 'notes')) || fs.existsSync(path.join(p, 'library.json'))) return p;
  }
  return null;
}

let root = null;
let win = null;
let watcher = null;

function safe(rel) {
  if (!root) throw new Error('no root');
  const base = path.resolve(root);
  const p = path.resolve(base, rel || '.');
  if (p !== base && !p.startsWith(base + path.sep)) throw new Error('outside root');
  return p;
}

function watch() {
  watcher?.close();
  watcher = null;
  if (!root) return;
  let t = null;
  try {
    watcher = fs.watch(root, { recursive: true }, () => {
      clearTimeout(t);
      t = setTimeout(() => win?.webContents.send('noti:changed'), 1500);
    });
  } catch {}
}

ipcMain.handle('noti:root', () => {
  root = findRoot();
  watch();
  return root;
});
ipcMain.handle('noti:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose the Noti folder in your Google Drive', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  let p = r.filePaths[0];
  if (fs.existsSync(path.join(p, 'Noti'))) p = path.join(p, 'Noti');
  writeCfg({ ...readCfg(), root: p });
  root = p;
  watch();
  return root;
});
ipcMain.handle('noti:list', async (_, rel) => {
  const dir = safe(rel);
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    try {
      const st = await fsp.stat(path.join(dir, e.name));
      out.push({ name: e.name, mtime: st.mtimeMs, dir: e.isDirectory() });
    } catch {}
  }
  return out;
});
ipcMain.handle('noti:read', async (_, rel) => {
  const b = await fsp.readFile(safe(rel));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
});
ipcMain.handle('noti:savePdf', async (_, name, data) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), name), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return null;
  await fsp.writeFile(r.filePath, Buffer.from(data));
  shell.showItemInFolder(r.filePath);
  return r.filePath;
});
ipcMain.handle('noti:open', async (_, rel) => {
  const p = safe(rel);
  await shell.openPath(fs.existsSync(p) ? p : root);
});

app.whenReady().then(() => {
  protocol.handle('noti', (req) => {
    const u = new URL(req.url);
    let rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'viewer.html';
    const file = path.resolve(WEB, rel);
    if (!file.startsWith(path.resolve(WEB))) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 760, minHeight: 520,
    title: 'Noti Viewer', icon: path.join(__dirname, 'icon.png'), backgroundColor: '#16181d',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.loadURL('noti://app/viewer.html');
  // A crashed page (seen once on a first start) would leave a blank window: reload it.
  let crashes = 0;
  win.webContents.on('render-process-gone', (_, d) => {
    if (d.reason !== 'clean-exit' && ++crashes <= 3) setTimeout(() => win?.loadURL('noti://app/viewer.html'), 500);
  });
});
app.on('window-all-closed', () => app.quit());
