import {
  BROWSER_SHORTCUTS,
  buildConflictList,
  createShortcutConflictResolver,
  formatShortcutForDisplay,
  getDefaultConflictPolicy,
  getDefaultShortcutAccelerator,
  getShortcut as getBuiltinShortcut,
  isShortcutEnabledOnPlatform,
  isShortcutRemappable,
  normalizeAcceleratorForCompare,
  normalizeAcceleratorForElectron,
  parseAccelerator,
  type BrowserKeybindingsSnapshot,
  type BrowserShortcutConflictPolicy,
  type BrowserShortcutId,
  type BrowserShortcutSnapshotEntry,
  type BrowserShortcutDefinition,
} from '@shared/shortcuts/contracts'
import { getRadiusConfig } from '@main/features/settings/radius-config'
import type { RadiusConfiguration } from '@main/features/settings/radius-config-file'
import { customActionShortcutDefinitions } from '@shared/actions/contracts'

const STORE_VERSION = 1

type PlatformKeybindings = {
  overrides?: Partial<Record<BrowserShortcutId, string | null>>
  conflictPolicies?: Partial<Record<BrowserShortcutId, BrowserShortcutConflictPolicy>>
}

type KeybindingsFile = {
  version: 1
  platforms?: Partial<Record<NodeJS.Platform, PlatformKeybindings>>
}

export type ShortcutRegistrationStatus = {
  registered: boolean
  unavailable?: boolean
  error?: string
}

const registrationStatuses = new Map<BrowserShortcutId, ShortcutRegistrationStatus>()

function getShortcutDefinitions(config = getRadiusConfig().read()): BrowserShortcutDefinition[] {
  return [...BROWSER_SHORTCUTS, ...customActionShortcutDefinitions(config.actions ?? {})]
}

function getShortcut(id: BrowserShortcutId) {
  return getBuiltinShortcut(id) ?? getShortcutDefinitions().find(entry => entry.id === id)
}

function emptyStore(): KeybindingsFile {
  return { version: STORE_VERSION, platforms: {} }
}

function isBrowserShortcutId(value: string): value is BrowserShortcutId {
  return Boolean(getShortcut(value as BrowserShortcutId))
}

function isConflictPolicy(value: unknown): value is BrowserShortcutConflictPolicy {
  return value === 'radius-first' || value === 'website-first' || value === 'prompt-after-website'
}

function sanitizePlatformKeybindings(input: unknown, platform: NodeJS.Platform): PlatformKeybindings {
  const source = input && typeof input === 'object' ? input as PlatformKeybindings : {}
  const overrides: Partial<Record<BrowserShortcutId, string | null>> = {}
  const conflictPolicies: Partial<Record<BrowserShortcutId, BrowserShortcutConflictPolicy>> = {}

  if (source.overrides && typeof source.overrides === 'object') {
    for (const [id, value] of Object.entries(source.overrides)) {
      if (!isBrowserShortcutId(id)) continue
      const shortcut = getShortcut(id)
      if (!shortcut || !isShortcutRemappable(shortcut)) continue
      if (value === null) {
        overrides[id] = null
        continue
      }
      if (typeof value !== 'string') continue
      const normalized = normalizeAcceleratorForElectron(value, platform)
      if (normalized) overrides[id] = normalized
    }
  }

  if (source.conflictPolicies && typeof source.conflictPolicies === 'object') {
    for (const [id, value] of Object.entries(source.conflictPolicies)) {
      if (!isBrowserShortcutId(id) || !isConflictPolicy(value)) continue
      const shortcut = getShortcut(id)
      if (!shortcut || !isShortcutRemappable(shortcut)) continue
      conflictPolicies[id] = value
    }
  }

  return { overrides, conflictPolicies }
}

function sanitizeStore(input: unknown): KeybindingsFile {
  const source = input && typeof input === 'object' ? input as KeybindingsFile : emptyStore()
  const platforms: Partial<Record<NodeJS.Platform, PlatformKeybindings>> = {}
  if (source.platforms && typeof source.platforms === 'object') {
    for (const [platform, value] of Object.entries(source.platforms)) {
      platforms[platform as NodeJS.Platform] = sanitizePlatformKeybindings(value, platform as NodeJS.Platform)
    }
  }
  return { version: STORE_VERSION, platforms }
}

