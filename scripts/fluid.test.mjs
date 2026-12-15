import test from 'node:test';
import assert from 'node:assert/strict';
import * as mac from '../legacy-tools/_shared/fluid/mac.js';
import * as sph from '../legacy-tools/_shared/fluid/sph.js';
import { W, H } from '../legacy-tools/_shared/fluid/common.js';

for (const engine of [mac, sph]) {
  for (const scene of Object.keys(engine.scenes)) {
    test(scene + ' 长时间演化', () => {
      const a = engine.sim;
      a.scene = scene;
      if (engine === mac) a.params.g = scene === 'dambreak' ? 500 : 0;
      else a.params.n = scene === 'pouring' ? 350 : 900;
      engine.reset();
      for (let i = 0; i < 180; i++) {
        if (scene === 'pouring') sph.rotateCupTo(i * 0.6);
        engine.stepPhysics();
      }
      if (engine === mac) {
        for (const field of [a.u, a.v, a.pressure, a.dye]) assert(field.every(Number.isFinite));
        assert(a.dye.every((x) => x >= 0 && x <= 1));
        if (scene !== 'blank') assert(a.dye.some((x) => x > 0));
      } else {
        assert.equal(a.particles.length, a.params.n);
        for (const p of a.particles) {
          assert(p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H);
          assert([p.vx, p.vy, p.density, p.pressure].every(Number.isFinite));
        }
        if (scene === 'pouring' || scene === 'funnel') assert(a.particles.some((p) => p.y > 0.85 * H));
      }
    });
  }
}
test('压力投影显著减小散度', () => {
  const a = mac.sim;
  a.scene = 'blank';
  mac.reset();
  mac.interact('stir', 300, 300, 300, 0);
  function divergence() {
    let sum = 0;
    for (let i = a.n + 1; i < a.n * (a.ny + 1); i++)
      if (!a.solid[i]) sum += (a.u[i + 1] - a.u[i] + a.v[i + a.n] - a.v[i]) ** 2;
    return sum;
  }
  const initial = divergence();
  mac.stepPhysics();
  assert(divergence() < initial * 0.1);
});
test('手绘墙面阻断速度并支持擦除', () => {
  mac.sim.scene = 'blank';
  mac.reset();
  const { i } = mac.read(200, 300);
  const { n, solid, u, v, dye } = mac.sim;
  mac.interact('wall', 200, 300);
  mac.interact('add', 200, 300, 400, 400);
  mac.stepPhysics();
  assert.equal(solid[i], 1);
  assert.deepEqual([u[i], u[i + 1], v[i], v[i + n], dye[i]], [0, 0, 0, 0, 0]);
  mac.interact('erase', 200, 300);
  assert.equal(solid[i], 0);
});
