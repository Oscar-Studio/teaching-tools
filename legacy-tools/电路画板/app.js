/* =====================================================
 * 电路画板 — 编辑器主程序
 *
 * 与其它教学工具一致：单页、零运行时依赖、SVG 渲染。
 * 状态只有一份 { components, wires }，两种视图都是它的投影。
 * ===================================================== */
(function () {
  'use strict';

  var Parts = window.CircuitParts;
  var Net = window.CircuitNet;
  var Layout = window.CircuitLayout;

  var STORE_KEY = 'circuit-board-v1';

  /* =====================================================
   * 状态
   * ===================================================== */
  var state = {
    view: 'pictorial',        // 'pictorial' 实物图 | 'schematic' 电路图
    components: [],
    wires: [],
    autoLayout: true,
    viewPos: { pictorial: {}, schematic: {} },
    laidOut: { pictorial: false, schematic: false },
    seq: 1
  };

  var viewBuses = { pictorial: null, schematic: null };

  var ui = {
    sel: null,               // 选中的元件 id
    selWire: null,           // 选中的导线 id（与 sel 互斥）
    selWireAt: null,         // 选中导线时记下的点选位置（世界坐标），决定删除按钮贴在哪段线上
    pendingPin: null,        // 连线中：起点 {c, p}
    selWireGroup: null,      // 当前合并段包含的导线 id 列表
    drag: null,              // 拖拽中
    pan: null,               // 平移中
    scale: 1,
    tx: 0,
    ty: 0
  };

  var history = [], future = [];

  /* commit() 一律在「改完之后」才被调用，当场 snapshot() 拿到的是改动后的状态，
     直接压栈的话每次撤销弹回来的都是当前状态 —— 按一下 ⌘Z 什么都不会发生。
     prev 记着上一次 commit 结束时的快照，对下一次改动而言正好就是「改动前」。
     （这条是原实现就有的毛病，一直没暴露是因为没有别的删除入口。） */
  var prev = null;

  /* =====================================================
   * 工具函数
   * ===================================================== */
  var NS = 'http://www.w3.org/2000/svg';
  var $ = function (s) { return document.querySelector(s); };

  function el(tag, attrs) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
    return e;
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function uid(prefix) { return prefix + (state.seq++); }
  function byId(id) {
    return state.components.filter(function (c) { return c.id === id; })[0] || null;
  }

  /* =====================================================
   * 撤销 / 重做
   * ===================================================== */
  function validView(v) { return v === 'schematic' ? 'schematic' : 'pictorial'; }

  function snapshot() {
    return JSON.stringify({
      components: state.components, wires: state.wires,
      view: state.view, autoLayout: state.autoLayout, seq: state.seq,
      viewPos: state.viewPos, laidOut: state.laidOut
    });
  }
  function restore(json) {
    var d = JSON.parse(json);
    state.components = d.components;
    state.wires = d.wires;
    state.view = validView(d.view);
    state.autoLayout = d.autoLayout !== false;
    state.seq = d.seq || 1;
    if (d.viewPos && d.laidOut) {
      state.viewPos = { pictorial: d.viewPos.pictorial || {}, schematic: d.viewPos.schematic || {} };
      state.laidOut = { pictorial: !!d.laidOut.pictorial, schematic: !!d.laidOut.schematic };
    } else {
      state.viewPos = { pictorial: {}, schematic: {} };
      state.laidOut = { pictorial: false, schematic: false };
    }
    viewBuses = { pictorial: null, schematic: null };
    invalidate();
  }
  function commit(label) {
    history.push(prev);
    if (history.length > 80) history.shift();
    future.length = 0;
    prev = snapshot();
    save();
    render();
    void label;
  }
  function undo() {
    if (!history.length) return;
    future.push(snapshot());
    restore(history.pop());
    prev = snapshot();
    save(); renderViewBtns(); render();
  }
  function redo() {
    if (!future.length) return;
    history.push(prev);
    restore(future.pop());
    prev = snapshot();
    save(); renderViewBtns(); render();
  }

  /* =====================================================
   * 持久化
   * ===================================================== */
  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        components: state.components, wires: state.wires,
        view: state.view, autoLayout: state.autoLayout, seq: state.seq,
        viewPos: state.viewPos, laidOut: state.laidOut, v: 2
      }));
    } catch (e) { /* 隐私模式下忽略 */ }
  }
  function load() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return false;
      var d = JSON.parse(raw);
      var legacy = !d.laidOut || !d.viewPos;
      restore(raw);
      if (legacy) state.laidOut = { pictorial: false, schematic: false };
      return state.components.length > 0;
    } catch (e) { return false; }
  }

  function encodeState() {
    saveCurrentPositions();
    var json = JSON.stringify({
      c: state.components, w: state.wires, s: state.seq,
      v: state.view, vp: state.viewPos, lo: state.laidOut
    });
    return btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function decodeState(s) {
    try {
      var b64 = s.replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      var json = decodeURIComponent(escape(atob(b64)));
      var d = JSON.parse(json);
      return {
        components: d.c, wires: d.w, seq: d.s || 1,
        view: d.v ? validView(d.v) : null,
        viewPos: d.vp || null, laidOut: d.lo || null
      };
    } catch (e) { return null; }
  }

  /* =====================================================
   * 拓扑分析（缓存到渲染周期内）
   * ===================================================== */
  var analysis = null;
  function getAnalysis() {
    if (!analysis) analysis = Net.analyze(state);
    return analysis;
  }
  function invalidate() { analysis = null; }

  /* =====================================================
   * 分视图位置记忆
   * ===================================================== */

  function saveCurrentPositions() {
    var vp = state.viewPos[state.view] || (state.viewPos[state.view] = {});
    state.components.forEach(function (c) {
      vp[c.id] = { x: c.x, y: c.y, rot: c.rot || 0 };
    });
    if (state.components.length) state.laidOut[state.view] = true;
  }

  function boxFree(inst, ignoreId, view, posMap) {
    var b = Parts.bbox(inst, view);
    return !state.components.some(function (o) {
      if (o.id === ignoreId) return false;
      var p = posMap && posMap[o.id] ? posMap[o.id] : o;
      var ob = Parts.bbox({ part: o.part, x: p.x, y: p.y, rot: p.rot || 0 }, view);
      return b.x < ob.x + ob.w + 8 && b.x + b.w + 8 > ob.x &&
             b.y < ob.y + ob.h + 8 && b.y + b.h + 8 > ob.y;
    });
  }

  function placeMissingInView(view) {
    var vp = state.viewPos[view] || (state.viewPos[view] = {});
    var missing = state.components.filter(function (c) { return !vp[c.id]; });
    if (!missing.length) return;

    var an = getAnalysis();
    var lay = view === 'schematic' ? Layout.layoutSchematic(state, an) : Layout.layoutPictorial(state, an);
    missing.forEach(function (c, idx) {
      var cand = lay && lay.positions[c.id];
      var rot = cand ? cand.rot || 0 : 0;
      var x = cand ? cand.x : 0, y = cand ? cand.y : 0;
      if (!cand || !boxFree({ part: c.part, x: x, y: y, rot: rot }, c.id, view, vp)) {
        for (var k = idx; k < 300; k++) {
          var tx = 160 + (k % 6) * 210, ty = 160 + Math.floor(k / 6) * 170;
          if (boxFree({ part: c.part, x: tx, y: ty, rot: 0 }, c.id, view, vp)) { x = tx; y = ty; rot = 0; break; }
        }
      }
      vp[c.id] = { x: x, y: y, rot: rot };
    });
  }

  function applySavedPositions(view) {
    var vp = state.viewPos[view] || {};
    state.components.forEach(function (c) {
      var p = vp[c.id];
      if (p) { c.x = p.x; c.y = p.y; c.rot = p.rot || 0; }
    });
  }

  function ensureViewLayout(view, force) {
    if (force || !state.laidOut[view]) {
      var an = getAnalysis();
      var layout = view === 'schematic' ? Layout.layoutSchematic(state, an) : Layout.layoutPictorial(state, an);
      var nextPos = {};
      state.components.forEach(function (c) {
        var p = (layout && layout.positions[c.id]) || { x: c.x, y: c.y, rot: c.rot || 0 };
        nextPos[c.id] = { x: p.x, y: p.y, rot: p.rot || 0 };
      });
      state.viewPos[view] = nextPos;
      state.laidOut[view] = true;
      viewBuses[view] = (layout && layout.buses) || [];
    } else {
      placeMissingInView(view);
    }
    applySavedPositions(view);
  }

  /* =====================================================
   * 渲染与走线缓存
   * ===================================================== */

  var routed = [];
  var routeCacheKey = '', routeBundle = null;

  function getRouteBundle() {
    var buses = viewBuses[state.view] || [];
    var key = state.view + '|' + JSON.stringify(buses) + '|' +
      state.components.map(function (c) { return [c.id, c.part, Math.round(c.x * 10) / 10, Math.round(c.y * 10) / 10, c.rot || 0].join(','); }).join(';') +
      '|' + state.wires.map(function (w) { return [w.id, w.a.c, w.a.p, w.b.c, w.b.p].join(','); }).join(';');
    if (!routeBundle || key !== routeCacheKey) {
      routeBundle = Layout.routeAll(state, {
        view: state.view, netInfo: getAnalysis().netInfo, buses: buses
      });
      routeCacheKey = key;
    }
    return routeBundle;
  }

  function render() {
    var svg = $('#stage');
    var an = getAnalysis();

    svg.setAttribute('width', $('#canvas').clientWidth);
    svg.setAttribute('height', $('#canvas').clientHeight);
    svg.setAttribute('viewBox', '0 0 ' + $('#canvas').clientWidth + ' ' + $('#canvas').clientHeight);

    while (svg.firstChild) svg.removeChild(svg.firstChild);

    var vp = el('g', {
      transform: 'translate(' + ui.tx + ',' + ui.ty + ') scale(' + ui.scale + ')'
    });

    var bundle = getRouteBundle();
    routed = state.wires.map(function (w) { return bundle.byWire[w.id]; }).filter(Boolean);

    var gRoutes = el('g', { class: 'layer-routes' });
    var gHits = el('g', { class: 'layer-hits' });
    var gComps = el('g', { class: 'layer-comps' });

    bundle.segments.forEach(function (s) {
      gRoutes.appendChild(el('path', { d: s.d, class: 'wire', style: '--wc:' + Layout.WIRE_COLOR }));
    });
    bundle.junctions.forEach(function (p) {
      gRoutes.appendChild(el('circle', { cx: p.x, cy: p.y, r: 4, class: 'junction-dot', style: '--wc:' + Layout.WIRE_COLOR }));
    });
    if (ui.selWire && bundle.byWire[ui.selWire]) {
      gRoutes.appendChild(el('path', { d: bundle.byWire[ui.selWire].d, class: 'wire-sel-overlay' }));
    }
    bundle.segments.forEach(function (s) {
      if (!s.wireIds.length) return;
      gHits.appendChild(el('path', {
        d: s.d, class: 'wire-hit',
        'data-wire': s.wireIds[0], 'data-wires': s.wireIds.join(',')
      }));
    });
    state.components.forEach(function (c) { gComps.appendChild(renderComp(c, an)); });

    vp.appendChild(gRoutes);
    vp.appendChild(gHits);
    vp.appendChild(gComps);
    svg.appendChild(vp);

    renderStatus(an);
    renderIssuePanel(an);
    updateFloatTools();
  }

  function pinLabel(ref) {
    var c = byId(ref.c);
    if (!c) return ref.c + ' ' + ref.p;
    var def = Parts.get(c.part);
    var same = state.components.filter(function (o) { return o.part === c.part; });
    var name = def.short + (same.length > 1 ? (same.indexOf(c) + 1) : '');
    var pin = def.fixedPosts ? ref.p + (ref.p === 'a' ? '(+)' : '(−)') : ref.p;
    return name + ' ' + pin;
  }

  function wireById(id) {
    return state.wires.filter(function (w) { return w.id === id; })[0] || null;
  }

  function applyUprightTags(body, rot) {
    body.querySelectorAll('text[data-upright]').forEach(function (t) {
      var tx = t.getAttribute('x') || 0, ty = t.getAttribute('y') || 0;
      t.setAttribute('transform', 'rotate(' + (-rot) + ' ' + tx + ' ' + ty + ')');
    });
  }

  function renderComp(c, an) {
    var def = Parts.get(c.part);
    var g = el('g', {
      class: 'comp' + (ui.sel === c.id ? ' sel' : '') + ' ghost-' + state.view,
      'data-id': c.id,
      transform: 'translate(' + c.x + ',' + c.y + ')'
    });

    var b = Parts.bbox(c, state.view);
    g.appendChild(el('rect', {
      x: -b.w / 2, y: -b.h / 2, width: b.w, height: b.h,
      class: 'hit', rx: 6
    }));

    var inner = el('g', { transform: c.rot ? 'rotate(' + c.rot + ')' : '' });
    var art = state.view === 'schematic' ? def.schematic(c.props) : def.pictorial(c.props);
    var body = el('g', { class: 'art' });
    body.innerHTML = art;
    if (state.view === 'schematic') {
      body.querySelectorAll('*').forEach(function (n) {
        if (n.tagName === 'text') n.setAttribute('class', 'sym-text');
        else {
          n.setAttribute('stroke', 'var(--wire)');
          n.setAttribute('fill', 'none');
          n.setAttribute('stroke-width', Parts.SW);
        }
      });
    } else {
      body.setAttribute('style', postVarCss(Layout.postColors(an, c)));
    }
    applyUprightTags(body, c.rot || 0);
    inner.appendChild(body);

    def.pins.forEach(function (p) {
      var g2 = el('g', { class: 'pin', 'data-pin': p.id });
      g2.appendChild(el('circle', { cx: p.x, cy: p.y, r: 7, class: 'pin-hit' }));
      if (ui.pendingPin && ui.pendingPin.c === c.id && ui.pendingPin.p === p.id) {
        g2.appendChild(el('circle', { cx: p.x, cy: p.y, r: 11, class: 'pin-active' }));
      }
      inner.appendChild(g2);
    });
    g.appendChild(inner);

    var vertical = Math.abs((c.rot || 0) % 180) === 90;
    var label = el('text', vertical
      ? { x: b.w / 2 + 14, y: 4, 'text-anchor': 'start', class: 'comp-label' }
      : { x: 0, y: b.h / 2 + 18, 'text-anchor': 'middle', class: 'comp-label' });
    label.textContent = def.short;
    g.appendChild(label);
    return g;
  }

  function renderStatus(an) {
    var nets = an.netInfo.nets.length;
    var loads = state.components.filter(function (c) {
      return Parts.get(c.part).category === 'load';
    }).length;
    $('#status-left').textContent =
      '元件 ' + state.components.length + ' · 导线 ' + state.wires.length +
      ' · 节点 ' + nets + ' · 用电器 ' + loads +
      (an.source ? ' · ' + topologyName(an) : '');
  }

  function topologyName(an) {
    if (!an.spTree) return an.source ? (an.ok ? '非标准支路拓扑' : '回路未闭合') : '无电源';
    if (an.parallelCount === 0) return an.ok ? '单回路串联' : '串联未闭合';
    if (an.spTree.kind === 'parallel') return '并联电路';
    return '串并联混合';
  }

  function renderIssuePanel(an) {
    var box = $('#issues');
    if (!an.issues.length) {
      box.innerHTML = '<div class="ok">✓ 连接正常，拓扑成立</div>';
      return;
    }
    box.innerHTML = an.issues.map(function (i) {
      return '<div class="issue ' + i.level + '">' +
        (i.level === 'error' ? '✕ ' : '! ') + esc(i.msg) + '</div>';
    }).join('');
  }

  /* =====================================================
   * 交互
   * ===================================================== */

  function bindCanvas() {
    var svg = $('#stage');
    var box = $('#canvas');

    box.addEventListener('pointerdown', function (e) {
      var pinG = e.target.closest('.pin');
      var compG = e.target.closest('.comp');
      var wireG = e.target.closest('.wire-hit');

      if (pinG && compG) {
        onPinClick(compG.getAttribute('data-id'), pinG.getAttribute('data-pin'));
        return;
      }
      if (compG) {
        var id = compG.getAttribute('data-id');
        select(id);
        var c = byId(id);
        // 抓取偏移必须换算到 SVG 世界坐标：clientX 是屏幕坐标，c.x 是世界坐标，
        // 两者直接相减会在缩放/平移不为 0 时把元件甩飞。
        var r0 = box.getBoundingClientRect();
        var wx = (e.clientX - r0.left - ui.tx) / ui.scale;
        var wy = (e.clientY - r0.top - ui.ty) / ui.scale;
        ui.drag = { id: id, grabDX: wx - c.x, grabDY: wy - c.y, moved: false };
        box.setPointerCapture(e.pointerId);
        return;
      }
      if (wireG) {
        var r0 = box.getBoundingClientRect();
        var at = {
          x: (e.clientX - r0.left - ui.tx) / ui.scale,
          y: (e.clientY - r0.top - ui.ty) / ui.scale
        };
        var group = (wireG.getAttribute('data-wires') || wireG.getAttribute('data-wire')).split(',').filter(Boolean);
        var pickId = group[0] || wireG.getAttribute('data-wire');
        if (group.length > 1 && ui.selWireAt) {
          var dist = Math.hypot(at.x - ui.selWireAt.x, at.y - ui.selWireAt.y);
          var curIdx = group.indexOf(ui.selWire);
          if (dist < 24 / ui.scale && curIdx >= 0) pickId = group[(curIdx + 1) % group.length];
        }
        selectWire(pickId, at, group);
        ui.pan = { x: e.clientX, y: e.clientY, tx: ui.tx, ty: ui.ty };
        box.setPointerCapture(e.pointerId);
        return;
      }
      // 空白 → 取消选择 / 画布平移
      select(null);
      ui.pendingPin = null;
      ui.pan = { x: e.clientX, y: e.clientY, tx: ui.tx, ty: ui.ty };
      box.setPointerCapture(e.pointerId);
    });

    box.addEventListener('pointermove', function (e) {
      if (ui.drag) {
        var c = byId(ui.drag.id);
        if (!c) return;
        var r = box.getBoundingClientRect();
        c.x = snap((e.clientX - r.left - ui.tx) / ui.scale - ui.drag.grabDX);
        c.y = snap((e.clientY - r.top - ui.ty) / ui.scale - ui.drag.grabDY);
        ui.drag.moved = true;
        state.viewPos[state.view][c.id] = { x: c.x, y: c.y, rot: c.rot || 0 };
        state.laidOut[state.view] = true;
        viewBuses[state.view] = null;
        render();
        return;
      }
      if (ui.pan) {
        ui.tx = ui.pan.tx + (e.clientX - ui.pan.x);
        ui.ty = ui.pan.ty + (e.clientY - ui.pan.y);
        render();
      }
    });

    box.addEventListener('pointerup', function (e) {
      if (ui.drag) {
        if (ui.drag.moved) { commit('move'); } else { select(ui.drag.id); }
        ui.drag = null;
      }
      if (ui.pan) ui.pan = null;
      try { box.releasePointerCapture(e.pointerId); } catch (err) { /* noop */ }
    });

    box.addEventListener('dblclick', function (e) {
      var compG = e.target.closest('.comp');
      if (!compG) return;
      var c = byId(compG.getAttribute('data-id'));
      if (!c) return;
      c.rot = ((c.rot || 0) + 90) % 360;
      state.viewPos[state.view][c.id] = { x: c.x, y: c.y, rot: c.rot };
      viewBuses[state.view] = null;
      invalidate(); commit('rotate');
    });

    box.addEventListener('wheel', function (e) {
      e.preventDefault();
      var r = box.getBoundingClientRect();
      var mx = e.clientX - r.left, my = e.clientY - r.top;
      var k = ui.scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1);
      k = Math.max(0.3, Math.min(3, k));
      ui.tx = mx - (mx - ui.tx) * (k / ui.scale);
      ui.ty = my - (my - ui.ty) * (k / ui.scale);
      ui.scale = k;
      render();
    }, { passive: false });
  }

  function snap(v) { return Math.round(v / 8) * 8; }

  function onPinClick(compId, pinId) {
    if (!ui.pendingPin) {
      ui.pendingPin = { c: compId, p: pinId };
      render();
      setHint('已选起点，再点另一个接线柱完成连线；按 Esc 取消。');
      return;
    }
    if (ui.pendingPin.c === compId && ui.pendingPin.p === pinId) {
      ui.pendingPin = null; render(); return;
    }
    var a = ui.pendingPin;
    // 同名引脚重复连线不重复添加
    var dup = state.wires.some(function (w) {
      return (w.a.c === a.c && w.a.p === a.p && w.b.c === compId && w.b.p === pinId) ||
             (w.a.c === compId && w.a.p === pinId && w.b.c === a.c && w.b.p === a.p);
    });
    if (!dup) {
      state.wires.push({ id: uid('w'), a: { c: a.c, p: a.p }, b: { c: compId, p: pinId } });
      invalidate();
      commit('wire');
    }
    ui.pendingPin = null;
    setHint('');
  }

  function select(id) {
    if (ui.sel === id && !ui.selWire) return;
    ui.sel = id;
    ui.selWire = null;
    ui.selWireAt = null;
    ui.selWireGroup = null;
    render();
    renderInspector();
  }

  function selectWire(id, at, group) {
    ui.sel = null;
    ui.selWire = id;
    ui.selWireAt = at || null;
    ui.selWireGroup = group || null;
    render();
    renderInspector();
  }

  /* =====================================================
   * 操作
   * ===================================================== */
  function addPart(partId, x, y) {
    var def = Parts.get(partId);
    saveCurrentPositions();
    var c = {
      id: uid('c'), part: partId,
      x: x == null ? 120 + Math.random() * 200 : x,
      y: y == null ? 120 + Math.random() * 120 : y,
      rot: 0, props: {}
    };
    state.components.push(c);
    invalidate();
    placeMissingInView(state.view);
    applySavedPositions(state.view);
    commit('add');
    select(c.id);
    setHint('已放入「' + def.name + '」。依次点击两个接线柱即可连线，双击元件可旋转。');
  }

  function deleteSelected() {
    if (ui.selWire) {
      state.wires = state.wires.filter(function (w) { return w.id !== ui.selWire; });
      ui.selWire = null;
      ui.selWireAt = null;
      invalidate();
      commit('delete-wire');
      return;
    }
    if (!ui.sel) return;
    var id = ui.sel;
    state.components = state.components.filter(function (c) { return c.id !== id; });
    state.wires = state.wires.filter(function (w) { return w.a.c !== id && w.b.c !== id; });
    ui.sel = null;
    invalidate();
    commit('delete');
  }

  /* =====================================================
   * 选中项上方的悬浮工具条
   *
   * 选中元件或导线后，在它正上方浮一组按钮：元件有「旋转 + 删除」，
   * 导线只有「删除」（导线没有朝向可言，转了也没意义）。
   * 用 HTML 覆盖层而不是 SVG 元素：按钮要保持屏幕尺寸恒定，
   * 跟着画布缩放一起缩放的话，缩小后按钮就点不中了。
   * ===================================================== */
  function updateFloatTools() {
    var box = $('#float-tools');
    var a = selectionAnchor();
    if (!a) { box.hidden = true; return; }
    box.hidden = false;
    $('#float-rot').hidden = !ui.sel;
    // 世界坐标 → 画布坐标
    var sx = a.x * ui.scale + ui.tx;
    var sy = a.y * ui.scale + ui.ty - 10;
    // #canvas 是 overflow:hidden，按钮有一半出界就会被裁掉而点不到，必须夹在画布内
    var w = box.offsetWidth, h = box.offsetHeight;
    var boxW = $('#canvas').clientWidth;
    box.style.left = Math.round(Math.max(w / 2 + 4, Math.min(boxW - w / 2 - 4, sx))) + 'px';
    box.style.top = Math.round(Math.max(h + 4, sy)) + 'px';
  }

  /**
   * 按住「旋转」按钮绕元件中心转。
   * 角度取「元件中心 → 光标」的方向（元件长轴沿 x 轴，0° 就是指向右）。
   * 默认 15° 一档，拖起来不跳；按住 Shift 放开到 1° 做微调。
   * 拖动过程中只改 rot、松手才 commit —— 否则一次拖动会灌进几十个撤销步。
   */
  function startRotateDrag(e) {
    e.stopPropagation();
    e.preventDefault();
    var c = byId(ui.sel);
    if (!c) return;
    var box = $('#canvas').getBoundingClientRect();
    var cx = box.left + c.x * ui.scale + ui.tx;   // 元件中心的屏幕坐标
    var cy = box.top + c.y * ui.scale + ui.ty;
    var moved = false;

    function onMove(ev) {
      var deg = Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180 / Math.PI;
      var step = ev.shiftKey ? 1 : 15;
      c.rot = ((Math.round(deg / step) * step) % 360 + 360) % 360;
      moved = true;
      state.viewPos[state.view][c.id] = { x: c.x, y: c.y, rot: c.rot };
      viewBuses[state.view] = null;
      render();
    }
    function onUp() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (moved) { renderInspector(); commit('rotate'); }
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  /** 选中项正上方的世界坐标锚点 */
  function selectionAnchor() {
    if (ui.sel) {
      var c = byId(ui.sel);
      if (!c) return null;
      return { x: c.x, y: c.y - Parts.bbox(c, state.view).h / 2 };
    }
    if (ui.selWire) {
      var r = routed.filter(function (x) { return x.id === ui.selWire; })[0];
      if (!r) return null;
      return wireAnchor(r, ui.selWireAt);
    }
    return null;
  }

  /**
   * 导线上找一个「横段」当锚点，按钮才贴得住线。
   * 优先用点选时记下的位置；没有（键盘选中 / 撤销后）就取最长的那条横段。
   * 早先取的是外接盒的左上角，绕远路的导线会把按钮甩到离线很远的地方。
   */
  function wireAnchor(r, hint) {
    var i;
    if (hint) {
      var hx = { x: hint.x, y: hint.y };
      // 吸附到离点击点最近的横段上
      var best = null, bestD = Infinity;
      for (i = 0; i < r.pts.length - 1; i++) {
        var a = r.pts[i], b = r.pts[i + 1];
        if (Math.abs(a.y - b.y) > 0.5) continue;
        var mx = (a.x + b.x) / 2;
        var d = Math.abs(mx - hx.x) + Math.abs(a.y - hx.y) * 2;
        if (d < bestD) { bestD = d; best = { x: mx, y: a.y }; }
      }
      if (best) return best;
    }
    var pick = null, pickLen = -1;
    for (i = 0; i < r.pts.length - 1; i++) {
      var p = r.pts[i], q = r.pts[i + 1];
      if (Math.abs(p.y - q.y) > 0.5) continue;
      var len = Math.abs(q.x - p.x);
      if (len > pickLen) { pickLen = len; pick = { x: (p.x + q.x) / 2, y: p.y }; }
    }
    if (pick) return pick;
    var mid = r.pts[Math.floor(r.pts.length / 2)];
    return { x: mid.x, y: mid.y };
  }

  function switchToView(target, label) {
    if (target !== 'pictorial' && target !== 'schematic') return;
    if (target === state.view) return;
    saveCurrentPositions();
    state.view = target;
    invalidate();
    ensureViewLayout(target, false);
    commit(label);
    renderViewBtns();
    setTimeout(fitView, 0);
  }

  /** 一键转换：实物图 ⇄ 电路图（回路未闭合或复杂拓扑也允许，自动兜底排布） */
  function convert() {
    switchToView(state.view === 'pictorial' ? 'schematic' : 'pictorial', 'convert');
    var an = getAnalysis();
    if (state.view === 'schematic') {
      setHint(an.ok
        ? '已转换成电路图：主回路为矩形、并联支路对齐，所有导线统一红色。'
        : '已转换成电路图：未闭合或未接入的部分已自动整齐排列，接线提示见左侧。');
    } else {
      setHint('已转换成实物图：连接关系保持不变，所有导线统一红色。');
    }
  }

  function tidy() {
    if (!state.components.length) { setHint('请先添加元件。'); return; }
    invalidate();
    ensureViewLayout(state.view, true);
    commit('tidy');
    setTimeout(fitView, 0);
    setHint('已按规范重新排布当前视图。');
  }

  function loadDemo() {
    state.components = []; state.wires = []; state.seq = 1;
    var B = 'c1', S = 'c2', A = 'c3', L = 'c4', V = 'c5';
    state.components = [
      { id: B, part: 'battery',   x: 0, y: 0, rot: 0, props: {} },
      { id: S, part: 'switch',    x: 0, y: 0, rot: 0, props: { closed: true } },
      { id: A, part: 'ammeter',   x: 0, y: 0, rot: 0, props: {} },
      { id: L, part: 'bulb',      x: 0, y: 0, rot: 0, props: {} },
      { id: V, part: 'voltmeter', x: 0, y: 0, rot: 0, props: {} }
    ];
    state.seq = 6;
    function w(a, ap, b, bp) {
      state.wires.push({ id: uid('w'), a: { c: a, p: ap }, b: { c: b, p: bp } });
    }
    w(B, 'a', S, 'a');
    w(S, 'b', A, 'a');
    w(A, 'b', L, 'a');
    w(L, 'a', V, 'a');
    w(L, 'b', V, 'b');
    w(V, 'b', B, 'b');
    state.view = 'pictorial';
    state.autoLayout = true;
    state.viewPos = { pictorial: {}, schematic: {} };
    state.laidOut = { pictorial: false, schematic: false };
    viewBuses = { pictorial: null, schematic: null };
    invalidate();
    ensureViewLayout('pictorial', true);
    commit('demo');
    renderViewBtns();
    setTimeout(fitView, 0);
    setHint('示例电路：灯泡与电流表串联、电压表并联在灯泡两端。点「一键转换」看电路图。');
  }

  function clearAll() {
    state.components = []; state.wires = [];
    state.viewPos = { pictorial: {}, schematic: {} };
    state.laidOut = { pictorial: false, schematic: false };
    viewBuses = { pictorial: null, schematic: null };
    ui.sel = null; ui.selWire = null;
    invalidate();
    commit('clear');
    setHint('已清空。');
  }

  /* =====================================================
   * 导出
   * ===================================================== */
  /** 导出的 SVG 是独立文件，页面上的 CSS 变量它一个都没有，
   *  var() 留着就是无效值（接线柱会变回默认黑）。这里换成具体色值。 */
  var EXPORT_VARS = {
    'var(--post-pos)': '#e53935',
    'var(--post-neg)': '#64748b',
    'var(--post-plain)': '#94a3b8',
    'var(--wire-pos)': '#e53935',
    'var(--wire-neg)': '#e53935',
    'var(--wire-mid)': '#e53935'
  };
  function resolveVars(s, postMap) {
    s = s.replace(/var\(--post-([ab])\)/g, function (m, pin) {
      return (postMap && postMap[pin]) || 'var(--post-plain)';
    });
    return s.replace(/var\(--(?:post-(?:pos|neg|plain)|wire-(?:pos|neg|mid))\)/g, function (m) { return EXPORT_VARS[m]; });
  }

  function postVarCss(colors) {
    return Object.keys(colors)
      .map(function (k) { return '--post-' + k + ':' + colors[k]; }).join(';');
  }

  function svgMarkup() {
    var bundle = getRouteBundle();
    var an = getAnalysis();

    var LABEL_H = 36, PAD = 40;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    function grow(x, y) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    state.components.forEach(function (c) {
      var b = Parts.bbox(c, state.view);
      grow(b.x, b.y);
      grow(b.x + b.w, b.y + b.h + LABEL_H);
    });
    bundle.segments.forEach(function (s) {
      grow(s.x1, s.y1); grow(s.x2, s.y2);
      grow(Math.min(s.x1, s.x2) - 8, Math.min(s.y1, s.y2) - 8);
      grow(Math.max(s.x1, s.x2) + 8, Math.max(s.y1, s.y2) + 8);
    });
    if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 600; maxY = 400; }

    var w = Math.max(600, maxX - minX + PAD * 2);
    var h = Math.max(400, maxY - minY + PAD * 2);

    var inner = [];
    inner.push('<rect x="' + minX + '" y="' + minY + '" width="' + (maxX - minX) + '" height="' + (maxY - minY) + '" fill="#ffffff"/>');
    inner.push('<g fill="none" stroke="' + Layout.WIRE_HEX + '" stroke-width="2.4" stroke-linecap="round"' +
      ' stroke-linejoin="round">' +
      bundle.segments.map(function (s) { return '<path d="' + s.d + '"/>'; }).join('') + '</g>');
    inner.push('<g fill="' + Layout.WIRE_HEX + '">' +
      bundle.junctions.map(function (p) { return '<circle cx="' + p.x + '" cy="' + p.y + '" r="4"/>'; }).join('') + '</g>');

    state.components.forEach(function (c) {
      var def = Parts.get(c.part);
      var posts = state.view === 'pictorial' ? Layout.postColors(an, c) : null;
      var rawArt = state.view === 'schematic' ? def.schematic(c.props) : def.pictorial(c.props);
      if (c.rot) {
        var holder = document.createElementNS(NS, 'g');
        holder.innerHTML = rawArt;
        applyUprightTags(holder, c.rot);
        rawArt = holder.innerHTML;
      }
      var art = resolveVars(rawArt, posts);
      var wrapped = state.view === 'schematic'
        ? '<g fill="none" stroke="#1c1f24" stroke-width="2.4" stroke-linecap="round"' +
          ' stroke-linejoin="round">' + art + '</g>'
        : art;
      inner.push('<g transform="translate(' + c.x + ',' + c.y + ')' +
        (c.rot ? ' rotate(' + c.rot + ')' : '') + '">' + wrapped + '</g>');
    });
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h +
      '" viewBox="0 0 ' + w + ' ' + h + '">' +
      '<g transform="translate(' + (PAD - minX) + ',' + (PAD - minY) + ')">' +
      inner.join('') + '</g></svg>';
  }

  function exportSVG() {
    var blob = new Blob([svgMarkup()], { type: 'image/svg+xml;charset=utf-8' });
    download(blob, '电路图.svg');
  }

  function exportPNG() {
    var svg = svgMarkup();
    var url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    var img = new Image();
    img.onload = function () {
      var c = document.createElement('canvas');
      var m = 4;
      c.width = img.width * m; c.height = img.height * m;
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(function (b) { download(b, '电路图.png'); }, 'image/png');
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  function exportJSON() {
    saveCurrentPositions();
    var data = JSON.stringify({
      version: 2,
      view: state.view,
      components: state.components,
      wires: state.wires,
      viewPos: state.viewPos,
      laidOut: state.laidOut
    }, null, 2);
    download(new Blob([data], { type: 'application/json' }), '电路图.json');
  }

  function importJSON(file) {
    var r = new FileReader();
    r.onload = function () {
      try {
        var d = JSON.parse(r.result);
        if (!Array.isArray(d.components) || !Array.isArray(d.wires)) throw new Error('bad');
        var comps = d.components.filter(function (c) { return c && typeof c.id === 'string' && Parts.get(c.part); });
        var ids = {};
        var maxN = 1;
        comps.forEach(function (c) {
          ids[c.id] = true;
          var m = String(c.id).match(/(\d+)$/);
          if (m) maxN = Math.max(maxN, +m[1] + 1);
          c.x = isFinite(c.x) ? c.x : 0; c.y = isFinite(c.y) ? c.y : 0;
          c.rot = isFinite(c.rot) ? c.rot : 0; c.props = c.props || {};
        });
        var wires = d.wires.filter(function (w) {
          if (w && w.id) {
            var mw = String(w.id).match(/(\d+)$/);
            if (mw) maxN = Math.max(maxN, +mw[1] + 1);
          }
          return w && w.a && w.b && ids[w.a.c] && ids[w.b.c];
        });
        state.components = comps;
        state.wires = wires;
        state.seq = maxN + 1;
        state.view = d.view === 'schematic' || d.view === 'pictorial' ? d.view : state.view;
        if (d.version >= 2 && d.viewPos && d.laidOut) {
          state.viewPos = { pictorial: d.viewPos.pictorial || {}, schematic: d.viewPos.schematic || {} };
          state.laidOut = { pictorial: !!d.laidOut.pictorial, schematic: !!d.laidOut.schematic };
        } else {
          state.viewPos = { pictorial: {}, schematic: {} };
          state.laidOut = { pictorial: false, schematic: false };
        }
        viewBuses = { pictorial: null, schematic: null };
        ui.sel = null; ui.selWire = null;
        invalidate();
        ensureViewLayout(state.view, !state.laidOut[state.view]);
        commit('import');
        renderViewBtns();
        renderInspector();
        setTimeout(fitView, 0);
        setHint('已导入。');
      } catch (e) {
        setHint('这个 JSON 读不了，请选择本工具导出的文件。');
      }
    };
    r.readAsText(file);
  }

  function download(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  function copyShareLink() {
    var link = location.origin + location.pathname + '?d=' + encodeState();
    navigator.clipboard.writeText(link).then(function () {
      setHint('分享链接已复制到剪贴板。');
    }, function () {
      prompt('复制这个链接：', link);
    });
  }

  function setHint(msg) {
    var h = $('#hint');
    h.textContent = msg || '';
    h.style.display = msg ? 'block' : 'none';
  }

  /* =====================================================
   * 侧栏
   * ===================================================== */
  function renderPalette() {
    var groups = [
      ['source', '电源'],
      ['load', '用电器'],
      ['control', '控制与保护'],
      ['resistor', '电阻'],
      ['meter', '电表']
    ];
    $('#palette').innerHTML = groups.map(function (g) {
      var ids = Parts.byCategory(g[0]);
      if (!ids.length) return '';
      return '<div class="pgroup"><div class="ptitle">' + g[1] + '</div>' +
        ids.map(function (id) {
          var d = Parts.get(id);
          return '<button class="pbtn" data-part="' + id + '" title="' + d.name + '">' +
            '<span class="pico">' + d.icon + '</span><span>' + d.short + '</span></button>';
        }).join('') + '</div>';
    }).join('');
  }

  function renderInspector() {
    var box = $('#inspector');

    if (ui.selWire) {
      var w = wireById(ui.selWire);
      var grp = (ui.selWireGroup || []).filter(function (id) { return !!wireById(id); });
      var extra = grp.length > 1
        ? '<div class="muted">此处合并显示了 ' + grp.length + ' 根同节点导线（当前第 ' +
          (grp.indexOf(ui.selWire) + 1) + ' 根），原地再点可切换。</div>'
        : '';
      box.innerHTML = w
        ? '<div class="ins-title">导线</div><div class="muted">' +
            esc(pinLabel(w.a)) + ' ↔ ' + esc(pinLabel(w.b)) + '</div>' + extra +
            '<button class="danger" id="p-del">删除该导线</button>'
        : '<div class="muted">选中一个元件可改属性</div>';
      if (w) $('#p-del').onclick = deleteSelected;
      return;
    }

    var c = ui.sel && byId(ui.sel);
    if (!c) { box.innerHTML = '<div class="muted">选中一个元件可改属性</div>'; return; }
    var def = Parts.get(c.part);
    var html = '<div class="ins-title">' + def.name + '</div>';
    if (def.category === 'control' && c.part === 'switch') {
      html += '<label class="row"><input type="checkbox" id="p-closed"' +
        (c.props.closed ? ' checked' : '') + '> 开关闭合</label>';
    }
    if (c.part === 'rheostat') {
      html += '<label class="row">滑片位置 <input type="range" id="p-pct" min="0" max="100" value="' +
        Math.round((c.props.pct == null ? 0.5 : c.props.pct) * 100) + '"></label>';
    }
    // 拖旋转按钮能摆出任意角度，这里就得把当前角度补进选项 ——
    // 不然选了 225° 的元件，下拉框一个都不选中，会显示成第一项的 0°
    var rot = c.rot || 0;
    var angles = [0, 90, 180, 270];
    if (angles.indexOf(rot) < 0) angles.push(rot);
    angles.sort(function (x, y) { return x - y; });
    html += '<label class="row">旋转 <select id="p-rot">' +
      angles.map(function (r) {
        return '<option value="' + r + '"' + (rot === r ? ' selected' : '') + '>' +
          r + '°</option>';
      }).join('') + '</select></label>';
    html += '<button class="danger" id="p-del">删除该元件</button>';
    box.innerHTML = html;

    var closed = $('#p-closed');
    if (closed) closed.onchange = function () {
      c.props.closed = closed.checked; invalidate(); commit('prop');
    };
    var pct = $('#p-pct');
    if (pct) pct.oninput = function () {
      c.props.pct = pct.value / 100; invalidate(); render();
    };
    $('#p-rot').onchange = function (e) {
      c.rot = +e.target.value;
      state.viewPos[state.view][c.id] = { x: c.x, y: c.y, rot: c.rot };
      viewBuses[state.view] = null;
      invalidate(); commit('rot');
    };
    $('#p-del').onclick = deleteSelected;
  }

  function renderViewBtns() {
    $$('.viewbtn').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-view') === state.view);
    });
  }
  function $$(s) { return Array.prototype.slice.call(document.querySelectorAll(s)); }

  /* =====================================================
   * 启动
   * ===================================================== */
  function init() {
    $('#stage').addEventListener('click', function (e) { e.stopPropagation(); });

    renderPalette();
    bindCanvas();
    renderViewBtns();

    $('#palette').addEventListener('click', function (e) {
      var b = e.target.closest('.pbtn');
      if (b) addPart(b.getAttribute('data-part'));
    });

    $$('.viewbtn').forEach(function (b) {
      b.addEventListener('click', function () {
        switchToView(b.getAttribute('data-view'), 'view');
      });
    });

    $('#btn-convert').onclick = convert;
    $('#btn-tidy').onclick = tidy;
    $('#btn-undo').onclick = undo;
    $('#btn-redo').onclick = redo;
    $('#btn-demo').onclick = loadDemo;
    $('#btn-clear').onclick = clearAll;
    $('#btn-png').onclick = exportPNG;
    $('#btn-svg').onclick = exportSVG;
    $('#btn-json').onclick = exportJSON;
    $('#btn-share').onclick = copyShareLink;
    $('#btn-import').onclick = function () { $('#file-input').click(); };
    $('#file-input').onchange = function (e) {
      if (e.target.files[0]) importJSON(e.target.files[0]);
      e.target.value = '';
    };
    $('#btn-fit').onclick = fitView;
    $('#btn-reset-view').onclick = function () { ui.scale = 1; ui.tx = 0; ui.ty = 0; render(); };

    // 悬浮工具条：必须拦掉冒泡，否则这一下会同时被画布当成「空白处按下」而起平移
    $('#float-del').addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    $('#float-del').addEventListener('click', deleteSelected);
    $('#float-rot').addEventListener('pointerdown', startRotateDrag);

    document.addEventListener('keydown', function (e) {
      var tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      var meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (meta && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(); }
      else if (e.key === 'Escape') { ui.pendingPin = null; ui.sel = null; ui.selWire = null; ui.selWireAt = null; ui.selWireGroup = null; render(); renderInspector(); }
    });

    window.addEventListener('resize', render);

    // 主题切换 → 重绘（符号走 CSS 变量，通常无需重排）
    document.documentElement.addEventListener('themechange', function () { render(); });

    prev = snapshot();
    var loadedAny = false;
    var fromUrl = location.search.match(/[?&]d=([^&]+)/);
    if (fromUrl) {
      var d = decodeState(decodeURIComponent(fromUrl[1]));
      if (d && Array.isArray(d.components) && Array.isArray(d.wires)) {
        state.components = d.components.filter(function (c) { return c && Parts.get(c.part); });
        state.wires = d.wires;
        state.seq = d.seq;
        if (d.viewPos && d.laidOut) {
          state.view = validView(d.view);
          state.viewPos = { pictorial: d.viewPos.pictorial || {}, schematic: d.viewPos.schematic || {} };
          state.laidOut = { pictorial: !!d.laidOut.pictorial, schematic: !!d.laidOut.schematic };
        } else {
          state.view = d.view || 'schematic';
          state.viewPos = { pictorial: {}, schematic: {} };
          state.laidOut = { pictorial: false, schematic: false };
        }
        invalidate();
        loadedAny = true;
        setHint('已从分享链接载入。');
      }
    }
    if (!loadedAny) {
      if (load()) {
        ensureViewLayout(state.view, !state.laidOut[state.view]);
      } else {
        loadDemo();
      }
    } else {
      ensureViewLayout(state.view, !state.laidOut[state.view]);
    }
    prev = snapshot();
    renderViewBtns();
    render();
    renderInspector();
    setTimeout(fitView, 0);
  }

  function fitView() {
    if (!state.components.length) return;
    var bundle = getRouteBundle();
    var box = $('#canvas');
    if (!box.clientWidth || !box.clientHeight) return;
    var LABEL_H = 36;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    state.components.forEach(function (c) {
      var b = Parts.bbox(c, state.view);
      minX = Math.min(minX, b.x); maxX = Math.max(maxX, b.x + b.w);
      minY = Math.min(minY, b.y); maxY = Math.max(maxY, b.y + b.h + LABEL_H);
    });
    bundle.segments.forEach(function (s) {
      minX = Math.min(minX, s.x1, s.x2); maxX = Math.max(maxX, s.x1, s.x2);
      minY = Math.min(minY, s.y1, s.y2); maxY = Math.max(maxY, s.y1, s.y2);
    });
    var w = maxX - minX, h = maxY - minY;
    if (w <= 0 || h <= 0) return;
    var pad = 64;
    ui.scale = Math.max(0.2, Math.min(2, Math.min((box.clientWidth - pad) / w, (box.clientHeight - pad) / h)));
    ui.tx = (box.clientWidth - w * ui.scale) / 2 - minX * ui.scale;
    ui.ty = (box.clientHeight - h * ui.scale) / 2 - minY * ui.scale;
    render();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else { init(); }
})();
