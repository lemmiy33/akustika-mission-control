import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  inferModelGroup,
  isValidModelId,
  parseAgyModelsOutput,
  parseAgyUsageJson,
} from '../src/lib.ts';
import { inferContextWindow, mergeTranscriptUsage, readTranscriptUsage } from '../../hooks/telemetry.mjs';

// 1. isValidModelId: accepts real model IDs and rejects empty, shell metacharacters, leading punctuation, >128 chars
{
  const validIds = [
    'gemini-4-neon-high',
    'claude-opus-5-5-high',
    'models/gemini-2.5-pro',
    'claude-sonnet-4[1m]',
    'gpt-5.2:latest',
    'gemini-2.5-flash(preview)',
    'a'.repeat(128),
  ];
  for (const id of validIds) {
    assert.equal(isValidModelId(id), true, `Expected valid model ID to be accepted: ${JSON.stringify(id)}`);
  }

  const invalidIds = [
    '',
    '   ',
    '\t\n',
    'gemini; rm -rf /',
    'gemini-4|cat /etc/passwd',
    'gemini-4&whoami',
    'gemini-4$(id)',
    'gemini-4`id`',
    'gemini-4\nwhoami',
    'gemini-4\r\nwhoami',
    'gemini 4 pro',
    '-gemini-4-neon-high',
    '.hidden-model',
    '/models/gemini-2.5-pro',
    '_leading-underscore',
    ':leading-colon',
    '[1m]claude',
    '(preview)gemini',
    'a'.repeat(129),
    null,
    undefined,
    12345,
  ];
  for (const id of invalidIds) {
    assert.equal(isValidModelId(id), false, `Expected invalid model ID to be rejected: ${JSON.stringify(id)}`);
  }

  console.log('PASS [1]: isValidModelId accepts real IDs and rejects invalid/injection inputs');
}

// 2. parseAgyModelsOutput: parses TSV, ignores header/blank/invalid lines, strips ANSI, dedupes, infers groups
{
  assert.deepEqual(parseAgyModelsOutput(''), []);
  assert.deepEqual(parseAgyModelsOutput('   \n\t\n'), []);
  assert.deepEqual(parseAgyModelsOutput(null), []);

  const rawOutput = [
    'Fetching available models...',
    '',
    '  \t  ',
    '\x1b[32mgemini-4-neon-high\x1b[0m\t\x1b[1mGemini 4 Neon (High)\x1b[0m',
    'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
    'gpt-5.2-codex\tGPT-5.2 Codex',
    'llama-4-maverick\tLlama 4 Maverick',
    'gemini-4-neon-high\tDuplicate Gemini Should Be Ignored',
    'models/gemini-2.5-pro\t',
    'not-a-tab-separated-line',
    'bad;rm -rf /\tInjection Line',
    '-leading-dash\tInvalid Leading Punctuation',
    'claude-sonnet-4[1m]\tClaude Sonnet 4 (1M)',
  ].join('\r\n');

  const parsed = parseAgyModelsOutput(rawOutput);
  assert.deepEqual(parsed, [
    {
      id: 'gemini-4-neon-high',
      label: 'Gemini 4 Neon (High)',
      group: 'Gemini Models',
      source: 'agy',
    },
    {
      id: 'claude-opus-5-5-high',
      label: 'Claude Opus 5.5 (High)',
      group: 'Claude and GPT models',
      source: 'agy',
    },
    {
      id: 'gpt-5.2-codex',
      label: 'GPT-5.2 Codex',
      group: 'Claude and GPT models',
      source: 'agy',
    },
    {
      id: 'llama-4-maverick',
      label: 'Llama 4 Maverick',
      group: 'Other',
      source: 'agy',
    },
    {
      id: 'models/gemini-2.5-pro',
      label: 'models/gemini-2.5-pro',
      group: 'Other',
      source: 'agy',
    },
    {
      id: 'claude-sonnet-4[1m]',
      label: 'Claude Sonnet 4 (1M)',
      group: 'Claude and GPT models',
      source: 'agy',
    },
  ]);

  assert.equal(inferModelGroup('gemini-3-flash'), 'Gemini Models');
  assert.equal(inferModelGroup('claude-sonnet-5-5-high'), 'Claude and GPT models');
  assert.equal(inferModelGroup('gpt-4.1'), 'Claude and GPT models');
  assert.equal(inferModelGroup('deepseek-r1'), 'Other');

  console.log('PASS [2]: parseAgyModelsOutput parses TSV, strips ANSI, dedupes, ignores junk, infers groups');
}

