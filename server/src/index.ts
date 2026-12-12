import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import chokidar from 'chokidar';
import cors from 'cors';
import express from 'express';
import {
  type ApprovalsFile,
  type AvailableModel,
  type ConfigJson,
  type MissionCard,
  type MissionFile,
  type ModelsOverview,
  type PlanFile,
  type RegistryJson,
  type TasksFile,
  type TelemetryEvent,
  type TokenUsageFile,
  defaultAgentsForCard,
  inferModelGroup,
  isValidModelId,
  localDateKey,
  lockedUpdateJson,
  parseAgyModelsOutput,
  parseAgyUsageJson,
  parseIsoMs,
  readJson,
  redactSecrets,
  seedTasksFromPlan,
  writeJson,
} from './lib.js';
import { TerminalManager } from './pty.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SATORU_DIR = path.join(REPO_ROOT, '.satoru');
const CARD_PATH = path.join(REPO_ROOT, 'web', 'src', 'card.generated.json');
const CONFIG_PATH = path.join(SATORU_DIR, 'config.json');
const REGISTRY_PATH = path.join(SATORU_DIR, 'registry.json');
const EVENTS_DIR = path.join(SATORU_DIR, 'events');
const PROJECTS_DIR = path.join(SATORU_DIR, 'projects');
const PROJECTS_CREATE_ROOT = process.env.PROJECTS_ROOT || path.dirname(REPO_ROOT);
const PORT = 4317;

function loadCard(): MissionCard {
  return readJson<MissionCard>(CARD_PATH, {
    appName: 'Mission Control',
    uiAccent: '#8b5cf6',
    team: [],
    rooms: {},
  });
}

function execFileAsync(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 4000
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: stdout?.toString() || '', stderr: stderr?.toString() || '' });
    });
  });
}

const MODELS_CACHE_TTL_MS = 60_000;
let modelsCliCache: { fetchedAtMs: number; overview: ModelsOverview } | null = null;

function mergeSessionModels(baseModels: AvailableModel[]): AvailableModel[] {
  const config = readJson<ConfigJson>(CONFIG_PATH, { activeProject: null });
  if (!config.activeProject) return [...baseModels];
  const usagePath = path.join(projectDir(config.activeProject), 'usage.json');
  const usage = readJson<TokenUsageFile | null>(usagePath, null);
  if (!usage) return [...baseModels];

  const seen = new Set(baseModels.map((m) => m.id));
  const merged = [...baseModels];
  const candidates: string[] = [];

  if (typeof usage.model === 'string' && usage.model.trim()) {
    candidates.push(usage.model.trim());
  }
  if (usage.byModel && typeof usage.byModel === 'object') {
    for (const key of Object.keys(usage.byModel)) {
      if (key.trim()) candidates.push(key.trim());
    }
  }

  for (const id of candidates) {
    if (seen.has(id) || id.toLowerCase() === 'unknown' || !isValidModelId(id)) continue;
    seen.add(id);
    merged.push({
      id,
      label: id,
      group: inferModelGroup(id),
      source: 'session',
    });
  }

  return merged;
}

async function fetchModelsOverview(forceRefresh: boolean): Promise<ModelsOverview> {
  const nowMs = Date.now();
  if (!forceRefresh && modelsCliCache && nowMs - modelsCliCache.fetchedAtMs < MODELS_CACHE_TTL_MS) {
    return {
      ...modelsCliCache.overview,
      models: mergeSessionModels(modelsCliCache.overview.models),
    };
  }

  const [modelsRes, usageRes] = await Promise.all([
    execFileAsync('agy', ['models'], REPO_ROOT, 12_000),
    execFileAsync('agy', ['usage', '--json'], REPO_ROOT, 12_000),
  ]);

  const agyModels = modelsRes.ok ? parseAgyModelsOutput(modelsRes.stdout) : [];
  const parsedUsage = usageRes.ok ? parseAgyUsageJson(usageRes.stdout) : null;
  const available = modelsRes.ok || usageRes.ok;

  let error: string | undefined;
  if (!available) {
    const rawErr =
      modelsRes.stderr.trim() ||
      usageRes.stderr.trim() ||
      modelsRes.stdout.trim() ||
      usageRes.stdout.trim() ||
      'Antigravity CLI (agy) is unavailable';
    const firstLine = rawErr.split(/\r?\n/).find((l) => l.trim()) || rawErr;
    error = redactSecrets(firstLine).slice(0, 240);
  }

  const fetchedAt = new Date().toISOString();
  const baseOverview: ModelsOverview = {
    models: agyModels,
    quotaGroups: parsedUsage?.quotaGroups || [],
    ...(parsedUsage?.quotaDescription !== undefined
      ? { quotaDescription: parsedUsage.quotaDescription }
      : {}),
    fetchedAt,
    available,
    ...(error !== undefined ? { error } : {}),
  };

  modelsCliCache = {
    fetchedAtMs: Date.now(),
    overview: baseOverview,
  };

  return {
    ...baseOverview,
    models: mergeSessionModels(baseOverview.models),
  };
}

