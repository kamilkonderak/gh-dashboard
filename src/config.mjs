import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const DEFAULTS = {
  owners: [], // users or orgs; empty means the account the token belongs to
  repos: [], // extra "owner/name" repos; with no owners set, only these are watched
  exclude: [], // "owner/name" repos to leave out
  pollSeconds: 20,
  activeWithinDays: 30, // repos pushed to more recently are polled every cycle, the rest every 10 minutes
  maxJobCallsPerCycle: 150,
  port: 4777,
  apiUrl: 'https://api.github.com',
};

const REPO = /^[\w.-]+\/[\w.-]+$/;
const OWNER = /^[\w.-]+$/;

export function normaliseConfig(input = {}) {
  const unknown = Object.keys(input).filter((k) => !(k in DEFAULTS));
  if (unknown.length) throw new Error(`Unknown setting in config.json: ${unknown.join(', ')}`);
  const c = { ...DEFAULTS, ...input };
  for (const key of ['owners', 'repos', 'exclude']) {
    if (!Array.isArray(c[key])) throw new Error(`"${key}" in config.json must be a list`);
    const pattern = key === 'owners' ? OWNER : REPO;
    const bad = c[key].find((v) => typeof v !== 'string' || !pattern.test(v));
    if (bad !== undefined) {
      throw new Error(`"${bad}" in "${key}" is not valid, expected ${key === 'owners' ? 'a user or org name' : 'owner/name'}`);
    }
  }
  for (const [key, min] of [['pollSeconds', 5], ['activeWithinDays', 0], ['maxJobCallsPerCycle', 1], ['port', 0]]) {
    if (!Number.isFinite(c[key]) || c[key] < min) throw new Error(`"${key}" in config.json must be a number, at least ${min}`);
  }
  c.apiUrl = c.apiUrl.replace(/\/+$/, '');
  return c;
}

export async function loadConfig(path, env = process.env) {
  let file = {};
  try {
    file = JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`Could not read ${path}: ${err.message}`);
  }
  if (env.PORT) file.port = Number(env.PORT);
  if (env.GITHUB_API_URL) file.apiUrl = env.GITHUB_API_URL;
  return normaliseConfig(file);
}

/** Token from the environment, else from the GitHub CLI's own sign-in. Never written to disk. */
export async function findToken(apiUrl, env = process.env) {
  if (env.GITHUB_TOKEN) return env.GITHUB_TOKEN;
  if (env.GH_TOKEN) return env.GH_TOKEN;
  const host = new URL(apiUrl).hostname.replace(/^api\.github\.com$/, 'github.com');
  try {
    const { stdout } = await run('gh', ['auth', 'token', '--hostname', host], { timeout: 10_000 });
    if (stdout.trim()) return stdout.trim();
  } catch {
    // gh is missing or signed out; the message below covers both
  }
  throw new Error('No GitHub token found. Run "gh auth login", or start with GITHUB_TOKEN=... set.');
}
