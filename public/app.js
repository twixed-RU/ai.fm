// AI.fm Frontend — Zero-dependency vanilla ES module

const state = {
  config: null,
  radio: null,
  activeServer: null,
  defaultLyricSeeds: [],
  tracks: [],
  filter: "all", // 'all' | 'liked'
  selectedTrackId: null,
  isPlaying: false,
  isAdvancing: false,
  isSeeking: false,
  volume: Number(localStorage.getItem("aifm_volume") ?? 0.85),
  muted: false,
  activeTrackIdLoaded: null,
  sidebarOpen: true,
  lastServerSteeringPrompt: null,
  steeringDirty: false,
};

// Dual audio decks for seamless crossfade between auto-advancing tracks
const decks = [new Audio(), new Audio()];
decks.forEach((d) => {
  d.preload = "auto";
  d.crossOrigin = "anonymous";
});
let activeDeckIdx = 0;
let crossfading = false;
let crossfadeTimer = null;
let autoAdvanceTriggeredFor = null;
let elapsedTimerInterval = null;

// DOM refs
const $ = (id) => document.getElementById(id);
const els = {
  liveBadge: $("liveBadge"),
  steeringForm: $("steeringForm"),
  steeringInput: $("steeringInput"),
  persistentToggle: $("persistentToggle"),
  queueNextBtn: $("queueNextBtn"),
  modelStatusPill: $("modelStatusPill"),
  modelStatusText: $("modelStatusText"),
  openSettingsBtn: $("openSettingsBtn"),
  toggleSidebarBtn: $("toggleSidebarBtn"),
  closeSidebarBtn: $("closeSidebarBtn"),
  ideasList: $("ideasList"),
  refreshIdeasBtn: $("refreshIdeasBtn"),
  allowInstrumentalToggle: $("allowInstrumentalToggle"),
  errorBanner: $("errorBanner"),
  errorBannerText: $("errorBannerText"),
  errorSettingsBtn: $("errorSettingsBtn"),
  errorRetryBtn: $("errorRetryBtn"),
  streamContent: $("streamContent"),
  drawerResizer: $("drawerResizer"),
  infoDrawer: $("infoDrawer"),
  infoDrawerBody: $("infoDrawerBody"),
  playerEqBox: $("playerEqBox"),
  playerTitle: $("playerTitle"),
  playerSteering: $("playerSteering"),
  repeatBtn: $("repeatBtn"),
  prevBtn: $("prevBtn"),
  playPauseBtn: $("playPauseBtn"),
  playSpinner: $("playSpinner"),
  nextBtn: $("nextBtn"),
  currentTimeLabel: $("currentTimeLabel"),
  totalTimeLabel: $("totalTimeLabel"),
  seekSlider: $("seekSlider"),
  playerLikeBtn: $("playerLikeBtn"),
  playerDislikeBtn: $("playerDislikeBtn"),
  crossfadeBtn: $("crossfadeBtn"),
  muteBtn: $("muteBtn"),
  volumeSlider: $("volumeSlider"),
  settingsModal: $("settingsModal"),
  settingsTabs: $("settingsTabs"),
  settingsForm: $("settingsForm"),
  closeSettingsBtn: $("closeSettingsBtn"),
  cancelSettingsBtn: $("cancelSettingsBtn"),
  pgEndpoint: $("pgEndpoint"),
  pgApiKey: $("pgApiKey"),
  pgModelId: $("pgModelId"),
  pgThinkingGroup: $("pgThinkingGroup"),
  pgAutoRefreshIdeas: $("pgAutoRefreshIdeas"),
  pgTestResult: $("pgTestResult"),
  testPromptBtn: $("testPromptBtn"),
  aceEndpoint: $("aceEndpoint"),
  aceApiKey: $("aceApiKey"),
  aceModelId: $("aceModelId"),
  aceTestResult: $("aceTestResult"),
  testAcestepBtn: $("testAcestepBtn"),
  serverHost: $("serverHost"),
  serverPort: $("serverPort"),
  activeServerHint: $("activeServerHint"),
  configPathNote: $("configPathNote"),
  lyricSeedsEnabled: $("lyricSeedsEnabled"),
  lyricSeedsField: $("lyricSeedsField"),
  lyricSeedsInput: $("lyricSeedsInput"),
  lyricSeedsCount: $("lyricSeedsCount"),
  resetSeedsBtn: $("resetSeedsBtn"),
  toastContainer: $("toastContainer"),
};

// ---------------- Helpers ----------------

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function getDateGroupLabel(timestamp) {
  const d = new Date(timestamp || Date.now());
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;

  if (d.getTime() >= startOfToday) return "RECENTLY PLAYED · TODAY";
  if (d.getTime() >= startOfYesterday) return "EARLIER SESSION · YESTERDAY";
  const formatted = d.toLocaleDateString(undefined, { month: "short", day: "numeric" }).toUpperCase();
  return `EARLIER SESSION · ${formatted}`;
}

function showToast(msg, { key = null } = {}) {
  let el = key ? els.toastContainer.querySelector(`.toast[data-toast-key="${key}"]`) : null;
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    if (key) el.dataset.toastKey = key;
    els.toastContainer.appendChild(el);
  }
  el.textContent = msg;
  if (el._timer) clearTimeout(el._timer);
  el._timer = setTimeout(() => el.remove(), 2600);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.message || `HTTP ${res.status}`);
  }
  return data;
}

function getTrackById(id) {
  return state.tracks.find((t) => t.id === id) || null;
}

function getCurrentTrack() {
  return state.radio?.currentTrackId ? getTrackById(state.radio.currentTrackId) : null;
}

function getNextTrack() {
  return state.radio?.nextTrackId ? getTrackById(state.radio.nextTrackId) : null;
}

function activeDeck() {
  return decks[activeDeckIdx];
}

function setSliderFill(input, ratio) {
  const pct = Math.max(0, Math.min(100, ratio * 100));
  input.style.setProperty("--progress", `${pct}%`);
}

function isCrossfadeEnabled() {
  return state.config?.player?.crossfade !== false;
}

function getCrossfadeSeconds() {
  const raw = Math.round(Number(state.config?.player?.crossfadeSeconds ?? 3));
  return Number.isFinite(raw) ? Math.max(1, Math.min(10, raw)) : 3;
}

function isRepeatEnabled() {
  return Boolean(state.config?.player?.repeat);
}

function hasImmediateNextTrack() {
  const currentId = state.radio?.currentTrackId;
  if (currentId) {
    const playedNewestFirst = state.tracks
      .filter((t) => t.status === "played")
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const idx = playedNewestFirst.findIndex((t) => t.id === currentId);
    if (idx > 0) return true;
  }
  return Boolean(state.radio?.nextTrackId);
}

function effectiveVolume() {
  return state.muted ? 0 : state.volume;
}

// ---------------- Audio Engine ----------------

function cancelCrossfade() {
  if (crossfadeTimer) {
    clearInterval(crossfadeTimer);
    crossfadeTimer = null;
  }
  crossfading = false;
  const inactive = decks[1 - activeDeckIdx];
  inactive.pause();
  inactive.volume = effectiveVolume();
  activeDeck().volume = effectiveVolume();
}

