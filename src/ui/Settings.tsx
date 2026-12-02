import { useEffect, useState } from 'preact/hooks';
import { settings, setSettings } from '../core/settings';
import { readOnlyApp } from '../core/store';
import { PAPERS, TEMPLATES, type Template } from '../core/model';
import * as drive from '../sync/drive';
import { syncNow, syncState, syncMsg, lastSync, driveRootId, notesPendingUpload } from '../sync/sync';
import { Icon } from './icons';
import { Modal, timeAgo, toast } from './common';
import { desktop, isAndroidApp, isDesktopApp } from '../core/platform';

export function SyncBadge(p: { onClick: () => void }) {
  const s = syncState.value;
  const label =
    s === 'off' ? 'Drive not connected' :
    s === 'syncing' ? syncMsg.value || 'Syncing…' :
    s === 'auth' ? 'Tap to reconnect Drive' :
    s === 'error' ? 'Sync problem' :
    lastSync.value ? `Synced ${timeAgo(lastSync.value)}` : 'Drive connected';
  const onClick = async () => {
    if (s === 'auth') {
      try {
        await drive.connect();
        await syncNow();
      } catch (e) {
        toast((e as Error).message);
      }
    } else p.onClick();
  };
  return (
    <button class={'sync-badge ' + s} onClick={onClick} title={syncMsg.value || label}>
      <span class={s === 'syncing' ? 'spin' : ''}><Icon name={s === 'off' || s === 'auth' ? 'cloudOff' : s === 'syncing' ? 'sync' : 'cloud'} size={18} /></span>
      <span class="sync-label">{label}</span>
    </button>
  );
}

function Toggle(p: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label class="row toggle">
      <div>
        <div>{p.label}</div>
        {p.hint && <div class="hint">{p.hint}</div>}
      </div>
      <input type="checkbox" checked={p.value} onChange={(e) => p.onChange((e.target as HTMLInputElement).checked)} />
    </label>
  );
}

