import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { searchScopes } from './collector.mjs';
import { median } from './history.mjs';
import { kpiReport, triesOf } from './kpis.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const EVERY = 2 * MINUTE;
const OVERLAP = 10 * MINUTE; // GitHub's search can lag a little behind
const SPLIT_ABOVE = 900; // one search returns at most 1000 results
/** Days shown, and what one bar stands for. */
export const RANGES = { 1: { bars: 24, unit: 'hour' }, 7: { bars: 7, unit: 'day' }, 30: { bars: 30, unit: 'day' }, 91: { bars: 13, unit: 'week' } };
const VERSION = 2; // goes up when more is stored per item, so that older data is read again

const PULL = 'id number title url createdAt closedAt mergedAt additions deletions changedFiles author { login } repository { nameWithOwner }';
const CHECKS = 'commits(last: 20) { nodes { commit { statusCheckRollup { contexts(first: 1) { checkRunCountsByState { state count } statusContextCountsByState { state count } } } } } }';
const FIELDS = {
  pr: `... on PullRequest { ${PULL} ${CHECKS} }`,
  plainPr: `... on PullRequest { ${PULL} }`,
  issue: `... on Issue { id number title url createdAt closedAt stateReason author { login } repository { nameWithOwner } }`,
};
const query = (kind) => `query($q: String!, $first: Int!, $after: String) {
  search(type: ISSUE, query: $q, first: $first, after: $after) { issueCount pageInfo { hasNextPage endCursor } nodes { ${FIELDS[kind]} } }
}`;
const ms = (t) => (t ? Date.parse(t) : null);
const iso = (t) => new Date(t).toISOString().replace(/\.\d+Z$/, 'Z');

function shape(kind, n) {
  const item = { kind, repo: n.repository.nameWithOwner, number: n.number, title: n.title, url: n.url, by: n.author?.login ?? 'ghost', created: ms(n.createdAt), closed: ms(n.closedAt) };
  return kind === 'pr' ? { ...item, merged: ms(n.mergedAt), added: n.additions, removed: n.deletions, files: n.changedFiles, tries: triesOf(n.commits?.nodes) }
    : { ...item, dropped: n.stateReason === 'NOT_PLANNED' || n.stateReason === 'DUPLICATE' };
}

const emptyStore = (key) => ({ key, covered: {}, items: {} });

/**
 * Issues and pull requests created or closed in the last three months. Anything created, closed or
 * merged was also updated then, so searching by update time finds all of it with one search per kind.
 */
export class Activity {
  constructor({ dir = null, now = Date.now } = {}) {
    this.dir = dir;
    this.now = now;
    this.store = emptyStore('');
    this.current = null;
    this.lastSync = 0;
    this.error = null;
    this.withChecks = true;
  }

  async load() {
    if (!this.dir) return;
    try {
      const file = JSON.parse(await readFile(join(this.dir, 'activity.json'), 'utf8'));
      if (file.key && file.covered && file.items) this.store = file;
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('The saved statistics could not be read, so they are loaded again.');
    }
  }

  async #save(store) {
    if (!this.dir || store !== this.store) return;
    await mkdir(this.dir, { recursive: true });
    const path = join(this.dir, 'activity.json');
    await writeFile(`${path}.tmp`, JSON.stringify(store), { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }

  /** Makes the next reading include statistics, whenever the last one was. */
  soon() {
    this.lastSync = 0;
  }

  sync(collector) {
    if (this.current || this.now() - this.lastSync < EVERY) return this.current;
    this.current = this.#sync(collector)
      .then(() => { this.error = null; }, (err) => { if (err.message !== 'Stopped') this.error = err.message; })
      .finally(() => {
        this.current = null;
        this.lastSync = this.now();
      });
    return this.current;
  }

  async #sync({ github, config, login }) {
    const scopes = searchScopes(config, login);
    const key = JSON.stringify([VERSION, login, scopes]);
    if (this.store.key !== key) this.store = emptyStore(key); // another account or other owners
    const { store } = this;
    const now = this.now();
    const oldest = startOfDay(now, -91);
    const parts = scopes.flatMap((scope) => ['pr', 'issue'].map((kind) => ({ scope, kind, id: `${kind} ${scope}` })));
    let changed = false;
    for (const { scope, kind, id } of parts) {
      const covered = store.covered[id] ??= { from: now, to: now };
      if (covered.to < now) {
        const found = await this.#window(github, store, kind, scope, covered.to - OVERLAP, now);
        covered.to = now;
        changed ||= found > 0;
      }
    }
    if (changed) await this.#save(store);
    // Older weeks, newest first, so the recent ranges are complete early. Progress survives a restart.
    while (parts.some(({ id }) => store.covered[id].from > oldest)) {
      for (const { scope, kind, id } of parts) {
        const covered = store.covered[id];
        if (covered.from <= oldest) continue;
        const from = Math.max(oldest, covered.from - 7 * DAY);
        await this.#window(github, store, kind, scope, from, covered.from);
        covered.from = from;
      }
      await this.#save(store);
    }
    for (const [id, i] of Object.entries(store.items)) if (Math.max(i.created, i.closed ?? 0) < now - 190 * DAY) delete store.items[id];
  }

