import { W, H, clamp } from './common.js';
const sph = document.body.dataset.engine === 'sph';
const engine = await (sph ? import('./sph.js') : import('./mac.js'));
const { sim, scenes } = engine,
  P = sim.params,
  defaults = { ...P };
const $ = (id) => document.getElementById(id);
const other = sph ? '欧拉' : '拉格朗日';
const tools = {
  stir: ['搅动', '在流体中拖动，沿手势方向施力。'],
  add: [sph ? '加水' : '染料', sph ? '按住连续加水，最多 2,200 颗。' : '按住注入染料，拖动可带动水流。'],
  ...(!sph ? { wall: ['画墙', '拖动画出固定障碍，用擦除工具移除。'] } : {}),
  erase: ['擦除', sph ? '划过粒子即可移除。' : '划过手绘障碍或染料即可清除。'],
  probe: [
    sph ? '追踪' : '探针',
    sph ? '点击粒子，跟随它的运动轨迹。' : '点击固定测点，观察流经此处的流体。',
  ],
};
const modes = sph
  ? { speed: ['速度', 0, 600], density: ['密度', 0, 0.75], pressure: ['压力', 0, 16000] }
  : {
      dye: ['染料', 0, 1],
      speed: ['速度', 0, 360],
      pressure: ['压力', -40000, 40000],
      curl: ['涡量', -6, 6],
    };
const buttons = (list) =>
  Object.entries(list)
    .map(([id, [label]]) => `<button data-id="${id}">${label}</button>`)
    .join('');
let tool = 'stir',
  mode = Object.keys(modes)[0],
  running = !sph,
  time = 0,
  rate = 1,
  elapsed = 0;
let drag,
  hover,
  probe,
  trail = [],
  dirty = true;
document.querySelector('header').insertAdjacentHTML(
  'beforeend',
  `
<a href="../${other}流体模拟/">切换到${other}视角 ↗</a>`,
);
document.querySelector('main').insertAdjacentHTML(
  'beforeend',
  `
<nav id="scenes" aria-label="实验场景">${buttons(scenes)}</nav>
<div class="layout">
<section id="lab">
 <div id="tools" class="row" aria-label="画笔">${buttons(tools)}
 <label class="brush">半径 <input id="radius" type="range" min="20" max="120" value="${P.radius}"></label>
 <button id="expand" title="切换大画面" aria-label="切换大画面">⛶</button></div>
 <div class="stage"><canvas id="view" width="1440" height="900" aria-label="流体模拟操作区"></canvas></div>
 <div class="row playback">
 <button id="play" title="空格键"></button><button id="step" title="向右键，推进 1/60 秒">单步</button><button id="reset" title="R 键，保留参数">重置</button>
 <select id="rate" aria-label="播放倍速">${[0.1, 0.25, 0.5, 1, 1.5, 2].map((r) => `<option ${r === 1 ? 'selected' : ''}>${r}×</option>`).join('')}</select>
 <output id="clock"></output></div>
 <div id="readout" hidden><span></span><button id="close">清除测点</button></div>
 <div class="foot"><span id="hint"></span><span id="stats"></span></div>
</section>
<aside>
 <h2>观察量</h2><div class="row" id="modes">${buttons(modes)}</div>
 <div class="scale"><span id="lo"></span><i></i><span id="hi"></span></div>
 <div class="row checks"><label><input type="checkbox" id="arrows" ${sph ? '' : 'checked'}>速度箭头</label>
 <label><input type="checkbox" id="extra">${sph ? '加速度箭头' : '网格线'}</label></div>
 <p id="note"></p>
 <h2>实验参数<button id="defaults">恢复默认</button></h2>
 <div id="params"></div>
 <small>数值采用模拟单位。标有 ↻ 的参数在松手后重置场景。</small>
</aside></div>
<details><summary>${sph ? 'SPH 粒子法' : 'MAC 交错网格'} · 读图与操作说明</summary>
<p>${sph ? '每个点代表一份流体。密度由邻近粒子估计，超过静止密度 0.5 时产生排斥压力。白箭头表示速度，橙箭头表示加速度，均为抽样显示。' : '固定网格中心记录压力与染料，格边记录速度。白箭头表示局部速度。涡量为正表示顺时针旋转，压力为投影修正的估计值。'}</p>
<p>色条两端包含超出范围的数值。速度按每秒移动的模拟长度计算，画面宽 960、高 600。空格播放或暂停，→ 单步，R 重置。切换场景会恢复默认参数、观察量和搅动工具。倍速为目标值，设备负载较高时可能放慢。</p>
</details>`,
);

