import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MAC = ['on run argv', 'display notification (item 2 of argv) with title (item 1 of argv)', 'end run'];

/** Shows a desktop notification. Texts are passed as arguments, never as script. */
export async function notify(title, text, { platform = process.platform, exec = run } = {}) {
  const [command, args] = platform === 'darwin' ? ['osascript', [...MAC.flatMap((line) => ['-e', line]), title, text]]
    : platform === 'linux' ? ['notify-send', ['--app-name=gh-dashboard', '--', title, text]] : [];
  if (!command) throw new Error('Desktop notifications work on macOS and Linux only.');
  try {
    await exec(command, args, { timeout: 10_000 });
  } catch (err) {
    throw new Error(err.code === 'ENOENT' ? `Notifications need "${command}", which is not installed.` : `The notification could not be shown: ${err.stderr?.trim() || err.message}`);
  }
}
