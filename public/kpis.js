import { PERIODS, barLabel, compact, day, h, num, plural, roundStep, scrub, showTip, span } from './ui.js';

const rate = (n) => (n >= 100 ? num(Math.round(n)) : n >= 10 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : n ? n.toFixed(2) : '0');
const percent = (n) => `${Math.round(n * 100)}%`;
const TRIES = ['First try', 'Second try', 'Third try', 'Later'];
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** The figures with a small chart each. `better` says which direction is good. */
const CARDS = [
  { key: 'resolvedPerHour', title: 'Issues resolved per hour', format: rate, bars: true, better: 'up', detail: (k) => `${rate(k.resolvedPerHour * 24)} a day` },
  { key: 'mergedPerHour', title: 'Pull requests merged per hour', format: rate, bars: true, better: 'up', detail: (k) => `${rate(k.mergedPerHour * 24)} a day` },
  { key: 'firstTry', title: 'Merged at the first try', format: percent, top: 1, better: 'up', detail: (k) => `${num(k.tries[0])} of ${num(k.tries.reduce((a, b) => a + b))} with checks` },
  { key: 'keepUp', title: 'Issues resolved for every one created', format: (n) => n.toFixed(2), axis: (n) => String(n), better: 'up', detail: (k) => (k.keepUp >= 1 ? 'the backlog is shrinking' : 'the backlog is growing') },
  { key: 'timeToMerge', title: 'Time to merge a pull request', format: span, time: true, better: 'down', detail: () => 'half were faster' },
  { key: 'timeToResolve', title: 'Time to resolve an issue', format: span, time: true, better: 'down', detail: () => 'half were faster' },
  { key: 'open', title: 'Open issues', format: num, whole: true, better: 'down', compare: false, detail: (k, r) => backlog(r) },
  { key: 'size', title: 'Size of a pull request', format: (n) => `${compact(Math.round(n))} lines`, axis: (n) => compact(Math.round(n)), whole: true, better: 'down', detail: () => 'half were smaller' },
  { key: 'linesPerHour', title: 'Lines changed per hour', format: rate, bars: true, better: 'up', detail: (k) => `${compact(Math.round(k.linesPerHour * 24))} a day` },
];

function backlog({ kpi: { buckets }, days }) {
  const first = buckets[0].open;
  const change = buckets.at(-1).open - first;
  return change ? `${num(Math.abs(change))} ${change > 0 ? 'more' : 'fewer'} than ${PERIODS[days]} ago` : `same as ${PERIODS[days]} ago`;
}

export function kpiPage(r, { panel, facts }) {
  const { total: t, previous, records, heat } = r.kpi;
  const known = t.tries.reduce((a, b) => a + b);
  const title = `${rate(t.resolvedPerHour)} ${t.resolvedPerHour === 1 ? 'issue' : 'issues'} resolved per hour`;
  const text = known ? `${percent(t.firstTry)} of pull requests were merged at the first try.` : 'Rates count every hour, day and night.';
  return [title, text, () => [
    h('div', { cls: 'kpis' }, CARDS.map((c) => card(c, r, t, previous))),
    panel('Tries before a merge', known ? [
      h('p', { cls: 'quiet' }, 'A try is a push whose checks finished. Each push with failed checks adds one. Checks that a newer push cancelled do not count.'),
      h('div', { cls: 'legend' }, TRIES.map((name, i) => h('span', {}, h('i', { cls: `key try${i + 1}` }), `${name} (${num(t.tries[i])})`))),
      chartBox('bars', (W, H) => drawTries(r, W, H)),
    ] : h('p', { cls: 'empty' }, 'No merged pull request with checks in this period.')),
    panel('When work gets finished', h('p', { cls: 'quiet' }, 'Merged pull requests and resolved issues, by weekday and hour.'), chartBox('bars heat', (W, H) => drawHeat(heat, W, H))),
    h('h2', { cls: 'apart' }, 'Records of this period'),
    facts([
      ['Busiest hour', records.hour ? `${num(records.hour.n)} done` : 'None yet', records.hour && `${day(records.hour.t, { weekday: 'short', day: 'numeric', month: 'short' })}, ${new Date(records.hour.t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`],
      ['Busiest day', records.day ? `${num(records.day.n)} done` : 'None yet', records.day && day(records.day.t, { weekday: 'long', day: 'numeric', month: 'long' })],
      ['Longest streak', plural(records.streak, 'day'), 'with something finished every day'],
      ['Fastest merge', records.fastest ? span(records.fastest.took) : 'None yet', records.fastest && h('a', { href: records.fastest.url }, records.fastest.title)],
    ]),
  ]];
}

