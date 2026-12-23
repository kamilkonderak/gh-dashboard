import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { RANGES } from './activity.mjs';
import { buildSnapshot } from './analyze.mjs';

const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/stats.js': ['stats.js', 'text/javascript; charset=utf-8'],
  '/ui.js': ['ui.js', 'text/javascript; charset=utf-8'],
  '/kpis.js': ['kpis.js', 'text/javascript; charset=utf-8'],
  '/icon.png': ['icon.png', 'image/png'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const PUBLIC = new URL('../public/', import.meta.url);
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

async function readJson(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 4096) throw new Error('Request too large');
  }
  return text ? JSON.parse(text) : {};
}

/** Issues open now, or null when not all are loaded and a count for one repo would be wrong. */
function openIssues({ issues, lastLists }, repo) {
  if (!lastLists || (issues.error && !issues.items.length)) return null;
  if (!repo) return issues.total;
  return issues.items.length < issues.total ? null : issues.items.filter((i) => i.repository.nameWithOwner === repo).length;
}

/** Serves the page and its data. The caller binds it to this computer only. */
export function createDashboard({ getCollector, auth, alerts, activity, history, demo = false, refresh }) {
  const actions = {
    '/api/refresh': () => refresh(),
    '/api/auth/client': (body) => auth.setClientId(body.clientId),
    '/api/auth/forget-client': () => auth.forgetClientId(),
    '/api/auth/start': (body) => auth.start({ organizations: body.organizations === true }),
    '/api/auth/cancel': () => auth.cancel(),
    '/api/auth/sign-out': () => auth.signOut(),
    '/api/alerts': (body) => alerts.update(body),
    '/api/alerts/test': () => alerts.test(),
  };
  return createServer(async (req, res) => {
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { ...HEADERS, 'content-type': type });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
      // Private repo data is on show here, so refuse other sites that point their own name at this address.
      const host = (req.headers.host ?? '').replace(/:\d+$/, '');
      if (host !== 'localhost' && host !== '127.0.0.1') return send(403, { error: 'Open the dashboard at http://localhost' });
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && Object.hasOwn(actions, url.pathname)) {
        // Only this page can set the header, so other sites cannot sign anyone in or out.
        if (req.headers['x-gh-dashboard'] !== '1') return send(403, { error: 'Missing header' });
        if (demo && url.pathname !== '/api/refresh') return send(400, { error: 'This is off in the demo' });
        const body = await readJson(req);
        try {
          await actions[url.pathname](body);
        } catch (err) {
          return send(400, { error: err.message });
        }
        return send(200, { auth: auth.view(), alerts: alerts.view() });
      }
      if (req.method !== 'GET') return send(405, { error: 'Method not allowed' });
      const collector = getCollector();
      if (url.pathname === '/api/auth') return send(200, { auth: auth.view() });
      if (url.pathname === '/api/state') return send(200, { demo, now: Date.now(), auth: auth.view(), alerts: alerts.view(), ...(collector ? buildSnapshot(collector, Date.now(), alerts.settings) : {}) });
      if (url.pathname === '/api/history') {
        const hours = Math.min(168, Math.max(1, Number(url.searchParams.get('hours')) || 6));
        return send(200, { hours, points: !collector ? [] : history.series({ hours, login: collector.login, repo: url.searchParams.get('repo') || null }) });
      }
      if (url.pathname === '/api/activity') {
        const days = Number(url.searchParams.get('days'));
        const repo = url.searchParams.get('repo') ?? '';
        const report = collector && activity.report({ login: collector.login, config: collector.config, days: Object.hasOwn(RANGES, days) ? days : 30, repo, open: openIssues(collector, repo) });
        return send(200, { report: report || null, error: activity.error });
      }
      const file = Object.hasOwn(FILES, url.pathname) ? FILES[url.pathname] : null;
      if (!file) return send(404, { error: 'Not found' });
      return send(200, await readFile(new URL(file[0], PUBLIC)), file[1]);
    } catch (err) {
      return send(500, { error: err.message });
    }
  });
}
