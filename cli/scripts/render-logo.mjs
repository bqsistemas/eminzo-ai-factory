#!/usr/bin/env node
// Dev-time only: renders the Eminzo icon (PNG) into the ANSI text the installer shows (cli/assets/brand/logo.json).
// Nothing here runs at install time: the CLI ships the generated text, never an image decoder.
//   node cli/scripts/render-logo.mjs [cli/assets/brand/eminzo-icon.png] [--cols 30] [--out cli/assets/brand/logo.json]
// Each text row draws two pixel rows with the upper half block (fg = top pixel, bg = bottom pixel).
// Mostly transparent pixels get no color at all, so the rounded edges of the icon blend into the terminal.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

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

/** Box-filters the image to `w` x `h` pixels: color averaged over the opaque pixels, alpha averaged over all. */
function scale(png, w, h) {
  const out = [];
  for (let y = 0; y < h; y += 1) {
    const row = [];
    const y0 = Math.floor((y * png.height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * png.height) / h));
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.floor((x * png.width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * png.width) / w));
      let r = 0; let g = 0; let b = 0; let alpha = 0; let n = 0;
      for (let yy = y0; yy < y1; yy += 1) {
        for (let xx = x0; xx < x1; xx += 1) {
          const i = (yy * png.width + xx) * 4;
          const al = png.data[i + 3];
          r += png.data[i] * al; g += png.data[i + 1] * al; b += png.data[i + 2] * al; alpha += al; n += 1;
        }
      }
      row.push(alpha === 0 ? null : { r: Math.round(r / alpha), g: Math.round(g / alpha), b: Math.round(b / alpha), a: alpha / n / 255 });
    }
    out.push(row);
  }
  return out;
}

const OPAQUE = 0.5;
const solid = (px) => (px && px.a >= OPAQUE ? px : null);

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

// The teal mark against the dark square: green clearly above red and bright enough to see.
const isMark = (c) => c.g > 60 && c.g - c.r > 40;

/**
 * @returns {{ truecolor: string[], ansi256: string[], mono: string[], width: number, height: number }}
 *   one string per text row; `mono` has no escape codes (the teal mark only, for NO_COLOR)
 */
export function renderLogo(png, { cols = 30 } = {}) {
  const pxRows = Math.max(2, Math.round((cols * png.height) / png.width / 2) * 2);
  const grid = scale(png, cols, pxRows);
  const truecolor = []; const ansi256 = []; const mono = [];
  const MARK = 110; // luminance above which a pixel is part of the mark, not the dark square
  for (let y = 0; y < pxRows; y += 2) {
    let t = ''; let a = ''; let m = '';
    for (let x = 0; x < cols; x += 1) {
      const top = solid(grid[y][x]);
      const bot = solid(grid[y + 1][x]);
      if (!top && !bot) { t += ' '; a += ' '; m += ' '; } else if (top && !bot) {
        t += `\u001b[38;2;${top.r};${top.g};${top.b}m▀\u001b[0m`;
        a += `\u001b[38;5;${to256(top)}m▀\u001b[0m`;
      } else if (!top && bot) {
        t += `\u001b[38;2;${bot.r};${bot.g};${bot.b}m▄\u001b[0m`;
        a += `\u001b[38;5;${to256(bot)}m▄\u001b[0m`;
      } else {
        t += `\u001b[38;2;${top.r};${top.g};${top.b};48;2;${bot.r};${bot.g};${bot.b}m▀\u001b[0m`;
        a += `\u001b[38;5;${to256(top)};48;5;${to256(bot)}m▀\u001b[0m`;
      }
      if (top || bot) {
        const on = (top && isMark(top) ? 1 : 0) | (bot && isMark(bot) ? 2 : 0);
        m += ' ▀▄█'[on];
      }
    }
    truecolor.push(t); ansi256.push(a); mono.push(m);
  }
  return { truecolor, ansi256, mono, width: cols, height: pxRows / 2 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const args = process.argv.slice(2);
  const flag = (name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
  const cols = Number(flag('--cols') ?? 30);
  const out = resolve(flag('--out') ?? join(here, '..', 'assets', 'brand', 'logo.json'));
  const input = resolve(args[0] ?? join(here, '..', 'assets', 'brand', 'eminzo-icon.png'));
  try {
    if (!Number.isInteger(cols) || cols < 8 || cols > 120) throw new Error('--cols must be a whole number between 8 and 120');
    const logo = renderLogo(decodePng(readFileSync(input)), { cols });
    writeFileSync(out, `${JSON.stringify(logo, null, 1)}\n`);
    process.stdout.write(`${logo.mono.join('\n')}\nwrote ${out} (${logo.width}x${logo.height})\n`);
  } catch (err) {
    process.stderr.write(`render-logo: ${err.message}\n`);
    process.exitCode = 1;
  }
}
