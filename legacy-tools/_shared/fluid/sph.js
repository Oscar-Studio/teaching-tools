import { W, H, clamp } from './common.js';

export const scenes = {
  drop: ['水滴入池', '追踪水滴中心的一颗粒子，看它落入水池后去了哪里。'],
  dambreak: ['溃坝', '观察水柱向右铺开，在右壁爬升后回落。'],
  two: ['双向对撞', '两团水迎面相撞。把重力调为零，观察上下方向的飞溅。'],
  stone: ['石子入水', '拖动石子再松开，比较不同落点的水花。'],
  funnel: ['漏斗', '观察出口附近的粒子间距和速度。'],
  pouring: ['倒水', '拖动上杯或调节倾角，观察水流落点。'],
  block: ['方块下落', '比较方块与圆形水滴入池时的波形。'],
};
const P = {
  n: 900,
  h: 24,
  massEff: 1,
  restDensity: 0.5,
  k: 120000,
  mu: 0.25,
  g: 380,
  stoneX: 0.5,
  stoneY: 0.16,
  stoneM: 2.6,
  angle: 15,
  radius: 65,
  smoothing: 2.3,
};
export const sim = { scene: 'drop', particles: [], params: P, spacing: 10 };

const physR = () => clamp(sim.spacing * 0.45, 1, 9);
export class Particle {
  constructor(x, y) {
    this.x = x;
    this.y = y;
    this.vx = this.vy = this.fx = this.fy = this.density = this.pressure = 0;
  }
}

// Each cell stores a linked list, including every particle in crowded cells.
let heads = new Int32Array(),
  stride;
export function buildSpatialGrid() {
  stride = Math.floor(W / P.h) + 3;
  const size = stride * (Math.floor(H / P.h) + 3);
  if (heads.length < size) heads = new Int32Array(size);
  heads.fill(-1, 0, size);
  sim.particles.forEach((p, i) => {
    const cell = (1 + Math.floor(p.y / P.h)) * stride + 1 + Math.floor(p.x / P.h);
    p.cell = cell;
    p.next = heads[cell];
    heads[cell] = i;
  });
}
export function gridNeighbors(x, y) {
  const cell = (1 + Math.floor(y / P.h)) * stride + 1 + Math.floor(x / P.h);
  const result = [];
  for (let row = -stride; row <= stride; row += stride)
    for (let c = cell + row - 1; c <= cell + row + 1; c++)
      for (let j = heads[c]; j >= 0; j = sim.particles[j].next) {
        const q = sim.particles[j];
        if ((x - q.x) ** 2 + (y - q.y) ** 2 < P.h ** 2) result.push(j);
      }
  return result;
}

// Cache unordered pairs during Poly6 density evaluation. Both particles receive
// opposite pressure and viscosity impulses in the second pass.
let pairs = new Int32Array(32768),
  used = 0;
