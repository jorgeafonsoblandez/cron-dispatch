# cron-dispatch

Start GitHub Actions workflows **on time**, from a Cloudflare Worker cron trigger.

[![ci](https://github.com/jorgeafonsoblandez/cron-dispatch/actions/workflows/ci.yml/badge.svg)](https://github.com/jorgeafonsoblandez/cron-dispatch/actions/workflows/ci.yml)
[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/jorgeafonsoblandez/cron-dispatch)

## Why

GitHub's `on: schedule` is best effort. From [GitHub's docs](https://docs.github.com/en/actions/writing-workflows/choosing-when-your-workflow-runs/events-that-trigger-workflows#schedule):

- runs can be delayed at busy times, the start of every hour most of all, and "some queued jobs may be dropped";
- in a public repository, scheduled workflows are switched off after 60 days without repository activity.

A Cloudflare cron trigger fires on the minute and calls GitHub's
[workflow_dispatch API](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event).
Dispatched runs are not subject to the 60-day rule. One small Worker can drive many workflows across many
repositories. It is free on the Workers Free plan, which allows 5 cron triggers per account; a target can
share a cron with others, so 5 crons can start any number of workflows.

No dependencies. No public URL: the Worker only runs on its crons.

## Setup

1. Give the workflow you want to run a `workflow_dispatch` trigger (keep `schedule` too, if you like, as a backup):

   ```yaml
   on:
     workflow_dispatch:
   ```

2. Make a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with access to those
   repositories and the permission **Actions: Read and write**. Nothing else is needed.

3. Clone this repository (or use the Deploy button above) and edit `wrangler.jsonc`:

   ```jsonc
   "triggers": { "crons": ["17 */3 * * *", "0 6 * * 1"] },   // UTC
   "vars": {
     "TARGETS": [
       { "repo": "you/site", "workflow": "deploy.yml", "cron": "17 */3 * * *" },
       { "repo": "you/tools", "workflow": "report.yml", "ref": "main", "cron": "0 6 * * 1", "inputs": { "days": 7 } }
     ]
   }
   ```

4. Check, add the token, deploy:

   ```sh
   npm run check
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler deploy
   ```

`npm run check` catches the mistake Cloudflare stays silent about: a target whose `cron` is not listed in
`triggers.crons`, which would never run. It also rejects a trigger that is not a valid cron (`0 25 * * *`).

To see when each cron fires next and which targets it starts (UTC), add `--next`:

```sh
npm run check -- --next=2
```

```
OK: 2 target(s) on 2 cron(s).

17 */3 * * *  (UTC)
  2026-12-27 21:17
  2026-12-28 00:17
  starts: your-name/your-site deploy.yml

0 6 * * 1  (UTC)
  2026-12-28 06:00
  2027-01-04 06:00
  starts: your-name/your-repo weekly-report.yml
```

## Targets

| Field      | Required | Meaning |
|------------|----------|---------|
| `repo`     | yes      | `owner/name` |
| `workflow` | yes      | Workflow file name (`deploy.yml`) or numeric id |
| `ref`      | no       | Branch or tag to run on. Default `main` |
| `cron`     | no       | One cron string or a list, copied exactly from `triggers.crons`. Leave it out to run on every trigger |
| `inputs`   | no       | `workflow_dispatch` inputs, `{ "name": value }` |
| `token`    | no       | Name of the secret holding the token for this target. Default `GITHUB_TOKEN`. Use it when repositories belong to different owners |

Each firing starts all its targets in parallel. Network errors, requests GitHub does not answer within 15 s, rate limits (429, or 403 "rate limit") and 5xx are retried twice (after 2 s and 8 s, or
longer when GitHub sends a `Retry-After` header, up to 30 s).
If any target still fails, the run is marked failed in the Cloudflare dashboard with the reason in the logs,
for example `you/site deploy.yml: GitHub answered 403 (the token lacks "Actions: Read and write" on this repository.)`.

## Failure alerts

The dashboard shows a failed run, but nobody watches it. To get a message instead, add a webhook URL as a secret:

```sh
npx wrangler secret put ALERT_WEBHOOK_URL
```

When any dispatch still fails after its retries, the Worker POSTs JSON `{ "text": "...", "content": "..." }` to that
URL with the failure reasons (`text` is what Slack, Mattermost and Google Chat read, `content` is for Discord).
Any other service that accepts a JSON POST works too. Without the secret nothing is sent. A failing webhook, or one that does not answer within 15 s, is
logged and never hides the original error.

## Test it before you rely on it

This repository has a harmless `ping` workflow. Fork it, point a target at `your-name/cron-dispatch` with
`"workflow": "ping.yml"`, then run the Worker locally and fire a cron by hand:

```sh
cp .dev.vars.example .dev.vars      # put your token in it
npx wrangler dev --test-scheduled
curl "http://localhost:8787/__scheduled?cron=17+*/3+*+*+*"
```

A new `ping` run appears in your fork's Actions tab within a few seconds.

## Development

```sh
npm test         # node --test, no install needed
npm run check    # validate wrangler.jsonc
```

## License

MIT
