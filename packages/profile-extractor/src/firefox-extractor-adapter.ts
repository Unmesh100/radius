import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { discoverFirefoxProfiles, readFirefoxSession, readFirefoxProfile, firefoxBookmarksForDestination,
  type FirefoxSession, type FirefoxWarning } from './firefox-reader.js'
import type { BrowserDiscoveryResult, BrowserProfileExtraction, ExtractedBookmarkFolder, ExtractedBookmarkNode,
  ExtractedProfileCandidate, ExtractedTabsSnapshot, ExtractProfilesOptions, ProfileExtractorWarning, SurfaceAvailability } from './types.js'

const warningsFor = (warnings: FirefoxWarning[]): ProfileExtractorWarning[] => warnings.map(warning => ({ ...warning, browser: 'firefox', recoverable: true }))

/** Radius has no container-account mapping yet. Never put a scoped/private tab
 * into the default account: retain the source reader's metadata and report the exclusion. */
export function firefoxTabsForRadius(source: FirefoxSession): { snapshot: ExtractedTabsSnapshot; warnings: ProfileExtractorWarning[] } {
  const indexes = new Map<number, number>()
  const tabs = source.tabs.flatMap((tab, index) => {
    if (tab.requiresIsolatedDestination) return []
    indexes.set(index, indexes.size)
    const { scope: _scope, requiresIsolatedDestination: _isolated, ...entry } = tab
    return [entry]
  })
  const groups = source.groups.flatMap(group => {
    const tabIndexes = group.tabIndexes.flatMap(index => indexes.has(index) ? [indexes.get(index)!] : [])
    return tabIndexes.length ? [{ ...group, tabIndexes }] : []
  })
  const skipped = source.tabs.length - tabs.length
  return { snapshot: { version: 1, tabs, groups,
    activeTabIndex: source.activeTabIndex === null ? null : indexes.get(source.activeTabIndex) ?? null },
    warnings: skipped ? [{ code: 'firefox_scoped_tabs_skipped', surface: 'tabs', browser: 'firefox',
      message: `${skipped} container/private/partitioned Firefox tabs were not imported because their isolated destination is not supported. No tabs were moved into the default account.` }] : [] }
}

export function discoverFirefoxExtractorProfiles(home: string): BrowserDiscoveryResult {
  const root = join(home, 'Library', 'Application Support', 'Firefox')
  if (!existsSync(root)) return { profiles: [], warnings: [] }
  const discovery = discoverFirefoxProfiles(root)
  const warnings = warningsFor(discovery.warnings)
  const profiles: ExtractedProfileCandidate[] = []
  for (const profile of discovery.data) {
    if (!existsSync(profile.path)) {
      warnings.push({ browser: 'firefox', surface: 'profiles', code: 'firefox_profile_missing', message: `The indexed Firefox profile ${profile.name} is unavailable. No other profile was substituted.` })
      continue
    }
    const read = readFirefoxSession(profile.path)
    const mapped = firefoxTabsForRadius(read.data)
    const availability: SurfaceAvailability[] = [
      { surface: 'tabs', available: read.status !== 'unavailable' },
      { surface: 'tabGroups', available: mapped.snapshot.groups.length > 0 },
      { surface: 'bookmarks', available: existsSync(join(profile.path, 'places.sqlite')) },
      { surface: 'history', available: existsSync(join(profile.path, 'places.sqlite')) },
      { surface: 'cookies', available: existsSync(join(profile.path, 'cookies.sqlite')), requiresUserConsent: true },
      { surface: 'passwords', available: false, warning: 'Firefox passwords require a native NSS bridge, unavailable in this build.' },
    ]
    profiles.push({ id: `firefox:${profile.path}`, browser: 'firefox', browserName: 'Firefox', profileName: profile.name,
      profilePath: profile.path, userDataPath: root, availability,
      supportedSurfaces: availability.filter(entry => entry.available).map(entry => entry.surface),
      ...(read.status !== 'unavailable' ? { pendingTabsSnapshot: mapped.snapshot } : {}),
      warnings: [...warningsFor(read.warnings), ...mapped.warnings] })
  }
  return { profiles, warnings }
}

function folders(nodes: ExtractedBookmarkNode[]): ExtractedBookmarkFolder[] {
  return nodes.flatMap(node => node.type === 'folder' ? [node, ...folders(node.children)] : [])
}

export function extractFirefoxReaderProfile(profile: ExtractedProfileCandidate, options: ExtractProfilesOptions): BrowserProfileExtraction {
  const read = readFirefoxProfile(profile.profilePath, { stores: { tabs: true, bookmarks: options.includeBookmarks !== false,
    history: options.includeHistory !== false, cookies: options.includeCookies === true, passwords: options.includePasswords === true } })
  const mapped = firefoxTabsForRadius(read.tabs.data)
  const bookmarks = firefoxBookmarksForDestination(read.bookmarks.data)
  const cookieEntries = read.cookies.data.filter(cookie => !cookie.requiresIsolatedDestination).map(cookie => ({ ...cookie,
    sameSite: ({ unspecified: -1, no_restriction: 0, lax: 1, strict: 2 } as const)[cookie.sameSite],
  }))
  const warnings = [...profile.warnings, ...Object.values(read).flatMap(result => warningsFor(result.warnings)),
    ...mapped.warnings, ...warningsFor(bookmarks.warnings)]
  if (read.cookies.data.length > cookieEntries.length) warnings.push({ browser: 'firefox', surface: 'cookies', code: 'firefox_scoped_cookies_skipped',
    message: `${read.cookies.data.length - cookieEntries.length} scoped cookies were excluded from the default destination.` })
  return { version: 1, browser: 'firefox', browserName: profile.browserName, profileName: profile.profileName, profilePath: profile.profilePath,
    userDataPath: profile.userDataPath, extractedAt: new Date().toISOString(), supportedSurfaces: profile.supportedSurfaces,
    tabs: read.tabs.status === 'unavailable' ? null : mapped.snapshot, bookmarks: bookmarks.data, bookmarkFolders: folders(bookmarks.data),
    preferences: null, raw: {}, warnings,
    ...(options.includeHistory !== false ? { history: { count: read.history.data.length, entries: read.history.data } } : {}),
    ...(options.includeCookies === true ? { cookies: { count: cookieEntries.length, entries: cookieEntries } } : {}),
    ...(options.includePasswords === true ? { passwords: { count: 0, entries: [] } } : {}),
  }
}
