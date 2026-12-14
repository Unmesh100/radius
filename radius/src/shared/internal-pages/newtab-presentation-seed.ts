import type {
  BrowserShellChatMode,
  BrowserShellRuntimeProvider,
  BrowserShellRuntimeSelection,
} from '@shared/chat/contracts'
import { isBrowserShellPermissionMode } from '@shared/chat/agent-permission-settings'
import type { PiCodexIntelligenceLevel, PiCodexSpeed } from '@shared/pi/codex-runtime-settings'
import type { BrandIconName } from '@inspector/brand-icons/glyphs'

export const NEWTAB_PRESENTATION_SEED_QUERY_PARAM = 'radiusPresentationSeed'
export const NEWTAB_PRESENTATION_SEED_STORAGE_KEY = 'radius:newtab-presentation-seed:v1'
export const NEWTAB_STAGED_PRESENTATION_SEED_STORAGE_KEY =
  'radius:newtab-staged-presentation-seed:v1'
export const NEWTAB_STAGED_PRESENTATION_SEED_MAX_AGE_MS = 5_000
export const NEWTAB_PRESENTATION_COLOR_QUERY_PARAM = 'radiusColorHex'
export const NEWTAB_PRESENTATION_PRIVATE_QUERY_PARAM = 'radiusOffTheRecord'

export interface NewtabPresentationSeed {
  schemaVersion: 1
  generation: string
  profile: {
    id: string
    colorId: string
    colorHex: string
    offTheRecord: boolean
  }
  runtime: {
    selection: BrowserShellRuntimeSelection
    modelLabel: string
    modelIcon?: BrandIconName
    intelligenceLabel: string
    intelligenceBars: number
    intelligenceTotalBars: number
    showIntelligence: boolean
    showSpeed: boolean
    /**
     * `tab` marks the runtime of one specific chat (an existing conversation,
     * or a new chat born in a project with its own remembered pick), not the
     * shared new-chat default. The page presents it until its host snapshot
     * arrives and never caches it as the next new tab's seed.
     */
    scope?: 'tab'
  }
}

export type NewtabPresentationSeedInput = Omit<NewtabPresentationSeed, 'schemaVersion' | 'generation'>

export interface NewtabPresentationSeedStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export type NewtabPresentationSeedSource = 'staged' | 'url' | 'cache' | 'none'

export interface SelectedNewtabPresentationSeed {
  seed: NewtabPresentationSeed | null
  source: NewtabPresentationSeedSource
}

