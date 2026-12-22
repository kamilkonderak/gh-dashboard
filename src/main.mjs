#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { Activity } from './activity.mjs';
import { Alerts } from './alerts.mjs';
import { buildSnapshot } from './analyze.mjs';
import { Auth } from './auth.mjs';
import { loadConfig, normaliseConfig } from './config.mjs';
import { History } from './history.mjs';
import { createPoller } from './poller.mjs';
import { createDashboard } from './server.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

async function main() {
  const demo = process.argv.includes('--demo');
  let config;
  let history;
  let auth;
  if (demo) {
    const { startDemoGitHub } = await import('../demo/mock-github.mjs');
    const mock = await startDemoGitHub();
    config = normaliseConfig({ apiUrl: mock.url, pollSeconds: 5, port: Number(process.env.PORT ?? 4777) });
    history = new History(null);
    mock.fillHistory(history);
    auth = new Auth({ apiUrl: mock.url, env: { GITHUB_TOKEN: 'demo' } });
  } else {
    config = await loadConfig(`${root}config.json`);
    history = new History(`${root}data`);
    await history.load();
    auth = new Auth({ apiUrl: config.apiUrl, clientId: config.clientId, dir: `${root}data` });
  }
  await auth.load();
  const alerts = new Alerts(demo ? { notify: async () => {} } : { dir: `${root}data` });
  await alerts.load();
  const activity = new Activity({ dir: demo ? null : `${root}data` });
  await activity.load();

  const onReading = (collector) => {
    activity.sync(collector); // on its own: the first time takes a while and must not hold up the queue
    return alerts.check(buildSnapshot(collector));
  };
  const poller = createPoller({ auth, config, history, onReading });
  const server = createDashboard({ getCollector: poller.collector, auth, alerts, activity, history, demo, refresh: () => { activity.soon(); return poller.poll(); } });
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${config.port} is in use. Start with PORT=4778 npm start, or set "port" in config.json.` : err.message);
    process.exit(1);
  });
  server.listen(config.port, '127.0.0.1', () => {
    console.log(`Dashboard: http://localhost:${server.address().port}${demo ? '  (demo data)' : ''}`);
    if (!auth.token) console.log('Not signed in to GitHub yet. Use the "Sign in" button on the page.');
    poller.poll();
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
