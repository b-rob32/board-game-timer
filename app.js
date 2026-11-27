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
  const timePresets = $('time-presets');
  const inputTotalMinutes = $('input-total-minutes');
  const btnTimeMinus = $('btn-time-minus');
  const btnTimePlus = $('btn-time-plus');
  const perPlayerPreview = $('per-player-preview');
  const playerRoster = $('player-roster');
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

  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    if (wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    } catch (_) {
      wakeLock = null;
    }
  }

  function releaseWakeLock() {
    if (wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && gameState && !gameState.paused) {
      requestWakeLock();
    }
  });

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
    }));
  }

  function loadSetupState() {
    const fallback = {
      playerCount: 4,
      totalMinutes: 60,
      muted: false,
      players: getDefaultPlayers(),
    };
    try {
      const raw = localStorage.getItem(STORAGE_SETUP_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        playerCount: clampInt(parsed.playerCount, 2, 6, 4),
        totalMinutes: clampInt(parsed.totalMinutes, 2, 360, 60),
        muted: Boolean(parsed.muted),
        players: Array.isArray(parsed.players) && parsed.players.length === 6
          ? parsed.players.map((p, i) => ({
              colorId: getColorById(p?.colorId || PALETTE[i].id).id,
              customName: typeof p?.customName === 'string' ? p.customName.slice(0, 18) : '',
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

  function renderSetup() {
    // Player count buttons
    playerCountControl.querySelectorAll('.seg-btn').forEach((btn) => {
      const count = parseInt(btn.dataset.count, 10);
      const active = count === setupState.playerCount;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    // Total minutes input & preset highlight
    inputTotalMinutes.value = setupState.totalMinutes;
    timePresets.querySelectorAll('.preset-btn').forEach((btn) => {
      const mins = parseInt(btn.dataset.minutes, 10);
      btn.classList.toggle('active', mins === setupState.totalMinutes);
    });

    // Live per-player split
    const perMs = getPerPlayerMs(setupState.totalMinutes, setupState.playerCount);
    perPlayerPreview.textContent = formatTime(perMs);

    // Player roster
    playerRoster.innerHTML = '';
    for (let i = 0; i < setupState.playerCount; i++) {
      const p = setupState.players[i];
      const color = getColorById(p.colorId);

      const row = document.createElement('div');
      row.className = 'roster-row';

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

      row.append(idx, swatch, input);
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
    setupState.playerCount = clampInt(btn.dataset.count, 2, 6, 4);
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
      saveSetupState();
      const perMs = getPerPlayerMs(setupState.totalMinutes, setupState.playerCount);
      perPlayerPreview.textContent = formatTime(perMs);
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
    const initialMs = getPerPlayerMs(setupState.totalMinutes, setupState.playerCount);
    const players = setupState.players.slice(0, setupState.playerCount).map((p) => ({
      colorId: p.colorId,
      customName: p.customName,
      remainingMs: initialMs,
      lowWarned: initialMs <= LOW_TIME_THRESHOLD_MS + 15_000, // don't chime immediately on tiny test games
      overtimeWarned: false,
    }));

    gameState = {
      initialMs,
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

    // Progress bar
    const pct = Math.max(0, Math.min(100, (ms / gameState.initialMs) * 100));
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
