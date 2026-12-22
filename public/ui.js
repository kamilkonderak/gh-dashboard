export const $ = (id) => document.getElementById(id);
export const MIN = 60_000;
export const SVG = 'http://www.w3.org/2000/svg';

/** Builds elements with text nodes only: names from GitHub never become markup. */
export function h(tag, props = {}, ...kids) {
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

export const ICONS = {
  critical: 'M8 1.5 15 14H1ZM8 6v4M8 11.8v.4', warning: 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM8 4.5v4.2M8 11v.4',
  info: 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM8 4.5V8l2.5 2', good: 'M2.5 8.5 6.5 12.5 13.5 4', running: 'M4.5 2.5 13 8 4.5 13.5Z',
};
export const icon = (name) => h('svg', { cls: 'icon', viewBox: '0 0 16 16', 'aria-hidden': 'true' },
  h('path', { d: ICONS[name], fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));

export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
export function span(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const hours = Math.floor(m / 60);
  if (hours < 48) return m % 60 ? `${hours} h ${m % 60} min` : `${hours} h`;
  return `${Math.floor(hours / 24)} days`;
}
export const roughly = (ms) => span(Math.max(1, Math.round(ms / MIN)) * MIN);
export const short = (repo) => repo.split('/')[1];

/** Redraws a section only when what it shows changed, and keeps keyboard focus in place. */
export const drawn = new Map();
export function section(el, signature, build) {
  const sig = JSON.stringify(signature);
  if (drawn.get(el) === sig) return;
  drawn.set(el, sig);
  const focus = el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  el.replaceChildren(...[build()].flat(Infinity).filter(Boolean));
  if (focus) el.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  hideTip();
}

// ---------- tooltips ----------
export function showTip(content, x, y) {
  const tip = $('tip');
  tip.replaceChildren(...content);
  tip.hidden = false;
  const { width, height } = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, x - width / 2))}px`;
  tip.style.top = `${y - height - 10 < 8 ? y + 26 : y - height - 10}px`;
}
export function hideTip() { $('tip').hidden = true; }
export function withTip(el, build) {
  const show = () => {
    const box = el.getBoundingClientRect();
    showTip(build(), box.left + box.width / 2, box.top);
  };
  el.addEventListener('pointerenter', show);
  el.addEventListener('focus', show);
  el.addEventListener('pointerleave', hideTip);
  el.addEventListener('blur', hideTip);
}
