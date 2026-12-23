import { median } from './history.mjs';

const HOUR = 3600_000;
const BROKEN = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE']);

/**
 * How many tries a pull request took: one, plus one for each push whose checks failed. Checks that a
 * newer push cancelled do not count. Null when none of its pushes had checks.
 */
export function triesOf(commits) {
  let checked = 0;
  let failed = 0;
  for (const { commit } of commits ?? []) {
    const contexts = commit?.statusCheckRollup?.contexts;
    const counts = [...(contexts?.checkRunCountsByState ?? []), ...(contexts?.statusContextCountsByState ?? [])].filter((c) => c.count > 0);
    if (!counts.length) continue;
    checked++;
    if (counts.some((c) => BROKEN.has(c.state))) failed++;
  }
  return checked ? failed + 1 : null;
}

const sizeOf = (p) => p.added + p.removed;
const isResolved = (i) => i.kind === 'issue' && i.closed && !i.dropped;

/** The key figures for the time from `from` up to `to`, or up to now if that comes first. */
export function measure(items, from, to, now) {
  const end = Math.min(to, now);
  const within = (t) => t && t >= from && t < to && t <= now;
  const hours = Math.max(1, (end - from) / HOUR); // the first minutes of an hour say little about its pace
  const resolved = items.filter((i) => isResolved(i) && within(i.closed));
  const created = items.filter((i) => i.kind === 'issue' && within(i.created)).length;
  const merged = items.filter((i) => i.kind === 'pr' && within(i.merged));
  const tries = [0, 0, 0, 0]; // first, second, third, later
  for (const p of merged) if (p.tries) tries[Math.min(p.tries, 4) - 1]++;
  const known = tries.reduce((a, b) => a + b);
  return {
    resolvedPerHour: resolved.length / hours,
    mergedPerHour: merged.length / hours,
    linesPerHour: merged.reduce((sum, p) => sum + sizeOf(p), 0) / hours,
    firstTry: known ? tries[0] / known : null,
    tries,
    timeToMerge: median(merged.map((p) => p.merged - p.created)),
    timeToResolve: median(resolved.map((i) => i.closed - i.created)),
    size: median(merged.map(sizeOf)),
    keepUp: created ? resolved.length / created : null,
  };
}

/** Everything on the KPIs page. `starts` are the beginnings of the bars; `open` is the number of open issues now, if known. */
export function kpiReport({ items, starts, now, open, before }) {
  const edges = [...starts, Infinity];
  const issues = items.filter((i) => i.kind === 'issue');
  const buckets = starts.map((start, n) => {
    const to = edges[n + 1];
    // Counted back from what is open now: take away what came later, put back what was closed later.
    const later = (t) => t && t >= to && t <= now;
    const left = open === null ? null : Math.max(0, open - issues.filter((i) => later(i.created)).length + issues.filter((i) => later(i.closed)).length);
    return { start, ...measure(items, start, to, now), open: left };
  });
  return {
    buckets,
    total: { ...measure(items, starts[0], Infinity, now), open },
    previous: before === null ? null : measure(items, before, before + (now - starts[0]), now),
    ...rhythm(items, starts[0], now),
  };
}

/** When work gets finished: a week of hours, and the records of this period. */
function rhythm(items, from, now) {
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0)); // Monday first
  const hours = new Map();
  const days = new Map();
  const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  for (const i of items) {
    const t = i.kind === 'pr' ? i.merged : isResolved(i) ? i.closed : null;
    if (!t || t < from || t > now) continue;
    const d = new Date(t);
    heat[(d.getDay() + 6) % 7][d.getHours()]++;
    count(hours, new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()).getTime());
    count(days, new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime());
  }
  const best = (map) => [...map].reduce((top, [t, n]) => (!top || n > top.n ? { t, n } : top), null);
  let streak = 0;
  let run = 0;
  for (let d = new Date(from); d.getTime() <= now; d.setDate(d.getDate() + 1)) {
    run = days.has(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) ? run + 1 : 0;
    streak = Math.max(streak, run);
  }
  const fastest = items.filter((i) => i.kind === 'pr' && i.merged >= from && i.merged <= now)
    .reduce((top, p) => (!top || p.merged - p.created < top.merged - top.created ? p : top), null);
  return {
    heat,
    records: { hour: best(hours), day: best(days), streak, fastest: fastest && { took: fastest.merged - fastest.created, title: fastest.title, url: fastest.url } },
  };
}
