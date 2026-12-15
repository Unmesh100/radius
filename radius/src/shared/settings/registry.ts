import type {
  NativeSettingsToolbarItemSnapshot,
  SettingsGroupDefinition,
  SettingsGroupId,
  SettingsSectionDefinition,
  SettingsSectionId,
} from './types'
import { isSettingsSectionAvailable } from './availability'

export const SETTINGS_GROUP_DEFINITIONS: SettingsGroupDefinition[] = [
  { id: 'general', label: 'General', icon: 'sliders' },
  { id: 'command-palette', label: 'Field', icon: 'search' },
  { id: 'appearance', label: 'Appearance', icon: 'tabs' },
  { id: 'extensions', label: 'Extensions', icon: 'cpu' },
  { id: 'account', label: 'Account', icon: 'account' },
  { id: 'tabs', label: 'Tabs', icon: 'tabs' },
  { id: 'privacy', label: 'Privacy', icon: 'privacy' },
  { id: 'passwords', label: 'Passwords', icon: 'key' },
  { id: 'autofill', label: 'Autofill', icon: 'creditcard' },
  { id: 'profiles', label: 'Profiles', icon: 'users' },
  { id: 'spaces', label: 'Spaces', icon: 'tabs' },
  { id: 'memory', label: 'Memory', icon: 'memory' },
  { id: 'chat', label: 'AI', icon: 'providers' },
  { id: 'shortcuts', label: 'Shortcuts', icon: 'keyboard' },
  { id: 'advanced', label: 'Developers', icon: 'sliders' },
  { id: 'about', label: 'About', icon: 'info' },
]

export const SETTINGS_SECTION_DEFINITIONS: SettingsSectionDefinition[] = [
  { id: 'command-palette', label: 'Field', groupId: 'command-palette', aliases: ['field', 'search-sites'], icon: 'search', showInSidebar: true, showInNativeGroup: true },
  { id: 'search-sites', label: 'Search', groupId: 'command-palette', icon: 'search', showInSidebar: false, showInNativeGroup: false },
  { id: 'saved-data', label: 'Saved in Radius', groupId: 'passwords', icon: 'key', showInSidebar: false, showInNativeGroup: false },
  { id: 'passwords', label: 'Passwords', groupId: 'passwords', icon: 'key', aliases: ['password', 'password-manager'], showInSidebar: false, showInNativeGroup: false },
  { id: 'autofill', label: 'Autofill', groupId: 'autofill', icon: 'creditcard', aliases: ['cards', 'addresses', 'payments'], showInSidebar: true, showInNativeGroup: true },
  { id: 'imports', label: 'Bring In', groupId: 'general', icon: 'users', aliases: ['import', 'bring-in'], showInSidebar: false, showInNativeGroup: false },
  { id: 'sync', label: 'Sync', groupId: 'account', icon: 'sliders', aliases: ['devices'], showInSidebar: true, showInNativeGroup: true },
  { id: 'spaces', label: 'Spaces', groupId: 'spaces', icon: 'tabs', aliases: ['space'], showInSidebar: true, showInNativeGroup: true },
  { id: 'general', label: 'General', groupId: 'general', icon: 'sliders', aliases: ['preferences'], showInSidebar: true, showInNativeGroup: true },
  { id: 'appearance', label: 'Appearance', groupId: 'appearance', icon: 'tabs', aliases: ['tabs', 'tab', 'layout', 'theme', 'display'], showInSidebar: true, showInNativeGroup: true },
  { id: 'extensions', label: 'Extensions', groupId: 'extensions', icon: 'cpu', aliases: ['extension', 'addons'], showInSidebar: true, showInNativeGroup: true },
  {
    id: 'account',
    label: 'Account',
    groupId: 'account',
    icon: 'account',
    aliases: ['user', 'login'],
    showInSidebar: false,
    showInNativeGroup: false,
  },
  {
    id: 'tabs',
    label: 'Tabs',
    groupId: 'tabs',
    icon: 'tabs',
    aliases: [],
    showInSidebar: false,
    showInNativeGroup: false,
  },
  {
    id: 'privacy',
    label: 'Privacy',
    groupId: 'privacy',
    icon: 'privacy',
    aliases: ['security', 'permissions'],
    showInSidebar: true,
    showInNativeGroup: true,
  },
  {
    id: 'shortcuts',
    label: 'Shortcuts',
    groupId: 'shortcuts',
    icon: 'keyboard',
    aliases: ['keyboard', 'keybindings', 'hotkeys'],
    showInSidebar: true,
    showInNativeGroup: true,
  },
  {
    id: 'memory',
    label: 'Memory',
    groupId: 'memory',
    icon: 'memory',
    aliases: ['performance', 'resources'],
    showInSidebar: true,
    showInNativeGroup: true,
  },
  {
    id: 'chat',
    label: 'AI',
    groupId: 'chat',
    icon: 'providers',
    aliases: ['provider', 'providers', 'inference', 'models', 'ai'],
    showInSidebar: true,
    showInNativeGroup: true,
  },
  {
    id: 'agents',
    label: 'AI',
    groupId: 'agents',
    icon: 'cpu',
    aliases: ['ai', 'mcp', 'skills'],
    showInSidebar: false,
    showInNativeGroup: false,
  },
  {
    id: 'profiles',
    label: 'Profiles',
    groupId: 'profiles',
    icon: 'users',
    aliases: ['browser', 'sessions'],
    showInSidebar: true,
    showInNativeGroup: true,
  },
  {
    id: 'advanced',
    label: 'Developers',
    groupId: 'advanced',
    icon: 'sliders',
    aliases: ['beta', 'project'],
    showInSidebar: true,
    showInNativeGroup: true,
  },
  {
    id: 'about',
    label: 'About',
    groupId: 'about',
    icon: 'info',
    aliases: ['about', 'version', 'updates'],
    showInSidebar: true,
    showInNativeGroup: true,
  },
]

