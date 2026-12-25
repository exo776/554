(function (root, factory) {
  const engine = typeof module === 'object' && module.exports ? require('./engine.js') : root.GomokuEngine;
  const api = factory(engine);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.GomokuBoardView = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E) {
  'use strict';

  const COLS = 'ABCDEFGHJKLMNOP';
  const STARS = [[3, 3], [7, 3], [11, 3], [3, 7], [7, 7], [11, 7], [3, 11], [7, 11], [11, 11]];

  function computeGeometry(size, paddingRatio = 0.068) {
    const padding = size * paddingRatio;
    const gridSize = size - padding * 2;
    const cell = gridSize / 14;
    return { size, padding, cell, gridSize };
  }

  function pointForIndex(index, geom) {
    const x = index % E.SIZE;
    const y = Math.floor(index / E.SIZE);
    return { x: geom.padding + x * geom.cell, y: geom.padding + y * geom.cell };
  }

  function indexFromPoint(x, y, geom) {
    const cx = Math.round((x - geom.padding) / geom.cell);
    const cy = Math.round((y - geom.padding) / geom.cell);
    if (!E.inBounds(cx, cy)) return -1;
    const px = geom.padding + cx * geom.cell;
    const py = geom.padding + cy * geom.cell;
    if (Math.hypot(x - px, y - py) > geom.cell * 0.55) return -1;
    return E.toIndex(cx, cy);
  }

  function coordLabel(index) {
    if (!Number.isInteger(index) || index < 0 || index >= E.CELL_COUNT) return '';
    const x = index % E.SIZE;
    const y = Math.floor(index / E.SIZE);
    return COLS[x] + String(E.SIZE - y);
  }

  class BoardView {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.onPlace = typeof options.onPlace === 'function' ? options.onPlace : null;
      this.showCoordinates = Boolean(options.showCoordinates);
      this.showMoveNumbers = Boolean(options.showMoveNumbers);
      this.board = E.createBoard();
      this.lastMove = -1;
      this.winLine = null;
      this.turn = E.BLACK;
      this.interactive = true;
      this.history = [];
      this.hoverIndex = -1;
      this.focusIndex = E.CENTER_INDEX;
      this.keyboardMode = false;
      this.cssSize = 300;
      this.geom = computeGeometry(300);
      this.dpr = 1;
      this._spriteCache = { key: '', sprites: {} };
      this.magnifier = null;
      this.magnifierCtx = null;
      this.touchActive = false;
      this.magnifierTarget = -1;
      this.destroyed = false;

      this._onPointerMove = this._handlePointerMove.bind(this);
      this._onPointerDown = this._handlePointerDown.bind(this);
      this._onPointerUp = this._handlePointerUp.bind(this);
      this._onPointerCancel = this._handlePointerCancel.bind(this);
      this._onPointerLeave = this._handlePointerLeave.bind(this);
      this._onKeyDown = this._handleKeyDown.bind(this);
      this._onBlur = () => { this.keyboardMode = false; this.render(); };

      canvas.addEventListener('pointermove', this._onPointerMove);
      canvas.addEventListener('pointerdown', this._onPointerDown);
      canvas.addEventListener('pointerup', this._onPointerUp);
      canvas.addEventListener('pointercancel', this._onPointerCancel);
      canvas.addEventListener('pointerleave', this._onPointerLeave);
      canvas.addEventListener('keydown', this._onKeyDown);
      canvas.addEventListener('blur', this._onBlur);

      if (typeof ResizeObserver !== 'undefined') {
        this._ro = new ResizeObserver(() => this.resize());
        this._ro.observe(canvas);
      } else {
        this._ro = null;
        this._onWinResize = () => this.resize();
        if (typeof window !== 'undefined') window.addEventListener('resize', this._onWinResize);
      }
      this.resize();
      if (options.board) {
        this.setState(options);
      }
    }

    setOnPlace(fn) {
      this.onPlace = fn;
    }

    setOptions(opts = {}) {
      if (opts.showCoordinates !== undefined) this.showCoordinates = Boolean(opts.showCoordinates);
      if (opts.showMoveNumbers !== undefined) this.showMoveNumbers = Boolean(opts.showMoveNumbers);
      this.render();
    }

    setState(state = {}) {
      if (state.board) this.board = new Uint8Array(state.board);
      if (state.lastMove !== undefined) this.lastMove = state.lastMove;
      if (state.winLine !== undefined) this.winLine = state.winLine;
      if (state.turn !== undefined) this.turn = state.turn;
      if (state.interactive !== undefined) this.interactive = Boolean(state.interactive);
      if (state.history !== undefined) this.history = state.history;
      this.render();
    }

    resize() {
      if (this.destroyed) return;
      const rect = this.canvas.getBoundingClientRect();
      const size = rect.width > 10 ? rect.width : (this.canvas.clientWidth || 320);
      this.cssSize = size;
      this.dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      this.canvas.width = Math.round(size * this.dpr);
      this.canvas.height = Math.round(size * this.dpr);
      this.geom = computeGeometry(size);
      this.render();
    }

    clientPointForIndex(index) {
      const rect = this.canvas.getBoundingClientRect();
      const pt = pointForIndex(index, this.geom);
      const scale = rect.width / this.cssSize;
      return { x: rect.left + pt.x * scale, y: rect.top + pt.y * scale };
    }

    indexFromClient(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const scale = this.cssSize / (rect.width || this.cssSize);
      const x = (clientX - rect.left) * scale;
      const y = (clientY - rect.top) * scale;
      return indexFromPoint(x, y, this.geom);
    }

    _handlePointerDown(e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.keyboardMode = false;
      try { this.canvas.focus({ preventScroll: true }); } catch (_) {}
      if (e.pointerType === 'touch') {
        this.touchActive = true;
        try { this.canvas.setPointerCapture(e.pointerId); } catch (_) {}
        this._updateMagnifier(e.clientX, e.clientY);
      } else {
        this.hoverIndex = this.indexFromClient(e.clientX, e.clientY);
        this.render();
      }
    }

    _handlePointerMove(e) {
      if (e.pointerType === 'touch') {
        if (this.touchActive) this._updateMagnifier(e.clientX, e.clientY);
        return;
      }
      const idx = this.indexFromClient(e.clientX, e.clientY);
      if (idx !== this.hoverIndex) {
        this.hoverIndex = idx;
        this.render();
      }
    }

    _handlePointerUp(e) {
      if (e.pointerType === 'touch') {
        const target = this._updateMagnifier(e.clientX, e.clientY);
        this.touchActive = false;
        this._hideMagnifier(target);
        if (this.interactive && target >= 0 && this.board[target] === E.EMPTY && this.onPlace) {
          this.onPlace(target);
        }
        return;
      }
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const idx = this.indexFromClient(e.clientX, e.clientY);
      this.hoverIndex = idx;
      this.render();
      if (this.interactive && idx >= 0 && this.board[idx] === E.EMPTY && this.onPlace) {
        this.onPlace(idx);
      }
    }

    _handlePointerCancel() {
      this.touchActive = false;
      this._hideMagnifier(this.magnifierTarget);
    }

    _handlePointerLeave(e) {
      if (e.pointerType !== 'touch') {
        this.hoverIndex = -1;
        this.render();
      }
    }

    _handleKeyDown(e) {
      const { x, y } = E.toXY(this.focusIndex);
      let nx = x;
      let ny = y;
      if (e.key === 'ArrowLeft') nx = Math.max(0, x - 1);
      else if (e.key === 'ArrowRight') nx = Math.min(E.SIZE - 1, x + 1);
      else if (e.key === 'ArrowUp') ny = Math.max(0, y - 1);
      else if (e.key === 'ArrowDown') ny = Math.min(E.SIZE - 1, y + 1);
      else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.keyboardMode = true;
        if (this.interactive && this.board[this.focusIndex] === E.EMPTY && this.onPlace) {
          this.onPlace(this.focusIndex);
        }
        this.render();
        return;
      } else return;
      e.preventDefault();
      this.keyboardMode = true;
      this.focusIndex = E.toIndex(nx, ny);
      this.render();
    }

    _ensureMagnifier() {
      if (this.magnifier || typeof document === 'undefined') return;
      const c = document.createElement('canvas');
      c.className = 'board-magnifier';
      c.setAttribute('aria-hidden', 'true');
      const sizeCss = 136;
      c.style.width = sizeCss + 'px';
      c.style.height = sizeCss + 'px';
      c.style.display = 'none';
      document.body.appendChild(c);
      this.magnifier = c;
      this.magnifierCtx = c.getContext('2d');
      this.magnifierSize = sizeCss;
    }

    _updateMagnifier(clientX, clientY) {
      this._ensureMagnifier();
      if (!this.magnifier) return -1;
      let target = this.indexFromClient(clientX, clientY);
      if (target < 0) {
        // 允许手指稍微偏出棋盘边缘时吸附到最近交叉点
        const rect = this.canvas.getBoundingClientRect();
        const lx = ((clientX - rect.left) / rect.width) * this.cssSize;
        const ly = ((clientY - rect.top) / rect.height) * this.cssSize;
        target = indexFromPoint(lx, ly, this.geom);
      }
      this.magnifierTarget = target;
      this.magnifier.dataset.targetIndex = String(target);
      this.magnifier.dataset.coord = coordLabel(target);
      this.magnifier.style.display = 'block';

      const sizeCss = this.magnifierSize;
      let left = clientX - sizeCss / 2;
      let top = clientY - sizeCss * 1.55;
      const maxLeft = (window.innerWidth || 400) - sizeCss - 6;
      left = Math.max(6, Math.min(maxLeft, left));
      top = Math.max(6, top);
      this.magnifier.style.left = Math.round(left) + 'px';
      this.magnifier.style.top = Math.round(top) + 'px';

      this._renderMagnifier(target);
      return target;
    }

    _renderMagnifier(target) {
      const c = this.magnifier;
      const dpr = this.dpr;
      const sizeCss = this.magnifierSize;
      if (c.width !== Math.round(sizeCss * dpr)) {
        c.width = Math.round(sizeCss * dpr);
        c.height = Math.round(sizeCss * dpr);
      }
      const ctx = this.magnifierCtx;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, sizeCss, sizeCss);
      ctx.fillStyle = '#e2b271';
      ctx.fillRect(0, 0, sizeCss, sizeCss);

      if (target >= 0) {
        const pt = pointForIndex(target, this.geom);
        const span = this.geom.cell * 4.6; // 视野宽度（主棋盘 CSS 像素）
        let sx = pt.x - span / 2;
        let sy = pt.y - span / 2;
        sx = Math.max(0, Math.min(this.cssSize - span, sx));
        sy = Math.max(0, Math.min(this.cssSize - span, sy));
        // 源矩形与目标矩形同为正方形，边缘只做平移裁剪，绝不拉伸
        ctx.drawImage(this.canvas, sx * dpr, sy * dpr, span * dpr, span * dpr, 0, 0, sizeCss, sizeCss);

        const tx = ((pt.x - sx) / span) * sizeCss;
        const ty = ((pt.y - sy) / span) * sizeCss;
        ctx.strokeStyle = '#c23b2b';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(tx, ty, sizeCss * 0.115, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#c23b2b';
        ctx.beginPath();
        ctx.arc(tx, ty, 2.4, 0, Math.PI * 2);
        ctx.fill();

        if (this.board[target] === E.EMPTY && this.interactive) {
          ctx.fillStyle = 'rgba(194, 59, 43, 0.18)';
          ctx.beginPath();
          ctx.arc(tx, ty, sizeCss * 0.105, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // 顶部坐标标签
      ctx.fillStyle = 'rgba(44, 36, 26, 0.82)';
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(target >= 0 ? coordLabel(target) : '—', sizeCss / 2, 16);
      ctx.restore();
    }

    _hideMagnifier() {
      if (this.magnifier) this.magnifier.style.display = 'none';
    }

    _getStoneSprite(player) {
      const r = this.geom.cell * 0.43;
      const key = Math.round(r * 100) + ':' + this.dpr + ':' + player;
      if (this._spriteCache.key === key) return this._spriteCache.sprites[player];
      const pad = r * 0.45;
      const full = (r + pad) * 2;
      const off = document.createElement('canvas');
      off.width = Math.max(2, Math.round(full * this.dpr));
      off.height = Math.max(2, Math.round(full * this.dpr));
      const ctx = off.getContext('2d');
      ctx.scale(this.dpr, this.dpr);
      const cx = full / 2;
      const cy = full / 2;

      // 底部柔和阴影
      ctx.save();
      ctx.fillStyle = 'rgba(52, 32, 12, 0.24)';
      ctx.beginPath();
      ctx.ellipse(cx, cy + r * 0.14, r * 0.98, r * 0.9, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const grad = ctx.createRadialGradient(cx - r * 0.34, cy - r * 0.38, r * 0.1, cx, cy, r);
      if (player === E.BLACK) {
        grad.addColorStop(0, '#5b554e');
        grad.addColorStop(0.38, '#2c2825');
        grad.addColorStop(1, '#141210');
      } else {
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.55, '#f6f1e7');
        grad.addColorStop(1, '#cfc4b1');
      }
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();

      if (player === E.WHITE) {
        ctx.strokeStyle = 'rgba(120, 102, 80, 0.35)';
        ctx.lineWidth = Math.max(0.6, r * 0.05);
        ctx.stroke();
      }
      this._spriteCache.key = key;
      this._spriteCache.sprites[player] = { canvas: off, full, r };
      return this._spriteCache.sprites[player];
    }

    render() {
      if (this.destroyed || !this.ctx) return;
      const ctx = this.ctx;
      const size = this.cssSize;
      const geom = this.geom;
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);

      // 温润木色底
      const bg = ctx.createLinearGradient(0, 0, size, size);
      bg.addColorStop(0, '#e8bd7e');
      bg.addColorStop(0.55, '#dfae6b');
      bg.addColorStop(1, '#d59c57');
      roundRect(ctx, 0, 0, size, size, size * 0.025);
      ctx.fillStyle = bg;
      ctx.fill();

      // 细腻木纹
      ctx.save();
      roundRect(ctx, 0, 0, size, size, size * 0.025);
      ctx.clip();
      ctx.strokeStyle = 'rgba(139, 89, 34, 0.075)';
      ctx.lineWidth = 1;
      for (let i = 0; i < 26; i++) {
        const yBase = (i + 0.5) * (size / 26);
        ctx.beginPath();
        for (let x = 0; x <= size; x += 12) {
          const y = yBase + Math.sin(x * 0.018 + i * 1.7) * 2.2 + Math.cos(x * 0.007 + i) * 1.4;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.restore();

      // 棋盘线
      ctx.strokeStyle = '#5a3a1a';
      ctx.lineWidth = Math.max(0.85, size / 430);
      ctx.beginPath();
      for (let i = 0; i < E.SIZE; i++) {
        const p = geom.padding + i * geom.cell;
        ctx.moveTo(geom.padding, p);
        ctx.lineTo(geom.padding + geom.gridSize, p);
        ctx.moveTo(p, geom.padding);
        ctx.lineTo(p, geom.padding + geom.gridSize);
      }
      ctx.stroke();

      // 外框加粗
      ctx.strokeStyle = '#4c2f13';
      ctx.lineWidth = Math.max(1.4, size / 260);
      ctx.strokeRect(geom.padding, geom.padding, geom.gridSize, geom.gridSize);

      // 星位
      ctx.fillStyle = '#4c2f13';
      for (const [sx, sy] of STARS) {
        ctx.beginPath();
        ctx.arc(geom.padding + sx * geom.cell, geom.padding + sy * geom.cell, geom.cell * 0.095, 0, Math.PI * 2);
        ctx.fill();
      }

      // 坐标
      if (this.showCoordinates) {
        ctx.fillStyle = 'rgba(76, 47, 19, 0.78)';
        ctx.font = `600 ${Math.max(8, geom.cell * 0.34)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let i = 0; i < E.SIZE; i++) {
          const p = geom.padding + i * geom.cell;
          ctx.fillText(COLS[i], p, geom.padding * 0.45);
          ctx.fillText(COLS[i], p, size - geom.padding * 0.42);
          ctx.fillText(String(E.SIZE - i), geom.padding * 0.42, p);
          ctx.fillText(String(E.SIZE - i), size - geom.padding * 0.42, p);
        }
      }

      // 棋子
      const spriteB = this._getStoneSprite(E.BLACK);
      const spriteW = this._getStoneSprite(E.WHITE);
      for (let i = 0; i < E.CELL_COUNT; i++) {
        const v = this.board[i];
        if (v !== E.BLACK && v !== E.WHITE) continue;
        const pt = pointForIndex(i, geom);
        const sp = v === E.BLACK ? spriteB : spriteW;
        ctx.drawImage(sp.canvas, pt.x - sp.full / 2, pt.y - sp.full / 2, sp.full, sp.full);
      }

      // 手数序号
      if (this.showMoveNumbers && this.history.length) {
        ctx.font = `600 ${Math.max(8, geom.cell * 0.38)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        this.history.forEach((h, n) => {
          if (!h || !Number.isInteger(h.index)) return;
          if (this.board[h.index] === E.EMPTY) return;
          const pt = pointForIndex(h.index, geom);
          ctx.fillStyle = this.board[h.index] === E.BLACK ? 'rgba(248,244,236,0.88)' : 'rgba(44,38,32,0.85)';
          ctx.fillText(String(n + 1), pt.x, pt.y + 0.5);
        });
      }

      // 最后一手朱砂点
      if (this.lastMove >= 0 && this.board[this.lastMove] !== E.EMPTY) {
        const pt = pointForIndex(this.lastMove, geom);
        ctx.fillStyle = '#d63b2a';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, geom.cell * 0.14, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 245, 230, 0.85)';
        ctx.lineWidth = Math.max(1, geom.cell * 0.04);
        ctx.stroke();
      }

      // 获胜连线
      const lineCells = Array.isArray(this.winLine) ? this.winLine : (this.winLine && this.winLine.line) || null;
      if (lineCells && lineCells.length >= 2) {
        const a = pointForIndex(lineCells[0], geom);
        const b = pointForIndex(lineCells[lineCells.length - 1], geom);
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(210, 55, 40, 0.24)';
        ctx.lineWidth = geom.cell * 0.36;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.strokeStyle = '#d13223';
        ctx.lineWidth = Math.max(2.5, geom.cell * 0.13);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.restore();
      }

      // 悬停预览（触屏拖动时不叠加，避免与放大镜重叠）
      if (this.interactive && this.hoverIndex >= 0 && !this.touchActive && this.board[this.hoverIndex] === E.EMPTY) {
        this._drawPreview(this.hoverIndex, 0.42);
      }
      if (this.keyboardMode && this.interactive && this.board[this.focusIndex] === E.EMPTY) {
        const pt = pointForIndex(this.focusIndex, geom);
        ctx.strokeStyle = '#c23b2b';
        ctx.lineWidth = 2;
        const r = geom.cell * 0.52;
        ctx.strokeRect(pt.x - r, pt.y - r, r * 2, r * 2);
      }

      ctx.restore();
    }

    _drawPreview(index, alpha) {
      const ctx = this.ctx;
      const pt = pointForIndex(index, this.geom);
      const r = this.geom.cell * 0.41;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = this.turn === E.BLACK ? '#1e1b18' : '#fbf8f1';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fill();
      if (this.turn === E.WHITE) {
        ctx.globalAlpha = 0.6;
        ctx.strokeStyle = '#8a7862';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.restore();
    }

    destroy() {
      this.destroyed = true;
      this.canvas.removeEventListener('pointermove', this._onPointerMove);
      this.canvas.removeEventListener('pointerdown', this._onPointerDown);
      this.canvas.removeEventListener('pointerup', this._onPointerUp);
      this.canvas.removeEventListener('pointercancel', this._onPointerCancel);
      this.canvas.removeEventListener('pointerleave', this._onPointerLeave);
      this.canvas.removeEventListener('keydown', this._onKeyDown);
      this.canvas.removeEventListener('blur', this._onBlur);
      if (this._ro) this._ro.disconnect();
      else if (this._onWinResize && typeof window !== 'undefined') window.removeEventListener('resize', this._onWinResize);
      if (this.magnifier && this.magnifier.parentNode) this.magnifier.parentNode.removeChild(this.magnifier);
    }
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  return { computeGeometry, pointForIndex, indexFromPoint, coordLabel, BoardView };
});
