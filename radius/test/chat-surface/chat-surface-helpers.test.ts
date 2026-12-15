import test from 'node:test'
import assert from 'node:assert/strict'

import { serializeAsyncQuestionReplies, asyncQuestionItemId } from '../../src/shared/chat/async-question-replies.ts'
import type { ChatMessage } from '@inspector/contracts'
import type { AgentRunEntry, ToolItem } from '@inspector/chat-core'
import { CODEX_BRIDGE_PROVIDER_ID } from '../../src/shared/codex/codex-bridge-runtime.ts'
import { CURSOR_AGENT_PROVIDER_ID } from '../../src/shared/cursor/cursor-agent-runtime.ts'

import {
  buildAttachmentNote,
  buildChatInputPromptHistoryEntries,
  buildModelChangeEvents,
  buildPendingPermissionSurface,
  buildProviderConnectionStatus,
  buildUserMessageEntryRecords,
  buildUserMessageEntries,
  canSteerActiveAgentRuns,
  filterReplacedAgentRuns,
  findErrorRetryUserMessageEntry,
  findLatestCompletedPlanSurface,
  getLastRetryableUserMessageText,
  getLastUserText,
  getPropagatedProviderErrorMessage,
  resolvePendingReplacementIndex,
  shouldOfferCompletedPlanReply,
  type UserMessageEntry,
} from '../../src/renderer/features/chat/components/chat-surface.helpers.ts'

test('buildChatInputPromptHistoryEntries keeps submitted text and rich HTML in transcript order', () => {
  const entries: UserMessageEntry[] = [
    { key: 'plain', messageIndex: 0, turnIndex: 0, text: 'plain prompt', contentAsHTML: false, imageAttachments: [] },
    { key: 'rich', messageIndex: 1, turnIndex: 1, text: '<p>rich prompt</p>', htmlContent: '<p>rich prompt</p>', contentAsHTML: true, imageAttachments: [] },
    { key: 'attachment-only', messageIndex: 2, turnIndex: 2, text: '<p></p>', htmlContent: '<p></p>', contentAsHTML: true, imageAttachments: [] },
  ]

  assert.deepEqual(buildChatInputPromptHistoryEntries(entries), [
    { id: 'plain', text: 'plain prompt' },
    { id: 'rich', text: '', html: '<p>rich prompt</p>' },
  ])
})

test('buildUserMessageEntries skips non-user messages and keeps text from text parts', () => {
  const entries = buildUserMessageEntries([
    {
      id: 'a',
      role: 'assistant',
      parts: [{ type: 'text', text: 'hello from assistant' } as never],
    } as never,
    {
      id: 'u1',
      role: 'user',
      parts: [{ type: 'text', text: 'first' } as never, { type: 'text', text: 'second' } as never],
    } as never,
    {
      id: 'u2',
      role: 'user',
      parts: [],
      metadata: { provider: 'pi', model: 'openai-codex/gpt-5.5' },
    } as never,
  ])

  assert.equal(entries.length, 2)
  assert.deepEqual(
    entries.map((entry) => entry.text),
    ['first\nsecond', ''],
  )
  assert.deepEqual(
    entries.map((entry) => ({ provider: entry.providerId, model: entry.modelId })),
    [
      { provider: undefined, model: undefined },
      { provider: 'pi', model: 'openai-codex/gpt-5.5' },
    ],
  )
  assert.deepEqual(
    entries.map((entry) => entry.turnIndex),
    [0, 1],
  )
})

test('accepted user messages retain the local echo key and cached entry', () => {
  const message: ChatMessage = {
    id: 'host-message', role: 'user', parts: [{ type: 'text', text: 'First message' }],
    metadata: { clientMessageId: 'client-message' },
  }
  const initial = buildUserMessageEntryRecords([message])
  assert.equal(initial[0].entry.key, 'client-message')
  const accepted = buildUserMessageEntryRecords([message], initial)
  assert.equal(accepted[0].entry, initial[0].entry)
  assert.equal(buildUserMessageEntries([{ ...message, metadata: {} }])[0].key, 'host-message')
})

test('buildUserMessageEntries surfaces htmlContent metadata when present', () => {
  const entries = buildUserMessageEntries([
    {
      id: 'u1',
      role: 'user',
      parts: [{ type: 'text', text: 'fallback text' } as never],
      metadata: { htmlContent: '<p>hello</p>' },
    } as never,
  ])

  assert.equal(entries.length, 1)
  assert.equal(entries[0].htmlContent, '<p>hello</p>')
  assert.equal(entries[0].contentAsHTML, true)
  assert.equal(entries[0].text, '<p>hello</p>')
})

test('buildUserMessageEntries preserves selected-text chips and hides transport context', () => {
  const entries = buildUserMessageEntries([{
    id: 'quote-user',
    role: 'user',
    parts: [{
      type: 'text',
      text: 'What does this mean?\n\n<selected_text_context>\nselected context\n</selected_text_context>',
    }],
    metadata: {
      quoteAttachments: [{ id: 'quote-1', text: 'selected context' }],
    },
  }])

  assert.equal(entries[0]?.text, 'What does this mean?')
  assert.deepEqual(entries[0]?.quoteAttachments, [{ id: 'quote-1', text: 'selected context' }])
})

