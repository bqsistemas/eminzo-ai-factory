#!/usr/bin/env node
// Dev-time only: draws cli/assets/brand/logo.json (the truecolor rows) as a PNG, one 8x16 pixel box per cell, a half block as
// two 8x8 halves, on #1E1E1E, so the text logo can be looked at without a terminal. With --compare it puts the source mark
// beside it.
//   node cli/scripts/preview-logo.mjs <out.png> [--compare <out.png>] [--scale 3]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decodePng, encodePng, resample } from './render-logo.mjs';

const brand = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'brand');
const BG = [0x1e, 0x1e, 0x1e];
const CELL = /\u001b\[38;2;(\d+);(\d+);(\d+)(?:;48;2;(\d+);(\d+);(\d+))?m(.)\u001b\[0m| /gu;

/** The logo as an RGBA image: `scale` repeats every pixel. */
export function rasterize(logo, scale = 1) {
  const w = logo.width * 8; const h = logo.height * 16;
  const img = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i += 1) img.set([...BG, 255], i * 4);
  const paint = (x0, y0, ww, hh, c) => { for (let y = y0; y < y0 + hh; y += 1) for (let x = x0; x < x0 + ww; x += 1) img.set([...c, 255], (y * w + x) * 4); };
  logo.truecolor.forEach((line, cy) => {
    let cx = 0;
    for (const m of line.matchAll(CELL)) {
      if (m[0] === ' ') { cx += 1; continue; }
      const fg = [m[1], m[2], m[3]].map(Number);
      const bg = m[4] === undefined ? BG : [m[4], m[5], m[6]].map(Number);
      const x = cx * 8; const y = cy * 16;
      if (m[7] === '█') paint(x, y, 8, 16, fg);
      else if (m[7] === '▀') { paint(x, y, 8, 8, fg); paint(x, y + 8, 8, 8, bg); }
      else if (m[7] === '▄') { paint(x, y, 8, 8, bg); paint(x, y + 8, 8, 8, fg); }
      cx += 1;
    }
  });
  if (scale === 1) return { width: w, height: h, data: img };
  const big = new Uint8Array(w * scale * h * scale * 4);
  for (let y = 0; y < h * scale; y += 1) for (let x = 0; x < w * scale; x += 1) big.set(img.subarray(((Math.floor(y / scale)) * w + Math.floor(x / scale)) * 4, ((Math.floor(y / scale)) * w + Math.floor(x / scale)) * 4 + 4), (y * w * scale + x) * 4);
  return { width: w * scale, height: h * scale, data: big };
}

/** The source mark scaled to `height` pixels tall over the preview background, side by side with `preview`. */
export function sideBySide(source, preview) {
  const h = preview.height;
  const w = Math.round((source.width * h) / source.height);
  const small = resample(source, w, h);
  const gap = 24;
  const out = new Uint8Array((w + gap + preview.width) * h * 4);
  for (let i = 0; i < out.length / 4; i += 1) out.set([...BG, 255], i * 4);
  const totalW = w + gap + preview.width;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const a = small.data[(y * w + x) * 4 + 3] / 255;
      for (let k = 0; k < 3; k += 1) out[(y * totalW + x) * 4 + k] = Math.round(small.data[(y * w + x) * 4 + k] * a + BG[k] * (1 - a));
    }
    out.set(preview.data.subarray(y * preview.width * 4, (y + 1) * preview.width * 4), (y * totalW + w + gap) * 4);
  }
  return { width: totalW, height: h, data: out };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
  const compare = flag('--compare');
  const scale = Number(flag('--scale') ?? 1);
  const logo = JSON.parse(readFileSync(join(brand, 'logo.json'), 'utf8'));
  const preview = rasterize(logo, scale);
  if (args[0]) writeFileSync(resolve(args[0]), encodePng(preview));
  if (compare) writeFileSync(resolve(compare), encodePng(sideBySide(decodePng(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'brand', 'eminzo-mark-source.png'))), preview)));
}
