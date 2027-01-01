/* 电路画板 — 串并联排布、原理图汇流排与实物独立接线 */
(function (global) {
  'use strict';

  var Parts = global.CircuitParts;
  var Net = global.CircuitNet;
  function wireColor(view) {
    return view === 'schematic' ? '#ffffff' : '#e53935';
  }

  const CFG = {
    schematic: { gap: 24, rowGap: 112, clear: 14, fillet: 3 },
    pictorial: { gap: 28, rowGap: 230, clear: 20, fillet: 18 }
  };

  // 从下往上放支路。短负载留在干路，电压表放在整个被测组上方。
  function measure(block, parts, physical, cfg) {
    if (block.kind === 'comp') {
      const part = parts[block.comp].part;
      const width = physical ? Parts.get(part).size.w + 80 : 128;
      return { block, width, rows:1, meter:part === 'voltmeter' };
    }
    const children = block.children.map(ch => measure(ch,parts,physical,cfg));
    const widths = children.map(ch => ch.width), rows = children.map(ch => ch.rows);
    const sum = arr => arr.reduce((a,b) => a+b,0);
    if (block.kind === 'series') {
      const gaps = children.map((ch,i) => !i ? 0 :
        !physical && ch.rows > 1 && children[i-1].rows > 1 ? 80 : cfg.gap);
      return { block, children, gaps, width:sum(widths)+sum(gaps), rows:Math.max(...rows) };
    }
    children.sort((a,b) => Number(!!a.meter)-Number(!!b.meter) ||
      a.rows-b.rows || a.width-b.width || a.block.comps[0].localeCompare(b.block.comps[0]));
    // 嵌套支路要为外层竖线留出独立的通道。
    const inset = children.some(ch => ch.rows > 1) ? (physical ? 56 : 36) : 0;
    return { block, children, width:Math.max(...widths)+2*inset, rows:sum(rows) };
  }

  // 每个电气节点对应一棵无环的线段树。导线只沿两引脚间的唯一路径绘制，
  // 因而连接顺序和冗余线不会改变汇流排，也不会让回线从支路中间穿过。
  function wiringTree() {
    const links = new Map();
    function link(a,b) {
      if (a.x === b.x && a.y === b.y) return;
      for (const [p,q] of [[a,b],[b,a]]) {
        const key = ptKey(p.x,p.y);
        if (!links.has(key)) links.set(key,[]);
        links.get(key).push(q);
      }
    }
    function path(a,b) {
      const start = ptKey(a.x,a.y), end = ptKey(b.x,b.y);
      const queue = [a], prev = new Map([[start,null]]);
      for (const p of queue) {
        const k = ptKey(p.x,p.y);
        if (k === end) {
          const points = [];
          for (let q = p; q; q = prev.get(ptKey(q.x,q.y))) points.push(q);
          return tidy(points.reverse());
        }
        for (const q of links.get(k) || []) {
          const key = ptKey(q.x,q.y);
          if (!prev.has(key)) { prev.set(key,p); queue.push(q); }
        }
      }
      return null;
    }
    return {link,path};
  }

  function layoutStructured(state, an, view) {
    const cfg = CFG[view], physical = view === 'pictorial';
    const positions = {}, tree = physical ? null : wiringTree();
    const byId = Object.fromEntries(state.components.map(c => [c.id,c]));
    an ||= Net.analyze(state);
    const root = an.spTree;
    const left = 96, x0 = left + 64;
    let bottom = 0;

    // 每个块返回基线上的两个端口。串联仅连接相邻端口，并联只连接各支路
    // 的真实端口高度，不能把竖线一直延长到嵌套子块的最高一行。
    function place(node, x, y) {
      const {block,width,children} = node;
      if (block.kind === 'comp') {
        const cx = x + width/2, inst = byId[block.comp];
        if (physical) {
          // 实物正柱在右，镜像排列，保留接线柱选择。
          const pin = Parts.pinFor(inst,block.pinU,view);
          const flip = pin.x < 0 && ['resistor','fuse'].includes(inst.part);
          positions[inst.id] = {x:2*x0 + main.width - cx, y:y+(flip ? pin.y : -pin.y), rot:flip ? 180 : 0};
        } else {
          positions[inst.id] = {x:cx, y, rot:block.pinU === 'a' ? 0 : 180};
        }
        return [{x:cx-Parts.PIN_DX,y},{x:cx+Parts.PIN_DX,y}];
      }
      if (block.kind === 'series') {
        let first, last;
        for (const [i,ch] of children.entries()) {
          x += node.gaps[i];
          const [a,b] = place(ch,x,y);
          if (last) tree?.link(last,a);
          else first = a;
          last = b;
          x += ch.width;
        }
        return [first,last];
      }
      const base = [{x,y},{x:x+width,y}];
      let prev = base;
      for (const ch of children) {
        const ports = place(ch,x+(width-ch.width)/2,y);
        const row = base.map(p => ({x:p.x,y}));
        for (let i=0; i<2; i++) {
          tree?.link(prev[i],row[i]);
          tree?.link(row[i],ports[i]);
        }
        prev = row;
        y -= ch.rows*cfg.rowGap;
      }
      return base;
    }

    const main = root && measure(root,byId,physical,cfg);
    if (main) {
      const y = (physical ? 160 : 88) + (main.rows-1)*cfg.rowGap;
      const [a,b] = place(main,x0,y);
      bottom = y + (physical ? 168 : 176);
      if (physical) {
        positions[an.source.id] = {x:x0+main.width/2,y:bottom,rot:0};
      } else {
        const cy = (y+bottom)/2, right = x0+main.width;
        positions[an.source.id] = {x:left,y:cy,rot:90};
        tree.link({x:left,y:cy-Parts.PIN_DX},{x:left,y});
        tree.link({x:left,y},a);
        tree.link(b,{x:right,y});
        tree.link({x:right,y},{x:right,y:bottom});
        tree.link({x:right,y:bottom},{x:left,y:bottom});
        tree.link({x:left,y:bottom},{x:left,y:cy+Parts.PIN_DX});
      }
    }

    // 未闭合、悬空或桥式部分按接线邻接顺序排，避免把无关元件插入同一组。
    const remaining = new Set(state.components.filter(c => !positions[c.id]).map(c => c.id));
    const adj = new Map(state.components.map(c => [c.id,[]]));
    for (const {a,b} of state.wires) {
      adj.get(a.c).push(b.c);
      adj.get(b.c).push(a.c);
    }
    const queue = Object.keys(positions), order = [];
    function enqueue(id) {
      if (remaining.delete(id)) { queue.push(id); order.push(id); }
    }
    if (an.source) enqueue(an.source.id);
    let i = 0;
    while (remaining.size) {
      if (i === queue.length) enqueue(remaining.values().next().value);
      adj.get(queue[i++]).forEach(enqueue);
    }
    const cols = Math.min(5,order.length);
    order.forEach((id,k) => {
      const row = Math.floor(k/cols), col = k%cols;
      const reverse = physical !== (row%2 === 1);
      positions[id] = {
        x:160 + (reverse ? cols-1-col : col)*(physical ? 328 : 152),
        y:bottom + (physical ? 208 : 120) + row*cfg.rowGap, rot:0
      };
    });
    const width = Math.max(560,...Object.values(positions).map(p => p.x+160));
    const height = Math.max(420,bottom+100,...Object.values(positions).map(p => p.y+160));
    return {positions,width,height,tree};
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
      // 立体线缆有外皮和阴影，避开仪表上方读数及其他器材下方标号。
      var extra = view === 'pictorial' && Math.abs(c.rot % 180) !== 90 ? 13 : 0;
      var above = Parts.get(c.part).category === 'meter' && !c.rot;
      return {
        id: c.id,
        x: b.x - cl, y: b.y - cl - (above ? extra : 0),
        w: b.w + cl * 2, h: b.h + cl * 2 + extra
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
    if (isHoriz(a,b)) {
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
    // 高度数接线柱的扇形引线可为斜线，按两个轴上的参数区间判断。
    let lo = 0, hi = 1;
    for (const axis of ['x','y']) {
      const delta = b[axis]-a[axis], size = axis === 'x' ? r.w : r.h;
      const t0 = (r[axis]+.5-a[axis])/delta, t1 = (r[axis]+size-.5-a[axis])/delta;
      lo = Math.max(lo,Math.min(t0,t1));
      hi = Math.min(hi,Math.max(t0,t1));
    }
    return lo < hi;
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
  function overlapLen(a,b,c,d,clearance = 1) {
    const horizontal = isHoriz(a,b);
    if (horizontal !== isHoriz(c,d)) return 0;
    if (!horizontal && (Math.abs(a.x-b.x) > .5 || Math.abs(c.x-d.x) > .5)) return 0;
    const axis = horizontal ? 'x' : 'y', normal = horizontal ? 'y' : 'x';
    if (Math.abs(a[normal]-c[normal]) > clearance) return 0;
    const start = Math.max(Math.min(a[axis],b[axis]),Math.min(c[axis],d[axis]));
    const end = Math.min(Math.max(a[axis],b[axis]),Math.max(c[axis],d[axis]));
    return Math.max(0,end-start);
  }

  /** 网格边常在交叉处截断，必须计入端点相碰 */
  function crossPoint(a, b, c, d) {
    var hA = isHoriz(a, b), hC = isHoriz(c, d);
    if (hA === hC || (!hC && Math.abs(c.x-d.x) > .5)) return null;
    var h0 = hA ? a : c, h1 = hA ? b : d;
    var v0 = hA ? c : a, v1 = hA ? d : b;
    var x = v0.x, y = h0.y;
    var minHx = Math.min(h0.x, h1.x), maxHx = Math.max(h0.x, h1.x);
    var minVy = Math.min(v0.y, v1.y), maxVy = Math.max(v0.y, v1.y);
    if (x >= minHx - .5 && x <= maxHx + .5 && y >= minVy - .5 && y <= maxVy + .5) return { x: x, y: y };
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

  function astarRoute(p0, p1, obstacles, xs, ys, netId, existing, opts) {
    xs = uniqueSorted(xs.concat([p0.x, p1.x]));
    ys = uniqueSorted(ys.concat([p0.y, p1.y]));
    var nx = xs.length, ny = ys.length;
    var si = nearestIdx(xs, p0.x), sj = nearestIdx(ys, p0.y);
    var gi = nearestIdx(xs, p1.x), gj = nearestIdx(ys, p1.y);

    var bendCost = opts.bendCost || 18;
    var crossCost = opts.crossCost || 110;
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
      // 首尾的引出段也参与转弯计费，能一次转弯就不走阶梯形折线。
      if (opts.physical) {
        const horizontal = dir <= 2;
        if (i0 === si && j0 === sj && horizontal !== opts.startH) cost += bendCost;
        if (i1 === gi && j1 === gj && horizontal !== opts.endH) cost += bendCost;
      }

      var key = Math.min(ax, bx) + ',' + Math.min(ay, by) + '|' + Math.max(ax, bx) + ',' + Math.max(ay, by);
      var rel = segScoreCache[key];
      if (!rel) {
        rel = { cross: 0, same: 0, diff: 0 };
        for (var e = 0; e < existing.length; e++) {
          var s = existing[e];
          const from = {x:s.x1,y:s.y1}, to = {x:s.x2,y:s.y2};
          const ov = overlapLen(a,b,from,to,opts.physical ? 11 : 1);
          if (!opts.physical && s.netId === netId) {
            rel.same += ov;
          } else {
            if (crossPoint(a,b,from,to)) rel.cross++;
            rel.diff += ov;
          }
        }
        segScoreCache[key] = rel;
      }
      cost += rel.cross * crossCost + rel.diff * 90 - Math.min(len * 0.7, rel.same * 0.6);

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
    var found = astarRoute(p0, p1, obstacles, xs, ys, '', [], { bendCost: 16, crossCost: 110 });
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
      var sign = (horiz ? s.x2-s.x1 : s.y2-s.y1) > 0 ? 1 : -1;
      (groups[key] ||= []).push({ c,a,b,netId:s.netId,horiz,id:s.id,sign });
    });

    var merged = [];
    Object.values(groups).forEach(list => {
      let cur;
      for (const item of list.sort((a,b) => a.a-b.a || a.b-b.b)) {
        if (!cur || item.a > cur.b + .5) {
          cur = { ...item, parts:[] };
          merged.push(cur);
        }
        cur.b = Math.max(cur.b,item.b);
        cur.parts.push(item);
      }
    });

    return merged.map(function (m) {
      return {
        axis: m.horiz ? 'H' : 'V',
        c: m.c, a: m.a, b: m.b, netId: m.netId,
        parts:m.parts, wireIds:[...new Set(m.parts.map(p => p.id))].sort(),
        x1: m.horiz ? m.a : m.c, y1: m.horiz ? m.c : m.a,
        x2: m.horiz ? m.b : m.c, y2: m.horiz ? m.c : m.b,
        d: ''
      };
    });
  }

  // 电路图只对异网跨线画桥，实物图对不同导线都画桥。
  function markBridges(segments,radius,physical) {
    for (const s of segments) {
      const hops = [];
      if (s.x1 === s.x2) {
        for (const t of segments) {
          if (t.y1 !== t.y2 || (physical ? s.id === t.id : s.netId === t.netId)) continue;
          if (s.x1 > Math.min(t.x1,t.x2)+1 && s.x1 < Math.max(t.x1,t.x2)-1 &&
              t.y1 > Math.min(s.y1,s.y2)+1 && t.y1 < Math.max(s.y1,s.y2)-1) hops.push(t.y1);
        }
      }
      s.hops = hops.sort((a,b) => a-b);
      s.d = orthoPath([{x:s.x1,y:s.y1},{x:s.x2,y:s.y2}],radius,[s.hops]);
    }
  }

  function junctionsOf(merged) {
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

  // 按同一段上实际重叠的导线切分。贡献的正负号由原始走线方向决定，
  // 因此同向汇流会相加，沿同一条路折返的部分会抵消。
  function buildRuns(merged, radius) {
    const ends = new Map(), pieces = [];
    function endpoint(netId, x, y) {
      const key = netId + '|' + fmt(x) + ',' + fmt(y);
      if (!ends.has(key)) ends.set(key, {key,x:fmt(x),y:fmt(y),edges:[]});
      return ends.get(key);
    }
    for (const s of merged) {
      const cuts = [...new Set(s.parts.flatMap(p => [fmt(p.a),fmt(p.b)]))].sort((a,b) => a-b);
      const point = v => s.axis === 'H' ? endpoint(s.netId,v,s.c) : endpoint(s.netId,s.c,v);
      for (let k = 1; k < cuts.length; k++) {
        const a = cuts[k-1], b = cuts[k];
        if (b-a < .05) continue;
        const covered = s.parts.filter(p => fmt(p.a) <= a && fmt(p.b) >= b);
        if (!covered.length) continue;
        const ids = [...new Set(covered.map(p => p.id))].sort();
        const edge = {
          start:point(a), end:point(b), parts:covered, ids, key:ids.join(','),
          hops:s.hops.filter(y => y > a && y < b)
        };
        edge.start.edges.push(edge);
        edge.end.edges.push(edge);
        pieces.push(edge);
      }
      delete s.parts;
    }

    // 在普通拐角保持路径连续，让材质、鼠标命中区和流向标记共用同一条曲线。
    const runs = [];
    function interior(p) {
      return p.edges.length === 2 && p.edges[0].key === p.edges[1].key;
    }
    function walk(edge, start) {
      const points = [start], hops = [], ids = edge.ids;
      const dir = edge.start === start ? 1 : -1;
      const contributions = edge.parts.map(p => ({id:p.id,sign:p.sign*dir}));
      let node = start;
      while (edge && !edge.used) {
        edge.used = true;
        node = edge.start === node ? edge.end : edge.start;
        points.push(node);
        hops.push(edge.hops);
        if (!interior(node)) break;
        edge = node.edges.find(e => !e.used);
      }
      const bridges = [];
      runs.push({
        start:start.key, end:node.key, wireIds:ids, contributions,
        d:orthoPath(points,radius,hops,bridges), bridges,
        reverse:orthoPath(points.reverse(),radius,hops.reverse())
      });
    }
    for (const e of pieces) {
      if (e.used) continue;
      if (!interior(e.start)) walk(e,e.start);
      else if (!interior(e.end)) walk(e,e.end);
    }
    for (const e of pieces) if (!e.used) walk(e,e.start);
    return runs;
  }

  function runCurrent(run, currents) {
    const i = run.contributions.reduce((sum,p) => sum + p.sign*currents[p.id],0);
    return Math.abs(i) < 1e-8 ? 0 : i;
  }


  // 电压表等零电流支线不打断干路动画。将同向、等流且无分流的相邻路径串起来，
  // 让箭头穿过节点时保持间距，整条动画路径总是按约定电流方向排列。
  function flowPaths(runs, currents) {
    const paths = [], links = new Map();
    function attach(key, path) {
      if (!links.has(key)) links.set(key,[]);
      links.get(key).push(path);
    }
    for (const r of runs) {
      const i = runCurrent(r,currents);
      if (!i) continue;
      const path = i > 0 ? {from:r.start,to:r.end,d:r.d,current:i}
        : {from:r.end,to:r.start,d:r.reverse,current:-i};
      attach(path.from,path);
      attach(path.to,path);
      paths.push(path);
    }
    for (const [key,pair] of links) {
      if (pair.length !== 2 || Math.abs(pair[0].current-pair[1].current) >= 1e-8) continue;
      const [a,b] = pair[0].to === key ? pair : [pair[1],pair[0]];
      if (a.to === key && b.from === key) { a.next = b; b.hasPrev = true; }
    }
    const result = [];
    function collect(p) {
      const {from,current} = p;
      let d = '', to;
      while (p && !p.used) {
        p.used = true;
        d += p.d;
        to = p.to;
        p = p.next;
      }
      result.push({from,to,d,current});
    }
    for (const p of paths) if (!p.hasPrev) collect(p);
    for (const p of paths) if (!p.used) collect(p);
    return result;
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

  // 分配柱帽上的出线方向。优先直连相邻的上下排，隔着其他器材时走外侧。
  function cableEnds(pending, byId, obs) {
    const groups = new Map(), boxes = new Map(obs.map(r => [r.id,r]));
    for (const wire of pending) {
      for (const side of ['a','b']) {
        const other = side === 'a' ? 'b' : 'a';
        const ref = wire.wire[side], key = Net.pinKey(ref.c,ref.p);
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push({wire,side,ref,from:wire['p'+side],to:wire['p'+other],target:wire.wire[other].c});
      }
    }
    for (const ends of groups.values()) {
      const {ref,from} = ends[0], c = byId[ref.c];
      const d = Parts.pinDir(c,ref.p,'pictorial'), box = boxes.get(c.id);
      const pin = Parts.pinFor(c,ref.p,'pictorial');
      const dirs = [d,{x:-d.y,y:d.x},{x:d.y,y:-d.x}];
      if (Parts.get(c.part).category === 'meter' || c.part === 'rheostat') {
        // 避开表盘、未选中的量程柱和变阻器同侧的另一根柱。
        if (!pin.x) dirs.length = 1;
        else dirs.splice(pin.x*pin.y > 0 ? 2 : 1,1);
      }
      const used = new Set(), fan = [];
      for (const end of ends) {
        const dx = end.to.x-from.x, dy = end.to.y-from.y;
        const across = d.x ? {x:from.x,y:end.to.y} : {x:end.to.x,y:from.y};
        const blocked = obs.some(r => r.id !== c.id && r.id !== end.target && segHits(from,across,r));
        const acrossSource = c.part === 'battery' && byId[end.target].part === 'voltmeter';
        const score = dir => (dx*dir.x+dy*dir.y)/Math.max(1,Math.hypot(dx,dy)) +
          (dir === d ? (blocked || acrossSource ? 2 : .42) : 0);
        const dir = dirs.filter(v => !used.has(v)).sort((a,b) => score(b)-score(a))[0];
        if (!dir || (used.has(d) && (score(dir) <= 0 || acrossSource))) fan.push(end);
        else { used.add(dir); setExit(end,dir,0); }
      }
      // 多根线朝同一侧时直接从柱帽扇出。偏移方向按器材朝向旋转。
      fan.forEach((end,i) => {
        const toward = Math.sign((end.to.y-from.y)*d.x-(end.to.x-from.x)*d.y) || 1;
        const sign = Parts.get(c.part).category === 'meter' ? toward : -toward;
        setExit(end,d,sign*(i+1)*16);
      });
      function setExit(end,dir,offset) {
        let reach = 4 + Math.abs(offset);
        if (offset) {
          // 多根引线挤在手动摆放的狭缝内时，限制扇出宽度。
          const distance = dir.x ? box.h : box.w;
          offset = Math.sign(offset)*Math.min(Math.abs(offset),distance/3);
          // 附近的器材可能占据外侧通道，优先在本机身边缘转弯。
          const edge = {x:dir.x > 0 ? box.x+box.w : box.x, y:dir.y > 0 ? box.y+box.h : box.y};
          for (const r of obs) {
            if (r === box) continue;
            const gap = dir.x ? (dir.x > 0 ? r.x-edge.x : edge.x-r.x-r.w)
                              : (dir.y > 0 ? r.y-edge.y : edge.y-r.y-r.h);
            if (gap > 0 && gap < reach+4 && (dir.x
              ? r.y < box.y+box.h && r.y+r.h > box.y : r.x < box.x+box.w && r.x+r.w > box.x)) {
              reach = Math.max(1,gap/2);
            }
          }
        }
        end.wire[end.side === 'a' ? 'startH' : 'endH'] = !!dir.x;
        end.wire['s'+end.side] = {
          x:dir.x ? (dir.x>0 ? box.x+box.w+reach : box.x-reach) : from.x-dir.y*offset,
          y:dir.y ? (dir.y>0 ? box.y+box.h+reach : box.y-reach) : from.y+dir.x*offset
        };
      }
    }
  }

  // 一根实物线对应一个独立的命中区和电流路径。即使电势相同，跨线也画桥。
  function cableBundle(byWire, segments, radius) {
    const runs = [];
    for (const s of segments) {
      s.wireIds = [s.id];
      (byWire[s.id].hops ||= []).push(s.hops);
    }
    for (const wire of Object.values(byWire)) {
      const {id,netId,pts,hops = []} = wire, bridges = [];
      const key = p => netId+'|'+fmt(p.x)+','+fmt(p.y);
      wire.d = orthoPath(pts,radius,hops,bridges);
      runs.push({
        start:key(pts[0]),end:key(pts[pts.length-1]),wireIds:[id],contributions:[{id,sign:1}],
        d:wire.d,bridges,reverse:orthoPath(pts.slice().reverse(),radius,hops.slice().reverse())
      });
    }
    return {byWire,segments,junctions:[],runs};
  }

  function routeAll(state, opts = {}) {
    const view = opts.view || 'schematic', physical = view === 'pictorial';
    const cfg = CFG[view], an = opts.analysis || Net.analyze(state);
    const byId = Object.fromEntries(state.components.map(c => [c.id,c]));
    const obs = obstaclesOf(state,cfg.clear,view);
    // 从坐标重建，刷新、分享和撤销后不依赖临时缓存。手动摆位仍自由绕障。
    const plan = !physical && an.spTree && layoutSchematic(state,an);
    const automatic = plan && state.components.every(c => {
      const p = plan.positions[c.id];
      return p.x === c.x && p.y === c.y && p.rot === (c.rot || 0);
    });
    const pending = [];
    for (const wire of state.wires) {
      const {a,b} = wire, ca = byId[a.c], cb = byId[b.c];
      if (!ca || !cb) continue;
      const pa = Parts.pinPos(ca,a.p,view), pb = Parts.pinPos(cb,b.p,view);
      const netId = an.netInfo.netOf[Net.pinKey(a.c,a.p)].id;
      const pts = automatic && plan.tree.path(pa,pb);
      pending.push({wire,pa,pb,netId,pts,length:Math.abs(pa.x-pb.x)+Math.abs(pa.y-pb.y)});
    }
    pending.sort((a,b) => Number(!!b.pts)-Number(!!a.pts) || a.length-b.length || a.wire.id.localeCompare(b.wire.id));
    if (physical) cableEnds(pending,byId,obs);
    const xs = [], ys = [], existing = [], byWire = {};
    for (const r of obs) {
      xs.push(r.x,r.x+r.w);
      ys.push(r.y,r.y+r.h);
      if (physical) {
        xs.push(r.x-18,r.x+r.w+18);
        ys.push(r.y-18,r.y+r.h+18);
      }
    }
    for (const p of pending) {
      if (p.pts) continue;
      for (const side of ['a','b']) {
        const ref = p.wire[side], c = byId[ref.c];
        const s = p['s'+side] || clearStub(c,ref.p,stub(c,ref.p,cfg.clear,view),obs,view);
        p['s'+side] = s;
        xs.push(s.x); ys.push(s.y);
        if (physical) {
          xs.push(s.x-16,s.x+16);
          ys.push(s.y-16,s.y+16);
        }
      }
    }
    for (const p of pending) {
      const {wire,netId,pa,pb,sa,sb} = p;
      let pts = p.pts;
      if (!pts) {
        const mid = astarRoute(sa,sb,obs,xs,ys,netId,existing,{
          bendCost:physical ? 32 : 20, crossCost:physical ? 300 : 420, physical, startH:p.startH, endH:p.endH
        }) || [sa,{x:sa.x,y:sb.y},sb];
        pts = tidy([pa,...mid,pb]);
      }
      for (let i=1; i<pts.length; i++) {
        existing.push({x1:pts[i-1].x,y1:pts[i-1].y,x2:pts[i].x,y2:pts[i].y,netId,id:wire.id});
      }
      byWire[wire.id] = {id:wire.id,wireId:wire.id,netId,pts,d:orthoPath(pts,cfg.fillet),color:wireColor(view)};
    }
    const segments = physical ? existing : buildMergedSegments(existing);
    markBridges(segments,cfg.fillet,physical);
    if (physical) return cableBundle(byWire,segments,cfg.fillet);
    const junctions = junctionsOf(segments);
    return {byWire,segments,junctions,runs:buildRuns(segments,cfg.fillet)};
  }

  function fmt(v) { return Math.round(v * 10) / 10; }

  function orthoPath(pts, r, hops = [], bridgePaths) {
    if (pts.length < 2) return '';
    const xy = p => fmt(p.x) + ' ' + fmt(p.y);
    let d = 'M' + xy(pts[0]), from = pts[0];
    // 上下两柱略微错位时用缓弯代替中间两个紧挨的小直角。
    if (r > 3 && pts.length === 4 && !hops.some(h => h.length)) {
      const [a,b,c,e] = pts;
      if (a.x === b.x && c.x === e.x && Math.abs(a.x-e.x) < 12 && (b.y-a.y)*(e.y-c.y) > 0) {
        return d+' C'+xy(b)+' '+xy(c)+' '+xy(e);
      }
    }
    function line(to, bridges) {
      if (bridges?.length) {
        const dir = Math.sign(to.y-from.y);
        let last = from.y;
        for (const y of dir > 0 ? bridges : bridges.slice().reverse()) {
          const size = fmt(Math.min(r > 3 ? 10 : 6, (y-last)*dir, (to.y-y)*dir));
          if (size < 1) continue;
          const arc = fmt(to.x)+' '+fmt(y-dir*size)+' A'+size+' '+size+' 0 0 '+(dir>0?1:0)+' '+fmt(to.x)+' '+fmt(y+dir*size);
          d += ' L'+arc;
          bridgePaths?.push('M'+arc);
          last = y+dir*size;
        }
      }
      d += ' L' + xy(to);
    }
    for (let i = 1; i < pts.length-1; i++) {
      const p = pts[i], a = pts[i-1], b = pts[i+1];
      const len = q => Math.hypot(p.x-q.x,p.y-q.y);
      const limit = list => list?.length ? Math.min(...list.map(y => Math.max(0,Math.abs(p.y-y)-10))) : r;
      const rr = Math.min(r,len(a)/2,len(b)/2,limit(hops[i-1]),limit(hops[i]));
      if (rr < 1) {
        line(p,hops[i-1]);
        from = p;
      } else {
        const toward = q => ({x:p.x+(q.x-p.x)*rr/len(q),y:p.y+(q.y-p.y)*rr/len(q)});
        line(toward(a),hops[i-1]);
        from = toward(b);
        d += ' Q'+xy(p)+' '+xy(from);
      }
    }
    line(pts[pts.length-1],hops[pts.length-2]);
    return d;
  }

  global.CircuitLayout = {
    layoutSchematic: layoutSchematic,
    layoutPictorial: layoutPictorial,
    routeAll: routeAll,
    flowPaths,
    runCurrent,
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
