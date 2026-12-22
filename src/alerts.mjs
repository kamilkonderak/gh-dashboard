import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { notify as desktopNotify } from './notify.mjs';

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const OFFLINE_FOR = MINUTE; // shorter drops are usually a runner restarting
const QUIET_FOR = 10 * MINUTE; // a backlog has to be gone this long before it counts as a new one

export const DEFAULT_SETTINGS = { offline: true, waiting: true, waitingMinutes: 30, running: true, runningMinutes: 120 };

export function checkSettings(input) {
  const out = {};
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    const value = input?.[key] ?? fallback;
    if (typeof fallback === 'boolean' ? typeof value !== 'boolean' : !Number.isInteger(value) || value < 1 || value > 10_080) {
      throw new Error(typeof fallback === 'boolean' ? `"${key}" must be on or off` : 'Enter whole minutes, from 1 to 10080.');
    }
    out[key] = value;
  }
  return out;
}

export function duration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = Math.floor(minutes % 60);
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
}
const short = (repo) => repo.split('/')[1] ?? repo;
const list = (names) => (names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));

/** Decides when something deserves a notification: once per event, also across restarts. */
export class Alerts {
  constructor({ dir = null, notify = desktopNotify } = {}) {
    this.dir = dir;
    this.notify = notify;
    this.settings = { ...DEFAULT_SETTINGS };
    this.seen = { runners: {}, backlogs: {}, jobs: {} };
    this.problem = null;
    this.written = null;
  }

  async load() {
    if (!this.dir) return;
    try {
      const file = JSON.parse(await readFile(join(this.dir, 'alerts.json'), 'utf8'));
      this.settings = checkSettings(file.settings);
      this.seen = { ...this.seen, ...file.seen };
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('The saved alert settings could not be read, so the defaults apply.');
    }
  }

  async #save() {
    const text = JSON.stringify({ settings: this.settings, seen: this.seen });
    if (!this.dir || text === this.written) return;
    await mkdir(this.dir, { recursive: true });
    const path = join(this.dir, 'alerts.json');
    await writeFile(`${path}.tmp`, text, { mode: 0o600 });
    await rename(`${path}.tmp`, path);
    this.written = text;
  }

  async update(input) {
    this.settings = checkSettings(input);
    await this.#save();
  }

  test() {
    return this.notify('gh-dashboard', 'Alerts work. This is a test.');
  }

  view() {
    return { ...this.settings, problem: this.problem };
  }

  /** Compares a fresh reading with what was already reported and sends what is new. */
  async check(snapshot, now = Date.now()) {
    const messages = [...this.#runners(snapshot, now), ...this.#backlogs(snapshot, now), ...this.#longJobs(snapshot, now)];
    this.problem = messages.length ? null : this.problem;
    for (const [title, text] of messages) {
      await this.notify(title, text).catch((err) => {
        if (this.problem !== err.message) console.error(err.message);
        this.problem = err.message;
      });
    }
    await this.#save();
    return messages;
  }

  #runners({ runners }, now) {
    const seen = this.seen.runners;
    const gone = [];
    for (const r of runners) {
      const offline = r.state === 'offline';
      const old = seen[r.key];
      // A runner that is already offline when first seen is shown on the page but is not news.
      if (!old) seen[r.key] = { at: now, since: offline ? now : null, told: offline };
      else {
        if (now - old.at > 60 * MINUTE) old.at = now; // hourly is enough, and saves writing the file each time
        if (!offline) Object.assign(old, { since: null, told: false });
        else {
          old.since ??= now;
          if (!old.told && now - old.since >= OFFLINE_FOR) {
            old.told = true;
            if (this.settings.offline) gone.push(r);
          }
        }
      }
    }
    for (const [key, r] of Object.entries(seen)) if (now - r.at > 7 * DAY) delete seen[key];
    if (!gone.length) return [];
    return [gone.length === 1 ? ['Runner offline', `${gone[0].name} (${short(gone[0].scope)}) went offline.`]
      : [`${gone.length} runners offline`, `${list(gone.map((r) => r.name))} went offline.`]];
  }

  #backlogs({ jobs }, now) {
    const seen = this.seen.backlogs;
    const { waiting, waitingMinutes } = this.settings;
    const groups = new Map();
    for (const j of jobs) {
      // Jobs held behind their own earlier run are waiting on purpose.
      if (j.unread || !['queued', 'approval'].includes(j.status) || now - j.since < waitingMinutes * MINUTE) continue;
      const key = j.status === 'approval' ? 'approval' : j.labels.join(' ');
      groups.set(key, [...(groups.get(key) ?? []), j]);
    }
    const out = [];
    for (const [key, late] of groups) {
      const known = seen[key] && now - seen[key] < QUIET_FOR;
      seen[key] = now;
      if (known || !waiting) continue;
      const longest = duration((now - Math.min(...late.map((j) => j.since))) / MINUTE);
      const one = late.length === 1;
      const what = one ? `${late[0].name} (${short(late[0].repo)}) has` : `${late.length} jobs have`;
      const why = key === 'approval' ? ' for an approval' : key ? ` for ${key}` : '';
      out.push([one ? 'Job waiting' : 'Jobs waiting', `${what} waited over ${duration(waitingMinutes)}${why}.${one ? '' : ` The longest: ${longest}.`}`]);
    }
    for (const [key, at] of Object.entries(seen)) if (now - at >= QUIET_FOR) delete seen[key];
    return out;
  }

  #longJobs({ jobs }, now) {
    const seen = this.seen.jobs;
    const { running, runningMinutes } = this.settings;
    const fresh = [];
    for (const j of jobs) {
      if (j.status !== 'running' || now - j.since < runningMinutes * MINUTE) continue;
      if (!seen[j.id] && running) fresh.push(j);
      if (!(now - seen[j.id] < 60 * MINUTE)) seen[j.id] = now;
    }
    for (const [id, at] of Object.entries(seen)) if (now - at > DAY) delete seen[id];
    if (!fresh.length) return [];
    const limit = duration(runningMinutes);
    return [fresh.length === 1 ? ['Long-running job', `${fresh[0].name} (${short(fresh[0].repo)}) has been running for over ${limit} on ${fresh[0].runner ?? 'a runner'}.`]
      : ['Long-running jobs', `${list(fresh.map((j) => j.name))} have been running for over ${limit}.`]];
  }
}
