import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { SessionConfigOption } from '@agentclientprotocol/sdk'

import type { RuntimeAgentCanonicalEventInput, RuntimeAgentTurnStartInput } from '../../src/main/lib/agent-runtime/extensions/types.ts'
import { AgentHarnessRegistryService } from '../../src/main/lib/agent-runtime/extensions/service.ts'
import { antigravityCatalogFromModels, discoverAntigravityModels } from '../../src/main/lib/antigravity/model-catalog.ts'
import {
  closeAllAntigravitySessions, replyToAntigravityPermission, runAntigravityTurn, steerAntigravityTurn,
} from '../../src/main/lib/antigravity/runner.ts'
import { AntigravityTranscript } from '../../src/main/lib/antigravity/transcript.ts'
import { applyAntigravityModel } from '../../src/main/lib/antigravity/session-config.ts'
import { parseAgentHarnessSettingsConfigSources } from '../../src/shared/agent-runtime/harness-settings-catalog.ts'

test('Antigravity offers its own default model and Google sign-in on supported Macs', () => {
  const registry = new AgentHarnessRegistryService()
  const catalog = registry.listRuntimeCatalogs().antigravity
  const configs = parseAgentHarnessSettingsConfigSources(registry.listSettingsConfigSources())
  assert.equal(registry.getByProvider('gemini-cli'), null)
  assert.equal(configs.some(({ id }) => id === 'gemini-cli'), false)
  const settings = configs.find(({ id }) => id === 'antigravity')
  if (process.platform === 'darwin' && (process.arch === 'arm64' || process.arch === 'x64')) {
    assert.equal(catalog?.defaultModel, 'antigravity-default')
    assert.equal(settings?.setupLanes[0]?.primaryActionId, 'antigravity.login')
    assert.equal(typeof registry.getByProvider('antigravity')?.turn.start, 'function')
  } else {
    assert.equal(catalog, undefined)
    assert.equal(settings, undefined)
  }
})

test('Antigravity catalog uses the model names and IDs from the signed-in ACP session', async () => {
  const catalog = await discoverAntigravityModels({
    provider: 'antigravity', label: 'Antigravity', shortLabel: 'Antigravity',
    defaultModel: 'antigravity-default', models: [{ id: 'antigravity-default', label: 'Default' }],
  }, tmpdir(), async signal => spawn(process.execPath, ['--input-type=module', '-e', `
    import { createInterface } from 'node:readline'
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line)
      const result = method === 'initialize' ? { protocolVersion: 1 } : {
        sessionId: 'catalog',
        models: {
          currentModelId: 'gemini-test-high',
          availableModels: [{ modelId: 'gemini-test-high', name: 'Gemini Test (High)' }],
        },
      }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    }
  `], { signal, stdio: ['pipe', 'pipe', 'pipe'] }))
  assert.equal(catalog.defaultModel, 'antigravity-default')
  assert.equal(catalog.providerDefaultModel, 'antigravity:gemini-test-high')
  assert.deepEqual(catalog.models.map(model => [model.id, model.label]), [
    ['antigravity-default', 'Default'],
    ['antigravity:gemini-test-high', 'Gemini Test (High)'],
  ])
})

test('Antigravity uses the ACP model family and separate thinking choices when available', () => {
  const catalog = antigravityCatalogFromModels({
    provider: 'antigravity', label: 'Antigravity', shortLabel: 'Antigravity',
    defaultModel: 'antigravity-default', models: [{ id: 'antigravity-default', label: 'Default' }],
  }, {
    models: { currentModelId: 'gemini-test-high',
      availableModels: [{ modelId: 'gemini-test-high', name: 'Gemini Test (High)' }] },
    modes: { currentModeId: 'default', availableModes: [{ id: 'auto', name: 'Auto' }] },
    configOptions: [
      { id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: 'gemini-test',
        options: [{ value: 'gemini-test', name: 'Gemini Test' }] },
      { id: 'thought_level', category: 'thought_level', name: 'Thinking', type: 'select', currentValue: 'high',
        options: [{ value: 'high', name: 'High' }, { value: 'low', name: 'Low' }] },
    ],
  })
  assert.equal(catalog?.providerDefaultModel, 'antigravity:gemini-test')
  assert.equal(catalog?.permissions, undefined)
  assert.deepEqual(catalog?.models.map(option => [option.label, option.supportedThinkingLevels]), [
    ['Default', undefined],
    ['Gemini Test', ['high', 'low']],
  ])
})

