// Run with pnpm benchmark:chat-render. Use the built page, native IPC and
// real surface reducer. Only the provider and host data are synthetic.
import { app, BrowserWindow, protocol, session } from 'electron'
import assert from 'node:assert/strict'
import console from 'node:console'
import { mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { clearTimeout, setTimeout } from 'node:timers'
import { setTimeout as delay } from 'node:timers/promises'
import { createResourceBundleManifest } from '../../../scripts/build-radius-webui-resources.cjs'

const dir = mkdtempSync(join(tmpdir(), 'radius-chat-delivery-'))
app.setPath('userData', dir)
app.on('window-all-closed', () => {})
protocol.registerSchemesAsPrivileged([{
  scheme: 'radius', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}])

// Executed inside the isolated test embedder.
function installHost(turns) {
  const { document, performance, window } = globalThis
  const view = document.querySelector('contentview')
  const send = (channel, data) => view.sendToInternalPage(channel, data)
  const ready = () => send('radius-api:ready', { ready: true, hostGeneration: 1 })
  const now = () => performance.timeOrigin + performance.now()
  const turnId = 'live'
  let subscriptionId
  view.addEventListener('internal-page-message', ({ channel, args }) => {
    if (channel === 'radius-api:ready-request') ready()
    if (channel === 'radius-api:subscribe' && args.path === 'agent.turnEvents' && args.args[0] === turnId) {
      subscriptionId = args.subscriptionId
    }
    if (channel !== 'radius-api:request') return
    const { path, requestId } = args
    const result = path === 'agent.hydrateConversation' ? { ok: true, turns: [], totalTurns: 0 }
      : path === 'agent.activeTurnForConversation' ? { ok: true, turnId: null }
        : path === 'agent.resumeTurn' ? { ok: true, events: [] }
          : path.endsWith('getBackgroundTasks') ? { ok: true, tasks: [] }
            : path.includes('inspector') ? null : { ok: false, attachments: [], agents: [], tasks: [] }
    send('radius-api:response', { requestId, success: true, result })
  })
  ready()
  const projectPath = '/fixture'
  const runtime = { provider: 'codex-bridge', model: 'gpt-5.5', permissionMode: 'default',
    chatMode: 'agent', agentExecutionMode: 'project', intelligenceLevel: 'medium', speed: 'standard' }
  const snapshot = {
    route: { chatId: 'chat', exists: true, label: 'Benchmark' },
    conversation: { id: 'chat', label: 'Benchmark', scopeId: projectPath, browserTabId: 1, createdAt: 1, lastUsedAt: 1 },
    context: { identity: { scopeId: projectPath, sessionId: 'chat', conversationId: 'chat', cwdPath: projectPath, projectPath },
      runtime, openBrowserTabs: [], surfaceMode: 'chat-page' },
    runtime, composer: { draft: '', queuedMessages: [] },
    surface: { project: { projectPath }, git: { projectPath, currentBranch: 'main', status: 'ready', branches: [] } },
  }
  let revision = 0
  const count = turns * 2
  const message = (index, text) => ({
    id: 'message-' + index, role: index % 2 ? 'assistant' : 'user',
    metadata: { activeTurnIndex: index >> 1, turnId: index === count ? turnId : 'turn-' + (index >> 1) },
    parts: [{ type: 'text', text }],
  })
  const publish = (messages, start, live = false) => {
    const sessionData = {
      isStreaming: live, activeTurnId: live ? turnId : null, activeTurnIndex: live ? turns : null,
      messageCount: count + Number(live), messageRevision: String(++revision),
      ...(start === undefined ? { messages } : { messagePatch: { baseRevision: String(revision - 1), start, messages } }),
    }
    const time = now()
    send('chat:snapshot', { ...snapshot, session: sessionData })
    return time
  }
  const visibility = active => send('chat:visibility-state', {
    browserTabId: 1, active, pageVisible: active, viewportVisible: active, boundToViewport: active, source: 'tab-runtime',
  })
  visibility(true)
  let seq = 0
  const event = (kind, payload) => ({
    protocol: 'radius.agent.event', version: 1, conversationId: 'chat', turnId,
    seq: ++seq, eventId: 'event-' + seq, createdAt: Date.now(), source: 'pi', runId: 'run', kind, payload,
  })
  window.bench = {
    patch: id => publish([message(count - 1, 'Tick' + id + 'End')], count - 1),
    start: () => publish([message(count, 'Continue')], count, true),
    attached: () => Boolean(subscriptionId),
    visibility,
    delta(id) {
      const events = seq ? [] : [event('turn.started', {})]
      events.push(event('message.delta', { itemId: 'answer', text: ' Tick' + id + 'End' }))
      const time = now()
      send('radius-api:event', { subscriptionId, payload: { turnId, events } })
      return time
    },
  }
  const history = Array.from({ length: count }, (_, i) =>
    message(i, i === count - 1 ? 'Tick0End' : i % 2 ? 'Answer with **Markdown**. '.repeat(10) : 'Question ' + i))
  return publish(history)
}

function installObserver() {
  const { document, performance, MutationObserver, window } = globalThis
  window.marks = {}
  new MutationObserver(() => {
    const text = document.body.textContent
    const last = text.match(/Tick[0-9]+End/g)?.at(-1)
    if (last) window.marks[last] ??= performance.timeOrigin + performance.now()
  }).observe(document.body, { subtree: true, childList: true, characterData: true })
  return true
}

// Executed inside the chat document after the timed samples. A mounted
// overscan row or a pinned stream outside the viewport is not sufficient.
function scrollTranscript(toEnd) {
  const { document, window, WheelEvent } = globalThis
  const scroller = document.querySelector('[data-streaming-style-part="chat-scroll-container"]')
  if (!scroller || scroller.scrollHeight <= scroller.clientHeight) throw new Error('Missing scrollable history')
  window.hasVisibleTurn = (...parts) => {
    const viewport = scroller.getBoundingClientRect()
    return Array.from(scroller.querySelectorAll('[data-chat-virtual-row]')).some(row => {
      const rect = row.getBoundingClientRect()
      return rect.bottom > viewport.top && rect.top < viewport.bottom && parts.every(part => row.innerText.includes(part))
    })
  }
  scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: toEnd ? 600 : -600, bubbles: true }))
  scroller.scrollTop = toEnd ? scroller.scrollHeight : 0
}

