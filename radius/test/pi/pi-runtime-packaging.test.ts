import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

const repoRoot = join(import.meta.dirname, '../../..')
const runtimeExtensionDir = join(repoRoot, 'radius/src/main/lib/pi/runtime-extension')

async function walkRuntimeExtensionFiles(dir: string): Promise<string[]> {
  const collected: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collected.push(...(await walkRuntimeExtensionFiles(full)))
    else if (entry.isFile() && entry.name.endsWith('.ts')) collected.push(full)
  }
  return collected
}

// The Pi runtime extension used to live as a `String.raw` template inside `pi-cli.ts`. It now
// lives as a TypeScript source tree that's bundled to a CommonJS file at build time. Most
// content assertions used to grep `pi-cli.ts`; they now grep the concatenation of every TS
// file under `runtime-extension/` so a moved-but-still-present substring still matches.
async function readRuntimeExtensionAggregate(): Promise<string> {
  // The harness-agnostic browser-use primitive (tool factory, schemas, redaction, RPC
  // transport) lives beside the pi extension and is bundled into it; span both trees.
  const files = [
    ...(await walkRuntimeExtensionFiles(runtimeExtensionDir)),
    ...(await walkRuntimeExtensionFiles(join(repoRoot, 'radius/src/main/lib/browser-use'))),
  ]
  const sources = await Promise.all(files.map((file) => readFile(file, 'utf8')))
  return sources.join('\n')
}

async function walkNativeSettingsFiles(dir: string): Promise<string[]> {
  const collected: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collected.push(...(await walkNativeSettingsFiles(full)))
    else if (entry.isFile() && entry.name.endsWith('.mm')) collected.push(full)
  }
  return collected
}

async function readNativeSettingsAggregate(): Promise<string> {
  const files = await walkNativeSettingsFiles(join(repoRoot, 'radius/native/macos-settings/src'))
  const sources = await Promise.all(files.sort().map((file) => readFile(file, 'utf8')))
  return sources.join('\n')
}

test('Radius packages runtime dependencies used by production main-process agents', async () => {
  const packageJson = JSON.parse(
    await readFile(join(repoRoot, 'radius/package.json'), 'utf8'),
  ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
  const builder = await readFile(join(repoRoot, 'radius/electron-builder.yml'), 'utf8')
  const lockfile = await readFile(join(repoRoot, 'pnpm-lock.yaml'), 'utf8')
  const piCli = await readFile(join(repoRoot, 'radius/src/main/lib/pi/pi-cli.ts'), 'utf8')
  const radiusImporter = lockfile.match(/^ {2}radius:\n([\s\S]*?)(?=^ {2}\S|\npackages:)/m)?.[1] ?? ''
  const piCodingAgentVersion = packageJson.dependencies?.['@earendil-works/pi-coding-agent']
  const piCodingAgentConstant = piCli.match(/export const PI_CODING_AGENT_VERSION = '([^']+)'/)?.[1]

  assert.equal(piCodingAgentVersion, '0.79.1')
  assert.equal(piCodingAgentConstant, piCodingAgentVersion)
  assert.equal(packageJson.dependencies?.['@earendil-works/pi-ai'], '0.79.1')
  assert.equal(packageJson.dependencies?.['better-sqlite3'], undefined)
  assert.equal(packageJson.dependencies?.['rope-sequence'], undefined)
  assert.equal(packageJson.devDependencies?.['@types/better-sqlite3'], undefined)
  assert.equal(packageJson.devDependencies?.['@types/diff'], undefined)
  assert.match(builder, /node_modules\/@earendil-works\/pi-coding-agent\/\*\*/)
  assert.match(builder, /node_modules\/@earendil-works\/pi-agent-core\/\*\*/)
  assert.match(builder, /node_modules\/@earendil-works\/pi-ai\/\*\*/)
  assert.doesNotMatch(builder, /resources\/bin\/agents/)
  assert.doesNotMatch(builder, /resources\/codex|resources\/claude-code/)
  assert.match(builder, /resources\/agent-binaries\.yaml/)
  assert.match(builder, /mac:\n(?:[\s\S]*?\n)? {2}icon: resources\/build\/icons\/radius-prod\.icns/)
  assert.match(builder, /dmg:\n(?:[\s\S]*?\n)? {2}icon: resources\/build\/icons\/radius-prod\.icns/)
  assert.match(
    radiusImporter,
    /'@earendil-works\/pi-coding-agent':[\s\S]*specifier: 0\.79\.1/,
  )
  assert.match(
    radiusImporter,
    /'@earendil-works\/pi-ai':[\s\S]*specifier: 0\.79\.1/,
  )
  assert.doesNotMatch(radiusImporter, /better-sqlite3/)
  assert.doesNotMatch(radiusImporter, /rope-sequence/)

  const tsconfig = await readFile(join(repoRoot, 'radius/tsconfig.node.json'), 'utf8')
  assert.doesNotMatch(tsconfig, /agent-versions\.json/)
})

