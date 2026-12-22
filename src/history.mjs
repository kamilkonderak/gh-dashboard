import { appendFile, chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const DAY = 86400_000;

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Queue depth over time and finished jobs, kept for a week. `dir` null keeps it in memory only. */
export class History {
  constructor(dir, keepDays = 7) {
    this.dir = dir;
    this.keep = keepDays * DAY;
    this.samples = [];
    this.jobs = new Map();
    this.pending = { samples: [], jobs: [] };
    this.durations = null;
  }

  async load() {
    if (!this.dir) return;
    await mkdir(this.dir, { recursive: true });
    await chmod(this.dir, 0o700); // names of private repos are kept here, so keep other users out
    const cutoff = Date.now() - this.keep;
    this.samples = (await this.#read('samples')).filter((s) => s.t > cutoff);
    for (const j of await this.#read('jobs')) if (j.end > cutoff) this.jobs.set(j.id, j);
    await this.#rewrite('samples', this.samples);
    await this.#rewrite('jobs', [...this.jobs.values()]);
  }

  async #read(name) {
    const text = await readFile(join(this.dir, `${name}.jsonl`), 'utf8').catch(() => '');
    return text.split('\n').flatMap((line) => {
      try {
        return line ? [JSON.parse(line)] : [];
      } catch {
        return []; // a line cut short by a crash
      }
    });
  }

  async #rewrite(name, rows) {
    const path = join(this.dir, `${name}.jsonl`);
    await writeFile(`${path}.tmp`, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
    await rename(`${path}.tmp`, path);
  }

  addSample(sample) {
    this.samples.push(sample);
    this.pending.samples.push(sample);
    const cutoff = sample.t - this.keep;
    while (this.samples[0]?.t < cutoff) this.samples.shift();
  }

  /** Records a finished job once. Skipped jobs never ran, so they are left out. */
  addJob(repo, workflow, job) {
    if (job.status !== 'completed' || job.conclusion === 'skipped' || this.jobs.has(job.id)) return;
    const start = Date.parse(job.started_at);
    const end = Date.parse(job.completed_at);
    // A job cancelled while still queued has no runner and no meaningful duration.
    if (!(end >= start) || !job.runner_name) return;
    const row = { id: job.id, repo, key: durationKey(repo, workflow, job.name), start, end, conclusion: job.conclusion };
    this.jobs.set(job.id, row);
    this.pending.jobs.push(row);
    this.durations = null;
  }

  async flush() {
    const cutoff = Date.now() - this.keep;
    for (const [id, j] of this.jobs) if (j.end < cutoff) this.jobs.delete(id);
    const { samples, jobs } = this.pending;
    this.pending = { samples: [], jobs: [] };
    if (!this.dir) return;
    for (const [name, rows] of [['samples', samples], ['jobs', jobs]]) {
      if (rows.length) await appendFile(join(this.dir, `${name}.jsonl`), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
    }
  }

  /** Typical length in ms of successful runs of this job, or null when it has not been seen yet. */
  typical(key) {
    if (!this.durations) {
      const groups = new Map();
      for (const j of this.jobs.values()) {
        if (j.conclusion !== 'success') continue;
        if (!groups.has(j.key)) groups.set(j.key, []);
        groups.get(j.key).push(j.end - j.start);
      }
      this.durations = new Map([...groups].map(([k, v]) => [k, median(v)]));
    }
    return this.durations.get(key) ?? null;
  }

  finishedSince(t) {
    const out = [];
    for (const j of this.jobs.values()) if (j.end >= t) out.push({ repo: j.repo, conclusion: j.conclusion });
    return out;
  }

  /** At most `points` buckets; each keeps its highest queue so short spikes stay visible. */
  series({ hours, repo = null, login = null, points = 240, now = Date.now() }) {
    const from = now - hours * 3600_000;
    const width = (hours * 3600_000) / points;
    const buckets = new Map();
    for (const s of this.samples) {
      if (s.t < from || s.t > now || (login && s.login && s.login !== login)) continue;
      const [queued, running] = repo ? s.by?.[repo] ?? [0, 0] : [s.q, s.r];
      const key = Math.floor((s.t - from) / width);
      const b = buckets.get(key);
      if (!b) buckets.set(key, { t: s.t, queued, running });
      else {
        b.t = s.t;
        b.queued = Math.max(b.queued, queued);
        b.running = Math.max(b.running, running);
      }
    }
    return [...buckets.values()].sort((a, b) => a.t - b.t);
  }
}

export const durationKey = (repo, workflow, job) => JSON.stringify([repo, workflow, job]);
