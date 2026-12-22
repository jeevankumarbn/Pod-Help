// Pod Help — Side Panel Controller (3-Tab Engine: Hearing, Translate -> EN, Word & Meaning)

const CUSTOM_TERMS_KEY = 'podhelp_custom_terms';
const LIVE_HISTORY_KEY = 'podhelp_live_history';
const HEARING_LOG_KEY = 'podhelp_hearing_log';
const TRANSLATE_LOG_KEY = 'podhelp_translate_log';
const SOURCE_LANG_KEY = 'podhelp_source_lang';

let dictionary = [];
let customTerms = [];
let liveDetections = [];
let hearingLog = [];
let translateLog = [];
let isListening = false;
let useMicMode = false;
let speechRecognition = null;
let focusedTermName = null;

const recentTermTimestamps = new Map();
const translationCache = new Map();
let recentSpeechBuffer = '';
let recentTranslatedBuffer = '';

const elements = {
  toggleListenBtn: document.getElementById('toggleListenBtn'),
  toggleListenLabel: document.getElementById('toggleListenLabel'),
  micToggleBtn: document.getElementById('micToggleBtn'),
  statusBadge: document.getElementById('statusBadge'),
  videoTitleText: document.getElementById('videoTitleText'),
  tabHearingBtn: document.getElementById('tabHearingBtn'),
  tabTranslateBtn: document.getElementById('tabTranslateBtn'),
  tabMeaningBtn: document.getElementById('tabMeaningBtn'),
  hearingView: document.getElementById('hearingView'),
  translateView: document.getElementById('translateView'),
  meaningView: document.getElementById('meaningView'),
  hearingCountBadge: document.getElementById('hearingCountBadge'),
  translateCountBadge: document.getElementById('translateCountBadge'),
  meaningCountBadge: document.getElementById('meaningCountBadge'),
  hearingFeed: document.getElementById('hearingFeed'),
  hearingEmpty: document.getElementById('hearingEmpty'),
  translateFeed: document.getElementById('translateFeed'),
  translateEmpty: document.getElementById('translateEmpty'),
  sourceLangSelect: document.getElementById('sourceLangSelect'),
  clearHearingBtn: document.getElementById('clearHearingBtn'),
  clearTranslateBtn: document.getElementById('clearTranslateBtn'),
  clearDetectedBtn: document.getElementById('clearDetectedBtn'),
  dictSearchInput: document.getElementById('dictSearchInput'),
  categoryFilter: document.getElementById('categoryFilter'),
  meaningList: document.getElementById('meaningList'),
  meaningEmpty: document.getElementById('meaningEmpty'),
  showAddTermBtn: document.getElementById('showAddTermBtn'),
  addTermForm: document.getElementById('addTermForm'),
  cancelAddTermBtn: document.getElementById('cancelAddTermBtn'),
  newTermInput: document.getElementById('newTermInput'),
  newCategoryInput: document.getElementById('newCategoryInput'),
  newMeaningInput: document.getElementById('newMeaningInput'),
  newExampleInput: document.getElementById('newExampleInput')
};

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function getAllTerms() {
  return [...customTerms, ...dictionary];
}

