import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type {
  ClientSideConnection,
  ContentBlock,
  LoadSessionResponse,
} from '@agentclientprotocol/sdk'

import { acpPrompt, hasAcpPromptInput } from '../../src/main/lib/acp/input.ts'
import { discoverAcpModels } from '../../src/main/lib/acp/model-catalog.ts'
import { requestAcpPermission, type PermissionReply } from '../../src/main/lib/acp/permissions.ts'
import { closeAllAcpSessions, runAcpTurn } from '../../src/main/lib/acp/runner.ts'
import { AcpSession } from '../../src/main/lib/acp/session.ts'
import { applyAcpApprovalMode, applyAcpModel } from '../../src/main/lib/acp/session-config.ts'
import { AcpTranscript } from '../../src/main/lib/acp/transcript.ts'
import type {
  RuntimeAgentCanonicalEventInput,
  RuntimeAgentTurnStartInput,
} from '../../src/main/lib/agent-runtime/extensions/types.ts'
import { defaultAgentChatDbPath, openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { harnessProviderForRuntimeModel } from '../../src/main/lib/chat/plan-continuation-runtime.ts'
import { newtabRuntimeModelId } from '../../src/renderer/internal-pages/newtab/helpers/control-options.ts'
import {
  applyRuntimeProviderModelsFromSettingsPreferences,
  modelPickerIdForRuntimeModel,
  modelsForProvider,
  providerForRuntimeModel,
} from '../../src/shared/chat/browser-shell-runtime-provider-data.ts'
import { resolveBrowserShellRuntimeSelectionForModelSelection, DEFAULT_BROWSER_SHELL_RUNTIME_SELECTION } from '../../src/shared/chat/browser-shell-runtime-selection.ts'
import type {
  BrowserShellChatEndPayload,
  BrowserShellChatMode,
  BrowserShellPermissionMode,
} from '../../src/shared/chat/contracts.ts'

async function withIsolatedRadiusHome<T>(fn: (homeDir: string) => Promise<T>): Promise<T> {
  const previous = process.env.RADIUS_HOME
  const tempHome = await mkdtemp(join(tmpdir(), 'radius-acp-home-'))
  process.env.RADIUS_HOME = tempHome
  try {
    return await fn(tempHome)
  } finally {
    await closeAllAcpSessions()
    if (previous === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previous
    await rm(tempHome, { recursive: true, force: true })
  }
}

function makeTurnInput(options: {
  cwd: string
  provider: string
  model: string
  conversationId: string
  requestId: string
  messageId?: string
  text: string
  priorMessages?: Array<{ id: string; role: 'user' | 'assistant'; text: string }>
  permissionMode?: BrowserShellPermissionMode
  chatMode?: BrowserShellChatMode
  events: RuntimeAgentCanonicalEventInput[]
}): { input: RuntimeAgentTurnStartInput; ended: Promise<BrowserShellChatEndPayload> } {
  let resolveEnded!: (payload: BrowserShellChatEndPayload) => void
  const ended = new Promise<BrowserShellChatEndPayload>(resolve => {
    resolveEnded = resolve
  })
  const history = (options.priorMessages ?? []).map(msg => ({
    id: msg.id,
    role: msg.role,
    parts: [{ type: 'text' as const, text: msg.text }],
  }))
  const userMessage = {
    id: options.messageId ?? `msg-${options.requestId}`,
    role: 'user' as const,
    parts: [{ type: 'text' as const, text: options.text }],
  }
  const input: RuntimeAgentTurnStartInput = {
    requestId: options.requestId,
    chatId: 'chat-test',
    cwd: options.cwd,
    runId: `run-${options.requestId}`,
    request: {
      requestId: options.requestId,
      conversationId: options.conversationId,
      sessionId: 'ui-session-test',
      context: {
        identity: {
          browserTabId: 1,
          conversationId: options.conversationId,
          sessionId: 'ui-session-test',
          scopeId: 'scope-test',
          persistenceRootPath: options.cwd,
          cwdPath: options.cwd,
        },
        runtime: {
          provider: options.provider,
          model: options.model,
          intelligenceLevel: 'medium',
          speed: 'standard',
          agentExecutionMode: 'project',
          permissionMode: options.permissionMode ?? 'ask',
          chatMode: options.chatMode ?? 'agent',
        },
        openBrowserTabs: [],
      },
      request: {
        id: options.conversationId,
        scopeId: 'scope-test',
        model: options.model,
        messages: [...history, userMessage],
      },
    },
    sink: {
      emitEvent() {},
      emitCanonicalEvents(batch) {
        options.events.push(...batch)
      },
      end(payload) {
        resolveEnded(payload)
      },
      authFallback() {},
    },
  }
  return { input, ended }
}

function spawnMockAcpServer(logPath: string, behavior: {
  httpMcp?: boolean
  supportsResume?: boolean
  rejectLoadAsStale?: boolean
  advertisePlanMode?: boolean
  startupBanner?: string
  modes?: LoadSessionResponse['modes']
  emitCommandsDelayMs?: number
  replyText?: string
  failPromptMessage?: string
  replayConfigOnLoad?: boolean
  postTurnStrayChunkMs?: number
}) {
  const script = `
    import { appendFileSync } from 'node:fs'
    import { createInterface } from 'node:readline'

    const behavior = ${JSON.stringify(behavior)}
    const logPath = ${JSON.stringify(logPath)}
    let sessionCounter = 0

    const write = (msg) => {
      process.stdout.write(JSON.stringify(msg) + '\\n')
    }
    const log = (entry) => {
      appendFileSync(logPath, JSON.stringify(entry) + '\\n')
    }

    const configOptions = [
      {
        id: 'model',
        category: 'model',
        name: 'Model',
        type: 'select',
        currentValue: 'mock/fast',
        options: [
          { value: 'mock/fast', name: 'Mock Fast' },
          { value: 'mock/smart', name: 'Mock Smart' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        name: 'Thinking',
        type: 'select',
        currentValue: 'medium',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
      ...(behavior.advertisePlanMode ? [{
        id: 'mode',
        category: 'mode',
        name: 'Mode',
        type: 'select',
        currentValue: 'default',
        options: [
          { value: 'default', name: 'Default' },
          { value: 'plan', name: 'Plan' },
          { value: 'auto', name: 'Auto' },
        ],
      }] : []),
    ]

    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
    rl.on('line', (line) => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      log({ method: msg.method, params: msg.params })
      if (msg.method === 'initialize') {
        write({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: msg.params.protocolVersion,
            agentInfo: { name: 'mock-acp', title: 'Mock ACP', version: '1.0.0' },
            agentCapabilities: {
              loadSession: true,
              sessionCapabilities: behavior.supportsResume ? { resume: {} } : {},
              mcpCapabilities: { http: behavior.httpMcp === true, sse: false },
              promptCapabilities: { image: true, embeddedContext: true },
            },
          },
        })
        return
      }
      if (msg.method === 'session/new') {
        sessionCounter += 1
        const sessionId = 'sess-' + Date.now() + '-' + sessionCounter
        write({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId,
            ...(behavior.modes ? { modes: behavior.modes } : {}),
            configOptions,
            ...(behavior.startupBanner ? { _meta: { adapter: { startupInfo: behavior.startupBanner } } } : {}),
          },
        })
        if (behavior.startupBanner) {
          setTimeout(() => {
            write({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: behavior.startupBanner },
                },
              },
            })
          }, 5)
        }
        if (typeof behavior.emitCommandsDelayMs === 'number') {
          setTimeout(() => {
            write({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId,
                update: {
                  sessionUpdate: 'available_commands_update',
                  availableCommands: [
                    { name: '/compact', description: 'Compact context' },
                    { name: '/compact', description: 'Duplicate entry ignored' },
                    { name: '/login', description: 'TUI login picker should be filtered' },
                    { name: 'theme', description: 'TUI theme picker should be filtered' },
                    { name: 'review', description: 'Review diff', input: { hint: '[scope]' } },
                  ],
                },
              },
            })
          }, behavior.emitCommandsDelayMs)
        }
        return
      }
      if (msg.method === 'session/load' || msg.method === 'session/resume') {
        if (behavior.rejectLoadAsStale) {
          write({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'Invalid params: Unknown sessionId: ' + msg.params.sessionId },
          })
          return
        }
        const sessionId = msg.params.sessionId
        write({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'replayed history chunk should be ignored' },
            },
          },
        })
        if (behavior.replayConfigOnLoad) {
          write({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: {
                sessionUpdate: 'config_option_update',
                configOptions: [
                  {
                    id: 'model',
                    category: 'model',
                    name: 'Model',
                    type: 'select',
                    currentValue: 'mock/smart',
                    options: [
                      { value: 'mock/fast', name: 'Mock Fast' },
                      { value: 'mock/smart', name: 'Mock Smart' },
                    ],
                  },
                ],
              },
            },
          })
          write({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: {
                sessionUpdate: 'current_mode_update',
                currentModeId: 'auto',
              },
            },
          })
          write({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              modes: {
                currentModeId: 'default',
                availableModes: [
                  { id: 'default', name: 'Default' },
                  { id: 'auto', name: 'Auto' },
                ],
              },
            },
          })
          return
        }
        write({
          jsonrpc: '2.0',
          id: msg.id,
          result: { configOptions },
        })
        return
      }
      if (msg.method === 'session/set_config_option') {
        write({ jsonrpc: '2.0', id: msg.id, result: { configOptions } })
        return
      }
      if (msg.method === 'session/set_mode') {
        write({ jsonrpc: '2.0', id: msg.id, result: {} })
        return
      }
      if (msg.method === 'session/prompt') {
        if (behavior.failPromptMessage) {
          write({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: behavior.failPromptMessage } })
          return
        }
        const sessionId = msg.params.sessionId
        setTimeout(() => {
          write({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: behavior.replyText ?? 'OK' },
              },
            },
          })
          write({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: { sessionUpdate: 'usage_update', used: 12, size: 1000 },
            },
          })
          write({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          if (typeof behavior.postTurnStrayChunkMs === 'number') {
            setTimeout(() => {
              write({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: 'stray post-turn chunk' },
                  },
                },
              })
            }, behavior.postTurnStrayChunkMs)
          }
        }, 20)
        return
      }
      write({ jsonrpc: '2.0', id: msg.id, result: {} })
    })
  `
  return spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

async function readWireLog(logPath: string): Promise<Array<{ method: string; params?: Record<string, unknown> }>> {
  const raw = await readFile(logPath, 'utf8')
  return raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { method: string; params?: Record<string, unknown> })
}

test('ACP session omits mcpServers when mcpCapabilities.http is false and suppresses startup banner', async () => {
  await withIsolatedRadiusHome(async (homeDir) => {
    const cwd = join(homeDir, 'workspace')
    const logPath = join(homeDir, 'wire.jsonl')
    await mkdir(cwd, { recursive: true })
    const events: RuntimeAgentCanonicalEventInput[] = []
    const { input, ended } = makeTurnInput({
      cwd,
      provider: 'mock-beta',
      model: 'mock-beta:mock/fast',
      conversationId: 'conv-banner',
      requestId: 'req-banner',
      text: 'Reply with OK',
      events,
    })

    await runAcpTurn(input, {
      provider: 'mock-beta',
      label: 'Mock Beta ACP',
      needsBrowserMcp: true,
      spawnAcp: () => spawnMockAcpServer(logPath, {
        httpMcp: false,
        startupBanner: 'startup banner that must stay hidden',
        replyText: 'OK',
      }),
    })
    const result = await ended
    assert.deepEqual(result, { ok: true, reason: 'completed' })

    const wire = await readWireLog(logPath)
    const newSession = wire.find(entry => entry.method === 'session/new')
    assert.deepEqual(newSession?.params?.mcpServers, [])

    const completedMessages = events.filter(event => event.kind === 'message.completed')
    assert.equal(completedMessages.length, 1)
    assert.equal(completedMessages[0]?.payload?.text, 'OK')
  })
})

test('applyAcpApprovalMode guards non-permission legacy modes and switches Plan/Auto modes cleanly', async () => {
  const calls: Array<{ method: string; value: string }> = []
  const fakeAcp: Pick<ClientSideConnection, 'setSessionConfigOption' | 'setSessionMode'> = {
    async setSessionConfigOption(params) {
      calls.push({ method: 'setSessionConfigOption', value: String(params.value) })
      return {
        configOptions: [{
          id: 'mode',
          category: 'mode',
          name: 'Mode',
          type: 'select',
          currentValue: String(params.value),
          options: [
            { value: 'default', name: 'Default' },
            { value: 'plan', name: 'Plan' },
            { value: 'auto', name: 'Auto' },
          ],
        }],
      }
    },
    async setSessionMode(params) {
      calls.push({ method: 'setSessionMode', value: params.modeId })
      return {}
    },
  }
  const thinkingModesSession: LoadSessionResponse = {
    modes: {
      currentModeId: 'medium',
      availableModes: [
        { id: 'default', name: 'Default' },
        { id: 'low', name: 'Low' },
        { id: 'medium', name: 'Medium' },
        { id: 'high', name: 'High' },
      ],
    },
  }
  await applyAcpApprovalMode(fakeAcp, 'sess-1', thinkingModesSession, 'auto-approve', 'plan')
  await applyAcpApprovalMode(fakeAcp, 'sess-1', thinkingModesSession, 'default', 'agent')
  assert.deepEqual(calls, [])

  const configOptionSession: LoadSessionResponse = {
    modes: thinkingModesSession.modes,
    configOptions: [{
      id: 'mode',
      category: 'mode',
      name: 'Mode',
      type: 'select',
      currentValue: 'default',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'plan', name: 'Plan' },
        { value: 'auto', name: 'Auto' },
      ],
    }],
  }
  const inPlan = await applyAcpApprovalMode(fakeAcp, 'sess-2', configOptionSession, 'auto-approve', 'plan')
  // Non-permission legacy modes must not be overwritten when syncing configOptions.
  assert.equal(inPlan.modes?.currentModeId, 'medium')
  const inAuto = await applyAcpApprovalMode(fakeAcp, 'sess-2', inPlan, 'auto-approve', 'agent')
  await applyAcpApprovalMode(fakeAcp, 'sess-2', inAuto, 'ask', 'agent')
  assert.deepEqual(calls, [
    { method: 'setSessionConfigOption', value: 'plan' },
    { method: 'setSessionConfigOption', value: 'auto' },
    { method: 'setSessionConfigOption', value: 'default' },
  ])

  // Adapters whose normal mode is 'agent' (not 'default') must exit Plan mode cleanly.
  const agentPlanCalls: string[] = []
  const agentPlanAcp: Pick<ClientSideConnection, 'setSessionConfigOption' | 'setSessionMode'> = {
    async setSessionConfigOption(params) {
      agentPlanCalls.push(String(params.value))
      return {
        configOptions: [{
          id: 'mode',
          category: 'mode',
          name: 'Mode',
          type: 'select',
          currentValue: String(params.value),
          options: [
            { value: 'agent', name: 'Agent' },
            { value: 'plan', name: 'Plan' },
          ],
        }],
      }
    },
    async setSessionMode() { return {} },
  }
  const agentPlanSession: LoadSessionResponse = {
    configOptions: [{
      id: 'mode',
      category: 'mode',
      name: 'Mode',
      type: 'select',
      currentValue: 'agent',
      options: [
        { value: 'agent', name: 'Agent' },
        { value: 'plan', name: 'Plan' },
      ],
    }],
  }
  const enteredPlan = await applyAcpApprovalMode(agentPlanAcp, 'sess-3', agentPlanSession, 'ask', 'plan')
  const exitedPlan = await applyAcpApprovalMode(agentPlanAcp, 'sess-3', enteredPlan, 'ask', 'agent')
  assert.deepEqual(agentPlanCalls, ['plan', 'agent'])
  assert.equal(exitedPlan.configOptions?.[0]?.type === 'select' ? exitedPlan.configOptions[0].currentValue : undefined, 'agent')
})

