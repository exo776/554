import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = '/tmp/gomoku-e2e-shots';

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败: ' + msg);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch (_) { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('HTTP 服务器未在超时内就绪: ' + url);
}

function resolveChromiumOptions() {
  const args = ['--no-sandbox', '--disable-dev-shm-usage'];
  const candidates = [
    process.env.CHROMIUM_PATH,
    chromium.executablePath(),
    '/tmp/cft/chrome-headless-shell-linux64/chrome-headless-shell',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return { executablePath: p, args };
    } catch (_) { /* next */ }
  }
  return { args };
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}/`;
  const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], {
    cwd: ROOT,
    stdio: 'ignore',
  });

  let browser = null;
  let passed = 0;
  const runtimeErrors = [];

  const pass = (name) => {
    passed++;
    console.log(`✔ ${name}`);
  };

  try {
    await waitForServer(baseUrl);
    browser = await chromium.launch(resolveChromiumOptions());

    const watchErrors = (page, label) => {
      page.on('pageerror', (err) => runtimeErrors.push(`${label} pageerror: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') runtimeErrors.push(`${label} console.error: ${msg.text()}`);
      });
    };

    // -------------------------------------------------------------
    // 1. 手机视口 390×844 布局与首屏预算
    // -------------------------------------------------------------
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: 'zh-CN',
    });
    const page = await context.newPage();
    watchErrors(page, 'mobile');
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__GOMOKU_APP__));
    await page.waitForTimeout(500);

    const layout390 = await page.evaluate(() => {
      const rect = (id) => {
        const r = document.getElementById(id).getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, width: r.width, height: r.height, left: r.left, right: r.right };
      };
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        scrollW: document.documentElement.scrollWidth,
        board: rect('board'),
        diff: rect('difficulty-control'),
        undo: rect('btn-undo'),
        fresh: rect('btn-new'),
        settings: rect('btn-settings'),
        mode: window.__GOMOKU_APP__.session.mode,
        aiMode: window.__GOMOKU_APP__.aiClient.getMode(),
      };
    });
    assert(layout390.scrollW <= layout390.innerW, '390 宽度下无横向滚动');
    assert(Math.abs(layout390.board.width - layout390.board.height) < 1, '棋盘为正方形');
    for (const key of ['board', 'diff', 'undo', 'fresh', 'settings']) {
      assert(layout390[key].bottom <= layout390.innerH, `390×844 首屏可见 ${key}`);
      assert(layout390[key].left >= 0 && layout390[key].right <= layout390.innerW + 0.5, `${key} 未超出左右边界`);
    }
    assert(layout390.mode === 'ai' && layout390.difficulty !== null, '默认进入人机模式');
    assert(layout390.aiMode === 'worker', `AI 默认运行在 Worker 线程（实际 ${layout390.aiMode}）`);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mobile-390.png') });
    pass('390×844 手机首屏完整展示棋盘与主控件，Worker 推理就绪');

    // -------------------------------------------------------------
    // 2. 真实人机对弈：思考指示、Worker 推理、延时后准时复原
    // -------------------------------------------------------------
    let centerPt = await page.evaluate(() => window.__GOMOKU_APP__.boardView.clientPointForIndex(112));
    await page.mouse.click(centerPt.x, centerPt.y);
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.history.length === 1);
    const thinkingState = await page.evaluate(() => ({
      thinking: window.__GOMOKU_APP__.session.aiThinking,
      text: document.getElementById('status-message').textContent,
    }));
    assert(thinkingState.thinking === true, '玩家落子后进入 AI 思考状态');
    assert(thinkingState.text.includes('思考中'), '状态文案显示小模型思考中');

    await page.waitForFunction(() => window.__GOMOKU_APP__.session.history.length === 2 && !window.__GOMOKU_APP__.session.aiThinking, null, { timeout: 12000 });
    const afterReply = await page.evaluate(() => ({
      count: window.__GOMOKU_APP__.session.board.reduce((a, b) => a + (b ? 1 : 0), 0),
      lastInf: window.__GOMOKU_APP__.getLastInference(),
      statusText: document.getElementById('status-message').textContent,
      metaText: document.getElementById('think-meta').textContent,
    }));
    assert(afterReply.count === 2, '棋盘上恰好有两颗棋子');
    assert(afterReply.lastInf && afterReply.lastInf.execution === 'worker', '本手由 Worker 执行');
    assert(afterReply.statusText === '轮到你落子', 'AI 回复后状态复原为玩家回合');
    assert(afterReply.metaText.includes('ms'), '界面展示真实推理耗时毫秒数');
    pass('人机回合完整：思考提示、Worker 推理、真实耗时显示与回合复原');

    // -------------------------------------------------------------
    // 3. 触控放大镜：按住拖动出放大镜，松手精准落 1 子；tap 同样落 1 子
    // -------------------------------------------------------------
    await page.tap('#btn-new');
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.history.length === 0);
    await page.waitForTimeout(400); // 避开新局 toast 遮挡

    const cdp = await context.newCDPSession(page);
    const targetIndex = 4 * 15 + 5; // (5, 4)
    const pA = await page.evaluate(() => window.__GOMOKU_APP__.boardView.clientPointForIndex(112));
    const pB = await page.evaluate((idx) => window.__GOMOKU_APP__.boardView.clientPointForIndex(idx), targetIndex);

    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pA.x, y: pA.y, id: 1 }] });
    await page.waitForTimeout(40);
    const magAtStart = await page.evaluate(() => {
      const m = document.querySelector('.board-magnifier');
      return { visible: Boolean(m && !m.hidden), stones: window.__GOMOKU_APP__.session.history.length };
    });
    assert(magAtStart.visible === true, '手指按下即显示放大镜');
    assert(magAtStart.stones === 0, '按下阶段尚未落子');

    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pB.x, y: pB.y, id: 1 }] });
    await page.waitForTimeout(60);
    const magAtMove = await page.evaluate(() => {
      const m = document.querySelector('.board-magnifier');
      return {
        visible: Boolean(m && !m.hidden),
        target: m ? Number(m.dataset.targetIndex) : -1,
        coord: m ? m.getAttribute('data-coord') : '',
        stones: window.__GOMOKU_APP__.session.history.length,
      };
    });
    assert(magAtMove.visible && magAtMove.target === targetIndex, `放大镜拖动实时跟踪目标交点（期望 ${targetIndex}，实际 ${magAtMove.target}）`);
    assert(magAtMove.stones === 0, '拖动阶段不落子');
    await page.screenshot({ path: path.join(SHOT_DIR, 'magnifier-touch.png') });

    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.history.length >= 1);
    const firstTouchMove = await page.evaluate(() => ({
      first: window.__GOMOKU_APP__.session.history[0].index,
      stones: window.__GOMOKU_APP__.session.board.reduce((a, b) => a + (b ? 1 : 0), 0),
      magHidden: document.querySelector('.board-magnifier').hidden,
    }));
    assert(firstTouchMove.first === targetIndex, `松手落在放大镜目标点（期望 ${targetIndex}，实际 ${firstTouchMove.first}）`);
    assert(firstTouchMove.magHidden === true, '松手后放大镜隐藏');
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.history.length === 2 && !window.__GOMOKU_APP__.session.aiThinking);
    const afterTouchRound = await page.evaluate(() => window.__GOMOKU_APP__.session.board.reduce((a, b) => a + (b ? 1 : 0), 0));
    assert(afterTouchRound === 2, '一次触控只落 1 颗玩家棋子，加 AI 回复共 2 子');

    // 直接 touchscreen.tap
    const tapIdx = 6 * 15 + 9;
    const tapPt = await page.evaluate((idx) => window.__GOMOKU_APP__.boardView.clientPointForIndex(idx), tapIdx);
    await page.touchscreen.tap(tapPt.x, tapPt.y);
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.history.length >= 3);
    const tapOk = await page.evaluate((idx) => ({
      humanStoneAtTap: window.__GOMOKU_APP__.session.board[idx] === 1,
      humanStones: Array.from(window.__GOMOKU_APP__.session.board).filter((v) => v === 1).length,
    }), tapIdx);
    assert(tapOk.humanStoneAtTap && tapOk.humanStones === 2, 'touchscreen.tap 精准只落一颗黑子');
    pass('触控放大镜跟踪/松手落子与直接 tap 均精准落 1 子');

    // -------------------------------------------------------------
    // 4. 双人模式胜利连线、结果横幅、悔棋撤销终局、新一局重置
    // -------------------------------------------------------------
    await page.tap('#btn-settings');
    await page.waitForSelector('#settings-dialog[open]');
    await page.tap('#mode-control button[data-mode="pvp"]');
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.mode === 'pvp' && window.__GOMOKU_APP__.session.history.length === 0);

    const winSeq = [0, 210, 1, 211, 2, 212, 3, 213, 4];
    for (const idx of winSeq) {
      const pt = await page.evaluate((i) => window.__GOMOKU_APP__.boardView.clientPointForIndex(i), idx);
      await page.touchscreen.tap(pt.x, pt.y);
      await page.waitForTimeout(35);
    }
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.status.over === true);
    const winState = await page.evaluate(() => ({
      winner: window.__GOMOKU_APP__.session.status.winner,
      lineLen: window.__GOMOKU_APP__.session.status.line.length,
      bannerHidden: document.getElementById('result-banner').hidden,
      title: document.getElementById('result-title').textContent,
    }));
    assert(winState.winner === 1 && winState.lineLen === 5, '黑棋五连获胜且记录完整连线');
    assert(winState.bannerHidden === false && winState.title === '黑棋获胜', '结果横幅正确显示黑棋获胜');
    await page.screenshot({ path: path.join(SHOT_DIR, 'win-banner.png') });

    await page.tap('#btn-result-close');
    await page.waitForFunction(() => document.getElementById('result-banner').hidden === true);
    await page.tap('#btn-undo');
    const afterWinUndo = await page.evaluate(() => ({
      over: window.__GOMOKU_APP__.session.status.over,
      len: window.__GOMOKU_APP__.session.history.length,
      stones: window.__GOMOKU_APP__.session.board.reduce((a, b) => a + (b ? 1 : 0), 0),
    }));
    assert(afterWinUndo.over === false && afterWinUndo.len === 8 && afterWinUndo.stones === 8, '双人模式悔棋撤回一手并解除终局');

    await page.tap('#btn-new');
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.history.length === 0 && window.__GOMOKU_APP__.session.status.over === false);
    pass('五连胜利高亮/结果横幅/悔棋撤销终局/新一局重置全部正常');

    // -------------------------------------------------------------
    // 5. 执子切换（执白后手 AI 自动执黑先行）与难度切换不清盘
    // -------------------------------------------------------------
    await page.tap('#btn-settings');
    await page.waitForSelector('#settings-dialog[open]');
    await page.tap('#side-control button[data-side="2"]');
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.history.length === 1 && !window.__GOMOKU_APP__.session.aiThinking, null, { timeout: 10000 });
    const whiteSide = await page.evaluate(() => ({
      human: window.__GOMOKU_APP__.session.humanPlayer,
      firstPlayer: window.__GOMOKU_APP__.session.history[0].player,
      turn: window.__GOMOKU_APP__.session.turn,
      blackLabel: document.getElementById('black-label').textContent,
      whiteLabel: document.getElementById('white-label').textContent,
    }));
    assert(whiteSide.human === 2 && whiteSide.firstPlayer === 1 && whiteSide.turn === 2, '玩家执白后手，AI 执黑先行且回合交还玩家');
    assert(whiteSide.blackLabel === '小模型' && whiteSide.whiteLabel === '你', '黑白标签随执子切换更新');

    await page.tap('#difficulty-control button[data-difficulty="hard"]');
    const diffState = await page.evaluate(() => ({
      diff: window.__GOMOKU_APP__.session.difficulty,
      len: window.__GOMOKU_APP__.session.history.length,
      pressed: document.querySelector('#difficulty-control button[data-difficulty="hard"]').getAttribute('aria-pressed'),
    }));
    assert(diffState.diff === 'hard' && diffState.len === 1 && diffState.pressed === 'true', '难度切到挑战档且不清除已有棋局');
    pass('执白后手 AI 先下与难度热切换正常');

    // -------------------------------------------------------------
    // 6. 设置项持久化与刷新恢复棋局
    // -------------------------------------------------------------
    await page.tap('#btn-settings');
    await page.waitForSelector('#settings-dialog[open]');
    await page.tap('label[for="opt-numbers"]');
    await page.tap('label[for="opt-coords"]');
    await page.tap('#settings-dialog [data-close="settings-dialog"]');
    await page.waitForTimeout(150);
    const beforeReload = await page.evaluate(() => window.__GOMOKU_APP__.session.history.length);

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__GOMOKU_APP__));
    await page.waitForTimeout(200);
    const restoredState = await page.evaluate(() => {
      const app = window.__GOMOKU_APP__;
      return {
        prefs: app.getPrefs(),
        histLen: app.session.history.length,
        stones: app.session.board.reduce((a, b) => a + (b ? 1 : 0), 0),
        numbersOn: app.boardView.showMoveNumbers,
        coordsOn: app.boardView.showCoordinates,
      };
    });
    assert(restoredState.prefs.difficulty === 'hard' && restoredState.prefs.humanPlayer === 2, '难度与执子偏好刷新后保留');
    assert(restoredState.prefs.showNumbers && restoredState.prefs.showCoords && restoredState.numbersOn && restoredState.coordsOn, '序号与坐标开关刷新后保留');
    assert(restoredState.histLen === beforeReload && restoredState.stones === beforeReload, '刷新后完整恢复上次棋局');
    await page.screenshot({ path: path.join(SHOT_DIR, 'options-numbers-coords.png') });
    pass('localStorage 偏好持久化与刷新恢复棋局正常');

    // -------------------------------------------------------------
    // 7. AI 思考中点“新一局”与“悔棋”：迟到响应被 generation 令牌丢弃
    // -------------------------------------------------------------
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__GOMOKU_APP__));
    await page.waitForTimeout(200);

    centerPt = await page.evaluate(() => window.__GOMOKU_APP__.boardView.clientPointForIndex(112));
    await page.mouse.click(centerPt.x, centerPt.y);
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.aiThinking === true);
    await page.click('#btn-new');
    await page.waitForTimeout(900);
    const staleAfterNew = await page.evaluate(() => ({
      stones: window.__GOMOKU_APP__.session.board.reduce((a, b) => a + (b ? 1 : 0), 0),
      histLen: window.__GOMOKU_APP__.session.history.length,
      thinking: window.__GOMOKU_APP__.session.aiThinking,
    }));
    assert(staleAfterNew.stones === 0 && staleAfterNew.histLen === 0 && staleAfterNew.thinking === false, '思考中开新局后旧 AI 响应不落子');

    centerPt = await page.evaluate(() => window.__GOMOKU_APP__.boardView.clientPointForIndex(112));
    await page.mouse.click(centerPt.x, centerPt.y);
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.aiThinking === true);
    await page.click('#btn-undo');
    await page.waitForTimeout(900);
    const staleAfterUndo = await page.evaluate(() => ({
      stones: window.__GOMOKU_APP__.session.board.reduce((a, b) => a + (b ? 1 : 0), 0),
      thinking: window.__GOMOKU_APP__.session.aiThinking,
    }));
    assert(staleAfterUndo.stones === 0 && staleAfterUndo.thinking === false, '思考中悔棋后旧 AI 响应不落子');
    pass('AI 思考中新局/悔棋通过 generation 令牌彻底防止迟到串局');

    // -------------------------------------------------------------
    // 8. 模型档案真实指标与学习曲线、本机测速
    // -------------------------------------------------------------
    await page.click('#btn-model');
    await page.waitForSelector('#model-dialog[open]');
    await page.waitForFunction(() => document.getElementById('m-bench').textContent.includes('ms'), null, { timeout: 5000 });
    const modelInfo = await page.evaluate(() => ({
      top1: document.getElementById('m-top1').textContent,
      top3: document.getElementById('m-top3').textContent,
      size: document.getElementById('m-size').textContent,
      arch: document.getElementById('m-arch').textContent,
      record: document.getElementById('m-record').textContent,
      rawWin: document.getElementById('m-raw-win').textContent,
      bench: document.getElementById('m-bench').textContent,
      polylines: document.querySelectorAll('#learning-curve polyline').length,
      points: document.querySelectorAll('#learning-curve circle').length,
    }));
    assert(modelInfo.top1 === '61.3%' && modelInfo.top3 === '86.0%', `档案展示真实 Top-1/Top-3（${modelInfo.top1} / ${modelInfo.top3}）`);
    assert(modelInfo.size.includes('37.3 KB') && modelInfo.arch.includes('36,289'), '档案展示真实体积与参数量');
    assert(modelInfo.rawWin.includes('94.0%') && modelInfo.record === '24 胜 0 负 0 平', '档案展示真实裸模型召回与对抗战绩');
    assert(modelInfo.polylines === 2 && modelInfo.points === 13, '学习曲线包含训练/验证两条真实曲线与 13 个 epoch 数据点');
    assert(modelInfo.bench.includes('ms / 手'), `本机实时测速已展示：${modelInfo.bench}`);
    await page.screenshot({ path: path.join(SHOT_DIR, 'model-profile.png') });
    await page.click('#model-dialog [data-close="model-dialog"]');
    pass('模型档案真实指标、训练曲线与本机测速完整展示');

    // -------------------------------------------------------------
    // 9. 375×667 小屏首屏检查
    // -------------------------------------------------------------
    const smallContext = await browser.newContext({
      viewport: { width: 375, height: 667 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const smallPage = await smallContext.newPage();
    watchErrors(smallPage, 'small');
    await smallPage.goto(baseUrl, { waitUntil: 'networkidle' });
    await smallPage.waitForFunction(() => Boolean(window.__GOMOKU_APP__));
    await smallPage.waitForTimeout(400);
    const layout375 = await smallPage.evaluate(() => {
      const bottomOf = (id) => document.getElementById(id).getBoundingClientRect().bottom;
      const b = document.getElementById('board').getBoundingClientRect();
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        scrollW: document.documentElement.scrollWidth,
        scrollH: document.documentElement.scrollHeight,
        boardSquare: Math.abs(b.width - b.height) < 1,
        controlsBottom: Math.max(bottomOf('difficulty-control'), bottomOf('btn-undo'), bottomOf('btn-new'), bottomOf('btn-settings')),
        modelLinkBottom: bottomOf('btn-model'),
      };
    });
    assert(layout375.scrollW <= layout375.innerW && layout375.boardSquare, '375×667 无横向溢出且棋盘正方形');
    assert(layout375.controlsBottom <= layout375.innerH, `375×667 三个难度与三个主按钮均在首屏内（底部 ${Math.round(layout375.controlsBottom)} ≤ ${layout375.innerH}）`);
    assert(layout375.modelLinkBottom <= layout375.innerH, '模型档案入口也在首屏内');
    await smallPage.screenshot({ path: path.join(SHOT_DIR, 'mobile-375.png') });
    await smallContext.close();
    pass('375×667 小屏无横向滚动且棋盘与全部主控件在首屏可见');

    // -------------------------------------------------------------
    // 10. 键盘方向键 + Enter 落子
    // -------------------------------------------------------------
    await page.focus('#board');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__GOMOKU_APP__.session.history.length >= 1);
    const kbMove = await page.evaluate(() => window.__GOMOKU_APP__.session.history[0].index);
    assert(kbMove === 8 * 15 + 8, `键盘光标从中心(7,7)右下移动后为(8,8)=128（实际 ${kbMove}）`);
    await page.click('#btn-new');
    pass('键盘方向键与回车可无障碍落子');

    // -------------------------------------------------------------
    // 11. PWA：manifest 可访问、图标存在、Service Worker 离线缓存完整
    // -------------------------------------------------------------
    const manifest = await (await fetch(baseUrl + 'manifest.webmanifest')).json();
    assert(manifest.display === 'standalone' && Array.isArray(manifest.icons) && manifest.icons.length === 4, 'manifest 配置 standalone 与四种图标');
    for (const icon of manifest.icons) {
      const res = await fetch(new URL(icon.src, baseUrl));
      assert(res.ok && Number(res.headers.get('content-length') || 1) > 1000, `图标可访问: ${icon.src}`);
    }

    await page.evaluate(() => navigator.serviceWorker.ready);
    if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
      await page.reload({ waitUntil: 'networkidle' });
    }
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));

    await context.setOffline(true);
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.__GOMOKU_APP__), null, { timeout: 10000 });
      const offlineReady = await page.evaluate(() => ({
        hasModel: Boolean(window.GOMOKU_MODEL_BASE64 && window.GOMOKU_MODEL_BASE64.length > 1000),
        boardW: document.getElementById('board').getBoundingClientRect().width,
        status: document.getElementById('status-message').textContent,
      }));
      assert(offlineReady.hasModel && offlineReady.boardW > 250, '完全断网刷新后模型与棋盘完整加载');

      // 断网状态点击新一局并下一手，AI 依然能离线推理
      await page.evaluate(() => window.__GOMOKU_APP__.startNewGame({ mode: 'ai', humanPlayer: 1 }));
      await page.waitForTimeout(150);
      const ptOff = await page.evaluate(() => window.__GOMOKU_APP__.boardView.clientPointForIndex(112));
      await page.mouse.click(ptOff.x, ptOff.y);
      await page.waitForFunction(() => window.__GOMOKU_APP__.session.history.length === 2 && !window.__GOMOKU_APP__.session.aiThinking, null, { timeout: 12000 });
      const offlineAiOk = await page.evaluate(() => window.__GOMOKU_APP__.session.board.filter((v) => v !== 0).length);
      assert(offlineAiOk === 2, '断网状态下玩家与 AI 仍可完整对弈');
    } finally {
      await context.setOffline(false);
    }
    pass('PWA manifest/图标正常，Service Worker 断网刷新与断网人机对弈通过');

    // -------------------------------------------------------------
    // 12. file:// 双击直接打开也能玩（Worker 受限时自动本地降级）
    // -------------------------------------------------------------
    const fileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: false });
    const filePage = await fileContext.newPage();
    watchErrors(filePage, 'file');
    await filePage.goto('file://' + path.join(ROOT, 'index.html'), { waitUntil: 'load' });
    await filePage.waitForFunction(() => Boolean(window.__GOMOKU_APP__));
    const filePt = await filePage.evaluate(() => window.__GOMOKU_APP__.boardView.clientPointForIndex(112));
    await filePage.mouse.click(filePt.x, filePt.y);
    await filePage.waitForFunction(() => window.__GOMOKU_APP__.session.history.length >= 2 && !window.__GOMOKU_APP__.session.aiThinking, null, { timeout: 10000 });
    const fileMode = await filePage.evaluate(() => window.__GOMOKU_APP__.aiClient.getMode());
    assert(fileMode === 'local', `file:// 下 Worker 受限时自动降级本地推理（实际 ${fileMode}）`);
    await fileContext.close();
    pass('直接双击本地 index.html（file://）也可完整离线对弈');

    assert(runtimeErrors.length === 0, '浏览器运行期间无 pageerror / console.error：\n' + runtimeErrors.join('\n'));
    pass('全流程无未捕获异常与 console.error');
    console.log(`\nE2E 全部通过（${passed} 组场景）。截图保存在 ${SHOT_DIR}`);
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err.stack || err);
  process.exit(1);
});
