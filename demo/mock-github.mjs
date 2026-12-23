import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { durationKey } from '../src/history.mjs';

const MIN = 60_000;
const OWNER = 'acme-demo';
const iso = (t) => new Date(t).toISOString();

/** Repeatable random numbers, so demo screens and tests look the same each time. */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LINUX = ['self-hosted', 'linux', 'x64'];
const ARM = ['self-hosted', 'linux', 'arm64'];
const GPU = ['self-hosted', 'gpu'];
const HOSTED = ['ubuntu-latest'];
const JOBS = {
  build: { labels: LINUX, mins: 9 }, test: { labels: LINUX, mins: 14 }, lint: { labels: HOSTED, mins: 2 },
  image: { labels: ARM, mins: 11 }, e2e: { labels: LINUX, mins: 26 }, docs: { labels: HOSTED, mins: 3 },
  train: { labels: GPU, mins: 48 }, deploy: { labels: HOSTED, mins: 5 },
};
const REPOS = ['checkout-api', 'storefront', 'ml-ranking', 'infra-live', 'design-kit'];
const TITLES = {
  'checkout-api': ['Retry payment webhooks on timeout', 'Drop the legacy cart endpoint', 'Cache tax rates per region', 'Upgrade to Go 1.26', 'Return 409 on duplicate orders'],
  storefront: ['Lazy-load product images', 'Fix focus trap in the size picker', 'Move search to server components', 'Add Polish translations', 'Bump the router to v8'],
  'ml-ranking': ['Train on 90 days of clicks', 'Add recall@20 to the eval report', 'Quantise the reranker'],
  'infra-live': ['Rotate the staging node pool', 'Pin provider versions', 'Add alerts for queue depth'],
  'design-kit': ['Tokens for dark surfaces', 'Remove the old icon font'],
};
const ISSUES = [
  ['checkout-api', 'Orders stuck in "processing" after a gateway 504', ['bug', 'priority'], ['mira'], 1, 9],
  ['storefront', 'Search results jump when filters load', ['bug'], [], 3, 4],
  ['infra-live', 'arm-2 runner drops offline overnight', ['runners'], ['jonas'], 0, 6],
  ['ml-ranking', 'Eval job needs more than 16 GB of memory', ['runners', 'question'], [], 12, 2],
  ['design-kit', 'Document the spacing scale', ['docs'], [], 41, 0],
  ['checkout-api', 'Support partial refunds', ['feature'], ['mira'], 63, 14],
  ['storefront', 'Checkout button is unreachable by keyboard', ['a11y', 'bug'], ['sol'], 6, 3],
  ['infra-live', 'Split the monthly cost report by team', ['feature'], [], 97, 1],
];

