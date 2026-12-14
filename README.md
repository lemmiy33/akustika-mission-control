<div align="center">
  <img src="web/public/assets/icon.png" alt="Akustika Mission Control" width="84" height="84" style="image-rendering: pixelated;" />

  <h1>⚡ Akustika Mission Control</h1>

  <p>
    <strong>A live, anime card-driven mission control dashboard</strong> that mirrors real
    <a href="https://docs.anthropic.com/en/docs/claude-code">Claude Code</a> and
    <strong>Antigravity CLI</strong> sessions through telemetry hooks.
  </p>

  <p>
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" />
    <img src="https://img.shields.io/badge/TypeScript-5.8-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS v4" />
    <img src="https://img.shields.io/badge/Vite-6-8B5CF6?style=flat-square&logo=vite&logoColor=white" alt="Vite 6" />
    <img src="https://img.shields.io/badge/Express-5-000000?style=flat-square&logo=express&logoColor=white" alt="Express 5" />
    <img src="https://img.shields.io/badge/Playwright-E2E-2EAD33?style=flat-square&logo=playwright&logoColor=white" alt="Playwright" />
  </p>

  <p>
    <a href="#-features">Features</a> •
    <a href="#%EF%B8%8F-architecture">Architecture</a> •
    <a href="#-squad-roster">Squad Roster</a> •
    <a href="#-quick-start--stop">Quick Start</a> •
    <a href="#-customizing-the-team-missioncardmd">Mission Card</a> •
    <a href="#-verification">Verification</a>
  </p>
</div>

---

## ✨ Features

- 🏢 **Interactive 4:3 Pixel-Art Office** — Agents walk along real corridor waypoints between rooms (`briefing`, `meeting`, `approval`, `workspace`, `command`, `server`, `pantry`, `lounge`) driven strictly by live hook telemetry — never simulated activity *(except the clearly labelled **DEMO** toggle)*.
- 📊 **Live Token Usage HUD & Model Switcher** — Color-coded context window progress bar (`violet` → `amber` → `red`) paired with an inline **All Tokens** total & stacked input/cache/output bar directly in the HUD, opening an interactive **Models & Usage** panel with **All Models Usage** (all-tokens breakdown across lead, subagent, and prior session transcripts, per-model totals, and live account quota buckets) and a searchable **Switch Model** tab that injects `/model <id>` into the embedded terminal (with one-click copy fallback).
- 🖥️ **Right-Docked Embedded Terminal** — Full-height collapsible `xterm.js` + `node-pty` shell with scrollback persistence across reloads, one-click **Antigravity** / **Claude** launch, and **Wake** lead controls.
- 🚦 **Plans & Approval Gates** — Surface `awaiting-approval` plans and `🔔 approval:` requests in the attention bar, seed tasks on approval, and track progress across **Projects**, **Tasks**, **Decisions**, **Brief**, and **Timeline** tabs.
- 🃏 **Single-Source Mission Card** — Edit `mission.card.md` to customize the app name, violet accent (`#8b5cf6`), squad roster, and room labels, then regenerate config and agent files automatically.
- 🔒 **Atomic & Secret-Safe State** — All runtime writes go through lock-guarded temp-file atomic renames under `.satoru/`, with automatic secret redaction before anything hits disk.

---

## 🏗️ Architecture

```mermaid
flowchart LR
    CLI["🤖 Claude Code / Antigravity CLI"] -->|hooks stdin| Hook["🪝 hooks/telemetry.mjs"]
    Hook -->|atomic JSON + NDJSON| State["💾 .satoru/ Runtime State"]
    State -->|chokidar watch| Daemon["⚙️ server/ Daemon :4317<br/>Express · ws · node-pty · SSE"]
    Daemon <-->|"/api + /pty + SSE"| Web["🖥️ web/ UI :4316<br/>React 19 · Vite · Tailwind v4"]
```

| Layer | Port / Path | Responsibility |
| :--- | :---: | :--- |
| 🎨 **Frontend** | `web/` (`:4316`) | Vite + React + TypeScript + Tailwind CSS v4. Renders the full-height 4:3 office canvas, HUD token usage bar, project/brief/tasks/decisions/timeline tabs, right-docked `xterm.js` terminal, and coordinate picker (`picker.html`). Proxies `/api` and `/pty` to the daemon. |
| ⚙️ **Daemon** | `server/` (`:4317`) | Node + Express + `ws` + `node-pty` + `chokidar` listening on `127.0.0.1:4317` (CORS pinned to `http://localhost:4316`). Owns the PTY session, atomic locked JSON updates, `.satoru/` file watcher, and SSE live stream (`/api/stream`). |
| 💾 **Runtime State** | `.satoru/` | Sole runtime write directory: `config.json`, `registry.json`, `session-map.json`, `spawn-queue.json`, daily logs (`events/YYYY-MM-DD.ndjson`), and per-project boards under `projects/<slug>/` (`agents.json`, `tasks.json`, `plan.json`, `approvals.json`, `mission.json`, `usage.json`). |
| 🪝 **Telemetry Hook** | `hooks/telemetry.mjs` | Pure-Node cross-platform hook invoked by Claude Code (`.claude/settings.json`) and Antigravity CLI (`.agents/hooks.json --agy`). Captures lifecycle, prompt, subagent spawn/completion, file touch, command, stop, and real transcript token usage, parses `🎬` stage directives and `🔔 approval:` requests, and redacts secrets. |

