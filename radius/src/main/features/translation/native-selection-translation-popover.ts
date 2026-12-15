import { randomUUID } from 'node:crypto'
import { screen, type BrowserWindow, type WebContents } from 'electron'
import { loadNativeModule } from '@main/lib/native/load-native-module'
import { activeProfileSpaceWindow, onProfileSpaceDeactivated, profileSpaceHost } from '@main/features/profiles/window-manager/profile-space-presentation'
import { getNativeBrowserShellDialogPresentation, subscribeNativeBrowserShellPresentation } from '@main/features/native-shell/native-browser-shell'
import type { TranslationShowOfferRequest, TranslationShowOfferResponse } from '@shared/translation/contracts'
import { selectionTranslationResultOptions } from './selection-translation-dialog'
import { captureSelectionScript, clearSelectionScript, selectionAnchor, type TranslationRect } from './selection-translation-anchor'

type PopoverModule = {
  showSelectionTranslationPopover(id: string, handle: Buffer, payload: string, onAction: (action: string) => void): boolean
  updateSelectionTranslationPopover(id: string, payload: string): boolean
  hideSelectionTranslationPopover(id: string): boolean
}
type ActivePopover = {
  close(): void
  result(payload: unknown): void
}
const active = new Map<number, ActivePopover>()

export async function showSelectionTranslationPopover(parent: BrowserWindow, request: TranslationShowOfferRequest): Promise<TranslationShowOfferResponse> {
  const dismiss = { action: 'dismiss' } as const
  const ownerTabId = request.ownerTabId
  if (parent.isDestroyed() || activeProfileSpaceWindow(parent) !== parent ||
      typeof ownerTabId !== 'number' || !Number.isSafeInteger(ownerTabId) || ownerTabId <= 0 ||
      typeof request.requestId !== 'string' || !/^[\w-]{1,80}$/.test(request.requestId) ||
      typeof request.selectedText !== 'string' || !request.selectedText || request.selectedText.length > 16000 ||
      typeof request.suggestedTarget !== 'string' || !/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(request.suggestedTarget) ||
      request.suggestedTarget.length > 35) return dismiss
  const module = loadNativeModule<PopoverModule>('macos-worktree-delete-dialog', 'worktree_delete_dialog_bridge.node')
  if (!module?.showSelectionTranslationPopover) throw new Error('Native selected-text translation popover is unavailable')
  // Renderer handle IDs are not Electron WebContents IDs. Resolve inside the
  // requesting window's native tab model; never accept arbitrary global IDs.
  const tab = parent.getBrowserTabs().find(tab => (tab as typeof tab & { webContentsHandleId?: number }).webContentsHandleId === request.ownerTabId)
  const target: WebContents | null | undefined = tab?.webContents
  if (!target || target.isDestroyed()) return dismiss
  const host = profileSpaceHost(parent)
  if (host.isDestroyed()) return dismiss
  const sender = parent.webContents
  const readPresentation = () => getNativeBrowserShellDialogPresentation(sender, ownerTabId)
  const presentation = readPresentation()
  const viewport = presentation?.pageViewportBounds
  if (!viewport || !presentation.keyboardActive) return dismiss
  active.get(parent.id)?.close()
  const id = `selection-translation-${randomUUID()}`
  const frame = target.focusedFrame ?? target.mainFrame
  let closed = false
  let accepted = false
  let resolveOffer: (response: TranslationShowOfferResponse) => void = () => {}
  const offer = new Promise<TranslationShowOfferResponse>(resolve => { resolveOffer = resolve })
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopSpace = () => {}
  let stopPresentation = () => {}
  const clearHighlight = () => {
    if (!target.isDestroyed() && !frame.detached) void frame.executeJavaScript(clearSelectionScript(id)).catch(() => {})
  }
  const close = () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    stopSpace(); stopPresentation()
    parent.removeListener('closed', close); host.removeListener('closed', close)
    host.removeListener('resize', close)
    target.removeListener('did-start-navigation', close)
    target.removeListener('destroyed', close); target.removeListener('render-process-gone', close)
    sender.removeListener('destroyed', close)
    if (active.get(parent.id) === state) active.delete(parent.id)
    module.hideSelectionTranslationPopover(id)
    clearHighlight()
    resolveOffer(dismiss)
  }
  const state: ActivePopover = { close, result: payload => {
    if (closed || !accepted || !payload || typeof payload !== 'object') return
    const result = payload as Record<string, unknown>
    if (result.requestId !== request.requestId || result.ownerTabId !== request.ownerTabId ||
        result.targetLanguage !== request.suggestedTarget) return
    const options = selectionTranslationResultOptions(payload)
    if (!options) return
    clearTimeout(timer)
    if (!module.updateSelectionTranslationPopover(id, JSON.stringify({ title: options.message, text: options.detail }))) close()
  } }
  active.set(parent.id, state)
  stopSpace = onProfileSpaceDeactivated(parent, close)
  stopPresentation = subscribeNativeBrowserShellPresentation(sender, () => {
    const current = readPresentation()
    // Close instead of leaving an arrow pointing at stale split geometry.
    if (!current?.keyboardActive || JSON.stringify(current.pageViewportBounds) !== JSON.stringify(viewport)) close()
  })
  parent.once('closed', close)
  if (host !== parent) host.once('closed', close)
  host.once('resize', close)
  target.once('did-start-navigation', close); target.once('destroyed', close)
  target.once('render-process-gone', close); sender.once('destroyed', close)
  timer = setTimeout(close, 25000) // The native prompt itself expires at 30 seconds.
  try {
    const capture = frame.executeJavaScript(captureSelectionScript(id, request.selectedText)).then(value => {
      // A hung page may evaluate after cancellation; don't leave that late
      // highlight behind, or keep the renderer's IPC request pending forever.
      if (closed) clearHighlight()
      return value as { highlighted?: boolean; rect?: TranslationRect } | null
    })
    const measured = await Promise.race([capture, offer.then(() => null)])
    if (closed) { clearHighlight(); return dismiss }
    if (!measured?.highlighted) { close(); return dismiss }
    let anchor = selectionAnchor(viewport, measured.rect, target.getZoomFactor())
    if (!anchor && !measured.rect) {
      // A cross-origin iframe cannot expose its parent's DOM geometry. Keep
      // its real selection highlighted and anchor at the context-menu point,
      // but only when that point is inside this page's native viewport.
      const pointer = screen.getCursorScreenPoint()
      const bounds = host.getContentBounds()
      const x = pointer.x - bounds.x, y = pointer.y - bounds.y
      if (x >= viewport.x && y >= viewport.y && x < viewport.x + viewport.width && y < viewport.y + viewport.height) anchor = { x, y, width: 1, height: 1 }
    }
    if (!anchor) { close(); return dismiss }
    const shown = module.showSelectionTranslationPopover(id, host.getNativeWindowHandle(), JSON.stringify({
      anchor, title: 'Translating selected text…',
      text: `${request.selectedText.slice(0, 2000)}\n\nWaiting for the translation service…`,
    }), close)
    if (!shown) { close(); throw new Error('Native selected-text translation popover could not be presented') }
    // Choosing Translate in the native context menu is already the explicit
    // request. Start once the anchored surface is ready, without a second
    // confirmation or any full-page/site policy change.
    if (!closed) {
      accepted = true
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!closed) module.updateSelectionTranslationPopover(id, JSON.stringify({ title: 'Translation unavailable', text: 'The translation service did not respond. Reload the page before retrying.' }))
      }, 30000)
      resolveOffer({ action: 'translate', targetLanguage: request.suggestedTarget })
    }
  } catch (error) { close(); throw error }
  return offer
}

export function updateSelectionTranslationPopover(parent: BrowserWindow, payload: unknown): void {
  if (!parent.isDestroyed()) active.get(parent.id)?.result(payload)
}