function loadAndPlayTrack(track, { crossfade = false } = {}) {
  if (!track) return;
  const src = `/api/audio/${encodeURIComponent(track.id)}`;
  autoAdvanceTriggeredFor = null;

  if (crossfade && state.isPlaying && activeDeck().src && !activeDeck().paused) {
    cancelCrossfade();
    const outgoing = activeDeck();
    const incomingIdx = 1 - activeDeckIdx;
    const incoming = decks[incomingIdx];
    const targetVol = effectiveVolume();
    const isHidden = Boolean(document.hidden);

    incoming.src = src;
    incoming.currentTime = 0;
    // Never start at hard 0 when hidden so background timer throttling never produces silence
    incoming.volume = isHidden ? targetVol * 0.35 : 0;
    activeDeckIdx = incomingIdx;
    state.activeTrackIdLoaded = track.id;

    incoming
      .play()
      .then(() => {
        state.isPlaying = true;
        crossfading = true;
        const durationMs = getCrossfadeSeconds() * 1000;
        const start = Date.now();

        const step = () => {
          const vol = effectiveVolume();
          const p = Math.min(1, (Date.now() - start) / durationMs);
          incoming.volume = Math.max(0, Math.min(1, p * vol));
          outgoing.volume = Math.max(0, Math.min(1, (1 - p) * vol));
          if (p >= 1) {
            clearInterval(crossfadeTimer);
            crossfadeTimer = null;
            outgoing.pause();
            outgoing.currentTime = 0;
            outgoing.volume = vol;
            incoming.volume = vol;
            crossfading = false;
          }
        };

        // Use setInterval (never requestAnimationFrame, which browsers freeze in background windows!)
        crossfadeTimer = setInterval(step, 50);
        step();
        renderPlayer();
        renderStream();
      })
      .catch((err) => {
        console.warn("Playback blocked:", err);
        crossfading = false;
        incoming.volume = effectiveVolume();
        state.isPlaying = false;
        renderPlayer();
      });
    return;
  }

  cancelCrossfade();
  const deck = activeDeck();
  if (state.activeTrackIdLoaded !== track.id) {
    deck.src = src;
    deck.currentTime = 0;
    state.activeTrackIdLoaded = track.id;
  }
  deck.volume = effectiveVolume();
  deck
    .play()
    .then(() => {
      state.isPlaying = true;
      renderPlayer();
      renderStream();
      renderInfoDrawer();
    })
    .catch((err) => {
      console.warn("Playback blocked:", err);
      state.isPlaying = false;
      renderPlayer();
    });
}

function bindDeckEvents(deck, idx) {
  deck.addEventListener("timeupdate", () => {
    if (idx !== activeDeckIdx) return;

    // Safety guard: an active non-crossfading deck must never stay stuck at volume 0
    if (!crossfading) {
      const targetVol = effectiveVolume();
      if (Math.abs(deck.volume - targetVol) > 0.01) {
        deck.volume = targetVol;
      }
    }

    const current = deck.currentTime || 0;
    const dur = Number.isFinite(deck.duration) && deck.duration > 0 ? deck.duration : getCurrentTrack()?.duration || 0;

    if (!state.isSeeking) {
      els.currentTimeLabel.textContent = formatTime(current);
      els.totalTimeLabel.textContent = formatTime(dur);
      if (dur > 0) {
        const ratio = current / dur;
        els.seekSlider.value = String(ratio * 100);
        setSliderFill(els.seekSlider, ratio);
      }
    }

    // Trigger smooth crossfade before end if crossfade is enabled, repeat is off, and a next track is ready
    const currentTrackId = state.radio?.currentTrackId;
    const fadeSec = getCrossfadeSeconds();
    if (
      !isRepeatEnabled() &&
      isCrossfadeEnabled() &&
      state.isPlaying &&
      !state.isAdvancing &&
      !crossfading &&
      dur > fadeSec + 4 &&
      dur - current <= fadeSec + 0.2 &&
      hasImmediateNextTrack() &&
      autoAdvanceTriggeredFor !== currentTrackId
    ) {
      autoAdvanceTriggeredFor = currentTrackId;
      advanceTrack({ crossfade: true });
    }
  });

  deck.addEventListener("ended", () => {
    if (idx !== activeDeckIdx) return;
    if (isRepeatEnabled()) {
      autoAdvanceTriggeredFor = null;
      deck.currentTime = 0;
      deck.volume = effectiveVolume();
      deck.play().catch((err) => {
        console.warn("Repeat playback blocked:", err);
        state.isPlaying = false;
        renderPlayer();
      });
      return;
    }
    if (!state.isAdvancing && autoAdvanceTriggeredFor !== state.radio?.currentTrackId) {
      autoAdvanceTriggeredFor = state.radio?.currentTrackId;
      advanceTrack({ crossfade: false });
    }
  });

  deck.addEventListener("pause", () => {
    if (idx !== activeDeckIdx || crossfading) return;
    state.isPlaying = false;
    renderPlayer();
    renderStream();
  });

  deck.addEventListener("play", () => {
    if (idx !== activeDeckIdx) return;
    state.isPlaying = true;
    renderPlayer();
    renderStream();
  });
}

decks.forEach(bindDeckEvents);

// ---------------- Actions ----------------

async function startOrTogglePlayback() {
  const current = getCurrentTrack();

  // If no track exists yet, start the stream (generates first track + buffers next)
  if (!current) {
    state.isAdvancing = true;
    renderPlayer();
    try {
      const res = await api("/api/radio/start", { method: "POST" });
      applySnapshot(res.state);
      if (res.track) {
        state.selectedTrackId = res.track.id;
        loadAndPlayTrack(res.track, { crossfade: false });
      }
    } catch (err) {
      showToast(`Could not start stream: ${err.message}`);
    } finally {
      state.isAdvancing = false;
      renderPlayer();
    }
    return;
  }

  // Toggle play/pause on current track
  if (state.isPlaying && state.activeTrackIdLoaded === current.id) {
    activeDeck().pause();
    state.isPlaying = false;
    renderPlayer();
    renderStream();
    return;
  }

  // Resume or start playing current track, and ensure lookahead is active
  loadAndPlayTrack(current, { crossfade: false });
  api("/api/radio/start", { method: "POST" }).catch(() => {});
}