test('buildUserMessageEntries surfaces page reference metadata when present', () => {
  const entries = buildUserMessageEntries([
    {
      id: 'u1',
      role: 'user',
      parts: [{ type: 'text', text: 'look here' } as never],
      metadata: {
        pageReferences: [
          {
            id: 'tab:4',
            path: 'browser-tab',
            kind: 'browser-tab',
            tabId: 'tab:4',
            label: 'X Home',
            url: 'https://x.com/home',
            favicon: 'data:image/png;base64,page',
          },
          { id: 123, path: 'browser-tab', label: 'bad' },
        ],
      },
    } as never,
  ])

  assert.equal(entries.length, 1)
  assert.deepEqual(entries[0].pageReferences, [
    {
      id: 'tab:4',
      path: 'browser-tab',
      kind: 'browser-tab',
      tabId: 'tab:4',
      label: 'X Home',
      url: 'https://x.com/home',
      favicon: 'data:image/png;base64,page',
    },
  ])
})

test('buildUserMessageEntryRecords reuses unchanged entries when a follow-up is appended', () => {
  const firstUser = {
    id: 'u1',
    role: 'user',
    parts: [{ type: 'text', text: 'first' } as never],
  } as never
  const assistant = {
    id: 'a1',
    role: 'assistant',
    parts: [{ type: 'text', text: 'reply' } as never],
  } as never
  const secondUser = {
    id: 'u2',
    role: 'user',
    parts: [{ type: 'text', text: 'follow up' } as never],
  } as never

  const initialRecords = buildUserMessageEntryRecords([firstUser, assistant])
  const followUpRecords = buildUserMessageEntryRecords(
    [firstUser, assistant, secondUser],
    initialRecords,
  )

  assert.equal(followUpRecords.length, 2)
  assert.equal(followUpRecords[0].entry, initialRecords[0].entry)
  assert.equal(followUpRecords[1].entry.text, 'follow up')
})

test('buildUserMessageEntryRecords reconciles server echoes of injected steer messages', () => {
  const originalUser: ChatMessage = {
    id: 'u1',
    role: 'user',
    parts: [{ type: 'text', text: 'start' }],
  }
  const injectedSteer: ChatMessage = {
    id: 'local-steer',
    role: 'user',
    parts: [{ type: 'text', text: 'steer this' }],
    metadata: { delivery: 'steer', clientMessageId: 'steer-client-1' },
  }
  const serverEcho: ChatMessage = {
    id: 'server-steer',
    role: 'user',
    parts: [{ type: 'text', text: 'steer this' }],
    metadata: { clientMessageId: 'steer-client-1' },
  }
  const followUp: ChatMessage = {
    id: 'u2',
    role: 'user',
    parts: [{ type: 'text', text: 'next turn' }],
  }

  const records = buildUserMessageEntryRecords([
    originalUser,
    injectedSteer,
    serverEcho,
    followUp,
  ])

  assert.deepEqual(
    records.map((record) => ({
      key: record.entry.key,
      text: record.entry.text,
      turnIndex: record.entry.turnIndex,
      delivery: record.entry.delivery,
    })),
    [
      { key: 'u1', text: 'start', turnIndex: 0, delivery: undefined },
      { key: 'steer-client-1', text: 'steer this', turnIndex: 0, delivery: 'steer' },
      { key: 'u2', text: 'next turn', turnIndex: 1, delivery: undefined },
    ],
  )
})

test('assistant updates preserve the user list until the turn mapping or messages change', () => {
  const run: AgentRunEntry = { key: 'r', runId: 'run', turnId: 'turn', turnIndex: 0, items: [] }
  const user: ChatMessage = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'one' }] }
  const before = buildUserMessageEntryRecords([user], [], [run])
  const streaming = buildUserMessageEntryRecords([user], before, [{ ...run, items: [] }])
  assert.equal(streaming, before)
  const replaced = buildUserMessageEntryRecords([user], before, [{ ...run, turnId: 'retry' }])
  assert.notEqual(replaced, before)
  assert.equal(replaced[0]!.entry.turnId, 'retry')
  assert.deepEqual(buildUserMessageEntryRecords([], replaced), [])
  assert.equal(before.length, 1)
})

test('buildUserMessageEntryRecords anchors entries to authoritative run turnIds', () => {
  const runs: AgentRunEntry[] = [
    { key: 'r0', runId: 'pi-run-0', turnId: 'turn-0', turnIndex: 0, items: [] },
    { key: 'r1', runId: 'pi-run-1', turnId: 'turn-1', turnIndex: 1, items: [] },
  ]
  const firstUser: ChatMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'one' }] }
  const secondUser: ChatMessage = { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'two' }] }
  // Steer stamped with the SECOND turn's id while it streams.
  const steer: ChatMessage = {
    id: 's1',
    role: 'user',
    parts: [{ type: 'text', text: 'steer t1' }],
    metadata: { delivery: 'steer', turnId: 'turn-1' },
  }

  const records = buildUserMessageEntryRecords([firstUser, secondUser, steer], [], runs)

  assert.deepEqual(
    records.map((record) => ({
      key: record.entry.key,
      turnIndex: record.entry.turnIndex,
      turnId: record.entry.turnId,
      delivery: record.entry.delivery,
    })),
    [
      // Non-steer entries inherit their run's turnId from the run-aligned ordinal.
      { key: 'u1', turnIndex: 0, turnId: 'turn-0', delivery: undefined },
      { key: 'u2', turnIndex: 1, turnId: 'turn-1', delivery: undefined },
      // Steer resolves to its stamped turn deterministically — not a counter.
      { key: 's1', turnIndex: 1, turnId: 'turn-1', delivery: 'steer' },
    ],
  )
})

