import { app, BrowserWindow, ipcMain } from 'electron'

import { getNativePasswordSavePromptBridge } from '@main/features/passwords/native-password-save-prompt-bridge'
import { getNativeBrowserShellBridge } from '@main/features/native-shell/native-browser-shell-bridge'
import { getNativeBrowserShellIdForWebContents } from '@main/features/native-shell/native-browser-shell'
import {
  activeProfileSpaceWindow,
  onProfileSpaceDeactivated,
  profileSpaceHost,
} from '@main/features/profiles/window-manager/profile-space-presentation'
import {
  PASSWORD_SAVE_PROMPT_HIDE_CHANNEL,
  PASSWORD_SAVE_PROMPT_IS_NATIVE_AVAILABLE_CHANNEL,
  PASSWORD_SAVE_PROMPT_OWNER_DEPARTURE_EVENT,
  PASSWORD_SAVE_PROMPT_SHOW_CHANNEL,
  type PasswordSavePromptDecision,
  type PasswordSavePromptHideRequest,
  type PasswordSavePromptShowRequest,
} from '@shared/password-save-prompt/contracts'

interface ActivePasswordSavePrompt {
  promptId: string
  dismiss: () => void
}

function normalizeRect(rect: PasswordSavePromptShowRequest['overlayRect'] | undefined) {
  return {
    x: Math.max(0, Number(rect?.x) || 0),
    y: Math.max(0, Number(rect?.y) || 0),
    width: Math.max(1, Number(rect?.width) || 1),
    height: Math.max(1, Number(rect?.height) || 1),
  }
}

