#!/usr/bin/env node
// Dev-time only: prepares the Eminzo mark for the installer. Nothing here runs at install time: the CLI ships the
// generated files, never an image decoder.
//   node cli/scripts/render-logo.mjs [cli/scripts/brand/eminzo-mark-source.png] [--cols 26] [--rows 11] [--out cli/assets/brand/logo.json]
//     renders the mark into the colored text the installer shows where no terminal image protocol is available (logo.json);
//   node cli/scripts/render-logo.mjs <big-mark.png> --make-mark [--width 360]
//     crops the mark to its visible area, sizes it for the logo box and writes the PNG the installer sends to terminals that show
//     images (cli/assets/brand/eminzo-logo.png, under 30 KB: only this one ships; the source stays in cli/scripts/brand).
// The text logo is a flat two-tone drawing of the mark made of half blocks (see "The text logo" below); where the mark is
// transparent no color is painted, so the terminal's own background shows.
// node cli/scripts/preview-logo.mjs rasterizes logo.json to a PNG so the result can be looked at.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Decodes an 8-bit, non-interlaced RGB or RGBA PNG.
 * @returns {{ width: number, height: number, data: Uint8Array }} RGBA, 4 bytes per pixel
 */
export function decodePng(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG file');
  let header = null;
  const idat = [];
  for (let at = 8; at + 8 <= buf.length;) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], colorType: body[9], interlace: body[12] };
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  if (!header) throw new Error('not a PNG file (no header)');
  if (header.interlace !== 0) throw new Error('interlaced PNGs are not supported; save it non-interlaced');
  if (header.depth !== 8) throw new Error(`only 8-bit PNGs are supported (this one is ${header.depth}-bit)`);
  if (header.colorType !== 2 && header.colorType !== 6) throw new Error('only RGB or RGBA PNGs are supported (no palette or grayscale)');
  const bpp = header.colorType === 6 ? 4 : 3;
  const stride = header.width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * header.height) throw new Error('the PNG data is truncated');
  const pixels = Buffer.alloc(stride * header.height);
  for (let y = 0; y < header.height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i += 1) {
      const a = i >= bpp ? pixels[y * stride + i - bpp] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= bpp ? pixels[(y - 1) * stride + i - bpp] : 0;
      let pred;
      switch (filter) {
        case 0: pred = 0; break;
        case 1: pred = a; break;
        case 2: pred = b; break;
        case 3: pred = (a + b) >> 1; break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
          pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          break;
        }
        default: throw new Error(`the PNG has an unknown filter type (${filter})`);
      }
      pixels[y * stride + i] = (line[i] + pred) & 0xff;
    }
  }
  const data = new Uint8Array(header.width * header.height * 4);
  for (let p = 0; p < header.width * header.height; p += 1) {
    data[p * 4] = pixels[p * bpp];
    data[p * 4 + 1] = pixels[p * bpp + 1];
    data[p * 4 + 2] = pixels[p * bpp + 2];
    data[p * 4 + 3] = bpp === 4 ? pixels[p * bpp + 3] : 255;
  }
  return { width: header.width, height: header.height, data };
}

/**
 * Area-averages the image down to `w` x `h` pixels: every source pixel under a target pixel counts, in proportion to how
 * much of it the target covers; colors are weighted by alpha, so transparent pixels never tint a color.
 * @returns {{ width: number, height: number, data: Uint8Array }} RGBA
 */
export function resample(png, w, h) {
  const data = new Uint8Array(w * h * 4);
  const sx = png.width / w;
  const sy = png.height / h;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let r = 0; let g = 0; let b = 0; let alpha = 0; let weight = 0;
      for (let yy = Math.floor(y * sy); yy < Math.min(png.height, Math.ceil((y + 1) * sy)); yy += 1) {
        const wy = Math.min(yy + 1, (y + 1) * sy) - Math.max(yy, y * sy);
        for (let xx = Math.floor(x * sx); xx < Math.min(png.width, Math.ceil((x + 1) * sx)); xx += 1) {
          const wt = wy * (Math.min(xx + 1, (x + 1) * sx) - Math.max(xx, x * sx));
          const i = (yy * png.width + xx) * 4;
          const a = png.data[i + 3] * wt;
          r += png.data[i] * a; g += png.data[i + 1] * a; b += png.data[i + 2] * a; alpha += a; weight += wt;
        }
      }
      const o = (y * w + x) * 4;
      if (alpha > 0) { data[o] = Math.round(r / alpha); data[o + 1] = Math.round(g / alpha); data[o + 2] = Math.round(b / alpha); }
      data[o + 3] = weight > 0 ? Math.round(alpha / weight) : 0;
    }
  }
  return { width: w, height: h, data };
}

