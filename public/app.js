const $ = (id) => document.getElementById(id);
const MIN = 60_000;
const SVG = 'http://www.w3.org/2000/svg';

/** Builds elements with text nodes only: names from GitHub never become markup. */
function h(tag, props = {}, ...kids) {
  const svg = ['svg', 'path', 'line', 'circle', 'text', 'rect', 'g'].includes(tag);
  const el = svg ? document.createElementNS(SVG, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'href') { if (/^https?:\/\//.test(v)) { el.href = v; el.target = '_blank'; el.rel = 'noopener noreferrer'; } }
    else if (k === 'tip') withTip(el, v);
    else el.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false).map((x) => (x instanceof Node ? x : String(x))));
  return el;
}

const ICONS = {
  critical: 'M8 1.5 15 14H1ZM8 6v4M8 11.8v.4', warning: 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM8 4.5v4.2M8 11v.4',
  info: 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM8 4.5V8l2.5 2', good: 'M2.5 8.5 6.5 12.5 13.5 4', running: 'M4.5 2.5 13 8 4.5 13.5Z',
};
const icon = (name) => h('svg', { cls: 'icon', viewBox: '0 0 16 16', 'aria-hidden': 'true' },
  h('path', { d: ICONS[name], fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
function span(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const hours = Math.floor(m / 60);
  if (hours < 48) return m % 60 ? `${hours} h ${m % 60} min` : `${hours} h`;
  return `${Math.floor(hours / 24)} days`;
}
const roughly = (ms) => span(Math.max(1, Math.round(ms / MIN)) * MIN);
const short = (repo) => repo.split('/')[1];

// ---------- state ----------
const params = new URLSearchParams(location.hash.slice(1));
const view = { repo: params.get('repo') ?? '', tab: params.get('tab') ?? 'jobs', chip: params.get('state') ?? 'all', hours: Number(params.get('hours')) || 6, q: '', limit: 100, expanded: new Set() };
let data = null;
let past = [];
let skew = 0;
const now = () => Date.now() + skew;

function setView(change) {
  Object.assign(view, change);
  const p = new URLSearchParams();
  if (view.repo) p.set('repo', view.repo);
  if (view.tab !== 'jobs') p.set('tab', view.tab);
  if (view.chip !== 'all') p.set('state', view.chip);
  if (view.hours !== 6) p.set('hours', view.hours);
  history.replaceState(null, '', `#${p}`);
  render();
}

/** Redraws a section only when what it shows changed, and keeps keyboard focus in place. */
const drawn = new Map();
function section(el, signature, build) {
  const sig = JSON.stringify(signature);
  if (drawn.get(el) === sig) return;
  drawn.set(el, sig);
  const focus = el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  el.replaceChildren(...[build()].flat(Infinity).filter(Boolean));
  if (focus) el.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  hideTip();
}

// ---------- tooltips ----------
function showTip(content, x, y) {
  const tip = $('tip');
  tip.replaceChildren(...content);
  tip.hidden = false;
  const { width, height } = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, x - width / 2))}px`;
  tip.style.top = `${y - height - 10 < 8 ? y + 26 : y - height - 10}px`;
}
function hideTip() { $('tip').hidden = true; }
function withTip(el, build) {
  const show = () => {
    const box = el.getBoundingClientRect();
    showTip(build(), box.left + box.width / 2, box.top);
  };
  el.addEventListener('pointerenter', show);
  el.addEventListener('focus', show);
  el.addEventListener('pointerleave', hideTip);
  el.addEventListener('blur', hideTip);
}

// ---------- selections ----------
const isWaiting = (j) => ['queued', 'approval', 'held'].includes(j.status);
const isStuck = (j) => ['critical', 'warning'].includes(j.reason?.level);
const inRepo = (x) => !view.repo || x.repo === view.repo;
const TABS = {
  jobs: {
    label: 'Jobs', items: () => data.jobs, chips: {
      all: ['All', () => true], waiting: ['Waiting', isWaiting], running: ['Running', (j) => j.status === 'running'],
      stuck: ['Stuck', isStuck], replaced: ['Replaced by a newer push', (j) => j.superseded],
    }, text: (j) => [j.name, j.workflow, j.repo, j.branch, j.title, j.runner, j.actor, j.reason?.text, ...j.labels],
  },
  pulls: {
    label: 'Pull requests', items: () => data.pulls.items, chips: {
      all: ['All', () => true], ready: ['Ready to merge', (p) => p.state === 'ready'], failing: ['Checks failing', (p) => p.state === 'failing'],
      checking: ['Checks running', (p) => p.state === 'checking'], review: ['Needs review', (p) => p.state === 'review'],
      changes: ['Changes requested', (p) => p.state === 'changes'], conflicts: ['Conflicts', (p) => p.state === 'conflicts'], draft: ['Draft', (p) => p.state === 'draft'],
    }, text: (p) => [p.title, `#${p.number}`, p.repo, p.author, p.branch, ...p.labels],
  },
  issues: {
    label: 'Issues', items: () => data.issues.items, chips: {
      all: ['All', () => true], unassigned: ['Unassigned', (i) => !i.assignees.length], linked: ['Has a pull request', (i) => i.pulls.length > 0],
      quiet: ['Quiet for 30 days', (i) => now() - i.updated > 30 * 1440 * MIN],
    }, text: (i) => [i.title, `#${i.number}`, i.repo, i.author, ...i.labels, ...i.assignees],
  },
};
if (!TABS[view.tab]) view.tab = 'jobs';
if (!TABS[view.tab].chips[view.chip]) view.chip = 'all';

