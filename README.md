# Akustika Mission Control

A live, anime card-driven mission control dashboard that mirrors real [Claude Code](https://docs.anthropic.com/en/docs/claude-code) and Antigravity CLI sessions through telemetry hooks. Agents move across an interactive 4:3 office map, surface plans and approval gates, and stream live terminal and event timelines without simulating fake agent activity.

## Architecture

- **`web/` (port `4316`)** — Vite + React + TypeScript + Tailwind CSS v4 frontend. Serves the live office canvas, live HUD token usage bar, project/brief/tasks/decisions/timeline tabs, right-docked embedded xterm.js terminal, and coordinate picker (`picker.html`). Proxies `/api` and `/pty` (WebSocket) to the daemon.
- **`server/` (port `4317`)** — Node + Express + `ws` + `node-pty` + `chokidar` daemon listening on `127.0.0.1:4317` (CORS pinned to `http://localhost:4316`). Owns the embedded PTY session, performs atomic locked JSON updates, watches `.satoru/` for changes, and pushes live updates to the browser over SSE (`/api/stream`).
- **`.satoru/`** — The sole runtime state directory. Stores `config.json`, `registry.json`, `session-map.json`, `spawn-queue.json`, daily NDJSON event logs (`events/YYYY-MM-DD.ndjson`), and per-project state under `projects/<slug>/` (`agents.json`, `tasks.json`, `plan.json`, `approvals.json`, `mission.json`, `usage.json`).
- **`hooks/telemetry.mjs`** — Pure-Node cross-platform hook script invoked by Claude Code (`.claude/settings.json`) and Antigravity CLI (`.agents/hooks.json` via `--agy`). Captures lifecycle, prompt, subagent spawn/completion, file touch, command, stop, and real transcript token usage events, parses `🎬` stage directives and `🔔 approval:` requests (ignoring code blocks/inline ticks), redacts secrets, and writes atomically to `.satoru/`.

## Quick Start & Stop

### Windows Launcher Scripts

- **Start:** Run `.\start.ps1` (or double-click `start.cmd`). This installs any missing dependencies in the root, `server/`, and `web/` packages, validates `mission.card.md`, starts the daemon (`4317`) and web UI (`4316`), and opens `http://localhost:4316` (set `NO_BROWSER=1` to skip opening the browser).
- **Stop:** Run `.\stop.ps1` (or `stop.cmd`) to terminate the processes listening on ports `4316` and `4317`.

### Manual Development Mode

```bash
npm run dev
```

Runs `node scripts/card.mjs` and starts both the `server/` daemon (`npm --prefix server run dev`) and the `web/` Vite server (`npm --prefix web run dev`) concurrently.

### Environment Variables

- **`PROJECTS_ROOT`** *(optional)* — Overrides the default parent directory where `+ New project` (`POST /api/projects`) creates new git repositories. When unset, defaults to the parent directory of the repository root.

## Customizing the Team (`mission.card.md`)

`mission.card.md` is the single source of truth for the app name, UI accent color (`UI_ACCENT`), theme, art style, office setting, team roster, and room labels:

- **Team rules:** 2–8 members, unique lowercase single-word names, first member must have role `lead`, and each member's `works in` must be `command`, `workspace`, or `server`.
- **Room keys:** Must define labels for all 8 fixed rooms (`briefing`, `meeting`, `approval`, `workspace`, `command`, `server`, `pantry`, `lounge`).

After editing `mission.card.md`:

- **`npm run card`** — Runs `node scripts/card.mjs` to validate the card and regenerate `web/src/card.generated.json`.
- **`npm run assets`** — Runs `node scripts/card.mjs` followed by `node scripts/build-assets.mjs` to process `raw/office.png` and per-member sprites (`raw/<name>/{front,side,back,portrait}.png`) into `web/public/assets/`, build `raw/contact-sheet.png`, and regenerate `web/src/officeAssets.ts`.

## Verification

```bash
# Validate mission.card.md, typecheck server/, typecheck & build web/
npm run build

# Concurrency test for atomic file locking (200 worker-thread updates)
npx --prefix server tsx server/tests/lock.test.mjs

# End-to-end hook, API, and Playwright UI verification suite
node scripts/verify-all.mjs
```
