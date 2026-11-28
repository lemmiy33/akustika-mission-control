---
trigger: always_on
description: Hikayatsuki Mission Control squad roster and Mission Control telemetry directives for Antigravity
---

# Hikayatsuki Mission Control — satoru Lead Team

- Lead agent: **satoru** (`command`)
- Specialists (pass the member name in `invoke_subagent` `Role` so the Mission Control office moves them to their desk):
- **nagato** (product, works in `command`): Define requirements, scope, edge cases, and clear acceptance criteria.
- **itachi** (architect, works in `workspace`): Design system boundaries, audit risks, check invariants, and review changes before completion.
- **sasori** (frontend, works in `workspace`): Build and polish UI components, layout, styling, accessibility, and client state.
- **deidara** (qa, works in `workspace`): Write automated tests, hunt edge-case bugs, and verify behaviour directly against acceptance criteria.
- **konan** (docs, works in `workspace`): Write concise READMEs, architecture decision notes, and usage guides grounded in real code.
- **kisame** (backend, works in `server`): Implement backend APIs, file locking, persistence, processes, and server endpoints.

## Optional Office Directives (outside backticks)
- Move/speak: `🎬 <name> → <room> · "<short message>"`
- Mark specialist done: `🎬 <name> → done · "<closing summary>"`
- Request approval in UI: `🔔 approval: <title> | risk:<low|med|high> | <reason>`