function scrollTrackIntoView(trackId) {
  if (!trackId) return;
  requestAnimationFrame(() => {
    const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(trackId) : trackId.replace(/"/g, '\\"');
    const card = els.streamContent.querySelector(`.track-card[data-track-id="${escaped}"]`);
    if (card) {
      card.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
    }
  });
}

async function advanceTrack({ crossfade = false } = {}) {
  if (state.isAdvancing) return;
  const prevCurrentId = state.radio?.currentTrackId;
  const wasFollowingLive = !state.selectedTrackId || state.selectedTrackId === prevCurrentId;
  state.isAdvancing = true;
  renderPlayer();
  try {
    const res = await api("/api/radio/next", { method: "POST" });
    applySnapshot(res.state);
    if (res.track) {
      const shouldFocus = !crossfade || wasFollowingLive;
      if (shouldFocus) {
        state.selectedTrackId = res.track.id;
        renderStream();
        renderInfoDrawer();
        scrollTrackIntoView(res.track.id);
      }
      loadAndPlayTrack(res.track, { crossfade });
    }
  } catch (err) {
    autoAdvanceTriggeredFor = null;
    showToast(`Failed to load next track: ${err.message}`);
  } finally {
    state.isAdvancing = false;
    renderPlayer();
  }
}

async function playSpecificTrack(trackId, { scrollIntoView = false } = {}) {
  try {
    const res = await api(`/api/radio/play/${encodeURIComponent(trackId)}`, { method: "POST" });
    applySnapshot(res.state);
    if (res.track) {
      state.selectedTrackId = res.track.id;
      renderStream();
      renderInfoDrawer();
      if (scrollIntoView) scrollTrackIntoView(res.track.id);
      loadAndPlayTrack(res.track, { crossfade: false });
    }
  } catch (err) {
    showToast(err.message);
  }
}

function playPreviousTrack() {
  const deck = activeDeck();
  if (deck.currentTime > 4) {
    deck.currentTime = 0;
    return;
  }
  const played = state.tracks
    .filter((t) => t.status === "played")
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const idx = played.findIndex((t) => t.id === state.radio?.currentTrackId);
  if (idx !== -1 && idx + 1 < played.length) {
    playSpecificTrack(played[idx + 1].id, { scrollIntoView: true });
  } else {
    deck.currentTime = 0;
  }
}

async function rateTrack(trackId, targetRating) {
  const track = getTrackById(trackId);
  if (!track) return;
  const nextRating = track.rating === targetRating ? null : targetRating;

  try {
    const res = await api(`/api/tracks/${encodeURIComponent(trackId)}/rate`, {
      method: "POST",
      body: JSON.stringify({ rating: nextRating }),
    });
    const idx = state.tracks.findIndex((t) => t.id === trackId);
    if (idx !== -1) state.tracks[idx] = res.track;
    renderAll();

    const isCurrent = trackId === state.radio?.currentTrackId;
    if (nextRating === "liked") {
      showToast(`Liked "${track.title}" — steering future tracks toward this vibe`);
    } else if (nextRating === "disliked") {
      if (isCurrent) {
        showToast(`Disliked "${track.title}" — skipping to next track`);
        advanceTrack({ crossfade: false });
      } else {
        showToast(`Noted — steering away from "${track.title}"`);
      }
    }
  } catch (err) {
    showToast(err.message);
  }
}

async function queueNextFromSteering() {
  const prompt = els.steeringInput.value.trim();
  const persistent = state.config?.steering?.persistent ?? true;
  state.steeringDirty = false;
  state.lastServerSteeringPrompt = prompt;
  try {
    const res = await api("/api/radio/queue-next", {
      method: "POST",
      body: JSON.stringify({ prompt, persistent }),
    });
    applySnapshot(res.state);
    showToast(prompt ? `Queued next track with: "${prompt}"` : "Queued a fresh next track");
  } catch (err) {
    showToast(err.message);
  }
}

async function togglePersistent() {
  const nextVal = !(state.config?.steering?.persistent ?? true);
  try {
    const res = await api("/api/steering", {
      method: "POST",
      body: JSON.stringify({ prompt: els.steeringInput.value.trim(), persistent: nextVal }),
    });
    state.config = res.config;
    renderHeader();
    showToast(nextVal ? "Persistent steering enabled" : "One-shot steering enabled (applies to next track only)");
  } catch (err) {
    showToast(err.message);
  }
}

function toggleIdeaChip(idea) {
  const current = els.steeringInput.value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const lower = idea.toLowerCase();
  const existingIdx = current.findIndex((item) => item.toLowerCase() === lower);

  if (existingIdx !== -1) {
    current.splice(existingIdx, 1);
  } else {
    current.push(idea);
  }

  const nextPrompt = current.join(", ");
  els.steeringInput.value = nextPrompt;
  state.steeringDirty = false;
  state.lastServerSteeringPrompt = nextPrompt;
  renderIdeas();

  // Save steering prompt quietly without forcing regeneration until user clicks Queue Next
  api("/api/steering", {
    method: "POST",
    body: JSON.stringify({ prompt: nextPrompt }),
  }).catch(() => {});
}

async function deleteTrack(trackId) {
  const track = getTrackById(trackId);
  if (!track) return;
  if (!confirm(`Delete "${track.title}" and its audio file from disk?`)) return;

  try {
    if (trackId === state.activeTrackIdLoaded) {
      activeDeck().pause();
      state.isPlaying = false;
      state.activeTrackIdLoaded = null;
    }
    const res = await api(`/api/tracks/${encodeURIComponent(trackId)}`, { method: "DELETE" });
    if (state.selectedTrackId === trackId) {
      state.selectedTrackId = res.state?.radio?.currentTrackId || null;
    }
    applySnapshot(res.state);
    showToast(`Deleted "${track.title}"`);
  } catch (err) {
    showToast(err.message);
  }
}

// ---------------- Rendering ----------------

function renderSignalMeter(score) {
  const val = Number.isFinite(score) ? score : 90;
  const filledBars = val >= 92 ? 5 : val >= 84 ? 4 : val >= 74 ? 3 : val >= 64 ? 2 : 1;
  let barsHtml = "";
  for (let i = 1; i <= 5; i++) {
    barsHtml += `<span class="signal-bar ${i <= filledBars ? "filled" : ""}"></span>`;
  }
  return `
    <div class="signal-meter" title="${val}% model alignment">
      <div class="signal-bars">${barsHtml}</div>
      <span class="signal-pct">${val}%</span>
    </div>
  `;
}

function thumbSvg(up) {
  if (up) {
    return `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6">
      <path d="M6.5 9.2V16H4a1 1 0 0 1-1-1v-4.8a1 1 0 0 1 1-1h2.5zm0 0l2.8-5.4a1.5 1.5 0 0 1 2.7.9V8h3.3a1.5 1.5 0 0 1 1.47 1.8l-1 4.8A1.8 1.8 0 0 1 14 16H6.5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;
  }
  return `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6">
    <path d="M13.5 10.8V4H16a1 1 0 0 1 1 1v4.8a1 1 0 0 1-1 1h-2.5zm0 0l-2.8 5.4a1.5 1.5 0 0 1-2.7-.9V12H4.7a1.5 1.5 0 0 1-1.47-1.8l1-4.8A1.8 1.8 0 0 1 6 4h7.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

function trashSvg() {
  return `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3.5 5.5h13"/>
    <path d="M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5"/>
    <path d="M5.2 5.5l.8 10.1a1.5 1.5 0 0 0 1.5 1.4h5a1.5 1.5 0 0 0 1.5-1.4l.8-10.1"/>
    <path d="M8.3 9v4.8M11.7 9v4.8"/>
  </svg>`;
}

function renderTrackCard(track, { isNowPlaying = false, isUpNext = false } = {}) {
  const isSelected = track.id === state.selectedTrackId;
  const classes = ["track-card"];
  if (isNowPlaying) classes.push("now-playing");
  if (isUpNext) classes.push("up-next");
  if (isSelected) classes.push("selected");

  const badgeInner = isNowPlaying
    ? `<div class="eq-bars ${state.isPlaying ? "playing" : ""}"><span></span><span></span><span></span></div>
       ${
         state.isPlaying
           ? `<svg class="hover-play-icon" viewBox="0 0 20 20" fill="currentColor">
                <rect x="5.5" y="4.5" width="3.2" height="11" rx="1"/>
                <rect x="11.3" y="4.5" width="3.2" height="11" rx="1"/>
              </svg>`
           : `<svg class="hover-play-icon" viewBox="0 0 20 20" fill="currentColor">
                <path d="M6.4 4.5a1 1 0 0 1 1.5-.86l8.4 5.5a1 1 0 0 1 0 1.72l-8.4 5.5A1 1 0 0 1 6.4 15.5v-11z"/>
              </svg>`
       }`
    : `<span class="duration-text">${formatTime(track.duration)}</span>
       <svg class="hover-play-icon" viewBox="0 0 20 20" fill="currentColor">
         <path d="M6.4 4.5a1 1 0 0 1 1.5-.86l8.4 5.5a1 1 0 0 1 0 1.72l-8.4 5.5A1 1 0 0 1 6.4 15.5v-11z"/>
       </svg>`;

  const tags = [];
  if (isUpNext) {
    tags.push(`<span class="mini-tag up-next-tag">UP NEXT READY</span>`);
  }
  if (track.isInstrumental) {
    tags.push(`<span class="mini-tag">INSTRUMENTAL</span>`);
  }
  const tagHtml = tags.join("");

  return `
    <div class="${classes.join(" ")}" data-track-id="${escapeHtml(track.id)}">
      <div class="track-badge-box" data-action="play-toggle" title="${isNowPlaying ? "Play / Pause" : "Play track"}">
        ${badgeInner}
      </div>
      <div class="track-main">
        <div class="track-title-row">
          <div class="track-title">${escapeHtml(track.title)}</div>
          ${tagHtml}
        </div>
        <div class="track-prompt">${escapeHtml(track.prompt)}</div>
      </div>
      <div class="track-right">
        ${renderSignalMeter(track.matchScore)}
        <div class="rating-group">
          <button type="button" class="thumb-btn ${track.rating === "liked" ? "liked" : ""}" data-action="like" title="More like this" aria-label="Like">
            ${thumbSvg(true)}
          </button>
          <button type="button" class="thumb-btn ${track.rating === "disliked" ? "disliked" : ""}" data-action="dislike" title="Steer away" aria-label="Dislike">
            ${thumbSvg(false)}
          </button>
          <button type="button" class="thumb-btn delete-btn" data-action="delete" title="Delete track" aria-label="Delete track">
            ${trashSvg()}
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderGeneratingCard() {
  const gen = state.radio?.generating;
  if (!gen) return "";
  const elapsedSec = Math.max(0, Math.floor((Date.now() - gen.startedAt) / 1000));
  const title = gen.previewTitle
    ? `Synthesizing "${gen.previewTitle}"...`
    : "Prompting next track...";
  const subtitle = gen.previewPrompt
    ? gen.previewPrompt
    : gen.steeringPrompt
    ? `Steering with: ${gen.steeringPrompt}`
    : "Aligning with your recent ratings and stream flow";

  return `
    <div class="track-card generating-card">
      <div class="track-badge-box">
        <span class="spinner"></span>
      </div>
      <div class="track-main">
        <div class="track-title-row">
          <div class="track-title">${escapeHtml(title)}</div>
          <span class="mini-tag up-next-tag" id="genElapsedTag">${gen.stage === "audio" ? "ACE-STEP" : "LLM"} · ${elapsedSec}s</span>
        </div>
        <div class="track-prompt">${escapeHtml(subtitle)}</div>
      </div>
    </div>
  `;
}

function renderHeader() {
  const steering = state.config?.steering;
  if (steering) {
    const serverPrompt = steering.prompt || "";
    if (state.lastServerSteeringPrompt === null) {
      els.steeringInput.value = serverPrompt;
      state.lastServerSteeringPrompt = serverPrompt;
    } else if (serverPrompt !== state.lastServerSteeringPrompt) {
      state.lastServerSteeringPrompt = serverPrompt;
      if (!state.steeringDirty && document.activeElement !== els.steeringInput) {
        els.steeringInput.value = serverPrompt;
      }
    }
  }

  const persistent = steering?.persistent ?? true;
  els.persistentToggle.classList.toggle("active", persistent);
  els.persistentToggle.textContent = persistent ? "PERSISTENT" : "ONE-SHOT";

  if (els.allowInstrumentalToggle) {
    els.allowInstrumentalToggle.checked = steering?.allowInstrumental !== false;
  }

  els.liveBadge.classList.toggle("streaming", state.isPlaying);

  const radio = state.radio;
  els.modelStatusPill.classList.remove("generating", "error");
  if (!radio) return;

  if (radio.status === "generating_prompt") {
    els.modelStatusPill.classList.add("generating");
    els.modelStatusText.textContent = "GENERATING PROMPT...";
  } else if (radio.status === "generating_audio") {
    els.modelStatusPill.classList.add("generating");
    els.modelStatusText.textContent = "SYNTHESIZING NEXT...";
  } else if (radio.status === "error") {
    els.modelStatusPill.classList.add("error");
    els.modelStatusText.textContent = "CHECK CONFIG";
  } else if (radio.nextTrackId) {
    els.modelStatusText.textContent = "MODEL ALIGNED";
  } else {
    els.modelStatusText.textContent = "MODEL ALIGNED";
  }
  els.modelStatusPill.title = radio.statusDetail || "Model status";

  if (radio.status === "error" && radio.lastError) {
    els.errorBanner.classList.remove("hidden");
    els.errorBannerText.textContent = radio.lastError;
  } else {
    els.errorBanner.classList.add("hidden");
  }
}

function renderIdeas() {
  const ideas = state.config?.steering?.ideas || [];
  const activeTokens = new Set(
    els.steeringInput.value
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );

  els.ideasList.innerHTML = ideas
    .map((idea) => {
      const isActive = activeTokens.has(idea.toLowerCase());
      return `<button type="button" class="idea-chip ${isActive ? "active" : ""}" data-idea="${escapeHtml(idea)}">${escapeHtml(idea)}</button>`;
    })
    .join("");

  const isRefreshing = Boolean(state.radio?.refreshingIdeas);
  els.refreshIdeasBtn.classList.toggle("spinning", isRefreshing);
  els.refreshIdeasBtn.disabled = isRefreshing;
}

function renderStream() {
  const currentId = state.radio?.currentTrackId || null;
  const next = getNextTrack();
  const gen = state.radio?.generating;

  // All played tracks in fixed chronological order (newest created first) — never jumps on replay
  const playedTracks = state.tracks
    .filter((t) => t.id !== next?.id && t.status === "played")
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  let html = "";

  // First-run empty state
  if (playedTracks.length === 0 && !next && !gen) {
    html = `
      <div class="empty-stream">
        <h2>Your Personal AI.fm Station</h2>
        <p>Hit Start Live Stream to generate your first track with ACE-Step 1.5. While it plays, AI.fm automatically queues the next one based on your steering and ratings.</p>
        <div class="empty-actions">
          <button type="button" class="btn-queue" id="emptyStartBtn">Start Live Stream</button>
          <button type="button" class="btn-cancel" id="emptyConfigBtn">Model Configuration</button>
        </div>
      </div>
    `;
    els.streamContent.innerHTML = html;
    $("emptyStartBtn")?.addEventListener("click", startOrTogglePlayback);
    $("emptyConfigBtn")?.addEventListener("click", openSettingsModal);
    return;
  }

  // 1. UP NEXT (always appears at the very top, above all other tracks)
  if (state.filter === "all" && (gen || next)) {
    const upNextCard = gen
      ? renderGeneratingCard()
      : renderTrackCard(next, { isNowPlaying: next.id === currentId, isUpNext: true });
    html += `
      <section class="stream-section">
        <span class="section-label">UP NEXT</span>
        <div class="track-list">${upNextCard}</div>
      </section>
    `;
  }

  // 2. LIVE STREAM — only show the latest track under "NOW PLAYING & LIVE STREAM" while it is the active track;
  // if an older track is playing, the latest track naturally falls into the chronological recents group without swapping positions.
  const liveHead = playedTracks[0] || null;
  const isLiveHeadPlaying = Boolean(liveHead && liveHead.id === currentId);
  let historyTracks = playedTracks;

  if (state.filter === "all") {
    if (isLiveHeadPlaying) {
      historyTracks = playedTracks.slice(1);
      html += `
        <section class="stream-section">
          <span class="section-label">NOW PLAYING &amp; LIVE STREAM</span>
          <div class="track-list">
            ${renderTrackCard(liveHead, { isNowPlaying: true })}
          </div>
        </section>
      `;
    }
  } else {
    // Liked filter: show all liked tracks in stable chronological order
    historyTracks = playedTracks.filter((t) => t.rating === "liked");
  }

  // 3. Date-grouped history (stable chronological order; clicked tracks highlight in place)
  if (historyTracks.length > 0) {
    const groups = new Map();
    for (const track of historyTracks) {
      const label = getDateGroupLabel(track.createdAt || track.playedAt);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(track);
    }

    for (const [label, items] of groups.entries()) {
      html += `
        <section class="stream-section">
          <span class="section-label">${escapeHtml(label)}</span>
          <div class="track-list">
            ${items.map((t) => renderTrackCard(t, { isNowPlaying: t.id === currentId })).join("")}
          </div>
        </section>
      `;
    }
  } else if (state.filter === "liked") {
    html += `
      <div class="empty-stream">
        <h2>No Liked Tracks Yet</h2>
        <p>Click the thumbs-up button on any track you enjoy to save it here and teach AI.fm your taste.</p>
      </div>
    `;
  }

  els.streamContent.innerHTML = html;
}

function renderInfoDrawer() {
  els.infoDrawer.classList.toggle("collapsed", !state.sidebarOpen);
  els.drawerResizer?.classList.toggle("hidden", !state.sidebarOpen);
  els.toggleSidebarBtn.classList.toggle("active", state.sidebarOpen);

  const track = getTrackById(state.selectedTrackId) || getCurrentTrack() || getNextTrack();
  if (!track) {
    els.infoDrawerBody.innerHTML = `<div class="info-empty">Select a track or start the live stream to inspect generation parameters, tempo, key, and lyrics.</div>`;
    return;
  }

  const isLive = track.id === state.radio?.currentTrackId;
  const statusTag = isLive ? "ACE-Step 1.5 · LIVE" : track.status === "queued" ? "ACE-Step 1.5 · UP NEXT" : "ACE-Step 1.5";
  const arrangementLines = Array.isArray(track.arrangement) && track.arrangement.length > 0
    ? track.arrangement.map((line) => escapeHtml(line)).join("\n")
    : "0:00 — Seamless crossfade entry";

  const hasVocalLyrics = !track.isInstrumental && track.lyrics && !/^\[?inst/i.test(track.lyrics.trim());

  els.infoDrawerBody.innerHTML = `
    <div class="info-track-head">
      <div class="info-track-icon">
        <div class="eq-bars ${isLive && state.isPlaying ? "playing" : ""}">
          <span></span><span></span><span></span>
        </div>
      </div>
      <div>
        <div class="info-track-title">${escapeHtml(track.title)}</div>
        <div class="info-track-badges">
          <span class="version-pill">${escapeHtml(statusTag)}</span>
          <span class="match-badge">${track.matchScore || 92}% MATCH</span>
        </div>
      </div>
    </div>

    <div class="meta-grid">
      <div>
        <div class="meta-cell-label">TEMPO</div>
        <div class="meta-cell-value">${escapeHtml(track.bpm || 120)} BPM</div>
      </div>
      <div>
        <div class="meta-cell-label">KEY</div>
        <div class="meta-cell-value">${escapeHtml(track.key || "A Minor")}</div>
      </div>
      <div>
        <div class="meta-cell-label">LENGTH</div>
        <div class="meta-cell-value">${formatTime(track.duration)}</div>
      </div>
    </div>

    <div class="prompt-card">
      <div class="prompt-card-header">
        <span class="section-label">GENERATION PROMPT</span>
        <button type="button" class="copy-btn" id="copyPromptBtn">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6">
            <rect x="7" y="7" width="9.5" height="9.5" rx="1.8"/>
            <path d="M13 7V5.3A1.8 1.8 0 0 0 11.2 3.5H5.3A1.8 1.8 0 0 0 3.5 5.3v5.9A1.8 1.8 0 0 0 5.3 13H7"/>
          </svg>
          <span>Copy</span>
        </button>
      </div>
      <div class="prompt-card-text">${escapeHtml(track.prompt)}</div>
    </div>

    <div class="steer-actions-block">
      <span class="section-label">STEER MODEL WITH THIS TRACK</span>
      <div class="steer-btn-row">
        <button type="button" class="steer-action-btn ${track.rating === "liked" ? "liked" : ""}" id="drawerLikeBtn">
          ${thumbSvg(true)}
          <span>More like this</span>
        </button>
        <button type="button" class="steer-action-btn ${track.rating === "disliked" ? "disliked" : ""}" id="drawerDislikeBtn">
          ${thumbSvg(false)}
          <span>Steer away</span>
        </button>
      </div>
    </div>

    <div class="arrangement-block">
      <span class="section-label">ARRANGEMENT &amp; LYRICS</span>
      <div class="arrangement-content">
        <span class="arrangement-tag">[Generated Live · ${track.isInstrumental ? "Instrumental" : "Vocals"}]</span>Steered by: "${escapeHtml(track.steeringPrompt || "Organic stream flow")}"${
          hasVocalLyrics
            ? `<span class="arrangement-tag">[Lyrics]</span><div class="lyrics-text">${escapeHtml(track.lyrics)}</div>`
            : ""
        }<span class="arrangement-tag">[Structure]</span>${arrangementLines}
      </div>
    </div>

    <div class="info-footer-actions">
      <a class="link-action" href="/api/audio/${encodeURIComponent(track.id)}?download=1" download>
        ↓ Download audio
      </a>
      <button type="button" class="link-action danger" id="drawerDeleteBtn">Delete track</button>
    </div>
  `;

  $("copyPromptBtn")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(track.prompt);
      showToast("Generation prompt copied");
    } catch {
      showToast("Could not copy to clipboard");
    }
  });
  $("drawerLikeBtn")?.addEventListener("click", () => rateTrack(track.id, "liked"));
  $("drawerDislikeBtn")?.addEventListener("click", () => rateTrack(track.id, "disliked"));
  $("drawerDeleteBtn")?.addEventListener("click", () => deleteTrack(track.id));
}

function renderPlayer() {
  const current = getCurrentTrack();

  els.playerEqBox.classList.toggle("playing", state.isPlaying);
  els.playerTitle.textContent = current ? current.title : "AI.fm Ready";

  const activeSteering = state.config?.steering?.prompt;
  els.playerSteering.textContent = current
    ? `Steering: ${activeSteering || current.steeringPrompt || "Organic stream flow"}`
    : "Click Play or Queue Next to generate your first track";

  const iconPlay = els.playPauseBtn.querySelector(".icon-play");
  const iconPause = els.playPauseBtn.querySelector(".icon-pause");

  if (state.isAdvancing) {
    iconPlay.classList.add("hidden");
    iconPause.classList.add("hidden");
    els.playSpinner.classList.remove("hidden");
  } else {
    els.playSpinner.classList.add("hidden");
    iconPlay.classList.toggle("hidden", state.isPlaying);
    iconPause.classList.toggle("hidden", !state.isPlaying);
  }

  els.playerLikeBtn.classList.toggle("liked", current?.rating === "liked");
  els.playerDislikeBtn.classList.toggle("disliked", current?.rating === "disliked");
  els.playerLikeBtn.disabled = !current;
  els.playerDislikeBtn.disabled = !current;
  els.nextBtn.disabled = state.isAdvancing;

  if (current && !state.isSeeking && state.activeTrackIdLoaded !== current.id) {
    els.currentTimeLabel.textContent = "0:00";
    els.totalTimeLabel.textContent = formatTime(current.duration);
    els.seekSlider.value = "0";
    setSliderFill(els.seekSlider, 0);
  }

  const repeatOn = isRepeatEnabled();
  els.repeatBtn.classList.toggle("active", repeatOn);
  els.repeatBtn.setAttribute("aria-pressed", String(repeatOn));
  els.repeatBtn.title = repeatOn ? "Repeat track: ON (R)" : "Repeat track: OFF (R)";

  const crossfadeOn = isCrossfadeEnabled();
  const crossfadeSec = getCrossfadeSeconds();
  els.crossfadeBtn.classList.toggle("active", crossfadeOn);
  els.crossfadeBtn.setAttribute("aria-pressed", String(crossfadeOn));
  els.crossfadeBtn.title = crossfadeOn ? `Crossfade: ON (${crossfadeSec}s)` : `Crossfade: OFF (${crossfadeSec}s)`;

  els.volumeSlider.value = String(state.muted ? 0 : state.volume);
  setSliderFill(els.volumeSlider, state.muted ? 0 : state.volume);
  els.muteBtn.classList.toggle("muted", state.muted || state.volume === 0);
}

function renderAll() {
  renderHeader();
  renderIdeas();
  renderStream();
  renderInfoDrawer();
  renderPlayer();
}

function applySnapshot(snapshot) {
  if (!snapshot) return;
  if (snapshot.config) state.config = snapshot.config;
  if (snapshot.radio) state.radio = snapshot.radio;
  if (snapshot.activeServer) state.activeServer = snapshot.activeServer;
  if (Array.isArray(snapshot.defaultLyricSeeds)) state.defaultLyricSeeds = snapshot.defaultLyricSeeds;
  if (Array.isArray(snapshot.tracks)) state.tracks = snapshot.tracks;

  if (!state.selectedTrackId || !getTrackById(state.selectedTrackId)) {
    state.selectedTrackId = state.radio?.currentTrackId || state.tracks[0]?.id || null;
  }

  // Manage live elapsed timer while generating
  if (state.radio?.generating && !elapsedTimerInterval) {
    elapsedTimerInterval = setInterval(() => {
      const tag = $("genElapsedTag");
      const gen = state.radio?.generating;
      if (tag && gen) {
        const sec = Math.max(0, Math.floor((Date.now() - gen.startedAt) / 1000));
        tag.textContent = `${gen.stage === "audio" ? "ACE-STEP" : "LLM"} · ${sec}s`;
      }
    }, 1000);
  } else if (!state.radio?.generating && elapsedTimerInterval) {
    clearInterval(elapsedTimerInterval);
    elapsedTimerInterval = null;
  }

  renderAll();
}

// ---------------- Settings Modal ----------------

function getSelectedThinkingLevel() {
  const active = els.pgThinkingGroup?.querySelector(".seg-btn.active");
  return active?.dataset.thinking || "none";
}

function setSelectedThinkingLevel(level) {
  const normalized = ["none", "low", "medium", "high"].includes(level) ? level : "none";
  els.pgThinkingGroup?.querySelectorAll(".seg-btn").forEach((btn) => {
    const isMatch = btn.dataset.thinking === normalized;
    btn.classList.toggle("active", isMatch);
    btn.setAttribute("aria-checked", String(isMatch));
  });
}

function parseSeedsText(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function updateSeedsUiState() {
  const enabled = els.lyricSeedsEnabled.checked;
  els.lyricSeedsField.classList.toggle("dimmed", !enabled);
  const count = parseSeedsText(els.lyricSeedsInput.value).length;
  els.lyricSeedsCount.textContent = `${count} ${count === 1 ? "seed" : "seeds"}`;
}

function setActiveSettingsTab(tabName) {
  els.settingsTabs?.querySelectorAll(".modal-tab").forEach((btn) => {
    const active = btn.dataset.settingsTab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  els.settingsForm?.querySelectorAll(".modal-tab-panel").forEach((panel) => {
    panel.classList.toggle("hidden", panel.dataset.tabPanel !== tabName);
  });
}

function openSettingsModal() {
  const pg = state.config?.promptGenerator || {};
  const ace = state.config?.acestep || {};
  const srv = state.config?.server || {};
  const ls = state.config?.lyricSeeds || {};

  els.pgEndpoint.value = pg.endpointUrl || "";
  els.pgApiKey.value = pg.apiKey || "";
  els.pgModelId.value = pg.modelId || "";
  setSelectedThinkingLevel(pg.thinkingLevel || "none");
  els.pgAutoRefreshIdeas.checked = pg.autoRefreshIdeas !== false;

  els.aceEndpoint.value = ace.endpointUrl || "";
  els.aceApiKey.value = ace.apiKey || "";
  els.aceModelId.value = ace.modelId || "";

  els.serverHost.value = srv.host || "127.0.0.1";
  els.serverPort.value = String(srv.port || 3737);
  els.activeServerHint.textContent = state.activeServer
    ? `Active: ${state.activeServer.host}:${state.activeServer.port}`
    : "";
  if (els.configPathNote && state.activeServer?.dataDir) {
    const sep = state.activeServer.dataDir.includes("\\") ? "\\" : "/";
    els.configPathNote.textContent = `${state.activeServer.dataDir}${sep}config.json`;
  }

  els.lyricSeedsEnabled.checked = ls.enabled !== false;
  els.lyricSeedsInput.value = Array.isArray(ls.seeds) ? ls.seeds.join("\n") : "";
  updateSeedsUiState();

  setActiveSettingsTab("models");
  els.pgTestResult.classList.add("hidden");
  els.aceTestResult.classList.add("hidden");
  els.settingsModal.classList.remove("hidden");
}

function closeSettingsModal() {
  els.settingsModal.classList.add("hidden");
}

async function runEndpointTest(target) {
  const isPg = target === "promptGenerator";
  const btn = isPg ? els.testPromptBtn : els.testAcestepBtn;
  const box = isPg ? els.pgTestResult : els.aceTestResult;
  const payloadConfig = isPg
    ? {
        endpointUrl: els.pgEndpoint.value.trim(),
        apiKey: els.pgApiKey.value.trim(),
        modelId: els.pgModelId.value.trim(),
      }
    : {
        endpointUrl: els.aceEndpoint.value.trim(),
        apiKey: els.aceApiKey.value.trim(),
        modelId: els.aceModelId.value.trim(),
      };

  btn.disabled = true;
  btn.textContent = "Testing...";
  box.className = "test-result";
  box.textContent = "Contacting endpoint...";

  try {
    const res = await api("/api/config/test", {
      method: "POST",
      body: JSON.stringify({ target, config: payloadConfig }),
    });
    box.className = `test-result ${res.ok ? "ok" : "err"}`;
    box.textContent = res.ok ? `✓ ${res.message}` : `✕ ${res.message}`;
  } catch (err) {
    box.className = "test-result err";
    box.textContent = `✕ ${err.message}`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Test Connection";
  }
}

// ---------------- Event Listeners ----------------

els.steeringForm.addEventListener("submit", (e) => {
  e.preventDefault();
  queueNextFromSteering();
});

els.steeringInput.addEventListener("input", () => {
  state.steeringDirty = true;
  renderIdeas();
});

els.steeringInput.addEventListener("blur", () => {
  if (!state.steeringDirty) return;
  const prompt = els.steeringInput.value.trim();
  state.steeringDirty = false;
  state.lastServerSteeringPrompt = prompt;
  api("/api/steering", {
    method: "POST",
    body: JSON.stringify({ prompt }),
  }).catch(() => {});
});

els.persistentToggle.addEventListener("click", togglePersistent);

els.ideasList.addEventListener("click", (e) => {
  const chip = e.target.closest(".idea-chip");
  if (!chip) return;
  toggleIdeaChip(chip.dataset.idea);
});

els.refreshIdeasBtn.addEventListener("click", async () => {
  if (els.refreshIdeasBtn.disabled) return;
  els.refreshIdeasBtn.classList.add("spinning");
  els.refreshIdeasBtn.disabled = true;
  try {
    const res = await api("/api/ideas/refresh", { method: "POST" });
    if (res.state) applySnapshot(res.state);
  } catch (err) {
    showToast(`Could not refresh ideas: ${err.message}`);
    els.refreshIdeasBtn.classList.remove("spinning");
    els.refreshIdeasBtn.disabled = false;
  }
});

els.allowInstrumentalToggle.addEventListener("change", async () => {
  const allowInstrumental = els.allowInstrumentalToggle.checked;
  try {
    const res = await api("/api/steering", {
      method: "POST",
      body: JSON.stringify({ allowInstrumental }),
    });
    state.config = res.config;
    showToast(allowInstrumental ? "Instrumental tracks allowed" : "Vocals only — instrumental tracks disabled");
  } catch (err) {
    els.allowInstrumentalToggle.checked = !allowInstrumental;
    showToast(err.message);
  }
});

document.querySelectorAll(".filter-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    state.filter = tab.dataset.filter;
    document.querySelectorAll(".filter-tab").forEach((t) => {
      const active = t === tab;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", String(active));
    });
    renderStream();
  });
});

els.streamContent.addEventListener("click", (e) => {
  const card = e.target.closest(".track-card[data-track-id]");
  if (!card) return;
  const trackId = card.dataset.trackId;
  const actionBtn = e.target.closest("[data-action]");
  const action = actionBtn?.dataset.action;

  if (action === "like") {
    e.stopPropagation();
    rateTrack(trackId, "liked");
    return;
  }
  if (action === "dislike") {
    e.stopPropagation();
    rateTrack(trackId, "disliked");
    return;
  }
  if (action === "delete") {
    e.stopPropagation();
    deleteTrack(trackId);
    return;
  }
  if (action === "play-toggle") {
    e.stopPropagation();
    state.selectedTrackId = trackId;
    if (trackId === state.radio?.currentTrackId) {
      startOrTogglePlayback();
    } else {
      playSpecificTrack(trackId);
    }
    return;
  }

  // Clicking anywhere else on the track row only selects/highlights it to inspect in Song Info
  state.selectedTrackId = trackId;
  renderStream();
  renderInfoDrawer();
});

async function toggleRepeat() {
  const nextVal = !isRepeatEnabled();
  try {
    const res = await api("/api/player", {
      method: "POST",
      body: JSON.stringify({ repeat: nextVal }),
    });
    state.config = res.config;
    renderPlayer();
    showToast(nextVal ? "Repeat track enabled" : "Repeat track disabled");
  } catch (err) {
    showToast(err.message);
  }
}

els.repeatBtn.addEventListener("click", toggleRepeat);
els.playPauseBtn.addEventListener("click", startOrTogglePlayback);
els.nextBtn.addEventListener("click", () => advanceTrack({ crossfade: false }));
els.prevBtn.addEventListener("click", playPreviousTrack);

els.playerLikeBtn.addEventListener("click", () => {
  if (state.radio?.currentTrackId) rateTrack(state.radio.currentTrackId, "liked");
});
els.playerDislikeBtn.addEventListener("click", () => {
  if (state.radio?.currentTrackId) rateTrack(state.radio.currentTrackId, "disliked");
});

els.crossfadeBtn.addEventListener("click", async () => {
  const nextVal = !isCrossfadeEnabled();
  if (!nextVal && crossfading) {
    cancelCrossfade();
  }
  try {
    const res = await api("/api/player", {
      method: "POST",
      body: JSON.stringify({ crossfade: nextVal }),
    });
    state.config = res.config;
    renderPlayer();
    showToast(
      nextVal ? `Crossfade enabled (${getCrossfadeSeconds()}s)` : "Crossfade disabled",
      { key: "crossfade" }
    );
  } catch (err) {
    showToast(err.message);
  }
});

let crossfadeSaveTimer = null;
els.crossfadeBtn.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (!e.deltaY) return;
    const step = e.deltaY < 0 ? 1 : -1;
    const current = getCrossfadeSeconds();
    const nextSec = Math.max(1, Math.min(10, current + step));
    if (nextSec === current) return;

    if (!state.config) state.config = {};
    if (!state.config.player) state.config.player = { crossfade: true, crossfadeSeconds: 3, repeat: false };
    state.config.player.crossfadeSeconds = nextSec;
    renderPlayer();
    showToast(`Crossfade duration: ${nextSec}s`, { key: "crossfade" });

    if (crossfadeSaveTimer) clearTimeout(crossfadeSaveTimer);
    crossfadeSaveTimer = setTimeout(() => {
      crossfadeSaveTimer = null;
      api("/api/player", {
        method: "POST",
        body: JSON.stringify({ crossfadeSeconds: nextSec }),
      }).catch((err) => showToast(err.message));
    }, 220);
  },
  { passive: false }
);

els.seekSlider.addEventListener("input", () => {
  state.isSeeking = true;
  const deck = activeDeck();
  const dur = Number.isFinite(deck.duration) && deck.duration > 0 ? deck.duration : getCurrentTrack()?.duration || 0;
  const ratio = Number(els.seekSlider.value) / 100;
  setSliderFill(els.seekSlider, ratio);
  els.currentTimeLabel.textContent = formatTime(dur * ratio);
});

els.seekSlider.addEventListener("change", () => {
  const deck = activeDeck();
  const dur = Number.isFinite(deck.duration) && deck.duration > 0 ? deck.duration : 0;
  if (dur > 0) {
    deck.currentTime = (Number(els.seekSlider.value) / 100) * dur;
    autoAdvanceTriggeredFor = null;
  }
  state.isSeeking = false;
});

els.volumeSlider.addEventListener("input", () => {
  state.volume = Number(els.volumeSlider.value);
  state.muted = state.volume === 0;
  localStorage.setItem("aifm_volume", String(state.volume));
  decks.forEach((d) => {
    if (!crossfading) d.volume = effectiveVolume();
  });
  renderPlayer();
});

els.muteBtn.addEventListener("click", () => {
  state.muted = !state.muted;
  if (!state.muted && state.volume === 0) state.volume = 0.7;
  decks.forEach((d) => {
    if (!crossfading) d.volume = effectiveVolume();
  });
  renderPlayer();
});

els.toggleSidebarBtn.addEventListener("click", () => {
  state.sidebarOpen = !state.sidebarOpen;
  renderInfoDrawer();
});

els.closeSidebarBtn.addEventListener("click", () => {
  state.sidebarOpen = false;
  renderInfoDrawer();
});

els.openSettingsBtn.addEventListener("click", openSettingsModal);
els.errorSettingsBtn.addEventListener("click", openSettingsModal);
els.errorRetryBtn.addEventListener("click", queueNextFromSteering);
els.modelStatusPill.addEventListener("click", () => {
  if (state.radio?.status === "error") openSettingsModal();
});
els.closeSettingsBtn.addEventListener("click", closeSettingsModal);
els.cancelSettingsBtn.addEventListener("click", closeSettingsModal);

els.settingsTabs.addEventListener("click", (e) => {
  const btn = e.target.closest(".modal-tab[data-settings-tab]");
  if (!btn) return;
  setActiveSettingsTab(btn.dataset.settingsTab);
});

els.lyricSeedsEnabled.addEventListener("change", updateSeedsUiState);
els.lyricSeedsInput.addEventListener("input", updateSeedsUiState);
els.resetSeedsBtn.addEventListener("click", () => {
  if (state.defaultLyricSeeds.length > 0) {
    els.lyricSeedsInput.value = state.defaultLyricSeeds.join("\n");
    updateSeedsUiState();
    showToast("Default lyric seeds restored (click Save to apply)");
  }
});

document.querySelectorAll(".eye-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const input = $(btn.dataset.toggleTarget);
    if (!input) return;
    input.type = input.type === "password" ? "text" : "password";
  });
});

els.pgThinkingGroup.addEventListener("click", (e) => {
  const btn = e.target.closest(".seg-btn[data-thinking]");
  if (!btn) return;
  setSelectedThinkingLevel(btn.dataset.thinking);
});

els.testPromptBtn.addEventListener("click", () => runEndpointTest("promptGenerator"));
els.testAcestepBtn.addEventListener("click", () => runEndpointTest("acestep"));

els.settingsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!els.settingsForm.checkValidity()) {
    setActiveSettingsTab("models");
    els.settingsForm.reportValidity();
    return;
  }

  const nextServer = {
    host: els.serverHost.value.trim(),
    port: Number(els.serverPort.value),
  };
  const serverChanged =
    state.activeServer &&
    (nextServer.host !== state.activeServer.host || nextServer.port !== state.activeServer.port);

  try {
    const res = await api("/api/config", {
      method: "POST",
      body: JSON.stringify({
        server: nextServer,
        promptGenerator: {
          endpointUrl: els.pgEndpoint.value.trim(),
          apiKey: els.pgApiKey.value.trim(),
          modelId: els.pgModelId.value.trim(),
          thinkingLevel: getSelectedThinkingLevel(),
          autoRefreshIdeas: els.pgAutoRefreshIdeas.checked,
        },
        acestep: {
          endpointUrl: els.aceEndpoint.value.trim(),
          apiKey: els.aceApiKey.value.trim(),
          modelId: els.aceModelId.value.trim(),
        },
        lyricSeeds: {
          enabled: els.lyricSeedsEnabled.checked,
          seeds: parseSeedsText(els.lyricSeedsInput.value),
        },
      }),
    });
    state.config = res.config;
    closeSettingsModal();
    renderAll();
    showToast(
      serverChanged
        ? `Configuration saved — restart server to listen on ${nextServer.host}:${nextServer.port}`
        : "Configuration saved"
    );
  } catch (err) {
    showToast(`Failed to save: ${err.message}`);
  }
});

// Keyboard shortcuts
document.addEventListener("keydown", (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return;
  if (!els.settingsModal.classList.contains("hidden")) {
    if (e.key === "Escape") closeSettingsModal();
    return;
  }

  if (e.code === "Space") {
    e.preventDefault();
    startOrTogglePlayback();
  } else if (e.key === "n" || e.key === "N") {
    advanceTrack({ crossfade: false });
  } else if (e.key === "p" || e.key === "P") {
    playPreviousTrack();
  } else if (e.key === "l" || e.key === "L") {
    if (state.radio?.currentTrackId) rateTrack(state.radio.currentTrackId, "liked");
  } else if (e.key === "r" || e.key === "R") {
    toggleRepeat();
  }
});

// ---------------- Drawer Resize ----------------

const DEFAULT_DRAWER_WIDTH = 344;
const MIN_DRAWER_WIDTH = 280;
const MAX_DRAWER_WIDTH = 640;

function clampDrawerWidth(px) {
  const dynamicMax = Math.max(MIN_DRAWER_WIDTH, Math.min(MAX_DRAWER_WIDTH, Math.floor(window.innerWidth * 0.6)));
  return Math.max(MIN_DRAWER_WIDTH, Math.min(dynamicMax, Math.round(px)));
}

function applyDrawerWidth(px, { persist = false } = {}) {
  const clamped = clampDrawerWidth(px);
  document.documentElement.style.setProperty("--drawer-width", `${clamped}px`);
  if (persist) {
    localStorage.setItem("aifm_drawer_width", String(clamped));
  }
  return clamped;
}

function initDrawerResizer() {
  const saved = Number(localStorage.getItem("aifm_drawer_width"));
  if (Number.isFinite(saved) && saved >= MIN_DRAWER_WIDTH) {
    applyDrawerWidth(saved);
  }

  let isDragging = false;
  let lastWidth = Number.isFinite(saved) && saved >= MIN_DRAWER_WIDTH ? saved : DEFAULT_DRAWER_WIDTH;

  els.drawerResizer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !state.sidebarOpen) return;
    isDragging = true;
    els.drawerResizer.setPointerCapture(e.pointerId);
    els.drawerResizer.classList.add("dragging");
    document.body.classList.add("resizing-drawer");
    e.preventDefault();
  });

  els.drawerResizer.addEventListener("pointermove", (e) => {
    if (!isDragging) return;
    const rawWidth = window.innerWidth - e.clientX;
    lastWidth = applyDrawerWidth(rawWidth);
  });

  const endDrag = (e) => {
    if (!isDragging) return;
    isDragging = false;
    if (e && els.drawerResizer.hasPointerCapture(e.pointerId)) {
      els.drawerResizer.releasePointerCapture(e.pointerId);
    }
    els.drawerResizer.classList.remove("dragging");
    document.body.classList.remove("resizing-drawer");
    applyDrawerWidth(lastWidth, { persist: true });
  };

  els.drawerResizer.addEventListener("pointerup", endDrag);
  els.drawerResizer.addEventListener("pointercancel", endDrag);

  els.drawerResizer.addEventListener("dblclick", () => {
    lastWidth = applyDrawerWidth(DEFAULT_DRAWER_WIDTH, { persist: true });
  });

  window.addEventListener("resize", () => {
    applyDrawerWidth(lastWidth);
  });
}

// ---------------- Boot & SSE ----------------

function connectEvents() {
  const es = new EventSource("/api/events");
  es.addEventListener("state", (evt) => {
    try {
      applySnapshot(JSON.parse(evt.data));
    } catch (err) {
      console.error("SSE parse error:", err);
    }
  });
  es.onerror = () => {
    // EventSource automatically reconnects
  };
}

async function init() {
  initDrawerResizer();
  setSliderFill(els.volumeSlider, state.volume);
  try {
    const snapshot = await api("/api/state");
    applySnapshot(snapshot);
  } catch (err) {
    showToast(`Failed to connect to AI.fm server: ${err.message}`);
  }
  connectEvents();
}

init();
