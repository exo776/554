import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = '/tmp/gomoku-e2e-shots';
fs.mkdirSync(SHOTS, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.bin': 'application/octet-stream'
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      try {
        const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
        const full = path.resolve(ROOT, rel);
        if (!full.startsWith(ROOT)) {
          res.writeHead(403);
          res.end();
          return;
        }
        if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        const ext = path.extname(full);
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
          'Service-Worker-Allowed': '/'
        });
        fs.createReadStream(full).pipe(res);
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function resolveChromiumOptions() {
  const candidates = [
    process.env.CHROMIUM_PATH,
    '/tmp/cft/chrome-headless-shell-linux64/chrome-headless-shell'
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return { executablePath: p, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  }
  return { args: ['--no-sandbox', '--disable-dev-shm-usage'] };
}

const results = [];
let offlinePhase = false;
const pageErrors = [];
const consoleErrors = [];

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✔' : '✘'} ${name}${detail ? ' — ' + detail : ''}`);
}

async function main() {
  const { server, port } = await startServer();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch(resolveChromiumOptions());

  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: 'zh-CN'
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(String(err && err.message ? err.message : err)));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (offlinePhase && /ERR_INTERNET_DISCONNECTED|ERR_NETWORK|Failed to fetch|Failed to load resource/i.test(text)) return;
      consoleErrors.push(text);
    });

    async function step(name, fn) {
      try {
        const detail = await fn();
        record(name, true, typeof detail === 'string' ? detail : '');
      } catch (err) {
        record(name, false, err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : String(err));
      }
    }

    // 1. 首页与真实模型档案指标
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__GOMOKU_APP__));
    await step('1. 首页加载与模型档案动态读取真实指标', async () => {
      const data = await page.evaluate(() => {
        const s = window.GOMOKU_MODEL_INFO.trainingSummary;
        return {
          title: document.title,
          hasApp: Boolean(window.__GOMOKU_APP__),
          expectedTop1: (s.quantTop1 * 100).toFixed(1) + '%',
          expectedTop3: (s.quantTop3 * 100).toFixed(1) + '%',
          expectedBytes: s ? window.GOMOKU_MODEL_INFO.quantizedBytes.toLocaleString() + ' B' : '',
          expectedRecord: s.selfPlayWins + ' 胜 ' + s.selfPlayLosses + ' 负 ' + s.selfPlayDraws + ' 平',
          curveLen: window.GOMOKU_MODEL_INFO.learningCurve.length
        };
      });
      assert.ok(data.hasApp && data.title.includes('五子棋'));
      await page.click('#btn-model');
      await page.waitForFunction(() => document.getElementById('model-dialog').open);
      const shown = await page.evaluate(() => ({
        top1: document.getElementById('m-top1').textContent,
        top3: document.getElementById('m-top3').textContent,
        bytes: document.getElementById('m-bytes').textContent,
        record: document.getElementById('m-record').textContent,
        note: document.getElementById('honesty-note').textContent,
        curveLen: document.getElementById('curve-caption').textContent,
        hash: document.getElementById('m-hash').textContent,
        bench: document.getElementById('m-bench').textContent
      }));
      assert.equal(shown.top1, data.expectedTop1);
      assert.equal(shown.top3, data.expectedTop3);
      assert.ok(shown.bytes.includes(data.expectedBytes));
      assert.equal(shown.record, data.expectedRecord);
      assert.ok(shown.note.includes('真实') && shown.note.length > 120);
      assert.ok(shown.curveLen.includes(data.curveLen + ' 个检查点'));
      assert.ok(shown.hash.length > 10);
      assert.ok(/ms\/手/.test(shown.bench) && !shown.bench.includes('NaN'));
      await page.screenshot({ path: path.join(SHOTS, '01-model-dialog.png') });
      await page.click('[data-close="model-dialog"]');
      return `量化 Top-1 ${shown.top1}`;
    });

    // 2. 鼠标点击落子与 AI 自动回应
    await step('2. 点击棋盘落子与本地 AI 自动回应', async () => {
      await page.evaluate(() => window.__GOMOKU_APP__.startNewGame());
      const pt = await page.evaluate(() => window.__GOMOKU_APP__.boardView.clientPointForIndex(112));
      await page.mouse.click(pt.x, pt.y);
      const afterHuman = await page.evaluate(() => ({
        len: window.__GOMOKU_APP__.session.history.length,
        center: window.__GOMOKU_APP__.session.board[112]
      }));
      assert.equal(afterHuman.len, 1);
      assert.equal(afterHuman.center, 1);
      await page.waitForFunction(() => {
        const s = window.__GOMOKU_APP__.session;
        return s.history.length === 2 && !s.aiThinking;
      }, null, { timeout: 6000 });
      const inf = await page.evaluate(() => ({
        ai: window.__GOMOKU_APP__.getLastInference(),
        meta: document.getElementById('think-meta').textContent
      }));
      assert.ok(inf.ai && inf.ai.index >= 0);
      assert.ok(inf.meta.length > 0);
      await page.screenshot({ path: path.join(SHOTS, '02-playing.png') });
      return `AI 回复 kind=${inf.ai.kind}`;
    });

    // 3. 思考中悔棋与新局丢弃迟到 AI Promise（防串局）
    await step('3. 悔棋/新局取消进行中的 AI 请求，不串局', async () => {
      await page.evaluate(() => window.__GOMOKU_APP__.startNewGame());
      const pt = await page.evaluate(() => window.__GOMOKU_APP__.boardView.clientPointForIndex(110));
      await page.mouse.click(pt.x, pt.y);
      await page.click('#btn-undo');
      await page.waitForTimeout(500);
      let len = await page.evaluate(() => window.__GOMOKU_APP__.session.history.length);
      assert.equal(len, 0, '悔棋后迟到的 AI 落子不应写入');

      await page.mouse.click(pt.x, pt.y);
      await page.evaluate(() => window.__GOMOKU_APP__.startNewGame());
      await page.waitForTimeout(500);
      len = await page.evaluate(() => window.__GOMOKU_APP__.session.history.length);
      assert.equal(len, 0, '新对局后旧 AI 请求不应写入新棋盘');
      return '迟到 Promise 已正确丢弃';
    });

    // 4. 执白 AI 黑先手与悔棋语义
    await step('4. 玩家执白时 AI 执黑先手，悔棋回到玩家回合', async () => {
      await page.click('#btn-settings');
      await page.click('#side-control button[data-side="2"]');
      await page.click('[data-close="settings-dialog"]');
      await page.waitForFunction(() => {
        const s = window.__GOMOKU_APP__.session;
        return s.history.length === 1 && !s.aiThinking;
      }, null, { timeout: 6000 });
      const before = await page.evaluate(() => ({
        p0: window.__GOMOKU_APP__.session.history[0].player,
        turn: window.__GOMOKU_APP__.session.turn
      }));
      assert.equal(before.p0, 1);
      assert.equal(before.turn, 2);

      const pt = await page.evaluate(() => {
        const bv = window.__GOMOKU_APP__.boardView;
        const s = window.__GOMOKU_APP__.session;
        const idx = [113, 114, 97, 127].find((i) => s.board[i] === 0);
        return bv.clientPointForIndex(idx);
      });
      await page.mouse.click(pt.x, pt.y);
      // 玩家执白落子后轮到 AI 黑棋回应：序列为 [B] -> [B,W](AI思考) -> [B,W,B](完成)
      await page.waitForFunction(() => {
        const s = window.__GOMOKU_APP__.session;
        return s.history.length >= 3 && !s.aiThinking;
      }, null, { timeout: 6000 });
      await page.click('#btn-undo');
      const afterUndo = await page.evaluate(() => ({
        len: window.__GOMOKU_APP__.session.history.length,
        turn: window.__GOMOKU_APP__.session.turn
      }));
      assert.equal(afterUndo.len, 1);
      assert.equal(afterUndo.turn, 2);

      // 恢复执黑
      await page.click('#btn-settings');
      await page.click('#side-control button[data-side="1"]');
      await page.click('[data-close="settings-dialog"]');
      return '执白首手与悔棋语义正确';
    });

    // 5. 难度切换与战术保护
    await step('5. 难度按钮切换与人机一手必胜/必堵规则保护', async () => {
      await page.click('#difficulty-control button[data-difficulty="hard"]');
      assert.equal(await page.evaluate(() => window.__GOMOKU_APP__.getPrefs().difficulty), 'hard');
      const res = await page.evaluate(() => {
        const E = window.GomokuEngine;
        const b = E.createBoard();
        b[E.toIndex(2, 7)] = E.BLACK;
        for (let x = 3; x <= 6; x++) b[E.toIndex(x, 7)] = E.WHITE;
        const blk = window.GomokuAI.chooseMove(b, E.BLACK, null, { difficulty: 'hard' });
        b[E.toIndex(7, 7)] = E.BLACK; // 挡掉白威胁并构造? 重新用纯胜局测 win
        const b2 = E.createBoard();
        for (let x = 3; x <= 6; x++) b2[E.toIndex(x, 7)] = E.BLACK;
        const win = window.GomokuAI.chooseMove(b2, E.BLACK, null, { difficulty: 'beginner' });
        return { blkKind: blk.kind, blkIdx: blk.index, expectBlk: E.toIndex(7, 7), winKind: win.kind, winIdx: win.index };
      });
      assert.equal(res.blkKind, 'block');
      assert.equal(res.blkIdx, res.expectBlk);
      assert.equal(res.winKind, 'win');
      await page.click('#difficulty-control button[data-difficulty="standard"]');
      return 'hard/standard 切换与规则保护通过';
    });

    // 6. 双人模式五连胜负与结算横幅
    await step('6. 双人对弈五连获胜、结算横幅与再来一局', async () => {
      await page.click('#btn-settings');
      await page.click('#mode-control button[data-mode="pvp"]');
      await page.click('[data-close="settings-dialog"]');
      const seq = [[3, 7], [3, 9], [4, 7], [4, 9], [5, 7], [5, 9], [6, 7], [6, 9], [7, 7]];
      for (const [x, y] of seq) {
        const pt = await page.evaluate(([xx, yy]) => {
          const E = window.GomokuEngine;
          return window.__GOMOKU_APP__.boardView.clientPointForIndex(E.toIndex(xx, yy));
        }, [x, y]);
        await page.mouse.click(pt.x, pt.y);
      }
      const over = await page.evaluate(() => ({
        over: window.__GOMOKU_APP__.session.over,
        winner: window.__GOMOKU_APP__.session.winner,
        bannerHidden: document.getElementById('result-banner').hidden,
        title: document.getElementById('result-title').textContent
      }));
      assert.equal(over.over, true);
      assert.equal(over.winner, 1);
      assert.equal(over.bannerHidden, false);
      assert.equal(over.title, '黑棋获胜');
      await page.screenshot({ path: path.join(SHOTS, '06-win-banner.png') });

      await page.click('#btn-result-again');
      const reset = await page.evaluate(() => ({
        over: window.__GOMOKU_APP__.session.over,
        len: window.__GOMOKU_APP__.session.history.length,
        hidden: document.getElementById('result-banner').hidden
      }));
      assert.equal(reset.over, false);
      assert.equal(reset.len, 0);
      assert.equal(reset.hidden, true);
      return '结算与再来一局正常';
    });

    // 7. 触控放大镜选点与松手落子
    await step('7. 触屏拖动显示放大镜并松手落子', async () => {
      await page.evaluate(() => {
        const app = window.__GOMOKU_APP__;
        app.session.newGame({ mode: 'pvp', playerSide: 1 });
      });
      const target = 7 * 15 + 4; // (4,7)
      const pt = await page.evaluate((idx) => window.__GOMOKU_APP__.boardView.clientPointForIndex(idx), target);
      const info = await page.evaluate(({ x, y }) => {
        const canvas = document.getElementById('board');
        const mk = (type) => new PointerEvent(type, {
          pointerId: 99, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: y
        });
        canvas.dispatchEvent(mk('pointerdown'));
        const mag = document.querySelector('.board-magnifier');
        const visibleDuring = mag && mag.style.display !== 'none';
        const dsTarget = mag && mag.dataset.targetIndex;
        const dsCoord = mag && mag.dataset.coord;
        canvas.dispatchEvent(mk('pointermove'));
        canvas.dispatchEvent(mk('pointerup'));
        return {
          visibleDuring,
          dsTarget,
          dsCoord,
          hiddenAfter: mag.style.display === 'none',
          len: window.__GOMOKU_APP__.session.history.length,
          lastMove: window.__GOMOKU_APP__.session.lastMove
        };
      }, pt);
      assert.ok(info.visibleDuring, '按下触屏时放大镜应可见');
      assert.equal(Number(info.dsTarget), target);
      assert.equal(info.dsCoord, 'E8');
      assert.equal(info.hiddenAfter, true);
      assert.equal(info.len, 1);
      assert.equal(info.lastMove, target);

      // 真实 touchscreen.tap 一次
      const pt2 = await page.evaluate(() => window.__GOMOKU_APP__.boardView.clientPointForIndex(120));
      await page.touchscreen.tap(pt2.x, pt2.y);
      await page.waitForTimeout(120);
      const len2 = await page.evaluate(() => window.__GOMOKU_APP__.session.history.length);
      assert.equal(len2, 2, 'touchscreen.tap 应落子一次');
      return `放大镜选点 ${info.dsCoord} 成功`;
    });

    // 8. 坐标/手数偏好与 localStorage 持久化
    await step('8. 偏好设置持久化到 localStorage 并在刷新后恢复', async () => {
      await page.click('#btn-settings');
      await page.click('label[for="opt-numbers"]');
      await page.click('label[for="opt-coords"]');
      const optState = await page.evaluate(() => ({
        nums: window.__GOMOKU_APP__.boardView.showMoveNumbers,
        coords: window.__GOMOKU_APP__.boardView.showCoordinates
      }));
      assert.equal(optState.nums, true);
      assert.equal(optState.coords, true);
      await page.click('[data-close="settings-dialog"]');

      const soundBefore = await page.getAttribute('#btn-sound', 'aria-pressed');
      await page.click('#btn-sound');
      assert.notEqual(await page.getAttribute('#btn-sound', 'aria-pressed'), soundBefore);
      // 恢复音效开启
      await page.click('#btn-sound');

      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => Boolean(window.__GOMOKU_APP__));
      const prefs = await page.evaluate(() => window.__GOMOKU_APP__.getPrefs());
      assert.equal(prefs.showNumbers, true);
      assert.equal(prefs.showCoords, true);
      assert.equal(prefs.sound, true);

      // 关回默认
      await page.click('#btn-settings');
      await page.click('label[for="opt-numbers"]');
      await page.click('label[for="opt-coords"]');
      await page.click('[data-close="settings-dialog"]');
      return '偏好读写正常';
    });

    // 9. 棋局恢复与 localStorage.clear() 不被误写回
    await step('9. 刷新恢复棋局，localStorage.clear() 不被生命周期覆盖', async () => {
      await page.evaluate(() => {
        const app = window.__GOMOKU_APP__;
        app.session.newGame({ mode: 'pvp' });
        app.session.play(112);
        app.session.play(113);
        app.session.play(114);
      });
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => Boolean(window.__GOMOKU_APP__));
      assert.equal(await page.evaluate(() => window.__GOMOKU_APP__.session.history.length), 3);

      const stillCleared = await page.evaluate(() => {
        localStorage.clear();
        window.dispatchEvent(new Event('beforeunload'));
        window.dispatchEvent(new Event('pagehide'));
        document.dispatchEvent(new Event('visibilitychange'));
        return localStorage.getItem('gomoku-lite:game:v1');
      });
      assert.equal(stillCleared, null);
      return '恢复与清空语义正确';
    });

    // 10. Service Worker 与完全离线可玩
    await step('10. Service Worker 缓存就绪后断网仍可加载并与 AI 对弈', async () => {
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });
      await page.waitForFunction(() => document.documentElement.dataset.swReady === '1', null, { timeout: 10000 });
      // 等 active worker 完成 precache 并控制页面
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 10000 });
      // 触发一次在线缓存确保运行时缓存最新
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForFunction(() => Boolean(window.__GOMOKU_APP__) && Boolean(navigator.serviceWorker.controller));

      offlinePhase = true;
      await context.setOffline(true);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.waitForFunction(() => Boolean(window.__GOMOKU_APP__), null, { timeout: 10000 });
      const offlineInfo = await page.evaluate(async () => {
        const app = window.__GOMOKU_APP__;
        app.session.newGame({ mode: 'ai', playerSide: 1 });
        app.onHumanPlace(112);
        const start = performance.now();
        while (performance.now() - start < 6000) {
          if (app.session.history.length >= 2 && !app.session.aiThinking) break;
          await new Promise((r) => setTimeout(r, 80));
        }
        return {
          len: app.session.history.length,
          modelBytes: window.GOMOKU_MODEL_INFO.quantizedBytes,
          modelLoaded: Boolean(app.aiClient.model)
        };
      });
      assert.equal(offlineInfo.len, 2, '断网离线时 AI 也应正常回应');
      assert.ok(offlineInfo.modelLoaded);
      offlinePhase = false;
      await context.setOffline(false);
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => Boolean(window.__GOMOKU_APP__));
      return `离线对局正常，模型 ${offlineInfo.modelBytes} 字节可用`;
    });

    // 11. 模型二进制网络可访问且与内嵌一致
    await step('11. models/gomoku-lite.bin 在线可访问且大小一致', async () => {
      const info = await page.evaluate(async () => {
        const r = await fetch('models/gomoku-lite.bin');
        const buf = await r.arrayBuffer();
        return { status: r.status, len: buf.byteLength, expected: window.GOMOKU_MODEL_INFO.quantizedBytes };
      });
      assert.equal(info.status, 200);
      assert.equal(info.len, info.expected);
      return `${info.len} B`;
    });

    // 12. 键盘方向键 + Enter 落子
    await step('12. 键盘方向键与 Enter 落子可用', async () => {
      await page.evaluate(() => window.__GOMOKU_APP__.session.newGame({ mode: 'pvp' }));
      await page.focus('#board');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      const res = await page.evaluate(() => ({
        len: window.__GOMOKU_APP__.session.history.length,
        idx: window.__GOMOKU_APP__.session.lastMove
      }));
      assert.equal(res.len, 1);
      assert.equal(res.idx, 7 * 15 + 8);
      return `键盘落点索引 ${res.idx}`;
    });

    // 13. 桌面视口布局与零报错总断言
    await step('13. 桌面视口响应式布局无横向溢出，全程零 pageerror/console.error', async () => {
      await page.evaluate(() => window.__GOMOKU_APP__.session.newGame({ mode: 'ai', playerSide: 1 }));
      await page.setViewportSize({ width: 1280, height: 860 });
      await page.waitForTimeout(250);
      const layout = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth,
        boardW: document.getElementById('board').getBoundingClientRect().width
      }));
      assert.ok(layout.sw <= layout.iw + 1, `出现横向溢出 scrollWidth=${layout.sw} innerWidth=${layout.iw}`);
      assert.ok(layout.boardW >= 420 && layout.boardW <= 540, `桌面棋盘宽度异常 ${layout.boardW}`);
      await page.screenshot({ path: path.join(SHOTS, '13-desktop.png') });
      assert.deepEqual(pageErrors, [], '不应有未捕获 pageerror');
      assert.deepEqual(consoleErrors, [], '不应有 console.error');
      return `桌面棋盘宽 ${Math.round(layout.boardW)}px，零报错`;
    });

    await context.close();
  } finally {
    await browser.close();
    server.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nE2E 结果: ${results.length - failed.length}/${results.length} 通过，截图目录 ${SHOTS}`);
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
