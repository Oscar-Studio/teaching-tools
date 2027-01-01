/* 电路画板 —— 纯逻辑自测（parts + netlist + simulation + layout），在 Node 里跑 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = path.join(__dirname, 'legacy-tools', '电路画板');

const SRC = ['pictorial.js', 'parts.js', 'netlist.js', 'simulation.js', 'layout.js', 'app.js'];
for (const f of SRC) {
  try {
    new vm.Script(fs.readFileSync(path.join(DIR, f), 'utf8'), { filename: f });
  } catch (e) {
    console.log('  ✗ ' + f + ' 解析失败  → ' + e.message);
    process.exit(1);
  }
}

const sandbox = { window: {}, console };
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);
for (const f of ['pictorial.js', 'parts.js', 'netlist.js', 'simulation.js', 'layout.js']) {
  vm.runInContext(fs.readFileSync(path.join(DIR, f), 'utf8'), sandbox, { filename: f });
}
const { CircuitParts: Parts, CircuitNet: Net, CircuitLayout: Layout } = sandbox.window;

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? '  → ' + detail : '')); }
}

function mk(spec) {
  const st = { components: [], wires: [], seq: 100 };
  for (const [id, part] of Object.entries(spec)) {
    if (id === 'wires' || id === 'props') continue;
    st.components.push({ id, part, x: 0, y: 0, rot: 0, props: (spec.props || {})[id] || {} });
  }
  let n = 1;
  for (const w of spec.wires || []) {
    st.wires.push({ id: 'w' + n++, a: { c: w[0], p: w[1] }, b: { c: w[2], p: w[3] } });
  }
  return st;
}
const top = (st) => Net.analyze(st);

function laidOut(state, an, view) {
  const L = view === 'schematic' ? Layout.layoutSchematic(state, an) : Layout.layoutPictorial(state, an);
  const st = {
    components: state.components.map(c => {
      const p = (L && L.positions[c.id]) || {};
      return {
        id: c.id, part: c.part,
        x: p.x == null ? c.x : p.x, y: p.y == null ? c.y : p.y,
        rot: p.rot == null ? c.rot : p.rot, props: c.props
      };
    }),
    wires: state.wires
  };
  const routed = Layout.routeAll(st, { view, analysis: an });
  return { state: st, layout: L, routed };
}

function rectsOverlap(a, b, pad) {
  const p = pad || 0;
  return a.x + p < b.x + b.w && b.x + p < a.x + a.w &&
         a.y + p < b.y + b.h && b.y + p < a.y + a.h;
}

function onSegment(p, a, b) {
  if (Math.abs(a.y - b.y) < 0.5) {
    return Math.abs(p.y - a.y) < 0.6 && p.x >= Math.min(a.x, b.x) - 0.6 && p.x <= Math.max(a.x, b.x) + 0.6;
  }
  if (Math.abs(a.x - b.x) < 0.5) {
    return Math.abs(p.x - a.x) < 0.6 && p.y >= Math.min(a.y, b.y) - 0.6 && p.y <= Math.max(a.y, b.y) + 0.6;
  }
  return false;
}

/** 走线核心不变量：全元件坐标覆盖且不重叠、端点精确、不压第三方、几何上不碰异网引脚 */
function checkRouting(tag, state, an, view, opts = {}) {
  const { state: st, layout, routed } = laidOut(state, an, view);
  const clear = view === 'schematic' ? 14 : 20;

  const missing = st.components.filter(c => !layout.positions[c.id] ||
    !isFinite(layout.positions[c.id].x) || !isFinite(layout.positions[c.id].y)).map(c => c.id);
  check(tag + '·全部元件都有有限自动坐标', missing.length === 0, missing.join(','));

  const overlaps = [];
  st.components.forEach((a, i) => {
    st.components.slice(i + 1).forEach(b => {
      if (rectsOverlap(Parts.bbox(a, view), Parts.bbox(b, view))) overlaps.push(a.id + '×' + b.id);
    });
  });
  check(tag + '·元件外接盒互不重叠', overlaps.length === 0, overlaps.join(' | '));

  const badEnds = [], nonOrtho = [], crushed = [], touchedForeignPins = [];
  const byId = {};
  st.components.forEach(c => { byId[c.id] = c; });
  const pinList = [];
  st.components.forEach(c => {
    Parts.get(c.part).pins.forEach(pin => pinList.push({
      key: Net.pinKey(c.id, pin.id), netId: an.netInfo.netOf[Net.pinKey(c.id, pin.id)].id,
      p: Parts.pinPos(c, pin.id, view)
    }));
  });

  st.wires.forEach(w => {
    const r = routed.byWire[w.id];
    if (!r) { badEnds.push(w.id + ' 缺路由'); return; }
    const pts = r.pts, first = pts[0], last = pts[pts.length - 1];
    const pa = Parts.pinPos(byId[w.a.c], w.a.p, view), pb = Parts.pinPos(byId[w.b.c], w.b.p, view);
    if (Math.abs(first.x - pa.x) > 0.5 || Math.abs(first.y - pa.y) > 0.5) badEnds.push(w.id + ' 起点');
    if (Math.abs(last.x - pb.x) > 0.5 || Math.abs(last.y - pb.y) > 0.5) badEnds.push(w.id + ' 终点');

    const ca = byId[w.a.c], cb = byId[w.b.c];
    const allowCardinal = [0, 90, 180, 270].includes(((ca.rot || 0) % 360 + 360) % 360) &&
                          [0, 90, 180, 270].includes(((cb.rot || 0) % 360 + 360) % 360);
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (allowCardinal && Math.abs(a.x - b.x) > 0.6 && Math.abs(a.y - b.y) > 0.6) nonOrtho.push(w.id + ' 段' + i);
      for (const o of Layout.obstaclesOf(st, clear, view)) {
        if (o.id === ca.id || o.id === cb.id) continue;
        if (Layout.segHits(a, b, o)) crushed.push(w.id + ' 压 ' + o.id);
      }
      // 除 pin→stub 直引线之外的段不得进入自身机身内部
      const isLead = Math.hypot(a.x - pa.x, a.y - pa.y) < 0.5 || Math.hypot(b.x - pb.x, b.y - pb.y) < 0.5;
      if (!isLead) {
        [ca, cb].forEach(self => {
          const bb = Parts.bbox(self, view);
          const inner = { x: bb.x + 3, y: bb.y + 3, w: bb.w - 6, h: bb.h - 6 };
          if (Layout.segHits(a, b, inner)) crushed.push(w.id + ' 穿自身 ' + self.id);
        });
      }
    }
  });

  // 可见合并段不能压到异网引脚（否则视觉上等于短路）
  routed.segments.forEach(s => {
    const a = { x: s.x1, y: s.y1 }, b = { x: s.x2, y: s.y2 };
    pinList.forEach(pin => {
      if (pin.netId !== s.netId && onSegment(pin.p, a, b)) touchedForeignPins.push(pin.key + ' 被 ' + s.netId + ' 线段碰到');
    });
  });

  check(tag + '·走线首末点就是引脚', badEnds.length === 0, badEnds.join(' | '));
  check(tag + '·常规角度走线全为正交折线', nonOrtho.length === 0, nonOrtho.join(' | '));
  check(tag + '·导线不压第三方/自身机身', crushed.length === 0, crushed.join(' | '));
  check(tag + '·可见导线不误碰异网引脚', touchedForeignPins.length === 0, touchedForeignPins.join(' | '));
  return { layout, routed };
}

