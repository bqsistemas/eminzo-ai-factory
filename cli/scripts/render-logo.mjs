#!/usr/bin/env node
// Dev-time only: prepares the Eminzo mark for the installer. Nothing here runs at install time: the CLI ships the
// generated files, never an image decoder.
//   node cli/scripts/render-logo.mjs [cli/assets/brand/eminzo-mark.png] [--cols 18] [--rows 7] [--out cli/assets/brand/logo.json]
//     renders the mark into the colored text the installer shows where no terminal image protocol is available (logo.json);
//   node cli/scripts/render-logo.mjs <big-mark.png> --make-mark [--width 360]
//     crops the mark to its visible area and writes the PNG the installer sends to terminals that show images (eminzo-mark.png).
// The text logo packs a 2x2 block of area-averaged pixels into each cell with the quadrant blocks (one foreground and one
// background color per cell, whichever split fits the four pixels best). Pixels that are mostly transparent get no color at
// all, so the edges of the mark blend into whatever background the terminal has.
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

// The text logo is drawn in Eminzo green (#39FF14, the brand): the mark's luminance is mapped onto a ramp from a dark green
// through the brand green to a light green highlight, whatever hue the PNG has. (The inline PNG is the official asset, untouched.)
const RAMP = [[0, [6, 70, 10]], [0.5, [57, 255, 20]], [1, [200, 255, 184]]];
/** The shade of green for a color: its luminance picks the point on the ramp (mid gray is exactly #39FF14). */
export function toGreen(c) {
  const t = Math.max(0, Math.min(1, (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 270));
  const [[t0, a], [t1, b]] = t <= 0.5 ? [RAMP[0], RAMP[1]] : [RAMP[1], RAMP[2]];
  const k = (t - t0) / (t1 - t0);
  return { r: Math.round(a[0] + (b[0] - a[0]) * k), g: Math.round(a[1] + (b[1] - a[1]) * k), b: Math.round(a[2] + (b[2] - a[2]) * k) };
}

// The quadrant blocks by which of the four pixels (upper left 1, upper right 2, lower left 4, lower right 8) are foreground.
const QUADRANT = ' ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█';
// The terminal background the logo is tuned for (the installer's dark theme): transparent pixels are judged against it.
const BG = { r: 11, g: 17, b: 23 };
const SOLID = 0.5;
// The mark against anything dark: green clearly above red and bright enough to see.
const isMark = (p) => p.a >= SOLID && p.g > 60 && p.g - p.r > 40;

const mean = (ps) => ({ r: ps.reduce((n, p) => n + p.r, 0) / ps.length, g: ps.reduce((n, p) => n + p.g, 0) / ps.length, b: ps.reduce((n, p) => n + p.b, 0) / ps.length, a: ps.reduce((n, p) => n + p.a, 0) / ps.length });
const over = (p) => ({ r: p.r * p.a + BG.r * (1 - p.a), g: p.g * p.a + BG.g * (1 - p.a), b: p.b * p.a + BG.b * (1 - p.a) });
const rgb = (c) => ({ r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) });

/** The split of four pixels into foreground and background that loses the least color, as a mask into QUADRANT. */
function bestSplit(px) {
  const flat = px.map(over);
  let best = 1; let bestCost = Infinity;
  for (let mask = 1; mask < 16; mask += 1) {
    const side = [flat.filter((_, i) => mask & (1 << i)), flat.filter((_, i) => !(mask & (1 << i)))];
    const cost = side.reduce((total, group) => {
      if (!group.length) return total;
      const m = mean(group.map((c) => ({ ...c, a: 1 })));
      return total + group.reduce((n, c) => n + (c.r - m.r) ** 2 + (c.g - m.g) ** 2 + (c.b - m.b) ** 2, 0);
    }, 0);
    if (cost < bestCost - 1e-9) { best = mask; bestCost = cost; }
  }
  return best;
}

