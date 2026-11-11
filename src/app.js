const audio = document.querySelector("#audio");
const back = document.querySelector("#back");
const cover = document.querySelector("#cover");
const currentTime = document.querySelector("#current-time");
const duration = document.querySelector("#duration");
const forward = document.querySelector("#forward");
const license = document.querySelector("#book-license");
const play = document.querySelector("#play");
const playbackRate = document.querySelector("#playback-rate");
const releaseAudio = document.querySelector("#release-audio");
const scrub = document.querySelector("#scrub");
const segments = document.querySelector("#segments");
const title = document.querySelector("#book-title");
const author = document.querySelector("#book-author");
const bookSelect = document.querySelector("#book-select");
const bookPicker = document.querySelector("#book-picker");
const buildTag = document.querySelector("#build-tag");
const pageTools = document.querySelector("#page-tools");
const pageSelect = document.querySelector("#page-select");
const pageStatus = document.querySelector("#page-status");
const prevPage = document.querySelector("#prev-page");
const nextPage = document.querySelector("#next-page");
const prevSentence = document.querySelector("#prev-sentence");
const nextSentence = document.querySelector("#next-sentence");
const rateDown = document.querySelector("#rate-down");
const rateUp = document.querySelector("#rate-up");
const shortcutHelp = document.querySelector("#shortcut-help");
const shortcutHelpButton = document.querySelector("#shortcut-help-button");

const RATE_STEP = 0.1;
const MIN_RATE = 0.1;
const MAX_RATE = 2;
const DEFAULT_RATE = 1;
const SEEK_STEP_SEC = 10;
const VOLUME_STEP = 0.1;
const AUDIO_CHUNK_TOLERANCE_SEC = 0.05;
const PLAYBACK_RATE_STORAGE_KEY = "adiob.playbackRate";
const TIMESTAMP_PARAM = "t";
const TIMESTAMP_ALIAS_PARAM = "timestamp";
const AUTO_SCROLL_PAUSE_MS = 15000;
const AUTO_SCROLL_THROTTLE_MS = 900;
const PROGRAMMATIC_SCROLL_GRACE_MS = 700;
const MOBILE_MEDIA_QUERY = "(max-width: 760px)";
const AUDIO_MEDIA_TYPES = new Map([
  [".aac", "audio/aac"],
  [".m4a", "audio/mp4"],
  [".mp3", "audio/mpeg"],
  [".mp4", "audio/mp4"],
  [".wav", "audio/wav"],
]);

let book = null;
let catalog = null;
let activeId = "";
let activePage = null;
let activePageIndex = 0;
let pendingSeekSec = null;
let currentManifest = "";
let restoringProgress = false;
let renderSeq = 0;
let pageSeq = 0;
let pageLoad = null;
let activeAudioChunkIndex = -1;
let audioUnavailable = false;
let resumeAudioAfterLoad = false;
let speechUtterance = null;
let speechProgressTimer = null;
let speechPlaying = false;
let speechSeq = 0;
let scrubDragging = false;
let scrubDragStartSec = null;
let scrubPointerId = null;
let scrubTouchActive = false;
let scrubPreviewSeq = 0;
let lastUrlTimestampSec = null;
let lastCommittedProgressSec = 0;
let autoScrollPausedUntilMs = 0;
let programmaticScrollUntilMs = 0;
let lastAutoScrollId = "";
let lastAutoScrollMs = 0;
let lastWindowScrollY = window.scrollY;
let lastSegmentsScrollTop = 0;
let lastTouchY = null;

function renderBuildTag() {
  const build = buildTag?.dataset.build;
  if (!build) {
    return;
  }
  const isLocal = ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname);
  buildTag.textContent = `${isLocal ? "localhost" : "source"} ${build}`;
}

function rateValue(rate) {
  return rate.toFixed(1);
}

function rateLabel(rate) {
  return `${rateValue(rate).replace(/\.0$/, "")}x`;
}

function renderPlaybackRates() {
  const savedRate = savedPlaybackRate();
  const options = [];
  for (let rate = MIN_RATE; rate <= MAX_RATE + RATE_STEP / 2; rate += RATE_STEP) {
    const value = Number(rate.toFixed(1));
    const option = document.createElement("option");
    option.value = rateValue(value);
    option.textContent = rateLabel(value);
    option.selected = value === savedRate;
    options.push(option);
  }
  playbackRate.replaceChildren(...options);
}

function savedPlaybackRate() {
  try {
    const rate = Number(window.localStorage.getItem(PLAYBACK_RATE_STORAGE_KEY));
    if (Number.isFinite(rate) && rate >= MIN_RATE && rate <= MAX_RATE) {
      return Number(rate.toFixed(1));
    }
  } catch {
    return DEFAULT_RATE;
  }
  return DEFAULT_RATE;
}

function savePlaybackRate(rate) {
  try {
    window.localStorage.setItem(PLAYBACK_RATE_STORAGE_KEY, rateValue(rate));
  } catch {
    return;
  }
}

async function loadJson(path) {
  const response = await fetch(path);
  if (!response.ok) {
    return { error: `could not load ${path}` };
  }
  return { value: await response.json() };
}

function catalogPath() {
  return document.body.dataset.catalog || "data/books.json";
}

function requestedManifest() {
  const manifest = new URLSearchParams(window.location.search).get("manifest");
  if (!manifest) {
    return { value: null };
  }
  const parts = manifest.split("/");
  if (
    !manifest.startsWith("local/") ||
    manifest.includes(":") ||
    manifest.includes("?") ||
    manifest.includes("#") ||
    manifest.includes("\\") ||
    parts.some((part) => part === "" || part === "." || part === "..") ||
    !manifest.endsWith(".json")
  ) {
    return { error: "manifest must be a relative local JSON path" };
  }
  return { value: manifest };
}

function requestedBook() {
  return new URLSearchParams(window.location.search).get("book");
}

function parseTimestampSec(value) {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  const parts = trimmed.split(":").map(Number);
  if (parts.length === 2 && parts.every(Number.isFinite)) {
    return Math.max(0, parts[0] * 60 + parts[1]);
  }
  const seconds = Number(trimmed);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

function requestedTimestampSec() {
  const params = new URLSearchParams(window.location.search);
  return parseTimestampSec(
    params.get(TIMESTAMP_PARAM) ?? params.get(TIMESTAMP_ALIAS_PARAM),
  );
}

function urlTimestampValue(valueSec) {
  return String(Number(Math.max(0, valueSec).toFixed(3)));
}

function timestampUrl(valueSec) {
  const url = new URL(window.location.href);
  url.searchParams.set(TIMESTAMP_PARAM, urlTimestampValue(valueSec));
  url.searchParams.delete(TIMESTAMP_ALIAS_PARAM);
  return url;
}

function replaceTimestampUrl(valueSec, force = false) {
  if (!Number.isFinite(valueSec)) {
    return;
  }
  const nextSec = Math.max(0, valueSec);
  if (!force && lastUrlTimestampSec !== null && Math.abs(nextSec - lastUrlTimestampSec) < 1) {
    return;
  }
  const url = timestampUrl(nextSec);
  if (url.href === window.location.href) {
    lastUrlTimestampSec = nextSec;
    return;
  }
  window.history.replaceState({ timestampSec: nextSec }, "", url);
  lastUrlTimestampSec = nextSec;
}

function pushTimestampUrl(valueSec) {
  if (!Number.isFinite(valueSec)) {
    return;
  }
  const nextSec = Math.max(0, valueSec);
  window.history.pushState({ timestampSec: nextSec }, "", timestampUrl(nextSec));
  lastUrlTimestampSec = nextSec;
}

function rootPath(path) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/")) {
    return path;
  }
  if (path.startsWith("../") || path.startsWith("./")) {
    return path;
  }
  return `../${path}`;
}

