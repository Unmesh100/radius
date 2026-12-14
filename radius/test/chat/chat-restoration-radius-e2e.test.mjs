import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import console from 'node:console'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { setTimeout, clearTimeout } from 'node:timers'
import test from 'node:test'
import WebSocket from 'ws'

const root = resolve(import.meta.dirname, '../..')
const require = createRequire(import.meta.url)
const firstAnswer = 'Recovered first answer: the saved reply is intact.'
const finalAnswer = 'Final answer after all four follow-ups.'
const followUps = ['Follow-up one', 'Follow-up two', 'Follow-up three', 'Follow-up four']
const chatId = 'chat-restore-regression'
const chatUrl = `radius://chat/?id=${chatId}`

async function freePort() {
  const server = createServer()
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const port = server.address().port
  await new Promise(done => server.close(done))
  return port
}

async function connect(url) {
  const socket = new WebSocket(url)
  await new Promise((done, reject) => { socket.once('open', done); socket.once('error', reject) })
  let nextId = 0
  const pending = new Map()
  const scripts = new Set()
  socket.on('message', data => {
    const response = JSON.parse(String(data))
    if (response.method === 'Debugger.scriptParsed') scripts.add(response.params.url)
    const request = pending.get(response.id)
    if (!request) return
    pending.delete(response.id)
    clearTimeout(request.timer)
    if (response.error) request.reject(new Error(response.error.message))
    else request.resolve(response.result)
  })
  socket.on('close', () => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('Target closed')) }
    pending.clear()
  })
  const call = (method, params = {}) => new Promise((resolveResult, reject) => {
    const id = ++nextId
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)) }, 20_000)
    pending.set(id, { resolve: resolveResult, reject, timer })
    socket.send(JSON.stringify({ id, method, params }))
  })
  return { call, close: () => socket.close(), async scriptURLs() {
    await call('Debugger.enable')
    await call('Debugger.disable')
    return [...scripts]
  }, async evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  } }
}