test('applyAcpModel rejects removed dated models unless allowLegacyVariants is enabled', async () => {
  const session: LoadSessionResponse = {
    configOptions: [{
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select',
      currentValue: 'anthropic/claude-haiku-4-5',
      options: [{ value: 'anthropic/claude-haiku-4-5', name: 'Claude Haiku 4.5' }],
    }],
  }
  const acp: Pick<ClientSideConnection, 'setSessionConfigOption' | 'unstable_setSessionModel'> = {
    async setSessionConfigOption() {
      return { configOptions: session.configOptions ?? [] }
    },
    async unstable_setSessionModel() {
      return {}
    },
  }

  await assert.rejects(
    applyAcpModel(acp, 'sess', session, 'mock-beta:anthropic/claude-haiku-4-5-20251001', 'high', {
      provider: 'mock-beta',
      label: 'Mock Beta ACP',
    }),
    /no longer available for this Mock Beta ACP session/,
  )

  const legacyAllowed = await applyAcpModel(
    acp,
    'sess',
    session,
    'antigravity:anthropic/claude-haiku-4-5-high',
    'low',
    { provider: 'antigravity', label: 'Antigravity', allowLegacyVariants: true },
  )
  assert.ok(legacyAllowed)
})

test('acpPrompt respects PromptCapabilities.image and embeddedContext settings', async () => {
  const startRequest: RuntimeAgentTurnStartInput['request'] = {
    requestId: 'req-cap',
    conversationId: 'conv-cap',
    sessionId: 'sess-cap',
    context: {
      identity: {
        browserTabId: 1,
        conversationId: 'conv-cap',
        sessionId: 'sess-cap',
        scopeId: 'scope-cap',
        persistenceRootPath: '/tmp',
        cwdPath: '/tmp',
      },
      runtime: {
        provider: 'mock',
        model: 'mock-default',
        intelligenceLevel: 'medium',
        speed: 'standard',
        agentExecutionMode: 'project',
      },
      openBrowserTabs: [],
    },
    request: {
      id: 'conv-cap',
      scopeId: 'scope-cap',
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Check inputs' }] }],
      imageAttachments: [{
        id: 'img-1',
        originalName: 'dot.png',
        mimeType: 'image/png',
        size: 8,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      }],
      attachments: [{
        id: 'txt-1',
        originalName: 'note.txt',
        mimeType: 'text/plain',
        size: 5,
        dataUrl: `data:text/plain;base64,${Buffer.from('hello').toString('base64')}`,
      }],
    },
  }

  const rich: ContentBlock[] = await acpPrompt(startRequest, true, { image: true, embeddedContext: true })
  assert.ok(rich.some(block => block.type === 'image'))
  assert.ok(rich.some(block => block.type === 'resource'))

  const restricted: ContentBlock[] = await acpPrompt(startRequest, true, { image: false, embeddedContext: false })
  assert.equal(restricted.some(block => block.type === 'image'), false)
  assert.equal(restricted.some(block => block.type === 'resource'), false)
  assert.ok(restricted.some(block => block.type === 'text' && block.text.includes('[note.txt]\nhello')))
})