const canvas = $('view'),
  ctx = canvas.getContext('2d');
ctx.scale(1.5, 1.5);
const field = document.createElement('canvas'),
  fc = field.getContext('2d');
let pixels, palette;
function select(group, value) {
  for (const button of $(group).querySelectorAll('[data-id]'))
    button.setAttribute('aria-pressed', button.dataset.id === value);
  dirty = true;
}
function setMode(value) {
  mode = value;
  select('modes', mode);
  const [, lo, hi] = modes[mode];
  $('lo').textContent = lo;
  $('hi').textContent = hi;
  const stops =
    lo < 0
      ? ['#26caff', '#215bb0', '#0b172c', '#c05d38', '#ffdf83']
      : mode === 'dye'
        ? ['#091729', '#153888', '#167fc1', '#16c6cc', '#a2fff2']
        : ['#205dcd', '#229de9', '#25e0ce', '#d1f892', '#ffab47'];
  document.querySelector('.scale i').style.background = 'linear-gradient(90deg,' + stops.join(',') + ')';
  const strip = document.createElement('canvas');
  strip.width = 256;
  const c = strip.getContext('2d'),
    g = c.createLinearGradient(0, 0, 256, 0);
  stops.forEach((s, i) => g.addColorStop(i / 4, s));
  c.fillStyle = g;
  c.fillRect(0, 0, 256, 1);
  const bytes = c.getImageData(0, 0, 256, 1).data;
  palette = Array.from({ length: 256 }, (_, i) => bytes.slice(i * 4, i * 4 + 4));
}
function color(value) {
  const [, lo, hi] = modes[mode];
  return palette[clamp(Math.round((255 * (value - lo)) / (hi - lo)), 0, 255)];
}
function play(on) {
  running = on;
  elapsed = 0;
  $('play').textContent = running ? 'Ⅱ 暂停' : '▶ 播放';
}
function clearProbe() {
  probe = null;
  trail = [];
  $('readout').hidden = true;
  dirty = true;
}
function release() {
  if (sim.stone) sim.stone.held = false;
  drag = null;
}
function reset() {
  if (sim.scene === 'pouring' && $('auto').checked) {
    P.angle = defaults.angle;
    $('angle').value = $('out-angle').textContent = P.angle;
  }
  release();
  clearProbe();
  time = elapsed = 0;
  engine.reset();
  if (!sph) {
    field.width = sim.nx;
    field.height = sim.ny;
    pixels = fc.createImageData(sim.nx, sim.ny);
  }
}
function slider(key, title, min, max, step, restart = false) {
  $('params').insertAdjacentHTML(
    'beforeend',
    `<label>${title}${restart ? ' ↻' : ''}<output id="out-${key}">${P[key]}</output>
    <input type="range" id="${key}" min="${min}" max="${max}" step="${step}" value="${P[key]}"></label>`,
  );
}
function scene(id) {
  sim.scene = id;
  Object.assign(P, defaults, { radius: +$('radius').value });
  if (id === 'dambreak' && !sph) P.g = 500;
  if (id === 'pouring') P.n = 350;
  select('scenes', id);
  $('note').textContent = scenes[id][1];
  $('params').replaceChildren();
  if (sph) {
    if (id === 'pouring') {
      slider('angle', '倾角（°）', 0, 88, 1);
      $('params').insertAdjacentHTML(
        'beforeend',
        '<label><input id="auto" type="checkbox">自动倾倒</label>',
      );
    }
    if (id === 'stone') slider('stoneM', '石子相对密度', 1, 8, 0.1, true);
    slider('g', '重力', -600, 1000, 10);
    slider('mu', '黏度', 0, 1, 0.01);
    slider('n', '初始粒子数', 200, id === 'pouring' ? 700 : 1800, 50, true);
    slider('smoothing', '平滑半径 / 粒距', 1.6, 3, 0.1, true);
    slider('k', '压力刚度', 20000, 400000, 5000);
  } else {
    if (['cylinder', 'jets'].includes(id)) {
      slider('inlet', '入口速度', 0, 400, 5);
      slider('span', '染料束半宽', 15, 135, 5);
    }
    slider('g', '染料下沉加速度', -800, 800, 10);
    slider('mu', '速度扩散', 0, 0.4, 0.01);
    slider('iterations', '压力迭代', 6, 50, 1);
    slider('resolution', '横向网格数', 80, 208, 16, true);
  }
  reset();
  if (!sph) setMode('dye');
  else setMode('speed');
  setTool('stir');
}
$('params').oninput = ({ target }) => {
  const key = target.id;
  if (key === 'auto') return;
  $('out-' + key).textContent = target.value;
  if (['resolution', 'n', 'smoothing', 'stoneM'].includes(key)) return;
  if (key === 'angle') {
    $('auto').checked = false;
    engine.rotateCupTo(+target.value);
  } else P[key] = +target.value;
  dirty = true;
};
$('params').onchange = ({ target }) => {
  if (['resolution', 'n', 'smoothing', 'stoneM'].includes(target.id)) {
    P[target.id] = +target.value;
    reset();
  }
};
$('radius').oninput = (e) => (P.radius = +e.target.value);
$('scenes').onclick = (e) => {
  if (e.target.dataset.id) scene(e.target.dataset.id);
};
$('modes').onclick = (e) => {
  if (e.target.dataset.id) setMode(e.target.dataset.id);
};
function setTool(id) {
  tool = id;
  select('tools', tool);
  $('hint').textContent = tools[id][1];
  $('radius').disabled = id === 'probe';
}
$('tools').onclick = (e) => {
  if (e.target.dataset.id) setTool(e.target.dataset.id);
};
$('defaults').onclick = () => scene(sim.scene);
$('reset').onclick = reset;
$('close').onclick = clearProbe;
$('play').onclick = () => play(!running);
$('rate').onchange = (e) => (rate = parseFloat(e.target.value));
$('expand').onclick = () => document.body.classList.toggle('wide');
$('arrows').onchange = $('extra').onchange = () => (dirty = true);
function advance() {
  if (sim.cup && $('auto').checked && P.angle < 88) {
    engine.rotateCupTo(P.angle + 0.45);
    $('angle').value = $('out-angle').textContent = Math.round(P.angle);
  }
  engine.stepPhysics();
  time += 1 / 60;
  dirty = true;
  if (sph && probe) {
    trail.push([probe.x, probe.y]);
    if (trail.length > 150) trail.shift();
  }
}
$('step').onclick = () => {
  play(false);
  advance();
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.body.classList.remove('wide');
  if (e.repeat && e.code === 'Space') return;
  if (
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.target.matches('input,select') ||
    (e.code === 'Space' && e.target.matches('button'))
  )
    return;
  const key = { Space: 'play', ArrowRight: 'step', KeyR: 'reset' }[e.code];
  if (key) {
    e.preventDefault();
    $(key).click();
  }
});
function point(e) {
  const r = canvas.getBoundingClientRect();
  return {
    x: clamp(((e.clientX - r.left) * W) / r.width, 0, W),
    y: clamp(((e.clientY - r.top) * H) / r.height, 0, H),
  };
}
function paint(x, y, dx = 0, dy = 0) {
  const object = sim.stone || sim.circle;
  if (drag.kind === 'object') {
    object.x = clamp(x, object.r, W - object.r);
    object.y = clamp(y, object.r, H - object.r);
    if (sph) {
      object.vx = object.vy = 0;
      object.held = true;
    } else engine.boundaries();
  } else if (drag.kind === 'cup') {
    $('auto').checked = false;
    engine.rotateCupTo(P.angle + dx * 0.6);
    $('angle').value = $('out-angle').textContent = Math.round(P.angle);
  } else if (tool === 'probe') {
    clearProbe();
    if (sph) {
      let nearest = 50;
      for (const p of sim.particles) {
        const d = Math.hypot(x - p.x, y - p.y);
        if (d < nearest) {
          probe = p;
          nearest = d;
        }
      }
      $('hint').textContent = probe ? tools.probe[1] : '附近没有粒子，请点在水滴或水池内。';
    } else probe = engine.read(x, y);
  } else {
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / (P.radius * 0.45)));
    for (let i = 0; i < steps; i++)
      engine.interact(
        tool,
        x - (dx * i) / steps,
        y - (dy * i) / steps,
        (dx * 10) / steps,
        (dy * 10) / steps,
      );
    if (sph && probe && !sim.particles.includes(probe)) clearProbe();
  }
  dirty = true;
}
canvas.onpointerdown = (e) => {
  if (drag || e.button !== 0) return;
  document.activeElement?.blur();
  canvas.setPointerCapture(e.pointerId);
  const { x, y } = point(e),
    c = sim.stone || sim.circle;
  drag = { x, y, id: e.pointerId };
  if (tool === 'stir') {
    if (c && Math.hypot(x - c.x, y - c.y) < c.r + 10) drag.kind = 'object';
    else if (sim.cup && engine.insideCupLocal(sim.cup, x, y, 12)) drag.kind = 'cup';
  }
  hover = { x, y };
  paint(x, y);
};
canvas.onpointermove = (e) => {
  if (drag && drag.id !== e.pointerId) return;
  hover = point(e);
  dirty = true;
  if (!drag) return;
  paint(hover.x, hover.y, hover.x - drag.x, hover.y - drag.y);
  Object.assign(drag, hover);
};
canvas.onpointerup =
  canvas.onpointercancel =
  canvas.onlostpointercapture =
    (e) => {
      if (drag?.id === e.pointerId) release();
      hover = null;
      dirty = true;
    };
