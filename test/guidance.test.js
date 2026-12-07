// The guidance snapshot: pure selection, parsing and rendering, and the git part that pins a commit.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describeGuides, parseAdr, parseRulePaths, parseSkill, pinRepo, renderGuidance, selectGuides } from '../factory/lib/guidance.js';

const ENV = {
  ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (root, rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
const NOW = '2026-12-06T10:00:00Z';

/** A bare remote plus one clone holding `files`, pushed to main. */
function repoWith(files, name = 'tienda-web') {
  const dir = mkdtempSync(join(tmpdir(), 'guidance-'));
  const origin = join(dir, `${name}.git`);
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  const clone = join(dir, 'clone');
  mkdirSync(clone);
  git(clone, 'init', '-q', '-b', 'main');
  for (const [rel, text] of Object.entries(files)) put(clone, rel, text);
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'init');
  git(clone, 'remote', 'add', 'origin', origin);
  git(clone, 'push', '-q', 'origin', 'main');
  return { dir, origin, clone };
}

const GUIDES = {
  'CLAUDE.md': '# Rules\nUse the logger.\n',
  'AGENTS.md': '# Agents\n',
  'src/payments/CLAUDE.md': '# Payments\n',
  '.claude/rules/api.md': '---\npaths: src/api/**\n---\nBe strict.\n',
  '.claude/skills/checkout-ux/SKILL.md': '---\nname: checkout-ux\ndescription: Checkout has at most three steps. More detail here.\n---\nBody\n',
  '.claude/skills/checkout-ux/refs/a.md': 'ref\n',
  '.claude/skills/eminzo-factory/SKILL.md': '---\nname: eminzo-factory\ndescription: process\n---\n',
  '.agents/skills/atlas-product/SKILL.md': '---\nname: atlas-product\ndescription: process\n---\n',
  'docs/adr/0007-cart-on-server.md': '# ADR-007 Cart lives on the server\n\n## Status\n\nAccepted\n',
  'docs/adr/README.md': '# ADRs\n',
  'docs/adr/0000-template.md': '# Title\n',
  'factory/review.md': '# Review policy\n',
  'src/app.js': 'x\n',
};

describe('selectGuides', () => {
  test('picks instructions, rules, skills, ADRs, the map and review.md, and skips the factory skills', () => {
    const sel = selectGuides([...Object.keys(GUIDES), 'factory/product-map.md', 'node_modules/x/CLAUDE.md']);
    assert.deepEqual(sel.root, ['AGENTS.md', 'CLAUDE.md']);
    assert.deepEqual(sel.folders, ['src/payments/CLAUDE.md']);
    assert.deepEqual(sel.rules, ['.claude/rules/api.md']);
    assert.deepEqual(sel.skills.map((s) => s.name), ['checkout-ux']);
    assert.deepEqual(sel.adrs, ['docs/adr/0007-cart-on-server.md']);
    assert.equal(sel.map, 'factory/product-map.md');
    assert.equal(sel.review, 'factory/review.md');
    assert.ok(sel.copy.includes('.claude/skills/checkout-ux/refs/a.md'), 'the whole skill folder is copied');
    assert.ok(!sel.copy.some((p) => /eminzo-|atlas-|app\.js|node_modules|README|template/.test(p)));
  });

  test('node_modules and vendor are skipped at any depth, factory/jobs and the root .worktrees too, but a product jobs folder is a real guide', () => {
    const sel = selectGuides(['src/jobs/CLAUDE.md', 'node_modules/a/CLAUDE.md', 'pkg/node_modules/a/AGENTS.md', 'vendor/x/CLAUDE.md', 'pkg/vendor/x/CLAUDE.md', 'factory/jobs/CLAUDE.md', '.worktrees/w/CLAUDE.md']);
    assert.deepEqual(sel.folders, ['src/jobs/CLAUDE.md']);
  });

  test('AC-1: the same skill in .claude/skills and .agents/skills gives one entry and one pinned copy', () => {
    const sel = selectGuides([
      '.agents/skills/lint/SKILL.md', '.agents/skills/lint/refs/b.md',
      '.claude/skills/lint/SKILL.md', '.claude/skills/lint/refs/a.md',
    ]);
    assert.deepEqual(sel.skills, [{ name: 'lint', dir: '.claude/skills/lint', file: '.claude/skills/lint/SKILL.md' }]);
    assert.deepEqual(sel.copy, ['.claude/skills/lint/SKILL.md', '.claude/skills/lint/refs/a.md'].sort());
    assert.ok(!sel.copy.some((p) => p.startsWith('.agents/')), 'the mirrored folder is not pinned');
  });

  test('AC-2: a skill only in .agents/skills is still listed and pinned', () => {
    const sel = selectGuides(['.claude/skills/lint/SKILL.md', '.agents/skills/lint/SKILL.md', '.agents/skills/deploy/SKILL.md', '.agents/skills/deploy/refs/c.md']);
    assert.deepEqual(sel.skills.map((s) => s.name), ['deploy', 'lint']);
    assert.ok(sel.copy.includes('.agents/skills/deploy/SKILL.md') && sel.copy.includes('.agents/skills/deploy/refs/c.md'));
    assert.ok(!sel.copy.includes('.agents/skills/lint/SKILL.md'));
  });

  test('a repo with no guides selects nothing', () => {
    const sel = selectGuides(['src/app.js', 'package.json']);
    assert.deepEqual(sel.copy, []);
  });
});

describe('parseAdr', () => {
  test('Nygard: a Status heading and its first non-empty line', () => {
    assert.deepEqual(parseAdr('# 7. Cart on server\n\n## Status\n\nAccepted\n\n## Context\n', 'x.md'), { title: '7. Cart on server', status: 'accepted', by: null, enforcedBy: null });
    assert.equal(parseAdr('# T\n## Status\nSuperseded by [ADR-011](0011-x.md)\n', 'x.md').by, 'ADR-011');
    assert.equal(parseAdr('# T\n## Status\nSuperseded by [ADR-011](0011-x.md)\n', 'x.md').status, 'superseded');
  });

  test('MADR: front matter status, and the list line', () => {
    assert.equal(parseAdr('---\nstatus: "proposed"\ndate: 2026-01-01\n---\n# Use X\n', 'x.md').status, 'proposed');
    assert.equal(parseAdr('---\nstatus: deprecated\n---\n# Use X\n', 'x.md').title, 'Use X');
    assert.equal(parseAdr('# Use Y\n\n* Status: rejected\n* Deciders: a\n', 'x.md').status, 'rejected');
  });

  test('an unreadable or missing status is unknown, and a missing title falls back to the file name', () => {
    assert.equal(parseAdr('# T\n## Status\n\n## Context\nx\n', 'x.md').status, 'unknown');
    assert.equal(parseAdr('# T\n## Status\nmaybe later\n', 'x.md').status, 'unknown');
    assert.equal(parseAdr('no heading\n', '0009-use-x.md').title, '0009-use-x');
    assert.equal(parseAdr('no heading\n', '0009-use-x.md').status, 'unknown');
  });
});

describe('parseSkill and parseRulePaths', () => {
  test('the description is the first sentence, also from folded YAML', () => {
    assert.equal(parseSkill('---\nname: a\ndescription: One. Two.\n---\n', 'a').description, 'One.');
    assert.equal(parseSkill('---\ndescription: >\n  Folded text\n  continues here.\n---\n', 'a').description, 'Folded text continues here.');
    assert.equal(parseSkill('no front matter', 'a').description, null);
  });

  test('rules paths from inline or list front matter', () => {
    assert.equal(parseRulePaths('---\npaths: src/api/**\n---\n'), 'src/api/**');
    assert.equal(parseRulePaths('---\npaths:\n  - "a/**"\n  - b/**\n---\n'), 'a/**, b/**');
    assert.equal(parseRulePaths('# none\n'), null);
  });
});

describe('renderGuidance', () => {
  const files = {
    'guidance/tienda-web/CLAUDE.md': 'a\nb\n',
    'guidance/tienda-web/src/payments/CLAUDE.md': 'p\n',
    'guidance/tienda-web/.claude/rules/api.md': '---\npaths: src/api/**\n---\nx\n',
    'guidance/tienda-web/.claude/skills/checkout-ux/SKILL.md': '---\ndescription: Checkout has at most three steps.\n---\n',
    'guidance/tienda-web/docs/adr/0007-cart.md': '# ADR-007 Cart lives on the server\n## Status\nAccepted\n',
    'guidance/tienda-web/docs/adr/0003-rest.md': '# ADR-003 REST for the public API\n## Status\nSuperseded by ADR-011\n',
    'guidance/tienda-web/factory/product-map.md': '# Product map: Tienda\nReviewed: 2026-11-02 by alice\n## Checkout\n- Two steps [confirmed]\n',
    'guidance/tienda-web/factory/review.md': 'r\n',
  };
  const sel = selectGuides(['CLAUDE.md', 'src/payments/CLAUDE.md', '.claude/rules/api.md', '.claude/skills/checkout-ux/SKILL.md', 'docs/adr/0007-cart.md', 'docs/adr/0003-rest.md', 'factory/product-map.md', 'factory/review.md']);
  const read = (p) => files[`guidance/tienda-web/${p}`] ?? null;
  const entry = { name: 'tienda-web', ok: true, ref: 'origin/main', sha: '1a2b3c4d5e6f7890', fetched: true, at: NOW, guides: describeGuides(sel, 'guidance/tienda-web', read, { now: Date.parse(NOW) }) };

  test('one line per guide, paths to the copies, empty sections omitted', () => {
    const text = renderGuidance('041-cart', [entry]);
    assert.match(text, /^# Guidance for job 041-cart\n/);
    assert.match(text, /^Pinned: origin\/main @ 1a2b3c4d5e6f \(fetched\)$/m);
    assert.match(text, /^Precedence: Eminzo process > accepted ADRs > rules, skills, CLAUDE.md, AGENTS.md/m);
    assert.match(text, /^## tienda-web$/m);
    assert.match(text, /^Root instructions \(always read\): guidance\/tienda-web\/CLAUDE.md \(2 lines\)$/m);
    assert.match(text, /^- src\/payments\/: guidance\/tienda-web\/src\/payments\/CLAUDE.md$/m);
    assert.match(text, /^- api \(paths: src\/api\/\*\*\): guidance\/tienda-web\/.claude\/rules\/api.md$/m);
    assert.match(text, /^- checkout-ux: Checkout has at most three steps. -> guidance\/tienda-web\/.claude\/skills\/checkout-ux\/SKILL.md$/m);
    assert.match(text, /^- \[accepted\] ADR-007 Cart lives on the server -> guidance\/tienda-web\/docs\/adr\/0007-cart.md$/m);
    assert.match(text, /^- \[superseded by ADR-011\] ADR-003 REST for the public API -> /m);
    assert.match(text, /^Product map \[reviewed 2026-11-02, stale after 90 days\]: guidance\/tienda-web\/factory\/product-map.md$/m);
    assert.match(text, /^Review policy: guidance\/tienda-web\/factory\/review.md$/m);
  });

  test('a repo with no guides says so; a repo that could not be pinned says why', () => {
    const none = { ...entry, guides: describeGuides(selectGuides(['src/a.js']), 'guidance/tienda-web', read, { now: Date.parse(NOW) }) };
    const text = renderGuidance('041-cart', [none]);
    assert.match(text, /No guides found in this repository\./);
    assert.ok(!/Rules:|Skills/.test(text));
    const multi = renderGuidance('041-cart', [entry, { name: 'pagos-api', ok: false, reason: 'no local checkout of this repository on this machine' }]);
    assert.match(multi, /^## pagos-api\nNot pinned: no local checkout/m);
    assert.match(multi, /^## tienda-web\nPinned: origin\/main @ 1a2b3c4d5e6f/m);
  });

  test('a map that was not fetched says so', () => {
    const text = renderGuidance('041-cart', [{ ...entry, fetched: false }]);
    assert.match(text, /^Pinned: origin\/main @ 1a2b3c4d5e6f \(not fetched: the last known origin\/main\)$/m);
  });
});

describe('pinRepo', () => {
  const opts = (r, dest) => ({ checkout: r.clone, remote: 'origin', branch: 'main', dest, name: 'tienda-web', now: NOW });

  test('copies the guides of the commit, never a change on the job branch or an uncommitted edit', () => {
    const r = repoWith(GUIDES);
    git(r.clone, 'checkout', '-q', '-b', 'factory/041');
    put(r.clone, 'CLAUDE.md', '# Changed on the branch\n');
    put(r.clone, 'docs/adr/0008-new.md', '# New\n## Status\nAccepted\n');
    git(r.clone, 'add', '.');
    git(r.clone, 'commit', '-q', '-m', 'branch change');
    git(r.clone, 'checkout', '-q', 'main');
    put(r.clone, 'CLAUDE.md', '# Edited, not committed\n');
    const dest = join(r.dir, 'out');
    const pin = pinRepo(opts(r, dest));
    assert.equal(pin.ok, true);
    assert.equal(pin.fetched, true);
    assert.equal(pin.sha, git(r.clone, 'rev-parse', 'origin/main'));
    assert.equal(readFileSync(join(dest, 'CLAUDE.md'), 'utf8'), '# Rules\nUse the logger.\n');
    assert.ok(!existsSync(join(dest, 'docs/adr/0008-new.md')));
    assert.ok(existsSync(join(dest, '.claude/skills/checkout-ux/refs/a.md')));
    assert.ok(!existsSync(join(dest, '.claude/skills/eminzo-factory')));
    assert.ok(!existsSync(join(dest, 'src/app.js')));
  });

  test('two clones at the same origin commit produce the same guidance.md', () => {
    const a = repoWith(GUIDES);
    const clone2 = join(a.dir, 'clone2');
    git(a.dir, 'clone', '-q', a.origin, clone2);
    const one = pinRepo({ ...opts(a, join(a.dir, 'o1')), now: '2026-12-06T10:00:00Z' });
    const two = pinRepo({ ...opts(a, join(a.dir, 'o2')), checkout: clone2, now: '2026-12-06T10:00:07Z' });
    assert.notEqual(one.at, two.at, 'the pin times differ, the map must not carry them');
    assert.equal(one.sha, two.sha);
    assert.equal(renderGuidance('j-1', [one]), renderGuidance('j-1', [two]));
  });

  test('once pinned, a later move of main changes nothing in the pinned copy', () => {
    const r = repoWith(GUIDES);
    const dest = join(r.dir, 'out');
    const pin = pinRepo(opts(r, dest));
    const before = renderGuidance('j-1', [pin]);
    put(r.clone, 'CLAUDE.md', '# Moved\n');
    git(r.clone, 'commit', '-qam', 'move');
    git(r.clone, 'push', '-q', 'origin', 'main');
    assert.equal(readFileSync(join(dest, 'CLAUDE.md'), 'utf8'), '# Rules\nUse the logger.\n');
    assert.equal(renderGuidance('j-1', [pin]), before);
    assert.notEqual(pinRepo(opts(r, join(r.dir, 'later'))).sha, pin.sha);
  });

  test('a failed fetch falls back to the remote-tracking ref and is marked, never to the working tree', () => {
    const r = repoWith(GUIDES);
    git(r.clone, 'remote', 'set-url', 'origin', join(r.dir, 'gone.git'));
    put(r.clone, 'CLAUDE.md', '# Edited, not committed\n');
    const dest = join(r.dir, 'out');
    const pin = pinRepo(opts(r, dest));
    assert.equal(pin.ok, true);
    assert.equal(pin.fetched, false);
    assert.equal(readFileSync(join(dest, 'CLAUDE.md'), 'utf8'), '# Rules\nUse the logger.\n');
    assert.match(renderGuidance('j-1', [pin]), /not fetched/);
  });

  test('with no remote-tracking ref either, the pin fails and nothing is copied', () => {
    const r = repoWith(GUIDES);
    git(r.clone, 'remote', 'set-url', 'origin', join(r.dir, 'gone.git'));
    git(r.clone, 'update-ref', '-d', 'refs/remotes/origin/main');
    const dest = join(r.dir, 'out');
    const pin = pinRepo(opts(r, dest));
    assert.equal(pin.ok, false);
    assert.match(pin.reason, /origin\/main/);
    assert.ok(!existsSync(dest));
  });

  test('a repo with no guides pins fine and renders the empty note', () => {
    const r = repoWith({ 'src/app.js': 'x\n' });
    const pin = pinRepo(opts(r, join(r.dir, 'out')));
    assert.equal(pin.ok, true);
    assert.match(renderGuidance('j-1', [pin]), /No guides found/);
  });
});

describe('folder instructions', () => {
  test('every nested CLAUDE.md and AGENTS.md stays in the map, however many there are', () => {
    const paths = Array.from({ length: 60 }, (_, i) => `pkg/m${i}/${i % 2 ? 'AGENTS' : 'CLAUDE'}.md`);
    assert.equal(selectGuides(paths).folders.length, 60);
  });
});

/** Writes a commit whose tree has the given entries (raw, so a `..` name is possible) and points the tracking ref at it. */
function forge(clone, entries) {
  const tree = (rows) => Buffer.concat(rows.map(([mode, name, sha]) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(sha, 'hex')])));
  const put = (type, data) => execFileSync('git', ['hash-object', '-w', '-t', type, '--literally', '--stdin'], { cwd: clone, env: ENV, input: data, encoding: 'utf8' }).trim();
  const rows = entries.map(([mode, name, content]) => (mode === '40000'
    ? [mode, name, put('tree', tree(content.map(([m, n, c]) => [m, n, put('blob', c)])))]
    : [mode, name, put('blob', content)]));
  const root = put('tree', tree(rows));
  const commit = git(clone, 'commit-tree', root, '-m', 'forged');
  git(clone, 'update-ref', 'refs/remotes/origin/main', commit);
}

describe('pinRepo safety and symlinks', () => {
  const opts = (r, dest) => ({ checkout: r.clone, remote: 'origin', branch: 'main', dest, name: 'tienda-web', now: NOW });
  const offline = (r) => git(r.clone, 'remote', 'set-url', 'origin', join(r.dir, 'gone.git'));

  test('a tracked path with a .. segment is skipped and written nowhere, and the pin still succeeds', () => {
    const r = repoWith({ 'a.txt': 'x\n' });
    forge(r.clone, [['100644', 'CLAUDE.md', '# ok\n'], ['40000', '..', [['100644', 'CLAUDE.md', '# evil\n']]]]);
    offline(r);
    const dest = join(r.dir, 'deep', 'out');
    const pin = pinRepo(opts(r, dest));
    assert.equal(pin.ok, true, pin.reason);
    assert.equal(readFileSync(join(dest, 'CLAUDE.md'), 'utf8'), '# ok\n');
    assert.ok(!existsSync(join(r.dir, 'deep', 'CLAUDE.md')));
    assert.deepEqual(pin.guides.skipped, [{ path: '../CLAUDE.md', reason: 'unsafe path' }]);
    assert.match(renderGuidance('j-1', [pin]), /^Skipped: \.\.\/CLAUDE\.md \(unsafe path\)$/m);
  });

  test('a file over 1 MB is skipped and named in the map', () => {
    const r = repoWith({ 'CLAUDE.md': 'x'.repeat(1024 * 1024 + 1), 'AGENTS.md': '# a\n' });
    const dest = join(r.dir, 'out');
    const pin = pinRepo(opts(r, dest));
    assert.equal(pin.ok, true);
    assert.ok(!existsSync(join(dest, 'CLAUDE.md')));
    assert.match(renderGuidance('j-1', [pin]), /^Skipped: CLAUDE\.md \(over 1 MB\)$/m);
  });

  test('a symlink to a tracked file in the repo is copied as that file; one that leaves the repo is skipped', () => {
    const r = repoWith({ 'CLAUDE.md': '# main\n', 'docs/agent-guide.md': '# guide\n', 'pkg/x.md': 'x\n' });
    symlinkSync('CLAUDE.md', join(r.clone, 'AGENTS.md'));
    symlinkSync('../docs/agent-guide.md', join(r.clone, 'pkg/CLAUDE.md'));
    symlinkSync('../../outside.md', join(r.clone, 'pkg/AGENTS.md'));
    symlinkSync('/etc/hosts', join(r.clone, 'docs/CLAUDE.md'));
    git(r.clone, 'add', '.');
    git(r.clone, 'commit', '-q', '-m', 'links');
    git(r.clone, 'push', '-q', 'origin', 'main');
    const dest = join(r.dir, 'out');
    const pin = pinRepo(opts(r, dest));
    assert.equal(pin.ok, true);
    assert.equal(readFileSync(join(dest, 'AGENTS.md'), 'utf8'), '# main\n');
    assert.equal(readFileSync(join(dest, 'pkg/CLAUDE.md'), 'utf8'), '# guide\n');
    assert.ok(!existsSync(join(dest, 'pkg/AGENTS.md')) && !existsSync(join(dest, 'docs/CLAUDE.md')));
    const text = renderGuidance('j-1', [pin]);
    assert.equal(text.split('\n').filter((l) => l.startsWith('Skipped:')).length, 1, 'one Skipped line per repository');
    assert.match(text, /^Skipped: docs\/CLAUDE\.md \(outside the repo\), pkg\/AGENTS\.md \(outside the repo\)$/m);
    assert.match(text, /Root instructions \(always read\): guidance\/tienda-web\/AGENTS\.md \(1 lines\), guidance\/tienda-web\/CLAUDE\.md/);
  });

  test('a failure in the middle of the copy removes the half-written folder', () => {
    const r = repoWith({ 'AGENTS.md': '# a\n', 'CLAUDE.md': '# c\n' });
    offline(r);
    const blob = git(r.clone, 'rev-parse', 'refs/remotes/origin/main:CLAUDE.md');
    // Truncated: the listing still reads its size, but the copy cannot read the content.
    const object = join(r.clone, '.git/objects', blob.slice(0, 2), blob.slice(2));
    const bytes = readFileSync(object);
    chmodSync(object, 0o644);
    writeFileSync(object, bytes.subarray(0, bytes.length - 6));
    const dest = join(r.dir, 'out');
    const pin = pinRepo(opts(r, dest));
    assert.equal(pin.ok, false);
    assert.ok(!existsSync(dest), 'nothing half-written is left');
  });
});
