#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CARD_PATH = path.join(ROOT, 'web', 'src', 'card.generated.json');
const RAW_DIR = path.join(ROOT, 'raw');
const PUBLIC_ASSETS = path.join(ROOT, 'web', 'public', 'assets');
const CHAR_OUT_DIR = path.join(PUBLIC_ASSETS, 'characters');
const OFFICE_OUT_DIR = path.join(PUBLIC_ASSETS, 'office');
const ASSETS_TS_PATH = path.join(ROOT, 'web', 'src', 'officeAssets.ts');
const COORDS_PATH = path.join(ROOT, 'web', 'src', 'office-coordinates.json');

if (!fs.existsSync(CARD_PATH)) {
  console.error('[build-assets] ERROR: web/src/card.generated.json not found. Run scripts/card.mjs first.');
  process.exit(1);
}

const card = JSON.parse(fs.readFileSync(CARD_PATH, 'utf8'));
const isPixelArt = /pixel/i.test(card.artStyle || '');
const resizeKernel = isPixelArt ? sharp.kernel.nearest : sharp.kernel.lanczos3;

// 1. Verify all required raw files exist before doing any work
const missing = [];
const officeRaw = path.join(RAW_DIR, 'office.png');
if (!fs.existsSync(officeRaw)) missing.push('raw/office.png');

for (const member of card.team) {
  for (const file of ['front.png', 'side.png', 'back.png', 'portrait.png']) {
    const p = path.join(RAW_DIR, member.name, file);
    if (!fs.existsSync(p)) missing.push(`raw/${member.name}/${file}`);
  }
}

if (missing.length > 0) {
  console.error('[build-assets] ERROR: Missing required raw asset file(s):');
  for (const m of missing) console.error(`  - ${m}`);
  process.exit(1);
}

/**
 * Flood-fills background from the 4 corners if the image has opaque corners
 * (e.g. solid white or painted grey-white checkerboard). Never touches interior pixels.
 */
async function ensureTransparent(inputPath) {
  const { data, info } = await sharp(inputPath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info;
  const buf = Buffer.from(data);

  const idx = (x, y) => (y * width + x) * channels;
  const corners = [
    idx(0, 0),
    idx(width - 1, 0),
    idx(0, height - 1),
    idx(width - 1, height - 1),
  ];

  // Check if any corner is already transparent; if all 4 corners are transparent, trust existing alpha
  const hasOpaqueCorner = corners.some((c) => buf[c + 3] > 20);
  if (!hasOpaqueCorner) {
    return { buf, width, height };
  }

  // Collect reference background colors from corners (handles both solid and 2-tone checkerboard)
  const bgSamples = [];
  for (const [cx, cy] of [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
    [Math.min(width - 1, 8), 0],
    [0, Math.min(height - 1, 8)],
  ]) {
    const i = idx(cx, cy);
    if (buf[i + 3] > 20) {
      bgSamples.push([buf[i], buf[i + 1], buf[i + 2]]);
    }
  }

  const matchesBg = (i) => {
    if (buf[i + 3] <= 20) return true;
    const r = buf[i];
    const g = buf[i + 1];
    const b = buf[i + 2];
    for (const [sr, sg, sb] of bgSamples) {
      if (Math.abs(r - sr) <= 26 && Math.abs(g - sg) <= 26 && Math.abs(b - sb) <= 26) {
        return true;
      }
    }
    return false;
  };

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const push = (x, y) => {
    const p = y * width + x;
    if (visited[p]) return;
    const i = p * channels;
    if (!matchesBg(i)) return;
    visited[p] = 1;
    queue[tail++] = p;
  };

  for (let x = 0; x < width; x += 1) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    push(0, y);
    push(width - 1, y);
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    const y = (p - x) / width;
    buf[p * channels + 3] = 0;
    if (x > 0) push(x - 1, y);
    if (x + 1 < width) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y + 1 < height) push(x, y + 1);
  }

  return { buf, width, height };
}

/**
 * Find tight bounding box of non-transparent pixels.
 */
function findTrimBounds(buf, width, height) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = buf[(y * width + x) * 4 + 3];
      if (alpha > 10) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { left: 0, top: 0, width, height };
  }
  return {
    left: minX,
    top: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}