async function getGitInfo(projectPath: string): Promise<{ branch: string | null; dirty: boolean }> {
  if (!fs.existsSync(projectPath)) return { branch: null, dirty: false };
  const branchRes = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], projectPath);
  if (!branchRes.ok) return { branch: null, dirty: false };
  const statusRes = await execFileAsync('git', ['status', '--porcelain'], projectPath);
  return {
    branch: branchRes.stdout.trim() || null,
    dirty: Boolean(statusRes.stdout.trim()),
  };
}

function projectDir(slug: string): string {
  return path.join(PROJECTS_DIR, slug);
}

function ensureProjectFiles(slug: string, card: MissionCard) {
  const dir = projectDir(slug);
  fs.mkdirSync(dir, { recursive: true });
  const agentsPath = path.join(dir, 'agents.json');
  if (!fs.existsSync(agentsPath)) {
    writeJson(agentsPath, defaultAgentsForCard(card));
  }
  const tasksPath = path.join(dir, 'tasks.json');
  if (!fs.existsSync(tasksPath)) {
    writeJson(tasksPath, { tasks: [] });
  }
  const approvalsPath = path.join(dir, 'approvals.json');
  if (!fs.existsSync(approvalsPath)) {
    writeJson(approvalsPath, { approvals: [] });
  }
  const missionPath = path.join(dir, 'mission.json');
  if (!fs.existsSync(missionPath)) {
    writeJson(missionPath, { summary: '' });
  }
}

function readProjectBoard(slug: string | null, card: MissionCard) {
  if (!slug) {
    return {
      agents: defaultAgentsForCard(card).agents,
      tasks: [],
      plan: null as PlanFile | null,
      approvals: [],
      mission: { summary: '' } as MissionFile,
      usage: null as TokenUsageFile | null,
    };
  }
  const dir = projectDir(slug);
  const agentsFile = readJson(path.join(dir, 'agents.json'), defaultAgentsForCard(card));
  const tasksFile = readJson<TasksFile>(path.join(dir, 'tasks.json'), { tasks: [] });
  const planFile = readJson<PlanFile | null>(path.join(dir, 'plan.json'), null);
  const approvalsFile = readJson<ApprovalsFile>(path.join(dir, 'approvals.json'), { approvals: [] });
  const missionFile = readJson<MissionFile>(path.join(dir, 'mission.json'), { summary: '' });
  const usageFile = readJson<TokenUsageFile | null>(path.join(dir, 'usage.json'), null);

  // Ensure every card member exists in agents map
  const mergedAgents = { ...defaultAgentsForCard(card).agents, ...(agentsFile.agents || {}) };
  return {
    agents: mergedAgents,
    tasks: tasksFile.tasks || [],
    plan: planFile,
    approvals: approvalsFile.approvals || [],
    mission: missionFile,
    usage: usageFile,
  };
}

function listRecentEventFiles(maxDays = 14): string[] {
  if (!fs.existsSync(EVENTS_DIR)) return [];
  const files = fs
    .readdirSync(EVENTS_DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.ndjson$/.test(f))
    .sort()
    .reverse();
  return files.slice(0, maxDays);
}

interface IndexedEvent extends TelemetryEvent {
  dayFile: string;
  line: number;
  cursor: string;
}

