import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot, pullState } from '../src/analyze.mjs';
import { fakeCollector } from './helpers.mjs';

const NOW = Date.parse('2026-12-22T10:00:00Z');
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const runner = (id, status, busy, labels) => ({ id, name: `r${id}`, os: 'Linux', status, busy, labels: labels.map((name) => ({ name })) });
const job = (id, over = {}) => ({ id, name: `job${id}`, status: 'queued', labels: ['self-hosted', 'linux'], created_at: ago(10), started_at: ago(10), html_url: 'https://github.com/x', runner_id: 0, runner_name: '', ...over });
const run = (id, jobs, over = {}) => ({ id, run_number: id, name: 'CI', workflow_id: 1, status: 'queued', event: 'push', head_branch: 'b', head_sha: 's', created_at: ago(10), html_url: 'https://github.com/x', jobs, ...over });
const reasons = (repo, extra = {}) => Object.fromEntries(buildSnapshot(fakeCollector({ repos: [{ name: 'me/a', ...repo }], ...extra }), NOW).jobs.map((j) => [j.id, j.reason?.code ?? null]));

test('says why a queued job has not started', () => {
  const linux = ['self-hosted', 'Linux'];
  assert.deepEqual(reasons({ runs: [run(1, [job(1)])] }), { 1: 'nomatch' });
  assert.deepEqual(reasons({ runs: [run(1, [job(1)])], runners: [runner(1, 'offline', false, linux)] }), { 1: 'offline' });
  assert.deepEqual(reasons({ runs: [run(1, [job(1)])], runners: [runner(1, 'online', true, linux)] }), { 1: 'busy' });
  assert.deepEqual(reasons({ runs: [run(1, [job(1), job(2, { created_at: ago(1) })])], runners: [runner(1, 'online', false, linux)] }), { 1: 'idle', 2: 'pickup' });
  assert.deepEqual(reasons({ runs: [run(1, [job(1, { labels: ['ubuntu-latest'] }), job(2, { status: 'waiting' }), job(3, { status: 'pending' })])] }), { 1: 'hosted', 2: 'approval', 3: 'held' });
});

test('a runner in another repo does not count, an organization runner does', () => {
  const offline = { name: 'org/a', runs: [run(1, [job(1)])] };
  const other = { name: 'org/b', runners: [runner(1, 'online', true, ['self-hosted', 'linux'])] };
  const code = (c) => buildSnapshot(c, NOW).jobs[0].reason.code;
  assert.equal(code(fakeCollector({ repos: [offline, other] })), 'nomatch');
  assert.equal(code(fakeCollector({ repos: [offline], orgs: [{ name: 'org', runners: other.runners }] })), 'busy');
});

test('links a running job to its runner and counts jobs per pool', () => {
  const s = buildSnapshot(fakeCollector({ repos: [{
    name: 'me/a', runners: [runner(5, 'online', true, ['self-hosted', 'linux'])],
    runs: [run(1, [job(1, { status: 'in_progress', runner_id: 5, runner_name: 'r5' }), job(2), job(3, { status: 'completed' })], { status: 'in_progress' })],
  }] }), NOW);
  assert.equal(s.jobs.length, 2);
  assert.equal(s.jobs.find((j) => j.id === 1).runnerKey, 'me/a#5');
  assert.equal(s.pools.length, 1);
  assert.deepEqual([s.pools[0].queued, s.pools[0].running, s.pools[0].online], [1, 1, 1]);
});

test('marks runs replaced by a newer push, but not manual or scheduled ones', () => {
  const at = (event) => buildSnapshot(fakeCollector({ repos: [{ name: 'me/a', runs: [run(1, [job(1)], { event }), run(2, [job(2)], { event }), run(3, [job(3)], { event, head_branch: 'other' })] }] }), NOW).jobs.filter((j) => j.superseded).map((j) => j.id);
  assert.deepEqual(at('push'), [1]);
  assert.deepEqual(at('workflow_dispatch'), []);
});

test('a run without listed jobs still counts once', () => {
  const s = buildSnapshot(fakeCollector({ repos: [{ name: 'me/a', runs: [run(1, [], { status: 'pending' })] }] }), NOW);
  assert.deepEqual(s.jobs.map((j) => [j.name, j.reason.code]), [['Whole run', 'held']]);
});

test('pull request state names the first thing in the way', () => {
  const pr = (o) => ({ isDraft: false, mergeable: 'MERGEABLE', reviewDecision: null, ...o });
  assert.equal(pullState(pr({ isDraft: true }), 'FAILURE'), 'draft');
  assert.equal(pullState(pr({ mergeable: 'CONFLICTING' }), 'FAILURE'), 'conflicts');
  assert.equal(pullState(pr({ reviewDecision: 'REVIEW_REQUIRED' }), 'FAILURE'), 'failing');
  assert.equal(pullState(pr({ reviewDecision: 'REVIEW_REQUIRED' }), 'SUCCESS'), 'review');
  assert.equal(pullState(pr({}), 'PENDING'), 'checking');
  assert.equal(pullState(pr({}), null), 'ready');
});

test('a pull request with jobs still queued is not ready, whatever its checks say', () => {
  const pr = { number: 4, title: 't', url: 'https://github.com/x', isDraft: false, createdAt: ago(9), updatedAt: ago(9), headRefName: 'b', headRefOid: 's', baseRefName: 'main', mergeable: 'MERGEABLE', reviewDecision: null, repository: { nameWithOwner: 'me/a' }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] } };
  const state = (runs) => buildSnapshot(fakeCollector({ repos: [{ name: 'me/a', runs }], pulls: [pr] }), NOW).pulls.items[0];
  assert.equal(state([]).state, 'ready');
  assert.equal(state([run(1, [job(1)])]).state, 'checking');
  assert.equal(state([run(1, [job(1)])]).waiting, 1);
});