test('Radius persistence uses Electron node:sqlite without localStorage or in-memory production fallback', async () => {
  const sqlite = await readFile(
    join(repoRoot, 'radius/src/main/lib/persistence/sqlite-database.ts'),
    'utf8',
  )
  const chatPersistence = await readFile(
    join(repoRoot, 'radius/src/renderer/features/chat/transport/browser-shell-chat-persistence.ts'),
    'utf8',
  )
  const turnService = await readFile(
    join(repoRoot, 'radius/src/main/lib/chat/chat-turn-service.ts'),
    'utf8',
  )
  const cacheBootstrap = await readFile(
    join(repoRoot, 'radius/src/main/lib/content-fetch/cache-bootstrap.ts'),
    'utf8',
  )

  assert.match(sqlite, /req\('node:sqlite'\)/)
  assert.doesNotMatch(sqlite, /better-sqlite3/)
  assert.doesNotMatch(chatPersistence, /localStorageChatPersistence/)
  assert.doesNotMatch(turnService, /createInMemoryChatTurnJournal|falling back to in-memory/)
  assert.doesNotMatch(cacheBootstrap, /better-sqlite3|fallback-in-memory/)
})

test('Radius chat path streams after listener attach and replays by polling the turn journal', async () => {
  const transport = await readFile(
    join(repoRoot, 'radius/src/renderer/features/chat/transport/browser-shell-chat-transport.ts'),
    'utf8',
  )
  const contracts = await readFile(join(repoRoot, 'radius/src/shared/chat/contracts.ts'), 'utf8')
  const turnService = await readFile(join(repoRoot, 'radius/src/main/lib/chat/chat-turn-service.ts'), 'utf8')
  const journal = await readFile(join(repoRoot, 'radius/src/main/lib/chat/chat-turn-journal.ts'), 'utf8')
  const chatSession = await readFile(join(repoRoot, 'packages/chat-ui/src/hooks/useChatSession.ts'), 'utf8')
  const browserShellSession = await readFile(
    join(repoRoot, 'radius/src/renderer/internal-pages/chat/use-chat-history.ts'),
    'utf8',
  )

  assert.match(contracts, /CHAT_TURN_CONTINUE_CHANNEL/)
  assert.match(turnService, /continueTurn\(/)
  assert.match(transport, /sendEvents\(/)
  assert.match(transport, /chatTurnContinue\(\{ turnId \}\)/)
  assert.match(transport, /browserUrl: request\.browserUrl \?\? context\.browserUrl/)
  assert.match(transport, /currentBrowserTab: request\.currentBrowserTab \?\? context\.currentBrowserTab/)
  assert.match(transport, /request\.openBrowserTabs\?\.length \? request\.openBrowserTabs : context\.openBrowserTabs/)
  assert.match(transport, /browserShellRadiusTurnStore\.applyEvents/)
  assert.match(transport, /TURN_RESUME_POLL_INTERVAL_MS/)
  assert.match(transport, /chatTurnResume\(\{ turnId, afterSeq: lastSeq \}\)/)
  assert.match(transport, /type: 'text-delta'/)
  assert.match(transport, /pushAssistantTextCompatibilityChunk/)
  assert.match(transport, /createAbortError/)
  assert.match(transport, /queue\.fail\(createAbortError\(\)\)/)
  assert.match(transport, /removeEventListener\('abort', abortListener\)/)
  assert.match(browserShellSession, /useSurfaceChatTurns\(/)
  assert.doesNotMatch(transport, /chatTurnResume\(\{ turnId, afterSeq: 0 \}\)/)
  assert.match(journal, /JOURNAL_FLUSH_DELAY_MS/)
  assert.match(journal, /pendingEvents/)
  assert.match(chatSession, /if \(!historyLoaded\) return[\s\S]*if \(state\.isStreaming\) return undefined/)
})

test('Radius wires the Pi provider into chat alongside the other runtime providers', async () => {
  const main = await readFile(
    join(repoRoot, 'radius/src/main/index.ts'),
    'utf8',
  )
  const turnService = await readFile(
    join(repoRoot, 'radius/src/main/lib/chat/chat-turn-service.ts'),
    'utf8',
  )
  const contracts = await readFile(
    join(repoRoot, 'radius/src/shared/chat/contracts.ts'),
    'utf8',
  )

  assert.match(turnService, /runPiChat/)
  assert.match(turnService, /abortPiRun/)
  assert.match(main, /prewarmPi/)
  assert.match(contracts, /const PI_RUNTIME_PROVIDER_ID = 'pi' as const/)
  assert.match(contracts, /type BrowserShellRuntimeProvider =\s*\| typeof PI_RUNTIME_PROVIDER_ID\s*\| typeof CODEX_BRIDGE_RUNTIME_PROVIDER_ID/)
})

test('Radius tells Pi which ChatGPT Codex model the user selected', async () => {
  const runner = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/pi-runner.ts'),
    'utf8',
  )
  const host = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-runtime/host/agent-host-entry.ts'),
    'utf8',
  )

  assert.match(runner, /parsePiRuntimeModel/)
  assert.match(runner, /selectedModel/)
  assert.match(runner, /radiusAgentHostManager\.startPiTurn/)
  assert.match(host, /ensurePiSelectedModel\(session, message\.selectedModel\)/)
  assert.match(host, /type: 'set_model'/)
  assert.match(host, /provider: selectedModel\.provider/)
  assert.match(host, /modelId: selectedModel\.modelId/)
})

test('Radius applies Codex intelligence and speed settings through Pi', async () => {
  const runner = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/pi-runner.ts'),
    'utf8',
  )
  const runtimeExtension = await readRuntimeExtensionAggregate()
  const host = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-runtime/host/agent-host-entry.ts'),
    'utf8',
  )

  assert.match(runner, /parsePiRuntimeSettings/)
  assert.match(runner, /runtimeSettings/)
  assert.match(host, /clampRuntimeSettingsForSelectedModel\(message\.runtimeSettings, message\.selectedModel\)/)
  assert.match(host, /ensurePiThinkingLevel\((?:session|activeSession), runtimeSettings\.intelligenceLevel\)/)
  assert.match(host, /type: 'set_thinking_level'/)
  assert.match(host, /writePiRuntimeOptions\((?:session|activeSession), runtimeSettings, message\.selectedModel/)
  assert.match(runtimeExtension, /INSPECTOR_PI_RUNTIME_OPTIONS_FILE/)
  assert.match(runtimeExtension, /before_provider_request/)
  assert.match(runtimeExtension, /supportsPrioritySpeed === true/)
  assert.match(runtimeExtension, /serviceTierForPiSpeed\(options\.speed\)/)
  assert.match(runtimeExtension, /speed === 'fast' \? 'priority' : 'default'/)
  assert.match(runtimeExtension, /runtimeAddCoAuthorTrailer/)
  assert.match(runtimeExtension, /COMMIT_ATTRIBUTION_INSTRUCTIONS/)
  assert.match(runtimeExtension, /AGENT_BEHAVIOR_INSTRUCTIONS, attributionInstructions/)
})

