// The dev-time logo renderer: a pure-Node PNG decoder and the half-block ANSI output shipped in cli/assets/brand/logo.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { BRAND, SHADE, cropToAlpha, decodePng, encodePng, quantize, renderLogo, resample } from '../cli/scripts/render-logo.mjs';

const SOURCE = new URL('../cli/scripts/brand/eminzo-mark-source.png', import.meta.url);
const strip = (s) => s.replace(/\u001b\[[0-9;]*m/g, '');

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

const px = (c) => `${c.r};${c.g};${c.b}`;
const LIGHT = [200, 200, 200, 255];
const DIM = [50, 50, 50, 255];

test('renderLogo draws half blocks: full block, half block with no background, and an upper half block over a second tone', () => {
  const img = (rows) => decodePng(makePng(rows));
  const solid = renderLogo(img([[LIGHT, LIGHT], [LIGHT, LIGHT]]), { cols: 2, rows: 1 });
  assert.equal(solid.truecolor[0], `\u001b[38;2;${px(BRAND)}m█\u001b[0m`.repeat(2));
  assert.equal(solid.mono[0], '██');
  // Ribbon on top only: an upper half block with no background (the terminal's own shows through).
  const top = renderLogo(img([[LIGHT, LIGHT], [T, T]]), { cols: 2, rows: 1 });
  assert.equal(top.truecolor[0], `\u001b[38;2;${px(BRAND)}m▀\u001b[0m`.repeat(2));
  assert.equal(top.mono[0], '▀▀');
  const bottom = renderLogo(img([[T, T], [LIGHT, LIGHT]]), { cols: 2, rows: 1 });
  assert.equal(bottom.mono[0], '▄▄');
  // A clearly darker fold under the face: the upper half block takes the face as foreground and the fold as background.
  const fold = renderLogo(img([[LIGHT, LIGHT], [DIM, DIM]]), { cols: 2, rows: 1 });
  assert.equal(fold.truecolor[0], `\u001b[38;2;${px(BRAND)};48;2;${px(SHADE)}m▀\u001b[0m`.repeat(2));
  assert.match(fold.ansi256[0], /\u001b\[38;5;\d+;48;5;\d+m▀/);
  assert.equal(fold.mono[0], '▀▀', 'mono keeps the shape only');
  assert.equal(renderLogo(img([[T, T], [T, T]]), { cols: 2, rows: 1 }).truecolor[0], '  ');
});

test('renderLogo removes isolated pixels and keeps every tone a solid patch', () => {
  const rows = Array.from({ length: 6 }, (_, y) => Array.from({ length: 6 }, (_, x) => (x === 5 && y === 0 ? LIGHT : x < 4 ? (y < 3 ? LIGHT : (x === 1 && y === 4 ? LIGHT : DIM)) : T)));
  const logo = renderLogo(decodePng(makePng(rows)), { cols: 6, rows: 3 });
  assert.equal(logo.mono[0].at(-1), ' ', 'the lone pixel is gone');
  const colors = new Set([...logo.truecolor.join('').matchAll(/[34]8;2;(\d+;\d+;\d+)/g)].map((m) => m[1]));
  assert.ok(colors.size <= 2, [...colors].join(' | '));
});

test('renderLogo sizes the output in cells: cols by rows, one string per row, all variants the same shape', () => {
  const rows = Array.from({ length: 8 }, (_, y) => Array.from({ length: 12 }, (_, x) => ((x + y) % 3 ? TEAL : T)));
  const logo = renderLogo(decodePng(makePng(rows)), { cols: 6, rows: 4 });
  assert.equal(logo.width, 6);
  assert.equal(logo.height, 4);
  for (const key of ['truecolor', 'ansi256', 'mono']) assert.equal(logo[key].length, 4, key);
  assert.ok(logo.mono.every((l) => [...l].length === 6));
});

test('quantize rounds every channel to a multiple of the step, so the shipped PNG compresses', () => {
  const q = quantize({ width: 1, height: 1, data: Uint8Array.from([3, 13, 250, 255]) }, 8);
  assert.deepEqual([...q.data], [0, 16, 248, 255]);
});

const shipped = () => JSON.parse(readFileSync(fileURLToPath(new URL('../cli/assets/brand/logo.json', import.meta.url)), 'utf8'));

test('the shipped logo.json is the rendered mark: 26x11 cells, same shape in every variant, and not stale', () => {
  const logo = shipped();
  assert.equal(logo.width, 26);
  assert.equal(logo.height, 11);
  for (const key of ['truecolor', 'ansi256', 'mono']) assert.equal(logo[key].length, logo.height, key);
  assert.ok(logo.mono.every((l) => !l.includes('\u001b') && [...l].length === logo.width && /^[ █▀▄]*$/.test(l)), 'mono uses only full and half blocks');
  logo.truecolor.forEach((l, n) => { assert.equal(strip(l), logo.mono[n], `truecolor row ${n} has the mono shape`); assert.equal(strip(logo.ansi256[n]), logo.mono[n], `ansi256 row ${n} has the mono shape`); });
  const mark = decodePng(readFileSync(SOURCE));
  assert.deepEqual(renderLogo(mark, { cols: logo.width, rows: logo.height }), logo, 'logo.json is stale: run node cli/scripts/render-logo.mjs');
});

test('the shipped logo has at most three tones, every one a green, and no cell stands alone', () => {
  const logo = shipped();
  const colors = new Set([...logo.truecolor.join('').matchAll(/[34]8;2;(\d+;\d+;\d+)/g)].map((m) => m[1]));
  assert.ok(colors.size >= 2 && colors.size <= 3, [...colors].join(' | '));
  assert.ok(colors.has(px(BRAND)));
  for (const c of colors) { const [r, g, b] = c.split(';').map(Number); assert.ok(g > r && g > b, `green: ${c}`); }
  const cell = (x, y) => (y >= 0 && y < logo.height && x >= 0 && x < logo.width && logo.mono[y][x] !== ' ');
  logo.mono.forEach((l, y) => [...l].forEach((ch, x) => {
    if (ch === ' ') return;
    assert.ok(cell(x - 1, y) || cell(x + 1, y) || cell(x, y - 1) || cell(x, y + 1), `cell ${x},${y} is alone`);
  }));
  assert.ok(logo.mono.some((l) => l.includes('█')) && logo.mono.some((l) => l.includes('▀')));
});

test('the PNG sent to image terminals is small: sized for the logo box and under 30 KB', () => {
  const file = readFileSync(fileURLToPath(new URL('../cli/assets/brand/eminzo-logo.png', import.meta.url)));
  const png = decodePng(file);
  assert.ok(png.width >= 160 && png.width <= 300, `width ${png.width}`);
  assert.ok(file.length < 30 * 1024, `${file.length} bytes`);
});
