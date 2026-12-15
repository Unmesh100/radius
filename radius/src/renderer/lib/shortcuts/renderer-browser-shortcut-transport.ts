import type {
  BrowserShortcutId,
  BrowserShortcutSnapshotEntry,
  BrowserShortcutTriggerEvent,
} from '@shared/shortcuts/contracts'
import { rendererNativeBrowserShellTabsBridgeStore } from '@renderer/features/native-shell/native-browser-shell-tabs-bridge'
import {
  ensureKeybindingsSubscription,
  findWebsiteShortcutEntry,
  WEBSITE_KEYBINDING_EVENT,
  type WebsiteKeybindingEventDetail,
} from './keybindings-state'
import {
  rendererBrowserShortcutRegistry,
  type RendererBrowserShortcutRegistry,
} from './renderer-browser-shortcut-registry'
import {
  logShortcutDebug,
  shouldLogShortcutAcceleratorDebug,
  shouldLogShortcutDebug,
} from './shortcut-debug'

export const BROWSER_SHORTCUT_UNHANDLED_EVENT = 'browser-shell:shortcut:unhandled'
export type BrowserShortcutUnhandledEventDetail = BrowserShortcutTriggerEvent

const RADIUS_FIRST_WEBSITE_FALLBACK_DELAY_MS = 50
const RECENT_MAIN_SHORTCUT_DEDUP_MS = 250

export interface RendererBrowserShortcutTransportHost {
  isTargetCurrent?: (tabId: number | null) => boolean
  addWebsiteKeybindingListener: (
    listener: (detail: WebsiteKeybindingEventDetail) => void,
  ) => () => void
  confirmWebsiteConflict: (message: string) => boolean
  dispatchUnhandled: (event: BrowserShortcutTriggerEvent) => void
  now: () => number
  onBrowserShortcut: (
    listener: (event: BrowserShortcutTriggerEvent) => void,
  ) => () => void
  runBrowserShortcut: (id: BrowserShortcutId) => Promise<unknown>
  schedule: (callback: () => void, delayMs: number) => void
  setKeybindingConflictPolicy: (
    id: BrowserShortcutId,
    policy: 'radius-first' | 'website-first',
  ) => Promise<unknown>
}

export interface RendererBrowserShortcutKeybindings {
  ensureSubscription: () => void
  findWebsiteEntry: (accelerator: string, defaultPrevented: boolean) => BrowserShortcutSnapshotEntry | null
}

/**
 * Window-lifetime shortcut transport.
 *
 * The IPC listener and website-keybinding arbitration start before React and
 * resolve handlers from the framework-independent registry. React hooks are
 * temporary registration adapters; they no longer own transport lifetime.
 */
export class RendererBrowserShortcutTransport {
  private readonly recentMainShortcutAt: Partial<Record<BrowserShortcutId, number>> = {}
  private releases: Array<() => void> = []

  constructor(
    private readonly registry: Pick<RendererBrowserShortcutRegistry, 'resolve'>,
    private readonly host: RendererBrowserShortcutTransportHost,
    private readonly keybindings: RendererBrowserShortcutKeybindings,
  ) {}

  start(): void {
    if (this.releases.length > 0) return
    this.keybindings.ensureSubscription()
    this.releases = [
      this.host.onBrowserShortcut(this.handleBrowserShortcut),
      this.host.addWebsiteKeybindingListener(this.handleWebsiteKeybinding),
    ]
  }

  dispose(): void {
    for (const release of this.releases.splice(0)) release()
    for (const id of Object.keys(this.recentMainShortcutAt) as BrowserShortcutId[]) {
      delete this.recentMainShortcutAt[id]
    }
  }

  private readonly handleBrowserShortcut = (
    event: BrowserShortcutTriggerEvent,
  ): void => {
    if (event.handledByMain) {
      this.recentMainShortcutAt[event.id] = this.host.now()
      return
    }
    if (event.targetTabId !== undefined && this.host.isTargetCurrent?.(event.targetTabId) === false) return
    const resolution = this.registry.resolve(event.id)
    if (shouldLogShortcutDebug(event.id)) {
      logShortcutDebug('transport.shortcut.received', {
        id: event.id,
        handlerPriority: resolution?.priority ?? null,
        hasHandler: Boolean(resolution),
      })
    }
    if (!resolution) {
      this.host.dispatchUnhandled(event)
      return
    }
    this.recentMainShortcutAt[event.id] = this.host.now()
    this.invoke(event.id, resolution.handler, 'transport.shortcut')
  }

