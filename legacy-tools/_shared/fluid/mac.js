import { W, H, clamp } from './common.js';
export const scenes = {
  cylinder: ['圆柱绕流', '观察圆柱两侧的加速区。拖动圆柱，切换涡量看尾流。'],
  vortex: ['双涡', '两团染料反向旋转。打开速度箭头，比较两侧的流向。'],
  jets: ['对向喷流', '两股染料迎面相撞。画一道挡板，观察射流如何分开。'],
  dambreak: ['溃坝近似', '重染料在充满流体的槽中下沉，模拟水柱展开，不含自由液面。'],
  blank: ['自由实验', '先画障碍，再注入染料并拖动搅拌。'],
};
const P = { resolution: 144, iterations: 22, mu: 0.04, g: 0, inlet: 225, span: 55, radius: 54 };
export const sim = { params: P, scene: 'cylinder' };
let nx, ny, n, dx, u, v, dye, pressure, solid, paint, tu, tv, td;
const index = (x, y) => clamp(1 + Math.floor(x / dx), 1, nx) + n * clamp(1 + Math.floor(y / dx), 1, ny);
export function boundaries() {
  solid.set(paint);
  for (let y = 1; y <= ny; y++)
    for (let x = 1; x <= nx; x++) {
      const i = x + n * y,
        c = sim.circle;
      if (c && ((x - 0.5) * dx - c.x) ** 2 + ((y - 0.5) * dx - c.y) ** 2 < c.r * c.r) solid[i] = 1;
      if (solid[i]) dye[i] = pressure[i] = u[i] = u[i + 1] = v[i] = v[i + n] = 0;
    }
}
export function reset() {
  nx = P.resolution;
  ny = (nx * H) / W;
  n = nx + 2;
  dx = W / nx;
  const size = n * (ny + 2),
    field = () => new Float32Array(size);
  u = field();
  v = field();
  dye = field();
  pressure = field();
  tu = field();
  tv = field();
  td = field();
  paint = new Uint8Array(size);
  solid = new Uint8Array(size);
  const flow = sim.scene === 'cylinder';
  sim.circle = flow ? { x: 320, y: 299, r: 66 } : null;
  Object.assign(sim, { nx, ny, n, dx, u, v, dye, pressure, solid });
  for (let y = 0; y <= ny + 1; y++)
    for (let x = 0; x <= nx + 1; x++) {
      const i = x + y * n,
        X = (x - 0.5) * dx,
        Y = (y - 0.5) * dx;
      if (!y || y > ny || !x || (!flow && x > nx)) {
        paint[i] = 1;
        continue;
      }
      if (flow) {
        u[i] = P.inlet;
        const dist = Math.abs(Y - H / 2);
        dye[i] = dist < P.span && X < 250 ? 1 : dist < 13 && X > 400 ? 0.65 : 0;
        v[i] = 8 * Math.sin(X / 45) * Math.exp(-dist / 120);
      }
      if (sim.scene === 'dambreak' && X < 300 && Y > 100) dye[i] = 1;
      if (sim.scene === 'vortex')
        for (const sign of [-1, 1]) {
          const a = X - W / 2 - sign * 165,
            b = Y - H / 2,
            r = Math.hypot(a, b);
          const spin = sign * 4 * Math.exp((-r * r) / 24000);
          u[i] -= spin * b;
          v[i] += spin * a;
          if (r < 150) dye[i] = 0.55 + 0.45 * Math.cos(3 * Math.atan2(b, a) + r / 23);
        }
    }
  boundaries();
  // Start at a developed flow so the first frame shows the experiment.
  if (flow || sim.scene === 'jets') for (let i = 0; i < 40; i++) stepPhysics();
}