// ---------- page ----------
function render() {
  if (!data) return;
  renderAccount();
  const nothingYet = !data.updatedAt && !data.jobs?.length;
  const signedOut = !data.auth.signedIn && nothingYet;
  $('welcome').hidden = !signedOut;
  $('notice').hidden = signedOut || !nothingYet;
  $('content').hidden = nothingYet;
  $('refresh').hidden = signedOut;
  $('alerts').hidden = signedOut || data.demo;
  $('repo').parentElement.hidden = nothingYet;
  if (nothingYet) {
    document.title = 'gh-dashboard';
    $('error').hidden = true;
    $('freshness').textContent = '';
    $('notice-title').textContent = data.error ? 'GitHub could not be read' : 'Reading your repositories';
    $('notice-text').textContent = data.error ? `${data.error} The dashboard keeps trying.`
      : data.watching ? `Found ${plural(data.watching, 'repository', 'repositories')}. Reading their queues now; a long queue can take a minute.` : 'Looking up your repositories. The first reading can take a minute.';
    return;
  }
  const jobs = data.jobs.filter(inRepo);
  const runners = data.runners.filter((r) => !view.repo || r.scope === view.repo || r.scope === view.repo.split('/')[0]);
  $('demo').hidden = !data.demo;
  $('error').hidden = !data.error;
  $('error').textContent = data.auth.refused ? 'GitHub no longer accepts this sign-in. Sign in again to keep the numbers current.' : data.error ? `Showing the last good data. ${data.error}` : '';
  renderRepos();
  renderSummary(jobs);
  renderAttention(jobs, runners);
  renderBoard(jobs, runners);
  renderTabs();
  renderList();
  renderChart(jobs);
  tick();
}

function renderRepos() {
  const names = [...new Set([...data.jobs, ...data.pulls.items, ...data.issues.items].map((x) => x.repo).concat(data.runners.map((r) => r.scope).filter((s) => s.includes('/')), view.repo || []))].sort((a, b) => a.localeCompare(b));
  section($('repo'), names, () => [h('option', { value: '' }, 'All repositories'), names.map((n) => h('option', { value: n }, n))]);
  $('repo').value = view.repo;
}

