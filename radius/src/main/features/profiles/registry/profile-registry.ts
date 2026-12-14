import type { BrowserShellProfileRecord } from '@shared/profiles/contracts'
import { isProfileColorId } from '@shared/profiles/palette'

import { loadProfiles, saveProfiles, saveProfileRuntimeState } from './profile-store'
import { configuredProfile, configuredDefaultProfile } from '@main/features/settings/profile-config'
import type { ProfileStoreData } from './types'
import { nuxProfileDebug } from '@main/features/nux/nux-profile-debug'

export type ProfileRegistry = {
  hasProfile: (profileId: string) => boolean
  listProfiles: () => BrowserShellProfileRecord[]
  getProfile: (profileId: string) => BrowserShellProfileRecord | null
  getDefaultProfileId: () => string | null
  upsertProfile: (profile: BrowserShellProfileRecord) => BrowserShellProfileRecord
  upsertProfiles?: (profiles: readonly BrowserShellProfileRecord[]) => void
  renameProfile: (profileId: string, name: string) => BrowserShellProfileRecord | null
  setProfileColor: (profileId: string, color: string) => BrowserShellProfileRecord | null
  setDefaultProfile: (profileId: string) => BrowserShellProfileRecord | null
  removeProfile: (profileId: string) => BrowserShellProfileRecord | null
  markOpened: (profileId: string, openedAtMs?: number) => BrowserShellProfileRecord | null
}

function sortProfiles(
  profiles: BrowserShellProfileRecord[],
  defaultProfileId: string | null,
): BrowserShellProfileRecord[] {
  return [...profiles].sort((a, b) => {
    if (a.id === defaultProfileId && b.id !== defaultProfileId) {
      return -1
    }
    if (b.id === defaultProfileId && a.id !== defaultProfileId) {
      return 1
    }
    return a.createdAtMs - b.createdAtMs
  })
}

function resolveDefaultProfileId(
  profiles: BrowserShellProfileRecord[],
  preferredDefaultProfileId?: string,
): string | null {
  if (preferredDefaultProfileId && profiles.some((profile) => profile.id === preferredDefaultProfileId)) {
    return preferredDefaultProfileId
  }

  if (profiles.some((profile) => profile.id === 'default')) {
    return 'default'
  }

  return profiles[0]?.id ?? null
}

export function createProfileRegistry(
  options: {
    initialData?: ProfileStoreData
    persist?: (data: ProfileStoreData) => void
  } = {},
): ProfileRegistry {
  const initialData = options.initialData ?? loadProfiles()
  let profiles = initialData.profiles.map((profile) => ({ ...profile }))
  let defaultProfileId = resolveDefaultProfileId(profiles, initialData.defaultProfileId)
  profiles = sortProfiles(profiles, defaultProfileId)
  const view = (profile: BrowserShellProfileRecord) => options.initialData || options.persist ? { ...profile } : configuredProfile(profile)
  const refreshDefault = () => {
    if (!options.initialData && !options.persist) defaultProfileId = resolveDefaultProfileId(profiles, configuredDefaultProfile(defaultProfileId) ?? undefined)
  }

  const persist = () => {
    nuxProfileDebug('registry:persist-start', () => ({ defaultProfileId,
      profiles: profiles.map(profile => ({ id: profile.id, createdAtMs: profile.createdAtMs,
        defaultName: profile.name === 'Default', imported: !!profile.importedFrom })),
      caller: new Error().stack?.split('\n').slice(2, 8) }))
    defaultProfileId = resolveDefaultProfileId(profiles, defaultProfileId ?? undefined)
    profiles = sortProfiles(profiles, defaultProfileId)
    ;(options.persist ?? saveProfiles)({
      version: 1,
      profiles,
      defaultProfileId: defaultProfileId ?? undefined,
    })
    nuxProfileDebug('registry:persist-done', () => ({ defaultProfileId, profileIds: profiles.map(profile => profile.id) }))
  }

  return {
    hasProfile: profileId => profiles.some(profile => profile.id === profileId),
    listProfiles() {
      refreshDefault()
      return sortProfiles(profiles.map(view), defaultProfileId)
    },
    getProfile(profileId) {
      const profile = profiles.find((entry) => entry.id === profileId)
      return profile ? view(profile) : null
    },
    getDefaultProfileId() {
      refreshDefault()
      return defaultProfileId
    },
    upsertProfile(profile) {
      refreshDefault()
      profiles = profiles.map(view)
      const existingIndex = profiles.findIndex((entry) => entry.id === profile.id)
      if (existingIndex >= 0) {
        profiles[existingIndex] = { ...profile }
      } else {
        profiles.push({ ...profile })
      }
      if (!defaultProfileId) {
        defaultProfileId = profile.id
      }
      persist()
      return { ...profile }
    },
    upsertProfiles(incoming) {
      refreshDefault()
      const merged = new Map(profiles.map(profile => [profile.id, view(profile)]))
      for (const profile of incoming) merged.set(profile.id, { ...profile })
      profiles = [...merged.values()]
      persist()
    },
    renameProfile(profileId, name) {
      const existing = this.getProfile(profileId)
      const trimmedName = name.trim()
      if (!existing || trimmedName.length === 0) {
        return null
      }

      return this.upsertProfile({
        ...existing,
        name: trimmedName,
      })
    },
    setProfileColor(profileId, color) {
      const existing = this.getProfile(profileId)
      if (!existing || !isProfileColorId(color)) {
        return null
      }

      if (existing.color === color) {
        return { ...existing }
      }

      return this.upsertProfile({
        ...existing,
        color,
      })
    },
    setDefaultProfile(profileId) {
      if (!profiles.some((entry) => entry.id === profileId)) {
        return null
      }

      profiles = profiles.map(view)
      defaultProfileId = profileId
      persist()
      return this.getProfile(profileId)
    },
    removeProfile(profileId) {
      refreshDefault()
      profiles = profiles.map(view)
      const removed = profiles.find((entry) => entry.id === profileId) ?? null
      if (!removed) {
        return null
      }

      profiles = profiles.filter((entry) => entry.id !== profileId)
      if (defaultProfileId === profileId) {
        defaultProfileId = resolveDefaultProfileId(profiles)
      }
      persist()
      return { ...removed }
    },
    markOpened(profileId, openedAtMs = Date.now()) {
      const index = profiles.findIndex(profile => profile.id === profileId)
      const existing = profiles[index]
      if (!existing) return null
      if (existing.lastOpenedAtMs === openedAtMs) return view(existing)
      const next = { ...existing, lastOpenedAtMs: openedAtMs }
      profiles[index] = next
      ;(options.persist ?? saveProfileRuntimeState)({
        version: 1, profiles, defaultProfileId: defaultProfileId ?? undefined,
      })
      return view(next)
    },
  }
}

let registrySingleton: ProfileRegistry | null = null

export function getProfileRegistry(): ProfileRegistry {
  if (!registrySingleton) {
    registrySingleton = createProfileRegistry()
  }
  return registrySingleton
}
