import { GitHubError } from './github.mjs';
import { durationKey } from './history.mjs';

const MINUTE = 60_000;
const PAGE = 50;
const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];

const PR_QUERY = `query($q: String!, $after: String) {
  search(type: ISSUE, query: $q, first: 50, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      number title url isDraft createdAt updatedAt headRefName headRefOid baseRefName
      mergeable reviewDecision additions deletions
      author { login }
      repository { nameWithOwner }
      labels(first: 6) { nodes { name } }
      autoMergeRequest { enabledAt }
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
    } }
  }
}`;

const ISSUE_QUERY = `query($q: String!, $after: String) {
  search(type: ISSUE, query: $q, first: 50, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on Issue {
      number title url createdAt updatedAt
      author { login }
      repository { nameWithOwner }
      labels(first: 6) { nodes { name } }
      assignees(first: 4) { nodes { login } }
      comments { totalCount }
      closedByPullRequestsReferences(first: 4) { nodes { number url state } }
    } }
  }
}`;

const denied = (err) => err instanceof GitHubError && (err.status === 403 || err.status === 404);

/** One search per owner or repo: GitHub reads several of these in one search as "all of them". */
export function searchScopes({ owners, repos }, login) {
  return [
    ...(owners.length || repos.length ? owners : [login]).map((o) => `user:${o}`),
    ...repos.filter((r) => !owners.some((o) => r.toLowerCase().startsWith(`${o.toLowerCase()}/`))).map((r) => `repo:${r}`),
  ];
}

/** Polls GitHub and holds the raw facts. Everything derived from them lives in analyze.mjs. */
export class Collector {
  constructor({ github, config, history, now = Date.now }) {
    Object.assign(this, { github, config, history, now });
    this.login = null;
    this.repos = new Map(); // full name -> repo entry
    this.orgs = new Map(); // org login -> { runners, runnersError }
    this.pulls = { items: [], total: 0, error: null };
    this.issues = { items: [], total: 0, error: null };
    this.backfill = [];
    this.lastDiscovery = 0;
    this.lastLists = 0;
    this.updatedAt = null;
    this.error = null;
    this.unauthorized = false; // GitHub refused the token itself
    this.cycles = 0;
  }