test('AcpTranscript handles unknown sessionUpdate events and unknown tool kinds safely', () => {
  const events: RuntimeAgentCanonicalEventInput[] = []
  const { input } = makeTurnInput({
    cwd: '/tmp',
    provider: 'mock-alpha',
    model: 'mock-alpha:k',
    conversationId: 'conv-tr',
    requestId: 'req-tr',
    text: 'hi',
    events,
  })
  const transcript = new AcpTranscript(input, 'run-tr', { provider: 'mock-alpha', label: 'Mock Alpha ACP' })

  transcript.update({ sessionUpdate: 'session_info_update', title: 'New Title' } as unknown as Parameters<AcpTranscript['update']>[0])
  transcript.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'tool-1',
    title: 'Future tool',
    kind: 'other',
    status: 'completed',
  })
  transcript.update({ sessionUpdate: 'usage_update', used: 50, size: 200 })
  transcript.finish()

  assert.ok(events.some(event => event.kind === 'tool.started'))
  assert.ok(events.some(event => event.kind === 'tool.completed'))
  assert.ok(events.some(event => event.kind === 'context.updated' && event.payload?.usedTokens === 50))
})

test('discoverAcpModels curates TUI slash commands, detects Plan mode, and stamps cacheFingerprint', async () => {
  await withIsolatedRadiusHome(async (homeDir) => {
    const logPath = join(homeDir, 'discover.jsonl')
    const baseCatalog = {
      provider: 'mock-alpha',
      label: 'Mock Alpha ACP',
      shortLabel: 'Alpha',
      defaultModel: 'mock-alpha-default',
      chatModes: ['agent' as const],
      models: [{ id: 'mock-alpha-default', label: 'Default' }],
    }
    const discovered = await discoverAcpModels(
      baseCatalog,
      homeDir,
      async () => spawnMockAcpServer(logPath, { httpMcp: true, advertisePlanMode: true, emitCommandsDelayMs: 25 }),
      { label: 'Mock Alpha ACP', waitForCommandsMs: 300, cacheFingerprint: 'fp-123' },
    )
    assert.equal(discovered.cacheFingerprint, 'fp-123')
    assert.equal(discovered.permissions, undefined)
    assert.deepEqual(discovered.chatModes, ['agent', 'plan'])
    assert.equal(discovered.providerDefaultModel, 'mock-alpha:mock/fast')
    assert.equal(discovered.models[1]?.thinking, true)
    assert.deepEqual(discovered.models[1]?.supportedThinkingLevels, ['low', 'medium', 'high'])
    assert.deepEqual(discovered.commands, [
      { name: 'compact', description: 'Compact context', handling: { kind: 'passthrough', invoke: 'immediate' } },
      { name: 'review', description: 'Review diff', argumentHint: '[scope]', handling: { kind: 'passthrough', invoke: 'composed' } },
    ])
  })
})