function assetPath(path, manifestPath = currentManifest) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/")) {
    return path;
  }
  if (path.startsWith("local/") || path.startsWith("media/")) {
    return rootPath(path);
  }
  if (!manifestPath) {
    return rootPath(path);
  }
  return new URL(path, new URL(manifestPath, window.location.href)).href;
}

function audioMediaType(path) {
  const pathname = new URL(path, window.location.href).pathname.toLowerCase();
  const dot = pathname.lastIndexOf(".");
  return dot >= 0 ? AUDIO_MEDIA_TYPES.get(pathname.slice(dot)) : undefined;
}

function loadAudioSource(path) {
  const source = document.createElement("source");
  source.src = path;
  const type = audioMediaType(path);
  if (type) {
    source.type = type;
  }
  source.addEventListener("error", () => {
    if (audio.dataset.src === path) {
      handleAudioError();
    }
  });
  audio.replaceChildren(source);
  audio.removeAttribute("src");
  audio.dataset.src = path;
  audio.load();
}

function clearAudioSource() {
  audio.replaceChildren();
  audio.removeAttribute("src");
  delete audio.dataset.src;
  audio.load();
}

function normalizeSegment(segment, index) {
  if (!segment || typeof segment !== "object") {
    return { error: "manifest segment is not an object" };
  }
  const startSec = Number(segment.startSec);
  const endSec = Number(segment.endSec);
  const text = String(segment.text ?? "").trim();
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec < startSec) {
    return { error: "manifest segment has invalid timing" };
  }
  if (!text) {
    return { error: "manifest segment is missing text" };
  }
  return {
    value: {
      id: String(segment.id ?? `s${String(index + 1).padStart(3, "0")}`),
      startSec,
      endSec,
      text,
    },
  };
}

function normalizeSegments(rawSegments, startIndex = 0) {
  if (!Array.isArray(rawSegments) || !rawSegments.length) {
    return { error: "manifest has no segments" };
  }
  const nextSegments = [];
  for (const [index, segment] of rawSegments.entries()) {
    const result = normalizeSegment(segment, startIndex + index);
    if (result.error) {
      return result;
    }
    nextSegments.push(result.value);
  }
  return { value: nextSegments };
}

function normalizePage(page, index) {
  if (!page || typeof page !== "object") {
    return { error: "manifest page is not an object" };
  }
  const startSec = Number(page.startSec ?? 0);
  const endSec = Number(page.endSec ?? startSec);
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec < startSec) {
    return { error: "manifest page has invalid timing" };
  }
  return {
    value: {
      id: String(page.id ?? `p${String(index + 1).padStart(3, "0")}`),
      title: String(page.title ?? `Page ${index + 1}`),
      path: typeof page.path === "string" ? page.path : "",
      startSec,
      endSec,
      count: Number(page.count ?? 0),
      segments: Array.isArray(page.segments) ? page.segments : null,
    },
  };
}

function normalizePages(nextBook) {
  if (Array.isArray(nextBook.pages) && nextBook.pages.length) {
    const pages = [];
    for (const [index, page] of nextBook.pages.entries()) {
      const result = normalizePage(page, index);
      if (result.error) {
        return result;
      }
      pages.push(result.value);
    }
    return { value: pages };
  }
  if (Array.isArray(nextBook.segmentChunks) && nextBook.segmentChunks.length) {
    const pages = [];
    for (const [index, chunk] of nextBook.segmentChunks.entries()) {
      const result = normalizePage(
        {
          ...chunk,
          title: chunk.title ?? `Page ${index + 1}`,
        },
        index,
      );
      if (result.error) {
        return result;
      }
      pages.push(result.value);
    }
    return { value: pages };
  }
  if (Array.isArray(nextBook.segments)) {
    const normalized = normalizeSegments(nextBook.segments);
    if (normalized.error) {
      return normalized;
    }
    const first = normalized.value[0];
    const last = normalized.value.at(-1);
    return {
      value: [
        {
          id: "p001",
          title: "Page 1",
          path: "",
          startSec: first.startSec,
          endSec: last.endSec,
          count: normalized.value.length,
          segments: normalized.value,
        },
      ],
    };
  }
  return { error: "manifest has no page data" };
}

function normalizeAudioChunks(rawChunks) {
  if (rawChunks === undefined) {
    return { value: [] };
  }
  if (!Array.isArray(rawChunks) || !rawChunks.length) {
    return { error: "manifest audioChunks must be a non-empty list" };
  }
  const chunks = [];
  let previousEndSec = 0;
  for (const [index, chunk] of rawChunks.entries()) {
    if (!chunk || typeof chunk !== "object") {
      return { error: "manifest audio chunk is not an object" };
    }
    const path = typeof chunk.path === "string" ? chunk.path : "";
    const startSec = Number(chunk.startSec);
    const endSec = Number(chunk.endSec);
    if (!path) {
      return { error: "manifest audio chunk is missing path" };
    }
    if (
      !Number.isFinite(startSec) ||
      !Number.isFinite(endSec) ||
      Math.abs(startSec - previousEndSec) > AUDIO_CHUNK_TOLERANCE_SEC ||
      endSec <= startSec
    ) {
      return { error: "manifest audio chunk has invalid timing" };
    }
    chunks.push({
      id: String(chunk.id ?? `chunk-${String(index + 1).padStart(3, "0")}`),
      path,
      startSec,
      endSec,
    });
    previousEndSec = endSec;
  }
  return { value: chunks };
}

async function loadPageSegments(page, manifestPath) {
  if (Array.isArray(page.segments)) {
    return normalizeSegments(page.segments);
  }
  if (!page.path) {
    return { error: "page is missing a segment path" };
  }
  const result = await loadJson(assetPath(page.path, manifestPath));
  if (result.error) {
    return result;
  }
  const rawSegments = Array.isArray(result.value)
    ? result.value
    : result.value?.segments;
  return normalizeSegments(rawSegments);
}

async function loadBook() {
  const requested = requestedManifest();
  if (requested.error) {
    return requested;
  }
  if (requested.value) {
    bookPicker.hidden = true;
    currentManifest = rootPath(requested.value);
    return loadJson(currentManifest);
  }
  const indexResult = await loadJson(catalogPath());
  if (indexResult.error) {
    return indexResult;
  }
  catalog = indexResult.value;
  renderBookSelect(catalog.books);
  const selectedId = requestedBook() || catalog.defaultBook;
  const item = catalog.books.find((entry) => entry.id === selectedId);
  if (!item) {
    return { error: "selected book is missing" };
  }
  bookSelect.value = item.id;
  currentManifest = item.manifest;
  return loadJson(item.manifest);
}