function readStore(config = getRadiusConfig().read()): KeybindingsFile {
  return sanitizeStore({ version: 1, platforms: { [process.platform]: {
    overrides: Object.fromEntries(Object.entries(config.shortcuts ?? {}).map(([id, keys]) => [id, keys[0] ?? null])),
    conflictPolicies: config.shortcut_conflicts ?? {},
  } } })
}

function writeStore(next: KeybindingsFile): void {
  const file = getRadiusConfig()
  const config = file.read()
  const current = sanitizeStore(next).platforms?.[process.platform] ?? {}
  const changes: Array<{ path: string[]; value: unknown }> = []
  for (const id of new Set([...Object.keys(config.shortcuts ?? {}), ...Object.keys(current.overrides ?? {})])) {
    const value = current.overrides?.[id as BrowserShortcutId]
    const previous = config.shortcuts?.[id]
    const keys = value === undefined ? undefined : value === null ? []
      : previous?.[0] === value ? previous : [value]
    changes.push({ path: ['shortcuts', id], value: keys })
  }
  for (const id of new Set([...Object.keys(config.shortcut_conflicts ?? {}), ...Object.keys(current.conflictPolicies ?? {})])) {
    changes.push({ path: ['shortcut_conflicts', id], value: current.conflictPolicies?.[id as BrowserShortcutId] })
  }
  file.update(changes)
}

function getPlatformStore(
  store: KeybindingsFile,
  platform: NodeJS.Platform = process.platform,
): PlatformKeybindings {
  return store.platforms?.[platform] ?? { overrides: {}, conflictPolicies: {} }
}

function getEffectiveAccelerators(
  store: KeybindingsFile,
  platform: NodeJS.Platform = process.platform,
  definitions = getShortcutDefinitions(),
): Partial<Record<BrowserShortcutId, string | null>> {
  const platformStore = getPlatformStore(store, platform)
  const result: Partial<Record<BrowserShortcutId, string | null>> = {}
  for (const shortcut of definitions) {
    if (!isShortcutEnabledOnPlatform(shortcut, platform)) continue
    const override = platformStore.overrides?.[shortcut.id]
    result[shortcut.id] = override === undefined
      ? getDefaultShortcutAccelerator(shortcut.id, platform)
      : override
  }
  return result
}

function getNormalizedAlternateAccelerators(
  id: BrowserShortcutId,
  accelerator: string | null,
  defaultAccelerator: string | null,
  platform: NodeJS.Platform,
  config: RadiusConfiguration,
  shortcut: BrowserShortcutDefinition,
): string[] {
  const configured = config.shortcuts?.[id]
  if (configured) return configured.slice(1).map(key => normalizeAcceleratorForCompare(key, platform)).filter((key): key is string => Boolean(key))
  if (!accelerator || accelerator !== defaultAccelerator) return []
  const normalizedPrimary = normalizeAcceleratorForCompare(accelerator, platform)
  const seen = new Set<string>()
  return (shortcut?.alternateAccelerators ?? [])
    .map((alternate) => normalizeAcceleratorForCompare(alternate, platform))
    .filter((normalized): normalized is string => {
      if (!normalized || normalized === normalizedPrimary || seen.has(normalized)) {
        return false
      }
      seen.add(normalized)
      return true
    })
}

function isUnsafeBareKey(accelerator: string, platform: NodeJS.Platform): boolean {
  const parsed = parseAccelerator(accelerator, platform)
  if (!parsed) return true
  if (parsed.modifiers.length > 0) return false
  if (/^F\d{1,2}$/.test(parsed.key)) return false
  return !['Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown'].includes(parsed.key)
}

