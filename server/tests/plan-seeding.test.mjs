import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lockedUpdateJson, readJson, seedTasksFromPlan, writeJson } from '../src/lib.ts';

function makePlan(overrides = {}) {
  return {
    status: 'approved',
    title: 'Sprint Plan',
    scope: 'Test scope',
    risks: [],
    tasks: [],
    ...overrides,
  };
}

// 1. Clean initial state: seeding into { tasks: [] }
{
  const nowIso = '2026-04-01T10:00:00.000Z';
  const plan = makePlan({
    title: 'Sprint 1',
    tasks: [
      { id: 't1', title: 'Setup API', owner: 'kisame', files: ['server/src/api.ts'] },
      { id: 't2', title: 'Build UI', owner: 'sasori', files: ['web/src/App.tsx'] },
    ],
  });

  const next = seedTasksFromPlan({ tasks: [] }, plan, nowIso);

  assert.equal('archived' in next, false, 'Clean seeding must not add an empty archived property');
  assert.equal(next.archived, undefined);
  assert.deepEqual(next.tasks, [
    {
      id: 't1',
      title: 'Setup API',
      owner: 'kisame',
      status: 'planned',
      files: ['server/src/api.ts'],
      since: nowIso,
      verified: false,
    },
    {
      id: 't2',
      title: 'Build UI',
      owner: 'sasori',
      status: 'planned',
      files: ['web/src/App.tsx'],
      since: nowIso,
      verified: false,
    },
  ]);
  console.log('PASS [1]: Clean initial state seeding');
}

// 2. Completed-sprint task-ID reuse
{
  const priorSince = '2026-04-01T10:00:00.000Z';
  const nextSince = '2026-04-02T12:00:00.000Z';
  const priorDoneTasks = [
    { id: 't1', title: 'Old T1', owner: 'kisame', status: 'done', files: ['a.ts'], since: priorSince, verified: true },
    { id: 't2', title: 'Old T2', owner: 'sasori', status: 'done', files: ['b.ts'], since: priorSince, verified: true },
    { id: 't3', title: 'Old T3', owner: 'deidara', status: 'done', files: ['c.ts'], since: priorSince, verified: true },
    { id: 't4', title: 'Old T4', owner: 'konan', status: 'done', files: ['d.ts'], since: priorSince, verified: true },
  ];
  const newPlan = makePlan({
    title: 'Sprint 2 Reuse',
    tasks: [
      { id: 't1', title: 'New T1', owner: 'itachi', files: ['server/src/new1.ts'] },
      { id: 't2', title: 'New T2', owner: 'deidara', files: ['server/tests/new2.test.mjs'] },
    ],
  });

  const next = seedTasksFromPlan({ tasks: priorDoneTasks }, newPlan, nextSince);

  assert.equal(next.tasks.length, 2, 'Only newly seeded tasks should be active after archiving all done tasks');
  assert.deepEqual(next.tasks, [
    {
      id: 't1',
      title: 'New T1',
      owner: 'itachi',
      status: 'planned',
      files: ['server/src/new1.ts'],
      since: nextSince,
      verified: false,
    },
    {
      id: 't2',
      title: 'New T2',
      owner: 'deidara',
      status: 'planned',
      files: ['server/tests/new2.test.mjs'],
      since: nextSince,
      verified: false,
    },
  ]);
  assert.ok(Array.isArray(next.archived), 'archived must be an array');
  assert.equal(next.archived.length, 1);
  assert.equal(next.archived[0].archivedAt, nextSince);
  assert.equal(next.archived[0].planTitle, 'Sprint 2 Reuse');
  assert.deepEqual(next.archived[0].tasks, priorDoneTasks);
  console.log('PASS [2]: Completed-sprint task-ID reuse & archiving');
}

// 3. Mixed active + done tasks (Section F compatibility)
{
  const oldIso = '2026-04-01T09:00:00.000Z';
  const nowIso = '2026-04-02T14:00:00.000Z';
  const activeInProgress = { id: 't1', title: 'Audit endpoints', owner: 'itachi', status: 'in-progress', since: oldIso };
  const activeBlocked = { id: 't2', title: 'Fix flaky test', owner: 'deidara', status: 'blocked', since: oldIso };
  const doneTask = { id: 't3', title: 'Prior shipped task', owner: 'kisame', status: 'done', since: oldIso, verified: true };

  const plan = makePlan({
    title: 'Mixed Follow-up',
    tasks: [
      { id: 'pt-1', title: 'Update middleware', owner: 'itachi', files: ['server/src/auth.ts'] },
      { id: 'pt-2', title: 'Add logging', owner: 'kisame', files: ['server/src/audit.ts'] },
    ],
  });

  const next = seedTasksFromPlan({ tasks: [activeInProgress, activeBlocked, doneTask] }, plan, nowIso);

  assert.equal(next.tasks.length, 4);
  assert.deepEqual(next.tasks[0], activeInProgress);
  assert.deepEqual(next.tasks[1], activeBlocked);
  assert.deepEqual(next.tasks[2], {
    id: 'pt-1',
    title: 'Update middleware',
    owner: 'itachi',
    status: 'planned',
    files: ['server/src/auth.ts'],
    since: nowIso,
    verified: false,
  });
  assert.deepEqual(next.tasks[3], {
    id: 'pt-2',
    title: 'Add logging',
    owner: 'kisame',
    status: 'planned',
    files: ['server/src/audit.ts'],
    since: nowIso,
    verified: false,
  });
  assert.equal(next.archived?.length, 1);
  assert.deepEqual(next.archived?.[0].tasks, [doneTask]);
  console.log('PASS [3]: Mixed active + done tasks archiving');
}