function normalizeForMatch(str) {
  return (str || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[-–—_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stemWord(word) {
  if (word.length < 5) return word;
  return word
    .replace(/(ization|isation)$/i, 'ize')
    .replace(/(ations|ation)$/i, 'ate')
    .replace(/(ies)$/i, 'y')
    .replace(/(sses|xes|zes|ches|shes)$/i, (m) => m.slice(0, -2))
    .replace(/(ing|ed|es|ly)$/i, '')
    .replace(/s$/i, '');
}

function buildNormalizedTokens(normalizedText) {
  const words = normalizedText.match(/[a-z0-9]+/g) || [];
  const stemmed = words.map(stemWord);
  return { words, stemmed };
}

function findMatchingTermsWithSpans(rawText) {
  if (!rawText) return { matches: [], matchPhrases: [] };

  const normalizedText = normalizeForMatch(rawText);
  const { words, stemmed } = buildNormalizedTokens(normalizedText);
  const matches = [];
  const matchPhrases = [];

  for (const entry of getAllTerms()) {
    const candidates = Array.isArray(entry.aliases) && entry.aliases.length > 0
      ? entry.aliases
      : [entry.term];

    let matchedPhrase = null;

    for (const rawAlias of candidates) {
      const normAlias = normalizeForMatch(rawAlias);
      if (!normAlias) continue;

      const phraseRegex = new RegExp(`(^|[^a-z0-9])${escapeRegex(normAlias)}([^a-z0-9]|$)`, 'i');
      if (phraseRegex.test(normalizedText)) {
        matchedPhrase = normAlias;
        break;
      }

      if (!normAlias.includes(' ') && normAlias.length >= 5) {
        const aliasStem = stemWord(normAlias);
        const idx = stemmed.findIndex((s, i) => s === aliasStem && (words[i]?.length || 0) >= 4);
        if (idx !== -1) {
          matchedPhrase = words[idx];
          break;
        }
      }
    }

    if (matchedPhrase) {
      matches.push(entry);
      matchPhrases.push({ phrase: matchedPhrase, term: entry.term });
    }
  }

  return { matches, matchPhrases };
}

function setStatus(state, text) {
  elements.statusBadge.className = `status-badge status-${state}`;
  elements.statusBadge.textContent = text;
}

function updateListenButtonUI() {
  if (isListening) {
    elements.toggleListenBtn.classList.add('listening');
    elements.toggleListenLabel.textContent = 'Stop Listening';
  } else {
    elements.toggleListenBtn.classList.remove('listening');
    elements.toggleListenLabel.textContent = 'Start Listening';
  }
}

function createTimestampButton(seconds) {
  const timeBtn = document.createElement('button');
  timeBtn.type = 'button';
  timeBtn.className = 'time-btn';
  timeBtn.textContent = formatTime(seconds);
  timeBtn.title = 'Jump YouTube video to this moment';
  timeBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({
      type: 'SEEK_VIDEO',
      seconds
    });
  });
  return timeBtn;
}

function renderHighlightedText(container, rawText, matchPhrases) {
  container.replaceChildren();
  if (!matchPhrases || matchPhrases.length === 0) {
    container.textContent = rawText;
    return;
  }

  const sorted = [...matchPhrases].sort((a, b) => b.phrase.length - a.phrase.length);
  const patternParts = sorted.map((m) =>
    escapeRegex(m.phrase).replace(/\\ /g, '[\\s\\-]+')
  );
  const regex = new RegExp(`(${patternParts.join('|')})`, 'gi');

  let lastIndex = 0;
  let match;
  while ((match = regex.exec(rawText)) !== null) {
    if (match.index > lastIndex) {
      container.appendChild(document.createTextNode(rawText.slice(lastIndex, match.index)));
    }
    const matchedText = match[0];
    const normMatched = normalizeForMatch(matchedText);
    const info = sorted.find(
      (s) => s.phrase === normMatched || stemWord(s.phrase) === stemWord(normMatched)
    );

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'term-highlight';
    btn.textContent = matchedText;
    btn.title = info ? `View meaning: ${info.term}` : 'View meaning';
    btn.addEventListener('click', () => {
      if (info) openMeaningForTerm(info.term);
    });
    container.appendChild(btn);

    lastIndex = regex.lastIndex;
  }

  if (lastIndex < rawText.length) {
    container.appendChild(document.createTextNode(rawText.slice(lastIndex)));
  }
}

function renderHearingFeed() {
  elements.hearingFeed.replaceChildren();
  elements.hearingCountBadge.textContent = String(hearingLog.length);

  if (hearingLog.length === 0) {
    elements.hearingEmpty.classList.remove('hidden');
    return;
  }

  elements.hearingEmpty.classList.add('hidden');
  hearingLog.forEach((entry, idx) => {
    const row = document.createElement('div');
    row.className = idx === 0 ? 'hearing-line latest' : 'hearing-line';

    if (typeof entry.timestampSeconds === 'number') {
      row.appendChild(createTimestampButton(entry.timestampSeconds));
    }

    const p = document.createElement('p');
    p.className = 'hearing-text';
    renderHighlightedText(p, entry.text, entry.matchPhrases || []);
    row.appendChild(p);

    elements.hearingFeed.appendChild(row);
  });
}

function renderTranslateFeed() {
  elements.translateFeed.replaceChildren();
  elements.translateCountBadge.textContent = String(translateLog.length);

  if (translateLog.length === 0) {
    elements.translateEmpty.classList.remove('hidden');
    return;
  }

  elements.translateEmpty.classList.add('hidden');
  translateLog.forEach((entry, idx) => {
    const card = document.createElement('div');
    card.className = idx === 0 ? 'translate-card latest' : 'translate-card';

    const head = document.createElement('div');
    head.className = 'translate-card-head';

    if (typeof entry.timestampSeconds === 'number') {
      head.appendChild(createTimestampButton(entry.timestampSeconds));
    }

    const langPill = document.createElement('span');
    langPill.className = 'lang-pill';
    langPill.textContent = `${(entry.detectedLang || 'auto').toUpperCase()} → EN`;
    head.appendChild(langPill);

    const orig = document.createElement('p');
    orig.className = 'translate-orig';
    orig.textContent = entry.originalText;

    const en = document.createElement('p');
    en.className = 'translate-en';
    renderHighlightedText(en, entry.englishText, entry.matchPhrases || []);

    card.appendChild(head);
    card.appendChild(orig);
    card.appendChild(en);
    elements.translateFeed.appendChild(card);
  });
}

function createTermCard(item, { showTimestamp = false } = {}) {
  const card = document.createElement('article');
  card.className = item.term === focusedTermName ? 'term-card focused-card' : 'term-card';

  const header = document.createElement('div');
  header.className = 'term-header';

  const title = document.createElement('h3');
  title.className = 'term-name';
  title.textContent = item.term;

  const meta = document.createElement('div');
  meta.className = 'term-meta';

  if (showTimestamp && typeof item.timestampSeconds === 'number') {
    meta.appendChild(createTimestampButton(item.timestampSeconds));
  }

  const catBadge = document.createElement('span');
  catBadge.className = 'category-badge';
  catBadge.textContent = item.category || 'General';
  meta.appendChild(catBadge);

  header.appendChild(title);
  header.appendChild(meta);

  const meaning = document.createElement('p');
  meaning.className = 'term-meaning';
  meaning.textContent = item.meaning;

  card.appendChild(header);
  card.appendChild(meaning);

  if (item.example) {
    const example = document.createElement('p');
    example.className = 'term-example';
    example.textContent = `Example: ${item.example}`;
    card.appendChild(example);
  }

  return card;
}

function populateCategoryFilter() {
  const current = elements.categoryFilter.value || 'DETECTED';
  const categories = Array.from(
    new Set(getAllTerms().map((t) => t.category || 'General'))
  ).sort();

  elements.categoryFilter.replaceChildren();

  const detectedOpt = document.createElement('option');
  detectedOpt.value = 'DETECTED';
  detectedOpt.textContent = `Detected in Podcast (${liveDetections.length})`;
  elements.categoryFilter.appendChild(detectedOpt);

  const allOpt = document.createElement('option');
  allOpt.value = 'ALL';
  allOpt.textContent = `All Dictionary Terms (${getAllTerms().length})`;
  elements.categoryFilter.appendChild(allOpt);

  for (const cat of categories) {
    const opt = document.createElement('option');
    opt.value = cat;
    opt.textContent = cat;
    elements.categoryFilter.appendChild(opt);
  }

  if (current === 'DETECTED' || current === 'ALL' || categories.includes(current)) {
    elements.categoryFilter.value = current;
  }
}

function renderMeaningList() {
  const query = elements.dictSearchInput.value.trim().toLowerCase();
  const selectedFilter = elements.categoryFilter.value;

  elements.meaningCountBadge.textContent = String(liveDetections.length);

  let sourceList = selectedFilter === 'DETECTED' ? liveDetections : getAllTerms();
  let showTimestamp = selectedFilter === 'DETECTED';

  if (query && selectedFilter === 'DETECTED') {
    const detectedMatches = liveDetections.filter((entry) =>
      entry.term.toLowerCase().includes(query) ||
      entry.meaning.toLowerCase().includes(query)
    );
    if (detectedMatches.length === 0) {
      sourceList = getAllTerms();
      showTimestamp = false;
    }
  }

  const filtered = sourceList.filter((entry) => {
    if (selectedFilter !== 'DETECTED' && selectedFilter !== 'ALL') {
      if ((entry.category || 'General') !== selectedFilter) return false;
    }
    if (!query) return true;
    return (
      entry.term.toLowerCase().includes(query) ||
      entry.meaning.toLowerCase().includes(query) ||
      (entry.category || '').toLowerCase().includes(query) ||
      (entry.aliases || []).some((a) => a.toLowerCase().includes(query))
    );
  });

  elements.meaningList.replaceChildren();
  if (filtered.length === 0) {
    elements.meaningEmpty.classList.remove('hidden');
    return;
  }

  elements.meaningEmpty.classList.add('hidden');
  for (const item of filtered) {
    elements.meaningList.appendChild(createTermCard(item, { showTimestamp }));
  }
}

function openMeaningForTerm(termName) {
  focusedTermName = termName;
  switchTab('meaning');
  const inDetected = liveDetections.some((d) => d.term === termName);
  elements.categoryFilter.value = inDetected ? 'DETECTED' : 'ALL';
  elements.dictSearchInput.value = '';
  renderMeaningList();
}

async function addDetectedTermsFromEnglish(englishText, timestampSeconds, videoId) {
  if (!englishText) return;

  recentTranslatedBuffer = `${recentTranslatedBuffer} ${englishText}`.replace(/\s+/g, ' ').trim();
  if (recentTranslatedBuffer.length > 350) {
    recentTranslatedBuffer = recentTranslatedBuffer.slice(-350);
  }

  const bufferResult = findMatchingTermsWithSpans(recentTranslatedBuffer);
  if (bufferResult.matches.length === 0) return;

  const now = Date.now();
  let addedAny = false;

  for (const entry of bufferResult.matches) {
    const dedupeKey = `${videoId}::${entry.term}`;
    const lastSeen = recentTermTimestamps.get(dedupeKey) || 0;
    if (now - lastSeen < 25000) continue;

    recentTermTimestamps.set(dedupeKey, now);
    liveDetections.unshift({
      ...entry,
      timestampSeconds,
      videoId,
      detectedAt: now
    });
    addedAny = true;
  }

  if (addedAny) {
    liveDetections = liveDetections.slice(0, 80);
    await chrome.storage.local.set({ [LIVE_HISTORY_KEY]: liveDetections });
    populateCategoryFilter();
    renderMeaningList();
  }
}

async function translateToEnglish(text, sourceLang = 'auto') {
  const clean = (text || '').trim();
  if (!clean) return null;

  const cacheKey = `${sourceLang}::${clean}`;
  if (translationCache.has(cacheKey)) {
    return translationCache.get(cacheKey);
  }

  try {
    const url =
      `https://translate.googleapis.com/translate_a/single?client=gtx` +
      `&sl=${encodeURIComponent(sourceLang)}&tl=en&dt=t&q=${encodeURIComponent(clean)}`;
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const data = await resp.json();

    const translated = Array.isArray(data?.[0])
      ? data[0].map((seg) => seg?.[0] || '').join('').trim()
      : '';
    const detectedLang = typeof data?.[2] === 'string' ? data[2] : sourceLang;

    if (!translated) return null;
    const result = { englishText: translated, detectedLang };
    translationCache.set(cacheKey, result);
    if (translationCache.size > 200) {
      const firstKey = translationCache.keys().next().value;
      translationCache.delete(firstKey);
    }
    return result;
  } catch {
    return null;
  }
}

function shouldTranslateText(text, trackLang, selectedLang) {
  if (selectedLang && selectedLang !== 'auto') return true;
  if (trackLang && !trackLang.toLowerCase().startsWith('en')) return true;
  // Detect non-ASCII scripts (Hindi, Arabic, Japanese, Korean, Chinese, Cyrillic, etc.)
  return /[^\x00-\x7F]/.test(text);
}

async function processSpokenText(text, timestampSeconds = 0, videoId = 'mic', meta = {}) {
  if (!text) return;

  recentSpeechBuffer = `${recentSpeechBuffer} ${text}`.replace(/\s+/g, ' ').trim();
  if (recentSpeechBuffer.length > 350) {
    recentSpeechBuffer = recentSpeechBuffer.slice(-350);
  }

  const lineResult = findMatchingTermsWithSpans(text);
  const cleanLine = text.trim();

  if (hearingLog.length > 0 && cleanLine.startsWith(hearingLog[0].text.slice(0, 18))) {
    hearingLog[0] = {
      text: cleanLine,
      timestampSeconds,
      matchPhrases: lineResult.matchPhrases
    };
  } else {
    hearingLog.unshift({
      text: cleanLine,
      timestampSeconds,
      matchPhrases: lineResult.matchPhrases
    });
    hearingLog = hearingLog.slice(0, 80);
  }

  await chrome.storage.local.set({ [HEARING_LOG_KEY]: hearingLog });
  renderHearingFeed();

  // Direct English term matching
  await addDetectedTermsFromEnglish(cleanLine, timestampSeconds, videoId);

  // Translation pipeline (for non-English videos or explicit source language)
  const selectedLang = elements.sourceLangSelect.value || 'auto';
  const trackLang = meta.languageCode || '';
  const needsTranslation =
    Boolean(meta.translatedEn) || shouldTranslateText(cleanLine, trackLang, selectedLang);

  if (!needsTranslation) return;

  let englishText = meta.translatedEn || '';
  let detectedLang = trackLang || selectedLang;

  if (!englishText) {
    const sl = selectedLang !== 'auto' ? selectedLang : (trackLang || 'auto');
    const translated = await translateToEnglish(cleanLine, sl);
    if (!translated) return;
    englishText = translated.englishText;
    detectedLang = translated.detectedLang;
  }

  if (!englishText || normalizeForMatch(englishText) === normalizeForMatch(cleanLine)) {
    return;
  }

  const enMatchResult = findMatchingTermsWithSpans(englishText);

  if (translateLog.length > 0 && cleanLine.startsWith(translateLog[0].originalText.slice(0, 18))) {
    translateLog[0] = {
      originalText: cleanLine,
      englishText,
      detectedLang,
      timestampSeconds,
      matchPhrases: enMatchResult.matchPhrases
    };
  } else {
    translateLog.unshift({
      originalText: cleanLine,
      englishText,
      detectedLang,
      timestampSeconds,
      matchPhrases: enMatchResult.matchPhrases
    });
    translateLog = translateLog.slice(0, 80);
  }

  await chrome.storage.local.set({ [TRANSLATE_LOG_KEY]: translateLog });
  renderTranslateFeed();

  // Automatically add any hard terms found in the translated English into Word & Meaning
  await addDetectedTermsFromEnglish(englishText, timestampSeconds, videoId);
}

function getMicRecognitionLang() {
  const sel = elements.sourceLangSelect.value;
  const map = {
    auto: 'en-US',
    hi: 'hi-IN',
    es: 'es-ES',
    fr: 'fr-FR',
    de: 'de-DE',
    ja: 'ja-JP',
    ko: 'ko-KR',
    ar: 'ar-SA',
    pt: 'pt-BR',
    ru: 'ru-RU',
    'zh-CN': 'zh-CN',
    ta: 'ta-IN',
    te: 'te-IN',
    bn: 'bn-IN',
    it: 'it-IT'
  };
  return map[sel] || 'en-US';
}

function startMicRecognition() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    setStatus('error', 'Mic speech API unavailable');
    return false;
  }

  speechRecognition = new SpeechRec();
  speechRecognition.continuous = true;
  speechRecognition.interimResults = true;
  speechRecognition.lang = getMicRecognitionLang();

  speechRecognition.onresult = (event) => {
    let latestTranscript = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      latestTranscript += event.results[i][0].transcript + ' ';
    }
    processSpokenText(latestTranscript.trim(), 0, 'mic', {
      languageCode: elements.sourceLangSelect.value
    });
  };

  speechRecognition.onerror = (event) => {
    setStatus('error', `Mic error: ${event.error}`);
  };

  speechRecognition.onend = () => {
    if (isListening && useMicMode) {
      try {
        speechRecognition.start();
      } catch {
        // Ignore restart race
      }
    }
  };

  speechRecognition.start();
  return true;
}

