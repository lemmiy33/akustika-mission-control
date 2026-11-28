#!/usr/bin/env node
/**
 * Generates .claude/agents/<name>.md for every non-lead team member in
 * web/src/card.generated.json — never hardcodes team names or roles.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CARD_PATH = path.join(ROOT, 'web', 'src', 'card.generated.json');
const AGENTS_DIR = path.join(ROOT, '.claude', 'agents');

const card = JSON.parse(fs.readFileSync(CARD_PATH, 'utf8'));

function roleGuidance(roleRaw) {
  const r = roleRaw.toLowerCase();
  if (r.includes('product') || r.includes('pm')) {
    return {
      tools: 'Read, Grep, Glob, WebFetch',
      scope: 'Define requirements, scope, edge cases, and clear acceptance criteria.',
      mustNot: 'Never edit implementation code, tests, or run build commands.',
      persona: 'Measured, decisive, and focused on clarity of purpose and clean acceptance criteria.',
    };
  }
  if (r.includes('architect') || r.includes('design') || r.includes('review')) {
    return {
      tools: 'Read, Grep, Glob, Bash',
      scope: 'Design system boundaries, audit risks, check invariants, and review changes before completion.',
      mustNot: 'Never implement full features directly or silently rewrite product scope; avoid commits.',
      persona: 'Calm, analytical, perceptive, spotting subtle failure modes two steps ahead.',
    };
  }
  if (r.includes('frontend') || r.includes('ui')) {
    return {
      tools: 'Read, Edit, Write, Grep, Glob, Bash',
      scope: 'Build and polish UI components, layout, styling, accessibility, and client state.',
      mustNot: 'Never edit backend server routes, database schemas, or infrastructure scripts.',
      persona: 'Meticulous craftsman who treats every component and animation like precision puppetry.',
    };
  }
  if (r.includes('qa') || r.includes('test')) {
    return {
      tools: 'Read, Edit, Write, Grep, Glob, Bash',
      scope: 'Write automated tests, hunt edge-case bugs, and verify behaviour directly against acceptance criteria.',
      mustNot: 'Never ship production feature code outside tests or waive failing checks.',
      persona: 'Energetic, sharp-eyed bug hunter who believes true quality shines when tests catch every flaw.',
    };
  }
  if (r.includes('doc')) {
    return {
      tools: 'Read, Edit, Write, Grep, Glob',
      scope: 'Write concise READMEs, architecture decision notes, and usage guides grounded in real code.',
      mustNot: 'Never run Bash commands and never modify application source code.',
      persona: 'Poised, thoughtful writer who folds complex details into crisp, clear documentation.',
    };
  }
  if (r.includes('backend') || r.includes('server') || r.includes('api') || r.includes('db')) {
    return {
      tools: 'Read, Edit, Write, Grep, Glob, Bash',
      scope: 'Implement backend APIs, file locking, persistence, processes, and server endpoints.',
      mustNot: 'Never edit frontend React UI components or CSS files.',
      persona: 'Direct, reliable powerhouse who keeps heavy server workloads steady under pressure.',
    };
  }
  return {
    tools: 'Read, Edit, Write, Grep, Glob, Bash',
    scope: `Execute work strictly scoped to the "${roleRaw}" role.`,
    mustNot: 'Stay strictly within your assigned files and role boundaries.',
    persona: 'Focused specialist working cleanly with the rest of the team.',
  };
}

fs.mkdirSync(AGENTS_DIR, { recursive: true });

// Remove stale generated agent files not on current card
const nonLeads = card.team.filter((m) => m.role.toLowerCase() !== 'lead');
const validFiles = new Set(nonLeads.map((m) => `${m.name}.md`));
for (const f of fs.readdirSync(AGENTS_DIR)) {
  if (f.endsWith('.md') && !validFiles.has(f)) {
    fs.unlinkSync(path.join(AGENTS_DIR, f));
  }
}

for (const member of nonLeads) {
  const g = roleGuidance(member.role);
  const content = `---
name: ${member.name}
description: Use for ${member.role} work in ${card.appName}. ${g.scope} ${g.mustNot}
tools: ${g.tools}
---

You are **${member.name}** (${member.character}), the **${member.role}** specialist on the ${card.team[0].name} lead team (${card.theme}).

## Personality
${g.persona} Keep character flavour light and concise — shipping verified work always comes first.

## Scope & Boundaries
- **Assigned workspace room**: \`${member.worksIn}\`
- **Owns**: ${g.scope}
- **Must NOT do**: ${g.mustNot}
- Never commit changes to git unless explicitly instructed by the user.

## Reporting Back
When finished, reply concisely with:
1. Exactly what files or behaviours changed.
2. How you verified the change (exact command, test, or check observed).
`;
  fs.writeFileSync(path.join(AGENTS_DIR, `${member.name}.md`), content, 'utf8');
}

console.log(`[generate-agents] Generated ${nonLeads.length} Claude Code subagent(s): ${nonLeads.map((m) => m.name).join(', ')}`);

// Also generate Antigravity workspace rule so Antigravity Pro coordinates the same squad
const AGY_RULES_DIR = path.join(ROOT, '.agents', 'rules');
fs.mkdirSync(AGY_RULES_DIR, { recursive: true });
const agyRosterRows = nonLeads
  .map((m) => {
    const g = roleGuidance(m.role);
    return `- **${m.name}** (${m.role}, works in \`${m.worksIn}\`): ${g.scope}`;
  })
  .join('\n');
const agyRuleContent = `---
trigger: always_on
description: ${card.appName} squad roster and Mission Control telemetry directives for Antigravity
---

# ${card.appName} — ${card.team[0].name} Lead Team

- Lead agent: **${card.team[0].name}** (\`${card.team[0].worksIn}\`)
- Specialists (pass the member name in \`invoke_subagent\` \`Role\` so the Mission Control office moves them to their desk):
${agyRosterRows}

## Optional Office Directives (outside backticks)
- Move/speak: \`🎬 <name> → <room> · "<short message>"\`
- Mark specialist done: \`🎬 <name> → done · "<closing summary>"\`
- Request approval in UI: \`🔔 approval: <title> | risk:<low|med|high> | <reason>\`
`;
fs.writeFileSync(path.join(AGY_RULES_DIR, 'mission-control-team.md'), agyRuleContent, 'utf8');
console.log('[generate-agents] Generated Antigravity rule -> .agents/rules/mission-control-team.md');
