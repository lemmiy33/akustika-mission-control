#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CARD_PATH = process.env.CARD_PATH ? path.resolve(process.env.CARD_PATH) : path.join(ROOT, 'mission.card.md');
const OUT_PATH = process.env.CARD_OUT ? path.resolve(process.env.CARD_OUT) : path.join(ROOT, 'web', 'src', 'card.generated.json');

const REQUIRED_ROOM_KEYS = [
  'briefing',
  'meeting',
  'approval',
  'workspace',
  'command',
  'server',
  'pantry',
  'lounge',
];
const VALID_WORKS_IN = new Set(['command', 'workspace', 'server']);

function fail(msg) {
  console.error(`[card.mjs] ERROR: ${msg}`);
  process.exit(1);
}

function extractHexAccent(raw) {
  const match = raw.match(/#[0-9a-fA-F]{6}\b/);
  if (!match) fail(`UI_ACCENT must include a 6-digit hex colour (got "${raw}")`);
  return match[0].toLowerCase();
}

function parseCard(markdown) {
  const lines = markdown.split(/\r?\n/);
  const startIdx = lines.findIndex((l) => l.trim() === '=== MISSION CARD ===');
  const endIdx = lines.findIndex((l) => l.trim() === '=== END CARD ===');
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    fail('mission.card.md must contain === MISSION CARD === ... === END CARD === block');
  }

  const block = lines.slice(startIdx + 1, endIdx);
  let appName = '';
  let theme = '';
  let artStyle = '';
  let officeSetting = '';
  let uiAccentRaw = '';

  const team = [];
  const rooms = {};
  let section = 'header';

  for (const rawLine of block) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('TEAM')) {
      section = 'team';
      continue;
    }
    if (line.startsWith('ROOM LABELS')) {
      section = 'rooms';
      continue;
    }

    if (section === 'header') {
      if (line.startsWith('APP_NAME:')) appName = line.slice('APP_NAME:'.length).trim();
      else if (line.startsWith('THEME:')) theme = line.slice('THEME:'.length).trim();
      else if (line.startsWith('ART_STYLE:')) artStyle = line.slice('ART_STYLE:'.length).trim();
      else if (line.startsWith('OFFICE_SETTING:')) officeSetting = line.slice('OFFICE_SETTING:'.length).trim();
      else if (line.startsWith('UI_ACCENT:')) uiAccentRaw = line.slice('UI_ACCENT:'.length).trim();
    } else if (section === 'team') {
      if (!line.startsWith('|')) continue;
      if (/^\|\s*name\s*\|/i.test(line)) continue;
      if (/^\|[\s-|]+\|$/.test(line)) continue;

      const cells = line
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim());
      if (cells.length < 4) {
        fail(`Invalid TEAM table row (expected 4-5 columns): ${line}`);
      }
      const [name, role, worksIn, character, extraDetails = '-'] = cells;
      const details = !extraDetails || extraDetails === '-' ? '' : extraDetails;
      team.push({ name, role, worksIn, character, details });
    } else if (section === 'rooms') {
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) fail(`Invalid ROOM LABELS line (expected "key = label"): ${line}`);
      const key = line.slice(0, eqIdx).trim();
      const label = line.slice(eqIdx + 1).trim();
      if (!key || !label) fail(`Empty room key or label in line: ${line}`);
      if (rooms[key]) fail(`Duplicate room key "${key}"`);
      rooms[key] = label;
    }
  }

  if (!appName) fail('APP_NAME is required');
  if (!uiAccentRaw) fail('UI_ACCENT is required');
  const uiAccent = extractHexAccent(uiAccentRaw);

  if (team.length < 2 || team.length > 8) {
    fail(`TEAM must have 2-8 members (got ${team.length})`);
  }

  const seenNames = new Set();
  const leads = [];
  for (let i = 0; i < team.length; i += 1) {
    const m = team[i];
    if (!/^[a-z][a-z0-9]*$/.test(m.name)) {
      fail(`Member #${i + 1} name "${m.name}" must be a lowercase single word (a-z, 0-9)`);
    }
    if (seenNames.has(m.name)) {
      fail(`Duplicate team member name "${m.name}"`);
    }
    seenNames.add(m.name);

    if (!m.role) fail(`Member "${m.name}" must have a role`);
    if (m.role.toLowerCase() === 'lead') {
      leads.push({ index: i, name: m.name });
    }

    if (!VALID_WORKS_IN.has(m.worksIn)) {
      fail(`Member "${m.name}" has invalid worksIn "${m.worksIn}" (expected command | workspace | server)`);
    }
    if (!m.character) {
      fail(`Member "${m.name}" must describe who the character is`);
    }
  }

  if (leads.length !== 1) {
    fail(`TEAM must have exactly ONE member with role "lead" (found ${leads.length}: ${leads.map((l) => l.name).join(', ') || 'none'})`);
  }
  if (leads[0].index !== 0) {
    fail(`The lead ("${leads[0].name}") must be the FIRST member in TEAM (found at position ${leads[0].index + 1})`);
  }

  for (const key of REQUIRED_ROOM_KEYS) {
    if (!rooms[key]) {
      fail(`Missing required room label for key "${key}"`);
    }
  }

  return {
    appName,
    uiAccent,
    theme,
    artStyle,
    officeSetting,
    team,
    rooms,
  };
}

if (!fs.existsSync(CARD_PATH)) {
  fail(`Mission card not found at ${CARD_PATH}`);
}

const raw = fs.readFileSync(CARD_PATH, 'utf8');
const parsed = parseCard(raw);

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      const code = err?.code;
      const retryable = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
      if (!retryable || attempt === 24) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {}
        throw err;
      }
      sleepSync(15 + Math.min(40, attempt * 3));
    }
  }
}

writeJsonAtomic(OUT_PATH, parsed);

console.log(`[card.mjs] Validated ${parsed.team.length} team members and ${Object.keys(parsed.rooms).length} rooms -> ${path.relative(ROOT, OUT_PATH)}`);