/* =====================================================
 * 用例 1：灯泡 + 电流表串联，电压表并联在灯泡两端
 * ===================================================== */
console.log('\n[用例1] 灯泡串联电流表 + 电压表并联灯泡');
const c1 = mk({
  c1: 'battery', c2: 'switch', c3: 'ammeter', c4: 'bulb', c5: 'voltmeter',
  props: { c2: { closed: true } },
  wires: [
    ['c1', 'a', 'c2', 'a'], ['c2', 'b', 'c3', 'a'], ['c3', 'b', 'c4', 'a'],
    ['c4', 'a', 'c5', 'a'], ['c4', 'b', 'c5', 'b'], ['c5', 'b', 'c1', 'b']
  ]
});
const an1 = top(c1);
check('分析成功且回路闭合', an1.ok && an1.closed, JSON.stringify(an1.issues));
check('4 个电气节点', an1.netInfo.nets.length === 4, '实际 ' + an1.netInfo.nets.length);
check('识别出 2 个排布步骤', an1.steps.length === 2, JSON.stringify(an1.steps));
check('步骤0为串联链（开关+电流表）', an1.steps[0] && an1.steps[0].kind === 'series' && an1.steps[0].items[0].comps.length === 2);
check('步骤1为并联（灯泡+电压表）', an1.steps[1] && an1.steps[1].kind === 'parallel' && an1.steps[1].items.length === 2);
check('拓扑步骤保留负载和电压表的顺序', an1.steps[1] && an1.steps[1].items[1].comps.includes('c5'));
check('无错误告警', an1.issues.filter(i => i.level === 'error').length === 0, an1.issues.map(i => i.msg).join(' | '));

const L1 = Layout.layoutSchematic(c1, an1);
check('电池竖放且正极 a 在上、负极 b 在下', L1.positions.c1.rot === 90 && (() => {
  const b = { ...c1.components[0], ...L1.positions.c1 };
  return Parts.pinPos(b, 'a').y < Parts.pinPos(b, 'b').y;
})());
check('灯泡与电压表上下分行（并联对齐）', Math.abs(L1.positions.c4.y - L1.positions.c5.y) > 20);
check('灯泡与电压表同列', Math.abs(L1.positions.c4.x - L1.positions.c5.x) < 2);
const r1 = checkRouting('[电路图 c1]', c1, an1, 'schematic');
check('并联支路产生分支节点圆点', r1.routed.junctions.length >= 2, '实际 ' + r1.routed.junctions.length);
check('紧凑串并联主回路走线无跨网交叉', (() => {
  const pts = stSegs(c1, r1.routed);
  return crossNetCount(pts) === 0;
})(), '存在跨网交叉');

checkRouting('[实物图 c1]', c1, an1, 'pictorial');

