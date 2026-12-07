#!/usr/bin/env node
/**
 * Converts raw/icon.png into a valid multi-size Windows .ico (raw/app.ico)
 * containing 16x16, 32x32, 48x48, 64x64, 128x128, and 256x256 PNG-encoded ICO entries.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'raw', 'icon.png');
const OUT = path.join(ROOT, 'raw', 'app.ico');

if (!fs.existsSync(SRC)) {
  console.log('[make-ico] raw/icon.png not found, skipping');
  process.exit(0);
}

const sizes = [16, 32, 48, 64, 128, 256];
const images = await Promise.all(
  sizes.map((s) => sharp(SRC).resize(s, s, { kernel: sharp.kernel.nearest }).png().toBuffer())
);

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type = icon
header.writeUInt16LE(images.length, 4);

const entries = [];
let offset = 6 + images.length * 16;

for (let i = 0; i < images.length; i += 1) {
  const s = sizes[i];
  const img = images[i];
  const entry = Buffer.alloc(16);
  entry.writeUInt8(s === 256 ? 0 : s, 0);
  entry.writeUInt8(s === 256 ? 0 : s, 1);
  entry.writeUInt8(0, 2);
  entry.writeUInt8(0, 3);
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(img.length, 8);
  entry.writeUInt32LE(offset, 12);
  entries.push(entry);
  offset += img.length;
}

fs.writeFileSync(OUT, Buffer.concat([header, ...entries, ...images]));
console.log(`[make-ico] Generated ${OUT}`);
