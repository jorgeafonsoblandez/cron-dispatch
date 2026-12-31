// Reads and checks the TARGETS list. Shared by the Worker and scripts/check.mjs.

import { parseCron } from './schedule.js';

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SECRET_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const DEFAULT_TOKEN = 'GITHUB_TOKEN';

/** Collapse runs of whitespace so "0  6 * * *" and "0 6 * * *" compare equal. */
export function normCron(cron) {
  return String(cron).trim().split(/\s+/).join(' ');
}

/** The crons a target runs on, normalised; an empty list means "every cron". */
export function targetCrons(target) {
  if (target.cron === undefined || target.cron === null) return [];
  const list = Array.isArray(target.cron) ? target.cron : [target.cron];
  return list.map(normCron);
}

/** TARGETS may arrive as an array (a JSON var) or as a JSON string (a secret or a .dev.vars line). */
export function parseTargets(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch (err) {
      throw new Error(`TARGETS is not valid JSON: ${err.message}`);
    }
  }
  if (value && !Array.isArray(value) && typeof value === 'object') value = [value];
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('TARGETS must be a non-empty list of {repo, workflow} objects.');
  }
  return value;
}

/** Problems with the list, one string each. An empty array means the list is usable. */
export function validateTargets(targets) {
  const errors = [];
  targets.forEach((t, i) => {
    const at = `TARGETS[${i}]`;
    if (!t || typeof t !== 'object' || Array.isArray(t)) {
      errors.push(`${at}: must be an object.`);
      return;
    }
    if (typeof t.repo !== 'string' || !REPO_RE.test(t.repo)) {
      errors.push(`${at}: "repo" must look like "owner/name", got ${JSON.stringify(t.repo)}.`);
    }
    if (typeof t.workflow !== 'string' && typeof t.workflow !== 'number') {
      errors.push(`${at}: "workflow" must be a workflow file name such as "deploy.yml" or its numeric id.`);
    } else if (typeof t.workflow === 'string' && (t.workflow.trim() === '' || t.workflow.includes('/'))) {
      errors.push(`${at}: "workflow" is the file name only ("deploy.yml"), not a path.`);
    }
    if (t.ref !== undefined && (typeof t.ref !== 'string' || t.ref.trim() === '')) {
      errors.push(`${at}: "ref" must be a branch or tag name.`);
    }
    if (t.inputs !== undefined) {
      if (!t.inputs || typeof t.inputs !== 'object' || Array.isArray(t.inputs)) {
        errors.push(`${at}: "inputs" must be an object of name: value.`);
      } else {
        for (const [k, v] of Object.entries(t.inputs)) {
          if (!['string', 'number', 'boolean'].includes(typeof v)) {
            errors.push(`${at}: input "${k}" must be a string, number or boolean.`);
          }
        }
      }
    }
    if (t.cron !== undefined) {
      const list = Array.isArray(t.cron) ? t.cron : [t.cron];
      for (const c of list) {
        if (typeof c !== 'string' || normCron(c).split(' ').length !== 5) {
          errors.push(`${at}: "cron" ${JSON.stringify(c)} must be a 5-field cron string copied from triggers.crons.`);
        }
      }
    }
    if (t.token !== undefined && (typeof t.token !== 'string' || !SECRET_RE.test(t.token))) {
      errors.push(`${at}: "token" is the name of a secret such as "GITHUB_TOKEN", not the token itself.`);
    }
  });
  return errors;
}

/** Targets that should run for this cron firing. */
export function targetsFor(targets, cron) {
  const c = normCron(cron);
  return targets.filter((t) => {
    const crons = targetCrons(t);
    return crons.length === 0 || crons.includes(c);
  });
}

/**
 * Cross-check TARGETS against the Worker's triggers.crons. A target cron that is not a trigger never fires,
 * and Cloudflare gives no warning about it, so that is an error. A trigger no target uses is a warning.
 */
export function checkCrons(targets, triggerCrons) {
  const errors = [];
  const warnings = [];
  const triggers = (triggerCrons || []).map(normCron);
  if (triggers.length === 0) errors.push('triggers.crons is empty: the Worker will never run.');
  for (const c of new Set(triggers)) {
    try {
      parseCron(c);
    } catch (err) {
      errors.push(`triggers.crons "${c}" is not a valid cron: ${err.message}.`);
    }
  }
  const used = new Set();
  let catchAll = false;
  targets.forEach((t, i) => {
    const crons = targetCrons(t);
    if (crons.length === 0) catchAll = true;
    for (const c of crons) {
      used.add(c);
      if (!triggers.includes(c)) {
        errors.push(`TARGETS[${i}] (${t.repo}) uses cron "${c}", which is not in triggers.crons, so it never runs.`);
      }
    }
  });
  if (!catchAll) {
    for (const c of triggers) {
      if (!used.has(c)) warnings.push(`Cron "${c}" in triggers.crons starts no target.`);
    }
  }
  return { errors, warnings };
}
