/* =====================================================
 * 电路画板 — 自动布局与协同走线
 *
 * 实物图与电路图共用同一份拓扑与 SP 结构树，各自计算坐标；
 * 走线按电气网络（net）协同：同网优先共用干路和汇流排，异网避免交叉，
 * 避不开的交叉用半圆拱桥跨线区分。
 * ===================================================== */
(function (global) {
  'use strict';

  var Parts = global.CircuitParts;
  var Net = global.CircuitNet;
  var PIN = Parts.PIN_DX;      // 32
  var WIRE_COLOR = 'var(--wire-red)';
  var WIRE_HEX = '#e53935';
  var PAD = 48;

  var CFG = {
    schematic: { slotW: 124, stageGap: 64, rowGap: 132, junc: 42, clear: 14, railInset: 56, fillet: 3 },
    pictorial: { slotW: 240, stageGap: 52, rowGap: 236, junc: 40, clear: 20, railInset: 84, fillet: 18 }
  };

  function measureBlock(b, cfg) {
    if (!b) return { w: 0, rows: 1 };
    if (b.kind === 'comp') return { w: cfg.slotW, rows: 1 };
    if (b.kind === 'series') {
      var w = 0, rows = 1;
      b.children.forEach(function (ch, i) {
        var m = measureBlock(ch, cfg);
        w += m.w + (i ? cfg.stageGap : 0);
        rows = Math.max(rows, m.rows);
      });
      return { w: w, rows: rows };
    }
    var mw = 0, pr = 0;
    b.children.forEach(function (ch) {
      var m = measureBlock(ch, cfg);
      mw = Math.max(mw, m.w);
      pr += m.rows;
    });
    return { w: mw + cfg.junc * 2, rows: Math.max(1, pr) };
  }

  function placeInSpan(b, xL, xR, yTop, cfg, ctx) {
    if (!b) return;
    if (b.kind === 'comp') {
      var inst = ctx.byId[b.comp];
      var def = Parts.get(inst.part);
      var pids = def.pins.map(function (p) { return p.id; });
      // pinU 放在左侧（朝上游电源正极）：默认 a 在左，若 pinU 是 b 就旋转 180°
      var rot = b.pinU === pids[1] ? 180 : 0;
      ctx.positions[b.comp] = { x: Math.round((xL + xR) / 2), y: Math.round(yTop), rot: rot };
      return;
    }
    if (b.kind === 'series') {
      var ms = b.children.map(function (ch) { return measureBlock(ch, cfg); });
      var total = 0;
      ms.forEach(function (m, i) { total += m.w + (i ? cfg.stageGap : 0); });
      var cur = xL + Math.max(0, (xR - xL - total) / 2);
      b.children.forEach(function (ch, i) {
        placeInSpan(ch, cur, cur + ms[i].w, yTop, cfg, ctx);
        cur += ms[i].w + cfg.stageGap;
      });
      return;
    }
    // parallel：支路上下对齐到同一对左右汇流排
    var rowCursor = 0;
    b.children.forEach(function (ch) {
      var cm = measureBlock(ch, cfg);
      var chY = yTop + rowCursor * cfg.rowGap;
      placeInSpan(ch, xL + cfg.junc, xR - cfg.junc, chY, cfg, ctx);
      rowCursor += cm.rows;
    });
    var yEnd = yTop + (rowCursor - 1) * cfg.rowGap;
    if (rowCursor > 1) {
      ctx.buses.push({ netId: b.u, x1: xL, y1: yTop, x2: xL, y2: yEnd });
      ctx.buses.push({ netId: b.v, x1: xR, y1: yTop, x2: xR, y2: yEnd });
    }
  }

  function pinNetId(netInfo, compId, pinId) {
    var n = netInfo.netOf[Net.pinKey(compId, pinId)];
    return n ? n.id : null;
  }

  function addOuterBuses(state, an, positions, cfg, xLeft, xRight, yTop, yBottom, battCy, outerLoop) {
    if (!an || an.S == null || an.T == null) return [];
    var netInfo = an.netInfo;
    var sPinsX = [], tPinsX = [];
    state.components.forEach(function (c) {
      var p = positions[c.id] || c;
      var inst = { part: c.part, x: p.x, y: p.y, rot: p.rot || 0 };
      Parts.get(c.part).pins.forEach(function (pin) {
        var pp = Parts.pinPos(inst, pin.id);
        if (Math.abs(pp.y - yTop) < 1) {
          var nid = pinNetId(netInfo, c.id, pin.id);
          if (nid === an.S) sPinsX.push(pp.x);
          if (nid === an.T) tPinsX.push(pp.x);
        }
      });
    });
    var buses = [
      { netId: an.S, x1: xLeft, y1: yTop, x2: xLeft, y2: battCy - 20 }
    ];
    if (sPinsX.length) {
      buses.push({ netId: an.S, x1: xLeft, y1: yTop, x2: Math.min.apply(null, sPinsX), y2: yTop });
    }
    if (outerLoop) {
      buses.push({ netId: an.T, x1: xRight, y1: yTop, x2: xRight, y2: yBottom });
      buses.push({ netId: an.T, x1: xLeft, y1: yBottom, x2: xRight, y2: yBottom });
      if (tPinsX.length) {
        buses.push({ netId: an.T, x1: Math.max.apply(null, tPinsX), y1: yTop, x2: xRight, y2: yTop });
      }
    } else if (tPinsX.length) {
      // 实物图底部留一条清晰的负极回线通道
      buses.push({ netId: an.T, x1: xLeft, y1: yBottom, x2: Math.max.apply(null, tPinsX), y2: yBottom });
    }
    return buses;
  }

  function boundsOfPositions(state, positions, extraY) {
    var maxX = 0, maxY = 0;
    state.components.forEach(function (c) {
      var p = positions[c.id] || c;
      var b = Parts.bbox({ part: c.part, x: p.x, y: p.y, rot: p.rot || 0 });
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h + 24);
    });
    return { width: Math.max(560, maxX + PAD + 30), height: Math.max(420, maxY + PAD + (extraY || 0)) };
  }

  function layoutStructured(state, an, view) {
    if (!state.components.length) return { positions: {}, buses: [], width: 560, height: 420 };
    var cfg = CFG[view];
    var positions = {}, buses = [];
    var byId = {};
    state.components.forEach(function (c) { byId[c.id] = c; });
    var ctx = { positions: positions, buses: buses, byId: byId };

    var xLeft = PAD + 84, xRight = PAD + 640, yTop = PAD + 64, yBottom = PAD + 380, battCy = PAD + 220;
    var root = an && an.spTree;

    if (root && an.source) {
      var rm = measureBlock(root, cfg);
      var rootW = Math.max(rm.w, cfg.slotW + 80);
      var x0 = xLeft + cfg.railInset;
      var x1 = x0 + rootW;
      xRight = x1 + cfg.railInset;
      yTop = PAD + 64;
      var minLoopH = view === 'schematic' ? 260 : 340;
      var loopH = Math.max(minLoopH, (rm.rows - 1) * cfg.rowGap + (view === 'schematic' ? 130 : 180));
      yBottom = yTop + loopH;
      battCy = yTop + loopH / 2;
      positions[an.source.id] = { x: Math.round(xLeft), y: Math.round(battCy), rot: 90 };
      placeInSpan(root, x0, x1, yTop, cfg, ctx);
      if (view === 'pictorial') {
        // 实物的正极在右，主链从右向左。各器材保持正立，同排接线柱对齐。
        Object.keys(positions).forEach(function (id) {
          var p = positions[id], inst = byId[id];
          p.x = x0 + x1 - p.x;
          p.y -= Parts.pinFor(inst, 'a', view).y;
          p.rot = 0;
        });
        yBottom = yTop + (rm.rows - 1) * cfg.rowGap + 178;
        positions[an.source.id] = { x: Math.round((x0 + x1) / 2), y: yBottom, rot: 0 };
        buses = [];
      } else {
        buses = buses.concat(addOuterBuses(state, an, positions, cfg, xLeft, xRight, yTop, yBottom, battCy, true));
      }
    } else if (an && an.source && view === 'schematic') {
      // 回路未闭合但有主电源：电源仍放在左侧基准位，其余元件整齐排开
      positions[an.source.id] = { x: Math.round(xLeft), y: Math.round(yTop + 110), rot: 90 };
      yBottom = yTop + 250;
    }

    var placed = {};
    Object.keys(positions).forEach(function (k) { placed[k] = true; });

    // 剩余元件按共享节点的连通簇聚成一组，放进主回路下方的兜底网格
    var netInfo = an ? an.netInfo : Net.computeNets(state);
    var compNetMap = {};
    state.components.forEach(function (c) {
      if (placed[c.id]) return;
      compNetMap[c.id] = {};
      Parts.get(c.part).pins.forEach(function (pin) {
        var nid = pinNetId(netInfo, c.id, pin.id);
        if (nid) compNetMap[c.id][nid] = true;
      });
    });
    var remIds = Object.keys(compNetMap);
    var mainNets = {};
    Object.keys(positions).forEach(function (id) {
      var c = byId[id];
      if (!c) return;
      Parts.get(c.part).pins.forEach(function (pin) {
        var nid = pinNetId(netInfo, id, pin.id);
        if (nid) mainNets[nid] = true;
      });
    });
    remIds.sort(function (a, b) {
      var na = Object.keys(compNetMap[a]).some(function (n) { return mainNets[n]; }) ? 0 : 1;
      var nb = Object.keys(compNetMap[b]).some(function (n) { return mainNets[n]; }) ? 0 : 1;
      return na - nb || a.localeCompare(b);
    });

    var ordered = [], pool = remIds.slice();
    while (pool.length) {
      var seed = pool.shift();
      var cluster = [seed], q = [seed], local = {};
      local[seed] = true;
      while (q.length) {
        var cur = q.shift(), cn = compNetMap[cur] || {};
        pool.slice().forEach(function (other) {
          if (local[other]) return;
          var on = compNetMap[other] || {};
          if (Object.keys(cn).some(function (k) { return on[k]; })) {
            local[other] = true; cluster.push(other); q.push(other);
          }
        });
        pool = pool.filter(function (x) { return !local[x]; });
      }
      ordered = ordered.concat(cluster);
    }

    var cols = Math.min(4, Math.ceil(Math.sqrt(ordered.length)));
    var pitchX = view === 'schematic' ? 196 : 300;
    var pitchY = view === 'schematic' ? 138 : 210;
    var startX = root && an && an.source ? xLeft + 30 : xLeft + 40;
    var startY = root ? yBottom + 196 : yBottom + 70;
    ordered.forEach(function (id, i) {
      var row = Math.floor(i / cols), col = i % cols;
      positions[id] = {
        x: Math.round(startX + col * pitchX),
        y: Math.round(startY + row * pitchY),
        rot: 0
      };
    });

    var bnds = boundsOfPositions(state, positions, 0);
    return { positions: positions, buses: buses, width: bnds.width, height: bnds.height };
  }

  function layoutSchematic(state, an) {
    return layoutStructured(state, an, 'schematic');
  }

  function layoutPictorial(state, an) {
    return layoutStructured(state, an, 'pictorial');
  }

  /* =====================================================
   * 基础几何与障碍
   * ===================================================== */

  var CLEAR = 14;

  function obstaclesOf(state, clear, view) {
    var cl = clear == null ? CLEAR : clear;
    return state.components.map(function (c) {
      var b = Parts.bbox(c, view);
      return {
        id: c.id,
        x: b.x - cl, y: b.y - cl,
        w: b.w + cl * 2, h: b.h + cl * 2
      };
    });
  }

  function stub(inst, pinId, clear, view) {
    var p = Parts.pinPos(inst, pinId, view);
    var d = Parts.pinDir(inst, pinId, view);
    var cl = clear == null ? CLEAR : clear;
    var b = Parts.bbox(inst, view);
    var t = 0;
    if (d.x > 0) t = b.x + b.w - p.x;
    else if (d.x < 0) t = p.x - b.x;
    else if (d.y > 0) t = b.y + b.h - p.y;
    else if (d.y < 0) t = p.y - b.y;
    t = Math.max(0, t) + cl + 4;
    return { x: Math.round((p.x + d.x * t) * 100) / 100, y: Math.round((p.y + d.y * t) * 100) / 100 };
  }

  function segHits(a, b, r) {
    if (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - a.y) < 0.5) {
      if (Math.abs(a.x - b.x) < 0.01) return false;
      if (a.y <= r.y + 0.5 || a.y >= r.y + r.h - 0.5) return false;
      var x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x);
      return x1 > r.x + 0.5 && x0 < r.x + r.w - 0.5;
    }
    if (Math.abs(a.x - b.x) < 0.5) {
      if (a.x <= r.x + 0.5 || a.x >= r.x + r.w - 0.5) return false;
      var y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
      return y1 > r.y + 0.5 && y0 < r.y + r.h - 0.5;
    }
    return true;
  }

  function tidy(pts) {
    var out = [];
    pts.forEach(function (p) {
      var last = out[out.length - 1];
      if (!last || Math.abs(last.x - p.x) > 0.5 || Math.abs(last.y - p.y) > 0.5) {
        out.push({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 });
      }
    });
    for (var i = 1; i < out.length - 1;) {
      var a = out[i - 1], b = out[i], c = out[i + 1];
      var collinear = (Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5) ||
                      (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5);
      if (collinear) out.splice(i, 1); else i++;
    }
    return out;
  }

  /* ---------- 线段关系工具 ---------- */

  function isHoriz(a, b) { return Math.abs(a.y - b.y) < 0.5; }

  /** 两轴对齐共线线段的交集长度 */
  function overlapLen(a, b, c, d) {
    if (isHoriz(a, b) && isHoriz(c, d)) {
      if (Math.abs(a.y - c.y) > 1) return 0;
      return Math.max(0, Math.min(b.x, d.x) - Math.max(a.x, c.x));
    }
    if (!isHoriz(a, b) && !isHoriz(c, d)) {
      if (Math.abs(a.x - c.x) > 1) return 0;
      return Math.max(0, Math.min(b.y, d.y) - Math.max(a.y, c.y));
    }
    return 0;
  }

  /** 严格内部垂直交叉点（端点相接不算交叉） */
  function crossPoint(a, b, c, d) {
    var hA = isHoriz(a, b), hC = isHoriz(c, d);
    if (hA === hC) return null;
    var h0 = hA ? a : c, h1 = hA ? b : d;
    var v0 = hA ? c : a, v1 = hA ? d : b;
    var x = v0.x, y = h0.y;
    var minHx = Math.min(h0.x, h1.x), maxHx = Math.max(h0.x, h1.x);
    var minVy = Math.min(v0.y, v1.y), maxVy = Math.max(v0.y, v1.y);
    if (x > minHx + 1 && x < maxHx - 1 && y > minVy + 1 && y < maxVy - 1) return { x: x, y: y };
    return null;
  }

  /* =====================================================
   * Hanan 网格 A* 布线
   * ===================================================== */

  function uniqueSorted(vals) {
    vals = vals.map(function (v) { return Math.round(v * 10) / 10; }).sort(function (a, b) { return a - b; });
    var out = [];
    vals.forEach(function (v) {
      if (!out.length || Math.abs(v - out[out.length - 1]) > 0.5) out.push(v);
    });
    return out;
  }

  function nearestIdx(arr, v) {
    var lo = 0, hi = arr.length - 1;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (arr[mid] < v) lo = mid + 1; else hi = mid;
    }
    if (lo > 0 && Math.abs(arr[lo - 1] - v) < Math.abs(arr[lo] - v)) return lo - 1;
    return lo;
  }

  function MinHeap() {
    this.a = [];
  }
  MinHeap.prototype.push = function (item) {
    var a = this.a;
    a.push(item);
    var i = a.length - 1;
    while (i > 0) {
      var p = (i - 1) >> 1;
      if (a[p].f <= item.f) break;
      a[i] = a[p]; i = p;
    }
    a[i] = item;
  };
  MinHeap.prototype.pop = function () {
    var a = this.a;
    if (!a.length) return null;
    var top = a[0], last = a.pop();
    if (a.length) {
      var i = 0, n = a.length;
      while (true) {
        var l = i * 2 + 1, r = l + 1;
        if (l >= n) break;
        var m = (r < n && a[r].f < a[l].f) ? r : l;
        if (a[m].f >= last.f) break;
        a[i] = a[m]; i = m;
      }
      a[i] = last;
    }
    return top;
  };

  function astarRoute(p0, p1, obstacles, xs, ys, buses, netId, existing, opts) {
    xs = uniqueSorted(xs.concat([p0.x, p1.x]));
    ys = uniqueSorted(ys.concat([p0.y, p1.y]));
    var nx = xs.length, ny = ys.length;
    var si = nearestIdx(xs, p0.x), sj = nearestIdx(ys, p0.y);
    var gi = nearestIdx(xs, p1.x), gj = nearestIdx(ys, p1.y);

    var bendCost = opts.bendCost || 18;
    var crossCost = opts.crossCost || 110;
    var busList = (buses || []).filter(function (b) { return b.netId === netId; });
    var otherBuses = (buses || []).filter(function (b) { return b.netId !== netId; });

    // 预计算障碍相交（网格很小，直接算足够快）
    function blockedPoint(i, j) {
      var x = xs[i], y = ys[j];
      for (var k = 0; k < obstacles.length; k++) {
        var r = obstacles[k];
        if (x > r.x + 0.5 && x < r.x + r.w - 0.5 && y > r.y + 0.5 && y < r.y + r.h - 0.5) return true;
      }
      return false;
    }

    var segScoreCache = {};
    function segCost(i0, j0, i1, j1, dir, prevDir) {
      var ax = xs[i0], ay = ys[j0], bx = xs[i1], by = ys[j1];
      var len = Math.abs(bx - ax) + Math.abs(by - ay);
      var a = { x: ax, y: ay }, b = { x: bx, y: by };
      for (var k = 0; k < obstacles.length; k++) {
        if (segHits(a, b, obstacles[k])) return Infinity;
      }
      var cost = len + (prevDir && prevDir !== dir ? bendCost : 0);

      var key = Math.min(ax, bx) + ',' + Math.min(ay, by) + '|' + Math.max(ax, bx) + ',' + Math.max(ay, by);
      var rel = segScoreCache[key];
      if (!rel) {
        rel = { cross: 0, same: 0, diff: 0 };
        for (var e = 0; e < existing.length; e++) {
          var s = existing[e];
          var cp = crossPoint(a, b, { x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 });
          var ov = overlapLen(a, b, { x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 });
          if (s.netId === netId) {
            rel.same += ov;
          } else {
            if (cp) rel.cross++;
            rel.diff += ov;
          }
        }
        segScoreCache[key] = rel;
      }
      cost += rel.cross * crossCost + rel.diff * 90 - Math.min(len * 0.7, rel.same * 0.6);

      // 汇流通道：同网给强折扣，异网轻微排斥
      var busBonus = 0, otherBus = 0;
      for (var u = 0; u < busList.length; u++) {
        var bb = busList[u];
        busBonus += overlapLen(a, b, { x: bb.x1, y: bb.y1 }, { x: bb.x2, y: bb.y2 });
      }
      for (var v = 0; v < otherBuses.length; v++) {
        var ob = otherBuses[v];
        otherBus += overlapLen(a, b, { x: ob.x1, y: ob.y1 }, { x: ob.x2, y: ob.y2 });
      }
      cost -= Math.min(len * 0.8, busBonus * 0.8);
      cost += otherBus * 2;
      return Math.max(len * 0.08, cost);
    }

    // 方向编码：1← 2→ 3↑ 4↓，索引 = ((i*ny + j)*5 + d)
    var N = nx * ny * 5;
    var g = new Float64Array(N);
    var prev = new Int32Array(N);
    var closed = new Uint8Array(N);
    for (var z = 0; z < N; z++) { g[z] = Infinity; prev[z] = -1; }

    function idx(i, j, d) { return (i * ny + j) * 5 + d; }
    function decDir(d) { return d; }

    var startId = idx(si, sj, 0);
    g[startId] = 0;
    var heap = new MinHeap();
    heap.push({ id: startId, f: Math.abs(p0.x - p1.x) + Math.abs(p0.y - p1.y) });
    var dirs = [[0, 0, 0], [-1, 0, 1], [1, 0, 2], [0, -1, 3], [0, 1, 4]];

    var goalFound = -1, iter = 0;
    while (heap.a.length && iter++ < 60000) {
      var cur = heap.pop();
      var cid = cur.id;
      if (closed[cid]) continue;
      closed[cid] = 1;
      var d = cid % 5, rem = (cid - d) / 5;
      var j = rem % ny, i = (rem - j) / ny;
      if (i === gi && j === gj) { goalFound = cid; break; }

      for (var k = 1; k < dirs.length; k++) {
        var ni = i + dirs[k][0], nj = j + dirs[k][1], nd = dirs[k][2];
        if (ni < 0 || ni >= nx || nj < 0 || nj >= ny) continue;
        if (blockedPoint(ni, nj)) continue;
        var step = segCost(i, j, ni, nj, nd, d === 0 ? nd : decDir(d));
        if (!isFinite(step)) continue;
        var nid = idx(ni, nj, nd);
        if (closed[nid]) continue;
        var ng = g[cid] + step;
        if (ng < g[nid] - 1e-6) {
          g[nid] = ng;
          prev[nid] = cid;
          var h = Math.abs(xs[ni] - xs[gi]) + Math.abs(ys[nj] - ys[gj]);
          heap.push({ id: nid, f: ng + h });
        }
      }
    }

    if (goalFound < 0) return null;
    var raw = [];
    var node = goalFound;
    while (node !== -1) {
      var dd = node % 5, r = (node - dd) / 5, jj = r % ny, ii = (r - jj) / ny;
      raw.push({ x: xs[ii], y: ys[jj] });
      node = prev[node];
    }
    raw.reverse();
    if (!raw.length || Math.abs(raw[0].x - p0.x) > 0.5 || Math.abs(raw[0].y - p0.y) > 0.5) raw.unshift({ x: p0.x, y: p0.y });
    var lastP = raw[raw.length - 1];
    if (!lastP || Math.abs(lastP.x - p1.x) > 0.5 || Math.abs(lastP.y - p1.y) > 0.5) raw.push({ x: p1.x, y: p1.y });
    return tidy(raw);
  }

  /** 单根走线兼容接口 */
  function routeWire(p0, p1, obstacles) {
    if (Math.abs(p0.y - p1.y) < 0.5 || Math.abs(p0.x - p1.x) < 0.5) {
      var directHits = 0;
      for (var k = 0; k < obstacles.length; k++) if (segHits(p0, p1, obstacles[k])) directHits++;
      if (!directHits) return [{ x: p0.x, y: p0.y }, { x: p1.x, y: p1.y }];
    }
    var xs = [], ys = [];
    obstacles.forEach(function (r) {
      xs.push(r.x, r.x + r.w, r.x - 6, r.x + r.w + 6);
      ys.push(r.y, r.y + r.h, r.y - 6, r.y + r.h + 6);
    });
    var found = astarRoute(p0, p1, obstacles, xs, ys, [], '', [], { bendCost: 16, crossCost: 110 });
    return found || [{ x: p0.x, y: p0.y }, { x: p0.x, y: p1.y }, { x: p1.x, y: p1.y }];
  }

  /* =====================================================
   * 合并同网共线段 + 拱桥跨线 + 分支节点圆点
   * ===================================================== */

  function ptKey(x, y) { return Math.round(x * 2) + ',' + Math.round(y * 2); }

  function buildMergedSegments(allSegs) {
    var groups = {};
    allSegs.forEach(function (s) {
      if (Math.abs(s.x1 - s.x2) < 0.5 && Math.abs(s.y1 - s.y2) < 0.5) return;
      var horiz = Math.abs(s.y1 - s.y2) < 0.5;
      var c = horiz ? Math.round(s.y1 * 10) / 10 : Math.round(s.x1 * 10) / 10;
      var a = horiz ? Math.min(s.x1, s.x2) : Math.min(s.y1, s.y2);
      var b = horiz ? Math.max(s.x1, s.x2) : Math.max(s.y1, s.y2);
      var key = s.netId + '|' + (horiz ? 'H' : 'V') + '|' + c;
      (groups[key] = groups[key] || []).push({ c: c, a: a, b: b, netId: s.netId, horiz: horiz, wmap: {} });
      var g = groups[key];
      var item = g[g.length - 1];
      (s.wireIds || []).forEach(function (id) { item.wmap[id] = true; });
    });

    var merged = [];
    Object.keys(groups).forEach(function (k) {
      var list = groups[k].sort(function (a, b) { return a.a - b.a || a.b - b.b; });
      var cur = null;
      list.forEach(function (it) {
        if (!cur) { cur = { c: it.c, a: it.a, b: it.b, netId: it.netId, horiz: it.horiz, wmap: Object.assign({}, it.wmap) }; return; }
        if (it.a <= cur.b + 0.5) {
          cur.b = Math.max(cur.b, it.b);
          Object.keys(it.wmap).forEach(function (id) { cur.wmap[id] = true; });
        } else {
          merged.push(cur);
          cur = { c: it.c, a: it.a, b: it.b, netId: it.netId, horiz: it.horiz, wmap: Object.assign({}, it.wmap) };
        }
      });
      if (cur) merged.push(cur);
    });

    return merged.map(function (m) {
      return {
        axis: m.horiz ? 'H' : 'V',
        c: m.c, a: m.a, b: m.b, netId: m.netId,
        wireIds: Object.keys(m.wmap).sort(),
        x1: m.horiz ? m.a : m.c, y1: m.horiz ? m.c : m.a,
        x2: m.horiz ? m.b : m.c, y2: m.horiz ? m.c : m.b,
        d: ''
      };
    });
  }

  function finishSegments(merged, fillet) {
    // 异网交叉：在竖段上画半圆拱桥跨过去
    var hopsBySeg = {};
    for (var i = 0; i < merged.length; i++) {
      var s = merged[i];
      if (s.axis !== 'V') continue;
      var hops = [];
      for (var j = 0; j < merged.length; j++) {
        var t = merged[j];
        if (t.axis !== 'H' || t.netId === s.netId) continue;
        if (t.c > s.a + 1 && t.c < s.b - 1 && s.c > t.a + 1 && s.c < t.b - 1) hops.push(t.c);
      }
      if (hops.length) hopsBySeg[i] = hops.sort(function (a, b) { return a - b; });
    }

    merged.forEach(function (s, idx) {
      var r = 6;
      if (s.axis === 'V' && hopsBySeg[idx]) {
        var d = 'M' + fmt(s.c) + ' ' + fmt(s.a);
        hopsBySeg[idx].forEach(function (cy) {
          d += ' L' + fmt(s.c) + ' ' + fmt(cy - r) + ' A' + r + ' ' + r + ' 0 0 1 ' + fmt(s.c) + ' ' + fmt(cy + r);
        });
        d += ' L' + fmt(s.c) + ' ' + fmt(s.b);
        s.d = d;
      } else {
        s.d = 'M' + fmt(s.x1) + ' ' + fmt(s.y1) + ' L' + fmt(s.x2) + ' ' + fmt(s.y2);
      }
    });

    // 分支节点：从该点出发的同网方向射线 ≥ 3（排除普通拐角和直通线）
    var cand = {};
    merged.forEach(function (s) {
      cand[ptKey(s.x1, s.y1)] = { x: s.x1, y: s.y1 };
      cand[ptKey(s.x2, s.y2)] = { x: s.x2, y: s.y2 };
    });
    for (var a = 0; a < merged.length; a++) {
      for (var b = a + 1; b < merged.length; b++) {
        var sa = merged[a], sb = merged[b];
        if (sa.netId !== sb.netId || sa.axis === sb.axis) continue;
        var h = sa.axis === 'H' ? sa : sb, v = sa.axis === 'V' ? sa : sb;
        if (v.c > h.a + 0.5 && v.c < h.b - 0.5 && h.c > v.a + 0.5 && h.c < v.b - 0.5) {
          cand[ptKey(v.c, h.c)] = { x: v.c, y: h.c };
        }
      }
    }

    var byNet = {};
    merged.forEach(function (s) { (byNet[s.netId] = byNet[s.netId] || []).push(s); });

    var junctions = [];
    Object.keys(cand).forEach(function (k) {
      var p = cand[k];
      // 找到该点所属 net（同一点若有多个 net，各自判断）
      var netsHere = {};
      merged.forEach(function (s) {
        if (s.axis === 'H' && Math.abs(s.c - p.y) < 0.6 && p.x >= s.a - 0.5 && p.x <= s.b + 0.5) netsHere[s.netId] = true;
        if (s.axis === 'V' && Math.abs(s.c - p.x) < 0.6 && p.y >= s.a - 0.5 && p.y <= s.b + 0.5) netsHere[s.netId] = true;
      });
      Object.keys(netsHere).forEach(function (nid) {
        var segs = byNet[nid] || [];
        var l = false, r = false, u = false, dn = false;
        segs.forEach(function (s) {
          if (s.axis === 'H' && Math.abs(s.c - p.y) < 0.6) {
            if (s.b > p.x + 1 && s.a <= p.x + 1) r = true;
            if (s.a < p.x - 1 && s.b >= p.x - 1) l = true;
          }
          if (s.axis === 'V' && Math.abs(s.c - p.x) < 0.6) {
            if (s.b > p.y + 1 && s.a <= p.y + 1) dn = true;
            if (s.a < p.y - 1 && s.b >= p.y - 1) u = true;
          }
        });
        var dirs = (l ? 1 : 0) + (r ? 1 : 0) + (u ? 1 : 0) + (dn ? 1 : 0);
        if (dirs >= 3) junctions.push({ x: p.x, y: p.y, netId: nid });
      });
    });

    return junctions;
  }

  function clearStub(inst, pinId, s, obs, view) {
    var d = Parts.pinDir(inst, pinId, view);
    for (var step = 0; step < 20; step++) {
      var hit = false;
      for (var k = 0; k < obs.length; k++) {
        var r = obs[k];
        if (s.x > r.x + 0.5 && s.x < r.x + r.w - 0.5 && s.y > r.y + 0.5 && s.y < r.y + r.h - 0.5) { hit = true; break; }
      }
      if (!hit) return s;
      s = { x: s.x + d.x * 8, y: s.y + d.y * 8 };
    }
    return s;
  }

  function routeAll(state, opts) {
    opts = opts || {};
    var view = opts.view || 'schematic';
    var cfg = CFG[view] || CFG.schematic;
    var netInfo = opts.netInfo || Net.computeNets(state);
    var byId = {};
    state.components.forEach(function (c) { byId[c.id] = c; });
    var obs = obstaclesOf(state, cfg.clear, view);
    var buses = opts.buses || [];
    var fillet = cfg.fillet;

    var xs = [], ys = [];
    obs.forEach(function (r) {
      xs.push(r.x, r.x + r.w);
      ys.push(r.y, r.y + r.h);
    });
    buses.forEach(function (b) {
      xs.push(b.x1, b.x2, b.x1 - 10, b.x1 + 10);
      ys.push(b.y1, b.y2, b.y1 - 10, b.y1 + 10);
    });

    var pending = [];
    state.wires.forEach(function (w, order) {
      var ca = byId[w.a.c], cb = byId[w.b.c];
      if (!ca || !cb) return;
      var pa = Parts.pinPos(ca, w.a.p, view), pb = Parts.pinPos(cb, w.b.p, view);
      var sa = clearStub(ca, w.a.p, stub(ca, w.a.p, cfg.clear, view), obs, view);
      var sb = clearStub(cb, w.b.p, stub(cb, w.b.p, cfg.clear, view), obs, view);
      var net = netInfo.netOf[Net.pinKey(w.a.c, w.a.p)];
      var netId = net ? net.id : ('unknown:' + w.id);
      xs.push(sa.x, sb.x); ys.push(sa.y, sb.y);
      pending.push({ wire: w, order: order, pa: pa, pb: pb, sa: sa, sb: sb, netId: netId });
    });

    // 主回路里较短的局部连线先走，长跨线后走以利用既有干路
    pending.sort(function (a, b) {
      var la = Math.abs(a.pa.x - a.pb.x) + Math.abs(a.pa.y - a.pb.y);
      var lb = Math.abs(b.pa.x - b.pb.x) + Math.abs(b.pa.y - b.pb.y);
      return la - lb || a.order - b.order;
    });

    var existing = [];
    var byWire = {};
    pending.forEach(function (p) {
      var mid = astarRoute(p.sa, p.sb, obs, xs, ys, buses, p.netId, existing, {
        bendCost: view === 'pictorial' ? 12 : 20,
        crossCost: view === 'pictorial' ? 360 : 420
      });
      if (!mid) {
        mid = [{ x: p.sa.x, y: p.sa.y }, { x: p.sa.x, y: p.sb.y }, { x: p.sb.x, y: p.sb.y }];
      }
      var pts = tidy([p.pa].concat(mid, [p.pb]));
      for (var i = 0; i < pts.length - 1; i++) {
        existing.push({ x1: pts[i].x, y1: pts[i].y, x2: pts[i + 1].x, y2: pts[i + 1].y, netId: p.netId });
      }
      byWire[p.wire.id] = {
        id: p.wire.id, wireId: p.wire.id, netId: p.netId, pts: pts,
        d: orthoPath(pts, fillet), color: WIRE_COLOR
      };
    });

    var rawSegs = [];
    pending.forEach(function (p) {
      var r = byWire[p.wire.id];
      if (!r) return;
      for (var i = 0; i < r.pts.length - 1; i++) {
        rawSegs.push({
          x1: r.pts[i].x, y1: r.pts[i].y,
          x2: r.pts[i + 1].x, y2: r.pts[i + 1].y,
          netId: r.netId, wireIds: [p.wire.id]
        });
      }
    });
    var merged = buildMergedSegments(rawSegs);
    var junctions = finishSegments(merged, fillet);

    return { byWire: byWire, segments: merged, junctions: junctions };
  }

  function fmt(v) { return Math.round(v * 10) / 10; }

  function orthoPath(pts, r) {
    if (pts.length < 2) return '';
    var d = 'M' + fmt(pts[0].x) + ' ' + fmt(pts[0].y);
    for (var i = 1; i < pts.length - 1; i++) {
      var p = pts[i], a = pts[i - 1], b = pts[i + 1];
      var inLen = Math.abs(p.x - a.x) + Math.abs(p.y - a.y);
      var outLen = Math.abs(b.x - p.x) + Math.abs(b.y - p.y);
      if (inLen < 0.01 || outLen < 0.01) continue;
      var rr = Math.min(r, inLen / 2, outLen / 2);
      if (rr < 1) { d += ' L' + fmt(p.x) + ' ' + fmt(p.y); continue; }
      var s = { x: p.x + (a.x - p.x) / inLen * rr, y: p.y + (a.y - p.y) / inLen * rr };
      var e = { x: p.x + (b.x - p.x) / outLen * rr, y: p.y + (b.y - p.y) / outLen * rr };
      d += ' L' + fmt(s.x) + ' ' + fmt(s.y) +
           ' Q' + fmt(p.x) + ' ' + fmt(p.y) + ' ' + fmt(e.x) + ' ' + fmt(e.y);
    }
    var last = pts[pts.length - 1];
    return d + ' L' + fmt(last.x) + ' ' + fmt(last.y);
  }

  /* ---------- 颜色 ---------- */

  function wireColor() {
    return WIRE_COLOR;
  }

  global.CircuitLayout = {
    WIRE_COLOR: WIRE_COLOR,
    WIRE_HEX: WIRE_HEX,
    layoutSchematic: layoutSchematic,
    layoutPictorial: layoutPictorial,
    routeAll: routeAll,
    routeWire: routeWire,
    orthoPath: orthoPath,
    obstaclesOf: obstaclesOf,
    stub: stub,
    segHits: segHits,
    segOverlapLen: overlapLen,
    wireColor: wireColor,
    resetCache: function () {},
    ROW_GAP: CFG.schematic.rowGap
  };
})(window);
