// The only part of the installer that touches a terminal: raw keys in, a full-screen frame out, and everything put back on the way out.
// Alternate screen on, cursor hidden, raw mode on; `close()` undoes all of it, once, whatever ended the run.
import { emitKeypressEvents } from 'node:readline';

const ENTER = '\u001b[?1049h\u001b[?25l';
const LEAVE = '\u001b[?25h\u001b[?1049l';
const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

/**
 * @param {{ stdin, stdout, proc?: object, onKey: (key: {name?: string, ctrl: boolean}) => void,
 *   onResize: () => void, onSignal: (code: number) => void, onFatal: (err: Error) => void }} options
 */
export function openTerminal({ stdin, stdout, proc = process, cleanup = '', onKey, onResize, onSignal, onFatal }) {
  let open = true;
  const keypress = (_str, key) => { if (key) onKey({ name: key.name, ctrl: Boolean(key.ctrl) }); };
  const resize = () => onResize();
  const signalHandlers = Object.entries(SIGNALS).map(([name, code]) => [name, () => onSignal(code)]);
  const fatal = (err) => onFatal(err);

  const teardown = () => {
    if (!open) return;
    open = false;
    try { stdout.write(`${cleanup}${LEAVE}`); } catch { /* the terminal is already gone */ }
    stdin.removeListener('keypress', keypress);
    try { stdin.setRawMode?.(false); } catch { /* not a terminal any more */ }
    stdin.pause?.();
    stdout.removeListener?.('resize', resize);
    for (const [name, handler] of signalHandlers) proc.removeListener(name, handler);
    proc.removeListener('uncaughtException', fatal);
  };

  try {
    emitKeypressEvents(stdin);
    stdin.setRawMode?.(true);
    stdin.on('keypress', keypress);
    stdin.resume?.();
    stdout.on?.('resize', resize);
    for (const [name, handler] of signalHandlers) proc.on(name, handler);
    proc.on('uncaughtException', fatal);
    stdout.write(ENTER);
  } catch (err) {
    teardown();
    throw err;
  }

  return {
    size: () => ({ cols: stdout.columns || 80, rows: stdout.rows || 24 }),
    /** Paints a whole frame from the top-left, clearing what the previous frame left. */
    // `before` goes out ahead of the frame (delete the images of the last one), `after` behind it (draw this one's image).
    draw(frame, rows, { before = '', after = '' } = {}) {
      if (!open) return;
      const lines = frame.split('\n').slice(0, rows);
      stdout.write(`${before}\u001b[H${lines.map((l) => `${l}\u001b[K`).join('\r\n')}\u001b[J${after}`);
    },
    /** Puts the terminal back. Safe to call twice. */
    close: teardown,
  };
}