function renderBookSelect(books) {
  bookSelect.replaceChildren(
    ...books.map((entry) => {
      const option = document.createElement("option");
      option.value = entry.id;
      option.textContent = entry.title || entry.id;
      return option;
    }),
  );
  bookPicker.hidden = false;
}

function renderError(message) {
  title.textContent = "adiob";
  license.hidden = true;
  pageTools.hidden = true;
  segments.replaceChildren();
  const error = document.createElement("p");
  error.className = "load-error";
  error.textContent = message;
  segments.append(error);
}

function progressStorageKey(nextBook = book) {
  const id = nextBook?.id || currentManifest || "unknown";
  return `adiob.progress.${id}`;
}

function savedProgressSec(nextBook) {
  try {
    const value = Number(window.localStorage.getItem(progressStorageKey(nextBook)));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function restoredProgressSec(nextBook) {
  const timestampSec = requestedTimestampSec();
  return timestampSec === null ? savedProgressSec(nextBook) : timestampSec;
}

function saveProgressSec(valueSec, explicit = false) {
  if (!book || !Number.isFinite(valueSec)) {
    return;
  }
  if (restoringProgress && valueSec <= 0 && !explicit) {
    return;
  }
  try {
    window.localStorage.setItem(progressStorageKey(), String(Math.max(0, valueSec)));
  } catch {
    return;
  }
}

async function renderBook(nextBook, manifestPath = currentManifest) {
  if (manifestPath !== currentManifest) {
    return;
  }
  stopSpeech(false);
  audio.pause();
  setPlaying(false);
  const renderId = ++renderSeq;
  pageSeq += 1;
  pageLoad = null;
  const pageResult = normalizePages(nextBook);
  const chunkResult = normalizeAudioChunks(nextBook.audioChunks);
  if (renderId !== renderSeq || manifestPath !== currentManifest) {
    return;
  }
  if (pageResult.error) {
    renderError(pageResult.error);
    return;
  }
  const audioChunks = chunkResult.error ? [] : chunkResult.value;
  const manifestDurationSec = Number(nextBook.durationSec);
  const inferredDurationSec =
    audioChunks.at(-1)?.endSec ?? pageResult.value.at(-1)?.endSec ?? 0;
  book = {
    ...nextBook,
    pages: pageResult.value,
    audioChunks,
    declaredAudio: Boolean(
      audioChunks.length || nextBook.releaseAudio?.url || nextBook.audio,
    ),
    durationSec: Number.isFinite(manifestDurationSec)
      ? manifestDurationSec
      : inferredDurationSec,
  };
  activePage = null;
  activePageIndex = 0;
  activeAudioChunkIndex = -1;
  audioUnavailable = false;
  lastAutoScrollId = "";
  lastAutoScrollMs = 0;
  resumeAudioAfterLoad = false;
  const restoredSec = Math.min(restoredProgressSec(book), Number(book.durationSec) || 0);
  restoringProgress = restoredSec > 0;
  pendingSeekSec = restoredSec > 0 ? restoredSec : null;
  document.title = `${book.title} | adiob`;
  title.textContent = book.title;
  author.textContent = book.author;
  const bookLicense = String(book.license ?? "").trim();
  license.textContent = bookLicense;
  license.hidden = !bookLicense;
  cover.src = assetPath(book.cover, manifestPath);
  cover.alt = `${book.title} cover`;
  audio.dataset.releaseFallbackUsed = "0";
  if (prefersSpeechPlayback()) {
    clearAudioSource();
  } else if (hasChunkedAudio()) {
    loadAudioChunk(audioChunkIndexAt(restoredSec));
  } else if (hasAudio()) {
    loadAudioSource(assetPath(book.releaseAudio?.url || book.audio, manifestPath));
  } else {
    clearAudioSource();
  }
  setPlaybackRate();
  renderReleaseAudio(book.releaseAudio, manifestPath);
  scrub.max = String(book.durationSec);
  duration.textContent = fmtTime(book.durationSec);
  activeId = "";
  renderPageSelect();
  setAudioControls();
  const switched = await switchPage(pageIndexAt(restoredSec), { updateSec: restoredSec });
  if (switched && renderId === renderSeq && manifestPath === currentManifest) {
    replaceTimestampUrl(restoredSec, true);
  }
}

function renderReleaseAudio(track, manifestPath) {
  if (!track?.url) {
    releaseAudio.hidden = true;
    releaseAudio.removeAttribute("href");
    return;
  }
  releaseAudio.hidden = false;
  releaseAudio.href = assetPath(track.url, manifestPath);
  releaseAudio.textContent = track.asset ? `Release audio: ${track.asset}` : "Release audio";
}

function hasChunkedAudio() {
  return Boolean(book?.audioChunks?.length);
}

function hasFallbackAudio() {
  return Boolean(book && (book.releaseAudio?.url || book.audio));
}

function hasDeclaredAudio() {
  return Boolean(book?.declaredAudio);
}

function hasAudio() {
  return Boolean(!audioUnavailable && (hasChunkedAudio() || hasFallbackAudio()));
}

function canUseSpeechFallback() {
  return Boolean(
      book &&
      book.catalogOnly !== true &&
      book.localOnly !== true &&
      book.speechFallback !== false,
  );
}

function hasSpeech() {
  return Boolean(
    book &&
      "speechSynthesis" in window &&
      canUseSpeechFallback() &&
      !hasDeclaredAudio(),
  );
}

function prefersSpeechPlayback() {
  return hasSpeech();
}

function canPlay() {
  return hasAudio() || hasSpeech();
}

function setAudioControls() {
  const disabled = !canPlay();
  play.disabled = disabled;
  if (disabled) {
    setPlaying(false);
  }
}

function isPlaybackActive() {
  return speechPlaying || (hasAudio() && !audio.paused && !audio.ended);
}

function isMobileLayout() {
  return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

function markProgrammaticScroll() {
  programmaticScrollUntilMs = window.performance.now() + PROGRAMMATIC_SCROLL_GRACE_MS;
}

function revealMobileControls() {
  if (!isMobileLayout()) {
    return;
  }
  markProgrammaticScroll();
  play.scrollIntoView({ block: "center", behavior: "auto" });
}

function pauseAutoScrollForHumanInput(deltaY = 0, options = {}) {
  const nowMs = window.performance.now();
  if (options.ignoreProgrammatic && nowMs < programmaticScrollUntilMs) {
    return;
  }
  autoScrollPausedUntilMs = nowMs + AUTO_SCROLL_PAUSE_MS;
  if (deltaY < 0 && isPlaybackActive()) {
    revealMobileControls();
  }
}

function canAutoScrollTranscript(nowMs = window.performance.now()) {
  return isPlaybackActive() && !scrubDragging && nowMs >= autoScrollPausedUntilMs;
}

function autoScrollActiveSegment(active) {
  if (!active) {
    return;
  }
  const nowMs = window.performance.now();
  if (!canAutoScrollTranscript(nowMs)) {
    return;
  }
  if (
    active.dataset.id === lastAutoScrollId &&
    nowMs - lastAutoScrollMs < AUTO_SCROLL_THROTTLE_MS
  ) {
    return;
  }
  lastAutoScrollId = active.dataset.id || "";
  lastAutoScrollMs = nowMs;
  markProgrammaticScroll();
  active.scrollIntoView({
    block: isMobileLayout() ? "center" : "nearest",
    inline: "nearest",
    behavior: "auto",
  });
}

function audioChunkIndexAt(valueSec) {
  const chunks = book?.audioChunks ?? [];
  if (!chunks.length) {
    return -1;
  }
  if (valueSec >= chunks.at(-1).endSec - AUDIO_CHUNK_TOLERANCE_SEC) {
    return chunks.length - 1;
  }
  const index = chunks.findIndex(
    (chunk) =>
      valueSec >= chunk.startSec - AUDIO_CHUNK_TOLERANCE_SEC &&
      valueSec < chunk.endSec,
  );
  if (index >= 0) {
    return index;
  }
  return valueSec >= chunks.at(-1).endSec ? chunks.length - 1 : 0;
}

function activeAudioChunk() {
  if (!hasChunkedAudio() || activeAudioChunkIndex < 0) {
    return null;
  }
  return book.audioChunks[activeAudioChunkIndex] ?? null;
}

function audioGlobalTime() {
  const chunk = activeAudioChunk();
  if (chunk) {
    return Math.min(chunk.endSec, chunk.startSec + audio.currentTime);
  }
  return audio.currentTime;
}

function loadAudioChunk(index, playAfterLoad = false) {
  const chunks = book?.audioChunks ?? [];
  if (!chunks.length) {
    return false;
  }
  const nextIndex = Math.min(Math.max(0, index), chunks.length - 1);
  const chunk = chunks[nextIndex];
  const nextSrc = assetPath(chunk.path);
  resumeAudioAfterLoad = playAfterLoad;
  if (activeAudioChunkIndex === nextIndex && audio.dataset.src === nextSrc) {
    if (playAfterLoad && audio.readyState >= 1) {
      void audio.play();
    }
    return true;
  }
  activeAudioChunkIndex = nextIndex;
  loadAudioSource(nextSrc);
  setPlaybackRate();
  return true;
}

function applyPendingAudioSeek(maxSec = maxPlaybackSec()) {
  if (pendingSeekSec === null || !hasAudio() || audio.readyState < 1) {
    return false;
  }
  const targetSec = Math.min(Math.max(0, pendingSeekSec), maxSec);
  const chunk = activeAudioChunk();
  if (chunk && (targetSec < chunk.startSec || targetSec > chunk.endSec)) {
    return false;
  }
  const targetAudioSec = chunk ? targetSec - chunk.startSec : targetSec;
  try {
    audio.currentTime = Math.max(0, targetAudioSec);
    pendingSeekSec = null;
    restoringProgress = false;
    return true;
  } catch {
    return false;
  }
}

function currentPlaybackSec() {
  const scrubSec = Number(scrub.value);
  if (pendingSeekSec !== null) {
    return pendingSeekSec;
  }
  if (speechPlaying) {
    return Number.isFinite(scrubSec) ? scrubSec : 0;
  }
  if (hasAudio() && audio.readyState >= 1 && Number.isFinite(audio.currentTime)) {
    return audioGlobalTime();
  }
  return Number.isFinite(scrubSec) ? scrubSec : 0;
}

function fallbackFromChunkError() {
  if (!hasChunkedAudio()) {
    return false;
  }
  const targetSec = currentPlaybackSec();
  book.audioChunks = [];
  activeAudioChunkIndex = -1;
  resumeAudioAfterLoad = false;
  pendingSeekSec = targetSec;
  if (hasFallbackAudio()) {
    loadAudioSource(assetPath(book.releaseAudio?.url || book.audio));
    setPlaybackRate();
  } else {
    clearAudioSource();
    pendingSeekSec = null;
    updateProgress(targetSec);
  }
  if (!speechPlaying) {
    setPlaying(false);
  }
  setAudioControls();
  return true;
}

function disableBrokenAudioFallback(valueSec = currentPlaybackSec()) {
  if (!book) {
    return;
  }
  audioUnavailable = true;
  book.audioChunks = [];
  activeAudioChunkIndex = -1;
  resumeAudioAfterLoad = false;
  pendingSeekSec = null;
  clearAudioSource();
  updateProgress(valueSec);
  if (!speechPlaying) {
    setPlaying(false);
  }
  setAudioControls();
}

function handleAudioError() {
  if (prefersSpeechPlayback()) {
    if (!speechPlaying) {
      disableBrokenAudioFallback();
    }
    return;
  }
  if (fallbackFromChunkError()) {
    return;
  }
  if (!book?.releaseAudio?.url || !book.audio || audio.dataset.releaseFallbackUsed === "1") {
    disableBrokenAudioFallback();
    return;
  }
  audio.dataset.releaseFallbackUsed = "1";
  loadAudioSource(assetPath(book.audio));
}

function stopSpeech(updateButton = true) {
  speechSeq += 1;
  speechPlaying = false;
  if (speechProgressTimer !== null) {
    window.clearInterval(speechProgressTimer);
    speechProgressTimer = null;
  }
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
  speechUtterance = null;
  if (updateButton) {
    setPlaying(false);
  }
}

function runSpeechProgress(segment) {
  const startMs = window.performance.now();
  const startSec = segment.startSec;
  const rate = Math.max(MIN_RATE, Math.min(MAX_RATE, Number(playbackRate.value) || DEFAULT_RATE));
  const durationSec = Math.max(0.25, segment.endSec - segment.startSec);
  speechProgressTimer = window.setInterval(() => {
    const elapsedSec = ((window.performance.now() - startMs) / 1000) * rate;
    const fraction = Math.min(1, elapsedSec / durationSec);
    const valueSec = startSec + durationSec * fraction;
    updateProgress(valueSec);
    saveProgressSec(valueSec);
    replaceTimestampUrl(valueSec);
  }, 250);
}

async function playSpeechFrom(valueSec) {
  if (!hasSpeech()) {
    return;
  }
  stopSpeech(false);
  const nextSpeechSeq = speechSeq;
  const switched = await ensurePageForTime(valueSec);
  if (!switched || nextSpeechSeq !== speechSeq || !hasSpeech()) {
    return;
  }
  const segment = segmentAt(valueSec) ?? activePage?.segments?.[0];
  if (!segment) {
    setPlaying(false);
    return;
  }
  const pageIndex = activePageIndex;
  const segmentIndex = activePage.segments.findIndex((item) => item.id === segment.id);
  speechPlaying = true;
  setPlaying(true);
  updateProgress(segment.startSec);
  saveProgressSec(segment.startSec, true);
  speechUtterance = new SpeechSynthesisUtterance(segment.text);
  speechUtterance.rate = Number(playbackRate.value);
  speechUtterance.onend = () => {
    if (!speechPlaying || nextSpeechSeq !== speechSeq) {
      return;
    }
    void playNextSpeechSegment(pageIndex, segmentIndex, nextSpeechSeq);
  };
  speechUtterance.onerror = () => {
    if (nextSpeechSeq === speechSeq) {
      stopSpeech(true);
    }
  };
  runSpeechProgress(segment);
  window.speechSynthesis.speak(speechUtterance);
}

async function playNextSpeechSegment(pageIndex, segmentIndex, currentSpeechSeq) {
  if (currentSpeechSeq !== speechSeq) {
    return;
  }
  if (!book?.pages?.[pageIndex] || segmentIndex < 0) {
    stopSpeech(true);
    return;
  }
  if (pageIndex !== activePageIndex) {
    const switched = await switchPage(pageIndex, { updateSec: book.pages[pageIndex].startSec });
    if (!switched || currentSpeechSeq !== speechSeq) {
      return;
    }
  }
  const pageSegments = activePage?.segments ?? [];
  if (segmentIndex < pageSegments.length - 1) {
    await playSpeechFrom(pageSegments[segmentIndex + 1].startSec);
    return;
  }
  if (pageIndex < book.pages.length - 1) {
    const nextIndex = pageIndex + 1;
    const switched = await switchPage(nextIndex, { updateSec: book.pages[nextIndex].startSec });
    if (!switched || currentSpeechSeq !== speechSeq) {
      return;
    }
    await playSpeechFrom(book.pages[nextIndex].startSec);
    return;
  }
  stopSpeech(true);
}

function renderPageSelect() {
  const pages = book?.pages ?? [];
  pageSelect.replaceChildren(
    ...pages.map((page, index) => {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = `${index + 1}. ${page.title}`;
      return option;
    }),
  );
  pageTools.hidden = pages.length <= 1;
}

function updatePageControls() {
  const pages = book?.pages ?? [];
  pageSelect.value = String(activePageIndex);
  pageStatus.textContent = `${activePageIndex + 1} / ${pages.length}`;
  prevPage.disabled = activePageIndex <= 0;
  nextPage.disabled = activePageIndex >= pages.length - 1;
}

function pageIndexAt(valueSec) {
  const pages = book?.pages ?? [];
  if (!pages.length) {
    return 0;
  }
  const index = pages.findIndex(
    (page) => valueSec >= page.startSec && valueSec < page.endSec,
  );
  if (index >= 0) {
    return index;
  }
  return valueSec >= pages.at(-1).endSec ? pages.length - 1 : 0;
}

async function switchPage(index, options = {}) {
  if (!book?.pages?.length) {
    return false;
  }
  const pages = book.pages;
  const manifestPath = currentManifest;
  const nextIndex = Math.min(Math.max(0, index), pages.length - 1);
  const nextCommitted = options.committed !== false;
  if (pageLoad?.index === nextIndex && pageLoad.manifestPath === manifestPath) {
    if (options.updateSec !== undefined) {
      pageLoad.updateSec = options.updateSec;
    }
    pageLoad.committed = nextCommitted;
    pageLoad.previewSeq = options.previewSeq;
    return pageLoad.promise;
  }
  const page = pages[nextIndex];
  const nextSeq = ++pageSeq;
  const nextLoad = {
    index: nextIndex,
    manifestPath,
    updateSec: options.updateSec,
    committed: nextCommitted,
    previewSeq: options.previewSeq,
    promise: null,
  };
  const promise = (async () => {
    const result = await loadPageSegments(page, manifestPath);
    if (nextSeq !== pageSeq || manifestPath !== currentManifest || pages !== book?.pages) {
      return false;
    }
    if (result.error) {
      renderError(result.error);
      return false;
    }
    if (nextLoad.committed === false && nextLoad.previewSeq !== scrubPreviewSeq) {
      return false;
    }
    activePageIndex = nextIndex;
    activePage = { ...page, segments: result.value };
    segments.replaceChildren(...activePage.segments.map(renderSegment));
    lastSegmentsScrollTop = segments.scrollTop;
    activeId = "";
    updatePageControls();
    updateProgress(
      nextLoad.updateSec ?? Math.max(page.startSec, Number(scrub.value) || 0),
      { committed: nextLoad.committed },
    );
    return true;
  })();
  nextLoad.promise = promise;
  pageLoad = nextLoad;
  try {
    return await promise;
  } finally {
    if (pageLoad?.promise === promise) {
      pageLoad = null;
    }
  }
}

async function ensurePageForTime(valueSec, options = {}) {
  const nextIndex = pageIndexAt(valueSec);
  if (nextIndex !== activePageIndex) {
    return switchPage(nextIndex, {
      updateSec: valueSec,
      committed: options.committed !== false,
      previewSeq: options.previewSeq,
    });
  }
  return true;
}

function renderSegment(segment, index) {
  const button = document.createElement("button");
  button.className = "segment";
  button.type = "button";
  button.dataset.id = segment.id;
  button.dataset.index = String(index);
  button.dataset.startSec = String(segment.startSec);
  const text = document.createElement("span");
  text.className = "segment-text";
  text.textContent = segment.text;
  button.append(text);
  button.addEventListener("click", (event) => {
    const targetSec = segmentClickSec(event, segment, text);
    const wasSpeechPlaying = speechPlaying;
    seekTo(targetSec, { historyCheckpointSec: lastCommittedProgressSec });
    if (prefersSpeechPlayback()) {
      if (!wasSpeechPlaying) {
        void playSpeechFrom(targetSec);
      }
      return;
    }
    if (hasAudio()) {
      void audio.play();
    }
  });
  return button;
}

function caretOffsetFromPoint(x, y, root) {
  let node = null;
  let offset = 0;
  if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(x, y);
    node = position?.offsetNode ?? null;
    offset = position?.offset ?? 0;
  } else if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(x, y);
    node = range?.startContainer ?? null;
    offset = range?.startOffset ?? 0;
  }
  if (!node || !root.contains(node)) {
    return null;
  }
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(node, offset);
  return range.toString().length;
}

function segmentClickSec(event, segment, text) {
  const length = text.textContent.length;
  const durationSec = segment.endSec - segment.startSec;
  if (length <= 0 || durationSec <= 0) {
    return segment.startSec;
  }
  const offset = caretOffsetFromPoint(event.clientX, event.clientY, text);
  if (offset === null) {
    return segment.startSec;
  }
  const fraction = Math.min(1, Math.max(0, offset / length));
  return segment.startSec + durationSec * fraction;
}

function fmtTime(valueSec) {
  const sec = Math.max(0, Math.floor(valueSec));
  const min = Math.floor(sec / 60);
  return `${min}:${String(sec % 60).padStart(2, "0")}`;
}

function segmentAt(valueSec) {
  if (!activePage?.segments?.length) {
    return null;
  }
  return (
    activePage.segments.find(
      (segment) => valueSec >= segment.startSec && valueSec < segment.endSec,
    ) ?? activePage.segments.at(-1)
  );
}

function updateProgress(valueSec, options = {}) {
  if (options.committed !== false) {
    lastCommittedProgressSec = valueSec;
  }
  scrub.value = String(valueSec);
  currentTime.textContent = fmtTime(valueSec);
  const nextSegment = segmentAt(valueSec);
  if (!nextSegment) {
    return;
  }
  if (nextSegment.id !== activeId) {
    activeId = nextSegment.id;
    for (const button of segments.querySelectorAll(".segment")) {
      const isActive = button.dataset.id === activeId;
      button.classList.toggle("active", isActive);
      button.toggleAttribute("aria-current", isActive);
    }
  }
  const active = segments.querySelector(".segment.active");
  autoScrollActiveSegment(active);
}

function maxPlaybackSec() {
  if (prefersSpeechPlayback() && Number.isFinite(book?.durationSec)) {
    return book.durationSec;
  }
  if (hasChunkedAudio()) {
    return Number.isFinite(book?.durationSec)
      ? book.durationSec
      : book.audioChunks.at(-1).endSec;
  }
  if (hasAudio() && Number.isFinite(audio.duration) && audio.duration > 0) {
    return audio.duration;
  }
  if (Number.isFinite(book?.durationSec)) {
    return book.durationSec;
  }
  return 0;
}

function seekTo(valueSec, options = {}) {
  const targetSec = Math.min(Math.max(0, valueSec), maxPlaybackSec());
  const isRestoring = restoringProgress;
  const restartSpeech = speechPlaying;
  const useSpeechTiming = prefersSpeechPlayback();
  const checkpointSec = options.historyCheckpointSec;
  const hasCheckpoint =
    options.updateUrl !== false &&
    Number.isFinite(checkpointSec) &&
    Math.abs(targetSec - checkpointSec) > 0.001;
  scrubPreviewSeq += 1;
  if (hasCheckpoint) {
    replaceTimestampUrl(checkpointSec, true);
  }
  if (restartSpeech) {
    stopSpeech(false);
  }
  pendingSeekSec = targetSec;
  void ensurePageForTime(targetSec);
  if (hasChunkedAudio() && !useSpeechTiming) {
    const chunkIndex = audioChunkIndexAt(targetSec);
    const wasPlaying = !audio.paused;
    if (chunkIndex !== activeAudioChunkIndex) {
      loadAudioChunk(chunkIndex, wasPlaying);
    }
    if (audio.readyState >= 1) {
      applyPendingAudioSeek();
    }
  } else if (hasAudio() && !useSpeechTiming && audio.readyState >= 1) {
    try {
      audio.currentTime = targetSec;
      if (!isRestoring || targetSec <= 0) {
        pendingSeekSec = null;
        restoringProgress = false;
      }
    } catch {
      pendingSeekSec = targetSec;
    }
  } else if (!hasAudio() || useSpeechTiming) {
    pendingSeekSec = null;
    restoringProgress = false;
  }
  updateProgress(targetSec);
  saveProgressSec(targetSec, true);
  if (hasCheckpoint) {
    pushTimestampUrl(targetSec);
  } else if (options.updateUrl !== false) {
    replaceTimestampUrl(targetSec, true);
  }
  if (restartSpeech) {
    void playSpeechFrom(targetSec);
  }
}

function scrubValueSec() {
  const valueSec = Number(scrub.value);
  return Number.isFinite(valueSec) ? valueSec : 0;
}

function scrubSecFromClientX(clientX) {
  const rect = scrub.getBoundingClientRect();
  if (rect.width <= 0) {
    return scrubValueSec();
  }
  const fraction = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  return fraction * maxPlaybackSec();
}

function previewScrub(valueSec) {
  const targetSec = Math.min(Math.max(0, valueSec), maxPlaybackSec());
  const previewSeq = ++scrubPreviewSeq;
  void ensurePageForTime(targetSec, { committed: false, previewSeq }).then((switched) => {
    if (switched && previewSeq === scrubPreviewSeq) {
      updateProgress(targetSec, { committed: false });
    }
  });
  updateProgress(targetSec, { committed: false });
}

function previewScrubClientX(clientX) {
  const valueSec = scrubSecFromClientX(clientX);
  scrub.value = String(valueSec);
  previewScrub(valueSec);
}

function beginScrubDrag(clientX) {
  if (!book) {
    return false;
  }
  scrubDragging = true;
  scrubDragStartSec = currentPlaybackSec();
  previewScrubClientX(clientX);
  return true;
}

function commitScrubSeek() {
  scrubTouchActive = false;
  scrubPointerId = null;
  if (!scrubDragging) {
    return;
  }
  const checkpointSec = scrubDragStartSec;
  scrubDragging = false;
  scrubDragStartSec = null;
  seekTo(scrubValueSec(), { historyCheckpointSec: checkpointSec });
}

function seekBy(deltaSec) {
  const checkpointSec = currentPlaybackSec();
  seekTo(checkpointSec + deltaSec, { historyCheckpointSec: checkpointSec });
}

function setPlaying(isPlaying) {
  play.textContent = isPlaying ? "Pause" : "Play";
  try {
    navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
  } catch {
    // media session unsupported
  }
  void syncWakeLock(isPlaying);
}

// Keep the screen on while playing, like the voice chat app.
let wakeLock = null;
let wantWakeLock = false;
async function syncWakeLock(want = wantWakeLock) {
  wantWakeLock = want;
  if (!navigator.wakeLock) {
    return;
  }
  if (!want || document.visibilityState !== "visible") {
    if (wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    }
    return;
  }
  if (wakeLock) {
    return;
  }
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => {
      wakeLock = null;
    });
  } catch {
    wakeLock = null;
  }
}
document.addEventListener("visibilitychange", () => void syncWakeLock());

