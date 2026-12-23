import test from 'node:test';
import assert from 'node:assert/strict';
import { kpiReport, measure, triesOf } from '../src/kpis.mjs';

const HOUR = 3600_000;
const at = (d, h = 0, m = 0) => new Date(2026, 11, d, h, m).getTime(); // 21 December 2026 is a Monday
const push = (...states) => ({ commit: { statusCheckRollup: states.length ? { contexts: { checkRunCountsByState: states.map((state) => ({ state, count: 1 })), statusContextCountsByState: [] } } : null } });
const pr = (created, merged, extra = {}) => ({ kind: 'pr', title: 'A change', url: 'https://example.com/1', created, merged, closed: merged, added: 60, removed: 40, tries: 1, ...extra });
const issue = (created, closed = null, extra = {}) => ({ kind: 'issue', created, closed, dropped: false, ...extra });

test('a try is a push with finished checks; cancelled ones and pushes without checks do not count', () => {
  assert.equal(triesOf([push('SUCCESS')]), 1);
  assert.equal(triesOf([push('FAILURE', 'SUCCESS'), push('SUCCESS')]), 2);
  assert.equal(triesOf([push('TIMED_OUT'), push(), push('ERROR'), push('SUCCESS', 'SKIPPED')]), 3);
  assert.equal(triesOf([push('CANCELLED'), push('SUCCESS')]), 1);
  assert.equal(triesOf([push()]), null);
  assert.equal(triesOf(undefined), null);
  const status = { commit: { statusCheckRollup: { contexts: { statusContextCountsByState: [{ state: 'FAILURE', count: 1 }] } } } };
  assert.equal(triesOf([status, push('SUCCESS')]), 2, 'older commit statuses count like check runs');
  const zero = { commit: { statusCheckRollup: { contexts: { checkRunCountsByState: [{ state: 'FAILURE', count: 0 }, { state: 'SUCCESS', count: 2 }] } } } };
  assert.equal(triesOf([zero]), 1);
});

test('rates use the hours that have passed, and unknown figures stay unknown', () => {
  const items = [
    issue(at(21, 1), at(22, 2)), issue(at(21, 1), at(22, 6)), issue(at(22, 3), null), issue(at(20), at(22, 4), { dropped: true }),
    pr(at(22, 1), at(22, 3)), pr(at(22, 1), at(22, 5), { tries: 2, added: 300, removed: 0 }), pr(at(22, 1), at(22, 7), { tries: null }), pr(at(20), at(21, 5)),
  ];
  const k = measure(items, at(22), at(23), at(22, 10));
  assert.equal(k.resolvedPerHour, 0.2, 'two issues in ten hours; the one that was dropped is not resolved');
  assert.equal(k.mergedPerHour, 0.3);
  assert.equal(k.linesPerHour, 50);
  assert.deepEqual([k.tries, k.firstTry], [[1, 1, 0, 0], 0.5], 'the pull request without checks is left out');
  assert.equal(k.timeToMerge, 4 * HOUR);
  assert.equal(k.size, 100);
  assert.equal(k.keepUp, 2);
  const empty = measure([], at(22), at(23), at(23));
  assert.deepEqual([empty.resolvedPerHour, empty.firstTry, empty.timeToMerge, empty.timeToResolve, empty.size, empty.keepUp], [0, null, null, null, null, null]);
});

test('open issues are counted back from what is open now', () => {
  const starts = [at(20), at(21), at(22)];
  const items = [issue(at(10), at(21, 5)), issue(at(20, 5)), issue(at(21, 6), at(22, 3)), issue(at(22, 4))];
  const report = kpiReport({ items, starts, now: at(22, 12), open: 2, before: null });
  assert.deepEqual(report.buckets.map((b) => b.open), [2, 2, 2]);
  assert.equal(report.previous, null);
  assert.ok(kpiReport({ items, starts, now: at(22, 12), open: null, before: null }).buckets.every((b) => b.open === null));
});

test('compares with an equally long time before', () => {
  const items = [issue(at(1), at(22, 1)), issue(at(1), at(21, 1)), issue(at(1), at(21, 20))];
  const { total, previous } = kpiReport({ items, starts: [at(22)], now: at(22, 10), open: 0, before: at(21) });
  assert.equal(total.resolvedPerHour, 0.1);
  assert.equal(previous.resolvedPerHour, 0.1, 'yesterday evening is not compared with this morning');
});

test('finds when work gets finished, and the records', () => {
  const starts = [at(20), at(21), at(22), at(23)];
  const items = [pr(at(21, 8), at(21, 9)), pr(at(21, 9), at(21, 9, 30), { title: 'Quick' }), issue(at(1), at(22, 14)), issue(at(1), at(20, 14), { dropped: true }), pr(at(1), at(19, 9))];
  const { heat, records } = kpiReport({ items, starts, now: at(23, 12), open: 0, before: null });
  assert.equal(heat[0][9], 2, 'Monday 09:00');
  assert.equal(heat[1][14], 1, 'Tuesday 14:00');
  assert.equal(heat.flat().reduce((a, b) => a + b), 3);
  assert.deepEqual(records.hour, { t: at(21, 9), n: 2 });
  assert.deepEqual(records.day, { t: at(21), n: 2 });
  assert.equal(records.streak, 2);
  assert.deepEqual([records.fastest.took, records.fastest.title], [HOUR / 2, 'Quick']);
});