  private readonly handleWebsiteKeybinding = (
    detail: WebsiteKeybindingEventDetail,
  ): void => {
    if (!detail?.accelerator) return
    const entry = this.keybindings.findWebsiteEntry(detail.accelerator, detail.defaultPrevented)
    const resolution = entry?.target === 'main'
      ? null
      : entry
        ? this.registry.resolve(entry.id)
        : undefined
    if (
      shouldLogShortcutDebug(entry?.id)
      || shouldLogShortcutAcceleratorDebug(detail.accelerator)
    ) {
      logShortcutDebug('transport.website-keybinding', {
        accelerator: detail.accelerator,
        defaultPrevented: detail.defaultPrevented,
        entryId: entry?.id ?? null,
        conflictPolicy: entry?.conflictPolicy ?? null,
      })
    }
    if (!entry) return

    const action = entry.target === 'main'
      ? () => {
          void this.host.runBrowserShortcut(entry.id).catch((error) => {
            console.error(
              `[browser-shortcuts] main fallback for "${entry.id}" failed`,
              error,
            )
          })
        }
      : resolution?.handler
    if (!action) return

    const invoke = () => {
      this.invoke(
        entry.id,
        action,
        'transport.website-keybinding',
        detail.accelerator,
      )
    }

    if (entry.conflictPolicy === 'radius-first') {
      this.host.schedule(() => {
        const recentAt = this.recentMainShortcutAt[entry.id] ?? -Infinity
        const elapsedMs = this.host.now() - recentAt
        if (elapsedMs >= 0 && elapsedMs < RECENT_MAIN_SHORTCUT_DEDUP_MS) {
          if (shouldLogShortcutDebug(entry.id)) {
            logShortcutDebug('transport.website-keybinding.skip-recent-main', {
              id: entry.id,
              accelerator: detail.accelerator,
              elapsedMs: Math.round(elapsedMs),
            })
          }
          return
        }
        invoke()
      }, RADIUS_FIRST_WEBSITE_FALLBACK_DELAY_MS)
      return
    }

    if (detail.defaultPrevented && entry.conflictPolicy === 'website-first') return

    if (detail.defaultPrevented && entry.conflictPolicy === 'prompt-after-website') {
      const shouldUseRadius = this.host.confirmWebsiteConflict(
        `This website used ${entry.display ?? 'this shortcut'} before Radius could run ${entry.label}.\n\nOK: Use Radius First from now on.\nCancel: Use Website First from now on.`,
      )
      void this.host.setKeybindingConflictPolicy(
        entry.id,
        shouldUseRadius ? 'radius-first' : 'website-first',
      )
      if (!shouldUseRadius) return
    }

    invoke()
  }

  private invoke(
    id: BrowserShortcutId,
    handler: () => void,
    stage: string,
    accelerator?: string,
  ): void {
    try {
      if (shouldLogShortcutDebug(id)) {
        logShortcutDebug(`${stage}.invoke`, { id, accelerator })
      }
      handler()
      if (shouldLogShortcutDebug(id)) {
        logShortcutDebug(`${stage}.done`, { id, accelerator })
      }
    } catch (error) {
      if (shouldLogShortcutDebug(id)) {
        logShortcutDebug(`${stage}.error`, {
          id,
          accelerator,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      console.error(`[browser-shortcuts] handler for "${id}" threw`, error)
    }
  }
}

function createWindowRendererBrowserShortcutTransportHost():
RendererBrowserShortcutTransportHost {
  return {
    isTargetCurrent: tabId => rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot().activeTabId === tabId,
    addWebsiteKeybindingListener: (listener) => {
      const handler = (event: Event) => {
        listener((event as CustomEvent<WebsiteKeybindingEventDetail>).detail)
      }
      window.addEventListener(WEBSITE_KEYBINDING_EVENT, handler)
      return () => window.removeEventListener(WEBSITE_KEYBINDING_EVENT, handler)
    },
    confirmWebsiteConflict: (message) => window.confirm(message),
    dispatchUnhandled: (event) => {
      window.dispatchEvent(new CustomEvent<BrowserShortcutUnhandledEventDetail>(
        BROWSER_SHORTCUT_UNHANDLED_EVENT,
        { detail: event },
      ))
    },
    now: () => window.performance.now(),
    onBrowserShortcut: (listener) => window.browserShell.onBrowserShortcut(listener),
    runBrowserShortcut: (id) => (
      window.browserShell.runBrowserShortcut(id, { source: 'keyboard' })
    ),
    schedule: (callback, delayMs) => {
      window.setTimeout(callback, delayMs)
    },
    setKeybindingConflictPolicy: (id, policy) => (
      window.browserShell.setKeybindingConflictPolicy(id, policy)
    ),
  }
}

let windowRendererBrowserShortcutTransport: RendererBrowserShortcutTransport | null = null

export function getWindowRendererBrowserShortcutTransport():
RendererBrowserShortcutTransport {
  windowRendererBrowserShortcutTransport ??= new RendererBrowserShortcutTransport(
    rendererBrowserShortcutRegistry,
    createWindowRendererBrowserShortcutTransportHost(),
    {
      ensureSubscription: ensureKeybindingsSubscription,
      findWebsiteEntry: findWebsiteShortcutEntry,
    },
  )
  return windowRendererBrowserShortcutTransport
}

export function ensureWindowRendererBrowserShortcutTransport(): void {
  getWindowRendererBrowserShortcutTransport().start()
}
