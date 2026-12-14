/* global require, process, __dirname, setTimeout, Response, URL */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron fixture. */
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { readFileSync, writeFileSync, existsSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow, webContents, screen, nativeImage, protocol } = require('electron')
const radius = resolve(__dirname, '../../..')
const dir = process.env.RADIUS_SPLIT_FLASH_RUN_DIR
const chromiumPresentation = process.env.RADIUS_SPLIT_FLASH_CHROMIUM_PRESENTATION === '1'
const paneCount = Number(process.env.RADIUS_SPLIT_FLASH_PANES || 2)
const rendererStallMs = Number(process.env.RADIUS_SPLIT_FLASH_RENDERER_STALL_MS || 180)
assert(Number.isFinite(rendererStallMs) && rendererStallMs >= 180 && rendererStallMs <= 4000,
  'Renderer stall must be between 180 and 4000 milliseconds')
const addon = require(join(radius, 'native/macos-native-browser-shell/build/Release/native_browser_shell_bridge.node'))
const fixture = JSON.parse(readFileSync(join(radius,
  'native/macos-native-browser-shell/src/swift/Tests/RadiusNativeTabsTests/Fixtures/native-shell-protocol-state.generated.json')))
const { NativeBrowserShellViewportGeometryController } = require(join(dir, 'geometry.cjs'))
const installClock = require(join(dir, 'clock.node'))
const report = { cases: [], attempts: [], executable: process.execPath, versions: process.versions, globalInput: false }
app.setPath('userData', join(dir, 'profile'))
app.commandLine.appendSwitch('use-mock-keychain')
app.on('window-all-closed', () => {})
const pause = ms => new Promise(done => setTimeout(done, ms))
// ScreenCaptureKit timestamps use mach_absolute_time. Node's monotonic clock
// can include sleep time, which otherwise excludes every captured frame on a
// Mac that has slept since boot.
const now = () => installClock.clock().absoluteMs / 1000
async function until(check, label) {
  for (let i = 0; i < 500; i++) { if (await check()) return; await pause(10) }
  throw Error(`Timed out: ${label}`)
}
const leaves = node => node.kind === 'leaf' ? [node] : node.children.flatMap(leaves)
const pageHtml = color => `<body style="margin:0;background:${color};height:100vh"><input value="unsaved text">`
const page = color => process.env.RADIUS_SPLIT_FLASH_INTERNAL === '1'
  ? `radius://chat/?testColor=${encodeURIComponent(color)}`
  : 'data:text/html,' + encodeURIComponent(pageHtml(color))