function renderSummary(jobs) {
  const waiting = jobs.filter(isWaiting);
  const running = jobs.filter((j) => j.status === 'running').length;
  document.title = waiting.length ? `${waiting.length} waiting, ${running} running` : 'gh-dashboard';
  $('headline').textContent = !waiting.length && !running ? 'The queue is empty' : `${plural(waiting.length, 'job')} waiting, ${running} running`;
  const done = data.finished.filter(inRepo);
  const failed = done.filter((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out').length;
  section($('subline'), [waiting[0]?.since, done.length, failed, data.watching, data.login], () => [
    waiting.length ? h('span', {}, 'The oldest has waited ', h('span', { 'data-since': waiting[0].since }), '. ') : null,
    done.length ? `${plural(done.length, 'job')} finished in the last hour, ${failed ? `${failed} failed` : 'none failed'}.` : 'No jobs finished in the last hour.',
    ` Watching ${plural(data.watching, 'repository', 'repositories')}.`,
  ]);
}

function renderAttention(jobs, runners) {
  const items = [];
  const showJobs = (chip, q = '') => { $('search').value = q; setView({ tab: 'jobs', chip, q, limit: 100 }); $('list').scrollIntoView({ block: 'center' }); };
  const stuck = groupBy(jobs.filter(isStuck), (j) => (j.reason.level === 'critical' ? `${j.reason.code}|${j.pool}` : j.reason.code));
  for (const group of stuck.values()) {
    const { reason, labels } = group[0];
    const n = group.length;
    const many = plural(n, 'job');
    const text = {
      nomatch: `${many} cannot start: no runner you can see has the labels ${names(labels)}.`,
      offline: `${many} cannot start: every runner for ${names(labels)} is offline.`,
      approval: `${many} ${n === 1 ? 'needs' : 'need'} an environment approval.`,
      idle: `${many} still queued although a matching runner is idle.`,
      long: `${many} ${n === 1 ? 'has' : 'have'} been ${lower(reason.text)}: ${group.map((j) => (j.runner ? `${j.name} on ${j.runner}` : j.name)).slice(0, 3).join(', ')}${n > 3 ? ` and ${n - 3} more` : ''}.`,
      slow: `${many} running over 3 times longer than usual.`,
    }[reason.code];
    items.push({ level: reason.level, text, action: ['Show', () => showJobs('stuck', reason.text)] });
  }
  // Runners of a pool that is entirely offline are already named above.
  const covered = new Set(jobs.filter((j) => j.reason?.code === 'offline').flatMap((j) => data.pools.find((p) => p.key === j.pool)?.runners ?? []));
  const offline = runners.filter((r) => r.state === 'offline' && !covered.has(r.key)).map((r) => r.name).sort();
  if (offline.length) items.push({ level: 'info', text: `${plural(offline.length, 'runner')} offline: ${offline.slice(0, 6).join(', ')}${offline.length > 6 ? ` and ${offline.length - 6} more` : ''}.` });
  const replaced = jobs.filter((j) => j.superseded).length;
  if (replaced) items.push({ level: 'info', text: `${plural(replaced, 'job')} ${replaced === 1 ? 'belongs' : 'belong'} to a run that a newer push has replaced. Cancelling those runs would shorten the queue.`, action: ['Show', () => showJobs('replaced')] });
  const blind = data.blind.runners.filter((b) => !view.repo || b.name === view.repo);
  if (blind.length) items.push({ level: 'info', text: `Runners are hidden in ${plural(blind.length, 'place')}.`, details: blind, help: 'GitHub shows runners only to a token with admin access to the repo or organization.' });
  for (const [list, name] of [[data.pulls, 'Pull requests'], [data.issues, 'Issues']]) if (list.error) items.push({ level: 'warning', text: `${name} could not be read: ${list.error}` });
  const order = { critical: 0, warning: 1, info: 2 };
  items.sort((a, b) => order[a.level] - order[b.level]);
  section($('attention'), [items.map(({ action, ...i }) => i)], () => items.map((i) => h('li', { cls: i.level }, icon(i.level), h('span', {}, i.text),
    i.action && h('button', { type: 'button', onclick: i.action[1], 'aria-label': `Show: ${i.text}` }, i.action[0]),
    i.details && h('details', {}, h('summary', {}, 'Which ones'), h('p', {}, i.help), i.details.map((d) => h('p', { cls: 'quiet' }, `${d.name}: ${d.error}`))))));
}
const lower = (s) => s[0].toLowerCase() + s.slice(1);
const names = (labels) => orderLabels(labels).join(' + ');
const orderLabels = (labels) => [...labels].sort((a, b) => (b === 'self-hosted') - (a === 'self-hosted'));
function groupBy(list, key) {
  const m = new Map();
  for (const x of list) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return m;
}

const ageClass = (since) => { const m = (now() - since) / MIN; return m < 5 ? 'age1' : m < 30 ? 'age2' : m < 120 ? 'age3' : 'age4'; };

function renderBoard(jobs, runners) {
  const byPool = groupBy(jobs.filter((j) => j.pool !== 'none'), (j) => j.pool);
  const lanes = data.pools.filter((p) => byPool.has(p.key)).map((p) => {
    const mine = byPool.get(p.key);
    return { pool: p, waiting: mine.filter(isWaiting), running: mine.filter((j) => j.status === 'running'), runners: runners.filter((r) => p.runners.includes(r.key)) };
  });
  const loose = jobs.filter((j) => j.pool === 'none' && isWaiting(j));
  const used = new Set(lanes.flatMap((l) => l.pool.runners));
  const spare = runners.filter((r) => !used.has(r.key));
  section($('board'), [lanes, loose, spare, [...view.expanded]], () => {
    if (!lanes.length && !loose.length && !spare.length) return h('p', { cls: 'empty' }, data.updatedAt ? 'Nothing is queued or running, and no self-hosted runners are registered.' : 'Reading queues and runners.');
    const byRunner = new Map(jobs.filter((j) => j.runnerKey).map((j) => [j.runnerKey, j]));
    return [
      h('div', { cls: 'lane heads' },
        h('h2', {}, 'Waiting'), h('h2', {}, 'Labels'), h('h2', {}, 'Runners')),
      lanes.map((l) => {
        const slots = l.pool.hosted ? l.running.map(hostedSlot) : [
          ...l.runners.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).map((r) => runnerSlot(r, byRunner.get(r.key))),
          ...l.running.filter((j) => !j.runnerKey).map(hostedSlot)];
        return h('div', { cls: 'lane' }, queue(l.waiting, l.pool.key),
          h('div', { cls: 'pool' }, h('div', {}, h('b', {}, l.waiting.length), ' waiting'),
            h('div', { cls: 'labels' }, orderLabels(l.pool.labels).join(' ')),
            h('div', { cls: 'quiet' }, l.pool.repos.length === 1 ? short(l.pool.repos[0]) : plural(l.pool.repos.length, 'repository', 'repositories')),
            l.pool.clearsIn && h('div', { cls: 'quiet' }, `Clears in about ${roughly(l.pool.clearsIn)}`)),
          slotGrid(slots, `slots:${l.pool.key}`, l.pool.hosted ? 'No GitHub-hosted runner is working on this yet.' : 'No runner you can see has these labels.'));
      }),
      loose.length ? h('div', { cls: 'lane' }, queue(loose, 'loose'), h('div', { cls: 'pool' }, h('div', {}, h('b', {}, loose.length), ' waiting'), h('div', { cls: 'labels' }, 'Whole runs'), h('div', { cls: 'quiet' }, 'GitHub has not listed their jobs')), h('div', {})) : null,
      spare.length ? h('div', { cls: 'lane' }, h('div', {}), h('div', { cls: 'pool' }, h('div', { cls: 'labels' }, 'No work waiting'), h('div', { cls: 'quiet' }, plural(spare.length, 'runner'))),
        slotGrid(spare.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).map((r) => runnerSlot(r, byRunner.get(r.key))), 'slots:spare')) : null,
      h('div', { cls: 'ages' }, 'Each block is one job. Time waited:', [['age1', 'under 5 min'], ['age2', '5 to 30 min'], ['age3', '30 min to 2 h'], ['age4', 'over 2 h'], ['heldmark', 'on hold']].map(([c, t]) => h('span', {}, h('i', { cls: c }), t))),
    ];
  });
}
const rank = (r) => ({ busy: 0, idle: 1, offline: 2 })[r.state];

