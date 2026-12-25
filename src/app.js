(function () {
  'use strict';

  const PREFS_KEY = 'gomoku-lite:prefs:v1';
  const DEFAULT_PREFS = {
    mode: 'ai',
    playerSide: 1,
    difficulty: 'standard',
    showNumbers: false,
    showCoords: false,
    sound: true
  };

  function $(id) {
    return document.getElementById(id);
  }

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return Object.assign({}, DEFAULT_PREFS);
      const parsed = JSON.parse(raw);
      return Object.assign({}, DEFAULT_PREFS, parsed);
    } catch (_) {
      return Object.assign({}, DEFAULT_PREFS);
    }
  }

  function init() {
    const E = window.GomokuEngine;
    const { GameSession } = window.GomokuGame;
    const { AIClient } = window.GomokuAIClientModule;
    const { BoardView } = window.GomokuBoardView;
    const { GomokuModel } = window.GomokuModelModule;

    const prefs = loadPrefs();
    let model = null;
    try {
      model = GomokuModel.createDefault();
    } catch (_) {
      model = null;
    }

    const session = new GameSession({
      mode: prefs.mode,
      playerSide: prefs.playerSide,
      difficulty: prefs.difficulty,
      storage: localStorage
    });
    const hadSaved = session.load();
    if (hadSaved) {
      prefs.mode = session.mode;
      prefs.playerSide = session.playerSide;
      prefs.difficulty = session.difficulty;
    }

    const aiClient = new AIClient({ model, workerUrl: 'src/ai-worker.js' });
    let lastInference = null;
    let aiToken = 0;
    let resultBannerDismissed = false;
    let deferredPrompt = null;
    let audioCtx = null;
    let toastTimer = null;

    const boardView = new BoardView($('board'), {
      onPlace: onHumanPlace,
      showCoordinates: prefs.showCoords,
      showMoveNumbers: prefs.showNumbers
    });

    function savePrefs() {
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
      } catch (_) {}
    }

    function showToast(msg) {
      const t = $('toast');
      t.textContent = msg;
      t.classList.add('show');
      document.body.dataset.lastToast = msg;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
    }

    function playStoneSound(player) {
      if (!prefs.sound) return;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!audioCtx) audioCtx = new AC();
        if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
        const now = audioCtx.currentTime;
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(player === E.BLACK ? 520 : 610, now);
        osc.frequency.exponentialRampToValueAtTime(150, now + 0.055);
        gain.gain.setValueAtTime(0.18, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.08);
      } catch (_) {}
    }

    session.onChange = (s, reason) => {
      if (reason === 'move') {
        const last = s.history[s.history.length - 1];
        if (last) playStoneSound(last.player);
      }
      render();
    };

    function kindLabel(inf) {
      if (!inf) return '';
      if (inf.kind === 'win') return '一手必胜（规则保护）';
      if (inf.kind === 'block') return '必堵拦截（规则保护）';
      if (inf.kind === 'fallback') return '棋形启发（模型降级）';
      if (inf.source === 'model-lookahead') return '模型 + 浅层攻防前瞻';
      return '小模型打分';
    }

    function render() {
      boardView.setState({
        board: session.board,
        lastMove: session.lastMove,
        winLine: session.winLine,
        turn: session.turn,
        interactive: !session.over && !session.aiThinking && (session.mode === 'pvp' || session.turn === session.playerSide),
        history: session.history
      });

      const diffCfg = window.GomokuAI.DIFFICULTIES[prefs.difficulty] || window.GomokuAI.DIFFICULTIES.standard;
      $('mode-label').textContent = (session.mode === 'ai' ? '人机 · ' + diffCfg.label : '双人 · 同屏对弈');
      const moveNo = session.over ? session.history.length : session.history.length + 1;
      $('move-number').textContent = '第 ' + moveNo + ' 手';

      const blackIsHuman = session.mode === 'pvp' || session.playerSide === E.BLACK;
      $('black-label').textContent = session.mode === 'pvp' ? '黑棋' : (blackIsHuman ? '你（黑）' : 'AI（黑）');
      $('white-label').textContent = session.mode === 'pvp' ? '白棋' : (!blackIsHuman ? '你（白）' : 'AI（白）');

      const turnPlayer = session.turn;
      $('player-black').classList.toggle('active', !session.over && turnPlayer === E.BLACK);
      $('player-white').classList.toggle('active', !session.over && turnPlayer === E.WHITE);

      let msg = '';
      if (session.over) {
        if (session.reason === 'draw') msg = '平局 · 棋盘已满';
        else if (session.mode === 'pvp') msg = (session.winner === E.BLACK ? '黑棋' : '白棋') + '五连获胜！';
        else msg = session.winner === session.playerSide ? '你赢了！精彩一局' : '小模型获胜 · 再来一局？';
      } else if (session.mode === 'ai' && session.aiThinking) {
        msg = 'AI 思考中…';
      } else if (session.mode === 'ai' && session.turn !== session.playerSide) {
        msg = '轮到小模型落子';
      } else {
        msg = (session.turn === E.BLACK ? '黑棋' : '白棋') + '落子' + (session.mode === 'ai' ? ' · 轮到你了' : '');
      }
      $('status-message').textContent = msg;

      const sizeKb = model ? (model.byteLength / 1024).toFixed(0) : '—';
      if (session.aiThinking) {
        $('think-meta').textContent = 'INT8 小模型推理中';
      } else if (lastInference) {
        $('think-meta').textContent = kindLabel(lastInference) + ' · ' + Number(lastInference.thinkMs || 0).toFixed(1) + ' ms';
      } else {
        $('think-meta').textContent = '模型 ' + sizeKb + ' KB · INT8 量化';
      }

      $('btn-undo').disabled = session.history.length === 0;

      document.querySelectorAll('#difficulty-control button[data-difficulty]').forEach((b) => {
        b.classList.toggle('active', b.dataset.difficulty === prefs.difficulty);
      });
      document.querySelectorAll('#mode-control button[data-mode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.mode === session.mode);
      });
      document.querySelectorAll('#side-control button[data-side]').forEach((b) => {
        b.classList.toggle('active', Number(b.dataset.side) === session.playerSide);
      });

      $('opt-numbers').checked = Boolean(prefs.showNumbers);
      $('opt-coords').checked = Boolean(prefs.showCoords);
      $('opt-sound').checked = Boolean(prefs.sound);
      const qn = $('quick-numbers');
      const qc = $('quick-coords');
      if (qn) qn.checked = Boolean(prefs.showNumbers);
      if (qc) qc.checked = Boolean(prefs.showCoords);

      $('btn-sound').setAttribute('aria-pressed', prefs.sound ? 'true' : 'false');

      const banner = $('result-banner');
      const showBanner = session.over && !resultBannerDismissed;
      banner.hidden = !showBanner;
      if (showBanner) {
        let title = '对局结束';
        if (session.reason === 'draw') title = '握手言和';
        else if (session.mode === 'pvp') title = (session.winner === E.BLACK ? '黑棋' : '白棋') + '获胜';
        else title = session.winner === session.playerSide ? '你赢了' : '小模型胜';
        $('result-title').textContent = title;
        $('result-subtitle').textContent = '共 ' + session.history.length + ' 手 · ' + $('mode-label').textContent;
      }
    }

    function onHumanPlace(index) {
      if (session.over || session.aiThinking) return false;
      if (session.mode === 'ai' && session.turn !== session.playerSide) return false;
      const ok = session.play(index);
      if (!ok) return false;
      if (!session.over && session.mode === 'ai' && session.turn !== session.playerSide) {
        requestAiMove();
      }
      return true;
    }

    function requestAiMove() {
      if (session.over || session.mode !== 'ai' || session.turn === session.playerSide) return;
      session.aiThinking = true;
      render();
      const gen = session.generation;
      const token = ++aiToken;
      const boardSnapshot = new Uint8Array(session.board);
      const player = session.turn;
      const lastMove = session.lastMove;
      const difficulty = prefs.difficulty;
      const t0 = performance.now();

      const aiPromise = aiClient.chooseMove({
        board: boardSnapshot,
        player,
        lastMove,
        difficulty
      });

      Promise.all([aiPromise, new Promise((r) => setTimeout(r, 160))]).then(([res]) => {
        if (gen !== session.generation || token !== aiToken) return;
        session.aiThinking = false;
        lastInference = Object.assign({}, res, { difficulty, wallMs: performance.now() - t0 });
        if (res && Number.isInteger(res.index) && res.index >= 0) {
          session.play(res.index, { kind: res.kind, safety: res.safety });
        } else {
          render();
        }
      }).catch(() => {
        if (gen !== session.generation || token !== aiToken) return;
        session.aiThinking = false;
        const fallback = window.GomokuAI.chooseMove(boardSnapshot, player, null, { lastMove, difficulty });
        if (fallback.index >= 0) session.play(fallback.index, { kind: fallback.kind, safety: fallback.safety });
        else render();
      });
    }

    function startNewGame() {
      aiToken++;
      resultBannerDismissed = false;
      lastInference = null;
      session.newGame({ mode: prefs.mode, playerSide: prefs.playerSide, difficulty: prefs.difficulty });
      savePrefs();
      if (session.mode === 'ai' && session.playerSide === E.WHITE) {
        requestAiMove();
      } else {
        render();
      }
    }

    function doUndo() {
      aiToken++;
      resultBannerDismissed = false;
      const ok = session.undo();
      render();
      if (ok && session.mode === 'ai' && !session.over && session.turn !== session.playerSide) {
        requestAiMove();
      }
      return ok;
    }

    function runBenchmark() {
      const r = aiClient.runBenchmark({ iterations: 30, candidates: 36 });
      window.__GOMOKU_BENCHMARK__ = Object.assign({}, r, { measuredAt: Date.now() });
      $('m-bench').textContent = r.msPerMove.toFixed(2) + ' ms/手（' + r.candidates + ' 候选点打分均值，实测 ' + r.iterations + ' 次）';
      return window.__GOMOKU_BENCHMARK__;
    }

    function pct(v) {
      return (Number(v) * 100).toFixed(1) + '%';
    }

    function populateModelInfo() {
      const info = window.GOMOKU_MODEL_INFO;
      if (!info || !info.trainingSummary) return;
      const s = info.trainingSummary;
      $('m-top1').textContent = pct(s.quantTop1);
      $('m-top3').textContent = pct(s.quantTop3);
      $('m-size').textContent = (info.quantizedBytes / 1024).toFixed(2) + ' KB';
      $('m-bytes').textContent = info.quantizedBytes.toLocaleString() + ' B（与内嵌一致）';
      $('m-arch').textContent = '500→64→64→1';
      $('m-loss').textContent = s.quantLoss.toFixed(4);
      $('m-raw-win').textContent = pct(s.rawWinRecall);
      $('m-prot-win').textContent = pct(s.protectedWinRate);
      $('m-block').textContent = pct(s.protectedBlockRate);
      $('m-single-block').textContent = pct(s.singleThreatBlockPassRate);
      $('m-record').textContent = s.selfPlayWins + ' 胜 ' + s.selfPlayLosses + ' 负 ' + s.selfPlayDraws + ' 平';
      $('m-hash').textContent = info.sha256.slice(0, 20) + '…';
      $('m-hash').title = info.sha256;
      $('model-size-inline').textContent = (info.quantizedBytes / 1024).toFixed(1) + ' KB';

      $('honesty-note').textContent =
        '以下均为本次训练脚本真实跑出的数据（种子 ' + s.seed + '，电脑端耗时 ' + s.trainingSeconds.toFixed(1) + ' s）：' +
        '预训练 ' + s.pretrainSamples + ' 样本（' + s.pretrainGames + ' 局），DAgger 标注 ' + s.daggerSamples + ' 样本，混合回放微调样本 ' + s.finetuneMixedSamples + '；' +
        '验证集来自 ' + s.valGames + ' 个独立对局共 ' + s.valSamples + ' 个局面（每局 1 正解 + ' + (s.valCandidates - 1) + ' 随机候选）。' +
        '预训练基线 Top-1 ' + pct(s.initialTop1) + '（Loss ' + s.initialLoss.toFixed(4) + '），微调后浮点最佳检查点（第 ' + s.bestFinetuneEpoch + ' 轮）Top-1 ' +
        pct(s.floatTop1) + ' / Top-3 ' + pct(s.floatTop3) + '（Loss ' + s.floatLoss.toFixed(4) + '），INT8 量化后 Top-1 ' + pct(s.quantTop1) +
        ' / Top-3 ' + pct(s.quantTop3) + '（Loss ' + s.quantLoss.toFixed(4) + '，量化前后最大 logit 偏差 ' + Number(s.quantMaxLogitErr).toFixed(4) + '）。' +
        '裸模型召回在 ' + s.rawWinCount + ' 个有成五机会的局面统计；规则保护后的一手必胜、必堵与单威胁化解均为同一评估集实测。' +
        '注意 Top-1 衡量与启发式教师首选点的一致率，不等同于对战胜率；对弈强度还来自必胜/必堵规则保护。';

      drawCurve(info.learningCurve || []);
      if (window.__GOMOKU_BENCHMARK__) {
        const b = window.__GOMOKU_BENCHMARK__;
        $('m-bench').textContent = b.msPerMove.toFixed(2) + ' ms/手（' + b.candidates + ' 候选点打分均值，实测 ' + b.iterations + ' 次）';
      }
    }

    function drawCurve(points) {
      const canvas = $('learning-curve');
      if (!canvas || !points.length) return;
      const ctx = canvas.getContext('2d');
      const W = canvas.width;
      const H = canvas.height;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#fbf7ef';
      ctx.fillRect(0, 0, W, H);
      const padL = 52;
      const padR = 52;
      const padT = 22;
      const padB = 34;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;

      const losses = points.map((p) => Number(p.valLoss) || 0);
      const maxL = Math.max.apply(null, losses) * 1.08;
      const minL = 0;

      ctx.strokeStyle = 'rgba(120,95,62,0.14)';
      ctx.fillStyle = '#8a7862';
      ctx.font = '11px system-ui, sans-serif';
      ctx.lineWidth = 1;
      for (let i = 0; i <= 4; i++) {
        const y = padT + (plotH * i) / 4;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        const val = maxL - ((maxL - minL) * i) / 4;
        ctx.textAlign = 'right';
        ctx.fillText(val.toFixed(2), padL - 6, y + 4);
      }

      const xAt = (i) => padL + (points.length === 1 ? plotW / 2 : (plotW * i) / (points.length - 1));
      const yAt = (l) => padT + plotH - ((l - minL) / (maxL - minL || 1)) * plotH;

      ctx.strokeStyle = '#2c251e';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      points.forEach((p, i) => {
        const x = xAt(i);
        const y = yAt(Number(p.valLoss) || 0);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      let bestIdx = 0;
      points.forEach((p, i) => {
        if (Number(p.valLoss) < Number(points[bestIdx].valLoss)) bestIdx = i;
      });
      points.forEach((p, i) => {
        ctx.fillStyle = i === bestIdx ? '#c23b2b' : '#2c251e';
        ctx.beginPath();
        ctx.arc(xAt(i), yAt(Number(p.valLoss) || 0), i === bestIdx ? 5 : 3.2, 0, Math.PI * 2);
        ctx.fill();
      });

      ctx.textAlign = 'center';
      ctx.fillStyle = '#6f604f';
      points.forEach((p, i) => {
        const tag = (p.stage === 'pretrain' ? '预' : '微') + p.epoch;
        ctx.fillText(tag, xAt(i), H - 10);
      });

      const first = points[0];
      const last = points[points.length - 1];
      $('curve-caption').textContent =
        '共 ' + points.length + ' 个检查点：验证 Loss ' + Number(first.valLoss).toFixed(3) + ' → ' + Number(last.valLoss).toFixed(3) +
        '，验证 Top-1 ' + pct(first.valTop1) + ' → ' + pct(last.valTop1) + '；红点为验证 Loss 最优轮次。';
    }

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
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }

    // 事件绑定
    $('btn-new').addEventListener('click', startNewGame);
    $('btn-undo').addEventListener('click', doUndo);
    $('btn-result-again').addEventListener('click', startNewGame);
    $('btn-result-close').addEventListener('click', () => {
      resultBannerDismissed = true;
      render();
    });

    document.querySelectorAll('#difficulty-control button[data-difficulty]').forEach((b) => {
      b.addEventListener('click', () => {
        prefs.difficulty = b.dataset.difficulty;
        savePrefs();
        render();
        showToast('AI 难度已切换为「' + (window.GomokuAI.DIFFICULTIES[prefs.difficulty] || {}).label + '」，下一手生效');
      });
    });

    document.querySelectorAll('#mode-control button[data-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        prefs.mode = b.dataset.mode === 'pvp' ? 'pvp' : 'ai';
        savePrefs();
        startNewGame();
        showToast(prefs.mode === 'ai' ? '已切换为人机对弈' : '已切换为双人同屏对弈');
      });
    });

    document.querySelectorAll('#side-control button[data-side]').forEach((b) => {
      b.addEventListener('click', () => {
        prefs.playerSide = Number(b.dataset.side) === E.WHITE ? E.WHITE : E.BLACK;
        savePrefs();
        startNewGame();
      });
    });

    function bindToggle(id, key, isBoardOpt) {
      const el = $(id);
      if (!el) return;
      el.addEventListener('change', () => {
        prefs[key] = Boolean(el.checked);
        if (isBoardOpt) boardView.setOptions({ showCoordinates: prefs.showCoords, showMoveNumbers: prefs.showNumbers });
        savePrefs();
        render();
      });
    }
    bindToggle('opt-numbers', 'showNumbers', true);
    bindToggle('opt-coords', 'showCoords', true);
    bindToggle('opt-sound', 'sound', false);
    bindToggle('quick-numbers', 'showNumbers', true);
    bindToggle('quick-coords', 'showCoords', true);

    $('btn-sound').addEventListener('click', () => {
      prefs.sound = !prefs.sound;
      savePrefs();
      render();
      showToast(prefs.sound ? '落子音效已开启' : '落子音效已静音');
    });

    $('btn-settings').addEventListener('click', () => openDialog($('settings-dialog')));
    $('btn-model').addEventListener('click', () => {
      populateModelInfo();
      runBenchmark();
      openDialog($('model-dialog'));
    });
    $('btn-run-bench').addEventListener('click', () => {
      runBenchmark();
      showToast('本机推理测速完成');
    });

    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => closeDialog($(b.dataset.close)));
    });
    document.querySelectorAll('dialog').forEach((d) => {
      d.addEventListener('click', (e) => {
        if (e.target === d) closeDialog(d);
      });
    });

    // PWA 安装与离线缓存
    const installBtn = $('btn-install');
    const installHint = $('install-hint');
    const isStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
    if (isStandalone) {
      installHint.textContent = '当前已作为独立应用运行，支持离线游玩。';
    } else if (/iPad|iPhone|iPod/.test(navigator.userAgent || '')) {
      installHint.textContent = 'iPhone / iPad：在 Safari 中点击底部「分享」按钮，选择「添加到主屏幕」即可离线游玩。';
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      installHint.textContent = '点击上方按钮即可把五子棋安装到主屏幕，离线随时开局。';
    });

    installBtn.addEventListener('click', () => {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        deferredPrompt.userChoice.then(() => { deferredPrompt = null; }).catch(() => {});
      } else {
        showToast('浏览器菜单中选择「添加到主屏幕」即可安装');
      }
    });

    window.addEventListener('appinstalled', () => {
      installHint.textContent = '已成功添加到主屏幕！';
      showToast('已添加到主屏幕');
    });

    function flushIfDirty() {
      if (session.gameDirty) session.save();
    }
    window.addEventListener('beforeunload', flushIfDirty);
    window.addEventListener('pagehide', flushIfDirty);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushIfDirty();
    });

    if ('serviceWorker' in navigator && /^https?:$/.test(window.location.protocol)) {
      navigator.serviceWorker.register('./sw.js', { scope: './' })
        .then(() => navigator.serviceWorker.ready)
        .then(() => { document.documentElement.dataset.swReady = '1'; })
        .catch(() => {});
    }

    populateModelInfo();
    render();
    setTimeout(runBenchmark, 250);

    // 执白或恢复对局时若轮到 AI，自动触发 AI 落子
    if (!session.over && session.mode === 'ai' && session.turn !== session.playerSide) {
      setTimeout(requestAiMove, 120);
    }

    window.__GOMOKU_APP__ = {
      session,
      aiClient,
      boardView,
      getPrefs: () => Object.assign({}, prefs),
      getLastInference: () => lastInference,
      startNewGame,
      doUndo,
      runBenchmark,
      onHumanPlace,
      populateModelInfo
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
