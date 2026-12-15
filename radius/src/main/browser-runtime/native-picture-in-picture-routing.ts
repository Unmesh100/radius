import { app, webContents, type BrowserWindow, type WebContents } from 'electron'
import type { EventEmitter } from 'node:events'
import { onWindowClosed } from './window-lifetime'
import { PictureInPictureReturnHandler, type PictureInPictureReturnRequest } from './picture-in-picture-return'

type NativeWindow = BrowserWindow & { hasBrowserTab(tabId: number): boolean }
type Capture = (tabId: number) => PictureInPictureReturnRequest | null
type Owner = { capture: Capture; invalidations: Set<() => void> }
const owners = new Map<NativeWindow, Owner>()
const observed = new WeakSet<WebContents>()
let installed = false

function observe(contents: WebContents): void {
  if (observed.has(contents) || contents.isDestroyed()) return
  observed.add(contents)
  const handler = new PictureInPictureReturnHandler({
    id: contents.id,
    isDestroyed: () => contents.isDestroyed(),
    capture: () => {
      for (const [window, owner] of owners) {
        if (window.isDestroyed() || !window.hasBrowserTab(contents.id)) continue
        const request = owner.capture(contents.id)
        const isCurrent = () => owners.get(window) === owner && !window.isDestroyed()
          && window.hasBrowserTab(contents.id) && Boolean(request?.isCurrent())
        return request && {
          ...request,
          isCurrent,
          observeInvalidation: changed => {
            owner.invalidations.add(changed)
            window.on('browser-tab-model-changed', changed)
            window.on('closed', changed)
            const off = request.observeInvalidation?.(changed)
            let observing = true
            return () => {
              if (!observing) return
              observing = false
              owner.invalidations.delete(changed)
              window.removeListener('browser-tab-model-changed', changed)
              window.removeListener('closed', changed)
              off?.()
            }
          },
        }
      }
      return null
    },
    report: error => console.error('[picture-in-picture] Could not return to source Space', error),
  })
  const events: EventEmitter = contents
  const clicked = (_event: unknown, details: unknown) => handler.handle(details)
  events.on('picture-in-picture-button-click', clicked)
  contents.once('destroyed', () => {
    handler.dispose()
    events.removeListener('picture-in-picture-button-click', clicked)
  })
}

/** Main-process native events only; no renderer IPC can request a Space switch. */
export function registerNativePictureInPictureRouting(window: NativeWindow, capture: Capture): () => void {
  if (!installed) {
    installed = true
    app.on('web-contents-created', (_event, contents) => observe(contents))
    for (const contents of webContents.getAllWebContents()) observe(contents)
  }
  const previous = owners.get(window)
  const owner: Owner = { capture, invalidations: new Set() }
  owners.set(window, owner)
  for (const changed of [...(previous?.invalidations ?? [])]) changed()
  let offClosed = () => {}
  const dispose = () => {
    if (owners.get(window) === owner) owners.delete(window)
    for (const changed of [...owner.invalidations]) changed()
    offClosed()
  }
  offClosed = onWindowClosed(window, dispose)
  return dispose
}
