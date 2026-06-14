/**
 * StreamDict — Content Script
 *
 * Architecture
 * ────────────
 * 1. A body‑level MutationObserver watches for `.shaka-text-container`
 *    to appear in the DOM (Shaka Player renders it lazily).
 *
 * 2. Once found, a second MutationObserver watches subtitle text changes
 *    inside that container (characterData + childList + subtree).
 *
 * 3. An overlay `<div>` is created *on top* of the subtitle container
 *    without modifying the original DOM. The overlay mirrors the text
 *    but splits it into clickable `<span>` elements.
 *
 * 4. Clicking a word fetches its definition from the free Dictionary API.
 *    Responses are cached in‑memory (Map) for 24 h and in‑flight requests
 *    are de‑duplicated so concurrent clicks on the same word don't fire
 *    multiple HTTP requests.
 *
 * 5. SPA navigation is detected via History API monkey‑patching,
 *    popstate / hashchange listeners, and a URL polling fallback.
 *    When navigation is detected, observers are torn down and
 *    re‑attached for the new page context.
 *
 * 6. Fullscreen transitions are handled by re‑parenting the overlay
 *    and tooltip into the fullscreen element so they remain visible.
 */

(() => {
  'use strict';

  // ─────────────────────────────────────────────────────────────
  // CONFIG
  // ─────────────────────────────────────────────────────────────
  const PLATFORMS = {
    HOTSTAR: {
      subtitleSelector: '.shaka-text-container'
    },
    NETFLIX: {
      subtitleSelector: '.player-timedtext'
    },
    PRIME_VIDEO: {
      // Prime Video uses various classes, we check for common caption text containers
      subtitleSelector: '.atvwebplayersdk-captions-text, .persistentPanel, div[data-testid="subtitles-container"]' 
    }
  };

  function detectPlatform() {
    const host = window.location.hostname;
    if (host.includes('netflix.com')) return PLATFORMS.NETFLIX;
    if (host.includes('primevideo.com') || host.includes('amazon.')) return PLATFORMS.PRIME_VIDEO;
    return PLATFORMS.HOTSTAR;
  }

  const currentPlatform = detectPlatform();

  /** Map PLATFORMS enum to settings key names used in chrome.storage */
  function getPlatformSettingsKey() {
    if (currentPlatform === PLATFORMS.NETFLIX) return 'netflix';
    if (currentPlatform === PLATFORMS.PRIME_VIDEO) return 'primevideo';
    return 'hotstar';
  }

  const CONFIG = Object.freeze({
    SUBTITLE_SELECTOR : currentPlatform.subtitleSelector,
    API_BASE          : 'https://api.dictionaryapi.dev/api/v2/entries/en/',
    OVERLAY_ID        : 'hd-subtitle-overlay',
    TOOLTIP_ID        : 'hd-definition-tooltip',
    CACHE_TTL_MS      : 24 * 60 * 60 * 1000,   // 24 hours
    URL_POLL_MS       : 1000,                    // SPA URL change polling
  });

  // ─────────────────────────────────────────────────────────────
  // RUNTIME STATE
  // ─────────────────────────────────────────────────────────────
  const state = {
    /** @type {Element|null}           Shaka subtitle container */
    subtitleContainer : null,
    /** @type {HTMLElement|null}       Our overlay element */
    overlayEl         : null,
    /** @type {HTMLElement|null}       Tooltip element */
    tooltipEl         : null,
    /** @type {MutationObserver|null}  Watches subtitle text changes */
    subtitleObserver  : null,
    /** @type {MutationObserver|null}  Watches for container appearing */
    containerObserver : null,
    /** @type {ResizeObserver|null}    Tracks container size changes */
    resizeObserver    : null,
    /** @type {boolean}                Is mouse hovering subtitle */
    isHoveringSubtitle: false,
    /** @type {boolean}                Did we auto-pause the video? */
    videoPausedByUs   : false,
    // Mouse tracking
    mouseX            : 0,
    mouseY            : 0,
    /** @type {Map<string, {data:object, ts:number}>} API cache */
    apiCache          : new Map(),
    /** @type {Map<string, Promise>}  In‑flight API requests */
    inflightRequests  : new Map(),
    /** @type {number|null}           RAF debounce handle */
    updateRAF         : null,
    /** @type {boolean}               Extension actively monitoring? */
    isActive          : false,
    /** @type {number|null}           URL poll interval handle */
    urlPollHandle     : null,
    /** @type {string}                Last known URL (for SPA detection) */
    lastUrl           : location.href,
    /** @type {object|null}            User subtitle appearance settings */
    userSettings      : null,
  };

  // ─── Load User Subtitle Settings ───────────────────────────
  (async function loadUserSettings() {
    try {
      const result = await chrome.storage.local.get({ subtitleSettings: {} });
      const key = getPlatformSettingsKey();
      state.userSettings = result.subtitleSettings?.[key] || null;
      console.log('[HD] Loaded user settings for', key, state.userSettings);
    } catch (e) {
      console.warn('[HD] Could not load user settings:', e);
    }
  })();

  // Listen for live settings changes from the popup
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.subtitleSettings) return;
    const key = getPlatformSettingsKey();
    state.userSettings = changes.subtitleSettings.newValue?.[key] || null;
    console.log('[HD] Settings updated live for', key, state.userSettings);
    // Immediately restyle existing overlay lines (instant feedback)
    applySettingsToExistingOverlay();
  });

  /**
   * Immediately restyle all current overlay lines with user settings.
   * This avoids waiting for a subtitle mutation or RAFrame — changes
   * are visible the instant the user moves a slider in the popup.
   */
  function applySettingsToExistingOverlay() {
    if (!state.overlayEl) return;
    const us = state.userSettings;
    const lines = state.overlayEl.querySelectorAll('.hd-subtitle-line');
    if (lines.length === 0) return;

    lines.forEach(line => {
      if (us?.fontSize) {
        line.style.setProperty('font-size', `${us.fontSize}px`, 'important');
      }
      if (us?.fontColor) {
        line.style.setProperty('color', us.fontColor, 'important');
        line.style.setProperty('text-shadow', 'none', 'important');
      }
      if (us?.bgOpacity && us.bgOpacity > 0) {
        const hex = us.bgColor || '#000000';
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        line.style.setProperty('background-color', `rgba(${r}, ${g}, ${b}, ${us.bgOpacity / 100})`, 'important');
      } else {
        line.style.setProperty('background-color', 'transparent', 'important');
      }
    });
  }

  // Track global mouse position to handle subtitles spawning under a stationary mouse
  document.addEventListener('mousemove', (e) => {
    state.mouseX = e.clientX;
    state.mouseY = e.clientY;
  });

  // ═══════════════════════════════════════════════════════════════
  //  DICTIONARY API
  // ═══════════════════════════════════════════════════════════════

  /**
   * Fetch and cache an English definition for `word`.
   * Returns a parsed result object or null.
   */
  async function fetchDefinition(word) {
    const clean = sanitiseWord(word);
    if (!clean) return null;

    // 1. In‑memory cache hit?
    const cached = state.apiCache.get(clean);
    if (cached && Date.now() - cached.ts < CONFIG.CACHE_TTL_MS) {
      return cached.data;
    }

    // 2. Already in‑flight? Return the existing promise (de‑dup).
    if (state.inflightRequests.has(clean)) {
      return state.inflightRequests.get(clean);
    }

    // 3. Fire a new request.
    const promise = (async () => {
      try {
        const res = await fetch(
          `${CONFIG.API_BASE}${encodeURIComponent(clean)}`
        );
        if (!res.ok) return null;
        const json = await res.json();
        if (!Array.isArray(json) || json.length === 0) return null;

        const parsed = parseApiEntry(json[0]);
        state.apiCache.set(clean, { data: parsed, ts: Date.now() });
        return parsed;
      } catch (err) {
        console.warn('[HD] API fetch error:', err);
        return null;
      } finally {
        state.inflightRequests.delete(clean);
      }
    })();

    state.inflightRequests.set(clean, promise);
    return promise;
  }

  /** Extract the useful fields from a dictionary API response entry. */
  function parseApiEntry(entry) {
    const result = {
      word     : entry.word || '',
      phonetic : '',
      meanings : [],
    };

    // Phonetic — prefer the explicit field, fall back to phonetics[]
    if (entry.phonetic) {
      result.phonetic = entry.phonetic;
    } else if (Array.isArray(entry.phonetics)) {
      const found = entry.phonetics.find((p) => p.text);
      if (found) result.phonetic = found.text;
    }

    // Meanings — one definition per part‑of‑speech
    if (Array.isArray(entry.meanings)) {
      for (const m of entry.meanings) {
        const def = m.definitions?.[0];
        if (!def) continue;
        result.meanings.push({
          partOfSpeech : m.partOfSpeech || '',
          definition   : def.definition || '',
          example      : def.example    || '',
        });
      }
    }

    return result;
  }

  /** Strip non‑alphabetic chars (keep hyphens & apostrophes). */
  function sanitiseWord(w) {
    return w.toLowerCase().replace(/[^a-z'-]/gi, '');
  }

  // ═══════════════════════════════════════════════════════════════
  //  OVERLAY MANAGEMENT
  // ═══════════════════════════════════════════════════════════════

  /** Create (or re‑use) the overlay element. */
  function ensureOverlay() {
    if (state.overlayEl) {
      // Make sure it's parented correctly (handles fullscreen)
      const parent = getOverlayParent();
      if (state.overlayEl.parentElement !== parent) {
        parent.appendChild(state.overlayEl);
      }
      return state.overlayEl;
    }

    const overlay = document.createElement('div');
    overlay.id = CONFIG.OVERLAY_ID;
    getOverlayParent().appendChild(overlay);
    state.overlayEl = overlay;

    // Delegate hover events to auto-pause/resume the video
    overlay.addEventListener('mouseover', (e) => {
      if (e.target.closest('.hd-subtitle-line')) {
        state.isHoveringSubtitle = true;
        updatePlaybackState();
      }
    });

    overlay.addEventListener('mouseout', (e) => {
      // Use optional chaining safely to avoid TypeErrors if relatedTarget is a TextNode or missing
      if (!e.relatedTarget || typeof e.relatedTarget.closest !== 'function' || !e.relatedTarget.closest('.hd-subtitle-line')) {
        state.isHoveringSubtitle = false;
        updatePlaybackState();
      }
    });

    return overlay;
  }

  // ─── Per-Cue Overlay System ─────────────────────────────────
  //
  // Shaka Player renders each subtitle cue as a separately
  // positioned element inside `.shaka-text-container`.
  //
  // OLD approach: concatenate all text → one overlay line.
  //   → Loses multi-line layout, creates double text.
  //
  // NEW approach: for each cue element, create a matching overlay
  //   line positioned at the exact same screen coordinates.
  //   Original text is hidden via CSS (DOM untouched).
  // ───────────────────────────────────────────────────────────────

  /**
   * Find the deepest (leaf) elements inside the container that
   * have both visible dimensions and text content.  These are
   * the actual subtitle cue render elements.
   */
  function findCueElements(container) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null, false);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue.trim().length > 0) {
        textNodes.push(node);
      }
    }
    return textNodes;
  }

  // ─── Native Subtitle Hiding (JS-level) ─────────────────────
  //
  // Netflix's player JS continuously sets inline styles on subtitle
  // elements (e.g. opacity:1 !important) that override our CSS rules.
  // We must fight at the same inline-style level using JS.
  // ───────────────────────────────────────────────────────────────

  /**
   * Hide native subtitle elements by removing our inline overrides.
   * The always-on CSS rules take effect automatically.
   * This is the opposite of showNativeSubtitlesForMeasure().
   */
  function hideNativeSubtitles() {
    const container = state.subtitleContainer;
    if (!container) return;
    // Remove inline overrides → always-on CSS hides everything
    container.style.removeProperty('opacity');
    container.style.removeProperty('visibility');
    container.querySelectorAll('*').forEach(el => {
      el.style.removeProperty('opacity');
      el.style.removeProperty('visibility');
    });
  }

  /**
   * Temporarily reveal native subtitles for measurement.
   * Sets inline !important which overrides the always-on CSS rules
   * (inline !important beats stylesheet !important in CSS cascade).
   */
  function showNativeSubtitlesForMeasure() {
    const container = state.subtitleContainer;
    if (!container) return;
    container.style.setProperty('opacity', '1', 'important');
    container.style.setProperty('visibility', 'visible', 'important');
    container.querySelectorAll('*').forEach(el => {
      el.style.setProperty('opacity', '1', 'important');
      el.style.setProperty('visibility', 'visible', 'important');
    });
  }

  /**
   * Disable native <video> TextTracks so the browser doesn't render
   * its own subtitle layer on top of ours. Netflix sometimes uses
   * both a custom DOM renderer AND native tracks.
   */
  function disableNativeTextTracks() {
    const video = getMainVideo();
    if (!video || !video.textTracks) return;
    for (let i = 0; i < video.textTracks.length; i++) {
      const track = video.textTracks[i];
      if (track.mode === 'showing') {
        track.mode = 'hidden';
      }
    }
  }

  /**
   * Rebuild the overlay: one positioned line per subtitle cue.
   * Called on every subtitle mutation (debounced via RAF).
   */
  function updateOverlayContent() {
    if (!state.subtitleContainer || !state.overlayEl) return;

    const isHotstar = (currentPlatform === PLATFORMS.HOTSTAR);

    // ── PHASE 1: Prepare for measurement ─────────────────────────
    // Hotstar: lift CSS hiding via measure-mode + inline overrides
    // Netflix/Prime: elements stay ALWAYS hidden; getBoundingClientRect()
    //   and getComputedStyle() work correctly on hidden elements.
    //   Revealing them even briefly causes GPU compositor ghosting.
    if (isHotstar) {
      showNativeSubtitlesForMeasure();
    }
    document.documentElement.classList.add('hd-measure-mode');

    try {
      // Use TreeWalker to extract all text nodes from the container
      const textNodes = findCueElements(state.subtitleContainer);

      const overlay = state.overlayEl;
      overlay.innerHTML = '';
      const frag = document.createDocumentFragment();

      for (const textNode of textNodes) {
        const text = textNode.nodeValue.trim();
        if (!text) continue;

        const parentEl = textNode.parentElement;
        const computed = window.getComputedStyle(parentEl);
        
        // For Hotstar: skip elements the platform itself has hidden.
        // For Netflix/Prime: skip this check — our own always-on CSS is what
        // sets opacity:0/visibility:hidden, not the platform hiding a cue.
        if (isHotstar) {
          if (computed.opacity === '0' || computed.visibility === 'hidden') continue;
        }

        // ── Detect CSS zoom on ancestors (Prime Video uses this) ──
        // Comparing inline font-size vs computed font-size reveals the
        // zoom factor.  getBoundingClientRect() returns zoomed coords,
        // but our overlay (position:fixed in body) is NOT zoomed, so
        // we must divide rect values by the zoom factor.
        const inlineFontSize = parentEl.style.fontSize;
        const computedFontSize = computed.fontSize;
        let zoom = 1;
        if (inlineFontSize && computedFontSize) {
          const inlinePx  = parseFloat(inlineFontSize);
          const computedPx = parseFloat(computedFontSize);
          if (inlinePx > 0 && computedPx > 0 && Math.abs(inlinePx - computedPx) > 0.5) {
            zoom = computedPx / inlinePx;
          }
        }

        // Create a Range to measure the exact bounding box of this text node.
        const range = document.createRange();
        range.selectNodeContents(textNode);
        const rawRect = range.getBoundingClientRect();
        
        // Correct for CSS zoom (if any) — divides zoomed viewport coords
        // back to unzoomed viewport coords for position:fixed alignment
        const rect = {
          left:   rawRect.left   / zoom,
          top:    rawRect.top    / zoom,
          width:  rawRect.width  / zoom,
          height: rawRect.height / zoom,
        };

        // Ignore text nodes that have no visual dimensions
        if (rect.width === 0 || rect.height === 0) continue;

        // Read visual styles — prefer inline values (unaffected by zoom)
        // then fall back to computed values.
        const finalColor  = parentEl.style.color  || computed.color;
        const finalShadow = parentEl.style.textShadow || computed.textShadow;
        const finalFontSize   = inlineFontSize             || computed.fontSize    || '24px';
        const finalFontFamily = parentEl.style.fontFamily  || computed.fontFamily  || 'Arial, sans-serif';
        const finalFontWeight = parentEl.style.fontWeight  || computed.fontWeight  || 'normal';
        const finalLineHeight = parentEl.style.lineHeight  || computed.lineHeight  || 'normal';
        const finalLetterSp   = parentEl.style.letterSpacing || computed.letterSpacing || 'normal';

        // ── Create a line div positioned exactly over this cue ──
        const line = document.createElement('div');
        line.className = 'hd-subtitle-line';

        // Fixed position matching the cue's screen coordinates
        const ls = line.style;
        ls.setProperty('position',       'fixed',              'important');
        ls.setProperty('left',           `${rect.left}px`,     'important');
        ls.setProperty('top',            `${rect.top}px`,      'important');  // may be overridden below
        ls.setProperty('width',          `${rect.width + 8}px`,    'important');
        ls.setProperty('height',         `${rect.height}px`,   'important');
        ls.setProperty('pointer-events', 'auto',               'important');

        // Hotstar: allow text to overflow — prevents last-word clipping.
        // Netflix/Prime keep overflow:hidden from CSS.
        if (isHotstar) {
          ls.setProperty('overflow', 'visible', 'important');
        }

        // Store height for Prime Video fixed-bottom repositioning
        line._hdHeight = rect.height;

        // ── Apply user setting overrides (if configured) ─────
        const us = state.userSettings;
        const appliedFontSize   = us?.fontSize   ? `${us.fontSize}px` : finalFontSize;
        const appliedFontColor  = us?.fontColor  || finalColor;
        let   appliedBg         = 'transparent';
        if (us?.bgOpacity && us.bgOpacity > 0) {
          const hex = us.bgColor || '#000000';
          const r2 = parseInt(hex.slice(1, 3), 16);
          const g2 = parseInt(hex.slice(3, 5), 16);
          const b2 = parseInt(hex.slice(5, 7), 16);
          appliedBg = `rgba(${r2}, ${g2}, ${b2}, ${us.bgOpacity / 100})`;
        }

        // Copy the cue's visual styles so our text looks identical
        ls.setProperty('color',            appliedFontColor,  'important');
        ls.setProperty('background-color', appliedBg,         'important');
        ls.setProperty('font-size',        appliedFontSize,   'important');
        ls.setProperty('font-family',      finalFontFamily,   'important');
        ls.setProperty('font-weight',      finalFontWeight,   'important');
        ls.setProperty('line-height',      finalLineHeight,   'important');
        ls.setProperty('letter-spacing',   finalLetterSp,     'important');
        ls.setProperty('text-shadow',      us?.fontColor ? 'none' : finalShadow, 'important');

        // ── Split text into clickable words ─────────────────────
        const tokens = text.split(/(\s+)/);
        for (const token of tokens) {
          if (/^\s+$/.test(token)) {
            line.appendChild(document.createTextNode(token));
          } else {
            const span = document.createElement('span');
            span.className = 'hd-word';
            span.textContent = token;
            span.addEventListener('click', onWordClick);
            line.appendChild(span);
          }
        }

        frag.appendChild(line);
      }

      overlay.appendChild(frag);

      // ── Prime Video: Fixed bottom positioning ──────────────
      // Prime Video shifts native subtitles up when controls appear
      // (on pause). To keep our overlay stable, we anchor lines at
      // a fixed bottom offset relative to the viewport.
      const isPrime = (currentPlatform === PLATFORMS.PRIME_VIDEO);
      if (isPrime) {
        const lines = overlay.querySelectorAll('.hd-subtitle-line');
        if (lines.length > 0) {
          const viewportH = window.innerHeight;
          const bottomMargin = viewportH * 0.08; // 8% from bottom
          let cursor = viewportH - bottomMargin;

          // Position lines from bottom to top
          for (let i = lines.length - 1; i >= 0; i--) {
            const h = lines[i]._hdHeight || 36;
            cursor -= h;
            lines[i].style.setProperty('top', `${cursor}px`, 'important');
          }
        }
      }

      showOverlay(overlay);
    } finally {
      // ── PHASE 2: Restore hiding ────────────────────────────────
      document.documentElement.classList.remove('hd-measure-mode');
      if (isHotstar) {
        hideNativeSubtitles();
      }
    }

    // Manually check if the new lines spawned directly under the stationary mouse
    let isUnderMouse = false;
    const lines = state.overlayEl.querySelectorAll('.hd-subtitle-line');
    for (const line of lines) {
      const rect = line.getBoundingClientRect();
      if (
        state.mouseX >= rect.left && state.mouseX <= rect.right &&
        state.mouseY >= rect.top  && state.mouseY <= rect.bottom
      ) {
        isUnderMouse = true;
        break;
      }
    }

    if (isUnderMouse !== state.isHoveringSubtitle) {
      state.isHoveringSubtitle = isUnderMouse;
      updatePlaybackState();
    }
  }

  /**
   * Reposition existing overlay lines to track cue movement
   * (e.g. on scroll / resize / fullscreen).  Does NOT rebuild content.
   */
  function repositionLines() {
    const container = state.subtitleContainer;
    const overlay   = state.overlayEl;
    if (!container || !overlay) return;

    const cues  = findCueElements(container);
    const lines = overlay.querySelectorAll('.hd-subtitle-line');

    if (cues.length === 0) {
      hideOverlay(overlay);
      return;
    }

    // Update each line's position to match its cue
    const len = Math.min(lines.length, cues.length);
    const range = document.createRange();
    for (let i = 0; i < len; i++) {
      range.selectNodeContents(cues[i]);
      const r  = range.getBoundingClientRect();
      const ls = lines[i].style;
      ls.setProperty('left',   `${r.left}px`,   'important');
      ls.setProperty('top',    `${r.top}px`,    'important');
      ls.setProperty('width',  `${r.width}px`,  'important');
      ls.setProperty('height', `${r.height}px`, 'important');
    }
  }

  // ─── Visibility ─────────────────────────────────────────────

  function showOverlay(overlay) {
    if (!overlay) overlay = state.overlayEl;
    if (!overlay) return;
    
    // Force the overlay to be the absolute last element in the DOM 
    // so it defeats any invisible click-catcher divs Hotstar uses for double-tap-to-seek
    const parent = getOverlayParent();
    if (parent.lastChild !== overlay) {
      parent.appendChild(overlay);
    }

    // Ensure the tooltip stays above the overlay if it is currently open
    if (state.tooltipEl && state.tooltipEl.style.display !== 'none') {
      if (parent.lastChild !== state.tooltipEl) {
        parent.appendChild(state.tooltipEl);
      }
    }
    
    overlay.style.setProperty('display', 'block', 'important');
  }

  /** Hide the overlay so it cannot block page interaction. */
  function hideOverlay(overlay) {
    if (!overlay) overlay = state.overlayEl;
    if (!overlay) return;
    overlay.style.setProperty('display', 'none', 'important');
  }

  // ═══════════════════════════════════════════════════════════════
  //  TOOLTIP
  // ═══════════════════════════════════════════════════════════════

  /** Lazily create / return the tooltip element. */
  function ensureTooltip() {
    if (state.tooltipEl) {
      const parent = getOverlayParent();
      if (state.tooltipEl.parentElement !== parent) {
        parent.appendChild(state.tooltipEl);
      }
      return state.tooltipEl;
    }

    const el = document.createElement('div');
    el.id = CONFIG.TOOLTIP_ID;
    el.style.display = 'none';
    getOverlayParent().appendChild(el);
    state.tooltipEl = el;
    return el;
  }

  /** Handle a word click: show loading → fetch → render definition. */
  async function onWordClick(e) {
    e.stopPropagation();
    e.preventDefault();

    const wordEl = e.currentTarget;
    const raw    = wordEl.textContent;
    const word   = sanitiseWord(raw);
    if (!word) return;

    // Capture the full subtitle line context for Anki
    const lineEl = wordEl.closest('.hd-subtitle-line');
    const sourceSubtitle = lineEl ? lineEl.textContent.trim() : '';

    const tooltip = ensureTooltip();

    // Show loading state
    renderTooltipLoading(tooltip, wordEl, raw);

    const data = await fetchDefinition(word);

    if (!data || !data.meanings.length) {
      renderTooltipEmpty(tooltip, raw);
      return;
    }

    // Auto-save the word
    await toggleWordSave(data, sourceSubtitle, null, true);

    renderTooltipContent(tooltip, data, wordEl, sourceSubtitle);
  }

  // ─── Tooltip renderers ──────────────────────────────────────

  function renderTooltipLoading(tooltip, anchor, word) {
    tooltip.innerHTML = `
      <div class="hd-tooltip-header">
        <span class="hd-tooltip-word">${esc(word)}</span>
        <button class="hd-tooltip-close" aria-label="Close">&times;</button>
      </div>
      <div class="hd-tooltip-body">
        <div class="hd-tooltip-loading">
          <div class="hd-spinner"></div>
          <span>Looking up definition…</span>
        </div>
      </div>`;
    showTooltipAt(tooltip, anchor);
  }

  function renderTooltipEmpty(tooltip, word) {
    const body = tooltip.querySelector('.hd-tooltip-body');
    if (!body) return;
    body.innerHTML = `
      <div class="hd-tooltip-empty">
        <span class="hd-tooltip-empty-icon">📖</span>
        <p>No definition found for "<strong>${esc(word)}</strong>"</p>
      </div>`;
  }

  function renderTooltipContent(tooltip, data, anchor, sourceSubtitle) {
    const m = data.meanings[0]; // primary meaning
    
    // Show all meanings as requested by the user
    const extraCount = data.meanings.length - 1;
    const extraMeanings = data.meanings.slice(1);

    tooltip.innerHTML = `
      <div class="hd-tooltip-header">
        <div>
          <span class="hd-tooltip-word">${esc(data.word)}</span>
          ${data.phonetic
            ? `<span class="hd-tooltip-phonetic">${esc(data.phonetic)}</span>`
            : ''}
        </div>
        <button class="hd-tooltip-close" aria-label="Close">&times;</button>
      </div>

      <div class="hd-tooltip-body">
        <span class="hd-tooltip-pos">${esc(m.partOfSpeech)}</span>
        <p class="hd-tooltip-def">${esc(m.definition)}</p>
        ${m.example
          ? `<p class="hd-tooltip-example">&ldquo;${esc(m.example)}&rdquo;</p>`
          : ''}
        ${extraCount > 0 ? renderExtraMeanings(extraMeanings, extraCount) : ''}
      </div>

      <div class="hd-tooltip-footer">
        <button class="hd-tooltip-save hd-unsave">
          <span class="hd-save-icon">✗</span> Unsave Word
        </button>
      </div>`;

    showTooltipAt(tooltip, anchor);

    // Attach toggle handler
    const btn = tooltip.querySelector('.hd-tooltip-save');
    btn.addEventListener('click', () => {
      toggleWordSave(data, sourceSubtitle, btn, false);
    });

    // Prevent Hotstar's video player from intercepting mouse wheel scrolling!
    tooltip.addEventListener('wheel', (e) => {
      e.stopPropagation();
    }, { passive: false });
  }

  function renderExtraMeanings(meanings, count) {
    return `
      <details class="hd-tooltip-more">
        <summary>+${count} more meaning${count > 1 ? 's' : ''}</summary>
        ${meanings.map((m) => `
          <div class="hd-tooltip-alt">
            <span class="hd-tooltip-pos">${esc(m.partOfSpeech)}</span>
            <p class="hd-tooltip-def">${esc(m.definition)}</p>
            ${m.example
              ? `<p class="hd-tooltip-example">&ldquo;${esc(m.example)}&rdquo;</p>`
              : ''}
          </div>`).join('')}
      </details>`;
  }

  // ─── Tooltip positioning ────────────────────────────────────

  function showTooltipAt(tooltip, anchor) {
    if (!anchor || !tooltip) return;

    const parent = getOverlayParent();
    if (parent.lastChild !== tooltip) {
      parent.appendChild(tooltip);
    }

    tooltip.style.display = 'block';
    tooltip.classList.remove('hd-tooltip-visible');

    // Bind close button
    const closeBtn = tooltip.querySelector('.hd-tooltip-close');
    if (closeBtn) {
      closeBtn.onclick = hideTooltip;
    }

    // Measure and position
    requestAnimationFrame(() => {
      const anchorRect = anchor.getBoundingClientRect();
      const tw = 320; // tooltip width (matches CSS)
      const margin = 10;

      // Horizontal: centred on word, clamped to viewport
      let left = anchorRect.left + anchorRect.width / 2 - tw / 2;
      left = Math.max(margin, Math.min(left, window.innerWidth - tw - margin));

      // Vertical: above the word; if no room, below
      const th = tooltip.offsetHeight;
      tooltip.style.top = '';
      tooltip.style.bottom = '';
      
      if (anchorRect.top - th - 10 >= margin) {
        // Place above. Use 'bottom' so it expands UPWARDS when details open
        const bottom = window.innerHeight - anchorRect.top + 10;
        tooltip.style.bottom = `${bottom}px`;
      } else {
        // Place below
        let top = anchorRect.bottom + 10;
        tooltip.style.top = `${top}px`;
      }

      tooltip.style.position = 'fixed';
      tooltip.style.left     = `${left}px`;
      tooltip.style.zIndex   = '2147483647';

      tooltip.classList.add('hd-tooltip-visible');
      updatePlaybackState();
    });
  }

  function hideTooltip() {
    if (!state.tooltipEl) return;
    state.tooltipEl.classList.remove('hd-tooltip-visible');
    state.tooltipEl.style.display = 'none';
    updatePlaybackState();
  }

  // Handle "Click outside to close"
  document.addEventListener('click', (e) => {
    if (state.tooltipEl && state.tooltipEl.classList.contains('hd-tooltip-visible')) {
      // If clicking inside the tooltip, ignore (let the tooltip handle it)
      if (state.tooltipEl.contains(e.target)) return;
      
      // If clicking on a subtitle word, do not consume! Let onWordClick handle opening the new tooltip
      if (e.target.closest('.hd-word')) {
        hideTooltip();
        return;
      }

      // Otherwise, we clicked completely outside. 
      // Consume the click so the Hotstar player doesn't accidentally toggle the video state,
      // and close the tooltip (which will auto-resume the video)
      e.stopPropagation();
      e.preventDefault();
      hideTooltip();
    }
  }, true); // Use capturing phase to intercept before Hotstar does

  // ═══════════════════════════════════════════════════════════════
  //  PLAYBACK CONTROL (AUTO-PAUSE ON HOVER)
  // ═══════════════════════════════════════════════════════════════

  function getMainVideo() {
    const videos = Array.from(document.querySelectorAll('video'));
    if (videos.length === 0) return null;
    if (videos.length === 1) return videos[0];

    // Find the video taking up the most screen space (the main player)
    return videos.reduce((largest, v) => {
      const rect = v.getBoundingClientRect();
      const area = rect.width * rect.height;
      
      const largestRect = largest.getBoundingClientRect();
      const largestArea = largestRect.width * largestRect.height;
      
      return area > largestArea ? v : largest;
    }, videos[0]);
  }

  function updatePlaybackState() {
    const video = getMainVideo();
    if (!video) return;

    const isTooltipOpen = state.tooltipEl && state.tooltipEl.classList.contains('hd-tooltip-visible');
    const shouldPause = state.isHoveringSubtitle || isTooltipOpen;

    if (shouldPause) {
      if (!video.paused && !state.videoPausedByUs) {
        state.videoPausedByUs = true;
        video.pause();
      }
    } else {
      if (state.videoPausedByUs) {
        state.videoPausedByUs = false;
        video.play().catch(err => console.warn('[HD] Auto-resume failed', err));
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════
  //  SAVE WORD
  // ═══════════════════════════════════════════════════════════════

  async function toggleWordSave(data, sourceSubtitle, btn, forceSave = false) {
    const wordStr = data.word.toLowerCase();
    try {
      const { savedWords = [] } = await chrome.storage.local.get('savedWords');
      const index = savedWords.findIndex((w) => w.word === wordStr);

      if (index >= 0) {
        if (forceSave) return; // Already saved, auto-save does nothing

        // Unsave
        savedWords.splice(index, 1);
        await chrome.storage.local.set({ savedWords });
        
        if (btn) {
          btn.innerHTML = '<span class="hd-save-icon">⊕</span> Save Word';
          btn.classList.remove('hd-unsave');
        }
      } else {
        // Save
        const meaning = data.meanings[0];
        const entry   = {
          word          : wordStr,
          phonetic      : data.phonetic || '',
          partOfSpeech  : meaning.partOfSpeech || '',
          definition    : meaning.definition || '',
          example       : meaning.example || '',
          sourceSubtitle: sourceSubtitle || '',
          dateSaved     : new Date().toISOString(),
          syncStatus    : 'pending',
        };
        savedWords.push(entry);
        await chrome.storage.local.set({ savedWords });
        
        if (btn) {
          btn.innerHTML = '<span class="hd-save-icon">✗</span> Unsave Word';
          btn.classList.add('hd-unsave');
        }
      }
    } catch (err) {
      console.error('[HD] Save error:', err);
    }
  }

  // ═══════════════════════════════════════════════════════════════
  //  OBSERVER MANAGEMENT
  // ═══════════════════════════════════════════════════════════════

  /**
   * Watch for subtitle text mutations inside the container.
   *
   * Always disconnects any previous observer first — Shaka Player may
   * destroy and recreate .shaka-text-container (new DOM node) without
   * our containerObserver calling detachFromContainer() in between.
   * If we kept the old observer, it would be watching a removed node
   * and subtitle changes on the live container would go undetected.
   */
  function startSubtitleObserver() {
    // Tear down any stale observer (may be watching a removed container)
    if (state.subtitleObserver) {
      state.subtitleObserver.disconnect();
      state.subtitleObserver = null;
    }

    state.subtitleObserver = new MutationObserver(() => {
      // Debounce via requestAnimationFrame
      if (state.updateRAF) cancelAnimationFrame(state.updateRAF);
      state.updateRAF = requestAnimationFrame(updateOverlayContent);
    });

    state.subtitleObserver.observe(state.subtitleContainer, {
      childList     : true,
      subtree       : true,
      characterData : true,
    });
  }

  /**
   * Watch `document.body` for the subtitle container to appear.
   * Handles lazy Shaka Player init and SPA re‑mounts.
   */
  function startContainerWatcher() {
    if (state.containerObserver) return;

    state.containerObserver = new MutationObserver(() => {
      const els = Array.from(document.querySelectorAll(CONFIG.SUBTITLE_SELECTOR));
      // Hotstar sometimes leaves stale/hidden containers in the DOM. 
      // We always want the most recently created one (the last one in the DOM).
      const el = els.length > 0 ? els[els.length - 1] : null;

      if (el && el !== state.subtitleContainer) {
        attachToContainer(el);
      } else if (!el && state.subtitleContainer) {
        detachFromContainer();
      }
    });

    state.containerObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  /**
   * Bind all observers and overlay to a freshly‑found container.
   *
   * Shaka Player may destroy and re‑create .shaka-text-container at
   * any time (e.g. quality switch, DRM re‑init).  The containerObserver
   * calls us directly when it spots a new element, potentially without
   * a detach in between.  So we always clean up stale state first.
   */
  function attachToContainer(container) {
    // ── Clean up if switching containers without a prior detach ───
    if (state.subtitleContainer && state.subtitleContainer !== container) {
      console.log('[HD] Switching container — cleaning up old one.');
      state.subtitleObserver?.disconnect();
      state.subtitleObserver = null;
      state.resizeObserver?.disconnect();
      state.resizeObserver = null;
    }

    console.log('[HD] Subtitle container found — attaching overlay.');
    state.subtitleContainer = container;

    // Ensure no stale inline style overrides from previous measurements
    // are lingering — the always-on CSS rules handle the hiding
    hideNativeSubtitles();

    // Also disable native <video> TextTracks if the browser is
    // rendering a second subtitle layer via the <track> API
    disableNativeTextTracks();

    ensureOverlay();
    ensureTooltip();

    // Start HIDDEN — the overlay must never block clicks before
    // actual subtitle cues appear.  updateOverlayContent() /
    // positionOverlay() will show it once visible children exist.
    hideOverlay();

    updateOverlayContent();
    startSubtitleObserver();
    startResizeObserver();
    state.isActive = true;
  }

  /** Tear down observers and overlay when the container is removed. */
  function detachFromContainer() {
    console.log('[HD] Subtitle container removed — detaching.');

    state.subtitleObserver?.disconnect();
    state.subtitleObserver = null;

    state.resizeObserver?.disconnect();
    state.resizeObserver = null;

    if (state.overlayEl) {
      state.overlayEl.remove();
      state.overlayEl = null;
    }

    hideTooltip();
    state.subtitleContainer = null;
    state.isActive = false;
  }

  /** Track size changes so the overlay stays aligned. */
  function startResizeObserver() {
    state.resizeObserver?.disconnect();

    state.resizeObserver = new ResizeObserver(() => repositionLines());
    state.resizeObserver.observe(state.subtitleContainer);
  }

  // ═══════════════════════════════════════════════════════════════
  //  SPA NAVIGATION DETECTION
  // ═══════════════════════════════════════════════════════════════

  function setupNavigationDetection() {
    // 1. Monkey‑patch History API (captures pushState / replaceState)
    const origPush    = history.pushState;
    const origReplace = history.replaceState;

    history.pushState = function (...args) {
      origPush.apply(this, args);
      onNavigation();
    };
    history.replaceState = function (...args) {
      origReplace.apply(this, args);
      onNavigation();
    };

    // 2. Standard events
    window.addEventListener('popstate',   onNavigation);
    window.addEventListener('hashchange', onNavigation);

    // 3. Polling fallback (catches edge‑case navigations)
    state.urlPollHandle = setInterval(() => {
      if (location.href !== state.lastUrl) {
        state.lastUrl = location.href;
        onNavigation();
      }
    }, CONFIG.URL_POLL_MS);
  }

  function onNavigation() {
    console.log('[HD] Navigation →', location.href);
    state.lastUrl = location.href;

    // Tear down current attachment
    detachFromContainer();

    // Container may already be in the new DOM
    const el = document.querySelector(CONFIG.SUBTITLE_SELECTOR);
    if (el) attachToContainer(el);
    // If not, the containerObserver will catch it once Shaka renders.
  }

  // ═══════════════════════════════════════════════════════════════
  //  FULLSCREEN HANDLING
  // ═══════════════════════════════════════════════════════════════

  /**
   * In fullscreen, elements outside the FS element are hidden.
   * Re‑parent our overlay + tooltip into the FS element.
   */
  function getOverlayParent() {
    return document.fullscreenElement
      || document.webkitFullscreenElement
      || document.body;
  }

  function handleFullscreenChange() {
    const parent = getOverlayParent();
    if (state.overlayEl && state.overlayEl.parentElement !== parent) {
      parent.appendChild(state.overlayEl);
    }
    if (state.tooltipEl && state.tooltipEl.parentElement !== parent) {
      parent.appendChild(state.tooltipEl);
    }
    updateOverlayContent();
  }

  // ═══════════════════════════════════════════════════════════════
  //  GLOBAL EVENT HANDLERS
  // ═══════════════════════════════════════════════════════════════

  /** Close tooltip on outside clicks. */
  function setupDocumentClick() {
    document.addEventListener('click', (e) => {
      if (
        state.tooltipEl &&
        state.tooltipEl.style.display !== 'none' &&
        !state.tooltipEl.contains(e.target) &&
        !e.target.classList?.contains('hd-word')
      ) {
        hideTooltip();
      }
    });
  }

  /** Reposition overlay on scroll / resize; hide tooltip on scroll. */
  function setupRepositioning() {
    window.addEventListener('resize', repositionLines);

    // Use capture so we catch scrolls inside any ancestor
    window.addEventListener('scroll', () => {
      repositionLines();
      hideTooltip();
    }, true);
  }

  // ═══════════════════════════════════════════════════════════════
  //  UTILITIES
  // ═══════════════════════════════════════════════════════════════

  /** HTML‑escape a string (XSS prevention). */
  function esc(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }

  // ═══════════════════════════════════════════════════════════════
  //  INITIALISATION
  // ═══════════════════════════════════════════════════════════════

  function init() {
    console.log('[HD] StreamDict initialising…');

    setupNavigationDetection();
    setupDocumentClick();
    setupRepositioning();

    // Fullscreen changes
    document.addEventListener('fullscreenchange',       handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange',  handleFullscreenChange);

    // Try to bind immediately (container may already exist)
    const container = document.querySelector(CONFIG.SUBTITLE_SELECTOR);
    if (container) attachToContainer(container);

    // Start watching for future container mounts
    startContainerWatcher();

    console.log('[HD] Ready — waiting for subtitles.');
  }

  // Kick‑off when the DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