  async cycle() {
    const now = this.now();
    try {
      if (now - this.lastDiscovery > 10 * MINUTE) await this.#discover();
      const due = [...this.repos.values()].filter((r) => this.#isDue(r, now));
      const results = await Promise.allSettled([
        ...due.map((r) => this.#pollRuns(r)),
        ...due.map((r) => this.#pollRunners(r, `/repos/${r.name}/actions/runners?per_page=100`)),
        ...[...this.orgs.values()].map((o) => this.#pollRunners(o, `/orgs/${o.name}/actions/runners?per_page=100`)),
        now - this.lastLists >= MINUTE ? this.#pollLists() : null,
      ]);
      await this.#pollJobs();
      this.#sample();
      // One repo failing must not hide the others: they keep their last known state.
      const failed = results.filter((r) => r.status === 'rejected');
      if (failed.length) throw failed[0].reason;
      this.updatedAt = this.now();
      this.error = null;
    } catch (err) {
      this.error = err.message;
      this.unauthorized = err.status === 401;
    }
    this.cycles++;
    this.github.prune();
    await this.history.flush().catch((err) => {
      this.error ??= `Could not save history: ${err.message}`;
    });
  }

  async #discover() {
    const { owners, repos, exclude } = this.config;
    this.login ??= (await this.github.get('/user')).login;
    const wanted = owners.length || repos.length ? owners : [this.login];
    const found = new Map();
    const orgs = new Set();
    for (const owner of wanted) {
      if (owner.toLowerCase() === this.login.toLowerCase()) {
        for (const r of await this.github.getAll('/user/repos?affiliation=owner&sort=pushed&per_page=100')) found.set(r.full_name, r);
        continue;
      }
      try {
        for (const r of await this.github.getAll(`/orgs/${owner}/repos?sort=pushed&per_page=100`)) found.set(r.full_name, r);
        orgs.add(owner);
      } catch (err) {
        if (err.status !== 404) throw err;
        for (const r of await this.github.getAll(`/users/${owner}/repos?sort=pushed&per_page=100`)) found.set(r.full_name, r);
      }
    }
    for (const name of repos) {
      const r = await this.github.get(`/repos/${name}`).catch((err) => {
        if (denied(err)) throw new Error(`Repo ${name} in config.json was not found, or the token cannot see it`);
        throw err;
      });
      found.set(r.full_name, r);
      if (r.owner?.type === 'Organization') orgs.add(r.owner.login);
    }
    const skip = new Set(exclude.map((n) => n.toLowerCase()));
    const explicit = new Set(repos.map((n) => n.toLowerCase()));
    const next = new Map();
    for (const r of found.values()) {
      if (r.archived || r.disabled || skip.has(r.full_name.toLowerCase())) continue;
      const old = this.repos.get(r.full_name);
      next.set(r.full_name, {
        name: r.full_name,
        active: new Map(), // run id -> run
        recent: [], // latest runs whatever their state
        jobs: new Map(), // run id -> { jobs, at, runUpdatedAt }
        runners: [],
        runsAt: 0,
        runnersAt: 0,
        runsError: null,
        runnersError: null,
        backfilled: false,
        ...old,
        url: r.html_url,
        defaultBranch: r.default_branch,
        pushedAt: Date.parse(r.pushed_at) || 0,
        explicit: explicit.has(r.full_name.toLowerCase()),
      });
    }
    this.repos = next;
    this.orgs = new Map([...orgs].map((name) => [name, this.orgs.get(name) ?? { name, runners: [], runnersAt: 0, runnersError: null }]));
    this.lastDiscovery = this.now();
  }

  #isDue(repo, now) {
    if (repo.runsError) return now - repo.runsAt > 10 * MINUTE;
    const hot = repo.explicit || repo.active.size > 0 || repo.runners.length > 0
      || now - repo.pushedAt < this.config.activeWithinDays * 24 * 60 * MINUTE;
    return hot || now - repo.runsAt > 10 * MINUTE;
  }

  async #pollRuns(repo) {
    const base = `/repos/${repo.name}/actions/runs`;
    try {
      const { workflow_runs: recent = [] } = await this.github.get(`${base}?per_page=${PAGE}`);
      const runs = new Map(recent.map((r) => [r.id, r]));
      // A full page can miss older queued runs, so then ask for each open state as well.
      if (recent.length >= PAGE && (repo.active.size || !repo.runsAt || recent.some((r) => r.status !== 'completed'))) {
        const lists = await Promise.all(ACTIVE.map((s) => this.github.getAll(`${base}?status=${s}&per_page=100`, 'workflow_runs')));
        for (const r of lists.flat()) {
          const seen = runs.get(r.id);
          if (!seen || Date.parse(r.updated_at) > Date.parse(seen.updated_at)) runs.set(r.id, r);
        }
      }
      const active = new Map([...runs].filter(([, r]) => r.status !== 'completed'));
      for (const id of repo.active.keys()) {
        if (!active.has(id)) this.backfill.unshift({ repo: repo.name, run: repo.active.get(id) }); // just finished
      }
      repo.active = active;
      repo.recent = recent;
      repo.runsError = null;
      if (!repo.backfilled) {
        repo.backfilled = true;
        const dayAgo = this.now() - 24 * 60 * MINUTE;
        // In a busy repo the latest runs are mostly still waiting, so look further back for finished ones.
        const done = active.size && recent.length >= PAGE ? (await this.github.get(`${base}?status=completed&per_page=100`)).workflow_runs ?? [] : recent;
        this.backfill.push(...done
          .filter((r) => r.status === 'completed' && Date.parse(r.updated_at) > dayAgo)
          .slice(0, 80)
          .map((run) => ({ repo: repo.name, run })));
      }
    } catch (err) {
      if (!denied(err)) throw err;
      repo.runsError = err.message;
      repo.active = new Map();
    }
    repo.runsAt = this.now();
  }

  async #pollRunners(scope, path) {
    const age = this.now() - scope.runnersAt;
    if (scope.runnersError && age < 10 * MINUTE) return;
    // Without runners so far, look again soon only where jobs are waiting.
    if (!scope.runners.length && age < (scope.active?.size ? MINUTE : 10 * MINUTE)) return;
    try {
      scope.runners = await this.github.getAll(path, 'runners');
      scope.runnersError = null;
    } catch (err) {
      if (!denied(err)) throw err;
      scope.runners = [];
      scope.runnersError = err.message;
    }
    scope.runnersAt = this.now();
  }