function ensureShortcutCanUseAccelerator(
  id: BrowserShortcutId,
  accelerator: string,
  effectiveAccelerators: Partial<Record<BrowserShortcutId, string | null>>,
  platform: NodeJS.Platform,
): void {
  if (isUnsafeBareKey(accelerator, platform)) {
    throw new Error('Choose a shortcut that includes a modifier key.')
  }
  const conflicts = buildConflictList(id, accelerator, effectiveAccelerators, platform)
  const blocked = conflicts.find((conflict) => conflict.severity === 'blocked' && conflict.kind !== 'command')
  if (blocked) {
    throw new Error(`${formatShortcutForDisplay(accelerator)} is reserved for ${blocked.label}.`)
  }
}

export function onKeybindingsChanged(listener: () => void): () => void {
  return getRadiusConfig().subscribe(listener)
}

export function getEffectiveShortcutEntries(
  platform: NodeJS.Platform = process.platform,
): BrowserShortcutSnapshotEntry[] {
  const config = getRadiusConfig().read()
  const definitions = getShortcutDefinitions(config)
  const store = readStore(config)
  const effectiveAccelerators = getEffectiveAccelerators(store, platform, definitions)
  const entries: BrowserShortcutSnapshotEntry[] = []
  const conflictsFor = createShortcutConflictResolver(effectiveAccelerators, platform)

  for (const shortcut of definitions) {
    if (!isShortcutEnabledOnPlatform(shortcut, platform)) continue
    const accelerator = effectiveAccelerators[shortcut.id] ?? null
    const defaultAccelerator = getDefaultShortcutAccelerator(shortcut.id, platform)
    const status = registrationStatuses.get(shortcut.id)
    const alternateBindings = config.shortcuts?.[shortcut.id]?.slice(1)
      ?? (accelerator === defaultAccelerator ? shortcut.alternateAccelerators ?? [] : [])
    const registrationAccelerators = accelerator
      ? [...new Set([accelerator, ...alternateBindings]
        .map(key => normalizeAcceleratorForElectron(key, platform))
        .filter((key): key is string => Boolean(key)))]
      : []
    const overrideLabel = config.actions?.overrides?.[shortcut.id]?.label
    entries.push({
      id: shortcut.id,
      label: overrideLabel ?? shortcut.label,
      ...(overrideLabel !== undefined ? { labelOverridden: true } : {}),
      description: shortcut.description,
      category: shortcut.category,
      accelerator,
      defaultAccelerator,
      display: accelerator ? formatShortcutForDisplay(accelerator) : null,
      defaultDisplay: defaultAccelerator ? formatShortcutForDisplay(defaultAccelerator) : null,
      normalizedAccelerator: normalizeAcceleratorForCompare(accelerator, platform),
      registrationAccelerators,
      normalizedAlternateAccelerators: getNormalizedAlternateAccelerators(
        shortcut.id,
        accelerator,
        defaultAccelerator,
        platform,
        config,
        shortcut,
      ),
      remappable: isShortcutRemappable(shortcut),
      conflictPolicy: getPlatformStore(store, platform).conflictPolicies?.[shortcut.id] ?? getDefaultConflictPolicy(shortcut),
      defaultConflictPolicy: getDefaultConflictPolicy(shortcut),
      register: shortcut.register,
      scope: shortcut.scope,
      target: shortcut.target,
      menu: shortcut.menu,
      conflicts: conflictsFor(shortcut.id, accelerator),
      registration: status,
    })
  }

  return entries
}

export function getBrowserKeybindingsSnapshot(
  platform: NodeJS.Platform = process.platform,
): BrowserKeybindingsSnapshot {
  return {
    version: 1,
    platform,
    commands: getEffectiveShortcutEntries(platform),
  }
}

export function getEffectiveShortcutById(
  id: BrowserShortcutId,
  platform: NodeJS.Platform = process.platform,
): BrowserShortcutSnapshotEntry | null {
  return getEffectiveShortcutEntries(platform).find((entry) => entry.id === id) ?? null
}

export function setShortcutRegistrationStatus(
  id: BrowserShortcutId,
  status: ShortcutRegistrationStatus,
): void {
  registrationStatuses.set(id, status)
}

export function clearShortcutRegistrationStatuses(): void {
  registrationStatuses.clear()
}

