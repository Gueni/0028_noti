import { useEffect, useState } from 'preact/hooks';
import { effect } from '@preact/signals';
import { Library } from './Library';
import { NoteView } from './NoteView';
import { SettingsModal } from './Settings';
import { DialogHost } from './common';
import { settings } from '../core/settings';

effect(() => {
  const t = settings.value.theme;
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#16181d' : '#f6f7f9');
});

/** Tiny hash router so the Android back button / gesture works: #/ and #/note/<id> */
function useRoute() {
  const read = () => {
    const m = location.hash.match(/^#\/note\/(.+)$/);
    return m ? decodeURIComponent(m[1]) : null;
  };
  const [noteId, setNoteId] = useState(read);
  useEffect(() => {
    const f = () => setNoteId(read());
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return noteId;
}

export function App() {
  const noteId = useRoute();
  const [showSettings, setShowSettings] = useState(false);
  const open = (id: string) => (location.hash = '#/note/' + encodeURIComponent(id));
  const back = () => (history.length > 1 && location.hash.startsWith('#/note/') ? history.back() : (location.hash = '#/'));
  return (
    <>
      {noteId ? <NoteView key={noteId} id={noteId} onBack={back} /> : <Library onOpen={open} onSettings={() => setShowSettings(true)} />}
      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
      <DialogHost />
    </>
  );
}
