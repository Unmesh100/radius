import { isAppIconId, type AppIconId } from '@shared/settings/app-icons'
import { isAgentPermissionSetting } from '@shared/chat/agent-permission-settings'
import { constants, copyFileSync, existsSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse } from 'smol-toml'
import { writeUtf8Atomic } from '@main/lib/encoding/safe-utf8'
import { BROWSER_SHORTCUTS, buildConflictList, getDefaultShortcutAccelerator, isShortcutEnabledOnPlatform, isShortcutRemappable, normalizeAcceleratorForCompare, normalizeAcceleratorForElectron, parseAccelerator, type BrowserShortcutId } from '@shared/shortcuts/contracts'
import { isConfigRecord, validateActionsConfiguration, type ActionsConfiguration } from '@shared/actions/contracts'
import { patchConfigToml } from './config-toml-edit'
import { migrateRetiredTerminalConfig } from './retired-terminal-config'

export type RadiusConfiguration = Record<string, unknown> & {
  version?: number
  appearance?: { theme?: 'system' | 'light' | 'dark'; app_icon?: AppIconId }
  preferences?: Record<string, unknown>
  chat?: Record<string, unknown>
  shortcuts?: Record<string, string[]>
  shortcut_conflicts?: Record<string, string>
  actions?: ActionsConfiguration
}

export const RUNTIME_PREFERENCE_KEYS = new Set([
  'defaultDownloadDirectory', 'openAtLogin',
  'agentHarnessModelCatalogs', 'agentHarnessModelCatalogsByCredentialSource',
  'agentHarnessModelCatalogActiveCacheKeys',
  // Remembered composer picks are machine state, not hand-declared settings.
  'chatLastUsedRuntime',
])

export function preferenceConfigPath(key: string): string[] {
  return key === 'appIcon' ? ['appearance', 'app_icon']
    : key === 'themePreference' ? ['appearance', 'theme']
    : ['preferences', key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)]
}