function readEventsWindow(options: {
  limit: number;
  project?: string;
  agent?: string;
  type?: string;
  cursor?: string;
}): { events: IndexedEvent[]; nextCursor: string | null; lastEventTs: string | null; liveSession: boolean } {
  const dayFiles = listRecentEventFiles(14);
  const all: IndexedEvent[] = [];

  for (const dayFile of dayFiles) {
    const full = path.join(EVENTS_DIR, dayFile);
    let lines: string[] = [];
    try {
      lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
    } catch {
      continue;
    }
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      try {
        const ev = JSON.parse(trimmed) as TelemetryEvent;
        all.push({
          ...ev,
          dayFile,
          line: i + 1,
          cursor: `${ev.ts}|${dayFile}#${i + 1}`,
        });
      } catch {
        // skip corrupted line
      }
    }
  }

  // Sort newest first using Date.parse (never string compare!), tie-break by dayFile + line desc
  all.sort((a, b) => {
    const dt = parseIsoMs(b.ts) - parseIsoMs(a.ts);
    if (dt !== 0) return dt;
    if (b.dayFile !== a.dayFile) return b.dayFile.localeCompare(a.dayFile);
    return b.line - a.line;
  });

  // Track live session status from unfiltered newest session_start / session_end
  let lastEventTs: string | null = all[0]?.ts || null;
  let liveSession = false;
  for (const ev of all) {
    if (ev.type === 'session_start') {
      liveSession = true;
      break;
    }
    if (ev.type === 'session_end') {
      liveSession = false;
      break;
    }
  }

  let filtered = all;
  if (options.project) {
    if (options.project === '__unattributed__') {
      filtered = filtered.filter((e) => e.project === null);
    } else {
      filtered = filtered.filter((e) => e.project === options.project);
    }
  }
  if (options.agent) {
    if (options.agent === '__unattributed__') {
      filtered = filtered.filter((e) => e.agent === null);
    } else {
      filtered = filtered.filter((e) => e.agent === options.agent);
    }
  }
  if (options.type) {
    filtered = filtered.filter((e) => e.type === options.type);
  }

  let startIndex = 0;
  if (options.cursor) {
    const idx = filtered.findIndex((e) => e.cursor === options.cursor);
    if (idx >= 0) startIndex = idx + 1;
  }

  const page = filtered.slice(startIndex, startIndex + options.limit);
  const hasMore = startIndex + options.limit < filtered.length;
  const nextCursor = hasMore && page.length > 0 ? page[page.length - 1].cursor : null;

  return { events: page, nextCursor, lastEventTs, liveSession };
}

function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';
}

const app = express();
app.use(
  cors({
    origin: 'http://localhost:4316',
    credentials: true,
  })
);
app.use(express.json({ limit: '1mb' }));

const server = http.createServer(app);
const terminalManager = new TerminalManager(server, REPO_ROOT);

// SSE listeners
const sseClients = new Set<express.Response>();
function broadcastSse(payload: { kind: string; project: string | null; file: string }) {
  const msg = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(msg);
    } catch {
      sseClients.delete(res);
    }
  }
}

fs.mkdirSync(EVENTS_DIR, { recursive: true });
fs.mkdirSync(PROJECTS_DIR, { recursive: true });

const watcher = chokidar.watch(SATORU_DIR, {
  ignoreInitial: true,
  ignored: (p) => p.endsWith('.lock') || p.includes('.tmp-'),
  awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 25 },
});

watcher.on('all', (_event, filePath) => {
  const rel = path.relative(SATORU_DIR, filePath).replace(/\\/g, '/');
  let kind = 'state';
  let project: string | null = null;
  if (rel.startsWith('events/')) {
    kind = 'events';
  } else if (rel.startsWith('projects/')) {
    const parts = rel.split('/');
    project = parts[1] || null;
    kind = parts[2]?.replace('.json', '') || 'project';
  } else if (rel === 'config.json') {
    kind = 'config';
  } else if (rel === 'registry.json') {
    kind = 'registry';
  }
  broadcastSse({ kind, project, file: rel });
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(`data: ${JSON.stringify({ kind: 'connected', project: null, file: '' })}\n\n`);
  sseClients.add(res);
  req.on('close', () => {
    sseClients.delete(res);
  });
});

