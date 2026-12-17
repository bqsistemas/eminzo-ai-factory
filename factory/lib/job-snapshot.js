// The `job.snapshot` v1 event of one job: what the engine would tell the web about it, built from the job's own data
// (the `data` column of the local index) and nothing else. The shape is the pinned contract in contracts/ (see
// job-snapshot-v1.source.json for where it comes from); it is the allowlist: only the fields it lists are copied, one by
// one, also inside nested objects and lists. A job is NEVER cloned and then stripped, so a field added to job.json later
// does not leave the machine unless the contract lists it. No network, no process, no hostname.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { jobRepos } from '../job-repos.js';
import { checkSchema, validate } from './json-schema.js';
import { stageLogOf } from './index-db.js';
import { countBlockers } from './state/jobs.js';
import { readText } from './util.js';

let loaded = null;

/** The pinned contract (a batch of events), loaded once and checked: it throws when the validator does not know a keyword of it. */
export function snapshotSchema() {
  if (loaded) return loaded;
  const schema = JSON.parse(readFileSync(new URL('./contracts/job-snapshot-v1.schema.json', import.meta.url), 'utf8'));
  loaded = checkSchema(schema);
  return loaded;
}

const eventSchema = () => snapshotSchema().properties.events.items;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.hasOwn(o, k);
const SLUG = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/;

/** `{ host, owner, name }` of an `owner/name` GitHub slug, or null. */
function repoOf(slug) {
  const m = SLUG.exec(String(slug ?? ''));
  return m && !/^\.{1,2}$/.test(m[2]) ? { host: 'github.com', owner: m[1], name: m[2] } : null;
}

/**
 * The event id: `github.com/<owner>/<name>#<issue>@<updated>` (owner and name lowercased), or null when a part is missing.
 * `repo` is `owner/name`.
 */
export function eventId({ repo, issue, updated } = {}) {
  const parts = repoOf(repo);
  if (!parts || !Number.isSafeInteger(issue) || issue < 1 || typeof updated !== 'string' || !updated) return null;
  return `github.com/${parts.owner.toLowerCase()}/${parts.name.toLowerCase()}#${String(issue)}@${updated}`;
}

/**
 * The blockers of each review: `{ [round]: { [lens]: count } }` from `round-<n>/review-<lens>.md` (n >= 1), or null when the
 * job folder cannot be read. Only counts come out of the files.
 */
export function blockersOf(folder) {
  let names;
  try { names = readdirSync(folder); } catch { return null; }
  const out = {};
  for (const name of names.sort()) {
    const round = /^round-([1-9]\d*)$/.exec(name)?.[1];
    if (!round) continue;
    let files;
    try { files = readdirSync(join(folder, name)); } catch { continue; }
    for (const file of files.sort()) {
      const lens = file.match(/^review-([a-z][\w-]*)\.md$/)?.[1];
      if (!lens) continue;
      const text = readText(join(folder, name, file));
      if (text === null) continue;
      (out[String(Number(round))] ??= {})[lens] = countBlockers(text);
    }
  }
  return out;
}

/** Copies from `value` only what `node` (a schema) lists. Anything else is dropped; a shape that does not fit is dropped. */
function pick(node, value) {
  if (value === undefined || typeof node !== 'object' || node === null) return undefined;
  if (Array.isArray(node.anyOf)) {
    const wanted = Array.isArray(value) ? (n) => n.items !== undefined : isObject(value) ? (n) => n.properties || n.patternProperties : null;
    if (!wanted) return value === null || typeof value !== 'object' ? value : undefined;
    const alt = node.anyOf.find((n) => isObject(n) && wanted(n));
    return alt ? pick(alt, value) : undefined;
  }
  if (Array.isArray(value)) return node.items === undefined ? undefined : value.map((item) => pick(node.items, item)).filter((item) => item !== undefined);
  if (isObject(value)) {
    if (!node.properties && !node.patternProperties) return undefined;
    const out = {};
    for (const key of Object.keys(value)) {
      let sub = node.properties && own(node.properties, key) ? node.properties[key] : undefined;
      if (sub === undefined) {
        const pattern = Object.keys(node.patternProperties ?? {}).find((source) => new RegExp(source, 'u').test(key));
        if (pattern !== undefined) sub = node.patternProperties[pattern];
      }
      if (sub === undefined) continue;
      const picked = pick(sub, value[key]);
      if (picked !== undefined) out[key] = picked;
    }
    return out;
  }
  return value;
}