function stSegs(state, routed) {
  const out = [];
  state.wires.forEach(w => {
    const r = routed.byWire[w.id];
    for (let i = 0; i < r.pts.length - 1; i++) out.push({ a: r.pts[i], b: r.pts[i + 1], netId: r.netId, id: w.id });
  });
  return out;
}
function crossNetCount(segs) {
  let n = 0;
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const x = segs[i], y = segs[j];
    if (x.netId === y.netId || x.id === y.id) continue;
    const h = Math.abs(x.a.y - x.b.y) < 0.5 ? x : (Math.abs(y.a.y - y.b.y) < 0.5 ? y : null);
    const v = h === x ? y : x;
    if (!h || Math.abs(v.a.x - v.b.x) > 0.5) continue;
    const px = v.a.x, py = h.a.y;
    if (px > Math.min(h.a.x, h.b.x) + 1 && px < Math.max(h.a.x, h.b.x) - 1 &&
        py > Math.min(v.a.y, v.b.y) + 1 && py < Math.max(v.a.y, v.b.y) - 1) n++;
  }
  return n;
}

/* =====================================================
 * 用例 2：两灯并联、菊花链同网合并
 * ===================================================== */
console.log('\n[用例2] 两灯并联与菊花链布线');
const c2 = mk({
  c1: 'battery', c2: 'switch', c3: 'bulb', c4: 'bulb',
  wires: [
    ['c1', 'a', 'c2', 'a'], ['c2', 'b', 'c3', 'a'], ['c2', 'b', 'c4', 'a'],
    ['c3', 'a', 'c4', 'a'], ['c3', 'b', 'c4', 'b'], ['c3', 'b', 'c1', 'b']
  ]
});
const an2 = top(c2);
check('两灯并联识别', an2.steps.some(s => s.kind === 'parallel' && s.items.length === 2));
const L2 = Layout.layoutSchematic(c2, an2);
check('两灯分行且同列', Math.abs(L2.positions.c3.y - L2.positions.c4.y) > 20 && Math.abs(L2.positions.c3.x - L2.positions.c4.x) < 2);
checkRouting('[两灯并联含冗余同网线]', c2, an2, 'schematic');

const daisy = mk({
  b: 'battery', s: 'switch', l1: 'bulb', l2: 'bulb',
  wires: [['b', 'a', 's', 'a'], ['s', 'b', 'l1', 'a'], ['l1', 'a', 'l2', 'a'], ['l1', 'b', 'b', 'b'], ['l1', 'b', 'l2', 'b']]
});
const rDaisy = checkRouting('[菊花链]', daisy, top(daisy), 'schematic');
const rawSegCount = stSegs(daisy, rDaisy.routed).length;
check('菊花链同网走线合并减少可见线段数', rDaisy.routed.segments.length < rawSegCount,
  `merged=${rDaisy.routed.segments.length} raw=${rawSegCount}`);
check('菊花链在分叉处产生节点圆点', rDaisy.routed.junctions.length >= 1);

/* =====================================================
 * 用例 3：纯串联、复杂混联、非闭合与兜底拓扑
 * ===================================================== */
console.log('\n[用例3] 拓扑覆盖与兜底布局');
const c3 = mk({
  c1: 'battery', c2: 'switch', c3: 'bulb',
  wires: [['c1', 'a', 'c2', 'a'], ['c2', 'b', 'c3', 'a'], ['c3', 'b', 'c1', 'b']]
});
const an3 = top(c3);
check('纯串联合并为 1 个步骤', an3.ok && an3.steps.length === 1 && an3.steps[0].kind === 'series');
checkRouting('[纯串联]', c3, an3, 'schematic');
checkRouting('[纯串联实物]', c3, an3, 'pictorial');

const mix = mk({
  b: 'battery', s: 'switch', l1: 'bulb', l2: 'bulb', r: 'resistor',
  wires: [
    ['b', 'a', 's', 'a'], ['s', 'b', 'l1', 'a'], ['l1', 'b', 'r', 'a'],
    ['s', 'b', 'l2', 'a'], ['l2', 'b', 'r', 'a'], ['r', 'b', 'b', 'b']
  ]
});
const anMix = top(mix);
check('混联（两灯并联后再串电阻）识别并联结构', anMix.parallelCount >= 1 && anMix.ok);
checkRouting('[混联电路图]', mix, anMix, 'schematic');
checkRouting('[混联实物图]', mix, anMix, 'pictorial');

const bridge = mk({
  b: 'battery', s: 'switch', l1: 'bulb', l2: 'bulb', l3: 'bulb',
  wires: [
    ['b', 'a', 's', 'a'], ['s', 'b', 'l1', 'a'], ['s', 'b', 'l2', 'a'],
    ['l1', 'b', 'l3', 'a'], ['l2', 'b', 'l3', 'b'], ['l3', 'b', 'b', 'b']
  ]
});
checkRouting('[桥式复杂电路兜底]', bridge, top(bridge), 'schematic');
checkRouting('[桥式实物兜底]', bridge, top(bridge), 'pictorial');

