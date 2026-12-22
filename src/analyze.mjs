import { duration } from './alerts.mjs';
import { median } from './history.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HOSTED = /^(ubuntu|windows|macos)-/i;
const ms = (t) => (t ? Date.parse(t) : null);
const ownerOf = (repo) => repo.split('/')[0];

/** Turns the collector's raw facts into what the page shows. */
export function buildSnapshot(c, now = Date.now(), { runningMinutes = Infinity } = {}) {
  const runners = collectRunners(c);
  const jobs = collectJobs(c, runners, now);
  const pools = buildPools(jobs, runners);
  for (const j of jobs) j.reason = explain(j, pools.get(j.pool), now, runningMinutes);
  const newest = (a, b) => b.updated - a.updated;
  const pulls = c.pulls.items.map((p) => shapePull(p, jobs)).sort(newest);
  const issues = c.issues.items.map(shapeIssue).sort(newest);
  const finished = c.history.finishedSince(now - HOUR).filter((j) => c.repos.has(j.repo));
  const repos = [...c.repos.values()];
  return {
    now,
    updatedAt: c.updatedAt,
    login: c.login,
    error: c.error,
    rate: c.github.rate,
    watching: repos.length,
    jobs: jobs.sort((a, b) => a.since - b.since),
    pools: [...pools.values()].sort((a, b) => b.queued - a.queued || b.held - a.held || b.running - a.running || a.name.localeCompare(b.name)),
    runners,
    pulls: { items: pulls, total: c.pulls.total, error: c.pulls.error },
    issues: { items: issues, total: c.issues.total, error: c.issues.error },
    finished,
    blind: {
      runners: [...repos, ...c.orgs.values()].filter((r) => r.runnersError).map((r) => ({ name: r.name, error: r.runnersError })),
      runs: repos.filter((r) => r.runsError).map((r) => ({ name: r.name, error: r.runsError })),
    },
  };
}

function collectRunners(c) {
  const out = [];
  for (const scope of [...c.orgs.values(), ...c.repos.values()]) {
    for (const r of scope.runners) {
      out.push({
        key: `${scope.name}#${r.id}`,
        id: r.id,
        scope: scope.name,
        name: r.name,
        os: r.os,
        state: r.status !== 'online' ? 'offline' : r.busy ? 'busy' : 'idle',
        labels: r.labels.map((l) => l.name),
      });
    }
  }
  return out;
}

const covers = (runner, repo) => runner.scope === repo || runner.scope === ownerOf(repo);

function collectJobs(c, runners, now) {
  const out = [];
  for (const repo of c.repos.values()) {
    const newest = newestRuns(repo);
    for (const run of repo.active.values()) {
      const base = {
        repo: repo.name,
        runId: run.id,
        runNumber: run.run_number,
        runUrl: run.html_url,
        workflow: run.name ?? 'Workflow',
        title: run.display_title ?? '',
        branch: run.head_branch,
        sha: run.head_sha,
        event: run.event,
        actor: run.triggering_actor?.login ?? run.actor?.login ?? null,
        pr: run.pull_requests?.[0]?.number ?? null,
        superseded: isSuperseded(run, newest),
      };
      const open = repo.jobs.get(run.id)?.jobs.filter((j) => j.status !== 'completed') ?? [];
      if (!open.length) {
        // Not read yet, or GitHub lists none, for example while a concurrency group holds the whole run.
        out.push({
          ...base, id: `run-${run.id}`, name: 'Whole run', unread: !repo.jobs.has(run.id), url: run.html_url, labels: [], runner: null, runnerKey: null, typical: null,
          status: run.status === 'in_progress' ? 'starting' : normalise(run.status),
          since: ms(run.run_started_at ?? run.created_at), pool: 'none',
        });
        continue;
      }
      for (const j of open) {
        const status = normalise(j.status);
        const labels = [...(j.labels ?? [])].sort();
        const eligible = eligibleRunners(labels, repo.name, runners);
        const owner = j.runner_name ? runners.find((r) => covers(r, repo.name) && r.id === j.runner_id && r.name === j.runner_name) : null;
        out.push({
          ...base, id: j.id, name: j.name, url: j.html_url, labels, status,
          since: Math.min(now, ms(status === 'running' ? j.started_at : j.created_at ?? run.created_at) ?? now),
          runner: j.runner_name || null,
          runnerKey: owner?.key ?? null,
          typical: c.typicalFor(repo.name, run, j),
          pool: poolKey(labels, eligible, repo.name),
        });
      }
    }
  }
  return out;
}

