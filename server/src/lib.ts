import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface CardMember {
  name: string;
  role: string;
  worksIn: 'command' | 'workspace' | 'server';
  character: string;
  details: string;
}

export interface MissionCard {
  appName: string;
  uiAccent: string;
  theme?: string;
  artStyle?: string;
  officeSetting?: string;
  team: CardMember[];
  rooms: Record<string, string>;
}

export interface ConfigJson {
  activeProject: string | null;
}

export interface RegisteredProject {
  slug: string;
  name: string;
  path: string;
}

export interface RegistryJson {
  projects: RegisteredProject[];
}

export type AgentWorkState =
  | 'idle'
  | 'working'
  | 'completed'
  | 'briefing'
  | 'meeting'
  | 'approval'
  | 'blocked';

export interface AgentBoardEntry {
  state: AgentWorkState;
  task: string;
  say: string;
  since: string;
  heartbeat: string;
  intendedRoom: string | null;
  voice: string;
  directiveAt?: string | null;
}

export interface AgentsFile {
  agents: Record<string, AgentBoardEntry>;
}

export interface PlanTask {
  id: string;
  title: string;
  owner: string;
  files: string[];
}

export interface PlanFile {
  status: 'awaiting-approval' | 'approved' | 'changes-requested' | 'rejected';
  title: string;
  scope: string;
  risks: string[];
  tasks: PlanTask[];
  note?: string;
  decidedAt?: string;
}

export interface ApprovalItem {
  id: string;
  title: string;
  risk: 'low' | 'med' | 'high';
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'discuss';
  createdAt: string;
  decidedAt?: string;
  note?: string;
}

export interface ApprovalsFile {
  approvals: ApprovalItem[];
}

export interface BoardTask {
  id: string;
  title: string;
  owner: string;
  status: 'planned' | 'in-progress' | 'review' | 'blocked' | 'done';
  files?: string[];
  since?: string;
  verified?: boolean;
}

export interface ArchivedSprint {
  archivedAt: string;
  planTitle?: string;
  tasks: BoardTask[];
}

export interface TasksFile {
  tasks: BoardTask[];
  archived?: ArchivedSprint[];
}

export interface MissionFile {
  summary: string;
  updatedAt?: string;
}

export interface ModelTokenUsage {
  model: string;
  contextTokens: number;
  contextWindow: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalCacheCreationTokens?: number;
  totalOutputTokens: number;
  steps: number;
  lastUsedAt?: string;
}

export interface TokenUsageFile {
  model: string | null;
  contextTokens: number;
  contextWindow: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalCacheCreationTokens?: number;
  totalOutputTokens: number;
  totalTokens?: number;
  subagentTokens?: number;
  transcriptCount?: number;
  steps: number;
  sessionId: string | null;
  updatedAt: string;
  byModel?: Record<string, ModelTokenUsage>;
}

export interface AvailableModel {
  id: string;
  label: string;
  group?: string;
  source: 'agy' | 'session';
}

export interface QuotaBucket {
  id: string;
  name: string;
  description?: string;
  window: string;
  remainingFraction: number;
  resetTime: string | null;
  disabled?: boolean;
}

export interface QuotaGroup {
  name: string;
  description?: string;
  buckets: QuotaBucket[];
}

export interface ModelsOverview {
  models: AvailableModel[];
  quotaGroups: QuotaGroup[];
  quotaDescription?: string;
  fetchedAt: string;
  available: boolean;
  error?: string;
}

export interface TelemetryEvent {
  ts: string;
  agent: string | null;
  type:
    | 'session_start'
    | 'session_end'
    | 'prompt'
    | 'idle'
    | 'spawn'
    | 'done'
    | 'file_touch'
    | 'command'
    | 'stage'
    | 'note';
  project: string | null;
  payload: Record<string, unknown>;
}

export function redactSecrets(input: string): string {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{12,}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/((?:password|passwd|pwd|secret|api_?key|token)\s*[:=]\s*)([^\s"',;]+)/gi, '$1[REDACTED]')
    .replace(/\b[A-Fa-f0-9]{40,}\b/g, '[REDACTED]')
    .replace(/\b[A-Za-z0-9+/]{44,}={0,2}\b/g, '[REDACTED]');
}

export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redactSecrets(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactDeep(v);
    }
    return out as T;
  }
  return value;
}

export function parseIsoMs(ts?: string | null): number {
  if (!ts) return 0;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : 0;
}

export function localDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function sleepSync(ms: number) {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, ms);
}

