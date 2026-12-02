import { render } from 'preact';
import { registerSW } from 'virtual:pwa-register';
import { initDB } from './core/db';
import { readOnlyApp, refresh } from './core/store';
import { initSync, syncNow, syncState } from './sync/sync';
import { isAndroidApp, isDesktopApp } from './core/platform';
import * as drive from './sync/drive';
import { App } from './ui/App';
import './ui/styles.css';

/** Shared start-up for the tablet app (editable, two-way sync) and the PC viewer (read-only, pull only). */
export async function boot(kind: 'app' | 'viewer') {
  readOnlyApp.value = kind === 'viewer';
  initDB(kind === 'viewer' ? 'noti-viewer' : 'noti');
  await refresh();
  initSync(kind === 'viewer' ? 'pull' : 'two-way');
  render(<App />, document.getElementById('root')!);
  // The native apps ship their own copy of the app, so no offline service worker there.
  if (import.meta.env.PROD && !isAndroidApp && !isDesktopApp) registerSW({ immediate: true });
  // Android app: ask for the Google account once, on first launch.
  if (isAndroidApp && !drive.isLinked()) {
    setTimeout(() => {
      drive.connect().then(() => { syncState.value = 'idle'; return syncNow(); }, () => {});
    }, 800);
  }
}
