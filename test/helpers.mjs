import { GitHub } from '../src/github.mjs';
import { History } from '../src/history.mjs';
import { Collector } from '../src/collector.mjs';
import { normaliseConfig } from '../src/config.mjs';
import { startDemoGitHub } from '../demo/mock-github.mjs';

export async function setup(t, config = {}) {
  const clock = { now: Date.now() };
  const mock = await startDemoGitHub({ now: () => clock.now });
  t.after(() => mock.close());
  const github = new GitHub({ apiUrl: mock.url, token: 'test' });
  const history = new History(null);
  const collector = new Collector({ github, history, config: normaliseConfig({ apiUrl: mock.url, ...config }), now: () => clock.now });
  return { clock, mock, github, history, collector };
}

/** A collector-shaped object holding just the given repos. */
export function fakeCollector({ repos, orgs = [], pulls = [] }) {
  const entry = ({ name, runs = [], recent = [], runners = [] }) => [name, {
    name, runners, runnersError: null, runsError: null, recent,
    active: new Map(runs.map((r) => [r.id, r])),
    jobs: new Map(runs.filter((r) => r.jobs).map((r) => [r.id, { jobs: r.jobs }])),
  }];
  return {
    repos: new Map(repos.map(entry)), orgs: new Map(orgs.map(entry)), pulls: { items: pulls, total: pulls.length, error: null },
    issues: { items: [], total: 0, error: null }, history: new History(null), github: { rate: null }, typicalFor: () => null, login: 'me', updatedAt: 1, error: null,
  };
}
