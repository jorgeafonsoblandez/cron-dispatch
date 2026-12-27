// Next fire times for a 5-field cron expression, in UTC (Cloudflare cron triggers run in UTC).
// Supports *, lists, ranges, steps, and month / weekday names. Zero dependencies.

const NAMES = {
  month: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'],
  dow: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
};

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: NAMES.month, offset: 1 },
  { name: 'day of week', min: 0, max: 7, names: NAMES.dow, offset: 0 },
];

function num(text, field) {
  if (field.names) {
    const i = field.names.indexOf(text.toLowerCase());
    if (i !== -1) return i + field.offset;
  }
  if (!/^\d+$/.test(text)) throw new Error(`bad ${field.name} value "${text}"`);
  const n = Number(text);
  if (n < field.min || n > field.max) throw new Error(`${field.name} ${n} is out of range ${field.min}-${field.max}`);
  return n;
}

function parseField(text, field) {
  const values = new Set();
  for (const part of text.split(',')) {
    const [range, stepText, extra] = part.split('/');
    if (extra !== undefined || part === '') throw new Error(`bad ${field.name} "${text}"`);
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) < 1) throw new Error(`bad step "${stepText}" in ${field.name}`);
      step = Number(stepText);
    }
    let lo;
    let hi;
    if (range === '*') {
      lo = field.min;
      hi = field.name === 'day of week' ? 6 : field.max;
    } else if (range.includes('-')) {
      const [a, b] = range.split('-');
      lo = num(a, field);
      hi = num(b, field);
      if (lo > hi) throw new Error(`${field.name} range "${range}" runs backwards`);
    } else {
      lo = num(range, field);
      hi = stepText !== undefined ? field.max : lo;
    }
    for (let v = lo; v <= hi; v += step) values.add(field.name === 'day of week' && v === 7 ? 0 : v);
  }
  return values;
}

/** Parse "m h dom mon dow" into sets of allowed values. Throws on a bad expression. */
export function parseCron(cron) {
  const parts = String(cron).trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('a cron needs 5 fields');
  const [minute, hour, dom, month, dow] = parts.map((p, i) => parseField(p, FIELDS[i]));
  return { minute, hour, dom, month, dow, domAny: parts[2] === '*', dowAny: parts[4] === '*' };
}

function dayMatches(c, d) {
  const domOk = c.dom.has(d.getUTCDate());
  const dowOk = c.dow.has(d.getUTCDay());
  // Standard cron: when both day fields are restricted, either one may match.
  if (!c.domAny && !c.dowAny) return domOk || dowOk;
  return domOk && dowOk;
}

/** The next `count` fire times (Date objects, UTC) strictly after `from`. */
export function nextRuns(cron, from = new Date(), count = 5) {
  const c = parseCron(cron);
  const out = [];
  const d = new Date(from.getTime());
  d.setUTCSeconds(0, 0);
  d.setUTCMinutes(d.getUTCMinutes() + 1);
  const limit = from.getTime() + 5 * 366 * 24 * 3600 * 1000;
  while (out.length < count && d.getTime() <= limit) {
    if (!c.month.has(d.getUTCMonth() + 1) || !dayMatches(c, d)) {
      d.setUTCHours(0, 0, 0, 0);
      d.setUTCDate(d.getUTCDate() + 1);
    } else if (!c.hour.has(d.getUTCHours())) {
      d.setUTCMinutes(0, 0, 0);
      d.setUTCHours(d.getUTCHours() + 1);
    } else if (!c.minute.has(d.getUTCMinutes())) {
      d.setUTCMinutes(d.getUTCMinutes() + 1);
    } else {
      out.push(new Date(d.getTime()));
      d.setUTCMinutes(d.getUTCMinutes() + 1);
    }
  }
  return out;
}
