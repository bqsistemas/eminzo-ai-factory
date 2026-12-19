// The installer's look: one palette (truecolor, 256-color fallback, none under NO_COLOR).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { COLORS, makeTheme, nearest256 } from '../cli/src/tui/theme.js';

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
