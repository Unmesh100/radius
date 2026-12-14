/* eslint-disable @typescript-eslint/no-require-imports -- Owned Electron fixture. */
/* global require, process, performance, setTimeout */
const { app, BrowserWindow, screen, webContents } = require('electron')
const assert = require('node:assert/strict')
const { readFileSync, writeFileSync, existsSync } = require('node:fs')
const { join } = require('node:path')
const { spawn } = require('node:child_process')
const dir = process.env.RADIUS_SPACES_TEST_DIR
const { ProfileSpacesController } = require(join(dir, 'controller.cjs'))
const { createProfileSpaceShortcutHandlers } = require(join(dir, 'shortcuts.cjs'))
const { NativeSpaceCommandRouter } = require(join(dir, 'commands.cjs'))
const { createReveal } = require(join(dir, 'reactivation.cjs'))
const addon = require(join(dir, 'native_browser_shell_bridge.node'))
const { probe } = require(join(dir, 'controls.node'))
const seed = JSON.parse(readFileSync(process.env.RADIUS_SPACES_STATE_FIXTURE, 'utf8'))
app.setPath('userData', join(dir, 'fresh-user-data'))
app.on('window-all-closed', () => {})
const profiles = [
  { id: 'work', name: 'Work', color: '#8f84da' },
  { id: 'personal', name: 'Personal', color: '#d48591' },
  { id: 'research', name: 'Research', color: '#669f91' },
]
const windows = [], loads = new Map(), states = new Map(), errors = []
const report = { switches: [], commands: [], errors, windowMutationsDuringSwitch: 0, personalDataAccessed: false, globalInputUsed: false,
  timingScope: 'switches measure synchronous engine/native presentation only; commands include profile readiness',
  versions: process.versions, executable: process.execPath }
