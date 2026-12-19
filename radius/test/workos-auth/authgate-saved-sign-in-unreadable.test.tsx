import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import ts from 'typescript'

import type { BrowserShellWorkOSAuthSession } from '../../src/shared/workos-auth/contracts'

const require = createRequire(import.meta.url)

// Execute the production AuthGate, substituting only Electron, CSS, and
// decorative pieces, so the test drives the real hooks and event handlers.
function load(path: string, dependencies: Record<string, unknown> = {}, globals = {}) {
  const exports: Record<string, any> = {}
  const source = readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText
  runInNewContext(code, {
    exports, console, ...globals,
    require: (id: string) => {
      if (id in dependencies) return dependencies[id]
      if (id.startsWith('@shared/')) return load(id.replace('@shared/', 'shared/') + '.ts')
      return require(id)
    },
  })
  return exports
}

const UNREADABLE: BrowserShellWorkOSAuthSession = {
  authenticated: false, user: null, expiresAt: null, sessionId: null, pendingEmailVerification: null,
  savedSignInUnreadable: true,
}

async function mountGate(restartToRecover: () => Promise<boolean>) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://radius.invalid/' })
  const previous = { window: globalThis.window, document: globalThis.document, act: (globalThis as any).IS_REACT_ACT_ENVIRONMENT }
  let snapshot = { session: UNREADABLE, checking: false, error: null as string | null }
  const listeners = new Set<() => void>()
  Object.assign(dom.window, {
    browserShell: { auth: { restartToRecover, openLegalDocument: async () => true } },
    matchMedia: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const { AuthGate } = load('renderer/app/AuthGate.tsx', {
    '@renderer/features/auth/renderer-auth-session-store': { rendererAuthSessionStore: {
      subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
      getSnapshot: () => snapshot,
      start: () => true,
      acceptSession: () => {},
      clearError: () => {},
    } },
    '@renderer/shared/styles/auth-gate-assets.css': {},
    '@devicon/react': { GithubOriginalIcon: () => null, GoogleOriginalIcon: () => null },
  }, {
    window: dom.window, document: dom.window.document, performance,
    ResizeObserver: class { observe() {} disconnect() {} },
  })
  const root = createRoot(dom.window.document.getElementById('root')!)
  await act(async () => root.render(<AuthGate><p id="app">signed-in app</p></AuthGate>))
  const document = dom.window.document
  const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent === label)
  const click = async (element: Element | undefined) => {
    assert.ok(element, 'element to click exists')
    await act(async () => { element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })) })
  }
  return {
    document, button, click,
    setSession: async (session: BrowserShellWorkOSAuthSession) => {
      snapshot = { ...snapshot, session }
      await act(async () => { for (const listener of listeners) listener() })
    },
    unmount: async () => {
      await act(async () => root.unmount())
      Object.assign(globalThis, { window: previous.window, document: previous.document, IS_REACT_ACT_ENVIRONMENT: previous.act })
      dom.window.close()
    },
  }
}

test('an unreadable saved sign-in offers a restart instead of the sign-in form', async () => {
  let restartRequests = 0
  const gate = await mountGate(async () => { restartRequests += 1; return true })
  try {
    assert.equal(gate.document.querySelector('.radius-auth-gate__title')?.textContent, 'Radius can’t read your saved sign-in')
    assert.equal(gate.document.querySelector('form'), null, 'credentials are not asked for')
    assert.equal(gate.document.getElementById('app'), null)

    await gate.click(gate.button('Restart Radius'))
    assert.equal(restartRequests, 1)
    const restarting = gate.button('Restarting…')
    assert.ok(restarting?.disabled, 'a second press cannot queue another restart')
    assert.equal(gate.button('Sign in again instead')?.disabled, true)
  } finally {
    await gate.unmount()
  }
})

test('choosing to sign in keeps a way back to the restart', async () => {
  const gate = await mountGate(async () => true)
  try {
    await gate.click(gate.button('Sign in again instead'))
    assert.ok(gate.document.querySelector('form'), 'the sign-in form is shown')
    assert.match(gate.document.querySelector('.radius-auth-gate__description')?.textContent ?? '', /may not work until Radius restarts/)

    // Signing in reads the same unreadable store, so it can fail for the same
    // reason. The restart must stay reachable from here.
    await gate.click(gate.button('Back to restart'))
    assert.equal(gate.document.querySelector('form'), null)
    assert.ok(gate.button('Restart Radius'))
  } finally {
    await gate.unmount()
  }
})

test('a refused restart says what to do, and a recovered session opens the app', async () => {
  const gate = await mountGate(async () => false)
  try {
    await gate.click(gate.button('Restart Radius'))
    assert.match(gate.document.querySelector('.radius-auth-gate__recovery-hint')?.textContent ?? '', /Quit Radius and open it again/)
    assert.equal(gate.button('Restart Radius')?.disabled, false)

    // Main read the session after all and announced it: no restart needed.
    await gate.setSession({
      authenticated: true, user: { id: 'user_01TESTRECOVERY000000000000' } as BrowserShellWorkOSAuthSession['user'],
      expiresAt: 4_102_444_800_000, sessionId: 'session_recovered', pendingEmailVerification: null,
    })
    assert.equal(gate.document.getElementById('app')?.textContent, 'signed-in app')
    assert.equal(gate.document.querySelector('.radius-auth-gate'), null)
  } finally {
    await gate.unmount()
  }
})
