/**
 * StreamDict — Popup Script
 *
 * Manages the saved‑words popup UI:
 *  • Loads and renders saved vocabulary from chrome.storage.local
 *  • Search / filter by word or definition text
 *  • Delete individual words
 *  • Clear all words
 *  • Live badge count & sync dashboard
 */

document.addEventListener('DOMContentLoaded', () => {
  // ─── DOM refs ──────────────────────────────────────────────
  const searchInput   = document.getElementById('searchInput');
  const wordsContainer= document.getElementById('wordsContainer');
  const emptyState    = document.getElementById('emptyState');
  const wordCountEl   = document.getElementById('wordCount');
  const clearAllBtn   = document.getElementById('clearAllBtn');
  const syncNowBtn    = document.getElementById('syncNowBtn');
  const loadSeedBtn   = document.getElementById('loadSeedBtn');
  
  const statTotal     = document.getElementById('statTotal');
  const statSynced    = document.getElementById('statSynced');
  const statPending   = document.getElementById('statPending');
  const statFailed    = document.getElementById('statFailed');

  /** @type {Array<object>} Master list, sorted newest‑first */
  let allWords = [];

  // ─── Load words ────────────────────────────────────────────
  async function loadWords() {
    try {
      const result = await chrome.storage.local.get({ savedWords: [] });
      allWords = result.savedWords.sort(
        (a, b) => new Date(b.dateSaved) - new Date(a.dateSaved)
      );
      render(applySearch());
    } catch (err) {
      console.error('[HD Popup] Load error:', err);
    }
  }

  // ─── Render ────────────────────────────────────────────────
  function render(words) {
    // Update count badge
    wordCountEl.textContent = `${allWords.length} word${allWords.length !== 1 ? 's' : ''}`;

    // Update Sync Dashboard
    const total = allWords.length;
    const synced = allWords.filter(w => w.syncStatus === 'synced').length;
    const pending = allWords.filter(w => w.syncStatus === 'pending' || !w.syncStatus).length;
    const failed = allWords.filter(w => w.syncStatus === 'failed').length;

    statTotal.textContent = total;
    statSynced.textContent = synced;
    statPending.textContent = pending;
    statFailed.textContent = failed;

    // Manage Buttons
    const syncable = pending + failed;
    if (syncable > 0) {
      syncNowBtn.disabled = false;
      syncNowBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.92-10.26l5.58 2.69"/></svg> Sync ${syncable} Word${syncable !== 1 ? 's' : ''}`;
    } else {
      syncNowBtn.disabled = true;
      syncNowBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"/></svg> All Synced`;
    }

    // Empty state
    if (allWords.length === 0) {
      wordsContainer.innerHTML = '';
      emptyState.style.display = 'flex';
      clearAllBtn.style.display = 'none';
      return;
    }

    emptyState.style.display = 'none';
    clearAllBtn.style.display = 'flex';

    // No search results
    if (words.length === 0) {
      wordsContainer.innerHTML = `
        <div class="no-results">
          <span class="no-results-icon">🔍</span>
          <p>No matches found</p>
        </div>`;
      return;
    }

    // Render cards
    wordsContainer.innerHTML = words.map(w => cardHtml(w)).join('');

    // Bind delete buttons
    wordsContainer.querySelectorAll('.delete-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteWord(btn.dataset.word);
      });
    });
  }

  function getStatusBadge(status) {
    if (status === 'synced') return `<span class="word-sync-status status-synced">✓ Synced</span>`;
    if (status === 'failed') return `<span class="word-sync-status status-failed">✗ Failed</span>`;
    return `<span class="word-sync-status status-pending">↻ Pending</span>`;
  }

  function cardHtml(w) {
    return `
      <div class="word-card" data-word="${esc(w.word)}">
        <div class="word-card-header">
          <div class="word-title">
            <h3>${esc(w.word)}</h3>
            ${w.phonetic ? `<span class="word-phonetic">${esc(w.phonetic)}</span>` : ''}
            ${getStatusBadge(w.syncStatus)}
          </div>
          <button class="delete-btn" data-word="${esc(w.word)}"
                  title="Delete word" aria-label="Delete ${esc(w.word)}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
                 stroke="currentColor" stroke-width="2" stroke-linecap="round"
                 stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"/>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
              <path d="M10 11v6"/><path d="M14 11v6"/>
              <path d="M9 6V3a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/>
            </svg>
          </button>
        </div>
        ${w.partOfSpeech ? `<span class="word-pos">${esc(w.partOfSpeech)}</span>` : ''}
        <p class="word-def">${esc(w.definition)}</p>
        ${w.example ? `<p class="word-example">&ldquo;${esc(w.example)}&rdquo;</p>` : ''}
        <span class="word-date">${formatDate(w.dateSaved)}</span>
      </div>`;
  }

  // ─── Search ────────────────────────────────────────────────
  searchInput.addEventListener('input', () => render(applySearch()));

  function applySearch() {
    const q = searchInput.value.toLowerCase().trim();
    if (!q) return allWords;
    return allWords.filter(
      (w) => w.word.includes(q) || w.definition.toLowerCase().includes(q)
    );
  }

  // ─── Delete ────────────────────────────────────────────────
  async function deleteWord(word) {
    const card = wordsContainer.querySelector(`.word-card[data-word="${CSS.escape(word)}"]`);
    if (card) card.classList.add('removing');

    await new Promise((r) => setTimeout(r, 280));

    allWords = allWords.filter((w) => w.word !== word);
    await chrome.storage.local.set({ savedWords: allWords });
    render(applySearch());
  }

  // ─── Clear all ─────────────────────────────────────────────
  clearAllBtn.addEventListener('click', async () => {
    if (!confirm('Delete all saved words? This cannot be undone.')) return;
    allWords = [];
    await chrome.storage.local.set({ savedWords: [] });
    render([]);
  });

  // ─── Sync Anki ─────────────────────────────────────────────
  syncNowBtn.addEventListener('click', () => {
    const originalText = syncNowBtn.innerHTML;
    syncNowBtn.disabled = true;
    syncNowBtn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg> Syncing...
    `;
    
    chrome.runtime.sendMessage({ type: 'SYNC_NOW' }, (response) => {
      if (chrome.runtime.lastError) {
        console.error(chrome.runtime.lastError);
      }
      // UI updates via chrome.storage.onChanged
    });
  });

  // ─── Load Recommended Decks (Temporary) ────────────────────
  if (loadSeedBtn) {
    loadSeedBtn.addEventListener('click', async () => {
      const originalText = loadSeedBtn.innerHTML;
      loadSeedBtn.disabled = true;
      loadSeedBtn.textContent = 'Downloading from web...';
      
      try {
        const res = await fetch('seed.json');
        const data = await res.json();
        
        const { savedWords = [] } = await chrome.storage.local.get('savedWords');
        
        data.words.forEach(sw => {
          if (!savedWords.some(w => w.word === sw.word)) {
            savedWords.push({
              word: sw.word,
              phonetic: '',
              partOfSpeech: '',
              definition: sw.meaning,
              example: '',
              sourceSubtitle: '[GRE Recommended Deck Import]',
              dateSaved: new Date().toISOString(),
              syncStatus: 'pending'
            });
          }
        });

        await chrome.storage.local.set({ savedWords });
        alert(`Successfully downloaded and loaded ${data.words.length} GRE words from the web! Click "Sync with Anki" to push them.`);
      } catch (err) {
        alert('Failed to download: ' + err.message);
      } finally {
        loadSeedBtn.disabled = false;
        loadSeedBtn.innerHTML = originalText;
      }
    });
  }

  // ─── Live storage sync ─────────────────────────────────────
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.savedWords) return;
    allWords = (changes.savedWords.newValue || []).sort(
      (a, b) => new Date(b.dateSaved) - new Date(a.dateSaved)
    );
    render(applySearch());
  });

  // ─── Helpers ───────────────────────────────────────────────
  function formatDate(iso) {
    const date = new Date(iso);
    const now  = Date.now();
    const diff = now - date.getTime();

    const mins  = Math.floor(diff / 60_000);
    const hours = Math.floor(diff / 3_600_000);
    const days  = Math.floor(diff / 86_400_000);

    if (mins  < 1)  return 'Just now';
    if (mins  < 60) return `${mins}m ago`;
    if (hours < 24) return `${hours}h ago`;
    if (days  < 7)  return `${days}d ago`;

    return date.toLocaleDateString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric',
    });
  }

  function esc(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }

  // ─── Init ──────────────────────────────────────────────────
  loadWords();

  // ═══════════════════════════════════════════════════════════
  // SUBTITLE SETTINGS PANEL
  // ═══════════════════════════════════════════════════════════

  const settingsToggleBtn = document.getElementById('settingsToggleBtn');
  const settingsCloseBtn  = document.getElementById('settingsCloseBtn');
  const settingsPanel     = document.getElementById('settingsPanel');
  const settingsResetBtn  = document.getElementById('settingsResetBtn');
  const platformTabs      = document.querySelectorAll('.platform-tab');

  // Controls
  const fontSizeInput   = document.getElementById('settingFontSize');
  const fontSizeVal     = document.getElementById('settingFontSizeVal');
  const fontColorInput  = document.getElementById('settingFontColor');
  const fontColorVal    = document.getElementById('settingFontColorVal');
  const bgColorInput    = document.getElementById('settingBgColor');
  const bgOpacityInput  = document.getElementById('settingBgOpacity');
  const bgVal           = document.getElementById('settingBgVal');
  const previewBox      = document.getElementById('settingsPreview');

  /** Default settings (null = use native platform value) */
  const DEFAULT_SETTINGS = {
    hotstar:    { fontSize: null, fontColor: null, bgColor: null, bgOpacity: 0 },
    netflix:    { fontSize: null, fontColor: null, bgColor: null, bgOpacity: 0 },
    primevideo: { fontSize: null, fontColor: null, bgColor: null, bgOpacity: 0 },
  };

  let subtitleSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  let activePlatform = 'hotstar';

  // ─── Toggle Panel ───────────────────────────────────────────
  settingsToggleBtn.addEventListener('click', () => {
    const isOpen = settingsPanel.classList.toggle('open');
    settingsToggleBtn.classList.toggle('active', isOpen);
  });

  settingsCloseBtn.addEventListener('click', () => {
    settingsPanel.classList.remove('open');
    settingsToggleBtn.classList.remove('active');
  });

  // ─── Platform Tabs ─────────────────────────────────────────
  platformTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      platformTabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      activePlatform = tab.dataset.platform;
      populateControls();
    });
  });

  // ─── Load Settings ─────────────────────────────────────────
  async function loadSettings() {
    try {
      const result = await chrome.storage.local.get({ subtitleSettings: DEFAULT_SETTINGS });
      subtitleSettings = { ...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), ...result.subtitleSettings };
      // Ensure all platforms exist
      for (const p of ['hotstar', 'netflix', 'primevideo']) {
        if (!subtitleSettings[p]) subtitleSettings[p] = { ...DEFAULT_SETTINGS[p] };
      }
      populateControls();
    } catch (err) {
      console.error('[HD Popup] Settings load error:', err);
    }
  }

  // ─── Save Settings ─────────────────────────────────────────
  async function saveSettings() {
    try {
      await chrome.storage.local.set({ subtitleSettings });
    } catch (err) {
      console.error('[HD Popup] Settings save error:', err);
    }
  }

  // ─── Populate Controls for Active Platform ──────────────────
  function populateControls() {
    const s = subtitleSettings[activePlatform] || DEFAULT_SETTINGS[activePlatform];

    // Font Size
    fontSizeInput.value = s.fontSize || 24;
    fontSizeVal.textContent = s.fontSize ? `${s.fontSize}px` : 'Default';

    // Font Color
    fontColorInput.value = s.fontColor || '#ffffff';
    fontColorVal.textContent = s.fontColor || 'Default';

    // Background
    bgColorInput.value = s.bgColor || '#000000';
    bgOpacityInput.value = s.bgOpacity ?? 0;
    updateBgLabel();

    // Preview
    updatePreview();
  }

  // ─── Input Handlers ────────────────────────────────────────
  fontSizeInput.addEventListener('input', () => {
    const val = parseInt(fontSizeInput.value);
    subtitleSettings[activePlatform].fontSize = val;
    fontSizeVal.textContent = `${val}px`;
    updatePreview();
    saveSettings();
  });

  fontColorInput.addEventListener('input', () => {
    const val = fontColorInput.value;
    subtitleSettings[activePlatform].fontColor = val;
    fontColorVal.textContent = val;
    updatePreview();
    saveSettings();
  });

  bgColorInput.addEventListener('input', () => {
    subtitleSettings[activePlatform].bgColor = bgColorInput.value;
    updateBgLabel();
    updatePreview();
    saveSettings();
  });

  bgOpacityInput.addEventListener('input', () => {
    subtitleSettings[activePlatform].bgOpacity = parseInt(bgOpacityInput.value);
    updateBgLabel();
    updatePreview();
    saveSettings();
  });

  function updateBgLabel() {
    const opacity = subtitleSettings[activePlatform].bgOpacity ?? 0;
    bgVal.textContent = opacity === 0 ? 'Transparent' : `${opacity}%`;
  }

  // ─── Preview ───────────────────────────────────────────────
  function updatePreview() {
    const s = subtitleSettings[activePlatform];
    const previewSpan = previewBox.querySelector('span');
    if (!previewSpan) return;

    previewSpan.style.fontSize = s.fontSize ? `${s.fontSize}px` : '20px';
    previewSpan.style.color = s.fontColor || '#ffffff';

    const opacity = (s.bgOpacity ?? 0) / 100;
    const bgHex = s.bgColor || '#000000';
    // Convert hex to rgba
    const r = parseInt(bgHex.slice(1, 3), 16);
    const g = parseInt(bgHex.slice(3, 5), 16);
    const b = parseInt(bgHex.slice(5, 7), 16);
    previewSpan.style.backgroundColor = `rgba(${r}, ${g}, ${b}, ${opacity})`;
    previewSpan.style.padding = opacity > 0 ? '4px 8px' : '0';
    previewSpan.style.borderRadius = '4px';
  }

  // ─── Reset ─────────────────────────────────────────────────
  settingsResetBtn.addEventListener('click', () => {
    subtitleSettings[activePlatform] = { ...DEFAULT_SETTINGS[activePlatform] };
    populateControls();
    saveSettings();
  });

  // ─── Init Settings ─────────────────────────────────────────
  loadSettings();
});
