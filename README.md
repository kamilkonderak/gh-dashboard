# gh-dashboard

A local dashboard for GitHub Actions runners, the job queue, open pull requests and open issues, across all your repositories.

![The dashboard with demo data](docs/screenshot.png)

## Start it

You need Node 20 or newer and the [GitHub CLI](https://cli.github.com), signed in with `gh auth login`. There is nothing to install.

```sh
npm start        # http://localhost:4777
npm run demo     # the same page with made-up data, no token needed
```

Without the GitHub CLI, pass a token yourself: `GITHUB_TOKEN=... npm start`.

## What it shows

- **Queue and runners.** One row per set of runner labels: waiting jobs on the left (darker means a longer wait), the runners that can take them on the right, with what each one is doing. "Clears in about" adds up how long the waiting jobs usually take and divides by the runners that are online. It ignores jobs that have not been listed yet, so treat it as a rough figure.
- **What needs you.** Jobs no runner can take, offline runners, environment approvals, jobs running far longer than usual, and runs that a newer push has replaced.
- **Queue over time.** Waiting and running jobs for up to 7 days. It is recorded only while the dashboard is running.
- **Jobs, pull requests and issues.** Filter by state, repository or text. Pull requests show the first thing between them and a merge, and how many of their jobs are still in the queue.

The dashboard only reads from GitHub. It never cancels, reruns or merges anything.

## Settings

By default it watches every repository your account owns. To change that, copy `config.example.json` to `config.json`:

| Setting | Default | Meaning |
| --- | --- | --- |
| `owners` | your account | Users and organizations to watch |
| `repos` | none | Extra `owner/name` repositories. Without `owners`, only these are watched |
| `exclude` | none | `owner/name` repositories to leave out |
| `pollSeconds` | 20 | Time between reads |
| `activeWithinDays` | 30 | Repositories pushed to more recently are read every time, quiet ones every 10 minutes |
| `maxJobCallsPerCycle` | 150 | Limit on job lookups per read. A very long queue fills in over several reads |
| `port` | 4777 | Also settable as `PORT=...` |
| `apiUrl` | `https://api.github.com` | For GitHub Enterprise Server: `https://HOST/api/v3` |

## Token access

GitHub lists runners only to people with admin access.

| To see | Classic token or `gh` sign-in | Fine-grained token |
| --- | --- | --- |
| Jobs, pull requests, issues | `repo` | Actions, Pull requests, Issues, Commit statuses, Checks: read |
| Runners of a repository | `repo` | Administration: read |
| Runners of an organization | `admin:org` | Self-hosted runners (organization): read |

For organization runners with the GitHub CLI, run `gh auth refresh -s admin:org`. That scope also allows changes, so a fine-grained token is the tighter choice.

Anything the token cannot see is named on the page rather than silently missing.

## Privacy

The server listens on this computer only and answers only to `localhost`. The token stays in memory. Queue history is kept for 7 days in `data/`, which git ignores, as it does `config.json`.

## Code

```
src/github.mjs      GitHub client: conditional requests, paging, rate limit
src/collector.mjs   what to read and when
src/analyze.mjs     why a job is stuck, pools, pull request state
src/history.mjs     queue depth and job durations
src/server.mjs      page and JSON endpoints
public/             the page
demo/               a fake GitHub, also used by the tests
```

Run the tests with `npm test`.
