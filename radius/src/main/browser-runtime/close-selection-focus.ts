import type { BrowserWindowSession } from './window-session'

interface CloseFocusWindow {
  isDestroyed(): boolean
  on(event: 'closed', listener: () => void): unknown
  removeListener(event: 'closed', listener: () => void): unknown
  getActiveBrowserTabId(): number | null
  getBrowserTab(id: number): { focused?: boolean; webContentsHandleId?: number; webContents?: {
    on(event: 'blur', listener: () => void): unknown
    removeListener(event: 'blur', listener: () => void): unknown
  } | null } | null
}

/** Hand off at native removal, not after asynchronous undo persistence. The
 * session supplies Chromium's successor; this never chooses or activates one. */
export function observeCloseSelectionFocus(
  session: BrowserWindowSession, window: CloseFocusWindow, closingIds: readonly number[],
  authorized: () => boolean, focus: (id: number, removedHandleId: number) => void,
): (closedIds?: readonly number[]) => void {
  // Native selection can be newer than the observer snapshot. Only its
  // active tab can own page focus, and chrome may hold focus instead.
  const id = window.getActiveBrowserTabId()
  if (id === null || !closingIds.includes(id)) return () => {}
  const tab = window.getBrowserTab(id), removedHandleId = tab?.webContentsHandleId
  if (!tab?.focused || removedHandleId === undefined) return () => {}
  let live = true
  let watchedId = id, watchedPage = tab.webContents
  let removedActive = false
  let acceptedIds: ReadonlySet<number> | null = null
  let unsubscribe = () => {}
  const dispose = () => {
    live = false
    unsubscribe()
    watchedPage?.removeListener('blur', blurred)
    window.removeListener('closed', dispose)
  }
  const blurred = () => {
    // A prompt, omnibox, or another page took focus while close was pending.
    // Removal itself may blur the page, but it is no longer in the model.
    if (window.isDestroyed() || window.getBrowserTab(watchedId)) dispose()
  }
  const complete = (activeTabId: number | null) => {
    dispose()
    if (activeTabId !== null && authorized() && !window.isDestroyed()
      && window.getBrowserTab(activeTabId)?.focused === true) focus(activeTabId, removedHandleId)
  }
  watchedPage?.on('blur', blurred)
  window.on('closed', dispose)
  unsubscribe = session.subscribe(event => {
    if (!live || event.type !== 'change') return
    if (!authorized() || window.isDestroyed()) { dispose(); return }
    const { activeTabId, removed } = event.change
    if (removed.includes(watchedId)) {
      removedActive = true
      // A native batch may expose an intermediate successor that is itself
      // being closed. Follow only its authoritative removal, not arbitrary
      // selection changes, and issue just one final focus intent.
      if (activeTabId !== null && closingIds.includes(activeTabId)
        && (!acceptedIds || acceptedIds.has(activeTabId))) {
        watchedPage?.removeListener('blur', blurred)
        watchedId = activeTabId
        watchedPage = window.getBrowserTab(activeTabId)?.webContents
        watchedPage?.on('blur', blurred)
      } else complete(activeTabId)
    } else if (activeTabId !== watchedId) dispose()
  })
  // Native may resolve a fast close before publishing its observation. Keep
  // this one-shot subscription through the session's post-command refresh;
  // otherwise a fast split collapse drops its handoff. Rejected/blocked
  // targets cancel immediately; window teardown also always releases it.
  return (closedIds = []) => {
    if (!live) return
    if (!closedIds.includes(id)) { dispose(); return }
    acceptedIds = new Set(closedIds)
    // A partially accepted batch can leave its last successor blocked. Its
    // native receipt settles that target without waiting for a removal that
    // will never occur. Later user selection/blur still cancels above.
    if (removedActive && !acceptedIds.has(watchedId)) complete(watchedId)
  }
}