// Staggered faces u[i], v[i] are the left and upper edges of cell i.
// Interpolate only from open faces or fluid cells.
function sample(a, x, y, offset) {
  x = clamp(x, 1, nx);
  y = clamp(y, 1, ny);
  const X = x | 0,
    Y = y | 0,
    i = X + n * Y;
  x -= X;
  y -= Y;
  let sum = 0,
    w = 0;
  for (let j = 0; j <= 1; j++)
    for (let k = 0; k <= 1; k++) {
      const t = i + j * n + k;
      if (solid[t] || solid[t - offset]) continue;
      const weight = (k ? x : 1 - x) * (j ? y : 1 - y);
      sum += weight * a[t];
      w += weight;
    }
  return w ? sum / w : 0;
}
function advect(a, i, x, y, offset) {
  const val = sample(a, x, y, offset);
  const avg = (a[i - 1] + a[i + 1] + a[i - n] + a[i + n]) * 0.25;
  return clamp(val + (avg - val) * P.mu, -720, 720);
}
function substep(dt) {
  const h = dt / dx,
    flow = !!sim.circle;
  for (let y = 1; y <= ny; y++)
    for (let x = 1; x <= nx; x++) {
      const i = x + y * n;
      if (solid[i]) continue;
      if (!solid[i - 1])
        tu[i] = advect(
          u,
          i,
          x - h * u[i],
          y - h * 0.25 * (v[i] + v[i + n] + v[i - 1] + v[i + n - 1]),
          1,
        );
      if (!solid[i - n])
        tv[i] = advect(
          v,
          i,
          x - h * 0.25 * (u[i] + u[i + 1] + u[i - n] + u[i - n + 1]),
          y - h * v[i],
          n,
        );
    }
  for (let y = 1; y <= ny; y++)
    for (let x = 1; x <= nx; x++) {
      const i = x + y * n;
      if (solid[i]) continue;
      const b = (y - 0.5) * dx - H / 2;
      u[i] = solid[i - 1] ? 0 : tu[i];
      v[i] = solid[i - n] ? 0 : tv[i] + dt * P.g * (dye[i] + dye[i - n]) * 0.5;
      if (flow) {
        if (x === 1) {
          u[i] = P.inlet;
          dye[i] = Math.abs(b) < P.span ? 1 : 0;
        }
        if (x === nx) u[i + 1] = u[i];
      }
      if (sim.scene === 'jets' && Math.abs(b) < P.span && (x === 5 || x === nx - 4) && !solid[i - 1]) {
        dye[i] = 1;
        u[i] = x === 5 ? P.inlet : -P.inlet;
      }
    }
  // Project the face velocities by successive over-relaxation.
  pressure.fill(0);
  for (let k = 0; k < P.iterations; k++)
    for (let y = 1; y <= ny; y++)
      for (let x = 1; x <= nx; x++) {
        const i = x + y * n;
        if (solid[i]) continue;
        const l = 1 - solid[i - 1],
          r = 1 - solid[i + 1],
          t = 1 - solid[i - n],
          b = 1 - solid[i + n];
        const count = l + r + t + b;
        if (!count) continue;
        const correction = (1.82 * (u[i] - u[i + 1] + v[i] - v[i + n])) / count;
        u[i] -= l * correction;
        u[i + 1] += r * correction;
        v[i] -= t * correction;
        v[i + n] += b * correction;
        pressure[i] += correction / h;
      }
  for (let y = 1; y <= ny; y++)
    for (let x = 1; x <= nx; x++) {
      const i = x + y * n;
      if (solid[i]) {
        td[i] = 0;
        continue;
      }
      const a = 0.5 * h * (u[i] + u[i + 1]),
        b = 0.5 * h * (v[i] + v[i + n]);
      td[i] = sample(dye, x - a, y - b, 0) * (flow || sim.scene === 'jets' ? 0.997 : 1);
    }
  dye.set(td);
}
export function stepPhysics(dt = 1 / 60) {
  let peak = 0;
  for (let i = 0; i < u.length; i++) peak = Math.max(peak, Math.abs(u[i]), Math.abs(v[i]));
  const count = clamp(Math.ceil((peak * dt) / dx), 1, 5);
  for (let i = 0; i < count; i++) substep(dt / count);
}
export function interact(tool, x, y, ax, ay) {
  const radius = tool === 'wall' ? P.radius * 0.45 : P.radius;
  for (let j = 1; j <= ny; j++)
    for (let k = 1; k <= nx; k++) {
      const i = j * n + k,
        w = 1 - Math.hypot((k - 0.5) * dx - x, (j - 0.5) * dx - y) / radius;
      if (w <= 0) continue;
      if (tool === 'wall') paint[i] = 1;
      if (tool === 'erase') {
        paint[i] = 0;
        dye[i] = 0;
      }
      if (solid[i]) continue;
      if (tool === 'add') dye[i] = Math.min(1, dye[i] + w * 2);
      if (tool === 'stir' || tool === 'add') {
        if (!solid[i - 1]) u[i] = clamp(u[i] + w * ax, -600, 600);
        if (!solid[i - n]) v[i] = clamp(v[i] + w * ay, -600, 600);
      }
    }
  if (tool === 'wall' || tool === 'erase') boundaries();
}
export function read(x, y) {
  const i = index(x, y);
  return { i, x: ((i % n) - 0.5) * dx, y: (Math.floor(i / n) - 0.5) * dx };
}
export function curl(i) {
  return (v[i + 1] - v[i - 1] - u[i + n] + u[i - n]) / (2 * dx);
}