interface StagedNewtabPresentationSeedRecord {
  stagedAtMs: number
  seed: NewtabPresentationSeed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isColorHex(value: string): boolean {
  return /^#[\da-f]{6}$/iu.test(value)
}

export function normalizeRuntimeSelection(value: unknown): BrowserShellRuntimeSelection | null {
  if (!isRecord(value)) return null
  const provider = readString(value.provider)
  const model = readString(value.model)
  const intelligenceLevel = readString(value.intelligenceLevel)
  const speed = readString(value.speed)
  const agentExecutionMode = value.agentExecutionMode
  if (
    !provider ||
    !model ||
    !intelligenceLevel ||
    !speed ||
    (agentExecutionMode !== 'project' && agentExecutionMode !== 'no-project-browsing')
  ) {
    return null
  }

  const credentialSource = readString(value.credentialSource)
  const chatMode: BrowserShellChatMode | undefined =
    value.chatMode === 'agent' || value.chatMode === 'plan' ? value.chatMode : undefined
  const permissionMode = isBrowserShellPermissionMode(value.permissionMode) ? value.permissionMode : undefined

  return {
    provider: provider as BrowserShellRuntimeProvider,
    model,
    ...(credentialSource ? { credentialSource } : {}),
    intelligenceLevel: intelligenceLevel as PiCodexIntelligenceLevel,
    speed: speed as PiCodexSpeed,
    agentExecutionMode,
    ...(chatMode ? { chatMode } : {}),
    ...(permissionMode ? { permissionMode } : {}),
  }
}

/** Validates the runtime block alone; shared with per-chat presentation memory. */
export function parseNewtabPresentationRuntime(value: unknown): NewtabPresentationSeed['runtime'] | null {
  if (!isRecord(value)) return null
  const selection = normalizeRuntimeSelection(value.selection)
  const modelLabel = readString(value.modelLabel)
  const modelIcon = value.modelIcon
  const intelligenceLabel = readString(value.intelligenceLabel)
  const intelligenceBars = Number(value.intelligenceBars)
  const intelligenceTotalBars = Number(value.intelligenceTotalBars)
  if (
    !selection ||
    !modelLabel ||
    (modelIcon !== undefined && !['openai', 'claude', 'cursor', 'gemini', 'zai'].includes(modelIcon as string)) ||
    !intelligenceLabel ||
    !Number.isInteger(intelligenceBars) ||
    !Number.isInteger(intelligenceTotalBars) ||
    intelligenceTotalBars < 1 ||
    typeof value.showSpeed !== 'boolean'
  ) {
    return null
  }
  const normalizedIntelligenceTotalBars = Math.min(12, intelligenceTotalBars)

  return {
    selection,
    modelLabel,
    ...(modelIcon ? { modelIcon: modelIcon as BrandIconName } : {}),
    intelligenceLabel,
    intelligenceBars: Math.max(0, Math.min(normalizedIntelligenceTotalBars, intelligenceBars)),
    intelligenceTotalBars: normalizedIntelligenceTotalBars,
    showIntelligence: value.showIntelligence !== false,
    showSpeed: value.showSpeed === true,
    ...(value.scope === 'tab' ? { scope: 'tab' as const } : {}),
  }
}

function normalizedSeedInput(value: unknown): NewtabPresentationSeedInput | null {
  if (!isRecord(value) || !isRecord(value.profile)) return null
  const profileId = readString(value.profile.id)
  const colorId = readString(value.profile.colorId)
  const colorHex = readString(value.profile.colorHex)
  const runtime = parseNewtabPresentationRuntime(value.runtime)
  if (!profileId || !colorId || !isColorHex(colorHex) || !runtime) return null

  return {
    profile: {
      id: profileId,
      colorId,
      colorHex,
      offTheRecord: value.profile.offTheRecord === true,
    },
    runtime,
  }
}

function generationForSeed(input: NewtabPresentationSeedInput): string {
  const serialized = JSON.stringify(input)
  let hash = 0x811c9dc5
  for (let index = 0; index < serialized.length; index += 1) {
    hash ^= serialized.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `presentation:${(hash >>> 0).toString(16).padStart(8, '0')}`
}

export function createNewtabPresentationSeed(
  input: NewtabPresentationSeedInput,
): NewtabPresentationSeed {
  const normalized = normalizedSeedInput(input)
  if (!normalized) throw new Error('Invalid new-tab presentation seed input')
  return {
    schemaVersion: 1,
    generation: generationForSeed(normalized),
    ...normalized,
  }
}

export function parseNewtabPresentationSeed(value: unknown): NewtabPresentationSeed | null {
  if (!isRecord(value) || value.schemaVersion !== 1) return null
  const normalized = normalizedSeedInput(value)
  if (!normalized) return null
  const expectedGeneration = generationForSeed(normalized)
  if (readString(value.generation) !== expectedGeneration) return null
  return {
    schemaVersion: 1,
    generation: expectedGeneration,
    ...normalized,
  }
}

export function withNewtabPresentationSeed(
  rawUrl: string,
  seed: NewtabPresentationSeed | null | undefined,
): string {
  if (!seed) return rawUrl
  try {
    const url = new URL(rawUrl)
    url.searchParams.set(NEWTAB_PRESENTATION_SEED_QUERY_PARAM, JSON.stringify(seed))
    url.searchParams.set(NEWTAB_PRESENTATION_COLOR_QUERY_PARAM, seed.profile.colorHex)
    url.searchParams.set(
      NEWTAB_PRESENTATION_PRIVATE_QUERY_PARAM,
      seed.profile.offTheRecord ? '1' : '0',
    )
    return url.toString()
  } catch {
    return rawUrl
  }
}

export function readNewtabPresentationSeedFromUrl(rawUrl: string): NewtabPresentationSeed | null {
  try {
    const encoded = new URL(rawUrl).searchParams.get(NEWTAB_PRESENTATION_SEED_QUERY_PARAM)
    if (!encoded) return null
    return parseNewtabPresentationSeed(JSON.parse(encoded) as unknown)
  } catch {
    return null
  }
}

export function stripNewtabPresentationSeedFromUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl)
    url.searchParams.delete(NEWTAB_PRESENTATION_SEED_QUERY_PARAM)
    url.searchParams.delete(NEWTAB_PRESENTATION_COLOR_QUERY_PARAM)
    url.searchParams.delete(NEWTAB_PRESENTATION_PRIVATE_QUERY_PARAM)
    return url.toString()
  } catch {
    return rawUrl
  }
}

export function cacheNewtabPresentationSeed(
  storage: NewtabPresentationSeedStorage | null | undefined,
  seed: NewtabPresentationSeed,
): void {
  if (!storage) return
  try {
    storage.setItem(NEWTAB_PRESENTATION_SEED_STORAGE_KEY, JSON.stringify(seed))
  } catch {
    // Private/locked-down contexts may reject storage; the URL seed still works.
  }
}

