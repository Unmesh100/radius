# Radius server

Status: Draft (naming and scope only; no implementation yet)

Last updated: 2026-12-14

## Definition

The **Radius server** is the headless process that owns agent sessions. The
desktop app, the `radius` CLI, and remote machines attach to it as clients.
It keeps running when the app restarts or updates, so quitting the UI never
kills an agent chat.

`radiusd` is the name of its binary and process.

The model follows the Rex server: sessions live in the server, and every UI is
a client that can come and go.

## Terminology

Use these words exactly. Do not call the Radius server an "app server".

| Term | Means | Does not mean |
| --- | --- | --- |
| **Radius server** | The long-lived process described in this spec. | The Electron app, a hosted backend, or any provider's server. |
| **radiusd** | The Radius server's binary and process name. | |
| **Client** | Anything attached to the Radius server: the desktop app, the CLI, a remote Mac, later a phone. | |
| **Codex app-server** | The JSON-RPC process Radius launches to talk to Codex (`radius/src/main/extensions/agent-harnesses/codex/`, `packages/chat-agents/src/codex.ts`). | The Radius server. |
| **App server / dev server** | A project's own run script, for example `next dev`. | The Radius server. |
| **Agent runtime** | Existing per-harness code in `radius/src/main/lib/agent-runtime/`. | The Radius server. "Runtime" is already overloaded here (tab runtime, browser runtime). |

## Problem

Today agent sessions are owned by the Electron main process
(`radius/src/main/lib/{chat,claude-code,codex,pi,terminal}/`). Quitting or
updating the app ends harness processes and terminal sessions; chats come
back only through provider-level resume. Nightly releases ship many times a
day, so restarts are frequent.

The same coupling limits remote machines: a remote or Linux host should be
able to run agents without running the full desktop UI.

## Goals

- Agent turns, harness processes, and terminal sessions survive an app
  restart or update.
- The desktop app, CLI, and remote-machine clients all talk to the Radius
  server through one protocol.
- The Radius server runs without a UI, which is the path to Linux and remote
  hosts without porting the native macOS shell.

## Sketch: CLI surface

Modeled on `rex server`. Illustrative, not decided:

```sh
radius server start      # start a persistent server
radius server status
radius server stop
radius server install    # start at login and keep running
radius server logs
radius -S <host> ...     # act on another machine's Radius server
```

## Non-goals (for now)

- Moving browser tabs, profiles, or native shell state into the Radius
  server. The browser stays in the app.
- A phone client. The Radius server should make one possible, but it is not
  part of this spec.
- Hosted or multi-user operation.

## Open questions

- Process model: launchd agent, or a child that the app detaches and
  re-adopts?
- Protocol: extend the existing automation endpoint the `radius` CLI uses, or
  define a new one?
- Which state moves first: terminal PTYs, Claude Code sessions, Codex
  threads, or Pi?
- How the Radius server itself updates without killing running turns.

## Prior art

- **Rex server**: persistent server (`rex server start`, `install` to run at
  boot); sessions live in the server; windows, the CLI, and other machines
  (`rex -S`, Tailscale) attach as clients. Closest model, including remote.
- **Codex app-server**: a long-running JSON-RPC process that owns Codex
  threads and turns; Codex's IDE extension and desktop app attach to it.
- **herdr**: `herdr-core` is a headless runtime; the TUI and desktop app are
  clients.
- **Orca**: the `orcad` headless server.
