// The progress of `base` by hand, on stderr: one line per step, an activity indicator while a long step runs, the total time.
// Pure and injectable (stream, timers' clock, intervals) so a test drives it without a terminal.
//
//   TTY      one line when a step starts; during a long step a spinner with the step and its elapsed time, redrawn in place
//            and erased before any other line is written.
//   no TTY   every line starts with `base: `; during a long step a `still ...` line every `heartbeatMs`; never ESC or a carriage return.
//   quiet    no progress at all (the engine's own warnings and the stop message still go through).
import { formatSpan } from './report.js';

const LONG = new Set(['lock-wait', 'slot-wait', 'install', 'checks']);
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const ERASE = '\r\u001b[2K';
const TEXT_MAX = 300;

/** Display text from a file, a config or a worker: no control characters (ESC included), one line, bounded. */
const clean = (text) => String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, TEXT_MAX);

/** The text of a step, as a person reads it (without the `base: ` prefix). */
export function stepText(event) {
  switch (event?.step) {
    case 'fetch': return `fetching ${clean(event.remote)}`;
    case 'check': return `checking ${clean(event.base)} at ${clean(event.sha).slice(0, 12)}`;
    case 'lock-wait': return `waiting for another base check to finish${Number.isInteger(event.pid) ? ` (pid ${event.pid})` : ''}`;
    case 'worktree': return `preparing ${clean(event.path)}`;
    case 'install': return `installing dependencies (${clean(event.command)})`;
    case 'slot-wait': return `waiting for the checks slot (held by ${clean(event.holder) || 'another run'})`;
    case 'checks': return `running factory/checks.sh (limit ${Number.isFinite(event.limitMinutes) ? event.limitMinutes : 30} min)`;
    default: return '';
  }
}

/** What a long step is doing, for the spinner and the heartbeat. */
function activity(event) {
  switch (event.step) {
    case 'lock-wait': return 'waiting for another base check';
    case 'slot-wait': return 'waiting for the checks slot';
    case 'install': return 'installing dependencies';
    default: return 'running factory/checks.sh';
  }
}

/**
 * @param {{stream: {write: Function, isTTY?: boolean}, tty?: boolean, quiet?: boolean, heartbeatMs?: number, frameMs?: number, now?: () => number}} options
 */
export function progressReporter({ stream, tty = Boolean(stream?.isTTY), quiet = false, heartbeatMs = 30_000, frameMs = 100, now = Date.now } = {}) {
  let timer = null;
  let current = null; // the long step in progress: {event, since}
  let drawn = false;
  let frame = 0;
  const write = (text) => { try { stream.write(text); } catch { /* a closed stderr never stops the check */ } };
  const erase = () => { if (drawn) { write(ERASE); drawn = false; } };
  const stopTimer = () => { if (timer) { clearInterval(timer); timer = null; } };
  const elapsed = () => formatSpan(now() - current.since);
  const draw = () => {
    if (!current) return;
    write(`${ERASE}${FRAMES[frame++ % FRAMES.length]} ${activity(current.event)} · ${elapsed()}`);
    drawn = true;
  };
  const beat = () => { if (current) write(`base: still ${activity(current.event)} · ${elapsed()}\n`); };
  const finishStep = () => { stopTimer(); erase(); current = null; };

  return {
    step(event) {
      if (quiet) return;
      finishStep();
      const text = stepText(event);
      if (!text) return;
      write(`base: ${text}\n`);
      if (!LONG.has(event.step)) return;
      current = { event, since: now() };
      if (tty) { draw(); timer = setInterval(draw, frameMs); } else timer = setInterval(beat, heartbeatMs);
      timer.unref?.();
    },
    /** A line the worker wrote on its stderr (its own warnings): never silenced, never breaks the spinner. */
    line(text) {
      erase();
      write(`${clean(text)}\n`);
    },
    done(ms) {
      if (quiet) return;
      finishStep();
      write(`base: done in ${formatSpan(ms)}\n`);
    },
    stopped() {
      finishStep();
      write('base: stopped; nothing was saved\n');
    },
    close() {
      finishStep();
    },
  };
}
