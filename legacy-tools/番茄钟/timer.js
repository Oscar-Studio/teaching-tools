import {
  minute,
  unit,
  defaults,
  fresh,
  day,
  active,
  spent,
  sum,
  clip,
  stop,
  select,
  cycle,
  rest,
  uid,
  lookup,
  linkTo,
  resolveHistory,
  equal,
} from './model.js';
import { state as s, owner, read, guestKey, cached, hasCache, now, commit, connect } from './cloud.js';
const $ = (id) => document.getElementById(id);
const modes = [...document.querySelectorAll('.modes button')];
const fields = [...document.querySelectorAll('#preferences input')];
const minutes = (ms) => +(ms / minute).toFixed(1);
const duration = (ms) => (ms > 0 && ms < minute ? Math.ceil(ms / 1000) + ' 秒' : minutes(ms) + ' 分钟');
const pad = (n) => String(n).padStart(2, '0');
const mmss = (seconds) => pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
function button(label, action, cls) {
  const b = el('button', label, cls);
  b.onclick = action;
  return b;
}
let toastTimeout, audio;
function notify(text, undo) {
  clearTimeout(toastTimeout);
  $('toast').replaceChildren(text);
  if (undo)
    $('toast').append(
      button('撤销', () => {
        $('toast').replaceChildren();
        undo();
      }),
    );
  toastTimeout = setTimeout(() => $('toast').replaceChildren(), undo ? 8000 : 3500);
}
function enableAudio() {
  if (!s.clock.settings.sound || !window.AudioContext) return;
  audio ??= new AudioContext();
  if (audio.state === 'suspended') audio.resume();
}

