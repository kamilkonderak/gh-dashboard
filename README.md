# gh-dashboard

All your GitHub projects in one place: what got done, what is open, and what is running right now.

It brings together issues, pull requests, lines of code, workflow runs and runners from every repository you own, or from the organizations you choose. It runs on your own computer, only reads from GitHub, and has no dependencies to install.

![The Projects page: charts for issues, pull requests and lines of code above a table comparing projects](docs/projects.png)

*All screenshots show the built-in demo data.*

## Why

GitHub shows most things one repository at a time. Once you have more than a few, simple questions take a lot of clicking:

- What did I finish this week, and in which projects?
- Are issues being resolved faster than new ones come in?
- Which pull requests are ready to merge, and what blocks the others?
- Why is this job still waiting, and are my runners all up?

## Quick start

You need [Node.js](https://nodejs.org) 22 or newer.

```sh
git clone https://github.com/kamilkonderak/gh-dashboard.git
cd gh-dashboard
npm run demo
```

Then open the dashboard, with made-up data, at http://localhost:4777. You do not need a GitHub account for this. When you want your own data, stop it with Ctrl+C and run:

```sh
npm start
```

Then choose **Sign in** at the top right and enter the code it shows on GitHub. Current work shows up within a minute or two. Three months of history takes a little longer the first time.

## What you get

| Page | What it answers |
| --- | --- |
| **Projects** | How do my repositories compare? |
| **KPIs** | How fast is work moving, and is it getting better? |
| **Code** | How much was added and removed, and by which changes? |
| **Issues** | What was reported, and what got resolved? |
| **Pull requests** | What was opened and merged, and how long did it take? |
| **Actions** | What is running or waiting right now, and why? |

You can narrow every page to one repository. All but Actions cover the last 24 hours, 7 days, 30 days or 3 months, with charts per hour, day or week. KPIs, Code, Issues and Pull requests also say how a period compares with the one before.

The pages fit a phone screen too. The dashboard only answers on the computer it runs on, so to open it from a phone, put a reverse proxy with a password in front of it that forwards to `localhost:4777` and sets that as the `Host`.

### Projects

Every repository with activity, side by side: issues created, resolved and open, pull requests merged and open, lines added and removed, and the last activity. Sort by any column, or choose a project to see only that one.

### KPIs

![The KPIs page: nine figures with a chart each, tries before a merge, and a heatmap of when work gets finished](docs/kpis.png)

- **Pace:** issues resolved, pull requests merged and lines changed per hour. Every hour counts, nights and weekends too.
- **First-try merges:** the share of pull requests whose checks never failed, and how many needed a second, third or later try.
- **Speed and size:** the typical time to merge a pull request and to resolve an issue, and the typical size of a pull request.
- **Backlog:** open issues over time, and issues resolved for every one created. Below 1, the backlog grows.
- **Rhythm and records:** the hours of the week when work gets finished, the busiest hour and day, the longest streak and the fastest merge.

A try is a push whose checks finished, and each push with failed checks adds one. Checks that a newer push cancelled do not count, nor do pull requests without checks. GitHub keeps only the last result, so a failure that passed when rerun counts as a success. Only the last 20 commits of a pull request are read.

### Code

Lines added and removed, and the largest changes. The numbers come from merged pull requests, as GitHub counts them. That includes generated files such as lockfiles, and leaves out commits pushed straight to a branch.

### Issues

Created and resolved, the typical time to resolve, and the latest of each. Issues closed as "not planned" or "duplicate" are counted separately.

### Pull requests

Opened and merged, the typical time to merge, and the latest merged.

### Actions

![The Actions page: waiting jobs lined up against the runners that can take them](docs/screenshot.png)

What is happening now, updated every 20 seconds:

- **Jobs and runners.** Waiting jobs, coloured by how long they have waited, next to the runners that can take them and what each one is doing. "Clears in about" is a rough estimate from how long the jobs usually take.
- **The reason a job is stuck.** No runner has its labels, all matching runners are offline or busy, it needs an approval, or a concurrency group holds it.
- **What needs you.** Offline runners, jobs that run far too long, and jobs of runs that a newer push has replaced.
- **Everything that is open.** Jobs, pull requests and issues in one list to filter. Each pull request shows the first thing between it and a merge.
- **Waiting and running jobs over time,** for up to 7 days.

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

Both need Node 22.21, 24.5 or newer.

**"Port 4777 is in use."** Another copy is running, perhaps started at login. Stop it, or use `PORT=4778 npm start`.

**An organization's repositories or runners are missing.** Add the organization to `owners`. For its runners, also tick the box in the sign-in window. If they still do not appear, an owner may have to approve the app.

**The statistics look too low.** The first reading of three months takes a while, and the page says how far back it has got.

## How it works

A small Node server reads the GitHub API and serves the page. It asks GitHub only for what changed where it can: unchanged answers do not count towards the hourly request limit, and it slows down when little of that limit is left.

```
src/collector.mjs   reads runs, jobs, runners, open pull requests and issues
src/activity.mjs    reads finished work for the statistics
src/kpis.mjs        works out the key figures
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
