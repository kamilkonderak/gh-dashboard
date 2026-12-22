import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Auth, webUrlFor } from '../src/auth.mjs';
import { createPoller } from '../src/poller.mjs';
import { History } from '../src/history.mjs';
import { normaliseConfig } from '../src/config.mjs';
import { startDemoGitHub } from '../demo/mock-github.mjs';

const API = 'https://api.github.com';
const code = { device_code: 'device-secret', user_code: 'AAAA-BBBB', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 0.005 };
const until = async (check) => { for (let i = 0; i < 400; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 5)); } assert.fail('timed out'); };

/** An Auth whose GitHub gives these answers in order, repeating the last. */
async function make(answers, options = {}) {
  const sent = [];
  const fetchImpl = async (url, o) => {
    sent.push({ url, ...JSON.parse(o.body) });
    return new Response(JSON.stringify(answers.length > 1 ? answers.shift() : answers[0]), { status: 200 });
  };
  const dir = options.dir ?? await mkdtemp(join(tmpdir(), 'ghd-auth-'));
  const auth = new Auth({ apiUrl: API, clientId: 'Ov23liEXAMPLE', env: {}, readCli: async () => null, fetchImpl, ...options, dir });
  await auth.load();
  return { auth, sent, dir };
}

test('signs in with a code, saves it privately and survives a restart', async () => {
  let changes = 0;
  const { auth, sent, dir } = await make([code, { error: 'authorization_pending' }, { access_token: 'tok-1' }], { onChange: () => { changes++; } });
  assert.equal(auth.view().signedIn, false);
  await auth.start();
  assert.deepEqual([auth.view().flow.status, auth.view().flow.code], ['waiting', 'AAAA-BBBB']);
  assert.ok(!JSON.stringify(auth.view()).includes('device-secret'));
  await until(() => auth.token);
  assert.deepEqual([auth.token, auth.source, changes, auth.view().flow], ['tok-1', 'website', 1, null]);
  assert.ok(!JSON.stringify(auth.view()).includes('tok-1'));
  assert.equal(sent[0].scope, 'repo');
  if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'auth.json'))).mode & 0o777, 0o600);
  assert.equal((await make([{}], { dir })).auth.token, 'tok-1');
  await auth.signOut();
  assert.equal(auth.token, null);
  assert.ok(!(await readFile(join(dir, 'auth.json'), 'utf8')).includes('tok-1'));
});

test('asks for organization access only when told to', async () => {
  const { auth, sent } = await make([code, { error: 'authorization_pending' }]);
  await auth.start({ organizations: true });
  assert.equal(sent[0].scope, 'repo admin:org');
  auth.cancel();
});

test('explains what went wrong', async () => {
  const problem = async (answers) => { const { auth } = await make(answers); await auth.start(); await until(() => auth.view().flow.status === 'failed'); return auth.view().flow.problem; };
  assert.match(await problem([{ error: 'device_flow_disabled' }]), /Enable Device Flow/);
  assert.match(await problem([code, { error: 'access_denied' }]), /cancelled/);
  assert.match(await problem([code, { error: 'expired_token' }]), /ran out/);
  assert.match(await problem([{ ...code, verification_uri: 'https://evil.example/login' }]), /unexpected address/);
});

test('a cancelled sign-in is dropped even if it is approved later', async () => {
  const { auth } = await make([code, { access_token: 'late' }]);
  await auth.start();
  auth.cancel();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(auth.token, null);
});

test('prefers the page sign-in, then the environment, then the GitHub CLI', async () => {
  const { auth } = await make([code, { access_token: 'web' }], { env: { GH_TOKEN: 'env' }, readCli: async () => 'cli' });
  assert.equal(auth.token, 'env');
  await auth.start();
  await until(() => auth.source === 'website');
  assert.equal(await auth.refuse('web'), 'env');
  assert.equal(await auth.refuse('env'), 'cli');
  assert.equal(await auth.refuse('cli'), null);
  assert.equal(auth.view().refused, true);
});

test('renews an expiring sign-in once, without a secret', async () => {
  const clock = { now: 1_000_000 };
  const { auth, sent } = await make([code, { access_token: 'a1', refresh_token: 'r1', expires_in: 28800 }, { access_token: 'a2', refresh_token: 'r2', expires_in: 28800 }], { now: () => clock.now });
  await auth.start();
  await until(() => auth.token === 'a1');
  clock.now += 28_700_000;
  await Promise.all([auth.resolve(), auth.resolve()]);
  assert.equal(await auth.resolve(), 'a2');
  const renewals = sent.filter((s) => s.grant_type === 'refresh_token');
  assert.equal(renewals.length, 1);
  assert.deepEqual([renewals[0].refresh_token, 'client_secret' in renewals[0]], ['r1', false]);
});

test('checks the client ID and uses the right web address', async () => {
  const { auth } = await make([{}], { clientId: '' });
  assert.equal(auth.view().ready, false);
  await assert.rejects(auth.setClientId('not a client id'), /client ID/);
  await auth.setClientId(' Ov23liEXAMPLE ');
  assert.equal(auth.view().ready, true);
  assert.equal(webUrlFor(API), 'https://github.com');
  assert.equal(webUrlFor('https://git.corp.test/api/v3'), 'https://git.corp.test');
});

test('demo API uses SHA-256 response ETags', async (t) => {
  const mock = await startDemoGitHub();
  t.after(() => mock.close());
  const response = await fetch(`${mock.url}/user`);
  const body = await response.text();
  const expected = `"${createHash('sha256').update(body).digest('hex')}"`;
  assert.equal(response.headers.get('etag'), expected);
});

test('from signed out to a full dashboard, then a refused token', async (t) => {
  const oauth = { approved: false, tokens: new Set(['good']), interval: 0.005 };
  const mock = await startDemoGitHub({ oauth });
  t.after(() => mock.close());
  const auth = new Auth({ apiUrl: mock.url, clientId: 'Ov23liEXAMPLE', env: {}, readCli: async () => null });
  await auth.load();
  const { poll, collector } = createPoller({ auth, config: normaliseConfig({ apiUrl: mock.url }), history: new History(null) });
  await poll();
  assert.equal(collector(), null);
  await auth.start();
  oauth.approved = true;
  await until(() => collector()?.updatedAt);
  assert.ok(collector().repos.size > 0);
  oauth.tokens.clear();
  await poll();
  assert.deepEqual([auth.view().signedIn, auth.view().refused], [false, true]);
  assert.ok(collector().repos.size > 0, 'the last data stays on screen');
  await auth.signOut();
  assert.equal(collector(), null);
});
