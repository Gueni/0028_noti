# Noti: setup (about 15 minutes, once)

Noti is a web app that installs like a normal app. The **tablet app** (`index.html`) is for writing. The **PC viewer** (`viewer.html`) only reads your notes. Both get your notes from a `Noti` folder in your Google Drive.

You need to do three things once:

1. Put the app on the web over HTTPS (Android only installs apps from HTTPS sites).
2. Create a free Google OAuth client so the app may use your Drive.
3. Install it on the tablet and on the PC.

---

## 1. Put the app online

Build it first:

```bash
npm install
npm run build        # output goes to dist/
```

**Option A: GitHub Pages (free, updates automatically).**
1. Create a GitHub repository and push this folder to it (`main` or `master` branch).
2. In the repository, open **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. The workflow in `.github/workflows/deploy.yml` builds and publishes the app every time you push.
   The address will be `https://<your-user>.github.io/<repo>/`.

**Option B: Netlify (drag and drop).**
Sign in at https://app.netlify.com, choose **Add new site → Deploy manually**, and drag the `dist` folder onto the page. You get an address like `https://something.netlify.app`.

The address you end up with is your **app URL**. The viewer is at the same address followed by `viewer.html`.

## 2. Create the Google OAuth client

1. Go to https://console.cloud.google.com, create a project (for example "Noti"), and select it.
2. **APIs & Services → Library**: search for **Google Drive API** and click **Enable**.
3. **APIs & Services → OAuth consent screen** (also called "Google Auth Platform"):
   - User type: **External**. App name: Noti. Fill in your email where it is asked for.
   - Scopes: add `.../auth/drive.file`. This only lets Noti see files that Noti itself created, not the rest of your Drive.
   - Audience / Test users: add your own Gmail address.
   - Then click **Publish app** (change "Testing" to "In production"). Google doesn't need to review it, because `drive.file` is a non-sensitive scope. If you leave it in Testing, Google signs you out of the app every 7 days.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**
   - **Authorized JavaScript origins**: add your app URL's origin, for example `https://your-user.github.io` (no path). For testing on the PC, also add `http://localhost:5173`.
   - Click Create, then copy the **Client ID**. Also copy the **Client secret** if you want "stay signed in" (see below).

## 3. Install and connect

**On the Android tablet (Chrome):**
1. Open the app URL. Use Chrome's menu **⋮ → Add to home screen / Install app**. Noti then opens full-screen like a normal app and works offline.
2. In Noti, tap the gear icon at the bottom left. Paste the **Client ID**, and optionally the **Client secret**. Then tap **Connect Google Drive** and sign in.
3. That's it. Each note syncs a few seconds after you stop writing, when you leave the note, and when the app goes to the background.

**On this PC (Edge or Chrome):**
1. Open `<app URL>/viewer.html`. In the address bar, click **Install** (the "app available" icon) to get a "Noti Viewer" desktop app with a Start-menu entry.
2. Open Settings, paste the same Client ID, and connect with the same Google account.
3. The viewer checks Drive every minute. Open a note to read it, zoom in, or **Save as PDF**.

You don't even need the viewer: every note is also kept as a normal PDF in **Google Drive → Noti → PDF**. With Google Drive for Desktop installed, those PDFs show up in File Explorer.

### Stay signed in (recommended on the tablet)

With only a Client ID, Google's browser sign-in lasts one hour. After that, Noti renews it on your next tap in the notes list, and you may see a quick flash. If you also paste the **Client secret**, Noti keeps a long-lived sign-in on the device, so sync never stops. The secret stays on your device and is never put in the code or on the website. This setup is meant for personal use with your own Google project. Don't share the secret.

## Running on the PC during development

```bash
npm run dev      # http://localhost:5173 (tablet app) and http://localhost:5173/viewer.html
```

The dev server also shows a "Network" address. A tablet on the same Wi-Fi can open it to try the editor, but Google sign-in and installing only work on HTTPS or localhost. Use the deployed URL on the tablet.

## Where things are stored

| Where | What |
|---|---|
| Tablet (browser storage, marked persistent) | The working copy of every note. Works fully offline. |
| Drive `Noti/notes/` | One `.json` file per note: strokes, text, shapes, page settings |
| Drive `Noti/assets/` | Images, imported PDFs and voice recordings (each uploaded once) |
| Drive `Noti/PDF/` | A readable PDF of every note, updated as you write (at most every 10 min while the note is open) |
| Drive `Noti/library.json` | Notebooks, and a record of deleted notes |

If the same note was changed on two devices before they synced, nothing is lost: the other version is saved next to it as "(conflict copy)".