const chartBox = (cls, draw) => Object.assign(h('div', { cls }), { draw });

function card(c, r, total, previous) {
  const value = total[c.key];
  const nothing = value === null;
  const before = c.compare === false ? null : previous?.[c.key] ?? null;
  const heading = `kpi-${c.key}`;
  return h('section', { cls: 'panel kpi', 'aria-labelledby': heading },
    h('h2', { id: heading }, c.title),
    h('p', { cls: 'figure' }, nothing ? 'Not known' : c.format(value)),
    h('p', { cls: 'quiet' }, nothing ? (c.key === 'open' ? 'not all issues are loaded' : 'nothing to measure in this period') : c.detail(total, r)),
    !nothing && before !== null && change(c, value, before, r.days),
    !nothing && chartBox('bars small', (W, H) => drawTrend(c, r, W, H)));
}

function change(c, value, before, days) {
  const than = `than the ${PERIODS[days]} before`;
  let text;
  if (c.key === 'firstTry') {
    const points = Math.round(value * 100) - Math.round(before * 100);
    if (!points) return h('p', { cls: 'trend' }, `Same as the ${PERIODS[days]} before`);
    text = `${plural(Math.abs(points), 'point')} ${points > 0 ? 'higher' : 'lower'} ${than}`;
  } else {
    if (!before) return null;
    const share = Math.round((value / before - 1) * 100);
    if (!share) return h('p', { cls: 'trend' }, `Same as the ${PERIODS[days]} before`);
    text = share > 200 ? `${(value / before).toFixed(1)} times the ${PERIODS[days]} before` : `${Math.abs(share)}% ${share > 0 ? 'more' : 'less'} ${than}`;
  }
  const good = (value > before) === (c.better === 'up');
  return h('p', { cls: `trend ${good ? 'better' : 'worse'}` }, h('span', { 'aria-hidden': 'true' }, value > before ? '▲ ' : '▼ '), text);
}

/** Hours and minutes make better grid lines than round numbers of milliseconds. */
const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 7200, 14400, 43200].map((m) => m * 60_000);

