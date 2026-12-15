import type { TabLayoutPreference } from '@shared/settings/contracts'

export interface RendererTabLayoutPreferenceSnapshot {
  layout: TabLayoutPreference
  sidebarOnRight: boolean
  ready: boolean
  revision: number
}

export interface RendererTabLayoutPreferenceHost {
  getSettingsPreferences: () => Promise<Record<string, unknown>>
  onSettingsPreferencesUpdated: (
    listener: (preferences: Record<string, unknown>) => void,
  ) => () => void
}

const DEFAULT_TAB_LAYOUT: TabLayoutPreference = 'sidebar'

export function parseRendererTabLayoutPreference(_value: unknown): TabLayoutPreference {
  return 'sidebar'
}

/** Renderer-window owner of the persisted tab-layout preference. */
export class RendererTabLayoutPreferenceStore {
  private initialized = false
  private unsubscribeHost: (() => void) | null = null
  private snapshot: RendererTabLayoutPreferenceSnapshot = {
    layout: DEFAULT_TAB_LAYOUT,
    sidebarOnRight: false,
    ready: false,
    revision: 0,
  }
  private readonly listeners = new Set<() => void>()

  readonly getSnapshot = (): RendererTabLayoutPreferenceSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  initialize(host: RendererTabLayoutPreferenceHost): void {
    if (this.initialized) return
    this.initialized = true
    this.unsubscribeHost = host.onSettingsPreferencesUpdated((preferences) => {
      this.resolve(preferences?.tabLayout, preferences?.sidebarOnRight === true)
    })
    const revision = this.snapshot.revision
    void host.getSettingsPreferences()
      .then((preferences) => {
        if (this.snapshot.revision === revision) this.resolve(preferences?.tabLayout, preferences?.sidebarOnRight === true)
      })
      .catch(() => { if (this.snapshot.revision === revision) this.resolve(DEFAULT_TAB_LAYOUT) })
  }

  dispose(): void {
    this.unsubscribeHost?.()
    this.unsubscribeHost = null
    this.initialized = false
  }

  resolve(value: unknown, sidebarOnRight = false): boolean {
    const layout = parseRendererTabLayoutPreference(value)
    if (this.snapshot.ready && this.snapshot.layout === layout && this.snapshot.sidebarOnRight === sidebarOnRight) return false
    this.snapshot = {
      layout,
      sidebarOnRight,
      ready: true,
      revision: this.snapshot.revision + 1,
    }
    for (const listener of this.listeners) listener()
    return true
  }
}

export const rendererTabLayoutPreferenceStore = new RendererTabLayoutPreferenceStore()
