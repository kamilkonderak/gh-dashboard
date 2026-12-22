# gh-dashboard

See your whole GitHub Actions queue on one page: what is waiting, why it is waiting, and what every runner is doing. It also covers open pull requests and issues, and shows what got done in each project.

It runs on your own computer, only reads from GitHub, and has no dependencies to install.

![The queue page: waiting jobs lined up against the runners that can take them](docs/screenshot.png)

*All screenshots show the built-in demo data.*

## Why

GitHub shows workflow runs one repository at a time. With many repositories, or a few self-hosted runners and a long queue, it is hard to answer simple questions:

- How many jobs are waiting, and for which runners?
- Is this job slow, or can it never start because its runner is offline?
- Which pull requests are ready to merge, and which still have jobs in the queue?

## Quick start

You need [Node.js](https://nodejs.org) 20.3 or newer.

```sh
git clone https://github.com/kamilkonderak/gh-dashboard.git
cd gh-dashboard
npm run demo
```

Then open the dashboard, with made-up data, at http://localhost:4777. You do not need a GitHub account for this. When you want your own data, stop it with Ctrl+C and run:

```sh
npm start
```

Then choose **Sign in** at the top right and enter the code it shows on GitHub. The first reading can take a minute or two.

## What you get

### Queue

- **Queue and runners.** One row for each set of runner labels. Waiting jobs are on the left, one block each, coloured by how long they have waited. The runners that can take them are on the right, with their current job and progress.
- **The reason a job is stuck.** No runner has its labels, all matching runners are offline or busy, it needs an approval, or a concurrency group holds it.
- **What needs you.** Offline runners, jobs that run far too long, and jobs of runs that a newer push has replaced.
- **Queue over time.** Waiting and running jobs for up to 7 days.
- **Open jobs, pull requests and issues.** Each pull request shows the first thing between it and a merge, and how many of its jobs are still queued.

"Clears in about" is a rough estimate: the usual length of the waiting jobs, divided by the runners that are online.

### Projects, issues, pull requests and code

![The projects page: charts for issues, pull requests and lines of code above a table of projects](docs/projects.png)

Pages for the last 7 days, 30 days or 3 months:

- **Projects** compares all repositories with activity. Choose one to see only that one.
- **Issues** shows created and resolved. Issues closed as "not planned" or "duplicate" are counted separately.
- **Pull requests** shows opened and merged, and the typical time to merge.
- **Code** shows lines added and removed in merged pull requests, as GitHub counts them. That includes generated files such as lockfiles. It leaves out commits pushed straight to a branch.

### Alerts

Desktop notifications, once for each event, when a runner goes offline, jobs wait longer than 30 minutes, or a job runs longer than 2 hours. The **Alerts** button changes the limits, turns them off, or sends a test.

They work while the dashboard is running, even with the page closed. On macOS they come from Script Editor, so allow notifications for it if none appear. On Linux they need `notify-send`. Windows is not supported yet.

## Access to GitHub

The dashboard uses the first of these it finds:

1. A sign-in made on the page.
2. `GITHUB_TOKEN` or `GH_TOKEN` in the environment.
3. Your [GitHub CLI](https://cli.github.com) sign-in.

| To see | Page sign-in, GitHub CLI or classic token | Fine-grained token |
| --- | --- | --- |
| Jobs, pull requests, issues | `repo` | Read access to Actions, Checks, Commit statuses, Issues, Pull requests |
| Runners of a repository | `repo` | Read access to Administration |
| Runners of an organization | `admin:org` | Read access to the organization's self-hosted runners |

**GitHub has no read-only version of `repo` or of the runner part of `admin:org`.** Its consent page will therefore say that the app can also write. The dashboard never does, but if you want GitHub to enforce that, use a fine-grained token:

```sh
GITHUB_TOKEN=github_pat_... npm start
```

GitHub lists self-hosted runners only to people with admin access. Where yours are hidden, the page says so.

The page sign-in uses an OAuth app registered by this project's maintainer. It only identifies the dashboard: there is no server behind it, and your token goes from GitHub straight to your computer. To use your own app, register one with **Enable Device Flow** ticked and set `clientId`. Some organizations have to approve an OAuth app before it can see their repositories.

## Your data

- The dashboard talks only to GitHub. It sends no usage data anywhere.
- It listens on `localhost` only, so other computers cannot reach it. Other programs and users on the same computer can open the page while it runs.
- A sign-in made on the page is saved unencrypted in `data/auth.json`, inside a folder only your user account can read. Signing out deletes it, and you can also [revoke the app on GitHub](https://github.com/settings/applications).
- Tokens from the environment or the GitHub CLI are never saved.
- `data/` also keeps the queue history, statistics and alert settings. That includes repository names and the titles of issues and pull requests, private ones too. Git ignores the folder. Delete it to start afresh.

## Settings

By default the dashboard watches every repository your account owns. To change that, copy `config.example.json` to `config.json`, edit it and restart.

| Setting | Default | Meaning |
| --- | --- | --- |
| `owners` | your account | Users and organizations to watch |
| `repos` | none | Extra `owner/name` repositories. Without `owners`, only these are watched |
| `exclude` | none | `owner/name` repositories to leave out |
| `pollSeconds` | 20 | Seconds between readings |
| `activeWithinDays` | 30 | Repositories pushed to within this time are read every time, others every 10 minutes |
| `maxJobCallsPerCycle` | 150 | Most job lookups in one reading. A very long queue fills in over several |
| `port` | 4777 | Also settable as `PORT=...` |
| `apiUrl` | `https://api.github.com` | For GitHub Enterprise Server: `https://HOST/api/v3` |
| `clientId` | built in | Client ID of your own OAuth app. Needed for the page sign-in on Enterprise Server |

## Start it when you log in (macOS)

```sh
npm run autostart       # turn on, and start it now
npm run autostart:off   # turn off, and stop it
```

Run the first command again after an update or a change of Node version. Messages go to `data/dashboard.log`.

## Updating

```sh
git pull
npm start
```

## If something goes wrong

**"Could not connect to api.github.com", but the browser works.** A VPN, proxy or security tool is treating Node differently. The message shows the exact reason. Depending on it, one of these may help:

```sh
NODE_OPTIONS=--use-system-ca npm start   # certificate errors on company networks
NODE_USE_ENV_PROXY=1 npm start           # HTTPS_PROXY is set but not used
```

Both work in Node 22.21, 24.5 and newer.

**"Port 4777 is in use."** Another copy is running, perhaps started at login. Stop it, or use `PORT=4778 npm start`.

**An organization's repositories or runners are missing.** Add the organization to `owners`. For its runners, also tick the box in the sign-in window. If they still do not appear, an owner may have to approve the app.

**The statistics look too low.** The first reading of three months takes a while, and the page says how far back it has got.

## How it works

A small Node server reads the GitHub API and serves the page. It asks GitHub only for what changed where it can: unchanged answers do not count towards the hourly request limit, and it slows down when little of that limit is left.

```
src/collector.mjs   reads runs, jobs, runners, open pull requests and issues
src/activity.mjs    reads finished work for the statistics
src/analyze.mjs     works out why a job is stuck and what blocks a pull request
src/alerts.mjs      decides what deserves a notification
src/auth.mjs        sign-in, and which token to use
src/server.mjs      serves the page and its data
public/             the page, plain JavaScript without a build step
demo/               a fake GitHub, used by the demo and the tests
```

## Contributing

Bug reports and pull requests are welcome. For a larger change, please open an issue first.

```sh
npm test
```

Three things to keep: no dependencies, nothing that changes data on GitHub without asking first, and only made-up names in the demo, tests and screenshots.

Report security problems privately, as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). This project is not affiliated with or endorsed by GitHub.