async function waitFor(check, label) {
  for (let n = 0; n < 500; n++) {
    const result = await check()
    if (result) return result
    await delay(10)
  }
  throw new Error('No response for ' + label)
}

function distribution(values) {
  values.sort((a, b) => a - b)
  const at = q => Math.round(values[Math.ceil(values.length * q) - 1] * 10) / 10
  return { samples: values.length, medianMs: at(0.5), p95Ms: at(0.95) }
}

async function run() {
  app.dock?.hide()
  const manifest = createResourceBundleManifest()
  manifest.bundles = manifest.bundles.filter(bundle => bundle.name === 'chat')
  manifest.bundles[0].directory = 'chat'
  // Vite preloads the chat main chunk and its static imports in the boot HTML.
  // Count local JS bytes before timing so this also catches a dependency
  // being merged back into a differently named main chunk.
  const baseDirectory = resolve(import.meta.dirname, '../../../out/internal-pages')
  const chatDirectory = join(baseDirectory, 'chat')
  const html = readFileSync(join(chatDirectory, 'index.html'), 'utf8')
  const scripts = new Set(Array.from(html.matchAll(/(?:src|href)="([^"]+\.js)"/g), match => match[1]))
  const startupJsBytes = Array.from(scripts).reduce((total, src) => total + statSync(join(chatDirectory, src)).size, 0)
  const partition = 'delivery'
  const guest = session.fromPartition(partition)
  await guest.contentViewPages.registerResourceBundleManifest(manifest, {
    baseDirectory,
  })
  guest.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, reply) => reply({ cancel: true }))
  const win = new BrowserWindow({ show: false, width: 1024, height: 768,
    webPreferences: { contentviewTag: true, backgroundThrottling: false } })
  const file = join(dir, 'host.html')
  writeFileSync(file, '<body style="margin:0"><contentview partition="' + partition + '" src="radius://chat/?id=chat" style="display:flex;width:100%;height:100%"></contentview></body>')
  await win.loadFile(file)
  const host = script => win.webContents.executeJavaScript(script)
  const page = script => host('document.querySelector("contentview").executeJavaScript(' + JSON.stringify(script) + ')')
  await host('document.querySelector("contentview").whenInternalPageReady().then(() => true)')
  await page('(' + installObserver.toString() + ')()')
  const elapsed = async (id, start) => (await waitFor(() => page('window.marks.Tick' + id + 'End'), id)) - start
  const restoreMs = Math.round(await elapsed(0, await host('(' + installHost.toString() + ')(5000)')))
  let id = 0
  async function measure(method) {
    const times = []
    for (let n = 0; n < 45; n++) {
      id++
      const ms = await elapsed(id, await host('bench.' + method + '(' + id + ')'))
      if (n >= 5) times.push(ms)
    }
    return distribution(times)
  }
  const patches = await measure('patch')
  await host('bench.start()')
  await waitFor(() => host('bench.attached()'), 'turn stream')
  const stream = await measure('delta')
  const resumes = []
  for (let n = 0; n < 10; n++) {
    await host('bench.visibility(false)')
    await delay(50)
    await host('bench.delta(' + ++id + ')')
    await delay(50)
    const start = await host('bench.visibility(true);bench.delta(' + ++id + ')')
    resumes.push(await elapsed(id, start))
    assert.equal(await page('document.body.textContent.split("Tick' + (id - 1) + 'End").length'), 2)
  }
  const resume = distribution(resumes)
  // A quick initial render must still preserve access to older turns and the live tail.
  await page('(' + scrollTranscript.toString() + ')(false)')
  await waitFor(() => page('window.hasVisibleTurn("Question 0", "Answer with Markdown.")'), 'first saved turn')
  const historyRows = await page('document.querySelectorAll("[data-chat-virtual-row]").length')
  assert.ok(historyRows > 0 && historyRows < 100, 'history must stay virtualized')
  await page('(' + scrollTranscript.toString() + ')(true)')
  await waitFor(() => page('window.hasVisibleTurn("Tick' + id + 'End")'), 'live reply after scrolling')
  assert.equal(await page('document.body.textContent.split("Tick' + id + 'End").length'), 2)
  console.log(JSON.stringify({ electron: process.versions.electron, startupJsBytes, restoreMs, patches, stream, resume, historyRows }))
  win.destroy()
  // Local regression budgets. Exclude cold launch and provider latency.
  assert.ok(scripts.size >= 2 && startupJsBytes <= 3_800_000, 'check chat entry and preloaded JS budget')
  assert.ok(restoreMs <= 400, '5,000-turn snapshot exceeded 400 ms')
  assert.ok(patches.p95Ms <= 16.7, 'long history patch exceeded one 60 Hz frame')
  assert.ok(stream.p95Ms <= 100, 'live reply exceeded 100 ms')
  assert.ok(resume.p95Ms <= 250, 'first reply after returning exceeded 250 ms')
}

function finish(code) {
  clearTimeout(timeout)
  rmSync(dir, { recursive: true, force: true })
  app.exit(code)
}

const timeout = setTimeout(() => finish(1), 60000)
app.whenReady().then(run).then(() => finish(0), error => {
  console.error(error)
  finish(1)
})
