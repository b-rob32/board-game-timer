(() => {
  'use strict';

  // =========================================================
  // PALETTE & CONSTANTS
  // =========================================================

  const PALETTE = [
    { id: 'red',    name: 'Red',    bg: '#C92A2A', light: false },
    { id: 'blue',   name: 'Blue',   bg: '#1964D8', light: false },
    { id: 'orange', name: 'Orange', bg: '#F07119', light: true  },
    { id: 'white',  name: 'White',  bg: '#F2EFE9', light: true  },
    { id: 'green',  name: 'Green',  bg: '#1E8E4A', light: false },
    { id: 'brown',  name: 'Brown',  bg: '#7C4D2B', light: false },
    { id: 'yellow', name: 'Yellow', bg: '#EAB308', light: true  },
    { id: 'teal',   name: 'Teal',   bg: '#0D9488', light: false },
    { id: 'purple', name: 'Purple', bg: '#7E22CE', light: false },
    { id: 'pink',   name: 'Pink',   bg: '#DB2777', light: false },
  ];

  const STORAGE_SETUP_KEY = 'bgt_setup_v1';
  const STORAGE_GAME_KEY = 'bgt_active_game_v1';
  const TURN_DEBOUNCE_MS = 400;
  const LOW_TIME_THRESHOLD_MS = 60_000;
  const MAX_UNDO_HISTORY = 50;

  // =========================================================
  // STATE
  // =========================================================

  let setupState = loadSetupState();
  let gameState = null; // null when not in a game
  let editingColorIndex = null;
  let lastTurnSwitchAt = 0;
  let lastPersistSec = null;
  let rafId = null;
  let intervalId = null;
  let wakeLock = null;
  let pausedBeforeModal = false;

  // =========================================================
  // DOM REFERENCES
  // =========================================================

  const $ = (id) => document.getElementById(id);

  const metaThemeColor = $('meta-theme-color');
  const setupView = $('setup-view');
  const gameView = $('game-view');

  // Setup DOM
  const resumeBanner = $('resume-banner');
  const resumeDetails = $('resume-details');
  const btnResumeSaved = $('btn-resume-saved');
  const btnDiscardSaved = $('btn-discard-saved');
  const playerCountControl = $('player-count-control');
  const splitModeToggle = $('split-mode-toggle');
  const timePresets = $('time-presets');
  const inputTotalMinutes = $('input-total-minutes');
  const btnTimeMinus = $('btn-time-minus');
  const btnTimePlus = $('btn-time-plus');
  const splitLabel = $('split-label');
  const perPlayerPreview = $('per-player-preview');
  const allocationBar = $('allocation-bar');
  const playerRoster = $('player-roster');
  const btnResetEven = $('btn-reset-even');
  const btnShufflePlayers = $('btn-shuffle-players');
  const btnStartGame = $('btn-start-game');

  // Game DOM
  const btnPause = $('btn-pause');
  const iconPause = $('icon-pause');
  const iconPlay = $('icon-play');
  const labelPause = $('label-pause');
  const btnUndo = $('btn-undo');
  const btnMute = $('btn-mute');
  const iconSoundOn = $('icon-sound-on');
  const iconSoundOff = $('icon-sound-off');
  const btnReset = $('btn-reset');
  const tapSurface = $('tap-surface');
  const statusBadge = $('status-badge');
  const activePlayerName = $('active-player-name');
  const turnMeta = $('turn-meta');
  const mainClock = $('main-clock');
  const progressFill = $('progress-fill');
  const tapHint = $('tap-hint');
  const pausedOverlay = $('paused-overlay');
  const playerStrip = $('player-strip');

  // Modals
  const colorModal = $('color-modal');
  const colorSwatchGrid = $('color-swatch-grid');
  const btnCloseColor = $('btn-close-color');
  const resetModal = $('reset-modal');
  const summaryList = $('summary-list');
  const btnCancelReset = $('btn-cancel-reset');
  const btnRestartSame = $('btn-restart-same');
  const btnBackSetup = $('btn-back-setup');
  const btnResumeModal = $('btn-resume-modal');

  // =========================================================
  // AUDIO SYNTHESIZER (WEB AUDIO API)
  // =========================================================

  let audioCtx = null;

  function ensureAudio() {
    if (setupState.muted) return null;
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone({ freq, endFreq, duration, type = 'sine', gain = 0.16, delay = 0 }) {
    const ctx = ensureAudio();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
    }

    amp.gain.setValueAtTime(0.0001, now);
    amp.gain.exponentialRampToValueAtTime(gain, now + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(amp);
    amp.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function playTurnClick() {
    playTone({ freq: 520, endFreq: 310, duration: 0.075, type: 'triangle', gain: 0.22 });
    playTone({ freq: 1040, endFreq: 680, duration: 0.04, type: 'sine', gain: 0.08 });
  }

  function playUndoClick() {
    playTone({ freq: 340, endFreq: 240, duration: 0.08, type: 'triangle', gain: 0.16 });
  }

  function playLowTimeAlert() {
    playTone({ freq: 659.25, duration: 0.14, type: 'sine', gain: 0.18, delay: 0 });
    playTone({ freq: 880, duration: 0.22, type: 'sine', gain: 0.18, delay: 0.13 });
  }

  function playOvertimeAlert() {
    playTone({ freq: 440, duration: 0.18, type: 'sawtooth', gain: 0.14, delay: 0 });
    playTone({ freq: 330, duration: 0.24, type: 'sawtooth', gain: 0.15, delay: 0.2 });
    playTone({ freq: 293.66, duration: 0.32, type: 'triangle', gain: 0.18, delay: 0.44 });
  }

  function vibrate(pattern) {
    if (navigator.vibrate) {
      try {
        navigator.vibrate(pattern);
      } catch (_) {}
    }
  }

  // =========================================================
  // WAKE LOCK
  // =========================================================

  let wakeLockRequesting = false;

  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    if (wakeLock && !wakeLock.released) return;
    if (wakeLockRequesting) return;
    wakeLockRequesting = true;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      wakeLock = sentinel;
      sentinel.addEventListener('release', () => {
        if (wakeLock === sentinel) {
          wakeLock = null;
        }
      });
    } catch (_) {
      wakeLock = null;
    } finally {
      wakeLockRequesting = false;
    }
  }

  function releaseWakeLock() {
    if (wakeLock) {
      const sentinel = wakeLock;
      wakeLock = null;
      sentinel.release().catch(() => {});
    }
  }

  function reacquireWakeLockIfRunning() {
    if (document.visibilityState === 'visible' && gameState && !gameState.paused) {
      requestWakeLock();
    }
  }

  document.addEventListener('visibilitychange', reacquireWakeLockIfRunning);
  window.addEventListener('focus', reacquireWakeLockIfRunning);

  // =========================================================
  // HELPERS
  // =========================================================

  function getColorById(id) {
    return PALETTE.find((c) => c.id === id) || PALETTE[0];
  }

  function getDefaultPlayers() {
    return PALETTE.slice(0, 6).map((c) => ({
      colorId: c.id,
      customName: '',
      allocatedSec: 900,
      locked: false,
    }));
  }

  function loadSetupState() {
    const fallback = {
      playerCount: 4,
      totalMinutes: 60,
      splitMode: 'even',
      muted: false,
      players: getDefaultPlayers(),
    };
    try {
      const raw = localStorage.getItem(STORAGE_SETUP_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      const playerCount = clampInt(parsed.playerCount, 2, 6, 4);
      const totalMinutes = clampInt(parsed.totalMinutes, 2, 360, 60);
      const defaultSec = Math.round((totalMinutes * 60) / playerCount);
      return {
        playerCount,
        totalMinutes,
        splitMode: parsed.splitMode === 'custom' ? 'custom' : 'even',
        muted: Boolean(parsed.muted),
        players: Array.isArray(parsed.players) && parsed.players.length === 6
          ? parsed.players.map((p, i) => ({
              colorId: getColorById(p?.colorId || PALETTE[i].id).id,
              customName: typeof p?.customName === 'string' ? p.customName.slice(0, 18) : '',
              allocatedSec: typeof p?.allocatedSec === 'number' && p.allocatedSec > 0
                ? Math.round(p.allocatedSec)
                : defaultSec,
              locked: Boolean(p?.locked),
            }))
          : getDefaultPlayers(),
      };
    } catch (_) {
      return fallback;
    }
  }

  function saveSetupState() {
    try {
      localStorage.setItem(STORAGE_SETUP_KEY, JSON.stringify(setupState));
    } catch (_) {}
  }

  function loadSavedGame() {
    try {
      const raw = localStorage.getItem(STORAGE_GAME_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.players) || parsed.players.length < 2) {
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function saveActiveGame() {
    if (!gameState) return;
    try {
      const toStore = {
        ...gameState,
        // Always persist as paused so reopening later doesn't burn time while closed
        paused: true,
        lastTickAt: null,
      };
      localStorage.setItem(STORAGE_GAME_KEY, JSON.stringify(toStore));
    } catch (_) {}
  }

  function clearSavedGame() {
    try {
      localStorage.removeItem(STORAGE_GAME_KEY);
    } catch (_) {}
  }

  function clampInt(val, min, max, def) {
    const n = parseInt(val, 10);
    if (Number.isNaN(n)) return def;
    return Math.min(max, Math.max(min, n));
  }

  function getPerPlayerMs(totalMinutes, playerCount) {
    return Math.round((totalMinutes * 60 * 1000) / playerCount);
  }

  function getMinSec(totalMinutes, playerCount) {
    const totalSec = totalMinutes * 60;
    if (totalSec >= playerCount * 60) return 60;
    return Math.max(15, Math.floor(totalSec / (playerCount * 2)));
  }

  function getButtonStepSec(totalMinutes) {
    return totalMinutes >= 10 ? 60 : 15;
  }

  function getSliderStepSec(totalMinutes) {
    return totalMinutes >= 10 ? 30 : 15;
  }

  function resetEvenAllocations() {
    const totalSec = setupState.totalMinutes * 60;
    const count = setupState.playerCount;
    const each = Math.floor(totalSec / count);
    let rem = totalSec - each * count;
    for (let i = 0; i < count; i++) {
      setupState.players[i].allocatedSec = each + (rem > 0 ? 1 : 0);
      setupState.players[i].locked = false;
      if (rem > 0) rem -= 1;
    }
  }

  function normalizeCustomAllocations() {
    const count = setupState.playerCount;
    const totalSec = setupState.totalMinutes * 60;
    const minSec = getMinSec(setupState.totalMinutes, count);
    const active = setupState.players.slice(0, count);

    const currentSum = active.reduce((acc, p) => acc + (p.allocatedSec > 0 ? p.allocatedSec : 0), 0);
    if (currentSum <= 0) {
      resetEvenAllocations();
      return;
    }

    // Scale proportionally to totalSec while enforcing minSec floor
    const scaled = active.map((p) => Math.max(minSec, Math.round((p.allocatedSec / currentSum) * totalSec)));
    let diff = totalSec - scaled.reduce((a, b) => a + b, 0);

    // Fix rounding / floor-clamping residual without violating minSec
    let guard = 0;
    while (diff !== 0 && guard < 10000) {
      guard += 1;
      if (diff > 0) {
        // Add 1s to players in round-robin
        for (let i = 0; i < count && diff > 0; i++) {
          scaled[i] += 1;
          diff -= 1;
        }
      } else {
        // Subtract 1s from players that have slack above minSec (largest first)
        const candidates = scaled
          .map((sec, idx) => ({ sec, idx }))
          .filter((item) => item.sec > minSec)
          .sort((a, b) => b.sec - a.sec);
        if (candidates.length === 0) break;
        for (let i = 0; i < candidates.length && diff < 0; i++) {
          scaled[candidates[i].idx] -= 1;
          diff += 1;
        }
      }
    }

    for (let i = 0; i < count; i++) {
      setupState.players[i].allocatedSec = scaled[i];
    }
  }

  function getPlayerMaxSec(targetIdx) {
    const count = setupState.playerCount;
    const totalSec = setupState.totalMinutes * 60;
    const minSec = getMinSec(setupState.totalMinutes, count);

    let lockedOthersSum = 0;
    let unlockedOthersCount = 0;
    for (let i = 0; i < count; i++) {
      if (i === targetIdx) continue;
      if (setupState.players[i].locked) {
        lockedOthersSum += setupState.players[i].allocatedSec;
      } else {
        unlockedOthersCount += 1;
      }
    }
    if (unlockedOthersCount === 0) {
      return setupState.players[targetIdx].allocatedSec;
    }
    return Math.max(minSec, totalSec - lockedOthersSum - unlockedOthersCount * minSec);
  }

  function setPlayerAllocatedSec(targetIdx, desiredSec) {
    const count = setupState.playerCount;
    const totalSec = setupState.totalMinutes * 60;
    const minSec = getMinSec(setupState.totalMinutes, count);

    const others = [];
    let lockedOthersSum = 0;
    for (let i = 0; i < count; i++) {
      if (i === targetIdx) continue;
      if (setupState.players[i].locked) {
        lockedOthersSum += setupState.players[i].allocatedSec;
      } else {
        others.push(i);
      }
    }

    if (others.length === 0) return false;

    const maxAllowed = Math.max(minSec, totalSec - lockedOthersSum - others.length * minSec);
    const clampedTarget = Math.max(minSec, Math.min(maxAllowed, Math.round(desiredSec)));
    const prevSec = setupState.players[targetIdx].allocatedSec;
    if (clampedTarget === prevSec) return false;

    setupState.players[targetIdx].allocatedSec = clampedTarget;

    // Redistribute remaining budget across unlocked others
    const targetOthersSum = totalSec - lockedOthersSum - clampedTarget;
    const currentOthersSum = others.reduce((acc, i) => acc + setupState.players[i].allocatedSec, 0);
    const deltaForOthers = targetOthersSum - currentOthersSum;

    if (deltaForOthers < 0) {
      // Others need to give up time proportionally to their slack above minSec
      let toRemove = -deltaForOthers;
      const slackTotal = others.reduce(
        (acc, i) => acc + Math.max(0, setupState.players[i].allocatedSec - minSec),
        0
      );
      if (slackTotal > 0) {
        const removals = others.map((i) => {
          const slack = Math.max(0, setupState.players[i].allocatedSec - minSec);
          return Math.min(slack, Math.floor((slack / slackTotal) * toRemove));
        });
        others.forEach((i, k) => {
          setupState.players[i].allocatedSec -= removals[k];
          toRemove -= removals[k];
        });
      }
      // Distribute any remaining 1s removals from players with the most slack
      let guard = 0;
      while (toRemove > 0 && guard < 10000) {
        guard += 1;
        const sorted = [...others]
          .filter((i) => setupState.players[i].allocatedSec > minSec)
          .sort((a, b) => setupState.players[b].allocatedSec - setupState.players[a].allocatedSec);
        if (sorted.length === 0) break;
        for (let k = 0; k < sorted.length && toRemove > 0; k++) {
          setupState.players[sorted[k]].allocatedSec -= 1;
          toRemove -= 1;
        }
      }
    } else if (deltaForOthers > 0) {
      // Others gain time evenly
      const baseAdd = Math.floor(deltaForOthers / others.length);
      let rem = deltaForOthers - baseAdd * others.length;
      others.forEach((i) => {
        setupState.players[i].allocatedSec += baseAdd;
      });
      // Give remainder seconds to players currently with the least time
      const sorted = [...others].sort(
        (a, b) => setupState.players[a].allocatedSec - setupState.players[b].allocatedSec
      );
      for (let k = 0; k < sorted.length && rem > 0; k++) {
        setupState.players[sorted[k]].allocatedSec += 1;
        rem -= 1;
      }
    }

    return true;
  }

  function formatTime(ms) {
    if (ms > 0) {
      const totalSec = Math.ceil(ms / 1000);
      const mins = Math.floor(totalSec / 60);
      const secs = totalSec % 60;
      return `${mins}:${String(secs).padStart(2, '0')}`;
    }
    const absSec = Math.floor(Math.abs(ms) / 1000);
    const mins = Math.floor(absSec / 60);
    const secs = absSec % 60;
    const prefix = absSec > 0 ? '−' : '';
    return `${prefix}${mins}:${String(secs).padStart(2, '0')}`;
  }

  function playerDisplayName(player) {
    const trimmed = (player.customName || '').trim();
    if (trimmed) return trimmed;
    return getColorById(player.colorId).name;
  }

  // =========================================================
  // SETUP RENDERING & INTERACTIONS
  // =========================================================

  function renderAllocationBar() {
    const isCustom = setupState.splitMode === 'custom';
    allocationBar.classList.toggle('hidden', !isCustom);
    if (!isCustom) return;

    allocationBar.innerHTML = '';
    for (let i = 0; i < setupState.playerCount; i++) {
      const p = setupState.players[i];
      const color = getColorById(p.colorId);
      const seg = document.createElement('div');
      seg.className = 'allocation-seg';
      seg.style.flexGrow = String(p.allocatedSec);
      seg.style.backgroundColor = color.bg;
      allocationBar.appendChild(seg);
    }
  }

  function syncCustomTimeDOM() {
    if (setupState.splitMode !== 'custom') return;
    const minSec = getMinSec(setupState.totalMinutes, setupState.playerCount);
    const totalSec = setupState.totalMinutes * 60;
    const rows = playerRoster.children;

    for (let i = 0; i < setupState.playerCount; i++) {
      const p = setupState.players[i];
      const row = rows[i];
      if (!row) continue;

      const maxSec = getPlayerMaxSec(i);
      const canAdjust = !p.locked && maxSec > minSec;

      const badge = row.querySelector('.roster-time-badge');
      if (badge) badge.textContent = formatTime(p.allocatedSec * 1000);

      const slider = row.querySelector('.time-slider');
      if (slider) {
        slider.min = String(minSec);
        slider.max = String(Math.max(minSec, totalSec - (setupState.playerCount - 1) * minSec));
        slider.value = String(p.allocatedSec);
        slider.disabled = !canAdjust;
      }

      const minusBtn = row.querySelector('.mini-step-minus');
      if (minusBtn) minusBtn.disabled = !canAdjust || p.allocatedSec <= minSec;

      const plusBtn = row.querySelector('.mini-step-plus');
      if (plusBtn) plusBtn.disabled = !canAdjust || p.allocatedSec >= maxSec;
    }

    renderAllocationBar();
  }

  function renderSetup() {
    const isCustom = setupState.splitMode === 'custom';
    if (isCustom) {
      normalizeCustomAllocations();
    } else {
      resetEvenAllocations();
    }

    // Player count buttons
    playerCountControl.querySelectorAll('.seg-btn').forEach((btn) => {
      const count = parseInt(btn.dataset.count, 10);
      const active = count === setupState.playerCount;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    // Split mode toggle
    splitModeToggle.querySelectorAll('.mode-pill').forEach((btn) => {
      const active = btn.dataset.mode === setupState.splitMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    btnResetEven.classList.toggle('hidden', !isCustom);

    // Total minutes input & preset highlight
    inputTotalMinutes.value = setupState.totalMinutes;
    timePresets.querySelectorAll('.preset-btn').forEach((btn) => {
      const mins = parseInt(btn.dataset.minutes, 10);
      btn.classList.toggle('active', mins === setupState.totalMinutes);
    });

    // Live split callout
    if (isCustom) {
      splitLabel.textContent = 'Total time budget';
      perPlayerPreview.textContent = `${setupState.totalMinutes}:00 max`;
    } else {
      splitLabel.textContent = 'Each player gets';
      const perMs = getPerPlayerMs(setupState.totalMinutes, setupState.playerCount);
      perPlayerPreview.textContent = formatTime(perMs);
    }
    renderAllocationBar();

    // Player roster
    const minSec = getMinSec(setupState.totalMinutes, setupState.playerCount);
    const totalSec = setupState.totalMinutes * 60;
    const sliderMaxBound = Math.max(minSec, totalSec - (setupState.playerCount - 1) * minSec);
    const btnStep = getButtonStepSec(setupState.totalMinutes);
    const sliderStep = getSliderStepSec(setupState.totalMinutes);

    playerRoster.innerHTML = '';
    for (let i = 0; i < setupState.playerCount; i++) {
      const p = setupState.players[i];
      const color = getColorById(p.colorId);

      const row = document.createElement('div');
      row.className = 'roster-row' + (isCustom ? ' is-custom' : '') + (isCustom && p.locked ? ' is-locked' : '');

      const mainLine = document.createElement('div');
      mainLine.className = 'roster-main';

      const idx = document.createElement('span');
      idx.className = 'roster-index';
      idx.textContent = String(i + 1);

      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'swatch-trigger';
      swatch.style.backgroundColor = color.bg;
      swatch.setAttribute('aria-label', `Change color for player ${i + 1} (${color.name})`);
      swatch.addEventListener('click', () => openColorPicker(i));

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'roster-name-input';
      input.maxLength = 18;
      input.placeholder = `${color.name} (optional name)`;
      input.value = p.customName;
      input.setAttribute('aria-label', `Player ${i + 1} name`);
      input.addEventListener('input', (e) => {
        setupState.players[i].customName = e.target.value;
        saveSetupState();
      });

      const timeBadge = document.createElement('span');
      timeBadge.className = 'roster-time-badge';
      timeBadge.textContent = formatTime(p.allocatedSec * 1000);

      mainLine.append(idx, swatch, input, timeBadge);

      if (isCustom) {
        const lockBtn = document.createElement('button');
        lockBtn.type = 'button';
        lockBtn.className = 'lock-btn' + (p.locked ? ' is-locked' : '');
        lockBtn.setAttribute('aria-pressed', String(p.locked));
        lockBtn.setAttribute('aria-label', p.locked ? `Unlock ${playerDisplayName(p)}'s time` : `Lock ${playerDisplayName(p)}'s time`);
        lockBtn.title = p.locked ? 'Unlock time' : 'Lock time while adjusting others';
        lockBtn.innerHTML = p.locked
          ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
          : '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';
        lockBtn.addEventListener('click', () => {
          setupState.players[i].locked = !setupState.players[i].locked;
          saveSetupState();
          renderSetup();
        });
        mainLine.appendChild(lockBtn);
      }

      row.appendChild(mainLine);

      if (isCustom) {
        const maxSec = getPlayerMaxSec(i);
        const canAdjust = !p.locked && maxSec > minSec;

        const controls = document.createElement('div');
        controls.className = 'roster-time-controls';

        const minusBtn = document.createElement('button');
        minusBtn.type = 'button';
        minusBtn.className = 'mini-step-btn mini-step-minus';
        minusBtn.textContent = '−';
        minusBtn.disabled = !canAdjust || p.allocatedSec <= minSec;
        minusBtn.setAttribute('aria-label', `Decrease ${playerDisplayName(p)}'s time`);
        minusBtn.addEventListener('click', () => {
          if (setPlayerAllocatedSec(i, setupState.players[i].allocatedSec - btnStep)) {
            saveSetupState();
            syncCustomTimeDOM();
          }
        });

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'time-slider';
        slider.style.setProperty('--slider-color', color.bg);
        slider.min = String(minSec);
        slider.max = String(sliderMaxBound);
        slider.step = String(sliderStep);
        slider.value = String(p.allocatedSec);
        slider.disabled = !canAdjust;
        slider.setAttribute('aria-label', `${playerDisplayName(p)}'s time allocation`);
        slider.addEventListener('input', (e) => {
          const val = parseInt(e.target.value, 10);
          setPlayerAllocatedSec(i, val);
          saveSetupState();
          syncCustomTimeDOM();
        });

        const plusBtn = document.createElement('button');
        plusBtn.type = 'button';
        plusBtn.className = 'mini-step-btn mini-step-plus';
        plusBtn.textContent = '+';
        plusBtn.disabled = !canAdjust || p.allocatedSec >= maxSec;
        plusBtn.setAttribute('aria-label', `Increase ${playerDisplayName(p)}'s time`);
        plusBtn.addEventListener('click', () => {
          if (setPlayerAllocatedSec(i, setupState.players[i].allocatedSec + btnStep)) {
            saveSetupState();
            syncCustomTimeDOM();
          }
        });

        controls.append(minusBtn, slider, plusBtn);
        row.appendChild(controls);
      }

      playerRoster.appendChild(row);
    }

    // Resume saved game banner
    const saved = loadSavedGame();
    if (saved) {
      const activeP = saved.players[saved.activeIndex];
      resumeDetails.textContent = `${saved.players.length} players · Round ${saved.round} · ${playerDisplayName(activeP)} (${formatTime(activeP.remainingMs)})`;
      resumeBanner.classList.remove('hidden');
    } else {
      resumeBanner.classList.add('hidden');
    }
  }

  function openColorPicker(playerIndex) {
    editingColorIndex = playerIndex;
    const currentId = setupState.players[playerIndex].colorId;
    colorSwatchGrid.innerHTML = '';

    PALETTE.forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch-option' + (c.id === currentId ? ' selected' : '');
      btn.style.backgroundColor = c.bg;
      btn.style.color = c.light ? '#111317' : '#ffffff';
      btn.setAttribute('aria-label', c.name);
      btn.title = c.name;
      if (c.id === currentId) btn.textContent = '✓';

      btn.addEventListener('click', () => {
        // If another active player already has this color, swap cleanly
        const otherIdx = setupState.players.findIndex(
          (p, idx) => idx !== editingColorIndex && p.colorId === c.id
        );
        if (otherIdx !== -1) {
          setupState.players[otherIdx].colorId = currentId;
        }
        setupState.players[editingColorIndex].colorId = c.id;
        saveSetupState();
        closeColorPicker();
        renderSetup();
      });

      colorSwatchGrid.appendChild(btn);
    });

    colorModal.classList.remove('hidden');
  }

  function closeColorPicker() {
    colorModal.classList.add('hidden');
    editingColorIndex = null;
  }

  // Setup event listeners
  playerCountControl.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    const prevCount = setupState.playerCount;
    const nextCount = clampInt(btn.dataset.count, 2, 6, 4);
    if (nextCount > prevCount && setupState.splitMode === 'custom') {
      const avgSec = Math.round((setupState.totalMinutes * 60) / nextCount);
      for (let i = prevCount; i < nextCount; i++) {
        setupState.players[i].allocatedSec = avgSec;
        setupState.players[i].locked = false;
      }
    }
    setupState.playerCount = nextCount;
    saveSetupState();
    renderSetup();
  });

  splitModeToggle.addEventListener('click', (e) => {
    const btn = e.target.closest('.mode-pill');
    if (!btn) return;
    const nextMode = btn.dataset.mode === 'custom' ? 'custom' : 'even';
    if (nextMode === setupState.splitMode) return;
    setupState.splitMode = nextMode;
    if (nextMode === 'even') {
      resetEvenAllocations();
    } else {
      normalizeCustomAllocations();
    }
    saveSetupState();
    renderSetup();
  });

  btnResetEven.addEventListener('click', () => {
    resetEvenAllocations();
    saveSetupState();
    renderSetup();
  });

  timePresets.addEventListener('click', (e) => {
    const btn = e.target.closest('.preset-btn');
    if (!btn) return;
    setupState.totalMinutes = clampInt(btn.dataset.minutes, 2, 360, 60);
    saveSetupState();
    renderSetup();
  });

  inputTotalMinutes.addEventListener('input', (e) => {
    const parsed = parseInt(e.target.value, 10);
    if (!Number.isNaN(parsed) && parsed >= 2 && parsed <= 360) {
      setupState.totalMinutes = parsed;
      if (setupState.splitMode === 'custom') {
        normalizeCustomAllocations();
        perPlayerPreview.textContent = `${setupState.totalMinutes}:00 max`;
        syncCustomTimeDOM();
      } else {
        resetEvenAllocations();
        const perMs = getPerPlayerMs(setupState.totalMinutes, setupState.playerCount);
        perPlayerPreview.textContent = formatTime(perMs);
        playerRoster.querySelectorAll('.roster-time-badge').forEach((el) => {
          el.textContent = formatTime(perMs);
        });
      }
      saveSetupState();
      timePresets.querySelectorAll('.preset-btn').forEach((btn) => {
        btn.classList.toggle('active', parseInt(btn.dataset.minutes, 10) === setupState.totalMinutes);
      });
    }
  });

  inputTotalMinutes.addEventListener('blur', () => {
    setupState.totalMinutes = clampInt(inputTotalMinutes.value, 2, 360, 60);
    saveSetupState();
    renderSetup();
  });

  btnTimeMinus.addEventListener('click', () => {
    setupState.totalMinutes = clampInt(setupState.totalMinutes - 5, 2, 360, 60);
    saveSetupState();
    renderSetup();
  });

  btnTimePlus.addEventListener('click', () => {
    setupState.totalMinutes = clampInt(setupState.totalMinutes + 5, 2, 360, 60);
    saveSetupState();
    renderSetup();
  });

  btnShufflePlayers.addEventListener('click', () => {
    const activeSlice = setupState.players.slice(0, setupState.playerCount);
    for (let i = activeSlice.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [activeSlice[i], activeSlice[j]] = [activeSlice[j], activeSlice[i]];
    }
    for (let i = 0; i < setupState.playerCount; i++) {
      setupState.players[i] = activeSlice[i];
    }
    saveSetupState();
    renderSetup();
  });

  btnCloseColor.addEventListener('click', closeColorPicker);
  colorModal.addEventListener('click', (e) => {
    if (e.target === colorModal) closeColorPicker();
  });

  btnStartGame.addEventListener('click', () => {
    ensureAudio();
    startNewGame();
  });

  btnResumeSaved.addEventListener('click', () => {
    ensureAudio();
    const saved = loadSavedGame();
    if (saved) {
      resumeExistingGame(saved);
    }
  });

  btnDiscardSaved.addEventListener('click', () => {
    clearSavedGame();
    renderSetup();
  });

  // =========================================================
  // GAME LIFECYCLE
  // =========================================================

  function startNewGame() {
    if (setupState.splitMode === 'custom') {
      normalizeCustomAllocations();
    } else {
      resetEvenAllocations();
    }

    const fallbackInitialMs = getPerPlayerMs(setupState.totalMinutes, setupState.playerCount);
    const players = setupState.players.slice(0, setupState.playerCount).map((p) => {
      const playerInitialMs = setupState.splitMode === 'custom'
        ? p.allocatedSec * 1000
        : fallbackInitialMs;
      return {
        colorId: p.colorId,
        customName: p.customName,
        initialMs: playerInitialMs,
        remainingMs: playerInitialMs,
        lowWarned: playerInitialMs <= LOW_TIME_THRESHOLD_MS + 15_000, // don't chime immediately on tiny test games
        overtimeWarned: false,
      };
    });

    gameState = {
      initialMs: fallbackInitialMs,
      totalMinutes: setupState.totalMinutes,
      players,
      activeIndex: 0,
      round: 1,
      turnCount: 0,
      paused: false,
      lastTickAt: Date.now(),
      history: [],
    };

    enterGameView();
    playTurnClick();
    vibrate(20);
  }

  function resumeExistingGame(saved) {
    gameState = {
      ...saved,
      history: Array.isArray(saved.history) ? saved.history : [],
      paused: true,
      lastTickAt: null,
    };
    enterGameView();
  }

  function enterGameView() {
    setupView.classList.add('hidden');
    gameView.classList.remove('hidden');
    buildPlayerStrip();
    applyActiveTheme();
    renderGame();
    saveActiveGame();
    startTickLoop();
    if (!gameState.paused) {
      requestWakeLock();
    }
  }

  function exitToSetup() {
    stopTickLoop();
    releaseWakeLock();
    clearSavedGame();
    gameState = null;
    resetModal.classList.add('hidden');
    gameView.classList.add('hidden');
    setupView.classList.remove('hidden');
    metaThemeColor.setAttribute('content', '#111317');
    renderSetup();
  }

  // =========================================================
  // TICK LOOP (DRIFT-FREE)
  // =========================================================

  function startTickLoop() {
    stopTickLoop();
    const step = () => {
      tick();
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    intervalId = setInterval(tick, 250);
  }

  function stopTickLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  }

  function tick() {
    if (!gameState || gameState.paused) return;

    const now = Date.now();
    if (gameState.lastTickAt === null) {
      gameState.lastTickAt = now;
      return;
    }

    const delta = now - gameState.lastTickAt;
    if (delta <= 0) return;

    gameState.lastTickAt = now;
    const active = gameState.players[gameState.activeIndex];
    active.remainingMs -= delta;

    // Low-time 1:00 chime
    if (!active.lowWarned && active.remainingMs <= LOW_TIME_THRESHOLD_MS && active.remainingMs > 0) {
      active.lowWarned = true;
      playLowTimeAlert();
      vibrate([30, 60, 30]);
    }

    // Overtime 0:00 alert
    if (!active.overtimeWarned && active.remainingMs <= 0) {
      active.overtimeWarned = true;
      playOvertimeAlert();
      vibrate([70, 50, 70, 50, 120]);
    }

    renderClockAndStrip();

    // Persist once per second
    const secBucket = Math.floor(now / 1000);
    if (secBucket !== lastPersistSec) {
      lastPersistSec = secBucket;
      saveActiveGame();
    }
  }

  // =========================================================
  // TURN ACTIONS
  // =========================================================

  function endTurn() {
    if (!gameState) return;

    // If paused, tapping the screen resumes cleanly instead of skipping a turn
    if (gameState.paused) {
      togglePause();
      return;
    }

    const now = Date.now();
    if (now - lastTurnSwitchAt < TURN_DEBOUNCE_MS) return;
    lastTurnSwitchAt = now;

    // Capture exact clock before switching
    tick();
    requestWakeLock();

    // Save undo snapshot
    gameState.history.push({
      activeIndex: gameState.activeIndex,
      round: gameState.round,
      turnCount: gameState.turnCount,
      players: gameState.players.map((p) => ({
        remainingMs: p.remainingMs,
        lowWarned: p.lowWarned,
        overtimeWarned: p.overtimeWarned,
      })),
    });
    if (gameState.history.length > MAX_UNDO_HISTORY) {
      gameState.history.shift();
    }

    // Advance to next player
    const nextIndex = (gameState.activeIndex + 1) % gameState.players.length;
    if (nextIndex === 0) {
      gameState.round += 1;
    }
    gameState.activeIndex = nextIndex;
    gameState.turnCount += 1;
    gameState.lastTickAt = Date.now();

    triggerTurnFlash();
    applyActiveTheme();
    renderGame();
    saveActiveGame();

    playTurnClick();
    vibrate(25);
  }

  function undoTurn() {
    if (!gameState || gameState.history.length === 0) return;

    const snap = gameState.history.pop();
    gameState.activeIndex = snap.activeIndex;
    gameState.round = snap.round;
    gameState.turnCount = snap.turnCount;
    snap.players.forEach((savedP, idx) => {
      gameState.players[idx].remainingMs = savedP.remainingMs;
      gameState.players[idx].lowWarned = savedP.lowWarned;
      gameState.players[idx].overtimeWarned = savedP.overtimeWarned;
    });
    gameState.lastTickAt = gameState.paused ? null : Date.now();

    applyActiveTheme();
    renderGame();
    saveActiveGame();
    playUndoClick();
    vibrate(18);
  }

  function togglePause() {
    if (!gameState) return;
    if (!gameState.paused) {
      tick();
      gameState.paused = true;
      gameState.lastTickAt = null;
      releaseWakeLock();
    } else {
      gameState.paused = false;
      gameState.lastTickAt = Date.now();
      requestWakeLock();
    }
    renderGame();
    saveActiveGame();
  }

  function toggleMute() {
    setupState.muted = !setupState.muted;
    saveSetupState();
    renderMuteButton();
    if (!setupState.muted) {
      ensureAudio();
      playTurnClick();
    }
  }

  function triggerTurnFlash() {
    gameView.classList.remove('turn-flash');
    // Force reflow to restart animation
    void gameView.offsetWidth;
    gameView.classList.add('turn-flash');
  }

  // =========================================================
  // GAME RENDERING
  // =========================================================

  function applyActiveTheme() {
    if (!gameState) return;
    const active = gameState.players[gameState.activeIndex];
    const color = getColorById(active.colorId);

    const root = gameView.style;
    root.setProperty('--player-bg', color.bg);
    if (color.light) {
      root.setProperty('--player-fg', '#111317');
      root.setProperty('--player-fg-muted', 'rgba(17, 19, 23, 0.72)');
      root.setProperty('--player-pill-bg', 'rgba(17, 19, 23, 0.14)');
      root.setProperty('--player-pill-hover', 'rgba(17, 19, 23, 0.24)');
      root.setProperty('--player-pill-border', 'rgba(17, 19, 23, 0.2)');
      root.setProperty('--player-track', 'rgba(17, 19, 23, 0.18)');
    } else {
      root.setProperty('--player-fg', '#ffffff');
      root.setProperty('--player-fg-muted', 'rgba(255, 255, 255, 0.8)');
      root.setProperty('--player-pill-bg', 'rgba(0, 0, 0, 0.26)');
      root.setProperty('--player-pill-hover', 'rgba(0, 0, 0, 0.4)');
      root.setProperty('--player-pill-border', 'rgba(255, 255, 255, 0.24)');
      root.setProperty('--player-track', 'rgba(255, 255, 255, 0.24)');
    }

    metaThemeColor.setAttribute('content', color.bg);
  }

  function buildPlayerStrip() {
    if (!gameState) return;
    playerStrip.innerHTML = '';
    gameState.players.forEach((p, idx) => {
      const color = getColorById(p.colorId);
      const item = document.createElement('div');
      item.className = 'strip-item';
      item.dataset.index = String(idx);

      const top = document.createElement('div');
      top.className = 'strip-top';

      const dot = document.createElement('span');
      dot.className = 'strip-dot';
      dot.style.backgroundColor = color.bg;

      const name = document.createElement('span');
      name.className = 'strip-name';
      name.textContent = playerDisplayName(p);

      const time = document.createElement('div');
      time.className = 'strip-time';
      time.textContent = formatTime(p.remainingMs);

      top.append(dot, name);
      item.append(top, time);
      playerStrip.appendChild(item);
    });
  }

  function renderMuteButton() {
    btnMute.setAttribute('aria-pressed', String(setupState.muted));
    btnMute.setAttribute('aria-label', setupState.muted ? 'Unmute sounds' : 'Mute sounds');
    iconSoundOn.classList.toggle('hidden', setupState.muted);
    iconSoundOff.classList.toggle('hidden', !setupState.muted);
  }

  function renderGame() {
    if (!gameState) return;

    const active = gameState.players[gameState.activeIndex];
    const nextIdx = (gameState.activeIndex + 1) % gameState.players.length;
    const nextPlayer = gameState.players[nextIdx];

    activePlayerName.textContent = playerDisplayName(active);
    turnMeta.textContent = `Round ${gameState.round} · Next: ${playerDisplayName(nextPlayer)}`;

    // Pause state UI
    iconPause.classList.toggle('hidden', gameState.paused);
    iconPlay.classList.toggle('hidden', !gameState.paused);
    labelPause.textContent = gameState.paused ? 'Resume' : 'Pause';
    btnPause.setAttribute('aria-label', gameState.paused ? 'Resume timer' : 'Pause timer');
    pausedOverlay.classList.toggle('hidden', !gameState.paused);

    // Undo button
    btnUndo.disabled = gameState.history.length === 0;

    // Fade tap hint after first few turns
    tapHint.classList.toggle('faded', gameState.turnCount >= 3);

    renderMuteButton();
    renderClockAndStrip();
  }

  function renderClockAndStrip() {
    if (!gameState) return;
    const active = gameState.players[gameState.activeIndex];
    const ms = active.remainingMs;
    const formatted = formatTime(ms);

    if (mainClock.textContent !== formatted) {
      mainClock.textContent = formatted;
    }

    const isOvertime = ms <= 0;
    const isLow = !isOvertime && ms <= LOW_TIME_THRESHOLD_MS;

    mainClock.classList.toggle('has-minus', isOvertime && Math.abs(ms) >= 1000);
    gameView.classList.toggle('state-overtime', isOvertime);
    gameView.classList.toggle('state-low-time', isLow);

    if (isOvertime) {
      statusBadge.textContent = 'Overtime';
      statusBadge.className = 'status-badge is-overtime';
    } else if (isLow) {
      statusBadge.textContent = 'Under 1 Min';
      statusBadge.className = 'status-badge is-low';
    } else {
      statusBadge.className = 'status-badge hidden';
    }

    // Progress bar (uses each player's own starting allocation)
    const playerInitialMs = active.initialMs || gameState.initialMs;
    const pct = Math.max(0, Math.min(100, (ms / playerInitialMs) * 100));
    progressFill.style.width = `${pct}%`;

    // Bottom strip updates
    const items = playerStrip.children;
    for (let i = 0; i < gameState.players.length; i++) {
      const p = gameState.players[i];
      const el = items[i];
      if (!el) continue;
      el.classList.toggle('is-active', i === gameState.activeIndex);
      el.classList.toggle('is-overtime', p.remainingMs <= 0);
      const timeEl = el.querySelector('.strip-time');
      const t = formatTime(p.remainingMs);
      if (timeEl && timeEl.textContent !== t) {
        timeEl.textContent = t;
      }
    }
  }

  // =========================================================
  // RESET / SUMMARY MODAL
  // =========================================================

  function openResetModal() {
    if (!gameState) return;
    pausedBeforeModal = gameState.paused;
    if (!gameState.paused) {
      tick();
      gameState.paused = true;
      gameState.lastTickAt = null;
      releaseWakeLock();
      renderGame();
    }

    summaryList.innerHTML = '';
    gameState.players.forEach((p) => {
      const color = getColorById(p.colorId);
      const row = document.createElement('div');
      row.className = 'summary-row';

      const left = document.createElement('div');
      left.className = 'summary-left';

      const dot = document.createElement('span');
      dot.className = 'strip-dot';
      dot.style.backgroundColor = color.bg;

      const name = document.createElement('span');
      name.textContent = playerDisplayName(p);

      const time = document.createElement('span');
      time.className = 'summary-time' + (p.remainingMs <= 0 ? ' is-overtime' : '');
      time.textContent = formatTime(p.remainingMs);

      left.append(dot, name);
      row.append(left, time);
      summaryList.appendChild(row);
    });

    resetModal.classList.remove('hidden');
  }

  function closeResetModal() {
    resetModal.classList.add('hidden');
    if (gameState && !pausedBeforeModal) {
      gameState.paused = false;
      gameState.lastTickAt = Date.now();
      requestWakeLock();
      renderGame();
    }
  }

  // =========================================================
  // GAME EVENT LISTENERS
  // =========================================================

  tapSurface.addEventListener('click', () => {
    endTurn();
  });

  btnPause.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePause();
  });

  btnUndo.addEventListener('click', (e) => {
    e.stopPropagation();
    undoTurn();
  });

  btnMute.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMute();
  });

  btnReset.addEventListener('click', (e) => {
    e.stopPropagation();
    openResetModal();
  });

  btnCancelReset.addEventListener('click', closeResetModal);
  btnResumeModal.addEventListener('click', closeResetModal);
  resetModal.addEventListener('click', (e) => {
    if (e.target === resetModal) closeResetModal();
  });

  btnRestartSame.addEventListener('click', () => {
    resetModal.classList.add('hidden');
    startNewGame();
  });

  btnBackSetup.addEventListener('click', () => {
    exitToSetup();
  });

  // Keyboard shortcuts (great for desktop or tablet keyboards)
  document.addEventListener('keydown', (e) => {
    if (!gameState || !resetModal.classList.contains('hidden')) return;
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      endTurn();
    } else if (e.key === 'p' || e.key === 'P') {
      togglePause();
    } else if (e.key === 'z' || e.key === 'Z') {
      undoTurn();
    } else if (e.key === 'm' || e.key === 'M') {
      toggleMute();
    } else if (e.key === 'Escape') {
      openResetModal();
    }
  });

  // =========================================================
  // INIT & SERVICE WORKER
  // =========================================================

  renderSetup();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
})();