test('built Radius restores an orphaned chat, reloads it, reopens History and survives a process restart', {
  skip: process.env.RADIUS_CHAT_RESTORE_E2E !== '1', timeout: 240_000,
}, async () => {
  const outputRoot = process.env.RADIUS_CHAT_RESTORE_OUTPUT || tmpdir()
  await mkdir(outputRoot, { recursive: true })
  const dir = await mkdtemp(join(outputRoot, 'radius-chat-restore-'))
  const home = join(dir, 'radius-home'), userData = join(dir, 'user-data')
  const isolatedHome = join(dir, 'home')
  await mkdir(isolatedHome, { recursive: true })
  await mkdir(join(home, 'state'), { recursive: true })
  await mkdir(join(userData, 'agent-runtimes'), { recursive: true })
  await writeFile(join(home, 'config.toml'), '[preferences]\nwarn_before_quitting = false\n')
  await writeFile(join(userData, 'agent-runtimes', '.radius-provisioning.json'), JSON.stringify({
    schemaVersion: 1, agents: { codex: { retention: 'evicted' }, 'claude-code': { retention: 'evicted' } },
  }))
  const seed = spawn(process.execPath, ['--import', 'tsx', '--', join(root, 'test/chat/fixtures/restored-chat-seed.ts'), home],
    { cwd: root, env: { ...process.env, HOME: isolatedHome, RADIUS_HOME: home, TSX_TSCONFIG_PATH: join(root, 'tsconfig.test.json') }, stdio: 'pipe' })
  let seedLog = ''
  seed.stderr.on('data', data => { seedLog += data })
  assert.equal(await new Promise((done, reject) => { seed.once('exit', done); seed.once('error', reject) }), 0, seedLog)
  const packaged = process.env.RADIUS_PACKAGED_EXEC_PATH
  const checkSettings = process.env.RADIUS_CHAT_RESTORE_CHECK_SETTINGS === '1'
  if (checkSettings) {
    assert(packaged && process.env.CODEX_VIRTUAL_DISPLAY_ID && process.env.RADIUS_NODE_HEADERS,
      'Settings package acceptance requires an exact package, owned display and Node headers')
    execFileSync('/usr/bin/clang++', ['-std=c++17', '-shared', '-fPIC', '-undefined', 'dynamic_lookup', '-fobjc-arc',
      '-framework', 'AppKit', '-I', process.env.RADIUS_NODE_HEADERS,
      join(root, 'test/native-shell/fixtures/headless-appkit-probe.mm'), '-o', join(dir, 'settings-input.node')])
  }
  const electron = packaged || process.env.RADIUS_ELECTRON_EXEC_PATH || require('electron')
  const port = await freePort(), mainPort = await freePort()
  const env = { ...process.env, HOME: isolatedHome, RADIUS_HOME: home, BROWSER_SHELL_USER_DATA_DIR: userData,
    CODEX_HOME: join(isolatedHome, 'codex'), CLAUDE_CONFIG_DIR: join(isolatedHome, 'claude'), PI_CODING_AGENT_DIR: join(isolatedHome, 'pi'),
    BROWSER_SHELL_SKIP_STARTUP_NUX: '1', BSHELL_TEST_BRIDGE: '1', RADIUS_AUTH_BYPASS: '1',
    BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION: '1', BROWSER_SHELL_KEEP_WINDOWS_HIDDEN: '0',
    ELECTRON_OS_CRYPT_APP_NAME: 'Radius Chat Restore Test',
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_OVERRIDE_DIST_PATH
  delete env.ELECTRON_EARLY_REGISTER_SCHEMES
  if (packaged) {
    assert(process.env.CODEX_VIRTUAL_DISPLAY_ID, 'Packaged GUI acceptance requires an owned display')
    // Fabricated isolated fixture, not real authentication or production-login proof.
    env.RADIUS_SECURE_JSON_STORE_ALLOW_PACKAGED_PLAINTEXT_READ = '1'
    const expiresAt = Date.now() + 86400000
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
    await writeFile(join(userData, 'workos-auth-session.json'), JSON.stringify({ session: {
      accessToken: [encode({alg:'none',typ:'JWT'}),encode({exp:Math.floor(expiresAt/1000),sid:'storage-package-test'}),'fixture'].join('.'),
      refreshToken: 'isolated-fixture', sessionId: 'storage-package-test', expiresAt,
      user: {id:'storage-package-test',email:'storage@example.test',emailVerified:true,firstName:'Storage',lastName:'Test'},
    }, pkce:null }))
  }
  if (process.env.CODEX_VIRTUAL_DISPLAY_ID) {
    assert(process.env.RADIUS_ELECTRON_EXEC_PATH && process.env.RADIUS_DISPLAY_RUNNER, 'Exact geometry probe binary and display runner are required')
    await mkdir(join(dir, 'display-probe-profile'))
    const geometry = execFileSync(process.env.RADIUS_ELECTRON_EXEC_PATH,
      [join(root, 'test/native-shell/fixtures/text-suggestion-anchor-radius.cjs'), '--text-anchor-display-probe', '--use-mock-keychain'],
      { env: { ...env, RADIUS_TEXT_ANCHOR_RUN_DIR: dir }, encoding:'utf8',timeout:10000 })
    const { textAnchorDisplay: display } = JSON.parse(geometry.split('\n').find(line => line.startsWith('{"textAnchorDisplay":')))
    const observed = JSON.parse(execFileSync(process.env.RADIUS_DISPLAY_RUNNER, ['--inspect-display', String(display.id)], {encoding:'utf8'}))
    assert.equal(display.id, Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
    assert.deepEqual(display.bounds, observed.bounds)
    env.BROWSER_SHELL_INITIAL_WINDOW_BOUNDS = [display.bounds.x+40, display.bounds.y+40, 1100, 760].join(',')
  }
  let child, host, main, page, log = ''
  const stages = []
  const restoreMs = {}
  const tabReturnMs = []
  const settingsStages = []
  async function wait(check, label, pollMs = 100) {
    const until = Date.now() + 45_000
    let lastError
    while (Date.now() < until) {
      if (child?.exitCode !== null) throw new Error(`Radius exited before ${label}: ${log.slice(-6000)}`)
      try { const value = await check(); if (value) return value } catch (error) { lastError = error }
      await delay(pollMs)
    }
    throw new Error(`Timed out: ${label}; ${lastError?.message || ''}; ${log.slice(-3000)}`)
  }
  async function targets() { return await (await globalThis.fetch(`http://127.0.0.1:${port}/json/list`)).json() }
  async function launch() {
    child = spawn(electron, [...(packaged ? [] : [root]), `--remote-debugging-port=${port}`, `--inspect=127.0.0.1:${mainPort}`,
      '--use-mock-keychain', '--disable-background-networking'], { cwd: root, env, stdio: 'pipe' })
    child.stdout.on('data', data => { log += data })
    child.stderr.on('data', data => { log += data })
    child.on('error', error => { log += String(error) })
    const target = await wait(async () => (await targets()).find(target => target.type === 'page' && target.url.endsWith('/out/renderer/index.html')), 'host target')
    host = await connect(target.webSocketDebuggerUrl)
    await wait(() => host.evaluate('Boolean(window.__browserShellBenchmark && window.webContents)'), 'native host ready')
    const mainTarget = await wait(async () => (await (await globalThis.fetch(`http://127.0.0.1:${mainPort}/json/list`)).json())[0], 'main inspector')
    main = await connect(mainTarget.webSocketDebuggerUrl)
    assert.equal(await main.evaluate("process.getBuiltinModule('module').createRequire(process.execPath)('electron').app.isPackaged"), Boolean(packaged))
  }
  async function verify(label, startedAt, previousDocument) {
    page?.close()
    const target = await wait(async () => (await targets()).find(target => target.url.startsWith('radius://chat/') && target.url.includes(chatId)), `${label} chat page`)
    page = await connect(target.webSocketDebuggerUrl)
    const text = await wait(async () => {
      if (previousDocument && await page.evaluate('performance.timeOrigin') === previousDocument) return false
      const text = await page.evaluate('document.body.innerText')
      return text.includes(firstAnswer) && text.includes(finalAnswer) && followUps.every(value => text.includes(value)) && text
    }, `${label} answers and follow-ups`)
    assert.ok(!text.includes('Chat not found'))
    const ordered = [firstAnswer, ...followUps, finalAnswer].map(value => text.indexOf(value))
    assert.deepEqual([...ordered].sort((a, b) => a - b), ordered, `${label}: follow-ups must precede the final answer`)
    for (const value of [firstAnswer, finalAnswer, ...followUps]) assert.equal(text.split(value).length - 1, 1, `${label}: duplicate ${value}`)
    await wait(() => page.evaluate(`[...document.querySelectorAll('button[aria-label="Select model"]')]
      .some(button => button.getClientRects().length && button.textContent.includes('5.4'))`), `${label} saved model`)
    // Includes host round trips and polling, ends before typing and capture.
    restoreMs[label] = Math.round(performance.now() - startedAt)
    const draft = `Restoration input check ${label}`
    await wait(() => page.evaluate(`(() => {
      const editor=[...document.querySelectorAll('[contenteditable="true"]')].find(node=>node.getClientRects().length);
      if(!editor)return false;editor.focus();return true;
    })()`), `${label} composer`)
    await page.call('Input.insertText', { text: draft })
    await wait(() => page.evaluate(`document.activeElement?.textContent?.includes(${JSON.stringify(draft)})`), `${label} accepted composer input`)
    const screenshot = await page.call('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(dir, `${label}.png`), Buffer.from(screenshot.data, 'base64'))
    await writeFile(join(dir, `${label}.txt`), text)
    stages.push(label)
    console.log(JSON.stringify({ stage: label, passed: true, restoreMs: restoreMs[label] }))
  }
  async function quit() {
    page?.close(); host?.close()
    await main.evaluate("(() => { const {app} = process.getBuiltinModule('module').createRequire(process.execPath)('electron'); setTimeout(() => app.quit(), 100); return true })()")
    main.close()
    await new Promise((done, reject) => {
      const timer = setTimeout(() => reject(new Error('Graceful quit timed out')), 20_000)
      if (child.exitCode !== null) { clearTimeout(timer); done(); return }
      child.once('exit', () => { clearTimeout(timer); done() })
    })
  }
  async function verifySettings(label) {
    if (!checkSettings) return
    const chunk = /\/settings-router-[^/]+\.js$/
    assert.equal((await main.scriptURLs()).some(url => chunk.test(url)), false, `${label}: Settings must be demand-loaded`)
    const receipt = await main.evaluate(`(async () => {
      const require=process.getBuiltinModule('module').createRequire(process.execPath);
      const {BrowserWindow,ipcMain}=require('electron');
      const probe=require(${JSON.stringify(join(dir, 'settings-input.node'))});
      const owner=BrowserWindow.getAllWindows().find(window=>window.isVisible());
      if(!owner)throw Error('No visible native owner');
      const inspect=()=>JSON.parse(probe.run(owner.getNativeWindowHandle(),'settings-inspect',''));
      if(inspect().present)throw Error('Settings was already open');
      await ipcMain._invokeHandlers.get('browser-shell:settings:open')({sender:owner.webContents},{section:'general',sourceWindowId:owner.id});
      let shown;
      for(let i=0;i<200;i++){
        const value=inspect();if(value.present&&value.pane==='general'){shown=value;break;}
        await new Promise(r=>setTimeout(r,25));
      }
      if(!shown)throw Error('Packaged Settings did not show');
      probe.run(owner.getNativeWindowHandle(),'settings-close','');
      if(inspect().present)throw Error('Packaged Settings did not close');
      probe.run(owner.getNativeWindowHandle(),'key-window','');
      return {...shown,closed:true};
    })()`)
    assert.equal((await main.scriptURLs()).some(url => chunk.test(url)), true, `${label}: packaged router chunk was not evaluated`)
    settingsStages.push({ label, unloadedBeforeUse: true, loadedAfterUse: true, ...receipt })
  }
  try {
    await launch()
    await verifySettings('first-launch')
    const original = await host.evaluate(`window.browserShell.lookupChatConversation({conversationId:${JSON.stringify(chatId)}})`)
    assert.equal(original.scopeId, 'no-project:default:99')
    const coldStart = performance.now()
    const { activeTabId } = await host.evaluate(`window.__browserShellBenchmark.openTabSet({activeUrl:${JSON.stringify(chatUrl)},forceNewActive:true})`)
    await verify('cold-open', coldStart)
    const previousDocument = await page.evaluate('performance.timeOrigin')
    const reloadStart = performance.now()
    await page.call('Page.reload')
    await verify('same-url-reload', reloadStart, previousDocument)

    // Exercise native tab activation in the built shell. Time the host round
    // trip and two chat frames, checking the restored DOM on each return.
    const { backgroundTabIds } = await host.evaluate(
      'window.__browserShellBenchmark.openTabSet({backgroundUrls:["about:blank"]})',
    )
    async function focus(tabId) {
      assert.ok(Number.isInteger(tabId))
      await host.evaluate(`window.__browserShellBenchmark.focusTab(${tabId}, {settleMs:0})`)
      await wait(() => host.evaluate(
        `window.__browserShellBenchmark.snapshot().some(tab => tab.active && tab.tabId === ${tabId})`,
      ), 'tab activation', 5)
    }
    for (let i = 0; i < 10; i++) {
      await focus(backgroundTabIds[0])
      await delay(100)
      const start = performance.now()
      await focus(activeTabId)
      const restored = await page.evaluate(`new Promise(resolve => requestAnimationFrame(() =>
        requestAnimationFrame(() => resolve(document.body.innerText.includes(${JSON.stringify(finalAnswer)})))))`)
      assert.equal(restored, true)
      tabReturnMs.push(Math.round(performance.now() - start))
    }
    console.log(JSON.stringify({ tabReturnMs }))

    await host.evaluate('window.__browserShellBenchmark.openTabSet({activeUrl:"about:blank"})')
    const historyStart = performance.now()
    await main.evaluate(`(() => { const {BrowserWindow} = process.getBuiltinModule('module').createRequire(process.execPath)('electron');
      // Not getAllWindows()[0]: that can be the Space presentation host, which loads no renderer.
      const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/out/renderer/index.html'));
      if (!window) throw new Error('No Radius renderer window');
      window.webContents.send('browser-shell:chat-conversation:open-from-history', ${JSON.stringify(original)}); return true;
    })()`)
    await verify('history-reopen', historyStart)
    // Simulate a second window writing an older renderer snapshot after this
    // window saved the newer composer selection to SQLite.
    assert.equal(await host.evaluate(`(() => {
      const key = 'browser-shell.chat.host.v2'
      const cache = JSON.parse(localStorage.getItem(key))
      const runtime = cache.runtimeByConversationId[${JSON.stringify(chatId)}]
      runtime.model = 'codex-bridge/gpt-5.5'
      localStorage.setItem(key, JSON.stringify(cache))
      return runtime.model
    })()`), 'codex-bridge/gpt-5.5')
    await quit()
    const restartStart = performance.now()
    await launch()
    await verify('process-restart', restartStart)
    await verifySettings('process-restart')
    await quit()
    await writeFile(join(dir, 'result.json'), JSON.stringify({ passed: true, stages, restoreMs, tabReturnMs, electron, root, packaged: Boolean(packaged),
      platform: process.platform, arch: process.arch, node: process.version, originalScope: original.scopeId, composerInput: true,
      settingsStages }, null, 2))
  } catch (error) {
    await writeFile(join(dir, 'result.json'), JSON.stringify({ passed: false, stages, settingsStages, error: String(error.stack || error) }, null, 2))
    throw error
  } finally {
    page?.close(); host?.close(); main?.close()
    // The fixture owns this process and its disposable profile. A failed quit
    // must not leave a modal dialog or child process hanging the test runner.
    if (child && child.exitCode === null) child.kill('SIGKILL')
    await writeFile(join(dir, 'electron.log'), log)
    console.log(`Chat restore runtime evidence: ${dir}`)
  }
})