export function validateRadiusConfiguration(config: unknown): asserts config is RadiusConfiguration {
  if (!isConfigRecord(config)) throw new Error('Configuration must be a TOML table.')
  if (config.version !== undefined && config.version !== 1) throw new Error('Unsupported config version. Expected version = 1.')
  for (const section of ['appearance', 'preferences', 'chat', 'shortcuts', 'shortcut_conflicts', 'actions', 'browser', 'migration']) {
    if (config[section] !== undefined && !isConfigRecord(config[section])) throw new Error(`${section} must be a table.`)
  }
  if (isConfigRecord(config.browser) && config.browser.default_profile !== undefined && typeof config.browser.default_profile !== 'string') throw new Error('browser.default_profile must be a profile ID.')
  if (isConfigRecord(config.preferences)) {
    if (config.preferences.fit_pdfs_in_split_view !== undefined && typeof config.preferences.fit_pdfs_in_split_view !== 'boolean') {
      throw new Error('preferences.fit_pdfs_in_split_view must be true or false.')
    }
    const favorites = config.preferences.chat_model_favorites
    if (favorites !== undefined && (!isConfigRecord(favorites) || Object.values(favorites).some(value => typeof value !== 'boolean'))) {
      throw new Error('preferences.chat_model_favorites values must be booleans.')
    }
    const booleanKeys = ['keep_mac_awake', 'warn_before_quitting', 'space_swipe_haptics', 'sidebar_on_right', 'stack_split_tab_favicons', 'update_automatically', 'ask_where_to_save_downloads', 'suppress_nextjs_overlay', 'add_co_author_trailer', 'agent_completion_sound', 'share_chat_telemetry', 'claude_code_disable_experimental_betas', 'claude_code_other_macs', 'claude_code_lend_sign_in', 'hide_reasoning_events', 'disable_extension_newtab_overrides', 'arrow_keys_move_element', 'share_content_data', 'focus_mode_tabs_overlay']
    for (const key of booleanKeys) if (config.preferences[key] !== undefined && typeof config.preferences[key] !== 'boolean') throw new Error(`preferences.${key} must be true or false.`)
    for (const key of ['preferred_editor', 'default_clone_directory', 'update_channel']) if (config.preferences[key] !== undefined && typeof config.preferences[key] !== 'string') throw new Error(`preferences.${key} must be a string.`)
    for (const [key, allowed] of Object.entries({ language: ['en', 'zh-CN', 'system'], tab_layout: ['sidebar'], dev_tools_mode: ['inline', 'popout'], bookmark_bar_visibility: ['always', 'newtab', 'never'], enter_during_turn: ['queue', 'steer'], secure_dns: ['off', 'automatic', 'secure'] })) {
      if (config.preferences[key] !== undefined && (typeof config.preferences[key] !== 'string' || !allowed.includes(config.preferences[key]))) throw new Error(`Invalid preferences.${key}.`)
    }
    const port = config.preferences.dev_server_port
    if (port !== undefined && (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('preferences.dev_server_port must be an integer from 1 to 65535.')
    for (const key of ['enabled_cursor_models', 'stale_resume_warning_dismissed_providers']) {
      const value = config.preferences[key]
      if (value !== undefined && (!Array.isArray(value) || !value.every(item => typeof item === 'string'))) throw new Error(`preferences.${key} must be an array of strings.`)
    }
  }
  if (config.profiles !== undefined) {
    if (!isConfigRecord(config.profiles)) throw new Error('profiles must be a table.')
    for (const [id, profile] of Object.entries(config.profiles)) {
      if (!isConfigRecord(profile)) throw new Error(`profiles.${id} must be a table.`)
      for (const key of ['name', 'avatar', 'color']) if (profile[key] !== undefined && (typeof profile[key] !== 'string' || key === 'name' && !profile[key])) throw new Error(`profiles.${id}.${key} must be a string${key === 'name' ? ' that is not empty' : ''}.`)
      if (profile.password_save_prompts_enabled !== undefined && typeof profile.password_save_prompts_enabled !== 'boolean') throw new Error(`profiles.${id}.password_save_prompts_enabled must be true or false.`)
      if (profile.search_provider !== undefined && (!isConfigRecord(profile.search_provider) || ['id', 'name', 'searchUrlTemplate'].some(key => typeof (profile.search_provider as Record<string, unknown>)[key] !== 'string'))) throw new Error(`profiles.${id}.search_provider needs id, name and searchUrlTemplate strings.`)
      if (profile.extension_access !== undefined) {
        const access = profile.extension_access
        if (!isConfigRecord(access) || !['enabled', 'disabled'].includes(String(access.regular)) || !['enabled', 'disabled'].includes(String(access.privateBrowsing)) || access.privateAllowedExtensionIds !== undefined && (!Array.isArray(access.privateAllowedExtensionIds) || !access.privateAllowedExtensionIds.every(value => typeof value === 'string'))) throw new Error(`profiles.${id}.extension_access is invalid.`)
      }
      if (profile.content_blocking !== undefined && (!isConfigRecord(profile.content_blocking) || Object.values(profile.content_blocking).some(value => typeof value !== 'boolean'))) throw new Error(`profiles.${id}.content_blocking values must be booleans.`)
    }
  }
  if (isConfigRecord(config.appearance) && config.appearance.app_icon !== undefined && !isAppIconId(config.appearance.app_icon)) throw new Error('appearance.app_icon must name a bundled app icon.')
  if (isConfigRecord(config.appearance) && config.appearance.theme !== undefined && !['system', 'light', 'dark'].includes(String(config.appearance.theme))) throw new Error('appearance.theme must be system, light or dark.')
  if (isConfigRecord(config.chat)) {
    for (const [key, value] of Object.entries(config.chat)) {
      if (['default_model', 'effort', 'speed', 'permissions'].includes(key) && typeof value !== 'string') throw new Error(`chat.${key} must be a string.`)
    }
    if (config.chat.permissions !== undefined && !isAgentPermissionSetting(config.chat.permissions)) throw new Error('Invalid chat.permissions.')
  }
  if (config.actions !== undefined) validateActionsConfiguration(config.actions)
  const actions = config.actions as ActionsConfiguration | undefined
  const ids = new Set<string>([...BROWSER_SHORTCUTS.map(action => action.id), ...(actions?.custom ?? []).map(action => action.id)])
  const used = new Map<string, string>()
  if (isConfigRecord(config.shortcuts)) for (const [id, keys] of Object.entries(config.shortcuts)) {
    if (!ids.has(id)) throw new Error(`Unknown shortcut action: ${id}`)
    const builtin = BROWSER_SHORTCUTS.find(action => action.id === id)
    if (builtin && !isShortcutRemappable(builtin)) throw new Error(`${id} is not remappable.`)
    if (!Array.isArray(keys) || keys.length > 8) throw new Error(`shortcuts.${id} must be an array of up to 8 shortcuts.`)
    for (const key of keys) {
      const normalized = typeof key === 'string' ? normalizeAcceleratorForElectron(key) : null
      const comparisonKey = normalizeAcceleratorForCompare(normalized)
      const parsed = normalized ? parseAccelerator(normalized) : null
      if (!normalized || !comparisonKey || !parsed || (!parsed.modifiers.length && !/^F\d{1,2}$/.test(parsed.key) && !['Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown'].includes(parsed.key))) throw new Error(`Invalid shortcut for ${id}: include a modifier key.`)
      const reserved = buildConflictList(id as BrowserShortcutId, normalized, {}).find(conflict => conflict.severity === 'blocked' && conflict.kind !== 'command')
      if (reserved) throw new Error(`${normalized} is reserved for ${reserved.label}.`)
      const conflict = used.get(comparisonKey)
      if (conflict && conflict !== id) throw new Error(`Shortcut conflict: ${id} and ${conflict} both use ${normalized}.`)
      used.set(comparisonKey, id)
    }
  }
  for (const action of BROWSER_SHORTCUTS) {
    if (!isShortcutEnabledOnPlatform(action) || isConfigRecord(config.shortcuts) && Object.hasOwn(config.shortcuts, action.id)) continue
    for (const defaultKey of [getDefaultShortcutAccelerator(action.id), ...(action.alternateAccelerators ?? [])]) {
      const key = normalizeAcceleratorForCompare(defaultKey)
      const conflict = key && used.get(key)
      if (conflict && conflict !== action.id) throw new Error(`Shortcut conflict: ${conflict} uses the default for ${action.id}. Rebind ${action.id} or set it to [].`)
    }
  }
  if (isConfigRecord(config.shortcut_conflicts)) for (const [id, policy] of Object.entries(config.shortcut_conflicts)) {
    if (!ids.has(id) || !['radius-first', 'website-first', 'prompt-after-website'].includes(String(policy))) throw new Error(`Invalid shortcut conflict policy for ${id}.`)
  }
}

export interface ConfigMigrationSource { path: string; kind: 'settings' | 'preferences' | 'keybindings' | 'profiles' }

/** One process owns writes. Reads are cached; malformed edits never replace the
 * last valid snapshot, and GUI writes refuse to overwrite malformed source. */
export class RadiusConfigFile {
  private snapshot: RadiusConfiguration = {}
  private source: string | undefined
  private signature = ''
  private initialized = false
  private listeners = new Set<() => void>()
  private watcher: FSWatcher | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private get migrationReceipt(): string { return join(dirname(this.path), 'state', 'config-migration-v1.json') }
  diagnostic: string | null = null

  constructor(readonly path: string, private readonly migrations: ConfigMigrationSource[] = []) {}

  read(force = false): RadiusConfiguration {
    if (!this.initialized) {
      try { this.migrate(); this.initialized = true }
      catch { return this.snapshot }
    }
    try {
      const stat = existsSync(this.path) ? statSync(this.path) : null
      const signature = stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : 'missing'
      if (!force && signature === this.signature) return this.snapshot
      this.signature = signature
      if (stat && stat.size > 1_048_576) throw new Error('Configuration exceeds 1 MiB.')
      const source = stat ? readFileSync(this.path, 'utf8') : ''
      const next = parse(migrateRetiredTerminalConfig(source))
      validateRadiusConfiguration(next)
      this.snapshot = next; this.source = source; this.diagnostic = null
      if (!existsSync(this.migrationReceipt)) writeUtf8Atomic(this.migrationReceipt, '{"version":1}\n')
    } catch (error) {
      this.diagnostic = `${this.path}: ${error instanceof Error ? error.message : 'Cannot read configuration.'}`
    }
    return this.snapshot
  }

  update(changes: Array<{ path: string[]; value: unknown }>): void {
    this.read(true)
    if (this.diagnostic) throw new Error(this.diagnostic)
    const original = this.source ?? ''
    let source = migrateRetiredTerminalConfig(original)
    for (const change of changes) source = patchConfigToml(source, change.path, change.value ?? undefined)
    if (source === original) return
    validateRadiusConfiguration(parse(source))
    // Detect an editor save between the read and write; never silently clobber it.
    if ((existsSync(this.path) ? readFileSync(this.path, 'utf8') : '') !== original) throw new Error('config.toml changed while saving. Try again.')
    writeUtf8Atomic(this.path, source)
    this.read(true)
    this.notify()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  startWatching(): () => void {
    this.read()
    if (this.watcher) return () => {}
    this.watcher = watch(dirname(this.path), (_type, name) => {
      if (name && name.toString() !== this.path.split('/').at(-1)) return
      clearTimeout(this.timer)
      this.timer = setTimeout(() => {
        const before = this.source, diagnostic = this.diagnostic
        this.read(true)
        if (before !== this.source || diagnostic !== this.diagnostic) this.notify()
      }, 150)
    })
    this.watcher.on('error', () => {
      this.diagnostic = `${this.path}: Live reload stopped; reopen Radius to resume.`
      this.watcher?.close(); this.watcher = null; this.notify()
    })
    return () => { clearTimeout(this.timer); this.watcher?.close(); this.watcher = null }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try { listener() } catch (error) { console.error('[config] subscriber failed', error) }
    }
  }

  private migrate(): void {
    if (existsSync(this.path)) return
    let source = '# Radius settings, keyboard shortcuts and Actions.\nversion = 1\n'
    try {
      for (const migration of existsSync(this.migrationReceipt) ? [] : this.migrations) {
        if (!existsSync(migration.path)) continue
        const raw = readFileSync(migration.path, 'utf8')
        const value = migration.kind === 'settings' ? parse(raw) : JSON.parse(raw)
        if (!isConfigRecord(value)) continue
        try { copyFileSync(migration.path, `${migration.path}.pre-config-toml.bak`, constants.COPYFILE_EXCL) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
        if (migration.kind === 'settings') {
          // Preserve hand-authored settings and their comments verbatim.
          source = Object.hasOwn(value, 'version') ? raw : `${source}\n${raw}\n`
        } else if (migration.kind === 'preferences') {
          for (const [key, setting] of Object.entries(value)) if (setting != null && !RUNTIME_PREFERENCE_KEYS.has(key)) {
            if (key === 'hideOpenAIReasoningEvents' && typeof value.hideReasoningEvents === 'boolean') continue
            const canonicalKey = key === 'hideOpenAIReasoningEvents' ? 'hideReasoningEvents' : key
            source = patchConfigToml(source, preferenceConfigPath(canonicalKey), key === 'tabLayout' ? 'sidebar' : setting)
          }
        } else if (migration.kind === 'profiles') {
          if (Array.isArray(value.profiles)) for (const profile of value.profiles) {
            if (!isConfigRecord(profile) || typeof profile.id !== 'string' || profile.offTheRecord) continue
            for (const field of ['name', 'avatar', 'color', 'searchProvider', 'passwordSavePromptsEnabled', 'extensionAccess']) {
              if (profile[field] !== undefined) source = patchConfigToml(source, ['profiles', profile.id, field.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)], profile[field])
            }
          }
          if (typeof value.defaultProfileId === 'string') source = patchConfigToml(source, ['browser', 'default_profile'], value.defaultProfileId)
        } else {
          const platforms = isConfigRecord(value.platforms) ? value.platforms : {}
          const current = (isConfigRecord(platforms[process.platform]) ? platforms[process.platform] : {}) as Record<string, unknown>
          if (isConfigRecord(current.overrides)) for (const [id, key] of Object.entries(current.overrides)) {
            if (id === 'terminal.toggle' || BROWSER_SHORTCUTS.some(action => action.id === id)) source = patchConfigToml(source, ['shortcuts', id], typeof key === 'string' ? [key] : [])
          }
          if (isConfigRecord(current.conflictPolicies)) for (const [id, policy] of Object.entries(current.conflictPolicies)) {
            // Match override migration: retired commands must not invalidate
            // unrelated settings. terminal.toggle has an explicit migration.
            if (id === 'terminal.toggle' || BROWSER_SHORTCUTS.some(action => action.id === id)) source = patchConfigToml(source, ['shortcut_conflicts', id], policy)
          }
        }
      }
      source = migrateRetiredTerminalConfig(source)
      validateRadiusConfiguration(parse(source))
      writeUtf8Atomic(this.path, source)
    } catch (error) {
      this.diagnostic = `Could not migrate Radius settings: ${error instanceof Error ? error.message : 'unknown error'}. Original files were preserved.`
      // Do not write a partial migration or silently replace user preferences.
      throw new Error(this.diagnostic)
    }
  }
}
