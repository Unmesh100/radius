import { describe, expect, it } from 'vitest'

import type {
  ChatMessage,
  ChatMessageMetadata,
  ChatRequest,
  ChatTransport,
  ChatTelemetry,
  MessageBuilder,
  UIMessageChunk,
} from '@inspector/contracts'
import { StreamingSessionServiceImpl } from '../StreamingSessionService'

interface ControlledChunks<T> {
  iterable: AsyncIterable<T>
  push(chunk: T): void
  finish(): void
}

function createControlledChunks<T>(): ControlledChunks<T> {
  const chunks: T[] = []
  const waiters: Array<() => void> = []
  let finished = false

  const wake = () => {
    const pending = waiters.splice(0, waiters.length)
    for (const waiter of pending) waiter()
  }

  return {
    push(chunk) {
      if (finished) return
      chunks.push(chunk)
      wake()
    },
    finish() {
      if (finished) return
      finished = true
      wake()
    },
    iterable: {
      async *[Symbol.asyncIterator]() {
        while (true) {
          if (chunks.length > 0) {
            yield chunks.shift() as T
            continue
          }
          if (finished) return
          await new Promise<void>((resolve) => waiters.push(resolve))
        }
      },
    },
  }
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < 1_000) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function getText(message: ChatMessage): string {
  return (message.parts ?? [])
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('')
}

function createMessageBuilder(): MessageBuilder<ChatMessage, ChatMessageMetadata> {
  let nextId = 0
  return {
    createUserMessage(input) {
      nextId += 1
      return {
        id: `user-${nextId}`,
        role: 'user',
        parts: [{ type: 'text', text: input.text }],
        metadata: input.metadata,
      }
    },
    createAssistantMessage() {
      nextId += 1
      return {
        id: `assistant-${nextId}`,
        role: 'assistant',
        parts: [],
      }
    },
  }
}