// Sentence stepping. Rapid presses accumulate from the last target, since
// the playhead may not have moved yet.
const SENTENCE_RESTART_SEC = 1.5;
const SENTENCE_CHAIN_MS = 800;
let sentenceTargetSec = null;
let sentenceTargetMs = 0;
function stepSentence(direction) {
  if (!activePage?.segments?.length) {
    seekBy(direction * SEEK_STEP_SEC);
    return;
  }
  const nowMs = window.performance.now();
  const chained = sentenceTargetSec !== null && nowMs - sentenceTargetMs < SENTENCE_CHAIN_MS;
  const baseSec = chained ? sentenceTargetSec : currentPlaybackSec();
  const list = activePage.segments;
  let index = list.findLastIndex((segment) => baseSec >= segment.startSec);
  if (index < 0) {
    index = baseSec < list[0].startSec ? 0 : list.length - 1;
  }
  let targetSec;
  if (direction < 0) {
    if (baseSec >= list[index].endSec || (!chained && baseSec - list[index].startSec > SENTENCE_RESTART_SEC)) {
      targetSec = list[index].startSec;
    } else if (index > 0) {
      targetSec = list[index - 1].startSec;
    } else {
      const lastOfPrevPage = book?.pages?.[activePageIndex - 1]?.segments?.at(-1);
      const knownStart = Number(lastOfPrevPage?.startSec);
      targetSec = Number.isFinite(knownStart) ? knownStart : Math.max(0, list[0].startSec - 0.01);
    }
  } else if (index + 1 < list.length) {
    targetSec = list[index + 1].startSec;
  } else {
    targetSec = Math.max(list[index].endSec, activePage.endSec ?? 0);
  }
  sentenceTargetSec = targetSec;
  sentenceTargetMs = nowMs;
  seekTo(targetSec, { historyCheckpointSec: currentPlaybackSec() });
}

