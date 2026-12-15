import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { MainOmniboxService, type MainOmniboxTarget } from '../../src/main/features/navigation/main-omnibox-service'
import { SiteSearchStore } from '../../src/main/features/navigation/site-search-store'
import { DEFAULT_SEARCH_PROVIDER } from '../../src/shared/navigation/intent'
import type { OmniboxContentSource, OmniboxResultChangedEvent } from '../../src/shared/navigation/omnibox/chromium-session-service'
import type { OmnibarOverlayInputEvent, OmnibarOverlayShowRequest, OmnibarOverlayShowResponse, OmnibarOverlayUpdateRequest } from '../../src/shared/omnibar-overlay/contracts'

const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)) }

test('provisional destination cleanup runs once on dismissal and prompt replacement', async () => {
  const finished: boolean[] = []
  const h = harness({ prepareTarget: target => { target.onFinished = accepted => { finished.push(accepted) } } })
  await h.service.execute('focus-split')
  await h.service.execute('new-tab')
  assert.deepEqual(finished, [false])
  h.prompts[0].respond({ action: 'dismiss', value: null })
  await flush()
  assert.deepEqual(finished, [false])
  h.prompts[1].respond({ action: 'dismiss', value: null })
  await flush()
  assert.deepEqual(finished, [false, false])
  h.service.dispose()
})

test('a replacement picker waits for provisional close before capturing its surviving target', async () => {
  let finish!: () => void, closed = false, resolutions = 0
  const pending = new Promise<void>(resolve => { finish = () => { closed = true; resolve() } })
  const h = harness({ prepareTarget: target => {
    resolutions++
    if (resolutions === 1) target.onFinished = () => pending
    target.ports.activeTabId = closed ? 22 : 11
  } })
  await h.service.execute('focus-split')
  const replacement = h.service.execute('new-tab')
  await flush()
  assert.equal(h.prompts.length, 1, 'do not show a prompt bound to the pane being closed')
  finish(); await replacement
  assert.equal(h.prompts[1].request.targetTabId, 22)
  h.service.dispose()
})

test('only the newest replacement launches when multiple requests await a provisional close', async () => {
  let finish!: () => void, first = true
  const pending = new Promise<void>(resolve => { finish = resolve })
  const h = harness({ prepareTarget: target => {
    if (first) { first = false; target.onFinished = () => pending }
  } })
  await h.service.execute('focus-split')
  const obsolete = assert.rejects(h.service.execute('new-tab'), /superseded/)
  const latest = h.service.execute('new-tab')
  await flush(); assert.equal(h.prompts.length, 1)
  finish(); await Promise.all([obsolete, latest])
  assert.equal(h.prompts.length, 2)
  h.service.dispose()
})