test('Radius runs Pi through a long-lived background agent host sidecar', async () => {
  const runner = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/pi-runner.ts'),
    'utf8',
  )
  const manager = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-runtime/host/agent-host-manager.ts'),
    'utf8',
  )
  const host = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-runtime/host/agent-host-entry.ts'),
    'utf8',
  )
  const viteConfig = await readFile(join(repoRoot, 'radius/electron.vite.config.ts'), 'utf8')
  const viteAliases = await readFile(join(repoRoot, 'radius/build/radius-vite-aliases.ts'), 'utf8')

  assert.match(runner, /radiusAgentHostManager\.startPiTurn/)
  assert.doesNotMatch(runner, /spawn\(invocation\.command, invocation\.args/)
  assert.match(manager, /class RadiusAgentHostManager/)
  assert.match(manager, /private child: ChildProcessWithoutNullStreams \| null = null/)
  assert.match(manager, /if \(this\.child && !this\.child\.killed && this\.readyPromise === null\)/)
  assert.match(manager, /windowsHide: true/)
  assert.match(host, /const piSessions = new Map<string, PiSession>\(\)/)
  assert.match(host, /activeRuns/)
  assert.match(viteConfig, /'agent-host': resolve\(__dirname, 'src\/main\/lib\/agent-runtime\/host\/agent-host-entry\.ts'\)/)
  assert.match(viteConfig, /const bundledMainDeps = \[[\s\S]*'@sandbox-technologies\/release-kit'[\s\S]*'@inspector\/chat-core'[\s\S]*'@inspector\/contracts'[\s\S]*\]/)
  assert.match(viteConfig, /externalizeDepsPlugin\(\{ exclude: bundledMainDeps \}\)/)
  const preload = viteConfig.slice(viteConfig.indexOf('\n  preload: {'), viteConfig.indexOf('\n  renderer: {'))
  assert.match(preload, /isolatedEntries: true/)
  assert.match(preload, /externalizeDeps: false/)
  assert.doesNotMatch(preload, /externalizeDepsPlugin\(/)
  assert.match(viteConfig, /RADIUS_VITE_RESOLVE_EXTENSIONS/)
  assert.match(viteAliases, /@inspector\/chat-core\/agent\/browser-harness/)
  assert.match(viteAliases, /RADIUS_VITE_RESOLVE_EXTENSIONS = \['\.tsx', '\.ts', '\.jsx', '\.js', '\.mjs', '\.json'\]/)
})