test('acp_sessions isolates providers and recovers stale deleted sessions with historical context', async () => {
  await withIsolatedRadiusHome(async (homeDir) => {
    const cwd = join(homeDir, 'workspace')
    const alphaLog = join(homeDir, 'alpha-wire.jsonl')
    const betaLog = join(homeDir, 'beta-wire.jsonl')
    await mkdir(cwd, { recursive: true })
    const convId = 'conv-shared-id'

    const runOne = async (opts: {
      provider: string
      label: string
      logPath: string
      supportsResume: boolean
      rejectLoadAsStale?: boolean
      requestId: string
      priorMessages?: Array<{ id: string; role: 'user' | 'assistant'; text: string }>
    }) => {
      const events: RuntimeAgentCanonicalEventInput[] = []
      const { input, ended } = makeTurnInput({
        cwd,
        provider: opts.provider,
        model: `${opts.provider}:mock/fast`,
        conversationId: convId,
        requestId: opts.requestId,
        text: `hello-${opts.requestId}`,
        priorMessages: opts.priorMessages,
        events,
      })
      await runAcpTurn(input, {
        provider: opts.provider,
        label: opts.label,
        sessionTable: 'acp_sessions',
        needsBrowserMcp: false,
        spawnAcp: () => spawnMockAcpServer(opts.logPath, {
          supportsResume: opts.supportsResume,
          rejectLoadAsStale: opts.rejectLoadAsStale,
          replyText: 'OK',
        }),
      })
      const result = await ended
      assert.equal(result.ok, true)
      return events
    }

    await runOne({ provider: 'mock-alpha', label: 'Mock Alpha ACP', logPath: alphaLog, supportsResume: true, requestId: 'req-a1' })
    await runOne({ provider: 'mock-beta', label: 'Mock Beta ACP', logPath: betaLog, supportsResume: false, requestId: 'req-b1' })
    await closeAllAcpSessions()

    const db = openAgentChatDatabase({ dbPath: defaultAgentChatDbPath() })
    const rowsBefore = db.prepare('SELECT provider, session_id FROM acp_sessions ORDER BY provider').all() as Array<{ provider: string; session_id: string }>
    assert.deepEqual(rowsBefore.map(r => r.provider), ['mock-alpha', 'mock-beta'])
    const staleBetaSessionId = rowsBefore.find(r => r.provider === 'mock-beta')?.session_id

    // Alpha resumes normally; Beta hits Unknown sessionId (-32602) and falls back to session/new with recoveredHistory.
    await runOne({ provider: 'mock-alpha', label: 'Mock Alpha ACP', logPath: alphaLog, supportsResume: true, requestId: 'req-a2' })
    await runOne({
      provider: 'mock-beta',
      label: 'Mock Beta ACP',
      logPath: betaLog,
      supportsResume: false,
      rejectLoadAsStale: true,
      requestId: 'req-b2',
      priorMessages: [
        { id: 'msg-req-b1', role: 'user', text: 'earlier question' },
        { id: 'msg-ans-b1', role: 'assistant', text: 'earlier answer' },
      ],
    })

    const alphaWire = await readWireLog(alphaLog)
    const betaWire = await readWireLog(betaLog)
    assert.ok(alphaWire.some(entry => entry.method === 'session/resume'))
    assert.ok(betaWire.some(entry => entry.method === 'session/load'))
    assert.equal(betaWire.filter(entry => entry.method === 'session/new').length, 2)

    const secondBetaPrompt = betaWire.filter(entry => entry.method === 'session/prompt')[1]?.params?.prompt as ContentBlock[] | undefined
    assert.ok(secondBetaPrompt?.some(block => (
      block.type === 'resource'
      && 'text' in block.resource
      && block.resource.text.includes('earlier question')
    )), 'expected recovered conversation history after stale session fallback')

    const rowsAfter = db.prepare('SELECT provider, session_id FROM acp_sessions ORDER BY provider').all() as Array<{ provider: string; session_id: string }>
    const updatedBetaSessionId = rowsAfter.find(r => r.provider === 'mock-beta')?.session_id
    assert.notEqual(updatedBetaSessionId, staleBetaSessionId)
  })
})