/**
 * Reads JSON with up to 2 short retries to survive concurrent/torn reads cleanly.
 */
export function readJson<T>(filePath: string, fallback: T): T {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      if (!fs.existsSync(filePath)) return fallback;
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) {
        if (attempt < 2) {
          sleepSync(20);
          continue;
        }
        return fallback;
      }
      return JSON.parse(raw) as T;
    } catch {
      if (attempt < 2) sleepSync(25);
    }
  }
  return fallback;
}

/**
 * Atomic JSON write: writes a sibling temp file, then renames over target.
 */
export function writeJson<T>(filePath: string, data: T): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const sanitized = redactDeep(data);
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmpPath, JSON.stringify(sanitized, null, 2) + '\n', 'utf8');
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      const retryable = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
      if (!retryable || attempt === 24) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        throw err;
      }
      sleepSync(15 + Math.min(40, attempt * 3));
    }
  }
}

/**
 * Exclusive lockfile update using <file>.lock (wx), retrying up to ~2s;
 * any lock older than 10s is treated as stale and reclaimed.
 */
export function lockedUpdateJson<T>(
  filePath: string,
  fallback: T,
  updater: (current: T) => T
): T {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lockPath = `${filePath}.lock`;
  const deadline = Date.now() + 2500;
  let fd: number | null = null;

  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, 'wx');
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      // Retry transient Windows delete-pending / sharing errors alongside EEXIST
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
          // Lock disappeared
        }
      }
      if (Date.now() >= deadline) {
        if (code !== 'EEXIST') throw err;
        throw new Error(`Timed out waiting for lock ${lockPath}`);
      }
      sleepSync(8);
    }
  }

  try {
    const current = readJson<T>(filePath, fallback);
    const next = updater(current);
    writeJson(filePath, next);
    return next;
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}

export function appendNdjson(filePath: string, entry: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const safe = redactDeep(entry);
  fs.appendFileSync(filePath, JSON.stringify(safe) + '\n', 'utf8');
}