test('Radius packages Pi runtime with browser harness tools and RPC bridge', async () => {
  const runner = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/pi-runner.ts'),
    'utf8',
  )
  const runtimeExtension = await readRuntimeExtensionAggregate()
  const toolNames = await readFile(join(runtimeExtensionDir, 'tools/tool-names.ts'), 'utf8')
  const browserTools = await readFile(join(runtimeExtensionDir, 'tools/browser-tools.ts'), 'utf8')
  const agentSystemPrompt = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/runtime-extension/agent-system-prompt.md'),
    'utf8',
  )
  const browserHarnessPrompt = await readFile(
    join(repoRoot, 'radius/assets/default-skills/radius-browser-harness/SKILL.md'),
    'utf8',
  )
  const browserHarnessWorkspace = await readFile(
    join(repoRoot, 'radius/src/main/features/browser-harness/workspace/workspace.ts'),
    'utf8',
  )
  const piRuntimeBuildScript = await readFile(
    join(repoRoot, 'radius/scripts/build-pi-runtime-extension.cjs'),
    'utf8',
  )
  const manager = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-runtime/host/agent-host-manager.ts'),
    'utf8',
  )
  const host = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-runtime/host/agent-host-entry.ts'),
    'utf8',
  )
  const contracts = await readFile(
    join(repoRoot, 'radius/src/shared/agent-runtime/agent-host-contracts.ts'),
    'utf8',
  )

  assert.match(runtimeExtension, /BROWSER_HARNESS_TOOL_DEFINITIONS/)
  assert.match(runtimeExtension, /HOSTED_WEB_SEARCH_TOOL_DEFINITION/)
  assert.match(runtimeExtension, /name: 'web_search'/)
  assert.match(runtimeExtension, /tools: \[\{ type: 'web_search' \}\]/)
  assert.match(runtimeExtension, /browser_observe/)
  assert.match(runtimeExtension, /browser_navigate/)
  assert.match(runtimeExtension, /browser_tabs/)
  assert.match(runtimeExtension, /browser_claim_tab/)
  assert.match(runtimeExtension, /browser_run/)
  assert.match(runtimeExtension, /browser_save_skill/)
  assert.doesNotMatch(runtimeExtension, /name: 'done'/)
  assert.match(runtimeExtension, /pi\.registerTool/)
  assert.match(runtimeExtension, /parameters: BrowserObserveParams/)
  assert.match(runtimeExtension, /parameters: WebSearchParams/)
  assert.match(runtimeExtension, /parameters: BrowserNavigateParams/)
  assert.match(runtimeExtension, /parameters: BrowserTabsParams/)
  assert.match(runtimeExtension, /parameters: BrowserClaimTabParams/)
  assert.match(runtimeExtension, /parameters: BrowserRunParams/)
  assert.match(runtimeExtension, /parameters: BrowserSaveSkillParams/)
  assert.match(runtimeExtension, /BrowserRunParams[\s\S]*?required: \['code'\]/)
  assert.match(runtimeExtension, /BrowserNavigateParams[\s\S]*?required: \['url'\]/)
  assert.match(runtimeExtension, /targetId: \{ type: 'string'/)
  assert.match(runtimeExtension, /tab\.radiuswright\.selectOption/)
  assert.match(runtimeExtension, /tab\.radiuswright\.expectPopup/)

  // The active tool list lives in `tools/tool-names.ts#BROWSER_HARNESS_TOOL_NAMES`. Extract
  // it directly from that file so we get a deterministic boundary regardless of how the
  // runtime extension is composed.
  const activeToolSource = toolNames.slice(
    toolNames.indexOf('export const BROWSER_HARNESS_TOOL_NAMES = ['),
    toolNames.indexOf('] as const'),
  )
  assert.deepEqual(
    Array.from(activeToolSource.matchAll(/'([^']+)'/g), (match) => match[1]),
    [
      'browser_observe',
      'browser_navigate',
      'browser_tabs',
      'browser_claim_tab',
      'browser_run',
      'browser_save_skill',
    ],
  )
  assert.match(runtimeExtension, /if \(!\(BROWSER_HARNESS_TOOL_NAMES as readonly string\[\]\)\.includes\(definition\.name\)\) continue/)
  assert.doesNotMatch(activeToolSource, /browser_click/)
  assert.doesNotMatch(activeToolSource, /browser_visible_dom/)
  assert.match(runtimeExtension, /tab\.playwright/)
  assert.match(runtimeExtension, /globalThis\.\*/)
  assert.match(runtimeExtension, /executeBrowserHarnessRpcTool/)
  assert.match(runtimeExtension, /content: ToolResult\['content'\] = \[\{ type: 'text', text: capModelVisibleToolText\(toolText\(value\)\) \}\]/)
  assert.match(runtimeExtension, /\{ type: 'image', mimeType: image\.mimeType, data: image\.data \}/)
  assert.match(runtimeExtension, /record\.data\.trim\(\)\.length > 0/)
  assert.match(runtimeExtension, /sanitizeProviderPayloadImages/)
  assert.match(runtimeExtension, /data:image\//)
  assert.match(runtimeExtension, /redactedBrowserHarnessValue/)
  assert.match(runtimeExtension, /\[image data omitted\]/)
  assert.match(runtimeExtension, /browser_observe: accessibility tree of the active Radius tab with \[ref=eN\] handles/)
  assert.match(runtimeExtension, /agent-system-prompt\.md/)
  assert.match(agentSystemPrompt, /browser-harness-context-message/)
  assert.match(agentSystemPrompt, /Follow the injected Browser Harness system skill/)
  assert.match(agentSystemPrompt, /Git commit attribution/)
  assert.match(agentSystemPrompt, /preserve the user's configured Git author and committer metadata/)
  assert.match(agentSystemPrompt, /Co-authored-by: Radius Browser <noreply@radiusbrowser\.com>/)
  assert.doesNotMatch(agentSystemPrompt, /The efficient default path is browser_run/)
  assert.match(agentSystemPrompt, /plan-mode-context-message/)
  assert.match(browserHarnessPrompt, /name: radius-browser-harness/)
  assert.match(browserHarnessPrompt, /tools:\n {2}- browser_observe[\s\S]* {2}- web_search[\s\S]* {2}- figma_copy_svg/)
  assert.match(browserHarnessPrompt, /## Browser Harness/)
  assert.match(browserHarnessPrompt, /## Sharing progress updates/)
  assert.match(browserHarnessPrompt, /Prefer browser_run as the efficient Radius path/)
  assert.match(browserHarnessPrompt, /Use existing browser authentication when available/)
  assert.match(browserHarnessWorkspace, /loadBrowserHarnessAgentPrompt/)
  assert.match(browserHarnessWorkspace, /loadResolvedSiteSkillPrompts/)
  assert.match(browserHarnessWorkspace, /BROWSER_HARNESS_SYSTEM_SKILL_ID = 'radius-browser-harness'/)
  assert.doesNotMatch(browserHarnessWorkspace, /'## Browser Harness'/)
  assert.match(piRuntimeBuildScript, /agent-system-prompt\.md/)
  assert.doesNotMatch(browserTools, /browserHarnessToolError/)
  assert.doesNotMatch(browserTools, /terminate: true/)
  assert.doesNotMatch(browserTools, /inputSchema/)
  assert.doesNotMatch(runtimeExtension, /pi\.registerTool\(definition,\s*async/)
  assert.doesNotMatch(runtimeExtension, /return \{[\s\S]{0,120}result: await handler/)
  assert.match(runtimeExtension, /INSPECTOR_BROWSER_HARNESS_RPC_URL/)
  assert.match(runtimeExtension, /INSPECTOR_BROWSER_HARNESS_RPC_TOKEN/)
  assert.match(runtimeExtension, /NORMAL_MODE_TOOLS\.concat\(activeBrowserHarnessToolNames\(\)\)/)
  // Site-specific tools (figma_copy_svg) are only announced on a figma.com tab.
  assert.match(runtimeExtension, /figma_copy_svg/)
  assert.match(runtimeExtension, /isFigmaBrowserContext/)
  assert.match(
    runtimeExtension,
    /pi\.on\('tool_call',[\s\S]*?const browserHarnessResult = await handleBrowserHarnessToolCall\(event\)\s*if \(browserHarnessResult\) return browserHarnessResult/,
  )

  assert.match(manager, /ensureBrowserHarnessRpcStarted\(\)/)
  assert.match(manager, /INSPECTOR_BROWSER_HARNESS_RPC_URL/)
  assert.match(manager, /INSPECTOR_BROWSER_HARNESS_RPC_TOKEN/)
  assert.match(host, /writePiRuntimeOptions\((?:session|activeSession), runtimeSettings, message\.selectedModel/)
  assert.match(host, /JSON\.stringify\(runtimeOptions, null, 2\)/)
  assert.match(runner, /buildBrowserHarnessPromptHint/)
  assert.match(runner, /toBrowserHarnessContext/)
  assert.match(runner, /chatRequest\.currentBrowserTab \?\? request\.context\.currentBrowserTab/)
  assert.match(runner, /chatRequest\.openBrowserTabs\?\.length/)
  assert.match(runner, /chatRequest\.browserUrl \?\? request\.context\.browserUrl/)
  assert.match(runner, /browserHarness,/)
  assert.match(contracts, /RadiusAgentHostBrowserHarnessContext/)
  assert.match(contracts, /browserHarness: RadiusAgentHostBrowserHarnessContext/)
})

test('Radius feeds enabled skills into Pi built-in skill loading', async () => {
  const runner = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/pi-runner.ts'),
    'utf8',
  )
  const manager = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-runtime/host/agent-host-manager.ts'),
    'utf8',
  )
  const host = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-runtime/host/agent-host-entry.ts'),
    'utf8',
  )
  const contracts = await readFile(
    join(repoRoot, 'radius/src/shared/agent-runtime/agent-host-contracts.ts'),
    'utf8',
  )
  const skillsService = await readFile(
    join(repoRoot, 'radius/src/main/lib/skills/skills-service.ts'),
    'utf8',
  )
  const defaultSkills = await readFile(
    join(repoRoot, 'radius/src/main/lib/skills/default-skills.ts'),
    'utf8',
  )
  const piRuntimeBuildScript = await readFile(
    join(repoRoot, 'radius/scripts/build-pi-runtime-extension.cjs'),
    'utf8',
  )
  const skillsSystemPrompt = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/runtime-extension/skills-system-prompt.md'),
    'utf8',
  )
  const captchaSolverSkill = await readFile(
    join(repoRoot, 'radius/assets/default-skills/captcha-solver/SKILL.md'),
    'utf8',
  )
  const [radiusIntroductionSkill, radiusCliSkill, radiusProjectSettingsSkill] = await Promise.all([
    readFile(join(repoRoot, 'radius/assets/default-skills/radius-introduction/SKILL.md'), 'utf8'),
    readFile(join(repoRoot, 'radius/assets/default-skills/radius-cli/SKILL.md'), 'utf8'),
    readFile(join(repoRoot, 'radius/assets/default-skills/radius-project-settings/SKILL.md'), 'utf8'),
  ])
  const electronBuilder = await readFile(
    join(repoRoot, 'radius/electron-builder.yml'),
    'utf8',
  )
  const prompt = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/pi-prompt.ts'),
    'utf8',
  )
  const runtimeExtension = await readRuntimeExtensionAggregate()

  assert.doesNotMatch(runner, /generateSkillHint/)
  assert.match(runner, /extractCurrentUserText\(request\)/)
  assert.match(runner, /buildBrowserHarnessPromptHint\(browserHarness, currentUserText\)/)
  assert.match(runner, /prompt: buildPiPrompt\(preparedRequest, browserHarnessHint\)/)
  assert.match(skillsService, /export async function loadEnabledSkillPaths/)
  assert.match(skillsService, /join\(skill\.path, 'SKILL\.md'\)/)
  assert.match(skillsService, /getDefaultSkillPaths/)
  assert.match(skillsService, /getRadiusSkillsDir/)
  assert.match(skillsService, /seedBundledDefaultSkills/)
  assert.match(defaultSkills, /captcha-solver/)
  assert.match(defaultSkills, /radius-browser-harness/)
  assert.match(defaultSkills, /radius-introduction/)
  assert.match(defaultSkills, /radius-cli/)
  assert.match(defaultSkills, /radius-project-settings/)
  assert.match(captchaSolverSkill, /name: captcha-solver/)
  assert.match(captchaSolverSkill, /Use the `captcha` global in REPL/)
  assert.match(radiusIntroductionSkill, /name: radius-introduction/)
  assert.match(radiusIntroductionSkill, /radius group create "Radius CLI Demo"/)
  assert.match(radiusIntroductionSkill, /--background/)
  assert.match(radiusCliSkill, /name: radius-cli/)
  assert.match(radiusCliSkill, /REVISION_CONFLICT/)
  assert.match(radiusProjectSettingsSkill, /name: radius-project-settings/)
  assert.match(radiusProjectSettingsSkill, /\.radius\/settings\.local\.toml/)
  assert.match(electronBuilder, /- from: assets\s+to: assets\s+filter:\s+- '\*\*\/\*'/)
  assert.match(contracts, /skillPaths\?: string\[\]/)
  assert.match(manager, /loadEnabledSkillPaths/)
  assert.match(manager, /onSkillsChanged/)
  assert.match(manager, /skillPaths,/)
  assert.match(host, /args\.push\('--skill', skillPath\)/)
  assert.match(host, /skillPathsKey/)
  assert.match(host, /resetPiSession\(existing\)/)
  assert.match(runtimeExtension, /rewritePiSkillsSystemPrompt/)
  assert.match(runtimeExtension, /skills-system-prompt\.md/)
  assert.doesNotMatch(runtimeExtension, /export const SKILLS_HOW_TO_USE_WITH_ABSOLUTE_PATHS/)
  assert.doesNotMatch(runtimeExtension, /export const SKILLS_HOW_TO_USE_WITH_ALIASES/)
  assert.match(skillsSystemPrompt, /skills-how-to-use-with-absolute-paths/)
  assert.match(skillsSystemPrompt, /name \+ description \+ file path/)
  assert.match(skillsSystemPrompt, /skills-how-to-use-with-aliases/)
  assert.match(skillsSystemPrompt, /expand the listed short `path`/)
  assert.match(piRuntimeBuildScript, /PROMPT_ASSET_FILENAMES/)
  assert.match(piRuntimeBuildScript, /copyPromptAssets/)
  assert.doesNotMatch(prompt, /\[Skills\]/)
  assert.doesNotMatch(prompt, /## Available Skills/)
})

test('Radius starts Pi RPC with a background Node runtime instead of the main app executable', async () => {
  const runner = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/pi-runner.ts'),
    'utf8',
  )
  const cli = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/pi-cli.ts'),
    'utf8',
  )
  const manager = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-runtime/host/agent-host-manager.ts'),
    'utf8',
  )
  const host = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-runtime/host/agent-host-entry.ts'),
    'utf8',
  )

  assert.match(cli, /getPiNodeRuntimeCommand/)
  assert.match(cli, /MINIMUM_PI_NODE_RUNTIME_VERSION = '22\.19\.0'/)
  assert.match(cli, /getCompatibleEnvExecutable\('npm_node_execpath', 'NODE'\)/)
  assert.match(cli, /isCompatiblePiNodeRuntime\('PATH node', 'node'\)/)
  assert.match(cli, /helperExecPath/)
  assert.match(cli, /ELECTRON_RUN_AS_NODE/)
  assert.match(manager, /const runtime = getPiNodeRuntimeCommand\(\)/)
  assert.match(manager, /spawn\(runtime\.command, \[this\.getHostEntryPath\(\)\]/)
  assert.match(manager, /nodeRuntimeCommand: runtime\.command/)
  assert.match(host, /spawn\(pi\.nodeRuntimeCommand, getPiCliArgs\(pi, sessionDir, sessionMode, guardPath\)/)
  assert.doesNotMatch(host, /spawn\(process\.execPath, getPiCliArgs\(pi, sessionDir, sessionMode, guardPath\)/)
  assert.match(host, /function getPiCliArgs\(\n {2}pi: RadiusAgentHostPiConfig,\n {2}sessionDir: string,\n {2}sessionMode: PiSessionMode,\n {2}guardPath: string \| null,\n\): string\[\]/)
  // The Pi child must boot with the fatal-signal guard so a native trap
  // crashes (and reports) instead of livelocking on a signal-exit listener.
  assert.match(host, /'--require', guardPath/)
  assert.match(host, /ensurePiFatalSignalGuard\(pi\.sessionsRoot\)/)
  assert.match(runner, /radiusAgentHostManager\.startPiTurn/)
  assert.match(cli, /migrateLegacyPiAgentConfigIfNeeded\(\)/)
  assert.match(cli, /const piAgentDir = getPiAgentDir\(\)/)
  assert.match(cli, /PI_CODING_AGENT_DIR: piAgentDir/)
  assert.match(cli, /withPiNodeOptions/)
  assert.match(cli, /NODE_OPTIONS/)
  assert.match(cli, /--experimental-websocket/)
})

test('Pi runner hides reasoning events for every provider when the setting is enabled', async () => {
  const runner = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/pi-runner.ts'),
    'utf8',
  )

  assert.match(
    runner,
    /const preferences = getNativeSettingsPreferences\(\)/,
  )
  assert.match(
    runner,
    /const hideReasoningEvents = preferences\.hideReasoningEvents/,
  )
  assert.match(
    runner,
    /if \(hideReasoningEvents && event\.type === 'thinking'\) return/,
  )
  assert.doesNotMatch(
    runner,
    /OPENAI_REASONING_EVENT_PROVIDER_IDS|hideOpenAIReasoningEvents|hideReasoningEvents[\s\S]{0,160}selectedModel\.provider/,
  )
})

test('Radius connects inference providers through Pi OAuth instead of asking users to run /login', async () => {
  const authService = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-auth/agent-auth-service.ts'),
    'utf8',
  )
  const piAuth = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/pi-auth.ts'),
    'utf8',
  )
  const host = await readFile(
    join(repoRoot, 'radius/src/main/lib/agent-runtime/host/agent-host-entry.ts'),
    'utf8',
  )
  const settings = await readFile(
    join(repoRoot, 'radius/src/main/features/settings/settings-snapshot-builder.ts'),
    'utf8',
  )
  const settingsRouter = await readFile(
    join(repoRoot, 'radius/src/main/features/settings/settings-router.ts'),
    'utf8',
  )
  const providers = await readFile(
    join(repoRoot, 'radius/src/shared/pi/inference-providers.ts'),
    'utf8',
  )
  const runner = await readFile(
    join(repoRoot, 'radius/src/main/lib/pi/pi-runner.ts'),
    'utf8',
  )
  const nativeSettings = await readNativeSettingsAggregate()

  assert.match(authService, /loginToPiOAuthProvider/)
  assert.match(authService, /shell\.openExternal/)
  assert.match(authService, /getPiProviderAuthStatus/)
  assert.match(piAuth, /refreshPiOAuthProviderAuth/)
  assert.match(piAuth, /grant_type: 'refresh_token'/)
  assert.match(piAuth, /savePiOAuthProviderAuth\(providerId, refreshed/)
  assert.match(host, /refreshPiOAuthProviderAuth\(message\.selectedModel\.provider\)/)
  assert.match(host, /!options\.refreshedAuth/)
  assert.match(host, /resetPiSession\(session\)/)
  assert.match(host, /startPiTurn\(message, \{ refreshedAuth: true \}\)/)
  assert.match(runner, /hasPiProviderAuth\(selectedModel\.provider\)/)
  assert.match(runner, /Connect \$\{provider\.label\} in Settings > Agents/)
  assert.doesNotMatch(authService, /Run \/login inside Pi/)
  assert.match(settings, /Agent Harness/)
  assert.match(settings, /type: 'disconnect-agent'/)
  assert.match(settings, /type: 'open-provider-config'/)
  assert.match(settings, /type: 'open-provider-setup'/)
  assert.match(settings, /type: 'save-agent-api-key'/)
  assert.match(settings, /disconnectActionPayload/)
  assert.match(settings, /apiKeySaveActionPayload/)
  assert.match(settingsRouter, /savePiProviderApiKey\(parsePiInferenceProviderId\(action\.agent\), action\.apiKey\)/)
  assert.match(settingsRouter, /redactNativeSettingsActionForLog/)
  assert.match(providers, /Codex account/)
  assert.match(providers, /GitHub Copilot/)
  assert.match(providers, /azure-openai-responses/)
  assert.match(providers, /Amazon Bedrock/)
  assert.match(providers, /Custom Providers/)
  assert.match(piAuth, /ensurePiProviderAuthConfig/)
  assert.match(piAuth, /export async function savePiProviderApiKey/)
  assert.match(piAuth, /ensurePiModelsConfigFile/)
  assert.match(piAuth, /ensurePiProviderModelsConfig/)
  assert.match(nativeSettings, /addChatAdvancedSetupFooterButton/)
  assert.match(nativeSettings, /NSSecureTextField\* apiKeyField/)
  assert.match(nativeSettings, /saveChatApiKeyFromField/)
  assert.doesNotMatch(nativeSettings, /@"Configuration"/)
  assert.doesNotMatch(nativeSettings, /Default Agent/)
  assert.doesNotMatch(nativeSettings, /Connect Agents/)
})
