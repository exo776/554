(function () {
  'use strict';

  const E = window.GomokuEngine;
  const AI = window.GomokuAI;
  const ModelClass = window.GomokuModelModule && window.GomokuModelModule.GomokuModel;
  const { GameSession } = window.GomokuGame;
  const { AIClient } = window.GomokuAIClient;
  const { BoardView } = window.GomokuBoardView;

  const PREFS_KEY = 'gomoku-lite:prefs:v1';
  const GAME_KEY = 'gomoku-lite:game:v1';
  const DIFFICULTIES = ['beginner', 'standard', 'hard'];
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const $ = (id) => document.getElementById(id);

  function safeGet(key) {
    try { return window.localStorage.getItem(key); } catch (_) { return null; }
  }

  function safeSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (_) { /* 隐私模式下忽略 */ }
  }

  function loadPrefs() {
    const defaults = {
      difficulty: 'standard',
      mode: 'ai',
      humanPlayer: E.BLACK,
      sound: true,
      showNumbers: false,
      showCoords: false,
    };
    try {
      const raw = safeGet(PREFS_KEY);
      if (!raw) return defaults;
      const data = JSON.parse(raw);
      return {
        difficulty: DIFFICULTIES.includes(data.difficulty) ? data.difficulty : defaults.difficulty,
        mode: data.mode === 'pvp' ? 'pvp' : 'ai',
        humanPlayer: data.humanPlayer === E.WHITE ? E.WHITE : E.BLACK,
        sound: data.sound !== false,
        showNumbers: Boolean(data.showNumbers),
        showCoords: Boolean(data.showCoords),
      };
    } catch (_) {
      return defaults;
    }
  }

  const prefs = loadPrefs();

  class SoundFX {
    constructor() {
      this.ctx = null;
      this.noiseBuf = null;
    }

    unlock() {
      if (!prefs.sound) return;
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        if (!this.ctx) this.ctx = new Ctx();
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      } catch (_) { /* noop */ }
    }

    stone() {
      if (!prefs.sound) return;
      this.unlock();
      const ctx = this.ctx;
      if (!ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime;
      try {
        if (!this.noiseBuf) {
          const len = Math.floor(ctx.sampleRate * 0.04);
          this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
          const data = this.noiseBuf.getChannelData(0);
          for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.22));
        }
        const noise = ctx.createBufferSource();
        noise.buffer = this.noiseBuf;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = 1350;
        filter.Q.value = 1.1;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.5, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
        noise.connect(filter).connect(ng).connect(ctx.destination);
        noise.start(t);

        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(330, t);
        osc.frequency.exponentialRampToValueAtTime(120, t + 0.065);
        const og = ctx.createGain();
        og.gain.setValueAtTime(0.28, t);
        og.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
        osc.connect(og).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.09);
      } catch (_) { /* noop */ }
    }

    undo() {
      if (!prefs.sound) return;
      this.unlock();
      const ctx = this.ctx;
      if (!ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime;
      try {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(620, t);
        osc.frequency.exponentialRampToValueAtTime(310, t + 0.07);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.12, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
        osc.connect(g).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.09);
      } catch (_) { /* noop */ }
    }

    win() {
      if (!prefs.sound) return;
      this.unlock();
      const ctx = this.ctx;
      if (!ctx || ctx.state !== 'running') return;
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, i) => {
        const t = ctx.currentTime + i * 0.11;
        try {
          const osc = ctx.createOscillator();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, t);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.16, t + 0.015);
          g.gain.exponentialRampToValueAtTime(0.0008, t + 0.55);
          osc.connect(g).connect(ctx.destination);
          osc.start(t);
          osc.stop(t + 0.58);
        } catch (_) { /* noop */ }
      });
    }
  }

  const sound = new SoundFX();
  const session = new GameSession();
  const aiClient = new AIClient();

  let restored = false;
  try {
    const rawGame = safeGet(GAME_KEY);
    if (rawGame) {
      const data = JSON.parse(rawGame);
      restored = session.restore(data) && session.history.length > 0;
    }
  } catch (_) {
    restored = false;
  }

  if (!restored) {
    session.newGame({ mode: prefs.mode, humanPlayer: prefs.humanPlayer, difficulty: prefs.difficulty });
  } else {
    prefs.mode = session.mode;
    prefs.humanPlayer = session.humanPlayer;
    prefs.difficulty = session.difficulty;
  }

  let lastInference = null;
  let lastExecutionLabel = aiClient.getMode() === 'worker' ? 'Worker 推理' : '本机推理';
  let bannerDismissed = false;
  let toastTimer = 0;
  let lastThinkingToast = 0;
  let deferredInstallPrompt = null;
  let benchmarkDone = false;
  let gameDirty = false;

  const boardView = new BoardView($('board'), {
    showCoordinates: prefs.showCoords,
    showMoveNumbers: prefs.showNumbers,
    onPlace: handleHumanPlace,
  });

  function savePrefs() {
    safeSet(PREFS_KEY, JSON.stringify(prefs));
  }

  function saveGame() {
    safeSet(GAME_KEY, JSON.stringify(session.serialize()));
    gameDirty = false;
  }

  function showToast(message, duration = 2200) {
    const el = $('toast');
    el.textContent = message;
    el.hidden = false;
    document.body.dataset.lastToast = message;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, duration);
  }

  function lastMoveIndex() {
    return session.history.length ? session.history[session.history.length - 1].index : -1;
  }

  function findLastAiMove() {
    for (let i = session.history.length - 1; i >= 0; i--) {
      const m = session.history[i];
      if (m.source && m.source !== 'human') return m;
    }
    return null;
  }

  function updatePlayerLabels() {
    const isAi = session.mode === 'ai';
    $('black-label').textContent = isAi
      ? (session.humanPlayer === E.BLACK ? '你' : '小模型')
      : '黑方';
    $('white-label').textContent = isAi
      ? (session.humanPlayer === E.WHITE ? '你' : '小模型')
      : '白方';
    $('player-black').classList.toggle('is-turn', !session.status.over && session.turn === E.BLACK);
    $('player-white').classList.toggle('is-turn', !session.status.over && session.turn === E.WHITE);
    $('mode-label').textContent = isAi ? `人机 · ${AI.DIFFICULTIES[session.difficulty].label}` : '双人同屏';
  }

  function updateStatusText() {
    const el = $('status-message');
    const st = session.status;
    let text = '';
    if (st.over) {
      if (st.draw) text = '和棋 · 不分高下';
      else if (session.mode === 'ai') {
        text = st.winner === session.humanPlayer ? '你赢了！' : '小模型获胜';
      } else {
        text = st.winner === E.BLACK ? '黑棋获胜' : '白棋获胜';
      }
    } else if (session.mode === 'ai' && (session.aiThinking || session.turn !== session.humanPlayer)) {
      text = '小模型思考中';
    } else if (session.mode === 'ai') {
      text = '轮到你落子';
    } else {
      text = session.turn === E.BLACK ? '轮到黑棋' : '轮到白棋';
    }
    el.textContent = text;
    el.classList.toggle('is-thinking', !st.over && session.mode === 'ai' && (session.aiThinking || session.turn !== session.humanPlayer));
    $('move-number').textContent = session.history.length ? `第 ${session.history.length} 手` : '开局';

    const metaEl = $('think-meta');
    if (!st.over && session.aiThinking) {
      metaEl.textContent = '正在本机运行量化模型计算选点…';
    } else if (lastInference && lastInference.totalMs > 0) {
      const ms = lastInference.inferenceMs > 0 ? lastInference.inferenceMs : lastInference.totalMs;
      metaEl.textContent = `上步推理 ${ms.toFixed(1)} ms · ${lastInference.kindLabel || '模型选点'}`;
    } else {
      const lastAi = findLastAiMove();
      if (lastAi && lastAi.inferenceMs > 0) {
        metaEl.textContent = `上步推理 ${lastAi.inferenceMs.toFixed(1)} ms`;
      } else {
        metaEl.textContent = '15×15 · 无禁手 · 五连即胜';
      }
    }

    const mode = aiClient.getMode();
    lastExecutionLabel = mode === 'worker' ? 'Worker 推理' : '本机推理';
    $('exec-badge').textContent = lastExecutionLabel;
  }

  function kindLabelOf(kind) {
    switch (kind) {
      case 'win': return '一手制胜';
      case 'block': return '紧急封堵';
      case 'model': return '小模型选点';
      default: return '棋形选点';
    }
  }

  function renderBoardState() {
    const isAiWaiting = session.mode === 'ai' && (session.aiThinking || session.turn !== session.humanPlayer);
    boardView.setState({
      board: session.board,
      lastMove: lastMoveIndex(),
      winLine: session.status.line || [],
      turn: session.turn,
      interactive: !session.status.over && !isAiWaiting,
      history: session.history,
    });
    boardView.setOptions({
      showCoordinates: prefs.showCoords,
      showMoveNumbers: prefs.showNumbers,
    });
  }

  function renderResultBanner() {
    const banner = $('result-banner');
    if (!session.status.over || bannerDismissed) {
      banner.hidden = true;
      return;
    }
    const st = session.status;
    if (st.draw) {
      $('result-title').textContent = '握手言和';
      $('result-subtitle').textContent = `棋盘落满 225 子 · 不分胜负`;
    } else if (session.mode === 'ai') {
      const humanWon = st.winner === session.humanPlayer;
      $('result-title').textContent = humanWon ? '漂亮，你赢了' : '这局小模型胜';
      $('result-subtitle').textContent = `共 ${session.history.length} 手 · ${humanWon ? '你的连珠更为锋利' : '换档或换先后手再战一局'}`;
    } else {
      $('result-title').textContent = st.winner === E.BLACK ? '黑棋获胜' : '白棋获胜';
      $('result-subtitle').textContent = `共 ${session.history.length} 手 · 五连制胜`;
    }
    banner.hidden = false;
  }

  function renderControls() {
    document.querySelectorAll('#difficulty-control button[data-difficulty]').forEach((btn) => {
      const active = btn.dataset.difficulty === session.difficulty;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    $('btn-undo').disabled = !session.canUndo();
    $('btn-sound').setAttribute('aria-pressed', String(prefs.sound));

    document.querySelectorAll('#mode-control button[data-mode]').forEach((btn) => {
      const active = btn.dataset.mode === session.mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    document.querySelectorAll('#side-control button[data-side]').forEach((btn) => {
      const active = Number(btn.dataset.side) === session.humanPlayer;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    $('side-group').style.opacity = session.mode === 'ai' ? '' : '0.42';
    $('opt-numbers').checked = prefs.showNumbers;
    $('opt-coords').checked = prefs.showCoords;
    $('opt-sound').checked = prefs.sound;
  }

  function renderAll() {
    updatePlayerLabels();
    updateStatusText();
    renderControls();
    renderBoardState();
    renderResultBanner();
  }

  function afterMoveCommitted(playedByAi) {
    bannerDismissed = false;
    saveGame();
    sound.stone();
    renderAll();
    if (session.status.over) {
      sound.win();
      renderResultBanner();
      return;
    }
    if (!playedByAi && session.isAiTurn()) {
      requestAiMove();
    } else if (playedByAi && session.isAiTurn()) {
      // 极小概率兜底后仍需 AI 行动时继续
      requestAiMove();
    }
  }

  function handleHumanPlace(index) {
    if (session.status.over) return;
    if (session.mode === 'ai' && (session.aiThinking || session.turn !== session.humanPlayer)) {
      const now = Date.now();
      if (now - lastThinkingToast > 1600) {
        showToast('小模型正在思考，请稍候');
        lastThinkingToast = now;
      }
      return;
    }
    if (!E.isLegal(session.board, index)) return;
    bannerDismissed = false;
    const entry = session.play(index, { kind: 'human', source: 'human' });
    if (!entry) return;
    afterMoveCommitted(false);
  }

  function commitAiResult(gen, result, roundTripMs) {
    if (gen !== session.generation || !session.isAiTurn()) return false;
    let entry = null;
    if (result && Number.isInteger(result.index) && E.isLegal(session.board, result.index)) {
      entry = session.play(result.index, {
        kind: result.kind || 'model',
        source: result.source || 'model',
        inferenceMs: Number(result.inferenceMs) || 0,
      });
    }
    if (!entry) {
      const fallback = AI.chooseMove(session.board, session.turn, null, {
        difficulty: 'hard',
        lastMove: lastMoveIndex(),
      });
      if (fallback && E.isLegal(session.board, fallback.index)) {
        entry = session.play(fallback.index, { kind: fallback.kind, source: 'heuristic-fallback', inferenceMs: 0 });
      }
    }
    if (!entry) {
      session.aiThinking = false;
      renderAll();
      return false;
    }
    lastInference = {
      inferenceMs: result && Number(result.inferenceMs) || 0,
      totalMs: result && Number(result.totalMs) || roundTripMs,
      execution: result && result.execution || aiClient.getMode(),
      source: entry.source,
      kind: entry.kind,
      kindLabel: kindLabelOf(entry.kind),
    };
    if (lastInference.execution === 'worker') lastExecutionLabel = 'Worker 推理';
    afterMoveCommitted(true);
    return true;
  }

  function requestAiMove() {
    if (!session.isAiTurn() || session.aiThinking) return;
    const gen = session.generation;
    session.aiThinking = true;
    updateStatusText();
    renderBoardState();
    renderControls();

    const lastIdx = lastMoveIndex();
    const payload = {
      board: session.board,
      player: session.turn,
      difficulty: session.difficulty,
      lastMove: lastIdx,
    };
    const start = performance.now();

    Promise.resolve(aiClient.chooseMove(payload)).then((result) => {
      const elapsed = performance.now() - start;
      const minVisualMs = reducedMotion ? 80 : 250 + Math.random() * 90;
      const delay = Math.max(0, minVisualMs - elapsed);
      setTimeout(() => {
        commitAiResult(gen, result, elapsed);
      }, delay);
    }).catch(() => {
      if (gen !== session.generation || !session.isAiTurn()) return;
      commitAiResult(gen, null, performance.now() - start);
    });
  }

  function startNewGame(overrides = {}) {
    session.newGame({
      mode: overrides.mode || prefs.mode,
      humanPlayer: overrides.humanPlayer || prefs.humanPlayer,
      difficulty: overrides.difficulty || prefs.difficulty,
    });
    prefs.mode = session.mode;
    prefs.humanPlayer = session.humanPlayer;
    prefs.difficulty = session.difficulty;
    savePrefs();
    lastInference = null;
    bannerDismissed = false;
    saveGame();
    renderAll();
    if (session.isAiTurn()) requestAiMove();
  }

  function doUndo() {
    if (!session.canUndo()) {
      showToast('当前没有可撤回的棋步');
      return;
    }
    session.undo();
    bannerDismissed = false;
    sound.undo();
    saveGame();
    renderAll();
    if (session.isAiTurn()) requestAiMove();
  }

  // ---- 控件事件 ----

  $('btn-undo').addEventListener('click', doUndo);
  $('btn-new').addEventListener('click', () => {
    startNewGame();
    showToast('新一局开始');
  });
  $('btn-result-again').addEventListener('click', () => {
    startNewGame();
  });
  $('btn-result-close').addEventListener('click', () => {
    bannerDismissed = true;
    renderResultBanner();
  });

  $('btn-sound').addEventListener('click', () => {
    prefs.sound = !prefs.sound;
    savePrefs();
    if (prefs.sound) sound.unlock();
    renderControls();
    showToast(prefs.sound ? '落子音效已开启' : '落子音效已静音');
  });

  document.querySelectorAll('#difficulty-control button[data-difficulty]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const diff = btn.dataset.difficulty;
      if (!DIFFICULTIES.includes(diff)) return;
      const changed = session.difficulty !== diff;
      session.difficulty = diff;
      prefs.difficulty = diff;
      savePrefs();
      saveGame();
      renderAll();
      if (changed) {
        const label = AI.DIFFICULTIES[diff].label;
        showToast(`已切换为「${label}」难度`);
      }
      if (session.isAiTurn() && !session.aiThinking) requestAiMove();
    });
  });

  function openDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function closeDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }

  $('btn-settings').addEventListener('click', () => openDialog($('settings-dialog')));
  $('btn-model').addEventListener('click', () => {
    openDialog($('model-dialog'));
    if (!benchmarkDone) runBenchmark();
  });

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeDialog($(btn.dataset.close)));
  });

  document.querySelectorAll('.sheet-dialog').forEach((dialog) => {
    dialog.addEventListener('click', (e) => {
      if (e.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
      if (!inside) closeDialog(dialog);
    });
  });

  document.querySelectorAll('#mode-control button[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode === 'pvp' ? 'pvp' : 'ai';
      const changed = prefs.mode !== mode || session.mode !== mode;
      prefs.mode = mode;
      if (changed) {
        closeDialog($('settings-dialog'));
        startNewGame({ mode });
        showToast(mode === 'pvp' ? '已切换为双人同屏，黑棋先行' : (prefs.humanPlayer === E.BLACK ? '人机对弈：你执黑先手' : '人机对弈：你执白后手，小模型先行'));
      }
    });
  });

  document.querySelectorAll('#side-control button[data-side]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const side = Number(btn.dataset.side) === E.WHITE ? E.WHITE : E.BLACK;
      prefs.humanPlayer = side;
      closeDialog($('settings-dialog'));
      startNewGame({ mode: 'ai', humanPlayer: side });
      showToast(side === E.BLACK ? '你执黑先手' : '你执白后手，小模型执黑先行');
    });
  });

  $('opt-numbers').addEventListener('change', (e) => {
    prefs.showNumbers = e.target.checked;
    savePrefs();
    renderBoardState();
  });
  $('opt-coords').addEventListener('change', (e) => {
    prefs.showCoords = e.target.checked;
    savePrefs();
    renderBoardState();
  });
  $('opt-sound').addEventListener('change', (e) => {
    prefs.sound = e.target.checked;
    savePrefs();
    if (prefs.sound) sound.unlock();
    renderControls();
  });

  // PWA 安装
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $('btn-install').textContent = '安装到手机主屏幕';
    $('install-hint').textContent = '此浏览器已支持一键安装，安装后可全屏离线对弈。';
  });

  $('btn-install').addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      try {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
        showToast(choice && choice.outcome === 'accepted' ? '已开始安装到主屏幕' : '已取消安装');
      } catch (_) {
        showToast('当前环境暂不支持直接安装');
      }
      return;
    }
    const ua = navigator.userAgent || '';
    const isIOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    let tip = '';
    if (location.protocol === 'file:') {
      tip = '本地文件打开已可离线玩；若需安装为 App，请通过 http(s) 访问后添加到主屏幕。';
    } else if (isIOS) {
      tip = 'iPhone / iPad：请在 Safari 底部点「分享」图标，再选「添加到主屏幕」。';
    } else {
      tip = '请在浏览器菜单中选择「添加到主屏幕」或「安装应用」。若用局域网 IP 访问，部分浏览器要求 HTTPS 才显示安装按钮。';
    }
    $('install-hint').textContent = tip;
    showToast(tip, 3600);
  });

  // 首次手势解锁音频
  const unlockOnce = () => {
    sound.unlock();
    window.removeEventListener('pointerdown', unlockOnce, true);
    window.removeEventListener('keydown', unlockOnce, true);
  };
  window.addEventListener('pointerdown', unlockOnce, true);
  window.addEventListener('keydown', unlockOnce, true);

  // 每次落子/悔棋/新局都已同步 saveGame()；此处仅在仍有未保存脏数据时兜底写入，
  // 避免 beforeunload 在 localStorage.clear() 后把旧对局重新写回，或旧标签页覆盖新对局。
  window.addEventListener('beforeunload', () => {
    if (gameDirty) saveGame();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && gameDirty) saveGame();
  });
  window.addEventListener('pagehide', () => {
    if (gameDirty) saveGame();
  });

  // ---- AI 档案：真实指标 + 曲线 + 本机测速 ----

  function populateModelInfo() {
    const info = window.GOMOKU_MODEL_INFO || {};
    const s = info.trainingSummary || {};
    const pct = (v) => (Number(v) * 100).toFixed(1) + '%';
    const kib = info.quantizedBytes ? (info.quantizedBytes / 1024).toFixed(1) + ' KB' : '37.3 KB';

    $('model-size-inline').textContent = kib;
    $('m-size').textContent = kib;
    $('m-top1').textContent = pct(s.valTop1 != null ? s.valTop1 : 0.613);
    document.querySelector('.metric-caption').textContent = `验证集 Top-1 选点命中率（初始 ${pct(s.initialValTop1 != null ? s.initialValTop1 : 0.072)}）`;
    if (info.parameterCount) {
      $('m-arch').textContent = `500→64→64→1 · ${info.parameterCount.toLocaleString('en-US')} 参数`;
    }
    if (info.quantizedBytes) {
      $('m-bytes').textContent = `${info.quantizedBytes.toLocaleString('en-US')} 字节`;
    }
    $('m-top3').textContent = pct(s.valTop3 != null ? s.valTop3 : 0.86);
    $('m-loss').textContent = `${(s.initialValLoss != null ? s.initialValLoss : 2.4985).toFixed(4)} → ${(s.finalValLoss != null ? s.finalValLoss : 1.5981).toFixed(4)}`;
    $('m-raw-win').textContent = `${pct(s.rawImmediateWinRecall != null ? s.rawImmediateWinRecall : 0.94)}（200 例）`;
    $('m-block').textContent = `${pct(s.blockSelectionPassRate != null ? s.blockSelectionPassRate : 1)}（100 / 100）`;
    const singleCases = s.singleThreatBlockCases || 53;
    $('m-single-block').textContent = `${pct(s.singleThreatBlockPassRate != null ? s.singleThreatBlockPassRate : 1)}（${singleCases} / ${singleCases}）`;
    const rec = s.winLossDrawVsUntrained || { wins: 24, losses: 0, draws: 0 };
    $('m-record').textContent = `${rec.wins} 胜 ${rec.losses} 负 ${rec.draws} 平`;
    if (info.sha256) {
      $('m-hash').textContent = `SHA-256: ${info.sha256.slice(0, 16)}…${info.sha256.slice(-8)}`;
    }

    drawLearningCurve(Array.isArray(info.learningCurve) ? info.learningCurve : []);
  }

  function drawLearningCurve(curve) {
    const host = $('learning-curve');
    if (!curve.length) {
      host.textContent = '暂无曲线数据';
      return;
    }
    const W = 340;
    const H = 158;
    const padL = 36;
    const padR = 12;
    const padT = 16;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const losses = [];
    curve.forEach((d) => {
      if (Number.isFinite(d.trainLoss)) losses.push(d.trainLoss);
      if (Number.isFinite(d.valLoss)) losses.push(d.valLoss);
    });
    const minLoss = Math.min(...losses);
    const maxLoss = Math.max(...losses);
    const yMin = Math.floor((minLoss - 0.06) * 5) / 5;
    const yMax = Math.ceil((maxLoss + 0.04) * 5) / 5;
    const x = (i) => padL + (i / Math.max(1, curve.length - 1)) * plotW;
    const y = (v) => padT + (1 - (v - yMin) / Math.max(0.01, yMax - yMin)) * plotH;

    const parts = [];
    parts.push(`<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`);

    for (let g = 0; g <= 3; g++) {
      const val = yMin + (yMax - yMin) * (g / 3);
      const yy = y(val).toFixed(1);
      parts.push(`<line x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}" stroke="rgba(62,46,26,0.09)" stroke-width="1"/>`);
      parts.push(`<text x="${padL - 6}" y="${Number(yy) + 3}" text-anchor="end" font-size="9" fill="#9a8f81">${val.toFixed(2)}</text>`);
    }

    let splitIdx = curve.findIndex((d) => d.phase !== 'pretrain');
    if (splitIdx > 0) {
      const sx = ((x(splitIdx - 1) + x(splitIdx)) / 2).toFixed(1);
      parts.push(`<line x1="${sx}" y1="${padT - 4}" x2="${sx}" y2="${padT + plotH}" stroke="rgba(184,56,40,0.4)" stroke-width="1" stroke-dasharray="3 3"/>`);
      parts.push(`<text x="${Number(sx) + 5}" y="${padT + 7}" font-size="9" fill="#b83828">DAgger 自对弈</text>`);
    }

    const trainPts = curve.map((d, i) => `${x(i).toFixed(1)},${y(d.trainLoss).toFixed(1)}`).join(' ');
    const valPts = curve.map((d, i) => `${x(i).toFixed(1)},${y(d.valLoss).toFixed(1)}`).join(' ');
    parts.push(`<polyline points="${trainPts}" fill="none" stroke="#8c7b65" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`);
    parts.push(`<polyline points="${valPts}" fill="none" stroke="#b83828" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`);

    curve.forEach((d, i) => {
      const label = `${d.phase === 'pretrain' ? '预训练' : '微调'}第 ${d.epoch} 轮：训练 Loss ${d.trainLoss.toFixed(3)}，验证 Loss ${d.valLoss.toFixed(3)}，验证 Top-1 ${(d.valTop1 * 100).toFixed(1)}%`;
      parts.push(`<circle cx="${x(i).toFixed(1)}" cy="${y(d.valLoss).toFixed(1)}" r="2.8" fill="#b83828"><title>${label}</title></circle>`);
    });

    parts.push(`<text x="${x(0).toFixed(1)}" y="${H - 8}" font-size="9" fill="#9a8f81">预训练 1</text>`);
    parts.push(`<text x="${x(curve.length - 1).toFixed(1)}" y="${H - 8}" text-anchor="end" font-size="9" fill="#9a8f81">微调 10</text>`);
    parts.push('</svg>');
    host.innerHTML = parts.join('');
  }

  function runBenchmark() {
    if (!ModelClass) return;
    try {
      const model = ModelClass.createDefault();
      const board = E.createBoard();
      // 构造一盘典型中盘局面用于测速（20 手交替落子）
      const seq = [112, 113, 97, 111, 96, 128, 110, 127, 81, 95, 109, 126, 66, 80, 94, 125, 65, 79, 93, 124];
      seq.forEach((idx, i) => { board[idx] = i % 2 === 0 ? E.BLACK : E.WHITE; });
      const player = E.BLACK;
      const candidates = E.getCandidates(board, 2).slice(0, 36);
      const warm = 4;
      for (let i = 0; i < warm; i++) model.scoreCandidates(board, player, candidates, 124);

      const samples = [];
      const runs = 30;
      for (let r = 0; r < runs; r++) {
        const t0 = performance.now();
        model.scoreCandidates(board, player, candidates, 124);
        samples.push(performance.now() - t0);
      }
      samples.sort((a, b) => a - b);
      const median = samples[Math.floor(samples.length / 2)];
      benchmarkDone = true;
      window.__GOMOKU_BENCHMARK__ = { medianMsPerMove: median, candidates: candidates.length, runs };
      $('m-bench').textContent = `${median.toFixed(1)} ms / 手（${candidates.length} 候选点）`;
    } catch (err) {
      $('m-bench').textContent = '当前环境测速未完成';
    }
  }

  function warmupWorker() {
    // 后台预跑一次推理，预热 Worker 内模型反序列化，不修改当前对局
    const warmBoard = E.createBoard();
    warmBoard[112] = E.BLACK;
    aiClient.chooseMove({ board: warmBoard, player: E.WHITE, difficulty: 'standard', lastMove: 112 })
      .then(() => {
        lastExecutionLabel = aiClient.getMode() === 'worker' ? 'Worker 推理' : '本机推理';
        $('exec-badge').textContent = lastExecutionLabel;
      })
      .catch(() => {});
  }

  // ---- Service Worker ----

  if ('serviceWorker' in navigator && (location.protocol === 'http:' || location.protocol === 'https:')) {
    const markReady = () => { document.documentElement.dataset.swReady = '1'; };
    navigator.serviceWorker.register('./sw.js', { scope: './' })
      .then(() => navigator.serviceWorker.ready)
      .then(markReady)
      .catch(() => {});
    if (navigator.serviceWorker.controller) markReady();
  }

  populateModelInfo();
  renderAll();
  saveGame();

  if (restored) {
    showToast(`已恢复上次棋局（${session.history.length} 手）`);
  } else if (session.isAiTurn()) {
    requestAiMove();
  }

  setTimeout(runBenchmark, 250);
  setTimeout(warmupWorker, 350);

  window.__GOMOKU_APP__ = {
    session,
    aiClient,
    boardView,
    getPrefs: () => ({ ...prefs }),
    getLastInference: () => (lastInference ? { ...lastInference } : null),
    startNewGame,
    doUndo,
    runBenchmark,
  };
})();
