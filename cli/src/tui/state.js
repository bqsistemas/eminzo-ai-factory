// The installer's state machine: pure functions, no terminal. `reduce(state, key)` handles a keypress,
// `update(state, event)` handles what the install reports (the environment check, a step changed, the run finished, a timer tick).
// A key is `{ name, ctrl }` (what node:readline gives); `state.exit` becomes `{ code, cancelled }` when the installer should close.
// Four steps (Welcome, Runtimes, Capabilities, Review), then the progress view and the summary.
import { RUNTIME_IDS, RUNTIME_LABELS } from '../runtimes.js';

export const SCREENS = ['welcome', 'runtimes', 'tools', 'review', 'progress', 'summary'];
export const STEPS = [
  { screen: 'welcome', label: 'Welcome' },
  { screen: 'runtimes', label: 'Runtimes' },
  { screen: 'tools', label: 'Capabilities' },
  { screen: 'review', label: 'Review' },
];
export const NO_RUNTIME = 'Select at least one runtime to continue.';

/** Which of the four steps a screen belongs to (1-based); the progress view and the summary are the last one. */
export const stepOf = (screen) => Math.min(4, Math.max(1, SCREENS.indexOf(screen) + 1));

/**
 * @param {{ version: string, welcome: { files?: Record<string, { write: number, skipped: number }> }, mcp: boolean,
 *   tools: { tool: string, label: string, desc: string, size: string, status: string, checked?: boolean }[], env?: object | null }} data
 */
export function initialState({ version, welcome = {}, mcp, tools, env = null, path = null }) {
  const items = tools.map((t) => ({ id: t.tool, tool: t.tool, label: t.label, desc: t.desc, size: t.size, status: t.status, checked: t.checked !== false }));
  const state = {
    screen: 'welcome', version, welcome, mcp, env: null, items, cursor: 0, error: null, touched: false,
    runtimes: RUNTIME_IDS.map((id) => ({ id, label: RUNTIME_LABELS[id], found: false, version: null, checked: false })),
    // The PATH offer of the Review step: checked unless ~/.eminzo/bin is already on the PATH; null when no rc file is known.
    path: path?.files?.length ? { shell: path.shell, files: path.files, onPath: path.onPath === true, checked: path.checked ?? path.onPath !== true } : null,
    rows: [], tick: 0, exit: null,
  };
  return env ? applyEnv(state, env) : state;
}

/** What the environment check found: detected runtimes are checked, unless the person already chose. */
function applyEnv(state, env) {
  return {
    ...state,
    env,
    runtimes: state.runtimes.map((r) => {
      const found = env.runtimes?.[r.id]?.found === true;
      return { ...r, found, version: env.runtimes?.[r.id]?.version ?? null, checked: state.touched ? r.checked : found };
    }),
  };
}

/** The tools the person left checked (both by default). */
export const selectedTools = (state) => state.items.filter((i) => i.tool && i.checked).map((i) => i.tool);
/** The runtimes the person left checked. */
export const selectedRuntimes = (state) => state.runtimes.filter((r) => r.checked).map((r) => r.id);

const cancel = (state, ctrl) => ({ ...state, exit: { cancelled: true, code: ctrl ? 130 : 1 } });
const isCancel = (k) => (k.ctrl && k.name === 'c') || k.name === 'escape' || (!k.ctrl && k.name === 'q');
const isEnter = (k) => k.name === 'return' || k.name === 'enter';
const isBack = (k) => !k.ctrl && (k.name === 'backspace' || k.name === 'left' || k.name === 'b');
const go = (state, screen) => ({ ...state, screen, cursor: 0, error: null });

/** The progress rows for the current choice: the base install, then each checked tool. */
function startRows(state) {
  const base = { id: 'base', label: state.mcp ? 'Skills, agents and MCP server' : 'Skills and agents', state: 'pending', note: 'waiting' };
  const tools = state.items.filter((i) => i.tool && i.checked).map((i) => ({ id: i.tool, label: i.label, state: 'pending', note: 'waiting' }));
  const config = { id: 'config', label: 'Capabilities config', state: 'pending', note: 'waiting' };
  return [base, ...tools, config, ...(state.path?.checked ? [{ id: 'path', label: 'PATH', state: 'pending', note: 'waiting' }] : [])];
}

/** Up/down and j/k over `count` rows, clamped. */
function moved(state, key, count) {
  if (key.name === 'up' || key.name === 'k') return { ...state, cursor: Math.max(0, state.cursor - 1) };
  if (key.name === 'down' || key.name === 'j') return { ...state, cursor: Math.min(count - 1, state.cursor + 1) };
  return null;
}

/** @returns {object} the next state */
export function reduce(state, key) {
  const ctrlC = key.ctrl && key.name === 'c';
  switch (state.screen) {
    case 'welcome':
      if (isCancel(key)) return cancel(state, ctrlC);
      return isEnter(key) ? go(state, 'runtimes') : state;
    case 'runtimes': {
      if (isCancel(key)) return cancel(state, ctrlC);
      const move = moved(state, key, state.runtimes.length);
      if (move) return move;
      if (key.name === 'space') return { ...state, touched: true, error: null, runtimes: state.runtimes.map((r, n) => (n === state.cursor ? { ...r, checked: !r.checked } : r)) };
      if (isEnter(key)) return selectedRuntimes(state).length ? go(state, 'tools') : { ...state, error: NO_RUNTIME };
      return isBack(key) ? go(state, 'welcome') : state;
    }
    case 'tools': {
      if (isCancel(key)) return cancel(state, ctrlC);
      const move = state.items.length ? moved(state, key, state.items.length) : null;
      if (move) return move;
      if (key.name === 'space' && state.items.length) return { ...state, items: state.items.map((i, n) => (n === state.cursor ? { ...i, checked: !i.checked } : i)) };
      if (isEnter(key)) return go(state, 'review');
      return isBack(key) ? go(state, 'runtimes') : state;
    }
    case 'review':
      if (isCancel(key)) return cancel(state, ctrlC);
      if (state.path && (key.name === 'space' || (!key.ctrl && key.name === 'p'))) return { ...state, path: { ...state.path, checked: !state.path.checked } };
      if (isEnter(key)) return { ...state, screen: 'progress', error: null, rows: startRows(state) };
      return isBack(key) ? go(state, 'tools') : state;
    case 'progress':
      // Nothing to answer while it installs; only Ctrl-C stops it.
      return ctrlC ? cancel(state, true) : state;
    case 'summary':
      if (ctrlC) return cancel(state, true);
      return { ...state, exit: { cancelled: false, code: state.rows.some((r) => r.state === 'failed' || r.state === 'warn') ? 1 : 0 } };
    default:
      return state;
  }
}

/** @returns {object} the next state */
export function update(state, event) {
  switch (event.type) {
    case 'tick':
      return { ...state, tick: state.tick + 1 };
    case 'env':
      return applyEnv(state, event.env);
    case 'step':
      return { ...state, rows: state.rows.map((r) => (r.id === event.id ? { ...r, state: event.status, note: event.note ?? r.note } : r)) };
    case 'finished':
      return { ...state, screen: 'summary' };
    default:
      return state;
  }
}
