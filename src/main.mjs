#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { findToken, loadConfig, normaliseConfig } from './config.mjs';
import { GitHub } from './github.mjs';
import { History } from './history.mjs';
import { Collector } from './collector.mjs';
import { createDashboard } from './server.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

async function main() {
  const demo = process.argv.includes('--demo');
  let config;
  let token;
  let history;
  if (demo) {
    const { startDemoGitHub } = await import('../demo/mock-github.mjs');
    const mock = await startDemoGitHub();
    config = normaliseConfig({ apiUrl: mock.url, pollSeconds: 5, port: Number(process.env.PORT ?? 4777) });
    token = 'demo';
    history = new History(null);
    mock.fillHistory(history);
  } else {
    config = await loadConfig(`${root}config.json`);
    token = await findToken(config.apiUrl);
    history = new History(`${root}data`);
    await history.load();
  }

  const github = new GitHub({ apiUrl: config.apiUrl, token });
  const collector = new Collector({ github, config, history });

  let timer;
  let current = null;
  let lastError = null;
  const poll = () => {
    current ??= (async () => {
      clearTimeout(timer);
      await collector.cycle();
      if (collector.error && collector.error !== lastError) console.error(`GitHub: ${collector.error}`);
      lastError = collector.error;
      // Slow down when little of the hourly allowance is left.
      const { rate } = github;
      const low = rate && rate.reset > Date.now() && rate.remaining < rate.limit * 0.15;
      timer = setTimeout(poll, (low ? Math.max(120, config.pollSeconds) : config.pollSeconds) * 1000);
      current = null;
    })();
    return current;
  };

  const server = createDashboard({ collector, history, demo, refresh: poll });
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${config.port} is in use. Start with PORT=4778 npm start, or set "port" in config.json.` : err.message);
    process.exit(1);
  });
  server.listen(config.port, '127.0.0.1', () => {
    console.log(`Dashboard: http://localhost:${server.address().port}${demo ? '  (demo data)' : ''}`);
    poll();
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
