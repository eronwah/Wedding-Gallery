# Aaron & Ram — Wedding Photo Gallery

A mobile-first, Instagram-style shared photo gallery for wedding guests (**July 28, 2027**). Built with vanilla HTML, CSS, and JavaScript on the frontend, and Google Apps Script + Google Sheets + Google Drive on the backend. No login required for guests.

---

## Pre-Provisioned Google Resources (Account: `eronwah0028@gmail.com`)

Your Google Sheet database and Google Drive photo folder have already been created and pre-configured inside `backend/Code.gs`:

- **Google Sheet (`SHEET_ID`):** `10o-tcCZHke-Umm4K5ZcBh3oOtN7klIPe0ZvXu7iIxAc`
  - URL: https://docs.google.com/spreadsheets/d/10o-tcCZHke-Umm4K5ZcBh3oOtN7klIPe0ZvXu7iIxAc/edit
  - Pre-formatted tabs:
    - `Posts`: `PostID | Timestamp | GuestName | Table | Caption | ImageURL | DriveFileID | LikesCount | Status`
    - `Comments`: `CommentID | PostID | Timestamp | GuestName | CommentText | Status`
- **Google Drive Photos Folder (`FOLDER_ID`):** `1TVU1AFbC2jDz2Xlt90FKWw1MZZOSM0we`
  - URL: https://drive.google.com/drive/folders/1TVU1AFbC2jDz2Xlt90FKWw1MZZOSM0we
  - The folder itself remains **private** so no one can browse the directory listing; individual uploaded photos are automatically granted `"Anyone with the link can view"` so the fast `https://lh3.googleusercontent.com/d/{FILE_ID}` CDN link loads in the feed.

---

## Project Structure

```text
wedding-gallery/
├── index.html              # Mobile-first app shell (Welcome screen, Feed view, Modal & Toast roots)
├── styles.css              # Warm brown palette (#FAF6F2, #6F4E37, #A68A64, #2C1E16), Playfair Display + Plus Jakarta Sans
├── app.js                  # Frontend logic (compression, multi-photo upload, likes, comments, live sync, admin mode, demo mock)
├── assets/
│   ├── monogram.svg        # Full Aaron & Ram monogram (recolored to #6F4E37) for the Welcome screen
│   └── monogram-mark.svg   # A&R mark only (recolored to #6F4E37) for the sticky topbar & favicon
├── backend/
│   ├── Code.gs             # Google Apps Script backend (Sheets DB + Drive uploads + LockService + CacheService)
│   └── appsscript.json     # Apps Script manifest (Asia/Manila timezone, V8 runtime, OAuth scopes)
└── tests/
    └── gas-harness.js      # Node.js VM unit test suite for Code.gs
```

---

## Step-by-Step Deployment Instructions

### Step 1 — Deploy the Google Apps Script Backend (`Code.gs`)