  async #pollJobs() {
    const now = this.now();
    const wanted = [];
    for (const repo of this.repos.values()) {
      for (const id of repo.jobs.keys()) if (!repo.active.has(id)) repo.jobs.delete(id);
      for (const run of repo.active.values()) {
        const have = repo.jobs.get(run.id);
        const rank = !have ? 0 : run.status === 'in_progress' ? 1 : have.runUpdatedAt !== run.updated_at ? 2 : now - have.at > 2 * MINUTE ? 3 : null;
        if (rank !== null) wanted.push({ repo, run, rank, at: have?.at ?? 0 });
      }
    }
    wanted.sort((a, b) => a.rank - b.rank || a.at - b.at);
    const budget = this.config.maxJobCallsPerCycle;
    const batch = wanted.slice(0, budget);
    await Promise.all(batch.map(async ({ repo, run }) => {
      try {
        const jobs = await this.#jobsOf(repo.name, run);
        repo.jobs.set(run.id, { jobs, at: this.now(), runUpdatedAt: run.updated_at });
      } catch (err) {
        if (err.status === 404) repo.active.delete(run.id); // the run was deleted
        else throw err;
      }
    }));
    const past = this.backfill.splice(0, Math.max(0, Math.min(40, budget - batch.length)));
    await Promise.all(past.map(({ repo, run }) => this.#jobsOf(repo, run).catch((err) => {
      if (!denied(err)) throw err;
    })));
  }

  async #jobsOf(repo, run) {
    const jobs = await this.github.getAll(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`, 'jobs');
    for (const j of jobs) this.history.addJob(repo, run.name ?? '', j);
    return jobs;
  }

  async #pollLists() {
    const scopes = searchScopes(this.config, this.login);
    const skip = new Set(this.config.exclude.map((n) => n.toLowerCase()));
    const load = async (target, kind, query) => {
      try {
        const lists = await Promise.all(scopes.map((s) => this.#search(query, `is:open is:${kind} archived:false sort:updated-desc ${s}`)));
        const all = lists.flatMap((l) => l.items);
        const items = all.filter((n) => !skip.has(n.repository.nameWithOwner.toLowerCase()));
        const total = lists.reduce((sum, l) => sum + l.total, 0) - (all.length - items.length);
        Object.assign(target, { items, total, error: null });
      } catch (err) {
        target.error = err.message; // keep the last good list on screen
      }
    };
    await Promise.all([load(this.pulls, 'pr', PR_QUERY), load(this.issues, 'issue', ISSUE_QUERY)]);
    this.lastLists = this.now();
  }

  async #search(query, q) {
    const items = [];
    let after = null;
    let total = 0;
    for (let page = 0; page < 6; page++) {
      const { search } = await this.github.graphql(query, { q, after });
      total = search.issueCount;
      items.push(...search.nodes.filter((n) => n?.number));
      if (!search.pageInfo.hasNextPage) break;
      after = search.pageInfo.endCursor;
    }
    return { items, total };
  }

  #sample() {
    const by = {};
    let q = 0;
    let r = 0;
    for (const repo of this.repos.values()) {
      let rq = 0;
      let rr = 0;
      for (const run of repo.active.values()) {
        const jobs = repo.jobs.get(run.id)?.jobs.filter((j) => j.status !== 'completed') ?? [];
        if (!jobs.length && run.status !== 'in_progress') rq++;
        for (const j of jobs) j.status === 'in_progress' ? rr++ : rq++;
      }
      if (rq || rr) by[repo.name] = [rq, rr];
      q += rq;
      r += rr;
    }
    this.history.addSample({ t: this.now(), login: this.login, q, r, by });
  }

  typicalFor(repo, run, job) {
    return this.history.typical(durationKey(repo, run.name ?? '', job.name));
  }
}
