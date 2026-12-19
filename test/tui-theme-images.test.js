// The installer's look: one palette (truecolor, 256-color fallback, none under NO_COLOR) and the terminal image
// protocols the logo uses (iTerm2 and WezTerm inline images, the Kitty graphics protocol for Kitty and Ghostty).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { COLORS, makeTheme, nearest256 } from '../cli/src/tui/theme.js';
import { cleanupImages, imageProtocol, placeImage } from '../cli/src/tui/images.js';

const ESC = '\u001b';

test('the palette has the five colors of the identity', () => {
  assert.deepEqual(COLORS, { bg: '#0B1117', brand: '#39FF14', text: '#E6EDF3', muted: '#8B949E', border: '#303B45' });
});

test('nearest256 maps a color to the closest cube or gray index', () => {
  assert.equal(nearest256('#000000'), 16);
  assert.equal(nearest256('#ffffff'), 231);
  assert.equal(nearest256(COLORS.brand), 82, 'the green is the (95,255,0) cube cell');
  const gray = nearest256('#303B45');
  assert.ok(gray >= 232 || gray >= 16, 'a border color exists');
});

test('theme: truecolor, 256-color and no color; the no-color theme returns the text untouched', () => {
  const tc = makeTheme({ color: true, truecolor: true });
  assert.equal(tc.brand('x'), `${ESC}[38;2;57;255;20mx${ESC}[0m`);
  assert.equal(tc.muted('x'), `${ESC}[38;2;139;148;158mx${ESC}[0m`);
  assert.equal(tc.border('x'), `${ESC}[38;2;48;59;69mx${ESC}[0m`);
  const c256 = makeTheme({ color: true, truecolor: false });
  assert.match(c256.brand('x'), new RegExp(`^${ESC}\\[38;5;${nearest256(COLORS.brand)}mx${ESC}\\[0m$`));
  assert.ok(!c256.brand('x').includes('38;2;'));
  const none = makeTheme({ color: false, truecolor: true });
  assert.ok(tc.chip('x').includes('48;2;57;255;20') && tc.chip('x').includes('38;2;11;17;23'), 'the chip is dark text on the brand green');
  for (const name of ['brand', 'text', 'muted', 'border', 'bold', 'ok', 'warn', 'bad', 'chip']) assert.equal(none[name]('x'), 'x', name);
});

const base = { TERM: 'xterm-256color' };

test('imageProtocol picks the protocol from the environment', () => {
  assert.equal(imageProtocol({ ...base, TERM_PROGRAM: 'iTerm.app' }), 'iterm2');
  assert.equal(imageProtocol({ ...base, TERM_PROGRAM: 'WezTerm' }), 'iterm2');
  assert.equal(imageProtocol({ ...base, KITTY_WINDOW_ID: '3' }), 'kitty');
  assert.equal(imageProtocol({ TERM: 'xterm-kitty' }), 'kitty');
  assert.equal(imageProtocol({ ...base, TERM_PROGRAM: 'ghostty' }), 'kitty');
  assert.equal(imageProtocol({ TERM: 'xterm-ghostty' }), 'kitty');
  assert.equal(imageProtocol(base), null);
  assert.equal(imageProtocol({ TERM_PROGRAM: 'Apple_Terminal', TERM: 'xterm-256color' }), null);
});

test('imageProtocol is off inside tmux and screen, with EMINZO_NO_IMAGES, with NO_COLOR and on a dumb terminal', () => {
  const iterm = { ...base, TERM_PROGRAM: 'iTerm.app' };
  assert.equal(imageProtocol({ ...iterm, TMUX: '/tmp/tmux-1/default,1,0' }), null);
  assert.equal(imageProtocol({ ...iterm, TERM: 'screen-256color' }), null);
  assert.equal(imageProtocol({ ...iterm, TERM: 'tmux-256color' }), null);
  assert.equal(imageProtocol({ ...iterm, STY: '123.pts' }), null);
  assert.equal(imageProtocol({ ...iterm, EMINZO_NO_IMAGES: '1' }), null);
  assert.equal(imageProtocol({ ...iterm, EMINZO_NO_IMAGES: '' }), 'iterm2', 'an empty value is not an opt-out');
  assert.equal(imageProtocol({ ...iterm, NO_COLOR: '1' }), null);
  assert.equal(imageProtocol({ TERM: 'dumb', TERM_PROGRAM: 'iTerm.app' }), null);
  assert.equal(imageProtocol({ KITTY_WINDOW_ID: '1', TMUX: 'x', TERM: 'xterm-256color' }), null);
});

const PNG = Buffer.from('tiny-png-bytes');
const B64 = PNG.toString('base64');

test('iTerm2 and WezTerm: one OSC 1337 File=inline with the size in cells, placed with the cursor saved and restored', () => {
  const out = placeImage('iterm2', PNG, { row: 4, col: 10, cols: 18, rows: 7 });
  const NAME = Buffer.from('eminzo-logo.png').toString('base64');
  assert.equal(out, `${ESC}7${ESC}[4;10H${ESC}]1337;File=name=${NAME};inline=1;size=${PNG.length};width=18;height=7;preserveAspectRatio=1:${B64}\u0007${ESC}8`);
});

test('Kitty and Ghostty: the graphics protocol, a chunked base64 PNG that does not move the cursor', () => {
  const small = placeImage('kitty', PNG, { row: 2, col: 3, cols: 18, rows: 7 });
  assert.equal(small, `${ESC}7${ESC}[2;3H${ESC}_Ga=T,f=100,t=d,c=18,r=7,C=1,q=2,m=0;${B64}${ESC}\\${ESC}8`);
  const big = Buffer.alloc(9000, 7);
  const out = placeImage('kitty', big, { row: 1, col: 1, cols: 18, rows: 7 });
  const chunks = [...out.matchAll(/\u001b_G([^;]*);([^\u001b]*)\u001b\\/g)];
  assert.equal(chunks.length, 3, '12000 base64 characters are three chunks of at most 4096');
  assert.match(chunks[0][1], /^a=T,f=100,t=d,c=18,r=7,C=1,q=2,m=1$/);
  assert.equal(chunks[1][1], 'm=1');
  assert.equal(chunks[2][1], 'm=0');
  assert.ok(chunks.every((c) => c[2].length <= 4096));
  assert.equal(chunks.map((c) => c[2]).join(''), big.toString('base64'));
});

test('cleanup: Kitty deletes every image it placed, iTerm2 has nothing to delete, no protocol sends nothing', () => {
  assert.equal(cleanupImages('kitty'), `${ESC}_Ga=d,d=A,q=2${ESC}\\`);
  assert.equal(cleanupImages('iterm2'), '');
  assert.equal(cleanupImages(null), '');
  assert.equal(placeImage(null, PNG, { row: 1, col: 1, cols: 1, rows: 1 }), '');
});
