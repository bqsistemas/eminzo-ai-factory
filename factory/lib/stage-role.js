// The role text of a worker stage, read from the engine's own roles/ folder (never from
// factory/templates, which a kit install does not ship). The worker asks for it with
// `job <id> role` and the prompt carries it with `--with-role`.
import { join } from 'node:path';

import { stageContract, isWorkerStage } from './stage-contracts.js';
import { Refused, engineDir, installedEngine, readText } from './util.js';

/** `factory/bin/<command>` -> `eminzo <command>`: the same rewrite the installed adapters get. */
const installedCommands = (text) => text.replace(/factory\/bin\/([a-z][a-z-]*)/g, 'eminzo $1');

/** The full role of `stage` for this engine; a stage the worker does not own is refused and named. */
export function stageRoleText(root, stage) {
  if (!isWorkerStage(stage)) throw new Refused(`the job is at ${stage}, which the worker does not own; it has no stage role`);
  const { role } = stageContract(stage);
  const text = readText(join(engineDir(root), 'roles', `${role}.md`));
  if (!text?.trim()) throw new Refused(`the role file roles/${role}.md of the ${stage} stage is missing or empty in this engine`);
  return (installedEngine() ? installedCommands(text) : text).trim();
}

/** The `## Role: <role>` section `prompt --with-role` appends after the prompt block. */
export function roleSection(root, stage) {
  const text = stageRoleText(root, stage); // refuses first, so stageContract below never sees a foreign stage
  return `\n\n## Role: ${stageContract(stage).role}\n\n${text}`;
}