/** An in-memory GitHub with a busy week. Jobs start and finish as time passes. */
export function createDemoWorld(now = Date.now(), seed = 7) {
  const rnd = random(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const runner = (id, name, labels, status = 'online') => ({ id, name, os: 'Linux', status, busy: false, labels: labels.map((l) => ({ name: l })) });
  const runners = {
    'checkout-api': [runner(11, 'forge-1', LINUX), runner(12, 'forge-2', LINUX), runner(13, 'forge-3', LINUX, 'offline')],
    storefront: [runner(21, 'forge-4', LINUX), runner(22, 'arm-1', ARM), runner(23, 'arm-2', ARM, 'offline')],
    'ml-ranking': [runner(31, 'gpu-box', [...GPU, 'cuda'], 'offline')],
    'infra-live': [runner(41, 'forge-5', LINUX)],
  };
  const repos = REPOS.map((name, i) => ({
    id: i + 1, name, full_name: `${OWNER}/${name}`, html_url: `https://github.com/${OWNER}/${name}`, default_branch: 'main',
    archived: false, disabled: false, fork: false, pushed_at: iso(now - i * 60 * MIN), owner: { login: OWNER, type: 'User' },
  }));
  const pulls = [];
  let number = 300;
  for (const repo of REPOS) {
    for (const title of TITLES[repo]) {
      number++;
      const branch = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').split('-').slice(0, 4).join('-');
      pulls.push({
        repo, number, title, branch, sha: createHash('sha256').update(title).digest('hex'), author: pick(['mira', 'jonas', 'sol', 'ada-bot']),
        created: now - (2 + rnd() * 200) * 60 * MIN, updated: now - rnd() * 600 * MIN,
        isDraft: rnd() < 0.15, mergeable: rnd() < 0.15 ? 'CONFLICTING' : 'MERGEABLE',
        review: pick(['APPROVED', 'REVIEW_REQUIRED', 'REVIEW_REQUIRED', 'CHANGES_REQUESTED', null]),
        checks: pick(['SUCCESS', 'SUCCESS', 'PENDING', 'FAILURE']), additions: Math.floor(rnd() * 600), deletions: Math.floor(rnd() * 240),
      });
    }
  }
  const runs = [];
  let id = 9000;
  const addRun = ({ repo, workflow, jobs, pr, branch, event, created, hold }) => {
    const run = {
      id: ++id, repo, name: workflow, workflow_id: workflow.length, run_number: id - 8000, event, head_branch: branch,
      head_sha: pr?.sha ?? 'f'.repeat(40), display_title: pr?.title ?? workflow, pull_requests: pr ? [{ number: pr.number }] : [], actor: { login: pr?.author ?? 'mira' },
      created_at: iso(created), run_started_at: iso(created), updated_at: iso(created), hold,
      html_url: `https://github.com/${OWNER}/${repo}/actions/runs/${id}`,
    };
    run.jobs = jobs.map((name, n) => ({
      id: id * 10 + n, name, status: hold ?? 'queued', conclusion: null, labels: JOBS[name].labels, created_at: iso(created), started_at: iso(created),
      completed_at: null, runner_id: 0, runner_name: '', length: JOBS[name].mins * MIN * (0.7 + rnd() * 0.6), html_url: `${run.html_url}/job/${id * 10 + n}`,
    }));
    runs.push(run);
    return run;
  };
  const jobsFor = { 'checkout-api': ['lint', 'build', 'test'], storefront: ['lint', 'build', 'e2e', 'image'], 'ml-ranking': ['lint', 'train'], 'infra-live': ['build'], 'design-kit': ['docs'] };
  const push = (at) => {
    const pr = pick(pulls.filter((p) => p.repo !== 'design-kit' || rnd() < 0.3));
    addRun({ repo: pr.repo, workflow: 'CI', jobs: jobsFor[pr.repo], pr, branch: pr.branch, event: 'pull_request', created: at });
  };
  for (let i = 0; i < 44; i++) push(now - (170 - i * 3.8) * MIN + rnd() * 5 * MIN);
  addRun({ repo: 'infra-live', workflow: 'Deploy to production', jobs: ['deploy'], branch: 'main', event: 'push', created: now - 38 * MIN, hold: 'waiting' });
  addRun({ repo: 'infra-live', workflow: 'Terraform apply', jobs: ['build'], branch: 'main', event: 'push', created: now - 21 * MIN, hold: 'pending' });

  let clock = now - 170 * MIN;
  const tick = (to) => {
    for (; clock <= to; clock += MIN / 4) {
      for (const run of runs) {
        const list = runners[run.repo] ?? [];
        for (const job of run.jobs) {
          if (Date.parse(job.created_at) > clock || run.hold) continue;
          if (job.status === 'in_progress' && clock - Date.parse(job.started_at) >= job.length) {
            Object.assign(job, { status: 'completed', conclusion: rnd() < 0.12 ? 'failure' : 'success', completed_at: iso(clock) });
            const r = list.find((x) => x.id === job.runner_id);
            if (r) r.busy = false;
            run.updated_at = iso(clock);
          }
        }
        for (const job of run.jobs) {
          if (Date.parse(job.created_at) > clock || job.status !== 'queued') continue;
          const hosted = job.labels === HOSTED;
          const free = hosted ? { id: 1000 + job.id, name: `GitHub Actions ${job.id}` }
            : list.find((r) => r.status === 'online' && !r.busy && job.labels.every((l) => r.labels.some((x) => x.name === l)));
          if (!free) continue;
          if (!hosted) free.busy = true;
          Object.assign(job, { status: 'in_progress', started_at: iso(clock), runner_id: free.id, runner_name: free.name });
          run.updated_at = iso(clock);
        }
      }
    }
  };
  let lastPush = now;
  const advance = (t) => {
    while (t - lastPush > 4 * MIN) push((lastPush += 4 * MIN));
    tick(t);
  };
  advance(now);
  return { repos, runners, runs, pulls, advance, rnd, past: createPast(now) };
}

/** Four months of finished work, for the statistics pages. */
function createPast(now) {
  const rnd = random(21);
  const share = { 'checkout-api': 4, storefront: 5, 'ml-ranking': 1.5, 'infra-live': 2, 'design-kit': 0.7 };
  const items = [];
  let n = 1000;
  for (let day = 120; day >= 0; day--) {
    const quiet = [0, 6].includes(new Date(now - day * 1440 * MIN).getDay()) ? 0.2 : 1;
    for (const [repo, weight] of Object.entries(share)) {
      for (const kind of ['pr', 'issue']) {
        const count = Math.floor(weight * quiet * (kind === 'pr' ? 1 : 0.8) * (1.4 - day / 150) * rnd() * 1.6 + rnd() * 0.5);
        for (let i = 0; i < count; i++) {
          const created = now - (day + rnd()) * 1440 * MIN;
          const closed = created + (kind === 'pr' ? 20 : 90) * 60 * MIN * rnd() ** 2 * 3;
          const size = Math.floor(8 * Math.exp(rnd() * 4.6));
          n++;
          items.push({
            kind, id: `${kind}-${n}`, number: n, repo, title: TITLES[repo][n % TITLES[repo].length], created, closed: closed < now && rnd() < 0.9 ? closed : null,
            merged: rnd() < 0.92, failures: kind === 'pr' ? Math.floor(rnd() ** 3 * (2 + day / 25)) : 0, dropped: rnd() < 0.15, added: size, removed: Math.floor(size * rnd() * 0.9), files: 1 + Math.floor(size / 40), by: ['mira', 'jonas', 'sol'][n % 3],
          });
        }
      }
    }
  }
  return items;
}

/** One push per failed try, one that a newer push cancelled, and the good one. */
function checksOf({ failures }) {
  const push = (state) => ({ commit: { statusCheckRollup: { contexts: { checkRunCountsByState: [{ state, count: 1 }, { state: 'SUCCESS', count: 2 }], statusContextCountsByState: [] } } } });
  return [{ commit: { statusCheckRollup: null } }, push('CANCELLED'), ...Array.from({ length: failures }, () => push('FAILURE')), push('SUCCESS')];
}

function searchPast(world, { q, first, after }, checks) {
  const [, from, to] = /updated:(\S+)\.\.(\S+)/.exec(q).map((t) => Date.parse(t));
  const kind = q.includes('is:pr') ? 'pr' : 'issue';
  const hits = world.past.filter((i) => i.kind === kind && (i.closed ?? i.created) >= from && (i.closed ?? i.created) <= to).sort((a, b) => (a.closed ?? a.created) - (b.closed ?? b.created));
  const at = Number(after ?? 0);
  const reachable = Math.min(1000, hits.length);
  const nodes = hits.slice(at, Math.min(reachable, at + first)).map((i) => ({
    id: i.id, number: i.number, title: i.title, url: `https://github.com/${OWNER}/${i.repo}/${kind === 'pr' ? 'pull' : 'issues'}/${i.number}`,
    createdAt: iso(i.created), closedAt: i.closed && iso(i.closed), author: { login: i.by }, repository: { nameWithOwner: `${OWNER}/${i.repo}` },
    ...(kind === 'pr' ? { ...(checks && { commits: { nodes: checksOf(i) } }), mergedAt: i.closed && i.merged ? iso(i.closed) : null, additions: i.added, deletions: i.removed, changedFiles: i.files }
      : { stateReason: i.closed ? (i.dropped ? 'NOT_PLANNED' : 'COMPLETED') : null }),
  }));
  return { issueCount: hits.length, pageInfo: { hasNextPage: at + first < reachable, endCursor: String(at + first) }, nodes };
}

const statusOf = (run) => {
  if (run.jobs.every((j) => j.status === 'completed')) return 'completed';
  if (run.hold) return run.hold;
  return run.jobs.some((j) => j.status !== 'queued') ? 'in_progress' : 'queued';
};

/** Serves the demo world with the same paths and fields as the real GitHub API. */
export async function startDemoGitHub({ now = Date.now, oauth = null } = {}) {
  const world = createDemoWorld(now());
  const calls = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    calls.push(`${req.method} ${url.pathname}${url.search}`);
    world.advance(now());
    const reply = (status, body) => {
      const text = JSON.stringify(body);
      const etag = `"${createHash('sha256').update(text).digest('hex')}"`;
      const unchanged = status === 200 && req.headers['if-none-match'] === etag;
      res.writeHead(unchanged ? 304 : status, { 'content-type': 'application/json', etag });
      res.end(unchanged ? undefined : text);
    };
    if (oauth) {
      // For tests of the sign-in: { approved, tokens: Set, interval }
      if (url.pathname === '/login/device/code') return reply(200, { device_code: 'device-secret', user_code: 'WDJB-MJHT', verification_uri: `http://${req.headers.host}/login/device`, expires_in: 900, interval: oauth.interval });
      if (url.pathname === '/login/oauth/access_token') return reply(200, oauth.approved ? { access_token: [...oauth.tokens][0], token_type: 'bearer', scope: 'repo' } : { error: 'authorization_pending' });
      if (!oauth.tokens.has((req.headers.authorization ?? '').replace('Bearer ', ''))) return reply(401, { message: 'Bad credentials' });
    }
    if (url.pathname === '/user') return reply(200, { login: OWNER });
    if (url.pathname === '/user/repos') return reply(200, world.repos);
    if (url.pathname === '/graphql') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { query, variables } = JSON.parse(body);
      const checks = query.includes('commits('); // like GitHub, only what was asked for
      return reply(200, { data: { search: variables.q.includes('updated:') ? searchPast(world, variables, checks) : search(world, variables.q, now()) } });
    }
    const m = /^\/repos\/([^/]+)\/([^/]+)\/actions\/(runs|runners)(?:\/(\d+)\/jobs)?$/.exec(url.pathname);
    if (!m || m[1] !== OWNER) return reply(404, { message: 'Not Found' });
    const [, , repo, kind, runId] = m;
    if (kind === 'runners') {
      if (repo === 'design-kit') return reply(403, { message: 'Must have admin rights to Repository.' });
      const list = world.runners[repo] ?? [];
      return reply(200, { total_count: list.length, runners: list });
    }
    if (runId) {
      const run = world.runs.find((r) => r.id === Number(runId));
      return run ? reply(200, { total_count: run.jobs.length, jobs: run.jobs.map(({ length, ...j }) => j) }) : reply(404, { message: 'Not Found' });
    }
    const wanted = url.searchParams.get('status');
    const per = Number(url.searchParams.get('per_page') ?? 30);
    const list = world.runs.filter((r) => r.repo === repo).map(({ jobs, hold, repo: _, ...r }) => ({ ...r, status: statusOf({ jobs, hold }) }))
      .filter((r) => !wanted || r.status === wanted).reverse();
    return reply(200, { total_count: list.length, workflow_runs: list.slice(0, per) });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, world, calls, close: () => server.close(), fillHistory: (h) => fillHistory(h, world, now()) };
}

