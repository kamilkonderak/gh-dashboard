import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { buildSnapshot } from './analyze.mjs';

const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const PUBLIC = new URL('../public/', import.meta.url);
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/** Serves the page and its data. The caller binds it to this computer only. */
export function createDashboard({ collector, history, demo = false, refresh }) {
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
      if (req.method === 'POST' && url.pathname === '/api/refresh') {
        // Only this page can set the header, so other sites cannot trigger polling.
        if (req.headers['x-gh-dashboard'] !== '1') return send(403, { error: 'Missing header' });
        await refresh();
        return send(200, { ok: true });
      }
      if (req.method !== 'GET') return send(405, { error: 'Method not allowed' });
      if (url.pathname === '/api/state') return send(200, { demo, ...buildSnapshot(collector) });
      if (url.pathname === '/api/history') {
        const hours = Math.min(168, Math.max(1, Number(url.searchParams.get('hours')) || 6));
        return send(200, { hours, points: history.series({ hours, repo: url.searchParams.get('repo') || null }) });
      }
      const file = Object.hasOwn(FILES, url.pathname) ? FILES[url.pathname] : null;
      if (!file) return send(404, { error: 'Not found' });
      return send(200, await readFile(new URL(file[0], PUBLIC)), file[1]);
    } catch (err) {
      return send(500, { error: err.message });
    }
  });
}
