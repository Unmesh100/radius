import { app, webContents, type BrowserWindow, type WebContents } from 'electron'
import { nativeAgentTabOwnership } from './native-agent-tab-ownership.ts'
import type { NativeAgentTabsService } from './native-agent-tabs-service'
import type { NativeSessionWindow } from '@main/browser-runtime/electron-window-driver'
import type { EventEmitter } from 'node:events'
import { onWindowClosed } from '@main/browser-runtime/window-lifetime'

export { nativeAgentTabOwnership }

type NativeAgentWindow = BrowserWindow & NativeSessionWindow & {
  getBrowserTabIds(): number[]
  hasBrowserTab(tabId: number): boolean
}

const windows = new Map<NativeAgentWindow, NativeAgentTabsService>()
const listeners = new Set<() => void>()
let revision = 0
let installed = false
const observed = new WeakSet<WebContents>()
// A native popup/new-window handoff intentionally has no model owner yet.
// Its application ownership must survive until adoption or native destruction.
const pendingHandoffs = new Set<number>()

function changed(): void {
  for (const id of pendingHandoffs) if (!nativeAgentTabOwnership.get(id)) pendingHandoffs.delete(id)
  revision++
  for (const listener of [...listeners]) listener()
}
nativeAgentTabOwnership.subscribe(changed)

function observeContents(contents: WebContents): void {
  if (observed.has(contents)) return
  observed.add(contents)
  // The native event is emitted synchronously while the opener still exists.
  // Reading a later model event loses ancestry when the source closes first.
  const events: EventEmitter = contents
  events.on('new-window', (_event: unknown, _url: string, _disposition: string, childId: number) => {
    if (!Number.isSafeInteger(childId) || childId <= 0 || !nativeAgentTabOwnership.get(contents.id)) return
    // Copy before grouping/presentation. Even a rejected grouping operation
    // cannot make the newly owned page leak into a session capture.
    nativeAgentTabOwnership.copyOwners(contents.id, childId)
    pendingHandoffs.add(childId)
    const child = webContents.fromId(childId)
    if (child) observeContents(child)
    for (const [window, service] of windows) {
      if (!window.isDestroyed() && window.hasBrowserTab(childId)) {
        pendingHandoffs.delete(childId)
        try { service.inheritPopup(contents.id, childId) } catch (error) { console.error('[agent-tabs] Native popup grouping failed', error) }
        break
      }
    }
  })
  contents.once('destroyed', () => {
    if (pendingHandoffs.has(contents.id) && ![...windows.keys()].some(window => !window.isDestroyed() && window.hasBrowserTab(contents.id))) {
      pendingHandoffs.delete(contents.id)
      nativeAgentTabOwnership.delete(contents.id)
    }
  })
  // A discarded guest can die while its native tab remains. Only native model
  // membership (below), not a WebContents lifetime, may prune ownership.
}

export function registerNativeAgentTabsWindow(window: NativeAgentWindow, service: NativeAgentTabsService): () => void {
  if (!installed) {
    installed = true
    app.on('web-contents-created', (_event, contents) => observeContents(contents))
    for (const contents of webContents.getAllWebContents()) observeContents(contents)
  }
  windows.set(window, service)
  const modelChanged = () => {
    // Ordinary browsing has no agent policy. Keep revision delivery, but avoid
    // serializing every window merely to prune an empty ownership store.
    if (nativeAgentTabOwnership.isEmpty()) { changed(); return }
    // Prune against ALL windows together: a native transfer is not a close.
    const live = new Set([...windows.keys()].filter(window => !window.isDestroyed())
      .flatMap(window => window.getBrowserTabIds()))
    for (const id of pendingHandoffs) {
      if (live.has(id)) pendingHandoffs.delete(id)
      else live.add(id)
    }
    nativeAgentTabOwnership.prune(live)
    changed()
  }
  window.on('browser-tab-model-changed', modelChanged)
  let offClosed = () => {}
  const dispose = () => {
    windows.delete(window)
    window.removeListener('browser-tab-model-changed', modelChanged)
    offClosed()
    modelChanged()
  }
  offClosed = onWindowClosed(window, dispose)
  return dispose
}

export function agentTabsProjection(window: BrowserWindow) {
  const native = window as NativeAgentWindow
  if (!windows.has(native) || window.isDestroyed()) throw new Error('Native Agent Tabs window is unavailable')
  const ids = nativeAgentTabOwnership.isEmpty() ? [] : native.getBrowserTabIds()
  return { ...nativeAgentTabOwnership.snapshot(new Set(ids)), revision }
}

export function observeAgentTabsProjection(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