test('buildUserMessageEntryRecords keeps a steer on its own turn, not the latest', () => {
  // A steer stamped with an EARLIER turn must stay there even though a newer
  // non-steer turn exists — the regression that produced stacked steer blocks.
  const runs: AgentRunEntry[] = [
    { key: 'r0', runId: 'pi-run-0', turnId: 'turn-0', turnIndex: 0, items: [] },
    { key: 'r1', runId: 'pi-run-1', turnId: 'turn-1', turnIndex: 1, items: [] },
  ]
  const firstUser: ChatMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'one' }] }
  const steerOnFirst: ChatMessage = {
    id: 's0',
    role: 'user',
    parts: [{ type: 'text', text: 'steer t0' }],
    metadata: { delivery: 'steer', turnId: 'turn-0' },
  }
  const secondUser: ChatMessage = { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'two' }] }

  const records = buildUserMessageEntryRecords([firstUser, steerOnFirst, secondUser], [], runs)

  assert.deepEqual(
    records.map((record) => ({ key: record.entry.key, turnIndex: record.entry.turnIndex })),
    [
      { key: 'u1', turnIndex: 0 },
      { key: 's0', turnIndex: 0 },
      { key: 'u2', turnIndex: 1 },
    ],
  )
})

test('canSteerActiveAgentRuns treats final text without active work as settling', () => {
  const finalRun: AgentRunEntry = {
    key: 'run-final',
    runId: 'run-final',
    turnIndex: 0,
    items: [
      {
        kind: 'assistant',
        key: 'assistant-final',
        runId: 'run-final',
        segmentId: 'segment-final',
        text: 'final response',
        isFinal: true,
      },
    ],
  }

  const nonFinalRun: AgentRunEntry = {
    ...finalRun,
    key: 'run-non-final',
    runId: 'run-non-final',
    items: [
      {
        kind: 'assistant',
        key: 'assistant-non-final',
        runId: 'run-non-final',
        segmentId: 'segment-non-final',
        text: 'streaming response',
        isFinal: false,
      },
    ],
  }

  const activeToolRun: AgentRunEntry = {
    ...finalRun,
    key: 'run-active-tool',
    items: [
      ...finalRun.items,
      {
        kind: 'tool',
        key: 'tool-active',
        runId: 'run-active-tool',
        callId: 'tool-active',
        label: 'Reading',
        status: 'streaming',
      },
    ],
  }

  const activeLatestTurnRun: AgentRunEntry = {
    key: 'run-latest-active',
    runId: 'run-latest-active',
    turnIndex: 1,
    items: [
      {
        kind: 'thinking',
        key: 'thinking-active',
        runId: 'run-latest-active',
        text: 'still working',
        isComplete: false,
      },
    ],
  }

  assert.equal(canSteerActiveAgentRuns([]), true)
  assert.equal(canSteerActiveAgentRuns([nonFinalRun]), true)
  assert.equal(canSteerActiveAgentRuns([finalRun]), false)
  assert.equal(canSteerActiveAgentRuns([activeToolRun]), true)
  assert.equal(canSteerActiveAgentRuns([finalRun, activeLatestTurnRun]), true)
  const previousTurn = { ...finalRun, turnId: 'previous' }
  assert.equal(canSteerActiveAgentRuns([previousTurn], null), true)
  assert.equal(canSteerActiveAgentRuns([previousTurn], 'starting'), true)
  assert.equal(canSteerActiveAgentRuns([previousTurn], 'previous'), false)
  // Resubmits reuse the turn index but have a new identity.
  const replacement = { ...nonFinalRun, turnId: 'replacement' }
  assert.equal(canSteerActiveAgentRuns([previousTurn, replacement], 'replacement'), true)
})