function stepPage(direction) {
  (direction < 0 ? prevPage : nextPage).click();
}

// Tap: one sentence. Hold: one page.
const HOLD_MS = 500;
function bindSentenceButton(button, direction) {
  let holdTimer = null;
  let held = false;
  button.addEventListener("pointerdown", () => {
    held = false;
    holdTimer = window.setTimeout(() => {
      held = true;
      stepPage(direction);
    }, HOLD_MS);
  });
  const cancel = () => window.clearTimeout(holdTimer);
  button.addEventListener("pointerup", cancel);
  button.addEventListener("pointerleave", cancel);
  button.addEventListener("pointercancel", cancel);
  button.addEventListener("contextmenu", (event) => event.preventDefault());
  button.addEventListener("click", () => {
    if (held) {
      held = false;
      return;
    }
    stepSentence(direction);
  });
}

function toggleShortcutHelp() {
  if (shortcutHelp.open) {
    shortcutHelp.close();
  } else {
    shortcutHelp.showModal();
  }
}

// Lock-screen and headset controls.
function setupMediaSession() {
  if (!("mediaSession" in navigator)) {
    return;
  }
  const handlers = {
    play: () => audio.paused && togglePlayback(),
    pause: () => !audio.paused && togglePlayback(),
    previoustrack: () => stepSentence(-1),
    nexttrack: () => stepSentence(1),
    seekbackward: () => seekBy(-SEEK_STEP_SEC),
    seekforward: () => seekBy(SEEK_STEP_SEC),
  };
  for (const [name, handler] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(name, handler);
    } catch {
      // action unsupported
    }
  }
}

