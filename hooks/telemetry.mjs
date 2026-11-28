#!/usr/bin/env node
/**
 * Pure-Node cross-platform Claude Code telemetry hook for Hikayatsuki Mission Control.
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
      if (err?.code !== 'EEXIST') throw err;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > 10_000) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        // lock released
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

  const payload = stdinRaw.trim() ? JSON.parse(stdinRaw) : {};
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
    const agentsPath = projectSlug ? path.join(SATORU_DIR, 'projects', projectSlug, 'agents.json') : null;
    const approvalsPath = projectSlug ? path.join(SATORU_DIR, 'projects', projectSlug, 'approvals.json') : null;

    if (eventArg === 'spawn') {
      const tcArgs = payload.tool_input || payload.toolCall?.args || {};
      const rawName = String(tcArgs.subagent_type || tcArgs.TypeName || tcArgs.Role || '').trim().toLowerCase();
      const agent = resolveTeamAgent(teamNames, tcArgs.subagent_type, tcArgs.TypeName, tcArgs.Role);
      const desc = redactSecrets(String(tcArgs.description || tcArgs.Prompt || tcArgs.Role || '')).slice(0, 80);

      if (agent) {
        lockedUpdateJson(queuePath, [], (q) => [...(Array.isArray(q) ? q : []), { agent, description: desc, ts: nowIso }]);
        if (agentsPath) {
          lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
            const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
            agents[agent] = {
              ...agents[agent],
              state: 'working',
              task: desc,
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
      const tcArgs = payload.tool_input || payload.toolCall?.args || {};
      const rawType = String(payload.agent_type || tcArgs.subagent_type || tcArgs.TypeName || tcArgs.Role || '').trim();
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

      const agent = resolveTeamAgent(teamNames, rawType);
      // Read closing text ONLY from subagent's own agent_transcript_path (never parent transcript_path)
      const subText = payload.agent_transcript_path ? readLastAssistantText(payload.agent_transcript_path) : '';
      const say = redactSecrets(subText.replace(/\s+/g, ' ').trim()).slice(-120);

      if (agent) {
        lockedUpdateJson(queuePath, [], (q) => {
          const list = Array.isArray(q) ? [...q] : [];
          const idx = list.findIndex((item) => item.agent === agent);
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
          // When Antigravity stops fullyIdle=true, close out any lingering working specialists not pinned
          if (isAgy && payload.fullyIdle === true) {
            const pinned = new Set(stageDirectives.map((d) => d.agent));
            for (const [name, entry] of Object.entries(agents)) {
              if (name !== leadName && entry?.state === 'working' && !pinned.has(name)) {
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

      if (isAgy && payload.fullyIdle === true) {
        lockedUpdateJson(queuePath, [], () => []);
      }

      for (const d of stageDirectives) {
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
      const promptText = payload.prompt || payload.lastUserInput || '';
      if (agentsPath && projectSlug) {
        lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
          const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
          agents[leadName] = {
            ...agents[leadName],
            state: 'working',
            task: redactSecrets(String(promptText)).slice(0, 80),
            since: nowIso,
            heartbeat: nowIso,
          };
          return { agents };
        });
      }
      appendEvent({
        ts: nowIso,
        agent: leadName,
        type: 'prompt',
        project: projectSlug,
        payload: { prompt: redactSecrets(String(promptText)).slice(0, 120) },
      });
      return;
    }

    if (eventArg === 'file_touch') {
      const tcArgs = payload.tool_input || payload.toolCall?.args || {};
      const filePath = tcArgs.file_path || tcArgs.notebook_path || tcArgs.Path || tcArgs.TargetFile || '';
      const toolName = payload.tool_name || payload.toolCall?.name || 'Edit';
      if (agentsPath && projectSlug) {
        lockedUpdateJson(agentsPath, defaultAgentsMap(card, nowIso), (cur) => {
          const agents = { ...defaultAgentsMap(card, nowIso).agents, ...(cur.agents || {}) };
          if (agents[leadName]) agents[leadName].heartbeat = nowIso;
          return { agents };
        });
      }
      appendEvent({
        ts: nowIso,
        agent: leadName,
        type: 'file_touch',
        project: projectSlug,
        payload: { tool: toolName, file: redactSecrets(String(filePath)) },
      });
      return;
    }

    if (eventArg === 'command') {
      const tcArgs = payload.tool_input || payload.toolCall?.args || {};
      const cmd = tcArgs.command || tcArgs.CommandLine || '';
      appendEvent({
        ts: nowIso,
        agent: leadName,
        type: 'command',
        project: projectSlug,
        payload: { command: redactSecrets(String(cmd)).slice(0, 120) },
      });
    }
  } finally {
    if (isAgy) writeAgyStdout(agyEventName);
  }
}

run()
  .catch(() => {})
  .finally(() => process.exit(0));