test('runAcpTurn prefixes generic ACP errors with label while preserving raw errors when disabled', async () => {
  await withIsolatedRadiusHome(async (homeDir) => {
    const logPath = join(homeDir, 'err.jsonl')
    const events1: RuntimeAgentCanonicalEventInput[] = []
    const turn1 = makeTurnInput({
      cwd: homeDir,
      provider: 'mock-alpha',
      model: 'mock-alpha:mock/fast',
      conversationId: 'conv-err-1',
      requestId: 'req-err-1',
      text: 'trigger failure',
      events: events1,
    })
    await runAcpTurn(turn1.input, {
      provider: 'mock-alpha',
      label: 'Mock Alpha ACP',
      spawnAcp: () => spawnMockAcpServer(logPath, { failPromptMessage: 'Backend rate limit exceeded' }),
    })
    const res1 = await turn1.ended
    assert.equal(res1.ok, false)
    assert.equal(res1.reason === 'error' ? res1.message : '', '[Mock Alpha ACP] Backend rate limit exceeded')

    const events2: RuntimeAgentCanonicalEventInput[] = []
    const turn2 = makeTurnInput({
      cwd: homeDir,
      provider: 'antigravity',
      model: 'antigravity:mock/fast',
      conversationId: 'conv-err-2',
      requestId: 'req-err-2',
      text: 'trigger failure',
      events: events2,
    })
    await runAcpTurn(turn2.input, {
      provider: 'antigravity',
      label: 'Antigravity',
      prefixErrorWithLabel: false,
      spawnAcp: () => spawnMockAcpServer(logPath, { failPromptMessage: 'Raw CLI error' }),
    })
    const res2 = await turn2.ended
    assert.equal(res2.ok, false)
    assert.equal(res2.reason === 'error' ? res2.message : '', 'Raw CLI error')
  })
})

