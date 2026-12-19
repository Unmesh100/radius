import type { NormalizedModifier } from './contracts'

export interface ShortcutDisplayProfile {
  readonly separator: string
  readonly primaryModifierPrefix: string
  readonly modifiers: Readonly<Record<NormalizedModifier, string>>
  readonly keys: Readonly<Record<string, string>>
}

const SHARED_KEY_DISPLAY: Readonly<Record<string, string>> = {
  Esc: 'Esc',
  Space: 'Space',
  Up: '↑',
  Down: '↓',
  Left: '←',
  Right: '→',
  Plus: '+',
}

const DARWIN_DISPLAY_PROFILE: ShortcutDisplayProfile = {
  separator: '',
  primaryModifierPrefix: '⌘',
  modifiers: {
    control: '⌃',
    alt: '⌥',
    shift: '⇧',
    command: '⌘',
  },
  keys: {
    ...SHARED_KEY_DISPLAY,
    Enter: '↩',
    Tab: '⇥',
    Backspace: '⌫',
    Delete: '⌦',
    PageUp: '⇞',
    PageDown: '⇟',
    Home: '↖',
    End: '↘',
  },
}

const PC_DISPLAY_PROFILE: ShortcutDisplayProfile = {
  separator: '+',
  primaryModifierPrefix: 'Ctrl+',
  modifiers: {
    control: 'Ctrl',
    alt: 'Alt',
    shift: 'Shift',
    command: 'Win',
  },
  keys: {
    ...SHARED_KEY_DISPLAY,
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Del',
    PageUp: 'PgUp',
    PageDown: 'PgDn',
    Home: 'Home',
    End: 'End',
  },
}

export function getShortcutDisplayProfile(platform: NodeJS.Platform): ShortcutDisplayProfile {
  return platform === 'darwin' ? DARWIN_DISPLAY_PROFILE : PC_DISPLAY_PROFILE
}

export function formatParsedShortcut(
  modifiers: readonly NormalizedModifier[],
  key: string,
  platform: NodeJS.Platform,
): string {
  const profile = getShortcutDisplayProfile(platform)
  const modifierTokens = modifiers.map((modifier) => profile.modifiers[modifier])
  const keyToken = profile.keys[key] ?? (key.length === 1 ? key.toUpperCase() : key)
  return [...modifierTokens, keyToken].join(profile.separator)
}