function stopMicRecognition() {
  if (speechRecognition) {
    try {
      speechRecognition.onend = null;
      speechRecognition.stop();
    } catch {
      // Ignore
    }
    speechRecognition = null;
  }
}

async function startListening() {
  try {
    elements.toggleListenLabel.textContent = 'Starting...';
    if (useMicMode) {
      const started = startMicRecognition();
      if (started) {
        isListening = true;
        recentSpeechBuffer = '';
        recentTranslatedBuffer = '';
        setStatus('active', 'Listening (Mic)');
        elements.videoTitleText.textContent = 'Listening via Microphone';
      }
      updateListenButtonUI();
      return;
    }

    const res = await chrome.runtime.sendMessage({ type: 'START_LISTENING' });
    if (!res || !res.ok) {
      isListening = false;
      setStatus('error', 'YouTube tab needed');
      elements.videoTitleText.textContent = res?.error || 'Open a YouTube video tab first.';
      updateListenButtonUI();
      return;
    }

    isListening = true;
    recentSpeechBuffer = '';
    recentTranslatedBuffer = '';
    const state = res.state || {};
    elements.videoTitleText.textContent = state.videoTitle || 'YouTube Video';
    setStatus('active', state.captionsEnabled ? 'Listening (Captions)' : 'Listening (YouTube)');
    updateListenButtonUI();
  } catch (err) {
    isListening = false;
    setStatus('error', 'Could not start');
    elements.videoTitleText.textContent = err?.message || 'Refresh the YouTube tab and try again.';
    updateListenButtonUI();
  }
}

