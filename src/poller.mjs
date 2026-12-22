import { Collector } from './collector.mjs';
import { GitHub } from './github.mjs';

/** Runs the reading cycle for whoever is signed in, and starts afresh when that changes. */
export function createPoller({ auth, config, history, onReading = () => {} }) {
  let collector = null;
  let current = null;
  let timer = null;
  let lastError = null;
  let changed = false;

  const cycle = async () => {
    clearTimeout(timer);
    if (changed) collector = null; // never show one account's data to another
    changed = false;
    // Also notices a sign-in made with the GitHub CLI while this is running.
    const token = await auth.resolve();
    if (token) {
      collector ??= new Collector({ github: new GitHub({ apiUrl: config.apiUrl, token }), config, history });
      collector.github.token = token;
      await collector.cycle();
      if (collector.unauthorized) {
        const { source } = auth;
        const next = await auth.refuse(token);
        if (next && auth.source !== source) changed = true; // fell back to another sign-in, maybe another account
        if (!next) console.error('GitHub refused the sign-in. Sign in again on the page.');
      } else if (!changed && collector.error && collector.error !== lastError) console.error(`GitHub: ${collector.error}`);
      lastError = collector.error;
      if (!changed && !collector.error) await onReading(collector);
    } else if (!auth.refused.size) collector = null;
  };

  const poll = () => {
    current ??= cycle()
      .catch((err) => console.error(err.message))
      .finally(() => {
        current = null;
        // Slow down when little of the hourly allowance is left.
        const rate = collector?.github.rate;
        const low = rate && rate.reset > Date.now() && rate.remaining < rate.limit * 0.15;
        clearTimeout(timer);
        timer = setTimeout(poll, changed ? 0 : (low ? Math.max(120, config.pollSeconds) : config.pollSeconds) * 1000);
        timer.unref();
      });
    return current;
  };

  auth.onChange = () => {
    changed = true;
    collector?.github.close(); // do not wait for the previous account's reading to finish
    if (!current) poll(); // else the running cycle starts the next one at once
  };

  return { poll, collector: () => (changed ? null : collector) };
}