const normalise = (s) => ({ in_progress: 'running', waiting: 'approval', pending: 'held', requested: 'queued' })[s] ?? s;

const laneOf = (run) => JSON.stringify([run.workflow_id, run.event, run.head_branch, run.head_repository?.full_name]);

function newestRuns(repo) {
  const newest = new Map();
  for (const run of [...repo.recent, ...repo.active.values()]) {
    if (run.event !== 'push' && run.event !== 'pull_request') continue;
    const lane = laneOf(run);
    if (!(newest.get(lane) >= run.run_number)) newest.set(lane, run.run_number);
  }
  return newest;
}

/** A later push already started the same workflow on the same branch. */
const isSuperseded = (run, newest) => (newest.get(laneOf(run)) ?? 0) > run.run_number;

export function eligibleRunners(labels, repo, runners) {
  if (!labels.length) return [];
  const need = labels.map((l) => l.toLowerCase());
  return runners.filter((r) => {
    if (!covers(r, repo)) return false;
    const has = new Set(r.labels.map((l) => l.toLowerCase()));
    return need.every((l) => has.has(l));
  });
}

const isHosted = (labels, eligible) => !eligible.length && labels.some((l) => HOSTED.test(l)) && !labels.some((l) => l.toLowerCase() === 'self-hosted');

function poolKey(labels, eligible, repo) {
  if (!labels.length) return 'none';
  const name = labels.join(' ').toLowerCase();
  if (isHosted(labels, eligible)) return `hosted|${name}`;
  // Repo-level runners make the same labels a separate pool in each repo.
  return `self|${name}|${eligible.length ? eligible.map((r) => r.key).sort().join(',') : ownerOf(repo)}`;
}

function buildPools(jobs, runners) {
  const pools = new Map();
  for (const j of jobs) {
    if (j.pool === 'none') continue;
    let p = pools.get(j.pool);
    if (!p) {
      const eligible = eligibleRunners(j.labels, j.repo, runners);
      p = {
        key: j.pool, name: j.labels.join(' '), labels: j.labels, hosted: j.pool.startsWith('hosted|'),
        runners: eligible.map((r) => r.key), online: eligible.filter((r) => r.state !== 'offline').length,
        idle: eligible.filter((r) => r.state === 'idle').length,
        repos: [], queued: 0, held: 0, running: 0, clearsIn: null, typicals: [],
      };
      pools.set(j.pool, p);
    }
    if (!p.repos.includes(j.repo)) p.repos.push(j.repo);
    if (j.status === 'queued') p.queued++;
    else if (j.status === 'running') p.running++;
    else p.held++;
    if (j.status === 'queued') p.typicals.push(j.typical);
  }
  for (const p of pools.values()) {
    // An estimate only when most queued jobs have been seen finishing before.
    const known = p.typicals.filter((t) => t !== null);
    const slots = p.hosted ? p.running : p.online;
    if (p.queued && slots && known.length >= p.queued / 2) {
      const mid = median(known);
      p.clearsIn = p.typicals.reduce((sum, t) => sum + (t ?? mid), 0) / slots;
    }
    delete p.typicals;
  }
  return pools;
}

