import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, { alertFailures, dispatch, retryAfterMs, runCron } from '../src/index.js';

const noWait = { delays: [0, 0], wait: async () => {} };

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const next = responses.length > 1 ? responses.shift() : responses[0];
    if (next instanceof Error) throw next;
    return new Response(next.status === 204 ? null : (next.body ?? ''), { status: next.status, headers: next.headers });
  };
  fn.calls = calls;
  return fn;
}

const target = { repo: 'me/site', workflow: 'deploy.yml' };

test('dispatch posts to the workflow endpoint with ref main by default', async () => {
  const f = fakeFetch([{ status: 204 }]);
  const line = await dispatch(target, { GITHUB_TOKEN: 't0k' }, { fetchFn: f, ...noWait });
  assert.equal(line, 'me/site deploy.yml on main: started.');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://api.github.com/repos/me/site/actions/workflows/deploy.yml/dispatches');
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer t0k');
  assert.deepEqual(f.calls[0].body, { ref: 'main' });
});

test('dispatch sends inputs as strings, keeps booleans, and uses a named token', async () => {
  const f = fakeFetch([{ status: 204 }]);
  const t = { ...target, ref: 'prod', token: 'OTHER', inputs: { days: 7, dry: false, name: 'x' } };
  await dispatch(t, { OTHER: 'abc' }, { fetchFn: f, ...noWait });
  assert.deepEqual(f.calls[0].body, { ref: 'prod', inputs: { days: '7', dry: false, name: 'x' } });
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer abc');
});

test('dispatch retries 5xx, 429 and network errors, then succeeds', async () => {
  const f = fakeFetch([{ status: 502 }, new Error('reset'), { status: 204 }]);
  await dispatch(target, { GITHUB_TOKEN: 't' }, { fetchFn: f, ...noWait });
  assert.equal(f.calls.length, 3);
});

test('dispatch waits for Retry-After on a rate limit, capped at 30 s, and retries a 403 rate limit', async () => {
  const waits = [];
  const wait = async (ms) => { waits.push(ms); };
  const f = fakeFetch([
    { status: 429, headers: { 'Retry-After': '5' } },
    { status: 403, body: 'API rate limit exceeded', headers: { 'Retry-After': '999' } },
    { status: 204 },
  ]);
  await dispatch(target, { GITHUB_TOKEN: 't' }, { fetchFn: f, delays: [2000, 8000], wait });
  assert.deepEqual(waits, [5000, 30000]);
  // A plain 403 (bad token permissions) is still not retried.
  const g = fakeFetch([{ status: 403, body: 'Resource not accessible' }]);
  await assert.rejects(dispatch(target, { GITHUB_TOKEN: 't' }, { fetchFn: g, ...noWait }), /Actions: Read and write/);
  assert.equal(g.calls.length, 1);
});

test('retryAfterMs ignores missing or bad headers', () => {
  assert.equal(retryAfterMs(new Response('', { headers: { 'retry-after': '3' } })), 3000);
  assert.equal(retryAfterMs(new Response('')), null);
  assert.equal(retryAfterMs(new Response('', { headers: { 'retry-after': 'soon' } })), null);
});

test('dispatch gives each request a timeout signal and retries when it fires', async () => {
  const signals = [];
  const f = async (url, init) => {
    signals.push(init.signal);
    if (signals.length === 1) throw new DOMException('The operation timed out.', 'TimeoutError');
    return new Response(null, { status: 204 });
  };
  await dispatch(target, { GITHUB_TOKEN: 't' }, { fetchFn: f, ...noWait });
  assert.equal(signals.length, 2);
  assert.ok(signals.every((x) => x instanceof AbortSignal));
});

test('dispatch gives up after the retries', async () => {
  const f = fakeFetch([{ status: 503, body: 'down' }]);
  await assert.rejects(dispatch(target, { GITHUB_TOKEN: 't' }, { fetchFn: f, ...noWait }), /503/);
  assert.equal(f.calls.length, 3);
});

test('dispatch does not retry 4xx and explains the status', async () => {
  const f = fakeFetch([{ status: 422, body: '{"message":"Workflow does not have \'workflow_dispatch\' trigger"}' }]);
  await assert.rejects(dispatch(target, { GITHUB_TOKEN: 't' }, { fetchFn: f, ...noWait }), /workflow_dispatch/);
  assert.equal(f.calls.length, 1);
  const g = fakeFetch([{ status: 404 }]);
  await assert.rejects(dispatch(target, { GITHUB_TOKEN: 't' }, { fetchFn: g, ...noWait }), /not found/);
});

