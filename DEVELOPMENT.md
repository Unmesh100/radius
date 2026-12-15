# Development Guide

## Prerequisites

- **macOS** (Apple Silicon recommended). The native Swift packages target macOS 13 or later. Your Xcode version may require a newer host.
- **Swift 6.2+** and a macOS SDK with working SwiftUI `@State` support. Install full **Xcode**, open it once to finish setup and select it under **Xcode → Settings → Locations → Command Line Tools**. Standalone tools 16.4 ship Swift 6.1, and standalone tools 27.2 can lack the SwiftUI macro plugin.
- **Python 3** on PATH as `python3` for native builds and Settings resources.
- **Node.js 22.19+** for the Pi dependencies. CI uses Node 22.
- **pnpm 10.24.0** as pinned in the root package. With Corepack, run `corepack enable pnpm`, then verify `pnpm --version` from the repository root. Nested build scripts call `pnpm` directly, so it must be on PATH even if you start the first command with `corepack pnpm`.
- **clang-format** for native lint. The script checks Xcode and PATH. You can also set `CLANG_FORMAT` to the executable.

## Quickstart

```bash
git clone https://github.com/sandbox-technologies/radius.git
cd radius
pnpm run doctor
pnpm install
pnpm dev
```

Use **`pnpm run doctor`** with `run`. Plain `pnpm doctor` invokes pnpm's own diagnostics. The Radius check works before installation, type-checks a small SwiftUI example and exits nonzero for missing build prerequisites. It checks local Electron files after installation. It does not download Electron or test network access.

The first launch needs network access for the Radius Electron fork and its headers. It prepares the CLI, agent manifests, native addons, internal pages and extensions. Later runs reuse cached outputs. No hosted credentials or `.env` file are required to launch. To try chat, connect an installed agent or configure a provider in Settings.

Development profiles live under `~/Library/Application Support/Radius Dev/`, separated by checkout and slot. To reproduce an issue with clean state while keeping your existing profile, run `BROWSER_SHELL_USER_DATA_DIR="$(mktemp -d)" pnpm dev` from the root. The temporary profile remains on disk after exit.

## Troubleshooting

Run these commands from the repository root. After a toolchain change, rerun `pnpm run doctor`.

| Symptom | What to try |
| --- | --- |
| SwiftUI check timed out | The first check can take longer while Swift builds its module cache. Retry `pnpm run doctor` before changing Xcode settings. |
| Swift tools version error or missing `SwiftUIMacros.StateMacro` | Check `xcode-select -p`, `xcrun swift --version` and `xcrun --sdk macosx --show-sdk-version`. Select full Xcode as above. Check for a shell override in `DEVELOPER_DIR`. |
| Electron download failed or framework is incomplete | Check access to the URL in the error, then run `node radius/scripts/ensure-electron.cjs` to retry or repair the local install. |
| Bad cached Electron headers | Run `RADIUS_REFRESH_ELECTRON_HEADERS=1 RADIUS_FORCE_REBUILD_NATIVE=1 pnpm dev` to refresh headers under `~/Library/Caches/radius-electron-headers`. |
| Stale output after switching branches | Use `RADIUS_FORCE_REBUILD_NATIVE=1 pnpm dev` for addons or `RADIUS_FORCE_PREDEV=1 pnpm dev` for all preparation steps. |
| Memory pressure during native builds | Try `RADIUS_NATIVE_BUILD_CONCURRENCY=1 pnpm dev`. |

## Commands

| Task | Command |
| --- | --- |
| Install dependencies | `pnpm install` |
| Run in dev mode | `pnpm dev` |
| Build app bundle | `cd radius && pnpm build:app` |
| Package unsigned macOS `.app` / `.dmg` | `cd radius && pnpm build:mac:unsigned` |
| ESLint | `cd radius && pnpm lint:eslint` |
| Native Obj-C++ / Swift lint & build | `cd radius && pnpm lint:native` |
| Rebuild native addons | `cd radius && pnpm build:native:addons` |
| Run registered app suites | `cd radius && pnpm test` |
| Run chat-surface Vitest suite | `cd radius && pnpm test:chat-surface` |
| Docs dev server | `pnpm docs:dev` |

