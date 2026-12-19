// The secure store of `eminzo sync`: the system's own commands, the secret only on stdin, no fallback file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

import { secretStore, which } from '../factory/lib/secret-store.js';
import { WORKSPACE_ID, credentialFor, fakeStoreCommands, fakeWeb, machine, syncCliAsync } from './helpers/fake-web.js';
import { tempDir } from './helpers/tmp.js';

const SECRET = credentialFor(WORKSPACE_ID, 'Z');
const KEY = `https://eminzo.example.com|${WORKSPACE_ID}`;

/**
 * A `run` that plays the platform's command: it records each call (command, argv, input, env) and answers like the
 * real one, keeping what was stored in memory.
 */
function recordingRun(platform) {
  const calls = [];
  const kept = new Map();
  const run = (cmd, args, opts = {}) => {
    calls.push({ cmd, args: [...args], input: opts.input ?? '', env: { ...(opts.env ?? process.env) } });
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    if (platform === 'darwin') {
      if (args[0] === '-i') {
        const account = /-a "([^"]*)"/.exec(opts.input)?.[1];
        const secret = /-w "([^"]*)"/.exec(opts.input)?.[1];
        kept.set(account, secret);
        return ok();
      }
      const account = args[args.indexOf('-a') + 1];
      return kept.has(account) ? ok(`${kept.get(account)}\n`) : { status: 44, stdout: '', stderr: 'The specified item could not be found in the keychain.' };
    }
    if (platform === 'linux') {
      const account = args[args.indexOf('account') + 1];
      if (args[0] === 'store') { kept.set(account, opts.input); return ok(); }
      return kept.has(account) ? ok(kept.get(account)) : { status: 1, stdout: '', stderr: '' };
    }
    // win32: the script is in -EncodedCommand (UTF-16LE base64); a put reads the secret from stdin.
    const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
    const target = /\$target = '([^']*)'/.exec(script)?.[1];
    if (/::Write\(/.test(script)) { kept.set(target, opts.input); return ok(); }
    return kept.has(target) ? ok(kept.get(target)) : { status: 3, stdout: '', stderr: '' };
  };
  return { run, calls };
}

