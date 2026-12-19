// `eminzo sync forget <address> [--json]`: removes the pairings of a web from this computer. Local only: it never calls
// the network. It removes from ~/.eminzo/sync.json every pairing (revoked or not) whose base URL is the address, deletes
// each credential from the secure store, and releases the jobs marked with the workspaces that no remaining pairing has
// (their marks and confirmations leave the job index), so the next `eminzo sync` sends them to the active workspace.
//
// stdout (--json): `{ "removed": [{ "url", "workspace_id", "slug" }], "released": <number|null>, "credentials_kept": <bool>,
// "error": null | "not_paired" | "invalid_address" | "invalid_pairing_file" }`. Without --json, one line. A store that is not available or does not
// answer never stops the removal (`credentials_kept: true`); an index that is not available gives `released: null`.
import { indexPath, releaseWorkspaces } from './index-db.js';
import { baseUrl, credentialKey, readPairings, syncUrlProblem, writePairings } from './sync-local.js';

const MESSAGES = {
  not_paired: 'this computer is not paired with that address; eminzo sync status lists the pairings',
  invalid_pairing_file: '~/.eminzo/sync.json cannot be read; fix or delete it, then pair again with eminzo sync login',
  invalid_address: 'that is not a valid web address (an https:// URL, http:// only for localhost, with no user, query or fragment)',
};

/** Returns the exit status. `address` is the argument as given; `store` is the secure store (secret-store.js). */
export function forget({ env = process.env, address, json = false, out, err, store, indexFile = indexPath(env) }) {
  const fail = (error) => {
    if (json) out(`${JSON.stringify({ removed: [], released: null, credentials_kept: false, error })}\n`);
    err(`sync forget: ${MESSAGES[error]}\n`);
    return 1;
  };
  if (syncUrlProblem(address)) return fail('invalid_address');
  const url = baseUrl(address);

  let data;
  try { data = readPairings(env); } catch { return fail('invalid_pairing_file'); }
  const gone = data.pairings.filter((p) => p.url === url);
  if (!gone.length) return fail('not_paired');
  data.pairings = data.pairings.filter((p) => p.url !== url);

  // The marks go first: if this stops before sync.json is written, the pairing is still there and forget can be run again;
  // a mark that survives a stop after the write names a workspace no pairing has, which the next send treats as no mark.
  const still = new Set(data.pairings.map((p) => p.workspace_id));
  const orphans = [...new Set(gone.map((p) => p.workspace_id))].filter((id) => !still.has(id));
  const released = orphans.length ? releaseWorkspaces(orphans, indexFile) : 0;
  writePairings(env, data); // an `active` that names a removed pairing is dropped by writePairings

  let kept = false;
  for (const p of gone) {
    try {
      if (!store?.available) { kept = true; continue; }
      store.delete(credentialKey(p));
    } catch {
      kept = true;
    }
  }

  const removed = gone.map((p) => ({ url: p.url, workspace_id: p.workspace_id, slug: p.workspace?.slug ?? null }));
  if (json) {
    out(`${JSON.stringify({ removed, released, credentials_kept: kept, error: null })}\n`);
    return 0;
  }
  const names = removed.map((r) => r.slug ?? r.workspace_id).join(', ');
  const jobs = released === null ? 'the job index is not available, so no job was released'
    : `${released} job${released === 1 ? '' : 's'} released`;
  out(`sync forget: removed ${url} (${names}); ${jobs}\n`);
  if (kept) err('sync forget: the secure store did not remove the credential; it stays there, unused\n');
  return 0;
}