/**
 * @param {{ width: number, height: number, data: Uint8Array }} png the mark, RGBA
 * @returns {{ truecolor: string[], ansi256: string[], mono: string[], width: number, height: number }}
 *   one string per text row; `mono` has no escape codes (the mark's shape only, for NO_COLOR)
 */
export function renderLogo(png, { cols = 18, rows } = {}) {
  const height = rows ?? Math.max(1, Math.round((cols * png.height) / png.width / 2));
  const grid = resample(png, cols * 2, height * 2);
  const at = (x, y) => { const i = (y * grid.width + x) * 4; return { r: grid.data[i], g: grid.data[i + 1], b: grid.data[i + 2], a: grid.data[i + 3] / 255 }; };
  const truecolor = []; const ansi256 = []; const mono = [];
  for (let cy = 0; cy < height; cy += 1) {
    let t = ''; let a = ''; let m = '';
    for (let cx = 0; cx < cols; cx += 1) {
      const px = [at(cx * 2, cy * 2), at(cx * 2 + 1, cy * 2), at(cx * 2, cy * 2 + 1), at(cx * 2 + 1, cy * 2 + 1)];
      if (px.every((p) => p.a < 0.1)) { t += ' '; a += ' '; m += ' '; continue; }
      let mask = bestSplit(px);
      const side = (mk) => px.filter((_, i) => Boolean(mask & (1 << i)) === mk);
      // The drawn side (foreground) is the more solid one; the other is the background, painted only when it is solid too.
      if (mean(side(true)).a < mean(side(false)).a) mask = 15 ^ mask;
      const fg = side(true); const bg = side(false);
      const f = toGreen(rgb(mean(fg.map((p) => ({ ...p })).map((p) => ({ ...p, ...over(p), a: p.a })))));
      const solidBg = bg.length > 0 && mean(bg).a >= SOLID;
      const b = solidBg ? toGreen(rgb(mean(bg.map((p) => ({ ...p, ...over(p) }))))) : null;
      const ch = QUADRANT[mask];
      t += `\u001b[38;2;${f.r};${f.g};${f.b}${b ? `;48;2;${b.r};${b.g};${b.b}` : ''}m${ch}\u001b[0m`;
      a += `\u001b[38;5;${to256(f)}${b ? `;48;5;${to256(b)}` : ''}m${ch}\u001b[0m`;
      m += QUADRANT[px.reduce((n, p, i) => n | (isMark(p) ? 1 << i : 0), 0)];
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
  const width = Number(flag('--width') ?? 360);
  const cols = Number(flag('--cols') ?? 18);
  const rows = flag('--rows');
  const out = resolve(flag('--out') ?? join(brand, makeMark ? 'eminzo-mark.png' : 'logo.json'));
  try {
    if (makeMark) {
      if (!args[0]) throw new Error('--make-mark needs the source PNG: node cli/scripts/render-logo.mjs <mark.png> --make-mark');
      const cut = cropToAlpha(decodePng(readFileSync(resolve(args[0]))));
      const small = resample(cut, width, Math.round((width * cut.height) / cut.width));
      writeFileSync(out, encodePng(small));
      process.stdout.write(`wrote ${out} (${small.width}x${small.height})\n`);
    } else {
      if (!Number.isInteger(cols) || cols < 8 || cols > 120) throw new Error('--cols must be a whole number between 8 and 120');
      const input = resolve(args[0] ?? join(brand, 'eminzo-mark.png'));
      const logo = renderLogo(decodePng(readFileSync(input)), { cols, rows: rows ? Number(rows) : undefined });
      writeFileSync(out, `${JSON.stringify(logo, null, 1)}\n`);
      process.stdout.write(`${logo.mono.join('\n')}\nwrote ${out} (${logo.width}x${logo.height})\n`);
    }
  } catch (err) {
    process.stderr.write(`render-logo: ${err.message}\n`);
    process.exitCode = 1;
  }
}