test('colon-prefixed ACP model routing and default alias hiding hold for ACP providers', () => {
  // Colon-prefixed models with embedded slashes must route to the ACP provider, not `<provider>:<vendor>`.
  assert.equal(providerForRuntimeModel('antigravity-default'), 'antigravity')
  assert.equal(providerForRuntimeModel('antigravity:vendor/model-v1'), 'antigravity')
  // Bare colon-tagged non-ACP model IDs (e.g. Ollama / Bedrock) must not be misparsed as providers.
  assert.equal(providerForRuntimeModel('llama3.2:latest'), undefined)
  assert.equal(providerForRuntimeModel('anthropic.claude-3-5-sonnet-20241022-v2:0'), undefined)
  assert.equal(providerForRuntimeModel('ollama/llama3.2:latest'), 'ollama')
  assert.equal(harnessProviderForRuntimeModel('antigravity-default'), 'antigravity')
  assert.equal(harnessProviderForRuntimeModel('antigravity:vendor/model-v1'), 'antigravity')

  // Renderer picker hides <provider>-default once live models with providerDefaultModel arrive,
  // and registered non-Antigravity ACP catalogs route colon-prefixed models cleanly.
  try {
    applyRuntimeProviderModelsFromSettingsPreferences({
      agentHarnessRuntimeCatalogs: {
        antigravity: {
          provider: 'antigravity',
          label: 'Antigravity',
          shortLabel: 'Antigravity',
          defaultModel: 'antigravity-default',
          providerDefaultModel: 'antigravity:vendor/model-v1',
          chatModes: ['agent', 'plan'],
          models: [
            { id: 'antigravity-default', label: 'Default' },
            { id: 'antigravity:vendor/model-v1', label: 'Model V1', providerDefault: true },
          ],
        },
        'mock-acp': {
          provider: 'mock-acp',
          label: 'Mock ACP',
          shortLabel: 'Mock',
          defaultModel: 'mock-acp-default',
          models: [
            { id: 'mock-acp-default', label: 'Default' },
            { id: 'mock-acp:vendor/nested/model', label: 'Nested Model' },
          ],
        },
      },
    })
    assert.equal(providerForRuntimeModel('mock-acp:vendor/nested/model'), 'mock-acp')
    assert.equal(modelPickerIdForRuntimeModel('antigravity-default'), 'antigravity:vendor/model-v1')
    assert.deepEqual(modelsForProvider('antigravity').map(m => m.id), ['antigravity:vendor/model-v1'])
    assert.equal(newtabRuntimeModelId('antigravity', undefined, 'antigravity-default'), 'antigravity-default')
    const picked = resolveBrowserShellRuntimeSelectionForModelSelection({
      runtime: DEFAULT_BROWSER_SHELL_RUNTIME_SELECTION,
      selection: { model: 'antigravity:vendor/model-v1' },
    })
    assert.equal(picked.provider, 'antigravity')
    assert.equal(picked.model, 'antigravity:vendor/model-v1')
  } finally {
    applyRuntimeProviderModelsFromSettingsPreferences(null)
  }
})