function drawTrend(c, r, W, H) {
  const { buckets } = r.kpi;
  const values = buckets.map((b) => b[c.key]);
  const highest = c.top ?? Math.max(...values.filter((v) => v !== null), 0);
  const step = c.top ? c.top / 2 : c.time ? TIME_STEPS.find((s) => highest / s <= 2.2) ?? TIME_STEPS.at(-1) : Math.max(c.whole ? 1 : 0, highest ? roundStep(highest, 2) : 1);
  const lines = Math.max(1, Math.ceil(highest / step - 0.001));
  const axis = c.axis ?? (c.format === rate ? (n) => num(Number(n.toPrecision(2))) : c.format);
  const labels = Array.from({ length: lines + 1 }, (_, i) => (i ? axis(i * step) : '0'));
  const pad = { l: Math.max(...labels.map((l) => l.length)) * 6.6 + 12, r: 6, t: 8, b: 22 };
  const slot = (W - pad.l - pad.r) / buckets.length;
  const x = (i) => pad.l + slot * (i + 0.5);
  const y = (v) => H - pad.b - (v / (lines * step)) * (H - pad.t - pad.b);
  const marks = [];
  if (c.bars) {
    const width = Math.max(1.5, Math.min(24, slot * 0.7));
    values.forEach((v, i) => { if (v) marks.push(column(x(i) - width / 2, y(0), Math.min(y(v), y(0) - 1.5), width, 'bar-done')); });
  } else {
    const parts = [[]]; // a gap where nothing could be measured
    values.forEach((v, i) => { if (v === null) parts.push([]); else parts.at(-1).push([x(i), y(v)]); });
    for (const part of parts.filter((p) => p.length)) {
      if (part.length > 1) marks.push(h('path', { cls: 'line r', d: part.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`).join('') }));
      else marks.push(h('circle', { cls: 'dot r', cx: part[0][0], cy: part[0][1], r: 3.5 }));
    }
  }
  const cross = h('line', { cls: 'cross', y1: pad.t, y2: H - pad.b, visibility: 'hidden' });
  const dot = h('circle', { cls: 'dot r', r: 5, visibility: 'hidden' });
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0, 'aria-label': `${c.title} per ${r.unit} over the last ${PERIODS[r.days]}.` },
    labels.map((l, i) => [h('line', { cls: i ? 'grid' : 'base', x1: pad.l, x2: W - pad.r, y1: y(i * step), y2: y(i * step) }), h('text', { x: pad.l - 7, y: y(i * step) + 4, 'text-anchor': 'end' }, l)]),
    h('text', { x: pad.l, y: H - 5 }, barLabel(r, buckets[0].start)), h('text', { x: W - pad.r, y: H - 5, 'text-anchor': 'end' }, barLabel(r, buckets.at(-1).start)),
    cross, marks, dot);
  scrub(svg, {
    count: buckets.length,
    at: (px) => Math.max(0, Math.min(buckets.length - 1, Math.floor((px - pad.l) / slot))),
    show: (i) => {
      const v = values[i];
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i));
      cross.setAttribute('visibility', 'visible');
      dot.setAttribute('visibility', v === null || c.bars ? 'hidden' : 'visible');
      if (v !== null) { dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(v)); }
      const box = svg.getBoundingClientRect();
      showTip([h('b', {}, barLabel(r, buckets[i].start, true), i === buckets.length - 1 ? ', so far' : ''), h('span', {}, v === null ? 'Nothing to measure' : c.format(v))], box.left + x(i), box.top + 6);
    },
    clear: () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); },
  });
  return svg;
}

/** A bar with a rounded end, standing on `zero`. */
function column(x, zero, end, width, cls, round = true) {
  const k = round ? Math.min(4, width / 2, zero - end) : 0;
  return h('path', { cls, d: `M${x} ${zero}V${end + k}Q${x} ${end} ${x + k} ${end}H${x + width - k}Q${x + width} ${end} ${x + width} ${end + k}V${zero}Z` });
}

function drawTries(r, W, H) {
  const { buckets } = r.kpi;
  const sums = buckets.map((b) => b.tries.reduce((a, n) => a + n));
  const highest = Math.max(4, ...sums);
  const step = Math.max(1, roundStep(highest));
  const lines = Math.ceil(highest / step);
  const pad = { l: 40, r: 4, t: 8, b: 24 };
  const slot = (W - pad.l - pad.r) / buckets.length;
  const width = Math.max(2, Math.min(28, slot * 0.72));
  const middle = (i) => pad.l + slot * (i + 0.5);
  const y = (v) => H - pad.b - (v / (lines * step)) * (H - pad.t - pad.b);
  const every = Math.ceil(buckets.length / Math.max(2, Math.floor((W - pad.l) / 64)));
  const hits = buckets.map((_, i) => h('rect', { cls: 'hit', x: pad.l + slot * i, y: pad.t, width: slot, height: H - pad.t - pad.b }));
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0, 'aria-label': `Pull requests merged per ${r.unit}, by the number of tries they took.` },
    hits,
    Array.from({ length: lines + 1 }, (_, i) => [h('line', { cls: i ? 'grid' : 'base', x1: pad.l, x2: W - pad.r, y1: y(i * step), y2: y(i * step) }), h('text', { x: pad.l - 8, y: y(i * step) + 4, 'text-anchor': 'end' }, compact(i * step))]),
    buckets.map((b, i) => {
      let base = 0;
      const last = b.tries.findLastIndex((n) => n > 0);
      return b.tries.map((n, k) => {
        if (!n) return null;
        const bottom = y(base) - (base ? 2 : 0); // a thin gap between the parts
        base += n;
        return bottom - y(base) > 0.5 ? column(middle(i) - width / 2, bottom, y(base), width, `try${k + 1}`, k === last) : null;
      });
    }),
    buckets.map((b, i) => ((buckets.length - 1 - i) % every ? null : h('text', { x: middle(i), y: H - 6, 'text-anchor': 'middle' }, barLabel(r, b.start)))));
  scrub(svg, {
    count: buckets.length,
    at: (px) => Math.floor((px - pad.l) / slot),
    show: (i) => {
      for (const hit of hits) hit.classList.toggle('on', hit === hits[i]);
      const b = buckets[i];
      const box = svg.getBoundingClientRect();
      showTip([h('b', {}, barLabel(r, b.start, true), i === buckets.length - 1 ? ', so far' : ''), ...TRIES.map((name, k) => h('span', {}, h('i', { cls: `key try${k + 1}` }), `${num(b.tries[k])} ${name.toLowerCase()}`)),
        ...(b.firstTry === null ? [] : [h('span', {}, `${percent(b.firstTry)} at the first try`)])], box.left + middle(i), box.top + 14);
    },
    clear: () => { for (const hit of hits) hit.classList.remove('on'); },
  });
  return svg;
}

function drawHeat(heat, W, H) {
  const pad = { l: 34, t: 2, b: 20 };
  const w = (W - pad.l) / 24;
  const height = (H - pad.t - pad.b) / 7;
  const most = Math.max(1, ...heat.flat());
  const cells = heat.flatMap((row, d) => row.map((n, hour) => h('rect', {
    cls: n ? 'cell' : 'cell none', x: pad.l + hour * w + 1, y: pad.t + d * height + 1, width: Math.max(1, w - 2), height: Math.max(1, height - 2), rx: 2, 'fill-opacity': n ? (0.18 + 0.82 * (n / most)).toFixed(2) : null,
  })));
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0, 'aria-label': 'Finished work by weekday and hour. Use the arrow keys to read each hour.' }, cells,
    WEEK.map((name, d) => h('text', { x: pad.l - 7, y: pad.t + (d + 0.5) * height + 4, 'text-anchor': 'end' }, name)),
    [0, 6, 12, 18].map((hour) => h('text', { x: pad.l + hour * w + 1, y: H - 4 }, `${String(hour).padStart(2, '0')}:00`)));
  scrub(svg, {
    count: 7 * 24,
    at: (px, py) => {
      const hour = Math.floor((px - pad.l) / w);
      const d = Math.floor((py - pad.t) / height);
      return hour < 0 || hour > 23 || d < 0 || d > 6 ? null : d * 24 + hour;
    },
    show: (i) => {
      for (const cell of cells) cell.classList.toggle('on', cell === cells[i]);
      const [d, hour] = [Math.floor(i / 24), i % 24];
      const box = svg.getBoundingClientRect();
      showTip([h('b', {}, `${WEEK[d]} ${String(hour).padStart(2, '0')}:00`), h('span', {}, `${num(heat[d][hour])} finished`)], box.left + pad.l + (hour + 0.5) * w, box.top + pad.t + d * height);
    },
    clear: () => { for (const cell of cells) cell.classList.remove('on'); },
  });
  return svg;
}