for (const [platform, command] of [['darwin', 'security'], ['linux', 'secret-tool'], ['win32', 'powershell.exe']]) {
  test(`AC-2: ${platform} (${command}): the secret travels only on stdin, never in argv or the child's env, and comes back intact`, () => {
    const { run, calls } = recordingRun(platform);
    const store = secretStore({ platform, run, which: (cmd) => (cmd === command ? `/fake/${cmd}` : null) });
    assert.equal(store.available, true);
    assert.equal(store.put(KEY, SECRET), true);
    assert.equal(store.get(KEY), SECRET);
    assert.equal(store.get(`${KEY}x`), null, 'a key that was never stored');
    assert.ok(calls.length >= 2);
    assert.ok(calls.some((c) => c.input.includes(SECRET)), 'the secret went on stdin');
    for (const c of calls) {
      assert.equal(c.cmd, `/fake/${command}`);
      assert.ok(!c.args.some((a) => a.includes(SECRET.split('.')[1])), `argv: ${c.args.join(' ')}`);
      if (platform === 'win32') {
        const script = Buffer.from(c.args[c.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
        assert.ok(!script.includes(SECRET.split('.')[1]), 'not in the script either');
      }
      assert.ok(!Object.values(c.env).some((v) => String(v).includes(SECRET.split('.')[1])), 'env');
    }
  });
}

test('AC-2: a store whose command fails reports a fixed message, never the command\'s stderr', () => {
  const run = () => ({ status: 1, stdout: '', stderr: 'Cannot autolaunch D-Bus without X11 $DISPLAY SECRET-STDERR' });
  const store = secretStore({ platform: 'linux', run, which: () => '/fake/secret-tool' });
  assert.throws(() => store.put(KEY, SECRET), (e) => /did not respond|did not save/.test(e.message) && !e.message.includes('SECRET-STDERR'));
});

test('AC-2: without any store command the store is unavailable and names what is missing', () => {
  for (const [platform, missing] of [['darwin', 'security'], ['linux', 'secret-tool'], ['win32', 'powershell.exe']]) {
    const store = secretStore({ platform, run: () => assert.fail('nothing runs'), which: () => null });
    assert.equal(store.available, false);
    assert.equal(store.missing, missing);
  }
  assert.equal(secretStore({ platform: 'aix', which: () => null }).available, false);
});

test('AC-2: login with no store command exits 1 naming it, makes no request and writes the credential nowhere', async () => {
  const web = await fakeWeb();
  const m = machine();
  m.setUrl(web.url, 'home');
  const empty = tempDir('sync-empty-path-');
  try {
    const res = await syncCliAsync(['login', '--json'], m, { PATH: empty });
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /security|secret-tool|powershell\.exe/);
    assert.match(res.stderr, /secure store/);
    assert.equal(web.requests.length, 0);
    assert.equal(m.pairings(), null);
    for (const name of readdirSync(join(m.home, '.eminzo'))) assert.ok(['config.json'].includes(name), name);
  } finally { await web.close(); }
});

test('AC-2: login through the system command (a fake one on PATH) stores the credential with it', async () => {
  const web = await fakeWeb();
  const m = machine();
  m.setUrl(web.url);
  const fake = fakeStoreCommands(m.dir);
  web.on('POST /api/device/code', () => ({ status: 200, body: {
    device_code: 'D'.repeat(43), user_code: 'ABCD-EFGH', verification_uri: `${web.url}/share`, expires_in: 900, interval: 0,
  } }));
  try {
    if (process.platform === 'win32') return;
    const res = await syncCliAsync(['login', '--json'], m, { PATH: `${fake.bindir}:${process.env.PATH}` });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(Object.values(fake.read()), [credentialFor(WORKSPACE_ID)]);
    const argv = readFileSync(fake.log, 'utf8');
    assert.ok(!argv.includes('S'.repeat(43)), 'never in argv');
    assert.ok(existsSync(join(m.home, '.eminzo/sync.json')));
    assert.ok(!readFileSync(join(m.home, '.eminzo/sync.json'), 'utf8').includes('S'.repeat(43)));
    assert.equal(statSync(join(m.home, '.eminzo/sync.json')).mode & 0o777, 0o600);
  } finally { await web.close(); }
});

test('AC-2: get tells an item that is not there (null) from a store that does not answer (a fixed error, never its stderr)', () => {
  const missing = { darwin: { status: 44, stderr: 'could not be found' }, linux: { status: 1, stderr: '' }, win32: { status: 3, stderr: '' } };
  const broken = { darwin: { status: 36, stderr: 'SECRET-STDERR keychain locked' }, linux: { status: 1, stderr: 'SECRET-STDERR Cannot autolaunch D-Bus' }, win32: { status: 1, stderr: 'SECRET-STDERR' } };
  for (const platform of ['darwin', 'linux', 'win32']) {
    const store = (res) => secretStore({ platform, run: () => ({ stdout: '', ...res }), which: (cmd) => `/fake/${cmd}` });
    assert.equal(store(missing[platform]).get(KEY), null, `${platform}: not there`);
    assert.throws(() => store(broken[platform]).get(KEY), (e) => /did not respond/.test(e.message) && !e.message.includes('SECRET-STDERR'), `${platform}: no answer`);
    assert.throws(() => store({ status: null, error: new Error('spawn SECRET-STDERR') }).get(KEY), (e) => /did not respond/.test(e.message) && !e.message.includes('SECRET-STDERR'), `${platform}: could not run`);
  }
});

test('AC-2: which() never takes a command from a relative PATH entry', () => {
  const dir = tempDir('sync-which-');
  const fake = fakeStoreCommands(dir);
  const here = process.cwd();
  try {
    process.chdir(dir);
    assert.equal(which('security', { PATH: 'fake-bin' }), null, 'relative entry skipped');
    assert.equal(which('security', { PATH: `.${delimiter}fake-bin${delimiter}${fake.bindir}` }), join(fake.bindir, 'security'));
  } finally { process.chdir(here); }
});

/** A `run` that plays the platform's command for put, get and delete, keeping the items in `kept`. */
function storeRun(platform) {
  const calls = [];
  const kept = new Map();
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  const run = (cmd, args, opts = {}) => {
    calls.push({ cmd, args: [...args], input: opts.input ?? '' });
    if (platform === 'darwin') {
      if (args[0] === '-i') { kept.set(/-a "([^"]*)"/.exec(opts.input)[1], /-w "([^"]*)"/.exec(opts.input)[1]); return ok(); }
      const account = args[args.indexOf('-a') + 1];
      if (args[0] === 'delete-generic-password') return kept.delete(account) ? ok() : { status: 44, stdout: '', stderr: '' };
      return kept.has(account) ? ok(`${kept.get(account)}\n`) : { status: 44, stdout: '', stderr: '' };
    }
    if (platform === 'linux') {
      const account = args[args.indexOf('account') + 1];
      if (args[0] === 'store') { kept.set(account, opts.input); return ok(); }
      if (args[0] === 'clear') { kept.delete(account); return ok(); }
      return kept.has(account) ? ok(kept.get(account)) : { status: 1, stdout: '', stderr: '' };
    }
    const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
    const target = /\$target = '([^']*)'/.exec(script)[1];
    if (/::Write\(/.test(script)) { kept.set(target, opts.input); return ok(); }
    if (/::Delete\(/.test(script)) { kept.delete(target); return ok(); }
    return kept.has(target) ? ok(kept.get(target)) : { status: 3, stdout: '', stderr: '' };
  };
  return { run, calls, kept };
}

for (const [platform, command] of [['darwin', 'security'], ['linux', 'secret-tool'], ['win32', 'powershell.exe']]) {
  test(`delete (${platform}): removes the credential, a missing key is success, the secret is not in argv`, () => {
    const { run, calls, kept } = storeRun(platform);
    const store = secretStore({ platform, run, which: (cmd) => (cmd === command ? `/fake/${cmd}` : null) });
    store.put(KEY, SECRET);
    assert.equal(kept.size, 1);
    const before = calls.length;
    assert.equal(store.delete(KEY), true);
    assert.equal(kept.size, 0, 'gone from the store');
    assert.equal(store.get(KEY), null);
    const del = calls[before];
    assert.equal(del.cmd, `/fake/${command}`);
    assert.ok(!del.args.some((a) => a.includes(SECRET.split('.')[1])));
    if (platform === 'darwin') assert.deepEqual(del.args, ['delete-generic-password', '-s', 'eminzo-sync', '-a', KEY]);
    if (platform === 'linux') assert.deepEqual(del.args, ['clear', 'service', 'eminzo-sync', 'account', KEY]);
    assert.equal(store.delete(KEY), true, 'a key that is not there is success');
  });
}

test('delete: a store that does not answer throws a fixed message; bad keys and an unavailable store throw too', () => {
  const run = () => ({ status: 7, stdout: '', stderr: 'SECRET-STDERR' });
  const store = secretStore({ platform: 'linux', run, which: () => '/fake/secret-tool' });
  assert.throws(() => store.delete(KEY), (e) => /secure store did not respond/.test(e.message) && !e.message.includes('SECRET-STDERR'));
  assert.throws(() => store.delete('bad key'), /key has a character/);
  const none = secretStore({ platform: 'linux', run: () => assert.fail('nothing runs'), which: () => null });
  assert.throws(() => none.delete(KEY), /did not respond/);
});

test('delete: the script of Windows deletes with CredDelete and treats not-found as success', () => {
  const seen = [];
  const run = (cmd, args) => { seen.push(Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le')); return { status: 0, stdout: '', stderr: '' }; };
  const store = secretStore({ platform: 'win32', run, which: () => 'C:/ps.exe' });
  // After the delete the store reads back: our fake answers 0 with empty stdout, which reads as no credential.
  assert.equal(store.delete(KEY), true);
  assert.ok(seen.some((s) => /CredDeleteW/.test(s) && /1168/.test(s) && /::Delete\(\$target\)/.test(s)));
});