test('buildUserMessageEntryRecords refreshes cached entries when runtime metadata changes', () => {
  const firstUser: ChatMessage = {
    id: 'u1',
    role: 'user',
    parts: [{ type: 'text', text: 'first' }],
    metadata: { provider: 'pi', model: 'openai-codex/gpt-5.5' },
  }
  const secondUser: ChatMessage = {
    id: 'u2',
    role: 'user',
    parts: [{ type: 'text', text: 'second' }],
    metadata: { provider: 'pi', model: 'openai-codex/gpt-5.5' },
  }

  const initialRecords = buildUserMessageEntryRecords([firstUser, secondUser])
  secondUser.metadata = {
    ...secondUser.metadata,
    model: 'openai-codex/gpt-5.4',
  }
  const refreshedRecords = buildUserMessageEntryRecords([firstUser, secondUser], initialRecords)
  const events = buildModelChangeEvents(refreshedRecords.map((record) => record.entry))

  assert.equal(refreshedRecords[0].entry, initialRecords[0].entry)
  assert.notEqual(refreshedRecords[1].entry, initialRecords[1].entry)
  assert.equal(refreshedRecords[1].entry.modelId, 'openai-codex/gpt-5.4')
  assert.deepEqual(
    events.map((event) => ({
      beforeUserMessageKey: event.beforeUserMessageKey,
      fromModelId: event.fromModelId,
      toModelId: event.toModelId,
    })),
    [
      {
        beforeUserMessageKey: 'u2',
        fromModelId: 'openai-codex/gpt-5.5',
        toModelId: 'openai-codex/gpt-5.4',
      },
    ],
  )
})

test('buildUserMessageEntryRecords refreshes cached entries when message ids change', () => {
  const user: ChatMessage = {
    id: 'original-user-id',
    role: 'user',
    parts: [{ type: 'text', text: 'hello' }],
    metadata: { provider: 'pi', model: 'openai-codex/gpt-5.5' },
  }

  const initialRecords = buildUserMessageEntryRecords([user])
  user.id = 'reconciled-user-id'
  const refreshedRecords = buildUserMessageEntryRecords([user], initialRecords)

  assert.notEqual(refreshedRecords[0].entry, initialRecords[0].entry)
  assert.equal(refreshedRecords[0].entry.key, 'reconciled-user-id')
})

test('buildUserMessageEntryRecords refreshes cached entries when attachment metadata mutates in place', () => {
  const attachment = {
    id: 'attachment-1',
    originalName: 'before.png',
    absolutePath: '/tmp/before.png',
    mimeType: 'image/png',
  }
  const attachments = [attachment]
  const user: ChatMessage = {
    id: 'u1',
    role: 'user',
    parts: [{ type: 'text', text: 'image' }],
    metadata: { imageAttachments: attachments },
  }

  const initialRecords = buildUserMessageEntryRecords([user])
  attachment.originalName = 'after.png'
  attachment.absolutePath = '/tmp/after.png'
  const refreshedRecords = buildUserMessageEntryRecords([user], initialRecords)

  assert.notEqual(refreshedRecords[0].entry, initialRecords[0].entry)
  assert.notEqual(initialRecords[0].entry.imageAttachments, attachments)
  assert.notEqual(initialRecords[0].entry.imageAttachments[0], attachment)
  assert.equal(initialRecords[0].entry.imageAttachments[0].originalName, 'before.png')
  assert.equal(refreshedRecords[0].entry.imageAttachments[0].originalName, 'after.png')
  assert.equal(refreshedRecords[0].entry.imageAttachments[0].absolutePath, '/tmp/after.png')
})

test('buildModelChangeEvents marks top-level user messages that switch models', () => {
  const events = buildModelChangeEvents([
    {
      key: 'u1',
      turnIndex: 0,
      messageIndex: 0,
      text: 'first',
      contentAsHTML: false,
      modelId: 'openai-codex/gpt-5.5',
      imageAttachments: [],
    },
    {
      key: 'steer-1',
      turnIndex: 0,
      messageIndex: 1,
      text: 'steer',
      contentAsHTML: false,
      delivery: 'steer',
      modelId: 'openai-codex/gpt-5.4',
      imageAttachments: [],
    },
    {
      key: 'u2',
      turnIndex: 1,
      messageIndex: 2,
      text: 'second',
      contentAsHTML: false,
      modelId: 'openai-codex/gpt-5.4',
      imageAttachments: [],
    },
    {
      key: 'u3',
      turnIndex: 2,
      messageIndex: 3,
      text: 'third',
      contentAsHTML: false,
      modelId: 'openai-codex/gpt-5.4',
      imageAttachments: [],
    },
  ], (modelId) => modelId.split('/').pop()?.toUpperCase() ?? modelId)

  assert.deepEqual(events, [
    {
      key: 'model-change-u2',
      beforeUserMessageKey: 'u2',
      fromModelId: 'openai-codex/gpt-5.5',
      toModelId: 'openai-codex/gpt-5.4',
      fromModelLabel: 'GPT-5.5',
      toModelLabel: 'GPT-5.4',
    },
  ])
})

test('buildProviderConnectionStatus keeps Pi provider auth and Codex harness setup independent', () => {
  assert.deepEqual(buildProviderConnectionStatus(null), {
    pi: true,
    [CODEX_BRIDGE_PROVIDER_ID]: true,
    [CURSOR_AGENT_PROVIDER_ID]: true,
  })

  assert.deepEqual(
    buildProviderConnectionStatus({
      pi: { connected: false },
      [CODEX_BRIDGE_PROVIDER_ID]: { connected: true },
    } as never),
    {
      pi: false,
      [CODEX_BRIDGE_PROVIDER_ID]: true,
    },
  )

  assert.deepEqual(
    buildProviderConnectionStatus({
      pi: { connected: true },
      [CODEX_BRIDGE_PROVIDER_ID]: { connected: false },
    } as never),
    {
      pi: true,
      [CODEX_BRIDGE_PROVIDER_ID]: false,
    },
  )
})

