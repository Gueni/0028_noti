import type { ComponentChildren } from 'preact';
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon } from './icons';

export function Modal(p: { title: string; onClose: () => void; children: ComponentChildren; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && p.onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  return (
    <div class="backdrop" onPointerDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div class={'modal' + (p.wide ? ' wide' : '')} role="dialog" aria-label={p.title}>
        <header>
          <h2>{p.title}</h2>
          <button class="ib" onClick={p.onClose} aria-label="Close"><Icon name="x" /></button>
        </header>
        <div class="modal-body">{p.children}</div>
      </div>
    </div>
  );
}

export interface MenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  /** shows a check mark (current choice) */
  checked?: boolean;
  onClick: () => void;
  hidden?: boolean;
}

/** A popover anchored to an element. */
export function Popover(p: { anchor: HTMLElement | null; onClose: () => void; children: ComponentChildren; class?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    const a = p.anchor?.getBoundingClientRect();
    const el = ref.current;
    if (!a || !el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    let left = Math.min(window.innerWidth - w - 8, Math.max(8, a.left + a.width / 2 - w / 2));
    let top = a.bottom + 8;
    if (top + h > window.innerHeight - 8) top = Math.max(8, a.top - h - 8);
    setPos({ left, top });
  }, [p.anchor]);
  return (
    <div class="pop-backdrop" onPointerDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div ref={ref} class={'popover ' + (p.class ?? '')} style={pos ? { left: pos.left + 'px', top: pos.top + 'px' } : { visibility: 'hidden' }}>
        {p.children}
      </div>
    </div>
  );
}

export function Menu(p: { anchor: HTMLElement | null; items: MenuItem[]; onClose: () => void }) {
  return (
    <Popover anchor={p.anchor} onClose={p.onClose} class="menu">
      {p.items.filter((i) => !i.hidden).map((i) => (
        <button class={'menu-item' + (i.danger ? ' danger' : '') + (i.checked ? ' checked' : '')} onClick={() => { p.onClose(); i.onClick(); }}>
          {i.icon && <Icon name={i.icon} size={18} />}
          <span>{i.label}</span>
          {i.checked && <Icon name="check" size={16} />}
        </button>
      ))}
    </Popover>
  );
}

// ---- imperative prompt/confirm/toast ----

interface Dlg { kind: 'prompt' | 'confirm'; title: string; value?: string; ok: string; danger?: boolean; resolve: (v: string | null) => void }
const dlg = signal<Dlg | null>(null);
const toasts = signal<{ id: number; text: string }[]>([]);

export const ask = (title: string, value = '', ok = 'OK') =>
  new Promise<string | null>((resolve) => (dlg.value = { kind: 'prompt', title, value, ok, resolve }));

export const confirmDlg = (title: string, ok = 'Delete', danger = true) =>
  new Promise<boolean>((resolve) => (dlg.value = { kind: 'confirm', title, ok, danger, resolve: (v) => resolve(v !== null) }));

export function toast(text: string, ms = 2600) {
  const id = Math.random();
  toasts.value = [...toasts.value, { id, text }];
  setTimeout(() => (toasts.value = toasts.value.filter((t) => t.id !== id)), ms);
}

export function DialogHost() {
  const d = dlg.value;
  const [v, setV] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (d) {
      setV(d.value ?? '');
      setTimeout(() => input.current?.select(), 30);
    }
  }, [d]);
  const close = (val: string | null) => {
    d?.resolve(val);
    dlg.value = null;
  };
  return (
    <>
      {d && (
        <div class="backdrop" onPointerDown={(e) => e.target === e.currentTarget && close(null)}>
          <form class="modal small" onSubmit={(e) => { e.preventDefault(); close(d.kind === 'prompt' ? v : 'ok'); }}>
            <header><h2>{d.title}</h2></header>
            {d.kind === 'prompt' && (
              <div class="modal-body">
                <input ref={input} class="input" value={v} onInput={(e) => setV((e.target as HTMLInputElement).value)} />
              </div>
            )}
            <footer>
              <button type="button" class="btn" onClick={() => close(null)}>Cancel</button>
              <button type="submit" class={'btn ' + (d.danger ? 'danger' : 'primary')}>{d.ok}</button>
            </footer>
          </form>
        </div>
      )}
      <div class="toasts">{toasts.value.map((t) => <div class="toast" key={t.id}>{t.text}</div>)}</div>
    </>
  );
}

export function timeAgo(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

export function pickFile(accept: string, multiple = false): Promise<File[]> {
  return new Promise((res) => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = accept;
    i.multiple = multiple;
    i.onchange = () => res([...(i.files ?? [])]);
    i.click();
  });
}
