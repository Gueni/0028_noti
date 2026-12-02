# Noti

A handwriting note app for Android tablets, with Google Drive sync, PDF export, and a read-only viewer for the PC. **Setup: see [SETUP.md](SETUP.md).**

## Features

**Writing and drawing**
- Five pens (ballpoint, fountain, pencil, brush, marker) that respond to stylus pressure, plus a highlighter that doesn't cover the ink
- Palm rejection: only the stylus writes and fingers scroll or zoom (you can let fingers draw in Settings)
- Stylus eraser end, and a side-button action you choose (eraser or lasso)
- Eraser that removes whole strokes or only the part you rub over, with adjustable size and a "clear page" option
- Draw-and-hold shape snapping: pause at the end of a stroke and it becomes a clean line, arrow, rectangle, ellipse, triangle or polygon. There is also a separate shape tool with fill.
- Lasso selection: move, resize, cut, copy, paste, duplicate, recolor, bring to front, delete
- Text boxes in four fonts, image insertion, and a laser pointer for presenting
- Undo and redo (also a two-finger tap), pinch zoom, momentum scrolling, keyboard shortcuts

**Study**
- **Study tape**: cover answers, definitions or translations, then tap to reveal them one at a time (or all at once)
- Cornell, lined, grid, dotted, to-do, music and isometric page templates, with 7 paper colors including dark
- Import a PDF (lecture slides, worksheets) and write on it, or insert PDF pages into an existing note
- Voice recordings saved with the note
- 25-minute focus timer

**Organizing**
- Notebooks with colors, favorites, search (titles and typed text), sorting
- Recently deleted with restore, duplicate, move, rename
- Page manager: reorder, duplicate, delete, jump to page
- Light and dark theme

**Sync and export**
- Automatic two-way sync with a `Noti` folder in Google Drive. Works offline and catches up when you're back online.
- Every note also kept as a PDF in `Drive/Noti/PDF`
- Save as PDF (to Downloads) or Share as PDF (Android share sheet)
- **PC viewer** (`viewer.html`): installs as a Windows app, read-only, shows the same notebooks, exports PDF

## Not included yet (Samsung Notes has these)
- Converting handwriting to typed text, and searching inside handwriting
- Audio playback that replays the strokes in sync with a recording
- Locking notes with a password or fingerprint
- Collaboration and sharing a note with other people

## Tech
Vite + TypeScript + Preact. Ink is drawn with `perfect-freehand` on a two-layer canvas. `pdfjs-dist` imports PDFs and `jspdf` exports them. Notes are stored locally in IndexedDB (`idb`). Sync uses Google Identity Services and the Drive v3 REST API with the `drive.file` scope. The service worker (`vite-plugin-pwa`) lets it work offline.

```
src/core   data model, local database, settings, app state
src/ink    canvas editor, rendering, geometry, shape recognition, asset loading
src/pdf    PDF import / export
src/sync   Google sign-in, Drive client, sync engine
src/ui     screens (library, note editor, settings) and shared UI pieces
```