## Choosing tests

Start at the repository root after `pnpm install`. Enter the desktop package once and prepare the generated files used by frontend tests.

```bash
cd radius
pnpm generate:agent-harness-manifests
pnpm build:radius-cli
```

Run the following commands **inside that desktop package**. The first four examples work without launching Electron or compiling native addons.

| Goal | Command |
| --- | --- |
| One Node/TypeScript test file | `pnpm exec tsx --tsconfig tsconfig.test.json --test test/oss/default-off.test.ts` |
| One named suite | `pnpm test:observability` |
| One chat component test file | `pnpm test:chat-surface ime-composition-keys` |
| All configured chat-surface Vitest tests | `pnpm test:chat-surface` |
| Bundle main, preload and renderer without launching the app | `pnpm exec electron-vite build` |
| Broad desktop coverage on macOS | `pnpm build:app`, then `pnpm test` and `pnpm test:chat-surface` |

**Suite coverage.** `pnpm test` ensures Electron is installed and runs the [registered suites](./radius/scripts/run-test-suites.mjs). Chat-surface Vitest runs separately. Check [package scripts](./radius/package.json) for additional feature-specific suites. A direct suite command can still launch Electron or require compiled addons.

**Platform coverage.** [macos-only.json](./radius/test/macos-only.json) lists tests that use the Electron fork, native modules or macOS tools. To run just the portable portion of a mixed suite, use `RADIUS_TEST_SCOPE=portable node scripts/run-test-suites.mjs dev-launch`. Use `macos` instead to select the listed files on a prepared Mac. The scope applies through the runner. Skipped files remain unverified. For Linux workspace preparation, see the [CI workflow](./.github/workflows/ci.yml).

**Interactive coverage.** Component tests can check rendered text and event handlers. They cannot confirm real macOS input, native focus, clipboard contents or window behavior. For those, run `pnpm dev`, repeat the original action and check a related case. Record the observed results in the [PR verification section](./CONTRIBUTING.md#before-opening-a-pr).

## Native macOS Addons (`radius/native/`)

Native UI modules (sidebar, omnibox, split viewports, settings window, popovers, dock integration) live under `radius/native/macos-*` and compile via `node-gyp` and SwiftPM:

```bash
cd radius
pnpm build:native:addons
```

See [radius/native/README.md](./radius/native/README.md) for `clangd` compile flags (`pnpm native:clangd`) and native testing.

## Environment Variables

| Variable | Purpose |
| --- | --- |
| `RADIUS_TELEMETRY_DISABLED=1` | Disables outbound telemetry and update checks |
| `RADIUS_ELECTRON_EXEC_PATH` | Override the Electron binary path (for example, a local Electron build) |
| `RADIUS_BROWSER_SENTRY_DSN` | Custom Sentry DSN for self-built distributions |
| `RADIUS_CLOUD_AGENTS_URL` | Custom cloud-agents control plane URL |

## Repository Layout

```text
radius/
├── radius/              Desktop app (Electron main, preload, renderer, native macOS addons)
├── packages/
│   ├── brand/           Design tokens, CSS variables, fonts, logos
│   ├── brand-icons/     Provider & model SVG glyphs
│   ├── chat-core/       Agent event stream & turn state machine
│   ├── chat-ui/         Transcript, composer, and tool rendering components
│   ├── chat-agents/     Agent runtime helpers
│   ├── contracts/       Shared IPC & domain schemas
│   ├── ghostty-terminal/ Ghostty WASM terminal engine
│   ├── logger/          Structured logger
│   ├── observability/   Event & breadcrumb sanitization helpers
│   ├── profile-extractor/ Browser profile & bookmark/history/password readers
│   ├── radius-cli/      CLI binary & automation protocol
│   └── ui/              Shared React primitives
├── docs/                Mintlify CLI & project-settings docs
└── patches/             pnpm dependency patches
```
