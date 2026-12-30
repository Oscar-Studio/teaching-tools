/* 实物图的尺寸、接线柱与 SVG 共用局部坐标。所有器材共用一份材质定义。 */
(function (global) {
  'use strict';

  function gradient(id, colors, horizontal) {
    var stops = colors.split(' ');
    return `<linearGradient id="lab-${id}" x2="${horizontal ? 1 : 0}" y2="${horizontal ? 0 : 1}">${
      stops.map((color, i) => `<stop offset="${i / (stops.length - 1)}" stop-color="#${color}"/>`).join('')
    }</linearGradient>`;
  }
  var defs = '<defs>' +
    gradient('base', '85888e d6d7d8 f5f5f4 bfc0c4') +
    gradient('edge', 'd5d6da 96999d 666a71') +
    gradient('steel', '535962 b2b9c3 f5f8fc 8a909a 454a54 252831 818894') +
    gradient('chrome', '484c54 969da6 ffffff dcdfe3 767c84 43474d', true) +
    gradient('body', '434853 1d2027 333640 17191f') +
    gradient('red', '650d14 e3332b ff6250 c21a1c 770711', true) +
    gradient('black', '101217 444650 676b70 282b33 13151a', true) +
    gradient('copper', '7a452a f1a768 ffe2ab db8d50 804525') +
    gradient('cell', '11161f 373e49 626875 2d303b 191c23 3d414b') +
    gradient('coil', '303644 8a96a5 dce3eb 748192 3c4553 222631 626a77') +
    `<radialGradient id="lab-face" r=".69"><stop offset=".55" stop-color="#fff"/><stop offset=".9" stop-color="#e4e5e9"/><stop offset="1" stop-color="#acafb6"/></radialGradient>
    <radialGradient id="lab-splice" cx=".32" cy=".28" r=".75"><stop stop-color="#ffe3c8"/><stop offset=".2" stop-color="#ff7365"/><stop offset=".5" stop-color="#ea1826"/><stop offset=".84" stop-color="#ae0c1a"/><stop offset="1" stop-color="#600710"/></radialGradient>
    <radialGradient id="lab-halo"><stop stop-color="#fff9bd"/><stop offset=".3" stop-color="#ffcc52" stop-opacity=".62"/><stop offset=".58" stop-color="#ffad2b" stop-opacity=".2"/><stop offset="1" stop-color="#ffa52a" stop-opacity="0"/></radialGradient>
    <radialGradient id="lab-hot" cx=".5" cy=".64" r=".62"><stop stop-color="#fffffa"/><stop offset=".45" stop-color="#fff6b2"/><stop offset="1" stop-color="#ffbb38"/></radialGradient>
    <radialGradient id="lab-glass" cx=".45" cy=".42" r=".58"><stop stop-color="#8799b4" stop-opacity=".06"/><stop offset=".71" stop-color="#9cadc3" stop-opacity=".23"/><stop offset=".9" stop-color="#e4ecff" stop-opacity=".62"/><stop offset="1" stop-color="#768398"/></radialGradient>
    <radialGradient id="lab-led" cx=".34" cy=".26" r=".78"><stop stop-color="#ffb8a3"/><stop offset=".45" stop-color="#f94639"/><stop offset="1" stop-color="#8c0014"/></radialGradient>
    <pattern id="lab-turn" width="2.3" height="4" patternUnits="userSpaceOnUse"><path d="M0 0v4" stroke="#09101e" stroke-width="1.5"/><path d="M1 0v4" stroke="#fff" stroke-width=".6"/></pattern>
    </defs>`;

  function rect(x, y, w, h, fill, r = 0) {
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="url(#lab-${fill})"/>`;
  }
  function text(x, y, value, size = 9, color = '#30323a') {
    return `<text x="${x}" y="${y}" fill="${color}" text-anchor="middle" font-family="Arial,sans-serif" font-size="${size}">${value}</text>`;
  }
  function base(w, y) {
    var x = w / 2;
    return `<g transform="translate(0 ${y})">
      <ellipse cy="16" rx="${x}" ry="4" fill="#0f1425" opacity=".15"/>
      <path d="M${4-x} -10 H${x-4} L${x} 10 H${-x}Z" fill="url(#lab-base)" stroke="#747780" stroke-width=".6"/>
      ${rect(-x, 10, w, 7, 'edge', 1)}
      <path d="M${-x} 10H${x}" stroke="white" opacity=".7"/>
    </g>`;
  }
  function post(p) {
    var red = p.red, rim = red ? '#ff6952' : '#858993';
    return `<g transform="translate(${p.x} ${p.y})">
      <ellipse cy="6" rx="9" ry="3.2" fill="#12141a" opacity=".28"/>
      ${rect(-6, 0, 12, 7, 'chrome', 2)}
      <ellipse cy="3" rx="8" ry="2.6" fill="${red ? '#740c13' : '#17191d'}"/>
      ${rect(-8, -3, 16, 6, red ? 'red' : 'black')}
      <path d="M-6-2v6m2-5v6m2-5v5M0 0v5m2-5v5m2-6v6m2-7v6" stroke="#14141a" stroke-width=".6" opacity=".46"/>
      <ellipse cy="-3" rx="8" ry="3" fill="${red ? '#c81f1b' : '#44474d'}" stroke="${rim}" stroke-width=".7"/>
      <ellipse cy="-3" rx="5.6" ry="1.85" fill="${red ? '#6d1115' : '#15171b'}"/>
    </g>`;
  }
  function battery() {
    return base(216, 7) + rect(-78,-18,156,33,'edge',3) +
      [-73, 1].map(x => `<g transform="translate(${x} -16)">
        ${rect(0,0,72,22,'cell',3)}${rect(49,0,22,22,'copper',2)}
        ${text(9,16,'−',16,'#fff')}${text(61,16,'+',16,'#fff')}
      </g>`).join('') + rect(-78,5,156,9,'edge',2) +
      [-77,73].map(x => rect(x,-21,5,31,'chrome',2)).join('');
  }
  function bulb(st, {light = 0} = {}) {
    return base(136, 13) + `
      <circle class="bulb-glow" cy="-18" r="57" fill="url(#lab-halo)" opacity="${light}"/>
      <path d="M-7 5C-8-4-17-6-17-19a17 17 0 0 1 34 0C17-6 8-4 7 5Z" fill="url(#lab-glass)" stroke="#87909c" stroke-width=".9"/>
      <path d="M-7 5C-8-4-17-6-17-19a17 17 0 0 1 34 0C17-6 8-4 7 5Z" fill="url(#lab-hot)" opacity="${Math.sqrt(light)}"/>
      <path d="M-12-13Q-16-26-6-31M13-23Q15-17 12-13" fill="none" stroke="white" stroke-width="3.4" stroke-linecap="round" opacity=".82"/>
      <path d="M-4 6L-7-14H7L4 6" stroke="#687080" fill="none"/>
      <path d="M-7-14l2-3 2 5 2-5 2 5 2-5 2 5 2-2" fill="none" stroke="${light ? '#fff' : '#bf8531'}" stroke-width="${1.35 + light}"/>
      ${rect(-8,1,16,9,'copper',1)}
      <ellipse cy="18" rx="14" ry="4" fill="#666970"/>
      ${rect(-13,7,26,12,'chrome',2)}
      <ellipse cy="7" rx="13" ry="3" fill="#a1a2a8"/><ellipse cy="7" rx="9" ry="2" fill="#b88134"/>
    `;
  }
  function knife(st) {
    return base(160, 26) + rect(-43,-4,12,34,'chrome',3) + rect(26,-5,11,34,'chrome',3) +
      `<g transform="translate(-37 4) rotate(${st.closed ? 0 : -27})">
        ${rect(-11,-6,96,13,'base',6)}${rect(80,-8,30,17,'body',2)}
        <path d="M82-6h26" stroke="#fff" opacity=".28"/>
      </g>
      ${rect(26,1,11,28,'base',3)}
      <circle cx="-37" cy="4" r="6" fill="url(#lab-chrome)"/><circle cx="-37" cy="4" r="2.6" fill="#272930"/>`;
  }
  function rheostat(st) {
    var x = -72 + 144 * (st.pct ?? .5);
    return `<path d="M-92-24L-102 44H-92L-82-22M92-24L102 44H92L82-22" fill="url(#lab-steel)"/>
      ${rect(-97,-17,194,44,'steel',9)}${rect(-82,-17,164,44,'coil',2)}
      <g opacity=".55">${rect(-82,-17,164,44,'turn')}</g>
      ${[-93,82].map(t => rect(t,-17,11,44,'base',2)).join('')}
      ${rect(-110,-29,220,6,'steel',2)}
      ${[-98,90].map(t => rect(t,-32,8,53,'chrome',3)).join('')}
      <g data-slider="" transform="translate(${x} 0)">
        ${rect(-9,-36,18,37,'base',6)}${rect(-14,-42,28,9,'body',2)}
        <path d="M-8-1L0 6L8-1" fill="#e3e5e9"/>
        <rect x="-16" y="-43" width="32" height="50" fill="transparent"/>
      </g>`;
  }
  function meter(unit, st, {angle:needle = -22.5} = {}) {
    var amp = unit === 'A', marks = '';
    // 两排刻度共用零点，零位 −22.5°，满量程 45°。
    for (var i = -10; i <= 30; i++) {
      var angle = (i - 10) * 2.25;
      marks += `<path transform="rotate(${angle} 0 27)" d="M0-29v${i % 10 === 0 ? -7 : i % 5 === 0 ? -5 : -3}" stroke="#363943" stroke-width="${i % 5 === 0 ? 1 : .7}"/>`;
      if (i % 10) continue;
      var a = angle * Math.PI / 180;
      function tick(r, val) { return text((Math.sin(a)*r).toFixed(2), (30-Math.cos(a)*r).toFixed(2), val, 8.5); }
      marks += tick(71, i / (amp ? 10 : 2)) + tick(43, i / (amp ? 50 : 10));
    }
    return `<path d="M-63-69H63L67 30L72 49V64H-72V49L-67 30Z" fill="url(#lab-body)" stroke="#383b44"/>
      <path d="M-63-69H63L64-63H-64Z" fill="url(#lab-edge)"/>
      <path d="M-59-58H59L61 28H-61Z" fill="url(#lab-face)" stroke="#575960" stroke-width="2"/>
      ${marks}${text(0,8,unit,15)}
      <path d="M-6 11H6" stroke="#444"/><path class="needle" transform="rotate(${needle} 0 27)" d="M0 27V-36" stroke="#d82027" stroke-width="1.65"/>
      <circle cy="28" r="8" fill="url(#lab-base)"/><circle cy="28" r="4" fill="url(#lab-chrome)"/>
      <path d="M-66 28H66L72 49H-72Z" fill="url(#lab-body)"/>
      <path d="M-71 49H71" stroke="#666970"/>
      ${text(-42,60,'−',11,'white')}${text(st.low ? -15 : 0,60,amp ? '0.6 A' : '3 V',9,'white')}${text(42,60,amp ? '3 A' : '15 V',9,'white')}`;
  }
  function motor() {
    return base(156,13) + rect(-29,-9,51,29,'edge',3) + rect(25,-16,28,6,'steel') +
      rect(-39,-33,67,40,'steel',8) + rect(-40,-31,13,36,'body',6) +
      rect(19,-32,9,38,'base',4) + rect(26,-20,7,14,'steel',2) +
      [-18,-12,-6].map(x => rect(x,-28,3,10,'body',1)).join('') +
      `<path d="M-38-9Q-50-6-51 11M-38-18Q-57-20-61 11" fill="none" stroke="#8b4328" stroke-width="2"/>`;
  }
  function led(st, {light = 0} = {}) {
    return base(126,12) + rect(-7,-6,3,21,'chrome') + rect(5,-6,3,21,'chrome') +
      `<path d="M-13-7V-22A13 13 0 0 1 13-22V-7Z" fill="url(#lab-led)"/>
       <circle cy="-20" r="42" fill="url(#lab-halo)" opacity="${light}"/>
       <path d="M-9-20Q-9-29-3-30" stroke="#fff" stroke-width="3" opacity=".8" stroke-linecap="round" fill="none"/>
       ${rect(-16,-10,32,6,'red',2)}${text(-23,16,'−',13)}${text(23,16,'+',13)}`;
  }
  function fuse() {
    return base(148,3) + rect(-40,-8,80,16,'base',3) +
      `<rect x="-29" y="-15" width="58" height="15" fill="url(#lab-glass)" stroke="#858c9a"/>
       <path d="M-29-7H-13L-6-10L6-5L14-7H29" stroke="#855f36" stroke-width="1.4" fill="none"/>
       <path d="M-28-12H28" stroke="white" opacity=".8"/>` +
      [-42,27].map(x => rect(x,-17,15,19,'steel',2)).join('');
  }
  function resistor() {
    return base(138,0) + rect(-47,-4,94,8,'steel',3) + rect(-32,-6,64,11,'cell',3) +
      [-35,29].map(x => rect(x,-6,6,11,'steel',1)).join('');
  }

  // a 是电源及仪表的正端。量程和变阻器端子选择不改变原文件的 a/b 节点。
  function pair(x, y, red = true) {
    return [{ id:'b', x:-x, y }, { id:'a', x, y, red }];
  }
  var meterPins = [...pair(42, 37), { id:'a', x:0, y:37, red:true, option:'low' }];
  var rheostatPins = [
    {id:'a', x:106, y:-26, red:true}, {id:'a', x:-106, y:-26, option:'upperLeft'},
    {id:'b', x:-102, y:17}, {id:'b', x:102, y:17, red:true, option:'lowerRight'}
  ];
  // 宽、高、标号、端子、机身画法
  var models = {
    battery:   [222, 60, 'E', pair(94,7), battery],
    bulb:      [142, 78, 'L', pair(48,13), bulb],
    motor:     [162, 76, 'M', pair(61,13), motor],
    led:       [132, 76, 'D', pair(45,12), led],
    switch:    [168, 112, 'S', pair(61,26), knife],
    resistor:  [144, 44, 'R', pair(48,0,false), resistor],
    rheostat:  [236, 96, 'R', rheostatPins, rheostat],
    ammeter:   [150, 144, 'A', meterPins, (st,dc) => meter('A', st, dc)],
    voltmeter: [150, 144, 'V', meterPins, (st,dc) => meter('V', st, dc)],
    fuse:      [154, 52, 'F', pair(56,3,false), fuse]
  };
  function install(parts) {
    Object.entries(models).forEach(([id, [w,h,code,posts,body]]) => {
      var part = parts[id];
      part.code = code;
      part.size = {w,h};
      part.posts = posts;
      part.caps = posts.map(post).join('');
      part.body = body;
      part.pictorial = (st = {}) => body(st) + part.caps;
    });
  }
  global.CircuitArt = { defs, install };
})(window);
