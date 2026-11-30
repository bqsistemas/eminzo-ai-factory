// GET /related/<owner>/<name>/jobs/<id>/<file> of the dashboard server: the Markdown files of a job of a related repository that
// has its own factory, read from its checkout on this computer. Read only, and contained: only `.md` files directly inside
// factory/jobs/<id>/ of a configured related repository whose checkout is ok and whose factory is installed. Everything else
// is a plain 404 that says nothing about this machine.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { createDashboardServer } from '../factory/lib/dashboard.js';

const temp = (name) => mkdtempSync(join(tmpdir(), `related-files-${name}-`));
const sh = (cwd, ...args) => assert.equal(spawnSync('git', args, { cwd, encoding: 'utf8' }).status, 0);
const JOB = '074-detalle-de-pago';

/** A product: the open repository acme/web and its related acme/pagos-api, whose checkout has `factory/jobs/074-detalle-de-pago/`. */
function fixture({ remote = 'git@github.com:acme/pagos-api.git', factory = true, checkout = true, listed = true } = {}) {
  const root = temp('main');
  mkdirSync(join(root, 'factory'));
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({
    engine: '0.2.x', repo: 'https://github.com/Acme/Web', ...(listed ? { related_repos: [{ repo: 'acme/pagos-api', description: 'Payments.' }] } : {}),
  }));
  const pagos = temp('pagos');
  sh(pagos, 'init', '-q');
  if (remote) sh(pagos, 'remote', 'add', 'origin', remote);
  mkdirSync(join(pagos, 'factory/jobs', JOB, 'round-1'), { recursive: true });
  if (factory) writeFileSync(join(pagos, 'factory/config.json'), '{}');
  mkdirSync(join(pagos, 'factory/jobs', JOB, 'design'), { recursive: true });
  for (const file of ['issue.md', 'spec.md', 'build.md']) writeFileSync(join(pagos, 'factory/jobs', JOB, file), `# ${file}\n`);
  writeFileSync(join(pagos, 'factory/jobs', JOB, 'round-1/checks.md'), 'nested\n');
  writeFileSync(join(pagos, 'factory/jobs', JOB, 'design/page.md'), 'design\n');
  writeFileSync(join(pagos, 'factory/jobs', JOB, 'board.json'), '{}');
  writeFileSync(join(pagos, 'factory/jobs', JOB, 'job.json'), '{}');
  writeFileSync(join(pagos, 'factory/config.local.json'), '{"secret":true}');
  if (checkout) writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify({ related_checkouts: { 'acme/pagos-api': { path: pagos } } }));
  return { root, pagos };
}

const serverOf = (root) => createDashboardServer(join(root, 'factory'), { repoRoot: root, env: { EMINZO_INDEX_PATH: 'off' } });

