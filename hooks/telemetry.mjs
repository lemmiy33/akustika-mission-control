#!/usr/bin/env node
/**
 * Pure-Node cross-platform Claude Code telemetry hook for Akustika Mission Control.
 * Never exits non-zero, never writes to stdout, redacts secrets, and uses
 * <file>.lock + atomic tmp->rename writes matching server/src/lib.ts.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SATORU_DIR = path.join(ROOT, '.satoru');
const CARD_PATH = path.join(ROOT, 'web', 'src', 'card.generated.json');

function redactSecrets(input) {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{12,}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/((?:password|passwd|pwd|secret|api_?key|token)\s*[:=]\s*)([^\s"',;]+)/gi, '$1[REDACTED]')
    .replace(/\b[A-Fa-f0-9]{40,}\b/g, '[REDACTED]')
    .replace(/\b[A-Za-z0-9+/]{44,}={0,2}\b/g, '[REDACTED]');
}

function redactDeep(val) {
  if (typeof val === 'string') return redactSecrets(val);
  if (Array.isArray(val)) return val.map(redactDeep);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) out[k] = redactDeep(v);
    return out;
  }
  return val;
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

function readJson(filePath, fallback) {
  for (let i = 0; i < 3; i += 1) {
    try {
      if (!fs.existsSync(filePath)) return fallback;
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) {
        if (i < 2) {
          sleepSync(20);
          continue;
        }
        return fallback;
      }
      return JSON.parse(raw);
    } catch {
      if (i < 2) sleepSync(25);
    }
  }
  return fallback;
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const sanitized = redactDeep(data);
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmpPath, JSON.stringify(sanitized, null, 2) + '\n', 'utf8');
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

function lockedUpdateJson(filePath, fallback, updater) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lockPath = `${filePath}.lock`;
  const deadline = Date.now() + 2500;
  let fd = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, 'wx');
    } catch (err) {
      const code = err?.code;
      const retryable = code === 'EEXIST' || code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
      if (!retryable) throw err;
      if (code === 'EEXIST') {
        try {
          const stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > 10_000) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {
          // lock released
        }
      }
      if (Date.now() >= deadline) return fallback;
      sleepSync(8);
    }
  }
  try {
    const cur = readJson(filePath, fallback);
    const next = updater(cur);
    writeJson(filePath, next);
    return next;
  } finally {
    try {
      fs.closeSync(fd);
    } catch {}
    try {
      fs.unlinkSync(lockPath);
    } catch {}
  }
}

function localDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function appendEvent(ev) {
  const dayFile = path.join(SATORU_DIR, 'events', `${localDateKey()}.ndjson`);
  fs.mkdirSync(path.dirname(dayFile), { recursive: true });
  fs.appendFileSync(dayFile, JSON.stringify(redactDeep(ev)) + '\n', 'utf8');
}

function stripCodeBlocksAndInlineTicks(text) {
  if (!text) return '';
  return text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]*`/g, '');
}

function readFirstTranscriptLine(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return '';
  let fd = null;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(65536);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytesRead <= 0) return '';
    const chunk = buf.toString('utf8', 0, bytesRead);
    const nl = chunk.indexOf('\n');
    return nl >= 0 ? chunk.slice(0, nl) : chunk;
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function parseSubagentLaunchFromTranscript(transcriptPath) {
  const firstLine = readFirstTranscriptLine(transcriptPath).trim();
  if (!firstLine) return null;
  let content = '';
  try {
    const rec = JSON.parse(firstLine);
    if ((rec.type === 'SYSTEM_MESSAGE' || rec.source === 'SYSTEM') && typeof rec.content === 'string') {
      content = rec.content;
    }
  } catch {
    // Line 0 exceeded 64KB chunk; fall back to raw substring scan if it starts like a SYSTEM_MESSAGE
    if (firstLine.includes('"SYSTEM_MESSAGE"') || firstLine.includes('"SYSTEM"')) {
      content = firstLine.replace(/\\n/g, '\n');
    }
  }
  if (!content) return null;
  const m = content.match(/\[Message\][^\n]*\bsender=([^\s\]]+)[^\n]*\bcontent=([\s\S]*)/i);
  if (!m) return null;
  return {
    parentSessionId: m[1].trim(),
    promptBody: m[2].replace(/<\/SYSTEM_MESSAGE>[\s\S]*$/i, '').trim(),
  };
}

function resolveAgySessionAgent({ isAgy, sessionId, transcriptPath, teamNames, leadName, queuePath, agentSessionsPath, nowIso }) {
  if (!isAgy || !sessionId) return leadName;

  const existing = readJson(agentSessionsPath, {});
  const cached = existing?.[sessionId];
  if (cached?.agent && teamNames.has(cached.agent)) {
    return cached.agent;
  }

  const launch = parseSubagentLaunchFromTranscript(transcriptPath);
  if (!launch) return leadName;

  const specialists = new Set([...teamNames].filter((n) => n !== leadName));
  const promptLower = launch.promptBody.toLowerCase();
  let matched = null;

  // 1. Prefer exact prompt-prefix match from spawn-queue.json (works even if Prompt omits member name)
  const queue = readJson(queuePath, []);
  if (Array.isArray(queue) && queue.length > 0) {
    const reversed = [...queue].reverse();
    const candidates = [
      ...reversed.filter((q) => q?.parentSessionId && q.parentSessionId === launch.parentSessionId),
      ...reversed.filter((q) => !q?.parentSessionId || q.parentSessionId !== launch.parentSessionId),
    ];
    for (const q of candidates) {
      if (!q?.agent || !specialists.has(q.agent)) continue;
      const needle = String(q.description || '').trim().toLowerCase().slice(0, 48);
      if (needle.length >= 8 && promptLower.includes(needle)) {
        matched = q.agent;
        break;
      }
    }
  }

  // 2. Fallback: match specialist name near start of subagent prompt
  if (!matched) {
    matched = resolveTeamAgent(specialists, launch.promptBody.slice(0, 300));
  }

  if (!matched) return leadName;

  lockedUpdateJson(agentSessionsPath, {}, (cur) => {
    const next = { ...(cur || {}) };
    next[sessionId] = {
      agent: matched,
      parentSessionId: launch.parentSessionId,
      active: true,
      ts: nowIso,
    };
    const keys = Object.keys(next);
    if (keys.length > 200) {
      keys
        .sort((a, b) => (Date.parse(next[a]?.ts || '') || 0) - (Date.parse(next[b]?.ts || '') || 0))
        .slice(0, keys.length - 200)
        .forEach((k) => delete next[k]);
    }
    return next;
  });

  return matched;
}

function readLastAssistantText(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return '';
  try {
    const lines = fs.readFileSync(transcriptPath, 'utf8').split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      try {
        const rec = JSON.parse(trimmed);
        // Claude Code JSONL schema
        if (rec.type === 'assistant' && rec.message) {
          const content = rec.message.content;
          if (typeof content === 'string') return content;
          if (Array.isArray(content)) {
            const texts = content
              .filter((b) => b?.type === 'text' && typeof b.text === 'string')
              .map((b) => b.text);
            if (texts.length > 0) return texts.join('\n');
          }
        }
        // Antigravity JSONL schema (PLANNER_RESPONSE with content string)
        if (rec.type === 'PLANNER_RESPONSE' && typeof rec.content === 'string' && rec.content.trim()) {
          return rec.content;
        }
      } catch {
        // skip
      }
    }
  } catch {
    // ignore
  }
  return '';
}

export function inferContextWindow(model) {
  const m = String(model || '').toLowerCase();
  if (!m) return 200_000;
  if (m.includes('gemini')) return 1_000_000;
  if (m.includes('1m') || m.includes('[1m]')) return 1_000_000;
  if (m.includes('claude')) return 200_000;
  if (m.includes('gpt-5') || m.includes('gpt-4.1')) return 1_000_000;
  return 200_000;
}

export function readTranscriptUsage(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return null;
  try {
    const lines = fs.readFileSync(transcriptPath, 'utf8').split(/\r?\n/);
    let model = '';
    let contextTokens = 0;
    let totalInputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheCreationTokens = 0;
    let totalOutputTokens = 0;
    let steps = 0;
    const byModel = {};

    const normalizeTimestamp = (raw) => {
      if (typeof raw === 'string' && raw.trim()) return raw.trim();
      if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
        return new Date(raw).toISOString();
      }
      return '';
    };

    const recordStep = (rawModel, inp, cacheRead, cacheCreate, out, rawTs) => {
      const stepModel = typeof rawModel === 'string' && rawModel.trim() ? rawModel.trim() : '';
      if (stepModel) model = stepModel;
      const stepContext = inp + cacheRead + cacheCreate;

      totalInputTokens += inp;
      totalCacheReadTokens += cacheRead;
      totalCacheCreationTokens += cacheCreate;
      totalOutputTokens += out;
      contextTokens = stepContext;
      steps += 1;

      const modelKey = stepModel || model || 'unknown';
      let entry = byModel[modelKey];
      if (!entry) {
        entry = {
          model: modelKey,
          contextTokens: 0,
          contextWindow: inferContextWindow(modelKey),
          totalInputTokens: 0,
          totalCacheReadTokens: 0,
          totalCacheCreationTokens: 0,
          totalOutputTokens: 0,
          steps: 0,
        };
        byModel[modelKey] = entry;
      }
      entry.totalInputTokens += inp;
      entry.totalCacheReadTokens += cacheRead;
      entry.totalCacheCreationTokens += cacheCreate;
      entry.totalOutputTokens += out;
      entry.contextTokens = stepContext;
      entry.steps += 1;
      const ts = normalizeTimestamp(rawTs);
      if (ts) entry.lastUsedAt = ts;
    };

    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      let rec;
      try {
        rec = JSON.parse(trimmed);
      } catch {
        continue;
      }

      // Antigravity JSONL schema (PLANNER_RESPONSE with top-level token fields)
      if (
        rec.type === 'PLANNER_RESPONSE' &&
        (typeof rec.input_tokens === 'number' || typeof rec.output_tokens === 'number')
      ) {
        const inp = Number(rec.input_tokens) || 0;
        const cacheRead = Number(rec.cache_read_tokens) || 0;
        const cacheCreate = Number(rec.cache_creation_tokens) || 0;
        const out = Number(rec.output_tokens) || 0;
        recordStep(rec.model, inp, cacheRead, cacheCreate, out, rec.timestamp ?? rec.ts);
        continue;
      }

      // Claude Code JSONL schema (assistant message.usage)
      if (rec.type === 'assistant' && rec.message && rec.message.usage) {
        const u = rec.message.usage;
        const inp = Number(u.input_tokens) || 0;
        const cacheRead = Number(u.cache_read_input_tokens) || 0;
        const cacheCreate = Number(u.cache_creation_input_tokens) || 0;
        const out = Number(u.output_tokens) || 0;
        recordStep(rec.message.model, inp, cacheRead, cacheCreate, out, rec.timestamp);
      }
    }

    if (steps === 0) return null;
    const contextWindow = inferContextWindow(model);
    return {
      model: model || null,
      contextTokens,
      contextWindow,
      totalInputTokens,
      totalCacheReadTokens,
      totalCacheCreationTokens,
      totalOutputTokens,
      steps,
      byModel,
    };
  } catch {
    return null;
  }
}

function sumEntryTokens(entry) {
  if (!entry || typeof entry !== 'object') return 0;
  return (
    (Number(entry.totalInputTokens) || 0) +
    (Number(entry.totalCacheReadTokens) || 0) +
    (Number(entry.totalCacheCreationTokens) || 0) +
    (Number(entry.totalOutputTokens) || 0)
  );
}

function mergeModelBuckets(targetByModel, sourceByModel, sourceUpdatedAtMs, isLeadNewest) {
  if (!sourceByModel || typeof sourceByModel !== 'object') return;
  for (const [modelKey, raw] of Object.entries(sourceByModel)) {
    if (!raw || typeof raw !== 'object') continue;
    const key = String(raw.model || modelKey || 'unknown');
    const rawLastUsedMs = Date.parse(raw.lastUsedAt || '') || sourceUpdatedAtMs || 0;
    const cur = targetByModel[key];
    if (!cur) {
      targetByModel[key] = {
        model: key,
        contextTokens: Number(raw.contextTokens) || 0,
        contextWindow: Number(raw.contextWindow) || inferContextWindow(key),
        totalInputTokens: Number(raw.totalInputTokens) || 0,
        totalCacheReadTokens: Number(raw.totalCacheReadTokens) || 0,
        totalCacheCreationTokens: Number(raw.totalCacheCreationTokens) || 0,
        totalOutputTokens: Number(raw.totalOutputTokens) || 0,
        steps: Number(raw.steps) || 0,
        ...(raw.lastUsedAt ? { lastUsedAt: raw.lastUsedAt } : {}),
        _newestMs: rawLastUsedMs,
      };
      continue;
    }

    cur.totalInputTokens += Number(raw.totalInputTokens) || 0;
    cur.totalCacheReadTokens += Number(raw.totalCacheReadTokens) || 0;
    cur.totalCacheCreationTokens += Number(raw.totalCacheCreationTokens) || 0;
    cur.totalOutputTokens += Number(raw.totalOutputTokens) || 0;
    cur.steps += Number(raw.steps) || 0;

    if (rawLastUsedMs >= (cur._newestMs || 0) || isLeadNewest) {
      cur.contextTokens = Number(raw.contextTokens) || 0;
      cur.contextWindow = Number(raw.contextWindow) || cur.contextWindow || inferContextWindow(key);
      cur._newestMs = Math.max(cur._newestMs || 0, rawLastUsedMs);
    }
    if (raw.lastUsedAt) {
      const curLastMs = Date.parse(cur.lastUsedAt || '') || 0;
      const nxtLastMs = Date.parse(raw.lastUsedAt) || 0;
      if (!cur.lastUsedAt || nxtLastMs >= curLastMs) {
        cur.lastUsedAt = raw.lastUsedAt;
      }
    }
  }
}

export function mergeTranscriptUsage(existing, { usage, transcriptKey, sessionId, isSubagent = false, agent = null, nowIso }) {
  if (!usage || usage.steps === 0) return existing || null;

  const byTranscript =
    existing?.byTranscript && typeof existing.byTranscript === 'object'
      ? { ...existing.byTranscript }
      : {};

  // Legacy migration: seed pre-byTranscript usage once without losing prior session tokens
  if (!existing?.byTranscript && existing && existing.steps > 0) {
    const legacyKey = existing.sessionId || 'legacy';
    if (legacyKey !== transcriptKey && !byTranscript[legacyKey]) {
      byTranscript[legacyKey] = {
        totalInputTokens: Number(existing.totalInputTokens) || 0,
        totalCacheReadTokens: Number(existing.totalCacheReadTokens) || 0,
        totalCacheCreationTokens: Number(existing.totalCacheCreationTokens) || 0,
        totalOutputTokens: Number(existing.totalOutputTokens) || 0,
        steps: Number(existing.steps) || 0,
        isSubagent: false,
        agent: null,
        model: existing.model || null,
        contextTokens: Number(existing.contextTokens) || 0,
        contextWindow: Number(existing.contextWindow) || inferContextWindow(existing.model),
        byModel: existing.byModel && typeof existing.byModel === 'object' ? existing.byModel : {},
        updatedAt: existing.updatedAt || nowIso,
      };
    }
  }

  byTranscript[transcriptKey] = {
    totalInputTokens: Number(usage.totalInputTokens) || 0,
    totalCacheReadTokens: Number(usage.totalCacheReadTokens) || 0,
    totalCacheCreationTokens: Number(usage.totalCacheCreationTokens) || 0,
    totalOutputTokens: Number(usage.totalOutputTokens) || 0,
    steps: Number(usage.steps) || 0,
    isSubagent: Boolean(isSubagent),
    agent: agent || null,
    model: usage.model || null,
    contextTokens: Number(usage.contextTokens) || 0,
    contextWindow: Number(usage.contextWindow) || inferContextWindow(usage.model),
    byModel: usage.byModel && typeof usage.byModel === 'object' ? usage.byModel : {},
    updatedAt: nowIso,
  };

  let archivedTotals =
    existing?.archivedTotals && typeof existing.archivedTotals === 'object'
      ? {
          totalInputTokens: Number(existing.archivedTotals.totalInputTokens) || 0,
          totalCacheReadTokens: Number(existing.archivedTotals.totalCacheReadTokens) || 0,
          totalCacheCreationTokens: Number(existing.archivedTotals.totalCacheCreationTokens) || 0,
          totalOutputTokens: Number(existing.archivedTotals.totalOutputTokens) || 0,
          subagentTokens: Number(existing.archivedTotals.subagentTokens) || 0,
          steps: Number(existing.archivedTotals.steps) || 0,
          transcriptCount: Number(existing.archivedTotals.transcriptCount) || 0,
          byModel:
            existing.archivedTotals.byModel && typeof existing.archivedTotals.byModel === 'object'
              ? { ...existing.archivedTotals.byModel }
              : {},
        }
      : null;

  const keys = Object.keys(byTranscript);
  if (keys.length > 200) {
    const candidates = keys
      .filter((k) => k !== transcriptKey)
      .sort((a, b) => (Date.parse(byTranscript[a]?.updatedAt || '') || 0) - (Date.parse(byTranscript[b]?.updatedAt || '') || 0));
    const toFold = candidates.slice(0, keys.length - 200);
    if (toFold.length > 0) {
      if (!archivedTotals) {
        archivedTotals = {
          totalInputTokens: 0,
          totalCacheReadTokens: 0,
          totalCacheCreationTokens: 0,
          totalOutputTokens: 0,
          subagentTokens: 0,
          steps: 0,
          transcriptCount: 0,
          byModel: {},
        };
      }
      for (const k of toFold) {
        const old = byTranscript[k];
        if (!old) continue;
        archivedTotals.totalInputTokens += Number(old.totalInputTokens) || 0;
        archivedTotals.totalCacheReadTokens += Number(old.totalCacheReadTokens) || 0;
        archivedTotals.totalCacheCreationTokens += Number(old.totalCacheCreationTokens) || 0;
        archivedTotals.totalOutputTokens += Number(old.totalOutputTokens) || 0;
        if (old.isSubagent) archivedTotals.subagentTokens += sumEntryTokens(old);
        archivedTotals.steps += Number(old.steps) || 0;
        archivedTotals.transcriptCount += 1;
        mergeModelBuckets(archivedTotals.byModel, old.byModel, Date.parse(old.updatedAt || '') || 0, false);
        delete byTranscript[k];
      }
      for (const m of Object.values(archivedTotals.byModel)) {
        if (m && typeof m === 'object') delete m._newestMs;
      }
    }
  }

  let totalInputTokens = archivedTotals?.totalInputTokens || 0;
  let totalCacheReadTokens = archivedTotals?.totalCacheReadTokens || 0;
  let totalCacheCreationTokens = archivedTotals?.totalCacheCreationTokens || 0;
  let totalOutputTokens = archivedTotals?.totalOutputTokens || 0;
  let subagentTokens = archivedTotals?.subagentTokens || 0;
  let steps = archivedTotals?.steps || 0;
  const mergedByModel = {};

  if (archivedTotals?.byModel) {
    mergeModelBuckets(mergedByModel, archivedTotals.byModel, 0, false);
  }

  const orderedEntries = Object.entries(byTranscript).sort(
    ([ka, a], [kb, b]) =>
      (Date.parse(a?.updatedAt || '') || 0) - (Date.parse(b?.updatedAt || '') || 0) ||
      (ka === transcriptKey ? 1 : kb === transcriptKey ? -1 : ka.localeCompare(kb))
  );

  for (const [key, entry] of orderedEntries) {
    if (!entry || typeof entry !== 'object') continue;
    totalInputTokens += Number(entry.totalInputTokens) || 0;
    totalCacheReadTokens += Number(entry.totalCacheReadTokens) || 0;
    totalCacheCreationTokens += Number(entry.totalCacheCreationTokens) || 0;
    totalOutputTokens += Number(entry.totalOutputTokens) || 0;
    if (entry.isSubagent) subagentTokens += sumEntryTokens(entry);
    steps += Number(entry.steps) || 0;
    mergeModelBuckets(
      mergedByModel,
      entry.byModel,
      Date.parse(entry.updatedAt || '') || 0,
      !isSubagent && key === transcriptKey
    );
  }

  for (const m of Object.values(mergedByModel)) {
    if (m && typeof m === 'object') delete m._newestMs;
  }
  if (!isSubagent && usage.model && mergedByModel[usage.model]) {
    mergedByModel[usage.model].contextTokens = Number(usage.contextTokens) || 0;
    mergedByModel[usage.model].contextWindow = Number(usage.contextWindow) || inferContextWindow(usage.model);
  }

  const totalTokens = totalInputTokens + totalCacheReadTokens + totalCacheCreationTokens + totalOutputTokens;
  const transcriptCount = Object.keys(byTranscript).length + (archivedTotals?.transcriptCount || 0);

  const preserveLeadContext = Boolean(isSubagent && existing && existing.model);
  const model = preserveLeadContext
    ? (existing.model ?? usage.model ?? null)
    : (usage.model || existing?.model || null);
  const contextTokens = preserveLeadContext
    ? (Number(existing.contextTokens) || Number(usage.contextTokens) || 0)
    : (Number(usage.contextTokens) || 0);
  const contextWindow = preserveLeadContext
    ? (Number(existing.contextWindow) || Number(usage.contextWindow) || inferContextWindow(model))
    : (Number(usage.contextWindow) || inferContextWindow(model));
  const activeSessionId = preserveLeadContext
    ? (existing.sessionId ?? sessionId ?? null)
    : (sessionId || existing?.sessionId || null);

  return {
    model,
    contextTokens,
    contextWindow,
    totalInputTokens,
    totalCacheReadTokens,
    totalCacheCreationTokens,
    totalOutputTokens,
    totalTokens,
    subagentTokens,
    transcriptCount,
    steps,
    byModel: mergedByModel,
    byTranscript,
    ...(archivedTotals ? { archivedTotals } : {}),
    sessionId: activeSessionId,
    updatedAt: nowIso,
  };
}

function syncTranscriptUsage({ transcriptPath, projectSlug, sessionId, isSubagent = false, agent = null, nowIso }) {
  if (!projectSlug || !transcriptPath) return;
  const usage = readTranscriptUsage(transcriptPath);
  if (!usage) return;
  const pathHash = crypto.createHash('sha1').update(path.resolve(transcriptPath)).digest('hex').slice(0, 16);
  const transcriptKey = isSubagent
    ? (sessionId ? `sub:${sessionId}` : `sub:${pathHash}`)
    : (sessionId || `lead:${pathHash}`);

  const usagePath = path.join(SATORU_DIR, 'projects', projectSlug, 'usage.json');
  const existing = readJson(usagePath, null);
  const existingEntry = existing?.byTranscript?.[transcriptKey];
  if (
    existingEntry &&
    existingEntry.steps === usage.steps &&
    existingEntry.contextTokens === usage.contextTokens &&
    existingEntry.totalOutputTokens === usage.totalOutputTokens &&
    (existingEntry.model ?? null) === (usage.model ?? null) &&
    typeof existing?.totalTokens === 'number'
  ) {
    return;
  }
  lockedUpdateJson(usagePath, null, (cur) =>
    mergeTranscriptUsage(cur, { usage, transcriptKey, sessionId, isSubagent, agent, nowIso })
  );
}

function defaultAgentsMap(card, nowIso) {
  const agents = {};
  for (const m of card.team || []) {
    agents[m.name] = {
      state: 'idle',
      task: '',
      say: '',
      since: nowIso,
      heartbeat: nowIso,
      intendedRoom: null,
      voice: '',
      directiveAt: null,
    };
  }
  return { agents };
}

function isPathInside(childPath, parentPath) {
  if (!childPath || !parentPath) return false;
  const rel = path.relative(path.resolve(parentPath), path.resolve(childPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveProjectSlug({ eventType, cwd, sessionId, lastAssistantText }) {
  const registry = readJson(path.join(SATORU_DIR, 'registry.json'), { projects: [] });
  if (cwd) {
    const matches = (registry.projects || [])
      .filter((p) => isPathInside(cwd, p.path))
      .sort((a, b) => b.path.length - a.path.length);
    if (matches.length > 0) return matches[0].slug;
  }

  if (sessionId) {
    const sessionMap = readJson(path.join(SATORU_DIR, 'session-map.json'), {});
    if (sessionMap[sessionId]) return sessionMap[sessionId];
  }

  if (lastAssistantText) {
    const cleaned = stripCodeBlocksAndInlineTicks(lastAssistantText);
    const slugMatch = cleaned.match(/🎬\s*@([a-zA-Z0-9_-]+)/);
    if (slugMatch) return slugMatch[1].toLowerCase();
  }

  // Only allow activeProject fallback for these events (never file_touch or command!)
  if (['spawn', 'done', 'prompt', 'idle', 'stage'].includes(eventType)) {
    const config = readJson(path.join(SATORU_DIR, 'config.json'), { activeProject: null });
    return config.activeProject || null;
  }
  return null;
}

function reconcileBoard(projectSlug, card, nowMs) {
  if (!projectSlug) return;
  const agentsPath = path.join(SATORU_DIR, 'projects', projectSlug, 'agents.json');
  const approvalsPath = path.join(SATORU_DIR, 'projects', projectSlug, 'approvals.json');
  const queuePath = path.join(SATORU_DIR, 'spawn-queue.json');

  const queue = readJson(queuePath, []);
  const approvals = readJson(approvalsPath, { approvals: [] });
  const pendingCount = (approvals.approvals || []).filter((a) => a.status === 'pending').length;
  const nowIso = new Date(nowMs).toISOString();
  const notes = [];

  lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
    const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
    let changed = false;

    for (const [name, entry] of Object.entries(agents)) {
      if (!entry) continue;
      const hbMs = Date.parse(entry.heartbeat || '') || 0;
      const hasQueueEntry = Array.isArray(queue) && queue.some((q) => q.agent === name);

      if (entry.state === 'working' && hbMs > 0 && nowMs - hbMs > 60 * 60 * 1000 && !hasQueueEntry) {
        entry.state = 'completed';
        entry.heartbeat = nowIso;
        // keep OLD since timestamp as required!
        changed = true;
        notes.push(`Reconciled stale working agent ${name} -> completed`);
      }

      if (entry.intendedRoom === 'approval' && pendingCount === 0) {
        entry.intendedRoom = null;
        entry.voice = '';
        entry.directiveAt = null;
        changed = true;
        notes.push(`Released approval room pin for ${name} (0 pending approvals)`);
      }

      const dirMs = Date.parse(entry.directiveAt || '') || 0;
      if (entry.intendedRoom && dirMs > 0 && nowMs - dirMs > 2 * 60 * 60 * 1000) {
        entry.intendedRoom = null;
        entry.voice = '';
        entry.directiveAt = null;
        changed = true;
        notes.push(`Expired 2h+ directive pin for ${name}`);
      }
    }

    return changed ? { agents } : cur;
  });

  for (const msg of notes) {
    appendEvent({
      ts: nowIso,
      agent: null,
      type: 'note',
      project: projectSlug,
      payload: { message: msg },
    });
  }
}

function extractToolSummaryText(val) {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) {
    return val
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && typeof item.text === 'string') return item.text;
        return '';
      })
      .filter(Boolean)
      .join(' ');
  }
  if (typeof val === 'object') {
    if (typeof val.text === 'string') return val.text;
    if (typeof val.content === 'string') return val.content;
    if (typeof val.output === 'string') return val.output;
  }
  return '';
}

function resolveTeamAgent(teamNames, ...candidates) {
  for (const cand of candidates) {
    const raw = String(cand || '').trim().toLowerCase();
    if (!raw) continue;
    if (teamNames.has(raw)) return raw;
    for (const member of teamNames) {
      if (new RegExp(`\\b${member}\\b`, 'i').test(raw)) return member;
    }
  }
  return null;
}

async function run() {
  const isAgyCliFlag = process.argv.includes('--agy');
  const writeAgyStdout = (hookEventName) => {
    if (hookEventName === 'PreToolUse') {
      process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
    } else {
      process.stdout.write('{}\n');
    }
  };

  if (!fs.existsSync(SATORU_DIR) || !fs.existsSync(CARD_PATH)) {
    if (isAgyCliFlag) writeAgyStdout('');
    return;
  }

  const eventArg = process.argv[2] || 'note';
  const stdinRaw = await new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    setTimeout(() => resolve(data), 1500);
  });

  let payload = {};
  try {
    payload = stdinRaw.trim() ? JSON.parse(stdinRaw) : {};
  } catch {
    payload = {};
  }
  const isAgy = isAgyCliFlag || Boolean(payload.hookEventName);
  const agyEventName = payload.hookEventName || (eventArg === 'spawn' ? 'PreToolUse' : '');

  try {
    const card = readJson(CARD_PATH, { team: [], rooms: {} });
    const teamNames = new Set((card.team || []).map((m) => m.name));
    const leadName = card.team?.[0]?.name || 'satoru';
    const validRooms = new Set([...Object.keys(card.rooms || {}), 'done']);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const sessionId = payload.session_id || payload.sessionId || payload.conversationId || null;
    const cwd = payload.cwd || (Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : null) || null;
    const transcriptPath = payload.transcript_path || payload.transcriptPath || '';
    const lastParentText = readLastAssistantText(transcriptPath);
    const projectSlug = resolveProjectSlug({
      eventType: eventArg,
      cwd,
      sessionId,
      lastAssistantText: lastParentText,
    });

    if (sessionId && projectSlug && ['session_start', 'prompt'].includes(eventArg)) {
      lockedUpdateJson(path.join(SATORU_DIR, 'session-map.json'), {}, (m) => ({
        ...(m || {}),
        [sessionId]: projectSlug,
      }));
    }

    const queuePath = path.join(SATORU_DIR, 'spawn-queue.json');
    const agentSessionsPath = path.join(SATORU_DIR, 'agent-sessions.json');
    const agentsPath = projectSlug ? path.join(SATORU_DIR, 'projects', projectSlug, 'agents.json') : null;
    const approvalsPath = projectSlug ? path.join(SATORU_DIR, 'projects', projectSlug, 'approvals.json') : null;
    const activeAgent = resolveAgySessionAgent({
      isAgy,
      sessionId,
      transcriptPath,
      teamNames,
      leadName,
      queuePath,
      agentSessionsPath,
      nowIso,
    });
    const isSubagentSession = activeAgent !== leadName;

    syncTranscriptUsage({
      transcriptPath,
      projectSlug,
      sessionId,
      isSubagent: isSubagentSession,
      agent: activeAgent,
      nowIso,
    });

    if (eventArg === 'spawn') {
      const tcArgs = payload.tool_input || payload.toolCall?.args || {};
      const rawName = String(tcArgs.subagent_type || tcArgs.TypeName || tcArgs.Role || '').trim().toLowerCase();
      const agent = resolveTeamAgent(teamNames, tcArgs.subagent_type, tcArgs.TypeName, tcArgs.Role);
      const desc = redactSecrets(String(tcArgs.description || tcArgs.Prompt || tcArgs.Role || '')).slice(0, 80);

      if (agent) {
        lockedUpdateJson(queuePath, [], (q) => [
          ...(Array.isArray(q) ? q : []),
          { agent, description: desc, ts: nowIso, parentSessionId: sessionId || null },
        ]);
        if (agentsPath) {
          lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
            const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
            agents[agent] = {
              ...agents[agent],
              state: 'working',
              task: desc,
              say: '',
              intendedRoom: null,
              voice: '',
              directiveAt: null,
              since: nowIso,
              heartbeat: nowIso,
            };
            return { agents };
          });
        }
      }

      appendEvent({
        ts: nowIso,
        agent,
        type: 'spawn',
        project: projectSlug,
        payload: { description: desc, rawSubagentType: rawName || null },
      });
      return;
    }

    if (eventArg === 'agent_ping') {
      const tcArgs = payload.tool_input || payload.toolCall?.args || {};
      const agent = resolveTeamAgent(teamNames, tcArgs.Recipient, tcArgs.Message) || leadName;
      if (agentsPath && agent) {
        lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
          const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
          if (agents[agent]) agents[agent].heartbeat = nowIso;
          if (agents[leadName]) agents[leadName].heartbeat = nowIso;
          return { agents };
        });
      }
      return;
    }

    if (eventArg === 'done') {
      const doneToolName = String(payload.toolCall?.name || payload.tool_name || '').trim();
      if (isAgy && doneToolName === 'invoke_subagent') {
        // Antigravity invoke_subagent is asynchronous; completion fires on the subagent's own Stop hook.
        return;
      }
      const tcArgs =
        (payload.tool_input && Object.keys(payload.tool_input).length > 0 ? payload.tool_input : null) ||
        payload.toolCall?.args ||
        payload.tool_input ||
        {};
      const rawType = String(payload.agent_type || tcArgs.subagent_type || tcArgs.Role || tcArgs.TypeName || '').trim();
      if (!rawType) {
        // Phantom SubagentStop from harness — log phantom=true and mutate NO agent state
        appendEvent({
          ts: nowIso,
          agent: null,
          type: 'done',
          project: projectSlug,
          payload: { phantom: true },
        });
        return;
      }

      const agent = resolveTeamAgent(teamNames, payload.agent_type, tcArgs.subagent_type, tcArgs.Role, tcArgs.TypeName);
      // Read closing text ONLY from subagent's own agent_transcript_path (never parent transcript_path),
      // falling back to toolResponse.content / toolOutput when agent_transcript_path is absent.
      let say = '';
      if (payload.agent_transcript_path) {
        syncTranscriptUsage({
          transcriptPath: payload.agent_transcript_path,
          projectSlug,
          sessionId: null,
          isSubagent: true,
          agent: agent || rawType,
          nowIso,
        });
        const subText = readLastAssistantText(payload.agent_transcript_path);
        say = redactSecrets(subText.replace(/\s+/g, ' ').trim()).slice(-120);
      } else {
        const fallbackText =
          extractToolSummaryText(payload.toolResponse?.content) || extractToolSummaryText(payload.toolOutput);
        say = redactSecrets(fallbackText.replace(/\s+/g, ' ').trim()).slice(0, 120);
      }

      if (agent) {
        lockedUpdateJson(queuePath, [], (q) => {
          const list = Array.isArray(q) ? [...q] : [];
          let idx = sessionId
            ? list.findIndex((item) => item?.agent === agent && item?.parentSessionId === sessionId)
            : -1;
          if (idx < 0) idx = list.findIndex((item) => item?.agent === agent);
          if (idx >= 0) list.splice(idx, 1);
          return list;
        });
        if (agentsPath) {
          lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
            const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
            agents[agent] = {
              ...agents[agent],
              state: 'completed',
              say,
              since: nowIso,
              heartbeat: nowIso,
            };
            return { agents };
          });
        }
      }

      appendEvent({
        ts: nowIso,
        agent,
        type: 'done',
        project: projectSlug,
        payload: { say, rawAgentType: rawType },
      });
      return;
    }

    if (eventArg === 'idle') {
      // Antigravity subagent conversation finished -> mark ONLY that specialist completed and emit done!
      if (isSubagentSession) {
        const subText = payload.last_assistant_message || lastParentText;
        const say = redactSecrets(String(subText || '').replace(/\s+/g, ' ').trim()).slice(0, 120);

        let subParentSessionId = null;
        if (sessionId) {
          lockedUpdateJson(agentSessionsPath, {}, (cur) => {
            const next = { ...(cur || {}) };
            if (next[sessionId]) {
              subParentSessionId = next[sessionId].parentSessionId || null;
              next[sessionId] = { ...next[sessionId], active: false, completedAt: nowIso };
            }
            return next;
          });
        }

        lockedUpdateJson(queuePath, [], (q) => {
          const list = Array.isArray(q) ? [...q] : [];
          let idx = subParentSessionId
            ? list.findIndex((item) => item?.agent === activeAgent && item?.parentSessionId === subParentSessionId)
            : -1;
          if (idx < 0) idx = list.findIndex((item) => item?.agent === activeAgent);
          if (idx >= 0) list.splice(idx, 1);
          return list;
        });

        if (agentsPath) {
          lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
            const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
            agents[activeAgent] = {
              ...agents[activeAgent],
              state: 'completed',
              say: say || agents[activeAgent]?.say || 'Completed subtask',
              since: nowIso,
              heartbeat: nowIso,
            };
            return { agents };
          });
        }

        appendEvent({
          ts: nowIso,
          agent: activeAgent,
          type: 'done',
          project: projectSlug,
          payload: { say, source: 'agy_subagent_stop' },
        });
        return;
      }

      const assistantText = payload.last_assistant_message || lastParentText;
      const cleaned = stripCodeBlocksAndInlineTicks(assistantText);

      // Parse 🎬 <name> → <room> · "<voice>"
      const stageDirectives = [];
      for (const line of cleaned.split(/\r?\n/)) {
        const m = line.match(/🎬\s*([a-z0-9_-]+)\s*(?:→|->)\s*([a-z0-9_-]+)(?:\s*[·•|-]\s*"([^"]*)")?/i);
        if (m) {
          const targetAgent = m[1].toLowerCase();
          const targetRoom = m[2].toLowerCase();
          if (teamNames.has(targetAgent) && validRooms.has(targetRoom)) {
            stageDirectives.push({
              agent: targetAgent,
              room: targetRoom,
              voice: redactSecrets(m[3] || ''),
            });
          }
        }
      }

      // Parse 🔔 approval: <title> | risk:<low|med|high> | <reason>
      const approvalDirectives = [];
      for (const line of cleaned.split(/\r?\n/)) {
        const m = line.match(/🔔\s*approval:\s*([^|]+)\|\s*risk:(low|med|high)\s*\|\s*(.+)$/i);
        if (m) {
          const title = redactSecrets(m[1].trim());
          const risk = m[2].toLowerCase();
          const reason = redactSecrets(m[3].trim());
          const id = 'A-' + crypto.createHash('md5').update(title + localDateKey()).digest('hex').slice(0, 8);
          approvalDirectives.push({ id, title, risk, reason });
        }
      }

      const activeSessions = isAgy ? readJson(agentSessionsPath, {}) : {};
      const activeSubagentNames = new Set(
        Object.values(activeSessions || {})
          .filter((s) => s?.active && s?.agent)
          .map((s) => s.agent)
      );
      const currentQueue = isAgy ? readJson(queuePath, []) : [];
      const recentlySpawnedNames = new Set(
        (Array.isArray(currentQueue) ? currentQueue : [])
          .filter((q) => {
            const qMs = Date.parse(q?.ts || '') || 0;
            return q?.agent && qMs > 0 && nowMs - qMs < 30 * 60 * 1000;
          })
          .map((q) => q.agent)
      );

      if (agentsPath) {
        lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
          const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
          if (agents[leadName]) {
            agents[leadName] = {
              ...agents[leadName],
              state: 'idle',
              heartbeat: nowIso,
            };
          }
          for (const d of stageDirectives) {
            if (d.room === 'done') {
              agents[d.agent] = {
                ...agents[d.agent],
                state: 'completed',
                intendedRoom: null,
                voice: d.voice,
                say: d.voice || agents[d.agent].say,
                since: nowIso,
                heartbeat: nowIso,
                directiveAt: null,
              };
            } else {
              agents[d.agent] = {
                ...agents[d.agent],
                intendedRoom: d.room,
                voice: d.voice,
                heartbeat: nowIso,
                directiveAt: nowIso,
              };
            }
          }
          // When Antigravity stops fullyIdle=true, close out lingering working specialists ONLY if
          // they do NOT have a live background subagent session or active spawn-queue entry.
          if (isAgy && payload.fullyIdle === true) {
            const pinned = new Set(stageDirectives.map((d) => d.agent));
            for (const [name, entry] of Object.entries(agents)) {
              if (
                name !== leadName &&
                entry?.state === 'working' &&
                !pinned.has(name) &&
                !activeSubagentNames.has(name) &&
                !recentlySpawnedNames.has(name)
              ) {
                agents[name] = {
                  ...entry,
                  state: 'completed',
                  say: entry.say || 'Completed subtask',
                  since: nowIso,
                  heartbeat: nowIso,
                };
              }
            }
          }
          return { agents };
        });
      }

      if (isAgy && payload.fullyIdle === true && activeSubagentNames.size === 0 && recentlySpawnedNames.size === 0) {
        lockedUpdateJson(queuePath, [], () => []);
      }

      for (const d of stageDirectives) {
        if (d.room === 'done') {
          lockedUpdateJson(queuePath, [], (q) => {
            const list = Array.isArray(q) ? [...q] : [];
            const idx = list.findIndex((item) => item?.agent === d.agent);
            if (idx >= 0) list.splice(idx, 1);
            return list;
          });
        }
        appendEvent({
          ts: nowIso,
          agent: d.agent,
          type: 'stage',
          project: projectSlug,
          payload: { room: d.room, voice: d.voice },
        });
      }

      if (approvalsPath && approvalDirectives.length > 0) {
        lockedUpdateJson(approvalsPath, { approvals: [] }, (cur) => {
          const existingIds = new Set((cur.approvals || []).map((a) => a.id));
          const additions = approvalDirectives
            .filter((a) => !existingIds.has(a.id))
            .map((a) => ({ ...a, status: 'pending', createdAt: nowIso }));
          return additions.length > 0 ? { approvals: [...(cur.approvals || []), ...additions] } : cur;
        });
      }

      reconcileBoard(projectSlug, card, nowMs);

      appendEvent({
        ts: nowIso,
        agent: leadName,
        type: 'idle',
        project: projectSlug,
        payload: { directives: stageDirectives.length, approvals: approvalDirectives.length },
      });
      return;
    }

    if (eventArg === 'session_start') {
      reconcileBoard(projectSlug, card, nowMs);
      appendEvent({
        ts: nowIso,
        agent: leadName,
        type: 'session_start',
        project: projectSlug,
        payload: { sessionId, cwd },
      });
      return;
    }

    if (eventArg === 'session_end') {
      appendEvent({
        ts: nowIso,
        agent: leadName,
        type: 'session_end',
        project: projectSlug,
        payload: { sessionId },
      });
      return;
    }

    if (eventArg === 'prompt') {
      if (isSubagentSession) {
        // Subagent PreInvocation heartbeat: keep the specialist working without overwriting lead's task
        if (agentsPath && projectSlug) {
          lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
            const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
            const curSub = agents[activeAgent];
            agents[activeAgent] = {
              ...curSub,
              state: 'working',
              since: curSub?.state === 'working' && curSub.since ? curSub.since : nowIso,
              heartbeat: nowIso,
            };
            return { agents };
          });
        }
        return;
      }

      const promptText = payload.prompt || payload.lastUserInput || '';
      const truncatedTask = redactSecrets(String(promptText)).slice(0, 80);
      let isDuplicateWorkingPrompt = false;
      if (agentsPath && projectSlug) {
        lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
          const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
          const currentLead = agents[leadName];
          if (currentLead?.state === 'working' && (!truncatedTask || currentLead?.task === truncatedTask)) {
            isDuplicateWorkingPrompt = true;
            agents[leadName] = {
              ...currentLead,
              heartbeat: nowIso,
            };
          } else {
            agents[leadName] = {
              ...currentLead,
              state: 'working',
              task: truncatedTask || currentLead?.task || '',
              voice: '',
              since: nowIso,
              heartbeat: nowIso,
            };
          }
          return { agents };
        });
      }
      if (!isDuplicateWorkingPrompt && truncatedTask) {
        appendEvent({
          ts: nowIso,
          agent: leadName,
          type: 'prompt',
          project: projectSlug,
          payload: { prompt: redactSecrets(String(promptText)).slice(0, 120) },
        });
      }
      return;
    }

    if (eventArg === 'file_touch') {
      const tcArgs = payload.tool_input || payload.toolCall?.args || {};
      const filePath = tcArgs.file_path || tcArgs.notebook_path || tcArgs.Path || tcArgs.TargetFile || '';
      const toolName = payload.tool_name || payload.toolCall?.name || 'Edit';
      if (agentsPath && projectSlug) {
        lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
          const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
          if (agents[activeAgent]) {
            agents[activeAgent] = {
              ...agents[activeAgent],
              state: isSubagentSession ? 'working' : agents[activeAgent].state,
              heartbeat: nowIso,
            };
          }
          return { agents };
        });
      }
      appendEvent({
        ts: nowIso,
        agent: activeAgent,
        type: 'file_touch',
        project: projectSlug,
        payload: { tool: toolName, file: redactSecrets(String(filePath)) },
      });
      return;
    }

    if (eventArg === 'command') {
      const tcArgs = payload.tool_input || payload.toolCall?.args || {};
      const cmd = tcArgs.command || tcArgs.CommandLine || '';
      if (agentsPath && projectSlug) {
        lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
          const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
          if (agents[activeAgent]) {
            agents[activeAgent] = {
              ...agents[activeAgent],
              state: isSubagentSession ? 'working' : agents[activeAgent].state,
              heartbeat: nowIso,
            };
          }
          return { agents };
        });
      }
      appendEvent({
        ts: nowIso,
        agent: activeAgent,
        type: 'command',
        project: projectSlug,
        payload: { command: redactSecrets(String(cmd)).slice(0, 120) },
      });
    }
  } finally {
    if (isAgy) writeAgyStdout(agyEventName);
  }
}

const isMainModule = (() => {
  if (!process.argv[1]) return false;
  const argvPath = path.resolve(process.argv[1]);
  const selfPath = fileURLToPath(import.meta.url);
  return process.platform === 'win32'
    ? argvPath.toLowerCase() === selfPath.toLowerCase()
    : argvPath === selfPath;
})();

if (isMainModule) {
  run()
    .catch(() => {})
    .finally(() => process.exit(0));
}