function chime() {
  if (!s.clock.settings.sound || !audio) return;
  [659, 880].forEach((frequency, index) => {
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    const t = audio.currentTime + index * 0.19;
    tone.frequency.value = frequency;
    gain.gain.setValueAtTime(0.065, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
    tone.connect(gain).connect(audio.destination);
    tone.start(t);
    tone.stop(t + 0.66);
  });
}

function makeDoc() {
  return {
    version: 2,
    theme: 'light',
    updatedAt: now(),
    tasks: [],
    groups: [{ id: uid(), name: '收件箱', color: '#5b8def', collapsed: false, order: 0 }],
  };
}
function addTask(doc, title, done = false) {
  if (!doc.groups.length) doc.groups = makeDoc().groups;
  const t = {
    id: uid(),
    title,
    done,
    groupId: doc.groups[0].id,
    order: doc.tasks.length,
    createdAt: now(),
    tags: [],
    notes: '',
    subtasks: [],
    priority: 0,
  };
  doc.tasks.unshift(t);
  return t;
}
function legacy() {
  const old = read('edu.pomodoro.v1.stats'),
    tasks = read('edu.pomodoro.v1.tasks') || [];
  const local = {
    clock: fresh({ ...defaults, ...read('edu.pomodoro.v1.settings') }),
    history: [],
    todos: makeDoc(),
  };
  for (const item of tasks.slice().reverse()) addTask(local.todos, item.name, item.done);
  if (old?.minutes) {
    const end = Date.parse(old.day + 'T23:59:59');
    local.history.push({
      id: 'legacy-' + old.day,
      summary: true,
      end,
      parts: [{ name: '旧版当日汇总', from: end - old.minutes * minute, to: end }],
    });
  }
  return local;
}
if (!owner && !hasCache) {
  Object.assign(s, legacy());
  commit();
}
async function importPrompt() {
  if (!owner) return;
  const guest = (await cached(guestKey))?.state || legacy();
  const tasks = guest.todos?.tasks || [];
  const rows = guest.history;
  const marker = 'edu.pomodoro.import.' + owner;
  if (localStorage.getItem(marker) || (!tasks.length && !rows.length)) return;
  const choices = $('choices');
  const boxes = [
    ...tasks.map((t) => t.title),
    ...rows.map(
      (r) => day(r.end) + ' · ' + minutes(sum(r.parts)) + ' 分钟' + (r.summary ? '（旧版汇总）' : ''),
    ),
  ].map((text) => {
    const row = el('label', text),
      box = el('input');
    box.type = 'checkbox';
    box.checked = true;
    row.append(box);
    choices.append(row);
    return box;
  });
  const close = () => {
    localStorage.setItem(marker, 'done');
    $('importer').close();
  };
  $('keep').onclick = close;
  $('import').onclick = () => {
    const doc = (s.todos ??= makeDoc());
    if (!doc.groups.length) doc.groups = makeDoc().groups;
    tasks.forEach((t, i) => {
      if (boxes[i].checked && !lookup(doc, { task: t.id }))
        doc.tasks.push({ ...t, groupId: doc.groups[0].id });
    });
    s.history = resolveHistory(
      [],
      rows.filter((r, i) => boxes[tasks.length + i].checked),
      s.history,
      confirm.bind(window),
    );
    update(true);
    close();
  };
  $('importer').showModal();
}
function update(tasks = false) {
  if (tasks && s.todos) s.todos.updatedAt = now();
  commit();
  render();
}
function toggle() {
  const c = s.clock;
  enableAudio();
  if (c.since) stop(c, now());
  else c.since = Math.max(now(), c.parts.at(-1)?.to || 0);
  update();
}
function modeChange(mode) {
  const c = s.clock;
  if (!c.mode && active(c)) return finish(mode);
  s.clock = fresh(c.settings, mode, c.target);
  update();
}
function finish(mode = null, discard = false, end = null) {
  const c = s.clock;
  const time = now();
  if (c.mode || !active(c)) return modeChange(mode ?? (c.mode ? 0 : 1));
  stop(c, time);
  if (discard || !c.parts.length) {
    s.clock = fresh(c.settings, 0, c.target);
    update();
    return;
  }
  const record = { id: c.id, end: end ?? time, parts: c.parts };
  s.history.push(record);
  const suggested = rest(s.history, c.settings);
  const next = mode ?? suggested.mode;
  s.clock = fresh(c.settings, next, c.target, next === suggested.mode ? suggested.total : undefined);
  if (next && c.settings.autoRest) s.clock.since = time;
  const after = structuredClone(s.clock);
  update();
  notify(
    '已保存 ' + duration(sum(record.parts)) + (next ? ' · 休息 ' + minutes(after.total) + ' 分钟' : ''),
    () => {
      if (!equal(after, s.clock) || !s.history.some((r) => r.id === c.id))
        return notify('计时已变化，未撤销其他设备的操作');
      s.history = s.history.filter((r) => r.id !== c.id);
      s.clock = c;
      update();
    },
  );
}
function choose(target, start = false) {
  const c = s.clock;
  if (start && c.mode) s.clock = fresh(c.settings, 0, target);
  else select(c, target, now());
  if (start && !s.clock.since) s.clock.since = now();
  update();
}
function review() {
  const c = s.clock;
  if (!c.since || c.mode) return;
  const at = now(),
    date = new Date(at);
  stop(c, at);
  const suggested = day(at) + ' ' + date.toTimeString().slice(0, 8);
  const answer = prompt(
    '检测到长时间专注或页面挂起。保留全部请确认，修改结束时间请填写本地日期和时间，输入「丢弃」可放弃本次记录。取消将暂停。',
    suggested,
  );
  if (answer === '丢弃') {
    finish(0, true);
    return;
  }
  c.reviewed = true;
  if (answer === null) {
    update();
    return;
  }
  const end = answer === suggested ? at : Date.parse(answer.replace(' ', 'T'));
  if (!Number.isFinite(end) || end > at || end <= c.parts[0]?.from) {
    notify('时间无效，已暂停。请重新核对');
    c.reviewed = false;
    update();
    return;
  }
  c.parts = clip(c.parts, end);
  c.elapsed = sum(c.parts);
  finish(null, false, end);
}
const totals = new Map();
function indexTime() {
  totals.clear();
  function add(p) {
    if (!p.task) return;
    const ms = p.to - p.from;
    totals.set(p.task, (totals.get(p.task) || 0) + ms);
    if (p.sub) {
      const key = p.task + '/' + p.sub;
      totals.set(key, (totals.get(key) || 0) + ms);
    }
  }
  for (const row of s.history) row.parts.forEach(add);
  s.clock.parts.forEach(add);
}
function totalFor(link) {
  const c = s.clock;
  const total = totals.get(link.sub ? link.task + '/' + link.sub : link.task) || 0;
  if (!c.mode && c.since && c.target?.task === link.task && (!link.sub || link.sub === c.target.sub))
    return total + Math.max(0, now() - c.since);
  return total;
}
function estimate(t, extra = false) {
  const result = prompt(
    extra ? '追加多少分钟？' : '预计投入多少分钟？输入 0 清除',
    extra ? '25' : String(t.estimate || 25),
  );
  if (result === null) return;
  const value = Number(result);
  if (!Number.isInteger(value) || value < 0 || value > 100000) return notify('请输入有效分钟数');
  t.estimate = value + (extra ? t.estimate || 0 : 0);
  update(true);
}
function complete(t) {
  const c = s.clock;
  t.done = !t.done;
  if (t.done && lookup(s.todos, c.target) === t) select(c, null, now());
  update(true);
}
let progressRows = [];
function taskRow(task, sub) {
  const t = sub || task,
    link = linkTo(task, sub),
    c = s.clock;
  const selected = c.target?.task === task.id && c.target.sub === link.sub;
  const row = el('li', null, sub ? 'child' : '');
  const check = el('input');
  check.type = 'checkbox';
  check.checked = !!t.done;
  check.setAttribute('aria-label', '完成 ' + t.title);
  check.onchange = () => complete(t);
  const pick = button(t.title, () => choose(selected ? null : link), 'select');
  pick.disabled = !!t.done;
  pick.setAttribute('aria-pressed', selected);
  pick.title = selected ? '取消选中' : '切换到此任务';
  const meta = el('span', '', 'meta');
  pick.append(meta);
  progressRows.push({ meta, link, t });
  const edit = button('预计', () => estimate(t), 'estimate');
  edit.title = '设置预计时长';
  const remove = button('×', () => {
    if (!c.mode && active(c) && c.target?.task === task.id && (!sub || c.target.sub === sub.id))
      return notify('请先结束专注或切换任务');
    if (!confirm('删除「' + t.title + '」？已保存的专注历史将保留。')) return;
    if (sub) task.subtasks = task.subtasks.filter((x) => x !== sub);
    else s.todos.tasks = s.todos.tasks.filter((x) => x !== task);
    if (!lookup(s.todos, c.target)) c.target = null;
    update(true);
  });
  remove.setAttribute('aria-label', '删除 ' + t.title);
  row.append(check, pick, edit, remove);
  $('list').append(row);
}
function progress() {
  const c = s.clock;
  for (const { meta, link, t } of progressRows) {
    const n = totalFor(link);
    meta.textContent =
      n || t.estimate
        ? minutes(n) +
          (t.estimate ? ' / ' + t.estimate : '') +
          ' 分钟 · ' +
          +(n / unit).toFixed(2) +
          ' 个番茄'
        : '';
  }
  const links = c.target?.sub ? [c.target, { task: c.target.task }] : [c.target];
  const reached = links.find((link) => {
    const item = lookup(s.todos, link);
    return item?.estimate && !item.done && !c.mode && totalFor(link) >= item.estimate * minute;
  });
  const item = lookup(s.todos, reached);
  $('hint').hidden = !item;
  if (item) $('hint').firstChild.textContent = item.title + ' 已达到预计时长';
  $('complete').onclick = () => complete(item);
  $('extend').onclick = () => estimate(item, true);
}
function dashboard() {
  const date = day(now());
  const today = s.history.filter((r) => day(r.end) === date).reduce((n, r) => n + sum(r.parts), 0);
  const count = Math.floor(today / unit),
    goal = s.clock.settings.goal;
  $('minutes').textContent = minutes(today);
  $('count').textContent = count;
  $('goal').textContent = '目标 ' + count + ' / ' + goal;
  $('meter').replaceChildren(
    ...Array.from({ length: goal }, (_, i) => el('i', null, i < count ? 'done' : '')),
  );
  const { progress, threshold } = cycle(s.history, s.clock.settings);
  roundNumber = Math.floor(progress / unit) + 1;
  $('carry').textContent =
    '本组 ' + minutes(progress) + ' 分钟 · 距长休息 ' + duration(threshold - progress);
}
let roundNumber = 1;
let lastTick = now(),
  lastDay = day(now()),
  lastSecond,
  alertId = '',
  alerts = 0;
function tick() {
  const c = s.clock,
    time = now(),
    elapsed = spent(c, time),
    left = c.total - elapsed;
  const gap = time - lastTick;
  lastTick = time;
  if (day(time) !== lastDay) {
    lastDay = day(time);
    dashboard();
  }
  if (c.since && !c.mode && !c.reviewed && (elapsed > 120 * minute || gap > 30 * minute)) return review();
  if (c.mode && c.since && left <= 0) {
    const scheduled = c.since + c.total - c.elapsed;
    s.clock = fresh(c.settings, 0, c.target);
    // All devices advancing the same rest interval must produce the same next session.
    s.clock.id = c.id + '-next';
    if (c.settings.autoWork && time - scheduled < minute) s.clock.since = scheduled;
    chime();
    notify('休息结束');
    update();
    return;
  }
  const overtime = !c.mode && left <= 0;
  const seconds = overtime ? Math.floor(-left / 1000) : Math.ceil(Math.max(0, left) / 1000);
  const value = (overtime ? '+' : '') + mmss(seconds);
  if (value === lastSecond) return;
  lastSecond = value;
  if (c.id !== alertId) {
    alertId = c.id;
    alerts = Number(sessionStorage.getItem('pom.alert.' + c.id) || 0);
  }
  const level = overtime ? (left <= -15 * minute ? 2 : 1) : 0;
  if (level > alerts) {
    alerts = level;
    sessionStorage.setItem('pom.alert.' + c.id, String(level));
    chime();
    notify(level === 2 ? '已超时 15 分钟，建议起身休息' : '已到计划时间，继续为你计时');
  }
  $('clock').classList.toggle('over', overtime);
  $('time').classList.toggle('wide', value.length > 5);
  $('time').textContent = value;
  $('status').textContent =
    !c.since && active(c)
      ? '已暂停'
      : overtime
        ? '累计专注 ' + minutes(elapsed) + ' 分钟'
        : c.since
          ? '预计 ' + new Date(time + left).toTimeString().slice(0, 5) + ' 到点'
          : c.mode
            ? '放松一下'
            : '准备专注';
  $('round').textContent = overtime
    ? level === 2
      ? '建议休息'
      : '超时专注'
    : c.mode
      ? modes[c.mode].textContent
      : '第 ' +
        roundNumber +
        ' / ' +
        c.settings.cycle +
        ' 轮';
  document.title = value + ' · ' + modes[c.mode].textContent + ' | 番茄钟';
  const fraction = overtime ? Math.min(1, -left / (15 * minute)) : Math.min(1, elapsed / c.total);
  $('arc').style.strokeDashoffset = overtime ? 1 - fraction : fraction;
  $('knob').setAttribute('transform', 'rotate(' + (overtime ? 360 : -360) * fraction + ' 160 160)');
  progress();
}
function render() {
  const c = s.clock,
    working = !c.mode && active(c);
  if (c.target && !lookup(s.todos, c.target) && !working) c.target = null;
  if ($('records').open) $('history').onclick();
  $('clock').classList.toggle('rest', !!c.mode);
  $('clock').classList.toggle('running', working);
  $('finish').hidden = !working;
  $('start')
    .querySelector('use')
    .setAttribute('href', c.since ? '#pause' : '#play');
  $('start').querySelector('span').textContent = c.since
    ? '暂停'
    : active(c)
      ? '继续'
      : c.mode
        ? '开始休息'
        : '开始专注';
  $('current').textContent = lookup(s.todos, c.target)?.title || '';
  modes.forEach((b, i) => b.setAttribute('aria-pressed', i === c.mode));
  $('sound').setAttribute('aria-pressed', c.settings.sound);
  $('sound').title = c.settings.sound ? '关闭提示音' : '开启提示音';
  $('waves').setAttribute('d', c.settings.sound ? 'M16 9q3 3 0 6m3-9q5 6 0 12' : 'M17 9l5 6m0-6-5 6');
  indexTime();
  progressRows = [];
  $('list').replaceChildren();
  const tasks = s.todos?.tasks || [];
  for (const t of tasks) {
    taskRow(t);
    for (const sub of t.subtasks || []) taskRow(t, sub);
  }
  $('summary').textContent = tasks.filter((t) => t.done).length + ' / ' + tasks.length;
  $('discard').hidden = !working;
  dashboard();
  lastSecond = null;
  tick();
}

$('start').onclick = toggle;
$('reset').onclick = () => modeChange(s.clock.mode);
$('finish').onclick = () => finish();
$('skip').onclick = () => (s.clock.mode ? modeChange(0) : finish());
$('discard').onclick = () => {
  if (confirm('放弃本次记录？本次所有任务分段均不会保存。')) finish(0, true);
};
modes.forEach(
  (b, i) =>
    (b.onclick = () => {
      if (s.clock.mode !== i) modeChange(i);
    }),
);
$('add').onsubmit = (e) => {
  e.preventDefault();
  const title = $('task').value.trim();
  if (!title) return;
  const t = addTask((s.todos ??= makeDoc()), title);
  $('task').value = '';
  if (!s.clock.target) select(s.clock, linkTo(t), now());
  update(true);
  $('task').focus();
  $('list').scrollTop = 0;
};
$('settings').onclick = $('goal').onclick = (e) => {
  const { durations, cycle, goal, autoRest, autoWork } = s.clock.settings;
  [...durations, cycle, goal].forEach((x, i) => (fields[i].value = x));
  fields[5].checked = autoRest;
  fields[6].checked = autoWork;
  $('dialog').showModal();
  if (e.currentTarget === $('goal')) fields[4].select();
};
$('close').onclick = () => $('dialog').close();
$('preferences').onsubmit = (e) => {
  e.preventDefault();
  const c = s.clock,
    n = fields.map((f) => f.valueAsNumber);
  c.settings = {
    ...c.settings,
    durations: n.slice(0, 3),
    cycle: n[3],
    goal: n[4],
    autoRest: fields[5].checked,
    autoWork: fields[6].checked,
  };
  if (!active(c)) c.total = c.settings.durations[c.mode] * minute;
  $('dialog').close();
  update();
  notify('设置已保存');
};
$('sound').onclick = () => {
  const cfg = s.clock.settings;
  cfg.sound = !cfg.sound;
  enableAudio();
  chime();
  update();
  notify(cfg.sound ? '提示音已开启' : '提示音已关闭');
};
$('dismiss').onclick = () => $('records').close();
$('history').onclick = () => {
  $('entries').replaceChildren();
  if (!s.history.length) $('entries').textContent = '完成首次专注后，记录会出现在这里。';
  for (const row of [...s.history].sort((a, b) => b.end - a.end)) {
    const article = el('article');
    article.append(
      el(
        'strong',
        day(row.end) +
          (row.summary ? ' 汇总' : ' ' + new Date(row.end).toTimeString().slice(0, 5)) +
          ' · ' +
          duration(sum(row.parts)),
      ),
    );
    for (const p of row.parts)
      article.append(el('div', (p.name || '自由专注') + ' · ' + duration(p.to - p.from)));
    $('entries').append(article);
  }
  if (!$('records').open) $('records').showModal();
};
document.addEventListener('keydown', (e) => {
  if (
    e.repeat ||
    e.isComposing ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    document.querySelector('dialog[open]') ||
    e.target.closest('input,textarea,[contenteditable]') ||
    (e.code === 'Space' && e.target.closest('button,a'))
  )
    return;
  const action = { Space: toggle, KeyR: $('reset').onclick, KeyS: $('skip').onclick }[e.code];
  if (action) {
    e.preventDefault();
    action();
  }
});
document.addEventListener('pointerdown', enableAudio, { once: true });
document.addEventListener('visibilitychange', tick);
if ('serviceWorker' in navigator)
  navigator.serviceWorker.register('./sw.js').catch(() => notify('离线重开暂不可用'));
render();
setInterval(tick, 250);
connect(render, notify)?.then(() => {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.has('task')) {
    const task = lookup(s.todos, { task: params.get('task') });
    const sub = task?.subtasks?.find((x) => x.id === params.get('sub'));
    if (!task || (params.get('sub') && !sub)) notify('未找到该账号下的待办，请先同步');
    else choose(linkTo(task, sub), true);
    history.replaceState(null, '', location.pathname);
  }
  importPrompt();
});