// 4. Active ID collision protection (in-progress, review, blocked, planned)
{
  const oldIso = '2026-04-01T08:00:00.000Z';
  const nowIso = '2026-04-02T15:00:00.000Z';
  const existingActive = [
    { id: 'c1', title: 'Active In Progress', owner: 'kisame', status: 'in-progress', since: oldIso, verified: false },
    { id: 'c2', title: 'Active Review', owner: 'itachi', status: 'review', since: oldIso, verified: false },
    { id: 'c3', title: 'Active Blocked', owner: 'deidara', status: 'blocked', since: oldIso, verified: false },
    { id: 'c4', title: 'Active Planned', owner: 'sasori', status: 'planned', since: oldIso, verified: false },
  ];
  const collidingPlan = makePlan({
    title: 'Collision Plan',
    tasks: [
      { id: 'c1', title: 'Overwrite c1', owner: 'nagato', files: ['x1.ts'] },
      { id: 'c2', title: 'Overwrite c2', owner: 'nagato', files: ['x2.ts'] },
      { id: 'c3', title: 'Overwrite c3', owner: 'nagato', files: ['x3.ts'] },
      { id: 'c4', title: 'Overwrite c4', owner: 'nagato', files: ['x4.ts'] },
      { id: 'c5', title: 'Fresh non-colliding task', owner: 'konan', files: ['x5.ts'] },
    ],
  });

  const next = seedTasksFromPlan({ tasks: existingActive }, collidingPlan, nowIso);

  assert.equal('archived' in next, false);
  assert.equal(next.tasks.length, 5);
  assert.deepEqual(next.tasks.slice(0, 4), existingActive, 'Existing non-done tasks must not be wiped or reset');
  assert.deepEqual(next.tasks[4], {
    id: 'c5',
    title: 'Fresh non-colliding task',
    owner: 'konan',
    status: 'planned',
    files: ['x5.ts'],
    since: nowIso,
    verified: false,
  });
  console.log('PASS [4]: Active ID collision protection across all non-done statuses');
}

// 5. Multi-sprint sequential archiving
{
  const s1Iso = '2026-04-01T10:00:00.000Z';
  const s2Iso = '2026-04-02T10:00:00.000Z';
  const s3Iso = '2026-04-03T10:00:00.000Z';

  let state = seedTasksFromPlan(
    { tasks: [] },
    makePlan({
      title: 'Sprint Alpha',
      tasks: [{ id: 't1', title: 'Alpha task', owner: 'kisame', files: ['alpha.ts'] }],
    }),
    s1Iso
  );
  // Complete sprint 1
  state = {
    ...state,
    tasks: state.tasks.map((t) => ({ ...t, status: 'done', verified: true })),
  };

  // Seed sprint 2
  state = seedTasksFromPlan(
    state,
    makePlan({
      title: 'Sprint Beta',
      tasks: [{ id: 't1', title: 'Beta task', owner: 'sasori', files: ['beta.ts'] }],
    }),
    s2Iso
  );
  assert.equal(state.archived?.length, 1);
  assert.equal(state.archived?.[0].planTitle, 'Sprint Beta');
  assert.equal(state.archived?.[0].tasks[0].title, 'Alpha task');

  // Complete sprint 2
  state = {
    ...state,
    tasks: state.tasks.map((t) => ({ ...t, status: 'done', verified: true })),
  };

  // Seed sprint 3
  state = seedTasksFromPlan(
    state,
    makePlan({
      title: 'Sprint Gamma',
      tasks: [{ id: 't1', title: 'Gamma task', owner: 'deidara', files: ['gamma.ts'] }],
    }),
    s3Iso
  );

  assert.equal(state.archived?.length, 2, 'Archived sprints must accumulate in chronological order');
  assert.equal(state.archived?.[0].archivedAt, s2Iso);
  assert.equal(state.archived?.[0].planTitle, 'Sprint Beta');
  assert.equal(state.archived?.[0].tasks[0].title, 'Alpha task');
  assert.equal(state.archived?.[1].archivedAt, s3Iso);
  assert.equal(state.archived?.[1].planTitle, 'Sprint Gamma');
  assert.equal(state.archived?.[1].tasks[0].title, 'Beta task');
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].title, 'Gamma task');
  assert.equal(state.tasks[0].status, 'planned');
  assert.equal(state.tasks[0].verified, false);
  console.log('PASS [5]: Multi-sprint sequential archiving preserves order');
}

