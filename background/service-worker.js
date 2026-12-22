// Pod Help — Background Service Worker (Manifest V3)

function enableSidePanelOnActionClick() {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => {
      console.error('Failed to set side panel behavior:', err);
    });
  }
}

enableSidePanelOnActionClick();

chrome.runtime.onInstalled.addListener(() => {
  enableSidePanelOnActionClick();
});

chrome.runtime.onStartup.addListener(() => {
  enableSidePanelOnActionClick();
});

async function getActiveYouTubeTab() {
  let [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  }
  if (!tab || !tab.id) {
    return { tab: null, error: 'No active browser tab found.' };
  }
  const url = tab.url || '';
  if (!url.startsWith('https://www.youtube.com/')) {
    return { tab, error: 'Open a YouTube video or podcast tab to listen.' };
  }
  return { tab, error: null };
}

async function sendToContentScript(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/youtube-listener.js']
    });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      if (message.type === 'START_LISTENING') {
        const { tab, error } = await getActiveYouTubeTab();
        if (error) {
          sendResponse({ ok: false, error });
          return;
        }
        const state = await sendToContentScript(tab.id, { type: 'PODHELP_START' });
        await chrome.storage.session.set({ listeningTabId: tab.id, isListening: true });
        sendResponse({ ok: true, state });
        return;
      }

      if (message.type === 'STOP_LISTENING') {
        const { listeningTabId } = await chrome.storage.session.get('listeningTabId');
        const { tab } = await getActiveYouTubeTab();
        const targetTabId = listeningTabId || tab?.id;
        if (targetTabId) {
          try {
            await chrome.tabs.sendMessage(targetTabId, { type: 'PODHELP_STOP' });
          } catch {
            // Tab may have been closed or navigated away
          }
        }
        await chrome.storage.session.set({ isListening: false, listeningTabId: null });
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'GET_TAB_STATE') {
        const { tab, error } = await getActiveYouTubeTab();
        if (error) {
          sendResponse({ ok: false, error, isYouTube: false });
          return;
        }
        const state = await sendToContentScript(tab.id, { type: 'PODHELP_GET_STATE' });
        sendResponse({ ok: true, isYouTube: true, state });
        return;
      }

      if (message.type === 'SEEK_VIDEO') {
        const { tab, error } = await getActiveYouTubeTab();
        if (error) {
          sendResponse({ ok: false, error });
          return;
        }
        await sendToContentScript(tab.id, {
          type: 'PODHELP_SEEK',
          seconds: Number(message.seconds) || 0
        });
        sendResponse({ ok: true });
        return;
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || 'Unexpected service worker error.' });
    }
  })();

  return true;
});