for (const fail of [false, true]) test(`native invalidation during submission waits for its result (failure=${fail})`, async () => {
  const finished: boolean[] = []
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const h = harness({ prepareTarget: target => {
    target.ports.currentUrl = 'about:blank'
    target.onFinished = accepted => { finished.push(accepted) }
    target.ports.performDefaultAction = async () => {
      h.revoke()
      await pending
      if (fail) throw Error('Native mutation failed')
    }
  } })
  await h.service.execute('focus-split')
  h.prompts[0].respond({ action: 'submit', value: '', selectedSuggestion: { id: 'chat', index: 0, type: 'radius-action' } })
  await flush()
  assert.deepEqual(finished, [], 'do not destroy a pane while native navigation is in flight')
  release(); await flush()
  assert.deepEqual(finished, [!fail])
  h.service.dispose()
})
function harness(options: { revokeOnObserve?: boolean; prepareTarget?: (target: MainOmniboxTarget) => void } = {}) {
  let valid = true, invalidation = () => {}
  let onResult: (event: OmniboxResultChangedEvent) => void = () => {}
  let nativeId = 0
  const effects: string[] = [], errors: unknown[] = [], updates: OmnibarOverlayUpdateRequest[] = []
  const prompts: Array<{ request: OmnibarOverlayShowRequest; input(event: OmnibarOverlayInputEvent): void; respond(value: OmnibarOverlayShowResponse): void }> = []
  const source: OmniboxContentSource = { id: 11, omnibox: {
    suggest: async () => ({ requestId: 'empty', suggestions: [] }),
    startSession: async () => ({ sessionId: `native-${++nativeId}` }),
    updateSessionInput: (id, input) => { effects.push(`input:${id}:${input}`) },
    stopSession: id => { effects.push(`stop:${id}`) },
    closeSession: id => { effects.push(`close:${id}`) },
    onResultChanged: listener => { onResult = listener; return () => { effects.push('unsubscribe') } },
    openSelection: async selection => {
      effects.push(`native-open:${selection.requestId}`)
      return { handled: true, openedUrl: 'https://example.test/selected', alternateNavUrl: '', disposition: 'current-tab',
        destinationUrlEnteredWithoutScheme: false, destinationUrlEnteredWithHttpScheme: false, command: '', error: '' }
    },
  } }
  const target = (newTab: boolean): MainOmniboxTarget => ({
    isCurrent: () => valid,
    sourceNativeLayoutRevision: 4, targetCellId: 'native-cell',
    observeInvalidation: callback => {
      invalidation = callback
      if (options.revokeOnObserve) { valid = false; callback() }
      return () => { effects.push('unobserve') }
    },
    ports: { activeTabId: 11, currentUrl: 'https://example.test/path?q=1#fragment', opensNewTab: newTab,
      webContents: source, searchProvider: DEFAULT_SEARCH_PROVIDER,
      defaultActions: [{ id: 'chat', title: 'New Chat', url: '', type: 'radius-action', paletteAction: 'new-chat' }],
      readTabs: () => [{ tabId: 11, browserTabId: 11, url: 'https://example.test', favicons: [] }],
      navigate: async url => { effects.push(`navigate:${url}`) },
      captureSearch: () => {}, focusChat: () => { effects.push('chat') }, openPageSearch: () => {},
      performDefaultAction: async action => { effects.push(`action:${action}`) },
    },
  })
  const service = new MainOmniboxService({
    resolve: command => { const result = target(command === 'new-tab'); options.prepareTarget?.(result); return result },
    show: (request, input) => new Promise(respond => { prompts.push({ request, input, respond }) }),
    hide: id => { effects.push(`hide:${id}`) },
    update: async request => { updates.push(request); return true },
    favicons: { getCachedFavicon: () => undefined, ensureFavicon: async () => null, ensureSavedPageFavicon: async () => null },
    report: error => errors.push(error),
  })
  return { service, prompts, effects, errors, updates, source,
    revoke: () => { valid = false; invalidation() },
    result: (event: OmniboxResultChangedEvent) => onResult(event),
    setValid: (value: boolean) => { valid = value },
  }
}

test('new-tab opens an empty main-owned picker without creating or navigating a tab', async () => {
  const h = harness()
  const { promptId } = await h.service.execute('new-tab')
  await flush()
  assert.equal(h.prompts[0].request.promptId, promptId)
  assert.equal(h.prompts[0].request.initialValue, '')
  assert.deepEqual(h.prompts[0].request.suggestions?.map(row => row.title), ['New Chat'])
  assert.equal(h.effects.length, 0)
  h.prompts[0].respond({ action: 'dismiss', value: null })
  await flush()
  assert(!h.effects.some(effect => effect.startsWith('navigate:') || effect.startsWith('action:')))
  h.service.dispose()
})

test('main address editing retains the full URL and owns Chromium streaming without event-client binding', async () => {
  const h = harness()
  await h.service.execute('focus-address')
  await flush()
  const prompt = h.prompts[0]
  assert.equal(prompt.request.initialValue, 'https://example.test/path?q=1#fragment')
  assert.equal(prompt.request.selectInitialText, true)
  assert.equal(prompt.request.targetCellId, 'native-cell')
  assert(h.effects.includes('input:native-1:https://example.test/path?q=1#fragment'))
  prompt.input({ promptId: prompt.request.promptId, value: 'https://example.test/selected' })
  await flush()
  h.result({ sessionId: 'native-1', result: { requestId: 'native-1', input: 'https://example.test/selected', resultSeq: 1, done: true,
    suggestions: [{ matchId: 'match-1', nativeLineIndex: 0, contents: 'Selected', description: '', destinationUrl: 'https://example.test/selected',
      fillIntoEdit: 'https://example.test/selected', type: 'url-what-you-typed' }] } })
  await flush()
  assert.equal(h.updates.at(-1)?.suggestions[0].requestId, 'native-1')
  prompt.respond({ action: 'submit', value: 'https://example.test/selected', selectedSuggestion: { id: 'match-1', requestId: 'native-1', index: 0 } })
  await flush()
  assert(h.effects.includes('native-open:native-1'))
  assert(!h.effects.some(effect => effect.startsWith('navigate:')))
  assert(h.effects.includes('close:native-1'))
  assert.deepEqual(h.errors, [])
  h.service.dispose()
})