test('dispatch fails clearly when the secret is missing, without calling GitHub', async () => {
  const f = fakeFetch([{ status: 204 }]);
  await assert.rejects(dispatch(target, {}, { fetchFn: f, ...noWait }), /secret GITHUB_TOKEN is not set/);
  assert.equal(f.calls.length, 0);
});

test('runCron starts only the targets for that cron, plus catch-all targets', async () => {
  const f = fakeFetch([{ status: 204 }]);
  const env = {
    GITHUB_TOKEN: 't',
    TARGETS: [
      { repo: 'a/one', workflow: 'x.yml', cron: '0 6 * * *' },
      { repo: 'a/two', workflow: 'y.yml', cron: ['0 7 * * *', '0  6 * * *'] },
      { repo: 'a/three', workflow: 'z.yml', cron: '0 8 * * *' },
      { repo: 'a/all', workflow: 'w.yml' },
    ],
  };
  const r = await runCron('0 6 * * *', env, { fetchFn: f, ...noWait });
  assert.deepEqual(f.calls.map((c) => c.url.split('/')[5]).sort(), ['all', 'one', 'two']);
  assert.equal(r.started.length, 3);
  assert.equal(r.failed.length, 0);
});

test('runCron accepts TARGETS as a JSON string and a single object', async () => {
  const f = fakeFetch([{ status: 204 }]);
  const r = await runCron('1 * * * *', { GITHUB_TOKEN: 't', TARGETS: JSON.stringify(target) }, { fetchFn: f, ...noWait });
  assert.equal(r.started.length, 1);
});

test('runCron reports failures per target and still starts the others', async () => {
  const f = fakeFetch([{ status: 204 }]);
  const env = { GITHUB_TOKEN: 't', TARGETS: [target, { ...target, repo: 'me/other', token: 'MISSING' }] };
  const r = await runCron('1 * * * *', env, { fetchFn: f, ...noWait });
  assert.equal(r.started.length, 1);
  assert.match(r.failed[0], /MISSING/);
});

test('runCron rejects a bad TARGETS list before calling GitHub', async () => {
  const f = fakeFetch([{ status: 204 }]);
  const env = { GITHUB_TOKEN: 't', TARGETS: [{ repo: 'no-slash', workflow: '.github/workflows/a.yml' }] };
  await assert.rejects(runCron('1 * * * *', env, { fetchFn: f, ...noWait }), /owner\/name[\s\S]*file name only/);
  assert.equal(f.calls.length, 0);
});

test('scheduled throws when a dispatch fails, so Cloudflare marks the run failed', async () => {
  const env = { TARGETS: [target] };
  await assert.rejects(worker.scheduled({ cron: '1 * * * *' }, env), /1 of 1 dispatches failed/);
});

test('fetch has no routes', async () => {
  const res = await worker.fetch(new Request('https://x.example/'));
  assert.equal(res.status, 404);
});

test('alertFailures posts the failures to the webhook only when configured and something failed', async () => {
  const f = fakeFetch([{ status: 200 }]);
  assert.equal(await alertFailures(['a failed'], 2, '0 6 * * 1', {}, { fetchFn: f }), false);
  assert.equal(await alertFailures([], 2, '0 6 * * 1', { ALERT_WEBHOOK_URL: 'https://h.example/x' }, { fetchFn: f }), false);
  assert.equal(f.calls.length, 0);
  const ok = await alertFailures(['me/site deploy.yml: boom'], 2, '0 6 * * 1', { ALERT_WEBHOOK_URL: 'https://h.example/x' }, { fetchFn: f });
  assert.equal(ok, true);
  assert.equal(f.calls[0].url, 'https://h.example/x');
  assert.match(f.calls[0].body.text, /1 of 2 dispatches failed.*boom/s);
  assert.equal(f.calls[0].body.content, f.calls[0].body.text);
});

test('alertFailures never throws when the webhook is down', async () => {
  const f = fakeFetch([new Error('down')]);
  const env = { ALERT_WEBHOOK_URL: 'https://h.example/x' };
  assert.equal(await alertFailures(['x'], 1, 'c', env, { fetchFn: f }), false);
});

test('alertFailures gives up on a webhook that never answers', async () => {
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const env = { ALERT_WEBHOOK_URL: 'https://h.example/x' };
  // AbortSignal.timeout does not keep the event loop alive, so hold it open while the test waits.
  const keepAlive = setInterval(() => {}, 5);
  try {
    assert.equal(await alertFailures(['x'], 1, 'c', env, { fetchFn: hang, timeoutMs: 20 }), false);
  } finally {
    clearInterval(keepAlive);
  }
});