const openC = mk({ b: 'battery', l1: 'bulb', l2: 'bulb', wires: [['b', 'a', 'l1', 'a'], ['l1', 'b', 'l2', 'a']] });
check('未闭合回路 ok=false 但布局不拒绝', !top(openC).ok && !!Layout.layoutSchematic(openC, top(openC)));
checkRouting('[未闭合兜底]', openC, top(openC), 'schematic');

const twoBat = mk({ b: 'battery', b2: 'battery', l1: 'bulb', wires: [['b', 'a', 'b2', 'a'], ['b2', 'b', 'l1', 'a'], ['l1', 'b', 'b', 'b']] });
const rTwo = checkRouting('[双电池电路]', twoBat, top(twoBat), 'schematic');
check('额外电池也拿到自动坐标', isFinite(rTwo.layout.positions.b2.x));

const noBat = mk({ l1: 'bulb', l2: 'bulb', r: 'resistor', wires: [['l1', 'b', 'l2', 'a'], ['l2', 'b', 'r', 'a']] });
checkRouting('[无电源电路兜底]', noBat, top(noBat), 'schematic');

const shortSelf = mk({ b: 'battery', l1: 'bulb', l2: 'bulb', wires: [['b', 'a', 'l1', 'a'], ['l1', 'a', 'l1', 'b'], ['l1', 'b', 'l2', 'a'], ['l2', 'b', 'b', 'b']] });
checkRouting('[元件自短路兜底]', shortSelf, top(shortSelf), 'schematic');

/* =====================================================
 * 用例 4：教学校验
 * ===================================================== */
console.log('\n[用例4] 错误接法能被检出');
check('电压表串联 → 报错', top(mk({
  c1: 'battery', c2: 'voltmeter', c3: 'bulb',
  wires: [['c1', 'a', 'c2', 'a'], ['c2', 'b', 'c3', 'a'], ['c3', 'b', 'c1', 'b']]
})).issues.some(i => i.msg.includes('电压表必须并联')));
check('电流表并联 → 报错', top(mk({
  c1: 'battery', c2: 'ammeter', c3: 'ammeter', c4: 'bulb',
  wires: [['c1', 'a', 'c2', 'a'], ['c1', 'a', 'c3', 'a'], ['c2', 'b', 'c3', 'b'], ['c3', 'b', 'c4', 'a'], ['c4', 'b', 'c1', 'b']]
})).issues.some(i => i.msg.includes('电流表必须串联')));
check('悬空接线柱 → 警告', top(mk({
  c1: 'battery', c2: 'bulb', c3: 'resistor', wires: [['c1', 'a', 'c2', 'a'], ['c2', 'b', 'c1', 'b']]
})).issues.some(i => i.msg.includes('悬空')));
check('元件两脚同节点 → 短路报错', top(mk({
  c1: 'battery', c2: 'bulb', c3: 'resistor', wires: [['c1', 'a', 'c2', 'a'], ['c2', 'a', 'c2', 'b'], ['c2', 'b', 'c1', 'b']]
})).issues.some(i => i.msg.includes('短路')));
check('电压表可测电源电压', !top(mk({
  c1: 'battery', c2: 'voltmeter', wires: [['c1', 'a', 'c2', 'a'], ['c2', 'b', 'c1', 'b']]
})).issues.some(i => i.level === 'error'));
check('电压表可跨两个串联负载', !top(mk({
  e:'battery', s:'switch', l:'bulb', r:'resistor', v:'voltmeter',
  wires:[['e','a','s','a'],['s','b','l','a'],['l','b','r','a'],['r','b','e','b'],['v','a','l','a'],['v','b','r','b']]
})).issues.length);

/* =====================================================
 * 用例 5：双视图线色与接线柱
 * ===================================================== */
for (const [view,color] of [['schematic','#ffffff'],['pictorial','#e53935']]) {
  const {routed} = laidOut(c1,an1,view);
  check(view+' 导线颜色为 '+color, Layout.wireColor(view) === color &&
    Object.values(routed.byWire).every(w => w.color === color));
}
check('电源、电表及 LED 的正端在右、负端在左，正端为红色', ['battery','voltmeter','ammeter','led'].every(part => {
  const pos = Parts.pinFor({part}, 'a', 'pictorial'), neg = Parts.pinFor({part}, 'b', 'pictorial');
  return pos.x > neg.x && pos.red && !neg.red;
}));
check('变阻器可选一上一下，电表可换量程，电路图端点保持固定', (() => {
  const rheo = {part:'rheostat', props:{upperLeft:true,lowerRight:true}};
  const meter = {part:'ammeter', props:{low:true}};
  return Parts.pinFor(rheo,'a','pictorial').x < 0 && Parts.pinFor(rheo,'b','pictorial').x > 0 &&
    Parts.pinFor(meter,'a','pictorial').x === 0 && Parts.pinFor(meter,'a','schematic').x === -32;
})());
const alt = mk({e:'battery', a:'ammeter', r:'rheostat', props:{a:{low:true},r:{upperLeft:true,lowerRight:true}},
  wires:[['e','a','a','a'],['a','b','r','a'],['r','b','e','b']]});
