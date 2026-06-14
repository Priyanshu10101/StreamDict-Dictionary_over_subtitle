# Hotstar Dictionary

A Chrome Extension (Manifest V3) that lets you click subtitle words on **JioHotstar** and instantly see English definitions. Build your vocabulary while watching!

---

## ✨ Features

| Feature | Description |
|---------|-------------|
| **Click‑to‑define** | Click any subtitle word to see its English definition |
| **Smart overlay** | Non‑intrusive overlay on top of Shaka Player subtitles — original DOM is never modified |
| **Rich tooltips** | Shows word, phonetic, part of speech, definition, and example sentence |
| **Save vocabulary** | Save words to your personal word list for later review |
| **Popup dashboard** | Search, browse, and manage your saved words |
| **SPA‑aware** | Handles JioHotstar's single‑page navigation and auto‑reattaches observers |
| **Fullscreen support** | Works in both windowed and fullscreen video modes |
| **Offline‑friendly** | Definitions are cached locally for 24 hours |

---

## 📁 Folder Structure

```
hotstar-dictionary/
├── manifest.json       # Extension manifest (MV3)
├── background.js       # Service worker — install, badge, messages
├── content.js          # Content script — subtitle overlay + dictionary lookup
├── content.css         # Styles for overlay and tooltip
├── popup.html          # Popup page markup
├── popup.js            # Popup logic — saved words UI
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
# Clone the repository (or download the ZIP)
git clone <repo-url>
cd hotstar-dictionary
```

### 2. Load in Chrome

1. Open **Chrome** and navigate to `chrome://extensions/`
2. Enable **Developer mode** (toggle in the top‑right corner)
3. Click **"Load unpacked"**
4. Select the `hotstar-dictionary` folder
5. The extension icon will appear in your toolbar 🎉

### 3. Use It

1. Go to [jiohotstar.com](https://www.jiohotstar.com) and play any video with subtitles
2. Enable subtitles in the video player (they're rendered by Shaka Player)
3. **Click any subtitle word** — a tooltip will appear with the definition
4. Click **"Save Word"** to add it to your vocabulary list
6. Click the **extension icon** in the toolbar to view, search, and manage saved words

---

## 🧠 Anki Integration

Hotstar Dictionary features **automatic, seamless syncing** to Anki so you can review your vocabulary on any device.

### 1. Set Up Anki Desktop
1. Download and install [Anki Desktop](https://apps.ankiweb.net/).
2. Keep Anki running in the background while you browse. (Tip: Set Anki to launch automatically when your computer starts).

### 2. Install AnkiConnect
AnkiConnect is a plugin that allows the extension to communicate with Anki.
1. Open Anki.
2. Go to **Tools** > **Add-ons** > **Get Add-ons**.
3. Enter the code `2055492159` and click OK.
4. Restart Anki.

### 3. Syncing Your Words
- Whenever you save a word, it is marked as **pending**.
- Every 5 minutes, the extension will automatically attempt to sync all pending words to Anki in the background.
- Words are saved into a deck named **Hotstar Vocabulary**.
- You can manually force a sync by clicking **"Sync with Anki"** in the extension popup.

### 4. Syncing to Mobile (AnkiDroid / iOS)
1. Create a free account at [AnkiWeb](https://ankiweb.net/account/register).
2. In Anki Desktop, click the **Sync** button at the top to log in with your AnkiWeb account.
3. On your phone, install **AnkiDroid** (Android) or **AnkiMobile** (iOS).
4. Log into AnkiWeb on your phone and tap Sync. Your Hotstar vocabulary is now ready to study on the go!

---

## 🏗 Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                      JioHotstar Page                            │
│                                                                 │
│  ┌───────────────────────────────────┐                          │
│  │        Shaka Video Player         │                          │
│  │                                   │                          │
│  │  ┌─────────────────────────────┐  │                          │
│  │  │  .shaka-text-container      │  │  ◄── Original subtitles │
│  │  │  (untouched)                │  │      (never modified)    │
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
│  (persistent)   │    │  (free, no key required)  │
└─────────────────┘    └──────────────────────────┘
         ▲
         │
┌─────────────────────────────────────────┐
│  popup.html / popup.js / popup.css      │
│  (vocabulary dashboard)                 │
└─────────────────────────────────────────┘
```

### Key Design Decisions

1. **Non‑destructive overlay** — The original Shaka Player subtitle DOM is never touched. A separate `<div>` is positioned on top using `position: fixed` and `getBoundingClientRect()`, with text mirrored as clickable `<span>` elements.

2. **Dual MutationObserver pattern** — One observer watches `document.body` for the subtitle container to appear (Shaka initialises lazily). A second observer watches text mutations *inside* the container to keep the overlay in sync.

3. **SPA navigation handling** — JioHotstar is a React SPA. Navigation is detected via three methods: History API monkey‑patching (`pushState` / `replaceState`), `popstate` / `hashchange` events, and a 1‑second URL polling fallback.

4. **Fullscreen re‑parenting** — In fullscreen mode, elements outside the fullscreen element are hidden. The overlay and tooltip are re‑parented to the fullscreen element on `fullscreenchange`.

5. **API caching & deduplication** — Dictionary responses are cached in a `Map` with 24‑hour TTL. Concurrent clicks on the same word re‑use the in‑flight `Promise` instead of firing duplicate requests.

6. **Request‑animation‑frame debouncing** — Subtitle mutations can fire rapidly. Updates are debounced via `requestAnimationFrame` to batch DOM reads/writes efficiently.

---

## ⚙️ Technical Details

| Aspect | Detail |
|--------|--------|
| Manifest version | V3 |
| Language | Vanilla JavaScript (no frameworks, no build tools) |
| Dictionary API | [dictionaryapi.dev](https://dictionaryapi.dev/) — free, no API key |
| Storage | `chrome.storage.local` |
| Styling | Scoped CSS with `#hd-` / `.hd-` prefixes |
| Permissions | `storage`, `activeTab`, host access to JioHotstar + API |

---

## 🎨 Popup Design

The popup features a premium dark UI:
- **Dark gradient** background with amber accents
- **Glassmorphism** word cards with hover effects
- **Animated** card entrance and deletion
- **Search** across words and definitions
- **Live sync** — words saved while watching appear instantly in the popup

---

## 📝 License

MIT — use it however you like.
