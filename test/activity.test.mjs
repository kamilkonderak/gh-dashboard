import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Activity, startOfDay } from '../src/activity.mjs';
import { setup } from './helpers.mjs';

const DAY = 86400_000;
const sum = (list, key) => list.reduce((n, x) => n + x[key], 0);

async function ready(t, options = {}) {
  const base = await setup(t, options.config);
  await base.collector.cycle();
  const activity = new Activity({ now: () => base.clock.now, dir: options.dir });
  await activity.load();
  const report = (days, repo) => activity.report({ login: base.collector.login, config: base.collector.config, days, repo });
  return { ...base, activity, report };
}

test('counts match GitHub for every range, bar by bar and project by project', async (t) => {
  const { activity, collector, mock, clock, report } = await ready(t);
  await activity.sync(collector);
  assert.equal(activity.error, null);
  for (const days of [7, 30, 91]) {
    const start = startOfDay(clock.now, 1 - days);
    const { past } = mock.world;
    const prs = past.filter((i) => i.kind === 'pr' && i.merged && i.closed >= start);
    const r = report(days);
    assert.equal(r.complete, true);
    assert.equal(r.total.merged, prs.length);
    assert.equal(r.total.added, sum(prs, 'added'));
    assert.equal(r.total.removed, sum(prs, 'removed'));
    assert.equal(r.total.created, past.filter((i) => i.kind === 'issue' && i.created >= start).length);
    assert.equal(r.total.resolved, past.filter((i) => i.kind === 'issue' && !i.dropped && i.closed >= start).length);
    assert.equal(r.total.dropped, past.filter((i) => i.kind === 'issue' && i.dropped && i.closed >= start).length);
    for (const key of Object.keys(r.total)) {
      assert.equal(sum(r.buckets, key), r.total[key], key);
      assert.equal(sum(r.repos, key), r.total[key], key);
    }
  }
  assert.equal(report(7).buckets.length, 7);
  assert.equal(report(91).buckets.length, 13);
  const one = report(30, 'acme-demo/storefront');
  assert.equal(one.total.merged, report(30).repos.find((x) => x.repo === 'acme-demo/storefront').merged);
  assert.ok(one.names.length > 1, 'the project menu stays complete');
});

test('compares with the time before only when that is known', async (t) => {
  const { activity, collector, report } = await ready(t);
  await activity.sync(collector);
  assert.ok(report(30).previous.merged > 0);
  assert.equal(report(91).previous, null);
});

test('the last 24 hours come in 24 bars, and the key figures match GitHub', async (t) => {
  const { activity, collector, mock, clock, report } = await ready(t);
  await activity.sync(collector);
  const day = report(1);
  assert.equal(day.unit, 'hour');
  assert.equal(day.buckets.length, 24);
  assert.ok(day.buckets.at(-1).start <= clock.now && clock.now - day.buckets.at(-1).start < 3600_000);
  assert.ok(day.previous);
  const { kpi } = report(30);
  const merged = mock.world.past.filter((i) => i.kind === 'pr' && i.merged && i.closed >= startOfDay(clock.now, -29));
  assert.equal(kpi.total.tries[0], merged.filter((p) => !p.failures).length);
  assert.equal(kpi.total.tries.reduce((a, b) => a + b), merged.length);
  assert.equal(kpi.buckets.length, 30);
});

test('works without check results where GitHub does not offer them', async (t) => {
  const { activity, collector, report } = await ready(t);
  const { graphql } = collector.github;
  collector.github.graphql = function (q, ...rest) {
    if (q.includes('checkRunCountsByState')) throw Object.assign(new Error('Field does not exist'), { status: 200 });
    return graphql.call(this, q, ...rest);
  };
  await activity.sync(collector);
  const r = report(30);
  assert.equal(r.complete, true);
  assert.ok(r.total.merged > 0);
  assert.equal(r.kpi.total.firstTry, null);
  assert.ok(r.kpi.total.timeToMerge > 0);
});

test('later readings ask only for what changed', async (t) => {
  const { activity, collector, mock, clock, report } = await ready(t);
  await activity.sync(collector);
  const before = report(7).total;
  const calls = mock.calls.length;
  assert.equal(activity.sync(collector), null, 'not again within two minutes');
  clock.now += 5 * 60_000;
  mock.world.past.push({ kind: 'pr', id: 'new', number: 1, repo: 'storefront', title: 'New', created: clock.now - 9 * DAY, closed: clock.now - 1000, merged: true, added: 10, removed: 4, files: 1, by: 'mira' });
  await activity.sync(collector);
  assert.equal(report(7).total.merged, before.merged + 1);
  assert.equal(report(7).total.added, before.added + 10);
  assert.ok(mock.calls.length - calls <= 2);
});

test('splits busy weeks instead of losing results past 1000', async (t) => {
  const { activity, collector, mock, clock, report } = await ready(t);
  for (let i = 0; i < 2500; i++) mock.world.past.push({ kind: 'issue', id: `x${i}`, number: i, repo: 'storefront', title: 'x', created: clock.now - 2 * DAY + i * 60_000, closed: null });
  const want = mock.world.past.filter((i) => i.kind === 'issue' && i.created >= startOfDay(clock.now, -6)).length;
  await activity.sync(collector);
  assert.equal(report(7).total.created, want);
});

test('an interrupted first reading keeps its progress and says how far it got', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ghd-act-'));
  const { activity, collector, clock, report, github } = await ready(t, { dir });
  const { graphql } = github;
  let left = 14;
  github.graphql = (...a) => (left-- > 0 ? graphql.apply(github, a) : Promise.reject(new Error('gone')));
  await activity.sync(collector);
  assert.equal(activity.error, 'gone');
  assert.equal(report(7).complete, true);
  assert.equal(report(91).complete, false);
  if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'activity.json'))).mode & 0o777, 0o600);
  const again = new Activity({ dir, now: () => clock.now });
  await again.load();
  github.graphql = graphql;
  await again.sync(collector);
  assert.equal(again.report({ login: collector.login, config: collector.config, days: 91 }).complete, true);
});

test('never shows one account the numbers of another, and leaves out excluded repos', async (t) => {
  const { activity, collector } = await ready(t, { config: { exclude: ['acme-demo/storefront'] } });
  await activity.sync(collector);
  const { config } = collector;
  assert.equal(activity.report({ login: 'someone-else', config, days: 7 }), null);
  assert.ok(!activity.report({ login: collector.login, config, days: 91 }).names.includes('acme-demo/storefront'));
});
