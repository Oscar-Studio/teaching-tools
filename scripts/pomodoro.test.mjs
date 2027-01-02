import test from 'node:test';
import assert from 'node:assert/strict';
import {
  minute as m,
  fresh,
  defaults,
  select,
  stop,
  sum,
  rest,
  cycle,
  clip,
  resolveHistory,
} from '../legacy-tools/番茄钟/model.js';

function entry(id, start, end) {
  return { id, end: end * m, parts: [{ from: start * m, to: end * m }] };
}
test('task changes exclude pauses and keep overtime in the same session', () => {
  const c = fresh();
  c.since = m;
  select(c, { task: 'math' }, 11 * m);
  stop(c, 16 * m);
  select(c, { task: 'english' }, 20 * m);
  c.since = 21 * m;
  stop(c, 46 * m);
  assert.equal(c.elapsed, 40 * m);
  assert.deepEqual(
    c.parts.map((p) => [p.task, (p.to - p.from) / m]),
    [
      [undefined, 10],
      ['math', 5],
      ['english', 25],
    ],
  );
  assert.equal(sum(clip(c.parts, 26 * m)), 20 * m);
});
test('short and long breaks, partial sessions and carry use fixed 25 minute units', () => {
  const settings = { ...defaults, durations: [45, 5, 15] };
  const history = [entry('a', 1, 41)];
  assert.deepEqual(rest(history, settings), { mode: 1, total: 8 * m });
  history.push(entry('b', 45, 85), entry('c', 90, 130));
  assert.deepEqual(rest(history, settings), { mode: 2, total: 18 * m });
  assert.equal(cycle(history, settings).progress, 20 * m);
  history.push(entry('d', 150, 160));
  assert.equal(cycle(history, settings).group, 10 * m);
  assert.equal(cycle(history, settings).progress, 30 * m);
});
test('offline overlap is assigned once, retries are idempotent', () => {
  const local = [entry('math', 1, 26), entry('music', 31, 56)],
    remote = [entry('art', 46, 71)];
  for (const choice of [true, false]) {
    const rows = resolveHistory([], local, remote, () => choice);
    assert.equal(sum(rows.flatMap((r) => r.parts)), 65 * m);
    assert.equal(sum(rows.find((r) => r.id === 'music').parts), (choice ? 25 : 15) * m);
    assert.deepEqual(
      resolveHistory([], rows, rows, () => assert.fail()),
      rows,
    );
  }
});
