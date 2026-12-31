import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkConfig, stripJsonc } from '../scripts/check.mjs';
import { checkCrons, validateTargets } from '../src/config.js';

test('stripJsonc removes comments and trailing commas but keeps them inside strings', () => {
  const text = `{
    // line comment
    "a": "http://x.example/*not a comment*/", /* block */
    "b": "quote \\" // still string",
    "c": [1, 2,],
  }`;
  assert.deepEqual(JSON.parse(stripJsonc(text)), {
    a: 'http://x.example/*not a comment*/',
    b: 'quote " // still string',
    c: [1, 2],
  });
});

test('the shipped wrangler.jsonc passes the check', () => {
  const config = JSON.parse(stripJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')));
  const { errors, warnings } = checkConfig(config);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('validateTargets catches common mistakes', () => {
  const errors = validateTargets([
    { repo: 'owner/name', workflow: 'ok.yml' },
    { repo: 'https://github.com/a/b', workflow: 'a.yml' },
    { repo: 'a/b', workflow: '.github/workflows/a.yml' },
    { repo: 'a/b', workflow: 'a.yml', cron: '0 6 * *' },
    { repo: 'a/b', workflow: 'a.yml', token: 'ghp_abc123-secret' },
    { repo: 'a/b', workflow: 'a.yml', inputs: { x: { nested: 1 } } },
    { repo: 'a/b', workflow: 1234 },
  ]);
  assert.equal(errors.length, 5);
  assert.match(errors.join('\n'), /TARGETS\[1\]/);
  assert.doesNotMatch(errors.join('\n'), /TARGETS\[0\]|TARGETS\[6\]/);
});

test('checkCrons: a target cron that is not a trigger is an error; an unused trigger is a warning', () => {
  const targets = [{ repo: 'a/b', workflow: 'a.yml', cron: '0 6 * * *' }];
  const r = checkCrons(targets, ['0  6 * * *', '30 1 * * *']);
  assert.deepEqual(r.errors, []);
  assert.equal(r.warnings.length, 1);
  const bad = checkCrons(targets, ['0 7 * * *']);
  assert.match(bad.errors[0], /never runs/);
  assert.deepEqual(checkCrons([{ repo: 'a/b', workflow: 'a.yml' }], ['0 7 * * *']).warnings, []);
});

test('checkCrons: a trigger that is not a valid cron is an error, even without --next', () => {
  const targets = [{ repo: 'a/b', workflow: 'a.yml' }];
  const r = checkCrons(targets, ['0 25 * * *', '*/0 * * * *', '0 6 * * *']);
  assert.equal(r.errors.length, 2);
  assert.match(r.errors[0], /"0 25 \* \* \*" is not a valid cron: hour 25 is out of range/);
  assert.deepEqual(checkCrons(targets, ['0 6 * * 1-5']).errors, []);
});
