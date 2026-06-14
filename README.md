# StreamDict — Streaming Dictionary

A Chrome Extension (Manifest V3) that lets you click subtitle words on **Hotstar**, **Netflix**, and **Prime Video** to instantly see English definitions. Build your vocabulary while streaming!

---

## ✨ Features

| Feature | Description |
|---------|-------------|
| **Multi‑platform** | Works on **Hotstar**, **Netflix**, and **Prime Video** |
| **Click‑to‑define** | Click any subtitle word to see its English definition |
| **Smart overlay** | Non‑intrusive overlay on top of native subtitles — original DOM is never modified |
| **Rich tooltips** | Shows word, phonetic, part of speech, definition, and example sentence |
| **Save vocabulary** | Auto‑saves clicked words to your personal word list |
| **Anki sync** | Automatic sync to Anki for spaced repetition study |
| **Subtitle settings** | Per‑platform font size, color, and background customization |
| **Popup dashboard** | Search, browse, and manage your saved words |
| **SPA‑aware** | Handles single‑page navigation and auto‑reattaches observers |
| **Fullscreen support** | Works in both windowed and fullscreen video modes |
| **Offline‑friendly** | Definitions are cached locally for 24 hours |

---

## 📁 Folder Structure

```
streamdict/
├── manifest.json       # Extension manifest (MV3)
├── background.js       # Service worker — install, Anki sync, messages
├── content.js          # Content script — subtitle overlay + dictionary lookup
├── content.css         # Styles for overlay, tooltip, and subtitle hiding
├── popup.html          # Popup page markup (words + settings)
├── popup.js            # Popup logic — saved words UI + settings panel
├── popup.css           # Popup styles — dark premium theme
├── icons/
│   ├── icon16.png      # Toolbar icon (16×16)
│   ├── icon48.png      # Extensions page icon (48×48)
│   └── icon128.png     # Chrome Web Store icon (128×128)
└── README.md           # This file
```

---

## 🚀 Installation

### 1. Clone / Download

```bash
git clone <repo-url>
cd streamdict
```

### 2. Load in Chrome

1. Open **Chrome** and navigate to `chrome://extensions/`
2. Enable **Developer mode** (toggle in the top‑right corner)
3. Click **"Load unpacked"**
4. Select the `streamdict` folder
5. The extension icon will appear in your toolbar 🎉

### 3. Use It