async function stopListening() {
  try {
    stopMicRecognition();
    await chrome.runtime.sendMessage({ type: 'STOP_LISTENING' });
  } catch {
    // Ignore errors when stopping
  }
  isListening = false;
  setStatus('idle', 'Idle');
  updateListenButtonUI();
}

async function refreshTabStatus() {
  if (useMicMode) return;
  const res = await chrome.runtime.sendMessage({ type: 'GET_TAB_STATE' });
  if (!res || !res.ok) {
    elements.videoTitleText.textContent = res?.error || 'Open a YouTube podcast tab';
    if (!isListening) setStatus('idle', 'Idle');
    return;
  }
  const state = res.state || {};
  elements.videoTitleText.textContent = state.videoTitle || 'YouTube';
  isListening = Boolean(state.isListening);
  updateListenButtonUI();
  if (isListening) {
    setStatus('active', 'Listening (Captions)');
  } else {
    setStatus('idle', 'Ready on YouTube');
  }
}

function switchTab(tabName) {
  const isHearing = tabName === 'hearing';
  const isTranslate = tabName === 'translate';
  const isMeaning = tabName === 'meaning';

  elements.tabHearingBtn.classList.toggle('active', isHearing);
  elements.tabTranslateBtn.classList.toggle('active', isTranslate);
  elements.tabMeaningBtn.classList.toggle('active', isMeaning);

  elements.tabHearingBtn.setAttribute('aria-selected', String(isHearing));
  elements.tabTranslateBtn.setAttribute('aria-selected', String(isTranslate));
  elements.tabMeaningBtn.setAttribute('aria-selected', String(isMeaning));

  elements.hearingView.classList.toggle('active', isHearing);
  elements.translateView.classList.toggle('active', isTranslate);
  elements.meaningView.classList.toggle('active', isMeaning);
}