export function computeDensityPressure() {
  buildSpatialGrid();
  const ps = sim.particles,
    h2 = P.h ** 2,
    self = (P.massEff * 315) / (64 * Math.PI * P.h ** 3);
  used = 0;
  for (const p of ps) p.density = self;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    for (let row = -stride; row <= stride; row += stride) {
      const mid = p.cell + row;
      for (let c = mid - 1; c <= mid + 1; c++) {
        for (let j = heads[c]; j > i; j = ps[j].next) {
          const q = ps[j],
            d2 = (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
          if (d2 >= h2) continue;
          if (used === pairs.length) {
            const larger = new Int32Array(used * 2);
            larger.set(pairs);
            pairs = larger;
          }
          pairs[used++] = i;
          pairs[used++] = j;
          const w = self * (1 - d2 / h2) ** 3;
          p.density += w;
          q.density += w;
        }
      }
    }
    p.pressure = P.k * Math.max(0, p.density - P.restDensity);
    p.stress = p.pressure / (p.density * p.density);
  }
}
export function computeForces() {
  const ps = sim.particles,
    scale = (45 * P.massEff) / (Math.PI * P.h ** 4);
  for (const p of ps) {
    p.fx = 0;
    p.fy = P.g;
  }
  for (let k = 0; k < used; k += 2) {
    const p = ps[pairs[k]],
      q = ps[pairs[k + 1]];
    const dx = p.x - q.x,
      dy = p.y - q.y,
      d = Math.sqrt(dx * dx + dy * dy) || 0.001;
    const w = (1 - d / P.h) ** 2,
      a = (scale * w * (p.stress + q.stress)) / d;
    const b = (60 * P.mu * w) / (P.h / sim.spacing) ** 2;
    const x = dx * a + (q.vx - p.vx) * b,
      y = dy * a + (q.vy - p.vy) * b;
    p.fx += x;
    p.fy += y;
    q.fx -= x;
    q.fy -= y;
  }
}
function moveStone(dt) {
  const s = sim.stone;
  if (!s) return;
  if (!s.held) {
    s.vy += dt * P.g;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    for (const wall of sim.walls) collideSegment(s, s.r, ...wall, 0.2, 0.2);
    s.x = clamp(s.x, s.r, W - s.r);
    s.y = clamp(s.y, s.r, H - s.r);
  }
  const ratio = s.held ? 0 : P.massEff / s.mass;
  for (const p of sim.particles) {
    const d = Math.hypot(p.x - s.x, p.y - s.y);
    if (d >= s.r + physR()) continue;
    const x = d ? (p.x - s.x) / d : 1,
      y = d ? (p.y - s.y) / d : 0;
    const impulse = Math.max(0, (s.vx - p.vx) * x + (s.vy - p.vy) * y) / (1 + ratio);
    p.x = s.x + x * (s.r + physR());
    p.y = s.y + y * (s.r + physR());
    p.vx += x * impulse;
    p.vy += y * impulse;
    s.vx -= x * impulse * ratio;
    s.vy -= y * impulse * ratio;
  }
}
export function refresh() {
  computeDensityPressure();
  computeForces();
}
export function stepPhysics(dt = 1 / 60) {
  let speed = 0;
  for (const p of sim.particles) speed = Math.max(speed, Math.abs(p.vx), Math.abs(p.vy));
  const count = clamp(Math.ceil((dt * (Math.sqrt(P.k) + speed)) / (0.32 * P.h)), 2, 20);
  const h = dt / count;
  for (let i = 0; i < count; i++) {
    refresh();
    for (const p of sim.particles) {
      p.vx = clamp(p.vx + p.fx * h, -1150, 1150);
      p.vy = clamp(p.vy + p.fy * h, -1150, 1150);
      p.x += p.vx * h;
      p.y += p.vy * h;
    }
    moveStone(h);
    collideWalls();
  }
}
export function reset(auto = true) {
  sim.particles = buildScene();
  if (auto) P.h = P.smoothing * sim.spacing;
  calibrateMass();
  computeForces();
}
export function interact(tool, x, y, dx, dy) {
  const ps = sim.particles;
  if (tool === 'erase') sim.particles = ps.filter((p) => Math.hypot(p.x - x, p.y - y) > P.radius);
  if (tool === 'stir')
    for (const p of ps) {
      const w = clamp(1 - Math.hypot(p.x - x, p.y - y) / P.radius, 0, 1);
      p.vx = clamp(p.vx + dx * w, -950, 950);
      p.vy = clamp(p.vy + dy * w, -950, 950);
    }
  if (tool === 'add') {
    const sp = sim.spacing;
    for (let i = 0; i < 18 && ps.length < 2200; i++) {
      const r = Math.sqrt(Math.random()) * P.radius;
      const a = 2 * Math.PI * Math.random();
      const u = clamp(x + r * Math.cos(a), sp, W - sp),
        v = clamp(y + r * Math.sin(a), sp, H - sp);
      if (!ps.some((p) => (p.x - u) ** 2 + (p.y - v) ** 2 < sp * sp * 0.84)) ps.push(new Particle(u, v));
    }
  }
}
function collideSegment(p, r, x1, y1, x2, y2, rest, fric) {
  var ex = x2 - x1,
    ey = y2 - y1;
  var len2 = ex * ex + ey * ey;
  var t = len2 > 1e-12 ? ((p.x - x1) * ex + (p.y - y1) * ey) / len2 : 0;
  t = clamp(t, 0, 1);
  var cx = x1 + ex * t,
    cy = y1 + ey * t;
  var nx = p.x - cx,
    ny = p.y - cy;
  var d = Math.sqrt(nx * nx + ny * ny);
  if (d < 1e-9) {
    var L = Math.sqrt(len2) || 1;
    nx = -ey / L;
    ny = ex / L;
    d = 0;
  } else {
    nx /= d;
    ny /= d;
  }
  if (d < r) {
    p.x += nx * (r - d);
    p.y += ny * (r - d);
    var vn = p.vx * nx + p.vy * ny;
    if (vn < 0) {
      p.vx -= (1 + rest) * vn * nx;
      p.vy -= (1 + rest) * vn * ny;
      var ndv = p.vx * nx + p.vy * ny;
      var tx = p.vx - ndv * nx,
        ty = p.vy - ndv * ny;
      p.vx -= tx * fric;
      p.vy -= ty * fric;
    }
  }
}