test('provider connection snapshots preserve dynamic providers without inventing readiness', () => {
  assert.deepEqual(buildProviderConnectionStatus({
    [CURSOR_AGENT_PROVIDER_ID]: { connected: false },
    'custom-harness': { connected: true },
  } as never), {
    [CURSOR_AGENT_PROVIDER_ID]: false,
    'custom-harness': true,
  })
  assert.deepEqual(buildProviderConnectionStatus({} as never), {})
})

test('getPropagatedProviderErrorMessage preserves known Pi provider failures', () => {
  assert.equal(
    getPropagatedProviderErrorMessage('Provider request failed: 402 Insufficient Balance'),
    'Provider request failed: 402 Insufficient Balance',
  )
  assert.equal(
    getPropagatedProviderErrorMessage('Inference provider exited with code 1'),
    'Inference provider exited with code 1',
  )
  assert.equal(
    getPropagatedProviderErrorMessage('Provider request failed:\ninvalid image_url'),
    'Provider request failed:\ninvalid image_url',
  )
})

test('getPropagatedProviderErrorMessage preserves errors without a provider prefix', () => {
  assert.equal(getPropagatedProviderErrorMessage('Something completely unexpected'), 'Something completely unexpected')
  assert.equal(getPropagatedProviderErrorMessage(''), null)
})

test('getPropagatedProviderErrorMessage preserves the complete error message', () => {
  const message = `Provider request failed: ${'x'.repeat(700)}`
  const propagated = getPropagatedProviderErrorMessage(message)

  assert.equal(propagated, message)
})

test('buildPendingPermissionSurface hoists the latest permission tool out of transcript runs', () => {
  const firstPermissionTool = {
    kind: 'tool',
    key: 'tool-first',
    runId: 'run-1',
    callId: 'call-first',
    label: 'Run command',
    toolName: 'CodexCommandExec',
    status: 'pending',
      permissionRequest: {
        permissionId: 'perm-first',
        requestId: 'request-1',
        provider: 'pi',
        summary: 'Run first command',
        decisions: [{ id: 'allow_once', label: 'Allow once' }],
      },
  } as const
  const latestPermissionTool = {
    kind: 'tool',
    key: 'tool-latest',
    runId: 'run-1',
    callId: 'call-latest',
    label: 'Run command',
    toolName: 'CodexCommandExec',
    status: 'pending',
      permissionRequest: {
        permissionId: 'perm-latest',
        requestId: 'request-1',
        provider: 'pi',
        summary: 'Run latest command',
        decisions: [{ id: 'allow_once', label: 'Allow once' }],
      },
  } as const
  const completedTool = {
    kind: 'tool',
    key: 'tool-done',
    runId: 'run-1',
    callId: 'call-done',
    label: 'Read',
    toolName: 'Read',
    status: 'completed',
  } as const

  const runs = [{
    key: 'entry-1',
    turnIndex: 0,
    runId: 'run-1',
    items: [
      firstPermissionTool,
      completedTool,
      {
        kind: 'interleaved-explore',
        key: 'interleaved-1',
        runId: 'run-1',
        isActive: true,
        items: [
          { kind: 'thinking-segment', key: 'thinking-1', text: 'checking' },
          latestPermissionTool,
        ],
      },
    ],
  }] as never

  const surface = buildPendingPermissionSurface(runs)

  assert.equal(surface.pendingPermissionItem, latestPermissionTool)
  assert.notEqual(surface.transcriptAgentRuns, runs)
  assert.deepEqual(
    surface.transcriptAgentRuns[0].items.map((item) => item.key),
    ['tool-done', 'interleaved-1'],
  )
  assert.deepEqual(
    (surface.transcriptAgentRuns[0].items[1] as { items: Array<{ key: string }> }).items.map((item) => item.key),
    ['thinking-1'],
  )
})

test('buildPendingPermissionSurface strips resolved synthetic permission lifecycle rows', () => {
  const syntheticPermissionTool = {
    kind: 'tool',
    key: 'tool-permission',
    runId: 'run-1',
    callId: 'permission-perm-1',
    label: 'Run command',
    toolName: 'CodexCommandExec',
    status: 'cancelled',
  } as const
  const realCommandTool = {
    kind: 'tool',
    key: 'tool-real-command',
    runId: 'run-1',
    callId: 'cmd-1',
    label: 'Ran touch /tmp/example',
    toolName: 'CodexCommandExec',
    status: 'completed',
  } as const
  const runs = [{
    key: 'entry-1',
    turnIndex: 0,
    runId: 'run-1',
    items: [{
      kind: 'interleaved-explore',
      key: 'interleaved-1',
      runId: 'run-1',
      isActive: false,
      items: [
        syntheticPermissionTool,
        realCommandTool,
      ],
    }],
  }] as never

  const surface = buildPendingPermissionSurface(runs)

  assert.equal(surface.pendingPermissionItem, null)
  assert.notEqual(surface.transcriptAgentRuns, runs)
  const interleaved = surface.transcriptAgentRuns[0].items[0] as { items: Array<{ key: string }> }
  assert.deepEqual(
    interleaved.items.map((item) => item.key),
    ['tool-real-command'],
  )
})

