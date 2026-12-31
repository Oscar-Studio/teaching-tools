/* =====================================================
 * 傅里叶轮 — 交互、绘制与动画
 * 状态机：draw（等待/正在绘制）→ play（傅里叶轮动画）
 * ===================================================== */
(function () {
  'use strict';

  var FW = window.FourierWheel;
  var TAU = Math.PI * 2;
  var SAMPLE_COUNT = 256;
  var MAX_WHEELS = SAMPLE_COUNT;
  var TRACE_SEG = 512;
  var CYCLE_SECONDS = 8;
  var MIN_STROKE_LENGTH = 28;
  var DEFAULT_WHEELS = 50;

  var stage = document.getElementById('stage');
  var canvas = document.getElementById('canvas');
  var hint = document.getElementById('hint');
  var ctx = canvas.getContext('2d');

  var els = {
    panel: document.getElementById('panel'),
    wheels: document.getElementById('wheels'),
    wheelsValue: document.getElementById('wheelsValue'),
    coverageValue: document.getElementById('coverageValue'),
    coverageBar: document.getElementById('coverageBar'),
    togglePlay: document.getElementById('togglePlay'),
    playLabel: document.getElementById('playLabel'),
    restart: document.getElementById('restart'),
    speedBtns: Array.prototype.slice.call(document.querySelectorAll('.seg-btn')),
    showCircles: document.getElementById('showCircles'),
    showOriginal: document.getElementById('showOriginal'),
    presets: Array.prototype.slice.call(document.querySelectorAll('.preset-btn')),
    redraw: document.getElementById('redraw')
  };

  var state = {
    mode: 'draw',
    shape: null,
    playing: true,
    wheels: DEFAULT_WHEELS,
    speed: 1,
    t: 0,
    showCircles: true,
    showOriginal: true,
    trace: [],
    drawing: false,
    pointerId: null,
    rawStroke: []
  };

  var view = { w: 0, h: 0, dpr: 0 };
  var chainX = new Float64Array(MAX_WHEELS + 1);
  var chainY = new Float64Array(MAX_WHEELS + 1);
  var rafId = 0;
  var lastNow = 0;

  /* ---------- 预设形状（坐标单位任意，prepareShape 会归一化） ---------- */
  var PRESETS = {
    circle: function () {
      var pts = [], n = 260;
      for (var i = 0; i < n; i++) {
        var a = TAU * i / n;
        pts.push({ x: Math.cos(a), y: Math.sin(a) });
      }
      return pts;
    },
    heart: function () {
      var pts = [], n = 420;
      for (var i = 0; i < n; i++) {
        var t = TAU * i / n;
        var s = Math.sin(t);
        pts.push({
          x: 16 * s * s * s,
          y: -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))
        });
      }
      return pts;
    },
    star: function () {
      var pts = [];
      for (var i = 0; i < 10; i++) {
        var r = i % 2 === 0 ? 1 : 0.42;
        var a = -Math.PI / 2 + i * Math.PI / 5;
        pts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
      }
      return pts;
    },
    infinity: function () {
      var pts = [], n = 320;
      for (var i = 0; i < n; i++) {
        var t = TAU * i / n;
        pts.push({ x: Math.cos(t), y: Math.sin(2 * t) * 0.5 });
      }
      return pts;
    }
  };

  /* ---------- 颜色（跟随主题） ---------- */
  function palette() {
    var c = window.ttTheme && window.ttTheme.colors;
    if (c) return { fg: c.graphText, soft: c.graphTextSoft, primary: c.primary };
    var cs = getComputedStyle(document.documentElement);
    return {
      fg: cs.getPropertyValue('--on-graph').trim() || '#faf9f5',
      soft: cs.getPropertyValue('--on-graph-soft').trim() || '#a09d96',
      primary: cs.getPropertyValue('--primary').trim() || '#cc785c'
    };
  }

  /* ---------- 画布尺寸 ---------- */
  function resizeCanvas() {
    var rect = canvas.getBoundingClientRect();
    var w = Math.max(1, Math.round(rect.width));
    var h = Math.max(1, Math.round(rect.height));
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (w === view.w && h === view.h && dpr === view.dpr) return;
    view.w = w;
    view.h = h;
    view.dpr = dpr;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    schedule();
  }

  /* ---------- 渲染 ---------- */
  function drawBackdrop(W, H, pal) {
    var gap = 28;
    ctx.save();
    ctx.fillStyle = pal.fg;
    ctx.globalAlpha = 0.075;
    ctx.beginPath();
    var ox = (W % gap) / 2;
    var oy = (H % gap) / 2;
    for (var y = oy; y < H; y += gap) {
      for (var x = ox; x < W; x += gap) {
        ctx.moveTo(x + 1, y);
        ctx.arc(x, y, 1, 0, TAU);
      }
    }
    ctx.fill();
    ctx.restore();
  }

  function drawRawStroke(pal) {
    var pts = state.rawStroke;
    if (!pts.length) return;
    ctx.save();
    ctx.strokeStyle = pal.primary;
    ctx.fillStyle = pal.primary;
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, 2.2, 0, TAU);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawOriginal(cx, cy, scale, pal) {
    var pts = state.shape.samples;
    if (!pts || pts.length < 2) return;
    ctx.save();
    ctx.strokeStyle = pal.fg;
    ctx.globalAlpha = 0.30;
    ctx.lineWidth = 1.4;
    ctx.lineJoin = 'round';
    ctx.setLineDash([5, 6]);
    ctx.beginPath();
    for (var i = 0; i < pts.length; i++) {
      var x = cx + pts[i].x * scale;
      var y = cy + pts[i].y * scale;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  /** 依次累加前 M 个轮子的偏转向量，得到每个圆心（chainX/Y[0..M-1]）与笔尖（[M]） */
  function computeChain(M, t) {
    var coeffs = state.shape.coeffs;
    var x = 0, y = 0;
    for (var i = 0; i < M; i++) {
      chainX[i] = x;
      chainY[i] = y;
      var c = coeffs[i];
      var a = TAU * c.k * t;
      var cs = Math.cos(a), sn = Math.sin(a);
      x += c.re * cs - c.im * sn;
      y += c.re * sn + c.im * cs;
    }
    chainX[M] = x;
    chainY[M] = y;
  }

  function drawWheels(M, cx, cy, scale, pal) {
    var coeffs = state.shape.coeffs;
    ctx.save();
    ctx.strokeStyle = pal.fg;
    ctx.lineWidth = 1;
    // 所有圆一次成路径再描边，256 个轮子也只是一次 stroke
    ctx.globalAlpha = 0.16;
    ctx.beginPath();
    for (var i = 0; i < M; i++) {
      var r = coeffs[i].amp * scale;
      if (r < 0.75) continue;
      var x = cx + chainX[i] * scale;
      var y = cy + chainY[i] * scale;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.stroke();
    // 半径连杆
    ctx.globalAlpha = 0.38;
    ctx.beginPath();
    for (var j = 0; j < M; j++) {
      if (coeffs[j].amp * scale < 0.75) continue;
      ctx.moveTo(cx + chainX[j] * scale, cy + chainY[j] * scale);
      ctx.lineTo(cx + chainX[j + 1] * scale, cy + chainY[j + 1] * scale);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawTrace(cx, cy, scale, pal) {
    var tr = state.trace;
    if (tr.length < 4) return;
    ctx.save();
    ctx.strokeStyle = pal.primary;
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + tr[0] * scale, cy + tr[1] * scale);
    for (var i = 2; i < tr.length; i += 2) {
      ctx.lineTo(cx + tr[i] * scale, cy + tr[i + 1] * scale);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawTip(M, cx, cy, scale, pal) {
    ctx.save();
    if (state.showCircles) {
      ctx.fillStyle = pal.fg;
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.arc(cx, cy, 2.4, 0, TAU);
      ctx.fill();
    }
    var tx = cx + chainX[M] * scale;
    var ty = cy + chainY[M] * scale;
    ctx.fillStyle = pal.primary;
    ctx.globalAlpha = 0.18;
    ctx.beginPath();
    ctx.arc(tx, ty, 10, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(tx, ty, 4.4, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  function render() {
    var W = view.w, H = view.h;
    if (!W || !H) return;
    var pal = palette();
    ctx.clearRect(0, 0, W, H);
    drawBackdrop(W, H, pal);
    if (state.mode === 'draw') {
      drawRawStroke(pal);
      return;
    }
    if (!state.shape) return;

    var scale = Math.min(W, H) * 0.40;
    var cx = W / 2, cy = H / 2;

    if (state.showOriginal) drawOriginal(cx, cy, scale, pal);

    var M = Math.min(state.wheels, state.shape.coeffs.length);
    computeChain(M, state.t);
    if (state.showCircles && M > 0) drawWheels(M, cx, cy, scale, pal);
    drawTrace(cx, cy, scale, pal);
    drawTip(M, cx, cy, scale, pal);
  }

  /* ---------- 动画循环 ---------- */
  function schedule() {
    if (!rafId) rafId = requestAnimationFrame(frame);
  }

  function frame(now) {
    rafId = 0;
    var dt = lastNow ? Math.min(0.05, Math.max(0, (now - lastNow) / 1000)) : 0;
    lastNow = now;
    if (state.mode === 'play' && state.shape && state.playing) {
      advance(dt);
      render();
      schedule();
    } else {
      render();
    }
  }

  function advance(dt) {
    var shape = state.shape;
    if (!shape) return;
    state.t += dt * state.speed / CYCLE_SECONDS;
    if (state.t >= 1) {
      state.t -= Math.floor(state.t);
      state.trace.length = 0;
      var p0 = FW.evaluate(shape.coeffs, state.wheels, state.t);
      state.trace.push(p0.x, p0.y);
      return;
    }
    var p = FW.evaluate(shape.coeffs, state.wheels, state.t);
    state.trace.push(p.x, p.y);
  }

  /** 按当前轮数和时刻 t 重算整段轨迹（拖动滑条时让已画出的部分实时变形） */
  function rebuildTrace() {
    var tr = state.trace;
    tr.length = 0;
    if (!state.shape) return;
    var coeffs = state.shape.coeffs;
    var M = Math.min(state.wheels, coeffs.length);
    var t = state.t;
    var steps = Math.floor(t * TRACE_SEG);
    var xs = new Float64Array(steps + 1);
    var ys = new Float64Array(steps + 1);
    for (var i = 0; i < M; i++) {
      var c = coeffs[i];
      var phi = TAU * c.k / TRACE_SEG;
      var wr = Math.cos(phi), wi = Math.sin(phi);
      var cr = c.re, ci = c.im;
      for (var s = 0; s <= steps; s++) {
        xs[s] += cr;
        ys[s] += ci;
        var nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
    for (var q = 0; q <= steps; q++) tr.push(xs[q], ys[q]);
    if (Math.abs(t - steps / TRACE_SEG) > 1e-9) {
      var p = FW.evaluate(coeffs, M, t);
      tr.push(p.x, p.y);
    }
  }

  /* ---------- 界面状态 ---------- */
  function accuracyPercent(wheels) {
    if (!state.shape) return null;
    var acc = 1 - FW.maxDeviation(state.shape, wheels);
    if (acc < 0) acc = 0;
    if (acc > 1) acc = 1;
    return acc * 100;
  }

  function formatPercent(pct) {
    if (pct >= 99.95) return '100%';
    if (pct <= 0.049) return '0%';
    return pct.toFixed(1) + '%';
  }

  function updateWheelUI() {
    var w = state.wheels;
    els.wheels.value = String(w);
    els.wheelsValue.textContent = String(w);
    els.wheels.style.setProperty('--fill', (w / MAX_WHEELS * 100) + '%');
    var pct = accuracyPercent(w);
    if (pct === null) {
      els.coverageValue.textContent = '—';
      els.coverageBar.style.width = '0%';
    } else {
      els.coverageValue.textContent = formatPercent(pct);
      els.coverageBar.style.width = Math.max(0, Math.min(100, pct)) + '%';
    }
  }

  function updatePlayButton() {
    els.playLabel.textContent = state.playing ? '暂停' : '继续';
    els.togglePlay.classList.toggle('is-playing', state.playing);
    els.togglePlay.setAttribute('aria-label', state.playing ? '暂停动画' : '继续播放');
  }

  function syncControls() {
    var active = state.mode === 'play' && !!state.shape;
    els.wheels.disabled = !active;
    els.togglePlay.disabled = !active;
    els.restart.disabled = !active;
    els.showCircles.disabled = !active;
    els.showOriginal.disabled = !active;
    els.redraw.disabled = !active;
    els.speedBtns.forEach(function (btn) { btn.disabled = !active; });
    els.panel.classList.toggle('is-idle', !active);
    stage.classList.toggle('is-play', active);
    updatePlayButton();
  }

  /* ---------- 形状切换 ---------- */
  function activateShape(shape) {
    state.shape = shape;
    state.mode = 'play';
    state.playing = true;
    state.t = 0;
    state.rawStroke = [];
    state.drawing = false;
    state.pointerId = null;
    var p0 = FW.evaluate(shape.coeffs, state.wheels, 0);
    state.trace = [p0.x, p0.y];
    hint.classList.add('is-hidden');
    lastNow = 0;
    syncControls();
    updateWheelUI();
    schedule();
  }

  function enterDrawMode() {
    state.mode = 'draw';
    state.shape = null;
    state.trace = [];
    state.rawStroke = [];
    state.t = 0;
    state.playing = true;
    state.drawing = false;
    state.pointerId = null;
    hint.classList.remove('is-hidden');
    lastNow = 0;
    syncControls();
    updateWheelUI();
    schedule();
  }

  /* ---------- 绘制交互 ---------- */
  function localPoint(e) {
    var rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function addStrokePoint(p) {
    var last = state.rawStroke[state.rawStroke.length - 1];
    if (last) {
      var dx = p.x - last.x, dy = p.y - last.y;
      if (dx * dx + dy * dy < 1.44) return;
    }
    state.rawStroke.push(p);
  }

  function onPointerDown(e) {
    if (state.mode !== 'draw' || state.drawing) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    state.drawing = true;
    state.pointerId = e.pointerId;
    state.rawStroke = [localPoint(e)];
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    hint.classList.add('is-hidden');
    schedule();
  }

  function onPointerMove(e) {
    if (!state.drawing || e.pointerId !== state.pointerId) return;
    e.preventDefault();
    var list = null;
    if (typeof e.getCoalescedEvents === 'function') {
      try { list = e.getCoalescedEvents(); } catch (err) { list = null; }
    }
    if (list && list.length) {
      for (var i = 0; i < list.length; i++) addStrokePoint(localPoint(list[i]));
    } else {
      addStrokePoint(localPoint(e));
    }
    schedule();
  }

  function onPointerUp(e) {
    if (!state.drawing || e.pointerId !== state.pointerId) return;
    addStrokePoint(localPoint(e));
    finishStroke(false);
  }

  function onPointerCancel(e) {
    if (!state.drawing || e.pointerId !== state.pointerId) return;
    finishStroke(true);
  }

  function strokeLength(pts) {
    var len = 0;
    for (var i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    return len;
  }

  function finishStroke(cancelled) {
    if (!state.drawing) return;
    state.drawing = false;
    state.pointerId = null;
    var pts = state.rawStroke;
    state.rawStroke = [];
    if (cancelled || pts.length < 4 || strokeLength(pts) < MIN_STROKE_LENGTH) {
      hint.classList.remove('is-hidden');
      schedule();
      return;
    }
    var shape = FW.prepareShape(pts, SAMPLE_COUNT);
    if (!shape) {
      hint.classList.remove('is-hidden');
      schedule();
      return;
    }
    activateShape(shape);
  }

  /* ---------- 控件事件 ---------- */
  function onWheelsInput() {
    var v = parseInt(els.wheels.value, 10);
    if (!isFinite(v)) return;
    v = Math.max(1, Math.min(MAX_WHEELS, v));
    if (v === state.wheels) return;
    state.wheels = v;
    updateWheelUI();
    if (state.mode === 'play' && state.shape) {
      rebuildTrace();
      schedule();
    }
  }

  function togglePlay() {
    if (!state.shape || state.mode !== 'play') return;
    state.playing = !state.playing;
    updatePlayButton();
    if (state.playing) {
      lastNow = 0;
      schedule();
    }
  }

  function restart() {
    if (!state.shape) return;
    state.t = 0;
    state.playing = true;
    state.trace = [];
    var p0 = FW.evaluate(state.shape.coeffs, state.wheels, 0);
    state.trace.push(p0.x, p0.y);
    lastNow = 0;
    updatePlayButton();
    schedule();
  }

  function bindEvents() {
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerCancel);
    canvas.addEventListener('contextmenu', function (e) {
      if (state.mode === 'draw') e.preventDefault();
    });

    els.wheels.addEventListener('input', onWheelsInput);
    els.togglePlay.addEventListener('click', togglePlay);
    els.restart.addEventListener('click', restart);
    els.redraw.addEventListener('click', enterDrawMode);

    els.speedBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var s = parseFloat(btn.getAttribute('data-speed'));
        if (!isFinite(s)) return;
        state.speed = s;
        els.speedBtns.forEach(function (b) {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
      });
    });

    els.showCircles.addEventListener('change', function () {
      state.showCircles = els.showCircles.checked;
      schedule();
    });
    els.showOriginal.addEventListener('change', function () {
      state.showOriginal = els.showOriginal.checked;
      schedule();
    });

    els.presets.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var gen = PRESETS[btn.getAttribute('data-preset')];
        if (!gen) return;
        var shape = FW.prepareShape(gen(), SAMPLE_COUNT);
        if (shape) activateShape(shape);
      });
    });

    document.documentElement.addEventListener('themechange', function () { schedule(); });
    window.addEventListener('resize', resizeCanvas);
  }

  function init() {
    els.wheels.max = String(MAX_WHEELS);
    els.wheels.value = String(state.wheels);
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(resizeCanvas).observe(canvas);
    }
    bindEvents();
    resizeCanvas();
    syncControls();
    updateWheelUI();
    schedule();
  }

  init();
})();