function collideWalls() {
  var ps = sim.particles,
    n = ps.length;
  var r = physR();
  var walls = sim.walls,
    mw = walls.length;
  var i, w, p, s;
  for (i = 0; i < n; i++) {
    p = ps[i];
    for (w = 0; w < mw; w++) {
      s = walls[w];
      collideSegment(p, r, s[0], s[1], s[2], s[3], 0.08, 0.24);
    }
    // 兜底硬约束（回归测试要求粒子不越界）
    if (p.x < r) {
      p.x = r;
      if (p.vx < 0) p.vx = 0;
    } else if (p.x > W - r) {
      p.x = W - r;
      if (p.vx > 0) p.vx = 0;
    }
    if (p.y < r) {
      p.y = r;
      if (p.vy < 0) p.vy = 0;
    } else if (p.y > H - r) {
      p.y = H - r;
      if (p.vy > 0) p.vy = 0;
    }
  }
}
function calibrateMass() {
  var P = sim.params;
  var n = sim.particles.length;
  if (!n) {
    P.massEff = 1;
    return;
  }
  P.massEff = 1;
  computeDensityPressure();
  // 自由表面粒子缺少邻居 ⇒ 密度天然偏低。若按全域平均标定，内部会整体过密而「炸开」；
  // 因此按内部（密度最高的一成粒子）对齐 ρ₀，表面欠密处压力自然为 0。
  var arr = [],
    i;
  for (i = 0; i < n; i++) arr.push(sim.particles[i].density);
  arr.sort(function (a, b) {
    return b - a;
  });
  var top = Math.max(1, Math.floor(n * 0.1)),
    sum = 0;
  for (i = 0; i < top; i++) sum += arr[i];
  var ref = sum / top;
  P.massEff = ref > 1e-12 ? P.restDensity / ref : 1;
  computeDensityPressure(); // 用标定后的质量刷新一次显示状态
  // 流体的质量面密度：ρ₀ 只是 SPH 数密度，浮力/石子质量必须用真实质量密度
  sim.massPerArea = P.massEff / (sim.spacing * sim.spacing);
  if (sim.stone) {
    sim.stone.mass = Math.max(0.05, P.stoneM) * sim.massPerArea * Math.PI * sim.stone.r * sim.stone.r;
  }
}

// ---------------------------------------------------------------- 格点生成
function fillRect(x, y, w, h, count, out, xf, vx = 0, vy = 0) {
  const rows = Math.max(1, Math.round(Math.sqrt((count * h) / w)));
  for (let j = 0; j < rows; j++) {
    const cols = Math.floor(((j + 1) * count) / rows) - Math.floor((j * count) / rows);
    for (let i = 0; i < cols; i++) {
      const a = x + ((i + 0.5) * w) / cols,
        b = y + ((j + 0.5) * h) / rows;
      const p = new Particle(...(xf ? xf(a, b) : [a, b]));
      p.vx = vx;
      p.vy = vy;
      out.push(p);
    }
  }
  return Math.sqrt((w * h) / count);
}

