import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import {
  CWD_INTEGRATION_ENV,
  createCwdIntegrationBootstrapCommand,
  createCwdIntegrationCommand,
  TerminalCommandOscTracker,
  TerminalCwdOscTracker,
  TerminalProjectScriptOscTracker,
  TerminalStartupIntegrationOutputFilter,
  TerminalTitleOscTracker,
} from '../../src/main/lib/terminal/terminal-cwd-integration.ts'

const servicePath = join(
  import.meta.dirname,
  '../../src/main/lib/terminal/terminal-service.ts',
)
const sessionPath = join(
  import.meta.dirname,
  '../../src/main/lib/terminal/terminal-session.ts',
)
const ipcPath = join(
  import.meta.dirname,
  '../../src/main/lib/terminal/terminal-ipc.ts',
)
const preloadPath = join(
  import.meta.dirname,
  '../../src/preload/lib/browser-shell.ts',
)
const cwdIntegrationPath = join(
  import.meta.dirname,
  '../../src/main/lib/terminal/terminal-cwd-integration.ts',
)
const outputBatcherPath = join(
  import.meta.dirname,
  '../../src/main/lib/terminal/terminal-output-batcher.ts',
)
const contractsPath = join(
  import.meta.dirname,
  '../../src/shared/terminal/contracts.ts',
)
const shortcutsPath = join(
  import.meta.dirname,
  '../../src/shared/shortcuts/contracts.ts',
)

test('terminal resize publishes buffered old-grid output before the new grid', async () => {
  const source = await readFile(sessionPath, 'utf8')
  const resize = source.slice(source.indexOf('  resize(request:'), source.indexOf('  stop():'))
  assert.match(resize, /this\.outputBatcher\.flush\(\)[\s\S]*this\.pty\.resize\(cols, rows\)[\s\S]*this\.snapshot\.cols = cols[\s\S]*publishToTerminalSubscribers/)
})