// 3. parseAgyUsageJson: valid JSON with leading log lines, clamping, disabled, reset_time/null, malformed returns null
{
  const usagePayload = {
    command: {
      name: 'usage',
      data: {
        description: 'Pro Plan Quota',
        groups: [
          {
            name: 'Gemini Models',
            description: 'Gemini 4 & 2.5 pool',
            buckets: [
              {
                id: 'gemini-5h',
                name: '5-hour window',
                description: 'Rolling 5h limit',
                window: '5h',
                remaining_fraction: 1.45,
                reset_time: '2026-12-11T15:00:00Z',
                disabled: false,
              },
              {
                id: 'gemini-weekly',
                name: 'Weekly window',
                window: '7d',
                remaining_fraction: -0.25,
                reset_time: null,
                disabled: true,
              },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              {
                id: 'claude-5h',
                name: '5-hour window',
                window: '5h',
                remaining_fraction: 0.62,
                reset_time: '   ',
              },
              {
                id: 'claude-nan',
                name: 'Fallback fraction',
                window: '24h',
                remaining_fraction: 'not-a-number',
                reset_time: '2026-12-12T00:00:00Z',
              },
            ],
          },
        ],
      },
    },
  };

  const withLeadingLogs = [
    '\x1b[36mChecking account session...\x1b[0m',
    'Fetching quota snapshot {preview} from upstream...',
    JSON.stringify(usagePayload, null, 2),
  ].join('\n');

  const parsed = parseAgyUsageJson(withLeadingLogs);
  assert.ok(parsed, 'Valid agy usage JSON with leading logs must parse');
  assert.equal(parsed.quotaDescription, 'Pro Plan Quota');
  assert.equal(parsed.quotaGroups.length, 2);

  assert.deepEqual(parsed.quotaGroups[0], {
    name: 'Gemini Models',
    description: 'Gemini 4 & 2.5 pool',
    buckets: [
      {
        id: 'gemini-5h',
        name: '5-hour window',
        description: 'Rolling 5h limit',
        window: '5h',
        remainingFraction: 1,
        resetTime: '2026-12-11T15:00:00Z',
        disabled: false,
      },
      {
        id: 'gemini-weekly',
        name: 'Weekly window',
        window: '7d',
        remainingFraction: 0,
        resetTime: null,
        disabled: true,
      },
    ],
  });

  assert.deepEqual(parsed.quotaGroups[1], {
    name: 'Claude and GPT models',
    buckets: [
      {
        id: 'claude-5h',
        name: '5-hour window',
        window: '5h',
        remainingFraction: 0.62,
        resetTime: null,
        disabled: false,
      },
      {
        id: 'claude-nan',
        name: 'Fallback fraction',
        window: '24h',
        remainingFraction: 0,
        resetTime: '2026-12-12T00:00:00Z',
        disabled: false,
      },
    ],
  });

  // Malformed / empty inputs return null cleanly
  assert.equal(parseAgyUsageJson(''), null);
  assert.equal(parseAgyUsageJson('   \n  '), null);
  assert.equal(parseAgyUsageJson('not json at all'), null);
  assert.equal(parseAgyUsageJson('{ broken json'), null);
  assert.equal(parseAgyUsageJson('[]'), null);
  assert.equal(parseAgyUsageJson('{"command": {}}'), null);
  assert.equal(parseAgyUsageJson('{"command": {"data": {"groups": "nope"}}}'), null);
  assert.equal(parseAgyUsageJson(null), null);

  console.log('PASS [3]: parseAgyUsageJson parses JSON with logs, clamps fractions, preserves disabled/reset_time, handles malformed');
}

