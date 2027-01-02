import { uid, active, lookup, linkTo, resolveHistory, equal, fresh, stop, without, sum } from './model.js';

const endpoint = 'https://api.oscarstudio.cn/api/todos';
export function identity() {
  try {
    const token = document.cookie
      .split('; ')
      .find((x) => x.startsWith('userToken='))
      ?.slice(10);
    const { data, exp } = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (exp * 1000 > Date.now() && data.kind !== 'guest' && !data.is_guest)
      return String(data.id ?? data.user_id);
  } catch {}
  return '';
}
export const owner = identity();
const key = 'edu.pomodoro.v2.' + (owner || 'local');
export function read(k = key) {
  try {
    return JSON.parse(localStorage.getItem(k));
  } catch {
    return null;
  }
}
export const guestKey = 'edu.pomodoro.v2.local';
const label = document.getElementById('sync');
function status(text, warn = false) {
  label.textContent = text;
  label.classList.toggle('warn', warn);
}
// IndexedDB holds large offline snapshots without relying on the small Web Storage quota.
function openCache() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('edu.pomodoro', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('accounts');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const db = await openCache().catch(() => null);
export function cached(k = key) {
  const pending = read(k);
  if (pending || !db) return Promise.resolve(pending);
  return new Promise((resolve) => {
    const req = db.transaction('accounts').objectStore('accounts').get(k);
    req.onsuccess = () => resolve(req.result ?? read(k));
    req.onerror = () => resolve(read(k));
  });
}
const saved = await cached();
export const hasCache = !!saved;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(key) : null;
export const state = saved?.state || { todos: null, clock: fresh(), history: [] };
let base = saved?.base || { revision: 0, todos: null, clock: null, history: [] };
let needsChoice = false;
let op = saved?.op,
  running = false,
  again = false,
  stream,
  refresh,
  notice;
let offset = 0;
export const now = () => Date.now() + offset;
const save = () => {
  const snapshot = { state, base: op ? base : { revision: base.revision }, op };
  try {
    if (db) {
      // A navigation may abort an outstanding IDB transaction. Journal until it commits.
      const stamp = uid();
      try {
        localStorage.setItem(key, JSON.stringify({ ...snapshot, stamp }));
      } catch {
        localStorage.removeItem(key);
      }
      const tx = db.transaction('accounts', 'readwrite');
      tx.objectStore('accounts').put(snapshot, key);
      tx.oncomplete = () => {
        if (read()?.stamp === stamp) localStorage.removeItem(key);
      };
      tx.onabort = () => status('存储空间不足，未保存', true);
    } else localStorage.setItem(key, JSON.stringify(snapshot));
    if (!op) channel?.postMessage(snapshot);
  } catch {
    status('存储空间不足，未保存', true);
  }
};
if (saved && !op) base = { ...structuredClone(state), revision: base.revision };
export function commit() {
  if (identity() !== owner) return location.reload();
  if (owner) op = uid();
  save();
  if (owner) sync();
}
function choose(message) {
  const answer = prompt(message + '\n1 恢复原任务　2 改关联其他任务　3 仅保留历史', '3');
  if (!['1', '2', '3'].includes(answer)) throw Error('记录待确认，点此重试');
  return answer;
}
function remapDeleted(local, previous, remote) {
  const choices = new Map();
  const old = new Map(previous.history.map((r) => [r.id, r]));
  const parts = local.history.filter((r) => !equal(r, old.get(r.id))).flatMap((r) => r.parts);
  parts.push(...local.clock.parts);
  if (local.clock.target) parts.push(local.clock.target);
  for (const p of parts) {
    if (!p.task || lookup(remote.todos, p) || !lookup(previous.todos, p)) continue;
    const k = p.task + '/' + p.sub;
    if (!choices.has(k)) {
      const choice = choose('「' + p.name + '」已在另一设备删除。已保留专注时间。');
      let link = null;
      if (choice === '1') {
        const original = lookup(previous.todos, { task: p.task });
        const doc = local.todos;
        if (!doc) throw Error('请先同步任务');
        const parent = lookup(remote.todos, { task: p.task });
        if (parent && p.sub) {
          const copy = structuredClone(parent);
          const sub = { ...lookup(previous.todos, p), id: uid() };
          copy.subtasks = [...(copy.subtasks || []), sub];
          doc.tasks = doc.tasks.map((t) => (t.id === copy.id ? copy : t));
          link = linkTo(copy, sub);
        } else {
          const group = remote.todos?.groups[0] || {
            id: uid(),
            name: '恢复的任务',
            color: '#d8543d',
            order: 0,
          };
          if (!doc.groups.some((g) => g.id === group.id)) doc.groups.push(group);
          const copy = {
            ...original,
            groupId: group.id,
            id: uid(),
            subtasks: (original.subtasks || []).map((s) => ({ ...s, id: uid() })),
          };
          doc.tasks.push(copy);
          link = linkTo(copy, copy.subtasks[original.subtasks?.findIndex((s) => s.id === p.sub)]);
        }
      } else if (choice === '2') {
        const targets = (remote.todos?.tasks || []).flatMap((t) => [
          linkTo(t),
          ...(t.subtasks || []).map((s) => linkTo(t, s)),
        ]);
        const n = prompt('选择要关联的任务编号\n' + targets.map((t, i) => i + 1 + ' ' + t.name).join('\n'));
        link = targets[Number(n) - 1];
        if (!link) throw Error('未选择任务，点此重试');
      }
      choices.set(k, link);
    }
    const to = choices.get(k);
    if (to) Object.assign(p, to);
    else if (p === local.clock.target) local.clock.target = null;
    else {
      p.name += '（已删除）';
      delete p.task;
      delete p.sub;
    }
  }
}

function reconcile(local, previous, remote) {
  const cloud = remote.clock;
  if (cloud && !equal(previous.clock, cloud) && !equal(cloud, local.clock)) {
    if (equal(previous.clock, local.clock)) local.clock = structuredClone(cloud);
    else if (remote.history.some((r) => r.id === local.clock.id)) {
      // A different client ended this session while we were disconnected.
      const c = local.clock;
      stop(c, now());
      if (c.parts.length) local.history.push({ id: c.id, end: c.parts.at(-1).to, parts: c.parts });
      local.clock = structuredClone(cloud);
    } else if (active(cloud) && cloud.id !== local.clock.id) {
      const c = local.clock;
      if (!c.mode && active(c)) {
        stop(c, now());
        if (c.parts.length) local.history.push({ id: c.id, end: c.parts.at(-1).to, parts: c.parts });
      }
      local.clock = structuredClone(cloud);
      notice('已接续云端正在进行的专注');
    } else if (!confirm('另一台设备已更改计时。确定采用本机计时状态，取消保留云端状态。')) {
      local.clock = structuredClone(cloud);
    }
  }
  // Never let a late finish for an old session overwrite a new live clock.
  if (!active(local.clock) && local.clock.target && !lookup(local.todos, local.clock.target))
    local.clock.target = null;
  remapDeleted(local, previous, remote);
  local.history = resolveHistory(previous.history, local.history, remote.history, confirm.bind(window));
  // Do not double-book an interval that overlaps an unfinished session.
  const live = local.clock;
  if (!live.mode && active(live)) {
    const running = !!live.since;
    const at = now();
    const snapshot = structuredClone(live);
    stop(snapshot, at);
    for (const row of local.history) {
      if (row.summary || row.end < snapshot.parts[0]?.from) continue;
      const kept = without(snapshot.parts, row.parts);
      const overlap = sum(snapshot.parts) - sum(kept);
      if (overlap <= 0) continue;
      if (
        confirm(
          '已保存记录与当前专注重叠 ' +
            Math.ceil(overlap / 1000) +
            ' 秒。确定归入当前专注，取消归入历史记录。',
        )
      ) {
        row.parts = without(row.parts, snapshot.parts);
      } else {
        snapshot.parts = kept;
        live.parts = kept;
        live.elapsed = sum(kept);
        live.since = running ? at : 0;
      }
    }
    local.history = local.history.filter((r) => r.parts.length);
  }
  return local;
}
function payload(local, remote, todoBase) {
  const prev = new Map(remote.history.map((r) => [r.id, r]));
  const ids = new Set(local.history.map((r) => r.id));
  const data = {
    owner,
    op,
    revision: remote.revision,
    clock: local.clock,
    upsert: local.history.filter((r) => !equal(prev.get(r.id), r)),
    remove: remote.history.filter((r) => !ids.has(r.id)).map((r) => r.id),
  };
  if (local.todos && !equal(local.todos, todoBase)) {
    data.todos = local.todos;
    data.base = todoBase;
  }
  return data;
}
async function request(body) {
  const start = Date.now();
  const response = await fetch(endpoint + (body ? '/focus?focus=1' : '?focus=1'), {
    method: body ? 'POST' : 'GET',
    credentials: 'include',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(Error(data.message || '同步失败'), { data, code: response.status });
  if (data.owner !== owner || identity() !== owner) throw Error('账号发生变化，请刷新');
  offset = data.serverTime - Math.round((start + Date.now()) / 2);
  return data;
}
export async function sync() {
  if (!owner || identity() !== owner || needsChoice) return;
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    if (!navigator.onLine) {
      status('离线计时中 · 点此同步', true);
      return;
    }
    const sent = op;
    if (sent) status('同步中…');
    let remote = await request();
    if (sent !== op) {
      again = true;
      return;
    }
    if (sent && remote.lastOp !== sent) {
      const local = reconcile(structuredClone(state), base, remote);
      const body = payload(local, remote, base.todos);
      try {
        remote = await request(body);
      } catch (e) {
        if (e.code !== 409) throw e;
        if (e.data.current?.revision !== remote.revision) {
          again = true;
          return;
        }
        if (!e.message.includes('待办')) throw e;
        body.prefer = confirm('待办修改冲突。确定保留冲突项的本机修改，取消采用云端内容。')
          ? 'local'
          : 'cloud';
        remote = await request(body);
      }
    }
    if (sent !== op) {
      if (sent) base = remote;
      again = true;
      return;
    }
    const changed = sent || base.revision !== remote.revision || !equal(state.todos, remote.todos);
    if (!changed) {
      status('已同步');
      return;
    }
    base = remote;
    state.todos = structuredClone(remote.todos);
    state.history = structuredClone(remote.history);
    if (remote.clock) state.clock = structuredClone(remote.clock);
    op = null;
    save();
    status('已同步');
    refresh();
  } catch (e) {
    if (e.code === 401 || e.code === 403) {
      stream?.close();
      status('登录状态已更改，请重新登录', true);
      return;
    }
    if (e.code === 423 && e.data.current?.todos) {
      const t = lookup(e.data.current.todos, { task: e.data.current.clock?.target?.task });
      if (t && state.todos) {
        state.todos.tasks = state.todos.tasks.filter((x) => x.id !== t.id).concat(t);
        refresh();
        save();
      }
    }
    needsChoice = e.message.includes('重试') || e.code === 400 || e.code === 413;
    status(e instanceof TypeError || e.name === 'TimeoutError' ? '离线计时中 · 点此同步' : e.message, true);
  } finally {
    running = false;
    if (again) {
      again = false;
      setTimeout(sync, 80);
    }
  }
}
export function connect(render, notify) {
  refresh = render;
  notice = notify;
  const check = () => {
    if (identity() !== owner) {
      stream?.close();
      location.reload();
    }
  };
  setInterval(check, 2000);
  window.addEventListener('user:login-changed', check);
  if (channel)
    channel.onmessage = ({ data }) => {
      if (op || data.base.revision < base.revision || identity() !== owner) return;
      Object.assign(state, data.state);
      base = { ...structuredClone(state), revision: data.base.revision };
      refresh();
    };
  if (!owner) {
    label.onclick = () =>
      (location.href = 'https://api.oscarstudio.cn/auth.html?return=' + encodeURIComponent(location.href));
    status('本机记录 · 登录同步');
    return;
  }
  label.onclick = () => {
    needsChoice = false;
    sync();
  };
  window.addEventListener('online', sync);
  window.addEventListener('offline', () => status('离线计时中', true));
  window.addEventListener('focus', () => {
    check();
    sync();
  });
  stream = new EventSource(endpoint + '/events', { withCredentials: true });
  stream.onmessage = (e) => {
    if (e.data === 'ready' || Number(e.data) > base.revision) sync();
  };
  // Also reconcile periodically if a notification was lost or handled by another worker.
  let ticks = 0;
  setInterval(() => {
    if (navigator.onLine && !document.hidden && (op || ++ticks % (stream.readyState === 1 ? 15 : 3) === 0))
      sync();
  }, 2000);
  status('正在连接');
  return sync();
}
