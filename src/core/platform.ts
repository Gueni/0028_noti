// Where the app is running: the Android app (native bridge), the Windows viewer (Electron
// bridge reading the Google Drive for Desktop folder) or a plain browser.

interface AndroidBridge {
  requestToken(interactive: boolean, cb: string): void;
  clearToken(token: string): void;
  saveFile(name: string, mime: string, base64: string): boolean;
  shareFile(name: string, mime: string, base64: string): void;
}

export interface DesktopBridge {
  /** The Noti folder inside the local Google Drive folder, or null if not found. */
  notiRoot(): Promise<string | null>;
  pickRoot(): Promise<string | null>;
  /** Entries of a folder relative to the Noti root: name + last-modified ms. */
  list(rel: string): Promise<{ name: string; mtime: number; dir: boolean }[]>;
  read(rel: string): Promise<ArrayBuffer>;
  savePdf(name: string, data: ArrayBuffer): Promise<string | null>;
  openFolder(rel: string): Promise<void>;
  onChange(cb: () => void): void;
}

declare global {
  interface Window {
    NotiAndroid?: AndroidBridge;
    notiDesktop?: DesktopBridge;
    __notiNative?: (cb: string, token: string | null, error: string | null) => void;
  }
}

export const android = typeof window !== 'undefined' ? window.NotiAndroid : undefined;
export const desktop = typeof window !== 'undefined' ? window.notiDesktop : undefined;
export const isAndroidApp = !!android;
export const isDesktopApp = !!desktop;

const pending = new Map<string, { res: (t: string) => void; rej: (e: Error) => void }>();
if (typeof window !== 'undefined') {
  window.__notiNative = (cb, token, error) => {
    const p = pending.get(cb);
    if (!p) return;
    pending.delete(cb);
    if (token) p.res(token);
    else p.rej(new Error(error || 'Sign-in failed'));
  };
}

/** Access token from Google Play services (Android app only). */
export function nativeToken(interactive: boolean): Promise<string> {
  return new Promise((res, rej) => {
    const cb = Math.random().toString(36).slice(2);
    pending.set(cb, { res, rej });
    android!.requestToken(interactive, cb);
  });
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}
