import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { explainNetworkError, isNetworkError } from './network.mjs';

const run = promisify(execFile);
const MINUTE = 60_000;
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const CLIENT_ID = /^[A-Za-z0-9._-]{8,80}$/;

const PROBLEMS = {
  device_flow_disabled: 'Device Flow is off for this app. Open the app in GitHub, tick "Enable Device Flow", save, then try again.',
  incorrect_client_credentials: 'GitHub does not know this client ID. Check that it was copied in full.',
  'Not Found': 'GitHub does not know this client ID. Check that it was copied in full.',
  access_denied: 'The sign-in was cancelled on GitHub.',
  expired_token: 'The code ran out before it was entered.',
};

/** Where people sign in, for an API address: github.com, or a GitHub Enterprise server. */
export function webUrlFor(apiUrl) {
  const url = new URL(apiUrl);
  return url.hostname === 'api.github.com' ? 'https://github.com' : url.origin;
}

async function cliToken(webUrl) {
  try {
    const { stdout } = await run('gh', ['auth', 'token', '--hostname', new URL(webUrl).hostname], { timeout: 10_000 });
    return stdout.trim() || null;
  } catch {
    return null; // gh is missing or signed out
  }
}

/**
 * Holds the token. It comes from a sign-in on the page, else the environment, else the GitHub CLI.
 * The page itself never receives a token, only the short code to type on GitHub.
 */
export class Auth {
  constructor({ apiUrl, clientId = '', dir = null, env = process.env, fetchImpl = fetch, readCli = cliToken, now = Date.now, onChange = () => {} }) {
    Object.assign(this, { dir, env, readCli, now, onChange });
    this.fetch = fetchImpl;
    this.webUrl = webUrlFor(apiUrl);
    this.defaultClientId = clientId;
    this.savedClientId = '';
    this.saved = null; // { token, refresh, expiresAt, clientId }
    this.token = null;
    this.source = null; // 'website' | 'environment' | 'cli'
    this.refused = new Set(); // tokens GitHub answered 401 to
    this.flow = null;
    this.turn = 0;
    this.refreshing = null;
  }

  get clientId() {
    return this.savedClientId || this.defaultClientId;
  }

  async load() {
    if (this.dir) {
      try {
        const file = JSON.parse(await readFile(join(this.dir, 'auth.json'), 'utf8'));
        this.savedClientId = file.clientId ?? '';
        this.saved = file.saved ?? null;
      } catch (err) {
        if (err.code !== 'ENOENT') console.error('The saved sign-in could not be read, so it is ignored.');
      }
    }
    await this.resolve();
  }