app.get('/api/state', async (_req, res) => {
  const card = loadCard();
  const config = readJson<ConfigJson>(CONFIG_PATH, { activeProject: null });
  const registry = readJson<RegistryJson>(REGISTRY_PATH, { projects: [] });
  const projectsWithGit = await Promise.all(
    registry.projects.map(async (p) => ({
      ...p,
      git: await getGitInfo(p.path),
    }))
  );
  const board = readProjectBoard(config.activeProject, card);
  const evStats = readEventsWindow({ limit: 1 });
  res.json({
    card,
    config,
    registry: { projects: projectsWithGit },
    activeProject: config.activeProject,
    projectsRoot: PROJECTS_CREATE_ROOT,
    board,
    telemetryStatus: {
      lastEventTs: evStats.lastEventTs,
      liveSession: evStats.liveSession,
    },
  });
});

app.get('/api/projects/:slug', (req, res) => {
  const card = loadCard();
  const registry = readJson<RegistryJson>(REGISTRY_PATH, { projects: [] });
  const proj = registry.projects.find((p) => p.slug === req.params.slug);
  if (!proj) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const board = readProjectBoard(proj.slug, card);
  res.json({ project: proj, ...board });
});

app.get('/api/events/recent', (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit || 200)));
  const project = typeof req.query.project === 'string' && req.query.project ? req.query.project : undefined;
  const agent = typeof req.query.agent === 'string' && req.query.agent ? req.query.agent : undefined;
  const type = typeof req.query.type === 'string' && req.query.type ? req.query.type : undefined;
  const cursor = typeof req.query.cursor === 'string' && req.query.cursor ? req.query.cursor : undefined;

  const result = readEventsWindow({ limit, project, agent, type, cursor });
  res.json(result);
});

app.get('/api/telemetry-status', (_req, res) => {
  const evStats = readEventsWindow({ limit: 1 });
  res.json({
    lastEventTs: evStats.lastEventTs,
    liveSession: evStats.liveSession,
  });
});

app.post('/api/active', async (req, res) => {
  const slug = typeof req.body?.slug === 'string' ? req.body.slug.trim() : '';
  const registry = readJson<RegistryJson>(REGISTRY_PATH, { projects: [] });
  const proj = registry.projects.find((p) => p.slug === slug);
  if (!proj) {
    res.status(404).json({ error: 'Project not found in registry' });
    return;
  }
  const card = loadCard();
  ensureProjectFiles(proj.slug, card);

  lockedUpdateJson<ConfigJson>(CONFIG_PATH, { activeProject: null }, () => ({
    activeProject: proj.slug,
  }));

  const leadName = card.team[0]?.name || 'lead';
  const injectRes = await terminalManager.injectText(
    `Switched active project in ${card.appName} to "${proj.name}" (${proj.path}). Focus on this project.`
  );

  res.json({ ok: true, activeProject: proj.slug, lead: leadName, terminalBridge: injectRes });
});

app.post('/api/projects', async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name) {
    res.status(400).json({ error: 'Project name is required' });
    return;
  }
  const baseDir = typeof req.body?.baseDir === 'string' && req.body.baseDir.trim()
    ? req.body.baseDir.trim()
    : PROJECTS_CREATE_ROOT;

  const slug = slugify(name);
  const targetPath = path.join(baseDir, slug);
  if (fs.existsSync(targetPath)) {
    res.status(409).json({ error: `Folder already exists: ${targetPath}` });
    return;
  }

  fs.mkdirSync(targetPath, { recursive: true });
  await execFileAsync('git', ['init'], targetPath);
  fs.writeFileSync(path.join(targetPath, 'README.md'), `# ${name}\n`, 'utf8');

  const card = loadCard();
  lockedUpdateJson<RegistryJson>(REGISTRY_PATH, { projects: [] }, (cur) => {
    const filtered = cur.projects.filter((p) => p.slug !== slug);
    return { projects: [...filtered, { slug, name, path: targetPath }] };
  });
  ensureProjectFiles(slug, card);
  lockedUpdateJson<ConfigJson>(CONFIG_PATH, { activeProject: null }, () => ({ activeProject: slug }));

  const injectRes = await terminalManager.injectText(
    `Created and loaded new project "${name}" at ${targetPath}.`
  );
  res.status(201).json({ ok: true, project: { slug, name, path: targetPath }, terminalBridge: injectRes });
});