checkRouting('[小量程与变阻器换接]',alt,top(alt),'pictorial');

/* =====================================================
 * 用例 6：元件库与旋转外接盒
 * ===================================================== */
console.log('\n[用例6] 元件库与旋转几何');
const badDraw = [];
for (const id of Parts.ids) {
  const d = Parts.get(id);
  if (typeof d.schematic !== 'function' || typeof d.pictorial !== 'function') badDraw.push(id + ':缺画法');
  if (!d.pins || d.pins.length < 2) badDraw.push(id + ':引脚不足');
  for (const view of ['schematic', 'pictorial']) {
    let s;
    try { s = d[view](id === 'switch' ? { closed: true } : {}); }
    catch (e) { badDraw.push(id + '.' + view + ':' + e.message); continue; }
    if (!s || s.indexOf('NaN') >= 0 || s.indexOf('undefined') >= 0) badDraw.push(id + '.' + view + ':异常值');
  }
}
check('所有元件画法可执行且无 NaN/undefined', badDraw.length === 0, badDraw.join(' | '));
check('旋转后引脚位置正确', (() => {
  const a = Parts.pinPos({ part: 'bulb', x: 0, y: 0, rot: 0 }, 'a');
  const b = Parts.pinPos({ part: 'bulb', x: 0, y: 0, rot: 90 }, 'a');
  return Math.abs(a.x + 32) < 0.01 && Math.abs(b.y + 32) < 0.01;
})());
check('45° 旋转外接盒按真实对角线放大且 pinDir 轴向', (() => {
  const b0 = Parts.bbox({ part: 'bulb', x: 0, y: 0, rot: 0 });
  const b45 = Parts.bbox({ part: 'bulb', x: 0, y: 0, rot: 45 });
  const d = Parts.pinDir({ part: 'bulb', x: 0, y: 0, rot: 45 }, 'a');
  return Math.abs(b45.w - (b0.w + b0.h) / Math.SQRT2) < 0.001 && Math.abs(b45.h - b45.w) < 0.001 && (Math.abs(d.x) + Math.abs(d.y) === 1);
})());

/* =====================================================
 * 用例 7：走线器绕障与手动摆位（含 45° 障碍）
 * ===================================================== */
console.log('\n[用例7] 绕障与手动别扭摆位');
const box = { id: 'x', x: 80, y: -30, w: 80, h: 60 };
const detour = Layout.routeWire({ x: 0, y: 0 }, { x: 200, y: 0 }, [box]);
check('挡路元件被正交绕开', detour.every((p, i) => i === 0 || Math.abs(p.x - detour[i - 1].x) < 0.5 || Math.abs(p.y - detour[i - 1].y) < 0.5) &&
  detour.slice(1).every((p, i) => !Layout.segHits(detour[i], p, box)), JSON.stringify(detour));
check('无障碍时直连', Layout.routeWire({ x: 0, y: 0 }, { x: 200, y: 0 }, []).length === 2);
const dPath = Layout.orthoPath(detour, 10);
check('orthoPath 圆角与首尾正确', dPath.indexOf('NaN') < 0 && dPath.indexOf('Q') >= 0 && dPath.slice(0, 4) === 'M0 0' && dPath.slice(-6) === 'L200 0');

const manual = {
  components: [
    { id: 'c1', part: 'battery', x: 120, y: 120, rot: 0, props: {} },
    { id: 'c2', part: 'switch', x: 320, y: 120, rot: 0, props: {} },
    { id: 'c3', part: 'ammeter', x: 560, y: 120, rot: 0, props: {} },
    { id: 'c4', part: 'bulb', x: 440, y: 120, rot: 45, props: {} },
    { id: 'c5', part: 'voltmeter', x: 700, y: 300, rot: 0, props: {} }
  ],
  wires: []
};
[['c1', 'a', 'c2', 'a'], ['c2', 'b', 'c3', 'a'], ['c3', 'b', 'c4', 'a'], ['c4', 'a', 'c5', 'a'], ['c4', 'b', 'c5', 'b'], ['c5', 'b', 'c1', 'b']]
  .forEach((w, i) => manual.wires.push({ id: 'w' + i, a: { c: w[0], p: w[1] }, b: { c: w[2], p: w[3] } }));
checkRouting('[手动摆位含45°旋转]', manual, Net.analyze(manual), 'pictorial');

/* =====================================================
 * 用例 8：互转无损与位置结构稳定
 * ===================================================== */
console.log('\n[用例8] 实物图 ⇄ 电路图互转无损');
function netSignature(state) {
  const ni = Net.computeNets(state);
  return Object.keys(ni.netOf).sort().map(k => k + '=' + ni.netOf[k].id).join(';');
}
[c1, c2, c3, mix, daisy].forEach((st, i) => {
  const wiresBefore = JSON.stringify(st.wires);
  const sigBefore = netSignature(st);
  const anA = Net.analyze(st);
  const Ls = Layout.layoutSchematic(st, anA);
  const mid = { components: st.components.map(c => ({ ...c, ...Ls.positions[c.id] })), wires: st.wires };
  const Lp = Layout.layoutPictorial(mid, Net.analyze(mid));
  const back = { components: mid.components.map(c => ({ ...c, ...Lp.positions[c.id] })), wires: mid.wires };
  const Ls2 = Layout.layoutSchematic(back, Net.analyze(back));
  const samePos = Object.keys(Ls.positions).every(id => Ls.positions[id].x === Ls2.positions[id].x && Ls.positions[id].y === Ls2.positions[id].y);
  check('电路 #' + (i + 1) + ' 往返后 wires/netlist/自动坐标完全一致',
    JSON.stringify(st.wires) === wiresBefore && netSignature(st) === sigBefore && samePos);
});