function updateMediaMetadata() {
  if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined" || !book) {
    return;
  }
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: book.title ?? "adiob",
      artist: book.author ?? "",
      album: activePage?.title ?? "",
      artwork: cover?.src ? [{ src: cover.src }] : [],
    });
  } catch {
    // unsupported
  }
}

function setPlaybackRate(options = {}) {
  const selectedRate = Number(playbackRate.value);
  const rate =
    Number.isFinite(selectedRate) && selectedRate >= MIN_RATE && selectedRate <= MAX_RATE
      ? Number(selectedRate.toFixed(1))
      : DEFAULT_RATE;
  playbackRate.value = rateValue(rate);
  audio.defaultPlaybackRate = rate;
  audio.playbackRate = rate;
  if (options.persist) {
    savePlaybackRate(rate);
  }
  if (speechPlaying) {
    void playSpeechFrom(Number(scrub.value) || activePage?.startSec || 0);
  }
}

function adjustPlaybackRate(delta) {
  const currentRate = Number(playbackRate.value) || DEFAULT_RATE;
  const nextRate = Math.min(
    MAX_RATE,
    Math.max(MIN_RATE, Number((currentRate + delta).toFixed(1))),
  );
  playbackRate.value = rateValue(nextRate);
  setPlaybackRate({ persist: true });
}