export function registerPasswordSavePromptHandlers(): void {
  const legacyBridge = getNativePasswordSavePromptBridge()
  const nativeShellBridge = getNativeBrowserShellBridge()
  const allowLegacyPresenter = process.env.RADIUS_NATIVE_PASSWORD_SAVE_FALLBACK !== '0'
  const activePrompts = new Map<string, ActivePasswordSavePrompt>()
  const activePromptBySender = new Map<number, string>()

  const dismissPrompt = (promptId: string): void => {
    activePrompts.get(promptId)?.dismiss()
  }

  const dismissSenderPrompt = (senderId: number): void => {
    const promptId = activePromptBySender.get(senderId)
    if (promptId) dismissPrompt(promptId)
  }

  const dismissAllPrompts = (): void => {
    for (const promptId of Array.from(activePrompts.keys())) {
      dismissPrompt(promptId)
    }
  }

  app.on('before-quit', dismissAllPrompts)
  app.on('will-quit', dismissAllPrompts)

  // Observe before renderer requests, including time spent awaiting availability.
  // Only native owner-window departure counts; host/guest DOM blur does not.
  const observeOwner = (window: BrowserWindow): void => {
    const notifyDeparture = (): void => {
      if (!window.webContents.isDestroyed()) {
        window.webContents.send(PASSWORD_SAVE_PROMPT_OWNER_DEPARTURE_EVENT)
      }
    }
    window.on('blur', notifyDeparture)
    window.on('hide', notifyDeparture)
    window.on('minimize', notifyDeparture)
    window.on('close', notifyDeparture)
    window.once('closed', () => {
      window.removeListener('blur', notifyDeparture)
      window.removeListener('hide', notifyDeparture)
      window.removeListener('minimize', notifyDeparture)
      window.removeListener('close', notifyDeparture)
    })
  }
  app.on('browser-window-created', (_event, window) => observeOwner(window))
  for (const window of BrowserWindow.getAllWindows()) observeOwner(window)

  ipcMain.handle(PASSWORD_SAVE_PROMPT_IS_NATIVE_AVAILABLE_CHANNEL, (): boolean => {
    return nativeShellBridge.isPasswordSavePromptAvailable()
      || (allowLegacyPresenter && legacyBridge.isAvailable())
  })

  ipcMain.handle(
    PASSWORD_SAVE_PROMPT_HIDE_CHANNEL,
    (event, request: PasswordSavePromptHideRequest): boolean => {
      const promptId =
        typeof request?.promptId === 'string' && request.promptId.length > 0
          ? request.promptId
          : activePromptBySender.get(event.sender.id)
      if (promptId) dismissPrompt(promptId)
      return true
    },
  )

  ipcMain.handle(
    PASSWORD_SAVE_PROMPT_SHOW_CHANNEL,
    async (
      event,
      request: PasswordSavePromptShowRequest,
    ): Promise<PasswordSavePromptDecision> => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (
        !sourceWindow
        || sourceWindow.isDestroyed()
        || activeProfileSpaceWindow(sourceWindow) !== sourceWindow
      ) return 'dismiss'
      // In a hosted Space the source window is a hidden backing window; the
      // prompt belongs to the visible presentation host the user is looking at.
      const presentationWindow = profileSpaceHost(sourceWindow)
      if (
        presentationWindow.isDestroyed()
        || !presentationWindow.isFocused()
        || !presentationWindow.isVisible()
        || presentationWindow.isMinimized()
      ) return 'dismiss'

      const sender = event.sender
      const senderId = sender.id
      const nativeShellId = getNativeBrowserShellIdForWebContents(sender)
      const useSwiftPresenter = Boolean(
        process.env.RADIUS_SWIFT_PASSWORD_SAVE_PROMPT !== '0'
        && nativeShellId
        && nativeShellBridge.isPasswordSavePromptAvailable(),
      )
      if (
        !useSwiftPresenter
        && (!allowLegacyPresenter || !legacyBridge.isAvailable())
      ) return 'dismiss'
      const promptId =
        typeof request?.promptId === 'string' && request.promptId.length > 0
          ? request.promptId
          : `password-save:${senderId}`

      try {
        dismissSenderPrompt(senderId)

        return await new Promise<PasswordSavePromptDecision>((resolve) => {
          let settled = false
          let dismiss: () => void = () => {}
          let hidePresenter: () => boolean = () => false
          let stopTrackingDeactivation: () => void = () => {}
          const trackedListeners: Array<[BrowserWindow, Parameters<BrowserWindow['removeListener']>[0]]> = []

          const cleanup = (): void => {
            sender.removeListener('destroyed', dismiss)
            for (const [window, event] of trackedListeners) {
              window.removeListener(event, dismiss)
            }
            trackedListeners.length = 0
            stopTrackingDeactivation()
            activePrompts.delete(promptId)
            if (activePromptBySender.get(senderId) === promptId) {
              activePromptBySender.delete(senderId)
            }
          }

          const settle = (decision: PasswordSavePromptDecision): void => {
            if (settled) return
            settled = true
            cleanup()
            resolve(decision)
          }

          dismiss = (): void => {
            if (settled) return
            // Hiding is terminal, including temporary owner departure. Resolve
            // before native teardown so reentrant/late callbacks cannot win.
            settle('dismiss')
            try {
              hidePresenter()
            } catch (error) {
              console.error('[browser-shell] password save prompt dismiss failed', error)
            }
          }

          activePrompts.set(promptId, { promptId, dismiss })
          activePromptBySender.set(senderId, promptId)

          const track = (
            window: BrowserWindow,
            event: Parameters<BrowserWindow['once']>[0],
          ): void => {
            window.once(event, dismiss)
            trackedListeners.push([window, event])
          }
          sender.once('destroyed', dismiss)
          track(sourceWindow, 'close')
          if (presentationWindow === sourceWindow) {
            track(sourceWindow, 'blur')
            track(sourceWindow, 'hide')
            track(sourceWindow, 'minimize')
          } else {
            track(presentationWindow, 'blur')
            track(presentationWindow, 'hide')
            track(presentationWindow, 'minimize')
            track(presentationWindow, 'close')
            track(presentationWindow, 'closed')
          }
          stopTrackingDeactivation = onProfileSpaceDeactivated(sourceWindow, dismiss)

          const payload: PasswordSavePromptShowRequest = {
            ...request,
            promptId,
            origin: String(request?.origin ?? ''),
            host: String(request?.host ?? ''),
            username: String(request?.username ?? ''),
            isUpdate: request?.isUpdate === true,
            overlayRect: normalizeRect(request?.overlayRect),
            appearance: request?.appearance === 'dark' ? 'dark' : 'light',
          }
          let decision: Promise<PasswordSavePromptDecision> | null = null
          if (useSwiftPresenter && nativeShellId) {
            decision = nativeShellBridge.showPasswordSavePrompt(
              nativeShellId,
              promptId,
              payload,
            )
            if (decision) {
              hidePresenter = () => nativeShellBridge.hidePasswordSavePrompt(
                nativeShellId,
                promptId,
              )
            }
          }
          if (!decision && allowLegacyPresenter && legacyBridge.isAvailable()) {
            decision = legacyBridge.showPasswordSavePrompt(
              promptId,
              presentationWindow.getNativeWindowHandle(),
              payload,
            )
            hidePresenter = () => legacyBridge.hidePasswordSavePrompt(promptId)
          }
          if (!decision) {
            settle('dismiss')
            return
          }
          void decision.then(settle, (error) => {
            console.error('[browser-shell] password save prompt bridge error', error)
            settle('dismiss')
          })
        })
      } catch (error) {
        console.error('[browser-shell] password save prompt bridge error', error)
        return 'dismiss'
      }
    },
  )
}