async function runCase(direction, mode, dark, attempt) {
  const display = screen.getAllDisplays().find(item => item.id === Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
  assert(display, 'exact virtual display')
  const window = new BrowserWindow({ show: false, frame: false, x: display.bounds.x + 30, y: display.bounds.y + 30,
    width: 1000, height: 720, transparent: true, vibrancy: 'under-window', backgroundColor: '#e100e1',
    webPreferences: { contentviewTag: true, nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
    browserTabSessionWindow: { version: 3, groups: [], activeTabId: 'anchor', tabs: [
      { id: 'anchor', url: page('#c93651') }, ...(mode === 'restored' ? [{ id: 'partner', url: page('#247c87') }] : []),
    ] }, browserTabSessionOptions: { maxTabs: 2 } })
  const name = `${direction}-${mode}-${dark ? 'dark' : 'light'}-${attempt}`
  const shellId = `split-flash-${process.pid}-${name}`
  const entry = { direction, mode, dark, name, paneCount, internal: process.env.RADIUS_SPLIT_FLASH_INTERNAL === '1',
    batches: [], geometry: [], topology: [], errors: [] }
  report.attempts.push(entry)
  let state, geometry, receipt, recorder
  const presentedIds = new Set()
  const controller = new NativeBrowserShellViewportGeometryController({ setBrowserTabViewports: viewports => {
    if (!chromiumPresentation && window.isVisible() && viewports.length > 1) {
      entry.coverHitTests = viewports.map(({ webContentsHandleId, bounds }) => ({
        id: webContentsHandleId,
        view: installClock.hitTest(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
      }))
      for (const hit of entry.coverHitTests) {
        if (presentedIds.has(hit.id)) {
          assert.doesNotMatch(hit.view, /RadiusNativeViewportLoadingView/, 'continuously visible panes must keep their Chromium content during reflow')
        } else {
          assert.match(hit.view, /RadiusNativeViewportLoadingView/, 'newly visible panes must intercept input until presentation')
        }
      }
    }
    for (const id of presentedIds) if (!viewports.some(view => view.visible && view.webContentsHandleId === id)) presentedIds.delete(id)
    const accepted = window.setBrowserTabViewports(chromiumPresentation
      ? viewports.map(viewport => {
        const descriptor = { ...viewport }; delete descriptor.transitionBackgroundColor; return descriptor
      }) : [...viewports])
    entry.batches.push({ time: now(), accepted, viewports }); return accepted
  }, waitForBrowserTabViewportPresentation: id => window.waitForBrowserTabViewportPresentation(id)
  }, value => { receipt = value }, (sequence, id) => {
    entry.presentations ??= []
    entry.presentations.push({ time: now(), sequence, id })
    if (chromiumPresentation || addon.acknowledgeNativeBrowserShellViewportPresentation(shellId, sequence, id)) presentedIds.add(id)
  })
  async function readState() {
    const native = await window.webContents.executeJavaScript(`(() => {
      const ns=window.webContents, s=ns.getCurrentWindowSnapshot();
      return {active:s.activeTabId,revision:s.revision,layoutRevision:s.layoutRevision,layout:ns.getTabLayout()};
    })()`)
    const all = native.layout.slots.flatMap(slot => leaves(slot.root))
    const activeSlot = native.layout.slots.find(slot => leaves(slot.root).some(leaf => leaf.tabId === native.active))
    const single = leaves(activeSlot.root).length === 1
    const toolbar = fixture.splitPaneToolbars[0]
    return { ...fixture, shellId, revision: (state?.revision || 0) + 1, nativeRevision: native.revision,
      nativeLayoutRevision: native.layoutRevision, activeTabId: native.active, splitLayout: native.layout,
      dark, tabGroups: [], tabSections: [], sidebarCollapsed: false,
      chatPanel: { mode: 'closed', surfaceId: null, browserViewId: null, conversationId: null },
      tabs: window.getBrowserTabs().map(tab => ({ ...fixture.tabs[0], tabId: tab.webContentsHandleId,
        agentControlId: undefined, // The protocol fixture's agent claim otherwise covers every guest.
        title: 'Split test', url: tab.url, loading: false, pinned: false, active: tab.webContentsHandleId === native.active, favicons: [] })),
      singlePaneLayout: { ...fixture.singlePaneLayout, enabled: single, targetWebContentsId: single ? native.active : null,
        layoutRevision: (state?.revision || 0) + 1, extensionActions: [], extensionToolbarVisible: false },
      splitPaneToolbars: all.map(leaf => ({ ...toolbar, tabId: leaf.tabId, cellId: leaf.id,
        presentationRevision: (state?.revision || 0) + 1, extensionActions: [], extensionToolbarVisible: false,
        addressBarPresentation: { ...toolbar.addressBarPresentation, tabId: leaf.tabId, url: 'about:blank' },
        trailingExtensionActionCount: 0, trailingTerminalActionVisible: false,
        trailingDiffActionVisible: false, trailingChatActionOccupied: false,
        trailingCloseSplitVisible: true, closeSplitVisible: true, closeSplitEnabled: true })) }
  }
  function inspect(label, ids) {
    entry.topology.push({ label, time: now(), views: ids.map(id => ({ id,
      topology: webContents._getContentViewHandleDevToolsTopologyForTest(id) })) })
  }
  function updateShell() {
    assert(addon.updateNativeBrowserShell(shellId, JSON.stringify(state)))
    assert.equal(geometry.nativeLayoutRevision, state.nativeLayoutRevision,
      'native state updates must deliver their viewport pose before returning to AppKit')
  }
  try {
    await window.loadURL('radius://split-flash-test/')
    await until(() => window.getBrowserTabs().length === (mode === 'restored' ? 2 : 1)
      && window.getBrowserTabs().every(tab => !tab.loading), 'loaded tabs')
    const ids = window.getBrowserTabs().map(tab => tab.webContentsHandleId)
    const anchorContents = window.getBrowserTabs()[0].webContents
    // Keep the isolated, non-activating fixture at foreground paint cadence.
    // This does not pre-paint the hidden incoming tab or change product policy.
    for (const tab of window.getBrowserTabs()) tab.webContents?.setBackgroundThrottling(false)
    const runtime = readFileSync(join(dir, 'split-runtime.js'), 'utf8')
    await window.webContents.executeJavaScript(`(() => {
      ${runtime}
      const ns=window.webContents, manager={list:()=>ns.getAll({adopt:true})};
      manager.list();
      const initial=ns.getCurrentWindowSnapshot(), model=new splitHelpers.TabWorkspaceModel();
      model.bindNativeCapabilities({readNativeSnapshot:()=>ns.getCurrentWindowSnapshot(),
        applyTransaction:transaction=>ns.applyTabTransaction(transaction),
        splitTabs:(anchor,target,options)=>ns.splitTabs(anchor,target,options),
        splitWithNewTab:(anchor,url,options)=>{
          const result=ns.applyTabTransaction({expectedRevision:options.expectedRevision,
            operations:[{type:'createTab',ref:'tab',options:{url,active:true,placement:{after:anchor}}},
              {type:'splitTabs',anchorTab:anchor,targetTab:{ref:'tab'},options:{direction:options.direction}}]});
          return {tabId:result.createdTabs.tab.id,snapshot:result.snapshot,
            acceptedRevision:result.acceptedRevision,acceptedLayoutRevision:result.acceptedLayoutRevision};
        }});
      model.restoreCommittedSnapshot(initial,{groups:[],splits:initial.layout});
      const split=new splitHelpers.RendererTabSplitService();
      split.bind({}, {workspaceModel:model,tabManager:manager,
        resolveBlankTabUrl:()=>${JSON.stringify(page('#247c87'))},
        onCommitted:commit=>{window.splitCommit={kind:commit.kind,tabId:commit.tabId}},
        readNativeSnapshot:()=>ns.getCurrentWindowSnapshot(), getTargetCellIdAtClientPoint:()=>null});
      window.performTestSplit=async()=>{
        ${mode === 'restored'
          ? `await split.splitTabWithTab(${ids[1]},${JSON.stringify(direction)},{anchorTabId:${ids[0]}})`
          : `await split.splitTabWithNewTab(${JSON.stringify(direction)},{anchorTabId:${ids[0]}})`};
        return window.splitCommit;
      };
    })()`)
    state = await readState()
    assert(addon.showNativeBrowserShell(shellId, window.getNativeWindowHandle(), JSON.stringify(state), () => {}, raw => {
      geometry = JSON.parse(raw); entry.geometry.push({ time: now(), geometry }); controller.receive(geometry, state)
    }))
    assert(addon.enableNativeBrowserShellViewportPresentation(shellId, !chromiumPresentation))
    await until(() => receipt?.nativeLayoutRevision === state.nativeLayoutRevision, 'initial viewport')
    installClock(window.getNativeWindowHandle())
    window.showInactive()
    if (process.env.RADIUS_SPLIT_FLASH_ACTIVATE === '1') {
      app.focus({ steal: true })
      window.focus()
      await until(() => window.isFocused(), 'explicitly authorized test-window focus')
      entry.focusedCapture = true
    }
    await pause(400)
    const captureDir = join(dir, name)
    recorder = spawn(join(dir, 'capture'), [String(process.pid), String(display.id), captureDir], { stdio: ['pipe', 'pipe', 'pipe'] })
    let captureLog = ''
    recorder.stderr.on('data', chunk => { captureLog += chunk })
    const completed = new Promise(done => recorder.once('exit', done))
    await until(() => existsSync(join(captureDir, 'ready')) || recorder.exitCode !== null, 'capture readiness')
    assert.equal(recorder.exitCode, null, captureLog)
    await until(() => existsSync(join(captureDir, 'progress'))
      && Number(readFileSync(join(captureDir, 'progress'), 'utf8')) >= 30, '30 delivered pre-roll frames')
    await pause(150)
    entry.start = now(); inspect('before', ids)
    entry.commit = await window.webContents.executeJavaScript('window.performTestSplit()')
    assert(entry.commit, 'production split service must publish its committed native snapshot')
    ids.splice(0, ids.length, ...window.getBrowserTabs().map(tab => tab.webContentsHandleId))
    if (paneCount === 4) {
      for (const anchor of [...ids]) {
        const extra = window.createBrowserTab({ url: page('#247c87'), active: false })
        await window.webContents.executeJavaScript(`window.webContents.splitTabs(${anchor}, ${extra.webContentsHandleId}, {direction:${JSON.stringify(direction === 'right' ? 'down' : 'right')}}); true`)
      }
      ids.splice(0, ids.length, ...window.getBrowserTabs().map(tab => tab.webContentsHandleId))
    }
    for (const tab of window.getBrowserTabs()) tab.webContents?.setBackgroundThrottling(false)
    inspect('native-commit', ids)
    state = await readState()
    assert.equal(leaves(state.splitLayout.slots.find(slot => slot.id === state.splitLayout.activeSlotId).root).length, paneCount)
    updateShell()
    entry.pending = controller.reconcile(state)
    inspect('pending-geometry', ids)
    const retained = webContents._getContentViewHandleDevToolsTopologyForTest(ids[0])
    assert.equal(retained.viewportOwner, 'browser-window', 'anchor must never detach during split')
    assert.equal(retained.viewportVisible, true)
    await until(() => receipt?.nativeLayoutRevision === state.nativeLayoutRevision, 'split viewport')
    inspect('presented', ids); entry.presented = now()
    assert.equal(window.getBrowserTabs()[0].webContents, anchorContents)
    assert.equal(await anchorContents.executeJavaScript('document.querySelector("input").value'), 'unsaved text')
    entry.finalGeometry = geometry
    for (let sample = 0; sample < 40; sample++) {
      if (process.env.RADIUS_SPLIT_FLASH_DEBUG) inspect('paint-wait', ids)
      await pause(10)
    }
    await until(() => ids.every(id => presentedIds.has(id)), 'both pane presentations')
    for (const { viewportRect: rect } of geometry.splitViewports) {
      assert.match(installClock.hitTest(rect.x + rect.width / 2, rect.y + rect.height / 2),
        /RenderWidgetHostViewCocoa/, 'a painted pane must receive native pointer input')
    }
    entry.resizeStart = now()
    const originalSidebarWidth = geometry.sidebarFrame.width
    // Native preferences may restore the sidebar at its minimum. Shrinking
    // there is a no-op, not missing geometry; exercise the available direction.
    const resizeDirection = originalSidebarWidth - 45 >= state.sidebarMinimumWidth ? -1 : 1
    entry.resizeWidths = []
    installClock.sidebarPointer(0, originalSidebarWidth)
    for (const step of [15, 30, 45, 30, 15, 0]) {
      const delta = step * resizeDirection
      const sequence = geometry.sequence
      installClock.sidebarPointer(1, originalSidebarWidth + delta)
      await until(() => geometry.sequence > sequence, 'sidebar resize geometry')
      entry.resizeWidths.push(geometry.sidebarFrame.width)
      for (const viewport of geometry.splitViewports) {
        const rect = viewport.viewportRect
        assert.doesNotMatch(installClock.hitTest(rect.x + rect.width / 2, rect.y + rect.height / 2),
          /RadiusNativeViewportLoadingView/, 'sidebar resizing must not cover a loaded page')
      }
      await pause(20)
    }
    installClock.sidebarPointer(2, originalSidebarWidth)
    assert(new Set(entry.resizeWidths).size >= 3, 'resize test must actually change native pane geometry')
    assert.equal(await anchorContents.executeJavaScript('document.querySelector("input").value'), 'unsaved text')
    entry.end = now()
    if (process.env.RADIUS_SPLIT_FLASH_RETURNS !== '0') {
      const away = window.createBrowserTab({ url: page('#4154bb'), active: true })
      entry.returns = []
      const returns = Array.from({ length: Number(process.env.RADIUS_SPLIT_FLASH_RETURN_CYCLES || 1) },
        () => ['warm', 'renderer-paused', 'freeze-requested']).flat()
      for (const kind of returns) {
        await window.webContents.executeJavaScript(`window.webContents.activateTab(${away.webContentsHandleId}); true`)
        state = await readState()
        updateShell()
        controller.reconcile(state)
        await until(() => presentedIds.has(away.webContentsHandleId), 'away tab presentation')
        await pause(120)
        if (kind === 'freeze-requested') {
          for (const id of ids) assert(window.setBrowserTabFrozen(id, true)?.frozen)
          await pause(150)
        }
        const pausedContents = []
        if (kind === 'renderer-paused') {
          for (const id of ids.slice(0, 1)) {
            const contents = window.getBrowserTabs().find(tab => tab.webContentsHandleId === id).webContents
            contents.debugger.attach()
            await contents.debugger.sendCommand('Debugger.enable')
            const paused = new Promise(resolve => {
              const onMessage = (_event, method) => {
                if (method !== 'Debugger.paused') return
                contents.debugger.removeListener('message', onMessage)
                resolve()
              }
              contents.debugger.on('message', onMessage)
            })
            const request = contents.debugger.sendCommand('Debugger.pause')
            // Debugger.pause stops at the next script task, including on a
            // completely idle hidden page. Do not await the paused task.
            void contents.executeJavaScript('true').catch(() => {})
            await Promise.race([paused, pause(2000).then(() => { throw Error('renderer did not pause') })])
            await request
            pausedContents.push(contents)
          }
        }
        const returning = { kind, start: now() }
        entry.returns.push(returning)
        inspect(`${kind}-return-before`, ids)
        await window.webContents.executeJavaScript(`window.webContents.activateTab(${ids[0]}); true`)
        state = await readState()
        updateShell()
        controller.reconcile(state)
        if (pausedContents.length) {
          await pause(rendererStallMs)
          returning.resume = now()
          for (const contents of pausedContents) {
            await contents.debugger.sendCommand('Debugger.resume')
            contents.debugger.detach()
          }
        }
        await until(() => ids.every(id => presentedIds.has(id)), 'returning split presentations')
        returning.acknowledged = now()
        await pause(180)
        returning.end = now()
        inspect(`${kind}-return-after`, ids)
        for (const { viewportRect: rect } of geometry.splitViewports) {
          assert.match(installClock.hitTest(rect.x + rect.width / 2, rect.y + rect.height / 2),
            /RenderWidgetHostViewCocoa/, 'a returned pane must receive native pointer input')
        }
        assert.equal(await anchorContents.executeJavaScript('document.querySelector("input").value'), 'unsaved text')
      }
      const anchorRect = geometry.splitViewports.find(viewport => viewport.targetWebContentsId === ids[0]).viewportRect
      installClock.clickAt(anchorRect.x + 50, anchorRect.y + 10)
      await until(() => anchorContents.executeJavaScript('document.activeElement === document.querySelector("input")'),
        'returned native page receives pointer focus')
      entry.nativeInputFocused = true
    }
    // Calibration must expose the underlay to the same sampler after the real
    // scenario; absence of detector hits is not accepted as a passing capture.
    controller.release()
    // The native pane backing deliberately survives viewport removal. Remove
    // it too for the negative control to expose the magenta host.
    addon.hideNativeBrowserShell(shellId)
    entry.calibrationStart = now()
    await pause(250)
    recorder.stdin.end('\n')
    assert.equal(await completed, 0, captureLog)
    const frames = JSON.parse(readFileSync(join(captureDir, 'frames.json')))
    const viewports = entry.finalGeometry.splitViewports.map(viewport => viewport.viewportRect)
    // The destination pane toolbar is native chrome. The outgoing single
    // page covers this same location in blue. Observe captured pixels here,
    // rather than treating a geometry callback as an AppKit presentation.
    const lastPane = viewports.at(-1)
    const chromeRect = { x: lastPane.x + lastPane.width / 2 - 10, width: 20,
      y: lastPane.y - 20, height: 6 }
    entry.chromeSampleRect = chromeRect
    const lastPaneIsAnchor = entry.finalGeometry.splitViewports.at(-1).targetWebContentsId === ids[0]
    // During sidebar motion a fixed final rectangle can include the moving
    // inter-pane chromeRect. Sample the interior shared by every applied pose;
    // keep the full destination rectangles for the split transition itself.
    entry.resizeSampleRects = entry.finalGeometry.splitViewports.map(viewport => {
      const poses = [viewport.viewportRect, ...entry.geometry
        .filter(item => item.time >= entry.resizeStart && item.time <= entry.end)
        .flatMap(item => item.geometry.splitViewports
          .filter(candidate => candidate.targetWebContentsId === viewport.targetWebContentsId)
          .map(candidate => candidate.viewportRect))]
      const x = Math.max(...poses.map(rect => rect.x)), y = Math.max(...poses.map(rect => rect.y))
      return { x, y, width: Math.min(...poses.map(rect => rect.x + rect.width)) - x,
        height: Math.min(...poses.map(rect => rect.y + rect.height)) - y }
    })
    entry.frames = frames.map(frame => {
      const image = nativeImage.createFromPath(join(captureDir, frame.image))
      const bitmap = image.toBitmap(), { width, height } = image.getSize()
      const scaleX = width / window.getBounds().width, scaleY = height / window.getBounds().height
      let chromeSamples = 0, chromeNeutral = 0, chromeAway = 0
      const chromeSum = [0, 0, 0]
      for (let y = Math.ceil(chromeRect.y); y < chromeRect.y + chromeRect.height; y++)
      for (let x = Math.ceil(chromeRect.x); x < chromeRect.x + chromeRect.width; x++) {
        const i = (Math.floor(y * scaleY) * width + Math.floor(x * scaleX)) * 4
        const blue = bitmap[i+2] > 50 && bitmap[i+2] < 80 && bitmap[i+1] > 70 && bitmap[i+1] < 100 && bitmap[i] > 175
        const neutral = Math.max(bitmap[i], bitmap[i+1], bitmap[i+2])
          - Math.min(bitmap[i], bitmap[i+1], bitmap[i+2]) < 30
        // Split pane toolbars are translucent over their own page, so between
        // the title and buttons they show that pane's page color. Only the
        // sampled (last) pane's own color counts: before the split the other
        // page fills this spot, and the outgoing page's toolbar is blue.
        const destinationPage = lastPaneIsAnchor
          ? bitmap[i+2] > 150 && bitmap[i+1] < 100 && bitmap[i] < 120
          : bitmap[i+2] < 70 && bitmap[i+1] > 100 && bitmap[i] > 110 && bitmap[i] < 170
        chromeSamples++
        chromeSum[0] += bitmap[i]; chromeSum[1] += bitmap[i+1]; chromeSum[2] += bitmap[i+2]
        if (blue) chromeAway++
        if (neutral || destinationPage) chromeNeutral++
      }
      let underlay = 0, anchor = 0, partner = 0, away = 0, wrongPane = 0, samples = 0
      const sampledRects = frame.time >= entry.resizeStart && frame.time <= entry.end
        ? entry.resizeSampleRects : viewports
      const panes = []
      for (const [index, rect] of sampledRects.entries()) {
        const pane = { samples: 0, expected: 0 }
        const isAnchor = entry.finalGeometry.splitViewports[index].targetWebContentsId === ids[0]
        for (let y = Math.ceil(rect.y + 20); y < rect.y + rect.height - 20; y += 5)
        for (let x = Math.ceil(rect.x + 20); x < rect.x + rect.width - 20; x += 5) {
          const pixelX = Math.floor(x * scaleX), pixelY = Math.floor(y * scaleY)
          if (pixelX < 0 || pixelY < 0 || pixelX >= width || pixelY >= height) continue
          const i = (pixelY * width + pixelX) * 4; samples++; pane.samples++
          const anchorPixel = bitmap[i+2] > 150 && bitmap[i+1] < 100 && bitmap[i] < 120
          const partnerPixel = bitmap[i+2] < 70 && bitmap[i+1] > 100 && bitmap[i] > 110 && bitmap[i] < 170
          if (anchorPixel) anchor++
          if (partnerPixel) partner++
          if (isAnchor ? anchorPixel : partnerPixel) pane.expected++
          if (isAnchor ? partnerPixel : anchorPixel) wrongPane++
          if (bitmap[i+2] > 50 && bitmap[i+2] < 80 && bitmap[i+1] > 70 && bitmap[i+1] < 100 && bitmap[i] > 175) away++
          if (bitmap[i] > 150 && bitmap[i+1] < 90 && bitmap[i+2] > 150) underlay++
        }
        panes.push(pane)
      }
      return { ...frame, underlay, anchor, partner, away, wrongPane, samples,
        // toBitmap() is BGRA.
        chromeMeanBGR: chromeSum.map(sum => Math.round(sum / Math.max(1, chromeSamples))),
        chromeNeutralShare: chromeNeutral / Math.max(1, chromeSamples),
        splitChromePainted: chromeNeutral > chromeSamples * 0.9,
        outgoingChromePainted: chromeAway > chromeSamples * 0.9,
        incomingPainted: panes.every(pane => pane.samples > 0 && pane.expected > pane.samples * 0.9) }
    })
    const during = entry.frames.filter(frame => frame.time >= entry.start && frame.time <= entry.end)
    // A backing that obscures the guest must not pass as a painted page.
    entry.guestsPainted = during.some(frame => frame.time > entry.end - 0.15
      && frame.incomingPainted)
    if (!entry.guestsPainted) entry.errors.push('both guest documents must be painted in settled split')
    entry.resizeUnpaintedFrames = during.filter(frame => frame.time >= entry.resizeStart
      && !frame.incomingPainted)
    if (entry.resizeUnpaintedFrames.length) entry.errors.push('loaded pages lost content during sidebar resize')
    entry.flashFrames = during.filter(frame => frame.underlay > 0)
    entry.wrongPaneFrames = during.filter(frame => frame.splitChromePainted && frame.wrongPane > 100)
    if (entry.wrongPaneFrames.length) entry.errors.push('split creation displayed a different pane document under native split chrome')
    for (const returning of entry.returns || []) {
      const returningFrames = entry.frames.filter(frame => frame.time >= returning.start && frame.time <= returning.end)
      const painted = returningFrames.find(frame => frame.incomingPainted)
      returning.firstImageMs = painted ? (painted.time - returning.start) * 1000 : null
      returning.framesUntilIncomingImages = returningFrames.filter(frame => !frame.incomingPainted).length
      returning.uncoveredFrames = returningFrames.filter(frame =>
        frame.anchor + frame.partner + frame.away < frame.samples * 0.9).map(frame => frame.image)
      returning.flashFrames = returningFrames.filter(frame => frame.underlay > 0).length
      returning.wrongPageFrames = returningFrames.filter(frame =>
        frame.splitChromePainted && frame.away > frame.samples * 0.1).map(frame => frame.image)
      const beforeReturn = entry.frames.filter(frame => frame.time >= returning.start - 0.08
        && frame.time <= returning.start)
      if (!beforeReturn.some(frame => frame.outgoingChromePainted)) entry.errors.push('outgoing-page toolbar detector did not calibrate')
      if (!returningFrames.some(frame => frame.splitChromePainted && frame.incomingPainted)) {
        entry.errors.push('destination split toolbar detector did not calibrate')
        returning.chromeEvidence = returningFrames.slice(-3).map(frame => ({ image: frame.image,
          chromeMeanBGR: frame.chromeMeanBGR, chromeNeutralShare: frame.chromeNeutralShare,
          incomingPainted: frame.incomingPainted }))
      }
      if (!painted || returning.firstImageMs > 80) entry.errors.push(`${returning.kind} return exceeded 80ms retained-image budget: ${returning.firstImageMs}`)
      if (returning.flashFrames) entry.errors.push(`${returning.kind} return exposed underlay`)
      if (returning.uncoveredFrames.length) entry.errors.push(`${returning.kind} return replaced saved content with a blank canvas for ${returning.uncoveredFrames.length} frames`)
      if (returning.wrongPageFrames.length) entry.errors.push(`${returning.kind} return exposed the outgoing page under destination split chrome for ${returning.wrongPageFrames.length} frames`)
    }
    entry.calibrated = entry.frames.some(frame => frame.time > entry.calibrationStart && frame.underlay > 100)
    const times = [entry.start, ...during.map(frame => frame.time), entry.end]
    entry.maxGapMs = Math.max(...times.slice(1).map((time, i) => (time - times[i]) * 1000))
    if (!entry.calibrated) entry.errors.push('underlay detector did not calibrate')
    if (during.length < 8 || entry.maxGapMs > 45) entry.errors.push(`insufficient frame coverage: ${during.length}, max gap ${entry.maxGapMs}ms`)
    if (entry.flashFrames.length) entry.errors.push(`${entry.flashFrames.length} see-through frames`)
  } finally {
    if (recorder?.exitCode === null) recorder.kill('SIGTERM')
    addon.hideNativeBrowserShell(shellId); controller.release(); window.destroy()
  }
  writeFileSync(join(dir, 'progress-result.json'), JSON.stringify(report, null, 2))
  return entry
}
app.whenReady().then(async () => {
  app.dock?.hide()
  protocol.handle('radius', request => {
    const color = new URL(request.url).searchParams.get('testColor')
    return new Response(color && /^#[0-9a-f]{6}$/.test(color) ? pageHtml(color)
      : '<body style="background:#e100e1">UNDERLAY</body>',
    { headers: { 'Content-Type': 'text/html' } })
  })
  for (const mode of ['restored', 'new']) for (const direction of ['right', 'down'])
    for (const dark of [false, true]) {
      if (process.env.RADIUS_SPLIT_FLASH_CASE && process.env.RADIUS_SPLIT_FLASH_CASE !== `${direction}-${mode}-${dark ? 'dark' : 'light'}`) continue
      // A missed capture interval is an invalid measurement, not evidence of a
      // visual pass. Preserve it and reacquire at most three times. Never retry
      // away a seen flash or failed attachment assertion. Within an interval
      // that missed frames, the return budget and the pre-return toolbar
      // sample are only as precise as the gaps (a loaded CI runner drops to
      // 70-80 ms), so those count as part of the invalid measurement.
      for (let attempt = 1; attempt <= 3; attempt++) {
        const entry = await runCase(direction, mode, dark, attempt)
        const coverageMissed = entry.errors.some(error => error.startsWith('insufficient frame coverage:'))
        const captureOnlyFailure = coverageMissed && entry.errors.every(error =>
          error.startsWith('insufficient frame coverage:')
          || / return exceeded 80ms retained-image budget: /.test(error)
          || error === 'outgoing-page toolbar detector did not calibrate')
        if (!captureOnlyFailure || attempt === 3) { report.cases.push(entry); break }
      }
    }
  report.passed = report.cases.every(entry => entry.errors.length === 0)
  assert(report.cases.length > 0, 'case filter must select a test')
}).catch(error => { report.error = error.stack; report.passed = false }).finally(() => {
  report.focusRestored = installClock.restoreFocus()
  writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 2))
  process.stderr.write(JSON.stringify({ passed: report.passed, error: report.error,
    cases: report.cases.map(({direction, errors, flashFrames, maxGapMs, returns, chromeSampleRect}) => ({direction, errors,
      flashFrames: flashFrames?.length, maxGapMs, chromeSampleRect,
      chromeEvidence: returns?.map(returning => returning.chromeEvidence).filter(Boolean)})) }))
  app.exit(report.passed ? 0 : 1)
})
