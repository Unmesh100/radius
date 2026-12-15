import { DEFAULT_APP_ICON_ID, normalizeAppIconId, type AppIconId } from '@shared/settings/app-icons'

type IconImage = { isEmpty(): boolean }

/**
 * Whether the packaged bundle icon can stand in for the default artwork in the Dock.
 *
 * On macOS 26 (Darwin 25) and later the bundle's Icon Composer catalog follows the
 * system Icon & widget style (Dark, Clear, Tinted), which a runtime bitmap cannot.
 * Development runs keep the bitmap because their bundle icon is Electron's.
 */
export function shouldUseAdaptiveBundleIcon(options: {
  isPackaged: boolean
  platform: NodeJS.Platform
  osRelease: string
}): boolean {
  if (!options.isPackaged || options.platform !== 'darwin') return false
  const darwinMajor = Number.parseInt(options.osRelease.split('.')[0] ?? '', 10)
  return Number.isFinite(darwinMajor) && darwinMajor >= 25
}

/**
 * Apply a bundled image only after it loads; a missing alternate falls back to Default.
 *
 * When `usesBundleIcon` accepts an icon, the Dock shows the app bundle's own icon
 * instead of a bitmap: nothing is applied at startup, and `restoreBundleIcon`
 * removes a bitmap applied earlier for another selection.
 */
export function createAppIconController<Image extends IconImage>(adapter: {
  load: (id: AppIconId) => Image
  apply: (image: Image) => void
  usesBundleIcon?: (id: AppIconId) => boolean
  restoreBundleIcon?: () => void
}) {
  let applied: AppIconId | undefined
  let bitmapApplied = false

  const showBundleIcon = (id: AppIconId): void => {
    if (bitmapApplied) adapter.restoreBundleIcon?.()
    bitmapApplied = false
    applied = id
  }

  return (value: unknown): boolean => {
    const requested = normalizeAppIconId(value)
    if (requested === applied) return true
    if (adapter.usesBundleIcon?.(requested)) {
      showBundleIcon(requested)
      return true
    }
    let id = requested
    let image = adapter.load(id)
    if (image.isEmpty() && id !== DEFAULT_APP_ICON_ID) {
      id = DEFAULT_APP_ICON_ID
      if (adapter.usesBundleIcon?.(id)) {
        showBundleIcon(id)
        return false
      }
      image = adapter.load(id)
    }
    if (image.isEmpty()) return false
    adapter.apply(image)
    bitmapApplied = true
    applied = id
    return id === requested
  }
}