const rows = Math.max(2, Math.min(500, Number(process.env.RADIUS_SPACES_PROJECTED_ROWS) || 200))
report.projectedRows = rows
const sharedPinned = process.env.RADIUS_SPACES_SHARED_PINNED === '1'
report.sharedPinned = sharedPinned
let host, active, bounds, switching = false
let hostReadyToShow = false
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(predicate, label) {
  const deadline = performance.now() + 15_000
  while (!predicate()) { if (performance.now() >= deadline) throw new Error(`Timed out: ${label}`); await delay(10) }
}
function makeWindow(id) {
  const w = new BrowserWindow({ ...bounds, show: false, frame: false,
    webPreferences: { partition: `owned-${id}-shell`, nodeIntegration: true, contextIsolation: false, contentviewTag: true },
    browserTabSessionOptions: { partition: `owned-${id}-content`, maxTabs: 2 },
    browserTabSessionWindow: { version: 3, groups: [], activeTabId: `${id}-1`, tabs: [1, 2].map(i => ({
      id: `${id}-${i}`, url: `data:text/html,${encodeURIComponent(`<body style="font:20px system-ui"><h1>${id} ${i}</h1><textarea>Unsent ${id}</textarea></body>`)}`,
    })) } })
  w.profile = id
  windows.push(w)
  if (!host) {
    host = w
    w.once('ready-to-show', () => { hostReadyToShow = true })
  } else assert(w.setBrowserWindowPresentationHost(host))
  for (const method of ['show', 'showInactive', 'hide', 'setBounds', 'setFullScreen']) {
    const original = w[method].bind(w)
    w[method] = (...args) => { if (switching) report.windowMutationsDuringSwitch++; return original(...args) }
  }
  const loaded = (async () => {
    await w.loadURL(`data:text/html,${encodeURIComponent(`<title>Owned profile renderer</title><input id="shell-draft" value="Unsent shell ${id}">`)}`)
    await until(() => w.getBrowserTabs().length === 2 && w.getBrowserTabs().every(t => t.webContents && !t.loading), `tabs ${id}`)
    const tabs = w.getBrowserTabs(), p = profiles.find(p => p.id === id)
    const state = { ...seed, shellId: `retained-${id}`, revision: 1, nativeRevision: 1, nativeLayoutRevision: 1,
      profileName: p.name, accentColor: p.color, dark: process.env.RADIUS_SPACES_DARK === '1',
      ...(process.env.RADIUS_SPACES_RAPID_SWIPE_TEST ? { spaceLook: {
        appearance: 'inherit', colors: [{ hex: p.color, x: 0.2, y: 0.3 }, { hex: '#4265A8', x: 0.8, y: 0.8 }],
        glass: true, transparency: 0.6, grain: 0.08, shiftWithTabs: false, takeSiteColor: false, drawings: 'none',
      } } : {}),
      spaces: profiles.map(p => ({ ...p, active: p.id === id })), sidebarWidth: 260, sidebarMinimumWidth: 180,
      sidebarCollapsed: false, contentFullscreen: false, browserContentHidden: false,
      activeTabId: tabs[0].webContentsHandleId, tabGroups: [], tabSections: [],
      tabs: Array.from({ length: rows }, (_, i) => ({ ...seed.tabs[0],
        tabId: i < 2 ? tabs[i].webContentsHandleId : 200_000 + i,
        title: `${p.name} ${i === 0 ? 'Notes' : `tab ${i + 1}`}`, url: 'about:blank', active: i === 0,
        pinned: sharedPinned && i < 2, favicons: [], audible: false, canGoBack: false,
        ...(sharedPinned && i < 2 ? { title: `Shared pin ${i + 1}`, url: `https://shared-pin.test/${i}` } : {}),
      })),
      splitLayout: { slots: [], activeSlotId: null, focusedCellId: null }, splitPaneToolbars: [],
      singlePaneLayout: { ...seed.singlePaneLayout, enabled: true, targetWebContentsId: tabs[0].webContentsHandleId },
    }
    states.set(w.id, state)
    const route = new NativeSpaceCommandRouter({ current: () => w.isDestroyed() ? null : state,
      select: profileId => controller.switchTo(w, profileId), acknowledge: result => {
        if (result.status !== 'accepted') errors.push(result.message)
        addon.acknowledgeNativeBrowserShellCommand(state.shellId, JSON.stringify(result))
      } })
    if (process.env.RADIUS_SPACES_RAPID_SWIPE_TEST) probe(host.getNativeWindowHandle(), "isolate-sidebar", "")
    assert(addon.showNativeBrowserShell(state.shellId, host.getNativeWindowHandle(), JSON.stringify(state), raw => {
      const intent = JSON.parse(raw)
      if (intent.action === 'select-space') {
        const started = performance.now()
        const liveRuntimeCount = windows.length
        route.dispatch(intent).then(() => report.commands.push({ from: id,
          milliseconds: performance.now() - started, createdRuntime: windows.length > liveRuntimeCount }))
          .catch(e => errors.push(e.stack))
      }
    }, raw => {
      const geometry = JSON.parse(raw)
      if (w.isDestroyed() || !geometry.viewportRect) return
      assert(w.setBrowserTabViewports([{ webContentsHandleId: tabs[0].webContentsHandleId,
        bounds: geometry.viewportRect, visible: true, cornerRadii: [12, 12, 12, 12] }]))
    }))
    assert(addon.setNativeBrowserShellSpacePresented(state.shellId, w === host))
    await until(() => w.getBrowserViewportPresentation().viewportCount === 1, `native viewport ${id}`)
    w.identities = w.getBrowserTabs().map(t => ({ id: t.id, windowId: t.windowId, handle: t.webContentsHandleId }))
    return w
  })()
  loads.set(w.id, loaded)
  return w
}
const controller = new ProfileSpacesController({ spaceId: w => w.profile,
  hasSpace: id => profiles.some(p => p.id === id), create: makeWindow, ready: w => loads.get(w.id),
  collection: {
    ids: () => profiles.map(p => p.id), create: makeWindow,
    discard: w => { if (!w.isDestroyed()) w.destroy() },
    changed: () => {
      for (const w of windows) {
        const state = states.get(w.id)
        if (!state) continue // Cold catalog entries do not yet own native pages.
        state.revision++
        state.spaces = profiles.map(p => ({ ...p, active: p.id === w.profile }))
        assert(addon.updateNativeBrowserShell(state.shellId, JSON.stringify(state)))
      }
    },
  },
  present: (from, to) => {
    const start = performance.now(), direction = profiles.findIndex(p => p.id === to.profile) < profiles.findIndex(p => p.id === from.profile) ? -1 : 1
    switching = true
    let engineEnd
    try {
      assert(host.presentBrowserViewportSource(to))
      engineEnd = performance.now()
      assert(addon.presentNativeBrowserShellSpace(states.get(from.id).shellId, states.get(to.id).shellId, direction))
    } finally { switching = false }
    const end = performance.now()
    report.switches.push({ from: from.profile, to: to.profile, milliseconds: end - start,
      engineMs: engineEnd - start, shellMs: end - engineEnd })
  }, selected: id => { active = windows.find(w => w.profile === id) } })

