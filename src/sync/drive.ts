// Google sign-in (Google Identity Services) and a minimal Drive v3 REST client.
//
// Two sign-in modes:
//  - Token mode (client ID only): access tokens last 1 hour; renewing needs a tap, so the
//    app renews on the next user interaction.
//  - Stay-signed-in mode (client ID + client secret of your own OAuth client): uses the
//    code flow and keeps a refresh token on the device, so sync keeps working unattended.
import { settings } from '../core/settings';
import { android, isAndroidApp, nativeToken } from '../core/platform';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const TOKEN_KEY = 'noti.drive.token';
const REFRESH_KEY = 'noti.drive.refresh';

interface Tok { value: string; exp: number }

// Minimal typing for the GIS script.
interface GisTokenClient { requestAccessToken(o?: { prompt?: string }): void }
interface GisCodeClient { requestCode(): void }
interface GisOAuth2 {
  initTokenClient(o: {
    client_id: string; scope: string; prompt?: string;
    callback: (r: { access_token?: string; expires_in?: number; error?: string }) => void;
    error_callback?: (e: { type: string }) => void;
  }): GisTokenClient;
  initCodeClient(o: {
    client_id: string; scope: string; ux_mode: 'popup'; prompt?: string;
    callback: (r: { code?: string; error?: string }) => void;
    error_callback?: (e: { type: string }) => void;
  }): GisCodeClient;
  revoke(token: string, cb?: () => void): void;
}
declare global {
  interface Window { google?: { accounts: { oauth2: GisOAuth2 } } }
}

let gisPromise: Promise<GisOAuth2> | null = null;
function loadGis(): Promise<GisOAuth2> {
  gisPromise ??= new Promise((res, rej) => {
    if (window.google?.accounts?.oauth2) return res(window.google.accounts.oauth2);
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => res(window.google!.accounts.oauth2);
    s.onerror = () => {
      gisPromise = null;
      rej(new Error('Could not load Google sign-in (offline?)'));
    };
    document.head.append(s);
  });
  return gisPromise;
}

let token: Tok | null = (() => {
  try {
    const t = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null') as Tok | null;
    return t && t.exp > Date.now() + 60_000 ? t : null;
  } catch {
    return null;
  }
})();

function saveToken(value: string, expiresIn: number) {
  token = { value, exp: Date.now() + (expiresIn - 60) * 1000 };
  localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
}

const clientId = () => settings.value.clientId.trim();
const clientSecret = () => (localStorage.getItem('noti.drive.secret') || '').trim();
export const setClientSecret = (s: string) => localStorage.setItem('noti.drive.secret', s.trim());
export const getClientSecret = clientSecret;

export function hasValidToken() {
  return !!token && token.exp > Date.now();
}

/** Has the user connected Drive on this device before? */
export function isLinked() {
  return localStorage.getItem('noti.drive.linked') === '1';
}

export class AuthNeeded extends Error {
  constructor() {
    super('Google Drive needs you to sign in again');
  }
}

/** Interactive sign-in. Must be called from a click/tap handler (it opens a popup). */
export async function connect(): Promise<void> {
  if (isAndroidApp) {
    // Google Play services: account picker + consent the first time, silent afterwards.
    const t = await nativeToken(true);
    saveToken(t, 3000);
    localStorage.setItem('noti.drive.linked', '1');
    return;
  }
  if (!clientId()) throw new Error('Add your Google OAuth client ID in Settings first');
  const gis = await loadGis();
  if (clientSecret()) {
    const code = await new Promise<string>((res, rej) => {
      gis.initCodeClient({
        client_id: clientId(), scope: SCOPE, ux_mode: 'popup', prompt: 'consent',
        callback: (r) => (r.code ? res(r.code) : rej(new Error(r.error || 'Sign-in cancelled'))),
        error_callback: (e) => rej(new Error(e.type === 'popup_closed' ? 'Sign-in cancelled' : 'Sign-in failed: ' + e.type)),
      }).requestCode();
    });
    const r = await tokenEndpoint({ code, grant_type: 'authorization_code', redirect_uri: 'postmessage' });
    if (r.refresh_token) localStorage.setItem(REFRESH_KEY, r.refresh_token);
    saveToken(r.access_token, r.expires_in);
  } else {
    await new Promise<void>((res, rej) => {
      gis.initTokenClient({
        client_id: clientId(), scope: SCOPE, prompt: isLinked() ? '' : 'consent',
        callback: (r) => {
          if (r.access_token) {
            saveToken(r.access_token, r.expires_in ?? 3600);
            res();
          } else rej(new Error(r.error || 'Sign-in failed'));
        },
        error_callback: (e) => rej(new Error(e.type === 'popup_closed' ? 'Sign-in cancelled' : 'Sign-in failed: ' + e.type)),
      }).requestAccessToken();
    });
  }
  localStorage.setItem('noti.drive.linked', '1');
}

