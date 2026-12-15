import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import type { ChatMessage } from '@inspector/contracts'
import type { ChatPageSnapshot } from '../../src/shared/internal-pages/contracts/chat.ts'
import { createChatBootstrapSnapshot, messagePrefix } from '../../src/renderer/internal-pages/chat/bootstrap-snapshot.ts'
import { mergeRestoredChatHistory } from '../../src/renderer/features/chat/transport/merge-restored-chat-history.ts'

test('bootstrap subscribes before ready and replays the snapshot across the React import and effect gap', () => {
  const inbox = createChatBootstrapSnapshot()
  const snapshot = { route: { chatId: 'chat', exists: true }, session: { messages: [{ id: 'answer' }] } } as ChatPageSnapshot
  let listener: ((payload: unknown) => void) | undefined
  let readyCount = 0
  const bridge = {
    onMessage(channel: string, callback: (payload: unknown) => void) {
      assert.equal(channel, 'chat:snapshot')
      listener = callback
      return () => {}
    },
    postMessage(channel: string, payload: unknown) {
      assert.equal(channel, 'chat:command')
      assert.equal((payload as { type: string }).type, 'ready')
      readyCount += 1
      assert.ok(listener)
      listener(snapshot)
    },
  }
  inbox.connect(bridge, 'chat', null)
  assert.equal(inbox.read('chat'), snapshot, 'initial React render has the already delivered messages')
  assert.equal(inbox.read('other-chat'), null, 'route changes cannot borrow another conversation')
  const latest = { ...snapshot, session: { ...snapshot.session!, messageCount: 2 } }
  listener!(latest)
  const observed: ChatPageSnapshot[] = []
  const unsubscribe = inbox.subscribe((value) => observed.push(value))
  assert.deepEqual(observed, [latest], 'an update between initial render and effect registration is replayed')
  inbox.connect(bridge, 'chat', null)
  assert.equal(readyCount, 1)
  unsubscribe()
  listener!(snapshot)
  assert.equal(observed.length, 1)
})

test('restoration refresh adds geometry to cached replies while preserving a newer user message and live metadata', () => {
  const answer: ChatMessage = { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: 'Done' }], metadata: { live: true } }
  const newer: ChatMessage = { id: 'new', role: 'user', parts: [{ type: 'text', text: 'Continue' }] }
  const layout = { turnId: 'turn', revision: 'turn:3:3:1', source: { version: 1 } }
  const persisted = [{ ...answer, metadata: { restoredTurnLayout: layout } }]
  const current = [answer, newer]
  const merged = mergeRestoredChatHistory(current, persisted, false)
  assert.equal(merged.length, 2)
  assert.equal(merged[1], newer)
  assert.equal(merged[0].metadata?.restoredTurnLayout, layout)
  assert.equal(merged[0].metadata?.live, true)
  assert.equal(mergeRestoredChatHistory(merged, persisted, false), merged, 'unchanged geometry does not republish the transcript')
  const edited = [{ ...answer, parts: [{ type: 'text', text: 'A newer answer' }] }]
  assert.equal(mergeRestoredChatHistory(edited, persisted, false), edited)
  const cleared: ChatMessage[] = []
  assert.equal(mergeRestoredChatHistory(cleared, persisted, false), cleared, 'late history cannot undo a clear or live turn start')
  assert.equal(mergeRestoredChatHistory(cleared, persisted, true), persisted)
  assert.equal(mergeRestoredChatHistory(merged, [answer], false)[0].metadata?.restoredTurnLayout, undefined, 'invalidated geometry is removed on refresh')
})

test('boot and app share the early snapshot subscription and place branch controls in the composer', () => {
  const read = (path: string) => readFileSync(new URL(`../../src/renderer/${path}`, import.meta.url), 'utf8')
  const boot = read('internal-pages/chat/boot.ts')
  assert.ok(boot.indexOf('chatBootstrapSnapshot.connect(') < boot.lastIndexOf("import('./main')"))
  const main = readChatPageSource('use-chat-page-bridge.ts', 'use-chat-session.ts')
  assert.match(main, /useState<ChatPageSnapshot \| null>\(\(\) => chatBootstrapSnapshot.read\(chatId\)\)/)
  assert.match(main, /chatBootstrapSnapshot.subscribe/)
  // #1001 (969628552d) replaced the empty branch footer reservation with a
  // project strip above the composer; boot shell and app share its markup.
  assert.match(read('internal-pages/chat/boot-shell.ts'), /<div class="newtab-controls chat-input-project-strip">/)
  assert.match(read('features/chat/components/chat-surface.tsx'), /<div className="newtab-controls chat-input-project-strip">\s*<ChatBranchDropdown/)
})


