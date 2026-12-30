/* =====================================================
 * 电路画板 — 电路拓扑分析
 *
 * 这里是整个工具的地基：连通关系不存储，靠 wires 推导（union-find）。
 * 电路图 / 实物图都只是同一份拓扑的两种投影，所以互转天然无损。
 * ===================================================== */
(function (global) {
  'use strict';

  var Parts = global.CircuitParts;

  function pinKey(c, p) { return c + ':' + p; }

  /* =====================================================
   * 1. 推导网络（nets）
   * ===================================================== */

  function makeDSU() {
    var parent = {};
    function find(k) {
      if (parent[k] === undefined) { parent[k] = k; return k; }
      var root = k;
      while (parent[root] !== root) root = parent[root];
      while (parent[k] !== root) { var nx = parent[k]; parent[k] = root; k = nx; }
      return root;
    }
    function union(a, b) {
      var ra = find(a), rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    }
    return { find: find, union: union, keys: function () { return Object.keys(parent); } };
  }

  function computeNets(state) {
    var dsu = makeDSU();

    state.components.forEach(function (c) {
      Parts.get(c.part).pins.forEach(function (p) { dsu.find(pinKey(c.id, p.id)); });
    });

    state.wires.forEach(function (w) {
      var a = pinKey(w.a.c, w.a.p);
      var b = pinKey(w.b.c, w.b.p);
      if (dsu.keys().indexOf(a) < 0) dsu.find(a);
      if (dsu.keys().indexOf(b) < 0) dsu.find(b);
      dsu.union(a, b);
    });

    var groups = {};
    dsu.keys().forEach(function (k) {
      var r = dsu.find(k);
      (groups[r] = groups[r] || []).push(k);
    });

    var nets = Object.keys(groups).map(function (r) {
      var members = groups[r].slice().sort();
      return {
        id: members[0],
        members: members,
        comps: uniq(members.map(function (k) { return k.split(':')[0]; }))
      };
    });

    var byId = {};
    nets.forEach(function (n) { byId[n.id] = n; });

    var netOf = {};
    nets.forEach(function (n) {
      n.members.forEach(function (k) { netOf[k] = n; });
    });

    nets.forEach(function (n) {
      n.terminals = n.members.length;
      n.isDangling = n.terminals < 2;
    });

    return { nets: nets, netOf: netOf, byId: byId };
  }

  function uniq(arr) {
    var seen = {}, out = [];
    arr.forEach(function (x) { if (!seen[x]) { seen[x] = 1; out.push(x); } });
    return out;
  }

  function netOfPin(state, netInfo, compId, pinId) {
    var n = netInfo.netOf[pinKey(compId, pinId)];
    return n || null;
  }

  function compNets(state, netInfo, comp) {
    var def = Parts.get(comp.part);
    return def.pins.map(function (p) { return netOfPin(state, netInfo, comp.id, p.id); });
  }

  function compEndpoints(state, netInfo, comp) {
    var ns = compNets(state, netInfo, comp).filter(Boolean);
    if (ns.length < 2) return null;
    return [ns[0].id, ns[1].id];
  }

  function findSource(state) {
    for (var i = 0; i < state.components.length; i++) {
      var def = Parts.get(state.components[i].part);
      if (def.category === 'source') return state.components[i];
    }
    return null;
  }

  /* =====================================================
   * 2. 串并联结构归约（SP reduction）
   *
   * 每个归约块记录 { kind, u, v, children?, comp?, pinU?, pinV?, comps }，
   * u → v 表示块的方向（u 靠电源正极一侧，v 靠负极一侧）。
   * ===================================================== */

  function pairKey(a, b) { return a < b ? a + '|' + b : b + '|' + a; }

  function makeCompBlock(comp, netInfo) {
    var def = Parts.get(comp.part);
    if (!def.pins || def.pins.length < 2) return null;
    var p0 = def.pins[0].id, p1 = def.pins[1].id;
    var n0 = netOfPin(comp, netInfo, comp.id, p0);
    var n1 = netOfPin(comp, netInfo, comp.id, p1);
    if (!n0 || !n1 || n0.id === n1.id) return null;
    return {
      kind: 'comp', comp: comp.id, u: n0.id, v: n1.id,
      pinU: p0, pinV: p1, comps: [comp.id]
    };
  }

  /** 返回方向调整为 fromNet → toNet 的块副本 */
  function orientBlock(b, fromNet, toNet) {
    if (b.u === fromNet && b.v === toNet) return b;
    var u = fromNet, v = toNet;
    if (b.kind === 'comp') {
      return {
        kind: 'comp', comp: b.comp, u: u, v: v,
        pinU: b.pinV, pinV: b.pinU, comps: [b.comp]
      };
    }
    if (b.kind === 'series') {
      var kids = [];
      var rev = b.children.slice().reverse();
      var cur = fromNet;
      for (var i = 0; i < rev.length; i++) {
        var nextNet = rev[i].u;
        var ob = orientBlock(rev[i], cur, nextNet);
        kids.push(ob);
        cur = ob.v;
      }
      return { kind: 'series', u: fromNet, v: toNet, children: kids, comps: flatComps(kids) };
    }
    var pkids = b.children.map(function (ch) { return orientBlock(ch, fromNet, toNet); });
    return { kind: 'parallel', u: fromNet, v: toNet, children: pkids, comps: flatComps(pkids) };
  }

  function flatComps(kids) {
    var out = [];
    kids.forEach(function (k) { out = out.concat(k.comps); });
    return out;
  }

  function makeSeries(a, b) {
    var kids = [];
    [a, b].forEach(function (x) {
      if (x.kind === 'series') kids = kids.concat(x.children);
      else kids.push(x);
    });
    return {
      kind: 'series', u: a.u, v: b.v, children: kids, comps: flatComps(kids)
    };
  }

  function makeParallel(group, u, v) {
    var kids = group.map(function (g) { return orientBlock(g, u, v); });
    return { kind: 'parallel', u: u, v: v, children: kids, comps: flatComps(kids) };
  }

  function incidenceOf(blocks, S, T) {
    var inc = {};
    blocks.forEach(function (b) {
      if (b.u !== b.v) {
        (inc[b.u] = inc[b.u] || []).push(b);
        (inc[b.v] = inc[b.v] || []).push(b);
      }
    });
    Object.keys(inc).forEach(function (n) {
      inc[n] = inc[n].filter(function (b, i, arr) { return arr.indexOf(b) === i; });
    });
    void S; void T;
    return inc;
  }

  /** 在 blocks 上做一轮并联或串联归约；有改动返回新数组，否则返回 null */
  function reduceOnce(blocks, S, T) {
    // 并联归约：同一对端点（不分顺序）的块合成一组
    var groups = {};
    blocks.forEach(function (b) {
      var k = pairKey(b.u, b.v);
      (groups[k] = groups[k] || []).push(b);
    });
    var pKeys = Object.keys(groups).filter(function (k) { return groups[k].length > 1; });
    if (pKeys.length) {
      var pk = pKeys.sort()[0];
      var grp = groups[pk];
      var u = grp[0].u, v = grp[0].v;
      if (u > v) { u = grp[0].v; v = grp[0].u; }
      var merged = makeParallel(grp, u, v);
      return blocks.filter(function (b) { return grp.indexOf(b) < 0; }).concat([merged]);
    }

    // 串联归约：非 S/T 中间节点只挂 2 个不同块，且合并后不会变成自环
    var inc = incidenceOf(blocks, S, T);
    var verts = Object.keys(inc).filter(function (n) { return n !== S && n !== T; }).sort();
    for (var i = 0; i < verts.length; i++) {
      var v = verts[i];
      var list = inc[v];
      if (list.length !== 2) continue;
      var ba = list[0], bb = list[1];
      var ua = ba.u === v ? ba.v : ba.u;
      var ub = bb.u === v ? bb.v : bb.u;
      if (ua === ub || ua === v || ub === v) continue;
      var oa = orientBlock(ba, ua, v);
      var ob = orientBlock(bb, v, ub);
      var ms = makeSeries(oa, ob);
      return blocks.filter(function (b) { return b !== ba && b !== bb; }).concat([ms]);
    }
    return null;
  }

  function reduceFully(blocks, S, T) {
    var cur = blocks.slice(), guard = 0;
    var next;
    while ((next = reduceOnce(cur, S, T)) !== null && guard++ < 500) cur = next;
    return cur;
  }

  /** 剪掉挂在非端点叶节点上的死胡同支路（其元件稍后走兜底网格） */
  function pruneDanglingBlocks(blocks, S, T) {
    var cur = blocks.slice(), removed = [];
    var changed = true;
    while (changed) {
      changed = false;
      var inc = incidenceOf(cur, S, T);
      var leaf = Object.keys(inc).filter(function (n) {
        return n !== S && n !== T && inc[n].length === 1;
      })[0];
      if (leaf !== undefined) {
        var b = inc[leaf][0];
        cur = cur.filter(function (x) { return x !== b; });
        removed.push(b);
        changed = true;
      }
    }
    return { blocks: cur, removed: removed };
  }

  function countKind(node, kind) {
    if (!node) return 0;
    var n = node.kind === kind ? 1 : 0;
    (node.children || []).forEach(function (c) { n += countKind(c, kind); });
    return n;
  }

  function branchItems(parNode) {
    return parNode.children.map(function (ch) {
      return { comps: ch.comps.slice() };
    });
  }

  /** 从 SP 树根生成 UI 状态栏用的 steps：连续纯串联子块并为一段，并联块独立一步 */
  function stepsFromTree(root) {
    if (!root) return [];
    var out = [];
    var seqKids = root.kind === 'series' ? root.children : [root];
    var chain = null;
    function flushChain() {
      if (!chain) return;
      out.push({ from: chain.u, to: chain.v, kind: 'series', items: [{ comps: chain.comps.slice() }] });
      chain = null;
    }
    seqKids.forEach(function (b) {
      if (b.kind === 'parallel') {
        flushChain();
        out.push({ from: b.u, to: b.v, kind: 'parallel', items: branchItems(b) });
      } else if (!chain) {
        chain = { u: b.u, v: b.v, comps: b.comps.slice() };
      } else {
        chain.v = b.v;
        chain.comps = chain.comps.concat(b.comps);
      }
    });
    flushChain();
    return out;
  }

  /** 统计沿 u→v 纯串联叶子的元件顺序 */
  function leafChain(node) {
    if (node.kind === 'comp') return [node.comp];
    if (node.kind === 'series') {
      var out = [];
      node.children.forEach(function (c) { out = out.concat(leafChain(c)); });
      return out;
    }
    return node.comps.slice();
  }

  function hasPath(adj, from, to) {
    if (from === to) return false;
    var seen = {}, q = [from];
    seen[from] = 1;
    while (q.length) {
      var cur = q.shift();
      var edges = adj[cur] || [];
      for (var i = 0; i < edges.length; i++) {
        var nx = edges[i];
        if (nx === to) return true;
        if (!seen[nx]) { seen[nx] = 1; q.push(nx); }
      }
    }
    return false;
  }

  function analyze(state) {
    var netInfo = computeNets(state);
    var src = findSource(state);

    var result = {
      nets: netInfo.nets,
      netInfo: netInfo,
      source: src,
      nodes: [],
      steps: [],
      branches: null,
      issues: [],
      ok: false,
      closed: false,
      S: null,
      T: null,
      spTree: null,
      parallelCount: 0
    };

    result.issues = validate(state, netInfo);

    if (!src) {
      result.issues.unshift({ level: 'warn', msg: '电路中没有电源（电池组），无法按电源回路自动排布，已为你整齐摆放。' });
      return result;
    }

    var ep = compEndpoints(state, netInfo, src);
    if (!ep) {
      result.issues.unshift({ level: 'error', msg: '电池组没有接成通路。' });
      return result;
    }
    var S = ep[0], T = ep[1];
    result.S = S; result.T = T;

    var adj = {};
    state.components.forEach(function (c) {
      if (c.id === src.id) return;
      var def = Parts.get(c.part);
      if (!def.twoTerminal) return;
      var e = compEndpoints(state, netInfo, c);
      if (!e || e[0] === e[1]) return;
      (adj[e[0]] = adj[e[0]] || []).push(e[1]);
      (adj[e[1]] = adj[e[1]] || []).push(e[0]);
    });
    var closed = hasPath(adj, S, T);
    result.closed = closed;
    result.ok = closed;

    if (!closed) {
      result.issues.push({ level: 'warn', msg: '从电池正极到负极的回路尚未闭合，可先转换预览，补齐导线后再自动排布。' });
    }

    // 主电源之外的元件全部作为普通两端元件参与归约（含额外电池）
    var blocks = [];
    state.components.forEach(function (c) {
      if (c.id === src.id) return;
      var def = Parts.get(c.part);
      if (!def.twoTerminal) return;
      var b = makeCompBlock(c, netInfo);
      if (b) blocks.push(b);
    });

    // 交替归约与死胡同修剪：悬挂支路不阻塞主回路串联合并
    var cur = blocks, guard = 0, prevSig = '';
    while (guard++ < 50) {
      cur = reduceFully(cur, S, T);
      cur = pruneDanglingBlocks(cur, S, T).blocks;
      var sig = cur.map(function (b) {
        return pairKey(b.u, b.v) + '(' + b.comps.slice().sort().join(',') + ')';
      }).sort().join(';');
      if (sig === prevSig) break;
      prevSig = sig;
    }
    cur = reduceFully(cur, S, T);

    var mainCandidates = cur.filter(function (b) {
      return (b.u === S && b.v === T) || (b.u === T && b.v === S);
    }).sort(function (a, b) { return b.comps.length - a.comps.length; });

    var root = mainCandidates.length ? orientBlock(mainCandidates[0], S, T) : null;
    result.spTree = root;
    result.parallelCount = countKind(root, 'parallel');
    result.steps = stepsFromTree(root);
    result.branches = { parallelCount: result.parallelCount };
    result.nodes = [S].concat(root ? [root.v] : []);
    void leafChain;
    return result;
  }

  /* =====================================================
   * 3. 教学校验
   * ===================================================== */

  function validate(state, netInfo) {
    var issues = [];
    var defs = {};
    state.components.forEach(function (c) { defs[c.id] = c; });

    netInfo.nets.forEach(function (n) {
      if (n.terminals === 1) {
        var k = n.members[0].split(':');
        var c = defs[k[0]];
        var label = c ? Parts.get(c.part).name : '?';
        issues.push({ level: 'warn', msg: '「' + label + '」有一个接线柱悬空，没接入电路。' });
      }
    });

    state.components.forEach(function (c) {
      var def = Parts.get(c.part);
      if (!def.twoTerminal) return;
      var a = netOfPin(state, netInfo, c.id, def.pins[0].id);
      var b = netOfPin(state, netInfo, c.id, def.pins[1].id);
      if (a && b && a.id === b.id) {
        issues.push({ level: 'error', msg: '「' + def.name + '」的两个接线柱接到了同一个节点上（短路）。' });
      }
    });

    state.components.forEach(function (c) {
      var def = Parts.get(c.part);
      var e = compEndpoints(state, netInfo, c);
      if (!e) return;

      var parallels = 0;
      state.components.forEach(function (o) {
        if (o.id === c.id) return;
        var oe = compEndpoints(state, netInfo, o);
        if (!oe) return;
        if ((oe[0] === e[0] && oe[1] === e[1]) || (oe[0] === e[1] && oe[1] === e[0])) parallels++;
      });

      if (def.series && parallels > 0) {
        issues.push({ level: 'error', msg: '电流表必须串联使用，现在它和其它元件并联了。' });
      }
      if (def.parallel && parallels === 0) {
        issues.push({ level: 'error', msg: '电压表必须并联使用（接在被测元件两端），现在是串联。' });
      }
      if (def.parallel) {
        var src = findSource(state);
        if (src) {
          var se = compEndpoints(state, netInfo, src);
          if (se && ((se[0] === e[0] && se[1] === e[1]) || (se[0] === e[1] && se[1] === e[0]))) {
            issues.push({ level: 'error', msg: '电压表直接并在电池组两端会造成短路。' });
          }
        }
      }
    });

    if (state.components.length < 2) {
      issues.push({ level: 'warn', msg: '元件太少，还不是一个完整电路。' });
    }

    var seen = {}, out = [];
    issues.forEach(function (i) { if (!seen[i.msg]) { seen[i.msg] = 1; out.push(i); } });
    return out;
  }

  global.CircuitNet = {
    pinKey: pinKey,
    computeNets: computeNets,
    compNets: compNets,
    compEndpoints: compEndpoints,
    netOfPin: netOfPin,
    findSource: findSource,
    analyze: analyze,
    validate: validate,
    leafChain: leafChain,
    orientBlock: orientBlock
  };
})(window);