  async #window(github, store, kind, scope, from, to) {
    const q = `is:${kind} updated:${iso(from)}..${iso(to)} sort:updated-asc ${scope}`;
    const first = await this.#page(github, kind, q, null);
    if (first.issueCount > SPLIT_ABOVE && to - from > HOUR) {
      const middle = Math.floor((from + to) / 2);
      return await this.#window(github, store, kind, scope, from, middle) + await this.#window(github, store, kind, scope, middle, to);
    }
    const found = new Map();
    const read = async (page) => {
      while (true) {
        for (const n of page.nodes) if (n?.id) found.set(n.id, shape(kind, n));
        if (!page.pageInfo.hasNextPage) return;
        page = await this.#page(github, kind, q, page.pageInfo.endCursor);
      }
    };
    await read(first);
    // Something updated while paging leaves the window and shifts the rest, so look once more.
    if (found.size < first.issueCount) await read(await this.#page(github, kind, q, null));
    for (const [id, item] of found) store.items[id] = item;
    return found.size;
  }

  async #page(github, kind, q, after) {
    const ask = async (first) => (await github.graphql(query(kind === 'pr' && !this.withChecks ? 'plainPr' : kind), { q, after, first })).search;
    const checks = kind === 'pr' && this.withChecks;
    return ask(checks ? 25 : 50).catch((err) => {
      if (err.status >= 500) return ask(checks ? 8 : 15); // GitHub gives up on answers that take too long
      // An older GitHub Enterprise may not know the check fields. The rest still works without them.
      if (checks && err.status === 200) {
        this.withChecks = false;
        return ask(50);
      }
      throw err;
    });
  }

  /** Everything the statistics pages show for one range, or null while another account is signed in. */
  report({ login, config, days, repo = '', open = null }) {
    if (!login || this.store.key !== JSON.stringify([VERSION, login, searchScopes(config, login)])) return null;
    const now = this.now();
    const { unit } = RANGES[days];
    const skip = new Set(config.exclude.map((n) => n.toLowerCase()));
    const all = Object.values(this.store.items).filter((i) => !skip.has(i.repo.toLowerCase()));
    const items = repo ? all.filter((i) => i.repo === repo) : all;
    const starts = startsOf(now, days);
    const [start] = starts;
    const before = unit === 'hour' ? start - DAY : startOfDay(now, 1 - 2 * days);
    const sameSpan = before + (now - start); // the present one is not over yet, so compare equally long times
    const since = Math.max(...Object.values(this.store.covered).map((c) => c.from));

    const buckets = starts.map((t) => ({ start: t, ...zero() }));
    const total = zero();
    const previous = zero();
    const repos = new Map();
    const lists = { created: [], resolved: [], merged: [] };
    for (const item of items) {
      for (const { t, add, list } of eventsOf(item)) {
        if (t > now) continue;
        if (t >= start) {
          const row = repos.get(item.repo) ?? { repo: item.repo, last: 0, ...zero() };
          repos.set(item.repo, row);
          row.last = Math.max(row.last, t);
          for (const target of [total, row, buckets.findLast((b) => t >= b.start)]) for (const [k, v] of Object.entries(add)) target[k] += v;
          if (list) lists[list].push(item);
        } else if (t >= before && t < sameSpan) for (const [k, v] of Object.entries(add)) previous[k] += v;
      }
    }
    const newest = (key) => (a, b) => b[key] - a[key];
    const lines = (p) => p.added + p.removed;
    return {
      days, unit, now, since, complete: since <= start, error: this.error,
      buckets, total, previous: since <= before ? previous : null,
      repos: [...repos.values()], names: [...new Set(all.map((i) => i.repo))],
      kpi: kpiReport({ items, starts, now, open, before: since <= before ? before : null }),
      timeToMerge: median(lists.merged.map((p) => p.merged - p.created)),
      timeToResolve: median(lists.resolved.map((i) => i.closed - i.created)),
      created: lists.created.sort(newest('created')).slice(0, 200),
      resolved: lists.resolved.sort(newest('closed')).slice(0, 200),
      merged: [...lists.merged].sort(newest('merged')).slice(0, 200),
      largest: [...lists.merged].sort((a, b) => lines(b) - lines(a)).slice(0, 50),
    };
  }
}

const zero = () => ({ created: 0, resolved: 0, dropped: 0, opened: 0, merged: 0, rejected: 0, added: 0, removed: 0, files: 0 });

function eventsOf(i) {
  if (i.kind === 'issue') {
    return [{ t: i.created, add: { created: 1 }, list: 'created' }, i.closed && (i.dropped ? { t: i.closed, add: { dropped: 1 } } : { t: i.closed, add: { resolved: 1 }, list: 'resolved' })].filter(Boolean);
  }
  return [{ t: i.created, add: { opened: 1 } },
    i.merged ? { t: i.merged, add: { merged: 1, added: i.added, removed: i.removed, files: i.files }, list: 'merged' } : i.closed && { t: i.closed, add: { rejected: 1 } }].filter(Boolean);
}

/** The beginnings of the bars, oldest first. */
function startsOf(now, days) {
  const { bars, unit } = RANGES[days];
  if (unit === 'hour') {
    const d = new Date(now);
    const hour = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()).getTime();
    return Array.from({ length: bars }, (_, i) => hour - (bars - 1 - i) * HOUR);
  }
  return Array.from({ length: bars }, (_, i) => startOfDay(now, 1 - days + i * (days / bars)));
}

/** Midnight on this computer's clock, `offset` days from the day of `t`. Counts calendar days, so clock changes do no harm. */
export function startOfDay(t, offset = 0) {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime();
}
