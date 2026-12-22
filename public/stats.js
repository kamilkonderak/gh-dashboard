import { $, h, hideTip, plural, section, short, showTip, span } from './ui.js';

/** In the order GitHub shows them, after the overview. Actions is drawn by app.js, the rest here. */
export const PAGES = { projects: 'Projects', code: 'Code', issues: 'Issues', pulls: 'Pull requests', actions: 'Actions' };
const PERIODS = { 7: '7 days', 30: '30 days', 91: '3 months' };
const SERIES = {
  created: ['Created', 'in'], resolved: ['Resolved', 'done'], opened: ['Opened', 'in'], merged: ['Merged', 'done'], added: ['Added', 'done'], removed: ['Removed', 'gone'],
};
const num = (n) => n.toLocaleString('en');
const compact = (n) => (Math.abs(n) >= 10_000 ? `${(n / 1000).toLocaleString('en', { maximumFractionDigits: Math.abs(n) < 100_000 ? 1 : 0 })}K` : num(n));
const signed = (n) => (n > 0 ? `+${num(n)}` : n < 0 ? `−${num(-n)}` : '0');
const day = (t, options) => new Date(t).toLocaleDateString('en-GB', options);

/** The pages about finished work. `getData` gives the live state, for what is open right now. */
export function createStats({ view, setView, getData }) {
  let report = null;
  let problem = null;
  let asked = 0;
  let loadedAt = 0;
  let sort = { key: 'merged', down: true };

  async function load() {
    const turn = ++asked;
    try {
      const res = await fetch(`/api/activity?${new URLSearchParams({ days: view.days, repo: view.repo })}`);
      const answer = await res.json();
      if (turn !== asked) return; // a newer choice is on its way
      report = answer.report && { ...answer.report, repo: view.repo };
      problem = answer.error;
      loadedAt = Date.now();
    } catch {
      return; // the page itself reports a stopped server
    }
    render();
  }

  /** Called every few seconds: quick while the first reading is under way, else twice a minute. */
  const refresh = () => (!report?.complete || Date.now() - loadedAt > 30_000 ? load() : null);

  const openCount = (list, repo) => {
    const { items, total } = getData()[list];
    const n = repo ? items.filter((i) => i.repo === repo).length : total;
    return repo && items.length < total ? null : n; // not all of them are loaded, so a count per project would be wrong
  };

  function render() {
    if (view.page === 'actions' || $('stats').hidden) return; // charts need their real size
    section($('stats-ranges'), view.days, () => Object.entries(PERIODS).map(([d, label]) => h('button', { type: 'button', 'data-key': d, 'aria-pressed': String(view.days === Number(d)), onclick: () => setView({ days: Number(d) }) }, label)));
    document.title = `${PAGES[view.page]}, gh-dashboard`;
    const ready = report && report.days === view.days && report.repo === view.repo;
    const note = problem ? `Statistics could not be updated: ${problem} The dashboard keeps trying.`
      : ready && !report.complete ? `Still reading older activity from GitHub. Complete back to ${day(report.since, { day: 'numeric', month: 'long' })}, so these numbers will grow.` : null;
    $('stats-note').hidden = !note;
    $('stats-note').textContent = note ?? '';
    if (!ready) {
      if (!report) {
        $('stats-title').textContent = 'Reading your statistics';
        $('stats-text').textContent = 'The first time, this looks through three months of issues and pull requests.';
      }
      return;
    }
    const r = report;
    const where = `${view.repo ? `${short(view.repo)}, ` : ''}last ${PERIODS[r.days]}`;
    let title;
    let text;
    let body;
    switch (view.page) {
      case 'projects': [title, text, body] = projects(r); break;
      case 'issues': [title, text, body] = issues(r); break;
      case 'pulls': [title, text, body] = pulls(r); break;
      case 'code': [title, text, body] = code(r); break;
      default: return;
    }
    $('stats-title').textContent = title;
    $('stats-text').textContent = `${where[0].toUpperCase()}${where.slice(1)}. ${text}`;
    const { now, ...facts } = r;
    if ($('stats-body').matches(':hover') && !$('tip').hidden) return; // hold still while a bar is being read
    section($('stats-body'), [view.page, facts, sort, $('stats-body').clientWidth, getData().issues.total, getData().pulls.total], body);
    for (const el of document.querySelectorAll('#stats .bars')) if (!el.firstChild && el.clientWidth) el.append(drawBars(r, el.dataset.series.split(' '), el.clientWidth, el.clientHeight));
  }

  // ---------- pages ----------
  function projects(r) {
    const t = r.total;
    const rows = r.repos.map((p) => ({ ...p, issues: openCount('issues', p.repo), pulls: openCount('pulls', p.repo) }));
    return [view.repo ? short(view.repo) : `${plural(r.repos.length, 'project')} with activity`,
      `${plural(t.merged, 'pull request')} merged, ${plural(t.resolved, 'issue')} resolved, ${signed(t.added - t.removed)} lines of code.`,
      () => [
        h('div', { cls: 'trio' }, chart('Issues', ['created', 'resolved']), chart('Pull requests', ['opened', 'merged']), chart('Lines of code', ['added', 'removed'])),
        panel(view.repo ? 'This project' : 'Projects', rows.length ? projectTable(rows) : h('p', { cls: 'empty' }, 'Nothing was created, resolved or merged in this period.')),
      ]];
  }

  function issues(r) {
    const t = r.total;
    const open = openCount('issues', view.repo);
    return [`${plural(t.resolved, 'issue')} resolved, ${num(t.created)} created`,
      open === null ? '' : `${plural(open, 'issue is', 'issues are')} open now.`,
      () => [
        facts([['Created', num(t.created), change('created')], ['Resolved', num(t.resolved), change('resolved')],
          ['Closed without a fix', num(t.dropped), 'not planned or duplicate'], ['Typical time to resolve', r.timeToResolve === null ? 'None yet' : span(r.timeToResolve), 'half were faster']]),
        chart('Created and resolved', ['created', 'resolved'], true),
        panel('Latest resolved issues', itemTable(r.resolved, t.resolved, [['Resolved', (i) => ago(i.closed)], ['Took', (i) => span(i.closed - i.created)]], 'No issues were resolved in this period.')),
        panel('Latest created issues', itemTable(r.created, t.created, [['Created', (i) => ago(i.created)], ['State', (i) => (!i.closed ? 'Open' : i.dropped ? 'Closed without a fix' : 'Resolved')]], 'No issues were created in this period.')),
      ]];
  }

  function pulls(r) {
    const t = r.total;
    const open = openCount('pulls', view.repo);
    return [`${plural(t.merged, 'pull request')} merged, ${num(t.opened)} opened`,
      open === null ? '' : `${plural(open, 'pull request is', 'pull requests are')} open now.`,
      () => [
        facts([['Opened', num(t.opened), change('opened')], ['Merged', num(t.merged), change('merged')], ['Closed without merging', num(t.rejected), change('rejected')],
          ['Typical time to merge', r.timeToMerge === null ? 'None yet' : span(r.timeToMerge), 'half were faster']]),
        chart('Opened and merged', ['opened', 'merged'], true),
        panel('Latest merged pull requests', itemTable(r.merged, t.merged, [['Lines', lines], ['Merged', (p) => ago(p.merged)], ['Took', (p) => span(p.merged - p.created)]], 'No pull requests were merged in this period.')),
      ]];
  }

  function code(r) {
    const t = r.total;
    return [`${num(t.added)} lines added, ${num(t.removed)} removed`,
      'Counted from merged pull requests, so commits pushed straight to a branch are not included.',
      () => [
        facts([['Added', num(t.added), change('added')], ['Removed', num(t.removed), change('removed')], ['Difference', signed(t.added - t.removed), 'added minus removed'],
          ['Per pull request', t.merged ? num(Math.round((t.added + t.removed) / t.merged)) : '0', `lines changed on average, over ${num(t.merged)}`]]),
        chart('Lines added and removed', ['added', 'removed'], true),
        panel('Largest merged pull requests', itemTable(r.largest, r.largest.length, [['Lines', lines], ['Files', (p) => num(p.files)], ['Merged', (p) => ago(p.merged)]], 'No pull requests were merged in this period.')),
      ]];
  }

  // ---------- pieces ----------
  const panel = (title, ...content) => h('section', { cls: 'panel' }, h('div', { cls: 'panel-head' }, h('h2', {}, title)), content);
  const ago = (t) => h('span', { 'data-ago': t }, `${span(Date.now() - t)} ago`);
  const lines = (p) => `+${num(p.added)} −${num(p.removed)}`;
  const facts = (list) => h('section', { cls: 'panel' }, h('dl', { cls: 'facts' }, list.map(([name, value, detail]) => h('div', {}, h('dt', {}, name), h('dd', {}, value), detail && h('dd', { cls: 'quiet' }, detail)))));
  function change(key) {
    const p = report.previous;
    if (!p) return null;
    const d = report.total[key] - p[key];
    return d ? `${num(Math.abs(d))} ${d > 0 ? 'more' : 'fewer'} than the ${PERIODS[report.days]} before` : `same as the ${PERIODS[report.days]} before`;
  }

  function chart(title, series, table = false) {
    const r = report;
    return h('section', { cls: 'panel' },
      h('div', { cls: 'panel-head' }, h('h2', {}, title), h('div', { cls: 'legend' }, series.map((s) => h('span', {}, h('i', { cls: `key key-${SERIES[s][1]}` }), `${SERIES[s][0]} (${compact(r.total[s])})`)))),
      h('div', { cls: 'bars', 'data-series': series.join(' ') }),
      table && h('details', {}, h('summary', {}, 'Show as a table'), h('div', { cls: 'scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, [r.size > 1 ? 'Week from' : 'Day', ...series.map((s) => SERIES[s][0])].map((x, i) => h('th', { scope: 'col', cls: i ? 'end' : null }, x)))),
        h('tbody', {}, [...r.buckets].reverse().map((b) => h('tr', {}, h('td', {}, day(b.start, { weekday: 'short', day: 'numeric', month: 'short' })), series.map((s) => h('td', { cls: 'num end' }, num(b[s]))))))))));
  }

  function projectTable(rows) {
    const columns = [['repo', 'Project'], ['created', 'Issues created'], ['resolved', 'Issues resolved'], ['issues', 'Issues open'], ['merged', 'Pull requests merged'], ['pulls', 'Pull requests open'], ['added', 'Lines added'], ['removed', 'Lines removed'], ['last', 'Last activity']];
    const value = (row) => (sort.key === 'repo' ? row.repo.toLowerCase() : row[sort.key] ?? -1);
    rows.sort((a, b) => (value(a) < value(b) ? -1 : value(a) > value(b) ? 1 : 0) * (sort.down ? -1 : 1) || a.repo.localeCompare(b.repo));
    return h('div', { cls: 'wide' }, h('table', {},
      h('thead', {}, h('tr', {}, columns.map(([key, label], i) => h('th', { scope: 'col', cls: i ? 'end' : null, 'aria-sort': sort.key === key ? (sort.down ? 'descending' : 'ascending') : null },
        h('button', { type: 'button', 'data-key': `sort-${key}`, onclick: () => { sort = { key, down: sort.key === key ? !sort.down : key !== 'repo' }; render(); } }, label))))),
      h('tbody', {}, rows.map((p) => h('tr', {},
        h('td', {}, view.repo ? h('strong', {}, p.repo) : h('button', { type: 'button', cls: 'link', 'data-key': `project-${p.repo}`, title: 'Show only this project', onclick: () => setView({ repo: p.repo }) }, p.repo)),
        ['created', 'resolved', 'issues', 'merged', 'pulls', 'added', 'removed'].map((k) => h('td', { cls: 'num end' }, p[k] === null ? 'Not known' : num(p[k]))),
        h('td', { cls: 'num end' }, ago(p.last)))))));
  }

  function itemTable(items, total, columns, empty) {
    if (!items.length) return h('p', { cls: 'empty' }, empty);
    const shown = items.slice(0, 30);
    return [h('div', { cls: 'wide' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Title'), !view.repo && h('th', { scope: 'col' }, 'Project'), columns.map(([name]) => h('th', { scope: 'col', cls: 'end' }, name)))),
      h('tbody', {}, shown.map((i) => h('tr', {},
        h('td', { cls: 'title' }, h('a', { cls: 'main', href: i.url, 'data-key': i.url }, i.title), h('div', { cls: 'quiet' }, `#${i.number} by ${i.by}`)),
        !view.repo && h('td', {}, short(i.repo)), columns.map(([, cell]) => h('td', { cls: 'num end' }, cell(i)))))))),
    total > shown.length && h('p', { cls: 'quiet' }, `Showing ${shown.length} of ${num(total)}.`)];
  }

  return { load, refresh, render, names: () => report?.names ?? [] };
}

