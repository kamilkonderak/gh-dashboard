import { explainNetworkError, isNetworkError } from './network.mjs';

const HOUR = 3600_000;

export class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

/**
 * Small GitHub client. Every GET is conditional: an unchanged answer comes back
 * as 304, which does not count against the hourly rate limit.
 */
export class GitHub {
  constructor({ apiUrl, token, concurrency = 8, fetchImpl = fetch }) {
    this.apiUrl = apiUrl;
    // GitHub Enterprise serves REST at /api/v3 and GraphQL at /api/graphql
    this.graphqlUrl = apiUrl.endsWith('/api/v3') ? apiUrl.replace(/\/v3$/, '/graphql') : `${apiUrl}/graphql`;
    this.token = token;
    this.fetch = fetchImpl;
    this.cache = new Map();
    this.rate = null;
    this.blockedUntil = 0;
    this.free = concurrency;
    this.waiting = [];
    this.stop = new AbortController();
  }

  /** Ends every request, for when another account takes over. */
  close() {
    this.stop.abort(new GitHubError('Stopped', 0));
  }

  async #slot(fn) {
    if (this.free > 0) this.free--;
    else await new Promise((resolve) => this.waiting.push(resolve));
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }

  async #request(url, options = {}) {
    return this.#slot(async () => {
      if (Date.now() < this.blockedUntil) {
        throw new GitHubError(`GitHub's rate limit is used up until ${new Date(this.blockedUntil).toLocaleTimeString()}`, 429);
      }
      const send = () => this.fetch(url, {
        ...options,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${this.token}`,
          'user-agent': 'gh-dashboard',
          'x-github-api-version': '2022-11-28',
          ...options.headers,
        },
        signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(30_000)]),
      });
      this.stop.signal.throwIfAborted();
      const res = await send().catch(async (err) => {
        if (!isNetworkError(err)) throw err;
        await new Promise((resolve) => { setTimeout(resolve, 500); }); // a brief drop; every call here only reads
        return send();
      }).catch((err) => {
        throw isNetworkError(err) ? new GitHubError(explainNetworkError(err, url), 0) : err;
      });
      this.#noteLimits(res);
      return res;
    });
  }

  #noteLimits(res) {
    const h = res.headers;
    const remaining = Number(h.get('x-ratelimit-remaining') ?? NaN);
    const reset = Number(h.get('x-ratelimit-reset') ?? 0) * 1000;
    if (h.get('x-ratelimit-resource') === 'core' && Number.isFinite(remaining)) {
      this.rate = { remaining, limit: Number(h.get('x-ratelimit-limit')), reset };
    }
    if (res.status !== 403 && res.status !== 429) return;
    const retryAfter = Number(h.get('retry-after') ?? 0);
    if (retryAfter) this.blockedUntil = Date.now() + retryAfter * 1000;
    else if (remaining === 0 && reset) this.blockedUntil = reset;
    else if (res.status === 429) this.blockedUntil = Date.now() + 60_000;
  }

  async #page(path) {
    const url = path.startsWith('http') ? path : this.apiUrl + path;
    if (new URL(url).origin !== new URL(this.apiUrl).origin) throw new GitHubError('Refused a link to another host', 0);
    const hit = this.cache.get(url);
    const res = await this.#request(url, { headers: hit ? { 'if-none-match': hit.etag } : {} });
    if (res.status === 304 && hit) {
      hit.used = Date.now();
      return hit;
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new GitHubError(body?.message ?? `GitHub answered ${res.status}`, res.status);
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1] ?? null;
    const entry = { data: body, next, etag: res.headers.get('etag'), used: Date.now() };
    if (entry.etag) this.cache.set(url, entry);
    return entry;
  }

  async get(path) {
    return (await this.#page(path)).data;
  }

  /** Follows "next" links. `key` names the list inside each page, if the page is an object. */
  async getAll(path, key, maxPages = 10) {
    const items = [];
    let url = path;
    for (let i = 0; url && i < maxPages; i++) {
      const { data, next } = await this.#page(url);
      items.push(...((key ? data[key] : data) ?? []));
      url = next;
    }
    return items;
  }

  async graphql(query, variables) {
    const res = await this.#request(this.graphqlUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    const body = await res.json().catch(() => null);
    // A token without access to one field still gets the rest, so partial data is kept.
    if (!res.ok || !body?.data) {
      throw new GitHubError(body?.errors?.[0]?.message ?? body?.message ?? `GitHub answered ${res.status}`, res.status);
    }
    return body.data;
  }

  prune(maxAge = HOUR) {
    const cutoff = Date.now() - maxAge;
    for (const [url, entry] of this.cache) if (entry.used < cutoff) this.cache.delete(url);
  }
}