function fillDisc(cx, cy, count, out, sp) {
  const limit = Math.ceil(Math.sqrt(count));
  const points = [];
  for (let j = -limit; j <= limit; j++)
    for (let i = -limit; i <= limit; i++) points.push([i, j, i * i + j * j]);
  points.sort((a, b) => a[2] - b[2]);
  for (const [i, j] of points.slice(0, count)) out.push(new Particle(cx + i * sp, cy + j * sp));
}

function boundaryWalls() {
  return [
    [0, H, W, H], // 地面
    [0, 0, 0, H], // 左墙
    [W, 0, W, H], // 右墙
  ];
}

function groundShape() {
  return [
    [0, H],
    [W, H],
  ];
}

function buildCup(cx, cy, cw, ch, ang) {
  var ca = Math.cos(ang),
    sa = Math.sin(ang);
  function T(lx, ly) {
    return [cx + lx * ca - ly * sa, cy + lx * sa + ly * ca];
  }
  var hw = cw / 2;
  var bl = T(-hw, 0),
    br = T(hw, 0),
    tl = T(-hw, -ch),
    tr = T(hw, -ch);
  return {
    pivot: [cx, cy],
    cw: cw,
    ch: ch,
    angle: ang,
    T: T,
    walls: [
      [bl[0], bl[1], br[0], br[1]],
      [tl[0], tl[1], bl[0], bl[1]],
      [tr[0], tr[1], br[0], br[1]],
    ],
    shape: [tl, bl, br, tr],
  };
}

// 构建场景；返回粒子数组
function buildScene() {
  var s = sim.scene,
    P = sim.params,
    N = Math.max(1, P.n | 0);
  var pts = [],
    sp = 8,
    stone = null,
    cup = null;
  var walls = boundaryWalls(),
    shapes = [groundShape()];
  var np, nb;

  if (s === 'dambreak') {
    sp = fillRect(W * 0.05, H * 0.2, W * 0.3, H * 0.8 - 10, N, pts);
  } else if (s === 'drop') {
    // 底部水池 + 上方一团水（共享间距，保证密度一致）
    var px = W * 0.06,
      pw = W * 0.88,
      ph = H * 0.17,
      py = H - ph - 8;
    np = Math.max(1, Math.round(N * 0.62));
    nb = N - np;
    sp = fillRect(px, py, pw, ph, np, pts);
    fillDisc(W * 0.5, H * 0.29, nb, pts, sp);
  } else if (s === 'block') {
    np = Math.round(N * 0.55);
    nb = N - np;
    sp = fillRect(W * 0.05, H * 0.85, W * 0.9, H * 0.14, np, pts);
    const side = Math.sqrt(nb) * sp;
    fillRect((W - side) / 2, H * 0.06, side, side, nb, pts);
  } else if (s === 'two') {
    var half = Math.floor(N / 2),
      rest = N - half;
    var tw = W * 0.24,
      th = H * 0.42,
      ty = H * 0.34;
    fillRect(W * 0.05, ty, tw, th, half, pts, null, 210, 0);
    fillRect(W * 0.71, ty, tw, th, rest, pts, null, -210, 0);
    sp = Math.sqrt((tw * th) / Math.max(1, half));
  } else if (s === 'stone') {
    sp = fillRect(W * 0.04, H * 0.66, W * 0.92, H * 0.34 - 8, N, pts);
    var R = clamp(Math.min(W, H) * 0.042, 10, 46);
    stone = {
      x: clamp(P.stoneX * W, R, W - R),
      y: clamp(P.stoneY * H, R, H - R),
      vx: 0,
      vy: 0,
      r: R,
      rot: 0,
      mass: 0, // 由 calibrateMass 用真实质量密度补算
      density: P.stoneM,
    };
  } else if (s === 'pouring') {
    var cw = clamp(W * 0.115, 54, 130),
      ch = clamp(H * 0.2, 60, 170);
    cup = buildCup(W * 0.32, H * 0.28, cw, ch, (P.angle * Math.PI) / 180);
    var m2 = 5.5;
    sp = fillRect(-cw / 2 + m2, -ch + m2, cw - 2 * m2, ch - 2 * m2 - 4, N, pts, cup.T, 0, 0);
    // 接水杯置于溢流点正下方（倾角 0..88° 内溢流 x 仅在 ~352..414 间移动）
    var bw2 = clamp(W * 0.26, 90, 260),
      bh2 = clamp(H * 0.3, 70, 190);
    var cupB = buildCup(W * 0.46, H - 8, bw2, bh2, 0);
    walls = walls.concat(cup.walls, cupB.walls);
    shapes = shapes.concat([cup.shape, cupB.shape]);
  } else if (s === 'funnel') {
    var gap = W * 0.055;
    var fL0 = [W * 0.13, H * 0.2],
      fL1 = [W * 0.5 - gap, H * 0.58];
    var fR0 = [W * 0.87, H * 0.2],
      fR1 = [W * 0.5 + gap, H * 0.58];
    var neck = H * 0.09;
    var nL = [fL1[0], fL1[1] + neck],
      nR = [fR1[0], fR1[1] + neck];
    walls = walls.concat([
      [fL0[0], fL0[1], fL1[0], fL1[1]],
      [fR0[0], fR0[1], fR1[0], fR1[1]],
      [fL1[0], fL1[1], nL[0], nL[1]],
      [fR1[0], fR1[1], nR[0], nR[1]],
    ]);
    shapes = shapes.concat([
      [fL0, fL1, nL],
      [fR0, fR1, nR],
    ]);
    // 水柱必须完全位于漏斗口之上：否则边沿粒子会生成在斜壁内部，被碰撞推飞
    var colX = W * 0.22,
      colW = W * 0.56;
    sp = fillRect(colX, H * 0.01, colW, H * 0.17, N, pts);
  }

  sim.walls = walls;
  sim.shapes = shapes;
  sim.stone = stone;
  sim.cup = cup;
  sim.spacing = Math.max(2, sp || 8);
  return pts;
}