export function SettingsModal(p: { onClose: () => void }) {
  const ro = readOnlyApp.value;
  const s = settings.value;
  const [cid, setCid] = useState(s.clientId);
  const [secret, setSecret] = useState(drive.getClientSecret());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [usage, setUsage] = useState('');
  const linked = syncState.value !== 'off';
  const [folder, setFolder] = useState<string | null>(null);
  useEffect(() => {
    desktop?.notiRoot().then(setFolder);
  }, [syncState.value]);

  useEffect(() => {
    navigator.storage?.estimate?.().then((e) => {
      if (e.usage != null) setUsage(`${(e.usage / 1048576).toFixed(1)} MB used on this device`);
    });
  }, []);

  const connect = async () => {
    if (!isAndroidApp) {
      setSettings({ clientId: cid.trim() });
      drive.setClientSecret(secret);
    }
    setBusy(true);
    setErr('');
    try {
      await drive.connect();
      syncState.value = 'idle';
      toast('Google Drive connected');
      await syncNow();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    await drive.disconnect();
    syncState.value = 'off';
    toast('Disconnected. Your notes stay on this device.');
  };

  return (
    <Modal title="Settings" onClose={p.onClose} wide>
      {isDesktopApp && (
        <section>
          <h3><Icon name="drive" size={18} /> Notes folder</h3>
          <p class="hint">Noti Viewer reads your notes from Google Drive for Desktop on this PC. Nothing to sign in to, and it never changes your notes.</p>
          <div class="row">
            <div>
              <div><b>{folder ?? 'Noti folder not found yet'}</b></div>
              <div class="hint">{syncMsg.value || (lastSync.value ? `Updated ${timeAgo(lastSync.value)}` : '')}</div>
            </div>
            <div class="row-actions">
              <button class="btn" onClick={() => syncNow()}>Refresh</button>
              <button class="btn" onClick={async () => { const r = await desktop!.pickRoot(); if (r) { setFolder(r); syncNow(); } }}>Change…</button>
            </div>
          </div>
          {folder && <button class="btn link" onClick={() => desktop!.openFolder('PDF')}>Open the PDF copies in Explorer</button>}
        </section>
      )}
      {!isDesktopApp && <section>
        <h3><Icon name="drive" size={18} /> Google Drive sync</h3>
        <p class="hint">
          {ro
            ? 'Sign in with the same Google account as your tablet to see your notes here. This viewer only reads from Drive and never changes your notes.'
            : 'Your notes are saved on this tablet and copied to a "Noti" folder in your Google Drive automatically, with a PDF copy of each note in Noti/PDF.'}
        </p>
        {!linked && isAndroidApp && (
          <button class="btn primary" disabled={busy} onClick={connect}>{busy ? 'Connecting…' : 'Connect Google Drive'}</button>
        )}
        {err && <p class="hint selectable" style={{ color: 'var(--danger)' }}>{err}</p>}
        {!linked && !isAndroidApp && (
          <>
            <label class="field">
              <span>OAuth client ID</span>
              <input class="input" value={cid} placeholder="1234-abc.apps.googleusercontent.com" onInput={(e) => setCid((e.target as HTMLInputElement).value)} />
            </label>
            <label class="field">
              <span>Client secret <em>(optional: keeps you signed in so sync never stops)</em></span>
              <input class="input" type="password" value={secret} placeholder="GOCSPX-…" onInput={(e) => setSecret((e.target as HTMLInputElement).value)} />
            </label>
            <p class="hint">Allowed origin to add to that client in Google Cloud: <code>{location.origin}</code>. Full steps are in SETUP.md.</p>
            <button class="btn primary" disabled={busy || !cid.trim()} onClick={connect}>{busy ? 'Connecting…' : 'Connect Google Drive'}</button>
          </>
        )}
        {linked && (
          <>
            <div class="row">
              <div>
                <div>Status: <b>{syncState.value === 'syncing' ? 'syncing' : syncState.value === 'auth' ? 'sign-in expired' : syncState.value === 'error' ? 'error' : 'connected'}</b></div>
                <div class="hint">
                  {syncMsg.value || (lastSync.value ? `Last sync ${timeAgo(lastSync.value)}` : 'Not synced yet')}
                  {!ro && notesPendingUpload() > 0 && ` · ${notesPendingUpload()} note(s) waiting to upload`}
                </div>
              </div>
              <div class="row-actions">
                {syncState.value === 'auth' && <button class="btn primary" onClick={connect}>Reconnect</button>}
                <button class="btn" disabled={syncState.value === 'syncing'} onClick={() => syncNow()}>Sync now</button>
              </div>
            </div>
            {driveRootId.value && (
              <a class="btn link" href={drive.driveFolderUrl(driveRootId.value)} target="_blank" rel="noopener">Open Noti folder in Google Drive ↗</a>
            )}
            {!ro && <Toggle label="Sync automatically" hint="Uploads changes a few seconds after you stop writing" value={s.autoSync} onChange={(v) => setSettings({ autoSync: v })} />}
            {!ro && <Toggle label="Keep PDF copies in Drive" hint="Noti/PDF holds a PDF of every note, readable anywhere" value={s.pdfCopies} onChange={(v) => setSettings({ pdfCopies: v })} />}
            <button class="btn danger subtle" onClick={disconnect}>Disconnect Drive</button>
          </>
        )}
      </section>}

      {!ro && (
        <section>
          <h3><Icon name="pen" size={18} /> Pen & touch</h3>
          <Toggle label="Draw with finger" hint="Off: only the stylus writes; fingers scroll and zoom (palm rejection)" value={s.fingerDraws} onChange={(v) => setSettings({ fingerDraws: v })} />
          <label class="row">
            <div>
              <div>Stylus side button</div>
              <div class="hint">While held down</div>
            </div>
            <select class="input narrow" value={s.barrel} onChange={(e) => setSettings({ barrel: (e.target as HTMLSelectElement).value as 'eraser' })}>
              <option value="eraser">Eraser</option>
              <option value="lasso">Lasso select</option>
              <option value="none">Nothing</option>
            </select>
          </label>
          <Toggle label="Draw and hold to make shapes" hint="Pause at the end of a stroke to snap it into a clean line, arrow, rectangle, circle or triangle" value={s.holdToShape} onChange={(v) => setSettings({ holdToShape: v })} />
          <p class="hint">Two-finger tap = undo. Pinch to zoom. Tap a study tape to reveal what's under it.</p>
        </section>
      )}

      <section>
        <h3><Icon name="palette" size={18} /> Appearance</h3>
        <label class="row">
          <div>Theme</div>
          <select class="input narrow" value={s.theme} onChange={(e) => setSettings({ theme: (e.target as HTMLSelectElement).value as 'system' })}>
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        {!ro && (
          <>
            <label class="row">
              <div>Default page template</div>
              <select class="input narrow" value={s.defaultTemplate} onChange={(e) => setSettings({ defaultTemplate: (e.target as HTMLSelectElement).value as Template })}>
                {TEMPLATES.map((t) => <option value={t.id}>{t.name}</option>)}
              </select>
            </label>
            <label class="row">
              <div>Default paper color</div>
              <div class="swatches">
                {PAPERS.map((pp) => (
                  <button class={'swatch paper' + (s.defaultPaper === pp.id ? ' on' : '')} style={{ background: pp.id }} title={pp.name} onClick={() => setSettings({ defaultPaper: pp.id })} />
                ))}
              </div>
            </label>
          </>
        )}
      </section>
      {usage && <p class="hint center">{usage}</p>}
    </Modal>
  );
}
