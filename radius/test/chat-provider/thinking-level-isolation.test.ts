import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

import type { BrowserShellRuntimeSelection } from '../../src/shared/chat/contracts'
import type { ChatPageCommand } from '../../src/shared/internal-pages/contracts/chat'
import { sendNewtabSetDefaultChatEffort } from '../../src/shared/internal-pages/newtab-commands'
import { isPiCodexIntelligenceLevel } from '../../src/shared/pi/codex-runtime-settings'
import { chatHostReducer, type ChatHostAction } from '../../src/renderer/features/chat/host/browser-shell-chat-host-reducer'
import { CHAT_HOST_REDUCER_DEPS, createInitialBrowserShellChatHostState } from '../../src/renderer/features/chat/host/browser-shell-chat-host-state'
import { RendererChatRuntimeService } from '../../src/renderer/features/chat/host/renderer-chat-runtime-service'
import { clampRuntimeIntelligenceLevelForRuntimeModel } from '../../src/renderer/features/chat/runtime/browser-shell-runtime-provider-data'
import { clampIntelligenceForModelId } from '../../src/renderer/internal-pages/newtab/helpers/control-options'

// Execute the production picker callbacks without mounting the entire editor,
// terminal, and native-page bridge. AST lookup fails if a handler is renamed;
// the callback body is never duplicated in this test.
function pickerCallback(path: string, name: string, globals: Record<string, unknown>): (level: string) => void {
  const text = readFileSync(new URL(`../../src/renderer/${path}`, import.meta.url), 'utf8')
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let callback: ts.ArrowFunction | undefined
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name
      && node.initializer && ts.isCallExpression(node.initializer)) {
      const argument = node.initializer.arguments[0]
      if (argument && ts.isArrowFunction(argument)) callback = argument
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert(callback, `Missing ${name} callback in ${path}`)
  const code = ts.transpileModule(`(${callback.getText(source)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  return vm.runInNewContext(code, globals)
}

function fixture() {
  let state = createInitialBrowserShellChatHostState()
  let defaults = { model: 'codex-bridge/gpt-5.5', intelligenceLevel: 'medium', permissions: 'auto' }
  const defaultWrites: string[] = []
  const host = {
    getSnapshot: () => state,
    dispatch: (action: ChatHostAction) => {
      const next = chatHostReducer(state, action, CHAT_HOST_REDUCER_DEPS)
      const changed = next !== state
      state = next
      return changed
    },
  }
  const settings = { getSnapshot: () => ({ declaredChatDefaults: defaults }), subscribe: () => () => {} }
  const auth = { getSnapshot: () => ({ statuses: null }), subscribe: () => () => {} }
  const service = new RendererChatRuntimeService(host, settings, auth)
  const setDefault = (effort: string) => {
    defaultWrites.push(effort)
    defaults = { ...defaults, intelligenceLevel: effort }
  }
  return { service, defaultWrites, setDefault,
    reloadedService: () => new RendererChatRuntimeService(host, settings, auth) }
}

function chatPage(f: ReturnType<typeof fixture>, chatId: string | null, isStartSurface = true) {
  let runtime = f.service.getRuntimeSelection(chatId)
  const commands: ChatPageCommand[] = []
  const stagedDefaults: Partial<BrowserShellRuntimeSelection>[] = []
  const select = pickerCallback('internal-pages/chat/use-chat-model-controls.ts', 'handleIntelligenceChange', {
    runtime,
    resolvedChatId: chatId,
    shouldUpdateSharedRuntimeDefaults: !chatId || isStartSurface,
    isPiCodexIntelligenceLevel,
    clampRuntimeIntelligenceLevelForRuntimeModel,
    applyOptimisticRuntimePatch: (patch: Partial<BrowserShellRuntimeSelection>) => { runtime = { ...runtime, ...patch } },
    stageNextTabRuntimeDefaults: (patch: Partial<BrowserShellRuntimeSelection>) => { stagedDefaults.push(patch) },
    postChatCommand: (command: ChatPageCommand) => {
      commands.push(command)
      // This is the real host effect that used to leak to the adjacent pane.
      if (command.type === 'set-default-chat-effort') f.setDefault(command.effort)
    },
  })
  return { select, commands, stagedDefaults, runtime: () => runtime,
    flushHost: () => {
      for (const command of commands) {
        if (command.type === 'select-runtime') f.service.setRuntimeSelection(command.chatId, command.runtime)
      }
    } }
}

for (const isStartSurface of [true, false]) {
  test(`split chat thinking stays scoped ${isStartSurface ? 'before' : 'after'} the first message`, () => {
    const f = fixture()
    if (!isStartSurface) f.service.beginConversationTurn('scope', 'left', f.service.getRuntimeSelection('left'))
    const rightBefore = f.service.getRuntimeSelection('right')
    const left = chatPage(f, 'left', isStartSurface)
    left.select('high')
    assert.equal(left.runtime().intelligenceLevel, 'high', 'the edited page updates immediately')
    assert.deepEqual(f.service.getRuntimeSelection('right'), rightBefore, 'optimistic changes do not reach siblings')
    assert.deepEqual(f.defaultWrites, [])
    assert.deepEqual(left.stagedDefaults, [], 'no cross-page bootstrap default is staged')
    assert.deepEqual(left.commands.map(command => command.type), ['select-runtime'])
    left.flushHost()
    assert.equal(f.service.getRuntimeSelection('left').intelligenceLevel, 'high')
    assert.deepEqual(f.service.getRuntimeSelection('right'), rightBefore, 'host snapshots remain conversation-scoped')

    const right = chatPage(f, 'right')
    right.select('low')
    right.flushHost()
    assert.equal(f.service.getRuntimeSelection('left').intelligenceLevel, 'high')
    assert.equal(f.service.getRuntimeSelection('right').intelligenceLevel, 'low')
    assert.equal(f.service.getRuntimeSelection('new-chat').intelligenceLevel, 'medium', 'profile defaults are unchanged')
    const reloaded = f.reloadedService()
    assert.equal(reloaded.getRuntimeSelection('left').intelligenceLevel, 'high')
    assert.equal(reloaded.getRuntimeSelection('right').intelligenceLevel, 'low')
  })
}

test('a start page without a conversation id keeps its thinking choice local for its first send', () => {
  const f = fixture()
  const start = chatPage(f, null)
  start.select('high')
  assert.equal(start.runtime().intelligenceLevel, 'high')
  assert.equal(f.service.getRuntimeSelection('other-pane').intelligenceLevel, 'medium')
  assert.deepEqual(start.commands, [])
  assert.deepEqual(start.stagedDefaults, [])
  f.service.beginConversationTurn('scope', 'created-on-send', start.runtime())
  assert.equal(f.service.getRuntimeSelection('created-on-send').intelligenceLevel, 'high')
  assert.equal(f.service.getRuntimeSelection('other-pane').intelligenceLevel, 'medium')
})

test('legacy new-tab thinking controls do not broadcast settings to other split panes', () => {
  const f = fixture()
  const initial = f.service.getRuntimeSelection()
  let level: string | null = null
  let closed = 0
  const posts: string[] = []
  const select = pickerCallback('internal-pages/newtab/NewTab.tsx', 'selectIntelligence', {
    runtimeModelId: initial.model,
    clampIntelligenceForModelId,
    setIntelligenceLevel: (effort: string) => { level = effort },
    closeMenu: () => { closed += 1 },
    sendNewtabSetDefaultChatEffort,
    post: (channel: string, payload: { effort: string }) => {
      posts.push(channel)
      if (channel === 'newtab:set-default-chat-effort') f.setDefault(payload.effort)
    },
  })
  select('high')
  assert.equal(level, 'high')
  assert.equal(closed, 1)
  assert.deepEqual(posts, [])
  assert.equal(f.service.getRuntimeSelection('other-pane').intelligenceLevel, 'medium')
})

test('two surfaces bound to the same conversation see the selection on remount', () => {
  const f = fixture()
  const page = chatPage(f, 'left', false)
  page.select('high')
  page.flushHost()
  assert.equal(chatPage(f, 'left', false).runtime().intelligenceLevel, 'high')
  assert.equal(chatPage(f, 'right', false).runtime().intelligenceLevel, 'medium')
  assert.deepEqual(f.defaultWrites, [])
})

test('invalid thinking changes send no commands and do not change the page', () => {
  const f = fixture()
  const page = chatPage(f, 'left')
  const before = page.runtime()
  page.select('not-an-effort')
  assert.equal(page.runtime(), before)
  assert.deepEqual(page.commands, [])
  assert.deepEqual(f.defaultWrites, [])
})