app.whenReady().then(async () => {
  app.setActivationPolicy('accessory')
  const display = screen.getAllDisplays().find(d => d.id === Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
  assert(display)
  bounds = { x: display.bounds.x + 40, y: display.bounds.y + 40, width: 980, height: 700 }
  active = makeWindow('work')
  probe(host.getNativeWindowHandle(), 'seed-preferences', '260')
  const preparing = controller.prepareAllSpaces(host)
  assert.equal(controller.readySpaceIds(host).size, 0)
  assert.equal(host.isVisible(), false)
  await preparing
  report.preparedBeforeShow = windows.length
  assert.equal(windows.length, profiles.length, 'Every Space must be ready before initial presentation')
  assert.equal(controller.readySpaceIds(host).size, profiles.length)
  assert(windows.every(w => states.has(w.id)))
  assert.equal(host.isVisible(), false)
  // Production waits for first paint and every retained native page.
  // Showing directly here would hide an Electron early-attachment regression.
  await until(() => hostReadyToShow, 'initial hidden host ready-to-show')
  report.readyBeforeShow = hostReadyToShow
  assert.equal(host.isVisible(), false)
  host.setTitle('Owned Stable Space Host')
  const reveal = createReveal({ stableProfileWindowEnabled: true, profileSpaceHost: () => host,
    profileSpaces: controller, showWindowRespectingActivationMode: window => window.showInactive() })
  // The saved selection may name a hidden imported runtime while the initial
  // host is still waiting to show. Activation must not change that selection.
  reveal(windows.find(w => w.profile === 'personal'))
  assert.equal(controller.activeWindowFor(host), host)
  assert.equal(host.isVisible(), true)
  assert(windows.filter(w => w !== host).every(w => !w.isVisible()))
  report.reactivationChecks = 1
  const handle = host.getNativeWindowHandle(), hostBounds = host.getBounds()
  report.inactiveHoverChecks = []
  const assertInactiveHoverSuppressed = label => {
    const before = JSON.parse(probe(handle, 'hover-focus', ''))
    assert.equal(before.appActive, false)
    assert.equal(before.windowKey, false)
    const shellId = states.get(active.id).shellId, promptId = `inactive-${label}`
    const shown = addon.showNativeBrowserShellTabHoverCard(shellId, promptId, JSON.stringify({
      anchorRect: { x: 8, y: 120, width: 250, height: 34 }, placement: 'right',
      title: 'New Chat', url: 'radius://chat',
    }), () => {})
    assert.equal(shown, false, 'A delayed preview request must not present in an inactive app')
    assert.equal(addon.updateNativeBrowserShellTabHoverCard(shellId, promptId, JSON.stringify({ title: 'Late preview' })), false)
    const after = JSON.parse(probe(handle, 'hover-focus', ''))
    assert.equal(after.visibleCards, 0)
    // The user may switch their own foreground app while this isolated run
    // records. Only activation of our fixture violates the isolation contract.
    assert.notEqual(probe(handle, 'foreground', ''), process.pid)
    report.inactiveHoverChecks.push({ label, shown, ...after })
  }
  assertInactiveHoverSuppressed('initial')
  for (const id of ['personal', 'research', 'work', 'personal', 'research', 'work']) {
    probe(handle, 'click', `radius.native-shell.space.${id}`)
    await until(() => active.profile === id, `native dot ${id}`)
    await delay(120)
    if (report.reactivationChecks === 1 && id === 'personal') {
      // After the NUX/import handoff the physical window still belongs to
      // work, but its engine viewport and native sidebar belong to personal.
      host.hide()
      reveal(host)
      assert.equal(controller.activeWindowFor(host), active)
      assert.equal(host.isVisible(), true)
      assert(windows.filter(w => w !== host).every(w => !w.isVisible()))
      report.reactivationChecks++
    }
  }
  for (const id of ['personal', 'work', 'research', 'work']) await controller.switchTo(active, id)
  await delay(150)
  const shortcuts = createProfileSpaceShortcutHandlers({ resolveWindow: () => host, focusAdjacentPane: () => undefined,
    isBrowserWindow: () => true, spaceIds: () => profiles.map(p => p.id), spaces: controller,
    onError: error => errors.push(error.stack) })
  report.shortcutHits = []
  for (const [command, id] of [['spaces.next', 'personal'], ['spaces.next', 'research'], ['spaces.next', 'work'],
    ['spaces.previous', 'research'], ['spaces.previous', 'personal'], ['spaces.previous', 'work']]) {
    shortcuts[command]({})
    await until(() => active.profile === id, `shortcut ${command} selects ${id}`)
    // Selection commits before the display-driven animation settles. Wait for
    // its actual completion; a background virtual display need not deliver a
    // frame at exactly the wall-clock timeout used by this process.
    await until(() => probe(handle, 'inspect', 'radius.space.transition') === 'null', `shortcut ${command} settles ${id}`)
    const hit = JSON.parse(probe(handle, 'hit-test', `radius.native-shell.tab.${active.identities[0].handle}`))
    assert.equal(hit.reached, true, JSON.stringify(hit))
    assert.equal(hit.tracked, true, JSON.stringify(hit))
    assert.equal(hit.selectionContainsCenter, true, JSON.stringify(hit))
    report.shortcutHits.push({ command, id, reached: hit.reached, tracked: hit.tracked,
      selectionContainsCenter: hit.selectionContainsCenter })
    assertInactiveHoverSuppressed(`${command}-${id}`)
  }
  for (const w of windows) {
    assert.deepEqual(w.getBrowserTabs().map(t => ({ id: t.id, windowId: t.windowId, handle: t.webContentsHandleId })), w.identities)
    const t = w.getBrowserTabs()[0]
    assert.equal(await t.webContents.executeJavaScript("document.querySelector('textarea').value"), `Unsent ${w.profile}`)
    assert.equal(BrowserWindow.fromWebContents(w.webContents), w)
    assert.equal(w.getBrowserViewportPresentation().mainRendererInHost, true)
    assert.equal(await w.webContents.executeJavaScript("document.querySelector('#shell-draft').value"), `Unsent shell ${w.profile}`)
  }
  report.retainedRuntimeCount = windows.length
  assert.equal(windows.filter(w => w.isVisible()).length, 1)
  assert.deepEqual(host.getNativeWindowHandle(), handle)
  assert.deepEqual(host.getBounds(), hostBounds)
  report.geometry = JSON.parse(probe(handle, 'geometry', ''))
  if (process.env.RADIUS_SPACES_CAPTURE) {
    const geometryPath = join(dir, 'sidebar-geometry.json'), readyPath = join(dir, 'capture-ready.json')
    writeFileSync(geometryPath, JSON.stringify(report.geometry))
    const recorder = spawn(process.env.RADIUS_SPACES_CAPTURE, ['--mode', 'duration', '--pid', String(process.pid),
      '--bundle-id', 'com.github.Electron', '--geometry-file', geometryPath, '--output-dir', join(dir, 'capture'),
      '--ready-file', readyPath, '--duration', process.env.RADIUS_SPACES_RAPID_SWIPE_TEST ? '8' : process.env.RADIUS_SPACES_SWIPE_TEST ? '8' : '2', '--fps', '100'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let log = ''; recorder.stdout.on('data', d => { log += d }); recorder.stderr.on('data', d => { log += d })
    const complete = new Promise(resolve => recorder.once('exit', resolve))
    await until(() => existsSync(readyPath) || recorder.exitCode !== null, 'first sidebar capture frame')
    assert.equal(recorder.exitCode, null, log)
    assert.equal(Number(JSON.parse(readFileSync(readyPath, 'utf8')).windowID), report.geometry.windowID)
    report.motionEvent = JSON.parse(probe(handle, 'geometry', ''))
    if (process.env.RADIUS_SPACES_RAPID_SWIPE_TEST) {
      const state = () => JSON.parse(probe(handle, 'swipe-state', ''))
      const timings = [], gaps = []
      report.rapidSwipeProgress = []
      let missedCommits = 0
      let lastSample = performance.now()
      const swipe = (dx, phase) => {
        const start = performance.now()
        gaps.push(start - lastSample); lastSample = start
        const result = JSON.parse(probe(handle, 'swipe', JSON.stringify({ dx, phase })))
        timings.push(result.eventMilliseconds)
        return result
      }
      const sampler = spawn('/usr/bin/sample', [String(process.pid), '3', '1', '-file', join(dir, 'swipe-sample.txt')], { stdio: 'ignore' })
      const sampled = new Promise(resolve => sampler.once('exit', resolve))
      const width = state().width
      for (let cycle = 0; cycle < 36; cycle++) {
        const sourceIndex = profiles.findIndex(p => p.id === active.profile)
        const direction = sourceIndex === profiles.length-1 ? -1 : sourceIndex === 0 ? 1 : cycle % 2 ? 1 : -1
        const destination = profiles[sourceIndex+direction].id
        swipe(-direction, 1)
        for (let frame = 0; frame < 8; frame++) {
          swipe(-direction*(width*0.72-1)/8, 4)
          await delay(8)
        }
        const released = swipe(0, 8)
        report.rapidSwipeProgress.push({ cycle, source: profiles[sourceIndex].id, destination, active: active.profile, ...released })
        const deadline = performance.now()+150
        while (active.profile !== destination && performance.now()<deadline) await delay(5)
        if (active.profile !== destination) {
          missedCommits++
          await controller.switchTo(active, destination)
        }
        // Interrupt the 80 ms settle with the next gesture.
        await delay(8)
      }
      await delay(150)
      assert.equal(probe(handle, 'inspect', 'radius.space.transition'), 'null')
      // The user may switch unrelated apps during this isolated benchmark.
      // Assert that our fixture never stole focus, not that their app stayed put.
      assert.notEqual(probe(handle, 'foreground', ''), process.pid)
      assert(report.rapidSwipeProgress.every(sample => !sample.actuallyKey))
      const stats = samples => {
        const sorted = [...samples].sort((a,b) => a-b)
        return { count: sorted.length, median: sorted[Math.floor(sorted.length*0.5)],
          p95: sorted[Math.floor(sorted.length*0.95)], max: sorted.at(-1) }
      }
      report.rapidSwipe = { gestures: 36, missedCommits, handlerMilliseconds: stats(timings), sampleGapMilliseconds: stats(gaps),
        slowHandlerCount: timings.filter(t => t>8).length, finalSpace: active.profile }
      await sampled
      assert.equal(missedCommits, 0, "Every decisive swipe must select its neighbour")
    } else if (process.env.RADIUS_SPACES_SWIPE_TEST) {
      await delay(300)
      const foreground = probe(handle, 'foreground', '')
      const state = () => JSON.parse(probe(handle, 'swipe-state', ''))
      const swipe = (dx, phase) => JSON.parse(probe(handle, 'swipe', JSON.stringify({ dx, phase })))
      const assertOffset = expected => assert(Math.abs(state().offset - expected) < 0.01,
        `Expected strip at ${expected}, observed ${JSON.stringify(state())}`)
      const assertDots = fraction => {
        const dots = state().dots
        for (const [id, diameter] of [['work', 8 - 2 * fraction], ['personal', 6 + 2 * fraction], ['research', 6]]) {
          assert(Math.abs(dots[`radius.native-shell.space.${id}`] - diameter) < 0.01,
            `Expected ${id} dot at ${diameter}, observed ${JSON.stringify(dots)}`)
        }
      }
      report.swipe = { samples: [], pausedMilliseconds: 2000 }
      const sample = label => report.swipe.samples.push({ label, ...state(), milliseconds: performance.now() })
      const source = active.profile, width = state().width
      swipe(-10, 1)
      for (let i = 0; i < 12; i++) { swipe(-(width * 0.3 - 10) / 12, 4); await delay(20) }
      assertOffset(-width * 0.3); assertDots(0.3); sample('peek-start')
      await delay(2000)
      assertOffset(-width * 0.3); assertDots(0.3); sample('peek-held')
      assert.equal(active.profile, source, 'Holding a peek cannot select a destination')
      for (let i = 0; i < 12; i++) { swipe(width * 0.3 / 12, 4); await delay(20) }
      assertOffset(0); assertDots(0); sample('reversed-home')
      swipe(0, 8); await delay(120)
      assert.equal(active.profile, source)
      swipe(-10, 1)
      for (let i = 0; i < 12; i++) { swipe(-(width * 0.65 - 10) / 12, 4); await delay(20) }
      assertOffset(-width * 0.65); assertDots(0.65); sample('past-halfway')
      await delay(1200)
      assertOffset(-width * 0.65); assertDots(0.65); sample('held-past-halfway')
      assert.equal(active.profile, source, 'Even past halfway, selection waits for release')
      swipe(0, 8)
      await until(() => active.profile === 'personal', 'release selects adjacent Space')
      await delay(200); assertDots(1); sample('released')
      assert.equal(state().actuallyKey, false)
      assert.equal(probe(handle, 'foreground', ''), foreground)
    } else {
      await controller.switchTo(active, 'personal')
      await delay(200)
    }
    assert.equal(probe(handle, 'inspect', 'radius.space.transition'), 'null')
    assert.equal(await complete, 0, log)
    writeFileSync(join(dir, 'capture.log'), log)
  }
  const target = active.getBrowserTabs()[0]
  assert(active.focusBrowserTabViewport(target.webContentsHandleId, { preserveWindowActivation: true }))
  const topology = webContents._getContentViewHandleDevToolsTopologyForTest(target.webContentsHandleId)
  assert.equal(topology.renderWidgetNativeView.windowNumber, report.geometry.windowID)
  assert.equal(report.windowMutationsDuringSwitch, 0)
  assertInactiveHoverSuppressed('final')
  assert.equal(errors.length, 0, errors.join('\n'))
  report.passed = true
}).catch(error => { report.passed = false; errors.push(error.stack) }).finally(async () => {
  if (process.env.RADIUS_NATIVE_PERFORMANCE_TRACE === '1') report.nativeTraces = [...states.values()].map(state => ({
    shellId: state.shellId, trace: JSON.parse(addon.getNativeBrowserShellPerformanceTraceForTest(state.shellId)),
  }))
  for (const state of states.values()) addon.hideNativeBrowserShell(state.shellId)
  for (const w of [...windows].reverse()) if (!w.isDestroyed()) w.destroy()
  writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 2))
  app.exit(report.passed ? 0 : 1)
})