1. Make sure you are signed into Google in your browser as **`eronwah0028@gmail.com`**.
2. Go to [https://script.google.com](https://script.google.com) and click **New project**.
3. Rename the project at the top to **`Aaron & Ram Wedding Gallery Backend`**.
4. Delete any placeholder code in the editor (`function myFunction() {}`) and paste the entire contents of [`backend/Code.gs`](./backend/Code.gs).
5. *(Optional)* Change `ADMIN_PASSCODE: 'AaronRam2027'` at the top of `Code.gs` to your preferred secret moderation passcode.
   - Note: This passcode lives **only** on the server in `Code.gs` — it is never exposed in `app.js`.
6. Click the **Save** icon (`Ctrl+S`).
7. **Run initial authorization (`setup`):**
   - In the toolbar dropdown next to **Debug**, select **`setup`** and click **Run**.
   - When prompted with **Authorization required**, click **Review permissions** → choose `eronwah0028@gmail.com` → **Advanced** → **Go to Aaron & Ram Wedding Gallery Backend (unsafe)** → **Allow**.
   - Check the Execution log at the bottom to verify:
     ```text
     Sheet OK: Aaron & Ram - Wedding Gallery DB
     Folder OK: Aaron & Ram - Wedding Gallery Photos
     All set! Now Deploy → New deployment → Web app.
     ```
8. **Deploy as a Web App:**
   - Click **Deploy** (top right) → **New deployment**.
   - Click the gear icon next to **Select type** → choose **Web app**.
   - Fill in the settings:
     - **Description:** `v1 - Wedding Gallery API`
     - **Execute as:** `Me (eronwah0028@gmail.com)`
     - **Who has access:** `Anyone`
   - Click **Deploy**.
   - Copy the **Web app URL** (it looks like `https://script.google.com/macros/s/AKfycb.../exec`).

> **Important when updating `Code.gs` later:**
> If you edit `Code.gs` (for example, to change `ADMIN_PASSCODE`), click **Deploy → Manage deployments → Edit (pencil icon) → Version: New version → Deploy**. This updates the live code while keeping the exact same `/exec` URL.

---

### Step 2 — Connect the Frontend to Your Web App URL (Already Configured!)

1. Your live `/exec` URL is already configured in [`app.js`](./app.js) at `CONFIG.API_URL`:
   ```javascript
   const CONFIG = {
     API_URL: 'https://script.google.com/macros/s/AKfycbwTeVyBQLwp37zSc5o48zflcMgNrKJfJYZGQeZRQOPWzXIDWXkAxvDVyiOuTiIAlAAz/exec',
     COUPLE: 'Aaron & Ram',
     DATE: 'July 28, 2027',
     // ...
   ```
   - *(When `API_URL` is empty, the app automatically runs in offline **Demo Mode** with 14 sample memories stored in `localStorage` so you can test the UI anywhere. In Demo Mode, the admin passcode is `demo`.)*

---

### Step 3 — Host the Static Frontend

Because the frontend uses pure static files (`index.html`, `styles.css`, `app.js`, `assets/*`) with relative paths and no build step, you can deploy it to any static host over HTTPS:

- **Option A — GitHub Pages:**
  1. Push `index.html`, `styles.css`, `app.js`, and `assets/` to a GitHub repository.
  2. Go to **Settings → Pages → Build and deployment → Source: Deploy from a branch (`main` / root)**.
- **Option B — Netlify / Vercel / Cloudflare Pages:**
  1. Drag and drop the `wedding-gallery` folder into [Netlify Drop](https://app.netlify.com/drop) or deploy via Vercel/Cloudflare Pages.

---

### Step 4 — Generate Table QR Codes

Append `?table=...` to your hosted URL when generating each table's QR code:

- Table 1: `https://your-wedding-gallery.example.com/?table=1` *(or `?table=Table%201`)*
- Table 2: `https://your-wedding-gallery.example.com/?table=2`
- VIP Table: `https://your-wedding-gallery.example.com/?table=VIP%20Table`

When a guest scans the QR code:
1. The app automatically normalizes `?table=3` → **`Table 3`** and saves it in `sessionStorage` and `localStorage`.
2. A badge **`📍 You're at Table 3`** appears on the Welcome screen and in the top bar.
3. Every photo they snap or upload is automatically tagged with `Table 3` without asking them.

---

## Features & Moderation Guide

- **Camera & Multi-Photo Upload:**
  - **Camera** opens the native iOS/Android rear camera (`capture="environment"`), fixes EXIF orientation, compresses to max `1600px` width at `0.8` JPEG quality on an HTML5 `<canvas>`, and opens a preview + caption modal.
  - **Upload** lets guests select up to **10 photos** at once from their gallery with a shared optional caption, uploading sequentially with a smooth progress bar and per-photo retry if venue Wi-Fi drops.
- **Persistent Guest Identity:**
  - First time a guest taps Camera, Upload, or Comment, a clean modal asks for their name and remembers it in `localStorage`.
  - Guests sharing a phone can tap **`Posting as [Name] · Edit`** in the top bar anytime.
- **Hearts & Comments:**
  - Tap the heart button to heart/unheart (`+1` / `-1` synced with Google Sheets and persisted per post in `localStorage`), or **double-tap any photo** for an Instagram-style heart burst animation.
- **Live Syncing:**
  - Polls every 20 seconds while the tab is visible. If new photos arrive while a guest is scrolled down the feed, a floating **`↑ New Photos Added`** pill appears at the top instead of jumping their scroll position.
- **Hidden Admin / Moderation Mode:**
  - Open `?admin=true` OR **tap the main "Aaron & Ram" title in the top bar 5 times within 2 seconds**.
  - Enter your `ADMIN_PASSCODE` (default in `Code.gs`: `AaronRam2027`; in Demo Mode: `demo`).
  - Admin mode lets you **Hide / Delete** or **Restore** any post (`Status` becomes `Hidden` in Google Sheets while the photo file remains safe in Google Drive) and hide individual comments (`✕`).
