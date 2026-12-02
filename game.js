(() => {
  "use strict";

  const W = 480;
  const H = 270;
  const GROUND = 229;
  const ARENA = { left: 38, right: 442 };
  const FIXED_STEP = 1 / 60;

  const ATTACKS = {
    light: {
      windup: 0.075,
      active: 0.075,
      recovery: 0.135,
      range: 40,
      damage: 7,
      guardDamage: 15,
      knockback: 105,
      hitstun: 0.28,
      energyGain: 9,
      cooldown: 0.18,
      hitstop: 0.045,
      shake: 2.4,
    },
    heavy: {
      windup: 0.23,
      active: 0.1,
      recovery: 0.27,
      range: 55,
      damage: 18,
      guardDamage: 38,
      knockback: 225,
      hitstun: 0.5,
      energyCost: 27,
      cooldown: 0.46,
      hitstop: 0.085,
      shake: 7,
    },
  };

  const PALETTES = {
    azure: {
      outline: "#041019",
      dark: "#0a2d43",
      main: "#1a87ad",
      light: "#4bc6dd",
      hot: "#d9feff",
      metal: "#7897a7",
      metalDark: "#2e4b5a",
      glow: "#6df5ff",
      glow2: "#1ec1d8",
    },
    crimson: {
      outline: "#13060d",
      dark: "#421123",
      main: "#b23451",
      light: "#e76d63",
      hot: "#ffe4d8",
      metal: "#9d8189",
      metalDark: "#51343c",
      glow: "#ff4f7b",
      glow2: "#ff8a5f",
    },
  };

  const SIGN_FONT = {
    M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
    E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
    H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    9: ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  };

  const $ = (selector) => document.querySelector(selector);
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const rand = (min, max) => min + Math.random() * (max - min);
  const lerp = (a, b, t) => a + (b - a) * t;
  const sign = (n) => (n < 0 ? -1 : 1);
  const approach = (value, target, delta) => {
    if (value < target) return Math.min(value + delta, target);
    if (value > target) return Math.max(value - delta, target);
    return target;
  };
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  const aabb = (a, b) =>
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  function seedRandom(seed) {
    return function random() {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function drawPixelText(ctx, text, x, y, scale, color) {
    ctx.fillStyle = color;
    let cursor = x;
    for (const char of text) {
      const glyph = SIGN_FONT[char];
      if (!glyph) {
        cursor += 3 * scale;
        continue;
      }
      for (let row = 0; row < glyph.length; row += 1) {
        for (let col = 0; col < glyph[row].length; col += 1) {
          if (glyph[row][col] === "1") {
            ctx.fillRect(cursor + col * scale, y + row * scale, scale, scale);
          }
        }
      }
      cursor += 6 * scale;
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Audio                                                              */
  /* ------------------------------------------------------------------ */

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.noiseBuffer = null;
      this.enabled = true;
      this.musicClock = 0;
      this.musicStep = 0;
    }

    unlock() {
      if (!this.ctx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        this.ctx = new Ctx();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.2;
        this.master.connect(this.ctx.destination);

        const length = Math.floor(this.ctx.sampleRate * 0.65);
        this.noiseBuffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
        const data = this.noiseBuffer.getChannelData(0);
        for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1;
      }
      if (this.ctx.state === "suspended") this.ctx.resume();
    }

    toggle() {
      this.enabled = !this.enabled;
      if (this.enabled) this.unlock();
      return this.enabled;
    }

    tone(freq, duration, type = "square", volume = 0.12, endFreq = null, delay = 0) {
      if (!this.ctx || !this.enabled) return;
      const now = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, freq), now);
      if (endFreq) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
      }
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(volume, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    noise(duration, volume, frequency = 1200, q = 0.6, delay = 0, type = "bandpass") {
      if (!this.ctx || !this.enabled || !this.noiseBuffer) return;
      const now = this.ctx.currentTime + delay;
      const src = this.ctx.createBufferSource();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();
      src.buffer = this.noiseBuffer;
      filter.type = type;
      filter.frequency.setValueAtTime(frequency, now);
      filter.Q.value = q;
      gain.gain.setValueAtTime(volume, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      src.start(now);
      src.stop(now + duration + 0.02);
    }

    uiStart() {
      [220, 330, 440, 660].forEach((freq, i) => {
        this.tone(freq, 0.11, "square", 0.11, null, i * 0.075);
      });
    }

    roundFight() {
      this.tone(110, 0.2, "sawtooth", 0.12, 220);
      this.tone(440, 0.16, "square", 0.07, 880, 0.07);
    }

    jump() {
      this.tone(190, 0.09, "square", 0.06, 290);
    }

    swing(heavy = false) {
      this.noise(heavy ? 0.22 : 0.12, heavy ? 0.18 : 0.11, heavy ? 620 : 1500, 0.7);
      if (heavy) this.tone(95, 0.24, "sawtooth", 0.08, 55);
    }

    hit(heavy = false) {
      this.noise(heavy ? 0.18 : 0.1, heavy ? 0.3 : 0.19, heavy ? 420 : 820, 0.5);
      this.tone(heavy ? 70 : 115, heavy ? 0.2 : 0.11, "square", heavy ? 0.18 : 0.1, 40);
    }

    block() {
      this.noise(0.08, 0.09, 2600, 2);
      this.tone(870, 0.12, "triangle", 0.1, 410);
    }

    guardBreak() {
      this.noise(0.24, 0.2, 900, 0.8);
      this.tone(180, 0.3, "sawtooth", 0.12, 60);
    }

    ko() {
      this.noise(0.5, 0.35, 300, 0.4);
      this.tone(105, 0.5, "sawtooth", 0.2, 28);
      this.tone(220, 0.32, "square", 0.08, 45, 0.05);
    }

    timeUp() {
      this.tone(330, 0.16, "square", 0.09, 220);
      this.tone(220, 0.3, "triangle", 0.08, 110, 0.17);
    }

    tickMusic(dt, active, intensity = 0) {
      if (!this.ctx || !this.enabled || !active) return;
      this.musicClock -= dt;
      if (this.musicClock > 0) return;
      const pattern = [0, 0, 7, 5, 0, 3, -2, 5];
      const note = pattern[this.musicStep % pattern.length];
      const freq = 55 * Math.pow(2, note / 12);
      this.tone(freq, 0.26, "triangle", 0.055 + intensity * 0.012);
      if (this.musicStep % 4 === 2) {
        this.tone(freq * 4, 0.09, "square", 0.018);
      }
      this.musicStep += 1;
      this.musicClock = 0.29;
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Input                                                              */
  /* ------------------------------------------------------------------ */

  class InputManager {
    constructor() {
      this.held = new Set();
      this.pressed = new Set();
      this.controlCodes = new Set([
        "KeyA", "KeyD", "KeyW", "KeyS", "KeyF", "KeyG",
        "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
        "KeyJ", "KeyK", "Space",
      ]);

      window.addEventListener("keydown", (event) => {
        if (event.code === "Space" || this.controlCodes.has(event.code)) {
          event.preventDefault();
        }
        if (!event.repeat) this.pressed.add(event.code);
        this.held.add(event.code);
      });

      window.addEventListener("keyup", (event) => {
        this.held.delete(event.code);
      });

      window.addEventListener("blur", () => this.clear());
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) this.clear();
      });

      document.querySelectorAll("[data-key]").forEach((button) => {
        const code = button.dataset.key;
        const down = (event) => {
          event.preventDefault();
          this.held.add(code);
          this.pressed.add(code);
          button.classList.add("is-held");
          if (button.setPointerCapture && event.pointerId != null) {
            try { button.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
          }
        };
        const up = (event) => {
          event.preventDefault();
          this.held.delete(code);
          button.classList.remove("is-held");
        };
        button.addEventListener("pointerdown", down);
        button.addEventListener("pointerup", up);
        button.addEventListener("pointercancel", up);
        button.addEventListener("lostpointercapture", up);
        button.addEventListener("contextmenu", (event) => event.preventDefault());
      });
    }

    isDown(code) {
      return this.held.has(code);
    }

    consume(code) {
      if (!this.pressed.has(code)) return false;
      this.pressed.delete(code);
      return true;
    }

    clear() {
      this.held.clear();
      this.pressed.clear();
    }

    endFrame() {
      this.pressed.clear();
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Stage background                                                  */
  /* ------------------------------------------------------------------ */

  function drawSkyline(ctx, rng, baseY, minHeight, maxHeight, fill, windowColor, density) {
    let x = -12;
    while (x < W + 12) {
      const width = 10 + Math.floor(rng() * 28);
      const height = minHeight + Math.floor(rng() * (maxHeight - minHeight));
      const top = baseY - height;
      ctx.fillStyle = fill;
      ctx.fillRect(x, top, width, height);

      if (rng() < 0.35) {
        const antennaH = 4 + Math.floor(rng() * 12);
        ctx.fillRect(x + Math.floor(width / 2), top - antennaH, 1, antennaH);
        if (rng() < 0.5) {
          ctx.fillStyle = rng() < 0.5 ? "rgba(109,245,255,.5)" : "rgba(255,79,123,.48)";
          ctx.fillRect(x + Math.floor(width / 2), top - antennaH, 1, 1);
        }
      }

      ctx.fillStyle = windowColor;
      for (let wy = top + 4; wy < baseY - 4; wy += 5) {
        for (let wx = x + 3; wx < x + width - 2; wx += 4) {
          if (rng() < density) {
            ctx.fillRect(wx, wy, rng() < 0.18 ? 2 : 1, 1);
          }
        }
      }

      x += width + (rng() < 0.18 ? 4 : 1);
    }
  }

  function buildStage() {
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    const rng = seedRandom(8991);

    const sky = ctx.createLinearGradient(0, 0, 0, GROUND);
    sky.addColorStop(0, "#03070e");
    sky.addColorStop(0.48, "#07111c");
    sky.addColorStop(0.76, "#151326");
    sky.addColorStop(1, "#2a172b");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, GROUND);

    const horizon = ctx.createRadialGradient(342, 154, 4, 342, 154, 150);
    horizon.addColorStop(0, "rgba(255,79,123,.16)");
    horizon.addColorStop(0.45, "rgba(90,38,100,.08)");
    horizon.addColorStop(1, "rgba(4,8,14,0)");
    ctx.fillStyle = horizon;
    ctx.fillRect(0, 30, W, 200);

    for (let i = 0; i < 88; i += 1) {
      const x = Math.floor(rng() * W);
      const y = Math.floor(rng() * 155);
      const bright = rng();
      ctx.fillStyle =
        bright > 0.92
          ? "rgba(255,79,123,.7)"
          : bright > 0.8
            ? "rgba(109,245,255,.65)"
            : `rgba(194,225,232,${0.12 + rng() * 0.3})`;
      ctx.fillRect(x, y, 1, 1);
    }

    // Retro orbital ring
    ctx.save();
    ctx.globalAlpha = 0.68;
    const ringGlow = ctx.createRadialGradient(348, 101, 20, 348, 101, 78);
    ringGlow.addColorStop(0, "rgba(15,45,58,.7)");
    ringGlow.addColorStop(0.72, "rgba(17,73,86,.2)");
    ringGlow.addColorStop(1, "rgba(8,18,26,0)");
    ctx.fillStyle = ringGlow;
    ctx.beginPath();
    ctx.arc(348, 101, 78, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(109,245,255,.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(348, 101, 56, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,79,123,.18)";
    ctx.beginPath();
    ctx.arc(348, 101, 64, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(109,245,255,.08)";
    ctx.beginPath();
    ctx.arc(348, 101, 47, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "rgba(5,10,17,.36)";
    for (let y = 48; y < 150; y += 6) {
      ctx.fillRect(292, y, 112, 1);
    }
    ctx.restore();

    drawSkyline(ctx, rng, 206, 34, 100, "#07101a", "rgba(102,191,204,.22)", 0.24);
    drawSkyline(ctx, rng, 221, 17, 72, "#050b13", "rgba(255,187,112,.16)", 0.19);

    // Distant industrial lamps
    for (let i = 0; i < 10; i += 1) {
      const x = 12 + i * 47 + Math.floor(rng() * 13);
      const y = 190 + Math.floor(rng() * 24);
      ctx.fillStyle = "rgba(255,200,87,.38)";
      ctx.fillRect(x, y, 1, 1);
    }

    // Billboards
    ctx.fillStyle = "rgba(2,6,11,.92)";
    ctx.fillRect(362, 63, 74, 24);
    ctx.strokeStyle = "rgba(109,245,255,.22)";
    ctx.strokeRect(362.5, 63.5, 73, 23);
    drawPixelText(ctx, "MECH", 371, 72, 2, "rgba(109,245,255,.72)");
    ctx.fillStyle = "rgba(255,79,123,.8)";
    ctx.fillRect(362, 63, 3, 24);
    ctx.fillStyle = "rgba(255,79,123,.18)";
    ctx.fillRect(365, 63, 71, 1);

    ctx.fillStyle = "rgba(4,8,14,.92)";
    ctx.fillRect(28, 113, 41, 31);
    ctx.strokeStyle = "rgba(255,79,123,.26)";
    ctx.strokeRect(28.5, 113.5, 40, 30);
    drawPixelText(ctx, "89", 40, 122, 3, "rgba(255,121,147,.66)");
    ctx.fillStyle = "rgba(109,245,255,.12)";
    ctx.fillRect(30, 137, 37, 1);

    // Rooftop structures
    ctx.fillStyle = "#050b12";
    ctx.fillRect(0, 213, W, 17);
    for (let x = 0; x < W; x += 24) {
      ctx.fillRect(x, 207 + (x % 3) * 2, 14, 13);
      ctx.fillStyle = "rgba(55,92,105,.2)";
      ctx.fillRect(x + 2, 210, 8, 1);
      ctx.fillStyle = "#050b12";
    }

    // Cables
    ctx.strokeStyle = "rgba(2,7,12,.94)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 23);
    ctx.bezierCurveTo(90, 53, 156, 22, 226, 37);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(241, 26);
    ctx.bezierCurveTo(316, 57, 383, 23, 480, 44);
    ctx.stroke();
    for (let i = 0; i < 7; i += 1) {
      const x = 42 + i * 62;
      const y = 31 + Math.abs(Math.sin(i * 1.7)) * 11;
      ctx.fillStyle = i % 2 ? "rgba(255,200,87,.54)" : "rgba(109,245,255,.4)";
      ctx.fillRect(Math.floor(x), Math.floor(y), 1, 1);
    }

    // Left vent + right barrel silhouettes
    ctx.fillStyle = "#07111a";
    ctx.fillRect(5, 197, 31, 23);
    ctx.strokeStyle = "rgba(91,137,148,.22)";
    ctx.strokeRect(5.5, 197.5, 30, 22);
    ctx.fillStyle = "rgba(109,245,255,.12)";
    for (let i = 0; i < 4; i += 1) ctx.fillRect(9, 201 + i * 4, 21, 1);
    ctx.fillStyle = "#080f17";
    ctx.fillRect(445, 208, 18, 12);
    ctx.fillStyle = "rgba(255,200,87,.24)";
    ctx.fillRect(448, 212, 12, 1);
    ctx.fillRect(448, 215, 8, 1);

    // Rooftop lip
    ctx.fillStyle = "#0b151e";
    ctx.fillRect(0, GROUND - 7, W, 7);
    ctx.fillStyle = "rgba(138,189,199,.5)";
    ctx.fillRect(0, GROUND - 7, W, 1);
    ctx.fillStyle = "rgba(4,8,12,.9)";
    ctx.fillRect(0, GROUND - 1, W, 1);

    // Ground
    const floor = ctx.createLinearGradient(0, GROUND, 0, H);
    floor.addColorStop(0, "#0d1b24");
    floor.addColorStop(0.42, "#080f16");
    floor.addColorStop(1, "#03060a");
    ctx.fillStyle = floor;
    ctx.fillRect(0, GROUND, W, H - GROUND);
    ctx.fillStyle = "rgba(86,136,148,.22)";
    ctx.fillRect(0, GROUND, W, 1);
    ctx.fillStyle = "rgba(0,0,0,.34)";
    for (let x = 0; x <= W; x += 40) {
      ctx.fillRect(x, GROUND + 4, 1, H - GROUND - 4);
    }
    ctx.fillStyle = "rgba(109,245,255,.045)";
    for (let x = 16; x < W; x += 40) {
      ctx.fillRect(x, GROUND + 10, 22, 1);
    }
    ctx.fillStyle = "rgba(255,200,87,.1)";
    for (let x = 0; x < W; x += 14) {
      ctx.fillRect(x, 259, 6, 1);
    }
    ctx.fillStyle = "rgba(3,7,11,.9)";
    ctx.fillRect(0, 253, W, 5);

    // Wet neon reflections
    const wetCyan = ctx.createLinearGradient(0, GROUND, 0, 270);
    wetCyan.addColorStop(0, "rgba(109,245,255,.16)");
    wetCyan.addColorStop(1, "rgba(109,245,255,0)");
    ctx.fillStyle = wetCyan;
    ctx.fillRect(48, GROUND, 34, 31);
    const wetMagenta = ctx.createLinearGradient(0, GROUND, 0, 270);
    wetMagenta.addColorStop(0, "rgba(255,79,123,.13)");
    wetMagenta.addColorStop(1, "rgba(255,79,123,0)");
    ctx.fillStyle = wetMagenta;
    ctx.fillRect(376, GROUND, 42, 33);

    // Railing accents at the arena edges
    ctx.fillStyle = "#071019";
    [7, 29, 451, 473].forEach((x) => ctx.fillRect(x, 209, 2, 20));
    ctx.fillStyle = "rgba(109,245,255,.22)";
    ctx.fillRect(0, 210, 36, 1);
    ctx.fillRect(444, 210, 36, 1);

    return {
      canvas,
      meta: {
        mechSign: { x: 362, y: 63, w: 74, h: 24 },
        sectorSign: { x: 28, y: 113, w: 41, h: 31 },
      },
    };
  }

  /* ------------------------------------------------------------------ */
  /*  Mech rendering                                                    */
  /* ------------------------------------------------------------------ */

  function armor(ctx, x, y, w, h, pal, color = pal.main) {
    ctx.fillStyle = pal.outline;
    ctx.fillRect(Math.round(x - 1), Math.round(y - 1), w + 2, h + 2);
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), w, h);
  }

  function detail(ctx, x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), w, h);
  }

  function drawLeg(ctx, x, y, pal, options) {
    const { swing = 0, lift = 0, back = false, guard = false } = options;
    const thighColor = back ? pal.dark : pal.metalDark;
    const shinColor = back ? pal.metalDark : pal.metal;
    armor(ctx, x + swing, y - lift, 5, 6, pal, thighColor);
    armor(ctx, x + swing + (guard ? 1 : 0), y + 5 - lift, 4, 7 - (guard ? 1 : 0), pal, shinColor);
    detail(ctx, x + swing - 1, y + 11 - lift, 7, 2, pal.outline);
    detail(ctx, x + swing - 1, y + 11 - lift, 6, 1, back ? pal.metalDark : pal.metal);
    detail(ctx, x + swing, y - lift + 1, 2, 2, back ? pal.dark : pal.main);
    detail(ctx, x + swing + 2, y + 6 - lift, 3, 1, pal.outline);
  }

  function drawArm(ctx, x, y, pal, options = {}) {
    const { back = false, horizontal = false, handX = null, handY = null } = options;
    const mainColor = back ? pal.dark : pal.main;
    const foreColor = back ? pal.metalDark : pal.metal;
    if (handX != null && handY != null) {
      armor(ctx, x, y, 4, 5, pal, mainColor);
      armor(ctx, x + Math.round((handX - x) / 2), y + Math.round((handY - y) / 2), 4, 4, pal, foreColor);
      armor(ctx, handX - 1, handY - 1, 3, 3, pal, pal.metal);
      return;
    }
    if (horizontal) {
      armor(ctx, x, y, 8, 4, pal, mainColor);
      armor(ctx, x + 7, y + 1, 4, 4, pal, foreColor);
      detail(ctx, x + 10, y + 2, 2, 2, pal.metal);
      return;
    }
    armor(ctx, x, y, 4, 5, pal, mainColor);
    armor(ctx, x + 1, y + 4, 4, 6, pal, foreColor);
    detail(ctx, x + 1, y + 4, 1, 5, pal.outline);
    detail(ctx, x + 2, y + 9, 3, 2, pal.metal);
    detail(ctx, x + 1, y + 1, 2, 2, pal.light);
  }

  function drawBlade(ctx, pal, f, handX, handY, tipX, tipY, intensity = 1) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = pal.glow;
    ctx.globalAlpha = 0.36 * intensity;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(handX, handY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    ctx.globalAlpha = 0.95;
    ctx.strokeStyle = pal.glow;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.strokeStyle = pal.hot;
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.restore();

    armor(ctx, Math.round(handX) - 1, Math.round(handY) - 1, 3, 3, pal, pal.metalDark);

    if (f.id === 2) {
      // Crimson carries a broader energy axe.
      const ax = Math.round(tipX);
      const ay = Math.round(tipY);
      const sx = sign(tipX - handX) || 1;
      const sy = sign(tipY - handY) || 1;
      armor(ctx, ax - 2, ay - 4, 5, 7, pal, pal.main);
      detail(ctx, ax - 1, ay - 3, 2, 5, pal.glow);
      detail(ctx, ax + sx * 2, ay - 3, 2, 1, pal.hot);
      detail(ctx, ax + sx * 2, ay + 2, 2, 1, pal.hot);
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = pal.glow;
      ctx.globalAlpha = 0.18;
      ctx.fillRect(ax - 5, ay - 7, 10, 13);
      ctx.restore();
    }
  }

  function drawShield(ctx, pal, alpha) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.14 * alpha;
    ctx.fillStyle = pal.glow;
    ctx.fillRect(22, 8, 5, 20);
    ctx.globalAlpha = 0.78 * alpha;
    ctx.strokeStyle = pal.glow;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(22, 9);
    ctx.lineTo(26, 12);
    ctx.lineTo(26, 24);
    ctx.lineTo(22, 27);
    ctx.stroke();
    ctx.globalAlpha = 0.95 * alpha;
    ctx.fillStyle = pal.hot;
    ctx.fillRect(23, 15, 1, 7);
    ctx.fillRect(24, 12, 1, 2);
    ctx.fillRect(24, 23, 1, 2);
    ctx.restore();
  }

  function drawMech(ctx, f, now) {
    const pal = PALETTES[f.palette];
    const x = Math.round(f.x);
    const y = Math.round(f.y);
    const air = clamp((GROUND - f.y) / 75, 0, 1);
    const shadowW = Math.round(15 + (1 - air) * 7);

    ctx.fillStyle = "rgba(0,0,0,.22)";
    ctx.fillRect(x - shadowW, GROUND - 3, shadowW * 2, 1);
    ctx.fillStyle = "rgba(0,0,0,.48)";
    ctx.fillRect(x - shadowW + 4, GROUND - 2, shadowW * 2 - 8, 2);
    ctx.fillStyle = "rgba(0,0,0,.26)";
    ctx.fillRect(x - shadowW + 9, GROUND, shadowW * 2 - 18, 1);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const floorGlow = ctx.createRadialGradient(x, GROUND, 1, x, GROUND, 36);
    floorGlow.addColorStop(0, f.id === 1 ? "rgba(109,245,255,.1)" : "rgba(255,79,123,.09)");
    floorGlow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = floorGlow;
    ctx.fillRect(x - 46, GROUND - 10, 92, 18);
    ctx.restore();

    const t = now * 0.001;
    const idleBob = Math.round(Math.sin(t * 3.2 + f.id * 1.8) * 0.7);
    const moving = Math.abs(f.vx) > 12 && f.grounded && !["attack", "hit", "guardbreak", "ko"].includes(f.state);
    const walk = moving ? Math.sin(f.walkPhase) : 0;
    const legSwing = Math.round(walk * 2);
    const guard = f.state === "guard";
    const bodyY = guard ? 2 : idleBob;
    const attack = f.state === "attack" ? ATTACKS[f.attackType] : null;
    let attackPhase = "";
    let attackProgress = 0;
    if (attack) {
      const total = attack.windup + attack.active + attack.recovery;
      attackProgress = clamp(f.attackTime / total, 0, 1);
      if (f.attackTime < attack.windup) attackPhase = "windup";
      else if (f.attackTime < attack.windup + attack.active) attackPhase = "active";
      else attackPhase = "recovery";
    }

    let rotation = 0;
    if (f.state === "ko") {
      const fall = clamp((now - f.koAt) / 420, 0, 1);
      rotation = -f.facing * Math.PI * 0.48 * easeOutCubic(fall);
    }

    ctx.save();
    ctx.translate(x, y);
    if (rotation) ctx.rotate(rotation);
    ctx.scale(2 * f.facing, 2);
    ctx.translate(-13, -36);

    // Back layer
    armor(ctx, 2, 12 + bodyY, 6, 9, pal, pal.dark);
    detail(ctx, 4, 14 + bodyY, 2, 5, pal.glow2);
    drawArm(ctx, 1 + Math.round(legSwing * 0.5), 14 + bodyY, pal, { back: true });
    drawLeg(ctx, 7 - legSwing, 25, pal, {
      swing: 0,
      lift: f.grounded ? 0 : 2,
      back: true,
      guard,
    });

    // Hips and torso
    armor(ctx, 7, 21 + bodyY, 12, 6, pal, pal.metalDark);
    detail(ctx, 9, 22 + bodyY, 8, 1, pal.outline);
    armor(ctx, 8, 11 + bodyY, 10, 11, pal, pal.main);
    armor(ctx, 2, 10 + bodyY, 6, 7, pal, pal.metalDark);
    armor(ctx, 18, 10 + bodyY, 6, 7, pal, pal.metalDark);
    detail(ctx, 3, 11 + bodyY, 4, 1, pal.metal);
    detail(ctx, 19, 11 + bodyY, 4, 1, pal.metal);
    detail(ctx, 9, 12 + bodyY, 2, 6, pal.dark);
    detail(ctx, 17, 12 + bodyY, 1, 6, pal.dark);
    detail(ctx, 12, 14 + bodyY, 4, 3, pal.dark);
    detail(ctx, 13, 15 + bodyY, 2, 1, pal.hot);
    detail(ctx, 9, 19 + bodyY, 10, 1, pal.outline);

    if (f.id === 2) {
      detail(ctx, 23, 8 + bodyY, 2, 3, pal.light);
      detail(ctx, 2, 9 + bodyY, 1, 4, pal.light);
    } else {
      detail(ctx, 6, 9 + bodyY, 2, 1, pal.glow);
    }

    // Head and visor
    armor(ctx, 9, 2 + bodyY, 8, 8, pal, pal.main);
    detail(ctx, 9, 2 + bodyY, 8, 1, pal.light);
    detail(ctx, 10, 5 + bodyY, 6, 2, pal.outline);
    const visorPulse = 0.76 + Math.sin(t * 6 + f.id) * 0.14;
    detail(ctx, 10, 5 + bodyY, 5, 1, pal.hot);
    ctx.save();
    ctx.globalAlpha = visorPulse;
    ctx.fillStyle = pal.glow;
    ctx.fillRect(15, 5 + bodyY, 1, 1);
    ctx.restore();
    detail(ctx, 11, 8 + bodyY, 4, 1, pal.metal);
    detail(ctx, 8, 4 + bodyY, 1, 3, pal.metal);
    if (f.id === 1) {
      detail(ctx, 16, 2 + bodyY, 4, 1, pal.light);
      detail(ctx, 15, 3 + bodyY, 1, 2, pal.light);
    } else {
      detail(ctx, 11, 0 + bodyY, 1, 2, pal.light);
      detail(ctx, 13, 1 + bodyY, 1, 1, pal.light);
      detail(ctx, 16, 3 + bodyY, 3, 1, pal.light);
    }

    // Front leg
    drawLeg(ctx, 15 + legSwing, 25, pal, {
      swing: 0,
      lift: f.grounded ? 0 : 1,
      guard,
    });

    // Front arm and weapon
    let handX = 21;
    let handY = 23 + bodyY;
    let tipX = 27;
    let tipY = 31;
    let bladeIntensity = 0.62 + Math.sin(t * 4) * 0.08;
    let armHorizontal = false;

    if (guard) {
      armor(ctx, 14, 15 + bodyY, 7, 4, pal, pal.main);
      armor(ctx, 19, 16 + bodyY, 4, 5, pal, pal.metalDark);
      detail(ctx, 21, 18 + bodyY, 1, 2, pal.metal);
      handX = 23;
      handY = 19 + bodyY;
      tipX = 21;
      tipY = 28;
    } else if (f.state === "attack" && attack) {
      if (f.attackType === "light") {
        if (attackPhase === "windup") {
          const p = f.attackTime / attack.windup;
          handX = 18 - Math.round(p * 3);
          handY = 15;
          tipX = 13;
          tipY = 8;
          bladeIntensity = 1.2;
        } else if (attackPhase === "active") {
          handX = 27;
          handY = 15;
          tipX = 41;
          tipY = 8;
          bladeIntensity = 1.8;
        } else {
          const p = clamp((f.attackTime - attack.windup - attack.active) / attack.recovery, 0, 1);
          handX = Math.round(lerp(27, 22, p));
          handY = Math.round(lerp(15, 21, p));
          tipX = Math.round(lerp(41, 28, p));
          tipY = Math.round(lerp(8, 28, p));
          bladeIntensity = 1.1;
        }
        armor(ctx, 19, 13, 4, 5, pal, pal.main);
        armor(ctx, 22, 14, 4, 4, pal, pal.metal);
      } else {
        if (attackPhase === "windup") {
          const p = f.attackTime / attack.windup;
          handX = 21 + Math.round(p * 2);
          handY = Math.round(lerp(20, 5, p));
          tipX = 27;
          tipY = -2;
          bladeIntensity = 1.45;
        } else if (attackPhase === "active") {
          handX = 27;
          handY = 21;
          tipX = 38;
          tipY = 32;
          bladeIntensity = 2;
        } else {
          const p = clamp((f.attackTime - attack.windup - attack.active) / attack.recovery, 0, 1);
          handX = Math.round(lerp(27, 23, p));
          handY = Math.round(lerp(21, 23, p));
          tipX = Math.round(lerp(38, 28, p));
          tipY = Math.round(lerp(32, 30, p));
          bladeIntensity = 1.15;
        }
        armor(ctx, 19, 14, 5, 5, pal, pal.main);
        armor(ctx, 22, 15, 5, 6, pal, pal.metalDark);
      }
    } else if (f.state === "victory") {
      const raise = 1 + Math.round(Math.sin(t * 4) * 1);
      armor(ctx, 19, 10 + bodyY - raise, 4, 5, pal, pal.main);
      armor(ctx, 19, 4 + bodyY - raise, 3, 6, pal, pal.metal);
      handX = 21;
      handY = 3 + bodyY - raise;
      tipX = 26;
      tipY = -5 + bodyY - raise;
      bladeIntensity = 1.5;
    } else if (f.state === "hit") {
      armor(ctx, 17, 13, 4, 5, pal, pal.main);
      armor(ctx, 15, 10, 4, 5, pal, pal.metalDark);
      handX = 17;
      handY = 11;
      tipX = 12;
      tipY = 4;
      bladeIntensity = 0.9;
    } else {
      if (f.grounded) {
        armor(ctx, 19, 14 + bodyY, 4, 5, pal, pal.main);
        armor(ctx, 20 + Math.round(legSwing * 0.7), 18 + bodyY, 4, 6, pal, pal.metal);
        detail(ctx, 20, 17 + bodyY, 1, 1, pal.outline);
      } else {
        armor(ctx, 19, 13 + bodyY, 4, 5, pal, pal.main);
        armor(ctx, 20, 17 + bodyY, 4, 5, pal, pal.metal);
      }
    }

    drawBlade(ctx, pal, f, handX, handY, tipX, tipY, bladeIntensity);

    if (guard) {
      drawShield(ctx, pal, 0.75 + Math.sin(t * 7) * 0.12);
    }

    // Shoulder and chest glints
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.22 + Math.sin(t * 4 + f.id) * 0.08;
    ctx.fillStyle = pal.glow;
    ctx.fillRect(13, 15 + bodyY, 2, 1);
    ctx.fillRect(19, 6 + bodyY, 1, 2);
    ctx.restore();

    ctx.restore();
  }

  /* ------------------------------------------------------------------ */
  /*  Fighter                                                           */
  /* ------------------------------------------------------------------ */

  class Fighter {
    constructor(game, id, name, palette, weapon) {
      this.game = game;
      this.id = id;
      this.name = name;
      this.palette = palette;
      this.weapon = weapon;
      this.spawnX = id === 1 ? 118 : 362;
      this.reset();
    }

    reset(x = this.spawnX) {
      this.x = x;
      this.y = GROUND;
      this.vx = 0;
      this.vy = 0;
      this.facing = this.id === 1 ? 1 : -1;
      this.hp = 100;
      this.energy = 100;
      this.guard = 100;
      this.state = "idle";
      this.stateTimer = 0;
      this.attackType = null;
      this.attackTime = 0;
      this.hasHit = false;
      this.attackSwingPlayed = false;
      this.cooldowns = { light: 0, heavy: 0 };
      this.guardRegenDelay = 0;
      this.walkPhase = 0;
      this.grounded = true;
      this.hitFlash = 0;
      this.koAt = 0;
      this.invulnerable = 0;
      this.stats = this.stats || { hits: 0, blocks: 0 };
    }

    get canAct() {
      return !["attack", "hit", "guardbreak", "ko", "victory"].includes(this.state);
    }

    get bodyBox() {
      return { x: this.x - 12, y: this.y - 66, w: 24, h: 66 };
    }

    get isLocked() {
      return ["attack", "hit", "guardbreak", "ko", "victory"].includes(this.state);
    }

    startAttack(type, opponent) {
      const data = ATTACKS[type];
      if (type === "heavy" && this.energy < data.energyCost) return false;
      this.state = "attack";
      this.attackType = type;
      this.attackTime = 0;
      this.hasHit = false;
      this.attackSwingPlayed = false;
      this.cooldowns[type] = data.cooldown;
      if (data.energyCost) this.energy = Math.max(0, this.energy - data.energyCost);
      this.vx = this.facing * (type === "heavy" ? 34 : 58);
      this.grounded = this.y >= GROUND - 0.1;
      if (opponent) this.facing = sign(opponent.x - this.x);
      return true;
    }

    receiveHit(attacker, data, type) {
      if (this.state === "ko" || this.invulnerable > 0) return;
      const dir = sign(this.x - attacker.x) || attacker.facing;
      const facingAttacker = this.facing === sign(attacker.x - this.x);
      const blocked = this.state === "guard" && this.grounded && facingAttacker;

      if (blocked) {
        const chip = Math.max(1, Math.round(data.damage * 0.12));
        this.hp = Math.max(0, this.hp - chip);
        this.guard = Math.max(0, this.guard - data.guardDamage);
        this.vx = dir * (type === "heavy" ? 92 : 42);
        this.guardRegenDelay = 0.65;
        this.game.spawnBlockSpark(this.x + this.facing * -5, this.y - 38, this.palette.glow, type === "heavy");
        this.game.audio.block();
        this.game.shake = Math.max(this.game.shake, type === "heavy" ? 3 : 1.5);
        this.game.hitStop = Math.max(this.game.hitStop, 0.035);
        this.stats.blocks += 1;

        if (this.guard <= 0) {
          this.guard = 0;
          this.state = "guardbreak";
          this.stateTimer = 0.95;
          this.guardRegenDelay = 1.2;
          this.vx = dir * 150;
          this.game.spawnPopup(this.x, this.y - 80, "GUARD BREAK", this.palette.hot);
          this.game.audio.guardBreak();
          this.game.shake = Math.max(this.game.shake, 7);
        }
        if (this.hp <= 0) this.knockOut();
        return;
      }

      this.hp = Math.max(0, this.hp - data.damage);
      this.state = "hit";
      this.stateTimer = data.hitstun;
      this.vx = dir * data.knockback;
      if (type === "heavy" && this.grounded) {
        this.vy = -85;
        this.grounded = false;
      }
      this.hitFlash = 0.16;
      this.guardRegenDelay = 0.8;
      this.stats.hitsTaken = (this.stats.hitsTaken || 0) + 1;
      this.game.spawnHitSpark(
        this.x - dir * 8,
        this.y - 38,
        this.palette.glow,
        type === "heavy"
      );
      this.game.audio.hit(type === "heavy");
      this.game.shake = Math.max(this.game.shake, data.shake);
      this.game.hitStop = Math.max(this.game.hitStop, data.hitstop);
      this.game.flash = Math.max(this.game.flash, type === "heavy" ? 0.12 : 0.04);
      if (attacker) {
        attacker.stats.hits = (attacker.stats.hits || 0) + 1;
        if (type === "light") attacker.energy = Math.min(100, attacker.energy + data.energyGain);
      }
      if (this.hp <= 0) this.knockOut();
    }

    knockOut() {
      if (this.state === "ko") return;
      this.state = "ko";
      this.koAt = performance.now();
      this.vx *= 0.35;
      this.vy = Math.min(this.vy, -30);
      this.grounded = false;
    }

    update(dt, opponent, intent, enabled) {
      this.stateTimer = Math.max(0, this.stateTimer - dt);
      this.hitFlash = Math.max(0, this.hitFlash - dt);
      this.invulnerable = Math.max(0, this.invulnerable - dt);
      this.cooldowns.light = Math.max(0, this.cooldowns.light - dt);
      this.cooldowns.heavy = Math.max(0, this.cooldowns.heavy - dt);
      this.guardRegenDelay = Math.max(0, this.guardRegenDelay - dt);

      if (this.state === "ko") {
        this.stepPhysics(dt);
        return;
      }

      if (this.state === "victory") {
        this.vx = approach(this.vx, 0, 700 * dt);
        this.stepPhysics(dt);
        return;
      }

      if (this.state === "hit" || this.state === "guardbreak") {
        this.vx = approach(this.vx, 0, 500 * dt);
        if (this.stateTimer <= 0) this.state = this.grounded ? "idle" : "fall";
        this.stepPhysics(dt);
        return;
      }

      if (this.state === "attack") {
        this.updateAttack(dt, opponent);
        this.stepPhysics(dt);
        return;
      }

      if (!enabled) {
        this.vx = approach(this.vx, 0, 800 * dt);
        this.updateNeutralAnimation();
        this.stepPhysics(dt);
        return;
      }

      if (opponent && Math.abs(opponent.x - this.x) > 3) {
        this.facing = sign(opponent.x - this.x);
      }

      const wantGuard = Boolean(intent.guard) && this.grounded;
      if (wantGuard) {
        this.state = "guard";
        this.vx = approach(this.vx, 0, 1050 * dt);
        this.guard = Math.max(0, this.guard - 24 * dt);
        this.guardRegenDelay = 0.35;
        if (this.guard <= 0) {
          this.state = "guardbreak";
          this.stateTimer = 0.95;
          this.guard = 0;
          this.guardRegenDelay = 1.2;
          this.vx = -this.facing * 120;
          this.game.spawnPopup(this.x, this.y - 80, "GUARD BREAK", this.palette.hot);
          this.game.audio.guardBreak();
        }
      } else {
        if (this.state === "guard") this.state = "idle";

        const move = (intent.right ? 1 : 0) - (intent.left ? 1 : 0);
        const targetSpeed = move * 108;
        const accel = this.grounded ? 880 : 310;
        this.vx = approach(this.vx, targetSpeed, accel * dt);
        if (this.grounded && Math.abs(this.vx) < 2) this.vx = 0;

        if (intent.jump && this.grounded) {
          this.vy = -362;
          this.grounded = false;
          this.state = "jump";
          this.game.spawnDust(this.x, GROUND - 2, 5, this.palette);
          this.game.audio.jump();
        }

        if (intent.heavy && this.canAct && this.grounded && this.cooldowns.heavy <= 0) {
          this.startAttack("heavy", opponent);
        } else if (intent.light && this.canAct && this.grounded && this.cooldowns.light <= 0) {
          this.startAttack("light", opponent);
        }

        if (this.state !== "attack") {
          if (!this.grounded) this.state = this.vy < 0 ? "jump" : "fall";
          else if (Math.abs(this.vx) > 16) this.state = "walk";
          else this.state = "idle";
        }
      }

      if (!wantGuard) {
        if (this.guardRegenDelay <= 0) this.guard = Math.min(100, this.guard + 14 * dt);
      } else {
        this.guardRegenDelay = Math.max(this.guardRegenDelay, 0.25);
      }

      this.energy = Math.min(100, this.energy + (this.state === "attack" ? 4 : 7.5) * dt);

      if (this.grounded && Math.abs(this.vx) > 12) {
        this.walkPhase += dt * (6.8 + Math.abs(this.vx) * 0.055);
      }

      this.stepPhysics(dt);
    }

    updateNeutralAnimation() {
      if (this.grounded) {
        if (Math.abs(this.vx) > 10) this.state = "walk";
        else this.state = "idle";
      } else {
        this.state = this.vy < 0 ? "jump" : "fall";
      }
    }

    updateAttack(dt, opponent) {
      const data = ATTACKS[this.attackType];
      this.attackTime += dt;
      const total = data.windup + data.active + data.recovery;
      const inActive =
        this.attackTime >= data.windup && this.attackTime < data.windup + data.active;

      if (inActive && !this.attackSwingPlayed) {
        this.attackSwingPlayed = true;
        this.game.audio.swing(this.attackType === "heavy");
        this.game.spawnSlash(this, this.attackType);
      }

      if (inActive && !this.hasHit && opponent) {
        const startX = this.facing > 0 ? this.x + 10 : this.x - 10 - data.range;
        const attackBox = {
          x: startX,
          y: this.y - (this.attackType === "heavy" ? 61 : 52),
          w: data.range,
          h: this.attackType === "heavy" ? 53 : 38,
        };
        if (aabb(attackBox, opponent.bodyBox)) {
          this.hasHit = true;
          this.game.queueHit(this, opponent, data, this.attackType);
        }
      }

      this.vx = approach(this.vx, 0, 420 * dt);
      if (this.attackTime >= total) {
        this.state = this.grounded ? "idle" : "fall";
        this.attackType = null;
        this.attackTime = 0;
      }
    }

    stepPhysics(dt) {
      this.vy += 1250 * dt;
      this.vy = Math.min(this.vy, 680);
      this.x += this.vx * dt;
      this.y += this.vy * dt;

      if (this.y >= GROUND) {
        if (!this.grounded && this.vy > 170) {
          this.game.spawnDust(this.x, GROUND - 2, 4, this.palette);
          this.game.shake = Math.max(this.game.shake, 1.5);
        }
        this.y = GROUND;
        this.vy = 0;
        this.grounded = true;
        if (this.state === "jump" || this.state === "fall") this.state = "idle";
      } else {
        this.grounded = false;
      }

      if (this.x < ARENA.left) {
        this.x = ARENA.left;
        this.vx = Math.max(0, this.vx);
      } else if (this.x > ARENA.right) {
        this.x = ARENA.right;
        this.vx = Math.min(0, this.vx);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /*  AI                                                                */
  /* ------------------------------------------------------------------ */

  class AIController {
    constructor(fighter) {
      this.fighter = fighter;
      this.reset();
    }

    reset() {
      this.thinkTimer = 0;
      this.guardTimer = 0;
      this.guardCooldown = 0;
      this.attackPause = 0;
      this.plan = { move: 0, light: false, heavy: false, jump: false };
      this.wobble = rand(0, 10);
    }

    update(dt, opponent) {
      const intent = { left: false, right: false, jump: false, guard: false, light: false, heavy: false };
      const f = this.fighter;
      this.guardCooldown = Math.max(0, this.guardCooldown - dt);
      this.attackPause = Math.max(0, this.attackPause - dt);
      this.thinkTimer -= dt;
      this.wobble += dt;

      if (!opponent || f.state === "ko" || f.state === "hit" || f.state === "guardbreak") {
        return intent;
      }

      const dist = Math.abs(opponent.x - f.x);
      const opponentAttacking =
        opponent.state === "attack" &&
        opponent.attackType &&
        opponent.facing === sign(f.x - opponent.x) &&
        dist < 78;

      if (this.guardTimer > 0) {
        this.guardTimer -= dt;
        intent.guard = true;
        return intent;
      }

      if (opponentAttacking && this.guardCooldown <= 0 && Math.random() < 0.56) {
        this.guardTimer = rand(0.24, 0.4);
        this.guardCooldown = rand(1.05, 1.5);
        intent.guard = true;
        this.plan.light = false;
        this.plan.heavy = false;
        return intent;
      }

      if (f.state === "attack") return intent;

      if (this.thinkTimer <= 0) {
        this.thinkTimer = rand(0.18, 0.32);
        const toward = sign(opponent.x - f.x);
        this.plan = { move: 0, light: false, heavy: false, jump: false };

        if (dist > 58) {
          this.plan.move = toward;
          if (Math.random() < 0.05) this.plan.jump = true;
        } else if (dist < 25) {
          this.plan.move = -toward;
        } else if (this.attackPause <= 0) {
          if (Math.random() < 0.26) this.plan.move = -toward;
          if (Math.random() < 0.62) this.plan.light = true;
          if (f.energy >= ATTACKS.heavy.energyCost && Math.random() < 0.28) {
            this.plan.heavy = true;
            this.plan.light = false;
          }
        }

        if (dist > 70 && Math.random() < 0.08) this.plan.jump = true;
      }

      if (this.plan.move < 0) intent.left = true;
      if (this.plan.move > 0) intent.right = true;
      if (this.plan.jump) {
        intent.jump = true;
        this.plan.jump = false;
      }
      if (this.plan.heavy && f.cooldowns.heavy <= 0 && f.grounded) {
        intent.heavy = true;
        this.plan.heavy = false;
        this.plan.light = false;
        this.attackPause = rand(0.3, 0.55);
      } else if (this.plan.light && f.cooldowns.light <= 0 && f.grounded) {
        intent.light = true;
        this.plan.light = false;
        this.attackPause = rand(0.24, 0.46);
      }

      // Keep the neutral game lively but not relentless.
      if (Math.abs(f.x - opponent.x) < 20 && f.grounded && Math.random() < 0.018) {
        this.guardTimer = 0.18;
      }

      return intent;
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Game                                                              */
  /* ------------------------------------------------------------------ */

  class Game {
    constructor() {
      this.canvas = $("#game");
      this.ctx = this.canvas.getContext("2d");
      this.ctx.imageSmoothingEnabled = false;
      this.input = new InputManager();
      this.audio = new AudioEngine();
      this.stage = buildStage();
      this.stageImage = this.stage.canvas;
      this.cabinet = $("#cabinet");

      this.p1 = new Fighter(this, 1, "AZURE-07", "azure", "KATANA");
      this.p2 = new Fighter(this, 2, "CRIMSON-09", "crimson", "AXE");
      this.ai = new AIController(this.p2);

      this.mode = "ai";
      this.phase = "menu";
      this.phaseTime = 0;
      this.introStep = 0;
      this.round = 1;
      this.scores = [0, 0];
      this.timer = 60;
      this.roundWinner = null;
      this.roundReason = "";
      this.hitStop = 0;
      this.shake = 0;
      this.flash = 0;
      this.acc = 0;
      this.lastTime = performance.now();
      this.elapsed = 0;
      this.particles = [];
      this.effects = [];
      this.pendingHits = [];
      this.rain = Array.from({ length: 76 }, () => this.makeRainDrop());
      this.embers = Array.from({ length: 28 }, () => ({
        x: rand(0, W),
        y: rand(70, 215),
        vx: rand(-5, 5),
        vy: rand(-7, -2),
        size: Math.random() < 0.2 ? 2 : 1,
        alpha: rand(0.08, 0.27),
        hue: Math.random() < 0.65 ? "109,245,255" : "255,200,87",
        phase: rand(0, 10),
      }));
      this.drones = [
        { x: 323, y: 54, phase: 0.2, dir: 1, color: "109,245,255" },
        { x: 108, y: 76, phase: 2.8, dir: -1, color: "255,79,123" },
      ];

      this.cacheUi();
      this.bindEvents();
      this.resetMenuFighters();
      this.syncHud();
      requestAnimationFrame((time) => this.frame(time));
    }

    cacheUi() {
      this.ui = {
        hud: $("#hud"),
        hpFill1: $("#hpFill1"),
        hpGhost1: $("#hpGhost1"),
        hpValue1: $("#hpValue1"),
        coreFill1: $("#coreFill1"),
        guardFill1: $("#guardFill1"),
        wins1: $("#wins1"),
        hpFill2: $("#hpFill2"),
        hpGhost2: $("#hpGhost2"),
        hpValue2: $("#hpValue2"),
        coreFill2: $("#coreFill2"),
        guardFill2: $("#guardFill2"),
        wins2: $("#wins2"),
        timer: $("#timer"),
        roundLabel: $("#roundLabel"),
        startScreen: $("#startScreen"),
        bannerOverlay: $("#bannerOverlay"),
        bannerKicker: $("#bannerKicker"),
        bannerText: $("#bannerText"),
        bannerSub: $("#bannerSub"),
        resultOverlay: $("#resultOverlay"),
        resultTitle: $("#resultTitle"),
        resultScore: $("#resultScore"),
        resultMeta: $("#resultMeta"),
        rematchBtn: $("#rematchBtn"),
        menuBtn: $("#menuBtn"),
        pauseOverlay: $("#pauseOverlay"),
        resumeBtn: $("#resumeBtn"),
        soundToggle: $("#soundToggle"),
        modeStatus: $("#modeStatus"),
        roundStatus: $("#roundStatus"),
      };
      this.ui.wins1Pips = [...this.ui.wins1.querySelectorAll("i")];
      this.ui.wins2Pips = [...this.ui.wins2.querySelectorAll("i")];
      this.ui.guardMeter1 = this.ui.guardFill1.closest(".mini-meter");
      this.ui.guardMeter2 = this.ui.guardFill2.closest(".mini-meter");
    }

    bindEvents() {
      document.querySelectorAll("[data-mode]").forEach((button) => {
        button.addEventListener("click", () => {
          this.audio.unlock();
          this.audio.uiStart();
          this.startMatch(button.dataset.mode);
        });
      });

      this.ui.rematchBtn.addEventListener("click", () => {
        this.audio.unlock();
        this.audio.uiStart();
        this.startMatch(this.mode);
      });

      this.ui.menuBtn.addEventListener("click", () => {
        this.returnToMenu();
      });

      this.ui.resumeBtn.addEventListener("click", () => {
        this.resume();
      });

      this.ui.soundToggle.addEventListener("click", () => {
        this.toggleSound();
      });

      window.addEventListener("keydown", (event) => {
        if (event.code === "Escape") {
          event.preventDefault();
          if (this.phase === "fight") this.pause();
          else if (this.phase === "paused") this.resume();
        }
        if (event.code === "KeyM") {
          if (!event.repeat) this.toggleSound();
        }
        if (event.code === "Enter") {
          if (this.phase === "menu") {
            this.audio.unlock();
            this.audio.uiStart();
            this.startMatch("ai");
          } else if (this.phase === "matchEnd") {
            this.audio.unlock();
            this.audio.uiStart();
            this.startMatch(this.mode);
          }
        }
      });
    }

    resetMenuFighters() {
      this.p1.reset(301);
      this.p2.reset(399);
      this.p1.facing = 1;
      this.p2.facing = -1;
      this.p1.state = "idle";
      this.p2.state = "idle";
      this.scores = [0, 0];
      this.round = 1;
      this.timer = 60;
      this.phase = "menu";
      this.roundWinner = null;
      this.roundReason = "";
      this.ui.modeStatus.textContent = "AWAITING PILOT";
      this.ui.roundStatus.textContent = "BEST OF 3";
      this.ui.roundLabel.textContent = "ROUND 01";
    }

    startMatch(mode) {
      this.audio.unlock();
      this.mode = mode;
      this.scores = [0, 0];
      this.round = 1;
      this.roundWinner = null;
      this.roundReason = "";
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      this.ui.startScreen.classList.add("hidden");
      this.ui.resultOverlay.classList.add("hidden");
      this.ui.pauseOverlay.classList.add("hidden");
      this.ui.resultOverlay.classList.remove("p2-win");
      this.cabinet.classList.remove("is-menu");
      this.cabinet.classList.add("in-battle");
      this.ui.modeStatus.textContent =
        mode === "ai" ? "1P VS CPU // AZURE-07" : "LOCAL 2P // AZURE-07 VS CRIMSON-09";
      this.input.clear();
      this.beginRound();
    }

    beginRound() {
      this.p1.reset(118);
      this.p2.reset(362);
      this.p1.facing = 1;
      this.p2.facing = -1;
      this.p1.stats = { hits: 0, blocks: 0 };
      this.p2.stats = { hits: 0, blocks: 0 };
      this.ai.reset();
      this.timer = 60;
      this.phase = "intro";
      this.phaseTime = 0;
      this.introStep = 0;
      this.roundWinner = null;
      this.roundReason = "";
      this.hitStop = 0;
      this.flash = 0;
      this.particles.length = 0;
      this.effects.length = 0;
      this.pendingHits.length = 0;
      this.ui.roundLabel.textContent = `ROUND ${String(this.round).padStart(2, "0")}`;
      this.ui.roundStatus.textContent = `ROUND ${this.round} / BEST OF 3`;
      this.ui.hud.classList.add("is-reset");
      clearTimeout(this.barResetTimer);
      this.barResetTimer = window.setTimeout(() => {
        this.ui.hud.classList.remove("is-reset");
      }, 260);
      this.showBanner(
        `ROUND ${String(this.round).padStart(2, "0")}`,
        "READY",
        "BEST OF 3 // SECTOR 89",
        "cyan"
      );
      this.syncHud();
    }

    showBanner(kicker, text, sub, tone = "cyan") {
      this.ui.bannerKicker.textContent = kicker;
      this.ui.bannerText.textContent = text;
      this.ui.bannerSub.textContent = sub;
      this.ui.bannerOverlay.dataset.tone = tone;
      this.ui.bannerOverlay.classList.remove("hidden", "is-show");
      void this.ui.bannerOverlay.offsetWidth;
      this.ui.bannerOverlay.classList.add("is-show");
    }

    hideBanner() {
      this.ui.bannerOverlay.classList.add("hidden");
      this.ui.bannerOverlay.classList.remove("is-show");
    }

    update(dt) {
      this.elapsed += dt;
      this.updateRain(dt);
      this.updateParticles(dt);
      this.updateEffects(dt);
      this.updateDrones(dt);
      this.shake = Math.max(0, this.shake - dt * 28);
      this.flash = Math.max(0, this.flash - dt);

      if (this.phase === "paused") return;

      if (this.hitStop > 0) {
        this.hitStop = Math.max(0, this.hitStop - dt);
        return;
      }

      if (this.phase === "menu") {
        this.audio.tickMusic(dt, false);
        return;
      }

      if (this.phase === "intro") {
        this.phaseTime += dt;
        if (this.introStep === 0 && this.phaseTime > 0.82) {
          this.introStep = 1;
          this.showBanner("SECTOR 89", "FIGHT", "NO MERCY // ROUND START", "magenta");
          this.audio.roundFight();
        } else if (this.introStep === 1 && this.phaseTime > 1.5) {
          this.hideBanner();
          this.phase = "fight";
          this.phaseTime = 0;
          this.ui.bannerOverlay.dataset.tone = "cyan";
        }
        return;
      }

      if (this.phase === "fight") {
        this.timer = Math.max(0, this.timer - dt);
        const p1Intent = this.humanIntent(1);
        const p2Intent =
          this.mode === "ai" ? this.ai.update(dt, this.p1) : this.humanIntent(2);

        this.pendingHits.length = 0;
        this.p1.update(dt, this.p2, p1Intent, true);
        this.p2.update(dt, this.p1, p2Intent, true);
        this.resolvePush();
        this.resolveHits();

        if (this.p1.hp <= 0 || this.p2.hp <= 0) {
          const winner = this.p1.hp <= 0 && this.p2.hp <= 0 ? null : this.p1.hp <= 0 ? this.p2 : this.p1;
          this.enterRoundEnd("K.O.", winner);
          return;
        }

        if (this.timer <= 0) {
          let winner = null;
          if (this.p1.hp > this.p2.hp) winner = this.p1;
          else if (this.p2.hp > this.p1.hp) winner = this.p2;
          this.enterRoundEnd("TIME UP", winner);
          return;
        }

        this.audio.tickMusic(dt, true, this.timer < 12 ? 1 : 0);
        return;
      }

      if (this.phase === "roundEnd") {
        this.phaseTime += dt;
        if (this.phaseTime > 1.45) {
          this.hideBanner();
          this.awardRound();
        }
        return;
      }

      if (this.phase === "matchEnd") {
        this.audio.tickMusic(dt, false);
      }
    }

    humanIntent(player) {
      const keys =
        player === 1
          ? { left: "KeyA", right: "KeyD", jump: "KeyW", guard: "KeyS", light: "KeyF", heavy: "KeyG" }
          : { left: "ArrowLeft", right: "ArrowRight", jump: "ArrowUp", guard: "ArrowDown", light: "KeyJ", heavy: "KeyK" };
      return {
        left: this.input.isDown(keys.left),
        right: this.input.isDown(keys.right),
        jump: this.input.consume(keys.jump),
        guard: this.input.isDown(keys.guard),
        light: this.input.consume(keys.light),
        heavy: this.input.consume(keys.heavy),
      };
    }

    resolvePush() {
      const dx = this.p2.x - this.p1.x;
      const minDistance = 34;
      if (Math.abs(dx) >= minDistance) return;
      const dir = sign(dx) || 1;
      const overlap = minDistance - Math.abs(dx);
      this.p1.x -= dir * overlap * 0.5;
      this.p2.x += dir * overlap * 0.5;
      this.p1.x = clamp(this.p1.x, ARENA.left, ARENA.right);
      this.p2.x = clamp(this.p2.x, ARENA.left, ARENA.right);
    }

    queueHit(attacker, target, data, type) {
      this.pendingHits.push({ attacker, target, data, type });
    }

    resolveHits() {
      if (!this.pendingHits.length) return;
      const hits = this.pendingHits.splice(0);
      for (const hit of hits) {
        hit.target.receiveHit(hit.attacker, hit.data, hit.type);
      }
    }

    enterRoundEnd(reason, winner) {
      if (this.phase !== "fight") return;
      this.phase = "roundEnd";
      this.phaseTime = 0;
      this.roundWinner = winner;
      this.roundReason = reason;
      const tone = winner && winner.id === 2 ? "magenta" : "cyan";

      if (reason === "K.O.") {
        const loser = winner ? (winner === this.p1 ? this.p2 : this.p1) : null;
        this.explode(loser ? loser.x : (this.p1.x + this.p2.x) / 2, loser ? loser.y - 36 : GROUND - 36);
        this.audio.ko();
        this.flash = 0.38;
        this.shake = 12;
        this.showBanner(
          winner ? "SYSTEM // CRITICAL" : "SYSTEM // DOUBLE DOWN",
          "K.O.",
          winner ? `${winner.name} TAKES THE ROUND` : "BOTH UNITS DOWN",
          tone
        );
      } else {
        this.audio.timeUp();
        this.showBanner(
          "TIME LIMIT",
          "TIME UP",
          winner ? `${winner.name} LEADS ON INTEGRITY` : "DEAD EVEN // NO POINT",
          winner && winner.id === 2 ? "magenta" : "cyan"
        );
      }

      this.syncHud();
    }

    awardRound() {
      if (this.roundWinner) {
        this.scores[this.roundWinner.id - 1] += 1;
      }
      this.syncHud();

      const matchFinished =
        this.scores[0] >= 2 ||
        this.scores[1] >= 2 ||
        this.round >= 3;

      if (matchFinished) {
        this.endMatch();
        return;
      }

      this.round += 1;
      this.beginRound();
    }

    endMatch() {
      this.phase = "matchEnd";
      this.cabinet.classList.remove("in-battle");
      this.ui.modeStatus.textContent = "MATCH COMPLETE";
      this.ui.roundStatus.textContent = `FINAL ${this.scores[0]} — ${this.scores[1]}`;
      this.hideBanner();

      let winner = null;
      if (this.scores[0] > this.scores[1]) winner = this.p1;
      else if (this.scores[1] > this.scores[0]) winner = this.p2;

      if (winner) {
        winner.state = "victory";
        const loser = winner === this.p1 ? this.p2 : this.p1;
        if (loser.state !== "ko") loser.state = "idle";
      }

      this.ui.resultOverlay.classList.toggle("p2-win", Boolean(winner && winner.id === 2));
      this.ui.resultTitle.textContent = winner ? `${winner.name} WINS` : "DRAW MATCH";
      this.ui.resultScore.textContent = `${this.scores[0]} — ${this.scores[1]}`;
      this.ui.resultMeta.textContent = winner
        ? `${this.roundReason} // ROUND ${String(this.round).padStart(2, "0")} — 天台重归寂静。`
        : `DEADLOCK // ${this.roundReason} — 无人离开天台。`;
      this.ui.resultOverlay.classList.remove("hidden");
      this.syncHud();
    }

    returnToMenu() {
      this.ui.resultOverlay.classList.add("hidden");
      this.ui.pauseOverlay.classList.add("hidden");
      this.ui.bannerOverlay.classList.add("hidden");
      this.ui.startScreen.classList.remove("hidden");
      this.cabinet.classList.add("is-menu");
      this.cabinet.classList.remove("in-battle");
      this.ui.resultOverlay.classList.remove("p2-win");
      this.resetMenuFighters();
      this.particles.length = 0;
      this.effects.length = 0;
      this.hitStop = 0;
      this.flash = 0;
      this.input.clear();
      this.syncHud();
    }

    pause() {
      if (this.phase !== "fight") return;
      this.phase = "paused";
      this.ui.pauseOverlay.classList.remove("hidden");
      this.input.clear();
    }

    resume() {
      if (this.phase !== "paused") return;
      this.phase = "fight";
      this.ui.pauseOverlay.classList.add("hidden");
      this.input.clear();
    }

    toggleSound() {
      this.audio.unlock();
      const enabled = this.audio.toggle();
      this.ui.soundToggle.classList.toggle("is-off", !enabled);
      this.ui.soundToggle.innerHTML = `SFX <span>${enabled ? "ON" : "OFF"}</span>`;
    }

    syncHud() {
      const p1 = this.p1;
      const p2 = this.p2;
      const hp1 = clamp(p1.hp, 0, 100);
      const hp2 = clamp(p2.hp, 0, 100);

      this.ui.hpFill1.style.width = `${hp1}%`;
      this.ui.hpGhost1.style.width = `${hp1}%`;
      this.ui.hpFill2.style.width = `${hp2}%`;
      this.ui.hpGhost2.style.width = `${hp2}%`;
      this.ui.hpValue1.textContent = Math.ceil(hp1).toString();
      this.ui.hpValue2.textContent = Math.ceil(hp2).toString();
      this.ui.coreFill1.style.width = `${clamp(p1.energy, 0, 100)}%`;
      this.ui.coreFill2.style.width = `${clamp(p2.energy, 0, 100)}%`;
      this.ui.guardFill1.style.width = `${clamp(p1.guard, 0, 100)}%`;
      this.ui.guardFill2.style.width = `${clamp(p2.guard, 0, 100)}%`;
      this.ui.guardMeter1.classList.toggle("is-empty", p1.guard < 18);
      this.ui.guardMeter2.classList.toggle("is-empty", p2.guard < 18);

      this.ui.wins1Pips.forEach((pip, index) => pip.classList.toggle("on", index < this.scores[0]));
      this.ui.wins2Pips.forEach((pip, index) => pip.classList.toggle("on", index < this.scores[1]));

      const seconds = Math.ceil(this.timer);
      this.ui.timer.textContent = String(seconds).padStart(2, "0");
      this.ui.timer.classList.toggle("is-low", this.phase === "fight" && seconds <= 10);
    }

    /* ---------------- Effects ---------------- */

    makeRainDrop() {
      return {
        x: rand(-20, W + 20),
        y: rand(0, H),
        speed: rand(90, 190),
        length: rand(2, 7),
        alpha: rand(0.05, 0.2),
        drift: rand(0.15, 0.35),
        front: Math.random() < 0.32,
      };
    }

    updateRain(dt) {
      for (const drop of this.rain) {
        drop.y += drop.speed * dt;
        drop.x -= drop.speed * drop.drift * dt;
        if (drop.y > H + 10 || drop.x < -20) {
          drop.x = rand(-10, W + 20);
          drop.y = rand(-40, -4);
          drop.speed = rand(90, 190);
          drop.alpha = rand(0.05, 0.2);
          drop.front = Math.random() < 0.32;
        }
      }
    }

    updateDrones(dt) {
      for (const drone of this.drones) {
        drone.phase += dt * 0.7;
        drone.x += drone.dir * 8 * dt;
        if (drone.x > W + 20) drone.x = -20;
        if (drone.x < -20) drone.x = W + 20;
      }
    }

    updateParticles(dt) {
      for (let i = this.particles.length - 1; i >= 0; i -= 1) {
        const p = this.particles[i];
        p.life -= dt;
        if (p.life <= 0) {
          this.particles.splice(i, 1);
          continue;
        }
        p.vy += (p.gravity || 0) * dt;
        p.vx *= 1 - (p.drag || 0) * dt;
        p.vy *= 1 - (p.drag || 0) * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.y > GROUND) {
          p.y = GROUND;
          p.vy *= -0.3;
          p.vx *= 0.5;
        }
      }
    }

    updateEffects(dt) {
      for (let i = this.effects.length - 1; i >= 0; i -= 1) {
        const effect = this.effects[i];
        effect.life -= dt;
        if (effect.life <= 0) {
          this.effects.splice(i, 1);
          continue;
        }
        if (effect.type === "popup") effect.y -= 16 * dt;
      }
    }

    spawnDust(x, y, count, pal) {
      for (let i = 0; i < count; i += 1) {
        this.particles.push({
          x: x + rand(-9, 9),
          y: y + rand(-2, 1),
          vx: rand(-28, 28),
          vy: rand(-38, -8),
          life: rand(0.22, 0.48),
          maxLife: 0.5,
          size: Math.random() < 0.3 ? 2 : 1,
          color: Math.random() < 0.4 ? pal.light : "rgba(160,188,192,.55)",
          gravity: 180,
          drag: 1.5,
        });
      }
    }

    spawnHitSpark(x, y, color, heavy) {
      const count = heavy ? 22 : 11;
      for (let i = 0; i < count; i += 1) {
        const angle = rand(-Math.PI, Math.PI);
        const speed = rand(40, heavy ? 210 : 140);
        this.particles.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 20,
          life: rand(0.16, heavy ? 0.55 : 0.35),
          maxLife: 0.55,
          size: Math.random() < 0.25 ? 2 : 1,
          color: Math.random() < 0.55 ? color : "#fff4d6",
          gravity: 260,
          drag: 1.2,
          glow: true,
        });
      }
      this.effects.push({
        type: "ring",
        x,
        y,
        life: 0.22,
        maxLife: 0.22,
        radius: heavy ? 12 : 7,
        maxRadius: heavy ? 42 : 24,
        color,
      });
    }

    spawnBlockSpark(x, y, color, heavy) {
      const count = heavy ? 16 : 8;
      for (let i = 0; i < count; i += 1) {
        this.particles.push({
          x,
          y,
          vx: rand(-70, 120),
          vy: rand(-130, 30),
          life: rand(0.14, 0.34),
          maxLife: 0.34,
          size: 1,
          color: Math.random() < 0.45 ? "#ffffff" : color,
          gravity: 220,
          drag: 1,
          glow: true,
        });
      }
      this.effects.push({
        type: "ring",
        x,
        y,
        life: 0.18,
        maxLife: 0.18,
        radius: 4,
        maxRadius: heavy ? 25 : 16,
        color,
      });
    }

    spawnSlash(fighter, type) {
      const pal = PALETTES[fighter.palette];
      this.effects.push({
        type: "slash",
        x: fighter.x + fighter.facing * 19,
        y: fighter.y - (type === "heavy" ? 34 : 40),
        dir: fighter.facing,
        life: type === "heavy" ? 0.24 : 0.17,
        maxLife: type === "heavy" ? 0.24 : 0.17,
        radius: type === "heavy" ? 37 : 25,
        color: pal.glow,
        hot: pal.hot,
        heavy: type === "heavy",
      });
      if (type === "heavy") {
        for (let i = 0; i < 9; i += 1) {
          this.particles.push({
            x: fighter.x + fighter.facing * rand(12, 38),
            y: fighter.y - rand(10, 60),
            vx: fighter.facing * rand(20, 80),
            vy: rand(-25, 30),
            life: rand(0.15, 0.35),
            maxLife: 0.35,
            size: 1,
            color: pal.glow,
            gravity: 60,
            drag: 1,
            glow: true,
          });
        }
      }
    }

    spawnPopup(x, y, text, color) {
      this.effects.push({
        type: "popup",
        x,
        y,
        text,
        color,
        life: 0.8,
        maxLife: 0.8,
      });
    }

    explode(x, y) {
      for (let i = 0; i < 56; i += 1) {
        const angle = rand(-Math.PI, Math.PI);
        const speed = rand(30, 260);
        this.particles.push({
          x: x + rand(-12, 12),
          y: y + rand(-22, 20),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 50,
          life: rand(0.3, 1.1),
          maxLife: 1.1,
          size: Math.random() < 0.22 ? 3 : Math.random() < 0.45 ? 2 : 1,
          color: Math.random() < 0.45 ? "#fff0cf" : Math.random() < 0.5 ? "#ff4f7b" : "#6df5ff",
          gravity: 240,
          drag: 0.8,
          glow: true,
        });
      }
      this.effects.push({
        type: "ring",
        x,
        y,
        life: 0.5,
        maxLife: 0.5,
        radius: 8,
        maxRadius: 90,
        color: "#ffb3a3",
      });
      this.effects.push({
        type: "ring",
        x,
        y,
        life: 0.35,
        maxLife: 0.35,
        radius: 4,
        maxRadius: 55,
        color: "#6df5ff",
      });
    }

    /* ---------------- Render ---------------- */

    frame(now) {
      const raw = Math.min((now - this.lastTime) / 1000, 0.08);
      this.lastTime = now;
      this.acc += raw;
      let steps = 0;
      while (this.acc >= FIXED_STEP && steps < 6) {
        this.update(FIXED_STEP);
        this.acc -= FIXED_STEP;
        steps += 1;
      }
      if (steps === 0 && this.acc > 0) {
        // Keep animation responsive on high refresh displays.
      }
      this.render(now);
      this.syncHud();
      this.input.endFrame();
      requestAnimationFrame((time) => this.frame(time));
    }

    render(now) {
      const ctx = this.ctx;
      const shakeX = this.shake > 0 ? Math.round(rand(-this.shake, this.shake) * 0.6) : 0;
      const shakeY = this.shake > 0 ? Math.round(rand(-this.shake, this.shake) * 0.45) : 0;

      ctx.clearRect(0, 0, W, H);
      ctx.save();
      ctx.translate(shakeX, shakeY);

      ctx.drawImage(this.stageImage, 0, 0);
      this.drawDynamicBackground(ctx, now);
      this.drawBackRain(ctx);

      this.drawFighter(ctx, this.p1, now);
      this.drawFighter(ctx, this.p2, now);
      this.drawEffects(ctx);
      this.drawEmbers(ctx);
      this.drawFrontRain(ctx);

      ctx.restore();

      if (this.flash > 0) {
        ctx.fillStyle = `rgba(232,253,255,${Math.min(0.5, this.flash)})`;
        ctx.fillRect(0, 0, W, H);
      }

      // Inner scanline sheen keeps the low-res scene feeling like a cabinet.
      ctx.fillStyle = "rgba(2,8,12,.1)";
      for (let y = 0; y < H; y += 4) ctx.fillRect(0, y, W, 1);
    }

    drawDynamicBackground(ctx, now) {
      const t = now * 0.001;

      // Searchlight
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const sway = Math.sin(t * 0.19) * 0.17;
      const baseX = 432;
      const baseY = 206;
      const grad = ctx.createLinearGradient(baseX, baseY, 310, 26);
      grad.addColorStop(0, "rgba(140,225,238,.06)");
      grad.addColorStop(1, "rgba(140,225,238,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(baseX - 3, baseY);
      ctx.lineTo(baseX + 3, baseY);
      ctx.lineTo(342 + Math.sin(sway) * 140, 8);
      ctx.lineTo(246 + Math.sin(sway) * 140, 8);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Neon sign haze
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const signGlow = ctx.createRadialGradient(399, 75, 1, 399, 75, 48);
      const flicker = Math.sin(t * 13.7) > 0.92 ? 0.025 : 0.075;
      signGlow.addColorStop(0, `rgba(109,245,255,${flicker})`);
      signGlow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = signGlow;
      ctx.fillRect(345, 30, 110, 94);

      const sectorGlow = ctx.createRadialGradient(48, 128, 1, 48, 128, 36);
      sectorGlow.addColorStop(0, "rgba(255,79,123,.055)");
      sectorGlow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = sectorGlow;
      ctx.fillRect(4, 88, 92, 82);
      ctx.restore();

      // Occasional sign flicker
      if (Math.sin(t * 17.2) > 0.965 || (t % 9 > 8.75 && t % 9 < 8.86)) {
        ctx.fillStyle = "rgba(3,8,13,.82)";
        const sign = this.stage.meta.mechSign;
        ctx.fillRect(sign.x, sign.y, sign.w, sign.h);
      }

      // Drones
      for (const drone of this.drones) {
        const dx = Math.round(drone.x + Math.sin(drone.phase) * 9);
        const dy = Math.round(drone.y + Math.cos(drone.phase * 1.3) * 4);
        ctx.fillStyle = "rgba(6,14,21,.95)";
        ctx.fillRect(dx - 3, dy - 1, 6, 2);
        ctx.fillRect(dx - 1, dy - 2, 2, 1);
        ctx.fillStyle = `rgba(${drone.color},.75)`;
        ctx.fillRect(dx + (drone.dir > 0 ? 2 : -3), dy, 1, 1);
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.fillStyle = `rgba(${drone.color},.1)`;
        ctx.fillRect(dx - 6, dy - 3, 12, 6);
        ctx.restore();
      }

      // Low fog
      const fog = ctx.createLinearGradient(0, 198, 0, 232);
      fog.addColorStop(0, "rgba(93,142,154,0)");
      fog.addColorStop(0.65, "rgba(93,142,154,.055)");
      fog.addColorStop(1, "rgba(93,142,154,0)");
      ctx.fillStyle = fog;
      ctx.fillRect(0, 196, W, 38);
    }

    drawBackRain(ctx) {
      for (const drop of this.rain) {
        if (drop.front) continue;
        ctx.fillStyle = `rgba(160,213,224,${drop.alpha})`;
        ctx.fillRect(Math.round(drop.x), Math.round(drop.y), 1, Math.round(drop.length));
      }
    }

    drawFrontRain(ctx) {
      for (const drop of this.rain) {
        if (!drop.front) continue;
        ctx.fillStyle = `rgba(190,235,242,${drop.alpha * 1.3})`;
        ctx.fillRect(Math.round(drop.x), Math.round(drop.y), 1, Math.round(drop.length + 1));
      }

      // Ground splash glints
      const t = this.elapsed * 0.001;
      for (let i = 0; i < 5; i += 1) {
        const x = (i * 97 + Math.floor(t * 60)) % W;
        const y = GROUND + 7 + ((i * 13) % 16);
        ctx.fillStyle = `rgba(109,245,255,${0.05 + (i % 3) * 0.02})`;
        ctx.fillRect(x, y, 2, 1);
      }
    }

    drawEmbers(ctx) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (const ember of this.embers) {
        ember.x += ember.vx * 0.016;
        ember.y += ember.vy * 0.016;
        if (ember.y < 58) {
          ember.y = 220;
          ember.x = rand(0, W);
        }
        if (ember.x < -5) ember.x = W + 5;
        if (ember.x > W + 5) ember.x = -5;
        const alpha = ember.alpha * (0.65 + Math.sin(this.elapsed * 2 + ember.phase) * 0.35);
        ctx.fillStyle = `rgba(${ember.hue},${alpha})`;
        ctx.fillRect(Math.round(ember.x), Math.round(ember.y), ember.size, ember.size);
      }
      ctx.restore();
    }

    drawFighter(ctx, fighter, now) {
      drawMech(ctx, fighter, now);

      if (fighter.hitFlash > 0) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        const flash = ctx.createRadialGradient(
          fighter.x,
          fighter.y - 36,
          2,
          fighter.x,
          fighter.y - 36,
          25
        );
        flash.addColorStop(0, `rgba(232,253,255,${Math.min(0.32, fighter.hitFlash * 1.8)})`);
        flash.addColorStop(1, "rgba(232,253,255,0)");
        ctx.fillStyle = flash;
        ctx.fillRect(fighter.x - 30, fighter.y - 68, 60, 60);
        ctx.restore();
      }
    }

    drawEffects(ctx) {
      for (const effect of this.effects) {
        const progress = 1 - effect.life / effect.maxLife;
        if (effect.type === "slash") {
          const alpha = Math.sin(progress * Math.PI);
          ctx.save();
          ctx.translate(effect.x, effect.y);
          ctx.scale(effect.dir, 1);
          ctx.globalCompositeOperation = "lighter";
          for (let i = 0; i < 3; i += 1) {
            ctx.strokeStyle = i === 0 ? effect.hot : effect.color;
            ctx.globalAlpha = alpha * (i === 0 ? 0.9 : 0.34 - i * 0.08);
            ctx.lineWidth = effect.heavy ? 3.4 - i : 2.2 - i * 0.5;
            ctx.beginPath();
            const start = effect.heavy ? -1.35 : -0.95;
            const end = effect.heavy ? 0.85 : 0.5;
            ctx.arc(0, 0, effect.radius - i * 4, start, end);
            ctx.stroke();
          }
          ctx.restore();
        } else if (effect.type === "ring") {
          const radius = lerp(effect.radius, effect.maxRadius, easeOutCubic(progress));
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = (1 - progress) * 0.75;
          ctx.strokeStyle = effect.color;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(effect.x, effect.y, radius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else if (effect.type === "popup") {
          ctx.save();
          ctx.globalAlpha = clamp(effect.life / effect.maxLife * 2, 0, 1);
          ctx.font = "7px monospace";
          ctx.textAlign = "center";
          ctx.fillStyle = "rgba(0,0,0,.75)";
          ctx.fillText(effect.text, effect.x + 1, effect.y + 1);
          ctx.fillStyle = effect.color;
          ctx.fillText(effect.text, effect.x, effect.y);
          ctx.restore();
        }
      }

      for (const particle of this.particles) {
        const alpha = clamp(particle.life / particle.maxLife, 0, 1);
        ctx.save();
        if (particle.glow) ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = alpha;
        ctx.fillStyle = particle.color;
        ctx.fillRect(Math.round(particle.x), Math.round(particle.y), particle.size, particle.size);
        ctx.restore();
      }
    }
  }

  window.addEventListener("DOMContentLoaded", () => {
    new Game();
  });
})();