export function readCachedNewtabPresentationSeed(
  storage: NewtabPresentationSeedStorage | null | undefined,
): NewtabPresentationSeed | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(NEWTAB_PRESENTATION_SEED_STORAGE_KEY)
    return raw ? parseNewtabPresentationSeed(JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

function runtimeSelectionsEqual(
  left: BrowserShellRuntimeSelection,
  right: BrowserShellRuntimeSelection,
): boolean {
  return (
    left.provider === right.provider
    && left.model === right.model
    && left.credentialSource === right.credentialSource
    && left.intelligenceLevel === right.intelligenceLevel
    && left.speed === right.speed
    && left.agentExecutionMode === right.agentExecutionMode
    && left.permissionMode === right.permissionMode
    && left.chatMode === right.chatMode
  )
}

/**
 * Selects the synchronous first-paint seed.
 *
 * A staged seed exists to win the zero-delay default-change -> new-tab race,
 * where the host URL may still contain the previous runtime selection. Once
 * the URL carries the same selection, it is the fresher authority for resolved
 * presentation metadata such as provider-discovered model labels.
 */
export function selectNewtabPresentationSeed(options: {
  urlSeed?: NewtabPresentationSeed | null
  stagedSeed?: NewtabPresentationSeed | null
  cachedSeed?: NewtabPresentationSeed | null
}): SelectedNewtabPresentationSeed {
  const urlSeed = options.urlSeed ?? null
  const stagedSeed = options.stagedSeed ?? null
  const cachedSeed = options.cachedSeed ?? null

  if (
    stagedSeed
    && (!urlSeed || !runtimeSelectionsEqual(stagedSeed.runtime.selection, urlSeed.runtime.selection))
  ) {
    return { seed: stagedSeed, source: 'staged' }
  }
  if (urlSeed) return { seed: urlSeed, source: 'url' }
  if (stagedSeed) return { seed: stagedSeed, source: 'staged' }
  if (cachedSeed) return { seed: cachedSeed, source: 'cache' }
  return { seed: null, source: 'none' }
}

function clearStorageKey(
  storage: NewtabPresentationSeedStorage,
  key: string,
): void {
  try {
    if (typeof storage.removeItem === 'function') {
      storage.removeItem(key)
    } else {
      storage.setItem(key, '')
    }
  } catch {
    // Storage can become unavailable in private/locked-down contexts.
  }
}

/**
 * Synchronously stages a just-selected default for the next chat tab. This is
 * intentionally short-lived: it only bridges the page -> host -> main IPC
 * window before the canonical persisted setting and host seed catch up.
 */
export function stageNewtabPresentationSeed(
  storage: NewtabPresentationSeedStorage | null | undefined,
  seed: NewtabPresentationSeed,
  stagedAtMs = Date.now(),
): void {
  if (!storage) return
  try {
    const record: StagedNewtabPresentationSeedRecord = { stagedAtMs, seed }
    storage.setItem(NEWTAB_STAGED_PRESENTATION_SEED_STORAGE_KEY, JSON.stringify(record))
  } catch {
    // The ordinary host/main seed path remains the fallback.
  }
}

export function readStagedNewtabPresentationSeed(
  storage: NewtabPresentationSeedStorage | null | undefined,
  options: {
    profileId?: string | null
    nowMs?: number
    maxAgeMs?: number
  } = {},
): NewtabPresentationSeed | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(NEWTAB_STAGED_PRESENTATION_SEED_STORAGE_KEY)
    if (!raw) return null
    const record = JSON.parse(raw) as Partial<StagedNewtabPresentationSeedRecord>
    const stagedAtMs = Number(record.stagedAtMs)
    const nowMs = options.nowMs ?? Date.now()
    const maxAgeMs = options.maxAgeMs ?? NEWTAB_STAGED_PRESENTATION_SEED_MAX_AGE_MS
    const ageMs = nowMs - stagedAtMs
    const seed = parseNewtabPresentationSeed(record.seed)
    if (
      !Number.isFinite(stagedAtMs)
      || ageMs < 0
      || ageMs > maxAgeMs
      || !seed
      || (options.profileId && seed.profile.id !== options.profileId)
    ) {
      clearStorageKey(storage, NEWTAB_STAGED_PRESENTATION_SEED_STORAGE_KEY)
      return null
    }
    return seed
  } catch {
    clearStorageKey(storage, NEWTAB_STAGED_PRESENTATION_SEED_STORAGE_KEY)
    return null
  }
}

export function clearStagedNewtabPresentationSeed(
  storage: NewtabPresentationSeedStorage | null | undefined,
  expectedGeneration?: string | null,
): boolean {
  if (!storage) return false
  if (expectedGeneration) {
    const staged = readStagedNewtabPresentationSeed(storage, {
      maxAgeMs: Number.POSITIVE_INFINITY,
    })
    if (!staged || staged.generation !== expectedGeneration) return false
  }
  clearStorageKey(storage, NEWTAB_STAGED_PRESENTATION_SEED_STORAGE_KEY)
  return true
}