export const SETTINGS_NAV_SECTION_GROUPS: SettingsSectionId[][] = [
  ['general', 'appearance', 'command-palette', 'sync', 'shortcuts'],
  ['chat', 'spaces', 'profiles'],
  ['autofill', 'privacy', 'extensions', 'advanced'],
  ['about'],
]

export const SETTINGS_NATIVE_TOOLBAR_ITEMS: NativeSettingsToolbarItemSnapshot[] = [
  { id: 'general', label: 'General', paneId: 'general', icon: 'gearshape' },
  { id: 'appearance', label: 'Appearance', paneId: 'appearance', icon: 'circle.lefthalf.filled' },
  { id: 'command-palette', label: 'Field', paneId: 'command-palette', icon: 'magnifyingglass' },
  { id: 'sync', label: 'Sync', paneId: 'sync', icon: 'arrow.triangle.2.circlepath' },
  { id: 'shortcuts', label: 'Shortcuts', paneId: 'shortcuts', icon: 'keyboard' },
  { id: 'chat', label: 'AI', paneId: 'chat', icon: 'character.cursor.ibeam' },
  { id: 'spaces', label: 'Spaces', paneId: 'spaces', icon: 'square.stack.3d.up' },
  { id: 'profiles', label: 'Profiles', paneId: 'profiles', icon: 'person.2' },
  { id: 'autofill', label: 'Autofill', paneId: 'autofill', icon: 'creditcard' },
  { id: 'privacy', label: 'Privacy', paneId: 'privacy', icon: 'hand.raised' },
  { id: 'extensions', label: 'Extensions', paneId: 'extensions', icon: 'puzzlepiece.extension' },
  { id: 'advanced', label: 'Developers', paneId: 'advanced', icon: 'slider.horizontal.3' },
  { id: 'about', label: 'About', paneId: 'about', icon: 'info.circle' },
]

export const SETTINGS_SECTION_LABELS = Object.fromEntries(
  SETTINGS_SECTION_DEFINITIONS.map((section) => [section.id, section.label])
) as Record<SettingsSectionId, string>

export const SETTINGS_GROUP_LABELS = Object.fromEntries(
  SETTINGS_GROUP_DEFINITIONS.map((group) => [group.id, group.label])
) as Record<SettingsGroupId, string>

export const SETTINGS_GROUP_SECTIONS = SETTINGS_GROUP_DEFINITIONS.reduce(
  (groups, group) => {
    groups[group.id] = SETTINGS_SECTION_DEFINITIONS.filter(
      (section) => section.groupId === group.id && section.showInNativeGroup
    ).map((section) => section.id)
    return groups
  },
  {} as Record<SettingsGroupId, SettingsSectionId[]>
)

export const SETTINGS_SECTIONS_BY_ID = Object.fromEntries(
  SETTINGS_SECTION_DEFINITIONS.map((section) => [section.id, section])
) as Record<SettingsSectionId, SettingsSectionDefinition>

const SETTINGS_ALIAS_LOOKUP = SETTINGS_SECTION_DEFINITIONS.reduce(
  (lookup, section) => {
    for (const alias of section.aliases ?? []) {
      lookup[alias] = section.id
    }
    return lookup
  },
  {} as Record<string, SettingsSectionId>
)

export function normalizeSettingsSection(section?: string): SettingsSectionId {
  if (!section) return 'general'
  const normalized = Object.hasOwn(SETTINGS_ALIAS_LOOKUP, section) ? SETTINGS_ALIAS_LOOKUP[section]
    : Object.hasOwn(SETTINGS_SECTIONS_BY_ID, section) ? section as SettingsSectionId : 'general'
  return isSettingsSectionAvailable(normalized) ? normalized : 'general'
}

export function getSettingsGroupForSection(section: SettingsSectionId): SettingsGroupId {
  return SETTINGS_SECTIONS_BY_ID[section]?.groupId ?? 'tabs'
}

export function getSectionsForGroup(groupId: SettingsGroupId): SettingsSectionId[] {
  return SETTINGS_GROUP_SECTIONS[groupId] ?? ['account']
}

export function getNativeToolbarItemIdForSection(section?: string): string {
  const normalizedSection = normalizeSettingsSection(section)
  const item = SETTINGS_NATIVE_TOOLBAR_ITEMS.find((toolbarItem) => toolbarItem.paneId === normalizedSection)
  return item?.id ?? (normalizedSection === 'search-sites' ? 'command-palette' : 'general')
}
