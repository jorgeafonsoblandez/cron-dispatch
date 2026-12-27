import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextRuns, parseCron } from '../src/schedule.js';

const iso = (list) => list.map((d) => d.toISOString());
const from = new Date('2026-12-28T10:30:45Z');

test('daily cron: next runs are strictly after now', () => {
  assert.deepEqual(iso(nextRuns('0 6 * * *', from, 2)), ['2026-12-29T06:00:00.000Z', '2026-12-30T06:00:00.000Z']);
});

test('a run at exactly the current minute is not returned', () => {
  assert.equal(nextRuns('30 10 * * *', new Date('2026-12-28T10:30:00Z'), 1)[0].toISOString(), '2026-12-29T10:30:00.000Z');
});

test('steps and lists', () => {
  assert.deepEqual(iso(nextRuns('*/20 11 * * *', from, 4)), [
    '2026-12-28T11:00:00.000Z', '2026-12-28T11:20:00.000Z', '2026-12-28T11:40:00.000Z', '2026-12-29T11:00:00.000Z',
  ]);
  assert.deepEqual(iso(nextRuns('5,35 12 * * *', from, 2)), ['2026-12-28T12:05:00.000Z', '2026-12-28T12:35:00.000Z']);
});

test('weekday ranges and names; 0 and 7 are both Sunday', () => {
  // 2026-12-28 is a Monday.
  assert.deepEqual(iso(nextRuns('0 9 * * mon-fri', from, 5)).map((s) => s.slice(0, 10)),
    ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-04']);
  assert.equal(nextRuns('0 0 * * 7', from, 1)[0].toISOString(), '2027-01-03T00:00:00.000Z');
  assert.equal(nextRuns('0 0 * * 0', from, 1)[0].toISOString(), '2027-01-03T00:00:00.000Z');
});

test('day of month and weekday both set: either matches', () => {
  assert.deepEqual(iso(nextRuns('0 0 1 * mon', from, 3)).map((s) => s.slice(0, 10)), ['2027-01-01', '2027-01-04', '2027-01-11']);
});

test('month names and leap day', () => {
  assert.equal(nextRuns('0 0 1 jan *', from, 1)[0].toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(nextRuns('0 0 29 2 *', from, 1)[0].toISOString(), '2028-02-29T00:00:00.000Z');
});

test('bad expressions throw', () => {
  for (const bad of ['* * * *', '60 * * * *', '* 24 * * *', '*/0 * * * *', '5-1 * * * *', 'a * * * *', '1//2 * * * *']) {
    assert.throws(() => parseCron(bad), undefined, bad);
  }
});