test('resize replies cannot roll a view back over its ordered state subscription', async () => {
  const source = await readFile(join(import.meta.dirname, '../../src/renderer/features/terminal/use-terminal-views.ts'), 'utf8')
  const replies = [...source.matchAll(/window\.browserShell\.terminal\.resize\([^\n]+\.then\([\s\S]*?\}\)\.catch/g)]
  assert.equal(replies.length, 2, 'cover focus and layout resize replies')
  for (const reply of replies) assert.doesNotMatch(reply[0], /applyRetainedViewSnapshot/)
  assert.match(source, /terminal\.onState\([\s\S]*applyRetainedViewSnapshot\(currentView, next\)/)
})

test('terminal service uses node-pty instead of child_process pipes', async () => {
  const source = await readFile(servicePath, 'utf8')
  const sessionSource = await readFile(sessionPath, 'utf8')

  assert.match(
    sessionSource,
    /from 'node-pty'/,
    'terminal session should spawn a real pseudo-terminal',
  )
  assert.match(
    sessionSource,
    /spawnPty\(/,
    'terminal session should create sessions with node-pty spawn',
  )
  assert.match(
    source,
    /new BrowserShellTerminalSession/,
    'terminal service should route session creation through the session abstraction',
  )
  assert.doesNotMatch(
    `${source}\n${sessionSource}`,
    /node:child_process|ChildProcess|stdio: \['pipe', 'pipe', 'pipe'\]/,
    'terminal implementation must not use piped child_process output',
  )
})

test('terminal service list tolerates null IPC payloads', async () => {
  const source = await readFile(servicePath, 'utf8')
  const listMethod = source.match(
    /list\(request: BrowserShellTerminalListRequest \| null = \{\}\): BrowserShellTerminalSnapshot\[\] \{[\s\S]*?\n\s{2}\}/,
  )?.[0] ?? ''

  assert.match(
    listMethod,
    /list\(request: BrowserShellTerminalListRequest \| null = \{\}\)/,
    'terminal list should accept null because Electron IPC can deliver missing optional args as null',
  )
  assert.match(
    listMethod,
    /const filters = request \?\? \{\}/,
    'terminal list should normalize null payloads before reading filter fields',
  )
  assert.doesNotMatch(
    listMethod,
    /request\.conversationId/,
    'terminal list must not read optional filters directly from a possibly-null request',
  )
})

test('terminal contracts expose raw data and replay state', async () => {
  const source = await readFile(contractsPath, 'utf8')
  const sessionSource = await readFile(sessionPath, 'utf8')
  const ipcSource = await readFile(ipcPath, 'utf8')
  const preloadSource = await readFile(preloadPath, 'utf8')
  const outputBatcherSource = await readFile(outputBatcherPath, 'utf8')

  assert.match(
    source,
    /terminalDataChannel/,
    'terminal output channel should be raw PTY data',
  )
  assert.doesNotMatch(
    sessionSource,
    /webContents\.getAllWebContents\(\)|BrowserWindow\.getAllWindows\(\)/,
    'terminal events must not fan out to unrelated browser tabs or windows',
  )
  assert.match(
    sessionSource,
    /function publishToTerminalSubscribers[\s\S]*terminalEventSubscribers\.get\(channel\)[\s\S]*for \(const target of subscribers\)[\s\S]*target\.send\(channel, payload\)/,
    'terminal events should be delivered only to explicit subscribers for that channel',
  )
  assert.match(
    sessionSource,
    /export function subscribeTerminalEvent\(channel: string, target: WebContents\): void/,
    'terminal sessions should expose explicit subscription registration for contentview terminal renderers',
  )
  assert.match(
    source,
    /TERMINAL_EVENT_SUBSCRIBE_CHANNEL[\s\S]*TERMINAL_EVENT_UNSUBSCRIBE_CHANNEL/,
    'terminal contracts should expose renderer event subscription channels',
  )
  assert.match(
    ipcSource,
    /TERMINAL_EVENT_SUBSCRIBE_CHANNEL[\s\S]*subscribeTerminalEvent\(request\.channel, event\.sender\)/,
    'terminal IPC should register the subscribing renderer webContents as a direct event target',
  )
  assert.match(
    preloadSource,
    /terminalReplayCursors\.set\(response\.snapshot\.id, response\.replayCursor\)[\s\S]*onData:[\s\S]*ipcRenderer\.on\(channel, handler\)[\s\S]*retainTerminalEventSubscription\(channel, replayCursor\)/,
    'preload terminal onData should install its listener before subscribing with the replay cursor',
  )
  assert.match(
    preloadSource,
    /onState:[\s\S]*ipcRenderer\.on\(channel, handler\)[\s\S]*retainTerminalEventSubscription\(channel\)/,
    'preload terminal onState should install its listener before subscribing',
  )
  assert.match(
    ipcSource,
    /getReplayDataSince\(terminalId, replayCursor\)[\s\S]*getSnapshot\(terminalId\)/,
    'terminal subscriptions should catch up data and state changed after the start response',
  )
  assert.match(
    source,
    /BrowserShellTerminalDataEvent[\s\S]*data: string/,
    'terminal data events should carry raw data chunks',
  )
  assert.match(
    sessionSource,
    /new TerminalOutputBatcher[\s\S]*this\.outputBatcher\.enqueue\(visibleData\)/,
    'raw PTY callbacks should be coalesced before renderer IPC delivery',
  )
  assert.match(
    outputBatcherSource,
    /DEFAULT_FLUSH_DELAY_MS = 8[\s\S]*DEFAULT_MAX_BATCH_CHARS = 64 \* 1024/,
    'terminal output batching should have bounded latency and payload size',
  )
  assert.match(
    sessionSource,
    /getReplayData\(\): string \{[\s\S]*this\.outputBatcher\.flush\(\)[\s\S]*return this\.replayBuffer\.snapshot\(\)\.data/,
    'replay snapshots should flush pending live output to avoid later duplicates',
  )
  assert.match(
    source,
    /interface BrowserShellTerminalApi[\s\S]*start:[\s\S]*write:[\s\S]*resize:[\s\S]*stop:[\s\S]*list:[\s\S]*onData:[\s\S]*onState:/,
    'shared contracts should expose one preload terminal API interface',
  )
  assert.match(
    source,
    /success: true[\s\S]*replayData: string[\s\S]*replayCursor: number/,
    'start should return replay data and its cursor for race-free reattachment',
  )
  assert.match(
    source,
    /terminalInstanceId\?: string/,
    'start should accept an optional terminal instance id for multiple PTYs in one project',
  )
  assert.match(
    source,
    /terminalInstanceId: string/,
    'snapshots should report the terminal instance id they belong to',
  )
  assert.match(
    source,
    /commandRunning: boolean/,
    'snapshots should report whether the foreground shell command is active',
  )
  assert.doesNotMatch(
    source,
    /BrowserShellTerminalOutputEntry|outputTail|echo\?:/,
    'terminal contracts should not expose the old React log or echo semantics',
  )
})

test('terminal session tracks shell cwd from OSC 7 state reports', async () => {
  const source = await readFile(sessionPath, 'utf8')
  const cwdIntegrationSource = await readFile(cwdIntegrationPath, 'utf8')

  assert.match(
    source,
    /createCwdIntegrationCommand/,
    'terminal session should install shell integration for cwd reporting',
  )
  assert.match(
    cwdIntegrationSource,
    /CWD_OSC_PATTERN/,
    'terminal session should parse OSC 7 cwd reports from PTY data',
  )
  assert.match(
    cwdIntegrationSource,
    /radius-command:start[\s\S]*radius-command:end/,
    'terminal shell integration should emit command start/end markers',
  )
  const cwdReports: string[] = []
  const tracker = new TerminalCwdOscTracker()
  tracker.consume('\x1b]7;file://localhost/Users/example/project\x07', (cwd) => cwdReports.push(cwd))
  tracker.consume('\x1b]7;file://localhost/Users/example/split', (cwd) => cwdReports.push(cwd))
  tracker.consume('/nested\x07', (cwd) => cwdReports.push(cwd))
  assert.deepEqual(cwdReports, [
    '/Users/example/project',
    '/Users/example/split/nested',
  ])
  assert.match(
    source,
    /this\.snapshot\.cwd = cwd[\s\S]*terminalStateChannel\(this\.snapshot\.id\)/,
    'cwd changes should update the snapshot and broadcast terminal state',
  )
  assert.match(
    cwdIntegrationSource,
    /TerminalStartupIntegrationOutputFilter/,
    'cwd shell integration setup should be hidden from visible terminal output',
  )
  assert.match(
    source,
    /removeSetupOutput\(dataWithoutProjectScriptOsc\)/,
    'startup integration output should be filtered before replay and broadcast',
  )
})

test('terminal startup integration surfaces initialization failures after filtering setup output', () => {
  const filter = new TerminalStartupIntegrationOutputFilter()
  filter.start()

  assert.equal(filter.removeSetupOutput('hidden setup output'), '')
  assert.equal(
    filter.removeSetupOutput('\x1b]777;radius-cwd-failed\x07prompt'),
    '\r\nRadius terminal integration failed to initialize.\r\nprompt',
  )
})

test('terminal startup integration recognizes ready markers split across PTY chunks', () => {
  const filter = new TerminalStartupIntegrationOutputFilter()
  filter.start()

  assert.equal(filter.removeSetupOutput('hidden setup output\x1b]777;radius-cwd-'), '')
  assert.equal(filter.removeSetupOutput('ready\x07prompt'), 'prompt')
  assert.equal(filter.removeSetupOutput(' visible'), ' visible')
})

test('terminal startup integration recognizes failed markers split across PTY chunks', () => {
  const filter = new TerminalStartupIntegrationOutputFilter()
  filter.start()

  assert.equal(filter.removeSetupOutput('hidden setup output\x1b]777;radius-cwd-fa'), '')
  assert.equal(
    filter.removeSetupOutput('iled\x07prompt'),
    '\r\nRadius terminal integration failed to initialize.\r\nprompt',
  )
})

const zshProbe = spawnSync('zsh', ['--version'], { encoding: 'utf8' })
const bashProbe = spawnSync('bash', ['--version'], { encoding: 'utf8' })

test('shell integrations emit cwd without calling a detachable helper', () => {
  for (const shell of ['/bin/zsh', '/bin/bash', '/usr/bin/fish']) {
    const integration = createCwdIntegrationCommand(shell)
    assert.ok(integration)
    assert.equal(
      integration.match(/__radius_emit_cwd/g)?.length ?? 0,
      1,
      `${shell} should only mention the legacy cwd helper when erasing it`,
    )
  }
})

test('terminal startup sends shell integration through a short environment bootstrap', async () => {
  const source = await readFile(sessionPath, 'utf8')

  for (const shell of ['/bin/zsh', '/bin/bash', '/usr/bin/fish']) {
    const bootstrap = createCwdIntegrationBootstrapCommand(shell)
    assert.ok(bootstrap)
    assert.ok(bootstrap.length < 100, `${shell} bootstrap should stay cheap for interactive line editors`)
    assert.match(bootstrap, new RegExp(CWD_INTEGRATION_ENV))
  }

  assert.match(
    source,
    /\[CWD_INTEGRATION_ENV\]: cwdIntegrationCommand\.trimEnd\(\)/,
    'the full integration should be inherited instead of typed through the interactive line editor',
  )
  assert.match(
    source,
    /pty\.write\(cwdIntegrationBootstrapCommand\)/,
    'the PTY should receive only the short shell bootstrap command',
  )
})

test('zsh terminal integration is idempotent and has no detachable cwd helper', {
  skip: zshProbe.status !== 0,
}, () => {
  const integration = createCwdIntegrationCommand('/bin/zsh')
  assert.ok(integration)

  const result = spawnSync('zsh', ['-dfc', [
    integration.trimEnd(),
    integration.trimEnd(),
    'unfunction __radius_emit_cwd 2>/dev/null || true',
    '__radius_emit_command_end',
    'typeset -p precmd_functions',
    'typeset -p preexec_functions',
  ].join('\n')], { encoding: 'utf8' })

  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /command not found/)
  assert.ok(result.stdout.includes('\x1b]777;radius-command:end\x07'))
  assert.ok(result.stdout.includes('\x1b]7;file://'))

  const precmdLine = result.stdout.split('\n').find((line) => line.includes('precmd_functions=')) ?? ''
  const preexecLine = result.stdout.split('\n').find((line) => line.includes('preexec_functions=')) ?? ''
  assert.equal(precmdLine.match(/__radius_emit_command_end/g)?.length, 1)
  assert.equal(preexecLine.match(/__radius_emit_command_start/g)?.length, 1)
})

test('zsh marks prompts for redraw without duplicating markers or changing visible text', {
  skip: zshProbe.status !== 0,
}, () => {
  const integration = createCwdIntegrationCommand('/bin/zsh')!
  const result = spawnSync('zsh', ['-dfc', [
    "PS1='custom %n > '",
    integration.trimEnd(),
    integration.trimEnd(),
    '__radius_emit_command_end',
    'print -r -- "PROMPT=$PS1"',
    '__radius_emit_command_start echo',
    "PS1='replacement > '; __radius_emit_command_end",
    'print -r -- "REPLACEMENT=$PS1"',
    "unsetopt promptpercent; PS1='literal > '; __radius_emit_command_end",
    'print -r -- "LITERAL=$PS1"',
  ].join('\n')], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const mark = '%{\x1b]133;A\x07%}'
  assert(result.stdout.includes(`PROMPT=${mark}custom %n > \n`))
  assert(result.stdout.includes(`REPLACEMENT=${mark}replacement > \n`))
  assert(result.stdout.includes('LITERAL=literal > \n'))
  assert(result.stdout.includes('\x1b]133;C\x07'))
})

test('bash terminal integration is idempotent and has no detachable cwd helper', {
  skip: bashProbe.status !== 0,
}, () => {
  const integration = createCwdIntegrationCommand('/bin/bash')
  assert.ok(integration)

  const result = spawnSync('bash', ['--noprofile', '--norc', '-c', [
    integration.trimEnd(),
    integration.trimEnd(),
    'unset -f __radius_emit_cwd 2>/dev/null || true',
    '__radius_emit_command_end',
    'declare -p PROMPT_COMMAND',
  ].join('\n')], { encoding: 'utf8' })

  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /command not found/)
  assert.ok(result.stdout.includes('\x1b]777;radius-command:end\x07'))
  assert.ok(result.stdout.includes('\x1b]7;file://'))

  const promptCommandLine = result.stdout.split('\n').find((line) => line.includes('PROMPT_COMMAND=')) ?? ''
  assert.equal(promptCommandLine.match(/__radius_emit_command_end/g)?.length, 1)
})

test('terminal session tracks active foreground commands from shell integration markers', async () => {
  const source = await readFile(sessionPath, 'utf8')
  const cwdIntegrationSource = await readFile(cwdIntegrationPath, 'utf8')

  assert.match(
    cwdIntegrationSource,
    /TerminalCommandOscTracker/,
    'terminal shell integration should expose a command marker tracker',
  )
  assert.match(
    source,
    /commandOscTracker\.consume\(data[\s\S]*setCommandRunning\(running, commandName\)/,
    'terminal session should update commandRunning from shell integration data',
  )
  assert.match(
    source,
    /private setCommandRunning\(commandRunning: boolean, commandName: string \| null[\s\S]*terminalStateChannel\(this\.snapshot\.id\)/,
    'commandRunning changes should broadcast terminal state snapshots',
  )

  const commandStates: boolean[] = []
  const tracker = new TerminalCommandOscTracker()
  assert.equal(
    tracker.consume('before \x1b]777;radius-command:start\x07after', (running) => commandStates.push(running)),
    'before after',
  )
  assert.equal(
    tracker.consume(' split \x1b]777;radius-command:e', (running) => commandStates.push(running)),
    ' split ',
  )
  assert.equal(
    tracker.consume('nd\x07 done', (running) => commandStates.push(running)),
    ' done',
  )
  assert.deepEqual(commandStates, [true, false])
})

test('terminal session tracks the foreground command name and OSC title', async () => {
  const source = await readFile(sessionPath, 'utf8')

  assert.match(
    source,
    /titleOscTracker\.consume\(dataWithoutProjectScriptOsc[\s\S]*updateTitle\(title\)/,
    'terminal session should track OSC 0/2 titles from PTY data',
  )
  assert.match(
    source,
    /this\.snapshot\.title = title[\s\S]*terminalStateChannel\(this\.snapshot\.id\)/,
    'title changes should update the snapshot and broadcast terminal state',
  )

  const commands: Array<[boolean, string | null]> = []
  const commandTracker = new TerminalCommandOscTracker()
  assert.equal(
    commandTracker.consume(
      '\x1b]777;radius-command:start;claude\x07run',
      (running, commandName) => commands.push([running, commandName]),
    ),
    'run',
  )
  assert.equal(
    commandTracker.consume(
      '\x1b]777;radius-command:end\x07',
      (running, commandName) => commands.push([running, commandName]),
    ),
    '',
  )
  assert.deepEqual(commands, [[true, 'claude'], [false, null]])

  const titles: string[] = []
  const titleTracker = new TerminalTitleOscTracker()
  titleTracker.consume('\x1b]0;✳ Fix logout issue\x07', (title) => titles.push(title))
  titleTracker.consume('\x1b]2;split ti', (title) => titles.push(title))
  titleTracker.consume('tle\x1b\\', (title) => titles.push(title))
  assert.deepEqual(titles, ['✳ Fix logout issue', 'split title'])
})

test('control-backtick opens the terminal split instead of registering a retired toggle', async () => {
  const source = await readFile(shortcutsPath, 'utf8')

  assert.doesNotMatch(source, /'terminal\.toggle'/)
  assert.match(source, /'terminal\.split-down'/)
  assert.match(source, /accelerator: 'Control\+`'/)
})

test('project script completion markers are stripped and survive split chunks', () => {
  const completions: Array<[string, number]> = []
  const tracker = new TerminalProjectScriptOscTracker()
  assert.equal(
    tracker.consume('setup output\n\x1b]777;radius-project-script:run-123:', (id, code) => {
      completions.push([id, code])
    }),
    'setup output\n',
  )
  assert.equal(
    tracker.consume('17\x07prompt', (id, code) => completions.push([id, code])),
    'prompt',
  )
  assert.deepEqual(completions, [['run-123', 17]])
})

test('terminal OSC trackers keep cwd markers whose introducer is split across PTY chunks', () => {
  const marker = '\x1b]7;file://localhost/Users/example/split\x07'
  for (let splitAt = 1; splitAt < marker.length; splitAt += 1) {
    const cwds: string[] = []
    const tracker = new TerminalCwdOscTracker()
    tracker.consume(marker.slice(0, splitAt), (cwd) => cwds.push(cwd))
    tracker.consume(marker.slice(splitAt), (cwd) => cwds.push(cwd))
    assert.deepEqual(cwds, ['/Users/example/split'], `split at ${splitAt}`)
  }
})

test('terminal command OSC trackers strip markers split anywhere across PTY chunks', () => {
  const marker = '\x1b]777;radius-command:start;claude\x07'
  for (let splitAt = 1; splitAt < marker.length; splitAt += 1) {
    const states: Array<[boolean, string | null]> = []
    const tracker = new TerminalCommandOscTracker()
    const visible = tracker.consume(`before ${marker.slice(0, splitAt)}`, (running, commandName) => {
      states.push([running, commandName])
    }) + tracker.consume(`${marker.slice(splitAt)} after`, (running, commandName) => {
      states.push([running, commandName])
    })
    assert.equal(visible, 'before  after', `split at ${splitAt}`)
    assert.deepEqual(states, [[true, 'claude']], `split at ${splitAt}`)
  }
})

test('terminal title OSC trackers keep titles whose introducer is split across PTY chunks', () => {
  const marker = '\x1b]2;split title\x07'
  for (let splitAt = 1; splitAt < marker.length; splitAt += 1) {
    const titles: string[] = []
    const tracker = new TerminalTitleOscTracker()
    tracker.consume(marker.slice(0, splitAt), (title) => titles.push(title))
    tracker.consume(marker.slice(splitAt), (title) => titles.push(title))
    assert.deepEqual(titles, ['split title'], `split at ${splitAt}`)
  }
})

test('terminal project script OSC trackers strip markers split anywhere across PTY chunks', () => {
  const marker = '\x1b]777;radius-project-script:run-123:17\x07'
  for (let splitAt = 1; splitAt < marker.length; splitAt += 1) {
    const completions: Array<[string, number]> = []
    const tracker = new TerminalProjectScriptOscTracker()
    const visible = tracker.consume(`setup\n${marker.slice(0, splitAt)}`, (id, code) => {
      completions.push([id, code])
    }) + tracker.consume(`${marker.slice(splitAt)}prompt`, (id, code) => {
      completions.push([id, code])
    })
    assert.equal(visible, 'setup\nprompt', `split at ${splitAt}`)
    assert.deepEqual(completions, [['run-123', 17]], `split at ${splitAt}`)
  }
})