function queue(list, key) {
  const max = view.expanded.has(key) ? Infinity : 90;
  return h('div', { cls: 'queue' }, list.slice(0, max).map((j) => h('a', {
    cls: j.status === 'queued' ? `block ${ageClass(j.since)}` : 'block heldmark', href: j.url, 'data-key': `q${j.id}`, 'data-age': j.status === 'queued' ? j.since : null,
    'aria-label': `${j.name}, ${short(j.repo)}, ${j.reason?.text ?? j.status}`,
    tip: () => [h('b', {}, j.name), h('span', {}, `${short(j.repo)}, ${j.workflow} #${j.runNumber}`), h('span', {}, j.title), h('span', {}, `Waited ${span(now() - j.since)}`), h('span', {}, j.reason?.text ?? '')],
  })), list.length > max && h('button', { type: 'button', cls: 'more', 'data-key': `more${key}`, onclick: () => { view.expanded.add(key); render(); } }, `${list.length - max} more`));
}
function slotGrid(slots, key, empty) {
  const max = view.expanded.has(key) ? Infinity : 12;
  if (!slots.length) return h('p', { cls: 'quiet' }, empty);
  return h('div', { cls: 'slots' }, slots.slice(0, max), slots.length > max && h('button', { type: 'button', 'data-key': key, onclick: () => { view.expanded.add(key); render(); } }, `${slots.length - max} more`));
}
function runnerSlot(r, job) {
  if (r.state === 'busy' && job) return jobSlot(r.name, job);
  const text = { busy: 'Busy, its job is not listed yet', idle: 'Idle', offline: 'Offline' }[r.state];
  return h('div', { cls: `slot ${r.state === 'idle' ? 'free' : r.state}` }, h('div', { cls: 'top' }, h('b', {}, r.name)), h('div', { cls: 'quiet' }, text));
}
const hostedSlot = (j) => jobSlot(j.runner ?? 'Runner', j);
function jobSlot(name, j) {
  return h('div', { cls: 'slot' }, h('div', { cls: 'top' }, h('b', {}, name), h('span', { cls: 'num', 'data-since': j.since })),
    h('a', { cls: 'job', href: j.url, 'data-key': `s${j.id}`, tip: () => [h('b', {}, j.name), h('span', {}, `${short(j.repo)}, ${j.workflow} #${j.runNumber}`), h('span', {}, j.title), h('span', {}, j.typical ? `Usually takes ${roughly(j.typical)}` : 'No finished run to compare with yet')] }, j.name),
    h('div', { cls: 'quiet job' }, short(j.repo)),
    j.typical && h('div', { cls: 'track' }, h('div', { cls: 'fill', 'data-start': j.since, 'data-typical': j.typical })));
}

// ---------- lists ----------
function renderTabs() {
  section($('tabs'), [view.tab, view.repo, Object.keys(TABS).map((k) => count(k))], () => Object.entries(TABS).map(([key, t]) =>
    h('button', { type: 'button', role: 'tab', 'aria-selected': String(view.tab === key), 'data-key': key, onclick: () => { $('search').value = ''; setView({ tab: key, chip: 'all', q: '', limit: 100 }); } }, `${t.label} (${count(key)})`)));
}
const count = (key) => (view.repo || key === 'jobs' ? TABS[key].items().filter(inRepo).length : data[key].total);

