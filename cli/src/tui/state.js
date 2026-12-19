// The installer's state machine: pure functions, no terminal. `reduce(state, key)` handles a keypress,
// `update(state, event)` handles what the install reports (a step changed, the run finished, a timer tick).
// A key is `{ name, ctrl }` (what node:readline gives); `state.exit` becomes `{ code, cancelled }` when the installer should close.

export const SCREENS = ['welcome', 'components', 'progress', 'summary'];

/**
 * @param {{ version: string, welcome: { bullets: string[], plan: string }, mcp: boolean,
 *   tools: { tool: string, label: string, desc: string, size: string, status: string, checked: boolean }[] }} data
 */
export function initialState({ version, welcome, mcp, tools }) {
  const items = [
    { id: 'skills', label: 'Skills and agents', desc: 'The Eminzo skills and factory agents for Claude Code and Codex.', locked: true, checked: true },
    ...(mcp ? [{ id: 'mcp', label: 'MCP server', desc: 'The read-only "eminzo" tools, registered in Claude Code and Codex.', locked: true, checked: true }] : []),
    ...tools.map((t) => ({ id: t.tool, tool: t.tool, label: t.label, desc: t.desc, size: t.size, status: t.status, locked: false, checked: t.checked })),
  ];
  return { screen: 'welcome', version, welcome, mcp, items, cursor: 0, rows: [], tick: 0, exit: null };
}

/** The tools the person left checked. */
export const selectedTools = (state) => state.items.filter((i) => i.tool && i.checked).map((i) => i.tool);

const cancel = (state, ctrl) => ({ ...state, exit: { cancelled: true, code: ctrl ? 130 : 1 } });
const isCancel = (k) => (k.ctrl && k.name === 'c') || k.name === 'escape' || (!k.ctrl && k.name === 'q');

/** The progress rows for the current choice: the base install, then each checked tool. */
function startRows(state) {
  const base = { id: 'base', label: state.mcp ? 'Skills, agents and MCP server' : 'Skills and agents', state: 'pending', note: 'waiting' };
  const tools = state.items.filter((i) => i.tool && i.checked).map((i) => ({ id: i.tool, label: i.label, state: 'pending', note: 'waiting' }));
  return [base, ...tools];
}

/** @returns {object} the next state */
export function reduce(state, key) {
  const ctrlC = key.ctrl && key.name === 'c';
  switch (state.screen) {
    case 'welcome':
      if (isCancel(key)) return cancel(state, ctrlC);
      return key.name === 'return' || key.name === 'enter' ? { ...state, screen: 'components' } : state;
    case 'components': {
      if (isCancel(key)) return cancel(state, ctrlC);
      const last = state.items.length - 1;
      if (key.name === 'up' || key.name === 'k') return { ...state, cursor: Math.max(0, state.cursor - 1) };
      if (key.name === 'down' || key.name === 'j') return { ...state, cursor: Math.min(last, state.cursor + 1) };
      if (key.name === 'space') {
        const item = state.items[state.cursor];
        if (item.locked) return state;
        return { ...state, items: state.items.map((i, n) => (n === state.cursor ? { ...i, checked: !i.checked } : i)) };
      }
      if (key.name === 'return' || key.name === 'enter') return { ...state, screen: 'progress', rows: startRows(state) };
      return state;
    }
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
    case 'step':
      return { ...state, rows: state.rows.map((r) => (r.id === event.id ? { ...r, state: event.status, note: event.note ?? r.note } : r)) };
    case 'finished':
      return { ...state, screen: 'summary' };
    default:
      return state;
  }
}
