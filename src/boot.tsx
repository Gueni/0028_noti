import { render } from 'preact';
import { registerSW } from 'virtual:pwa-register';
import { initDB } from './core/db';
import { readOnlyApp, refresh } from './core/store';
import { initSync } from './sync/sync';
import { App } from './ui/App';
import './ui/styles.css';

/** Shared start-up for the tablet app (editable, two-way sync) and the PC viewer (read-only, pull only). */
export async function boot(kind: 'app' | 'viewer') {
  readOnlyApp.value = kind === 'viewer';
  initDB(kind === 'viewer' ? 'noti-viewer' : 'noti');
  await refresh();
  initSync(kind === 'viewer' ? 'pull' : 'two-way');
  render(<App />, document.getElementById('root')!);
  if (import.meta.env.PROD) registerSW({ immediate: true });
}