async function init() {
  try {
    const url = chrome.runtime.getURL('dictionary/terms.json');
    const resp = await fetch(url);
    dictionary = await resp.json();
  } catch (err) {
    console.error('Failed to load dictionary/terms.json:', err);
    dictionary = [];
  }

  try {
    const stored = await chrome.storage.local.get([
      CUSTOM_TERMS_KEY,
      LIVE_HISTORY_KEY,
      HEARING_LOG_KEY,
      TRANSLATE_LOG_KEY,
      SOURCE_LANG_KEY
    ]);
    customTerms = Array.isArray(stored[CUSTOM_TERMS_KEY]) ? stored[CUSTOM_TERMS_KEY] : [];
    liveDetections = Array.isArray(stored[LIVE_HISTORY_KEY]) ? stored[LIVE_HISTORY_KEY] : [];
    hearingLog = Array.isArray(stored[HEARING_LOG_KEY]) ? stored[HEARING_LOG_KEY] : [];
    translateLog = Array.isArray(stored[TRANSLATE_LOG_KEY]) ? stored[TRANSLATE_LOG_KEY] : [];
    if (stored[SOURCE_LANG_KEY]) {
      elements.sourceLangSelect.value = stored[SOURCE_LANG_KEY];
    }

    populateCategoryFilter();
    renderHearingFeed();
    renderTranslateFeed();
    renderMeaningList();
    await refreshTabStatus();
  } catch (err) {
    console.error('Pod Help init error:', err);
    setStatus('error', 'Ready (Refresh YouTube)');
  }
}

