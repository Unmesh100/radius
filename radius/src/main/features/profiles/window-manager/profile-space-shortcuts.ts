import type { BrowserShortcutId } from '@shared/shortcuts/contracts'
import type { BrowserShortcutDispatchOptions } from '@main/lib/browser-shortcuts'
import { ProfileSpaceSwitchCancelledError, type ProfileSpacesController, type ProfileSpaceWindow } from './profile-spaces-controller'

export function createProfileSpaceShortcutHandlers<W extends ProfileSpaceWindow>(deps: {
  resolveWindow(options: BrowserShortcutDispatchOptions): W | null
  isBrowserWindow(window: W): boolean
  focusAdjacentPane(window: W, direction: -1 | 1): Promise<unknown> | undefined
  spaceIds(window: W): readonly string[]
  spaces: ProfileSpacesController<W>
  onError(error: unknown): void
}) {
  const switchAdjacent = (direction: -1 | 1, options: BrowserShortcutDispatchOptions): void => {
    const window = deps.resolveWindow(options)
    if (!window || window.isDestroyed() || !deps.isBrowserWindow(window)) return
    const source = deps.spaces.activeWindowFor(window)
    if (source.isDestroyed() || !deps.isBrowserWindow(source)) return
    // A pane selection owns this press, even if its native focus request fails.
    const navigation = deps.focusAdjacentPane(source, direction)
      ?? deps.spaces.switchAdjacent(source, deps.spaceIds(source), direction)
    void navigation.catch(error => {
      if (!(error instanceof ProfileSpaceSwitchCancelledError)) deps.onError(error)
    })
  }
  const numbered = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [
    `profiles.switch-${index+1}`, (options: BrowserShortcutDispatchOptions) => {
      const window = deps.resolveWindow(options)
      if (!window || window.isDestroyed() || !deps.isBrowserWindow(window)) return
      const source = deps.spaces.activeWindowFor(window)
      if (source.isDestroyed() || !deps.isBrowserWindow(source)) return
      const ids = deps.spaceIds(source)
      const pending = typeof deps.spaces.switchToIndex === 'function'
        ? deps.spaces.switchToIndex(source, ids, index)
        : ids[index] ? deps.spaces.switchTo(source, ids[index]) : null
      if (!pending) return
      void pending.catch(error => {
        if (!(error instanceof ProfileSpaceSwitchCancelledError)) deps.onError(error)
      })
    },
  ])) as Partial<Record<BrowserShortcutId, (options: BrowserShortcutDispatchOptions) => void>>
  return {
    ...numbered,
    'spaces.previous': (options: BrowserShortcutDispatchOptions) => switchAdjacent(-1, options),
    'spaces.next': (options: BrowserShortcutDispatchOptions) => switchAdjacent(1, options),
  }
}
