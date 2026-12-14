#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SATORU = path.join(ROOT, '.satoru');
const PROOFS_DIR = path.join(ROOT, 'raw', 'proofs');
fs.mkdirSync(PROOFS_DIR, { recursive: true });

function localDateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function pipeHook(eventName, payload) {
  const res = spawnSync('node', [path.join(ROOT, 'hooks', 'telemetry.mjs'), eventName], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `Hook ${eventName} exited with ${res.status}: ${res.stderr}`);
}

async function waitForUrl(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

// Preserve original .satoru state
const origConfig = fs.readFileSync(path.join(SATORU, 'config.json'), 'utf8');
const origRegistry = fs.readFileSync(path.join(SATORU, 'registry.json'), 'utf8');
const todayEventsPath = path.join(SATORU, 'events', `${localDateKey()}.ndjson`);
const yesterdayEventsPath = path.join(
  SATORU,
  'events',
  `${localDateKey(new Date(Date.now() - 24 * 60 * 60 * 1000))}.ndjson`
);
const sessionMapPath = path.join(SATORU, 'session-map.json');
const spawnQueuePath = path.join(SATORU, 'spawn-queue.json');
const agentSessionsPath = path.join(SATORU, 'agent-sessions.json');
const origTodayEvents = fs.existsSync(todayEventsPath) ? fs.readFileSync(todayEventsPath, 'utf8') : null;
const origYesterdayEvents = fs.existsSync(yesterdayEventsPath) ? fs.readFileSync(yesterdayEventsPath, 'utf8') : null;
const origSessionMap = fs.existsSync(sessionMapPath) ? fs.readFileSync(sessionMapPath, 'utf8') : null;
const origSpawnQueue = fs.existsSync(spawnQueuePath) ? fs.readFileSync(spawnQueuePath, 'utf8') : null;
const origAgentSessions = fs.existsSync(agentSessionsPath) ? fs.readFileSync(agentSessionsPath, 'utf8') : null;

let daemonProc = null;
let webProc = null;
let browser = null;
const demoProjDir = path.join(os.tmpdir(), 'akustika-test-proj');
const subTranscript = path.join(os.tmpdir(), 'subagent-itachi.jsonl');
const parentTranscript = path.join(os.tmpdir(), 'parent-satoru.jsonl');

try {
  // --- PART 1: Step 9 Hooks Proof ---
  console.log('[verify] 1. Testing hooks/telemetry.mjs...');
  fs.mkdirSync(demoProjDir, { recursive: true });
  fs.writeFileSync(
    path.join(SATORU, 'registry.json'),
    JSON.stringify({ projects: [{ slug: 'test-proj', name: 'Test Proj', path: demoProjDir }] }, null, 2)
  );
  fs.writeFileSync(path.join(SATORU, 'config.json'), JSON.stringify({ activeProject: 'test-proj' }, null, 2));

  fs.writeFileSync(
    subTranscript,
    JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Reviewed auth architecture; zero race conditions remain.' }] },
    }) + '\n'
  );

  fs.writeFileSync(
    parentTranscript,
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          {
            type: 'text',
            text: [
              'Example syntax inside backticks should NOT fire:',
              '```',
              '🎬 nagato → server · "Should be ignored inside code fence"',
              '```',
              'Also inline `🎬 kisame → lounge · "Ignored inline"`',
              '🎬 sasori → workspace · "Polishing Office UI components"',
            ].join('\n'),
          },
        ],
      },
    }) + '\n'
  );

  pipeHook('session_start', { session_id: 'sess-1', cwd: demoProjDir });
  pipeHook('spawn', {
    session_id: 'sess-1',
    cwd: demoProjDir,
    tool_input: { subagent_type: 'itachi', description: 'Audit system risks with token=sk-secret1234567890abcdef' },
  });
  // Phantom SubagentStop (empty agent_type -> must NOT mutate itachi!)
  pipeHook('done', { session_id: 'sess-1', cwd: demoProjDir, agent_type: '' });

  let agentsState = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'agents.json'), 'utf8'));
  assert.equal(agentsState.agents.itachi.state, 'working', 'Phantom stop must not alter working itachi');
  assert.ok(agentsState.agents.itachi.task.includes('[REDACTED]'), 'Secret must be redacted');

  // Real SubagentStop
  pipeHook('done', {
    session_id: 'sess-1',
    cwd: demoProjDir,
    agent_type: 'itachi',
    agent_transcript_path: subTranscript,
  });
  // Stop with code-fenced + real 🎬 directive
  pipeHook('idle', { session_id: 'sess-1', cwd: demoProjDir, transcript_path: parentTranscript });

  agentsState = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'agents.json'), 'utf8'));
  assert.equal(agentsState.agents.itachi.state, 'completed');
  assert.ok(agentsState.agents.itachi.say.includes('Reviewed auth architecture'));
  assert.equal(agentsState.agents.nagato.intendedRoom, null, 'Code block directive must be ignored');
  assert.equal(agentsState.agents.kisame.intendedRoom, null, 'Inline backtick directive must be ignored');
  assert.equal(agentsState.agents.sasori.intendedRoom, 'workspace', 'Real directive must apply');
  assert.equal(agentsState.agents.sasori.voice, 'Polishing Office UI components');
  console.log('[verify] PASS Step 9 Hooks (spawn, phantom stop, real stop, code-fence ignore, secret redaction)');

  // --- PART 1b: Antigravity Pro hooks (--agy) contract test ---
  function pipeAgyHook(eventArg, payload) {
    const res = spawnSync('node', [path.join(ROOT, 'hooks', 'telemetry.mjs'), eventArg, '--agy'], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `Agy Hook ${eventArg} exited with ${res.status}: ${res.stderr}`);
    return JSON.parse(res.stdout.trim());
  }

  const agyTranscript = path.join(os.tmpdir(), 'agy-parent.jsonl');
  fs.writeFileSync(
    agyTranscript,
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      content: '🎬 konan → server · "Documenting backend schema"\n',
    }) + '\n'
  );
  const sOut = pipeAgyHook('session_start', {
    conversationId: 'conv-agy-1',
    workspacePaths: [demoProjDir],
    hookEventName: 'SessionStart',
  });
  assert.deepEqual(sOut, {});

  const countTestProjPromptEvents = () => {
    if (!fs.existsSync(todayEventsPath)) return 0;
    return fs
      .readFileSync(todayEventsPath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter((ev) => ev && ev.type === 'prompt' && ev.project === 'test-proj').length;
  };

  const promptEventsBefore = countTestProjPromptEvents();
  const pOut = pipeAgyHook('prompt', {
    conversationId: 'conv-agy-1',
    workspacePaths: [demoProjDir],
    lastUserInput: 'Review backend API with two specialists',
    hookEventName: 'PreInvocation',
  });
  assert.deepEqual(pOut, {});
  agentsState = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'agents.json'), 'utf8'));
  assert.equal(agentsState.agents.satoru.state, 'working');
  assert.equal(agentsState.agents.satoru.task, 'Review backend API with two specialists');
  const firstPromptSince = agentsState.agents.satoru.since;
  const firstPromptHeartbeat = agentsState.agents.satoru.heartbeat;

  await new Promise((r) => setTimeout(r, 20));
  const pOutDup = pipeAgyHook('prompt', {
    conversationId: 'conv-agy-1',
    workspacePaths: [demoProjDir],
    lastUserInput: 'Review backend API with two specialists',
    hookEventName: 'PreInvocation',
  });
  assert.deepEqual(pOutDup, {});
  agentsState = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'agents.json'), 'utf8'));
  assert.equal(agentsState.agents.satoru.state, 'working');
  assert.equal(agentsState.agents.satoru.since, firstPromptSince, 'Repeated PreInvocation prompt must preserve satoru.since');
  assert.ok(
    Date.parse(agentsState.agents.satoru.heartbeat) >= Date.parse(agentsState.agents.satoru.since),
    'satoru.heartbeat must be >= satoru.since'
  );
  assert.ok(
    Date.parse(agentsState.agents.satoru.heartbeat) >= Date.parse(firstPromptHeartbeat),
    'satoru.heartbeat must stay >= initial heartbeat'
  );
  const promptEventsAfter = countTestProjPromptEvents();
  assert.equal(
    promptEventsAfter - promptEventsBefore,
    1,
    'Repeated PreInvocation prompt while working must append only ONE prompt event'
  );

  const agySubTranscript = path.join(os.tmpdir(), 'agy-sub-deidara.jsonl');
  fs.writeFileSync(
    agySubTranscript,
    [
      JSON.stringify({
        step_index: 0,
        source: 'SYSTEM',
        type: 'SYSTEM_MESSAGE',
        content: '[Message] timestamp=2026-12-07T11:40:05Z sender=conv-agy-1 priority=MESSAGE_PRIORITY_HIGH content=Check unit coverage across server and hooks.\n</SYSTEM_MESSAGE>',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: 'All unit tests passed cleanly.',
      }),
    ].join('\n') + '\n'
  );

  const spawnOut = pipeAgyHook('spawn', {
    conversationId: 'conv-agy-1',
    workspacePaths: [demoProjDir],
    hookEventName: 'PreToolUse',
    toolCall: {
      name: 'invoke_subagent',
      args: { TypeName: 'research', Role: 'deidara - QA Verifier', Prompt: 'Check unit coverage across server and hooks.' },
    },
  });
  assert.deepEqual(spawnOut, { decision: 'allow' });
  agentsState = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'agents.json'), 'utf8'));
  assert.equal(agentsState.agents.deidara.state, 'working', 'Antigravity invoke_subagent Role match sets agent working');

  // Subagent conversation fires PreInvocation (empty lastUserInput), file_touch, and command:
  // must keep deidara working, attribute events to deidara, and NEVER overwrite satoru.task!
  const subPromptOut = pipeAgyHook('prompt', {
    conversationId: 'conv-agy-sub-1',
    workspacePaths: [demoProjDir],
    transcriptPath: agySubTranscript,
    lastUserInput: '',
    hookEventName: 'PreInvocation',
  });
  assert.deepEqual(subPromptOut, {});
  const subCmdOut = pipeAgyHook('command', {
    conversationId: 'conv-agy-sub-1',
    workspacePaths: [demoProjDir],
    transcriptPath: agySubTranscript,
    hookEventName: 'PostToolUse',
    toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } },
  });
  assert.deepEqual(subCmdOut, {});
  agentsState = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'agents.json'), 'utf8'));
  assert.equal(agentsState.agents.deidara.state, 'working', 'Subagent activity must keep deidara working');
  assert.equal(
    agentsState.agents.satoru.task,
    'Review backend API with two specialists',
    'Subagent PreInvocation must not overwrite lead task'
  );
  const lastEvents = fs
    .readFileSync(todayEventsPath, 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l));
  const lastCmdEvent = [...lastEvents].reverse().find((e) => e.type === 'command' && e.project === 'test-proj');
  assert.equal(lastCmdEvent?.agent, 'deidara', 'Subagent command event must be attributed to deidara');

  // Parent stops turn to wait for background subagent -> must NOT prematurely mark deidara completed!
  const parentWaitStopOut = pipeAgyHook('idle', {
    conversationId: 'conv-agy-1',
    workspacePaths: [demoProjDir],
    transcriptPath: agyTranscript,
    fullyIdle: true,
    hookEventName: 'Stop',
  });
  assert.deepEqual(parentWaitStopOut, {});
  agentsState = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'agents.json'), 'utf8'));
  assert.equal(agentsState.agents.deidara.state, 'working', 'Parent Stop must not kill active background subagent');
  assert.equal(agentsState.agents.konan.intendedRoom, 'server', 'Antigravity PLANNER_RESPONSE directive routes agent');

  // Subagent's own Stop fires -> marks deidara completed with closing summary & removes from spawn-queue
  const subStopOut = pipeAgyHook('idle', {
    conversationId: 'conv-agy-sub-1',
    workspacePaths: [demoProjDir],
    transcriptPath: agySubTranscript,
    fullyIdle: true,
    hookEventName: 'Stop',
  });
  assert.deepEqual(subStopOut, {});
  agentsState = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'agents.json'), 'utf8'));
  assert.equal(agentsState.agents.deidara.state, 'completed', 'Subagent Stop must mark deidara completed');
  assert.equal(agentsState.agents.deidara.say, 'All unit tests passed cleanly.');
  const queueAfterSubStop = JSON.parse(fs.readFileSync(spawnQueuePath, 'utf8'));
  assert.ok(
    !queueAfterSubStop.some((q) => q.agent === 'deidara' && q.parentSessionId === 'conv-agy-1'),
    'Subagent Stop must remove deidara (conv-agy-1) from spawn-queue.json'
  );

  // Synchronous PostToolUse Task/Agent done still works immediately
  const spawnOut2 = pipeAgyHook('spawn', {
    conversationId: 'conv-agy-1',
    workspacePaths: [demoProjDir],
    hookEventName: 'PreToolUse',
    toolCall: {
      name: 'Agent',
      args: { subagent_type: 'itachi', description: 'Audit auth boundaries' },
    },
  });
  assert.deepEqual(spawnOut2, { decision: 'allow' });
  const doneOut2 = pipeAgyHook('done', {
    conversationId: 'conv-agy-1',
    workspacePaths: [demoProjDir],
    hookEventName: 'PostToolUse',
    toolCall: {
      name: 'Agent',
      args: { subagent_type: 'itachi', description: 'Audit auth boundaries' },
    },
    toolResponse: { content: 'Audit complete.' },
  });
  assert.deepEqual(doneOut2, {});
  agentsState = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'agents.json'), 'utf8'));
  assert.equal(agentsState.agents.itachi.state, 'completed');
  assert.equal(agentsState.agents.itachi.say, 'Audit complete.');
  fs.rmSync(agyTranscript, { force: true });
  fs.rmSync(agySubTranscript, { force: true });
  console.log('[verify] PASS Antigravity Pro hooks (--agy prompt dedupe, async subagent tracking & Stop, sync done, PLANNER_RESPONSE)');

  // --- PART 2: Start Daemon (4317) + Vite (4316) ---
  console.log('[verify] 2. Starting daemon (4317) and web (4316)...');
  daemonProc = spawn('cmd.exe', ['/c', 'npm --prefix server run start'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  webProc = spawn('cmd.exe', ['/c', 'npm --prefix web run dev'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let daemonErr = '';
  let webErr = '';
  daemonProc.stderr.on('data', (d) => { daemonErr += d.toString(); });
  webProc.stderr.on('data', (d) => { webErr += d.toString(); });

  try {
    await waitForUrl('http://127.0.0.1:4317/api/health', 25000);
    await waitForUrl('http://localhost:4316/api/health', 25000);
  } catch (err) {
    console.error('[verify] daemon stderr:', daemonErr);
    console.error('[verify] web stderr:', webErr);
    throw err;
  }

  const healthProxy = await fetch('http://localhost:4316/api/health').then((r) => r.json());
  assert.equal(healthProxy.ok, true, 'Vite /api/health proxy must return {ok:true}');
  console.log('[verify] PASS Step 2 Proxy /api/health ->', healthProxy);

  const expectedProjectsRoot = process.env.PROJECTS_ROOT || path.dirname(ROOT);
  const stateProxy = await fetch('http://localhost:4316/api/state').then((r) => r.json());
  assert.equal(stateProxy.projectsRoot, expectedProjectsRoot, 'GET /api/state must return live projectsRoot');
  console.log('[verify] PASS /api/state projectsRoot ->', stateProxy.projectsRoot);

  // --- PART 3: Playwright Live UI Verification ---
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const page = await context.newPage();
  // Avoid spurious offline/sandboxed DNS failures from external Google Fonts CDN while keeping all app/API errors strict
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  // A. Shell & Office + Step 6 Terminal scrollback across reload
  await page.goto('http://localhost:4316', { waitUntil: 'networkidle' });
  const title = await page.title();
  assert.equal(title, 'Akustika Mission Control');
  assert.equal(await page.locator('[data-testid="launch-agy"]').count(), 1, 'Launch Antigravity button must exist');
  assert.equal(pageErrors.length, 0, `Expected zero browser console/page errors, got: ${JSON.stringify(pageErrors)}`);
  await page.screenshot({ path: path.join(PROOFS_DIR, '01-shell.png') });

  // Type echo hello into xterm and reload
  const xterm = page.locator('[data-testid="xterm-container"]');
  await xterm.click();
  await page.waitForTimeout(900);
  await page.keyboard.type('echo AKUSTIKA_HELLO');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(900);
  const termText = await page.locator('[data-testid="xterm-container"]').innerText();
  assert.ok(termText.includes('AKUSTIKA_HELLO'), 'Same PTY scrollback must survive reload');
  console.log('[verify] PASS Step 6 Embedded Terminal scrollback survived reload');

  // A2. Projects tab live projectsRoot & copy check
  await page.locator('[data-testid="tab-projects"]').click();
  await page.locator('text=Registered Projects').waitFor({ timeout: 5000 });
  const projectsPageText = await page.locator('main').innerText();
  assert.ok(
    projectsPageText.includes(expectedProjectsRoot),
    `Projects tab must include live projectsRoot (${expectedProjectsRoot}), got:\n${projectsPageText}`
  );
  assert.ok(
    !projectsPageText.includes('C:\\Users\\me\\projects'),
    'Projects tab must NOT contain hardcoded C:\\Users\\me\\projects'
  );
  assert.ok(
    !projectsPageText.includes('Launch Claude in the embedded terminal'),
    'Projects tab must NOT contain legacy "Launch Claude in the embedded terminal" text'
  );
  const createBtn = page.getByRole('button', { name: 'Create' });
  assert.equal(await createBtn.isEnabled(), true, 'Create project button must remain clickable even without embedded PTY CLI');
  console.log('[verify] PASS Projects tab displays live projectsRoot, updated copy, and clickable Create button');

  // B. Step 4 Picker simulated room/seat/door + export JSON
  await page.goto('http://localhost:4316/picker.html', { waitUntil: 'networkidle' });
  const box = await page.locator('[data-testid="picker-canvas"]').boundingBox();
  assert.ok(box, 'Picker canvas must render');
  // Place ROOM by dragging
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.1);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.25);
  await page.mouse.up();
  // Place SEAT inside room
  await page.locator('[data-testid="mode-SEAT"]').click();
  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.18);
  // Place DOOR
  await page.locator('[data-testid="mode-DOOR"]').click();
  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.25);
  await page.locator('[data-testid="export-btn"]').click();
  const exported = JSON.parse(await page.locator('[data-testid="coords-json"]').inputValue());
  assert.equal(exported.rooms.length, 1);
  assert.equal(exported.seats.length, 1);
  assert.equal(exported.doors.length, 1);
  console.log('[verify] PASS Step 4 Picker simulated room/seat/door export:', JSON.stringify(exported));

  // B2. Step 5 Full office-coordinates.json overlay proof & checklist check
  const fullCoordsJson = fs.readFileSync(path.join(ROOT, 'web', 'src', 'office-coordinates.json'), 'utf8');
  await page.locator('[data-testid="coords-json"]').fill(fullCoordsJson);
  await page.getByRole('button', { name: 'Import JSON' }).click();
  await page.waitForTimeout(300);
  const checklistText = await page.locator('aside').innerText();
  assert.ok(!checklistText.includes('✗'), `Picker checklist must pass all items:\n${checklistText}`);
  await page.screenshot({ path: path.join(PROOFS_DIR, '05-seats-overlay.png') });
  console.log('[verify] PASS Step 5 Full seat/door/node/edge overlay screenshot saved');

  // C. Step 10 Demo Mode walk + mirror check
  await page.goto('http://localhost:4316', { waitUntil: 'networkidle' });
  await page.locator('[data-testid="demo-toggle"]').click();
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(PROOFS_DIR, '02-demo-midwalk.png') });
  await page.waitForTimeout(3200);
  await page.screenshot({ path: path.join(PROOFS_DIR, '03-demo-arrived.png') });
  await page.locator('[data-testid="demo-toggle"]').click();
  console.log('[verify] PASS Step 10 Demo walk screenshots saved');

  // D. Step 11 Real Board Precedence (working, blocked, pending approval, 3h old completion)
  const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  const nowIso = new Date().toISOString();
  fs.writeFileSync(
    path.join(SATORU, 'projects', 'test-proj', 'agents.json'),
    JSON.stringify(
      {
        agents: {
          satoru: { state: 'idle', task: '', say: '', since: nowIso, heartbeat: nowIso, intendedRoom: null, voice: '' },
          nagato: { state: 'completed', task: 'Old spec', say: '3h ago done', since: threeHoursAgo, heartbeat: threeHoursAgo, intendedRoom: null, voice: '' },
          itachi: { state: 'working', task: 'Reviewing APIs', say: '', since: nowIso, heartbeat: nowIso, intendedRoom: null, voice: '' },
          sasori: { state: 'idle', task: '', say: '', since: nowIso, heartbeat: nowIso, intendedRoom: null, voice: '' },
          deidara: { state: 'idle', task: '', say: '', since: nowIso, heartbeat: nowIso, intendedRoom: null, voice: '' },
          konan: { state: 'idle', task: '', say: '', since: nowIso, heartbeat: nowIso, intendedRoom: null, voice: '' },
          kisame: { state: 'idle', task: '', say: '', since: nowIso, heartbeat: nowIso, intendedRoom: null, voice: '' },
        },
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(SATORU, 'projects', 'test-proj', 'tasks.json'),
    JSON.stringify(
      {
        tasks: [
          { id: 't1', title: 'Audit endpoints', owner: 'itachi', status: 'in-progress', since: nowIso },
          { id: 't2', title: 'Fix flaky test', owner: 'deidara', status: 'blocked', since: nowIso },
        ],
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(SATORU, 'projects', 'test-proj', 'approvals.json'),
    JSON.stringify(
      {
        approvals: [
          { id: 'A-12345678', title: 'Deploy schema migration', risk: 'med', reason: 'Adds index', status: 'pending', createdAt: nowIso },
        ],
      },
      null,
      2
    )
  );
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-testid="agent-satoru"]')?.getAttribute('data-room');
    const i = document.querySelector('[data-testid="agent-itachi"]')?.getAttribute('data-room');
    const d = document.querySelector('[data-testid="agent-deidara"]')?.getAttribute('data-room');
    return s === 'approval' && i === 'workspace' && d === 'meeting';
  }, null, { timeout: 10000 });
  await page.screenshot({ path: path.join(PROOFS_DIR, '04-real-board.png') });
  const needsBarVisible = await page.locator('[data-testid="needs-you-bar"]').isVisible();
  assert.ok(needsBarVisible, 'Needs-You Bar must appear for pending approval + blocked task');

  // Verify Character Profile modal stacks above all walking characters & close button is clickable
  await page.locator('[data-testid="agent-satoru"]').click();
  await page.locator('[data-testid="character-profile-modal"]').waitFor({ state: 'visible', timeout: 5000 });
  const modalOnTop = await page.evaluate(() => {
    const modal = document.querySelector('[data-testid="character-profile-modal"]');
    const closeBtn = document.querySelector('[data-testid="close-character-profile"]');
    if (!modal || !closeBtn) return false;
    const cRect = closeBtn.getBoundingClientRect();
    const topAtClose = document.elementFromPoint(cRect.left + cRect.width / 2, cRect.top + cRect.height / 2);
    if (!topAtClose || !closeBtn.contains(topAtClose)) return false;
    const agentBtns = Array.from(document.querySelectorAll('[data-testid^="agent-"]'));
    for (const btn of agentBtns) {
      const r = btn.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (top && btn.contains(top)) return false;
    }
    return true;
  });
  assert.ok(modalOnTop, 'Character profile modal and close button must stack above all map characters');
  await page.locator('[data-testid="close-character-profile"]').click();
  await page.locator('[data-testid="character-profile-modal"]').waitFor({ state: 'detached', timeout: 5000 });
  console.log('[verify] PASS Step 11 & 12 Real board routing, Needs-You Bar, and character profile modal z-index/clickability');

  // D2. All-Models Token Usage & Model Switcher (API + Playwright UI)
  const testUsagePath = path.join(SATORU, 'projects', 'test-proj', 'usage.json');
  const seededUsage = {
    model: 'gemini-4-neon-high',
    contextTokens: 145000,
    contextWindow: 1000000,
    totalInputTokens: 210000,
    totalCacheReadTokens: 120000,
    totalCacheCreationTokens: 15000,
    totalOutputTokens: 18500,
    steps: 5,
    sessionId: 'sess-verify-models',
    updatedAt: nowIso,
    byModel: {
      'gemini-4-neon-high': {
        model: 'gemini-4-neon-high',
        contextTokens: 145000,
        contextWindow: 1000000,
        totalInputTokens: 150000,
        totalCacheReadTokens: 80000,
        totalCacheCreationTokens: 0,
        totalOutputTokens: 12000,
        steps: 3,
        lastUsedAt: nowIso,
      },
      'claude-sonnet-5-5-high': {
        model: 'claude-sonnet-5-5-high',
        contextTokens: 72000,
        contextWindow: 200000,
        totalInputTokens: 60000,
        totalCacheReadTokens: 40000,
        totalCacheCreationTokens: 15000,
        totalOutputTokens: 6500,
        steps: 2,
        lastUsedAt: nowIso,
      },
    },
  };
  fs.writeFileSync(testUsagePath, JSON.stringify(seededUsage, null, 2));

  const modelsRes = await fetch('http://localhost:4316/api/models');
  assert.equal(modelsRes.status, 200, 'GET /api/models must return HTTP 200');
  const modelsBody = await modelsRes.json();
  assert.ok(Array.isArray(modelsBody.models), 'GET /api/models must return models array');
  assert.ok(Array.isArray(modelsBody.quotaGroups), 'GET /api/models must return quotaGroups array');
  assert.ok(typeof modelsBody.fetchedAt === 'string' && modelsBody.fetchedAt.length > 0, 'GET /api/models must include fetchedAt');
  assert.equal(typeof modelsBody.available, 'boolean', 'GET /api/models must include boolean available');
  assert.ok(
    modelsBody.models.some((m) => m.id === 'gemini-4-neon-high'),
    'GET /api/models must merge session model gemini-4-neon-high from usage.json'
  );
  assert.ok(
    modelsBody.models.some((m) => m.id === 'claude-sonnet-5-5-high'),
    'GET /api/models must merge session model claude-sonnet-5-5-high from usage.json'
  );

  for (const badPayload of [{ model: 'gemini; rm -rf /' }, { model: '' }, { model: 'claude | whoami' }]) {
    const badRes = await fetch('http://localhost:4316/api/models/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(badPayload),
    });
    assert.equal(
      badRes.status,
      400,
      `POST /api/models/switch must reject invalid payload ${JSON.stringify(badPayload)} with HTTP 400`
    );
  }

  const switchApiRes = await fetch('http://localhost:4316/api/models/switch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'claude-sonnet-5-5-high' }),
  });
  assert.equal(switchApiRes.status, 200, 'POST /api/models/switch with valid model ID must return HTTP 200');
  const switchApiBody = await switchApiRes.json();
  assert.equal(switchApiBody.ok, true);
  assert.equal(switchApiBody.model, 'claude-sonnet-5-5-high');
  assert.equal(switchApiBody.command, '/model claude-sonnet-5-5-high');
  assert.ok(
    switchApiBody.terminalBridge && typeof switchApiBody.terminalBridge.injected === 'boolean',
    'POST /api/models/switch must return terminalBridge status'
  );

  // Playwright UI checks for TokenUsageBar & Model Switcher while test-proj is active
  await page.reload({ waitUntil: 'networkidle' });
  const tokenBar = page.locator('[data-testid="token-usage-bar"]');
  await tokenBar.waitFor({ state: 'visible', timeout: 5000 });
  const triggerText = await page.locator('[data-testid="token-usage-trigger"]').innerText();
  assert.ok(
    triggerText.includes('145k/1M') &&
      triggerText.includes('All 363.5k') &&
      !triggerText.includes('Tokens —'),
    `Token usage trigger must display live context & all-tokens text, got: ${JSON.stringify(triggerText)}`
  );

  await page.locator('[data-testid="token-usage-trigger"]').click();
  const tokenPanel = page.locator('[data-testid="token-usage-panel"]');
  await tokenPanel.waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('[data-testid="token-tab-usage"]').waitFor({ state: 'visible', timeout: 5000 });
  const usagePanelText = await tokenPanel.innerText();
  assert.ok(
    usagePanelText.includes('gemini-4-neon-high') && usagePanelText.includes('claude-sonnet-5-5-high'),
    `All Models Usage tab must display both session models, got:\n${usagePanelText}`
  );

  await page.locator('[data-testid="token-tab-switch"]').click();
  await tokenPanel.getByRole('button', { name: 'Switch', exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });
  const switchPanelText = await tokenPanel.innerText();
  assert.ok(
    switchPanelText.includes('gemini-4-neon-high') && switchPanelText.includes('claude-sonnet-5-5-high'),
    `Switch Model tab must list session/available models, got:\n${switchPanelText}`
  );

  await tokenPanel.getByRole('button', { name: 'Switch', exact: true }).first().click();
  const switchStatusBanner = page.locator('[data-testid="model-switch-status"]');
  await switchStatusBanner.waitFor({ state: 'visible', timeout: 5000 });
  const switchStatusText = (await switchStatusBanner.innerText()).trim();
  assert.ok(
    switchStatusText.length > 0 &&
      !/failed|error/i.test(switchStatusText) &&
      (switchStatusText.includes('/model') || /terminal|cli|sent/i.test(switchStatusText)),
    `Model switch status banner must show honest feedback, got: ${JSON.stringify(switchStatusText)}`
  );

  await page.keyboard.press('Escape');
  await tokenPanel.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(
    pageErrors.length,
    0,
    `Expected zero browser console/page errors after TokenUsageBar checks, got: ${JSON.stringify(pageErrors)}`
  );
  console.log('[verify] PASS All-Models Token Usage & Model Switcher (API + Playwright UI)');

  // E. Step 14 Timeline identical-timestamp paging across two days
  const today = new Date();
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const f1 = path.join(SATORU, 'events', `${localDateKey(today)}.ndjson`);
  const f2 = path.join(SATORU, 'events', `${localDateKey(yesterday)}.ndjson`);
  const sharedTs = new Date(today.getTime() - 60000).toISOString();
  fs.writeFileSync(
    f1,
    [
      JSON.stringify({ ts: today.toISOString(), agent: 'satoru', type: 'prompt', project: 'test-proj', payload: { n: 1 } }),
      JSON.stringify({ ts: sharedTs, agent: 'itachi', type: 'spawn', project: 'test-proj', payload: { n: 2 } }),
      JSON.stringify({ ts: sharedTs, agent: 'sasori', type: 'spawn', project: 'test-proj', payload: { n: 3 } }),
    ].join('\n') + '\n'
  );
  fs.writeFileSync(
    f2,
    [
      JSON.stringify({ ts: yesterday.toISOString(), agent: 'kisame', type: 'command', project: 'test-proj', payload: { n: 4 } }),
    ].join('\n') + '\n'
  );
  const p1 = await fetch('http://localhost:4316/api/events/recent?limit=2').then((r) => r.json());
  assert.equal(p1.events.length, 2);
  assert.ok(p1.nextCursor, 'Page 1 must emit cursor right on identical-timestamp boundary');
  const p2 = await fetch(`http://localhost:4316/api/events/recent?limit=2&cursor=${encodeURIComponent(p1.nextCursor)}`).then((r) => r.json());
  assert.equal(p2.events.length, 2, 'Page 2 must return remaining 2 events without dropping identical ts');
  const seenIds = [...p1.events, ...p2.events].map((e) => e.payload.n);
  assert.equal(seenIds.length, 4, 'All 4 events returned across pages');
  assert.equal(new Set(seenIds).size, 4, 'Zero duplicate or lost events across identical-timestamp boundary');
  assert.deepEqual([...seenIds].sort(), [1, 2, 3, 4], 'Exact set [1,2,3,4] returned across 2 days & tie boundary');
  console.log('[verify] PASS Step 14 Timeline cursor paging across 2 days & identical timestamp boundary');

  // F. Step 12 Plan Conflict Guard (409), Approval -> Tasks Seeding, Idempotency & Sprint Archiving
  const testProjDir = path.join(SATORU, 'projects', 'test-proj');
  const testPlanPath = path.join(testProjDir, 'plan.json');
  const testTasksPath = path.join(testProjDir, 'tasks.json');

  fs.writeFileSync(
    testPlanPath,
    JSON.stringify(
      {
        title: 'Auth hardening',
        goal: 'Tighten API token checks',
        status: 'pending',
        tasks: [
          { id: 'pt-1', title: 'Update middleware', owner: 'itachi', files: ['server/src/auth.ts'] },
          { id: 'pt-2', title: 'Add logging', owner: 'kisame', files: ['server/src/auth.ts'] },
        ],
      },
      null,
      2
    )
  );
  const conflictRes = await fetch('http://localhost:4316/api/plan/decision', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: 'test-proj', decision: 'approved' }),
  });
  assert.equal(conflictRes.status, 409, 'Overlapping plan task files must return 409 Conflict');

  fs.writeFileSync(
    testPlanPath,
    JSON.stringify(
      {
        title: 'Auth hardening',
        goal: 'Tighten API token checks',
        status: 'pending',
        tasks: [
          { id: 'pt-1', title: 'Update middleware', owner: 'itachi', files: ['server/src/auth.ts'] },
          { id: 'pt-2', title: 'Add logging', owner: 'kisame', files: ['server/src/audit.ts'] },
        ],
      },
      null,
      2
    )
  );
  const approvePlanRes = await fetch('http://localhost:4316/api/plan/decision', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: 'test-proj', decision: 'approved' }),
  });
  assert.equal(approvePlanRes.status, 200, 'Non-overlapping plan approval must succeed');
  const approvePlanBody = await approvePlanRes.json();
  const firstDecidedAt = approvePlanBody.plan?.decidedAt;
  assert.ok(firstDecidedAt, 'Approved plan must record decidedAt');
  const seededTasks = JSON.parse(fs.readFileSync(testTasksPath, 'utf8'));
  assert.ok(seededTasks.tasks.some((t) => t.id === 'pt-1' && t.status === 'planned'), 'Plan approval must seed planned tasks');

  // F.a Duplicate approval idempotency
  const markPt1Res = await fetch('http://localhost:4316/api/tasks/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: 'test-proj', id: 'pt-1', status: 'in-progress' }),
  });
  assert.equal(markPt1Res.status, 200, 'Marking pt-1 in-progress must succeed');
  await new Promise((r) => setTimeout(r, 15));
  const dupApproveRes = await fetch('http://localhost:4316/api/plan/decision', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: 'test-proj', decision: 'approved' }),
  });
  assert.equal(dupApproveRes.status, 200, 'Duplicate plan approval must return HTTP 200');
  const dupApproveBody = await dupApproveRes.json();
  assert.equal(dupApproveBody.plan?.decidedAt, firstDecidedAt, 'Duplicate approval must preserve original decidedAt');
  const afterDupTasks = JSON.parse(fs.readFileSync(testTasksPath, 'utf8'));
  const pt1Matches = afterDupTasks.tasks.filter((t) => t.id === 'pt-1');
  assert.equal(pt1Matches.length, 1, 'Duplicate approval must not create duplicate pt-1 entries');
  assert.equal(pt1Matches[0].status, 'in-progress', 'Duplicate approval must not reset pt-1 back to planned');

  // F.b ID reuse & archiving across sprints
  const donePt1Res = await fetch('http://localhost:4316/api/tasks/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: 'test-proj', id: 'pt-1', status: 'done', verified: true }),
  });
  assert.equal(donePt1Res.status, 200, 'Marking pt-1 done must succeed');
  const donePt2Res = await fetch('http://localhost:4316/api/tasks/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: 'test-proj', id: 'pt-2', status: 'done', verified: true }),
  });
  assert.equal(donePt2Res.status, 200, 'Marking pt-2 done must succeed');

  fs.writeFileSync(
    testPlanPath,
    JSON.stringify(
      {
        title: 'Auth hardening v2',
        scope: 'Second sprint reusing task IDs',
        risks: [],
        status: 'awaiting-approval',
        tasks: [
          { id: 'pt-1', title: 'Update middleware v2', owner: 'itachi', files: ['server/src/auth-v2.ts'] },
          { id: 'pt-2', title: 'Add logging v2', owner: 'kisame', files: ['server/src/audit-v2.ts'] },
        ],
      },
      null,
      2
    )
  );
  const approveSprint2Res = await fetch('http://localhost:4316/api/plan/decision', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: 'test-proj', decision: 'approved' }),
  });
  assert.equal(approveSprint2Res.status, 200, 'Second sprint plan approval must succeed');
  const sprint2Tasks = JSON.parse(fs.readFileSync(testTasksPath, 'utf8'));
  assert.ok(
    sprint2Tasks.tasks.some((t) => t.id === 't1' && t.status === 'in-progress'),
    'Existing active t1 must remain preserved across sprint approval'
  );
  assert.ok(
    sprint2Tasks.tasks.some((t) => t.id === 't2' && t.status === 'blocked'),
    'Existing active t2 must remain preserved across sprint approval'
  );
  const freshPt1 = sprint2Tasks.tasks.find((t) => t.id === 'pt-1');
  const freshPt2 = sprint2Tasks.tasks.find((t) => t.id === 'pt-2');
  assert.equal(freshPt1?.status, 'planned', 'Reused pt-1 must be freshly seeded as planned');
  assert.equal(freshPt1?.verified, false, 'Reused pt-1 must have verified: false');
  assert.equal(freshPt1?.title, 'Update middleware v2', 'Reused pt-1 must have the new sprint title');
  assert.equal(freshPt2?.status, 'planned', 'Reused pt-2 must be freshly seeded as planned');
  assert.equal(freshPt2?.verified, false, 'Reused pt-2 must have verified: false');
  assert.equal(freshPt2?.title, 'Add logging v2', 'Reused pt-2 must have the new sprint title');
  assert.ok(Array.isArray(sprint2Tasks.archived) && sprint2Tasks.archived.length === 1, 'Completed sprint tasks must be archived');
  const archivedSprint = sprint2Tasks.archived[0];
  assert.ok(
    archivedSprint.tasks.some((t) => t.id === 'pt-1' && t.status === 'done' && t.verified === true && t.title === 'Update middleware'),
    'Archived sprint must hold prior done pt-1'
  );
  assert.ok(
    archivedSprint.tasks.some((t) => t.id === 'pt-2' && t.status === 'done' && t.verified === true && t.title === 'Add logging'),
    'Archived sprint must hold prior done pt-2'
  );

  // F.c Archive preservation on POST /api/tasks/update
  const updateFreshPt1Res = await fetch('http://localhost:4316/api/tasks/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: 'test-proj', id: 'pt-1', status: 'in-progress' }),
  });
  assert.equal(updateFreshPt1Res.status, 200, 'Updating newly seeded pt-1 to in-progress must succeed');
  const afterArchiveUpdate = JSON.parse(fs.readFileSync(testTasksPath, 'utf8'));
  assert.equal(
    afterArchiveUpdate.tasks.find((t) => t.id === 'pt-1')?.status,
    'in-progress',
    'Newly seeded pt-1 must transition to in-progress'
  );
  assert.deepEqual(
    afterArchiveUpdate.archived,
    sprint2Tasks.archived,
    'POST /api/tasks/update must preserve archived sprints intact'
  );
  console.log('[verify] PASS Step 12 Plan 409 conflict guard, seeding, duplicate idempotency, sprint archiving & archive preservation');

  // G. Step 13 Project Create (201 + 409 duplicate) & Attach
  const tempProjectsBase = path.join(os.tmpdir(), `akustika-projects-test-${Date.now()}`);
  fs.mkdirSync(tempProjectsBase, { recursive: true });
  const existingExternalDir = path.join(tempProjectsBase, 'existing-repo');
  fs.mkdirSync(existingExternalDir, { recursive: true });

  const createRes1 = await fetch('http://localhost:4316/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Alpha Ops', baseDir: tempProjectsBase }),
  });
  assert.equal(createRes1.status, 201, 'New project create must return 201');
  const createResDup = await fetch('http://localhost:4316/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Alpha Ops', baseDir: tempProjectsBase }),
  });
  assert.equal(createResDup.status, 409, 'Duplicate folder create must return 409');
  const attachRes = await fetch('http://localhost:4316/api/projects/attach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: existingExternalDir }),
  });
  assert.equal(attachRes.status, 200, 'Attach existing folder must return 200');
  fs.rmSync(path.join(SATORU, 'projects', 'alpha-ops'), { recursive: true, force: true });
  fs.rmSync(path.join(SATORU, 'projects', 'existing-repo'), { recursive: true, force: true });
  try {
    fs.rmSync(tempProjectsBase, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {}
  console.log('[verify] PASS Step 13 Project create (201/409) & attach');

  console.log('[verify] ALL CHECKS PASSED!');
} finally {
  if (browser) await browser.close().catch(() => {});
  if (daemonProc) spawnSync('taskkill', ['/PID', String(daemonProc.pid), '/T', '/F'], { stdio: 'ignore' });
  if (webProc) spawnSync('taskkill', ['/PID', String(webProc.pid), '/T', '/F'], { stdio: 'ignore' });
  for (const dir of [demoProjDir, path.join(SATORU, 'projects', 'test-proj')]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {}
  }
  for (const file of [subTranscript, parentTranscript]) {
    try {
      fs.rmSync(file, { force: true });
    } catch {}
  }
  fs.writeFileSync(path.join(SATORU, 'config.json'), origConfig);
  fs.writeFileSync(path.join(SATORU, 'registry.json'), origRegistry);
  if (origTodayEvents !== null) fs.writeFileSync(todayEventsPath, origTodayEvents);
  else fs.rmSync(todayEventsPath, { force: true });
  if (origYesterdayEvents !== null) fs.writeFileSync(yesterdayEventsPath, origYesterdayEvents);
  else fs.rmSync(yesterdayEventsPath, { force: true });
  if (origSessionMap !== null) fs.writeFileSync(sessionMapPath, origSessionMap);
  else fs.rmSync(sessionMapPath, { force: true });
  if (origSpawnQueue !== null) fs.writeFileSync(spawnQueuePath, origSpawnQueue);
  else fs.rmSync(spawnQueuePath, { force: true });
  if (origAgentSessions !== null) fs.writeFileSync(agentSessionsPath, origAgentSessions);
  else fs.rmSync(agentSessionsPath, { force: true });
}
