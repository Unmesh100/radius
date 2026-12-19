import {
  BROWSER_SHORTCUT_CATEGORIES,
  formatShortcutForDisplay,
  normalizeAcceleratorForElectron,
  type BrowserKeybindingsSnapshot,
} from '../shortcuts/contracts'
import type { NativeSettingsShortcutsPaneSnapshot } from './types'

/** Project the effective store snapshot, never a second/default-only catalog. */
export function buildShortcutReference(snapshot: BrowserKeybindingsSnapshot): NativeSettingsShortcutsPaneSnapshot {
  return {
    ...snapshot,
    commands: snapshot.commands.map(command => ({
      ...command,
      alternateDisplays: command.normalizedAlternateAccelerators.map(accelerator =>
        formatShortcutForDisplay(normalizeAcceleratorForElectron(accelerator, snapshot.platform) ?? accelerator, snapshot.platform)),
    })),
    categories: BROWSER_SHORTCUT_CATEGORIES.map(({ id, label }) => ({ id, label })),
    selectedCommandId: 'tabs.new',
    selectedCategory: 'all',
  }
}