export function setKeybindingOverride(
  id: BrowserShortcutId,
  accelerator: string | null,
  platform: NodeJS.Platform = process.platform,
): BrowserKeybindingsSnapshot {
  const shortcut = getShortcut(id)
  if (!shortcut) throw new Error(`Unknown shortcut: ${id}`)
  if (!isShortcutRemappable(shortcut)) throw new Error(`${shortcut.label} cannot be remapped.`)

  const store = readStore()
  const platforms = { ...(store.platforms ?? {}) }
  const current = sanitizePlatformKeybindings(platforms[platform], platform)
  const overrides = { ...(current.overrides ?? {}) }
  const conflictPolicies = { ...(current.conflictPolicies ?? {}) }
  const effectiveAccelerators = getEffectiveAccelerators(store, platform)

  if (accelerator === null) {
    overrides[id] = null
  } else {
    const normalized = normalizeAcceleratorForElectron(accelerator, platform)
    if (!normalized) throw new Error('That shortcut is not supported.')
    ensureShortcutCanUseAccelerator(id, normalized, effectiveAccelerators, platform)

    for (const conflict of buildConflictList(id, normalized, effectiveAccelerators, platform)) {
      if (conflict.kind !== 'command' || !conflict.remappable || !isBrowserShortcutId(conflict.id)) continue
      overrides[conflict.id] = null
    }
    const defaultAccelerator = getDefaultShortcutAccelerator(id, platform)
    const normalizedDefault = normalizeAcceleratorForElectron(defaultAccelerator, platform)
    if (normalizedDefault === normalized) {
      delete overrides[id]
    } else {
      overrides[id] = normalized
    }
  }

  platforms[platform] = { overrides, conflictPolicies }
  writeStore({ version: STORE_VERSION, platforms })
  return getBrowserKeybindingsSnapshot(platform)
}

export function setKeybindingConflictPolicy(
  id: BrowserShortcutId,
  policy: BrowserShortcutConflictPolicy,
  platform: NodeJS.Platform = process.platform,
): BrowserKeybindingsSnapshot {
  const shortcut = getShortcut(id)
  if (!shortcut) throw new Error(`Unknown shortcut: ${id}`)
  if (!isShortcutRemappable(shortcut)) throw new Error(`${shortcut.label} cannot be changed.`)
  if (!isConflictPolicy(policy)) throw new Error(`Unknown conflict policy: ${policy}`)

  const store = readStore()
  const platforms = { ...(store.platforms ?? {}) }
  const current = sanitizePlatformKeybindings(platforms[platform], platform)
  const conflictPolicies = { ...(current.conflictPolicies ?? {}) }
  const defaultPolicy = getDefaultConflictPolicy(shortcut)
  if (policy === defaultPolicy) {
    delete conflictPolicies[id]
  } else {
    conflictPolicies[id] = policy
  }
  platforms[platform] = {
    overrides: { ...(current.overrides ?? {}) },
    conflictPolicies,
  }
  writeStore({ version: STORE_VERSION, platforms })
  return getBrowserKeybindingsSnapshot(platform)
}

export function resetKeybinding(
  id: BrowserShortcutId,
  platform: NodeJS.Platform = process.platform,
): BrowserKeybindingsSnapshot {
  const store = readStore()
  const platforms = { ...(store.platforms ?? {}) }
  const current = sanitizePlatformKeybindings(platforms[platform], platform)
  const overrides = { ...(current.overrides ?? {}) }
  const conflictPolicies = { ...(current.conflictPolicies ?? {}) }
  delete overrides[id]
  delete conflictPolicies[id]
  platforms[platform] = { overrides, conflictPolicies }
  writeStore({ version: STORE_VERSION, platforms })
  return getBrowserKeybindingsSnapshot(platform)
}

export function resetAllKeybindings(
  platform: NodeJS.Platform = process.platform,
): BrowserKeybindingsSnapshot {
  const store = readStore()
  const platforms = { ...(store.platforms ?? {}) }
  delete platforms[platform]
  writeStore({ version: STORE_VERSION, platforms })
  return getBrowserKeybindingsSnapshot(platform)
}