const crossDemo = {
  components: [
    { id: 'a', part: 'bulb', x: 100, y: 100, rot: 0, props: {} },
    { id: 'b', part: 'bulb', x: 300, y: 300, rot: 0, props: {} },
    { id: 'c', part: 'resistor', x: 100, y: 300, rot: 0, props: {} },
    { id: 'd', part: 'switch', x: 300, y: 100, rot: 0, props: {} },
    { id: 'm', part: 'resistor', x: 200, y: 200, rot: 0, props: {} }
  ],
  wires: [
    { id: 'w0', a: { c: 'a', p: 'a' }, b: { c: 'b', p: 'a' } },
    { id: 'w1', a: { c: 'c', p: 'b' }, b: { c: 'd', p: 'b' } }
  ]
};
check('网格边界处可避开的交叉优先绕开', !crossNetCount(stSegs(crossDemo,Layout.routeAll(crossDemo,{view:'schematic'}))));
// 四端朝向中心，绕到外侧要多走一千多像素，保留跨线测试。
const farCross = mk({l:'bulb',r:'bulb',u:'bulb',d:'bulb',wires:[['l','b','r','a'],['u','b','d','a']]});
const arms = [[-600,0,0],[600,0,0],[0,-600,90],[0,600,90]];
farCross.components.forEach((c,i) => { [c.x,c.y,c.rot] = arms[i]; });
const rCross = Layout.routeAll(farCross, { view: 'schematic' });
check('异网无法避免的交叉画半圆拱桥（A 曲线）而非直连点', rCross.segments.some(s => s.d.indexOf(' A') >= 0));

console.log('\n[用例9] 直流仿真');
const simulate = sandbox.window.CircuitSim.simulate;
const near = (x,y) => Math.abs(x-y) < 1e-7;
const demo = mk({
  e:'battery', s:'switch', a:'ammeter', l:'bulb', v:'voltmeter', r:'rheostat',
  wires:[['e','a','s','a'],['s','b','r','a'],['r','b','a','a'],['a','b','l','a'],
    ['l','b','e','b'],['v','a','l','a'],['v','b','l','b']]
});
const [E,S,A,L,V,R] = demo.components;
let dc = simulate(demo);
check('断开时无电流，灯灭，开关两端有电压', !dc.powered && !dc.readings.l.light && near(dc.readings.s.v,3));
S.props.closed = true;
dc = simulate(demo);
check('闭合，变阻器居中时为 0.15 A、1.5 V', dc.powered && near(dc.readings.a.i,.15) && near(dc.readings.v.v,1.5));
check('电池输出功率等于负载功率', near(-dc.readings.e.i*3,dc.readings.l.i**2*10 + dc.readings.r.i**2*10));
R.props.pct = 0;
A.props.low = V.props.low = true;
const full = simulate(demo).readings;
check('电流表半量程、电压表满量程的指针角度正确', near(full.a.angle,11.25) && near(full.v.angle,45) && !full.v.warning);
check('接左下时向左移变亮', full.l.light > dc.readings.l.light && near(full.a.i,.3));
R.props.lowerRight = true;
const dim = simulate(demo).readings;
check('接右下时方向反转', near(dim.r.r,20) && near(dim.a.i,.1) && dim.l.light < dc.readings.l.light);
R.props.upperLeft = true;
check('两个上柱等效', near(simulate(demo).readings.r.r,20));
E.props.volts = 12;
check('超量程时保留数值并限位', simulate(demo).readings.v.warning === '超量程' && near(simulate(demo).readings.v.value,4) && near(simulate(demo).readings.v.angle,45));
for (const w of demo.wires) for (const ref of [w.a,w.b]) if (['a','v'].includes(ref.c)) ref.p = ref.p === 'a' ? 'b' : 'a';
dc = simulate(demo);
check('电表反接指针反偏，保留符号', dc.readings.v.warning === '反接' && near(dc.readings.v.value,-4) && near(dc.readings.a.i,-.4) && dc.readings.a.angle < -22.5);
const par = mk({e:'battery', a:'ammeter', l:'bulb', r:'resistor', s:'switch', v:'voltmeter',
  props:{r:{ohms:5},s:{closed:true}},
  wires:[['e','a','a','a'],['a','b','s','a'],['s','b','r','a'],['a','b','l','a'],['l','b','r','b'],
    ['l','b','e','b'],['e','a','v','a'],['e','b','v','b']]});