test('replaced prompts and revoked target leases cannot submit or close a newer prompt', async () => {
  const h = harness()
  await h.service.execute('new-tab')
  const old = h.prompts[0]
  await h.service.execute('new-tab')
  const next = h.prompts[1]
  old.respond({ action: 'submit', value: 'https://old.test' })
  await flush()
  assert(!h.effects.includes(`hide:${next.request.promptId}`))
  assert(!h.effects.some(effect => effect.startsWith('navigate:')))
  h.revoke()
  next.respond({ action: 'submit', value: 'https://revoked.test' })
  await flush()
  assert(h.effects.includes(`hide:${next.request.promptId}`))
  assert(!h.effects.some(effect => effect.startsWith('navigate:')))
  h.service.dispose()
})

test('authorization is checked again after the asynchronous input drain', async () => {
  const h = harness()
  await h.service.execute('new-tab')
  h.prompts[0].respond({ action: 'submit', value: 'https://revoked-during-drain.test' })
  await Promise.resolve()
  h.setValid(false)
  await flush()
  assert(!h.effects.some(effect => effect.startsWith('navigate:')))
  h.service.dispose()
})

test('dispose and unknown commands cannot start a prompt or leave an active query', async () => {
  const h = harness()
  await assert.rejects(h.service.execute('other'), /Unknown/)
  await h.service.execute('focus-address')
  await flush()
  h.service.dispose()
  assert(h.effects.includes('close:native-1'))
  await assert.rejects(h.service.execute('new-tab'), /disposed/)
  h.prompts[0].respond({ action: 'submit', value: 'https://late.test' })
  await flush()
  assert(!h.effects.some(effect => effect.startsWith('navigate:')))
})

test('a reentrant target revocation unsubscribes the observer returned after cancellation', async () => {
  const h = harness({ revokeOnObserve: true })
  await assert.rejects(h.service.execute('new-tab'), /invalidated/)
  assert.equal(h.prompts.length, 0)
  assert.equal(h.effects.filter(effect => effect === 'unobserve').length, 1)
  h.service.dispose()
})

test('a session that starts after main service disposal is closed without an input or subscription', async () => {
  const h = harness()
  let resolveStart: (value: { sessionId: string }) => void = () => {}
  const api = h.source.omnibox
  assert(api)
  api.startSession = () => new Promise(resolve => { resolveStart = resolve })
  await h.service.execute('focus-address')
  h.service.dispose()
  resolveStart({ sessionId: 'late-native-session' })
  await flush()
  assert(h.effects.includes('close:late-native-session'))
  assert(!h.effects.some(effect => effect.startsWith('input:') || effect === 'unsubscribe'))
  h.prompts[0].respond({ action: 'dismiss', value: null })
})

test('Actions/subaction launch and disposal are owned by the main prompt', async () => {
  let refresh = () => {}, releases = 0, disposed = 0
  const row = { id: 'action', actionId: 'tabs.reload', type: 'radius-command', title: 'Reload', url: '' }
  const h = harness({ prepareTarget: target => {
    target.ports.initialActionsMode = true
    target.ports.readActions = () => [row]
    target.initialSubaction = { id: 'tabs', label: 'Tabs' }
    target.observeActions = changed => { refresh = changed; return () => { releases++ } }
    target.ports.subactions = { read: async () => [], perform: async () => {}, dispose: () => { disposed++ } }
  } })
  await h.service.execute('search-tabs')
  assert.equal(h.prompts[0].request.initialActionsMode, true)
  assert.equal(h.prompts[0].request.initialSubaction?.id, 'tabs')
  assert.deepEqual(h.prompts[0].request.actions, [row])
  refresh(); await flush()
  assert.deepEqual(h.updates.at(-1)?.actions, [row])
  h.revoke(); const count = h.updates.length
  refresh(); await flush()
  assert.equal(h.updates.length, count)
  assert.equal(disposed, 1); assert.equal(releases, 1)
  h.service.dispose()
})