export async function disconnect() {
  const t = token?.value;
  token = null;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem('noti.drive.linked');
  if (t && isAndroidApp) {
    android!.clearToken(t);
    return;
  }
  if (t) {
    try {
      (await loadGis()).revoke(t);
    } catch { /* offline */ }
  }
}

async function tokenEndpoint(params: Record<string, string>) {
  const body = new URLSearchParams({ client_id: clientId(), client_secret: clientSecret(), ...params });
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error_description || j.error || 'Token request failed');
  return j as { access_token: string; expires_in: number; refresh_token?: string };
}

/** A valid access token, refreshing silently when a refresh token is stored. */
export async function getToken(): Promise<string> {
  if (token && token.exp > Date.now()) return token.value;
  if (isAndroidApp) {
    if (!isLinked()) throw new AuthNeeded();
    try {
      const t = await nativeToken(false);
      saveToken(t, 3000);
      return t;
    } catch (e) {
      if (/AUTH_NEEDED/.test(String(e))) throw new AuthNeeded();
      throw e;
    }
  }
  const rt = localStorage.getItem(REFRESH_KEY);
  if (rt && clientSecret()) {
    try {
      const r = await tokenEndpoint({ refresh_token: rt, grant_type: 'refresh_token' });
      saveToken(r.access_token, r.expires_in);
      return token!.value;
    } catch (e) {
      if (/invalid_grant/i.test(String(e))) localStorage.removeItem(REFRESH_KEY);
      throw new AuthNeeded();
    }
  }
  throw new AuthNeeded();
}

// ---------------- Drive REST ----------------

export interface DFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  appProperties?: Record<string, string>;
}

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FIELDS = 'id,name,mimeType,modifiedTime,appProperties';

async function req(url: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const t = await getToken();
  const res = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${t}` } });
  if (res.status === 401 && retry) {
    if (token && isAndroidApp) android!.clearToken(token.value);
    token = null;
    localStorage.removeItem(TOKEN_KEY);
    return req(url, init, false);
  }
  if (res.status === 429 || res.status >= 500) {
    if (retry) {
      await new Promise((r) => setTimeout(r, 1500));
      return req(url, init, false);
    }
  }
  if (!res.ok) {
    let msg = `Drive error ${res.status}`;
    try {
      msg = (await res.json()).error?.message || msg;
    } catch { /* not json */ }
    throw new Error(msg);
  }
  return res;
}

const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export async function listFiles(query: string): Promise<DFile[]> {
  const out: DFile[] = [];
  let pageToken = '';
  do {
    const u = new URL(API + '/files');
    u.searchParams.set('q', query);
    u.searchParams.set('fields', `nextPageToken,files(${FIELDS})`);
    u.searchParams.set('pageSize', '1000');
    u.searchParams.set('spaces', 'drive');
    if (pageToken) u.searchParams.set('pageToken', pageToken);
    const j = await (await req(u.toString())).json();
    out.push(...j.files);
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  return out;
}

export const listChildren = (folderId: string) => listFiles(`'${q(folderId)}' in parents and trashed=false`);

export async function ensureFolder(name: string, role: string, parent?: string): Promise<string> {
  const query = `mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='notiRole' and value='${q(role)}' }` +
    (parent ? ` and '${q(parent)}' in parents` : '');
  const found = await listFiles(query);
  if (found.length) return found[0].id;
  const res = await req(API + '/files?fields=id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: parent ? [parent] : undefined, appProperties: { notiRole: role } }),
  });
  return (await res.json()).id;
}

export async function upload(o: { id?: string; name: string; parent?: string; mime: string; appProperties?: Record<string, string>; body: Blob }): Promise<DFile> {
  const meta: Record<string, unknown> = { name: o.name, mimeType: o.mime };
  if (o.appProperties) meta.appProperties = o.appProperties;
  if (!o.id && o.parent) meta.parents = [o.parent];
  const boundary = 'noti' + Math.random().toString(36).slice(2);
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\nContent-Type: ${o.mime}\r\n\r\n`,
    o.body,
    `\r\n--${boundary}--`,
  ]);
  const url = o.id ? `${UPLOAD}/files/${o.id}?uploadType=multipart&fields=${FIELDS}` : `${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`;
  const res = await req(url, { method: o.id ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
  return res.json();
}

export async function download(id: string): Promise<Blob> {
  return (await req(`${API}/files/${id}?alt=media`)).blob();
}

export async function remove(id: string) {
  try {
    await req(`${API}/files/${id}`, { method: 'DELETE' });
  } catch (e) {
    if (!/404|not found/i.test(String(e))) throw e;
  }
}

export const driveFolderUrl = (id: string) => `https://drive.google.com/drive/folders/${id}`;