test('requestAcpPermission never auto-selects allow_always when allow_once is absent', async () => {
  await withIsolatedRadiusHome(async (homeDir) => {
    const cwd = join(homeDir, 'workspace')
    await mkdir(cwd, { recursive: true })
    for (const permissionMode of ['auto-accept-edits', 'bypass'] as const) {
      const events: RuntimeAgentCanonicalEventInput[] = []
      const pending = new Map<string, PermissionReply>()
      const { input } = makeTurnInput({
        cwd,
        provider: 'mock-acp',
        model: 'mock-acp:mock/fast',
        conversationId: `conv-perm-${permissionMode}`,
        requestId: `req-perm-${permissionMode}`,
        text: 'edit file',
        permissionMode,
        events,
      })
      input.sink.emitCanonicalEvents = (batch) => {
        events.push(...batch)
        if (batch.some(event => event.kind === 'permission.requested')) {
          for (const resolve of pending.values()) resolve()
        }
      }
      const transcript = new AcpTranscript(input, input.runId!, { provider: 'mock-acp', label: 'Mock ACP' })
      const response = await requestAcpPermission({
        sessionId: 'sess-perm',
        toolCall: { toolCallId: 'edit-1', kind: 'edit', locations: [{ path: 'file.txt' }] },
        options: [{ optionId: 'always', kind: 'allow_always', name: 'Always allow' }],
      }, input, transcript, pending, () => true, { provider: 'mock-acp' })
      assert.equal(response.outcome.outcome, 'cancelled')
      assert.ok(events.some(event => event.kind === 'permission.requested'))
    }
  })
})