/** The image cut to the box that holds every pixel with alpha of at least `min`. */
export function cropToAlpha(png, min = 8) {
  let x0 = png.width; let y0 = png.height; let x1 = -1; let y1 = -1;
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      if (png.data[(y * png.width + x) * 4 + 3] < min) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) throw new Error('the image is fully transparent');
  const width = x1 - x0 + 1;
  const height = y1 - y0 + 1;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) data.set(png.data.subarray(((y0 + y) * png.width + x0) * 4, ((y0 + y) * png.width + x0 + width) * 4), y * width * 4);
  return { width, height, data };
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function pngChunk(type, body) {
  const head = Buffer.alloc(4); head.writeUInt32BE(body.length);
  const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), body])));
  return Buffer.concat([head, Buffer.from(type), body, tail]);
}

/** An 8-bit RGBA, non-interlaced PNG. */
export function encodePng({ width, height, data }) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}

/** Every channel (alpha too) rounded to a multiple of `step`: far fewer distinct values, so the PNG deflates to a fraction of its size. */
export function quantize(png, step = 8) {
  return { ...png, data: Uint8Array.from(png.data, (v) => Math.min(255, Math.round(v / step) * step)) };
}

/** The 256-color index closest to an RGB color (6x6x6 cube or the gray ramp). */
function to256(c) {
  const level = (v) => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
  const cube = (v) => [0, 95, 135, 175, 215, 255][level(v)];
  const ci = 16 + 36 * level(c.r) + 6 * level(c.g) + level(c.b);
  const gray = Math.max(0, Math.min(23, Math.round((((c.r + c.g + c.b) / 3) - 8) / 10)));
  const gv = 8 + gray * 10;
  const dist = (r, g, b) => (r - c.r) ** 2 + (g - c.g) ** 2 + (b - c.b) ** 2;
  return dist(cube(c.r), cube(c.g), cube(c.b)) <= dist(gv, gv, gv) ? ci : 232 + gray;
}

// The text logo is a flat, two-tone drawing of the mark's shape, not a rendering of its 3D shading (a luminance ramp turns every
// gradient into speckle at this size). Steps:
//   1. Shape: the alpha channel, area-averaged onto a pixel grid twice as tall as the text grid, thresholded, then cleaned (isolated
//      pixels removed, one-pixel holes filled) so the outline, the "e" counter and the 2's bar stay clear.
//   2. Tone: each pixel is the brand green (the ribbon's face) or a darker green (the folds and inner shadow, where the source is clearly
//      darker than its face), then a majority filter makes every tone a solid patch.
//   3. Cells: half blocks. Each cell holds two vertical pixels: both set and equal is a full block, both set and different is an upper half
//      block with the lower tone as background, one set is a half block with no background (the terminal's own shows through). Half
//      blocks are full-cell glyphs that every font draws edge to edge; quadrants would double the horizontal resolution but their
//      diagonal and corner glyphs are drawn with gaps or different weights in many fonts, which brings the speckle back.
export const BRAND = { r: 0x39, g: 0xff, b: 0x14 };
export const SHADE = { r: 0x1e, g: 0x8a, b: 0x0b };
const TONES = [BRAND, SHADE];

const lumaOf = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const COVER = 0.5;

/** The pixel grid of the mark: `shape` (1 = ribbon) and `tone` (0 brand, 1 shade) per pixel, `w` x `h`. */
export function markPixels(png, w, h, { darker = 0.62 } = {}) {
  const grid = resample(png, w, h);
  const shape = new Uint8Array(w * h);
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    shape[i] = grid.data[i * 4 + 3] >= COVER * 255 ? 1 : 0;
    lum[i] = lumaOf(grid.data[i * 4], grid.data[i * 4 + 1], grid.data[i * 4 + 2]);
  }
  const at = (m, x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : m[y * w + x]);
  const around4 = (m, x, y) => at(m, x - 1, y) + at(m, x + 1, y) + at(m, x, y - 1) + at(m, x, y + 1);
  // Isolated pixels go; a hole with ribbon on three or four sides is filled.
  for (let pass = 0; pass < 2; pass += 1) {
    const next = Uint8Array.from(shape);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const n = around4(shape, x, y);
      if (shape[y * w + x] && n <= 0) next[y * w + x] = 0;
      if (!shape[y * w + x] && n >= 4) next[y * w + x] = 1;
    }
    shape.set(next);
  }
  // The face is the typical brightness of the ribbon; clearly darker pixels are folds.
  const lit = [...lum].filter((_, i) => shape[i]).sort((p, q) => p - q);
  const face = lit.length ? lit[Math.floor(lit.length * 0.6)] : 0;
  const tone = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) tone[i] = shape[i] && lum[i] < face * darker ? 1 : 0;
  // Majority filter: a pixel takes the tone most of its 3x3 neighbourhood (itself counted twice) has; repeated until it settles.
  for (let pass = 0; pass < 4; pass += 1) {
    const next = Uint8Array.from(tone);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      if (!shape[y * w + x]) continue;
      let dark = 0; let all = 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        if (!at(shape, x + dx, y + dy)) continue;
        const wt = dx === 0 && dy === 0 ? 2 : 1;
        all += wt; dark += wt * at(tone, x + dx, y + dy);
      }
      next[y * w + x] = dark * 2 > all ? 1 : 0;
    }
    tone.set(next);
  }
  return { w, h, shape, tone };
}

