# AGENTS.md

Guidance for coding agents and contributors working in the Radius Browser repository.

## Overview

Radius Browser is a macOS-first pnpm + Turborepo monorepo containing:
- `radius/` — Electron + React + Vite desktop browser with native Swift/Objective-C++ macOS shell addons (`radius/native/`)
- `packages/*` — Shared packages (`chat-core`, `chat-ui`, `chat-agents`, `contracts`, `ghostty-terminal`, `profile-extractor`, `radius-cli`, `brand`, `brand-icons`, `ui`, `logger`, `observability`)
- `docs/` — Public Mintlify documentation

## Commands

Use `pnpm` everywhere (never `npm install` or `npm run` inside workspace packages):

| Task | Command |
| --- | --- |
| Install dependencies | `pnpm install` |
| Start Radius dev | `pnpm dev` |
| Build CLI & manifests | `cd radius && pnpm generate:agent-harness-manifests && pnpm build:radius-cli` |
| Build app bundle (zero env) | `cd radius && pnpm exec electron-vite build` |
| Build native macOS addons | `cd radius && pnpm build:native:addons` |
| ESLint | `cd radius && pnpm lint:eslint` |
| Native Obj-C++/Swift lint | `cd radius && pnpm lint:native` |
| Focused unit tests | `cd radius && pnpm exec tsx --tsconfig tsconfig.test.json --test <path>` |
| Unsigned local macOS `.dmg` | `cd radius && pnpm build:mac:unsigned` |

## UI Interaction & Animation Timing

- Use **80 ms** as the default duration for short UI interaction animations, including tab/group creation and removal, hover/selection feedback, popover transitions, and layout reflow. Use a different duration only when explicitly requested or justified by a documented interaction/accessibility requirement.
- Reuse shared timing tokens instead of one-off durations. Native tab motion uses `RadiusNativeMotionConfiguration.interactionDurationMilliseconds`.
- Respond to input immediately; 80 ms is an animation duration, not an input delay. Do not apply it to network timeouts, debouncing, long-press thresholds, or continuous pointer tracking. Respect Reduced Motion and preserve interruption/retargeting behavior.

## Agent Skills

Task-specific instructions live in `.agents/skills/` (index: `.agents/skills/README.md`). Read the matching skill before changing tabs, chat surfaces, agent harnesses or overlays. Tab existence is decided by the Electron fork, not the renderer's tab list; see `radius-native-tabs`.

## Terminology

- **Radius server** (process `radiusd`) is the planned headless process that owns agent sessions and survives app restarts; see `specs/radius-server.md`. Do not call it "app server": that means the Codex app-server or a project's dev server.

## Key Engineering Rules

- **Local-first / zero-env builds must always work.** Never make `electron-vite build` or app startup require hosted WorkOS, backend API, Sentry, sync, or cloud-agent credentials. Keep all hosted services opt-in and default **off**.
- **Public-repo hygiene:** Never commit commercial trial fonts, secrets, `.env` files, personal machine paths (`/Users/...`), or hardcoded production DSNs/tokens.
- **`packages/chat-ui` public exports:** Import `@inspector/chat-ui` only through its root barrel or declared package subpath exports in `packages/chat-ui/package.json#exports` — never deep `/src/...` paths.
- **Native macOS addons:** Changes under `radius/native/` should pass `cd radius && pnpm lint:native` (formatting + real compilation).
- **Security boundaries:** Treat web content, deep links, IPC payloads, and CLI automation inputs as untrusted; never leak decrypted credentials, cookies, or local file paths into logs or telemetry.