// Event Listeners
elements.toggleListenBtn.addEventListener('click', async () => {
  if (isListening) {
    await stopListening();
  } else {
    await startListening();
  }
});

elements.micToggleBtn.addEventListener('click', async () => {
  if (isListening) {
    await stopListening();
  }
  useMicMode = !useMicMode;
  elements.micToggleBtn.classList.toggle('active', useMicMode);
  elements.micToggleBtn.textContent = useMicMode ? 'Mic Mode: On' : 'Mic Mode: Off';
  if (!useMicMode) {
    await refreshTabStatus();
  } else {
    setStatus('idle', 'Mic Ready');
    elements.videoTitleText.textContent = 'Click Start Listening to use Microphone';
  }
});

elements.tabHearingBtn.addEventListener('click', () => switchTab('hearing'));
elements.tabTranslateBtn.addEventListener('click', () => switchTab('translate'));
elements.tabMeaningBtn.addEventListener('click', () => switchTab('meaning'));

elements.sourceLangSelect.addEventListener('change', async () => {
  await chrome.storage.local.set({ [SOURCE_LANG_KEY]: elements.sourceLangSelect.value });
});

elements.clearHearingBtn.addEventListener('click', async () => {
  hearingLog = [];
  recentSpeechBuffer = '';
  await chrome.storage.local.set({ [HEARING_LOG_KEY]: [] });
  renderHearingFeed();
});

