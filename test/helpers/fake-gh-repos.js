// A fake `gh` that knows SEVERAL repositories (FACTORY_GH points at it), for the cross-repo tests. It understands `--repo
// owner/name` (without it a call is about `state.main`), keeps every issue, comment and pull request in a JSON file and logs
// every call with the GH_TOKEN it was made with. It never talks to GitHub.
//
//   state = { viewer, main, tokens: { <account>: <token> }, tokenViewers: { <token>: <login> },
//             repos: { '<owner/name>': { labels: ['factory'], issues: [issue], prs: [pr] } },
//             unreachable: false | true, hang: false, fail: { '<args prefix>': 'message' }, failLabels: 'message' (every `pr edit --add-label` and `label create` fails) }
//   issue = { number, title, body, author: { login }, authorAssociation, state: 'OPEN'|'CLOSED', stateReason, labels: [{ name }],
//             comments: [{ author: { login }, body, viewerDidAuthor, createdAt }], updatedAt, closedBy: [{ number }] }
//   pr    = { number, state: 'OPEN'|'MERGED'|'CLOSED', mergedAt, updatedAt, baseRefName (default: the repository's `defaultBranch`, main),
//             isDraft, title, body, headRefName, isCrossRepository, headRepositoryOwner: { login }, reviews: [], comments: [] }
//             (`pr(number, extra)` builds one; `pr list --head/--state`, `pr create`, `pr ready`, `pr comment`, `pr edit` and `pr merge` act on it)
//   issue.closedBy entries get `url` https://github.com/<repo>/pull/<n> unless they set their own (a foreign reference sets another repo)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const issue = (number, extra = {}) => ({
  number, title: `Issue ${number}`, body: '', author: { login: 'alice' }, authorAssociation: 'OWNER', state: 'OPEN', stateReason: null,
  labels: [{ name: 'factory' }], comments: [], updatedAt: new Date().toISOString(), closedBy: [], ...extra,
});

export const pr = (number, extra = {}) => ({
  number, state: 'OPEN', isDraft: true, title: `PR ${number}`, body: '', mergedAt: null, updatedAt: new Date().toISOString(), headRefName: `factory/pr-${number}`,
  isCrossRepository: false, headRepositoryOwner: { login: 'acme' }, reviews: [], comments: [], ...extra,
});

/**
 * @param {string} dir where the fake lives
 * @param {object} state see the header; `repos[repo]` defaults to `{ labels: ['factory'], issues: [], prs: [] }`
 */
