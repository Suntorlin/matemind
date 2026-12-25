# How it Works

Matemind consists of three interconnected components that work together to provide remote AI agent control.

## Architecture Overview

```
┌────────────────────────────────────────────────────────────────────────────┐
│                     Your Machine (Local or Hub Host)                       │
│                                                                            │
│   ┌──────────────┐         ┌──────────────┐         ┌──────────────┐       │
│   │              │         │              │         │              │       │
│   │ Matemind CLI │◄───────►│ Matemind Hub │◄───────►│   Web App    │       │
│   │              │ Socket  │              │   SSE   │  (embedded)  │       │
│   │  + AI Agent  │   .IO   │  + SQLite    │         │              │       │
│   │              │         │  + REST API  │         │              │       │
│   └──────────────┘         └──────┬───────┘         └──────────────┘       │
│                                   │                                        │
│                                   │ localhost:3006                         │
└───────────────────────────────────┼────────────────────────────────────────┘
                                    │
                          ┌─────────▼─────────┐
                          │  Tunnel (Optional)│
                          │  Cloudflare/ngrok │
                          └─────────┬─────────┘
                                    │
┌───────────────────────────────────┼────────────────────────────────────────┐
│                           Public Internet                                  │
│                                   │                                        │
│         ┌─────────────────────────┼─────────────────────────┐              │
│         │                         ▼                         │              │
│         │    ┌──────────────┐           ┌──────────────┐    │              │
│         │    │              │           │              │    │              │
│         │    │  Telegram    │           │    PWA /     │    │              │
│         │    │  Mini App    │           │   Browser    │    │              │
│         │    │              │           │              │    │              │
│         │    └──────────────┘           └──────────────┘    │              │
│         │                                                   │              │
│         └───────────────────────────────────────────────────┘              │
│                            Your Phone                                      │
└────────────────────────────────────────────────────────────────────────────┘
```

> **Note:** The hub can run on your local desktop or a remote host (VPS, cloud, etc.). If deployed on a host with a public IP, tunneling is not required.

## Components

### Matemind CLI

The CLI is a wrapper around AI coding agents (Claude Code, Codex, Cursor Agent, Gemini, OpenCode). It:

- Starts and manages coding sessions
- Registers sessions with the Matemind hub
- Relays messages and permission requests
- Provides MCP (Model Context Protocol) tools

**Key Commands:**
```bash
matemind              # Start Claude Code session
matemind codex        # Start OpenAI Codex session
matemind cursor       # Start Cursor Agent session
matemind gemini       # Start Google Gemini session
matemind opencode     # Start OpenCode session
matemind runner start # Run background service for remote session spawning
```

### Matemind Hub

The hub is the central service that connects everything:

- **HTTP API** - RESTful endpoints for sessions, messages, permissions
- **Socket.IO** - Real-time bidirectional communication with CLI
- **SSE (Server-Sent Events)** - Live updates pushed to web clients
- **SQLite Database** - Persistent storage for sessions and messages
- **Telegram Bot** - Notifications and Mini App integration

### Web App

A React PWA for the phone and the desktop:

- **Inbox (收件箱)** - Say what you want; see what needs you
- **Items (事项)** - Each piece of work, its reports and its open decisions
- **Employees (员工)** - Who does the work, their rules and settings
- **Me (我)** - Memory, schedules, the handover, runtime, gallery, settings

## Work lines

Everything that runs is a *line*: an item, a clone, a question from one employee to another, one run of a schedule. The hub has one scheduler. It starts a session for a line, sends it one round at a time, and collects what it delivers.

```
you ── inbox box ──► item ──► session on a machine ──► delivery ──► inbox ──► you
                       ▲                                  │
                       └────── memory at the start ◄──────┘
```

- A message is not lost when a session is offline. It waits, and the same round is sent again without doing the work twice.
- You can pause a line. Everything below it pauses too.
- When a line is stuck, a rule tries one repair. If that fails, you get one message.

The full design is in [`docs/v2/ARCHITECTURE.md`](https://github.com/Suntorlin/matemind/blob/main/docs/v2/ARCHITECTURE.md) (in Chinese).

## Data Flow

### Starting a Session

```
1. User runs `matemind` in terminal
         │
         ▼
2. CLI starts Claude Code (or other agent)
         │
         ▼
3. CLI connects to hub via Socket.IO
         │
         ▼
4. Hub creates session in database
         │
         ▼
5. Web clients receive SSE update
         │
         ▼
6. Session appears under Items (事项)
```

### Permission Request Flow

This applies to sessions that ask for permission. Employees do not ask by default.

```
1. AI agent requests tool permission (e.g., file edit)
         │
         ▼
2. CLI sends permission request to hub
         │
         ▼
3. Hub stores request and notifies via SSE + Telegram
         │
         ▼
4. User receives notification on phone
         │
         ▼
5. User approves/denies in Telegram
         │
         ▼
6. Hub relays decision to CLI via Socket.IO
         │
         ▼
7. CLI informs AI agent, execution continues
```

### Message Flow

```
User (Phone)                 Hub                     CLI
     │                         │                       │
     │──── Send message ──────►│                       │
     │                         │─── Socket.IO emit ───►│
     │                         │                       │
     │                         │                       ├── AI processes
     │                         │                       │
     │                         │◄── Stream response ───│
     │◄─────── SSE ────────────│                       │
     │                         │                       │
```

## Communication Protocols

### CLI ↔ Hub: Socket.IO

Real-time bidirectional communication for:
- Session registration and heartbeat
- Message relay (user input → agent)
- Permission requests and responses
- Metadata and state updates
- RPC method invocation

### Hub ↔ Web: REST + SSE

- **REST API** for actions (send message, answer a decision)
- **SSE stream** for real-time updates (new messages, status changes)

### External Access: Tunnel

For remote access outside your local network:
- **Cloudflare Tunnel** (recommended) - Free, secure, reliable
- **Tailscale** - Mesh VPN for private networks
- **ngrok** - Quick setup for testing

## Seamless Handoff

Matemind's defining feature is the ability to seamlessly hand off control between local terminal and remote devices without losing session state.

### Local Mode

When working in local mode, you have the full terminal experience — it is native Claude Code, Codex, or OpenCode:

- Direct keyboard input with instant response
- Full terminal UI with syntax highlighting
- Best for focused, uninterrupted coding sessions
- All AI processing happens locally on your machine

### Remote Mode

Switch to remote mode when you need to step away:

- Control via Web/PWA/Telegram from any device
- Answer decisions on the go
- Monitor progress while away from your desk
- Session continues running on your local machine

### How Switching Works

```
┌─────────────────┐                    ┌─────────────────┐
│   Local Mode    │◄──────────────────►│   Remote Mode   │
│   (Terminal)    │                    │   (Phone/Web)   │
└─────────────────┘                    └─────────────────┘
        │                                      │
        │  ┌────────────────────────────┐      │
        └─►│  Same Session, Same State  │◄─────┘
           └────────────────────────────┘
```

**Local → Remote:**
- Receive a message from phone/web
- Session automatically switches to remote mode
- Terminal shows "Remote mode - waiting for input"

**Remote → Local:**
- Press double-space in terminal
- Instantly regain local control
- Continue typing as if you never left

### Use Cases

1. **Remote Control While Away** - Start a session at your desk, continue from your phone during commute or coffee break

2. **Decisions** - An agent needs a choice, you get it in the inbox, you tap an option, the session continues

3. **Multi-Device Collaboration** - View session progress on your phone while your desktop does the heavy lifting
