import { readFile } from 'node:fs/promises';

export const DEFAULTS = {
  owners: [], // users or orgs; empty means the account the token belongs to
  repos: [], // extra "owner/name" repos; with no owners set, only these are watched
  exclude: [], // "owner/name" repos to leave out
  pollSeconds: 20,
  activeWithinDays: 30, // repos pushed to more recently are polled every cycle, the rest every 10 minutes
  maxJobCallsPerCycle: 150,
  port: 4777,
  apiUrl: 'https://api.github.com',
  clientId: null, // OAuth app behind "Sign in with GitHub"; null means the built-in one on github.com
};

/** Public identifier of the gh-dashboard OAuth app on github.com. It is not a secret. */
const GITHUB_COM_CLIENT_ID = 'Ov23lieYPqWep2FK2VoQ';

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
  c.clientId ??= c.apiUrl === DEFAULTS.apiUrl ? GITHUB_COM_CLIENT_ID : '';
  if (typeof c.clientId !== 'string') throw new Error('"clientId" in config.json must be text');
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
