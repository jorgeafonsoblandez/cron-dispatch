// Checks wrangler.jsonc before you deploy: TARGETS is valid, and every target cron is a real trigger.
// Usage: node scripts/check.mjs [path/to/wrangler.jsonc] [--next[=N]]
// --next lists the next N (default 3) fire times in UTC for every cron, and the targets each one starts.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkCrons, normCron, parseTargets, targetsFor, validateTargets } from '../src/config.js';
import { nextRuns } from '../src/schedule.js';

// Remove line and block comments and trailing commas outside strings, so JSON.parse can read JSONC.
export function stripJsonc(text) {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i++;
    } else if (ch === '"') {
      inString = true;
      out += ch;
      i++;
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
    } else {
      out += ch;
      i++;
    }
  }
  // Second pass, comments gone: drop trailing commas (a comma followed only by whitespace and } or ]).
  let clean = '';
  inString = false;
  for (let j = 0; j < out.length; j++) {
    const ch = out[j];
    if (inString) {
      clean += ch;
      if (ch === '\\') {
        clean += out[++j] ?? '';
      } else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      clean += ch;
    } else if (ch === ',') {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k++;
      if (out[k] !== '}' && out[k] !== ']') clean += ch;
    } else clean += ch;
  }
  return clean;
}

export function checkConfig(config) {
  const errors = [];
  let warnings = [];
  let targets;
  try {
    targets = parseTargets(config.vars?.TARGETS);
  } catch (err) {
    return { errors: [`vars.${err.message}`], warnings };
  }
  errors.push(...validateTargets(targets));
  if (errors.length === 0) {
    const crons = checkCrons(targets, config.triggers?.crons);
    errors.push(...crons.errors);
    warnings = crons.warnings;
  }
  return { errors, warnings, targets };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const nextArg = args.find((a) => a === '--next' || a.startsWith('--next='));
  const count = nextArg?.includes('=') ? Number(nextArg.split('=')[1]) : 3;
  if (nextArg && !(Number.isInteger(count) && count > 0)) {
    console.error('--next=N needs a positive whole number.');
    process.exit(2);
  }
  const path = args.find((a) => !a.startsWith('--')) || 'wrangler.jsonc';
  let config;
  try {
    config = JSON.parse(stripJsonc(readFileSync(path, 'utf8')));
  } catch (err) {
    console.error(`Cannot read ${path}: ${err.message}`);
    process.exit(2);
  }
  const { errors, warnings, targets } = checkConfig(config);
  for (const w of warnings) console.warn(`warning: ${w}`);
  for (const e of errors) console.error(`error: ${e}`);
  if (errors.length) process.exit(1);
  console.log(`OK: ${targets.length} target(s) on ${config.triggers.crons.length} cron(s).`);
  if (nextArg) {
    const now = new Date();
    for (const cron of config.triggers.crons) {
      console.log(`\n${cron}  (UTC)`);
      let runs;
      try {
        runs = nextRuns(cron, now, count);
      } catch (err) {
        console.error(`  cannot read this cron: ${err.message}`);
        process.exit(1);
      }
      for (const d of runs) console.log(`  ${d.toISOString().replace('T', ' ').slice(0, 16)}`);
      const names = targetsFor(targets, normCron(cron)).map((t) => `${t.repo} ${t.workflow}`);
      console.log(`  starts: ${names.join(', ') || 'nothing'}`);
    }
  }
}
