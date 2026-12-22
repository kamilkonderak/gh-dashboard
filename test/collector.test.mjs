import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot } from '../src/analyze.mjs';
import { setup } from './helpers.mjs';

test('reads the whole queue and keeps going when one repo refuses its runners', async (t) => {
  const { collector, mock, clock } = await setup(t);
  await collector.cycle();
  assert.equal(collector.error, null);
  const open = mock.world.runs.flatMap((r) => r.jobs).filter((j) => j.status !== 'completed');
  const s = buildSnapshot(collector, clock.now);
  assert.deepEqual(s.jobs.map((j) => j.id).sort(), open.map((j) => j.id).sort());
  assert.deepEqual(s.blind.runners.map((b) => b.name), ['acme-demo/design-kit']);
  assert.equal(s.pulls.items.length, mock.world.pulls.length);
  assert.ok(s.finished.length > 0);
});

test('records jobs that finish and drops them from the queue', async (t) => {
  const { collector, history, clock } = await setup(t);
  await collector.cycle();
  const before = buildSnapshot(collector, clock.now).jobs.filter((j) => j.status === 'running');
  assert.ok(before.length > 0);
  clock.now += 90 * 60_000;
  await collector.cycle();
  await collector.cycle();
  const left = new Set(buildSnapshot(collector, clock.now).jobs.map((j) => j.id));
  for (const j of before) {
    assert.ok(!left.has(j.id));
    assert.ok(history.jobs.has(j.id));
  }
});

test('a tight budget reads the queue over several cycles', async (t) => {
  const { collector, mock, clock } = await setup(t, { maxJobCallsPerCycle: 5 });
  await collector.cycle();
  const calls = mock.calls.filter((c) => c.includes('/jobs?')).length;
  assert.equal(calls, 5);
  assert.ok(buildSnapshot(collector, clock.now).jobs.some((j) => j.reason?.text === 'Reading its jobs from GitHub'));
  for (let i = 0; i < 20; i++) await collector.cycle();
  assert.ok(!buildSnapshot(collector, clock.now).jobs.some((j) => j.name === 'Whole run'));
});

test('keeps the last good data when GitHub fails', async (t) => {
  const { collector, mock, clock } = await setup(t);
  await collector.cycle();
  const n = buildSnapshot(collector, clock.now).jobs.length;
  mock.close();
  collector.github.fetch = async () => new Response('{"message":"Server Error"}', { status: 502 });
  await collector.cycle();
  const s = buildSnapshot(collector, clock.now);
  assert.equal(s.error, 'Server Error');
  assert.equal(s.jobs.length, n);
});

test('leaves excluded repos out of everything', async (t) => {
  const { collector, clock } = await setup(t, { exclude: ['acme-demo/storefront'] });
  await collector.cycle();
  const s = buildSnapshot(collector, clock.now);
  for (const x of [...s.jobs, ...s.pulls.items, ...s.issues.items]) assert.notEqual(x.repo, 'acme-demo/storefront');
  assert.equal(s.pulls.total, s.pulls.items.length);
});