function search(world, q, now) {
  const base = (repo) => ({ repository: { nameWithOwner: `${OWNER}/${repo}` } });
  const nodes = q.includes('is:pr')
    ? world.pulls.map((p) => ({
      ...base(p.repo), number: p.number, title: p.title, url: `https://github.com/${OWNER}/${p.repo}/pull/${p.number}`, isDraft: p.isDraft,
      createdAt: iso(p.created), updatedAt: iso(p.updated), headRefName: p.branch, headRefOid: p.sha, baseRefName: 'main', mergeable: p.mergeable,
      reviewDecision: p.review, additions: p.additions, deletions: p.deletions, author: { login: p.author }, labels: { nodes: [] }, autoMergeRequest: null,
      commits: { nodes: [{ commit: { statusCheckRollup: { state: p.checks } } }] },
    }))
    : ISSUES.map(([repo, title, labels, assignees, days, comments], i) => ({
      ...base(repo), number: 120 + i, title, url: `https://github.com/${OWNER}/${repo}/issues/${120 + i}`, author: { login: 'sol' },
      createdAt: iso(now - (days + 2) * 1440 * MIN), updatedAt: iso(now - days * 1440 * MIN - 50 * MIN), comments: { totalCount: comments },
      labels: { nodes: labels.map((name) => ({ name })) }, assignees: { nodes: assignees.map((login) => ({ login })) },
      closedByPullRequestsReferences: { nodes: i === 1 ? [{ number: 307, url: `https://github.com/${OWNER}/storefront/pull/307`, state: 'OPEN' }] : [] },
    }));
  return { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes };
}

