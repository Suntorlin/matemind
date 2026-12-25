# AGENTS.md

Work style: telegraph; noun-phrases ok; drop grammar;

Short guide for AI agents in this repo. Prefer progressive loading: start with the root README, then package READMEs as needed.

## What is Matemind?

Local-first team of AI employees on top of coding agents (Claude Code, Codex, Gemini). User says what they want in one box; inbox shows only what needs them. CLI wraps agents and connects to hub; hub schedules work, serves web app, handles real-time sync.

## Repo layout

```
cli/     - CLI binary, agent wrappers, runner daemon
hub/     - HTTP API + Socket.IO + SSE + Telegram bot
web/     - React PWA for remote control
shared/  - Common types, schemas, utilities
docs/    - VitePress documentation site
website/ - Marketing site
```

Bun workspaces; `shared` consumed by cli, hub, web.

## Architecture overview

```
┌─────────┐  Socket.IO   ┌─────────┐   SSE/REST   ┌─────────┐
│   CLI   │ ──────────── │   Hub   │ ──────────── │   Web   │
│ (agent) │              │ (server)│              │  (PWA)  │
└─────────┘              └─────────┘              └─────────┘
     │                        │                        │
     ├─ Wraps Claude/Codex    ├─ SQLite persistence   ├─ TanStack Query
     ├─ Socket.IO client      ├─ Session cache        ├─ SSE for updates
     └─ RPC handlers          ├─ RPC gateway          └─ v2 pages
                              └─ Telegram bot
```

**Data flow:**
1. CLI spawns agent (claude/codex/gemini), connects to hub via Socket.IO
2. Agent events → CLI → hub (socket `message` event) → DB + SSE broadcast
3. Web subscribes to SSE `/api/v2/stream` and `/api/events`, receives live updates
4. User actions → Web → hub REST API → RPC to CLI → agent

## Reference docs

- `README.md` - User overview, quick start
- `cli/README.md` - CLI commands, config, runner
- `hub/README.md` - Hub config, HTTP API, Socket.IO events
- `web/README.md` - Routes, components, hooks
- `docs/v2/ARCHITECTURE.md` - Contexts, core abstractions, invariants, decisions (Chinese; read before any hub change)
- `docs/v2/protocols/` - Write path, injection, outbox, drills (Chinese)
- `docs/v2/UI.md` - Rules of the web app (Chinese; read before any UI change)
- `web/DESIGN.md` - Tokens; shared components of login, gallery, voice room, report pages
- `docs/guide/` - User guides (installation, how-it-works, FAQ)

## Shared rules

- No backward compatibility: breaking old formats freely
- TypeScript strict; no untyped code
- Bun workspaces; run `bun` commands from repo root
- Path alias `@/*` maps to `./src/*` per package
- Prefer 4-space indentation
- Zod for runtime validation (schemas in `shared/src/schemas.ts`)
- Write necessary tests ONLY.
- Web pages: only `web/src/v2/kit` pieces, per `docs/v2/UI.md` (44px touch targets; light + dark); `kit/standards.test.ts` checks it
- The repo is public: no secrets, private hosts, personal paths, emails or internal IPs; no screenshots, recordings, logs or agent state (`.playwright-mcp/`, `.omx/`, `test-results/`). Use placeholders (`matemind.example.com`, `/Users/me`, `test@example.com`). Git hooks and CI run `scripts/safety/check-public-safety.ts`; install the hooks once with `bun run safety:install-hooks`

## Common commands (repo root)

```bash
bun typecheck           # All packages
bun run test            # cli + hub + web tests
bun run dev             # hub + web concurrently
bun run safety:check    # Nothing private in the tracked files
bun run build:single-exe # All-in-one binary
bun run --cwd web build:demo # Web app with demo data, no hub
```

## Local dev isolation (stable + dev)

Do not share one `MATEMIND_HOME` between installed binary and source `bun run dev`.
Reason: avoids SQLite schema mismatch + port conflicts.

```bash
# Stable runtime (installed matemind)
export MATEMIND_HOME="$HOME/.matemind-stable"
export MATEMIND_LISTEN_PORT=3006

# Source dev runtime (hub/web from repo)
export MATEMIND_HOME="$HOME/.matemind-dev"
export MATEMIND_LISTEN_PORT=3016
export MATEMIND_PUBLIC_URL="http://localhost:3016"
```

Quick split workflow:

```bash
# Terminal A: stable runtime
export MATEMIND_HOME="$HOME/.matemind-stable"
export MATEMIND_LISTEN_PORT=3006
matemind runner start
matemind hub

# Terminal B: source dev runtime
export MATEMIND_HOME="$HOME/.matemind-dev"
export MATEMIND_LISTEN_PORT=3016
export MATEMIND_PUBLIC_URL="http://localhost:3016"
bun run dev
```

