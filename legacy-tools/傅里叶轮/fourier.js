/* =====================================================
 * 傅里叶轮 — 数学核心（无 DOM 依赖，可在 Node 里测试）
 *
 * 约定：把画面看成复平面（x 向右、y 向下），笔迹上的点记作 z = x + iy。
 * 1. resampleClosed：把任意折线首尾相接，按弧长均匀重采样为 N 个点 z_n。
 * 2. fourierCoefficients：离散傅里叶变换
 *      c_k = (1/N) Σ z_n · e^(-i·2π·k·n/N)
 *    每个系数 c_k 就是一个圆轮：半径 |c_k|，t 从 0→1 时旋转 k 圈。
 * 3. evaluate：取振幅最大的前 M 个轮子，笔尖位置
 *      z(t) = Σ c_k · e^(i·2π·k·t)
 *    t 从 0→1 时，笔尖沿原笔迹方向走完一整圈。
 * ===================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FourierWheel = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TAU = Math.PI * 2;

  /** 把任意折线首尾相接，按弧长均匀重采样成 count 个点 */
  function resampleClosed(points, count) {
    if (!points || points.length < 2 || !(count >= 1)) return [];
    // 去掉连续重复（及非法）的点
    var pts = [];
    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      if (!p || !isFinite(p.x) || !isFinite(p.y)) continue;
      var last = pts[pts.length - 1];
      if (last && Math.abs(last.x - p.x) < 1e-9 && Math.abs(last.y - p.y) < 1e-9) continue;
      pts.push({ x: +p.x, y: +p.y });
    }
    // 首尾重叠时去掉末尾那个重复点
    if (pts.length > 2) {
      var a = pts[0], b = pts[pts.length - 1];
      if (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9) pts.pop();
    }
    var n = pts.length;
    if (n < 2) return [];

    var lens = new Array(n);
    var total = 0;
    for (var j = 0; j < n; j++) {
      var q = pts[(j + 1) % n];
      var len = Math.hypot(q.x - pts[j].x, q.y - pts[j].y);
      lens[j] = len;
      total += len;
    }
    if (!(total > 1e-9)) return [];

    var out = new Array(count);
    var seg = 0, acc = 0;
    for (var s = 0; s < count; s++) {
      var target = total * s / count;
      while (seg < n - 1 && acc + lens[seg] < target) {
        acc += lens[seg];
        seg++;
      }
      var t = lens[seg] > 0 ? (target - acc) / lens[seg] : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      var p0 = pts[seg], p1 = pts[(seg + 1) % n];
      out[s] = { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t };
    }
    return out;
  }

  /** 离散傅里叶变换，返回按振幅从大到小排序的系数 [{k, re, im, amp}] */
  function fourierCoefficients(xs, ys) {
    var N = xs.length;
    var half = N >> 1;
    var out = new Array(N);
    var idx = 0;
    for (var k = -half; k < half; k++) {
      var ang = -TAU * k / N;
      var wr = Math.cos(ang), wi = Math.sin(ang);
      var cr = 1, ci = 0, re = 0, im = 0;
      for (var n = 0; n < N; n++) {
        re += xs[n] * cr - ys[n] * ci;
        im += xs[n] * ci + ys[n] * cr;
        var nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
      re /= N; im /= N;
      out[idx++] = { k: k, re: re, im: im, amp: Math.hypot(re, im) };
    }
    out.sort(function (a, b) { return b.amp - a.amp; });
    return out;
  }

  /** 把原始折线整理成可直接播放的形状：闭合重采样 → 居中归一化 → 傅里叶系数 */
  function prepareShape(points, count) {
    var N = count || 256;
    var samples = resampleClosed(points, N);
    if (samples.length < 3) return null;
    var mx = 0, my = 0;
    for (var i = 0; i < N; i++) { mx += samples[i].x; my += samples[i].y; }
    mx /= N; my /= N;
    var maxR = 0;
    for (var j = 0; j < N; j++) {
      var r = Math.hypot(samples[j].x - mx, samples[j].y - my);
      if (r > maxR) maxR = r;
    }
    if (!(maxR > 1e-9)) return null;
    var xs = new Float64Array(N), ys = new Float64Array(N);
    var normalized = new Array(N);
    for (var m = 0; m < N; m++) {
      var nx = (samples[m].x - mx) / maxR;
      var ny = (samples[m].y - my) / maxR;
      xs[m] = nx; ys[m] = ny;
      normalized[m] = { x: nx, y: ny };
    }
    var coeffs = fourierCoefficients(xs, ys);
    var totalEnergy = 0;
    for (var c = 0; c < coeffs.length; c++) totalEnergy += coeffs[c].amp * coeffs[c].amp;
    return { count: N, samples: normalized, coeffs: coeffs, totalEnergy: totalEnergy };
  }

  /** 前 M 个轮子叠加出的笔尖位置 z(t)，t ∈ [0, 1] 为一整圈 */
  function evaluate(coeffs, wheels, t) {
    var x = 0, y = 0;
    var m = Math.min(wheels, coeffs.length);
    for (var i = 0; i < m; i++) {
      var c = coeffs[i];
      var a = TAU * c.k * t;
      var cs = Math.cos(a), sn = Math.sin(a);
      x += c.re * cs - c.im * sn;
      y += c.re * sn + c.im * cs;
    }
    return { x: x, y: y };
  }

  /** 前 M 个轮子覆盖的能量比例（0~1） */
  function coverage(coeffs, totalEnergy, wheels) {
    if (!(totalEnergy > 0)) return 1;
    var m = Math.min(wheels, coeffs.length);
    var used = 0;
    for (var i = 0; i < m; i++) used += coeffs[i].amp * coeffs[i].amp;
    var ratio = used / totalEnergy;
    return ratio > 1 ? 1 : ratio;
  }

  /**
   * 前 M 个轮子的笔尖轨迹与原笔迹（在 N 个采样点上）的最大偏差。
   * 形状已归一化到最大半径 1，所以返回值 0.02 表示偏差为半径的 2%。
   * 用等角步进的复数乘法代替逐点三角函数，256×256 也只做乘法。
   */
  function maxDeviation(shape, wheels) {
    var N = shape.samples.length;
    var m = Math.min(wheels, shape.coeffs.length);
    var ex = new Float64Array(N), ey = new Float64Array(N);
    for (var i = 0; i < m; i++) {
      var c = shape.coeffs[i];
      var step = TAU * c.k / N;
      var wr = Math.cos(step), wi = Math.sin(step);
      var cr = 1, ci = 0;
      for (var n = 0; n < N; n++) {
        ex[n] += c.re * cr - c.im * ci;
        ey[n] += c.re * ci + c.im * cr;
        var nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
    var maxSq = 0;
    for (var j = 0; j < N; j++) {
      var dx = shape.samples[j].x - ex[j];
      var dy = shape.samples[j].y - ey[j];
      var d = dx * dx + dy * dy;
      if (d > maxSq) maxSq = d;
    }
    return Math.sqrt(maxSq);
  }

  return {
    resampleClosed: resampleClosed,
    fourierCoefficients: fourierCoefficients,
    prepareShape: prepareShape,
    evaluate: evaluate,
    coverage: coverage,
    maxDeviation: maxDeviation
  };
});