export function defaultAgentsForCard(card: MissionCard, nowIso = new Date().toISOString()): AgentsFile {
  const agents: Record<string, AgentBoardEntry> = {};
  for (const m of card.team) {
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

export function seedTasksFromPlan(
  current: TasksFile,
  plan: PlanFile,
  nowIso = new Date().toISOString()
): TasksFile {
  const existingTasks = Array.isArray(current?.tasks) ? current.tasks : [];
  const doneTasks: BoardTask[] = [];
  const activeTasks: BoardTask[] = [];

  for (const task of existingTasks) {
    if (task.status === 'done') {
      doneTasks.push(task);
    } else {
      activeTasks.push(task);
    }
  }

  let nextArchived = current?.archived;
  if (doneTasks.length > 0) {
    const priorArchived = Array.isArray(current?.archived) ? current.archived : [];
    const entry: ArchivedSprint = {
      archivedAt: nowIso,
      ...(plan.title ? { planTitle: plan.title } : {}),
      tasks: doneTasks,
    };
    nextArchived = [...priorArchived, entry];
  }

  const byId = new Map<string, BoardTask>(activeTasks.map((t) => [t.id, t]));
  for (const pt of plan.tasks || []) {
    if (!byId.has(pt.id)) {
      byId.set(pt.id, {
        id: pt.id,
        title: pt.title,
        owner: pt.owner,
        status: 'planned',
        files: pt.files,
        since: nowIso,
        verified: false,
      });
    }
  }

  return nextArchived !== undefined
    ? { tasks: Array.from(byId.values()), archived: nextArchived }
    : { tasks: Array.from(byId.values()) };
}

const MODEL_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:/()[\]-]{0,127}$/;

export function isValidModelId(model: string): boolean {
  if (typeof model !== 'string') return false;
  const trimmed = model.trim();
  return MODEL_ID_REGEX.test(trimmed);
}

export function inferModelGroup(id: string): string {
  const lower = String(id || '').trim().toLowerCase();
  if (lower.startsWith('gemini')) return 'Gemini Models';
  if (lower.startsWith('claude') || lower.startsWith('gpt')) return 'Claude and GPT models';
  return 'Other';
}

export function parseAgyModelsOutput(stdout: string): AvailableModel[] {
  if (typeof stdout !== 'string' || !stdout.trim()) return [];
  const cleaned = stdout.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
  const lines = cleaned.split(/\r?\n/);
  const seen = new Set<string>();
  const models: AvailableModel[] = [];

  for (const line of lines) {
    if (!line.trim()) continue;
    const tabIdx = line.indexOf('\t');
    if (tabIdx < 0) continue;
    const id = line.slice(0, tabIdx).trim();
    const label = line.slice(tabIdx + 1).trim() || id;
    if (!isValidModelId(id) || seen.has(id)) continue;
    seen.add(id);
    models.push({
      id,
      label,
      group: inferModelGroup(id),
      source: 'agy',
    });
  }

  return models;
}

function tryExtractJsonObject(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to locate JSON object amid leading/trailing log lines
  }

  const lastBrace = stdout.lastIndexOf('}');
  if (lastBrace < 0) return null;

  // Prefer lines starting with '{' (most common when log lines precede JSON output)
  const candidateStarts: number[] = [];
  const lineStartRegex = /(?:^|\r?\n)[ \t]*(\{)/g;
  let match: RegExpExecArray | null;
  while ((match = lineStartRegex.exec(stdout)) !== null) {
    const braceIdx = match.index + match[0].length - 1;
    if (braceIdx < lastBrace) candidateStarts.push(braceIdx);
  }

  const firstBrace = stdout.indexOf('{');
  if (firstBrace >= 0 && firstBrace < lastBrace && !candidateStarts.includes(firstBrace)) {
    candidateStarts.push(firstBrace);
  }

  for (const startIdx of candidateStarts) {
    try {
      const parsed = JSON.parse(stdout.slice(startIdx, lastBrace + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next candidate
    }
  }

  return null;
}

export function parseAgyUsageJson(
  stdout: string
): { quotaGroups: QuotaGroup[]; quotaDescription?: string } | null {
  if (typeof stdout !== 'string' || !stdout.trim()) return null;
  const cleaned = stdout.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
  const parsed = tryExtractJsonObject(cleaned);
  if (!parsed) return null;

  const command = parsed.command;
  if (!command || typeof command !== 'object' || Array.isArray(command)) return null;
  const data = (command as Record<string, unknown>).data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const dataObj = data as Record<string, unknown>;
  if (!Array.isArray(dataObj.groups)) return null;

  const quotaGroups: QuotaGroup[] = [];
  for (const rawGroup of dataObj.groups) {
    if (!rawGroup || typeof rawGroup !== 'object' || Array.isArray(rawGroup)) continue;
    const g = rawGroup as Record<string, unknown>;
    const groupName = typeof g.name === 'string' ? g.name.trim() : '';
    if (!groupName) continue;

    const rawBuckets = Array.isArray(g.buckets) ? g.buckets : [];
    const buckets: QuotaBucket[] = [];
    for (const rawBucket of rawBuckets) {
      if (!rawBucket || typeof rawBucket !== 'object' || Array.isArray(rawBucket)) continue;
      const b = rawBucket as Record<string, unknown>;
      const id = typeof b.id === 'string' ? b.id.trim() : '';
      const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim() : id;
      if (!id && !name) continue;

      const rawFrac =
        typeof b.remaining_fraction === 'number'
          ? b.remaining_fraction
          : typeof b.remainingFraction === 'number'
            ? b.remainingFraction
            : Number(b.remaining_fraction);
      const remainingFraction = Number.isFinite(rawFrac)
        ? Math.min(1, Math.max(0, rawFrac))
        : 0;

      const rawReset = b.reset_time ?? b.resetTime ?? null;
      const resetTime =
        typeof rawReset === 'string' && rawReset.trim() ? rawReset.trim() : null;
      const windowVal = typeof b.window === 'string' ? b.window : '';
      const desc =
        typeof b.description === 'string' && b.description.trim()
          ? b.description.trim()
          : undefined;

      buckets.push({
        id: id || name,
        name: name || id,
        ...(desc !== undefined ? { description: desc } : {}),
        window: windowVal,
        remainingFraction,
        resetTime,
        disabled: Boolean(b.disabled),
      });
    }

    const groupDesc =
      typeof g.description === 'string' && g.description.trim()
        ? g.description.trim()
        : undefined;
    quotaGroups.push({
      name: groupName,
      ...(groupDesc !== undefined ? { description: groupDesc } : {}),
      buckets,
    });
  }

  const quotaDescription =
    typeof dataObj.description === 'string' && dataObj.description.trim()
      ? dataObj.description.trim()
      : undefined;

  return quotaDescription !== undefined
    ? { quotaGroups, quotaDescription }
    : { quotaGroups };
}
