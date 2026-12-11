// `eminzo sync use [<workspace>]`: the workspace this computer's jobs go to. Local only: it reads and writes
// ~/.eminzo/sync.json (sync-local.js) and nothing else, with no network and without the secure store.
//
// Without an argument it prints the active workspace. With one (a pairing's workspace_id, or its slug once the web was
// read; any case) it sets the one pairing that is not revoked and matches. stdout is always one JSON object:
// `{ "active": { "url", "workspace_id", "slug" } | null, "needs_use": boolean, "error": null | "not_paired" | "unknown"
// | "revoked" | "ambiguous" }`. On an error sync.json is left byte for byte as it was, stderr has one `sync use:` line
// (never the argument) and the exit is 1.
import { activePairing, needsUse, readPairings, setActive } from './sync-local.js';

const MESSAGES = {
  not_paired: 'this computer is not paired with any workspace; run eminzo sync login first',
  unknown: 'no workspace of this computer has that id or slug; eminzo sync status lists them',
  revoked: 'that workspace\'s pairing was revoked; pair again with eminzo sync login',
  ambiguous: 'that matches more than one workspace of this computer; use its workspace id',
};

/** The active pairing as `use` and `status` show it: `{ url, workspace_id, slug }`, or null. */
export const activeView = (pairing) => (pairing ? { url: pairing.url, workspace_id: pairing.workspace_id, slug: pairing.workspace?.slug ?? null } : null);

/** Returns the exit status. `target` is the argument (already checked by sync.js) or null to print. */
export function use({ env = process.env, target = null, out, err }) {
  const show = (data, error) => {
    out(`${JSON.stringify({ active: activeView(activePairing(data)), needs_use: needsUse(data), error }, null, 2)}\n`);
    if (error) err(`sync use: ${MESSAGES[error]}\n`);
    return error ? 1 : 0;
  };
  const data = readPairings(env);
  if (target === null) return show(data, null);
  if (!data.pairings.length) return show(data, 'not_paired');
  const wanted = target.toLowerCase();
  const matches = data.pairings.filter((p) => p.workspace_id.toLowerCase() === wanted || (p.workspace?.slug ?? '').toLowerCase() === wanted);
  const live = matches.filter((p) => !p.revoked);
  if (live.length > 1) return show(data, 'ambiguous');
  if (live.length === 0) return show(data, matches.length ? 'revoked' : 'unknown');
  setActive(env, live[0].url, live[0].workspace_id);
  return show(readPairings(env), null);
}
