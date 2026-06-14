/**
 * StreamDict — Background Service Worker (Manifest V3)
 *
 * Responsibilities:
 *  • Initialise default storage on first install.
 *  • Set up alarms for periodic Anki sync.
 *  • Handle AnkiConnect API communication.
 *  • Respond to messages from popup (e.g., manual sync).
 *  • Update the badge with saved‑word count.
 */

// ─── Installation & Alarms ───────────────────────────────────

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.storage.local.set({ savedWords: [] });
    console.log('[StreamDict] Installed — storage initialised.');
  }

  // Create a recurring alarm for Anki sync
  chrome.alarms.create('anki-sync-alarm', { periodInMinutes: 5 });
});

// Run background sync when alarm fires
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'anki-sync-alarm') {
    syncWithAnki(false);
  }
});

// ─── Message Handling ────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  switch (message.type) {
    case 'GET_WORD_COUNT':
      chrome.storage.local.get({ savedWords: [] }, (result) => {
        sendResponse({ count: result.savedWords.length });
      });
      return true;

    case 'SYNC_NOW':
    case 'RETRY_FAILED':
      syncWithAnki(true).then(sendResponse);
      return true; // Keep channel open for async response
  }
});

// ─── Badge Update ────────────────────────────────────────────

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.savedWords) {
    const count = (changes.savedWords.newValue || []).length;
    chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
    chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
  }
});

// ─── AnkiConnect Integration ─────────────────────────────────

const ANKI_URL = 'http://127.0.0.1:8765';

/** Helper to call AnkiConnect API */
async function invokeAnki(action, params = {}) {
  const response = await fetch(ANKI_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, version: 6, params })
  });
  
  if (!response.ok) throw new Error(`HTTP error ${response.status}`);
  const json = await response.json();
  if (json.error) throw new Error(json.error);
  return json.result;
}

/** 
 * Synchronize words with Anki.
 * @param {boolean} isManual - true if triggered by user, false if background alarm
 */
async function syncWithAnki(isManual = false) {
  try {
    // 1. Check if Anki is running
    try {
      await invokeAnki('version');
    } catch (e) {
      console.log('[Anki Sync] Anki is not reachable.');
      if (isManual) {
        chrome.notifications.create({
          type: 'basic',
          iconUrl: 'icons/icon48.png',
          title: 'Anki Sync Failed',
          message: 'Anki is not running. Please open Anki Desktop and ensure AnkiConnect is installed.'
        });
      }
      return { success: false, reason: 'unreachable' };
    }

    const { savedWords = [] } = await chrome.storage.local.get('savedWords');
    const pendingWords = savedWords.filter(w => w.syncStatus === 'pending' || w.syncStatus === 'failed');

    if (pendingWords.length === 0) {
      if (isManual) {
        chrome.notifications.create({
          type: 'basic',
          iconUrl: 'icons/icon48.png',
          title: 'StreamDict',
          message: 'No pending words to sync.'
        });
      }
      return { success: true, synced: 0 };
    }

    // 2. Ensure Deck exists
    await invokeAnki('createDeck', { deck: 'Hotstar Vocabulary' });

    let syncedCount = 0;
    
    // 3. Process each word
    for (const word of pendingWords) {
      // Duplicate check in Anki
      const existing = await invokeAnki('findNotes', { query: `"deck:Hotstar Vocabulary" "Front:${word.word}"` });
      
      if (existing && existing.length > 0) {
        word.syncStatus = 'synced';
        syncedCount++;
        continue; // Skip adding duplicate
      }

      // Prepare card fields
      const front = word.word;
      const back = `
        <h3>${word.word} ${word.phonetic ? `(${word.phonetic})` : ''}</h3>
        <p><i>${word.partOfSpeech}</i></p>
        <p><b>Definition:</b> ${word.definition}</p>
        ${word.example ? `<p><b>Example:</b> ${word.example}</p>` : ''}
        ${word.sourceSubtitle ? `<hr><p><b>Subtitle Context:</b><br/>"${word.sourceSubtitle}"</p>` : ''}
      `;

      try {
        await invokeAnki('addNote', {
          note: {
            deckName: 'StreamDict Vocabulary',
            modelName: 'Basic',
            fields: {
              'Front': front,
              'Back': back
            },
            options: { allowDuplicate: false },
            tags: ['streamdict']
          }
        });
        word.syncStatus = 'synced';
        syncedCount++;
      } catch (err) {
        if (err.message && err.message.includes('duplicate')) {
          // Already exists in Anki — treat as synced, not failed
          console.log('[Anki Sync] Already in Anki (duplicate):', word.word);
          word.syncStatus = 'synced';
          syncedCount++;
        } else {
          console.error('[Anki Sync] Failed to add note:', word.word, err);
          word.syncStatus = 'failed';
        }
      }
    }

    // 4. Save updated statuses
    await chrome.storage.local.set({ savedWords });
    
    // 5. Notify user
    if (syncedCount > 0) {
      chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icons/icon48.png',
        title: 'StreamDict',
        message: `Successfully synced ${syncedCount} word(s) to Anki!`
      });
    }

    return { success: true, synced: syncedCount };

  } catch (error) {
    console.error('[Anki Sync] Error during sync:', error);
    if (isManual) {
      chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icons/icon48.png',
        title: 'Anki Sync Failed',
        message: 'An error occurred while syncing: ' + error.message
      });
    }
    return { success: false, reason: 'error', message: error.message };
  }
}