/** Two bars per day or week. Lines removed point down from the same zero line. */
function drawBars(r, [a, b], W, H) {
  const mirrored = b === 'removed';
  const pad = { l: 46, r: 4, t: 8, b: 24 };
  const { buckets } = r;
  const highest = Math.max(4, ...buckets.map((x) => (mirrored ? x[a] : Math.max(x[a], x[b]))));
  const lowest = mirrored ? Math.max(0, ...buckets.map((x) => x[b])) : 0;
  const rough = (highest + lowest) / 4;
  const ten = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].find((m) => m * ten >= rough) * ten);
  const up = Math.ceil(highest / step);
  const down = Math.ceil(lowest / step);
  const y = (v) => pad.t + ((up * step - v) / ((up + down) * step)) * (H - pad.t - pad.b);
  const slot = (W - pad.l - pad.r) / buckets.length;
  const pair = mirrored ? 1 : 2;
  const width = Math.max(1, Math.min(24, (slot * 0.76 - (pair - 1) * 2) / pair));
  const bar = (x, v, cls) => {
    if (!v) return null;
    const zero = y(0);
    const end = Math.abs(y(v) - zero) < 1.5 ? zero - Math.sign(v) * 1.5 : y(v); // a small number is still a visible bar
    const k = Math.min(4, width / 2, Math.abs(zero - end)) * Math.sign(v);
    const s = Math.abs(k);
    return h('path', { cls: `bar-${cls}`, d: `M${x} ${zero}V${end + k}Q${x} ${end} ${x + s} ${end}H${x + width - s}Q${x + width} ${end} ${x + width} ${end + k}V${zero}Z` });
  };
  const label = (t, full) => day(t, full ? { weekday: 'long', day: 'numeric', month: 'long' } : r.days === 7 ? { weekday: 'short', day: 'numeric' } : { day: 'numeric', month: 'short' });
  const every = Math.ceil(buckets.length / Math.max(2, Math.floor((W - pad.l) / 64)));
  const middle = (i) => pad.l + slot * (i + 0.5);
  const hits = buckets.map((_, i) => h('rect', { cls: 'hit', x: pad.l + slot * i, y: pad.t, width: slot, height: H - pad.t - pad.b }));
  const [nameA, nameB] = [a, b].map((s) => SERIES[s][0]);
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0, 'aria-label': `${nameA} and ${nameB.toLowerCase()} per ${r.size > 1 ? 'week' : 'day'} over the last ${PERIODS[r.days]}. In total ${num(r.total[a])} and ${num(r.total[b])}.` },
    hits,
    Array.from({ length: up + down + 1 }, (_, i) => (i - down) * step).map((v) => [h('line', { cls: v ? 'grid' : 'base', x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }), h('text', { x: pad.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, compact(Math.abs(v)))]),
    buckets.map((x, i) => (mirrored ? [bar(middle(i) - width / 2, x[a], SERIES[a][1]), bar(middle(i) - width / 2, -x[b], SERIES[b][1])]
      : [bar(middle(i) - width - 1, x[a], SERIES[a][1]), bar(middle(i) + 1, x[b], SERIES[b][1])])),
    buckets.map((x, i) => ((buckets.length - 1 - i) % every ? null : h('text', { x: middle(i), y: H - 6, 'text-anchor': 'middle' }, label(x.start)))));
  let at = buckets.length - 1;
  const show = (i) => {
    hits[at].classList.remove('on');
    at = Math.max(0, Math.min(buckets.length - 1, i));
    hits[at].classList.add('on');
    const box = svg.getBoundingClientRect();
    const x = buckets[at];
    const last = at === buckets.length - 1;
    showTip([h('b', {}, r.size > 1 ? `Week from ${day(x.start, { day: 'numeric', month: 'long' })}` : label(x.start, true), last ? ', so far' : ''),
      [a, b].map((s) => h('span', {}, h('i', { cls: `key key-${SERIES[s][1]}` }), `${num(x[s])} ${SERIES[s][0].toLowerCase()}`))].flat(), box.left + middle(at), box.top + 14);
  };
  const hide = () => { hits[at].classList.remove('on'); hideTip(); };
  svg.addEventListener('pointermove', (e) => {
    const i = Math.floor((e.clientX - svg.getBoundingClientRect().left - pad.l) / slot);
    if (i >= 0 && i < buckets.length) show(i); else hide();
  });
  svg.addEventListener('pointerleave', hide);
  svg.addEventListener('focus', () => show(at));
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); show(at + (e.key === 'ArrowLeft' ? -1 : 1)); } });
  return svg;
}