describe('StreamingSessionServiceImpl', () => {
  it.each([
    new Error(JSON.stringify({ error: { message: 'Image count exceeded', type: 'invalid_request_error', code: 'image_limit' } })),
    { error: { message: 'Image count exceeded', type: 'invalid_request_error', code: 'image_limit' } },
  ])('preserves error details in session state and both telemetry callbacks (%j)', async (failure) => {
    const streams: Parameters<NonNullable<ChatTelemetry['onStreamingFailed']>>[0][] = []
    const runs: Parameters<NonNullable<ChatTelemetry['errorRun']>>[0][] = []
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport: { async send() { throw failure } },
      hostCapabilities: {},
      messageBuilder: createMessageBuilder(),
      telemetry: { onStreamingFailed: (payload) => { streams.push(payload) }, errorRun: (payload) => { runs.push(payload) } },
    })
    service.getOrCreateSession('scope', 'failure')
    await service.sendMessage('scope', 'failure', { text: 'Inspect images' }, {
      body: { model: 'gpt-6-astra', provider: 'codex-bridge' },
    })
    const state = service.getSession('scope', 'failure')?.state
    expect(state?.status).toBe('error')
    expect(state?.error?.message).toContain('Image count exceeded')
    expect(streams).toHaveLength(1)
    expect(runs).toHaveLength(1)
    for (const payload of [...streams, ...runs]) {
      expect(payload).toMatchObject({ errorType: 'invalid_request_error', errorCode: 'image_limit',
        provider: 'codex-bridge', model: 'gpt-6-astra' })
    }
    expect(streams[0].errorMessage).toBe('Image count exceeded')
    expect(runs[0].message).toBe('Image count exceeded')
  })

  it.each([false, true])('preserves the edited turn stamp across background gaps (rollback snapshot: %s)', async (withRollback) => {
    const requests: ChatRequest<ChatMessage>[] = []
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport: {
        async send() { throw new Error('unused') },
        async sendEvents(request) {
          requests.push(request)
          return (async function* () { yield { type: 'finish' } satisfies UIMessageChunk<ChatMessage> })()
        },
      },
      hostCapabilities: {}, messageBuilder: createMessageBuilder(),
    })
    const user = (index: number): ChatMessage => ({
      id: `original-${index}`, role: 'user', parts: [{ type: 'text', text: `question ${index}` }],
      metadata: { activeTurnIndex: index, turnId: `turn-${index}` },
    })
    const background: ChatMessage = { id: 'background', role: 'assistant', parts: [{ type: 'text', text: 'Earlier background reply' }] }
    const snapshot = [user(0), background, user(2), user(3)]
    service.getOrCreateSession('scope', 'session')
    service.setMessages('scope', 'session', snapshot)
    await service.sendMessageWithPreflight('scope', 'session', { text: 'edited', metadata: { model: 'edited-model' } }, {
      baseMessages: snapshot.slice(0, 2), kind: 'resubmit',
      ...(withRollback ? { rollbackMessagesOnError: snapshot } : {}),
    })
    const request = requests[0]
    expect(request.replacesMessageId).toBe('original-2')
    expect(request.activeTurnIndex).toBe(2)
    expect(request.messages.at(-1)?.id).not.toBe('original-2')
    expect(request.messages.at(-1)?.metadata).toEqual({ model: 'edited-model', activeTurnIndex: 2 })
    expect(request.historyMessages?.at(-1)?.metadata?.activeTurnIndex).toBe(2)
    expect(request.historyMessages?.map(getText)).toEqual(['question 0', 'Earlier background reply', 'edited'])
    expect(snapshot[2].metadata?.turnId).toBe('turn-2')
  })

  it('removes retracted compatibility text without deleting the replacement or unrelated segments', async () => {
    const chunks = createControlledChunks<UIMessageChunk<ChatMessage>>()
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport: { async send() { throw new Error('unused') }, async sendEvents() { return chunks.iterable } },
      hostCapabilities: {}, messageBuilder: createMessageBuilder(),
    })
    const sent = service.sendMessage('scope', 'session', { text: 'question' })
    for (const [id, text] of [['keep', 'Keep.'], ['withdraw', 'Withdraw.']]) {
      chunks.push({ type: 'text-start', id })
      chunks.push({ type: 'text-delta', id, delta: text })
      chunks.push({ type: 'text-end', id })
    }
    await waitFor(() => service.getMessages('scope', 'session').some((message) => getText(message).includes('Withdraw.')), 'partial text')
    chunks.push({ type: 'data-retractedTextSegments', data: { ids: ['withdraw', 'unknown'] } })
    chunks.push({ type: 'text-start', id: 'replacement' })
    chunks.push({ type: 'text-delta', id: 'replacement', delta: 'Replacement.' })
    chunks.push({ type: 'finish' })
    chunks.finish()
    await sent
    expect(service.getMessages('scope', 'session').map(getText)).toEqual(['question', 'Keep.Replacement.'])
  })
  it.each(['throw', 'stop', 'continue'] as const)('retains an assigned index on early %s', async (outcome) => {
    let published: ChatMessage | undefined
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport: {
        async send() { throw new Error('unused') },
        async sendEvents(request, options) {
          const question = request.messages[0]
          published = question
          if (outcome === 'continue') {
            options?.onTurnAssigned?.(question.id, 'turn', 5)
            throw new Error('Continue rejected')
          }
          return (async function* () {
            yield { type: 'update-message', message: {
              id: question.id, metadata: { activeTurnIndex: 5, turnId: 'turn' },
            } } satisfies UIMessageChunk<ChatMessage>
            if (outcome === 'stop') service.stop('scope', 'session')
            throw new Error('Stream interrupted')
          })()
        },
      },
      hostCapabilities: {}, messageBuilder: createMessageBuilder(),
    })
    await service.sendMessage('scope', 'session', { text: 'question' })
    const state = service.getSession('scope', 'session')!.state
    expect(state.messages[0].metadata).toMatchObject({ activeTurnIndex: 5, turnId: 'turn' })
    expect(published?.metadata?.activeTurnIndex).toBeUndefined()
    expect(state.status).toBe(outcome === 'stop' ? 'ready' : 'error')
  })

  it('publishes the last text and activity batch on stream failure without mutating earlier snapshots', async () => {
    const chunks = createControlledChunks<UIMessageChunk<ChatMessage>>()
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport: { async send() { throw new Error('unused') }, async sendEvents() { return chunks.iterable } },
      hostCapabilities: {}, messageBuilder: createMessageBuilder(),
    })
    const sent = service.sendMessage('scope', 'session', { text: 'question' })
    chunks.push({ type: 'text-delta', id: 'text', delta: 'one' })
    await waitFor(() => service.getMessages('scope', 'session').length === 2, 'first publication')
    const first = service.getMessages('scope', 'session')[1]
    chunks.push({ type: 'text-delta', id: 'text', delta: ' two' })
    const activity = { type: 'data-status', data: { label: 'Reading' } } as const
    chunks.push(activity)
    chunks.push({ type: 'error', errorText: 'Stream interrupted' })
    chunks.finish()
    await sent
    const state = service.getSession('scope', 'session')!.state
    expect(state.status).toBe('error')
    expect(state.error?.message).toBe('Stream interrupted')
    expect(getText(first)).toBe('one')
    expect(first.parts).toHaveLength(1)
    expect(getText(state.messages[1])).toBe('one two')
    expect(state.messages[1].parts.at(-1)).toEqual(activity)
  })

  it('keeps a published assistant immutable across a mid-stream append', async () => {
    const chunks = createControlledChunks<UIMessageChunk<ChatMessage>>()
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport: { async send() { throw new Error('unused') }, async sendEvents() { return chunks.iterable } },
      hostCapabilities: {}, messageBuilder: createMessageBuilder(),
    })
    const sent = service.sendMessage('scope', 'session', { text: 'question' })
    chunks.push({ type: 'text-delta', id: 'text', delta: 'one' })
    await waitFor(() => service.getMessages('scope', 'session').length === 2, 'first reply')
    chunks.push({ type: 'append-message', message: { id: 'system', role: 'system', parts: [] } })
    await waitFor(() => service.getMessages('scope', 'session').length === 3, 'append')
    const previous = service.getMessages('scope', 'session')
    chunks.push({ type: 'text-delta', id: 'text', delta: ' two' })
    chunks.finish()
    await sent
    expect(getText(previous[1])).toBe('one')
    expect(getText(service.getMessages('scope', 'session')[1])).toBe('one')
  })

  it('publishes one immutable suffix per batch and invalidates earlier edits', async () => {
    const chunks = createControlledChunks<UIMessageChunk<ChatMessage>>()
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport: { async send() { throw new Error('unused') }, async sendEvents() { return chunks.iterable } },
      hostCapabilities: {}, messageBuilder: createMessageBuilder(),
    })
    const sent = service.sendMessage('scope', 'session', { text: 'question' })
    const state = () => service.getSession('scope', 'session')!.state
    chunks.push({ type: 'text-delta', id: 'text', delta: 'one' })
    await waitFor(() => state().messages.length === 2, 'first publication')
    const first = state()
    expect(first.messageChange?.start).toBe(1)
    chunks.push({ type: 'text-delta', id: 'text', delta: ' two' })
    chunks.push({ type: 'text-delta', id: 'text', delta: ' three' })
    await waitFor(() => state().messages !== first.messages, 'second publication')
    const second = state()
    expect(second.messageChange).toMatchObject({ previous: first.messageChange!.revision, start: 1 })
    expect(first.messages.map(getText)).toEqual(['question', 'one'])
    expect(second.messages.map(getText)).toEqual(['question', 'one two three'])
    chunks.push({ type: 'update-message', message: { id: first.messages[0].id, parts: [{ type: 'text', text: 'changed' }] } })
    chunks.push({ type: 'text-delta', id: 'text', delta: ' four' })
    chunks.finish()
    await sent
    expect(state().messageChange).toMatchObject({ previous: second.messageChange!.revision, start: 0 })
    expect(state().messages.map(getText)).toEqual(['changed', 'one two three four'])
    expect(second.messages.map(getText)).toEqual(['question', 'one two three'])
    const revision = state().messageChange!.revision
    service.setMessages('scope', 'session', state().messages)
    expect(state().messageChange).toMatchObject({ previous: revision, start: 0 })
    expect(state().messageChange!.revision).not.toBe(revision)
  })

  it('reports transport acceptance before the response stream completes', async () => {
    const chunks = createControlledChunks<UIMessageChunk<ChatMessage>>()
    const transport: ChatTransport<ChatRequest<ChatMessage>, ChatMessage, ChatMessageMetadata> = {
      async send() {
        throw new Error('send should not be used when sendEvents is available')
      },
      async sendEvents() {
        return chunks.iterable
      },
    }
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport,
      hostCapabilities: {},
      messageBuilder: createMessageBuilder(),
    })
    let accepted = false
    let completed = false
    let failure: unknown = null

    const send = service.sendMessageWithPreflight('scope', 'session', { text: 'hello' }, {
      onAccepted: () => {
        accepted = true
      },
    }).then(() => {
      completed = true
    }).catch((error) => {
      failure = error
    })

    await waitFor(() => accepted || failure !== null, 'transport acceptance')
    if (failure) throw failure
    expect(completed).toBe(false)
    chunks.finish()
    await send
    expect(completed).toBe(true)
  })

  it('does not report acceptance when the transport rejects the request', async () => {
    const transport: ChatTransport<ChatRequest<ChatMessage>, ChatMessage, ChatMessageMetadata> = {
      async send() {
        throw new Error('send should not be used when sendEvents is available')
      },
      async sendEvents() {
        throw new Error('transport rejected')
      },
    }
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport,
      hostCapabilities: {},
      messageBuilder: createMessageBuilder(),
    })
    let accepted = false

    await expect(service.sendMessageWithPreflight('scope', 'session', { text: 'hello' }, {
      rollbackMessagesOnError: [],
      onAccepted: () => {
        accepted = true
      },
    })).rejects.toThrow('transport rejected')
    expect(accepted).toBe(false)
  })

  it('does not report acceptance when preflight rejects before transport starts', async () => {
    let transportStarted = false
    const transport: ChatTransport<ChatRequest<ChatMessage>, ChatMessage, ChatMessageMetadata> = {
      async send() {
        throw new Error('send should not be used when sendEvents is available')
      },
      async sendEvents() {
        transportStarted = true
        return (async function* () {
          yield { type: 'finish' } satisfies UIMessageChunk<ChatMessage>
        })()
      },
    }
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport,
      hostCapabilities: {},
      messageBuilder: createMessageBuilder(),
    })
    let accepted = false

    await expect(service.sendMessageWithPreflight('scope', 'session', { text: 'hello' }, {
      preflight: async () => {
        throw new Error('preflight rejected')
      },
      onAccepted: () => {
        accepted = true
      },
    })).rejects.toThrow('preflight rejected')
    expect(transportStarted).toBe(false)
    expect(accepted).toBe(false)
  })

  it('ignores chunks from a stale stream after a newer send aborts it', async () => {
    const streams: Array<{
      chunks: ControlledChunks<UIMessageChunk<ChatMessage>>
      signal?: AbortSignal
    }> = []
    const transport: ChatTransport<ChatRequest<ChatMessage>, ChatMessage, ChatMessageMetadata> = {
      async send() {
        throw new Error('send should not be used when sendEvents is available')
      },
      async sendEvents(_request, options) {
        const chunks = createControlledChunks<UIMessageChunk<ChatMessage>>()
        streams.push({ chunks, signal: options?.signal })
        return chunks.iterable
      },
    }
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport,
      hostCapabilities: {},
      messageBuilder: createMessageBuilder(),
    })

    const first = service.sendMessage('scope', 'session', { text: 'first' })
    await waitFor(() => streams.length === 1, 'first stream start')

    streams[0].chunks.push({ type: 'text-start', id: 'first-answer' })
    streams[0].chunks.push({ type: 'text-delta', id: 'first-answer', delta: 'First answer' })
    await waitFor(
      () => service.getMessages('scope', 'session').some((message) => getText(message) === 'First answer'),
      'first assistant text',
    )

    const second = service.sendMessage('scope', 'session', { text: 'second' })
    await waitFor(() => streams.length === 2, 'second stream start')
    expect(streams[0].signal?.aborted).toBe(true)

    streams[0].chunks.push({ type: 'text-delta', id: 'first-answer', delta: ' stale' })
    streams[0].chunks.push({ type: 'finish' })
    streams[0].chunks.finish()
    await new Promise((resolve) => setTimeout(resolve, 25))

    expect(service.getMessages('scope', 'session').map(getText)).toEqual([
      'first',
      'First answer',
      'second',
    ])

    streams[1].chunks.push({ type: 'text-start', id: 'second-answer' })
    streams[1].chunks.push({ type: 'text-delta', id: 'second-answer', delta: 'Second answer' })
    streams[1].chunks.push({ type: 'finish' })
    streams[1].chunks.finish()

    await Promise.all([first, second])
    expect(service.getMessages('scope', 'session').map(getText)).toEqual([
      'first',
      'First answer',
      'second',
      'Second answer',
    ])
  })

  it('marks resubmits as active-turn replacements over the truncated transcript', async () => {
    const requests: ChatRequest<ChatMessage, ChatMessageMetadata>[] = []
    const transport: ChatTransport<ChatRequest<ChatMessage>, ChatMessage, ChatMessageMetadata> = {
      async send() {
        throw new Error('send should not be used when sendEvents is available')
      },
      async sendEvents(request) {
        requests.push(request)
        return (async function* () {
          yield { type: 'finish' } satisfies UIMessageChunk<ChatMessage>
        })()
      },
    }
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport,
      hostCapabilities: {},
      messageBuilder: createMessageBuilder(),
    })
    const first = {
      id: 'user-original',
      role: 'user',
      parts: [{ type: 'text', text: 'original' }],
    } satisfies ChatMessage
    const firstReply = {
      id: 'assistant-original',
      role: 'assistant',
      parts: [{ type: 'text', text: 'reply' }],
    } satisfies ChatMessage
    const staleFollowUp = {
      id: 'user-stale',
      role: 'user',
      parts: [{ type: 'text', text: 'stale follow-up' }],
    } satisfies ChatMessage
    const staleReply = {
      id: 'assistant-stale',
      role: 'assistant',
      parts: [{ type: 'text', text: 'stale reply' }],
    } satisfies ChatMessage
    const snapshot = [first, firstReply, staleFollowUp, staleReply]

    service.getOrCreateSession('scope', 'session')
    service.setMessages('scope', 'session', snapshot)

    await service.sendMessageWithPreflight('scope', 'session', { text: 'edited follow-up' }, {
      baseMessages: snapshot.slice(0, 2),
      kind: 'resubmit',
    })

    expect(requests).toHaveLength(1)
    expect(requests[0].restartPolicy).toBe('replace-active')
    expect(requests[0].replacesMessageId).toBe('user-stale')
    expect(requests[0].activeTurnIndex).toBe(1)
    expect(requests[0].messages.map(getText)).toEqual([
      'original',
      'reply',
      'edited follow-up',
    ])
    expect(requests[0].historyMessages?.map(getText)).toEqual([
      'original',
      'reply',
      'edited follow-up',
    ])
    expect(service.getMessages('scope', 'session').map(getText)).toEqual([
      'original',
      'reply',
      'edited follow-up',
    ])
  })
})

it('forwards the same main-process failure ID to both telemetry callbacks', async () => {
  const ids: Array<string | undefined> = []
  const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
    transport: { async send() { throw Object.assign(new Error('Turn failed'), { reportedRunId: 'run-id' }) } },
    hostCapabilities: {},
    messageBuilder: createMessageBuilder(),
    telemetry: {
      onStreamingFailed: payload => { ids.push(payload.reportedRunId) },
      errorRun: payload => { ids.push(payload.reportedRunId) },
    },
  })
  service.getOrCreateSession('scope', 'failure')
  await service.sendMessage('scope', 'failure', { text: 'test' }, { body: { provider: 'claude-code' } })
  expect(ids).toEqual(['run-id', 'run-id'])
})