function renderList() {
  const t = TABS[view.tab];
  const all = t.items().filter(inRepo);
  const words = view.q.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = all.filter(t.chips[view.chip][1]).filter((x) => { const hay = t.text(x).filter(Boolean).join(' ').toLowerCase(); return words.every((w) => hay.includes(w)); });
  section($('chips'), [view.tab, view.chip, Object.values(t.chips).map(([, f]) => all.filter(f).length)], () => Object.entries(t.chips).map(([key, [label, f]]) => {
    const n = all.filter(f).length;
    return n || key === 'all' || key === view.chip ? h('button', { type: 'button', 'aria-pressed': String(view.chip === key), 'data-key': key, onclick: () => setView({ chip: key, limit: 100 }) }, `${label} (${n})`) : null;
  }));
  const shown = rows.slice(0, view.limit);
  section($('list'), [view.tab, shown, rows.length, all.length], () => {
    if (!rows.length) return h('p', { cls: 'empty' }, all.length ? 'Nothing matches this filter.' : { jobs: 'No jobs are queued or running.', pulls: 'No open pull requests.', issues: 'No open issues.' }[view.tab]);
    const [heads, row] = { jobs: [['Job', 'Repository and branch', 'State', 'Runner or labels', 'Time'], jobRow], pulls: [['Pull request', 'Repository and branch', 'State', 'Jobs', 'Updated'], pullRow], issues: [['Issue', 'Repository', 'Assigned to', 'Comments', 'Updated'], issueRow] }[view.tab];
    const loaded = view.tab !== 'jobs' && data[view.tab].total > data[view.tab].items.length;
    return [h('table', {}, h('thead', {}, h('tr', {}, heads.map((x, i) => h('th', { scope: 'col', cls: i === 4 ? 'end' : null }, x)))), h('tbody', {}, shown.map(row))),
      rows.length > shown.length && h('p', { cls: 'empty' }, h('button', { type: 'button', 'data-key': 'all', onclick: () => { view.limit = Infinity; render(); } }, `Show all ${rows.length}`)),
      loaded && h('p', { cls: 'quiet' }, `Showing the ${data[view.tab].items.length} most recently updated of ${data[view.tab].total}.`)];
  });
}
const state = (level, text) => h('span', { cls: `state ${level}` }, icon(level), h('span', {}, text));
const place = (repo, branch) => h('td', {}, h('div', {}, repo), branch && h('div', { cls: 'quiet' }, branch));

function jobRow(j) {
  return h('tr', {},
    h('td', {}, h('a', { cls: 'main', href: j.url, 'data-key': `j${j.id}` }, j.name), h('div', { cls: 'quiet' }, h('a', { href: j.runUrl }, `${j.workflow} #${j.runNumber}`), j.title && j.title !== j.workflow ? `, ${j.title}` : '')),
    place(j.repo, j.branch),
    h('td', {}, j.status === 'running' ? state(j.reason ? 'warning' : 'running', j.reason?.text ?? 'Running') : state(j.reason?.level ?? 'info', j.reason?.text ?? 'Queued'), j.superseded && h('div', { cls: 'quiet' }, 'Replaced by a newer push')),
    h('td', {}, j.runner ?? orderLabels(j.labels).map((l) => h('span', { cls: 'pill' }, l))),
    h('td', { cls: 'num end', 'data-since': j.since }));
}
const PULL = { ready: ['good', 'Ready to merge'], failing: ['critical', 'Checks failing'], conflicts: ['critical', 'Has conflicts'], changes: ['warning', 'Changes requested'], checking: ['info', 'Checks running'], review: ['info', 'Needs review'], draft: ['info', 'Draft'] };
function pullRow(p) {
  const [level, text] = PULL[p.state];
  const jobs = [p.running && `${p.running} running`, p.waiting && `${p.waiting} waiting`].filter(Boolean).join(', ');
  return h('tr', {},
    h('td', {}, h('a', { cls: 'main', href: p.url, 'data-key': `p${p.url}` }, p.title), h('div', { cls: 'quiet' }, `#${p.number} by ${p.author}, +${p.additions} −${p.deletions}`), p.labels.map((l) => h('span', { cls: 'pill' }, l))),
    place(p.repo, p.branch),
    h('td', {}, state(level, p.state === 'ready' && !p.checks ? 'Ready to merge, no checks' : text), p.autoMerge && h('div', { cls: 'quiet' }, 'Merges automatically')),
    h('td', {}, jobs || h('span', { cls: 'quiet' }, 'None')),
    h('td', { cls: 'num end', 'data-ago': p.updated }));
}
function issueRow(i) {
  return h('tr', {},
    h('td', {}, h('a', { cls: 'main', href: i.url, 'data-key': `i${i.url}` }, i.title), h('div', { cls: 'quiet' }, `#${i.number} by ${i.author}`), i.labels.map((l) => h('span', { cls: 'pill' }, l)), i.pulls.map((p) => h('a', { cls: 'pill', href: p.url }, `Pull request #${p.number}`))),
    place(i.repo), h('td', {}, i.assignees.join(', ') || h('span', { cls: 'quiet' }, 'Nobody')), h('td', { cls: 'num' }, i.comments), h('td', { cls: 'num end', 'data-ago': i.updated }));
}

