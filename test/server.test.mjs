import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { chmod, mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDashboard } from '../src/server.mjs';
import { GitHub } from '../src/github.mjs';
import { History } from '../src/history.mjs';
import { normaliseConfig } from '../src/config.mjs';
import { Activity } from '../src/activity.mjs';
import { Alerts } from '../src/alerts.mjs';
import { Auth } from '../src/auth.mjs';
import { setup } from './helpers.mjs';

async function serve(t) {
  const { collector, history } = await setup(t);
  await collector.cycle();
  let refreshed = 0;
  const auth = new Auth({ apiUrl: collector.config.apiUrl, env: { GITHUB_TOKEN: 'secret-token' } });
  await auth.load();
  const server = createDashboard({ getCollector: () => collector, auth, alerts: new Alerts({ notify: async () => {} }), activity: new Activity(), history, refresh: async () => { refreshed++; } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const call = (path, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject).end();
  });
  return { call, refreshed: () => refreshed };
}

test('serves the page and data, only under its own name', async (t) => {
  const { call, refreshed } = await serve(t);
  const page = await call('/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'none'/);
  for (const [, file] of page.body.matchAll(/(?:src|href)="(\/[^"]+)"/g)) assert.equal((await call(file)).status, 200, file);
  assert.equal((await call('/kpis.js')).status, 200);
  assert.equal((await call('/icon.png')).headers['content-type'], 'image/png');
  assert.ok(JSON.parse((await call('/api/state')).body).jobs.length > 0);
  assert.ok(JSON.parse((await call('/api/history?hours=1')).body).points.length > 0);
  assert.equal((await call('/api/state', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await call('/../package.json')).status, 404);
  assert.equal((await call('/constructor')).status, 404);
  assert.equal((await call('/api/refresh', { method: 'POST' })).status, 403);
  assert.equal(refreshed(), 0);
  assert.equal((await call('/api/refresh', { method: 'POST', headers: { 'x-gh-dashboard': '1' } })).status, 200);
  assert.equal(refreshed(), 1);
  assert.equal((await call('/api/auth/sign-out', { method: 'POST' })).status, 403);
  assert.ok(!(await call('/api/state')).body.includes('secret-token'));
});

const reply = (body, { status = 200, ...headers } = {}) => new Response(status === 304 ? null : JSON.stringify(body), { status, headers });

test('sends the ETag back and reuses the stored answer on 304', async () => {
  const seen = [];
  const gh = new GitHub({ apiUrl: 'https://api.test', token: 't', fetchImpl: async (url, o) => { seen.push(o.headers['if-none-match']); return seen.length === 1 ? reply([1], { etag: '"a"' }) : reply(null, { status: 304 }); } });
  assert.deepEqual(await gh.get('/x'), [1]);
  assert.deepEqual(await gh.get('/x'), [1]);
  assert.deepEqual(seen, [undefined, '"a"']);
});

test('follows pages, but never to another host with the token', async () => {
  const gh = (next) => new GitHub({ apiUrl: 'https://api.test', token: 't', fetchImpl: async (url) => (url.endsWith('p=2') ? reply([2]) : reply([1], { link: `<${next}>; rel="next"` })) });
  assert.deepEqual(await gh('https://api.test/x?p=2').getAll('/x'), [1, 2]);
  await assert.rejects(gh('https://evil.test/x?p=2').getAll('/x'), /another host/);
});

test('stops calling GitHub once the rate limit is used up', async () => {
  let calls = 0;
  const gh = new GitHub({ apiUrl: 'https://api.test', token: 't', fetchImpl: async () => { calls++; return reply({ message: 'limit' }, { status: 403, 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60) }); } });
  await assert.rejects(gh.get('/x'));
  await assert.rejects(gh.get('/y'), /rate limit/);
  assert.equal(calls, 1);
});

test('history survives a restart and a half-written line', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ghd-'));
  const now = Date.now();
  await chmod(dir, 0o755);
  const a = new History(dir);
  await a.load();
  if (process.platform !== 'win32') assert.equal((await stat(dir)).mode & 0o777, 0o700);
  a.addSample({ t: now - 1000, q: 5, r: 2, by: { 'me/a': [5, 2] } });
  a.addJob('me/a', 'CI', { id: 1, name: 'build', status: 'completed', conclusion: 'success', runner_name: 'r', started_at: new Date(now - 60_000).toISOString(), completed_at: new Date(now).toISOString() });
  await a.flush();
  await writeFile(join(dir, 'samples.jsonl'), '{"t":12', { flag: 'a' });
  const b = new History(dir);
  await b.load();
  assert.deepEqual(b.series({ hours: 1, repo: 'me/a' }).map((p) => [p.queued, p.running]), [[5, 2]]);
  assert.equal(b.jobs.size, 1);
  assert.equal(b.typical(b.jobs.get(1).key) > 59_000, true);
});

test('rejects a config with typos', () => {
  assert.throws(() => normaliseConfig({ owner: ['me'] }), /Unknown setting.*owner/);
  assert.throws(() => normaliseConfig({ repos: ['just-a-name'] }), /owner\/name/);
  assert.throws(() => normaliseConfig({ pollSeconds: 1 }), /pollSeconds/);
  assert.ok(normaliseConfig().clientId);
  assert.equal(normaliseConfig({ apiUrl: 'https://git.corp.test/api/v3' }).clientId, '');
});