---

## 👥 Squad Roster

Defined in [`mission.card.md`](mission.card.md) — **satoru** leads the team while specialists deploy to their assigned rooms:

| Agent | Role | Room | Focus |
| :--- | :--- | :---: | :--- |
| 🟣 **satoru** | `lead` | `command` | Plans work, coordinates specialists, manages approvals |
| 🔴 **nagato** | `product` | `command` | Requirements, scope, edge cases, acceptance criteria |
| 🖤 **itachi** | `architect` | `workspace` | System boundaries, risk audits, invariant reviews |
| 🟥 **sasori** | `frontend` | `workspace` | React UI components, layout, styling, client state |
| 🟡 **deidara** | `qa` | `workspace` | Automated tests, edge-case hunting, verification |
| 💜 **konan** | `docs` | `workspace` | READMEs, architecture notes, usage guides |
| 🔵 **kisame** | `backend` | `server` | Express APIs, file locking, persistence, PTY server |

---

## 🚀 Quick Start & Stop

### 🪟 Windows Launcher Scripts

- ▶️ **Start:** Run `.\start.ps1` (or double-click `start.cmd`). Installs missing dependencies in root, `server/`, and `web/`, validates `mission.card.md`, starts the daemon (`4317`) and web UI (`4316`), and opens `http://localhost:4316` *(set `NO_BROWSER=1` to skip launching the browser)*.
- ⏹️ **Stop:** Run `.\stop.ps1` (or `stop.cmd`) to stop processes listening on ports `4316` and `4317`.

### 💻 Manual Development Mode

```bash
npm run dev
```

Runs `node scripts/card.mjs` and launches both `server/` (`npm --prefix server run dev`) and `web/` (`npm --prefix web run dev`) concurrently.

### ⚙️ Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PROJECTS_ROOT` | Parent of repo root | Optional base directory where `+ New project` (`POST /api/projects`) creates new git repositories. |
| `NO_BROWSER` | unset | Set to `1` when running `start.ps1` to skip auto-opening the browser. |

---

## 🎨 Customizing the Team (`mission.card.md`)

`mission.card.md` is the single source of truth for the app name, UI accent (`UI_ACCENT`), theme, art style, office setting, team roster, and room labels:

- **Team rules:** 2–8 members, unique lowercase single-word names, first member must have role `lead`, and each member's `works in` must be `command`, `workspace`, or `server`.
- **Fixed room keys (8):** `briefing` · `meeting` · `approval` · `workspace` · `command` · `server` · `pantry` · `lounge`.

> [!TIP]
> After editing `mission.card.md`, regenerate configs and sprites with:
> - `npm run card` — Validates `mission.card.md` and regenerates `web/src/card.generated.json`.
> - `npm run assets` — Processes `raw/office.png` and per-member sprites (`raw/<name>/{front,side,back,portrait}.png`) into `web/public/assets/`, builds `raw/contact-sheet.png`, and regenerates `web/src/officeAssets.ts`.
> - `node scripts/generate-agents.mjs` — Regenerates `.claude/agents/*.md` and `.agents/rules/mission-control-team.md`.

---

## 📡 Live Office Directives

Write these on their own line (outside code blocks/backticks) to move agents or trigger approvals in real time:

```text
🎬 <name> → <room> · "<short status message>"
🎬 <name> → done · "<closing summary>"
🔔 approval: <title> | risk:<low|med|high> | <one-line reason>
```

---

## ✅ Verification

```bash
# 🏗️ Validate mission.card.md, typecheck server/, typecheck & build web/
npm run build

# 🔒 Concurrency test for atomic file locking (200 worker-thread updates)
npx --prefix server tsx server/tests/lock.test.mjs

# 📋 Plan task-ID reuse, sprint archiving, and idempotency regression tests
npx --prefix server tsx server/tests/plan-seeding.test.mjs

# 📊 Token usage, model ID validation, and quota/models parser unit tests
npx --prefix server tsx server/tests/token-usage.test.mjs

# 🎭 End-to-end hook, API, and Playwright UI verification suite
node scripts/verify-all.mjs
```
