import type { PwaWindowContext } from '@shared/pwa/contracts'
import { getWindowNativeBrowserShellApplicationBootstrap } from './native-browser-shell-application-bootstrap'
import {
  rendererNativeBrowserShellModeStore,
  type RendererNativeBrowserShellModeConfiguration,
  type RendererNativeBrowserShellModeStore,
} from './native-browser-shell-mode'
import {
  rendererWindowContextStore,
  type RendererWindowContextStore,
} from './renderer-window-context-store'
import {
  rendererWindowFullscreenStore,
  type RendererWindowFullscreenStore,
} from './renderer-window-fullscreen-store'
import {
  RendererWindowTrafficLightController,
} from './renderer-window-traffic-light-controller'
import {
  rendererTabLayoutPreferenceStore,
} from '@renderer/features/tabs/state/renderer-tab-layout-preference-store'
import { getWindowRendererOmniboxWindowController } from '@renderer/features/navigation/services/renderer-omnibox-window-controller'
import { getWindowRendererContentFullscreenController } from '@renderer/features/contentview/runtime/renderer-content-fullscreen-controller'
import { ensureWindowRendererBrowserShortcutTransport } from '@renderer/lib/shortcuts/renderer-browser-shortcut-transport'
import { ensureWindowRendererApplicationShortcutService } from '@renderer/lib/shortcuts/renderer-application-shortcut-service'

export type NativeBrowserShellRendererBootstrapConfiguration = Pick<
  RendererNativeBrowserShellModeConfiguration,
  | 'allowLegacyReactFallback'
  | 'nativeShellPreference'
  | 'nativeSplitControlPreference'
>

export interface NativeBrowserShellRendererBootstrapHost {
  getWindowFullscreenState: () => Promise<boolean>
  getWindowContext: () => Promise<PwaWindowContext>
  onWindowFullscreenChanged: (listener: (fullscreen: boolean) => void) => () => void
  platform: string
}

/**
 * Renderer-entry lifecycle owner for native-shell startup.
 *
 * This resolves the browser/PWA/popup window kind, configures native-shell
 * policy, and starts the framework-independent application controller before
 * the React root mounts. React consumes the resolved stores but does not own
 * native-shell startup or teardown.
 */
export class NativeBrowserShellRendererBootstrap {
  private initializePromise: Promise<PwaWindowContext> | null = null
  private observedFullscreenChange = false
  private unsubscribeFullscreen: (() => void) | null = null

  constructor(
    private readonly host: NativeBrowserShellRendererBootstrapHost,
    private readonly mode: Pick<RendererNativeBrowserShellModeStore, 'configure'>,
    private readonly windowContext: Pick<RendererWindowContextStore, 'resolve'>,
    private readonly windowFullscreen: Pick<RendererWindowFullscreenStore, 'setFullscreen'>,
    private readonly ensureApplicationBootstrap: () => void,
    private readonly initializeTabLayoutPreference: () => void = () => {},
    private readonly ensureTrafficLightController: () => void = () => {},
    private readonly ensureShortcutTransport: () => void = () => {},
    private readonly ensureApplicationShortcuts: () => void = () => {},
  ) {}

  initialize(
    configuration: NativeBrowserShellRendererBootstrapConfiguration = {},
  ): Promise<PwaWindowContext> {
    if (this.initializePromise) return this.initializePromise

    this.ensureShortcutTransport()
    this.ensureApplicationShortcuts()
    this.ensureApplicationBootstrap()
    this.initializeTabLayoutPreference()
    this.startFullscreenObservation()
    this.initializePromise = this.resolveWindowContext().then((context) => {
      this.mode.configure({
        ...configuration,
        isStandaloneWindow: context.mode !== 'browser',
        pagePopupWindow: context.mode === 'page-popup',
        platform: this.host.platform,
      })
      this.windowContext.resolve(context)
      this.ensureTrafficLightController()
      return context
    })
    return this.initializePromise
  }

  dispose(): void {
    this.unsubscribeFullscreen?.()
    this.unsubscribeFullscreen = null
  }

  private startFullscreenObservation(): void {
    if (this.unsubscribeFullscreen) return
    this.unsubscribeFullscreen = this.host.onWindowFullscreenChanged((fullscreen) => {
      this.observedFullscreenChange = true
      this.windowFullscreen.setFullscreen(fullscreen)
    })
    void this.host.getWindowFullscreenState()
      .then((fullscreen) => {
        if (!this.observedFullscreenChange) this.windowFullscreen.setFullscreen(fullscreen)
      })
      .catch(() => {})
  }

  private async resolveWindowContext(): Promise<PwaWindowContext> {
    try {
      return await this.host.getWindowContext()
    } catch {
      return { mode: 'browser' }
    }
  }
}

let windowNativeBrowserShellRendererBootstrap:
  NativeBrowserShellRendererBootstrap | null = null
let windowTrafficLightController: RendererWindowTrafficLightController | null = null

function ensureWindowTrafficLightController(): void {
  windowTrafficLightController ??= new RendererWindowTrafficLightController(
    {
      setVisible: (visible) => window.browserShell.setTrafficLightsVisible(visible),
      reportError: (error) => {
        console.warn('[browser-shell] failed to update traffic-light visibility', error)
      },
    },
    rendererWindowContextStore,
    rendererNativeBrowserShellModeStore,
    rendererTabLayoutPreferenceStore,
  )
}

export function getWindowNativeBrowserShellRendererBootstrap():
NativeBrowserShellRendererBootstrap {
  if (!windowNativeBrowserShellRendererBootstrap) {
    windowNativeBrowserShellRendererBootstrap = new NativeBrowserShellRendererBootstrap(
      {
        getWindowFullscreenState: () => window.browserShell.getWindowFullscreenState(),
        getWindowContext: () => window.browserShell.getPwaWindowContext(),
        onWindowFullscreenChanged: (listener) => (
          window.browserShell.onWindowFullscreenChanged(listener)
        ),
        platform: window.browserShell.platform.os,
      },
      rendererNativeBrowserShellModeStore,
      rendererWindowContextStore,
      rendererWindowFullscreenStore,
      () => {
        getWindowRendererContentFullscreenController()
        getWindowRendererOmniboxWindowController()
        getWindowNativeBrowserShellApplicationBootstrap()
      },
      () => {
        rendererTabLayoutPreferenceStore.initialize({
          getSettingsPreferences: () => window.browserShell.getSettingsPreferences(),
          onSettingsPreferencesUpdated: (listener) => (
            window.browserShell.onSettingsPreferencesUpdated(listener)
          ),
        })
      },
      ensureWindowTrafficLightController,
      ensureWindowRendererBrowserShortcutTransport,
      ensureWindowRendererApplicationShortcutService,
    )
  }
  return windowNativeBrowserShellRendererBootstrap
}

export function initializeWindowNativeBrowserShellRenderer(
  configuration: NativeBrowserShellRendererBootstrapConfiguration = {},
): Promise<PwaWindowContext> {
  return getWindowNativeBrowserShellRendererBootstrap().initialize(configuration)
}