app.post('/api/projects/attach', async (req, res) => {
  const rawPath = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
  if (!rawPath || !fs.existsSync(rawPath) || !fs.statSync(rawPath).isDirectory()) {
    res.status(400).json({ error: 'Existing project directory path is required' });
    return;
  }
  const absPath = path.resolve(rawPath);
  const folderName = path.basename(absPath);
  const slug = slugify(folderName);
  const card = loadCard();

  lockedUpdateJson<RegistryJson>(REGISTRY_PATH, { projects: [] }, (cur) => {
    const filtered = cur.projects.filter((p) => p.slug !== slug);
    return { projects: [...filtered, { slug, name: folderName, path: absPath }] };
  });
  ensureProjectFiles(slug, card);
  lockedUpdateJson<ConfigJson>(CONFIG_PATH, { activeProject: null }, () => ({ activeProject: slug }));

  const injectRes = await terminalManager.injectText(
    `Loaded existing project "${folderName}" (${absPath}) in ${card.appName}.`
  );
  res.json({ ok: true, project: { slug, name: folderName, path: absPath }, terminalBridge: injectRes });
});

app.post('/api/plan/decision', async (req, res) => {
  const config = readJson<ConfigJson>(CONFIG_PATH, { activeProject: null });
  const slug = (typeof req.body?.project === 'string' && req.body.project) || config.activeProject;
  if (!slug) {
    res.status(400).json({ error: 'No active project loaded' });
    return;
  }
  const decision = req.body?.decision as 'approved' | 'changes-requested' | 'rejected';
  if (!['approved', 'changes-requested', 'rejected'].includes(decision)) {
    res.status(400).json({ error: 'Invalid plan decision' });
    return;
  }
  const note = redactSecrets(typeof req.body?.note === 'string' ? req.body.note.trim() : '');
  const planPath = path.join(projectDir(slug), 'plan.json');
  const existing = readJson<PlanFile | null>(planPath, null);
  if (!existing) {
    res.status(404).json({ error: 'No plan.json found for active project' });
    return;
  }

  // Conflict guard: refuse approval if two tasks claim the same file
  if (decision === 'approved') {
    const claimed = new Map<string, string>();
    const conflicts: Array<{ file: string; tasks: [string, string] }> = [];
    for (const task of existing.tasks || []) {
      for (const file of task.files || []) {
        const norm = file.replace(/\\/g, '/').trim();
        if (!norm) continue;
        if (claimed.has(norm)) {
          conflicts.push({ file: norm, tasks: [claimed.get(norm)!, task.id || task.title] });
        } else {
          claimed.set(norm, task.id || task.title);
        }
      }
    }
    if (conflicts.length > 0) {
      res.status(409).json({
        error: 'File conflict detected across plan tasks',
        conflicts,
      });
      return;
    }
  }

  const nowIso = new Date().toISOString();
  let wasAlreadyApproved = false;
  const updated = lockedUpdateJson<PlanFile | null>(planPath, existing, (cur) => {
    if (!cur) return cur;
    if (decision === 'approved' && cur.status === 'approved') {
      wasAlreadyApproved = true;
      return {
        ...cur,
        ...(note ? { note } : {}),
        decidedAt: cur.decidedAt || nowIso,
      };
    }
    wasAlreadyApproved = false;
    return {
      ...cur,
      status: decision,
      note: note || cur.note,
      decidedAt: nowIso,
    };
  });

  // Seed planned tasks into tasks.json when approved (idempotent on duplicate approvals)
  if (decision === 'approved' && !wasAlreadyApproved && updated?.tasks?.length) {
    const tasksPath = path.join(projectDir(slug), 'tasks.json');
    lockedUpdateJson<TasksFile>(tasksPath, { tasks: [] }, (cur) =>
      seedTasksFromPlan(cur, updated, nowIso)
    );
  }

  const card = loadCard();
  const bridgeMsg =
    decision === 'approved'
      ? `Plan approved in ${card.appName}: ${updated?.title || slug}. Proceed.`
      : decision === 'changes-requested'
        ? `Changes requested on plan "${updated?.title || slug}" in ${card.appName}${note ? `: ${note}` : '.'}`
        : `Plan rejected in ${card.appName}: ${updated?.title || slug}${note ? ` (${note})` : '.'}`;

  const terminalBridge = await terminalManager.injectText(bridgeMsg);
  res.json({ ok: true, plan: updated, terminalBridge });
});

