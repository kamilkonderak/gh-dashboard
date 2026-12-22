#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadConfig } from './config.mjs';

const LABEL = 'local.gh-dashboard';
// Settings the dashboard may need at login. Tokens are left out on purpose: the file is plain text.
const PASS_ON = ['PATH', 'PORT', 'GITHUB_API_URL', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'NODE_USE_ENV_PROXY', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy'];
const xml = (s) => String(s).replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The macOS login item: starts the dashboard at login and again if it crashes. */
export function plistFor({ node, root, env }) {
  const string = (s) => `<string>${xml(s)}</string>`;
  const vars = PASS_ON.filter((k) => env[k]).map((k) => `<key>${k}</key>${string(env[k])}`);
  const log = string(join(root, 'data', 'dashboard.log'));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>${string(LABEL)}
<key>ProgramArguments</key><array>${string(node)}${string(join(root, 'src', 'main.mjs'))}</array>
<key>WorkingDirectory</key>${string(root)}
<key>EnvironmentVariables</key><dict>${vars.join('')}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>15</integer>
<key>Umask</key><integer>63</integer>
<key>StandardOutPath</key>${log}
<key>StandardErrorPath</key>${log}
</dict></plist>
`;
}

const run = promisify(execFile);
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const answers = (port) => fetch(`http://localhost:${port}/api/auth`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);

export async function autostart(action, { platform = process.platform, env = process.env, home = homedir(), root = fileURLToPath(new URL('..', import.meta.url)), exec = run, up = answers, wait = pause, say = console.log } = {}) {
  if (platform !== 'darwin') throw new Error('Automatic start is set up for macOS only.');
  if (!['on', 'off'].includes(action)) throw new Error('Use "npm run autostart" or "npm run autostart:off".');
  const folder = join(home, 'Library', 'LaunchAgents');
  const plist = join(folder, `${LABEL}.plist`);
  const domain = `gui/${process.getuid()}`;
  await exec('launchctl', ['bootout', `${domain}/${LABEL}`]).catch(() => {}); // fails when it was not on
  if (action === 'off') {
    await rm(plist, { force: true });
    return say('Automatic start is off and the dashboard it ran has stopped.');
  }
  const { port } = await loadConfig(join(root, 'config.json'), env);
  await wait(1000);
  const other = await up(port);
  await mkdir(folder, { recursive: true });
  await mkdir(join(root, 'data'), { recursive: true });
  await writeFile(plist, plistFor({ node: process.execPath, root, env }), { mode: 0o600 });
  for (let tries = 1; ; tries++) {
    try {
      await exec('launchctl', ['bootstrap', domain, plist]);
      break;
    } catch (err) {
      if (tries === 5) throw new Error(`macOS did not accept the login item: ${err.stderr?.trim() || err.message}`);
      await wait(1000); // the previous copy can take a moment to go
    }
  }
  if (env.GITHUB_TOKEN || env.GH_TOKEN) say('Note: your GITHUB_TOKEN is not saved for automatic start. Sign in on the page instead.');
  if (other) return say(`Automatic start is on. A dashboard is already running in a terminal: stop it with Ctrl+C and this one takes over within 15 seconds at http://localhost:${port}`);
  for (let i = 0; i < 10; i++) {
    if (await up(port)) return say(`Automatic start is on, and the dashboard is running: http://localhost:${port}`);
    await wait(1000);
  }
  throw new Error('Automatic start is on, but the dashboard does not answer yet. The reason should be in data/dashboard.log');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  autostart(process.argv[2]).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