elements.clearTranslateBtn.addEventListener('click', async () => {
  translateLog = [];
  recentTranslatedBuffer = '';
  await chrome.storage.local.set({ [TRANSLATE_LOG_KEY]: [] });
  renderTranslateFeed();
});

elements.clearDetectedBtn.addEventListener('click', async () => {
  liveDetections = [];
  focusedTermName = null;
  recentTermTimestamps.clear();
  await chrome.storage.local.set({ [LIVE_HISTORY_KEY]: [] });
  populateCategoryFilter();
  renderMeaningList();
});

elements.dictSearchInput.addEventListener('input', () => {
  focusedTermName = null;
  renderMeaningList();
});
elements.categoryFilter.addEventListener('change', () => {
  focusedTermName = null;
  renderMeaningList();
});

elements.showAddTermBtn.addEventListener('click', () => {
  elements.addTermForm.classList.toggle('hidden');
});

elements.cancelAddTermBtn.addEventListener('click', () => {
  elements.addTermForm.classList.add('hidden');
  elements.addTermForm.reset();
});

elements.addTermForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const term = elements.newTermInput.value.trim();
  const category = elements.newCategoryInput.value.trim() || 'Custom';
  const meaning = elements.newMeaningInput.value.trim();
  const example = elements.newExampleInput.value.trim();

  if (!term || !meaning) return;

  const entry = {
    term,
    aliases: [term.toLowerCase()],
    category,
    meaning,
    example
  };

  customTerms.unshift(entry);
  await chrome.storage.local.set({ [CUSTOM_TERMS_KEY]: customTerms });

  populateCategoryFilter();
  elements.categoryFilter.value = 'ALL';
  renderMeaningList();
  elements.addTermForm.reset();
  elements.newCategoryInput.value = 'Custom';
  elements.addTermForm.classList.add('hidden');
});

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'CAPTION_TEXT' && !useMicMode) {
    if (message.videoTitle) {
      elements.videoTitleText.textContent = message.videoTitle;
    }
    if (isListening) {
      const label = message.source === 'timedtext' ? 'Listening (TimedText)' : 'Listening (Captions)';
      setStatus('active', label);
    }
    processSpokenText(message.text, message.timestampSeconds, message.videoId, {
      translatedEn: message.translatedEn,
      languageCode: message.languageCode
    });
  } else if (message.type === 'VIDEO_CHANGED' && message.state) {
    recentSpeechBuffer = '';
    recentTranslatedBuffer = '';
    elements.videoTitleText.textContent = message.state.videoTitle || 'YouTube Video';
  }
});

init();
