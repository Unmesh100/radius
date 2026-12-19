import type {
  NativeSettingsAction,
  NativeSettingsActionReply,
  NativeSettingsSnapshot,
  SettingsWindowRefreshBehavior,
  SettingsWindowPresenter,
  SettingsWindowShowOptions,
} from '@shared/settings/contracts'

import type { MacNativeSettingsBridge } from './native-settings-bridge'
import { buildNativeSettingsSnapshot } from './settings-snapshot-builder'
import { getBrowserShellUpdateState } from '@main/lib/updates/update-controller'
import type { BrowserShellUpdateState } from '@shared/updates/contracts'
import { withNativeSettingsUpdateState } from '@shared/updates/native-update-presentation'

// Snapshot errors can quote config file locations (for example an invalid
// harness config.toml). Never write local file paths into logs.
export function describeSettingsError(error: unknown): string {
  // Duck-typed: errors may come from another realm (workers, vm sandboxes).
  const isErrorLike = typeof error === 'object' && error !== null && 'message' in error
  const name = isErrorLike && 'name' in error ? String(error.name) : typeof error
  const message = isErrorLike ? String(error.message) : String(error)
  const redacted = message.replace(/(?<![\w.])(?:[A-Za-z]:[\\/]|~\/|\/)[^\s'"`,;)]+/g, '<path>')
  return `${name}: ${redacted}`
}

export class MacNativeSettingsPresenter implements SettingsWindowPresenter {
  private latestOptions: SettingsWindowShowOptions | undefined
  private snapshotGeneration = 0
  private presentationGeneration = 0
  private latestSnapshot: NativeSettingsSnapshot | undefined
  private pendingCachedRefreshGeneration: number | undefined
  private opening: Promise<void> | undefined

  constructor(
    private readonly deps: {
      bridge: MacNativeSettingsBridge
      onBridgeUnavailable?: () => void
      onAction?: (action: NativeSettingsAction) => NativeSettingsActionReply | void
      onClose?: () => void
    },
  ) {}

  show(options?: SettingsWindowShowOptions): null {
    const opening = this.showAsync(options)
    this.opening = opening
    void opening.finally(() => {
      if (this.opening === opening) this.opening = undefined
    })
    return null
  }

  focus(): void {
    if (!this.deps.bridge.focusWindow()) {
      this.deps.onBridgeUnavailable?.()
    }
  }

  close(): void {
    this.invalidatePendingSnapshots()
    this.deps.bridge.closeWindow()
  }

  private invalidatePendingSnapshots(): void {
    ++this.snapshotGeneration
    ++this.presentationGeneration
    this.pendingCachedRefreshGeneration = undefined
    this.latestSnapshot = undefined
  }

  refreshUpdateState(state: BrowserShellUpdateState, showUpToDateToast = false): void {
    if (!this.latestSnapshot) return
    this.latestSnapshot = withNativeSettingsUpdateState(this.latestSnapshot, state)
    this.deps.bridge.updateWindow(showUpToDateToast
      ? { ...this.latestSnapshot, showUpToDateToast }
      : this.latestSnapshot)
  }

  /** Like `refresh`, for a caller that must know the window has the new state. */
  refreshNow(options?: SettingsWindowShowOptions, behavior?: SettingsWindowRefreshBehavior): Promise<void> {
    return this.refreshAsync(options, behavior)
  }

  refresh(options?: SettingsWindowShowOptions, behavior?: SettingsWindowRefreshBehavior): null {
    void this.refreshAsync(options, behavior)
    return null
  }

  private async showAsync(options?: SettingsWindowShowOptions): Promise<void> {
    this.latestOptions = options
    ++this.presentationGeneration
    const generation = ++this.snapshotGeneration
    try {
      const snapshot = await this.buildSnapshot(this.latestOptions, { harnessAuthMode: 'cached' })
      // Closing/quitting or a newer open while the first snapshot is pending
      // must not resurrect an obsolete native window.
      if (generation !== this.snapshotGeneration) return
      const opened = this.deps.bridge.showWindow(snapshot, {
        onAction: this.deps.onAction,
        onClose: () => {
          this.invalidatePendingSnapshots()
          this.deps.onClose?.()
        },
      })
      this.latestSnapshot = snapshot
      if (!opened) {
        this.deps.onBridgeUnavailable?.()
        return
      }
      void this.refreshHarnessAuthAfterUpdate(this.latestOptions, generation)
    } catch (error) {
      if (generation !== this.snapshotGeneration) return
      console.warn('[settings] Failed to open the native settings window:', describeSettingsError(error))
      this.deps.onBridgeUnavailable?.()
    }
  }

  private async refreshAsync(
    options?: SettingsWindowShowOptions,
    behavior?: SettingsWindowRefreshBehavior,
  ): Promise<void> {
    if (this.opening) {
      const openingGeneration = this.presentationGeneration
      await this.opening
      // A refresh received during first-use must wait for the window, but a
      // close/newer request while waiting invalidates it just like a snapshot.
      if (openingGeneration !== this.presentationGeneration || !this.latestSnapshot) return
    }
    this.latestOptions = options ? { ...this.latestOptions, ...options } : this.latestOptions
    const generation = ++this.snapshotGeneration
    // Direct full refreshes bypass the router's coalescing timer. Until a local
    // snapshot is delivered, keep the NEWEST request cached-first too; never
    // publish an obsolete generation to work around a slow auth probe.
    const harnessAuthMode = behavior?.harnessAuthMode === 'cached' || this.pendingCachedRefreshGeneration !== undefined
      ? 'cached' : behavior?.harnessAuthMode
    if (harnessAuthMode === 'cached') this.pendingCachedRefreshGeneration = generation
    try {
      const snapshot = await this.buildSnapshot(
        this.latestOptions,
        harnessAuthMode ? { harnessAuthMode } : undefined,
      )
      if (generation !== this.snapshotGeneration) return
      this.latestSnapshot = snapshot
      if (!this.deps.bridge.updateWindow(snapshot)) {
        throw new Error('Native settings bridge was unable to refresh the macOS settings window')
      }
      if (generation !== this.snapshotGeneration) return
      if (this.pendingCachedRefreshGeneration === generation) this.pendingCachedRefreshGeneration = undefined
      if (behavior?.preserveFocus && !this.deps.bridge.focusWindow()) {
        throw new Error('Native settings bridge was unable to refocus the macOS settings window')
      }
      if (harnessAuthMode === 'cached') {
        void this.refreshHarnessAuthAfterUpdate(this.latestOptions, generation)
      }
    } catch (error) {
      // An obsolete/closed request failing must not tear down the newer presenter.
      if (this.pendingCachedRefreshGeneration === generation) this.pendingCachedRefreshGeneration = undefined
      if (generation === this.snapshotGeneration) {
        console.warn('[settings] Failed to refresh the native settings window:', describeSettingsError(error))
        this.deps.onBridgeUnavailable?.()
      }
    } finally {
      if (this.pendingCachedRefreshGeneration === generation) this.pendingCachedRefreshGeneration = undefined
    }
  }

  private async buildSnapshot(
    options?: SettingsWindowShowOptions,
    buildOptions?: { harnessAuthMode?: 'cached' | 'refresh' },
  ): Promise<NativeSettingsSnapshot> {
    const snapshot = await buildNativeSettingsSnapshot(options, buildOptions)
    // Auth probes may finish after an update check/download. Never publish
    // the stale updater state captured when that full snapshot started.
    return withNativeSettingsUpdateState(snapshot, getBrowserShellUpdateState())
  }

  private async refreshHarnessAuthAfterUpdate(
    options: SettingsWindowShowOptions | undefined,
    generation: number,
  ): Promise<void> {
    try {
      const snapshot = await this.buildSnapshot(options, { harnessAuthMode: 'refresh' })
      if (generation !== this.snapshotGeneration) return
      this.latestSnapshot = snapshot
      // The window is already visible. If it was closed while auth probes were
      // running, updateWindow simply returns false and no fallback is needed.
      this.deps.bridge.updateWindow(snapshot)
    } catch (error) {
      console.warn('[settings-presenter] deferred harness auth refresh failed', error)
    }
  }
}