test('buildPendingPermissionSurface hoists a question card while preserving its pending activity row', () => {
  const question: ToolItem = {
    kind: 'tool', key: 'question', callId: 'question-call', runId: 'run',
    toolName: 'CodexRequestUserInput', status: 'pending', label: 'Choose a color',
    permissionRequest: {
      permissionId: 'question-call', requestId: 'request', provider: 'codex',
      kind: 'question', summary: 'Choose a color', decisions: [],
      questions: [{ question: 'Choose a color', header: 'Color', options: [] }],
    },
  }
  const run: AgentRunEntry = { key: 'run', runId: 'run', turnIndex: 0, items: [question] }
  const surface = buildPendingPermissionSurface([run])
  assert.equal(surface.pendingPermissionItem, question)
  assert.deepEqual(surface.transcriptAgentRuns[0].items, [{ ...question, permissionRequest: undefined, label: 'Asking question' }])
  assert.ok(question.permissionRequest, 'the card retains the original native request')

  const nested: AgentRunEntry = { ...run, items: [{
    kind: 'thinking', key: 'thought', runId: 'run', text: '', isComplete: false,
    children: [{
      kind: 'explore', key: 'group', runId: 'run', optimisticActive: true, items: [question],
    }],
  }] }
  const projected = buildPendingPermissionSurface([nested])
  assert.equal(projected.pendingPermissionItem, question)
  const thought = projected.transcriptAgentRuns[0].items[0]
  assert.ok(thought.kind === 'thinking')
  const group = thought.children?.[0]
  assert.ok(group?.kind === 'explore')
  assert.deepEqual(group.items, surface.transcriptAgentRuns[0].items)
  assert.ok(question.permissionRequest)
})

test('buildPendingPermissionSurface preserves completed question history rows', () => {
  const completedQuestionTool = {
    kind: 'tool',
    key: 'tool-question',
    runId: 'run-1',
    callId: 'question-tool-1',
    label: 'Answered 2 questions',
    toolName: 'CodexRequestUserInput',
    tool: { kind: 'question', protocol: 'native', isExploreLike: false },
    status: 'completed',
  } as const
  const runs = [{
    key: 'entry-1',
    turnIndex: 0,
    runId: 'run-1',
    items: [completedQuestionTool],
  }] as never

  const surface = buildPendingPermissionSurface(runs)

  assert.equal(surface.pendingPermissionItem, null)
  assert.equal(surface.transcriptAgentRuns[0].items[0], completedQuestionTool)
})

test('buildPendingPermissionSurface preserves run identity when no approval is pending', () => {
  const runs = [{
    key: 'entry-1',
    turnIndex: 0,
    runId: 'run-1',
    items: [{
      kind: 'assistant',
      key: 'assistant-1',
      runId: 'run-1',
      segmentId: 'segment-1',
      text: 'Done.',
      isFinal: true,
    }],
  }] as never

  const surface = buildPendingPermissionSurface(runs)

  assert.equal(surface.pendingPermissionItem, null)
  assert.equal(surface.transcriptAgentRuns, runs)
})

test('shouldOfferCompletedPlanReply suppresses cancelled completed plans', () => {
  const latestCompletedPlan = {
    item: {
      kind: 'tool',
      key: 'plan-tool-1',
      runId: 'run-1',
      callId: 'plan-1',
      label: 'Plan',
      toolName: 'CodexPlan',
      tool: { kind: 'plan', protocol: 'native', isExploreLike: false },
      status: 'completed',
      planProposal: {
        proposalId: 'plan-1',
        requestId: 'request-1',
        provider: 'codex-bridge',
        interaction: 'after-turn',
        state: 'awaiting-response',
        actions: [{ id: 'implement', label: 'Implement', intent: 'accept' }],
      },
    },
    proposal: {
      proposalId: 'plan-1',
      requestId: 'request-1',
      provider: 'codex-bridge',
      interaction: 'after-turn',
      state: 'awaiting-response',
      actions: [{ id: 'implement', label: 'Implement', intent: 'accept' }],
    },
    markdown: '# Plan',
    title: 'Plan',
    turnIndex: 0,
  } as const

  assert.equal(
    shouldOfferCompletedPlanReply({
      isStreaming: false,
      latestCompletedPlan,
      latestUserTurnIndex: 0,
      handledPlanKey: undefined,
      lastTurnEnd: { ok: true, reason: 'completed' },
    }),
    true,
  )
  assert.equal(
    shouldOfferCompletedPlanReply({
      isStreaming: false,
      latestCompletedPlan,
      latestUserTurnIndex: 0,
      handledPlanKey: undefined,
      lastTurnEnd: { ok: false, reason: 'aborted' },
    }),
    false,
  )
})