const hexOf = (c) => `${c.r};${c.g};${c.b}`;

/** The cell for two vertical pixels (`top`, `bottom`: tone index or -1 for none): `{ ch, fg, bg }` with tone indexes. */
function cellOf(top, bottom) {
  if (top < 0 && bottom < 0) return { ch: ' ', fg: -1, bg: -1 };
  if (bottom < 0) return { ch: '▀', fg: top, bg: -1 };
  if (top < 0) return { ch: '▄', fg: bottom, bg: -1 };
  if (top === bottom) return { ch: '█', fg: top, bg: -1 };
  return { ch: '▀', fg: top, bg: bottom };
}

/**
 * @param {{ width: number, height: number, data: Uint8Array }} png the mark, RGBA
 * @returns {{ truecolor: string[], ansi256: string[], mono: string[], width: number, height: number }}
 *   one string per text row; `mono` has no escape codes (the same shape in █ ▀ ▄, for NO_COLOR)
 */
export function renderLogo(png, { cols = 26, rows = 11 } = {}) {
  const height = rows;
  const px = markPixels(png, cols, height * 2);
  const get = (x, y) => (px.shape[y * px.w + x] ? px.tone[y * px.w + x] : -1);
  const truecolor = []; const ansi256 = []; const mono = [];
  for (let cy = 0; cy < height; cy += 1) {
    let t = ''; let a = ''; let m = '';
    for (let cx = 0; cx < cols; cx += 1) {
      const { ch, fg, bg } = cellOf(get(cx, cy * 2), get(cx, cy * 2 + 1));
      if (fg < 0) { t += ' '; a += ' '; m += ' '; continue; }
      t += `\u001b[38;2;${hexOf(TONES[fg])}${bg >= 0 ? `;48;2;${hexOf(TONES[bg])}` : ''}m${ch}\u001b[0m`;
      a += `\u001b[38;5;${to256(TONES[fg])}${bg >= 0 ? `;48;5;${to256(TONES[bg])}` : ''}m${ch}\u001b[0m`;
      m += bg >= 0 ? '▀' : ch;
    }
    truecolor.push(t); ansi256.push(a); mono.push(m);
  }
  return { truecolor, ansi256, mono, width: cols, height };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const brand = join(here, '..', 'assets', 'brand');
  const args = process.argv.slice(2);
  const flag = (name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
  const makeMark = args.includes('--make-mark');
  if (makeMark) args.splice(args.indexOf('--make-mark'), 1);
  const width = Number(flag('--width') ?? 240);
  const cols = Number(flag('--cols') ?? 26);
  const rows = flag('--rows');
  const out = resolve(flag('--out') ?? join(brand, makeMark ? 'eminzo-logo.png' : 'logo.json'));
  try {
    if (makeMark) {
      if (!args[0]) throw new Error('--make-mark needs the source PNG: node cli/scripts/render-logo.mjs <mark.png> --make-mark');
      const cut = cropToAlpha(decodePng(readFileSync(resolve(args[0]))));
      const small = resample(cut, width, Math.round((width * cut.height) / cut.width));
      const file = encodePng(quantize(small, 8));
      writeFileSync(out, file);
      process.stdout.write(`wrote ${out} (${small.width}x${small.height}, ${file.length} bytes)\n`);
    } else {
      if (!Number.isInteger(cols) || cols < 8 || cols > 120) throw new Error('--cols must be a whole number between 8 and 120');
      const input = resolve(args[0] ?? join(here, 'brand', 'eminzo-mark-source.png'));
      const logo = renderLogo(decodePng(readFileSync(input)), { cols, rows: rows ? Number(rows) : undefined });
      writeFileSync(out, `${JSON.stringify(logo, null, 1)}\n`);
      process.stdout.write(`${logo.mono.join('\n')}\nwrote ${out} (${logo.width}x${logo.height})\n`);
    }
  } catch (err) {
    process.stderr.write(`render-logo: ${err.message}\n`);
    process.exitCode = 1;
  }
}