app.post('/api/approvals/:id/decision', async (req, res) => {
  const config = readJson<ConfigJson>(CONFIG_PATH, { activeProject: null });
  const slug = (typeof req.body?.project === 'string' && req.body.project) || config.activeProject;
  if (!slug) {
    res.status(400).json({ error: 'No active project loaded' });
    return;
  }
  const decision = req.body?.decision as 'approved' | 'rejected' | 'discuss';
  if (!['approved', 'rejected', 'discuss'].includes(decision)) {
    res.status(400).json({ error: 'Invalid approval decision' });
    return;
  }
  const note = redactSecrets(typeof req.body?.note === 'string' ? req.body.note.trim() : '');
  const approvalsPath = path.join(projectDir(slug), 'approvals.json');
  const nowIso = new Date().toISOString();

  let matchedTitle = '';
  const updated = lockedUpdateJson<ApprovalsFile>(approvalsPath, { approvals: [] }, (cur) => ({
    approvals: cur.approvals.map((a) => {
      if (a.id !== req.params.id) return a;
      matchedTitle = a.title;
      return { ...a, status: decision, decidedAt: nowIso, note: note || a.note };
    }),
  }));

  if (!matchedTitle) {
    res.status(404).json({ error: 'Approval item not found' });
    return;
  }

  const card = loadCard();
  const bridgeMsg =
    decision === 'approved'
      ? `Approval granted in ${card.appName}: ${matchedTitle}. Proceed.`
      : decision === 'rejected'
        ? `Approval rejected in ${card.appName}: ${matchedTitle}${note ? ` (${note})` : '.'}`
        : `Discuss approval "${matchedTitle}" in ${card.appName}${note ? `: ${note}` : '.'}`;

  const terminalBridge = await terminalManager.injectText(bridgeMsg);
  res.json({ ok: true, approvals: updated.approvals, terminalBridge });
});

app.post('/api/tasks/update', (req, res) => {
  const config = readJson<ConfigJson>(CONFIG_PATH, { activeProject: null });
  const slug = (typeof req.body?.project === 'string' && req.body.project) || config.activeProject;
  if (!slug) {
    res.status(400).json({ error: 'No active project loaded' });
    return;
  }
  const { id, status, verified } = req.body || {};
  const tasksPath = path.join(projectDir(slug), 'tasks.json');
  const nowIso = new Date().toISOString();
  const updated = lockedUpdateJson<TasksFile>(tasksPath, { tasks: [] }, (cur) => ({
    ...cur,
    tasks: (cur.tasks || []).map((t) =>
      t.id === id
        ? {
            ...t,
            ...(status ? { status, since: nowIso } : {}),
            ...(typeof verified === 'boolean' ? { verified } : {}),
          }
        : t
    ),
  }));
  res.json({ ok: true, tasks: updated.tasks });
});

app.get('/api/models', async (req, res) => {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const overview = await fetchModelsOverview(forceRefresh);
  res.json(overview);
});

app.post('/api/models/switch', async (req, res) => {
  const rawModel = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
  if (!isValidModelId(rawModel)) {
    res.status(400).json({ error: 'Invalid model identifier' });
    return;
  }
  const command = `/model ${rawModel}`;
  const terminalBridge = await terminalManager.injectText(command);
  res.json({ ok: true, model: rawModel, command, terminalBridge });
});

app.get('/api/terminal-status', async (_req, res) => {
  const status = await terminalManager.getStatus();
  res.json(status);
});

app.post('/api/terminal/inject', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  if (!text.trim()) {
    res.status(400).json({ injected: false, reason: 'Text is required' });
    return;
  }
  const result = await terminalManager.injectText(text);
  res.json(result);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[daemon] Akustika server listening at http://127.0.0.1:${PORT}`);
});

const shutdown = () => {
  watcher.close().catch(() => {});
  terminalManager.closeAll();
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
