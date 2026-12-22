import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Alerts, checkSettings } from '../src/alerts.mjs';
import { autostart, plistFor } from '../src/autostart.mjs';
import { notify } from '../src/notify.mjs';

const MIN = 60_000;
const START = 1_000_000_000;
const runner = (id, state) => ({ key: `me/a#${id}`, name: `r${id}`, scope: 'me/a', state });
const job = (id, status, since, over = {}) => ({ id, name: `job${id}`, repo: 'me/a', status, since, labels: ['linux', 'self-hosted'], runner: status === 'running' ? 'r1' : null, ...over });

function make(options) {
  const alerts = new Alerts({ notify: async () => {}, ...options });
  const at = async (minute, { runners = [], jobs = [] }) => (await alerts.check({ runners, jobs }, START + minute * MIN)).map(([title, text]) => `${title}: ${text}`);
  return { alerts, at };
}

test('reports a runner that goes offline once, and again after it came back', async () => {
  const { at } = make();
  const up = { runners: [runner(1, 'idle'), runner(2, 'offline')] };
  const down = { runners: [runner(1, 'offline'), runner(2, 'offline')] };
  assert.deepEqual(await at(0, up), [], 'already offline at the start is not news');
  assert.deepEqual(await at(1, down), [], 'may only be restarting');
  assert.deepEqual(await at(2, down), ['Runner offline: r1 (a) went offline.']);
  assert.deepEqual(await at(30, down), []);
  await at(31, up);
  await at(32, down);
  assert.deepEqual(await at(33, down), ['Runner offline: r1 (a) went offline.']);
});

test('a short drop is not reported, several at once make one alert', async () => {
  const { at } = make();
  const all = (state) => ({ runners: [1, 2, 3].map((i) => runner(i, state)) });
  await at(0, all('busy'));
  await at(1, all('offline'));
  assert.deepEqual(await at(1.5, all('busy')), []);
  await at(2, all('offline'));
  assert.deepEqual(await at(4, all('offline')), ['3 runners offline: r1, r2, r3 went offline.']);
});

test('reports a backlog once, not once per job', async () => {
  const { at } = make();
  const queue = (n) => ({ jobs: Array.from({ length: n }, (_, i) => job(i, 'queued', START)) });
  assert.deepEqual(await at(29, queue(3)), []);
  assert.deepEqual(await at(37, queue(3)), ['Jobs waiting: 3 jobs have waited over 30 min for linux self-hosted. The longest: 37 min.']);
  assert.deepEqual(await at(40, queue(9)), []);
  assert.deepEqual(await at(45, {}), []);
  assert.deepEqual(await at(48, queue(1)), [], 'the same backlog, briefly gone');
  assert.deepEqual(await at(70, queue(1)), ['Job waiting: job0 (a) has waited over 30 min for linux self-hosted.']);
});

test('ignores jobs held on purpose and runs that are not read yet', async () => {
  const { at } = make();
  assert.deepEqual(await at(90, { jobs: [job(1, 'held', START), job(2, 'queued', START, { unread: true })] }), []);
  assert.match((await at(91, { jobs: [job(3, 'approval', START)] }))[0], /for an approval/);
});

test('reports each long-running job once, also across a restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ghd-alerts-'));
  const long = { jobs: [job(1, 'running', START)] };
  const first = make({ dir });
  assert.deepEqual(await first.at(119, long), []);
  assert.deepEqual(await first.at(120, long), ['Long-running job: job1 (a) has been running for over 2 h on r1.']);
  const second = make({ dir });
  await second.alerts.load();
  assert.deepEqual(await second.at(125, long), []);
});

test('settings are checked, saved and obeyed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ghd-alerts-'));
  const { alerts, at } = make({ dir });
  await assert.rejects(alerts.update({ waitingMinutes: 0 }), /whole minutes/);
  await assert.rejects(alerts.update({ offline: 'yes' }), /on or off/);
  await alerts.update({ offline: false, waiting: false, runningMinutes: 10 });
  assert.equal((await at(60, { jobs: [job(1, 'queued', START), job(2, 'running', START)] })).length, 1);
  const again = make({ dir }).alerts;
  await again.load();
  assert.deepEqual(again.settings, checkSettings({ offline: false, waiting: false, runningMinutes: 10 }));
});

test('a failing notification is shown on the page and does not stop anything', async () => {
  const { alerts, at } = make({ notify: async () => { throw new Error('no notifier'); } });
  await at(200, { jobs: [job(1, 'running', START)] });
  assert.equal(alerts.view().problem, 'no notifier');
});

test('passes names to the notifier as plain arguments', async () => {
  const calls = [];
  const nasty = '" & do shell script "x';
  await notify('Title', nasty, { platform: 'darwin', exec: async (...a) => { calls.push(a); } });
  assert.equal(calls[0][0], 'osascript');
  assert.equal(calls[0][1].at(-1), nasty);
  assert.ok(!calls[0][1].slice(0, -1).some((a) => a.includes(nasty)));
  await assert.rejects(notify('a', 'b', { platform: 'win32' }), /macOS and Linux/);
});

test('sets up and removes the login item without saving tokens', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ghd-home-'));
  const root = await mkdtemp(join(tmpdir(), 'ghd-root & co-'));
  const calls = [];
  const said = [];
  const options = { platform: 'darwin', home, root, env: { PATH: '/opt/homebrew/bin:/usr/bin', GITHUB_TOKEN: 'secret-token' }, exec: async (...a) => { calls.push(a.flat().slice(0, 2).join(' ')); if (a[1][0] === 'bootout') throw new Error('not loaded'); }, up: async () => calls.includes('launchctl bootstrap'), wait: async () => {}, say: (s) => said.push(s) };
  await autostart('on', options);
  const path = join(home, 'Library/LaunchAgents/local.gh-dashboard.plist');
  const text = await readFile(path, 'utf8');
  assert.ok(text.includes('/opt/homebrew/bin') && text.includes('&#38; co') && !text.includes('secret-token'));
  assert.deepEqual(calls, ['launchctl bootout', 'launchctl bootstrap']);
  assert.match(said.at(-1), /is running: http:\/\/localhost:4777/);
  await autostart('off', options);
  await assert.rejects(stat(path), /ENOENT/);
  await assert.rejects(autostart('on', { ...options, platform: 'linux' }), /macOS only/);
  assert.ok(plistFor({ node: '/n', root: '/r', env: {} }).includes('<string>/n</string><string>/r/src/main.mjs</string>'));
});