dc = simulate(par);
check('并联干路电流为两支路之和', near(dc.readings.a.i,.9) && near(dc.readings.l.i,.3) && near(dc.readings.r.i,.6));
par.components[4].props.closed = false;
dc = simulate(par);
check('只切断一条支路，其余支路不受影响', near(dc.readings.a.i,.3) && !dc.readings.r.i && near(dc.readings.v.v,3));
const single = part => mk({e:'battery', x:part, wires:[['e','a','x','a'],['e','b','x','b']]});
check('电压表直接测电源电压，不消耗电流', near(simulate(single('voltmeter')).readings.x.v,3) && !simulate(single('voltmeter')).readings.e.i);
for (const part of ['ammeter','switch','rheostat']) {
  const short = single(part);
  short.components[1].props = {closed:true,pct:0};
  dc = simulate(short);
  check(part+' 短接电源时停止该支路读数', dc.issues.some(x => x.msg.includes('短路')) && dc.readings.x.invalid && !dc.powered);
}
const diode = single('led');
check('LED 正向导通', near(simulate(diode).readings.x.i,.02));
diode.wires.reverse();
diode.wires[0].b.p = 'a'; diode.wires[1].b.p = 'b';
check('LED 反向截止', !simulate(diode).readings.x.light);
const separate = mk({e:'battery', l:'bulb', f:'battery', a:'ammeter', v:'voltmeter',
  wires:[['e','a','l','a'],['e','b','l','b'],['f','a','a','a'],['f','b','a','b'],['v','a','e','a']]});
dc = simulate(separate);
check('短路和悬空电表不干扰独立电路', dc.readings.l.light > .99 && dc.readings.a.invalid && !dc.readings.v.value);
const series = mk({e:'battery', f:'battery', r:'resistor', wires:[['e','a','f','b'],['f','a','r','a'],['e','b','r','b']]});
check('电池串联叠加', near(simulate(series).readings.r.i,.6));

console.log('\n[用例10] 电流方向、速度与合并线段');
const {flowSpeed} = sandbox.window.CircuitSim;
check('电流越大动画越快，零电流静止', flowSpeed(0)===0 &&
  [.001,.01,.1,.2,.6,3,10].every(i => flowSpeed(i)>flowSpeed(i/2) && flowSpeed(i)<255));
const reverse = single('bulb');
let currents = simulate(reverse).wireCurrents;
check('流出正极、流回负极，符号与接线顺序对应', near(currents.w1,.3) && near(currents.w2,-.3));
reverse.wires.forEach(w => { [w.a,w.b] = [w.b,w.a]; });
currents = simulate(reverse).wireCurrents;
check('反向画线后符号反转',near(currents.w1,-.3) && near(currents.w2,.3));
check('断路、短路、理想电压表无流动', [openC,single('ammeter'),single('voltmeter')].every(
  st => Object.values(simulate(st).wireCurrents).every(i => i === 0)));
check('断开支路不影响另一支路电流', (()=>{
  const i = simulate(par).wireCurrents;
  return near(i.w1,.3) && !i.w2 && !i.w3 && near(i.w4,.3) && !i.w7 && !i.w8;
})());
par.components[4].props.closed = true;
currents = simulate(par).wireCurrents;
check('并联支路电流按各自阻值分配', near(currents.w1,.9) && near(currents.w2,.6) && near(currents.w4,.3));

function checkFlows(st, view, tag) {
  for (const c of st.components) if (c.part === 'switch') c.props.closed = true;
  const an = top(st), {state,routed} = laidOut(st,an,view);
  const {readings,wireCurrents} = simulate(state,an.netInfo);
  const paths = Layout.flowPaths(routed.runs,wireCurrents);
  const balances = new Map();
  const add = (k,v) => balances.set(k,(balances.get(k)||0)+v);
  for (const p of paths) {
    add(p.from,p.current);
    add(p.to,-p.current);
  }
  for (const c of state.components) for (const pin of Parts.get(c.part).pins) {
    const net = an.netInfo.netOf[Net.pinKey(c.id,pin.id)];
    const pos = Parts.pinPos(c,pin.id,view);
    const key = net.id+'|'+Math.round(pos.x*10)/10+','+Math.round(pos.y*10)/10;
    add(key, readings[c.id].i*(pin.id==='a'?1:-1));
  }
  const bad = [...balances].filter(([,v])=>!near(v,0));
  check(tag+' '+view+' 可见路径在各端子和分叉处电流守恒', paths.length>0 &&
    paths.every(p=>p.current>0 && !/NaN|undefined/.test(p.d)) && !bad.length,JSON.stringify(bad));
  return paths;
}
for (const view of ['pictorial','schematic']) {
  const paths = checkFlows(reverse,view,'反向接线');
  check(view+' 反向画线仍从电池正极流出',paths.some(p=>p.from.startsWith('e:a|')));
  checkFlows(mix,view,'混联');
  checkFlows(c2,view,'冗余回路');
  checkFlows(par,view,'不同电阻并联');
  const trunk = checkFlows(daisy,view,'菊花链合并');
  check(view+' 共用段只有一次干路电流',trunk.some(p=>near(p.current,.6)) && trunk.every(p=>p.current<=.60000001));
  checkFlows(demo,view,'反接电表');
}
check('跨线拱桥正向、反向沿同一侧绕行', rCross.runs.some(r=>r.d.includes(' A') && r.reverse.includes(' A') && r.d!==r.reverse));