test('newest resolved plan prevents an older proposal from reopening after replay', () => {
  const proposal = (proposalId: string, state: 'awaiting-response' | 'accepted') => ({
    proposalId,
    requestId: 'request-1',
    provider: 'cursor',
    interaction: 'after-turn' as const,
    state,
    actions: [{ id: 'implement', label: 'Implement', intent: 'accept' as const }],
  })
  const planItem = (proposalId: string, state: 'awaiting-response' | 'accepted') => ({
    kind: 'tool' as const,
    key: `tool-${proposalId}`,
    runId: 'run-1',
    callId: proposalId,
    label: 'Plan',
    toolName: 'createPlan',
    tool: { kind: 'plan' as const, protocol: 'native' as const, isExploreLike: false },
    status: 'completed' as const,
    planProposal: proposal(proposalId, state),
    payload: { args: { plan: `# ${proposalId}` } },
  })
  const latest = findLatestCompletedPlanSurface([{
    key: 'run-entry-1',
    turnIndex: 0,
    runId: 'run-1',
    items: [planItem('older', 'awaiting-response'), planItem('newer', 'accepted')],
  }])

  assert.equal(latest?.proposal.proposalId, 'newer')
  assert.equal(shouldOfferCompletedPlanReply({
    isStreaming: false,
    latestCompletedPlan: latest,
    latestUserTurnIndex: 0,
    handledPlanKey: undefined,
    lastTurnEnd: { ok: true, reason: 'completed' },
  }), false)
})

test('buildAttachmentNote pluralizes and lists each name', () => {
  assert.equal(buildAttachmentNote([]), '')
  assert.equal(
    buildAttachmentNote([{ originalName: 'one.png' }]),
    'Attached image:\n1. one.png',
  )
  assert.equal(
    buildAttachmentNote([{ originalName: 'a.png' }, { originalName: 'b.png' }]),
    'Attached images:\n1. a.png\n2. b.png',
  )
  assert.equal(
    buildAttachmentNote([{ originalName: 'notes.pdf' }]),
    'Attached file:\n1. notes.pdf',
  )
})

test('getLastUserText finds the last user message and concatenates its text parts', () => {
  const last = getLastUserText([
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'first' } as never] } as never,
    { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'reply' } as never] } as never,
    {
      id: 'u2',
      role: 'user',
      parts: [
        { type: 'text', text: 'line one' } as never,
        { type: 'text', text: 'line two' } as never,
      ],
    } as never,
    { id: 'a2', role: 'assistant', parts: [] } as never,
  ])
  assert.deepEqual(last, { index: 2, text: 'line one\nline two' })
})

test('getLastUserText returns null when there is no user message', () => {
  assert.equal(getLastUserText([]), null)
  assert.equal(
    getLastUserText([{ id: 'a', role: 'assistant', parts: [] } as never]),
    null,
  )
})

test('getLastUserText returns empty text when the last user message has no text parts', () => {
  const last = getLastUserText([
    { id: 'u', role: 'user', parts: [{ type: 'tool', name: 'Read' } as never] } as never,
  ])
  assert.deepEqual(last, { index: 0, text: '' })
})

test('getLastRetryableUserMessageText skips mid-turn steer messages', () => {
  const last = getLastRetryableUserMessageText([
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'start turn' } as never] } as never,
    {
      id: 's1',
      role: 'user',
      parts: [{ type: 'text', text: 'steer only' } as never],
      metadata: { delivery: 'steer' },
    } as never,
  ])

  assert.deepEqual(last, { index: 0, text: 'start turn' })
})

test('filterReplacedAgentRuns drops the superseded failed run during a streaming resubmit', () => {
  const runs = [
    { key: 'r0', runId: 'run-0', turnIndex: 0, turnId: 'turn-0', items: [] },
    { key: 'r1', runId: 'run-1', turnIndex: 1, turnId: 'turn-failed', items: [] },
  ] as never[]

  // Streaming resubmit: replacement turn id not allocated yet (pending).
  const pending = filterReplacedAgentRuns(runs, {
    isStreaming: true,
    activeTurnIndex: 1,
    activeTurnId: null,
  })
  assert.deepEqual(pending.map((run) => run.turnId), ['turn-0'])

  // Once the replacement turn streams, its run is kept and the failed one stays gone.
  const withReplacement = filterReplacedAgentRuns(
    [...runs, { key: 'r1b', runId: 'run-1b', turnIndex: 1, turnId: 'turn-replacement', items: [] } as never],
    { isStreaming: true, activeTurnIndex: 1, activeTurnId: 'turn-replacement' },
  )
  assert.deepEqual(withReplacement.map((run) => run.turnId), ['turn-0', 'turn-replacement'])
})

test('filterReplacedAgentRuns keeps the resting failed run when not streaming', () => {
  const runs = [
    { key: 'r1', runId: 'run-1', turnIndex: 1, turnId: 'turn-failed', items: [] },
  ] as never[]

  // Not streaming: the failed card must remain even if a stale boundary leaks in.
  assert.equal(
    filterReplacedAgentRuns(runs, { isStreaming: false, activeTurnIndex: 1, activeTurnId: null }),
    runs,
  )
  // No boundary: identity passthrough.
  assert.equal(
    filterReplacedAgentRuns(runs, { isStreaming: true, activeTurnIndex: null, activeTurnId: null }),
    runs,
  )
})