test('bootstrap retries an unacknowledged ready before React loads and stops after the snapshot', () => {
  const scheduled: Array<{ callback: () => void; cancelled: boolean }> = []
  const inbox = createChatBootstrapSnapshot({ scheduleRetry(callback) {
    const task = { callback, cancelled: false }
    scheduled.push(task)
    return () => { task.cancelled = true }
  } })
  const snapshot = { route: { chatId: 'chat', exists: true }, session: { messages: [{ id: 'answer' }] } } as ChatPageSnapshot
  let listener: ((payload: unknown) => void) | undefined
  let readyCount = 0
  inbox.connect({
    onMessage(_channel, callback) { listener = callback; return () => {} },
    postMessage() { readyCount += 1 }, // Native transport drops the first ready during document startup.
  }, 'chat', null)
  assert.equal(readyCount, 1)
  assert.equal(scheduled.length, 1)
  scheduled[0].callback()
  assert.equal(readyCount, 2, 'recovery does not wait for the React mount effect')
  listener!(snapshot)
  assert.equal(inbox.read('chat'), snapshot)
  assert.equal(scheduled.at(-1)?.cancelled, true)
  scheduled.at(-1)!.callback()
  assert.equal(readyCount, 2, 'a callback already queued before acknowledgement must not send again')
})


test('changing routes cancels bootstrap retries for the previous conversation', () => {
  const scheduled: Array<() => void> = []
  const inbox = createChatBootstrapSnapshot({ scheduleRetry(callback) { scheduled.push(callback); return () => {} } })
  let readyCount = 0
  const bridge = { onMessage() { return () => {} }, postMessage() { readyCount += 1 } }
  inbox.connect(bridge, 'old-chat', null)
  inbox.connect(bridge, 'new-chat', null)
  scheduled[0]()
  assert.equal(readyCount, 1)
})

test('an update cannot reuse a transcript from another scope or a broken message range', () => {
  const inbox = createChatBootstrapSnapshot()
  let receive!: (message: unknown) => void
  const commands: unknown[] = []
  inbox.connect({
    onMessage(_channel, callback) { receive = callback; return () => {} },
    postMessage(_channel, command) { commands.push(command) },
  }, 'chat', null)
  const full = {
    route: { chatId: 'chat', exists: true },
    context: { identity: { sessionId: 'session', scopeId: 'scope' } },
    session: { messageRevision: 'revision', messageCount: 1, messages: [{ id: 'private' }] },
  }
  receive(full)
  const session = {
    messageRevision: 'next', messageCount: 1,
    messagePatch: { baseRevision: 'revision', start: 1, messages: [] },
  }
  receive({ ...full, context: { identity: { sessionId: 'session', scopeId: 'other' } }, session })
  receive({ ...full, session: { ...session, messageCount: 2 } })
  assert.equal(inbox.read('chat'), full)
  assert.equal(commands.length, 3)
  for (const command of commands.slice(1)) {
    assert.equal((command as { requireMessages?: boolean }).requireMessages, true)
  }
})

test('only a validated single last-message replacement preserves the history prefix', () => {
  const inbox = createChatBootstrapSnapshot()
  let receive!: (message: unknown) => void
  inbox.connect({
    onMessage(_channel, callback) { receive = callback; return () => {} },
    postMessage() {},
  }, 'chat', null)
  const route = { chatId: 'chat', exists: true }
  const messages = [{ id: 'user' }, { id: 'reply' }]
  receive({ route, session: { messageRevision: 'a', messageCount: 2, messages } })
  const prefix = () => messagePrefix(inbox.read('chat')!.session!.messages!)
  const original = prefix()
  const replace = (baseRevision: string, messageRevision: string, start: number) => {
    receive({ route, session: { messageRevision, messageCount: 2, messagePatch: {
      baseRevision, start, messages: messages.slice(start),
    } } })
    return prefix()
  }
  assert.equal(replace('a', 'b', 1), original)
  assert.equal(replace('b', 'c', 1), original)
  assert.notEqual(replace('c', 'd', 0), original)
})
