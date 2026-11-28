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

let daemonProc = null;
let webProc = null;
let browser = null;

try {
  // --- PART 1: Step 9 Hooks Proof ---
  console.log('[verify] 1. Testing hooks/telemetry.mjs...');
  const demoProjDir = path.join(os.tmpdir(), 'hikayatsuki-test-proj');
  fs.mkdirSync(demoProjDir, { recursive: true });
  fs.writeFileSync(
    path.join(SATORU, 'registry.json'),
    JSON.stringify({ projects: [{ slug: 'test-proj', name: 'Test Proj', path: demoProjDir }] }, null, 2)
  );
  fs.writeFileSync(path.join(SATORU, 'config.json'), JSON.stringify({ activeProject: 'test-proj' }, null, 2));

  const subTranscript = path.join(os.tmpdir(), 'subagent-itachi.jsonl');
  fs.writeFileSync(
    subTranscript,
    JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Reviewed auth architecture; zero race conditions remain.' }] },
    }) + '\n'
  );

  const parentTranscript = path.join(os.tmpdir(), 'parent-satoru.jsonl');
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
  const pOut = pipeAgyHook('prompt', {
    conversationId: 'conv-agy-1',
    workspacePaths: [demoProjDir],
    lastUserInput: 'Review backend API with two specialists',
    hookEventName: 'PreInvocation',
  });
  assert.deepEqual(pOut, {});
  const spawnOut = pipeAgyHook('spawn', {
    conversationId: 'conv-agy-1',
    workspacePaths: [demoProjDir],
    hookEventName: 'PreToolUse',
    toolCall: {
      name: 'invoke_subagent',
      args: { TypeName: 'research', Role: 'deidara - QA Verifier', Prompt: 'Check unit coverage' },
    },
  });
  assert.deepEqual(spawnOut, { decision: 'allow' });
  agentsState = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'agents.json'), 'utf8'));
  assert.equal(agentsState.agents.deidara.state, 'working', 'Antigravity invoke_subagent Role match sets agent working');
  const stopOut = pipeAgyHook('idle', {
    conversationId: 'conv-agy-1',
    workspacePaths: [demoProjDir],
    transcriptPath: agyTranscript,
    fullyIdle: true,
    hookEventName: 'Stop',
  });
  assert.deepEqual(stopOut, {});
  agentsState = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'agents.json'), 'utf8'));
  assert.equal(agentsState.agents.deidara.state, 'completed', 'Antigravity Stop with fullyIdle=true completes spawned specialist');
  assert.equal(agentsState.agents.konan.intendedRoom, 'server', 'Antigravity PLANNER_RESPONSE directive routes agent');
  fs.rmSync(agyTranscript, { force: true });
  console.log('[verify] PASS Antigravity Pro hooks (--agy stdout JSON, invoke_subagent Role match, PLANNER_RESPONSE, fullyIdle)');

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

  // --- PART 3: Playwright Live UI Verification ---
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  // A. Shell & Office + Step 6 Terminal scrollback across reload
  await page.goto('http://localhost:4316', { waitUntil: 'networkidle' });
  const title = await page.title();
  assert.equal(title, 'Hikayatsuki Mission Control');
  assert.equal(await page.locator('[data-testid="launch-agy"]').count(), 1, 'Launch Antigravity button must exist');
  assert.equal(pageErrors.length, 0, `Expected zero browser console/page errors, got: ${JSON.stringify(pageErrors)}`);
  await page.screenshot({ path: path.join(PROOFS_DIR, '01-shell.png') });

  // Type echo hello into xterm and reload
  const xterm = page.locator('[data-testid="xterm-container"]');
  await xterm.click();
  await page.waitForTimeout(900);
  await page.keyboard.type('echo HIKAYATSUKI_HELLO');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(900);
  const termText = await page.locator('[data-testid="xterm-container"]').innerText();
  assert.ok(termText.includes('HIKAYATSUKI_HELLO'), 'Same PTY scrollback must survive reload');
  console.log('[verify] PASS Step 6 Embedded Terminal scrollback survived reload');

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
  console.log('[verify] PASS Step 11 & 12 Real board routing (satoru->approval, itachi->workspace, deidara->meeting) & Needs-You Bar');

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

  // F. Step 12 Plan Conflict Guard (409) & Approval -> Tasks Seeding
  fs.writeFileSync(
    path.join(SATORU, 'projects', 'test-proj', 'plan.json'),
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
    path.join(SATORU, 'projects', 'test-proj', 'plan.json'),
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
  const seededTasks = JSON.parse(fs.readFileSync(path.join(SATORU, 'projects', 'test-proj', 'tasks.json'), 'utf8'));
  assert.ok(seededTasks.tasks.some((t) => t.id === 'pt-1' && t.status === 'planned'), 'Plan approval must seed planned tasks');
  console.log('[verify] PASS Step 12 Plan 409 conflict guard & approval task seeding');

  // G. Step 13 Project Create (201 + 409 duplicate) & Attach
  const tempProjectsBase = path.join(os.tmpdir(), `hikayatsuki-projects-test-${Date.now()}`);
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

  // Cleanup temp files & restore clean .satoru
  fs.rmSync(demoProjDir, { recursive: true, force: true });
  fs.rmSync(path.join(SATORU, 'projects', 'test-proj'), { recursive: true, force: true });
  fs.rmSync(f1, { force: true });
  fs.rmSync(f2, { force: true });
  fs.rmSync(subTranscript, { force: true });
  fs.rmSync(parentTranscript, { force: true });
  console.log('[verify] ALL CHECKS PASSED!');
} finally {
  fs.writeFileSync(path.join(SATORU, 'config.json'), origConfig);
  fs.writeFileSync(path.join(SATORU, 'registry.json'), origRegistry);
  fs.rmSync(path.join(SATORU, 'spawn-queue.json'), { force: true });
  if (browser) await browser.close().catch(() => {});
  if (daemonProc) spawnSync('taskkill', ['/PID', String(daemonProc.pid), '/T', '/F'], { stdio: 'ignore' });
  if (webProc) spawnSync('taskkill', ['/PID', String(webProc.pid), '/T', '/F'], { stdio: 'ignore' });
}