test('a saved variant switches the live model even if the legacy snapshot already lists it as current', async () => {
  const config = (family: string): SessionConfigOption[] => [{
    id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: family,
    options: [{ value: 'family-a', name: 'Family A' }, { value: 'family-b', name: 'Family B' }],
  }]
  const writes: (string | boolean)[] = []
  const acp = {
    async setSessionConfigOption({ value }: { value: string | boolean }) {
      writes.push(value)
      return { configOptions: config(value === 'family-b' ? 'family-b' : 'family-a') }
    },
    async unstable_setSessionModel() {
      assert.fail('The CLI advertises a model config option.')
    },
  }
  const familyB = await applyAntigravityModel(acp, 'session', {
    configOptions: config('family-a'),
    models: { currentModelId: 'family-a-high', availableModels: [{ modelId: 'family-a-high', name: 'Family A (High)' }] },
  }, 'antigravity:family-b', undefined)
  const familyA = await applyAntigravityModel(acp, 'session', familyB, 'antigravity:family-a-high', 'low')
  assert.deepEqual(writes, ['family-b', 'family-a-high'])
  assert.deepEqual(familyA.configOptions, config('family-a'))
})

test('Antigravity reuses ACP for the next turn, then loads a saved session after shutdown', { timeout: 10_000 }, async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'radius-antigravity-turn-'))
  const previousHome = process.env.RADIUS_HOME
  process.env.RADIUS_HOME = join(cwd, 'radius-home')
  t.after(async () => {
    await closeAllAntigravitySessions()
    if (previousHome === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previousHome
    rmSync(cwd, { recursive: true, force: true })
  })

  const peers: ChildProcessWithoutNullStreams[] = []
  const backgroundReplies: unknown[] = []
  const { promise: backgroundEnded, resolve: finishBackground } = Promise.withResolvers<boolean>()
  async function send(requestId: string, sessionMethod: 'session/new' | 'session/load' | null, model = 'antigravity-default') {
    const events: RuntimeAgentCanonicalEventInput[] = []
    let result: Parameters<RuntimeAgentTurnStartInput['sink']['end']>[0] | undefined
    let steer: Promise<void> | undefined
    await runAntigravityTurn({
      requestId, cwd, chatId: 'antigravity',
      request: {
        requestId, conversationId: 'antigravity', sessionId: 'radius-session',
        context: {
          identity: { browserTabId: 0, conversationId: 'antigravity', sessionId: 'radius-session', scopeId: 'antigravity', persistenceRootPath: cwd },
          openBrowserTabs: [],
          runtime: {
            provider: 'antigravity', model,
            permissionMode: requestId === 'cold' ? 'ask' : 'bypass', chatMode: 'agent',
            intelligenceLevel: 'off', speed: 'standard', agentExecutionMode: 'project',
          },
        },
        request: { scopeId: 'antigravity', messages: [{ id: requestId, role: 'user', parts: [{ type: 'text', text: requestId }] }] },
      } as RuntimeAgentTurnStartInput['request'],
      sink: {
        readyForSteer() {
          if (requestId !== 'first') return
          steer = (async () => {
            await assert.rejects(steerAntigravityTurn({ requestId, message: 'reject-steer' }))
            await steerAntigravityTurn({ requestId, message: 'steer' })
            await new Promise(setImmediate)
            await assert.rejects(steerAntigravityTurn({ requestId, message: 'reject-after-settled' }))
          })()
          void steer.catch(() => {})
        },
        emitEvent() {},
        authFallback() {},
        emitCanonicalEvents(batch) {
          events.push(...batch)
          for (const event of batch) {
            if (event.kind !== 'permission.requested') continue
            const request = event.payload?.request as { permissionId: string; kind?: string }
            assert.equal(request.kind, requestId === 'follow-up' ? 'question' : undefined)
            assert.equal(replyToAntigravityPermission({
              requestId, permissionId: request.permissionId, decision: 'allow_once',
              ...(requestId === 'follow-up' ? { answers: { 'Pick a color': 'Blue' } } : {}),
            }), true)
          }
        },
        end(payload) { result = payload },
      },
    }, {
      startAgentTurn({ conversationId, reason }) {
        assert.equal(conversationId, 'antigravity')
        assert.equal(reason, 'task-notification')
        return {
          requestId: 'background', runId: 'run-background', turnId: 'turn-background',
          controlLease: { requestId: 'background', turnId: 'turn-background', token: 'browser-lease' },
          sink: {
            emitEvent() {}, authFallback() {},
            emitCanonicalEvents(events) {
              for (const event of events) {
                if (event.kind === 'message.completed') backgroundReplies.push(event.payload?.text)
              }
            },
            end(result) { finishBackground(result.ok) },
          },
        }
      },
      spawnAcp: () => {
        assert.ok(sessionMethod, 'The turn should reuse the existing CLI')
        const peer = spawn(process.execPath, ['--input-type=module', '-e', `
        import { createInterface } from 'node:readline'
        let currentModelId = 'gemini-test-high'
        let firstId
        let steerId
        let approved = false
        let emit
        let finishTools
        let blockedPrompt
        for await (const line of createInterface({ input: process.stdin })) {
          const { id, method, params, result } = JSON.parse(line)
          const send = (packet) => console.log(JSON.stringify({ jsonrpc: '2.0', ...packet }))
          if (method === 'initialize') {
            send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true },
              agentInfo: { name: 'antigravity', version: '1.5.23' } } })
          } else if (method === process.argv[1]) {
            if (method === 'session/load' && params.sessionId !== 'agy-session') process.exit(1)
            if (!params.mcpServers.some((server) => server.name === 'radius_browser')) process.exit(1)
            send({ id, result: { sessionId: 'agy-session', models: {
              currentModelId, availableModels: [
                { modelId: 'gemini-test-high', name: 'High' },
                { modelId: 'gemini-test-low', name: 'Low' },
              ],
            } } })
          } else if (method === 'session/set_model') {
            if (params.sessionId !== 'agy-session' || params.modelId !== 'gemini-test-low') process.exit(1)
            currentModelId = params.modelId
            send({ id, result: {} })
          } else if (method === 'session/prompt') {
            if (params.prompt.some(item => item.text === 'first')) {
              firstId = id
              send({ id: 1000, method: 'session/request_permission', params: {
                sessionId: params.sessionId,
                toolCall: { toolCallId: 'exec', title: 'Run sample command', kind: 'execute' },
                options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }],
              } })
              continue
            }
            if (params.prompt.some(item => item.text === 'reject-steer')) {
              send({ id, error: { code: -32603, message: 'Steer refused' } })
              continue
            }
            if (params.prompt.some(item => item.text === 'reject-after-settled')) {
              setTimeout(() => {
                send({ id, error: { code: -32603, message: 'Steer refused during background work' } })
                finishTools()
              }, 25)
              continue
            }
            if (params.prompt.some(item => item.text === 'steer')) {
              steerId = id
              emit = () => {
                const update = update => send({ method: 'session/update', params: { sessionId: params.sessionId, update } })
                send({ id: firstId, result: { stopReason: 'end_turn' } })
                update({ sessionUpdate: 'tool_call', toolCallId: 'exec', title: 'Run sample command',
                  kind: 'execute', status: 'in_progress' })
                send({ id: steerId, result: { stopReason: 'end_turn' } })
                finishTools = () => {
                  update({ sessionUpdate: 'tool_call_update', toolCallId: 'exec', status: 'completed' })
                  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Antigravity reply' } })
                  update({ sessionUpdate: 'usage_update', size: 1000, used: 1 })
                }
              }
              if (approved) emit()
              continue
            }
            const followUp = params.prompt.some(item => item.text === 'follow-up')
            if (currentModelId !== (followUp ? 'gemini-test-low' : 'gemini-test-high')) process.exit(1)
            blockedPrompt = { id, sessionId: params.sessionId }
            send({ id: 1001, method: 'session/request_permission', params: {
              sessionId: params.sessionId,
              toolCall: followUp
                ? { toolCallId: 'interaction_choice', title: 'Pick a color', kind: 'other' }
                : { toolCallId: 'cold-exec', title: 'Run sample command', kind: 'execute' },
              options: followUp ? [
                { optionId: 'red', kind: 'allow_once', name: 'Red' },
                { optionId: 'blue', kind: 'allow_once', name: 'Blue' },
              ] : [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }],
            } })
          } else if (id === 1001) {
            if (result?.outcome?.optionId !== (currentModelId === 'gemini-test-low' ? 'blue' : 'allow')) process.exit(1)
            send({ method: 'session/update', params: {
              sessionId: blockedPrompt.sessionId,
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Antigravity reply' } },
            } })
            send({ id: blockedPrompt.id, result: { stopReason: 'end_turn' } })
          } else if (method === 'fixture/follow-up') {
            const updates = [
              { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Antigravity follow-up' } },
              { sessionUpdate: 'usage_update', size: 1000, used: 2 },
            ]
            console.log(updates.map(update => JSON.stringify({
              jsonrpc: '2.0', method: 'session/update', params: { sessionId: blockedPrompt.sessionId, update },
            })).join('\\n'))
          } else if (id === 1000) {
            if (result?.outcome?.optionId !== 'allow') process.exit(1)
            approved = true
            emit?.()
          } else {
            process.exit(1)
          }
        }
        `, sessionMethod], { stdio: ['pipe', 'pipe', 'pipe'] })
        peers.push(peer)
        return peer
      },
    })
    await steer
    assert.equal(result?.ok, true)
    assert.equal(events.some(event => event.kind === 'permission.requested'), requestId !== 'first')
    assert(events.some(event => event.source === 'antigravity' &&
      event.kind === 'message.completed' && event.payload?.text === 'Antigravity reply'))
  }

  await send('first', 'session/new')
  await send('follow-up', null, 'antigravity:gemini-test-low')
  await closeAllAntigravitySessions()
  await send('cold', 'session/load')
  assert.equal(peers.length, 2)
  // Wake the parked session with the reply and its terminating usage update in one write.
  peers[1].stdin.write('{"method":"fixture/follow-up"}\n')
  assert.equal(await backgroundEnded, true)
  assert.deepEqual(backgroundReplies, ['Antigravity follow-up'])
})