// 6. Direct idempotency (calling seedTasksFromPlan twice with the same plan)
{
  const t0 = '2026-04-04T09:00:00.000Z';
  const t1 = '2026-04-04T09:05:00.000Z';
  const t2 = '2026-04-04T09:10:00.000Z';
  const plan = makePlan({
    title: 'Idempotent Sprint',
    tasks: [
      { id: 'p1', title: 'Task 1', owner: 'kisame', files: ['f1.ts'] },
      { id: 'p2', title: 'Task 2', owner: 'sasori', files: ['f2.ts'] },
    ],
  });

  // Start with a prior archived entry to ensure existing archive is preserved without duplicating
  const initial = {
    tasks: [{ id: 'old-1', title: 'Prior done', owner: 'konan', status: 'done', since: t0, verified: true }],
  };

  const first = seedTasksFromPlan(initial, plan, t1);
  // Simulate work starting on p1 before a duplicate seed call
  const mutated = {
    ...first,
    tasks: first.tasks.map((t) => (t.id === 'p1' ? { ...t, status: 'in-progress', since: '2026-04-04T09:06:00.000Z' } : t)),
  };

  const second = seedTasksFromPlan(mutated, plan, t2);

  assert.equal(second.tasks.length, 2, 'No duplicate tasks should be created on repeat seeding');
  assert.deepEqual(second.tasks, mutated.tasks, 'Task state and timestamps must not be reset');
  assert.equal(second.archived?.length, 1, 'No extra archive entry should be appended');
  assert.deepEqual(second.archived, first.archived, 'Existing archive entries must stay intact');
  console.log('PASS [6]: Direct idempotency of seedTasksFromPlan');
}

// 7. Atomic persistence + archive retention on task updates via lockedUpdateJson
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'satoru-plan-seeding-test-'));
  try {
    const tasksPath = path.join(tmpDir, 'tasks.json');
    const priorDone = [
      { id: 't1', title: 'Shipped 1', owner: 'kisame', status: 'done', since: '2026-04-01T00:00:00.000Z', verified: true },
      { id: 't2', title: 'Shipped 2', owner: 'sasori', status: 'done', since: '2026-04-01T00:00:00.000Z', verified: true },
    ];
    writeJson(tasksPath, { tasks: priorDone });

    const seedIso = '2026-04-05T10:00:00.000Z';
    const nextPlan = makePlan({
      title: 'Atomic Persistence Sprint',
      tasks: [
        { id: 't1', title: 'Next 1', owner: 'itachi', files: ['server/src/x.ts'] },
        { id: 't2', title: 'Next 2', owner: 'deidara', files: ['server/tests/x.test.mjs'] },
      ],
    });

    lockedUpdateJson(tasksPath, { tasks: [] }, (cur) => seedTasksFromPlan(cur, nextPlan, seedIso));

    const updateIso = '2026-04-05T10:30:00.000Z';
    lockedUpdateJson(tasksPath, { tasks: [] }, (cur) => ({
      ...cur,
      tasks: (cur.tasks || []).map((t) =>
        t.id === 't1' ? { ...t, status: 'in-progress', since: updateIso } : t
      ),
    }));

    const onDisk = readJson(tasksPath, { tasks: [] });
    assert.equal(onDisk.tasks.length, 2);
    assert.equal(onDisk.tasks[0].id, 't1');
    assert.equal(onDisk.tasks[0].status, 'in-progress');
    assert.equal(onDisk.tasks[0].since, updateIso);
    assert.equal(onDisk.tasks[1].id, 't2');
    assert.equal(onDisk.tasks[1].status, 'planned');
    assert.ok(Array.isArray(onDisk.archived), 'archived must persist on disk after task update');
    assert.equal(onDisk.archived.length, 1);
    assert.equal(onDisk.archived[0].archivedAt, seedIso);
    assert.equal(onDisk.archived[0].planTitle, 'Atomic Persistence Sprint');
    assert.deepEqual(onDisk.archived[0].tasks, priorDone);
    console.log('PASS [7]: Atomic persistence & archive retention on task update');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log('ALL PLAN SEEDING TESTS PASSED (7/7)');