test('AcpSession preserves config_option_update and current_mode_update replayed during session/load', async () => {
  await withIsolatedRadiusHome(async (homeDir) => {
    const cwd = join(homeDir, 'workspace')
    const logPath = join(homeDir, 'replay.jsonl')
    await mkdir(cwd, { recursive: true })
    const child = spawnMockAcpServer(logPath, { replayConfigOnLoad: true })
    const session = new AcpSession(child, {
      provider: 'mock-replay',
      label: 'Mock Replay ACP',
      environmentKey: 'env',
      onClose: () => {},
    })
    try {
      await session.initialize(cwd, 'existing-sess-id')
      assert.equal(session.sessionId, 'existing-sess-id')
      assert.equal(session.usedExistingSession, true)
      const modelConfig = session.configuration.configOptions?.find(opt => opt.id === 'model')
      assert.equal(modelConfig?.type === 'select' ? modelConfig.currentValue : undefined, 'mock/smart')
      assert.equal(session.configuration.modes?.currentModeId, 'auto')
    } finally {
      await session.close()
    }
  })
})

test('idle generic ACP sessions ignore stray post-turn chunks unless allowBackgroundTurns is enabled', async () => {
  await withIsolatedRadiusHome(async (homeDir) => {
    const cwd = join(homeDir, 'workspace')
    const logPath = join(homeDir, 'stray.jsonl')
    await mkdir(cwd, { recursive: true })
    let backgroundWakes = 0
    const spawnServer = () => spawnMockAcpServer(logPath, { postTurnStrayChunkMs: 10, replyText: 'OK' })

    const events1: RuntimeAgentCanonicalEventInput[] = []
    const turn1 = makeTurnInput({
      cwd,
      provider: 'mock-idle',
      model: 'mock-idle:mock/fast',
      conversationId: 'conv-idle',
      requestId: 'req-idle-1',
      text: 'first turn',
      events: events1,
    })
    await runAcpTurn(turn1.input, {
      provider: 'mock-idle',
      label: 'Mock Idle ACP',
      needsBrowserMcp: false,
      spawnAcp: spawnServer,
      startAgentTurn: () => {
        backgroundWakes += 1
        return null
      },
    })
    assert.deepEqual(await turn1.ended, { ok: true, reason: 'completed' })

    // Give the stray post-turn chunk time to arrive while the session is idle.
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.equal(backgroundWakes, 0)

    // The next user turn must reuse the idle session without being locked out.
    const events2: RuntimeAgentCanonicalEventInput[] = []
    const turn2 = makeTurnInput({
      cwd,
      provider: 'mock-idle',
      model: 'mock-idle:mock/fast',
      conversationId: 'conv-idle',
      requestId: 'req-idle-2',
      text: 'second turn',
      events: events2,
    })
    await runAcpTurn(turn2.input, {
      provider: 'mock-idle',
      label: 'Mock Idle ACP',
      needsBrowserMcp: false,
      spawnAcp: () => { throw new Error('expected idle session reuse') },
    })
    assert.deepEqual(await turn2.ended, { ok: true, reason: 'completed' })
  })
})

test('runAcpTurn fails fast on empty prompts without spawning an ACP process', async () => {
  await withIsolatedRadiusHome(async (homeDir) => {
    const events: RuntimeAgentCanonicalEventInput[] = []
    let spawned = 0
    const { input, ended } = makeTurnInput({
      cwd: homeDir,
      provider: 'mock-empty',
      model: 'mock-empty:mock/fast',
      conversationId: 'conv-empty',
      requestId: 'req-empty',
      text: '',
      events,
    })
    assert.equal(hasAcpPromptInput(input.request, true), false)
    await runAcpTurn(input, {
      provider: 'mock-empty',
      label: 'Mock Empty ACP',
      needsBrowserMcp: false,
      spawnAcp: () => {
        spawned += 1
        throw new Error('should not spawn on empty prompt')
      },
    })
    const result = await ended
    assert.equal(result.ok, false)
    assert.equal(spawned, 0)
  })
})