test('Antigravity reports an emptied file as modified and a removed file as deleted', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'radius-antigravity-diff-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'emptied.txt'), '')
  const patches: unknown[] = []
  const transcript = new AntigravityTranscript({
    cwd,
    requestId: 'diff',
    chatId: 'diff',
    request: {
      requestId: 'diff',
      conversationId: 'diff',
      sessionId: 'diff',
      context: {
        identity: { browserTabId: 0, conversationId: 'diff', sessionId: 'diff', scopeId: 'diff', persistenceRootPath: cwd },
        runtime: {
          provider: 'antigravity',
          model: 'native',
          intelligenceLevel: 'off',
          speed: 'standard',
          agentExecutionMode: 'project',
        },
        openBrowserTabs: [],
      },
      request: { scopeId: 'diff', messages: [] },
    },
    sink: {
      emitEvent() {},
      end() {},
      authFallback() {},
      emitCanonicalEvents(events: RuntimeAgentCanonicalEventInput[]) {
        for (const event of events) {
          if (event.kind === 'file.patch.updated') patches.push(event.payload?.file)
        }
      },
    },
  }, 'run')
  for (const path of ['emptied.txt', 'removed.txt']) {
    transcript.update({
      sessionUpdate: 'tool_call',
      toolCallId: path,
      title: 'Edit file',
      kind: 'edit',
      status: 'completed',
      content: [{ type: 'diff', path, oldText: 'before', newText: '' }],
    })
  }
  assert.deepEqual(patches.map((patch) => (patch as { kind: string }).kind), ['modify', 'delete'])
})