async function ask(server, path, { method = 'GET', host } = {}) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers: { Host: host ?? `127.0.0.1:${port}` } }, (res) => {
        let text = '';
        res.on('data', (d) => { text += d; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.on('error', reject);
      req.end();
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const url = (file, { repo = 'acme/pagos-api', id = JOB } = {}) => `/related/${repo}/jobs/${id}/${file}`;
const get = (root, path, options) => ask(serverOf(root), path, options);

describe('a job file of a related repository with its own factory', () => {
  test('is served as Markdown, uncached, with nothing about this computer in it', async () => {
    const { root, pagos } = fixture();
    const res = await get(root, url('spec.md?t=1'));
    assert.equal(res.status, 200);
    assert.equal(res.text, '# spec.md\n');
    assert.equal(res.headers['content-type'], 'text/markdown; charset=utf-8');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.ok(!JSON.stringify(res.headers).includes(pagos), 'no checkout path in the headers');
    for (const file of ['issue.md', 'build.md']) assert.equal((await get(root, url(file))).status, 200, file);
  });

  test('the owner and the name are matched in any letter case, as the product does', async () => {
    const { root } = fixture();
    assert.equal((await get(root, url('spec.md', { repo: 'Acme/Pagos-API' }))).status, 200);
  });

  test('HEAD has no body; other methods and foreign hosts are refused like everywhere else', async () => {
    const { root } = fixture();
    const head = await get(root, url('spec.md'), { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.text, '');
    assert.equal((await get(root, url('spec.md'), { method: 'POST' })).status, 405);
    assert.equal((await get(root, url('spec.md'), { host: 'evil.example' })).status, 403);
  });
});

describe('what is never served', () => {
  const NOT_FOUND = async (root, path, why) => {
    const res = await get(root, path);
    assert.equal(res.status, 404, `${why}: ${path}`);
    assert.equal(res.text, 'not found', why);
  };

  test('traversal, plain and encoded', async () => {
    const { root } = fixture();
    for (const path of [
      `/related/acme/pagos-api/jobs/${JOB}/../../config.json`,
      `/related/acme/pagos-api/jobs/${JOB}/../../../config.local.json`,
      `/related/acme/pagos-api/jobs/${JOB}/%2e%2e/%2e%2e/config.json`,
      `/related/acme/pagos-api/jobs/${JOB}/..%2f..%2fconfig.json`,
      `/related/acme/pagos-api/jobs/${JOB}/%2e%2e%2f%2e%2e%2fconfig.local.json`,
      `/related/acme/pagos-api/jobs/${JOB}/..%5c..%5cconfig.json`,
      `/related/acme/pagos-api/jobs/..%2f${JOB}/spec.md`,
      `/related/acme/pagos-api/jobs/%2e%2e/${JOB}/spec.md`,
      `/related/acme/%2e%2e/web/jobs/${JOB}/spec.md`,
      `/related/..%2facme/pagos-api/jobs/${JOB}/spec.md`,
      `/related/acme/pagos-api/jobs/${JOB}/spec.md%00.png`,
      `/related/acme/pagos-api/jobs/${JOB}//etc/passwd`,
      `/related/acme/pagos-api/jobs/${JOB}/%2Fetc%2Fpasswd`,
      `/related/acme/pagos-api/jobs/${JOB}/.spec.md`,
    ]) await NOT_FOUND(root, path, 'traversal');
  });

  test('a symlink that leaves the job folder: the file, the folder and the factory', async () => {
    const { root, pagos } = fixture();
    const outside = temp('outside');
    writeFileSync(join(outside, 'secret.md'), 'secret\n');
    mkdirSync(join(outside, 'folder'));
    writeFileSync(join(outside, 'folder/spec.md'), 'secret folder\n');
    symlinkSync(join(outside, 'secret.md'), join(pagos, 'factory/jobs', JOB, 'plan.md'));
    symlinkSync(join(outside, 'folder'), join(pagos, 'factory/jobs/075-linked'));
    await NOT_FOUND(root, url('plan.md'), 'a file link');
    await NOT_FOUND(root, url('spec.md', { id: '075-linked' }), 'a job folder link');
    assert.equal((await get(root, url('spec.md'))).status, 200, 'the regular files of the job still work');
  });

  test('factory/jobs, or factory/ itself, is a link that leaves the checkout', async () => {
    for (const linked of ['jobs', 'factory']) {
      const { root, pagos } = fixture();
      const outside = temp('outside');
      mkdirSync(join(outside, 'jobs', JOB), { recursive: true });
      writeFileSync(join(outside, 'jobs', JOB, 'spec.md'), 'secret\n');
      writeFileSync(join(outside, 'config.json'), '{}');
      if (linked === 'jobs') {
        rmSync(join(pagos, 'factory/jobs'), { recursive: true });
        symlinkSync(join(outside, 'jobs'), join(pagos, 'factory/jobs'));
      } else {
        rmSync(join(pagos, 'factory'), { recursive: true });
        symlinkSync(outside, join(pagos, 'factory'));
      }
      await NOT_FOUND(root, url('spec.md'), `${linked} is a link`);
    }
  });

  test('a file over 2 MB is not served, one at the cap is', async () => {
    const { root, pagos } = fixture();
    writeFileSync(join(pagos, 'factory/jobs', JOB, 'big.md'), Buffer.alloc(2 * 1024 * 1024 + 1, 97));
    writeFileSync(join(pagos, 'factory/jobs', JOB, 'cap.md'), Buffer.alloc(2 * 1024 * 1024, 97));
    await NOT_FOUND(root, url('big.md'), 'one byte over');
    assert.equal((await get(root, url('cap.md'))).status, 200);
  });

  test('a symlink to another file of the same job folder is a file like any other', async () => {
    const { root, pagos } = fixture();
    symlinkSync(join(pagos, 'factory/jobs', JOB, 'spec.md'), join(pagos, 'factory/jobs', JOB, 'plan.md'));
    assert.equal((await get(root, url('plan.md'))).status, 200);
  });

  test('a .md link to a file of the folder that is not Markdown (job.json) is not served', async () => {
    const { root, pagos } = fixture();
    writeFileSync(join(pagos, 'factory/jobs', JOB, 'job.json'), '{"secret":true}');
    symlinkSync(join(pagos, 'factory/jobs', JOB, 'job.json'), join(pagos, 'factory/jobs', JOB, 'x.md'));
    await NOT_FOUND(root, url('x.md'), 'x.md -> job.json');
  });

  test('anything that is not a Markdown file', async () => {
    const { root } = fixture();
    for (const file of ['job.json', 'board.json', 'spec.md.txt', 'spec', 'spec.MD.html', 'spec.markdown']) await NOT_FOUND(root, url(file), file);
  });

  test('a folder, a nested file or the design folder', async () => {
    const { root } = fixture();
    for (const file of ['round-1/checks.md', 'round-1', 'design/page.md', 'DESIGN/page.md', '']) await NOT_FOUND(root, url(file), file || 'the job folder');
    await NOT_FOUND(root, `/related/acme/pagos-api/jobs/${JOB}`, 'no file');
    await NOT_FOUND(root, `/related/acme/pagos-api/jobs/${JOB}/spec.md/extra`, 'a path below a file');
  });

  test('a job id that is not one, or does not exist', async () => {
    const { root } = fixture();
    for (const id of ['999-nope', 'UPPER-case', '12-short', '074_detalle', '074-detalle-de-pago.', '.hidden', 'factory']) await NOT_FOUND(root, url('spec.md', { id }), id);
  });

  test('another file of the checkout, or another route name', async () => {
    const { root } = fixture();
    for (const path of ['/related/acme/pagos-api/factory/config.local.json', '/related/acme/pagos-api/config.json', '/related/acme/pagos-api',
      '/related/acme', '/related', '/related/', '/related/acme/pagos-api/job/074-detalle-de-pago/spec.md']) await NOT_FOUND(root, path, path);
  });

  test('a repository that is not a related repository of this product (the open one, a stranger, a bad name)', async () => {
    const { root } = fixture();
    for (const repo of ['acme/web', 'acme/other', 'evil/pagos-api', 'acme/pagos%20api', 'acme/pagos-api%20', '-/-', 'a/b/c']) {
      await NOT_FOUND(root, url('spec.md', { repo }), repo);
    }
  });

  test('a related repository with no checkout on this computer, or a checkout that is not that repository', async () => {
    await NOT_FOUND(fixture({ checkout: false }).root, url('spec.md'), 'no related_checkouts entry');
    await NOT_FOUND(fixture({ remote: 'git@github.com:other/thing.git' }).root, url('spec.md'), 'mismatch: another origin');
    await NOT_FOUND(fixture({ remote: null }).root, url('spec.md'), 'a git folder with no remote');
  });

  test('a checkout without a factory', async () => {
    await NOT_FOUND(fixture({ factory: false }).root, url('spec.md'), 'not installed');
  });

  test('a repository that is a checkout here but not in related_repos', async () => {
    await NOT_FOUND(fixture({ listed: false }).root, url('spec.md'), 'not listed');
  });

  test('without a repository to read the product from, the route does not exist', async () => {
    const { root } = fixture();
    const res = await ask(createDashboardServer(join(root, 'factory')), url('spec.md'));
    assert.equal(res.status, 404);
  });
});
