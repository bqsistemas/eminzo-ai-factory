// The dev-time logo renderer: a pure-Node PNG decoder and the half-block ANSI output shipped in cli/assets/brand/logo.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { decodePng, renderLogo } from '../cli/scripts/render-logo.mjs';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, sum]);
};

/** A PNG made of `rows` (arrays of pixels, each [r,g,b(,a)]) with a filter type per row. */
function makePng(rows, { colorType = 6, depth = 8, interlace = 0, filters = [] } = {}) {
  const bpp = colorType === 6 ? 4 : 3;
  const width = rows[0].length;
  const raw = [];
  let prev = Buffer.alloc(width * bpp);
  rows.forEach((row, y) => {
    const cur = Buffer.from(row.flat());
    const f = filters[y] ?? 0;
    const out = Buffer.alloc(cur.length);
    for (let i = 0; i < cur.length; i += 1) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      const pred = [0, a, b, (a + b) >> 1, paeth][f];
      out[i] = (cur[i] - pred) & 0xff;
    }
    raw.push(Buffer.from([f]), out);
    prev = cur;
  });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(rows.length, 4);
  ihdr[8] = depth; ihdr[9] = colorType; ihdr[12] = interlace;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(raw))), chunk('IEND', Buffer.alloc(0))]);
}

const T = [0, 0, 0, 0];
const TEAL = [20, 184, 166, 255];
const DARK = [10, 14, 20, 255];

test('decodePng reads 8-bit RGBA and RGB, undoing every filter type', () => {
  const rows = [
    [[1, 2, 3, 255], [4, 5, 6, 255], [7, 8, 9, 0]],
    [[10, 20, 30, 255], [40, 50, 60, 128], [70, 80, 90, 255]],
    [[200, 100, 50, 255], [5, 5, 5, 255], [255, 0, 255, 255]],
    [[9, 9, 9, 255], [8, 8, 8, 255], [7, 7, 7, 255]],
    [[0, 0, 0, 255], [255, 255, 255, 255], [128, 128, 128, 255]],
  ];
  for (const [i, filters] of [[0, [0, 0, 0, 0, 0]], [1, [1, 2, 3, 4, 1]]]) {
    const png = decodePng(makePng(rows, { filters }));
    assert.equal(png.width, 3, `case ${i}`);
    assert.equal(png.height, 5);
    assert.deepEqual([...png.data.subarray(0, 12)], rows[0].flat());
    assert.deepEqual([...png.data.subarray(12 * 4, 12 * 4 + 12)], rows[4].flat());
  }
  const rgb = decodePng(makePng([[[9, 8, 7], [6, 5, 4]]], { colorType: 2 }));
  assert.deepEqual([...rgb.data], [9, 8, 7, 255, 6, 5, 4, 255]);
});

test('decodePng refuses what it does not support, with a clear message', () => {
  assert.throws(() => decodePng(Buffer.from('not a png at all')), /not a PNG/);
  assert.throws(() => decodePng(makePng([[TEAL]], { interlace: 1 })), /interlaced/);
  assert.throws(() => decodePng(makePng([[TEAL]], { depth: 16 })), /8-bit/);
  assert.throws(() => decodePng(makePng([[[1, 2, 3]]], { colorType: 3 })), /RGB or RGBA/);
});

test('renderLogo draws two pixel rows per text row with half blocks; transparent pixels get no color', () => {
  const png = decodePng(makePng([
    [T, TEAL],
    [T, DARK],
    [TEAL, T],
    [T, T],
  ]));
  const logo = renderLogo(png, { cols: 2 });
  assert.equal(logo.width, 2);
  assert.equal(logo.height, 2);
  assert.equal(logo.truecolor.length, 2);
  // First row: left cell empty, right cell fg teal over bg dark.
  assert.equal(logo.truecolor[0], ' \u001b[38;2;20;184;166;48;2;10;14;20m▀\u001b[0m');
  // Second row: left cell has only its top pixel (fg, no bg); right cell is empty.
  assert.equal(logo.truecolor[1], '\u001b[38;2;20;184;166m▀\u001b[0m ');
  assert.match(logo.ansi256[0], /\u001b\[38;5;\d+;48;5;\d+m▀/);
  for (const line of logo.mono) assert.doesNotMatch(line, /\u001b/);
  assert.equal(logo.mono[0], ' ▀');
  assert.equal(logo.mono[1], '▀ ');
});

test('the shipped logo.json is the rendered icon: three variants of the same size, mono without escapes', () => {
  const logo = JSON.parse(readFileSync(fileURLToPath(new URL('../cli/assets/brand/logo.json', import.meta.url)), 'utf8'));
  assert.ok(logo.width >= 26 && logo.width <= 34, `width ${logo.width}`);
  for (const key of ['truecolor', 'ansi256', 'mono']) assert.equal(logo[key].length, logo.height, key);
  assert.ok(logo.truecolor.every((l) => l.includes('\u001b[38;2;')) || logo.truecolor.some((l) => l.includes('\u001b[38;2;')));
  assert.ok(logo.mono.every((l) => !l.includes('\u001b') && [...l].length === logo.width));
  const fresh = renderLogo(decodePng(readFileSync(fileURLToPath(new URL('../cli/assets/brand/eminzo-icon.png', import.meta.url)))), { cols: logo.width });
  assert.deepEqual(fresh, logo, 'logo.json is stale: run node cli/scripts/render-logo.mjs');
});