// ---------- chart ----------
const RANGES = { 1: '1 hour', 6: '6 hours', 24: '24 hours', 168: '7 days' };
async function loadHistory() {
  const q = new URLSearchParams({ hours: view.hours, repo: view.repo });
  past = (await (await fetch(`/api/history?${q}`)).json()).points;
}
async function reloadHistory(change) {
  setView(change);
  await loadHistory().catch(() => {});
  renderChart();
}
function renderChart(jobs = data.jobs.filter(inRepo)) {
  if ($('chart').matches(':hover') && drawn.get($('ranges')) === JSON.stringify(view.hours)) return; // hold still while it is being read
  const points = [...past, { t: data.now, queued: jobs.filter(isWaiting).length, running: jobs.filter((j) => j.status === 'running').length }];
  section($('ranges'), view.hours, () => Object.entries(RANGES).map(([hours, label]) => h('button', { type: 'button', 'data-key': hours, 'aria-pressed': String(view.hours === Number(hours)), onclick: () => reloadHistory({ hours: Number(hours) }) }, label)));
  const last = points.at(-1);
  section($('legend'), last ?? null, () => last ? [h('span', {}, h('i', { cls: 'key-queue' }), `Waiting (${last.queued} now)`), h('span', {}, h('i', { cls: 'key-run' }), `Running (${last.running} now)`)] : []);
  const width = $('chart').clientWidth;
  section($('chart'), [points, width, view.hours], () => (points.length < 2 ? h('p', { cls: 'empty' }, 'The line starts to build up while the dashboard is running.') : drawChart(points, width, $('chart').clientHeight)));
  section($('chart-table'), points, () => h('table', {}, h('thead', {}, h('tr', {}, ['Time', 'Waiting', 'Running'].map((x) => h('th', { scope: 'col' }, x)))), h('tbody', {}, [...points].reverse().map((p) => h('tr', {}, h('td', { cls: 'num' }, clock(p.t, true)), h('td', { cls: 'num' }, p.queued), h('td', { cls: 'num' }, p.running))))));
}
const clock = (t, full) => new Date(t).toLocaleString([], full || view.hours > 24 ? { weekday: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' });

function drawChart(points, W, H) {
  const pad = { l: 34, r: 10, t: 8, b: 24 };
  const end = now();
  const range = view.hours * 60 * MIN;
  const start = Math.max(end - range, Math.min(points[0].t, end - range / 6)); // no long empty stretch before the first reading
  const top = Math.max(4, ...points.map((p) => Math.max(p.queued, p.running)));
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2500, 5000].find((s) => top / s <= 4) ?? Math.ceil(top / 4);
  const max = Math.ceil(top / step) * step;
  const x = (t) => pad.l + ((t - start) / (end - start)) * (W - pad.l - pad.r);
  const y = (v) => H - pad.b - (v / max) * (H - pad.t - pad.b);
  const gap = Math.max(5 * MIN, (range / 240) * 3);
  const parts = []; // a break in the readings stays a break in the line
  points.forEach((p, i) => { if (!i || p.t - points[i - 1].t > gap) parts.push([]); parts.at(-1).push(p); });
  const path = (list, key) => list.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p[key]).toFixed(1)}`).join('');
  const ticks = Math.max(2, Math.min(6, Math.floor(W / 130)));
  const cross = h('line', { cls: 'cross', y1: pad.t, y2: H - pad.b, visibility: 'hidden' });
  const dots = ['q', 'r'].map((c) => h('circle', { cls: `dot ${c}`, r: 5, visibility: 'hidden' }));
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0, 'aria-label': `Jobs waiting and running over the last ${RANGES[view.hours]}. The table below has the numbers.` },
    Array.from({ length: max / step + 1 }, (_, i) => [h('line', { cls: 'grid', x1: pad.l, x2: W - pad.r, y1: y(i * step), y2: y(i * step) }), h('text', { x: pad.l - 8, y: y(i * step) + 4, 'text-anchor': 'end' }, i * step)]),
    Array.from({ length: ticks }, (_, i) => { const t = start + ((end - start) * i) / (ticks - 1); return h('text', { x: x(t), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === ticks - 1 ? 'end' : 'middle' }, clock(t)); }),
    parts.map((list) => [h('path', { cls: 'wash', d: `${path(list, 'queued')}L${x(list.at(-1).t)} ${y(0)}L${x(list[0].t)} ${y(0)}Z` }), h('path', { cls: 'line q', d: path(list, 'queued') }), h('path', { cls: 'line r', d: path(list, 'running') })]),
    cross, dots);
  let at = points.length - 1;
  const show = (i) => {
    at = Math.max(0, Math.min(points.length - 1, i));
    const p = points[at];
    cross.setAttribute('x1', x(p.t)); cross.setAttribute('x2', x(p.t));
    [p.queued, p.running].forEach((v, k) => { dots[k].setAttribute('cx', x(p.t)); dots[k].setAttribute('cy', y(v)); });
    for (const el of [cross, ...dots]) el.setAttribute('visibility', 'visible');
    const box = svg.getBoundingClientRect();
    showTip([h('b', {}, clock(p.t, true)), h('span', {}, h('i', { cls: 'key-queue' }), `${p.queued} waiting`), h('span', {}, h('i', { cls: 'key-run' }), `${p.running} running`)], box.left + x(p.t), box.top + 20);
  };
  const hide = () => { for (const el of [cross, ...dots]) el.setAttribute('visibility', 'hidden'); hideTip(); };
  svg.addEventListener('pointermove', (e) => {
    const t = start + ((e.clientX - svg.getBoundingClientRect().left - pad.l) / (W - pad.l - pad.r)) * (end - start);
    show(points.reduce((best, p, i) => (Math.abs(p.t - t) < Math.abs(points[best].t - t) ? i : best), 0));
  });
  svg.addEventListener('pointerleave', hide);
  svg.addEventListener('focus', () => show(at));
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); show(at + (e.key === 'ArrowLeft' ? -1 : 1)); } });
  return svg;
}

// ---------- account ----------
const post = async (path, body = {}) => {
  const res = await fetch(path, { method: 'POST', headers: { 'x-gh-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const answer = await res.json();
  if (!res.ok) throw new Error(answer.error);
  return answer;
};
const signIn = { problem: null, again: false, busy: false };
let codeShown = false;

function renderAccount() {
  const { auth, login, demo } = data;
  $('account').hidden = demo;
  $('account').textContent = auth.signedIn ? login ?? 'Signed in' : 'Sign in';
  $('account').setAttribute('aria-label', auth.signedIn ? `GitHub account${login ? `: ${login}` : ''}` : 'Sign in with GitHub');
  if (!$('sign-in').open) return;
  if (codeShown && !auth.flow && auth.signedIn) $('sign-in').close(); // GitHub confirmed the code
  else renderSignIn();
}

/** Runs one step of the sign-in and shows its problem, if any, in the window. */
async function step(path, body) {
  Object.assign(signIn, { problem: null, busy: true });
  codeShown = false;
  renderSignIn();
  try {
    data.auth = (await post(path, body)).auth;
  } catch (err) {
    signIn.problem = err instanceof TypeError ? 'The dashboard server has stopped. Start it again with npm start.' : err.message;
  }
  signIn.busy = false;
  if (path !== '/api/auth/start') await load();
  renderSignIn();
}

function renderSignIn() {
  const { auth, login } = data;
  const flow = auth.flow;
  const problem = signIn.problem ?? flow?.problem;
  const { origin } = location;
  codeShown = flow?.status === 'waiting';
  section($('sign-in-body'), [auth, login, signIn], () => {
    const alert = problem && h('p', { cls: 'banner', role: 'alert' }, problem);
    if (flow?.status === 'waiting') {
      const copy = () => navigator.clipboard?.writeText(flow.code).catch(() => {});
      return [
        h('p', {}, 'Enter this code on GitHub to finish signing in:'),
        h('div', { cls: 'code' }, flow.code),
        h('a', { cls: 'primary', href: flow.url, 'data-key': 'open', onclick: copy }, 'Copy code and open GitHub'),
        h('p', { cls: 'quiet' }, 'This window closes by itself once GitHub confirms. The code works for another ', h('span', { 'data-left': flow.expiresAt }), '.'),
        h('button', { type: 'button', 'data-key': 'cancel', onclick: () => step('/api/auth/cancel') }, 'Cancel'),
      ];
    }
    if (auth.signedIn && !signIn.again) {
      const how = { website: 'You signed in on this page. The sign-in is kept in the data folder on this computer.', environment: 'The token comes from GITHUB_TOKEN or GH_TOKEN, set where the dashboard was started.', cli: 'The dashboard is using your GitHub CLI sign-in.' }[auth.source];
      return [alert, h('p', {}, login ? ['Signed in as ', h('strong', {}, login), '. '] : null, how),
        h('div', { cls: 'row' },
          auth.source === 'website' && h('button', { type: 'button', 'data-key': 'out', onclick: () => step('/api/auth/sign-out') }, 'Sign out'),
          h('button', { type: 'button', 'data-key': 'again', onclick: () => { signIn.again = true; renderSignIn(); } }, auth.source === 'website' ? 'Sign in again' : 'Sign in with GitHub instead')),
        auth.source === 'website' && h('p', { cls: 'quiet' }, 'Signing out forgets the sign-in here. To withdraw access as well, ', h('a', { href: `${auth.webUrl}/settings/applications` }, 'revoke the app on GitHub'), '.')];
    }
    if (!auth.ready) {
      const q = new URLSearchParams({ 'oauth_application[name]': 'gh-dashboard', 'oauth_application[url]': origin, 'oauth_application[callback_url]': origin });
      const input = h('input', { type: 'text', 'aria-label': 'Client ID', placeholder: 'Client ID', autocomplete: 'off', spellcheck: 'false', 'data-key': 'client' });
      const save = () => step('/api/auth/client', { clientId: input.value });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
      return [alert, h('p', {}, 'GitHub needs to know which app is asking, so register this dashboard once. It takes about a minute.'),
        h('ol', {},
          h('li', {}, 'Open the ', h('a', { href: `${auth.webUrl}/settings/applications/new?${q}`, 'data-key': 'register' }, 'registration form'), '. The name and addresses are filled in.'),
          h('li', {}, 'Tick ', h('strong', {}, 'Enable Device Flow'), ' and choose Register application.'),
          h('li', {}, 'Copy the client ID it shows and paste it here. No client secret is needed.')),
        h('div', { cls: 'row' }, input, h('button', { type: 'button', cls: 'primary', disabled: signIn.busy, 'data-key': 'save', onclick: save }, 'Save'))];
    }
    const orgs = h('input', { type: 'checkbox', 'data-key': 'orgs' });
    return [alert,
      h('p', {}, 'GitHub will ask you to allow access to your repositories. It has no read-only choice for private ones, so the request says it can also write. The dashboard only reads.'),
      h('label', { cls: 'check' }, orgs, h('span', {}, 'Also show runners that belong to an organization. This asks for organization admin access.')),
      h('div', { cls: 'row' },
        h('button', { type: 'button', cls: 'primary', disabled: signIn.busy, 'data-key': 'start', onclick: () => step('/api/auth/start', { organizations: orgs.checked }) }, signIn.busy ? 'Getting a code' : 'Sign in with GitHub'),
        auth.ownClientId && h('button', { type: 'button', 'data-key': 'forget', onclick: () => step('/api/auth/forget-client') }, 'Use another client ID'))];
  });
  tick();
}

function openSignIn() {
  Object.assign(signIn, { problem: null, again: false });
  $('sign-in').showModal();
  renderSignIn();
}
$('account').addEventListener('click', openSignIn);
$('welcome-sign-in').addEventListener('click', openSignIn);
$('sign-in-close').addEventListener('click', () => $('sign-in').close());
// While a code is waiting, look for the answer every second instead of every five.
setInterval(async () => {
  if (!$('sign-in').open || data?.auth.flow?.status !== 'waiting') return;
  const answer = await fetch('/api/auth').then((r) => r.json()).catch(() => null);
  if (!answer || data.auth.flow?.status !== 'waiting') return;
  data.auth = answer.auth;
  renderAccount();
  if (!answer.auth.flow) await load();
}, 1000);

// ---------- alerts ----------
const fields = $('alert-form').elements;
const MINUTES = ['waitingMinutes', 'runningMinutes'];
function alertMessage(text, bad) {
  $('alert-message').hidden = !text;
  $('alert-message').textContent = text ?? '';
  $('alert-message').className = bad ? 'banner' : 'quiet';
}
$('alerts').addEventListener('click', () => {
  for (const name of ['offline', 'waiting', 'running']) fields[name].checked = data.alerts[name];
  for (const name of MINUTES) fields[name].value = data.alerts[name];
  alertMessage(data.alerts.problem, true);
  $('alert-settings').showModal();
});
$('alert-close').addEventListener('click', () => $('alert-settings').close());
$('alert-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries([...['offline', 'waiting', 'running'].map((n) => [n, fields[n].checked]), ...MINUTES.map((n) => [n, Number(fields[n].value)])]);
  try {
    data.alerts = (await post('/api/alerts', body)).alerts;
    alertMessage('Saved.');
    await load();
  } catch (err) {
    alertMessage(err.message, true);
  }
});
$('alert-test').addEventListener('click', async () => {
  try {
    await post('/api/alerts/test');
    alertMessage('Test sent. It should appear in the corner of your screen.');
  } catch (err) {
    alertMessage(err.message, true);
  }
});

// ---------- clock and loading ----------
function tick() {
  for (const el of document.querySelectorAll('[data-since]')) el.textContent = span(now() - Number(el.dataset.since));
  for (const el of document.querySelectorAll('[data-ago]')) el.textContent = `${span(now() - Number(el.dataset.ago))} ago`;
  for (const el of document.querySelectorAll('[data-age]')) el.className = `block ${ageClass(Number(el.dataset.age))}`;
  for (const el of document.querySelectorAll('[data-start]')) el.style.width = `${Math.min(100, (100 * (now() - Number(el.dataset.start))) / Number(el.dataset.typical))}%`;
  for (const el of document.querySelectorAll('[data-left]')) el.textContent = span(Number(el.dataset.left) - now());
  if (data?.updatedAt) $('freshness').textContent = `Updated ${span(now() - data.updatedAt)} ago`;
}

async function load() {
  try {
    const res = await fetch('/api/state');
    const next = await res.json();
    if (!res.ok) throw new Error(next.error);
    data = next;
    skew = data.now - Date.now();
    if (data.jobs) await loadHistory();
    render();
  } catch (err) {
    $('error').hidden = false;
    $('error').textContent = err instanceof TypeError ? 'The dashboard server has stopped. Start it again with npm start.' : err.message;
  }
}

$('repo').addEventListener('change', (e) => reloadHistory({ repo: e.target.value, limit: 100 }));
$('search').addEventListener('input', (e) => { Object.assign(view, { q: e.target.value, limit: 100 }); if (data?.jobs) { renderList(); tick(); } });
$('refresh').addEventListener('click', async (e) => {
  e.target.disabled = true;
  await post('/api/refresh').catch(() => {});
  await load();
  e.target.disabled = false;
});
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('theme').textContent = theme === 'dark' ? 'Light' : 'Dark';
  $('theme').setAttribute('aria-label', `Switch to ${theme === 'dark' ? 'light' : 'dark'} colours`);
}
let saved = null;
try { saved = localStorage.getItem('theme'); } catch { /* storage is off */ }
const prefers = matchMedia('(prefers-color-scheme: dark)');
setTheme(saved ?? (prefers.matches ? 'dark' : 'light'));
prefers.addEventListener('change', () => { if (!saved) setTheme(prefers.matches ? 'dark' : 'light'); });
$('theme').addEventListener('click', () => {
  saved = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setTheme(saved);
  try { localStorage.setItem('theme', saved); } catch { /* storage is off */ }
});
addEventListener('resize', () => data?.jobs && renderChart());
addEventListener('scroll', hideTip, { passive: true });
setInterval(tick, 1000);
(async function loop() {
  await load();
  setTimeout(loop, data?.updatedAt ? 5000 : 1500);
})();