## Build + deploy flow (local Linux dev)

Use this flow after web/cli changes that must be verified in running hub:

```bash
# Build (web + embedded assets + single binary)
bun run build:single-exe

# Deploy binary to user install path
cp -a ~/.local/bin/matemind ~/.local/bin/matemind.bak.$(date +%Y%m%d-%H%M%S)
install -m 755 ./cli/dist-exe/bun-linux-x64/matemind ~/.local/bin/matemind

# Restart services
matemind runner stop || true
matemind runner start

# Verify
./scripts/matemind-local.sh status
```

Expected: `/health` OK; process command shows `~/.local/bin/matemind hub`.

## Key source dirs

### CLI (`cli/src/`)
- `api/` - Hub connection (Socket.IO client, auth)
- `claude/` - Claude Code integration (wrapper, hooks)
- `codex/` - Codex mode integration
- `agent/` - Multi-agent support (Gemini via ACP)
- `runner/` - Background daemon for remote spawn
- `commands/` - CLI subcommands (auth, runner, doctor)
- `modules/` - Tool implementations (ripgrep, difftastic, git)
- `ui/` - Terminal UI (Ink components)

### Hub (`hub/src/`)
- `v2/` - Work lines, memory, inbox, monitor, identity, planner; one folder per context, wired in `v2/boot.ts`. New code goes here
- The folders below - sessions, machines, sockets, reports, push. `v2/` runs on top of them
- `web/routes/` - REST API endpoints
- `socket/` - Socket.IO setup
- `socket/handlers/cli/` - CLI event handlers (session, terminal, machine, RPC)
- `sync/` - Core logic (sessionCache, messageService, rpcGateway)
- `store/` - SQLite persistence (better-sqlite3)
- `sse/` - Server-Sent Events manager
- `telegram/` - Bot commands, callbacks
- `notifications/` - Push (VAPID) and Telegram notifications
- `config/` - Settings loading, token generation
- `visibility/` - Client visibility tracking

### Web (`web/src/`)
- `v2/api/` - Data: types, hooks, hub source, demo source
- `v2/kit/` - The only place for styles
- `v2/screens/` - Pages, built from the kit
- `companion/` - Voice room
- `components/` - Login, gallery, report frame
- `demo/` - Demo build (`VITE_DEMO=1`): made-up data, no hub
- `hooks/useSSE.ts` - SSE subscription
- `api/client.ts` - API client wrapper

### Shared (`shared/src/`)
- `v2/` - Contracts: lines, memory, inbox, HTTP routes, MCP tools
- `types.ts` - Core types (Session, Message, Machine)
- `schemas.ts` - Zod schemas for validation
- `socket.ts` - Socket.IO event types
- `messages.ts` - Message parsing utilities
- `modes.ts` - Permission/model mode definitions

## Testing

- Test framework: Vitest (cli, web), `bun test` (hub)
- Test files: `*.test.ts` next to source
- Run: `bun run test` (from root) or `bun run test` (from package)
- Hub tests: `hub/src/**/*.test.ts`
- CLI tests: `cli/src/**/*.test.ts`
- Web tests: `web/src/**/*.test.ts(x)`

## Common tasks

| Task | Key files |
|------|-----------|
| Add CLI command | `cli/src/commands/`, `cli/src/index.ts` |
| Add API endpoint | `hub/src/web/routes/`, register in `hub/src/web/index.ts` |
| Add Socket.IO event | `hub/src/socket/handlers/cli/`, `shared/src/socket.ts` |
| Add web route | `web/src/routes/`, `web/src/router.tsx` |
| Add web component | `web/src/components/` |
| Modify session logic | `hub/src/sync/sessionCache.ts`, `hub/src/sync/syncEngine.ts` |
| Modify message handling | `hub/src/sync/messageService.ts` |
| Add notification type | `hub/src/notifications/` |
| Add shared type | `shared/src/types.ts`, `shared/src/schemas.ts` |

## Important patterns

- **RPC**: CLI registers handlers (`rpc-register`), hub routes requests via `rpcGateway.ts`
- **Versioned updates**: CLI sends `update-metadata`/`update-state` with version; hub rejects stale
- **Session modes**: `local` (terminal) vs `remote` (web-controlled); switchable mid-session
- **Permission modes**: `default`, `acceptEdits`, `bypassPermissions`, `plan`
- **Namespaces**: Multi-user isolation via `CLI_API_TOKEN:<namespace>` suffix

## Critical Thinking

1. Fix root cause (not band-aid).
2. Unsure: read more code; if still stuck, ask w/ short options.
3. Conflicts: call out; pick safer path.
4. Unrecognized changes: assume other agent; keep going; focus your changes. If it causes issues, stop + ask user.
