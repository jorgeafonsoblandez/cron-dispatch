// cron-dispatch: a Cloudflare Worker that starts GitHub Actions workflows on a Cloudflare cron.
//
// GitHub's own `on: schedule` is best effort: runs start late, are dropped at busy times, and are
// switched off after 60 days without repository activity. Cloudflare cron triggers fire on time, and a
// workflow_dispatch call is not subject to the 60-day rule.

import { DEFAULT_TOKEN, parseTargets, targetsFor, validateTargets } from './config.js';

const API = 'https://api.github.com';
const RETRY_DELAYS_MS = [2000, 8000];
const REQUEST_TIMEOUT_MS = 15000; // a request GitHub never answers must not hang the whole cron run
const MAX_RETRY_AFTER_MS = 30000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Turn a GitHub error status into something a person can act on. */
function hint(status, body) {
  if (status === 401) return 'the token is invalid or expired.';
  if (status === 403 && /rate limit/i.test(body)) return 'GitHub rate limit; it should pass on the next run.';
  if (status === 403) return 'the token lacks "Actions: Read and write" on this repository.';
  if (status === 404) {
    return 'repository or workflow not found: check the names, and that the token can see this repository.';
  }
  if (status === 422) return 'GitHub refused the request: the workflow needs `on: workflow_dispatch`, and ref and inputs must be valid.';
  return '';
}

/** How long GitHub asked us to wait (Retry-After, in seconds), capped; null when it did not say. */
export function retryAfterMs(res) {
  const secs = Number(res.headers?.get?.('retry-after'));
  if (!Number.isFinite(secs) || secs <= 0) return null;
  return Math.min(secs * 1000, MAX_RETRY_AFTER_MS);
}

/** Start one workflow run. Retries network errors, 429 and 5xx. Resolves to a log line; rejects with an Error. */
export async function dispatch(target, env, { fetchFn = fetch, delays = RETRY_DELAYS_MS, wait = sleep, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const tokenName = target.token || DEFAULT_TOKEN;
  const token = env[tokenName];
  const label = `${target.repo} ${target.workflow}`;
  if (!token) throw new Error(`${label}: secret ${tokenName} is not set (npx wrangler secret put ${tokenName}).`);

  const body = { ref: target.ref || 'main' };
  if (target.inputs && Object.keys(target.inputs).length) {
    // GitHub wants every input as a string or boolean; numbers arrive as strings in the workflow anyway.
    body.inputs = Object.fromEntries(
      Object.entries(target.inputs).map(([k, v]) => [k, typeof v === 'boolean' ? v : String(v)]),
    );
  }
  const url = `${API}/repos/${target.repo}/actions/workflows/${encodeURIComponent(target.workflow)}/dispatches`;
  const init = {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'cron-dispatch',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  };

  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      if (attempt < delays.length) {
        await wait(delays[attempt]);
        continue;
      }
      throw new Error(`${label}: network error: ${err.message}`);
    }
    if (res.ok) return `${label} on ${body.ref}: started.`;
    const text = (await res.text()).slice(0, 300);
    const limited = res.status === 429 || (res.status === 403 && /rate limit/i.test(text));
    const asked = limited ? retryAfterMs(res) : null;
    if ((limited || res.status >= 500) && attempt < delays.length) {
      await wait(Math.max(delays[attempt], asked ?? 0));
      continue;
    }
    const why = hint(res.status, text);
    throw new Error(`${label}: GitHub answered ${res.status}${why ? ` (${why})` : ''} ${text}`.trim());
  }
}

/** Run every target due for this cron. Returns { started: string[], failed: string[], skipped: boolean }. */
export async function runCron(cron, env, options = {}) {
  const targets = parseTargets(env.TARGETS);
  const errors = validateTargets(targets);
  if (errors.length) throw new Error(`Bad TARGETS:\n${errors.join('\n')}`);
  const due = targetsFor(targets, cron);
  if (due.length === 0) {
    console.warn(`No target uses cron "${cron}". Add it to a target's "cron", or remove the trigger.`);
    return { started: [], failed: [], skipped: true };
  }
  const results = await Promise.allSettled(due.map((t) => dispatch(t, env, options)));
  const started = [];
  const failed = [];
  for (const r of results) {
    if (r.status === 'fulfilled') started.push(r.value);
    else failed.push(r.reason.message);
  }
  return { started, failed, skipped: false };
}

/**
 * Tell a webhook that dispatches failed. Optional: only when the secret ALERT_WEBHOOK_URL is set.
 * The JSON body has `text` (Slack, Mattermost, Google Chat) and `content` (Discord) with the same message.
 * Gives up after 15 s. Never throws: a broken alert must not hide the failure that caused it.
 */
export async function alertFailures(failed, total, cron, env, { fetchFn = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const url = env.ALERT_WEBHOOK_URL;
  if (!url || failed.length === 0) return false;
  const message = `cron-dispatch: ${failed.length} of ${total} dispatches failed (cron "${cron}").\n${failed.join('\n')}`.slice(0, 1800);
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'cron-dispatch' },
      body: JSON.stringify({ text: message, content: message }),
      signal: AbortSignal.timeout(timeoutMs), // a webhook that never answers must not hold the run open
    });
    if (!res.ok) console.error(`Alert webhook answered ${res.status}.`);
    return res.ok;
  } catch (err) {
    console.error(`Alert webhook failed: ${err.message}`);
    return false;
  }
}

export default {
  // No web routes: workers_dev is off in wrangler.jsonc. Anything that still reaches here gets a 404.
  fetch() {
    return new Response('cron-dispatch has no web routes.\n', { status: 404 });
  },

  async scheduled(controller, env) {
    const { started, failed } = await runCron(controller.cron, env);
    for (const line of started) console.log(line);
    for (const line of failed) console.error(line);
    await alertFailures(failed, started.length + failed.length, controller.cron, env);
    // Throwing marks this cron run as failed in the Cloudflare dashboard, so a broken token shows up there.
    if (failed.length) throw new Error(`${failed.length} of ${started.length + failed.length} dispatches failed.`);
  },
};