// 4. readTranscriptUsage: Antigravity JSONL (PLANNER_RESPONSE) switching across 2+ models
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'satoru-token-usage-agy-'));
  try {
    const transcriptPath = path.join(tmpDir, 'agy-multi-model.jsonl');
    const ts1 = '2026-12-11T09:00:00.000Z';
    const ts2Ms = Date.parse('2026-12-11T09:05:00.000Z');
    const ts3 = '2026-12-11T09:10:00.000Z';
    const ts4 = '2026-12-11T09:12:00.000Z';

    const lines = [
      JSON.stringify({ type: 'SYSTEM_MESSAGE', content: 'Session started' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-high',
        input_tokens: 12000,
        cache_read_tokens: 8000,
        cache_creation_tokens: 1000,
        output_tokens: 1500,
        timestamp: ts1,
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-high',
        input_tokens: 18000,
        cache_read_tokens: 22000,
        cache_creation_tokens: 500,
        output_tokens: 2500,
        ts: ts2Ms,
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        model: 'claude-sonnet-5-5-high',
        input_tokens: 9000,
        cache_read_tokens: 31000,
        cache_creation_tokens: 4000,
        output_tokens: 3200,
        timestamp: ts3,
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        model: 'claude-sonnet-5-5-high',
        input_tokens: 11000,
        cache_read_tokens: 35000,
        cache_creation_tokens: 2000,
        output_tokens: 2800,
        timestamp: ts4,
      }),
    ];
    fs.writeFileSync(transcriptPath, lines.join('\n') + '\n', 'utf8');

    const usage = readTranscriptUsage(transcriptPath);
    assert.ok(usage, 'Antigravity multi-model transcript must return usage');
    assert.equal(usage.model, 'claude-sonnet-5-5-high');
    assert.equal(usage.contextTokens, 11000 + 35000 + 2000);
    assert.equal(usage.contextWindow, 200_000);
    assert.equal(usage.totalInputTokens, 12000 + 18000 + 9000 + 11000);
    assert.equal(usage.totalCacheReadTokens, 8000 + 22000 + 31000 + 35000);
    assert.equal(usage.totalCacheCreationTokens, 1000 + 500 + 4000 + 2000);
    assert.equal(usage.totalOutputTokens, 1500 + 2500 + 3200 + 2800);
    assert.equal(usage.steps, 4);

    assert.deepEqual(Object.keys(usage.byModel).sort(), ['claude-sonnet-5-5-high', 'gemini-4-neon-high']);
    assert.deepEqual(usage.byModel['gemini-4-neon-high'], {
      model: 'gemini-4-neon-high',
      contextTokens: 18000 + 22000 + 500,
      contextWindow: 1_000_000,
      totalInputTokens: 30000,
      totalCacheReadTokens: 30000,
      totalCacheCreationTokens: 1500,
      totalOutputTokens: 4000,
      steps: 2,
      lastUsedAt: new Date(ts2Ms).toISOString(),
    });
    assert.deepEqual(usage.byModel['claude-sonnet-5-5-high'], {
      model: 'claude-sonnet-5-5-high',
      contextTokens: 11000 + 35000 + 2000,
      contextWindow: 200_000,
      totalInputTokens: 20000,
      totalCacheReadTokens: 66000,
      totalCacheCreationTokens: 6000,
      totalOutputTokens: 6000,
      steps: 2,
      lastUsedAt: ts4,
    });

    console.log('PASS [4]: readTranscriptUsage handles Antigravity JSONL switching across 2+ models');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 5. readTranscriptUsage: Claude Code JSONL (assistant + message.usage with cache_creation_input_tokens) across 2+ models
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'satoru-token-usage-claude-'));
  try {
    const transcriptPath = path.join(tmpDir, 'claude-multi-model.jsonl');
    const ts1 = '2026-12-11T10:00:00.000Z';
    const ts2 = '2026-12-11T10:04:00.000Z';
    const ts3 = '2026-12-11T10:09:00.000Z';

    const lines = [
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'Audit auth flow' } }),
      JSON.stringify({
        type: 'assistant',
        timestamp: ts1,
        message: {
          model: 'claude-opus-4-6',
          usage: {
            input_tokens: 4500,
            cache_read_input_tokens: 15000,
            cache_creation_input_tokens: 6500,
            output_tokens: 1200,
          },
          content: [{ type: 'text', text: 'Step 1' }],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: ts2,
        message: {
          model: 'claude-sonnet-4[1m]',
          usage: {
            input_tokens: 3000,
            cache_read_input_tokens: 40000,
            cache_creation_input_tokens: 8000,
            output_tokens: 1900,
          },
          content: [{ type: 'text', text: 'Step 2' }],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: ts3,
        message: {
          model: 'claude-sonnet-4[1m]',
          usage: {
            input_tokens: 2500,
            cache_read_input_tokens: 52000,
            cache_creation_input_tokens: 3500,
            output_tokens: 2100,
          },
          content: [{ type: 'text', text: 'Step 3' }],
        },
      }),
    ];
    fs.writeFileSync(transcriptPath, lines.join('\n') + '\n', 'utf8');

    const usage = readTranscriptUsage(transcriptPath);
    assert.ok(usage, 'Claude Code multi-model transcript must return usage');
    assert.equal(usage.model, 'claude-sonnet-4[1m]');
    assert.equal(usage.contextTokens, 2500 + 52000 + 3500);
    assert.equal(usage.contextWindow, 1_000_000);
    assert.equal(usage.totalInputTokens, 4500 + 3000 + 2500);
    assert.equal(usage.totalCacheReadTokens, 15000 + 40000 + 52000);
    assert.equal(usage.totalCacheCreationTokens, 6500 + 8000 + 3500);
    assert.equal(usage.totalOutputTokens, 1200 + 1900 + 2100);
    assert.equal(usage.steps, 3);

    assert.deepEqual(Object.keys(usage.byModel).sort(), ['claude-opus-4-6', 'claude-sonnet-4[1m]']);
    assert.deepEqual(usage.byModel['claude-opus-4-6'], {
      model: 'claude-opus-4-6',
      contextTokens: 4500 + 15000 + 6500,
      contextWindow: 200_000,
      totalInputTokens: 4500,
      totalCacheReadTokens: 15000,
      totalCacheCreationTokens: 6500,
      totalOutputTokens: 1200,
      steps: 1,
      lastUsedAt: ts1,
    });
    assert.deepEqual(usage.byModel['claude-sonnet-4[1m]'], {
      model: 'claude-sonnet-4[1m]',
      contextTokens: 2500 + 52000 + 3500,
      contextWindow: 1_000_000,
      totalInputTokens: 5500,
      totalCacheReadTokens: 92000,
      totalCacheCreationTokens: 11500,
      totalOutputTokens: 4000,
      steps: 2,
      lastUsedAt: ts3,
    });

    assert.equal(inferContextWindow('gemini-4-neon-high'), 1_000_000);
    assert.equal(inferContextWindow('claude-sonnet-4[1m]'), 1_000_000);
    assert.equal(inferContextWindow('claude-opus-4-6'), 200_000);
    assert.equal(inferContextWindow('gpt-5.2'), 1_000_000);

    console.log('PASS [5]: readTranscriptUsage handles Claude Code JSONL with cache_creation_input_tokens across 2+ models');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 6. readTranscriptUsage: empty/missing transcripts return null; corrupt JSON lines are skipped gracefully
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'satoru-token-usage-edge-'));
  try {
    assert.equal(readTranscriptUsage(''), null);
    assert.equal(readTranscriptUsage(null), null);
    assert.equal(readTranscriptUsage(path.join(tmpDir, 'does-not-exist.jsonl')), null);

    const emptyPath = path.join(tmpDir, 'empty.jsonl');
    fs.writeFileSync(emptyPath, '', 'utf8');
    assert.equal(readTranscriptUsage(emptyPath), null);

    const noUsagePath = path.join(tmpDir, 'no-usage.jsonl');
    fs.writeFileSync(
      noUsagePath,
      [
        JSON.stringify({ type: 'user', content: 'Hello' }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'No token counts here' }),
        'not valid json {{{',
      ].join('\n') + '\n',
      'utf8'
    );
    assert.equal(readTranscriptUsage(noUsagePath), null);

    const corruptMixedPath = path.join(tmpDir, 'corrupt-mixed.jsonl');
    fs.writeFileSync(
      corruptMixedPath,
      [
        '{"truncated": true',
        '',
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-high',
          input_tokens: 5000,
          cache_read_tokens: 1000,
          output_tokens: 600,
          timestamp: '2026-12-11T11:00:00.000Z',
        }),
        '<<<corrupt binary noise>>>',
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-12-11T11:02:00.000Z',
          message: {
            model: 'claude-sonnet-5-5-high',
            usage: {
              input_tokens: 2000,
              cache_read_input_tokens: 3000,
              cache_creation_input_tokens: 500,
              output_tokens: 400,
            },
          },
        }),
        '{bad tail',
      ].join('\n') + '\n',
      'utf8'
    );

    const mixed = readTranscriptUsage(corruptMixedPath);
    assert.ok(mixed, 'Transcript with corrupt lines mixed with valid lines must still parse');
    assert.equal(mixed.steps, 2);
    assert.equal(mixed.model, 'claude-sonnet-5-5-high');
    assert.equal(mixed.totalInputTokens, 7000);
    assert.equal(mixed.totalCacheReadTokens, 4000);
    assert.equal(mixed.totalCacheCreationTokens, 500);
    assert.equal(mixed.totalOutputTokens, 1000);
    assert.equal(mixed.contextTokens, 5500);
    assert.equal(Object.keys(mixed.byModel).length, 2);

    console.log('PASS [6]: readTranscriptUsage returns null on empty/missing and skips corrupt JSON lines gracefully');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 7. mergeTranscriptUsage: aggregates lead + subagent + multi-session transcripts idempotently
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'satoru-token-merge-'));
  try {
    const lead1Path = path.join(tmpDir, 'lead-session-1.jsonl');
    const sub1Path = path.join(tmpDir, 'subagent-itachi.jsonl');
    const lead2Path = path.join(tmpDir, 'lead-session-2.jsonl');

    fs.writeFileSync(
      lead1Path,
      [
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-high',
          input_tokens: 10000,
          cache_read_tokens: 20000,
          cache_creation_tokens: 500,
          output_tokens: 1000,
          timestamp: '2026-12-11T12:00:00.000Z',
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    fs.writeFileSync(
      sub1Path,
      [
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-medium',
          input_tokens: 4000,
          cache_read_tokens: 6000,
          cache_creation_tokens: 250,
          output_tokens: 800,
          timestamp: '2026-12-11T12:01:00.000Z',
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    fs.writeFileSync(
      lead2Path,
      [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-12-11T12:05:00.000Z',
          message: {
            model: 'claude-sonnet-5-5-medium',
            usage: {
              input_tokens: 5000,
              cache_read_input_tokens: 12000,
              cache_creation_input_tokens: 1500,
              output_tokens: 900,
            },
          },
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    const lead1Usage = readTranscriptUsage(lead1Path);
    const sub1Usage = readTranscriptUsage(sub1Path);
    const lead2Usage = readTranscriptUsage(lead2Path);

    let merged = mergeTranscriptUsage(null, {
      usage: lead1Usage,
      transcriptKey: 'session-1',
      sessionId: 'session-1',
      isSubagent: false,
      agent: 'satoru',
      nowIso: '2026-12-11T12:00:05.000Z',
    });

    // Merging subagent adds tokens + subagentTokens while preserving lead context
    merged = mergeTranscriptUsage(merged, {
      usage: sub1Usage,
      transcriptKey: 'sub:sub-1',
      sessionId: 'sub-1',
      isSubagent: true,
      agent: 'itachi',
      nowIso: '2026-12-11T12:01:05.000Z',
    });

    assert.equal(merged.model, 'gemini-4-neon-high');
    assert.equal(merged.contextTokens, 30500);
    assert.equal(merged.contextWindow, 1_000_000);
    assert.equal(merged.totalInputTokens, 14000);
    assert.equal(merged.totalCacheReadTokens, 26000);
    assert.equal(merged.totalCacheCreationTokens, 750);
    assert.equal(merged.totalOutputTokens, 1800);
    assert.equal(merged.totalTokens, 14000 + 26000 + 750 + 1800);
    assert.equal(merged.subagentTokens, 4000 + 6000 + 250 + 800);
    assert.equal(merged.steps, 2);
    assert.equal(merged.transcriptCount, 2);

    // Re-merging updated snapshot of sub-1 is idempotent (replaces prior snapshot, zero double-count)
    fs.appendFileSync(
      sub1Path,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-medium',
        input_tokens: 2000,
        cache_read_tokens: 8000,
        cache_creation_tokens: 0,
        output_tokens: 400,
        timestamp: '2026-12-11T12:02:00.000Z',
      }) + '\n',
      'utf8'
    );
    const sub1Updated = readTranscriptUsage(sub1Path);
    merged = mergeTranscriptUsage(merged, {
      usage: sub1Updated,
      transcriptKey: 'sub:sub-1',
      sessionId: 'sub-1',
      isSubagent: true,
      agent: 'itachi',
      nowIso: '2026-12-11T12:02:05.000Z',
    });
    assert.equal(merged.totalInputTokens, 10000 + 6000);
    assert.equal(merged.totalCacheReadTokens, 20000 + 14000);
    assert.equal(merged.totalCacheCreationTokens, 500 + 250);
    assert.equal(merged.totalOutputTokens, 1000 + 1200);
    assert.equal(merged.subagentTokens, 6000 + 14000 + 250 + 1200);
    assert.equal(merged.steps, 3);
    assert.equal(merged.model, 'gemini-4-neon-high');

    // Merging a second lead session switches active context while keeping session-1 + subagent totals
    merged = mergeTranscriptUsage(merged, {
      usage: lead2Usage,
      transcriptKey: 'session-2',
      sessionId: 'session-2',
      isSubagent: false,
      agent: 'satoru',
      nowIso: '2026-12-11T12:05:05.000Z',
    });
    assert.equal(merged.model, 'claude-sonnet-5-5-medium');
    assert.equal(merged.contextTokens, 5000 + 12000 + 1500);
    assert.equal(merged.contextWindow, 200_000);
    assert.equal(merged.sessionId, 'session-2');
    assert.equal(merged.totalInputTokens, 10000 + 6000 + 5000);
    assert.equal(merged.totalCacheReadTokens, 20000 + 14000 + 12000);
    assert.equal(merged.totalCacheCreationTokens, 500 + 250 + 1500);
    assert.equal(merged.totalOutputTokens, 1000 + 1200 + 900);
    assert.equal(merged.totalTokens, 21000 + 46000 + 2250 + 3100);
    assert.equal(merged.transcriptCount, 3);
    assert.equal(Object.keys(merged.byModel).length, 3);

    console.log('PASS [7]: mergeTranscriptUsage aggregates lead + subagent + multi-session tokens idempotently');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log('ALL TOKEN USAGE TESTS PASSED (7/7)');