/** Why a job is not running yet, or null when nothing needs saying. */
function explain(j, pool, now, runningMinutes) {
  if (j.unread) return { code: 'unread', level: 'info', text: 'Reading its jobs from GitHub' };
  if (j.status === 'approval') return { code: 'approval', level: 'warning', text: 'Needs an environment approval' };
  if (j.status === 'held') return { code: 'held', level: 'info', text: 'Held by a concurrency group' };
  if (j.status === 'starting') return { code: 'starting', level: 'info', text: 'Between jobs' };
  if (j.status === 'running') {
    const ran = now - j.since;
    if (ran >= runningMinutes * MINUTE) return { code: 'long', level: 'warning', text: `Running for over ${duration(runningMinutes)}` };
    if (j.typical && ran > 3 * j.typical && ran > 20 * MINUTE) return { code: 'slow', level: 'warning', text: 'Running over 3 times longer than usual' };
    return null;
  }
  if (!pool) return { code: 'starting', level: 'info', text: 'Not started yet' };
  if (pool.hosted) return { code: 'hosted', level: 'info', text: 'Waiting for a GitHub-hosted runner' };
  if (!pool.runners.length) return { code: 'nomatch', level: 'critical', text: 'No runner you can see has these labels' };
  if (!pool.online) return { code: 'offline', level: 'critical', text: pool.runners.length === 1 ? 'Its only runner is offline' : `All ${pool.runners.length} matching runners are offline` };
  if (pool.idle && now - j.since > 3 * MINUTE) return { code: 'idle', level: 'warning', text: 'Still queued although a matching runner is idle' };
  if (pool.idle) return { code: 'pickup', level: 'info', text: 'About to be picked up' };
  return { code: 'busy', level: 'info', text: pool.online === 1 ? 'Its runner is busy' : `All ${pool.online} matching runners are busy` };
}

function shapePull(p, jobs) {
  const repo = p.repository.nameWithOwner;
  const mine = jobs.filter((j) => j.repo === repo && (j.pr === p.number || j.sha === p.headRefOid));
  let checks = p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null;
  // GitHub can report success while jobs of the same commit are still in the queue.
  if (mine.length && checks !== 'FAILURE' && checks !== 'ERROR') checks = 'PENDING';
  return {
    repo, number: p.number, title: p.title, url: p.url, author: p.author?.login ?? 'ghost',
    branch: p.headRefName, base: p.baseRefName, created: ms(p.createdAt), updated: ms(p.updatedAt),
    additions: p.additions, deletions: p.deletions, labels: p.labels?.nodes?.map((l) => l.name) ?? [],
    autoMerge: Boolean(p.autoMergeRequest), checks, state: pullState(p, checks),
    waiting: mine.filter((j) => j.status !== 'running').length, running: mine.filter((j) => j.status === 'running').length,
  };
}

/** The one thing standing between this pull request and a merge. */
export function pullState(p, checks) {
  if (p.isDraft) return 'draft';
  if (p.mergeable === 'CONFLICTING') return 'conflicts';
  if (checks === 'FAILURE' || checks === 'ERROR') return 'failing';
  if (p.reviewDecision === 'CHANGES_REQUESTED') return 'changes';
  if (checks === 'PENDING' || checks === 'EXPECTED') return 'checking';
  if (p.reviewDecision === 'REVIEW_REQUIRED') return 'review';
  return 'ready';
}

function shapeIssue(i) {
  return {
    repo: i.repository.nameWithOwner, number: i.number, title: i.title, url: i.url, author: i.author?.login ?? 'ghost',
    created: ms(i.createdAt), updated: ms(i.updatedAt), comments: i.comments.totalCount,
    labels: i.labels?.nodes?.map((l) => l.name) ?? [], assignees: i.assignees?.nodes?.map((a) => a.login) ?? [],
    pulls: (i.closedByPullRequestsReferences?.nodes ?? []).filter((p) => p?.state === 'OPEN').map((p) => ({ number: p.number, url: p.url })),
  };
}
