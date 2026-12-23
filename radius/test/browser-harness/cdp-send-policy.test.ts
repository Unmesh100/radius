import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'

import { runBrowserHarnessCode } from '../../src/main/features/browser-harness/user-runtime/main.ts'
import {
  assertBrowserRunCdpSendAllowed,
  classifyCdpSend,
} from '../../src/main/features/browser-harness/user-runtime/security/cdp-policy.ts'

const HTTP_URL = 'https://fixture.test/'

test('cdp.send allows page-scoped inspection and input methods', () => {
  for (const method of [
    'Runtime.evaluate',
    'Runtime.callFunctionOn',
    'IndexedDB.requestDatabaseNames',
    'IndexedDB.requestDatabase',
    'IndexedDB.requestData',
    'Input.dispatchMouseEvent',
    'Input.dispatchKeyEvent',
    'DOM.getDocument',
    'DOM.querySelector',
    'Page.getLayoutMetrics',
  ]) {
    assert.deepEqual(classifyCdpSend(method, HTTP_URL), { allowed: true }, method)
  }
})

test('cdp.send rejects sandbox-breaking CDP domains and methods', () => {
  for (const method of [
    'Page.navigate',
    'Page.reload',
    'Network.getAllCookies',
    'Storage.getCookies',
    'DOM.setFileInputFiles',
    'Target.createTarget',
    'Browser.setDownloadBehavior',
    'Runtime.terminateExecution',
    'not-a-method',
    'Runtime.evaluate; Page.navigate',
  ]) {
    const decision = classifyCdpSend(method, HTTP_URL)
    assert.equal(decision.allowed, false, `${method} must be blocked`)
  }
})

test('cdp.send rejects chat, file, internal, and malformed current pages', () => {
  for (const url of [
    'radius://chat/?id=conversation-1',
    'radius://newtab/?id=conversation-1',
    'file:///etc/passwd',
    'chrome://settings/passwords',
    'chrome-extension://abcdefghijklmnopabcdefghijklmnop/pages/chat/index.html?id=conversation-1',
    'javascript:alert(1)',
    '',
  ]) {
    const decision = classifyCdpSend('Runtime.evaluate', url)
    assert.equal(decision.allowed, false, `${url || '<empty>'} must be blocked`)
  }
  assert.deepEqual(classifyCdpSend('Runtime.evaluate', 'radius://chat/'), { allowed: true })
  assert.deepEqual(classifyCdpSend('Runtime.evaluate', 'radius://newtab/'), { allowed: true })
  assert.deepEqual(classifyCdpSend('Runtime.evaluate', 'about:blank'), { allowed: true })
})

test('browser_run cdp.send blocks dangerous calls before reaching CDP transport', async () => {
  const sent: string[] = []
  let url = HTTP_URL
  let attached = false
  const debuggerLike = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => { attached = true },
    detach: () => { attached = false },
    sendCommand: async (method: string) => {
      sent.push(method)
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame' } } }
      if (method === 'Runtime.evaluate') return { result: { type: 'number', value: 2 } }
      return {}
    },
  })
  const wc = Object.assign(new EventEmitter(), {
    id: 998_777,
    isDestroyed: () => false,
    getZoomFactor: () => 1,
    getURL: () => url,
    getTitle: () => 'Fixture',
    debugger: debuggerLike,
  }) as unknown as WebContents

  const run = (code: string) => runBrowserHarnessCode({
    code,
    timeoutMs: 1_000,
    wc,
    helpers: {},
    actionTraceMode: 'off',
    context: undefined,
    getDomSummary: async () => ({}),
    getVisibleDom: async () => ({}),
    getObservation: async () => ({}),
    captureScreenshot: async () => ({}),
    captureTargetDelta: async () => ({}),
  })

  const blocked = await run(`return await cdp.send('Network.getAllCookies')`)
  assert.equal(blocked.ok, false)
  assert.match(String(blocked.error), /does not allow Network\.getAllCookies/)
  assert.equal(sent.includes('Network.getAllCookies'), false)

  const navigation = await run(`return await cdp.send('Page.navigate', { url: 'file:///etc/passwd' })`)
  assert.equal(navigation.ok, false)
  assert.match(String(navigation.error), /does not allow Page\.navigate/)
  assert.equal(sent.includes('Page.navigate'), false)

  url = 'file:///etc/passwd'
  const fileRead = await run(`return await cdp.send('Runtime.evaluate', { expression: 'document.body.innerText' })`)
  assert.equal(fileRead.ok, false)
  assert.match(String(fileRead.error), /cannot run against the current page/)

  url = HTTP_URL
  const allowed = await run(`return await cdp.send('Runtime.evaluate', { expression: '1 + 1' })`)
  assert.equal(allowed.ok, true)
  assert.equal(sent.includes('Runtime.evaluate'), true)

  assert.throws(
    () => assertBrowserRunCdpSendAllowed('Page.navigate', HTTP_URL),
    /does not allow Page\.navigate/,
  )
})
