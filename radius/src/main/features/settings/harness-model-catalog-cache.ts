import { BrowserWindow } from 'electron'

import {
  AGENT_HARNESS_MODEL_CATALOG_SCHEMA_VERSION,
  agentHarnessModelCatalogCacheKey,
  agentHarnessModelCatalogCachePrefix,
  agentHarnessModelCatalogCacheScope,
  type AgentHarnessRuntimeProviderModelCatalog,
} from '@shared/agent-runtime/harness-model-catalog'
import { SETTINGS_PREFERENCES_UPDATED_EVENT } from '@shared/settings/channels'
import {
  getAgentHarnessSetupLane,
  getRuntimeManagedAgentSecretValues,
  listRuntimeManagedAgentExtensions,
} from '@main/lib/agent-runtime/extensions/service.ts'

import { getNativeSettingsPreferences, updateNativeSettingsPreferences } from './settings-preferences-store'
import { getSettingsPreferencesPayload } from './settings-preferences-payload'
import { createHarnessModelCatalogRefresher } from './harness-model-catalog-refresh'

function broadcastSettingsPreferences(): void {
  const preferences = getSettingsPreferencesPayload()
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    window.webContents.send(SETTINGS_PREFERENCES_UPDATED_EVENT, preferences)
  }
}

export function cacheHarnessModelCatalog(
  catalog: AgentHarnessRuntimeProviderModelCatalog | undefined,
): void {
  if (!catalog) return
  const catalogToCache = {
    ...catalog,
    schemaVersion: AGENT_HARNESS_MODEL_CATALOG_SCHEMA_VERSION,
  }
  const credentialSource = catalogToCache.credentialSource ?? catalogToCache.models[0]?.credentialSource
  const cacheScope = agentHarnessModelCatalogCacheScope(catalogToCache.provider, credentialSource)
  const cacheKey = agentHarnessModelCatalogCacheKey(
    catalogToCache.provider,
    credentialSource,
    catalogToCache.cacheFingerprint,
  )
  const byCredentialSource = {
    ...getNativeSettingsPreferences().agentHarnessModelCatalogsByCredentialSource,
  }
  const cachePrefix = agentHarnessModelCatalogCachePrefix(catalogToCache.provider, credentialSource)
  for (const existingKey of Object.keys(byCredentialSource)) {
    if (existingKey.startsWith(cachePrefix)) delete byCredentialSource[existingKey]
  }
  byCredentialSource[cacheKey] = catalogToCache
  updateNativeSettingsPreferences({
    agentHarnessModelCatalogs: {
      ...getNativeSettingsPreferences().agentHarnessModelCatalogs,
      [catalogToCache.provider]: catalogToCache,
    },
    agentHarnessModelCatalogsByCredentialSource: {
      ...byCredentialSource,
    },
    agentHarnessModelCatalogActiveCacheKeys: {
      ...getNativeSettingsPreferences().agentHarnessModelCatalogActiveCacheKeys,
      [cacheScope]: cacheKey,
    },
  })
  broadcastSettingsPreferences()
  // A settings submit that just fetched this catalog also fires an
  // agent-auth change; marking fresh keeps that trigger from refetching.
  harnessModelCatalogRefresher.markFresh(catalogToCache.provider, credentialSource)
}

export function clearCachedHarnessModelCatalog(provider: string, credentialSource?: string): void {
  const catalogs = { ...getNativeSettingsPreferences().agentHarnessModelCatalogs }
  delete catalogs[provider]
  const byCredentialSource = { ...getNativeSettingsPreferences().agentHarnessModelCatalogsByCredentialSource }
  const activeCacheKeys = { ...getNativeSettingsPreferences().agentHarnessModelCatalogActiveCacheKeys }
  if (credentialSource) {
    const scope = agentHarnessModelCatalogCacheScope(provider, credentialSource)
    const cachePrefix = agentHarnessModelCatalogCachePrefix(provider, credentialSource)
    for (const key of Object.keys(byCredentialSource)) {
      if (key.startsWith(cachePrefix)) delete byCredentialSource[key]
    }
    delete activeCacheKeys[scope]
  } else {
    for (const key of Object.keys(byCredentialSource)) {
      if (key.startsWith(`v`) && key.includes(`:${provider}:`)) delete byCredentialSource[key]
    }
    for (const scope of Object.keys(activeCacheKeys)) {
      if (scope.startsWith(`${provider}:`)) delete activeCacheKeys[scope]
    }
  }
  updateNativeSettingsPreferences({
    agentHarnessModelCatalogs: catalogs,
    agentHarnessModelCatalogsByCredentialSource: byCredentialSource,
    agentHarnessModelCatalogActiveCacheKeys: activeCacheKeys,
  })
  broadcastSettingsPreferences()
}

const harnessModelCatalogRefresher = createHarnessModelCatalogRefresher({
  listExtensions: listRuntimeManagedAgentExtensions,
  cacheCatalog: cacheHarnessModelCatalog,
  warn: (message, error) => console.warn(message, error),
  now: Date.now,
  resolveInput: async (extension) => {
    const preferences = getNativeSettingsPreferences()
    const preferredLane = preferences.agentHarnessActiveSetupLanes[extension.id]
    const resolved = getAgentHarnessSetupLane(extension.provider, preferredLane)
    const setupLaneId = resolved?.lane.id
    const secretValues = await getRuntimeManagedAgentSecretValues(extension.provider, setupLaneId)
    return {
      preferences,
      setupLaneId,
      credentialSource: resolved?.lane.credentialSource,
      ...(Object.keys(secretValues).length > 0 ? { secretValues } : {}),
    }
  },
})

export function scheduleHarnessModelCatalogRefresh(): void {
  void harnessModelCatalogRefresher.refresh().catch((error) => {
    console.warn('[browser-shell:harness-model-catalog] refresh failed:', error)
  })
}