1. Go to any supported platform:
   - [jiohotstar.com](https://www.jiohotstar.com)
   - [netflix.com](https://www.netflix.com)
   - [primevideo.com](https://www.primevideo.com)
2. Play any video with subtitles enabled
3. **Click any subtitle word** — a tooltip will appear with the definition
4. Words are **auto‑saved** to your vocabulary list
5. Click the **extension icon** in the toolbar to view, search, and manage saved words
6. Use the **⚙️ gear icon** in the popup to customize subtitle appearance per platform

---

## 🧠 Anki Integration

StreamDict features **automatic, seamless syncing** to Anki so you can review your vocabulary on any device.

### 1. Set Up Anki Desktop
1. Download and install [Anki Desktop](https://apps.ankiweb.net/).
2. Keep Anki running in the background while you browse.

### 2. Install AnkiConnect
AnkiConnect is a plugin that allows the extension to communicate with Anki.
1. Open Anki.
2. Go to **Tools** > **Add-ons** > **Get Add-ons**.
3. Enter the code `2055492159` and click OK.
4. Restart Anki.

### 3. Syncing Your Words
- Whenever you save a word, it is marked as **pending**.
- Every 5 minutes, the extension will automatically attempt to sync all pending words to Anki in the background.
- Words are saved into a deck named **StreamDict Vocabulary** with the tag `streamdict`.
- Duplicate words are detected automatically — no duplicate Anki cards are created.
- You can manually force a sync by clicking **"Sync with Anki"** in the extension popup.

### 4. Syncing to Mobile (AnkiDroid / iOS)
1. Create a free account at [AnkiWeb](https://ankiweb.net/account/register).
2. In Anki Desktop, click the **Sync** button to log in with your AnkiWeb account.
3. On your phone, install **AnkiDroid** (Android) or **AnkiMobile** (iOS).
4. Log into AnkiWeb on your phone and tap Sync. Your vocabulary is now ready to study on the go!

---

## ⚙️ Subtitle Settings

The extension popup includes a **per‑platform settings panel** (click the ⚙️ gear icon):

| Setting | Description |
|---------|-------------|
| **Font Size** | Slider from 12px to 48px |
| **Font Color** | Color picker for subtitle text |
| **Background** | Color picker + opacity slider for subtitle background |
| **Preview** | Live preview of your settings |
| **Reset** | Reset to platform default with one click |

Settings are saved independently for each platform and apply **live** — no page reload needed.

---

## 🏗 Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│              Streaming Platform Page                            │
│          (Hotstar / Netflix / Prime Video)                      │
│                                                                 │
│  ┌───────────────────────────────────┐                          │
│  │          Video Player             │                          │
│  │                                   │                          │
│  │  ┌─────────────────────────────┐  │                          │
│  │  │  Native subtitle container  │  │  ◄── Hidden by CSS      │
│  │  │  (measured, never shown)    │  │      (opacity:0)         │
│  │  └─────────────────────────────┘  │                          │
│  │  ┌─────────────────────────────┐  │                          │
│  │  │  #hd-subtitle-overlay       │  │  ◄── Our clickable      │
│  │  │  (positioned on top)        │  │      overlay layer       │
│  │  └─────────────────────────────┘  │                          │
│  └───────────────────────────────────┘                          │
│                                                                 │
│  ┌─────────────────────────────┐                                │
│  │  #hd-definition-tooltip     │  ◄── Definition popup          │
│  │  (glassmorphism card)       │                                │
│  └─────────────────────────────┘                                │
│                                                                 │
│         content.js  +  content.css                              │
└─────────────────────────────────────────────────────────────────┘
         │                        │
         │  chrome.storage.local  │  fetch()
         ▼                        ▼
┌─────────────────┐    ┌──────────────────────────┐
│  Saved Words    │    │  dictionaryapi.dev        │
│  + Settings     │    │  (free, no key required)  │
│  (persistent)   │    └──────────────────────────┘
└─────────────────┘
         ▲
         │
┌─────────────────────────────────────────┐
│  popup.html / popup.js / popup.css      │
│  (vocabulary dashboard + settings)      │
└─────────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────────┐
│  background.js (service worker)         │
│  (Anki sync via AnkiConnect)            │
└─────────────────────────────────────────┘
```

### Key Design Decisions

1. **Non‑destructive overlay** — Native subtitle DOM is never touched. A separate `<div>` is positioned on top using `position: fixed` and `getBoundingClientRect()`, with text mirrored as clickable `<span>` elements.

2. **Platform‑specific subtitle hiding** — Each platform uses different strategies:
   - **Hotstar**: CSS hiding with measure‑mode toggling (Shaka Player)
   - **Netflix**: Always‑on CSS hiding (`opacity:0`) — subtitles are measured while hidden to prevent GPU compositor ghosting
   - **Prime Video**: Same as Netflix, plus CSS zoom compensation for accurate positioning

3. **Dual MutationObserver pattern** — One observer watches `document.body` for the subtitle container to appear. A second observer watches text mutations *inside* the container to keep the overlay in sync.

4. **SPA navigation handling** — Detected via History API monkey‑patching (`pushState` / `replaceState`), `popstate` / `hashchange` events, and a 1‑second URL polling fallback.

5. **Fullscreen re‑parenting** — The overlay and tooltip are re‑parented to the fullscreen element on `fullscreenchange`.

6. **CSS zoom compensation** — Prime Video uses CSS `zoom` on ancestor elements. The extension auto‑detects zoom by comparing inline vs computed font‑size and adjusts overlay coordinates accordingly.

7. **API caching & deduplication** — Dictionary responses are cached with 24‑hour TTL. Concurrent clicks on the same word re‑use the in‑flight `Promise`.

---

## ⚙️ Technical Details

| Aspect | Detail |
|--------|--------|
| Manifest version | V3 |
| Language | Vanilla JavaScript (no frameworks, no build tools) |
| Dictionary API | [dictionaryapi.dev](https://dictionaryapi.dev/) — free, no API key |
| Anki sync | [AnkiConnect](https://foosoft.net/projects/anki-connect/) on `127.0.0.1:8765` |
| Storage | `chrome.storage.local` |
| Styling | Scoped CSS with `#hd-` / `.hd-` prefixes |
| Platforms | Hotstar, Netflix, Prime Video |
| Permissions | `storage`, `activeTab`, `alarms`, `notifications` |

---

## 🎨 Popup Design

The popup features a premium dark UI:
- **Dark gradient** background with amber accents
- **Glassmorphism** word cards with hover effects
- **Animated** card entrance and deletion
- **Search** across words and definitions
- **Sync dashboard** with total/synced/pending/failed counters
- **Settings panel** with per‑platform subtitle customization
- **Live sync** — words saved while watching appear instantly in the popup

---

## 📝 License

MIT — use it however you like.