test('late subaction rows and revoked submissions cannot perform effects', async () => {
  let release!: (rows: import('../../src/shared/omnibar-overlay/contracts').OmnibarOverlaySuggestion[]) => void
  let perform = 0
  const h = harness({ prepareTarget: target => {
    target.ports.readActions = () => []
    target.ports.subactions = { read: () => new Promise(resolve => { release = resolve }), perform: async () => { perform++ } }
  } })
  await h.service.execute('actions')
  const prompt = h.prompts[0]
  prompt.input({ promptId: prompt.request.promptId, value: '', scopeActive: true, scope: { keyword: '>', label: 'Files' },
    subaction: { path: ['files'], query: '', revision: 1 } })
  h.revoke()
  release([{ id: 'late', title: 'Late', url: '', type: 'radius-command' }])
  prompt.respond({ action: 'submit', value: '', selectedSuggestion: { id: 'late', index: 0 } })
  await flush()
  assert.equal(perform, 0)
  assert(!h.updates.some(update => update.suggestions.some(row => row.id === 'late')))
  h.service.dispose()
})

test('direct main action requests validate targets and never open a palette', async () => {
  const ids: string[] = []
  const h = harness({ prepareTarget: target => { target.ports.performAction = async id => { ids.push(id) } } })
  await h.service.performAction({ actionId: 'tabs.reload', tabId: 11 })
  assert.deepEqual(ids, ['tabs.reload']); assert.equal(h.prompts.length, 0)
  await assert.rejects(h.service.performAction({ actionId: 'tabs.reload', tabId: null }), /target changed/)
  await assert.rejects(h.service.performAction({ actionId: 'tabs.reload', url: 'https://forged.test' }), /Invalid/)
  h.revoke()
  await assert.rejects(h.service.performAction({ actionId: 'tabs.reload', tabId: 11 }), /target changed/)
  assert.equal(ids.length, 1)
  h.service.dispose()
})

test('main/shared omnibox dependency graph has no renderer, React or DOM runtime imports', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../src')
  const seen = new Set<string>()
  function inspect(path: string) {
    if (seen.has(path)) return
    seen.add(path)
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
    const options = { noResolve: true, noLib: true }
    const program = ts.createProgram([path], options, { ...ts.createCompilerHost(options),
      getSourceFile: name => name === path ? source : undefined })
    const checker = program.getTypeChecker()
    function walk(node: ts.Node) {
      if (ts.isIdentifier(node) && ['window', 'document'].includes(node.text)
        && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
        // Native session records legitimately use a local variable/property
        // named "window". Resolve lexical bindings, not identifier spelling.
        const symbol = ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node)
        assert(symbol?.declarations?.length, `DOM global in ${path}`)
      }
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const specifier = node.moduleSpecifier.text
        assert(!specifier.includes('@renderer') && !specifier.includes('react'), `UI import ${specifier} in ${path}`)
        const base = specifier.startsWith('@shared/') ? resolve(root, 'shared', specifier.slice(8))
          : specifier.startsWith('.') ? resolve(dirname(path), specifier) : null
        if (base) {
          if (base.endsWith('.json')) { JSON.parse(readFileSync(base, 'utf8')); return }
          const file = [base, base + '.ts', base + '/index.ts'].find(candidate => existsSync(candidate) && candidate.endsWith('.ts'))
          assert(file, `Unresolved import ${specifier}`)
          inspect(file)
        }
      }
      ts.forEachChild(node, walk)
    }
    walk(source)
  }
  inspect(resolve(root, 'main/features/navigation/main-omnibox-service.ts'))
  inspect(resolve(root, 'shared/navigation/omnibox/default-actions.ts'))
  inspect(resolve(root, 'main/browser-runtime/window-actions.ts'))
  assert(seen.size > 10, 'Audit must traverse the real shared dependency graph')
})

test('scoped input stays local and submit navigates the captured profile target', async () => {
  const h = harness({ prepareTarget: target => { target.siteSearch = new SiteSearchStore(null) } })
  await h.service.execute('focus-address')
  await flush()
  const prompt = h.prompts[0]
  assert.ok(prompt.request.siteSearch?.sites.some(site => site.keywords.includes('wiki')))
  prompt.input({ promptId: prompt.request.promptId, value: 'site:en.wikipedia.org C++',
    scope: { keyword: 'site:en.wikipedia.org', label: 'Search Wikipedia' } })
  prompt.respond({ action: 'submit', siteId: 'en.wikipedia.org', value: 'C++' })
  await flush()
  assert.ok(!h.effects.some(effect => effect.startsWith('input:') && effect.includes('C++')))
  const wiki = new SiteSearchStore(null).sites.find(site => site.id === 'en.wikipedia.org')!
  assert.ok(h.effects.includes('navigate:' + wiki.template.replace('%s', 'C%2B%2B')))
  h.service.dispose()
})
