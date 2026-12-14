import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import { MAIN_WINDOW_ACTION_IDS, windowSelectionForShortcut } from '../../src/shared/actions/window-command-ids'
import { FOCUSED_NEWTAB_URL } from '../../src/shared/internal-pages/urls'
import { BROWSER_SHORTCUT_TRIGGER_CHANNEL } from '../../src/shared/shortcuts/contracts'

const source = ts.createSourceFile('main.ts', readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
let resolver: ts.Expression | undefined
function visit(node: ts.Node) {
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'registerBrowserShortcuts') {
    const registration = node.arguments[0] as ts.ObjectLiteralExpression
    resolver = (registration.properties.find(property => property.name?.getText(source) === 'resolveMainHandler') as ts.PropertyAssignment)?.initializer
  }
  ts.forEachChild(node, visit)
}
visit(source); assert(resolver)
const executable = ts.transpileModule('(' + resolver.getText(source) + ')', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

for (const managed of [true, false]) for (const terminal of [true, false]) {
  test(`configured/native Action shortcuts: managed=${managed}, terminal=${terminal}`, async () => {
    const calls: unknown[] = []
    const owner = { id: 7, webContents: { send: (channel: string, event: unknown) => calls.push(['trigger', channel, JSON.parse(JSON.stringify(event))]) } }
    let custom = true
    const resolve = vm.runInNewContext(executable, { MAIN_WINDOW_ACTION_IDS, windowSelectionForShortcut,
      FOCUSED_NEWTAB_URL, BROWSER_SHORTCUT_TRIGGER_CHANNEL,
      getRadiusConfig: () => ({ read: () => ({ actions: { custom: custom ? [{ id: 'custom.docs' }] : [] } }) }),
      focusedBrowserShellWindowForShortcut: (options: { targetWindow: unknown }) => options.targetWindow,
      browserWindowRuntimes: new Map(managed ? [[7, { session: { synchronize: () => {
        calls.push('sync')
        return { model: { activeTabId: 11, revision: 3, layoutRevision: 4 } }
      } },
        executeWhenReady: async (command: unknown) => calls.push(JSON.parse(JSON.stringify(command))) }]] : []),
      isBrowserTabShortcutTerminalFocused: () => terminal,
      dispatchBrowserShortcut: (id: string, options: { targetWindow: unknown }) => { assert.equal(options.targetWindow, owner); calls.push(['renderer', id]) },
      console,
    })
    for (const id of ['custom.docs', 'chat.new']) {
      calls.length = 0
      resolve(id)({ targetWindow: owner, source: 'keyboard' })
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(calls, managed && !terminal ? ['sync', { type: 'capability', capability: 'omnibox', command: 'perform-action',
        argument: { actionId: id, tabId: 11 } }] : [['renderer', id]])
    }
    calls.length = 0
    resolve('tabs.split-right')({ targetWindow: owner, source: 'keyboard' })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, managed && !terminal ? [
      'sync',
      ['trigger', BROWSER_SHORTCUT_TRIGGER_CHANNEL, { id: 'tabs.split-right', handledByMain: true }],
      { type: 'capability', capability: 'splits', command: 'open-url', argument: { tabId: 11, direction: 'right',
        url: FOCUSED_NEWTAB_URL, expectedRevision: 3, expectedLayoutRevision: 4 } },
    ] : [['renderer', 'tabs.split-right']], 'split right opens a focused new tab in a split from main')
    for (const id of ['tabs.next', 'tabs.previous', 'tabs.select-1', 'tabs.select-9'] as const) {
      calls.length = 0
      resolve(id)({ targetWindow: owner, source: 'keyboard' })
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(calls, managed && !terminal
        ? [{ type: 'select', target: windowSelectionForShortcut(id) }]
        : [['renderer', id]], 'managed selection must not load the palette or wait for a renderer')
    }
    assert.equal(resolve('chat.attach-project'), undefined)
    custom = false
    assert.equal(resolve('custom.docs'), undefined, 'Removed custom bindings cannot keep a stale main handler')
  })
}