  async #save() {
    if (!this.dir) return;
    await mkdir(this.dir, { recursive: true });
    const path = join(this.dir, 'auth.json');
    // Readable by this user account only.
    await writeFile(`${path}.tmp`, JSON.stringify({ clientId: this.savedClientId, saved: this.saved }), { mode: 0o600 });
    await chmod(`${path}.tmp`, 0o600);
    await rename(`${path}.tmp`, path);
  }

  /** Picks the token to use now, skipping any that GitHub has refused. */
  async resolve() {
    const turn = ++this.turn;
    if (this.saved?.expiresAt && this.saved.expiresAt - this.now() < 5 * MINUTE) await this.#refresh();
    const found = [
      ['website', async () => this.saved?.token],
      ['environment', async () => this.env.GITHUB_TOKEN || this.env.GH_TOKEN],
      ['cli', async () => this.readCli(this.webUrl)],
    ];
    let token = null;
    let source = null;
    for (const [name, read] of found) {
      const value = await read();
      if (!value || this.refused.has(value)) continue;
      [token, source] = [value, name];
      break;
    }
    if (turn === this.turn) Object.assign(this, { token, source }); // else a newer sign-in or sign-out decides
    return this.token;
  }

  /** GitHub answered 401: renew the sign-in if possible, else stop using this token. */
  async refuse(token) {
    if (token === this.saved?.token && await this.#refresh()) return this.resolve();
    this.refused.add(token);
    return this.resolve();
  }

  async #post(path, fields) {
    const res = await this.fetch(this.webUrl + path, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'gh-dashboard' },
      body: JSON.stringify(fields),
      signal: AbortSignal.timeout(20_000),
    }).catch((err) => {
      throw isNetworkError(err) ? new Error(explainNetworkError(err, this.webUrl)) : err;
    });
    const body = await res.json().catch(() => null);
    if (!body || res.status >= 500) throw new Error(`GitHub answered ${res.status}`);
    if (!res.ok && !body.error) body.error = body.message ?? `GitHub answered ${res.status}`;
    return body;
  }

  #keep(body, clientId) {
    this.saved = {
      clientId,
      token: body.access_token,
      refresh: body.refresh_token ?? null,
      expiresAt: body.expires_in ? this.now() + body.expires_in * 1000 : null,
    };
    return this.#save();
  }

  /** Renews an expiring sign-in. Sign-ins by device code need no client secret for this. */
  #refresh() {
    // A renewal code works once, so callers share one request.
    this.refreshing ??= this.#renew().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  async #renew() {
    if (!this.saved?.refresh) return false;
    const before = this.saved;
    const body = await this.#post('/login/oauth/access_token', { client_id: before.clientId, grant_type: 'refresh_token', refresh_token: before.refresh }).catch(() => null);
    if (this.saved !== before) return false; // signed out or in again meanwhile
    if (body?.access_token) {
      await this.#keep(body, before.clientId);
      return true;
    }
    if (body?.error) {
      this.saved = { ...before, refresh: null, expiresAt: null }; // no longer renewable; GitHub decides if the token still works
      await this.#save();
    }
    return false;
  }

  async setClientId(id) {
    const clean = String(id ?? '').trim();
    if (!CLIENT_ID.test(clean)) throw new Error('That does not look like a client ID. It is the short code next to "Client ID" on the app\'s page, not the secret.');
    this.savedClientId = clean;
    this.flow = null;
    await this.#save();
  }

  async forgetClientId() {
    this.savedClientId = '';
    this.flow = null;
    await this.#save();
  }

  /** Asks GitHub for a code, then waits in the background until it has been entered. */
  async start({ organizations = false } = {}) {
    if (!this.clientId) throw new Error('Add a client ID first.');
    const flow = { status: 'starting' };
    this.flow = flow;
    try {
      const scope = organizations ? 'repo admin:org' : 'repo';
      const { clientId } = this;
      const body = await this.#post('/login/device/code', { client_id: clientId, scope });
      if (this.flow !== flow) return;
      if (!body.device_code) throw new Error(PROBLEMS[body.error] ?? body.error_description ?? body.error ?? 'GitHub gave no code');
      const page = new URL(body.verification_uri);
      if (page.origin !== new URL(this.webUrl).origin) throw new Error('GitHub sent an unexpected address');
      Object.assign(flow, { status: 'waiting', code: body.user_code, url: page.href, expiresAt: this.now() + body.expires_in * 1000 });
      this.#wait(flow, clientId, body.device_code, (body.interval ?? 5) * 1000);
    } catch (err) {
      if (this.flow === flow) this.flow = { status: 'failed', problem: err.message };
    }
  }

  async #wait(flow, clientId, deviceCode, interval) {
    let pause = interval;
    while (this.flow === flow) {
      await new Promise((resolve) => { setTimeout(resolve, pause).unref(); });
      if (this.flow !== flow) return;
      if (this.now() > flow.expiresAt) return this.#fail(flow, PROBLEMS.expired_token);
      let body;
      try {
        body = await this.#post('/login/oauth/access_token', { client_id: clientId, device_code: deviceCode, grant_type: DEVICE_GRANT });
      } catch {
        continue; // offline for a moment; the code stays valid
      }
      if (this.flow !== flow) return;
      if (body.access_token) {
        try {
          await this.#keep(body, clientId);
        } catch (err) {
          this.saved = null;
          return this.#fail(flow, `The sign-in could not be saved: ${err.message}`);
        }
        this.flow = null;
        await this.resolve();
        this.onChange();
        return;
      }
      if (body.error === 'slow_down') pause = Math.max(pause + 5000, (body.interval ?? 0) * 1000);
      else if (body.error !== 'authorization_pending') return this.#fail(flow, PROBLEMS[body.error] ?? body.error_description ?? body.error);
    }
  }

  #fail(flow, problem) {
    if (this.flow === flow) this.flow = { status: 'failed', problem };
  }

  cancel() {
    this.flow = null;
  }

  async signOut() {
    this.flow = null;
    this.saved = null;
    await this.#save();
    await this.resolve();
    this.onChange();
  }

  /** What the page may know. No token and no device code. */
  view() {
    const { status, code, url, expiresAt, problem } = this.flow ?? {};
    return {
      signedIn: Boolean(this.token),
      source: this.source,
      refused: !this.token && this.refused.size > 0,
      ready: Boolean(this.clientId),
      ownClientId: Boolean(this.savedClientId),
      webUrl: this.webUrl,
      flow: this.flow && { status, code, url, expiresAt, problem },
    };
  }
}
