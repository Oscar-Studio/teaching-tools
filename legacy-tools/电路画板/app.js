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
  var Sim = window.CircuitSim;
  var simulation;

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
    var next = snapshot();
    if (prev === next) { render(); renderInspector(); return; }
    history.push(prev);
    if (history.length > 80) history.shift();
    future.length = 0;
    prev = next;
    save();
    render();
    renderInspector();
  }
  function undo() {
    if (!history.length) return;
    future.push(snapshot());
    restore(history.pop());
    prev = snapshot();
    resetInteraction(); save(); renderViewBtns(); render(); renderInspector(); fitView();
  }
  function redo() {
    if (!future.length) return;
    history.push(prev);
    restore(future.pop());
    prev = snapshot();
    resetInteraction(); save(); renderViewBtns(); render(); renderInspector(); fitView();
  }

  /* =====================================================
   * 持久化
   * ===================================================== */
  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        components: state.components, wires: state.wires,
        view: state.view, autoLayout: state.autoLayout, seq: state.seq,
        viewPos: state.viewPos, laidOut: state.laidOut, v: 3
      }));
    } catch (e) { /* 隐私模式下忽略 */ }
  }
  // JSON、分享链接和本地草稿走同一套入口，验证通过再替换画布。
  function readCircuit(data) {
    if (!Array.isArray(data.components) || !Array.isArray(data.wires)) throw Error('格式错误');
    var ids = new Set(), seq = Number.isSafeInteger(data.seq) ? data.seq : 1;
    function register(id) {
      if (typeof id !== 'string' || !/^[\w-]+$/.test(id) || id in Object.prototype || ids.has(id)) throw Error('编号错误');
      ids.add(id);
      var n = Number(id.match(/\d+$/)?.[0]);
      if (Number.isSafeInteger(n)) seq = Math.max(seq, n+1);
    }
    function position(p) {
      return {x:Number.isFinite(p.x) ? p.x : 0, y:Number.isFinite(p.y) ? p.y : 0, rot:Number.isFinite(p.rot) ? p.rot : 0};
    }
    var viewPos = {pictorial:{},schematic:{}};
    var components = data.components.map(c => {
      register(c.id);
      if (!Parts.ids.includes(c.part)) throw Error('未知元件');
      for (var v of Object.keys(viewPos)) {
        var pos = data.viewPos?.[v]?.[c.id];
        if (pos) viewPos[v][c.id] = position(pos);
      }
      var props = {};
      for (var key of ['closed','low','upperLeft','lowerRight']) {
        if (typeof c.props?.[key] === 'boolean') props[key] = c.props[key];
      }
      var spec = Sim.parameters[c.part];
      if (spec && c.props?.[spec.key] != null) props[spec.key] = Sim.value(c);
      if (Number.isFinite(c.props?.pct)) props.pct = Math.max(0, Math.min(1, c.props.pct));
      return {id:c.id,part:c.part,...position(c),props};
    });
    var componentIds = new Set(ids);
    var wires = data.wires.map(w => {
      register(w.id);
      for (var ref of [w.a,w.b]) {
        if (!componentIds.has(ref.c) || !['a','b'].includes(ref.p)) throw Error('导线端点错误');
      }
      return {id:w.id,a:w.a,b:w.b};
    });
    var laidOut = {...data.laidOut};
    if ((data.version || data.v || 1) < 3 && laidOut.pictorial) {
      // 旧版默认示例由首次访问自动保存，只升级完全未挪动的模板。
      var original = [[132,312,90],[328,112,0],[644,112,0],[1032,112,0],[1032,332,0]];
      if (components.map(c => c.part).join() === 'battery,switch,ammeter,bulb,voltmeter' &&
          components.every((c,i) => {
            var pos = viewPos.pictorial[c.id];
            return pos && [pos.x,pos.y,pos.rot].join() === original[i].join();
          })) laidOut.pictorial = false;
      // 旧元件较小，空间不足时等比拉开中心距，保留手动摆放的相对位置和角度。
      var placed = components.filter(c => viewPos.pictorial[c.id]);
      for (var factor = 1; factor < 4; factor *= 1.25) {
        var collision = placed.some(c => !boxFree({part:c.part,...viewPos.pictorial[c.id]},c.id,'pictorial',viewPos,placed));
        if (!collision) break;
        placed.forEach(c => {
          var pos = viewPos.pictorial[c.id];
          pos.x *= 1.25; pos.y *= 1.25;
        });
      }
    }
    restore(JSON.stringify({components,wires,seq,view:data.view,viewPos,laidOut}));
    ensureViewLayout(state.view,false);
  }


  function load() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return false;
      readCircuit(JSON.parse(raw));
      return true;
    } catch (e) { return false; }
  }

  function encodeState() {
    saveCurrentPositions();
    var json = JSON.stringify({
      c: state.components, w: state.wires, s: state.seq,
      v: state.view, vp: state.viewPos, lo: state.laidOut, version:3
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
        viewPos: d.vp || null, laidOut: d.lo || null, version:d.version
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

  function boxFree(inst, ignoreId, view, posMap, components = state.components) {
    var b = Parts.bbox(inst, view);
    return !components.some(function (o) {
      if (o.id === ignoreId) return false;
      var p = posMap && posMap[o.id] ? posMap[o.id] : o;
      var ob = Parts.bbox({ part: o.part, x: p.x, y: p.y, rot: p.rot || 0 }, view);
      return b.x < ob.x + ob.w + 48 && b.x + b.w + 48 > ob.x &&
             b.y < ob.y + ob.h + 48 && b.y + b.h + 48 > ob.y;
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
      state.components.map(function (c) { return [c.id, c.part, Math.round(c.x * 10) / 10, Math.round(c.y * 10) / 10, c.rot || 0, c.props.low, c.props.upperLeft, c.props.lowerRight].join(','); }).join(';') +
      '|' + state.wires.map(function (w) { return [w.id, w.a.c, w.a.p, w.b.c, w.b.p].join(','); }).join(';');
    if (!routeBundle || key !== routeCacheKey) {
      routeBundle = Layout.routeAll(state, {
        view: state.view, netInfo: getAnalysis().netInfo, buses: buses
      });
      routeCacheKey = key;
    }
    return routeBundle;
  }

  // 从左上方打光。整束线按层绘制，弯头的高光随线身连续转向。
  function drawCable(layer, d) {
    if (!d) return;
    const jacket = el('g', {class:'cable', fill:'none','stroke-linecap':'round','stroke-linejoin':'round'});
    function coat(width, stroke, x, y, opacity = 1) {
      jacket.appendChild(el('path',{d, stroke, 'stroke-width':width, opacity,
        transform:'translate('+x+' '+y+')'}));
    }
    coat(11, '#03030a', 1.2, 3.1, .18);
    coat(8, '#090309', .8, 2.3, .38);
    coat(7.8, '#570715', 0, 0);
    coat(6.8, '#a30919', -.2, -.2);
    coat(5.4, '#dc1321', -.55, -.55);
    coat(3.8, '#fe3640', -.95, -.95);
    coat(1.7, '#ff7774', -1.45, -1.45);
    coat(.72, '#ffd2c0', -1.65, -1.65, .72);
    layer.appendChild(jacket);
  }

  // 每帧只移动箭头。拖动滑片会更新速度，保留同一条路径上的相位。
  var moving = [], frame = 0, lastTime = 0;
  function animateFlow(now) {
    const elapsed = Math.max(0, Math.min(0.08, (now-lastTime)/1000));
    lastTime = now;
    for (const row of moving) {
      const {path, speed, spacing, arrows, length} = row;
      row.offset = (row.offset + speed*elapsed + spacing) % spacing;
      for (let j = 0; j < arrows.length; j++) {
        const distance = row.offset + spacing*j;
        const a = path.getPointAtLength(Math.max(0,distance-1));
        const b = path.getPointAtLength(Math.min(length,distance+1));
        const angle = Math.atan2(b.y-a.y,b.x-a.x)*180/Math.PI;
        arrows[j].setAttribute('transform', `translate(${(a.x+b.x)/2} ${(a.y+b.y)/2}) rotate(${angle})`);
      }
    }
    frame = moving.length ? requestAnimationFrame(animateFlow) : 0;
  }

  function startFlow(layer, runs, physical) {
    if (frame) cancelAnimationFrame(frame);
    const previous = new Map(moving.map(row => [row.d,row.offset]));
    moving = [];
    frame = 0;
    if (!$('#flow-toggle').checked || !simulation.powered) return;
    const markers = el('g',{class:'current-flow','aria-hidden':'true',
      fill:physical ? '#fff2ac' : '#5de3fe',stroke:physical ? '#a02b09' : '#103446',
      'stroke-linejoin':'round','stroke-width':physical ? 1 : .85});
    Layout.flowPaths(runs,simulation.wireCurrents).forEach(run => {
      const {d,current} = run;
      const path = el('path',{d}), length = path.getTotalLength();
      if (!Number.isFinite(length) || length < 8) return;
      const speed = Sim.flowSpeed(current);
      const count = Math.min(128, Math.max(1, Math.round(length/(physical ? 76 : 56))));
      const spacing = length/count;
      const group = el('g',{'data-current':current,'data-speed':speed});
      const arrows = [];
      for (let j = 0; j < count; j++) {
        const arrow = el('path',{d:physical
          ? 'M7 0L-3.5 -5L-2 -1.7H-8V1.7H-2L-3.5 5Z'
          : 'M5.5 0L-4 -4.2L-2 0L-4 4.2Z'});
        group.appendChild(arrow);
        arrows.push(arrow);
      }
      markers.appendChild(group);
      moving.push({path,d,speed,length,spacing,arrows,offset:previous.get(d) ?? spacing*.5});
    });
    if (!moving.length) return;
    layer.appendChild(markers);
    const now = performance.now();
    if (!previous.size) lastTime = now;
    animateFlow(now);
  }

  function render() {
    var svg = $('#stage');
    var an = getAnalysis();
    // 复用相同接线和参数的仿真结果。
    var inputs = JSON.stringify(state.components.map(c => c.props));
    if (simulation?.netInfo !== an.netInfo || inputs !== simulation.inputs) {
      simulation = {...Sim.simulate(state, an.netInfo), netInfo:an.netInfo, inputs};
    }
    var wire = Layout.wireColor(state.view);

    var meters = state.components.filter(c => simulation.readings[c.id].unit);
    $('#meter-strip').textContent = meters.map(c => labelFor(c)+' · '+readingText(c,simulation.readings[c.id])).join('     ');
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
    var caps = el('g', {class:'layer-caps'});
    var gComps = el('g', { class: 'layer-comps' });

    bundle.runs.forEach(function (s) {
      gRoutes.appendChild(el('path', { d: s.d, class: 'wire', style: '--wc:' + wire }));
    });
    const physical = state.view === 'pictorial';
    if (physical) {
      drawCable(gRoutes,bundle.runs.map(r => r.d).join(' '));
      // 跨线拱桥投影落在下层电线上，和真正的汇流点区分开。
      drawCable(gRoutes,bundle.runs.flatMap(r => r.bridges).join(' '));
    }
    bundle.junctions.forEach(function (p) {
      gRoutes.appendChild(el('circle', {cx:p.x, cy:p.y, r:physical ? 5 : 4, class:'junction-dot', style:'--wc:'+wire}));
      if (physical) gRoutes.appendChild(el('circle',{cx:p.x,cy:p.y,r:5.2,fill:'url(#lab-splice)'}));
    });
    const highlight = ui.rewire?.id || ui.selWire;
    if (highlight) {
      for (const run of bundle.runs) {
        if (run.wireIds.includes(highlight)) gRoutes.appendChild(el('path',{
          d:run.d, class:'wire-sel-overlay', 'stroke-dasharray':ui.rewire ? '5 4' : null
        }));
      }
    }
    bundle.runs.forEach(function (s) {
      if (!s.wireIds.length) return;
      gHits.appendChild(el('path', {
        d: s.d, class: 'wire-hit',
        'data-wire': s.wireIds[0], 'data-wires': s.wireIds.join(',')
      }));
    });
    state.components.forEach(function (c) {
      gComps.appendChild(renderComp(c));
      if (state.view === 'pictorial') {
        var cap = el('g', { transform: 'translate('+c.x+','+c.y+') rotate('+c.rot+')' });
        cap.innerHTML = Parts.get(c.part).caps;
        caps.appendChild(cap);
      }
    });
    vp.append(gHits, gComps, gRoutes, caps);
    if (ui.pendingPin) vp.appendChild(el('path', {class:'preview'}));
    svg.appendChild(vp);
    startFlow(gRoutes,bundle.runs,physical);
    svg.classList.toggle('wiring', !!ui.pendingPin);
    $('#empty').hidden = !!state.components.length;
    $('#btn-undo').disabled = !history.length;
    $('#btn-redo').disabled = !future.length;
    for (var id of ['clear','tidy','fit','png','svg','share']) $('#btn-'+id).disabled = !state.components.length;
    transformStage();
    var report = {...an, issues:simulation.issues.concat(an.issues)};
    renderStatus(report);
    renderIssuePanel(report);
    updateElectrical();
    var live = $('#live');
    live.hidden = !state.components.length;
    var error = simulation.issues.some(i => i.level === 'error');
    live.className = error ? 'alert' : simulation.powered ? 'on' : '';
    live.textContent = error ? '仿真异常 · 检查接线' : '直流仿真 · ' +
      (!an.source ? '无电源' : simulation.powered ? '通电' : '无电流');
  }

  function labelFor(c) {
    var code = Parts.get(c.part).code;
    var group = state.components.filter(o => Parts.get(o.part).code === code);
    return code + (group.length === 1 ? '' : String(group.indexOf(c)+1).replace(/\d/g, n => '₀₁₂₃₄₅₆₇₈₉'[n]));
  }
  function pinLabel(ref) {
    var c = byId(ref.c), def = Parts.get(c.part);
    var pin = def.fixedPosts ? (ref.p === 'a' ? '正极' : '负极') : ref.p.toUpperCase();
    if (c.part === 'rheostat') pin = ref.p === 'a' ? '滑片端' : '电阻丝端';
    return labelFor(c) + ' ' + def.short + ' ' + pin;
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

  function number(x) {
    return String(Number(Math.abs(x) < .1 ? x.toPrecision(3) : x.toFixed(3)));
  }

  function readingText(c, dc) {
    if (dc.invalid) return '—';
    if (dc.unit) return number(dc.value)+' '+dc.unit + (dc.warning ? ' · '+dc.warning : '');
    if (c.part === 'battery') return number(Sim.value(c))+' V';
    if (c.part === 'rheostat' || c.part === 'resistor') return number(dc.r)+' Ω';
    return '';
  }

  function updateElectrical() {
    var out = $('#electrical'), c = byId(ui.sel);
    if (!out || !c) return;
    var dc = simulation.readings[c.id];
    if (dc.invalid) { out.textContent = '接线异常，暂停显示读数'; return; }
    out.textContent = dc.unit ? readingText(c,dc) :
      (c.part === 'rheostat' ? '接入 '+number(dc.r)+' Ω · ' : '') +
      number(Math.abs(dc.v))+' V · '+number(Math.abs(dc.i))+' A' +
      (c.part === 'bulb' ? ' · '+number(Math.abs(dc.v*dc.i))+' W' : '');
  }

  function renderComp(c) {
    var def = Parts.get(c.part);
    var g = el('g', {
      class: 'comp' + (ui.sel === c.id ? ' sel' : ''),
      'data-id': c.id,
      transform: 'translate(' + c.x + ',' + c.y + ')'
    });

    var dc = simulation.readings[c.id];
    if (c.part === 'switch') g.setAttribute('data-switch', c.props.closed ? 'closed' : 'open');
    var b = Parts.bbox(c, state.view);
    g.appendChild(el('rect', {
      x: -b.w / 2, y: -b.h / 2, width: b.w, height: b.h,
      class: 'hit', rx: 6
    }));

    var inner = el('g', { transform: c.rot ? 'rotate(' + c.rot + ')' : '' });
    var art = state.view === 'schematic' ? def.schematic(c.props) : def.body(c.props,dc);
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
      if (dc.light) {
        body.prepend(el('circle',{r:c.part === 'led' ? 11 : 16, fill:'#ffbb36', opacity:dc.light*.85}));
      }
      if (c.part === 'rheostat') {
        body.appendChild(el('rect', {'data-slider':'', x:(c.props.pct ?? .5)*36-26, y:-26,
          width:16, height:23, fill:'transparent'}));
      }
    }
    applyUprightTags(body, c.rot || 0);
    inner.appendChild(body);

    var pins = state.view === 'schematic' ? def.pins : def.posts;
    pins.forEach(function (p) {
      var g2 = el('g', { class:'pin', 'data-pin':p.id, 'data-option':p.option || '' });
      g2.appendChild(el('circle', { cx:p.x, cy:p.y, r:state.view === 'schematic' ? 9 : 12, class:'pin-hit' }));
      var pending = ui.pendingPin;
      if (pending && pending.c === c.id && pending.p === p.id && pending.option === (p.option || '')) {
        g2.appendChild(el('circle', {cx:p.x, cy:p.y, r:14, class:'pin-active'}));
      }
      inner.appendChild(g2);
    });
    g.appendChild(inner);

    var physical = state.view === 'pictorial';
    var text = readingText(c,dc);
    if (physical || text) {
      var vertical = Math.abs(c.rot % 180) === 90;
      var above = physical && dc.unit && !c.rot;
      var label = el('text', {
        x: vertical ? b.w/2 + 9 : 0,
        y: vertical ? 5 : above ? -b.h/2-8 : b.h/2 + (physical ? 18 : 8),
        'text-anchor':vertical ? 'start' : 'middle',
        'font-size':physical ? 17 : 12, 'font-family':'Arial, sans-serif', fill:'#f5f5f5', class:'reading'
      });
      var code = labelFor(c);
      if (physical && (!dc.unit || code.length > 1)) label.textContent = code + (text ? ' = ' : '');
      if (text) {
        var span = el('tspan', {fill:dc.invalid || dc.warning ? '#ffa882' : dc.unit ? '#84e8c4' : '#c4ceda'});
        span.textContent = text;
        label.appendChild(span);
      }
      g.appendChild(label);
    }
    return g;
  }

  function renderStatus(an) {
    $('#status-left').textContent = '元件 ' + state.components.length + ' · 导线 ' + state.wires.length +
      (an.source ? ' · ' + topologyName(an) : '') +
      (state.components.some(c => c.part === 'switch' && !c.props.closed) ? ' · 有开关断开' : '');
    $('#details-toggle').textContent = '属性与检查' + (an.issues.length && state.components.length ? ' ('+an.issues.length+')' : '');
  }

  function topologyName(an) {
    if (!an.spTree) return an.source ? (an.ok ? '非标准支路拓扑' : '回路未闭合') : '无电源';
    if (an.parallelCount === 0) return an.ok ? '单回路串联' : '串联未闭合';
    if (an.spTree.kind === 'parallel') return '并联电路';
    return '串并联混合';
  }

  function renderIssuePanel(an) {
    var box = $('#issues');
    if (!state.components.length) { box.textContent = '等待添加元件'; return; }
    if (!an.issues.length) {
      box.innerHTML = '<div class="ok">✓ 未发现接线问题</div>';
      return;
    }
    box.innerHTML = an.issues.map(function (i) {
      var tag = i.comp ? 'button' : 'div';
      var target = i.comp ? ' data-comp="'+esc(i.comp)+'"' : '';
      return '<'+tag+target+' class="issue '+i.level+'">' +
        (i.comp ? labelFor(byId(i.comp)) + ' · ' : '') + esc(i.msg) + '</'+tag+'>';
    }).join('');
  }

  function world(e) {
    var b = $('#canvas').getBoundingClientRect();
    return { x: (e.clientX - b.left - ui.tx) / ui.scale, y: (e.clientY - b.top - ui.ty) / ui.scale };
  }

  function zoomAt(scale, x, y) {
    var box = $('#canvas');
    x ??= box.clientWidth / 2;
    y ??= box.clientHeight / 2;
    scale = Math.min(4, Math.max(.12, scale));
    ui.tx = x - (x - ui.tx) * scale / ui.scale;
    ui.ty = y - (y - ui.ty) * scale / ui.scale;
    ui.scale = scale;
    transformStage();
  }

  function transformStage() {
    $('#stage > g').setAttribute('transform', `translate(${ui.tx} ${ui.ty}) scale(${ui.scale})`);
    $('#btn-reset-view').textContent = Math.round(ui.scale * 100) + '%';
    updateFloatTools();
  }

  function resetInteraction() {
    ui.rewire = ui.drag = ui.pendingPin = ui.sel = ui.selWire = ui.selWireAt = ui.selWireGroup = null;
    setHint('');
  }

  // 保存具体的接线柱，直到连线完成才把量程/端子选择写入模型。
  function pinRef(g) {
    return { c:g.closest('.comp').dataset.id, p:g.dataset.pin, option:g.dataset.option || '' };
  }
  function samePin(a, b) { return a && b && a.c === b.c && a.p === b.p; }
  function nearestPin(e) {
    var direct = e.target.closest('.pin');
    if (direct) return direct;
    var body = e.target.closest('.comp');
    var best = null, distance = e.pointerType === 'touch' ? 21 : 14;
    if (body && !ui.pendingPin) distance = Math.min(distance, 24 * ui.scale);
    for (var g of $$('#stage .pin')) {
      var r = g.firstElementChild.getBoundingClientRect();
      var d = Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
      if (d <= r.width/2) return g;
      if (d < distance) { distance = d; best = g; }
    }
    return best;
  }
  function previewWire(e) {
    var start = $('#stage .pin-active');
    if (!start) return;
    var target = nearestPin(e);
    $('#stage .target')?.classList.remove('target');
    target?.classList.add('target');
    function center(circle) {
      var r = circle.getBoundingClientRect();
      return world({clientX:r.left + r.width/2, clientY:r.top + r.height/2});
    }
    var a = center(start), b = target ? center(target.firstElementChild) : world(e);
    $('#stage .preview').setAttribute('d', `M${a.x} ${a.y}L${b.x} ${b.y}`);
  }

  function choosePost(ref) {
    if (state.view !== 'pictorial') return;
    var c = byId(ref.c);
    var alt = Parts.get(c.part).posts.find(p => p.id === ref.p && p.option);
    if (alt) c.props[alt.option] = !!ref.option;
  }

  function connect(end) {
    var start = ui.pendingPin, original = ui.rewire;
    resetInteraction();
    if (!end || samePin(start,end)) {
      if (end && start.option !== end.option) setHint('这两个接线柱共用一个端子，请换接另一端。');
      render();
      return;
    }
    if (state.wires.some(w => samePin(w.a,start) && samePin(w.b,end) || samePin(w.b,start) && samePin(w.a,end))) {
      render();
      setHint('这两个端子已连接。');
      return;
    }
    for (var ref of [start,end]) {
      if (state.view === 'pictorial' && (Parts.pinFor(byId(ref.c), ref.p, state.view).option || '') !== ref.option &&
          state.wires.some(w => w !== original && (samePin(w.a,ref) || samePin(w.b,ref)))) {
        setHint('这个端子已接线。请在属性中切换接线柱，或先删除原导线。');
        select(ref.c);
        return;
      }
    }
    choosePost(start);
    choosePost(end);
    var a = {c:start.c,p:start.p}, b = {c:end.c,p:end.p};
    if (original) Object.assign(original,{a,b});
    else state.wires.push({id:uid('w'),a,b});
    viewBuses = {pictorial:null,schematic:null};
    invalidate();
    commit('wire');
  }

  function bindCanvas() {
    var svg = $('#stage');
    var lastTap = null, pinch = null;
    // 第二根手指落下时取消单指编辑，保持双指中心下的世界坐标不变。
    function span(touches) {
      var [a,b] = touches, rect = svg.getBoundingClientRect();
      return {x:(a.clientX+b.clientX)/2-rect.left, y:(a.clientY+b.clientY)/2-rect.top,
        distance: Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY))};
    }
    svg.addEventListener('touchstart', e => {
      if (e.touches.length !== 2) return;
      cancelEdit();
      lastTap = null;
      var mid = span(e.touches);
      pinch = {...mid, scale:ui.scale, tx:ui.tx, ty:ui.ty};
    });
    svg.addEventListener('touchmove', e => {
      if (!pinch || e.touches.length !== 2) return;
      var mid = span(e.touches);
      ui.scale = Math.max(.12, Math.min(4, pinch.scale*mid.distance/pinch.distance));
      ui.tx = mid.x - (pinch.x-pinch.tx)*ui.scale/pinch.scale;
      ui.ty = mid.y - (pinch.y-pinch.ty)*ui.scale/pinch.scale;
      transformStage();
    });
    svg.addEventListener('touchend', () => { pinch = null; });
    svg.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || !e.isPrimary || ui.drag) return;
      $('#details').classList.remove('open');
      var pin = !ui.pendingPin && e.target.closest('[data-slider]') ? null : nearestPin(e);
      var pos = world(e);
      var comp = e.target.closest('.comp'), wire = e.target.closest('.wire-hit');
      var d = { pointer:e.pointerId, x:e.clientX, y:e.clientY, moved:false };
      svg.setPointerCapture(e.pointerId);
      if (pin) {
        lastTap = null;
        if (!ui.pendingPin) {
          resetInteraction();
          ui.pendingPin = pinRef(pin);
          d.first = true;
          render();
          renderInspector();
          setHint(pinLabel(ui.pendingPin) + ' · 选择另一端，点空白取消');
        }
        d.mode = 'wire';
      } else {
        if (ui.pendingPin) { resetInteraction(); render(); }
        setHint('');
        if (comp) {
          d.id = comp.dataset.id;
          var c = byId(d.id);
          d.mode = e.target.closest('[data-slider]') ? 'slider' : 'move';
          d.pct = c.props.pct ?? .5;
          d.start = {x:c.x,y:c.y};
          d.dx = pos.x - c.x;
          d.dy = pos.y - c.y;
          select(c.id);
        } else {
          lastTap = null;
          if (wire) {
            var group = wire.dataset.wires.split(',');
            var index = group.indexOf(ui.selWire);
            var cycle = index >= 0 && ui.selWireAt && Math.hypot(pos.x-ui.selWireAt.x,pos.y-ui.selWireAt.y) < 24/ui.scale;
            selectWire(group[cycle ? (index+1)%group.length : 0],pos,group);
          } else select(null);
          d.mode = 'pan';
          d.tx = ui.tx;
          d.ty = ui.ty;
        }
      }
      ui.drag = d;
    });

    svg.addEventListener('pointermove', function (e) {
      var d = ui.drag;
      if (!e.isPrimary || d && e.pointerId !== d.pointer) return;
      if (ui.pendingPin) previewWire(e);
      if (!d || !d.moved && Math.hypot(e.clientX-d.x,e.clientY-d.y) < 4) return;
      d.moved = true;
      if (d.mode === 'pan') {
        ui.tx = d.tx + e.clientX - d.x;
        ui.ty = d.ty + e.clientY - d.y;
        transformStage();
      } else if (d.id) {
        var c = byId(d.id), p = world(e);
        if (d.mode === 'slider') {
          var angle = c.rot * Math.PI / 180;
          var axis = (p.x-c.x-d.dx)*Math.cos(angle) + (p.y-c.y-d.dy)*Math.sin(angle);
          var pct = Math.round(Math.max(0, Math.min(1, axis/(state.view === 'pictorial' ? 144 : 36)+d.pct))*100)/100;
          if (pct === c.props.pct) return;
          c.props.pct = pct;
          $('#p-pct').value = c.props.pct * 100;
          $('#pct-value').textContent = $('#p-pct').value + '%';
        } else {
          var x = snap(p.x - d.dx), y = snap(p.y - d.dy);
          if (c.x === x && c.y === y) return;
          c.x = x; c.y = y;
          viewBuses[state.view] = null;
        }
        render();
      }
    });

    svg.addEventListener('pointerup', function (e) {
      var d = ui.drag;
      if (!d || d.pointer !== e.pointerId) return;
      ui.drag = null;
      if (d.mode === 'wire') {
        var target = nearestPin(e);
        if (!d.first || d.moved) connect(target && pinRef(target));
      } else if (d.id && d.moved) {
        lastTap = null;
        var c = byId(d.id);
        if (d.mode === 'move' && !boxFree(c,c.id,state.view)) {
          c.x = d.start.x;
          c.y = d.start.y;
          setHint('此处已有元件，已回到原位。');
        }
        saveCurrentPositions();
        commit(d.mode);
      } else if (d.mode === 'move' && byId(d.id).part === 'switch') {
        lastTap = null;
        $('#p-closed').click();
      } else if (d.mode === 'move') {
        if (lastTap && lastTap.id === d.id && e.timeStamp-lastTap.time < 360) {
          lastTap = null;
          rotate90();
        } else lastTap = {id:d.id,time:e.timeStamp};
      }
    });
    svg.addEventListener('pointercancel', cancelEdit);
    svg.addEventListener('lostpointercapture', function(e) {
      if (ui.drag?.pointer === e.pointerId) cancelEdit();
    });
    svg.addEventListener('wheel', function (e) {
      e.preventDefault();
      if (ui.drag) return;
      var r = svg.getBoundingClientRect();
      zoomAt(ui.scale * Math.exp(-Math.sign(e.deltaY) * .10), e.clientX-r.left, e.clientY-r.top);
      if (ui.pendingPin) previewWire(e);
    }, {passive:false});
  }

  function cancelEdit() {
    if (ui.drag?.id) restore(prev);
    resetInteraction();
    render();
    renderInspector();
  }
  function snap(v) { return Math.round(v / 8) * 8; }
  function rotate90() {
    var c = byId(ui.sel);
    if (!c) return;
    c.rot = (c.rot + 90) % 360;
    viewBuses[state.view] = null;
    saveCurrentPositions();
    commit('rotate');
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
  function bindPalette() {
    var palette = $('#palette');
    var drag = null, dropped = false;
    palette.addEventListener('pointerdown', function(e) {
      var b = e.target.closest('.pbtn');
      if (!b || !e.isPrimary || e.button !== 0) return;
      dropped = false;
      drag = {id:b.dataset.part, x:e.clientX, y:e.clientY, pointer:e.pointerId};
      b.setPointerCapture(e.pointerId);
    });
    palette.addEventListener('pointermove', function(e) {
      if (!drag || drag.pointer !== e.pointerId) return;
      if (!drag.ghost) {
        if (Math.hypot(e.clientX-drag.x, e.clientY-drag.y) < 6) return;
        var ghost = drag.ghost = e.target.querySelector('svg').cloneNode(true);
        var b = Parts.bbox({part:drag.id,x:0,y:0},state.view);
        ghost.id = 'drag-preview';
        ghost.setAttribute('width', b.w * ui.scale);
        ghost.setAttribute('height', b.h * ui.scale);
        document.body.appendChild(ghost);
      }
      drag.ghost.style.left = e.clientX+'px';
      drag.ghost.style.top = e.clientY+'px';
    });
    function finish(e) {
      if (!drag || drag.pointer !== e.pointerId) return;
      var d = drag;
      drag = null;
      if (!d.ghost) return;
      d.ghost.remove();
      dropped = true;
      if (e.type === 'pointerup' && document.elementFromPoint(e.clientX,e.clientY)?.closest('#canvas')) {
        addPart(d.id,world(e));
      }
    }
    palette.addEventListener('pointerup',finish);
    palette.addEventListener('pointercancel',finish);
    palette.addEventListener('click', e => {
      var b = e.target.closest('.pbtn');
      if (b && (!dropped || !e.detail)) addPart(b.dataset.part);
    });
  }

  function addPart(partId, at) {
    var box = $('#canvas');
    var mid = at || {x:(box.clientWidth/2-ui.tx)/ui.scale, y:(box.clientHeight/2-ui.ty)/ui.scale};
    var c = {id:'', part:partId, x:snap(mid.x), y:snap(mid.y), rot:0, props:{}};
    var size = Parts.bbox(c,state.view);
    var best = Infinity, position;
    // 在点击位置附近找空位，优先选择当前视口内的位置。
    for (var ring = 0; ring < 80 && ring * 32 <= best; ring++) {
      for (var i = -ring; i <= ring; i++) {
        for (var j = -ring; j <= ring; j++) {
          if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
          c.x = snap(mid.x) + i*32; c.y = snap(mid.y) + j*32;
          var sx = c.x*ui.scale+ui.tx, sy = c.y*ui.scale+ui.ty;
          var offscreen = Math.min(sx,box.clientWidth-sx) < size.w*ui.scale/2+10 ||
            Math.min(sy,box.clientHeight-50-sy) < size.h*ui.scale/2+18;
          var cost = Math.hypot(i,j)*32 + (offscreen && !at ? 220 : 0);
          if (cost < best && boxFree(c,null,state.view)) {
            position = {x:c.x,y:c.y}; best = cost;
          }
        }
      }
    }
    if (!position) { setHint('请移到空白区域再添加。'); return; }
    resetInteraction();
    Object.assign(c,position);
    c.id = uid('c');
    state.components.push(c);
    ui.sel = c.id;
    saveCurrentPositions();
    invalidate();
    commit('add');
    var r = $('#stage .sel').getBoundingClientRect(), canvas = box.getBoundingClientRect();
    if (r.left < canvas.left || r.right > canvas.right || r.top < canvas.top || r.bottom > canvas.bottom-40) fitView();
  }


  function deleteSelected() {
    if (ui.drag || !(ui.sel || ui.selWire)) return;
    viewBuses = {pictorial:null,schematic:null};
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
    delete state.viewPos.pictorial[id];
    delete state.viewPos.schematic[id];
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
    var c = byId(ui.sel);
    var action = $('#float-action');
    action.hidden = c?.part !== 'switch';
    if (!action.hidden) action.textContent = c.props.closed ? '断开' : '闭合';
    // 世界坐标 → 画布坐标
    var sx = a.x * ui.scale + ui.tx;
    var sy = a.y * ui.scale + ui.ty - 10;
    // #canvas 是 overflow:hidden，按钮有一半出界就会被裁掉而点不到，必须夹在画布内
    var w = box.offsetWidth, h = box.offsetHeight;
    var boxW = $('#canvas').clientWidth;
    box.style.left = Math.round(Math.max(w / 2 + 4, Math.min(boxW - w / 2 - 4, sx))) + 'px';
    box.style.top = Math.round(Math.min($("#canvas").clientHeight - 4, Math.max(h + 4, sy))) + 'px';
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
    var moved = false, initial = c.rot;
    var startAngle = Math.atan2(e.clientY - cy, e.clientX - cx);

    function onMove(ev) {
      if (!moved && Math.hypot(ev.clientX-e.clientX, ev.clientY-e.clientY) < 4) return;
      var deg = initial + (Math.atan2(ev.clientY - cy, ev.clientX - cx) - startAngle) * 180 / Math.PI;
      var step = ev.shiftKey ? 1 : 15;
      c.rot = ((Math.round(deg / step) * step) % 360 + 360) % 360;
      moved = true;
      state.viewPos[state.view][c.id] = { x: c.x, y: c.y, rot: c.rot };
      viewBuses[state.view] = null;
      render();
    }
    function onUp(event) {
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (event.type === 'pointercancel') { restore(prev); cancelEdit(); }
      else if (moved) commit('rotate');
      else rotate90();
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  /** 选中项正上方的世界坐标锚点 */
  function selectionAnchor() {
    if (ui.sel) {
      var c = byId(ui.sel);
      if (!c) return null;
      var above = state.view === 'pictorial' && !c.rot && Parts.get(c.part).category === 'meter';
      return { x: c.x, y: c.y - Parts.bbox(c, state.view).h / 2 - (above ? 24 : 0) };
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
    if (hint) return hint;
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

  function switchToView(target) {
    if (target !== 'pictorial' && target !== 'schematic') return;
    if (target === state.view) return;
    saveCurrentPositions();
    resetInteraction();
    state.view = target;
    invalidate();
    ensureViewLayout(target, false);
    prev = snapshot();
    save(); render(); renderInspector();
    renderViewBtns();
    fitView();
  }

  function tidy() {
    if (!state.components.length) { setHint('请先添加元件。'); return; }
    invalidate();
    resetInteraction();
    ensureViewLayout(state.view, true);
    commit('tidy');
    fitView();
    setHint('已按规范重新排布当前视图。');
  }

  function loadDemo() {
    resetInteraction();
    state.components = []; state.wires = []; state.seq = 1;
    var B = 'c1', S = 'c2', A = 'c3', L = 'c4', V = 'c5', R = 'c6';
    state.components = [
      { id: B, part: 'battery',   x: 0, y: 0, rot: 0, props: {} },
      { id: S, part: 'switch',    x: 0, y: 0, rot: 0, props: { closed: true } },
      { id: A, part: 'ammeter',   x: 0, y: 0, rot: 0, props: {low:true} },
      { id: L, part: 'bulb',      x: 0, y: 0, rot: 0, props: {} },
      { id: V, part: 'voltmeter', x: 0, y: 0, rot: 0, props: {low:true} },
      { id: R, part: 'rheostat', x: 0, y: 0, rot: 0, props: {pct:.5} }
    ];
    state.seq = 7;
    function w(a, ap, b, bp) {
      state.wires.push({ id: uid('w'), a: { c: a, p: ap }, b: { c: b, p: bp } });
    }
    w(B, 'a', R, 'b');
    w(R, 'a', S, 'a');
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
    // 示例让开关、滑片和两只电表都在首屏。
    var positions = [[410,427],[735,86],[410,75],[135,99],[135,295],[735,417]];
    state.components.forEach((c,i) => { [c.x,c.y] = positions[i]; });
    saveCurrentPositions();
    commit('demo');
    renderViewBtns();
    fitView();
    setHint('点开关控制通断，拖动变阻器滑片，观察灯泡和电表。');
  }

  function clearAll() {
    resetInteraction();
    state.components = []; state.wires = [];
    state.viewPos = { pictorial: {}, schematic: {} };
    state.laidOut = { pictorial: false, schematic: false };
    viewBuses = { pictorial: null, schematic: null };
    ui.sel = null; ui.selWire = null;
    invalidate();
    commit('clear');
    ui.scale = 1; ui.tx = ui.ty = 0; render(); setHint('已清空，可撤销恢复。');
  }

  /* =====================================================
   * 导出
   * ===================================================== */
  function svgMarkup() {
    // 从画布复制绘图层，删除交互元素。导出与在线预览共用同一套标号和接线柱。
    var drawing = $('#stage > g').cloneNode(true);
    var physical = state.view === 'pictorial';
    var wire = Layout.wireColor(state.view);
    drawing.querySelectorAll('.layer-hits,.hit,.pin,.preview,.wire-sel-overlay').forEach(n => n.remove());
    drawing.querySelectorAll('.wire').forEach(n => {
      n.removeAttribute('style');
      n.setAttribute('fill','none');
      n.setAttribute('stroke',wire);
      n.setAttribute('stroke-width','2.4');
      n.setAttribute('stroke-linecap','round');
    });
    drawing.querySelectorAll('.junction-dot').forEach(n => {
      n.removeAttribute('style');
      n.setAttribute('fill',wire);
    });
    if (physical) {
      drawing.querySelectorAll('.reading').forEach(n => n.setAttribute('fill','#20242b'));
      drawing.querySelectorAll('.reading tspan').forEach(n => n.setAttribute('fill',
        n.getAttribute('fill') === '#ffa882' ? '#ad3a15' : '#115b4c'));
    } else {
      drawing.querySelectorAll('.sym-text').forEach(n => n.setAttribute('fill',wire));
    }
    var {minX,minY,w,h} = bounds();
    drawing.setAttribute('transform','translate(' + (32-minX) + ' ' + (32-minY) + ')');
    return '<svg xmlns="http://www.w3.org/2000/svg" width="'+Math.ceil(w+64)+'" height="'+Math.ceil(h+64)+'">' +
      (state.view === 'pictorial' ? window.CircuitArt.defs : '') +
      '<rect width="100%" height="100%" fill="'+(physical ? '#ffffff' : '#141619')+'"/>' +
      drawing.outerHTML.replaceAll('var(--wire)',wire) + '</svg>';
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
      var m = Math.min(4, 8192 / Math.max(img.width,img.height), Math.sqrt(32000000 / (img.width*img.height)));
      c.width = img.width * m; c.height = img.height * m;
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(b => b ? download(b, '电路图.png') : setHint('图片过大，请改用 SVG 导出。'), 'image/png');
    };
    img.onerror = () => setHint('图片生成失败，请改用 SVG 导出。');
    img.src = url;
  }

  function exportJSON() {
    saveCurrentPositions();
    var data = JSON.stringify({
      version: 3,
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
        readCircuit(JSON.parse(r.result));
        resetInteraction();
        commit('import');
        renderViewBtns();
        renderInspector();
        fitView();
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
    if (!navigator.clipboard) { prompt('复制分享链接', link); return; }
    navigator.clipboard.writeText(link).then(function () {
      setHint('分享链接已复制到剪贴板。');
    }, function () {
      prompt('复制这个链接：', link);
    });
  }

  function setHint(msg) {
    var h = $('#hint');
    h.textContent = msg || '';
    clearTimeout(setHint.timer);
    if (msg && !ui.pendingPin) setHint.timer = setTimeout(() => setHint(''),3800);
  }

  /* =====================================================
   * 侧栏
   * ===================================================== */
  function renderPalette() {
    var physical = state.view === 'pictorial';
    $('#palette').innerHTML = ['battery','switch','bulb','resistor','ammeter','voltmeter','rheostat','motor','led','fuse'].map(id => {
      var d = Parts.get(id);
      var b = Parts.bbox({part:id,x:0,y:0},state.view);
      var raw = physical ? d.pictorial({}) : '<g stroke="var(--wire)" fill="none" stroke-width="2.4">'+d.schematic({})+'</g>';
      return '<button class="pbtn" data-part="'+id+'" title="'+d.name+'"><svg aria-hidden="true" viewBox="'+
        [b.x-4,b.y-4,b.w+8,b.h+8].join(' ')+'">'+raw+'</svg>'+d.name+'</button>';
    }).join('');
  }

  function renderInspector() {
    var box = $('#inspector');

    if (ui.selWire) {
      var w = wireById(ui.selWire);
      var amps = simulation.wireCurrents[ui.selWire];
      var flowText = w && simulation.readings[w.a.c].invalid ? '—' : number(Math.abs(amps)) + ' A';
      var grp = (ui.selWireGroup || []).filter(function (id) { return !!wireById(id); });
      var extra = grp.length > 1
        ? '<div class="muted">此处合并显示了 ' + grp.length + ' 根同节点导线（当前第 ' +
          (grp.indexOf(ui.selWire) + 1) + ' 根），原地再点可切换。</div>'
        : '';
      box.innerHTML = w
        ? '<div class="ins-title">导线 · ' + flowText + '</div><div class="muted">' +
            esc(pinLabel(w.a)) + (amps > 0 ? ' → ' : amps < 0 ? ' ← ' : ' ↔ ') + esc(pinLabel(w.b)) + '</div>' + extra +
            '<div class="row"><button data-end="a"></button><button data-end="b"></button></div>' +
            '<button class="danger" id="p-del">删除该导线</button>'
        : '<div class="muted">选择元件或导线查看属性</div>';
      if (w) {
        $('#p-del').onclick = deleteSelected;
        box.querySelectorAll('[data-end]').forEach(btn => {
          btn.textContent = '改接 ' + labelFor(byId(w[btn.dataset.end].c)) + ' 端';
          btn.onclick = () => {
            var fixed = w[btn.dataset.end === 'a' ? 'b' : 'a'];
            resetInteraction();
            ui.rewire = w;
            ui.pendingPin = {...fixed,option:Parts.pinFor(byId(fixed.c),fixed.p,state.view).option || ''};
            $('#details').classList.remove('open');
            render(); renderInspector();
            setHint('保留 ' + pinLabel(fixed) + '，点选新接线柱，按 Esc 取消');
          };
        });
      }
      return;
    }

    var c = ui.sel && byId(ui.sel);
    if (!c) {
      box.innerHTML = '<div class="muted">点开关控制通断，拖动滑片调节电阻。选中电源或负载可修改参数。</div>';
      return;
    }
    var def = Parts.get(c.part);
    var html = '<div class="ins-title">' + labelFor(c) + ' · ' + def.name + '</div>';
    html += '<div id="electrical"></div>';
    var spec = Sim.parameters[c.part];
    if (spec) html += '<label class="row">'+spec.label+'<input id="p-value" type="number" step="any" required min="'+
      spec.min+'" max="'+spec.max+'" value="'+Sim.value(c)+'">'+spec.unit+'</label>';
    if (c.part === 'switch') {
      html += '<label class="row"><input type="checkbox" id="p-closed"' +
        (c.props.closed ? ' checked' : '') + '> 开关闭合</label>';
    }
    if (c.part === 'rheostat') {
      html += '<label class="row">滑片位置 <input type="range" id="p-pct" min="0" max="100" value="' +
        Math.round((c.props.pct ?? .5) * 100) + '"><output id="pct-value">'+Math.round((c.props.pct ?? .5)*100)+'%</output></label>';
      html += '<div class="muted">一上一下接线，可直接拖动滑片。</div>';
      for (var [key,name,first,second] of [['upperLeft','上端','右','左'],['lowerRight','下端','左','右']]) {
        html += '<label class="row">'+name+'<select data-option="'+key+'"><option>'+first+'</option><option'+(c.props[key]?' selected':'')+'>'+second+'</option></select></label>';
      }
    }
    if (def.category === 'meter') {
      var amp = c.part === 'ammeter';
      html += '<label class="row">量程<select data-option="low"><option>'+(amp?'3 A':'15 V')+'</option><option'+(c.props.low?' selected':'')+'>'+(amp?'0.6 A':'3 V')+'</option></select></label><div class="muted">正向用红柱接高电位端，读数随接线实时更新。</div>';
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

    updateElectrical();
    if (spec) {
      var field = $('#p-value');
      field.onchange = () => {
        if (!field.validity.valid) {
          field.value = Sim.value(c);
          setHint('请输入 '+spec.min+' 至 '+spec.max+' '+spec.unit+' 的数值。');
          return;
        }
        c.props[spec.key] = field.valueAsNumber;
        commit('value');
      };
      field.onkeydown = e => { if (e.key === 'Enter') field.blur(); };
    }
    box.querySelectorAll('[data-option]').forEach(select => {
      select.onchange = () => {
        c.props[select.dataset.option] = select.selectedIndex === 1;
        commit('post');
      };
    });
    var closed = $('#p-closed');
    if (closed) closed.onchange = function () {
      c.props.closed = closed.checked; invalidate(); commit('prop');
    };
    var pct = $('#p-pct');
    if (pct) pct.oninput = function () {
      c.props.pct = pct.value / 100;
      $('#pct-value').textContent = pct.value+'%';
      render();
    };
    if (pct) pct.onchange = () => commit('slider');
    $('#p-rot').onchange = function (e) {
      c.rot = +e.target.value;
      state.viewPos[state.view][c.id] = { x: c.x, y: c.y, rot: c.rot };
      viewBuses[state.view] = null;
      invalidate(); commit('rot');
    };
    $('#p-del').onclick = deleteSelected;
  }

  function renderViewBtns() {
    renderPalette();
    $$('.viewbtn').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.view === state.view));
      b.classList.toggle('on', b.getAttribute('data-view') === state.view);
    });
  }
  function $$(s) { return Array.prototype.slice.call(document.querySelectorAll(s)); }

  /* =====================================================
   * 启动
   * ===================================================== */
  function init() {
    $('#materials').innerHTML = window.CircuitArt.defs;
    bindCanvas();
    bindPalette();
    $('#details-toggle').onclick = () => $('#details').classList.toggle('open');
    $('#issues').onclick = function(e) {
      var c = byId(e.target.dataset.comp);
      if (!c) return;
      resetInteraction();
      select(c.id);
      $('#details').classList.remove('open');
      ui.tx = $('#canvas').clientWidth/2 - c.x*ui.scale;
      ui.ty = $('#canvas').clientHeight/2 - c.y*ui.scale;
      transformStage();
    };
    document.addEventListener('click', e => {
      if (!e.target.closest('summary')) $('#export-menu').open = false;
    });
    $$('.viewbtn').forEach(function (b) {
      b.addEventListener('click', function () {
        switchToView(b.getAttribute('data-view'));
      });
    });

    var toggle = $('#flow-toggle');
    toggle.checked = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    try {
      var stored = localStorage.getItem('circuit-flow');
      if (stored !== null) toggle.checked = stored === 'on';
    } catch (_) {}
    toggle.onchange = () => {
      try { localStorage.setItem('circuit-flow',toggle.checked ? 'on' : 'off'); } catch (_) {}
      render();
    };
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
    $('#btn-reset-view').onclick = () => zoomAt(1);
    $('#zoom-in').onclick = () => zoomAt(ui.scale*1.2);
    $('#zoom-out').onclick = () => zoomAt(ui.scale/1.2);
    $('#float-action').onclick = () => $('#p-closed').click();
    $('#float-rot').onclick = e => { if (e.detail === 0) rotate90(); };

    // 悬浮工具条：必须拦掉冒泡，否则这一下会同时被画布当成「空白处按下」而起平移
    $('#float-del').addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    $('#float-del').addEventListener('click', deleteSelected);
    $('#float-rot').addEventListener('pointerdown', startRotateDrag);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { $('#export-menu').open = false; $('#details').classList.remove('open'); cancelEdit(); return; }
      if (ui.drag) return;
      var tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      var meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (meta && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(); }
      else if (!meta && e.key.toLowerCase() === 'r') rotate90();
    });

    window.addEventListener('resize', () => { render(); fitView(); });

    // 主题切换 → 重绘（符号走 CSS 变量，通常无需重排）
    document.documentElement.addEventListener('themechange', function () { render(); });

    prev = snapshot();
    var shared = new URLSearchParams(location.search).get('d');
    if (shared) {
      try {
        readCircuit(decodeState(shared));
        setHint('已从分享链接载入。');
      } catch (e) { shared = null; }
    }
    if (!shared && !load()) {
      loadDemo();
      history.length = 0;
    } else if (!shared && state.components.length && !state.components.some(c => c.part === 'rheostat')) {
      setHint('已恢复电路。点「示例」体验滑动变阻器和实时读数，可撤销返回。');
    }
    prev = snapshot();
    renderViewBtns();
    render();
    renderInspector();
    fitView();
  }

  function bounds() {
    var bundle = getRouteBundle();
    var content = $('#stage .layer-comps').getBBox();
    var minX = content.x, maxX = content.x+content.width;
    var minY = content.y, maxY = content.y+content.height;
    bundle.segments.forEach(function (s) {
      minX = Math.min(minX, s.x1, s.x2); maxX = Math.max(maxX, s.x1, s.x2);
      minY = Math.min(minY, s.y1, s.y2); maxY = Math.max(maxY, s.y1, s.y2);
    });
    return {minX,minY,w:maxX-minX,h:maxY-minY};
  }

  function fitView() {
    var box = $('#canvas');
    if (!state.components.length || !box.clientWidth || !box.clientHeight) return;
    var {minX,minY,w,h} = bounds();
    var pad = Math.min(100, box.clientWidth * .11);
    var height = Math.max(80,box.clientHeight-50);
    ui.scale = Math.max(.05,Math.min(2.1,(box.clientWidth-pad)/w,(height-pad*.65)/h));
    ui.tx = (box.clientWidth - w*ui.scale)/2 - minX*ui.scale;
    ui.ty = (height - h*ui.scale)/2 - minY*ui.scale + 8;
    transformStage();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else { init(); }
})();
