# CLAUDE.md — Hikayatsuki Mission Control

Every session working in this repository MUST follow these rules.

## THE CARD
- `mission.card.md` is the single source of truth for the app name, the team (names, roles, who each character is, where each works), the room labels and the UI accent. NEVER hardcode any of those anywhere else.
- `scripts/card.mjs` parses `mission.card.md` into `web/src/card.generated.json` (`{appName, uiAccent, artStyle, theme, officeSetting, team:[{name, role, worksIn, character, details}], rooms:{key: label}}`) and validates it:
  - Exactly one member has `role: "lead"` and it is the first member.
  - Every other role is free text (any short job title, duplicates allowed).
  - `worksIn` is one of `command`, `workspace`, `server`.
  - Names are unique lowercase single words.
  - 2–8 members on the team.
  - Fails loudly with a clear message on any problem. Run it before every build and dev start.

## WHAT IT IS
- A dashboard that MIRRORS what Claude Code really does. Claude Code is the engine; the dashboard never runs agent work itself.
- Characters move because of REAL events captured by Claude Code hooks — never simulated. Honest silence beats fake activity. A clearly labelled "Demo" toggle is the only exception.

## ARCHITECTURE (fixed — ask before changing)
- `web/` : Vite + React + TypeScript + Tailwind v4, port `4316`, proxies `/api` and `/pty` to the daemon.
- `server/` : Node + Express + ws + node-pty + chokidar, port `4317`. Owns the embedded terminal, reads and writes state, pushes changes to the browser over SSE.
- `.satoru/` : the state folder — the ONLY place the app writes at runtime.
- Not Next.js: a long-running PTY / WebSocket / file-watch daemon is the wrong shape for it.

## FIXED CONTRACT (the app depends on it)
- A top-down 4:3 office map with 8 room keys: `briefing`, `meeting`, `approval`, `workspace`, `command`, `server`, `pantry`, `lounge`.
- Each character has front, side and back poses; the side pose faces LEFT.

## RULES
- Every JSON write is atomic: write a temp file, then rename it over the target.
- Timestamps are ISO 8601 and are parsed with `Date.parse` before comparing — never compare timestamp strings.
- Never write secrets into state files or event logs — redact them first.
- The server only accepts browser requests from `http://localhost:4316` (pinned CORS, never `*`).
- After every change, run the build or typecheck and say how you verified it. "Done" without proof is not done.

## How satoru runs the team
- **Plan first**: for any real task, write `.satoru/projects/<slug>/plan.json` (`status: "awaiting-approval"`, `tasks` each with an `owner` from the card and the `files` they will touch), then STOP until approved in the dashboard.
- **Delegate after approval**: dispatch each task to its owner via the Agent tool; independent tasks run in parallel.
- **Stage directives**: when the team moves, write a line on its own:
  `🎬 <name> → <room key> · "<a short, real sentence about what they are doing>"`
  Room keys: `briefing`, `meeting`, `approval`, `workspace`, `command`, `server`, `pantry`, `lounge`, `done`. Real work only — never invent activity.
- **Approval requests**: when sign-off is needed, write a line on its own:
  `🔔 approval: <title> | risk:<low|med|high> | <a one-line reason>`