function adjustVolume(delta) {
  const nextVolume = Math.min(1, Math.max(0, audio.volume + delta));
  audio.volume = Number(nextVolume.toFixed(2));
  if (audio.volume > 0) {
    audio.muted = false;
  }
}

function togglePlayback() {
  if (!canPlay()) {
    return;
  }
  if (hasAudio()) {
    if (speechPlaying) {
      stopSpeech(false);
    }
    if (audio.paused) {
      setPlaybackRate();
      void audio.play();
      return;
    }
    audio.pause();
    return;
  }
  if (speechPlaying) {
    stopSpeech(true);
    return;
  }
  if (hasSpeech()) {
    setPlaybackRate();
    void playSpeechFrom(Number(scrub.value) || activePage?.startSec || 0);
  }
}

function releaseShortcutFocus() {
  const selection = window.getSelection?.();
  if (selection && !selection.isCollapsed) {
    selection.removeAllRanges();
  }
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) {
    active.blur();
  }
}

function shouldHandleKeyboard(event) {
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return false;
  }
  const target = event.target;
  if (!(target instanceof Element)) {
    return true;
  }
  if (target.closest("textarea, [contenteditable='true']")) {
    return false;
  }
  const input = target.closest("input");
  if (input instanceof HTMLInputElement) {
    return input.type === "range";
  }
  return true;
}

function handleWindowScroll() {
  const nextScrollY = window.scrollY;
  const deltaY = nextScrollY - lastWindowScrollY;
  lastWindowScrollY = nextScrollY;
  if (deltaY !== 0) {
    pauseAutoScrollForHumanInput(deltaY, { ignoreProgrammatic: true });
  }
}

function handleSegmentsScroll() {
  const nextScrollTop = segments.scrollTop;
  const deltaY = nextScrollTop - lastSegmentsScrollTop;
  lastSegmentsScrollTop = nextScrollTop;
  if (deltaY !== 0) {
    pauseAutoScrollForHumanInput(deltaY, { ignoreProgrammatic: true });
  }
}

function handleTouchStart(event) {
  lastTouchY = event.touches[0]?.clientY ?? null;
}

function handleTouchMove(event) {
  const nextTouchY = event.touches[0]?.clientY ?? null;
  if (lastTouchY === null || nextTouchY === null) {
    lastTouchY = nextTouchY;
    return;
  }
  const deltaY = lastTouchY - nextTouchY;
  lastTouchY = nextTouchY;
  if (deltaY !== 0) {
    pauseAutoScrollForHumanInput(deltaY);
  }
}

function handlePopState() {
  const timestampSec = requestedTimestampSec();
  if (timestampSec === null || !book) {
    return;
  }
  lastUrlTimestampSec = timestampSec;
  seekTo(timestampSec, { updateUrl: false });
}

