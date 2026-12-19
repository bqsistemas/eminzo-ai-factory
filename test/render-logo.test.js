// The dev-time logo renderer: a pure-Node PNG decoder and the half-block ANSI output shipped in cli/assets/brand/logo.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { cropToAlpha, decodePng, encodePng, renderLogo, resample, toGreen } from '../cli/scripts/render-logo.mjs';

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

test('resample averages every source pixel under a target pixel (area average), weighting colors by alpha', () => {
  const png = decodePng(makePng([
    [[255, 0, 0, 255], [0, 0, 255, 255], T, T],
    [[255, 0, 0, 255], [0, 0, 255, 255], T, T],
  ]));
  const half = resample(png, 2, 1);
  assert.deepEqual([...half.data.subarray(0, 4)], [128, 0, 128, 255], 'red and blue average to purple');
  assert.equal(half.data[7], 0, 'a fully transparent area stays transparent');
  const faded = resample(decodePng(makePng([[[200, 100, 0, 255], [0, 255, 0, 0]]])), 1, 1);
  assert.deepEqual([...faded.data], [200, 100, 0, 128], 'a transparent pixel does not tint the color, it only lowers alpha');
  const odd = resample(decodePng(makePng([[[0, 0, 0, 255], [90, 90, 90, 255], [180, 180, 180, 255]]])), 2, 1);
  assert.ok(odd.data[0] < odd.data[4], 'fractional coverage, left to right');
});

test('cropToAlpha cuts to the visible area and encodePng writes a PNG decodePng reads back', () => {
  const png = decodePng(makePng([[T, T, T, T], [T, TEAL, DARK, T], [T, T, T, T]]));
  const cut = cropToAlpha(png);
  assert.equal(cut.width, 2);
  assert.equal(cut.height, 1);
  const back = decodePng(encodePng(cut));
  assert.deepEqual([...back.data], [...cut.data]);
  assert.equal(back.width, 2);
});

test('renderLogo packs a 2x2 block of pixels per text cell with quadrant blocks; transparent pixels get no color', () => {
  const quad = (ul, ur, ll, lr) => decodePng(makePng([[ul, ur], [ll, lr]]));
  // Teal on top, nothing below: upper half block, foreground only (the terminal's own background shows through).
  const top = renderLogo(quad(TEAL, TEAL, T, T), { cols: 1, rows: 1 });
  const g = toGreen({ r: 20, g: 184, b: 166 });
  assert.equal(top.truecolor[0], `\u001b[38;2;${g.r};${g.g};${g.b}m▀\u001b[0m`);
  // One teal corner over dark pixels: a quadrant with both colors.
  const corner = renderLogo(quad(TEAL, DARK, DARK, DARK), { cols: 1, rows: 1 });
  const d = toGreen({ r: 10, g: 14, b: 20 });
  assert.equal(corner.truecolor[0], `\u001b[38;2;${g.r};${g.g};${g.b};48;2;${d.r};${d.g};${d.b}m▘\u001b[0m`);
  assert.match(corner.ansi256[0], /\u001b\[38;5;\d+(;48;5;\d+)?m▘/);
  assert.equal(renderLogo(quad(T, T, T, T), { cols: 1, rows: 1 }).truecolor[0], ' ');
  const left = renderLogo(quad(TEAL, T, TEAL, T), { cols: 1, rows: 1 });
  assert.equal(left.mono[0], '▌');
  const solid = renderLogo(quad(TEAL, TEAL, TEAL, TEAL), { cols: 1, rows: 1 });
  assert.equal(solid.mono[0], '█');
  for (const line of [...top.mono, ...corner.mono]) assert.doesNotMatch(line, /\u001b/);
});

test('renderLogo sizes the output in cells: cols by rows, one string per row, all variants the same shape', () => {
  const rows = Array.from({ length: 8 }, (_, y) => Array.from({ length: 12 }, (_, x) => ((x + y) % 3 ? TEAL : T)));
  const logo = renderLogo(decodePng(makePng(rows)), { cols: 6, rows: 4 });
  assert.equal(logo.width, 6);
  assert.equal(logo.height, 4);
  for (const key of ['truecolor', 'ansi256', 'mono']) assert.equal(logo[key].length, 4, key);
  assert.ok(logo.mono.every((l) => [...l].length === 6));
});

test('the shipped logo.json is the rendered mark: about 18x7 cells, mono without escapes, and not stale', () => {
  const logo = JSON.parse(readFileSync(fileURLToPath(new URL('../cli/assets/brand/logo.json', import.meta.url)), 'utf8'));
  assert.ok(logo.width >= 14 && logo.width <= 22, `width ${logo.width}`);
  assert.ok(logo.height >= 5 && logo.height <= 9, `height ${logo.height}`);
  for (const key of ['truecolor', 'ansi256', 'mono']) assert.equal(logo[key].length, logo.height, key);
  assert.ok(logo.truecolor.some((l) => l.includes('\u001b[38;2;')));
  assert.ok(logo.mono.every((l) => !l.includes('\u001b') && [...l].length === logo.width));
  const mark = decodePng(readFileSync(fileURLToPath(new URL('../cli/assets/brand/eminzo-mark.png', import.meta.url))));
  assert.deepEqual(renderLogo(mark, { cols: logo.width, rows: logo.height }), logo, 'logo.json is stale: run node cli/scripts/render-logo.mjs');
  assert.ok(mark.width >= 200 && mark.width <= 600, 'the shipped PNG is sized for a terminal, not for a poster');
});

test('toGreen maps luminance onto shades of Eminzo green: dark green, #39FF14 in the middle, a light green highlight', () => {
  const lum = (c) => 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
  const dark = toGreen({ r: 0, g: 0, b: 0 });
  const mid = toGreen({ r: 135, g: 135, b: 135 });
  const light = toGreen({ r: 255, g: 255, b: 255 });
  assert.deepEqual(mid, { r: 57, g: 255, b: 20 });
  assert.ok(lum(dark) < lum(mid) && lum(mid) < lum(light));
  for (const c of [dark, mid, light]) assert.ok(c.g >= c.r && c.g >= c.b, 'always green');
  assert.ok(light.r > mid.r, 'the highlight is lighter');
  assert.equal(toGreen({ r: 20, g: 184, b: 166 }).g > 150, true);
});

test('the shipped text logo is green: every color in logo.json is green-dominant in truecolor', () => {
  const logo = JSON.parse(readFileSync(fileURLToPath(new URL('../cli/assets/brand/logo.json', import.meta.url)), 'utf8'));
  const colors = [...logo.truecolor.join('').matchAll(/[34]8;2;(\d+);(\d+);(\d+)/g)].map((m) => m.slice(1).map(Number));
  assert.ok(colors.length > 20);
  assert.ok(colors.every(([r, g, b]) => g >= r && g >= b), 'no teal left');
});