/** Rebuilds queue depth from the demo runs and adds enough finished jobs to give estimates something to go on. */
function fillHistory(history, world, now) {
  const jobs = world.runs.filter((r) => !r.hold).flatMap((r) => r.jobs.map((j) => ({ repo: `${OWNER}/${r.repo}`, from: Date.parse(j.created_at), start: j.status === 'queued' ? Infinity : Date.parse(j.started_at), end: j.completed_at ? Date.parse(j.completed_at) : Infinity })));
  for (let t = now - 170 * MIN; t < now; t += MIN) {
    const by = {};
    let q = 0;
    let r = 0;
    for (const j of jobs) {
      if (t < j.from || t >= j.end) continue;
      by[j.repo] ??= [0, 0];
      if (t < j.start) { q++; by[j.repo][0]++; } else { r++; by[j.repo][1]++; }
    }
    history.addSample({ t, q, r, by });
  }
  let n = 0;
  for (const repo of REPOS) {
    for (const [name, { mins }] of Object.entries(JOBS)) {
      const end = now - 5 * 60 * MIN;
      history.jobs.set(`demo-${++n}`, { id: `demo-${n}`, repo: `${OWNER}/${repo}`, key: durationKey(`${OWNER}/${repo}`, 'CI', name), start: end - mins * MIN, end, conclusion: 'success' });
    }
  }
}
