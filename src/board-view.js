(function (root, factory) {
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.GomokuBoardView = factory(root.GomokuEngine);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E) {
  'use strict';

  const LINE_COLOR = 'rgba(78, 48, 22, 0.80)';
  const BORDER_COLOR = 'rgba(66, 39, 17, 0.88)';
  const VERMILION = '#b83828';
  const VERMILION_SOFT = 'rgba(184, 56, 40, 0.24)';
  const STAR_POINTS = [
    [3, 3], [9, 3], [3, 9], [9, 9], [7, 7],
    [3, 7], [7, 3], [9, 7], [7, 9],
  ];
  const COL_LABELS = 'ABCDEFGHJKLMNOP';

  function computeGeometry(size) {
    const s = Number(size) > 0 ? Number(size) : 360;
    const margin = s * 0.076;
    const cell = (s - margin * 2) / (E.SIZE - 1);
    return { size: s, margin, cell, radius: cell * 0.445 };
  }

  function pointForIndex(index, size) {
    const g = computeGeometry(size);
    const x = index % E.SIZE;
    const y = Math.floor(index / E.SIZE);
    return { x: g.margin + x * g.cell, y: g.margin + y * g.cell };
  }

  function indexFromPoint(px, py, size, allowFar) {
    const g = computeGeometry(size);
    let gx = (px - g.margin) / g.cell;
    let gy = (py - g.margin) / g.cell;
    if (allowFar) {
      gx = Math.max(0, Math.min(E.SIZE - 1, gx));
      gy = Math.max(0, Math.min(E.SIZE - 1, gy));
    } else {
      if (gx < -0.45 || gx > E.SIZE - 1 + 0.45 || gy < -0.45 || gy > E.SIZE - 1 + 0.45) {
        return null;
      }
    }
    const x = Math.round(gx);
    const y = Math.round(gy);
    if (x < 0 || x >= E.SIZE || y < 0 || y >= E.SIZE) return null;
    if (!allowFar) {
      const dx = gx - x;
      const dy = gy - y;
      if (dx * dx + dy * dy > 0.45 * 0.45) return null;
    }
    return E.toIndex(x, y);
  }

  function coordLabel(index) {
    const x = index % E.SIZE;
    const y = Math.floor(index / E.SIZE);
    return (COL_LABELS[x] || '?') + String(y + 1);
  }

  function makeCanvas(width, height) {
    if (typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      return c;
    }
    return null;
  }

  function buildStoneSprite(kind, pixelSize) {
    const c = makeCanvas(pixelSize, pixelSize);
    if (!c) return null;
    const ctx = c.getContext('2d');
    const cx = pixelSize / 2;
    const cy = pixelSize / 2;
    const r = pixelSize * 0.43;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy + pixelSize * 0.032, r * 0.98, 0, Math.PI * 2);
    ctx.fillStyle = kind === E.BLACK ? 'rgba(35, 20, 8, 0.30)' : 'rgba(45, 26, 10, 0.26)';
    ctx.shadowColor = 'rgba(30, 16, 4, 0.38)';
    ctx.shadowBlur = pixelSize * 0.07;
    ctx.shadowOffsetY = pixelSize * 0.02;
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    const grad = ctx.createRadialGradient(
      cx - r * 0.36, cy - r * 0.42, r * 0.08,
      cx, cy, r * 1.08,
    );
    if (kind === E.BLACK) {
      grad.addColorStop(0, '#626168');
      grad.addColorStop(0.28, '#333237');
      grad.addColorStop(0.72, '#151518');
      grad.addColorStop(1, '#070708');
    } else {
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.42, '#fbf9f4');
      grad.addColorStop(0.82, '#eae5da');
      grad.addColorStop(1, '#d5cfc2');
    }
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = Math.max(1, pixelSize * 0.008);
    ctx.strokeStyle = kind === E.BLACK ? 'rgba(255,255,255,0.09)' : 'rgba(95,80,60,0.24)';
    ctx.stroke();
    ctx.restore();
    return c;
  }

  class BoardView {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.onPlace = typeof options.onPlace === 'function' ? options.onPlace : function () {};
      this.onPreview = typeof options.onPreview === 'function' ? options.onPreview : null;

      this.board = E.createBoard();
      this.lastMove = -1;
      this.winLine = [];
      this.turn = E.BLACK;
      this.interactive = true;
      this.showCoordinates = Boolean(options.showCoordinates);
      this.showMoveNumbers = Boolean(options.showMoveNumbers);
      this.showGhost = options.showGhost !== false;
      this.moveNumbers = [];

      this.size = 320;
      this.dpr = 1;
      this.geometry = computeGeometry(this.size);
      this.hoverIndex = -1;
      this.cursorIndex = E.toIndex(7, 7);
      this.keyboardActive = false;
      this._press = null;
      this._animIndex = -1;
      this._animStart = 0;
      this._raf = 0;
      this._destroyed = false;
      this._reducedMotion = false;

      this.sprites = { 1: null, 2: null };
      this._spriteKey = '';

      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        this._motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
        this._reducedMotion = this._motionQuery.matches;
        const onChange = (e) => { this._reducedMotion = e.matches; };
        if (this._motionQuery.addEventListener) this._motionQuery.addEventListener('change', onChange);
      }

      this._initMagnifier();
      this._bindEvents();

      if (typeof ResizeObserver === 'function') {
        this._resizeObserver = new ResizeObserver(() => this.resize());
        this._resizeObserver.observe(this.canvas);
      }
      this.resize();
    }

    _initMagnifier() {
      if (typeof document === 'undefined') return;
      const el = document.createElement('canvas');
      el.className = 'board-magnifier';
      el.setAttribute('aria-hidden', 'true');
      el.hidden = true;
      document.body.appendChild(el);
      this.magnifier = el;
      this.magCtx = el.getContext('2d');
      this.magSize = 148;
      this.magZoom = 2.05;
    }

    _bindEvents() {
      this._handlers = {
        pointerdown: (e) => this._onPointerDown(e),
        pointermove: (e) => this._onPointerMove(e),
        pointerup: (e) => this._onPointerUp(e),
        pointercancel: (e) => this._onPointerCancel(e),
        pointerleave: (e) => this._onPointerLeave(e),
        keydown: (e) => this._onKeyDown(e),
        blur: () => {
          this.keyboardActive = false;
          this.requestRender();
        },
      };
      for (const [name, fn] of Object.entries(this._handlers)) {
        this.canvas.addEventListener(name, fn);
      }
    }

    _localPoint(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      return { x: clientX - rect.left, y: clientY - rect.top, rect };
    }

    indexFromClient(clientX, clientY, allowFar = false) {
      const p = this._localPoint(clientX, clientY);
      return indexFromPoint(p.x, p.y, this.size, allowFar);
    }

    pointForIndex(index) {
      return pointForIndex(index, this.size);
    }

    clientPointForIndex(index) {
      const rect = this.canvas.getBoundingClientRect();
      const p = this.pointForIndex(index);
      return {
        x: rect.left + (p.x / this.size) * rect.width,
        y: rect.top + (p.y / this.size) * rect.height,
      };
    }

    resize() {
      if (this._destroyed) return;
      const rect = this.canvas.getBoundingClientRect();
      const cssSize = Math.max(120, Math.round(Math.min(rect.width || 320, rect.height || rect.width || 320)));
      const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 3);
      if (cssSize === this.size && dpr === this.dpr && this.canvas.width === Math.round(cssSize * dpr)) {
        return;
      }
      this.size = cssSize;
      this.dpr = dpr;
      this.canvas.width = Math.round(cssSize * dpr);
      this.canvas.height = Math.round(cssSize * dpr);
      this.geometry = computeGeometry(cssSize);
      this.sprites = {
        1: buildStoneSprite(E.BLACK, Math.max(32, Math.round(this.geometry.radius * 2 * dpr * 2.6))),
        2: buildStoneSprite(E.WHITE, Math.max(32, Math.round(this.geometry.radius * 2 * dpr * 2.6))),
      };
      this._spriteKey = cssSize + ':' + dpr;
      this.requestRender();
    }

    setState(state = {}) {
      const prevLast = this.lastMove;
      if (state.board) this.board = state.board instanceof Uint8Array ? state.board : Uint8Array.from(state.board);
      if ('lastMove' in state) this.lastMove = state.lastMove;
      if ('winLine' in state) this.winLine = state.winLine || [];
      if ('turn' in state) this.turn = state.turn;
      if ('interactive' in state) this.interactive = Boolean(state.interactive);
      if (state.history) {
        this.moveNumbers = [];
        state.history.forEach((move, idx) => { this.moveNumbers[move.index] = idx + 1; });
      } else {
        this.moveNumbers = [];
        for (let i = 0; i < E.SIZE * E.SIZE; i++) {
          if (this.board[i] !== E.EMPTY) this.moveNumbers[i] = 0;
        }
      }
      if (this.lastMove >= 0 && this.lastMove !== prevLast && this.board[this.lastMove] !== E.EMPTY) {
        this._animIndex = this.lastMove;
        this._animStart = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      }
      if (!this.interactive) {
        this.hoverIndex = -1;
        this.keyboardActive = false;
      }
      this.requestRender();
    }

    setOptions(options = {}) {
      if ('showCoordinates' in options) this.showCoordinates = Boolean(options.showCoordinates);
      if ('showMoveNumbers' in options) this.showMoveNumbers = Boolean(options.showMoveNumbers);
      if ('showGhost' in options) this.showGhost = Boolean(options.showGhost);
      this.requestRender();
    }

    requestRender() {
      if (this._destroyed) return;
      if (this._raf) return;
      if (typeof requestAnimationFrame === 'function') {
        this._raf = requestAnimationFrame(() => {
          this._raf = 0;
          this.render();
        });
      } else {
        this.render();
      }
    }

    render(now) {
      if (this._destroyed) return;
      const ctx = this.ctx;
      const size = this.size;
      const g = this.geometry;
      const nowMs = Number.isFinite(now)
        ? now
        : (typeof performance !== 'undefined' ? performance.now() : Date.now());

      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      this._drawWood(ctx, size);

      // 棋盘边线
      const inset = g.margin - g.cell * 0.5;
      ctx.strokeStyle = BORDER_COLOR;
      ctx.lineWidth = Math.max(1.2, size * 0.0045);
      ctx.strokeRect(inset, inset, size - inset * 2, size - inset * 2);

      // 网格
      ctx.strokeStyle = LINE_COLOR;
      ctx.lineWidth = Math.max(1, size * 0.0031);
      ctx.beginPath();
      for (let i = 0; i < E.SIZE; i++) {
        const pos = g.margin + i * g.cell;
        ctx.moveTo(g.margin, pos);
        ctx.lineTo(size - g.margin, pos);
        ctx.moveTo(pos, g.margin);
        ctx.lineTo(pos, size - g.margin);
      }
      ctx.stroke();

      // 星位
      ctx.fillStyle = 'rgba(62, 36, 15, 0.88)';
      for (const [sx, sy] of STAR_POINTS) {
        ctx.beginPath();
        ctx.arc(g.margin + sx * g.cell, g.margin + sy * g.cell, Math.max(2.4, g.cell * 0.115), 0, Math.PI * 2);
        ctx.fill();
      }

      if (this.showCoordinates) this._drawCoordinates(ctx);

      // 棋子
      for (let i = 0; i < E.SIZE * E.SIZE; i++) {
        const v = this.board[i];
        if (v === E.EMPTY) continue;
        const p = pointForIndex(i, size);
        let scale = 1;
        if (i === this._animIndex && !this._reducedMotion) {
          const t = (nowMs - this._animStart) / 190;
          if (t >= 0 && t < 1) {
            const ease = 1 - Math.pow(1 - t, 3);
            scale = 1.22 - 0.22 * ease;
          } else if (t >= 1) {
            this._animIndex = -1;
          }
        }
        const sprite = this.sprites[v];
        const drawSize = (g.radius * 2 / 0.86) * scale;
        if (sprite) {
          ctx.drawImage(sprite, p.x - drawSize / 2, p.y - drawSize / 2, drawSize, drawSize);
        }
      }

      // 落子序号
      if (this.showMoveNumbers) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `600 ${Math.max(9, Math.round(g.cell * 0.44))}px system-ui, -apple-system, sans-serif`;
        for (let i = 0; i < E.SIZE * E.SIZE; i++) {
          const n = this.moveNumbers[i];
          if (!n || this.board[i] === E.EMPTY) continue;
          const p = pointForIndex(i, size);
          ctx.fillStyle = this.board[i] === E.BLACK ? 'rgba(244,238,226,0.88)' : 'rgba(46,38,30,0.84)';
          ctx.fillText(String(n), p.x, p.y + 0.5);
        }
      }

      // 最后一手朱砂标记
      if (this.lastMove >= 0 && this.lastMove < E.SIZE * E.SIZE && this.board[this.lastMove] !== E.EMPTY) {
        const p = pointForIndex(this.lastMove, size);
        if (this.showMoveNumbers) {
          ctx.strokeStyle = VERMILION;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(p.x, p.y, g.radius * 1.06, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.fillStyle = VERMILION;
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(2.6, g.cell * 0.135), 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,248,238,0.7)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }

      // 获胜连线
      if (this.winLine && this.winLine.length >= 5) {
        const first = pointForIndex(this.winLine[0], size);
        const last = pointForIndex(this.winLine[this.winLine.length - 1], size);
        const dx = last.x - first.x;
        const dy = last.y - first.y;
        const len = Math.hypot(dx, dy) || 1;
        const ex = (dx / len) * g.cell * 0.36;
        const ey = (dy / len) * g.cell * 0.36;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = VERMILION_SOFT;
        ctx.lineWidth = Math.max(6, g.cell * 0.32);
        ctx.beginPath();
        ctx.moveTo(first.x - ex, first.y - ey);
        ctx.lineTo(last.x + ex, last.y + ey);
        ctx.stroke();
        ctx.strokeStyle = VERMILION;
        ctx.lineWidth = Math.max(2.5, g.cell * 0.12);
        ctx.beginPath();
        ctx.moveTo(first.x - ex, first.y - ey);
        ctx.lineTo(last.x + ex, last.y + ey);
        ctx.stroke();
        ctx.restore();
      }

      // 桌面 hover 预览与键盘光标（触屏由放大镜承担提示，棋盘保持干净）
      if (this.interactive) {
        const touchAiming = this._press && (this._press.type === 'touch' || this._press.type === 'pen');
        const ghostIdx = touchAiming ? -1 : (this.keyboardActive ? this.cursorIndex : this.hoverIndex);
        if (ghostIdx >= 0 && ghostIdx < E.SIZE * E.SIZE && this.board[ghostIdx] === E.EMPTY) {
          const p = pointForIndex(ghostIdx, size);
          if (!this.keyboardActive && this.showGhost) {
            ctx.save();
            ctx.globalAlpha = 0.42;
            const sprite = this.sprites[this.turn];
            const drawSize = (g.radius * 2 / 0.86);
            if (sprite) ctx.drawImage(sprite, p.x - drawSize / 2, p.y - drawSize / 2, drawSize, drawSize);
            ctx.restore();
          }
          ctx.strokeStyle = VERMILION;
          ctx.lineWidth = 1.8;
          const r = this.keyboardActive ? g.cell * 0.52 : g.radius * 1.12;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      if (this._animIndex >= 0 && !this._reducedMotion) {
        this.requestRender();
      }
    }

    _drawWood(ctx, size) {
      const grad = ctx.createLinearGradient(0, 0, size, size);
      grad.addColorStop(0, '#e8c892');
      grad.addColorStop(0.48, '#deb77b');
      grad.addColorStop(1, '#d3a666');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);

      // 确定性浅木纹，避免重绘闪烁
      ctx.save();
      ctx.lineWidth = Math.max(0.8, size * 0.003);
      for (let i = 0; i < 26; i++) {
        const base = (i / 26) * size;
        ctx.beginPath();
        for (let x = -10; x <= size + 10; x += size / 12) {
          const y = base + Math.sin(x * 0.018 + i * 1.7) * size * 0.012 + Math.cos(x * 0.007 + i) * size * 0.008;
          if (x === -10) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = i % 2 === 0 ? 'rgba(130, 78, 26, 0.055)' : 'rgba(255, 238, 200, 0.09)';
        ctx.stroke();
      }
      ctx.restore();
    }

    _drawCoordinates(ctx) {
      const g = this.geometry;
      ctx.save();
      ctx.fillStyle = 'rgba(78, 47, 20, 0.72)';
      ctx.font = `600 ${Math.max(8, Math.round(g.cell * 0.36))}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < E.SIZE; i++) {
        const pos = g.margin + i * g.cell;
        const label = COL_LABELS[i] || '';
        ctx.fillText(label, pos, g.margin * 0.42);
        ctx.fillText(label, pos, this.size - g.margin * 0.42);
        const num = String(i + 1);
        ctx.fillText(num, g.margin * 0.42, pos);
        ctx.fillText(num, this.size - g.margin * 0.42, pos);
      }
      ctx.restore();
    }

    _onPointerDown(e) {
      if (e.button !== undefined && e.button !== 0) return;
      this.keyboardActive = false;
      if (!this.interactive) return;
      const p = this._localPoint(e.clientX, e.clientY);
      if (e.pointerType === 'touch' || e.pointerType === 'pen') {
        e.preventDefault();
        this._press = {
          pointerId: e.pointerId,
          type: e.pointerType,
          startX: e.clientX,
          startY: e.clientY,
          targetIndex: indexFromPoint(p.x, p.y, this.size, true),
        };
        try { this.canvas.setPointerCapture(e.pointerId); } catch (_) { /* noop */ }
        this._drawMagnifier(p.x, p.y, e.clientX, e.clientY);
        this.hoverIndex = this._press.targetIndex;
        this.requestRender();
      } else {
        this._press = {
          pointerId: e.pointerId,
          type: 'mouse',
          startX: e.clientX,
          startY: e.clientY,
          targetIndex: indexFromPoint(p.x, p.y, this.size, false),
        };
        try { this.canvas.setPointerCapture(e.pointerId); } catch (_) { /* noop */ }
        this.hoverIndex = this._press.targetIndex || -1;
        this.requestRender();
      }
    }

    _onPointerMove(e) {
      if (!this.interactive) return;
      const p = this._localPoint(e.clientX, e.clientY);
      if (this._press && this._press.pointerId === e.pointerId) {
        if (this._press.type === 'touch' || this._press.type === 'pen') {
          e.preventDefault();
          const target = indexFromPoint(p.x, p.y, this.size, true);
          this._press.targetIndex = target;
          this._press.lastClientX = e.clientX;
          this._press.lastClientY = e.clientY;
          this.hoverIndex = target;
          this._drawMagnifier(p.x, p.y, e.clientX, e.clientY);
          this.requestRender();
          return;
        }
        const target = indexFromPoint(p.x, p.y, this.size, false);
        this._press.targetIndex = target;
      }
      if (e.pointerType === 'mouse') {
        this.hoverIndex = indexFromPoint(p.x, p.y, this.size, false) ?? -1;
        this.canvas.style.cursor = this.hoverIndex >= 0 && this.board[this.hoverIndex] === E.EMPTY ? 'pointer' : 'default';
        this.requestRender();
      }
    }

    _onPointerUp(e) {
      if (!this._press || this._press.pointerId !== e.pointerId) return;
      const press = this._press;
      this._press = null;
      try { this.canvas.releasePointerCapture(e.pointerId); } catch (_) { /* noop */ }
      this._hideMagnifier();

      if (!this.interactive) return;
      if (press.type === 'touch' || press.type === 'pen') {
        if (Number.isInteger(press.targetIndex) && press.targetIndex >= 0) {
          this.onPlace(press.targetIndex);
        }
      } else {
        const p = this._localPoint(e.clientX, e.clientY);
        const idx = indexFromPoint(p.x, p.y, this.size, false);
        const moved = Math.hypot(e.clientX - press.startX, e.clientY - press.startY);
        if (idx !== null && idx === press.targetIndex && moved < 24) {
          this.onPlace(idx);
        }
      }
      if (e.pointerType !== 'mouse') this.hoverIndex = -1;
      this.requestRender();
    }

    _onPointerCancel(e) {
      if (this._press && this._press.pointerId === e.pointerId) {
        this._press = null;
        this._hideMagnifier();
        this.hoverIndex = -1;
        this.requestRender();
      }
    }

    _onPointerLeave(e) {
      if (e.pointerType === 'mouse' && !this._press) {
        this.hoverIndex = -1;
        this.requestRender();
      }
    }

    _onKeyDown(e) {
      const x = this.cursorIndex % E.SIZE;
      const y = Math.floor(this.cursorIndex / E.SIZE);
      let nx = x;
      let ny = y;
      if (e.key === 'ArrowLeft') nx = Math.max(0, x - 1);
      else if (e.key === 'ArrowRight') nx = Math.min(E.SIZE - 1, x + 1);
      else if (e.key === 'ArrowUp') ny = Math.max(0, y - 1);
      else if (e.key === 'ArrowDown') ny = Math.min(E.SIZE - 1, y + 1);
      else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.keyboardActive = true;
        if (this.interactive) this.onPlace(this.cursorIndex);
        return;
      } else {
        return;
      }
      e.preventDefault();
      this.keyboardActive = true;
      this.cursorIndex = E.toIndex(nx, ny);
      this.requestRender();
    }

    _drawMagnifier(localX, localY, clientX, clientY) {
      if (!this.magnifier || !this._press) return;
      const mag = this.magnifier;
      const mSize = this.magSize;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      if (mag.width !== Math.round(mSize * dpr)) {
        mag.width = Math.round(mSize * dpr);
        mag.height = Math.round(mSize * dpr);
      }
      mag.hidden = false;

      const g = this.geometry;
      const target = this._press.targetIndex;
      const center = pointForIndex(Math.max(0, target), this.size);
      const srcSize = mSize / this.magZoom;

      // 在固定定位的放大镜画布上绘制，避免被棋盘圆角裁切
      // 背景先填充木色，处理靠近边缘时源区域越界的情况
      const ctx = this.magCtx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, mSize, mSize);
      ctx.save();
      ctx.beginPath();
      ctx.arc(mSize / 2, mSize / 2, mSize / 2 - 3, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = '#deb77b';
      ctx.fillRect(0, 0, mSize, mSize);

      const sx = center.x - srcSize / 2;
      const sy = center.y - srcSize / 2;
      const cxScreen = (center.x - sx) * this.magZoom;
      const cyScreen = (center.y - sy) * this.magZoom;
      // 精确求源矩形与画布边界交集，避免边缘处缩放挤压或偏移
      const x0 = Math.max(0, sx);
      const y0 = Math.max(0, sy);
      const x1 = Math.min(this.size, sx + srcSize);
      const y1 = Math.min(this.size, sy + srcSize);
      if (x1 > x0 && y1 > y0) {
        ctx.drawImage(
          this.canvas,
          x0 * this.dpr, y0 * this.dpr, (x1 - x0) * this.dpr, (y1 - y0) * this.dpr,
          (x0 - sx) * this.magZoom, (y0 - sy) * this.magZoom, (x1 - x0) * this.magZoom, (y1 - y0) * this.magZoom,
        );
      }

      // 目标交点高亮环（与石子的落点外沿吻合，干净无歧义）
      const legal = target !== null && this.board[target] === E.EMPTY;
      ctx.strokeStyle = legal ? VERMILION : 'rgba(90, 60, 40, 0.55)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(cxScreen, cyScreen, g.radius * this.magZoom + 2.5, 0, Math.PI * 2);
      ctx.stroke();
      if (legal) {
        ctx.fillStyle = VERMILION;
        ctx.beginPath();
        ctx.arc(cxScreen, cyScreen, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 外圈白边与阴影感
      ctx.strokeStyle = 'rgba(250, 246, 236, 0.96)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(mSize / 2, mSize / 2, mSize / 2 - 2.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(70, 40, 18, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(mSize / 2, mSize / 2, mSize / 2 - 0.6, 0, Math.PI * 2);
      ctx.stroke();

      const vw = window.innerWidth || 390;
      const vh = window.innerHeight || 844;
      const labelSpace = 22;
      let left = clientX - mSize / 2;
      left = Math.max(8, Math.min(vw - mSize - 8, left));
      let top = clientY - mSize - 34;
      if (top < 8 + labelSpace) {
        top = Math.min(vh - mSize - 8, clientY + 34);
      }
      mag.style.left = Math.round(left) + 'px';
      mag.style.top = Math.round(top) + 'px';
      mag.style.width = mSize + 'px';
      mag.style.height = mSize + 'px';
      mag.dataset.targetIndex = String(target);
      mag.dataset.coord = target !== null ? coordLabel(target) : '';
      mag.setAttribute('data-coord', target !== null ? coordLabel(target) : '');
      mag.dataset.localX = String(localX);
    }

    _hideMagnifier() {
      if (this.magnifier) {
        this.magnifier.hidden = true;
        this.magnifier.dataset.targetIndex = '';
      }
    }

    isMagnifierVisible() {
      return Boolean(this.magnifier && !this.magnifier.hidden);
    }

    destroy() {
      this._destroyed = true;
      if (this._raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._raf);
      this._raf = 0;
      if (this._resizeObserver) this._resizeObserver.disconnect();
      for (const [name, fn] of Object.entries(this._handlers || {})) {
        this.canvas.removeEventListener(name, fn);
      }
      this._hideMagnifier();
      if (this.magnifier && this.magnifier.parentNode) {
        this.magnifier.parentNode.removeChild(this.magnifier);
      }
    }
  }

  return { computeGeometry, pointForIndex, indexFromPoint, coordLabel, BoardView };
});
