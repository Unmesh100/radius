import type { RendererNativeBrowserShellModeSnapshot } from './native-browser-shell-mode'
import type { RendererWindowContextSnapshot } from './renderer-window-context-store'
import type { RendererTabLayoutPreferenceSnapshot } from '@renderer/features/tabs/state/renderer-tab-layout-preference-store'

interface ReadableStore<T> {
  getSnapshot: () => T
  subscribe: (listener: () => void) => () => void
}

export interface RendererWindowTrafficLightHost {
  setVisible: (visible: boolean) => Promise<boolean>
  reportError?: (error: unknown) => void
}

/**
 * Keeps Electron's legacy traffic lights coherent while React fallback chrome
 * is active. AppKit owns them in native mode, so this controller deliberately
 * releases presentation authority whenever the native shell is selected.
 */
export class RendererWindowTrafficLightController {
  private lastVisible: boolean | null = null
  private readonly unsubscribers: Array<() => void>

  constructor(
    private readonly host: RendererWindowTrafficLightHost,
    private readonly windowContext: ReadableStore<RendererWindowContextSnapshot>,
    private readonly mode: ReadableStore<RendererNativeBrowserShellModeSnapshot>,
    private readonly tabLayout: ReadableStore<RendererTabLayoutPreferenceSnapshot>,
  ) {
    this.unsubscribers = [windowContext, mode, tabLayout].map((store) => (
      store.subscribe(this.reconcile)
    ))
    this.reconcile()
  }

  dispose(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe()
  }

  private readonly reconcile = (): void => {
    if (this.mode.getSnapshot().mode === 'native') {
      this.lastVisible = null
      return
    }
    const context = this.windowContext.getSnapshot().context
    const visible = context.mode !== 'pwa'
      && !(context.mode === 'browser' && this.tabLayout.getSnapshot().layout === 'sidebar')
    if (visible === this.lastVisible) return
    this.lastVisible = visible
    void this.host.setVisible(visible).catch((error) => {
      this.host.reportError?.(error)
    })
  }
}