function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function colorDist(hexA, hexB) {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

/**
 * Extract dominant strongly colored pixel cluster from front sprite,
 * ignoring transparent, near-black, near-white, and grey pixels.
 */
function extractDominantColor(buf, width, height) {
  const buckets = new Map();
  for (let i = 0; i < width * height * 4; i += 4) {
    if (buf[i + 3] < 200) continue;
    const r = buf[i];
    const g = buf[i + 1];
    const b = buf[i + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    // Ignore near-black outline, near-white hair/teeth, and grey pixels
    if (max < 52) continue;
    if (min > 205) continue;
    if (chroma < 45) continue;

    const [h, s, l] = rgbToHsl(r, g, b);
    // Ignore warm peach/tan skin tones (hue 15..42 with light/mid saturation)
    if (h >= 15 && h <= 42 && l >= 0.52) continue;
    if (s < 0.35 || l < 0.16 || l > 0.85) continue;

    // Quantize to 20px buckets to find strongest main color
    const qr = Math.round(r / 20) * 20;
    const qg = Math.round(g / 20) * 20;
    const qb = Math.round(b / 20) * 20;
    const key = `${qr},${qg},${qb}`;
    const prev = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 };
    prev.count += 1;
    prev.r += r;
    prev.g += g;
    prev.b += b;
    buckets.set(key, prev);
  }

  let best = null;
  for (const entry of buckets.values()) {
    if (!best || entry.count > best.count) best = entry;
  }

  if (!best || best.count === 0) return '#8b5cf6';
  const r = Math.min(255, Math.round(best.r / best.count));
  const g = Math.min(255, Math.round(best.g / best.count));
  const b = Math.min(255, Math.round(best.b / best.count));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function ensureDistinctColors(rawColors) {
  const chosen = [];
  for (const item of rawColors) {
    let hex = item.hex;
    const [r0, g0, b0] = hexToRgb(hex);
    const [h0, s0, l0] = rgbToHsl(r0, g0, b0);
    // Gentle nudges first (lightness/saturation + small +-18 deg hue shifts) before bigger moves
    const candidates = [
      hex,
      hslToHex(h0, Math.min(0.95, s0 + 0.05), Math.min(0.76, l0 + 0.14)),
      hslToHex(h0 - 18, Math.min(0.95, s0), Math.min(0.72, l0 + 0.1)),
      hslToHex(h0 + 18, Math.min(0.95, s0), Math.max(0.4, l0 - 0.12)),
      hslToHex(h0, Math.min(0.95, s0 + 0.1), Math.max(0.36, l0 - 0.18)),
      hslToHex(h0 - 30, 0.85, 0.56),
      hslToHex(h0 + 30, 0.85, 0.56),
      hslToHex(h0 + 140, 0.78, 0.58),
    ];
    for (const cand of candidates) {
      if (chosen.every((prev) => colorDist(prev, cand) >= 56)) {
        hex = cand;
        break;
      }
    }
    chosen.push(hex);
  }
  return chosen;
}

async function processSprites() {
  fs.mkdirSync(OFFICE_OUT_DIR, { recursive: true });
  fs.mkdirSync(CHAR_OUT_DIR, { recursive: true });

  // Preserve crisp HD resolution for detailed architectural maps using lanczos3 (4:3 2400x1800)
  const officeMeta = await sharp(officeRaw).metadata();
  const officeW = officeMeta.width && officeMeta.width >= 1800 ? 2400 : 1448;
  const officeH = Math.round((officeW * 3) / 4);
  const officeDest = path.join(OFFICE_OUT_DIR, 'office_full_map.webp');
  const legacyOfficePng = path.join(OFFICE_OUT_DIR, 'office_full_map.png');
  await sharp(officeRaw)
    .resize(officeW, officeH, { kernel: officeW > 1600 ? sharp.kernel.lanczos3 : resizeKernel, fit: 'fill' })
    .webp({ quality: 90, effort: 6, smartSubsample: true })
    .toFile(officeDest);
  if (fs.existsSync(legacyOfficePng)) {
    fs.unlinkSync(legacyOfficePng);
  }

  // Copy icon if present
  const iconRaw = path.join(RAW_DIR, 'icon.png');
  if (fs.existsSync(iconRaw)) {
    await sharp(iconRaw)
      .resize(128, 128, { kernel: resizeKernel })
      .png()
      .toFile(path.join(PUBLIC_ASSETS, 'icon.png'));
  }

  const outputLog = [{ file: 'assets/office/office_full_map.webp', width: officeW, height: officeH }];
  const rawColors = [];
  const processedPoses = new Map();

  for (const member of card.team) {
    const memOutDir = path.join(CHAR_OUT_DIR, member.name);
    fs.mkdirSync(memOutDir, { recursive: true });

    const poses = {};
    let tallest = 1;
    let widest = 1;

    for (const pose of ['front', 'side', 'back']) {
      const srcPath = path.join(RAW_DIR, member.name, `${pose}.png`);
      const { buf, width, height } = await ensureTransparent(srcPath);
      const bounds = findTrimBounds(buf, width, height);
      const trimmedBuf = await sharp(buf, { raw: { width, height, channels: 4 } })
        .extract(bounds)
        .png()
        .toBuffer();

      poses[pose] = { trimmedBuf, width: bounds.width, height: bounds.height };
      if (bounds.height > tallest) tallest = bounds.height;
      if (bounds.width > widest) widest = bounds.width;

      if (pose === 'front') {
        rawColors.push({ name: member.name, hex: extractDominantColor(buf, width, height) });
      }
    }

    // One shared scale across all 3 poses so feet stay on the same baseline & size never changes on turn
    const maxDim = Math.max(tallest, widest);
    processedPoses.set(member.name, { poses, maxDim, memOutDir });

    for (const size of [256, 48]) {
      const margin = size === 256 ? 16 : 3;
      const innerMax = size - margin * 2;
      const scale = innerMax / maxDim;

      for (const pose of ['front', 'side', 'back']) {
        const p = poses[pose];
        const targetW = Math.max(1, Math.round(p.width * scale));
        const targetH = Math.max(1, Math.round(p.height * scale));
        const resized = await sharp(p.trimmedBuf)
          .resize(targetW, targetH, { kernel: resizeKernel })
          .png()
          .toBuffer();

        const left = Math.floor((size - targetW) / 2);
        const top = Math.max(0, size - margin - targetH); // bottom-aligned baseline!

        const destFile = path.join(memOutDir, `${pose}_${size}.png`);
        await sharp({
          create: {
            width: size,
            height: size,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 0 },
          },
        })
          .composite([{ input: resized, left, top }])
          .png()
          .toFile(destFile);

        outputLog.push({
          file: `assets/characters/${member.name}/${pose}_${size}.png`,
          width: size,
          height: size,
        });
      }
    }

    // Portraits (trim, pad to square, resize to 512 and 128)
    const portraitPath = path.join(RAW_DIR, member.name, 'portrait.png');
    const { buf: pBuf, width: pw, height: ph } = await ensureTransparent(portraitPath);
    const pBounds = findTrimBounds(pBuf, pw, ph);
    const pTrimmed = await sharp(pBuf, { raw: { width: pw, height: ph, channels: 4 } })
      .extract(pBounds)
      .png()
      .toBuffer();

    for (const pSize of [512, 128]) {
      const destPortrait = path.join(memOutDir, `portrait_${pSize}.png`);
      await sharp(pTrimmed)
        .resize(pSize, pSize, {
          kernel: resizeKernel,
          fit: 'contain',
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .png()
        .toFile(destPortrait);

      outputLog.push({
        file: `assets/characters/${member.name}/portrait_${pSize}.png`,
        width: pSize,
        height: pSize,
      });
    }
  }

  const distinctColors = ensureDistinctColors(rawColors);
  const colorByMember = new Map();
  card.team.forEach((m, i) => colorByMember.set(m.name, distinctColors[i]));

  // Build contact sheet (raw/contact-sheet.png) showing front, side, back + accent swatch per member
  const rowH = 140;
  const sheetW = 540;
  const sheetH = card.team.length * rowH + 20;
  const composites = [];

  for (let i = 0; i < card.team.length; i += 1) {
    const m = card.team[i];
    const y = 10 + i * rowH;
    const accent = colorByMember.get(m.name);
    const [ar, ag, ab] = hexToRgb(accent);

    // Accent color swatch
    const swatch = await sharp({
      create: { width: 44, height: 44, channels: 4, background: { r: ar, g: ag, b: ab, alpha: 255 } },
    })
      .png()
      .toBuffer();
    composites.push({ input: swatch, left: 16, top: y + 40 });

    // Baseline guide line
    const baseline = await sharp({
      create: { width: 420, height: 2, channels: 4, background: { r: 100, g: 116, b: 139, alpha: 200 } },
    })
      .png()
      .toBuffer();
    composites.push({ input: baseline, left: 80, top: y + 124 });

    for (let pi = 0; pi < 3; pi += 1) {
      const poseName = ['front', 'side', 'back'][pi];
      const spriteBuf = await sharp(path.join(CHAR_OUT_DIR, m.name, `${poseName}_256.png`))
        .resize(120, 120, { kernel: sharp.kernel.nearest })
        .png()
        .toBuffer();
      composites.push({ input: spriteBuf, left: 90 + pi * 140, top: y + 8 });
    }
  }

  await sharp({
    create: {
      width: sheetW,
      height: sheetH,
      channels: 4,
      background: { r: 18, g: 16, b: 28, alpha: 255 },
    },
  })
    .composite(composites)
    .png()
    .toFile(path.join(RAW_DIR, 'contact-sheet.png'));

  // Write web/src/officeAssets.ts
  const hasCoords = fs.existsSync(COORDS_PATH);
  const spriteEntries = card.team
    .map((m) => {
      const colour = colorByMember.get(m.name);
      return `  ${m.name}: {
    front: '/assets/characters/${m.name}/front_48.png',
    side: '/assets/characters/${m.name}/side_48.png',
    back: '/assets/characters/${m.name}/back_48.png',
    frontLarge: '/assets/characters/${m.name}/front_256.png',
    sideLarge: '/assets/characters/${m.name}/side_256.png',
    backLarge: '/assets/characters/${m.name}/back_256.png',
    portrait: '/assets/characters/${m.name}/portrait_128.png',
    portraitLarge: '/assets/characters/${m.name}/portrait_512.png',
    colour: '${colour}',
  }`;
    })
    .join(',\n');

  const assetsTs = `// Auto-generated by scripts/build-assets.mjs from mission.card.md — do not edit manually.
${hasCoords ? "import coords from './office-coordinates.json';\n" : ''}import card from './card.generated.json';

export const OFFICE_MAP = '/assets/office/office_full_map.webp';

export interface SpriteSet {
  front: string;
  side: string;
  back: string;
  frontLarge: string;
  sideLarge: string;
  backLarge: string;
  portrait: string;
  portraitLarge: string;
  colour: string;
}

export const SPRITES: Record<string, SpriteSet> = {
${spriteEntries}
};
${
  hasCoords
    ? `
export interface PointPct {
  x: number;
  y: number;
}

export interface RoomRegion {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RoomSeat extends PointPct {
  id: string;
  room: string;
}

export interface RoomDoor extends PointPct {
  room: string;
  nodeId: string;
}

export interface CorridorNode extends PointPct {
  id: string;
}

export const ROOM_REGIONS: RoomRegion[] = coords.rooms;
export const ROOM_SEATS: RoomSeat[] = coords.seats;
export const ROOM_DOORS: RoomDoor[] = coords.doors;
export const NODES: CorridorNode[] = coords.nodes;
export const EDGES: Array<[string, string]> = coords.edges as Array<[string, string]>;
export const ROOM_NODE: Record<string, string> = Object.fromEntries(
  coords.doors.map((d) => [d.room, d.nodeId])
);

// Assign every card member their own non-overlapping seat in their "works in" room.
// The lead (${card.team[0]?.name || 'lead'}) gets the first seat in their room.
const seatsByRoom: Record<string, RoomSeat[]> = {};
for (const seat of ROOM_SEATS) {
  if (!seatsByRoom[seat.room]) seatsByRoom[seat.room] = [];
  seatsByRoom[seat.room].push(seat);
}

const assignedWorkHome: Record<string, RoomSeat> = {};
const usedCounts: Record<string, number> = {};
for (const member of card.team) {
  const pool = seatsByRoom[member.worksIn] || [];
  const idx = usedCounts[member.worksIn] || 0;
  if (idx >= pool.length) {
    throw new Error(
      \`[officeAssets] Room "\${member.worksIn}" has \${pool.length} seat(s) in office-coordinates.json, but needs at least \${idx + 1} for "\${member.name}". Add more seats in the picker.\`
    );
  }
  assignedWorkHome[member.name] = pool[idx];
  usedCounts[member.worksIn] = idx + 1;
}

export const WORK_HOME: Record<string, RoomSeat> = assignedWorkHome;
`
    : ''
}
`;

  fs.writeFileSync(ASSETS_TS_PATH, assetsTs, 'utf8');

  console.log('[build-assets] Generated assets:');
  for (const item of outputLog) {
    console.log(`  ${item.file} (${item.width}x${item.height})`);
  }
  console.log('[build-assets] Accent colours:', Object.fromEntries(colorByMember));
  console.log(`[build-assets] Contact sheet saved to raw/contact-sheet.png`);
}

processSprites().catch((err) => {
  console.error('[build-assets] ERROR:', err);
  process.exit(1);
});
