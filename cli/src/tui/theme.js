// The installer's palette (the five colors of the Eminzo identity) and the paint functions built from it.
// Truecolor where the terminal says it has it, the closest 256-color index otherwise, and nothing at all under NO_COLOR.
//
// The terminal's own background is left alone: painting #0B1117 on every cell fights light themes, leaves stripes after a
// resize and bleeds on terminals that do not clear with the background color. `bg` is the color the logo and the contrast
// of the other four were tuned against. Plain text uses the terminal's default foreground (bold for emphasis), because
// #E6EDF3 would vanish on a light terminal; `text` stays in the palette for the places that paint it on purpose.
export const COLORS = Object.freeze({ bg: '#0B1117', brand: '#39FF14', text: '#E6EDF3', muted: '#8B949E', border: '#303B45' });

// Status colors outside the identity palette: only for a warning and a failure, where color carries meaning.
export const STATUS = Object.freeze({ warn: '#D29922', bad: '#F85149' });

const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

/** The 256-color index closest to a `#rrggbb` color (6x6x6 cube or the gray ramp). */
export function nearest256(hex) {
  const [r, g, b] = rgb(hex);
  const levels = [0, 95, 135, 175, 215, 255];
  const near = (v) => levels.reduce((best, l, i) => (Math.abs(l - v) < Math.abs(levels[best] - v) ? i : best), 0);
  const [ri, gi, bi] = [near(r), near(g), near(b)];
  const cube = [levels[ri], levels[gi], levels[bi]];
  const grayStep = Math.max(0, Math.min(23, Math.round(((r + g + b) / 3 - 8) / 10)));
  const gray = 8 + grayStep * 10;
  const dist = ([x, y, z]) => (x - r) ** 2 + (y - g) ** 2 + (z - b) ** 2;
  return dist(cube) <= dist([gray, gray, gray]) ? 16 + 36 * ri + 6 * gi + bi : 232 + grayStep;
}

/** @returns {Record<string, (text: string) => string>} paint functions; each returns the text unchanged when `color` is false */
export function makeTheme({ color, truecolor }) {
  const wrap = (code) => (text) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
  const fg = (hex) => wrap(truecolor ? `38;2;${rgb(hex).join(';')}` : `38;5;${nearest256(hex)}`);
  const bgFg = (back, front) => wrap(truecolor ? `48;2;${rgb(back).join(';')};38;2;${rgb(front).join(';')}` : `48;5;${nearest256(back)};38;5;${nearest256(front)}`);
  return {
    brand: fg(COLORS.brand),
    text: fg(COLORS.text),
    muted: fg(COLORS.muted),
    border: fg(COLORS.border),
    ok: fg(COLORS.brand),
    warn: fg(STATUS.warn),
    bad: fg(STATUS.bad),
    bold: wrap('1'),
    /** The filled badge of the current step: dark text on the brand color. */
    chip: bgFg(COLORS.brand, COLORS.bg),
  };
}
