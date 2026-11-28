import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { lockedUpdateJson, readJson, writeJson } from '../src/lib.ts';

const __filename = fileURLToPath(import.meta.url);

if (!isMainThread) {
  const { file, iterations } = workerData;
  for (let i = 0; i < iterations; i += 1) {
    lockedUpdateJson(file, { count: 0 }, (cur) => ({ count: (cur.count || 0) + 1 }));
    // Verify file parses cleanly on every read
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof parsed.count !== 'number') throw new Error('Invalid parsed state');
  }
} else {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'satoru-lock-test-'));
  const target = path.join(tmpDir, 'counter.json');
  writeJson(target, { count: 0 });

  const workers = [];
  const totalWorkers = 10;
  const perWorker = 20; // 10 * 20 = 200 concurrent increments!

  let parseErrors = 0;
  const poller = setInterval(() => {
    try {
      const raw = fs.readFileSync(target, 'utf8');
      JSON.parse(raw);
    } catch (err) {
      if (err?.code !== 'EPERM' && err?.code !== 'EBUSY' && err?.code !== 'ENOENT') {
        parseErrors += 1;
      }
    }
  }, 5);

  for (let w = 0; w < totalWorkers; w += 1) {
    workers.push(
      new Promise((resolve, reject) => {
        const worker = new Worker(__filename, {
          workerData: { file: target, iterations: perWorker },
          execArgv: process.execArgv,
        });
        worker.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Worker exited ${code}`))));
        worker.on('error', reject);
      })
    );
  }

  await Promise.all(workers);
  clearInterval(poller);

  const finalState = readJson(target, { count: -1 });
  assert.equal(finalState.count, 200, `Expected count 200, got ${finalState.count}`);
  assert.equal(parseErrors, 0, `Expected 0 torn JSON parses, saw ${parseErrors}`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`PASS: 200 concurrent lockedUpdateJson increments -> count=${finalState.count}, parseErrors=${parseErrors}`);
}