/** The blockers of the snapshot: a round whose counts are all 0 says nothing and is left out; no rounds left, no `blockers`. */
function blockerCounts(blockers) {
  if (!isObject(blockers)) return undefined;
  const out = {};
  for (const [round, lenses] of Object.entries(blockers)) {
    if (isObject(lenses) && Object.values(lenses).some((n) => n > 0)) out[round] = lenses;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * `value` rebuilt with exactly the keys `node` (an object schema) lists, when what is left is valid for it; otherwise undefined. The
 * limits (bounds, enums, the date format, the key set) are the pinned contract's own, read from `node`, never repeated here.
 */
function wellFormed(node, value) {
  if (!isObject(value) || !node?.properties) return undefined;
  const out = {};
  for (const key of Object.keys(node.properties)) if (own(value, key) && value[key] !== undefined) out[key] = value[key];
  return validate(node, out).length === 0 ? out : undefined;
}

/** The well-formed entries of `job.gate_runs` (newest of them, up to the contract's limit), or undefined when there is none to send. */
function gateRunsOf(node, runs) {
  if (!Array.isArray(runs)) return undefined;
  const kept = runs.map((run) => wellFormed(node.items, run)).filter((run) => run !== undefined).slice(-node.maxItems);
  return kept.length ? kept : undefined;
}

/**
 * The `job.snapshot` event of a job. `repo` is its repository as `owner/name`, `blockers` is `blockersOf(folder)`.
 * Pure. Throws an Error (with a fixed message, never a value of the job) when the job cannot be told apart in the web:
 * no repository, no event id or a repository of the plan without a GitHub name.
 */
export function buildSnapshot(job, { repo, blockers } = {}) {
  if (!isObject(job)) throw new Error('the job data is not an object');
  const slug = repoOf(repo);
  if (!slug) throw new Error('the repository is not a GitHub owner/name');
  const id = eventId({ repo, issue: job.issue, updated: job.updated });
  if (id === null) throw new Error('the job has no issue number or no updated time');

  const schema = eventSchema();
  const jobSchema = schema.properties.job;
  const source = {};
  for (const key of Object.keys(jobSchema.properties)) if (own(job, key) && job[key] !== undefined) source[key] = job[key];
  source.repo = slug;
  source.stage_log = stageLogOf(job);
  // A yes/no, never the reasons. A job that never had the key leaves it out (the pinned fixtures do the same).
  if (job.person_merge === undefined) delete source.person_merge;
  else source.person_merge = Array.isArray(job.person_merge) && job.person_merge.length > 0;
  // The gate and test numbers are rebuilt entry by entry and checked against the contract: job.json is a local file that can be old,
  // hand-edited or damaged, and one bad value must cost that field, never the sync of the whole batch.
  delete source.gate_runs;
  delete source.tests;
  const gateRuns = gateRunsOf(jobSchema.properties.gate_runs, job.gate_runs);
  if (gateRuns) source.gate_runs = gateRuns;
  const tests = wellFormed(jobSchema.properties.tests, job.tests);
  if (tests) source.tests = tests;
  const counts = blockerCounts(blockers);
  if (counts) source.blockers = counts; else delete source.blockers;
  if (Array.isArray(job.repos) && job.repos.length) {
    source.repos = jobRepos(job).map((entry) => {
      const entryRepo = entry.main ? slug : repoOf(entry.slug);
      if (!entryRepo) throw new Error('a repository of the plan is not a GitHub owner/name');
      const out = { repo: entryRepo, role: entry.role, main: Boolean(entry.main), pr: entry.pr ?? null, merged: entry.merged === true };
      // `job.tests.repos` is keyed by the repository's name, `main` for the main one when the plan gives it none (`jobTestCounts`).
      const byRepo = isObject(job.tests?.repos) ? job.tests.repos : {};
      const key = entry.name ?? 'main';
      const entryTests = own(byRepo, key) ? wellFormed(jobSchema.properties.repos.items.properties.tests, byRepo[key]) : undefined;
      if (entryTests) out.tests = entryTests;
      return out;
    });
  } else {
    delete source.repos;
  }

  return pick(schema, {
    type: schema.properties.type.const,
    schema: schema.properties.schema.const,
    event_id: id,
    job: source,
  });
}

// The envelope the pinned schema validates (a batch of events); the fixtures are single events, so one is wrapped here.
const ENVELOPE_ID = '00000000-0000-4000-8000-000000000000';
const PREFIX = '/events/0';

/** The errors of one snapshot against the pinned contract: `[{ path, keyword }]` (path relative to the event, no values), `[]` when valid. */
export function validateSnapshot(snapshot) {
  const batch = { schema_version: 1, batch_id: ENVELOPE_ID, priority: 'live', events: [snapshot] };
  return validate(snapshotSchema(), batch).map(({ path, keyword }) => ({ path: path.startsWith(PREFIX) ? path.slice(PREFIX.length) : path, keyword }));
}