back.addEventListener("click", () => seekBy(-SEEK_STEP_SEC));
forward.addEventListener("click", () => seekBy(SEEK_STEP_SEC));
play.addEventListener("click", togglePlayback);
bindSentenceButton(prevSentence, -1);
bindSentenceButton(nextSentence, 1);
rateDown.addEventListener("click", () => adjustPlaybackRate(-RATE_STEP));
rateUp.addEventListener("click", () => adjustPlaybackRate(RATE_STEP));
shortcutHelpButton.addEventListener("click", toggleShortcutHelp);
setupMediaSession();
audio.addEventListener("play", updateMediaMetadata);
document.addEventListener(
  "keydown",
  (event) => {
    if (!shouldHandleKeyboard(event)) {
      return;
    }
    if (event.key === "?") {
      event.preventDefault();
      toggleShortcutHelp();
      return;
    }
    if (shortcutHelp.open) {
      return;
    }
    if (event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      releaseShortcutFocus();
      stepSentence(event.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
      releaseShortcutFocus();
      stepPage(event.key === "PageUp" ? -1 : 1);
      return;
    }
    if (event.key === " ") {
      event.preventDefault();
      releaseShortcutFocus();
      togglePlayback();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      releaseShortcutFocus();
      seekBy(-SEEK_STEP_SEC);
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      releaseShortcutFocus();
      seekBy(SEEK_STEP_SEC);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      releaseShortcutFocus();
      adjustVolume(VOLUME_STEP);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      releaseShortcutFocus();
      adjustVolume(-VOLUME_STEP);
      return;
    }
    if (event.key === "<") {
      event.preventDefault();
      releaseShortcutFocus();
      adjustPlaybackRate(-RATE_STEP);
      return;
    }
    if (event.key === ">") {
      event.preventDefault();
      releaseShortcutFocus();
      adjustPlaybackRate(RATE_STEP);
    }
  },
  { capture: true },
);
window.addEventListener("scroll", handleWindowScroll, { passive: true });
window.addEventListener("popstate", handlePopState);
segments.addEventListener("scroll", handleSegmentsScroll, { passive: true });
document.addEventListener(
  "wheel",
  (event) => pauseAutoScrollForHumanInput(event.deltaY),
  { passive: true },
);
document.addEventListener("touchstart", handleTouchStart, { passive: true });
document.addEventListener("touchmove", handleTouchMove, { passive: true });
scrub.addEventListener("input", () => {
  const valueSec = scrubValueSec();
  if (scrubDragging) {
    previewScrub(valueSec);
    return;
  }
  seekTo(valueSec, { historyCheckpointSec: lastCommittedProgressSec });
});
scrub.addEventListener("change", commitScrubSeek);
scrub.addEventListener("pointerdown", (event) => {
  scrubPointerId = event.pointerId;
  try {
    scrub.setPointerCapture?.(event.pointerId);
  } catch {
    scrubPointerId = null;
  }
  if (!beginScrubDrag(event.clientX)) {
    scrubPointerId = null;
  }
});
scrub.addEventListener("pointermove", (event) => {
  if (
    !scrubDragging ||
    (scrubPointerId !== null && scrubPointerId !== event.pointerId)
  ) {
    return;
  }
  previewScrubClientX(event.clientX);
});
scrub.addEventListener("pointerup", (event) => {
  if (!scrubDragging) {
    return;
  }
  previewScrubClientX(event.clientX);
  commitScrubSeek();
});
scrub.addEventListener("pointercancel", commitScrubSeek);
scrub.addEventListener("touchstart", (event) => {
  if ("PointerEvent" in window) {
    return;
  }
  const touch = event.touches[0];
  if (!touch) {
    return;
  }
  scrubTouchActive = beginScrubDrag(touch.clientX);
});
scrub.addEventListener(
  "touchmove",
  (event) => {
    if (!scrubTouchActive) {
      return;
    }
    const touch = event.touches[0];
    if (!touch) {
      return;
    }
    event.preventDefault();
    previewScrubClientX(touch.clientX);
  },
  { passive: false },
);
scrub.addEventListener("touchend", (event) => {
  if (!scrubTouchActive) {
    return;
  }
  const touch = event.changedTouches[0];
  if (touch) {
    previewScrubClientX(touch.clientX);
  }
  commitScrubSeek();
});
scrub.addEventListener("touchcancel", commitScrubSeek);
playbackRate.addEventListener("change", () => setPlaybackRate({ persist: true }));
pageSelect.addEventListener("change", async () => {
  const index = Number(pageSelect.value);
  if (!Number.isFinite(index) || !book?.pages?.[index]) {
    return;
  }
  const nextBook = book;
  const page = nextBook.pages[index];
  const checkpointSec = lastCommittedProgressSec;
  const switched = await switchPage(index, { updateSec: page.startSec });
  if (switched && book === nextBook) {
    seekTo(page.startSec, { historyCheckpointSec: checkpointSec });
  }
});
prevPage.addEventListener("click", async () => {
  if (!book?.pages?.length) {
    return;
  }
  const nextBook = book;
  const index = Math.max(0, activePageIndex - 1);
  const page = nextBook.pages[index];
  const checkpointSec = lastCommittedProgressSec;
  const switched = await switchPage(index, { updateSec: page.startSec });
  if (switched && book === nextBook) {
    seekTo(page.startSec, { historyCheckpointSec: checkpointSec });
  }
});
nextPage.addEventListener("click", async () => {
  if (!book?.pages?.length) {
    return;
  }
  const nextBook = book;
  const index = Math.min(nextBook.pages.length - 1, activePageIndex + 1);
  const page = nextBook.pages[index];
  const checkpointSec = lastCommittedProgressSec;
  const switched = await switchPage(index, { updateSec: page.startSec });
  if (switched && book === nextBook) {
    seekTo(page.startSec, { historyCheckpointSec: checkpointSec });
  }
});
bookSelect.addEventListener("change", async () => {
  if (!catalog) {
    return;
  }
  const item = catalog.books.find((entry) => entry.id === bookSelect.value);
  if (!item) {
    renderError("selected book is missing");
    return;
  }
  const url = new URL(window.location.href);
  url.searchParams.delete("manifest");
  url.searchParams.delete(TIMESTAMP_PARAM);
  url.searchParams.delete(TIMESTAMP_ALIAS_PARAM);
  url.searchParams.set("book", item.id);
  window.history.replaceState(null, "", url);
  lastUrlTimestampSec = null;
  const manifestPath = item.manifest;
  currentManifest = manifestPath;
  const result = await loadJson(manifestPath);
  if (manifestPath !== currentManifest) {
    return;
  }
  if (result.error) {
    renderError(result.error);
    return;
  }
  await renderBook(result.value, manifestPath);
});
audio.addEventListener("loadedmetadata", () => {
  setPlaybackRate();
  const maxSec = maxPlaybackSec();
  scrub.max = String(maxSec);
  duration.textContent = fmtTime(maxSec);
  if (pendingSeekSec !== null) {
    if (hasChunkedAudio()) {
      applyPendingAudioSeek(maxSec);
    } else {
      const targetSec = Math.min(Math.max(0, pendingSeekSec), maxSec);
      seekTo(targetSec);
    }
  }
  if (resumeAudioAfterLoad) {
    resumeAudioAfterLoad = false;
    void audio.play();
  }
});
audio.addEventListener("error", () => {
  if (!audio.querySelector("source")) {
    handleAudioError();
  }
});
audio.addEventListener("timeupdate", () => {
  const valueSec = audioGlobalTime();
  if (scrubDragging) {
    return;
  }
  void ensurePageForTime(valueSec);
  updateProgress(valueSec);
  if (restoringProgress && valueSec > 0) {
    restoringProgress = false;
    pendingSeekSec = null;
  }
  saveProgressSec(valueSec);
  replaceTimestampUrl(valueSec);
});
audio.addEventListener("play", () => {
  setPlaybackRate();
  setPlaying(true);
});
audio.addEventListener("pause", () => setPlaying(false));
audio.addEventListener("ended", async () => {
  if (hasChunkedAudio()) {
    const nextIndex = activeAudioChunkIndex + 1;
    if (nextIndex >= book.audioChunks.length) {
      setPlaying(false);
      return;
    }
    const nextBook = book;
    const targetSec = nextBook.audioChunks[nextIndex].startSec;
    pendingSeekSec = targetSec;
    await ensurePageForTime(targetSec);
    if (book !== nextBook) {
      return;
    }
    loadAudioChunk(nextIndex, true);
    updateProgress(targetSec);
    saveProgressSec(targetSec, true);
    replaceTimestampUrl(targetSec, true);
    return;
  }
  if (!book?.pages?.length || activePageIndex >= book.pages.length - 1) {
    setPlaying(false);
    return;
  }
  const nextBook = book;
  const nextIndex = activePageIndex + 1;
  const page = nextBook.pages[nextIndex];
  const switched = await switchPage(nextIndex, { updateSec: page.startSec });
  if (!switched || book !== nextBook) {
    return;
  }
  seekTo(page.startSec);
  if (hasAudio() && book === nextBook) {
    void audio.play();
  }
});

renderPlaybackRates();
renderBuildTag();
const result = await loadBook();
if (result.error) {
  renderError(result.error);
} else {
  await renderBook(result.value, currentManifest);
}
