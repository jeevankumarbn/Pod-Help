// Pod Help — YouTube Content Script Listener (Live Captions + TimedText + Native-to-EN)
(() => {
  if (window.__podHelpLoaded) return;
  window.__podHelpLoaded = true;

  let isListening = false;
  let captionObserver = null;
  let pollInterval = null;
  let lastEmittedText = '';
  let lastEmitTime = 0;

  let loadedVideoId = '';
  let timedTextCues = []; // [{ startSec, endSec, text }]
  let translatedEnCues = []; // [{ startSec, endSec, text }]
  let trackLanguageCode = '';
  let lastCueIndex = -1;

  function getVideoElement() {
    return document.querySelector('video');
  }

  function getVideoMeta() {
    const urlParams = new URLSearchParams(window.location.search);
    const videoId = urlParams.get('v') || '';
    const titleEl =
      document.querySelector('h1.ytd-watch-metadata yt-formatted-string') ||
      document.querySelector('#title h1 yt-formatted-string') ||
      document.querySelector('title');
    const rawTitle = titleEl ? titleEl.textContent.trim() : document.title;
    const videoTitle = rawTitle.replace(/\s*-\s*YouTube$/, '').trim() || 'YouTube Video';
    const isYouTubeWatch = window.location.pathname === '/watch' && Boolean(videoId);
    return { videoId, videoTitle, isYouTubeWatch };
  }

  function ensureCaptionsEnabled() {
    const ccBtn = document.querySelector('.ytp-subtitles-button');
    if (!ccBtn) return { hasCaptionsButton: false, captionsEnabled: false };

    const isPressed = ccBtn.getAttribute('aria-pressed') === 'true';
    if (!isPressed) {
      ccBtn.click();
    }
    return {
      hasCaptionsButton: true,
      captionsEnabled: ccBtn.getAttribute('aria-pressed') === 'true'
    };
  }

  function readCurrentDomCaptionText() {
    const segments = document.querySelectorAll('.ytp-caption-segment, .captions-text');
    if (!segments || segments.length === 0) return '';
    return Array.from(segments)
      .map((el) => el.textContent.trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseJson3Events(trackData) {
    const events = Array.isArray(trackData?.events) ? trackData.events : [];
    const cues = [];
    for (const ev of events) {
      if (!Array.isArray(ev.segs)) continue;
      const text = ev.segs
        .map((s) => s.utf8 || '')
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      if (!text) continue;
      const startSec = (ev.tStartMs || 0) / 1000;
      const durSec = (ev.dDurationMs || 3000) / 1000;
      cues.push({ startSec, endSec: startSec + durSec, text });
    }
    return cues;
  }

  async function loadTimedTextForVideo(videoId) {
    if (!videoId) return [];
    if (loadedVideoId === videoId && timedTextCues.length > 0) {
      return timedTextCues;
    }

    loadedVideoId = videoId;
    timedTextCues = [];
    translatedEnCues = [];
    trackLanguageCode = '';
    lastCueIndex = -1;

    try {
      const resp = await fetch(window.location.href, { credentials: 'include' });
      const html = await resp.text();
      const match = html.match(/"captionTracks":(\[.*?\])/);
      if (!match) return [];

      const tracks = JSON.parse(match[1]);
      if (!Array.isArray(tracks) || tracks.length === 0) return [];

      // Prefer manual track in any language, or first track
      const chosen =
        tracks.find((t) => t.kind !== 'asr') ||
        tracks[0];

      if (!chosen || !chosen.baseUrl) return [];
      trackLanguageCode = chosen.languageCode || '';

      const jsonUrl = chosen.baseUrl.includes('fmt=')
        ? chosen.baseUrl.replace(/fmt=[^&]+/, 'fmt=json3')
        : `${chosen.baseUrl}&fmt=json3`;

      const trackResp = await fetch(jsonUrl, { credentials: 'include' });
      const trackData = await trackResp.json();
      timedTextCues = parseJson3Events(trackData);

      // If the track is non-English, also fetch YouTube's English translation track
      if (trackLanguageCode && !trackLanguageCode.toLowerCase().startsWith('en')) {
        try {
          const enUrl = `${jsonUrl}&tlang=en`;
          const enResp = await fetch(enUrl, { credentials: 'include' });
          const enData = await enResp.json();
          translatedEnCues = parseJson3Events(enData);
        } catch {
          translatedEnCues = [];
        }
      }

      return timedTextCues;
    } catch {
      return [];
    }
  }

  function findCueAtTime(cues, timeSec) {
    if (!cues || cues.length === 0) return { cue: null, index: -1 };
    for (let i = Math.max(0, lastCueIndex); i < cues.length; i++) {
      const c = cues[i];
      if (timeSec >= c.startSec && timeSec <= c.endSec) {
        return { cue: c, index: i };
      }
      if (c.startSec > timeSec) break;
    }
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      if (timeSec >= c.startSec && timeSec <= c.endSec) {
        return { cue: c, index: i };
      }
    }
    return { cue: null, index: -1 };
  }

  function emitCaptionUpdate(text, source, preTranslatedEn = '') {
    if (!isListening || !text) return;
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized || normalized === lastEmittedText) return;

    const now = Date.now();
    if (now - lastEmitTime < 250) return;

    lastEmittedText = normalized;
    lastEmitTime = now;

    const video = getVideoElement();
    const timestampSeconds = video ? Math.floor(video.currentTime) : 0;
    const { videoId, videoTitle } = getVideoMeta();

    chrome.runtime.sendMessage({
      type: 'CAPTION_TEXT',
      text: normalized,
      translatedEn: preTranslatedEn,
      languageCode: trackLanguageCode,
      source,
      timestampSeconds,
      videoId,
      videoTitle,
      url: window.location.href
    }).catch(() => {});
  }

  function checkAndEmitCaptions() {
    if (!isListening) return;

    const video = getVideoElement();
    let enText = '';
    if (video && translatedEnCues.length > 0) {
      const enMatch = findCueAtTime(translatedEnCues, video.currentTime);
      if (enMatch.cue) enText = enMatch.cue.text;
    }

    const domText = readCurrentDomCaptionText();
    if (domText) {
      emitCaptionUpdate(domText, 'dom-captions', enText);
      return;
    }

    if (video && timedTextCues.length > 0) {
      const { cue, index } = findCueAtTime(timedTextCues, video.currentTime);
      if (cue) {
        lastCueIndex = index;
        const prevCue = index > 0 ? timedTextCues[index - 1] : null;
        const combined = prevCue ? `${prevCue.text} ${cue.text}` : cue.text;
        emitCaptionUpdate(combined, 'timedtext', enText);
      }
    }
  }

  function startObservingCaptions() {
    stopObservingCaptions();
    const player = document.querySelector('#movie_player') || document.body;
    captionObserver = new MutationObserver(() => {
      checkAndEmitCaptions();
    });
    captionObserver.observe(player, {
      childList: true,
      subtree: true,
      characterData: true
    });

    pollInterval = setInterval(() => {
      checkAndEmitCaptions();
    }, 500);
  }

  function stopObservingCaptions() {
    if (captionObserver) {
      captionObserver.disconnect();
      captionObserver = null;
    }
    if (pollInterval) {
      clearInterval(pollInterval);
      pollInterval = null;
    }
    lastEmittedText = '';
    lastEmitTime = 0;
  }

  function getState() {
    const meta = getVideoMeta();
    const video = getVideoElement();
    const ccBtn = document.querySelector('.ytp-subtitles-button');
    return {
      isListening,
      ...meta,
      hasCaptionsButton: Boolean(ccBtn),
      captionsEnabled: ccBtn ? ccBtn.getAttribute('aria-pressed') === 'true' : false,
      hasTimedText: timedTextCues.length > 0,
      languageCode: trackLanguageCode,
      currentTime: video ? Math.floor(video.currentTime) : 0
    };
  }

  window.addEventListener('yt-navigate-finish', () => {
    lastEmittedText = '';
    loadedVideoId = '';
    timedTextCues = [];
    translatedEnCues = [];
    trackLanguageCode = '';
    lastCueIndex = -1;

    if (isListening) {
      setTimeout(() => {
        const meta = getVideoMeta();
        ensureCaptionsEnabled();
        startObservingCaptions();
        loadTimedTextForVideo(meta.videoId).catch(() => {});
        chrome.runtime.sendMessage({
          type: 'VIDEO_CHANGED',
          state: getState()
        }).catch(() => {});
      }, 800);
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'PODHELP_START') {
      isListening = true;
      const meta = getVideoMeta();
      ensureCaptionsEnabled();
      startObservingCaptions();
      checkAndEmitCaptions();
      sendResponse(getState());

      loadTimedTextForVideo(meta.videoId).then((cues) => {
        if (isListening && cues.length > 0) {
          checkAndEmitCaptions();
        }
      }).catch(() => {});
      return false;
    }

    if (message.type === 'PODHELP_STOP') {
      isListening = false;
      stopObservingCaptions();
      sendResponse(getState());
      return false;
    }

    if (message.type === 'PODHELP_GET_STATE') {
      sendResponse(getState());
      return false;
    }

    if (message.type === 'PODHELP_SEEK') {
      const video = getVideoElement();
      if (video && Number.isFinite(message.seconds)) {
        video.currentTime = Math.max(0, message.seconds);
      }
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();
