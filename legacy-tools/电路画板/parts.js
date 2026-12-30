/* =====================================================
 * 电路画板 — 元件库
 *
 * 每个元件同时提供两种画法：
 *   schematic()  电路图（GB/T 4728 符号）
 *   pictorial()  实物图（接线柱面板上的实物）
 * 两种画法共用逻辑端子 ID，实物坐标及画法由 pictorial.js 提供。
 *
 * 坐标系约定：元件几何中心在 (0,0)，引线端点固定在
 * pins 上。旋转由外层 <g transform> 处理，不在画法内部做。
 *
 * 模数 M = 16（依据 GB/T 4728.1 §4.4.4「符号显示在模数 M 的网格上」，
 * 该条未给具体数值，此处为工程取值，见 plans/2026-10-13-circuit-symbol-spec.md）
 * ===================================================== */
(function (global) {
  'use strict';

  var M = 16;
  var PIN_DX = 2 * M;          // 引线端点到中心的距离
  var SW = 2.4;                // 线宽 0.15M
  var WIRE_RED = '#e53935';
  var WIRE_BLACK = '#2b2f36';

  /** 两端元件的通用引脚（水平放置） */
  function twoPins() {
    return [{ id: 'a', x: -PIN_DX, y: 0 }, { id: 'b', x: PIN_DX, y: 0 }];
  }

  /** 水平引线：左端 a、右端 b，一直画到符号本体边缘。
   *  `to` 是本体半宽：圆是 M=16，矩形是 24，二极管是 8。
   *  这里原先写死 PIN_DX-8=24 —— 电阻的矩形正好接上，灯泡/电表的圆(r=16)
   *  却中间空 8px，导线看着停在半路，没插进圆里。 */
  function leads(to) {
    return '<line x1="' + -PIN_DX + '" y1="0" x2="' + (-to) + '" y2="0"/>' +
           '<line x1="' + to + '" y1="0" x2="' + PIN_DX + '" y2="0"/>';
  }

  /** 圆 + 圈内字符（电流表 / 电压表 / 电动机 通用） */
  function dial(ch) {
    return leads(M) +
      '<circle cx="0" cy="0" r="' + M + '"/>' +
      '<text x="0" y="1" text-anchor="middle" dominant-baseline="central" ' +
      'font-size="16" font-family="Georgia, serif" ' +
      'fill="#1c1f24" class="sym-text">' + ch + '</text>' +
      '<text x="-23" y="-8" data-upright="1" text-anchor="middle" font-size="11" fill="#1c1f24" class="sym-text">+</text>' +
      '<text x="23" y="-8" data-upright="1" text-anchor="middle" font-size="11" fill="#1c1f24" class="sym-text">−</text>';
  }

  /* =====================================================
   * 元件定义
   * ===================================================== */
  var PARTS = {

    /* ---------- 电源 ---------- */
    battery: {
      name: '电池组', short: '电池', category: 'source', twoTerminal: true,
      // 正负两极本来就是定义死的，不跟电路走（电路断了也照样一红一黑）
      fixedPosts: true,
      pins: twoPins(),
      schematic: function () {
        // 电池组：长短线交替两组。引线直接接到最外侧极板，不留悬空缝隙
        return '<line x1="' + -PIN_DX + '" y1="0" x2="-16" y2="0"/>' +
               '<line x1="-16" y1="-18" x2="-16" y2="18"/>' +
               '<line x1="-6"  y1="-9"  x2="-6"  y2="9"/>' +
               '<line x1="4"   y1="-18" x2="4"   y2="18"/>' +
               '<line x1="14"  y1="-9"  x2="14"  y2="9"/>' +
               '<line x1="14"  y1="0"   x2="' + PIN_DX + '" y2="0"/>' +
               '<text x="-16" y="-23" data-upright="1" text-anchor="middle" font-size="12" fill="#1c1f24" class="sym-text">+</text>' +
               '<text x="16"  y="-13" data-upright="1" text-anchor="middle" font-size="12" fill="#1c1f24" class="sym-text">−</text>';
      }
    },

    /* ---------- 用电器 ---------- */
    bulb: {
      name: '小灯泡', short: '灯泡', category: 'load', twoTerminal: true,
      pins: twoPins(),
      schematic: function () {
        return leads(M) + '<circle cx="0" cy="0" r="' + M + '"/>' +
          '<line x1="-11" y1="-11" x2="11" y2="11"/>' +
          '<line x1="-11" y1="11" x2="11" y2="-11"/>';
      }
    },

    motor: {
      name: '电动机', short: '电机', category: 'load', twoTerminal: true,
      pins: twoPins(),
      schematic: function () { return dial('M'); }
    },

    led: {
      fixedPosts: true,
      name: '发光二极管', short: 'LED', category: 'load', twoTerminal: true,
      pins: twoPins(),
      schematic: function () {
        return leads(8) +
          '<path d="M -8 -14 L -8 14 L 8 0 Z"/>' +
          '<line x1="8" y1="-14" x2="8" y2="14"/>' +
          '<line x1="14" y1="-12" x2="22" y2="-20"/>' +
          '<line x1="22" y1="-12" x2="30" y2="-20"/>';
      }
    },

    /* ---------- 控制元件 ---------- */
    switch: {
      name: '开关', short: '开关', category: 'control', twoTerminal: true,
      pins: twoPins(),
      // GB/T 4728.7 S00227「动合触点—一般符号」：
      // 左端引线收在一个空心圆上（刀闸转轴），刀身从圆心斜起，右端只剩固定触点引线。
      // 原先右侧那根竖直的「固定触点」竖线是为了让闭合态还认得出是开关，
      // 但国标闭合态本身就是一条直线，加竖线反而不像标准符号了。转轴的空心圆
      // 把可辨识度补了回来 —— 闭合时线是直的，圆还在，一眼知道是开关而不是导线。
      schematic: function (st) {
        var closed = st && st.closed;
        var CX = -14, R = 3, TIP = 18, UP = 22;
        // 刀身起点落在圆周上，而不是圆心 —— 穿过圆心的话小圆看着就不是个圈了
        var a = Math.atan2(-UP, TIP - CX);
        var sx = (closed ? CX + R : CX + Math.cos(a) * R).toFixed(1);
        var sy = (closed ? 0 : Math.sin(a) * R).toFixed(1);
        return '<line x1="' + -PIN_DX + '" y1="0" x2="' + (CX - R) + '" y2="0"/>' +
               '<circle cx="' + CX + '" cy="0" r="' + R + '"/>' +
               '<line x1="' + sx + '" y1="' + sy + '" x2="' + TIP + '" y2="' + (closed ? 0 : -UP) + '"/>' +
               '<line x1="' + TIP + '" y1="0" x2="' + PIN_DX + '" y2="0"/>';
      }
    },

    /* ---------- 电阻类 ---------- */
    resistor: {
      name: '定值电阻', short: '电阻', category: 'resistor', twoTerminal: true,
      pins: twoPins(),
      // 国标为矩形（非美标折线锯齿形）
      schematic: function () {
        return leads(24) + '<rect x="-24" y="-8" width="48" height="16"/>';
      }
    },

    rheostat: {
      name: '滑动变阻器', short: '变阻器', category: 'resistor', twoTerminal: true,
      pins: twoPins(),
      schematic: function (st) {
        var pct = st && typeof st.pct === 'number' ? st.pct : 0.5;
        return leads(24) +
          '<rect x="-24" y="-8" width="48" height="16"/>' +
          // 斜箭头贯穿电阻体，指向下方滑动接线柱
          '<line x1="' + (-18 + pct * 36).toFixed(1) + '" y1="-24" x2="' + (-18 + pct * 36).toFixed(1) + '" y2="8"/>' +
          '<path d="M ' + (-18 + pct * 36).toFixed(1) + ' 8 l -5 -6 M ' + (-18 + pct * 36).toFixed(1) + ' 8 l 5 -6"/>' +
          // 滑动接线柱（下）
          '<line x1="18" y1="8" x2="18" y2="26"/>';
      }
    },

    /* ---------- 电表（教学规则挂在 series/parallel 标记上） ---------- */
    ammeter: {
      name: '电流表', short: '电流表', category: 'meter', twoTerminal: true,
      series: true,   // 必须串联
      // 电表的 +/− 端是约定俗成的固定红/黑，不按所在节点重新上色
      fixedPosts: true,
      pins: twoPins(),
      schematic: function () { return dial('A'); }
    },

    voltmeter: {
      name: '电压表', short: '电压表', category: 'meter', twoTerminal: true,
      parallel: true, // 必须并联
      fixedPosts: true,   // 同上：+ 端红、− 端黑
      pins: twoPins(),
      schematic: function () { return dial('V'); }
    },

    /* ---------- 保护元件 ---------- */
    fuse: {
      name: '保险丝', short: '保险丝', category: 'control', twoTerminal: true,
      pins: twoPins(),
      schematic: function () {
        return leads(24) + '<rect x="-24" y="-8" width="48" height="16"/>' +
               '<line x1="-24" y1="8" x2="24" y2="-8"/>';
      }
    }
  };

  /* =====================================================
   * 导出
   * ===================================================== */
  global.CircuitArt.install(PARTS);

  function pinFor(inst, pinId, view) {
    var part = PARTS[inst.part];
    if (view !== 'pictorial') return part.pins.find(p => p.id === pinId);
    var options = part.posts.filter(p => p.id === pinId);
    return options.find(p => p.option && inst.props && inst.props[p.option]) || options[0];
  }

  global.CircuitParts = {
    pinFor: pinFor,
    M: M,
    PIN_DX: PIN_DX,
    SW: SW,
    WIRE_COLORS: { default: null, red: WIRE_RED, black: WIRE_BLACK },
    defs: PARTS,
    ids: Object.keys(PARTS),
    get: function (id) { return PARTS[id]; },
    byCategory: function (c) {
      return Object.keys(PARTS).filter(function (k) { return PARTS[k].category === c; });
    },
    /** 取元件在全局坐标下的某个引脚位置（含旋转） */
    pinPos: function (inst, pinId, view) {
      var pin = pinFor(inst, pinId, view);
      var rad = (inst.rot || 0) * Math.PI / 180;
      var cos = Math.cos(rad), sin = Math.sin(rad);
      return {
        x: inst.x + pin.x * cos - pin.y * sin,
        y: inst.y + pin.x * sin + pin.y * cos
      };
    },
    /** 元件在全局坐标系下的外接盒（支持任意旋转角） */
    bbox: function (inst, view) {
      var def = PARTS[inst.part];
      var sz = view === 'schematic' ? { w: 68, h: 52 } : (def.size || { w: 80, h: 56 });
      var rad = (inst.rot || 0) * Math.PI / 180;
      var c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
      var w = sz.w * c + sz.h * s, h = sz.w * s + sz.h * c;
      return { x: inst.x - w / 2, y: inst.y - h / 2, w: w, h: h };
    },
    /** 引脚朝外的正交单位方向（沿世界 0/90/180/270° 轴） */
    pinDir: function (inst, pinId, view) {
      var pin = pinFor(inst, pinId, view);
      var ang = (pin.x ? (pin.x < 0 ? Math.PI : 0) : Math.PI / 2) + (inst.rot || 0) * Math.PI / 180;
      var snapped = Math.round(ang / (Math.PI / 2)) * (Math.PI / 2);
      return { x: Math.round(Math.cos(snapped)), y: Math.round(Math.sin(snapped)) };
    }
  };
})(window);
