// The logo as a real image, where the terminal can show one. Two protocols cover the terminals people use:
//   iterm2  OSC 1337 File=inline  (iTerm2 and WezTerm)
//   kitty   the Kitty graphics protocol  (Kitty and Ghostty), a base64 PNG in chunks of at most 4096 characters
// Anything else, and anywhere an escape could be swallowed or printed (tmux, screen, a dumb terminal, NO_COLOR, or when the
// person opts out with EMINZO_NO_IMAGES=1), gets the pre-rendered text logo instead.
const ESC = '\u001b';
const CHUNK = 4096;
// The file name iTerm2 shows if it asks about the download, so the prompt reads "eminzo-logo.png", not a nameless blob.
const NAME = Buffer.from('eminzo-logo.png').toString('base64');

/** @returns {'iterm2' | 'kitty' | null} */
export function imageProtocol(env = process.env) {
  if (env.EMINZO_NO_IMAGES) return null;
  if (env.NO_COLOR) return null;
  const term = env.TERM ?? '';
  if (term === 'dumb') return null;
  // Behind a multiplexer the image would need passthrough that nothing here can check.
  if (env.TMUX || env.STY || term.startsWith('screen') || term.startsWith('tmux')) return null;
  if (env.TERM_PROGRAM === 'iTerm.app' || env.TERM_PROGRAM === 'WezTerm') return 'iterm2';
  if (env.KITTY_WINDOW_ID || term === 'xterm-kitty' || env.TERM_PROGRAM === 'ghostty' || term === 'xterm-ghostty') return 'kitty';
  return null;
}

/** The escape sequence that draws `png` in a box of `cols` x `rows` cells at the 1-based cell (`row`, `col`); the cursor is put back after. */
export function placeImage(protocol, png, { row, col, cols, rows }) {
  const data = Buffer.from(png).toString('base64');
  const at = `${ESC}7${ESC}[${row};${col}H`;
  if (protocol === 'iterm2') return `${at}${ESC}]1337;File=name=${NAME};inline=1;size=${png.length};width=${cols};height=${rows};preserveAspectRatio=1:${data}\u0007${ESC}8`;
  if (protocol !== 'kitty') return '';
  let out = at;
  for (let i = 0; i < data.length || i === 0; i += CHUNK) {
    const more = i + CHUNK < data.length ? 1 : 0;
    const control = i === 0 ? `a=T,f=100,t=d,c=${cols},r=${rows},C=1,q=2,m=${more}` : `m=${more}`;
    out += `${ESC}_G${control};${data.slice(i, i + CHUNK)}${ESC}\\`;
  }
  return `${out}${ESC}8`;
}

/** What removes the images this installer drew (Kitty keeps them until told; iTerm2 images are erased by the text drawn over them). */
export const cleanupImages = (protocol) => (protocol === 'kitty' ? `${ESC}_Ga=d,d=A,q=2${ESC}\\` : '');
