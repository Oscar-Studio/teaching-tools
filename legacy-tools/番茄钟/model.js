export const minute = 60000,
  unit = 25 * minute;
export const uid = () => crypto.randomUUID();
export const defaults = {
  durations: [25, 5, 15],
  cycle: 4,
  goal: 8,
  autoRest: true,
  autoWork: false,
  sound: true,
};
export function fresh(
  settings = defaults,
  mode = 0,
  target = null,
  total = settings.durations[mode] * minute,
) {
  return { id: uid(), settings, mode, target, total, since: 0, elapsed: 0, parts: [] };
}
export const active = (c) => !!(c.since || c.elapsed || c.parts.length);
export const spent = (c, now) => c.elapsed + (c.since ? Math.max(0, now - c.since) : 0);
export const sum = (parts) => parts.reduce((n, p) => n + p.to - p.from, 0);
export const day = (t) => new Date(t).toLocaleDateString('sv-SE');
export function stop(c, at) {
  if (!c.since) return;
  if (!c.mode && at > c.since) c.parts.push({ ...c.target, from: c.since, to: at });
  c.elapsed = spent(c, at);
  c.since = 0;
}
export function select(c, target, at) {
  const running = c.since;
  stop(c, at);
  c.target = target;
  if (running) c.since = at;
}
export function clip(parts, end) {
  return parts.filter((p) => p.from < end).map((p) => ({ ...p, to: Math.min(p.to, end) }));
}
export function lookup(doc, link) {
  const t = doc?.tasks.find((t) => t.id === link?.task);
  return link?.sub ? t?.subtasks?.find((s) => s.id === link.sub) : t;
}
export function linkTo(t, sub) {
  return {
    task: t.id,
    sub: sub?.id || '',
    name: sub ? t.title + ' / ' + sub.title : t.title,
    parent: t.title,
    title: sub?.title || t.title,
  };
}
// Keep the extra minutes for the next threshold, but never use them twice to price a break.
export function cycle(history, settings) {
  const threshold = unit * settings.cycle;
  let progress = 0,
    group = 0,
    long = false;
  for (const row of [...history].sort((a, b) => a.end - b.end)) {
    if (row.summary) continue;
    const ms = sum(row.parts);
    if (long) group = 0;
    group += ms;
    progress += ms;
    long = progress >= threshold;
    progress %= threshold;
  }
  return { progress, group, long, threshold };
}
export function rest(history, settings) {
  const { long, group, threshold } = cycle(history, settings);
  const mode = long ? 2 : 1;
  const scale = long ? group / threshold : sum(history.at(-1).parts) / unit;
  return {
    mode,
    total: minute * Math.min(long ? 60 : 30, Math.max(1, Math.round(settings.durations[mode] * scale))),
  };
}
export function without(parts, masks) {
  let result = parts;
  for (const m of masks)
    result = result.flatMap((p) => {
      if (m.to <= p.from || p.to <= m.from) return [p];
      const pieces = [];
      if (p.from < m.from) pieces.push({ ...p, to: m.from });
      if (p.to > m.to) pieces.push({ ...p, from: m.to });
      return pieces;
    });
  return result;
}
export function resolveHistory(base, local, remote, ask) {
  const rows = new Map(remote.map((r) => [r.id, structuredClone(r)]));
  const originals = new Map(base.map((r) => [r.id, r]));
  const ids = new Set(local.map((r) => r.id));
  for (const prev of base)
    if (!ids.has(prev.id)) {
      const other = rows.get(prev.id);
      if (!other || equal(prev, other) || ask('云端已修改本机撤销的记录。仍要撤销这条记录吗？'))
        rows.delete(prev.id);
    }
  for (const r of local) {
    const before = originals.get(r.id);
    const existing = rows.get(r.id);
    if (equal(r, before) || equal(r, existing)) continue;
    // Two taps on the same finish button may arrive milliseconds apart.
    if (
      existing &&
      Math.abs(existing.end - r.end) < 1000 &&
      existing.parts.length === r.parts.length &&
      r.parts.every(
        (p, i) =>
          equal({ ...p, to: 0 }, { ...existing.parts[i], to: 0 }) &&
          Math.abs(p.to - existing.parts[i].to) < 1000,
      )
    )
      continue;
    if (
      !equal(before, existing) &&
      !ask(
        '同一场专注发生变化。本机 ' +
          duration(r) +
          '，云端 ' +
          duration(existing) +
          '。确定采用本机，取消保留云端。',
      )
    )
      continue;
    const row = structuredClone(r);
    if (!row.summary)
      for (const other of rows.values()) {
        if (other.id === row.id || other.summary) continue;
        const trimmed = without(row.parts, other.parts);
        const overlap = sum(row.parts) - sum(trimmed);
        if (!overlap) continue;
        if (
          ask(
            '本机「' +
              (row.parts[0]?.name || '自由专注') +
              '」与云端「' +
              (other.parts[0]?.name || '自由专注') +
              '」重叠 ' +
              +(overlap / minute).toFixed(2) +
              ' 分钟。确定将重叠时间归入本机，取消归入云端。',
          )
        ) {
          other.parts = without(other.parts, row.parts);
          if (!other.parts.length) rows.delete(other.id);
        } else row.parts = trimmed;
      }
    if (row.parts.length) rows.set(row.id, row);
  }
  return [...rows.values()];
}
function duration(r) {
  return r
    ? +(sum(r.parts) / minute).toFixed(2) + ' 分钟（' + new Date(r.end).toLocaleString() + '）'
    : '无记录';
}
export function equal(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  );
}