export function fakeGhRepos(dir, state) {
  mkdirSync(dir, { recursive: true });
  const stateFile = join(dir, 'gh-state.json');
  const logFile = join(dir, 'gh-log.jsonl');
  const full = { viewer: 'alice', main: 'acme/main', tokens: {}, tokenViewers: {}, unreachable: false, hang: false, fail: {}, ...state, repos: state.repos ?? {} };
  writeFileSync(stateFile, JSON.stringify(full, null, 2));
  writeFileSync(logFile, '');
  const gh = join(dir, 'gh');
  writeFileSync(gh, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8'));
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const flags = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const entry = { args, token: process.env.GH_TOKEN ?? null };
if (flag('--body-file') !== undefined) entry.body = fs.readFileSync(flag('--body-file'), 'utf8');
const repoName = (flag('--repo') ?? (args[0] === 'repo' && args[1] === 'view' ? args[2] : null) ?? state.main).toLowerCase();
entry.repo = repoName;
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + '\\n');
const save = () => fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(state, null, 2));
const out = (value) => process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));
const fail = (msg) => { process.stderr.write(msg + '\\n'); process.exit(1); };
const viewer = () => state.tokenViewers[process.env.GH_TOKEN] ?? state.viewer;
const key = Object.keys(state.repos).find((k) => k.toLowerCase() === repoName);
const repo = key ? state.repos[key] : null;
const [a, b, c] = args;
if (a === 'auth' && b === 'token') {
  const token = state.tokens[flag('--user')];
  if (!token) fail('no token for ' + flag('--user'));
  out(token + '\\n');
  return;
}
for (const [prefix, msg] of Object.entries(state.fail)) if (args.join(' ').startsWith(prefix)) fail(msg);
if (state.failLabels && ((a === 'pr' && b === 'edit' && args.includes('--add-label')) || (a === 'label' && b === 'create'))) fail(state.failLabels);
if (state.hang && flag('--repo')) { setTimeout(() => {}, 60000); return; }
if (state.unreachable && flag('--repo')) fail('error connecting to api.github.com');
if (a === 'api' && b === 'user') { out(viewer() + '\\n'); return; }
const apiIssue = /^repos\\/([^/]+\\/[^/]+)\\/issues\\/(\\d+)$/.exec(b ?? '');
if (a === 'api' && apiIssue) {
  const target = state.repos[Object.keys(state.repos).find((k) => k.toLowerCase() === apiIssue[1].toLowerCase())];
  const found = target?.issues.find((i) => String(i.number) === apiIssue[2]);
  if (!found) fail('HTTP 404: Not Found');
  out((found.authorAssociation ?? 'NONE') + '\\n');
  return;
}
if (!repo) fail('GraphQL: Could not resolve to a Repository with the name ' + repoName);
const find = (n) => repo.issues.find((i) => String(i.number) === String(n));
if (a === 'issue' && b === 'list') {
  const states = flag('--state') ?? 'open';
  const labels = flags('--label');
  const mine = flag('--author') === '@me';
  const found = repo.issues.filter((i) => (states === 'all' || i.state.toLowerCase() === states) && labels.every((l) => i.labels.some((x) => x.name === l)) && (!mine || i.author.login === viewer()));
  out(found);
} else if (a === 'issue' && b === 'view') {
  const found = find(c);
  if (!found) fail('could not resolve to an issue or pull request with the number of ' + c);
  out({ ...found, comments: (found.comments ?? []).map((cm) => ({ ...cm, viewerDidAuthor: cm.author?.login === viewer() })), closedByPullRequestsReferences: (found.closedBy ?? []).map((p) => ({ url: 'https://github.com/' + (key ?? repoName) + '/pull/' + p.number, ...p })) });
} else if (a === 'issue' && b === 'create') {
  for (const l of flags('--label')) if (!(repo.labels ?? []).includes(l)) fail("could not add label: '" + l + "' not found");
  const number = Math.max(0, ...repo.issues.map((i) => i.number)) + 1;
  repo.issues.push({ number, title: flag('--title'), body: entry.body, author: { login: viewer() }, authorAssociation: 'OWNER', state: 'OPEN', stateReason: null,
    labels: flags('--label').map((name) => ({ name })), comments: [], updatedAt: new Date().toISOString(), closedBy: [] });
  save();
  out('https://github.com/' + (key ?? repoName) + '/issues/' + number + '\\n');
} else if (a === 'issue' && b === 'comment') {
  const found = find(c);
  if (!found) fail('could not resolve to an issue or pull request with the number of ' + c);
  found.comments.push({ author: { login: viewer() }, body: entry.body, viewerDidAuthor: true, createdAt: new Date().toISOString() });
  found.updatedAt = new Date().toISOString();
  save();
} else if (a === 'issue' && b === 'close') {
  const found = find(c);
  if (!found) fail('no such issue');
  found.state = 'CLOSED';
  found.stateReason = (flag('--reason') ?? 'completed').toUpperCase().replace(/ /g, '_');
  save();
} else if (a === 'issue' && b === 'edit') {
  const found = find(c);
  if (!found) fail('no such issue');
  const add = flag('--add-label');
  if (add) { if (!(repo.labels ?? []).includes(add)) fail("could not add label: '" + add + "' not found"); found.labels.push({ name: add }); }
  const remove = flag('--remove-label');
  if (remove) found.labels = found.labels.filter((l) => l.name !== remove);
  save();
} else if (a === 'pr' && b === 'view') {
  const found = (repo.prs ?? []).find((p) => String(p.number) === String(c));
  if (!found) fail('no pull request found');
  out({ baseRefName: repo.defaultBranch ?? 'main', ...found });
} else if (a === 'pr' && b === 'list') {
  const states = flag('--state') ?? 'open';
  const head = flag('--head');
  out((repo.prs ?? []).filter((p) => (states === 'all' || p.state.toLowerCase() === states) && (!head || p.headRefName === head)));
} else if (a === 'pr' && b === 'create') {
  repo.prs = repo.prs ?? [];
  const number = Math.max(0, ...repo.prs.map((p) => p.number)) + 1;
  repo.prs.push({ number, state: 'OPEN', isDraft: args.includes('--draft'), title: flag('--title'), body: entry.body, mergedAt: null, updatedAt: new Date().toISOString(),
    baseRefName: flag('--base'), headRefName: flag('--head'), isCrossRepository: false, headRepositoryOwner: { login: (key ?? repoName).split('/')[0] }, reviews: [], comments: [] });
  save();
  out('https://github.com/' + (key ?? repoName) + '/pull/' + number + '\\n');
} else if (a === 'pr' && ['ready', 'comment', 'edit', 'merge'].includes(b)) {
  const found = (repo.prs ?? []).find((p) => String(p.number) === String(c));
  if (!found) fail('no pull request found');
  if (b === 'ready') found.isDraft = false;
  else if (b === 'comment') found.comments.push({ author: { login: viewer() }, authorAssociation: 'OWNER', body: entry.body, createdAt: new Date().toISOString() });
  else if (b === 'edit') {
    const add = flag('--add-label');
    if (add) {
      if (!(repo.labels ?? []).includes(add)) fail("'" + add + "' not found");
      found.labels = found.labels ?? [];
      if (!found.labels.some((l) => l.name === add)) found.labels.push({ name: add });
    }
    if (entry.body !== undefined) found.body = entry.body;
  }
  else { found.state = 'MERGED'; found.mergedAt = new Date().toISOString(); }
  found.updatedAt = new Date().toISOString();
  save();
} else if (a === 'label' && b === 'create') {
  repo.labels = repo.labels ?? [];
  if (!repo.labels.includes(c)) repo.labels.push(c);
  save();
} else if (a === 'repo' && b === 'view') {
  out({ defaultBranchRef: { name: repo.defaultBranch ?? 'main' } });
} else fail('unexpected gh call: ' + args.join(' '));
`, { mode: 0o755 });
  const read = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const calls = () => readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return {
    gh,
    state: read,
    setState(fn) { const s = read(); fn(s); writeFileSync(stateFile, JSON.stringify(s, null, 2)); },
    calls,
    creates: () => calls().filter((c) => c.args[0] === 'issue' && c.args[1] === 'create'),
    repoIssues: (name) => read().repos[name].issues,
    resetLog: () => writeFileSync(logFile, ''),
  };
}