canvas.onpointerleave = () => {
  hover = null;
  dirty = true;
};
function circle(x, y, r, fill, stroke) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}
function line(points, stroke, width = 2) {
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.lineWidth = width;
  ctx.strokeStyle = stroke;
  ctx.stroke();
}
function arrow(x, y, u, v, force = false) {
  const d = Math.hypot(u, v);
  if (d < 3) return;
  const size = clamp(d * (force ? 0.035 : 0.07), 5, 26),
    a = u / d,
    b = v / d;
  const X = x + a * size,
    Y = y + b * size;
  line(
    [
      [x, y],
      [X, Y],
      [X - a * 5 - b * 3, Y - b * 5 + a * 3],
      [X, Y],
      [X - a * 5 + b * 3, Y - b * 5 - a * 3],
    ],
    force ? '#ff9e53' : '#ffffffce',
    1.6,
  );
}
const speed = (p) => Math.hypot(p.vx, p.vy);
function drawParticles() {
  ctx.fillStyle = '#091729';
  ctx.fillRect(0, 0, W, H);
  for (let x = 20; x < W; x += 40) for (let y = 20; y < H; y += 40) circle(x, y, 1.2, '#293c56');
  const r = sim.spacing * 0.475;
  for (const p of sim.particles) {
    const [a, b, c] = color(mode === 'speed' ? speed(p) : p[mode]);
    circle(p.x, p.y, r, `rgb(${a},${b},${c})`);
  }
  for (const shape of sim.shapes) line(shape, '#c7d6ec', 6);
  const s = sim.stone;
  if (s) circle(s.x, s.y, s.r, '#c4804c', '#ffe0a4');
  if ($('arrows').checked || $('extra').checked) {
    const occupied = new Set();
    for (const p of sim.particles) {
      const cell = Math.floor(p.x / 34) + 32 * Math.floor(p.y / 34);
      if (occupied.has(cell)) continue;
      occupied.add(cell);
      if ($('arrows').checked) arrow(p.x, p.y, p.vx, p.vy);
      if ($('extra').checked) arrow(p.x, p.y, p.fx, p.fy, true);
    }
  }
}
function drawGrid() {
  const { nx, ny, n, dx, u, v, solid, circle: c } = sim;
  let at = 0;
  for (let y = 1; y <= ny; y++)
    for (let x = 1; x <= nx; x++) {
      const i = y * n + x;
      const val =
        mode === 'speed'
          ? Math.hypot(u[i] + u[i + 1], v[i] + v[i + n]) / 2
          : mode === 'curl'
            ? engine.curl(i)
            : sim[mode][i];
      pixels.data.set(solid[i] ? [119, 143, 174, 255] : color(val), at);
      at += 4;
    }
  fc.putImageData(pixels, 0, 0);
  ctx.imageSmoothingEnabled = !$('extra').checked;
  ctx.drawImage(field, 0, 0, W, H);
  if ($('extra').checked) {
    for (let x = dx; x < W; x += dx)
      line(
        [
          [x, 0],
          [x, H],
        ],
        '#ffffff35',
        0.8,
      );
    for (let y = dx; y < H; y += dx)
      line(
        [
          [0, y],
          [W, y],
        ],
        '#ffffff35',
        0.8,
      );
  }
  if ($('arrows').checked) {
    const step = Math.max(2, Math.round(37 / dx));
    for (let y = 2; y <= ny; y += step)
      for (let x = 2; x <= nx; x += step) {
        const i = y * n + x;
        if (!solid[i])
          arrow((x - 0.5) * dx, (y - 0.5) * dx, (u[i] + u[i + 1]) / 2, (v[i] + v[i + n]) / 2);
      }
  }
  if (c) circle(c.x, c.y, c.r, '#304560', '#aec5dc');
}
function draw() {
  if (sph && (!running || probe)) engine.refresh();
  if (sph) drawParticles();
  else drawGrid();
  if (hover && tool !== 'probe' && !drag?.kind)
    circle(hover.x, hover.y, P.radius * (tool === 'wall' ? 0.45 : 1), '#ffffff0b', '#ffffff99');
  if (probe) {
    const { x, y, i } = probe;
    if (trail.length) line(trail, '#ffd082', 3);
    circle(x, y, 14, null, '#ffca6b');
    circle(x, y, 4, '#fff');
    const { u, v, n } = sim;
    const velocity = sph ? speed(probe) : Math.hypot(u[i] + u[i + 1], v[i] + v[i + n]) / 2;
    const metric = sph
      ? '密度 ' + probe.density.toFixed(3)
      : '染料 ' + sim.dye[i].toFixed(2) + ' · 涡量 ' + engine.curl(i).toFixed(2);
    $('readout').hidden = false;
    $('readout').firstElementChild.textContent =
      !sph && sim.solid[i]
        ? '此处是障碍物'
        : `(${Math.round(x)}, ${Math.round(y)}) · 速度 ${velocity.toFixed(1)} · ${metric} · 压力 ${Math.round(sph ? probe.pressure : sim.pressure[i])}`;
  }
  $('clock').textContent = time.toFixed(3) + ' s';
  $('stats').textContent = sph ? sim.particles.length + ' 颗粒子' : sim.nx + ' × ' + sim.ny + ' 网格';
  dirty = false;
}
let previous = 0,
  lastAdd = 0;
function frame(now) {
  const dt = Math.min((now - previous) / 1000, 0.06);
  previous = now;
  if (drag && tool === 'add' && now - lastAdd > 55) {
    paint(drag.x, drag.y);
    lastAdd = now;
  }
  if (running) {
    elapsed = Math.min(elapsed + dt * rate, 4 / 60);
    while (elapsed >= 1 / 60) {
      advance();
      elapsed -= 1 / 60;
    }
  }
  if (dirty) draw();
  requestAnimationFrame(frame);
}
document.addEventListener('visibilitychange', () => {
  release();
  previous = performance.now();
});
scene(sim.scene);
play(running);
requestAnimationFrame(frame);
