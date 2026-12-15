import { app, BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import console from 'node:console'
import process from 'node:process'
import { writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

app.commandLine.appendSwitch('use-mock-keychain')
app.setPath('userData', process.argv[3])
app.whenReady().then(async () => {
  app.dock?.hide()
  const window = new BrowserWindow({ show: false, width: 1100, height: 800,
    webPreferences: { backgroundThrottling: false, offscreen: true } })
  window.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) console.error(message)
  })
  const run = code => window.webContents.executeJavaScript(code)
  async function until(code) {
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      if (await run(code)) return
      await delay(20)
    }
    throw new Error(`Timed out: ${code}\n${await run('document.body.innerText')}`)
  }
  const results = []
  for (const reduced of [false, true]) {
    await window.loadURL(process.argv[2])
    if (!window.webContents.debugger.isAttached()) window.webContents.debugger.attach('1.3')
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }],
    })
    await until(`!!document.querySelector('[contenteditable="true"]')`)
    await run(`document.querySelector('[contenteditable="true"]').focus()`)
    await window.webContents.insertText('First message in my new worktree')
    await until(`document.querySelector('.chat-input-send')?.disabled === false`)
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
    await until('!!window.feedbackTest.request')
    // The host deliberately gives no acknowledgement or turn for a second.
    // Every paint is sampled, including before the local message appears.
    await delay(1000)
    const local = await run('window.feedbackTest.capture()')
    if (process.env.RADIUS_CHAT_FEEDBACK_EVIDENCE_DIR) {
      await writeFile(`${process.env.RADIUS_CHAT_FEEDBACK_EVIDENCE_DIR}/before-ack-${reduced}.png`, (await window.webContents.capturePage()).toPNG())
      await writeFile(`${process.env.RADIUS_CHAT_FEEDBACK_EVIDENCE_DIR}/before-ack-${reduced}.json`, JSON.stringify({ local, samples: await run('window.feedbackTest.samples') }, null, 2))
    }
    assert.equal(local.text, '', 'Clear the production editor without waiting for host acceptance')
    assert.equal(local.action, 'Starting run')
    assert.equal(local.disabled, true, 'Do not expose a nonfunctional Stop callback')
    assert.ok(local.runningIcon && local.generating && local.thinking && local.thinkingVisible, JSON.stringify(local))
    assert.equal(local.bubbles, 1)
    const samples = await run('window.feedbackTest.samples')
    const firstBubble = samples.find(sample => sample.bubbles > 0)
    assert.ok(firstBubble)
    assert.equal(firstBubble.text, '', 'First message and composer cleanup share one paint')
    assert.ok(firstBubble.runningIcon && firstBubble.generating && firstBubble.thinking,
      'Running and Thinking are already mounted with the local echo')
    const visible = samples.find(sample => sample.thinkingVisible)
    assert.ok(visible.elapsedMs < 500, `Thinking appeared after ${visible.elapsedMs} ms`)
    await run('window.feedbackTest.accept()')
    await delay(150)
    await run('window.feedbackTest.refresh()')
    await delay(150)
    const accepted = await run('window.feedbackTest.capture()')
    assert.equal(accepted.action, 'Starting run', 'Idle snapshots after acceptance do not reset startup')
    assert.ok(accepted.thinkingVisible && accepted.generating)
    assert.equal(accepted.bubbles, 1, 'Receipt reconciles the local echo')
    await run('window.feedbackTest.start()')
    await until(`window.feedbackTest.capture().action === 'Stop run'`)
    const live = await run('window.feedbackTest.capture()')
    assert.equal(live.disabled, false)
    await delay(250)
    const handoffSamples = await run('window.feedbackTest.samples')
    if (process.env.RADIUS_CHAT_FEEDBACK_EVIDENCE_DIR) {
      await writeFile(`${process.env.RADIUS_CHAT_FEEDBACK_EVIDENCE_DIR}/handoff-${reduced}.json`, JSON.stringify(handoffSamples, null, 2))
    }
    const settledIndex = handoffSamples.findIndex(sample => sample.thinkingOpacity === 1)
    assert.ok(settledIndex >= 0, 'Thinking reaches full opacity')
    assert.ok(handoffSamples.every(sample => sample.editorNodeId === firstBubble.editorNodeId
      && sample.responseNodeId === firstBubble.responseNodeId),
    'Host acceptance preserves the mounted composer and response')
    assert.deepEqual(handoffSamples.slice(settledIndex).filter(sample => sample.thinkingOpacity < 1), [],
      'Thinking never disappears or fades again during receipt and stream attachment')
    await run('window.feedbackTest.finish()')
    await until(`window.feedbackTest.capture().action === 'Send message'`)
    await run('window.feedbackTest.stopSampling()')
    assert.equal((await run('window.feedbackTest.capture()')).generating, false)
    const draftPosts = "window.feedbackTest.posts.filter(p => p.payload?.type === 'set-draft').length"
    const beforeTyping = await run(draftPosts)
    await run(`(() => {
      document.querySelector('[contenteditable="true"]').focus()
      for (const char of 'xyz') document.execCommand('insertText', false, char)
    })()`)
    const localDraft = "JSON.parse(localStorage.getItem('browser-shell.chat.page-state.v1:feedback-chat'))?.composer.draft"
    assert.equal(await run(localDraft), 'xyz', 'Closing immediately can recover the final keystroke')
    await until("window.feedbackTest.posts.filter(p => p.payload?.type === 'set-draft').at(-1)?.payload.value === 'xyz'")
    const writes = await run(draftPosts) - beforeTyping
    assert.equal(writes, 1, 'Typing a burst sends one draft to the host')
    await run("document.querySelector('[contenteditable=true]').blur(); localStorage.removeItem('browser-shell.chat.page-state.v1:feedback-chat')")
    results.push({ reduced, writes, firstBubble, thinkingVisibleAtMs: visible.elapsedMs, local, accepted, live })
  }
  if (process.env.RADIUS_CHAT_FEEDBACK_EVIDENCE_DIR) {
    await writeFile(`${process.env.RADIUS_CHAT_FEEDBACK_EVIDENCE_DIR}/measurements.json`, JSON.stringify(results, null, 2))
  }
  process.stdout.write(`FIRST_SUBMIT_FEEDBACK=${JSON.stringify(results)}\n`, () => app.exit(0))
}).catch(error => { console.error(error.stack ?? error); app.exit(1) })