test('findErrorRetryUserMessageEntry retries the root message for a steered failed turn', () => {
  const entries: UserMessageEntry[] = [
    { key: 'u1', messageIndex: 0, turnIndex: 0, text: 'first', contentAsHTML: false, imageAttachments: [] },
    { key: 'u2', messageIndex: 1, turnIndex: 1, text: 'start failed turn', contentAsHTML: false, imageAttachments: [] },
    { key: 's1', messageIndex: 2, turnIndex: 1, text: 'mid-turn steer', contentAsHTML: false, delivery: 'steer', imageAttachments: [] },
    { key: 'p1', messageIndex: 3, turnIndex: 2, text: 'pending optimistic', contentAsHTML: false, imageAttachments: [] },
  ]

  assert.equal(findErrorRetryUserMessageEntry(entries, 3)?.messageIndex, 1)
})

test('resolvePendingReplacementIndex surfaces the boundary only for a pre-stream resubmit', () => {
  // The intended window: a resubmit whose replacement turn does not exist yet.
  assert.equal(
    resolvePendingReplacementIndex({ kind: 'resubmit', phase: 'preflighting', activeTurnIndex: 3 }),
    3,
  )
  assert.equal(
    resolvePendingReplacementIndex({ kind: 'resubmit', phase: 'submitted', activeTurnIndex: 3 }),
    3,
  )
})

test('resolvePendingReplacementIndex never arms a boundary for an ordinary send', () => {
  // Every send carries its own turn index on the lifecycle; none of its phases
  // may translate that into a destructive replacement boundary.
  for (const phase of ['preflighting', 'submitted', 'streaming', 'error', 'idle'] as const) {
    assert.equal(
      resolvePendingReplacementIndex({ kind: 'send', phase, activeTurnIndex: 5 }),
      null,
      `send/${phase} must not surface a boundary`,
    )
  }
})

test('resolvePendingReplacementIndex withholds the boundary once streaming (turn-end race)', () => {
  // Regression: endTurn nulls the radius turn store's activeTurnId while the
  // legacy lifecycle can still read 'streaming'. Surfacing the index in that
  // window emitted {activeTurnId: null, activeTurnIndex: K}, which the surface
  // interprets as "prune every run at/after K" — blanking the turn that had
  // just streamed. Once streaming, the store owns id+index; the fallback must
  // stay null.
  assert.equal(
    resolvePendingReplacementIndex({ kind: 'resubmit', phase: 'streaming', activeTurnIndex: 3 }),
    null,
  )
})

test('resolvePendingReplacementIndex keeps the failed-card and idle guards', () => {
  assert.equal(
    resolvePendingReplacementIndex({ kind: 'resubmit', phase: 'error', activeTurnIndex: 3 }),
    null,
  )
  assert.equal(
    resolvePendingReplacementIndex({ kind: null, phase: 'idle', activeTurnIndex: null }),
    null,
  )
  assert.equal(resolvePendingReplacementIndex(null), null)
  assert.equal(resolvePendingReplacementIndex(undefined), null)
})


test('structured question answers retain native IDs while display, copy and prompt history use readable text', () => {
  const replies = [{ questionItemId: asyncQuestionItemId('native-item', 0), question: 'Which format?', answer: '**Markdown**' }]
  const message: ChatMessage = { id: 'answer', role: 'user', parts: [{ type: 'text', text: serializeAsyncQuestionReplies(replies) }], metadata: { delivery: 'steer', turnId: 'original' } }
  const records = buildUserMessageEntryRecords([message], [])
  const entry = records[0].entry
  assert.deepEqual(entry.questionReplies, replies)
  assert.equal(entry.text, 'Which format?\n**Markdown**')
  assert.equal(entry.delivery, 'steer')
  assert.equal(entry.turnId, 'original')
  assert.deepEqual(buildChatInputPromptHistoryEntries([entry]), [{ id: 'answer', text: entry.text }])
  assert.equal(buildUserMessageEntryRecords([message], records)[0].entry, entry)
  const replacement = { ...message, parts: [{ type: 'text' as const, text: serializeAsyncQuestionReplies([{ ...replies[0], questionItemId: asyncQuestionItemId('other-item', 0) }]) }] }
  message.parts = replacement.parts
  assert.notEqual(buildUserMessageEntryRecords([message], records)[0].entry, entry)
})

test('buildUserMessageEntryRecords numbers entries from main-stamped indexes when present', () => {
  const messages: ChatMessage[] = [
    { id: 'u0', role: 'user', parts: [{ type: 'text', text: 'first' }] },
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'second' }], metadata: { activeTurnIndex: 7, turnId: 'turn-7' } },
    { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'third' }] },
  ] as ChatMessage[]
  const entries = buildUserMessageEntryRecords(messages).map((record) => record.entry)
  assert.deepEqual(entries.map((entry) => entry.turnIndex), [0, 7, 8])
  assert.equal(entries[1].turnId, 'turn-7')
})