console.log('\n[用例11] 双电表组混联和实物独立接线');
const board = mk({
  e:'battery',s:'switch',a:'ammeter',r:'resistor',v:'voltmeter',
  q:'resistor',t:'voltmeter',z:'ammeter',p:'resistor',
  props:{s:{closed:true},r:{ohms:5},q:{ohms:5},p:{ohms:5}},
  wires:[
    ['e','a','s','a'],['s','b','a','a'],['a','b','r','a'],['r','a','v','a'],['r','b','v','b'],
    ['r','b','q','a'],['q','a','z','a'],['z','b','p','a'],['q','b','p','b'],
    ['z','a','t','a'],['p','b','t','b'],['q','b','e','b']
  ]
});
const boardBefore = JSON.stringify(board);
const boardAn = top(board);
check('不同轮次归约的同端点支路并为三行',boardAn.parallelCount === 2 &&
  boardAn.steps.at(-1).items.length === 3);
const diagram = checkRouting('[双电表组]',board,boardAn,'schematic');
const pos = diagram.layout.positions;
check('开关、干路电流表和两只电阻共线，电压表居中跨接在上方',
  pos.s.y === pos.a.y && pos.a.y === pos.r.y && pos.r.y === pos.q.y &&
  pos.v.x === pos.r.x && pos.v.y < pos.r.y && pos.z.y === pos.p.y &&
  pos.t.x === (pos.z.x+pos.p.x)/2 && pos.t.y < pos.z.y && pos.z.y < pos.q.y);
check('两组分支仅有六个汇流点，无跨线，底部回线在所有负载下方',
  diagram.routed.junctions.length === 6 && !crossNetCount(stSegs(board,diagram.routed)) &&
  diagram.routed.segments.some(s=>s.axis === 'H' && s.c > pos.e.y && s.a === pos.e.x && s.b > pos.p.x));
function checkCables(name,st,routed) {
  const segs = stSegs(st,routed);
  check(name+' 每根导线从柱到柱单独绘制和选中，无中间接点',
    !routed.junctions.length && routed.runs.length === st.wires.length &&
    st.wires.every(w => routed.runs.some(r => r.wireIds.length === 1 && r.wireIds[0] === w.id)));
  check(name+' 不合线、无交叉',!routed.runs.some(r => r.bridges.length) && !crossNetCount(segs) &&
    segs.every((s,i) => segs.slice(i+1).every(t => s.id === t.id || !Layout.segOverlapLen(s.a,s.b,t.a,t.b))));
}
const real = checkRouting('[双电表组实物]',board,boardAn,'pictorial');
checkCables('混联',board,real.routed);
check('排布未改变原始接线和元件',JSON.stringify(board) === boardBefore);
for (const view of ['pictorial','schematic']) {
  const {state,routed} = laidOut(board,boardAn,view);
  const values = simulate(state).readings;
  check(view+' 两只电流表和两只电压表保留正确读数',near(values.a.i,.4) && near(values.z.i,.2) &&
    near(values.v.v,2) && near(values.t.v,1));
  const restored = Layout.routeAll(JSON.parse(JSON.stringify(state)),{view});
  check(view+' 恢复存档后路径一致', JSON.stringify(restored.runs) === JSON.stringify(routed.runs));
  checkFlows(board,view,'双电表组');
}
const star = mk({
  e:'battery',l:'bulb',m:'bulb',n:'bulb',o:'bulb',p:'bulb',
  wires:[...'lmnop'].flatMap(id => [['e','a',id,'a'],[id,'b','e','b']])
});
checkCables('同一电池接线柱引出五根线',star,laidOut(star,top(star),'pictorial').routed);
const lowBoard = structuredClone(board);
for (const c of lowBoard.components) if (Parts.get(c.part).category === 'meter') c.props.low = true;
checkCables('小量程中柱引线',lowBoard,laidOut(lowBoard,top(lowBoard),'pictorial').routed);
checkCables('电压表跨电源',par,laidOut(par,top(par),'pictorial').routed);
const shifted = laidOut(daisy,top(daisy),'pictorial').state;
shifted.components.find(c => c.id === 'l2').x += 36;
checkCables('手动移动灯泡后',shifted,Layout.routeAll(shifted,{view:'pictorial'}));
const nested = mk({
  e:'battery',r:'resistor',l:'bulb',m:'bulb',v:'voltmeter',
  wires:[['e','a','l','a'],['l','a','m','a'],['l','b','m','b'],['m','b','r','a'],
    ['r','b','e','b'],['v','a','e','a'],['v','b','e','b']]
});
const outer = checkRouting('[电压表跨嵌套混联]',nested,top(nested),'schematic');
check('嵌套汇流排分开，无绕行或额外分叉',outer.routed.junctions.length === 4 &&
  !crossNetCount(stSegs(nested,outer.routed)));

console.log(`\n──────── 通过 ${pass} · 失败 ${fail} ────────`);
process.exit(fail ? 1 : 0);