export function insideCupLocal(cup, x, y, margin) {
  var ca = Math.cos(-cup.angle),
    sa = Math.sin(-cup.angle);
  var dx = x - cup.pivot[0],
    dy = y - cup.pivot[1];
  var lx = dx * ca - dy * sa,
    ly = dx * sa + dy * ca;
  return Math.abs(lx) <= cup.cw / 2 + margin && ly <= margin && ly >= -cup.ch - margin;
}

// 旋转杯子：同时带动杯中的水（刚体旋转），保证「自由旋转」的直觉
export function rotateCupTo(deg) {
  var P = sim.params;
  var next = (clamp(deg, 0, 88) * Math.PI) / 180;
  P.angle = clamp(deg, 0, 88);
  if (!sim.cup) return;
  var cup = sim.cup;
  var dth = next - cup.angle;
  if (Math.abs(dth) > 1e-9) {
    var cos = Math.cos(dth),
      sin = Math.sin(dth);
    var cx = cup.pivot[0],
      cy = cup.pivot[1];
    var ps = sim.particles;
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i];
      if (!insideCupLocal(cup, p.x, p.y, 7)) continue; // 只带动杯中的水
      var dx = p.x - cx,
        dy = p.y - cy;
      p.x = cx + dx * cos - dy * sin;
      p.y = cy + dx * sin + dy * cos;
      var vx = p.vx * cos - p.vy * sin;
      var vy = p.vx * sin + p.vy * cos;
      p.vx = vx;
      p.vy = vy;
    }
  }
  var rebuilt = buildCup(cup.pivot[0], cup.pivot[1], cup.cw, cup.ch, next);
  // 替换旧杯子墙体/形状，保留其它场景墙体（接水杯、地面）
  var walls = [],
    shapes = [],
    i2;
  for (i2 = 0; i2 < sim.walls.length; i2++) {
    var seg = sim.walls[i2];
    if (seg === cup.walls[0] || seg === cup.walls[1] || seg === cup.walls[2]) continue;
    walls.push(seg);
  }
  for (i2 = 0; i2 < sim.shapes.length; i2++) {
    if (sim.shapes[i2] === cup.shape) continue;
    shapes.push(sim.shapes[i2]);
  }
  var cupWallSet = rebuilt.walls;
  sim.cup = rebuilt;
  sim.walls = walls.concat(cupWallSet);
  sim.shapes = shapes.concat([rebuilt.shape]);
}
