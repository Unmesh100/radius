import { getSpaceRegistry } from '@main/features/profiles/registry/space-store'
import { getPreferredSystemLocale } from '@main/lib/system-locale'
import { resolveRadiusLocale } from '@shared/i18n'
import { getPiRuntimeModelOverrides } from '@main/lib/pi/pi-auth'
import { listRuntimeManagedAgentRuntimeCatalogs } from '@main/lib/agent-runtime/extensions/service'
import { debugHarnessRuntime } from '@main/lib/agent-runtime/harness-debug-log'
import {
  agentHarnessModelCatalogCacheScope,
  agentHarnessModelCatalogsFromRuntimeCatalogs,
  AGENT_HARNESS_MODEL_CATALOG_SCHEMA_VERSION,
} from '@shared/agent-runtime/harness-model-catalog'
import { applyAgentHarnessModelPresentationPolicy } from '@shared/agent-runtime/harness-model-presentation-policy.ts'

import { isFocusModeTabsOverlayEnabled } from './feature-gates'
import { getNativeSettingsPreferences } from './settings-preferences-store'
import { readRadiusDeclaredChatDefaults } from './radius-settings-toml'
import { getAppearanceSnapshot } from '@main/features/appearance/appearance-controller'
import { getRadiusConfig } from './radius-config'
import { getBrowserKeybindingsSnapshot } from '@main/lib/keybindings/keybindings-store'

export function getSettingsPreferencesPayload(): Record<string, unknown> {
  const preferences = getNativeSettingsPreferences()
  const piRuntimeModelOverrides = getPiRuntimeModelOverrides()
  const preferencesWithRuntimeModels = {
    ...preferences,
    piRuntimeModelOverrides,
  }
  const agentHarnessRuntimeCatalogs = listRuntimeManagedAgentRuntimeCatalogs({
    preferences: preferencesWithRuntimeModels,
  })
  for (const [provider, catalog] of Object.entries(agentHarnessRuntimeCatalogs)) {
    if (!catalog) continue
    const credentialSource = catalog.credentialSource ?? catalog.models[0]?.credentialSource
    const cacheScope = agentHarnessModelCatalogCacheScope(provider, credentialSource)
    const activeCacheKey = preferences.agentHarnessModelCatalogActiveCacheKeys?.[cacheScope]
    const cached = activeCacheKey
      ? preferences.agentHarnessModelCatalogsByCredentialSource[activeCacheKey]
      : undefined
    const legacy = preferences.agentHarnessModelCatalogs[provider]
    const legacySource = legacy?.credentialSource ?? legacy?.models[0]?.credentialSource
    const cachedHasSyntheticNativeDefault = cached?.models.some((model) => model.nativeConfigurationDefaults === true)
    const legacyHasSyntheticNativeDefault = legacy?.models.some((model) => model.nativeConfigurationDefaults === true)
    if (
      cached
      && cached.schemaVersion === AGENT_HARNESS_MODEL_CATALOG_SCHEMA_VERSION
      && !cachedHasSyntheticNativeDefault
    ) {
      agentHarnessRuntimeCatalogs[provider] = applyAgentHarnessModelPresentationPolicy(cached)
    }
    else if (
      legacy
      && legacy.schemaVersion === AGENT_HARNESS_MODEL_CATALOG_SCHEMA_VERSION
      && legacySource === credentialSource
      && !legacyHasSyntheticNativeDefault
    ) {
      agentHarnessRuntimeCatalogs[provider] = applyAgentHarnessModelPresentationPolicy(legacy)
    }
    else agentHarnessRuntimeCatalogs[provider] = applyAgentHarnessModelPresentationPolicy(catalog)
  }
  debugHarnessRuntime('settings:runtime-catalog-built', {
    providerCount: Object.keys(agentHarnessRuntimeCatalogs).length,
    providers: Object.values(agentHarnessRuntimeCatalogs).map((catalog) => ({
      provider: catalog.provider,
      harnessId: catalog.harnessId,
      defaultModel: catalog.defaultModel,
      modelCount: catalog.models.length,
      chatModes: catalog.chatModes,
    })),
  })
  const {
    agentHarnessModelCatalogsByCredentialSource: _privateCatalogCache,
    agentHarnessModelCatalogActiveCacheKeys: _privateCatalogCacheKeys,
    ...rendererPreferences
  } = preferencesWithRuntimeModels
  return {
    ...rendererPreferences,
    actionsConfiguration: getRadiusConfig().read().actions ?? {},
    actionKeybindings: getBrowserKeybindingsSnapshot(),
    spaceCount: getSpaceRegistry().list().length,
    configurationPath: getRadiusConfig().path,
    configurationError: getRadiusConfig().diagnostic,
    appearanceSnapshot: getAppearanceSnapshot(),
    agentHarnessRuntimeCatalogs,
    agentHarnessModelCatalogs: agentHarnessModelCatalogsFromRuntimeCatalogs(agentHarnessRuntimeCatalogs),
    // Hand-declared new-chat identity from ~/.radius/config.toml; validated
    // against the catalogs renderer-side by the runtime-selection resolver.
    radiusChatDefaults: readRadiusDeclaredChatDefaults(),
    // Resolved once in main from the OS preferred language list so every
    // renderer agrees with main even when `navigator.language` or Chromium's
    // `--lang` UI locale differs.
    resolvedLanguage: resolveRadiusLocale(
      preferences.language,
      getPreferredSystemLocale(),
    ),
    // Resolved gate (env override + stored preference + build default) —
    // distinct from the raw `focusModeTabsOverlay` tri-state preference.
    focusModeTabsOverlayEnabled: isFocusModeTabsOverlayEnabled(preferences),
  }
}
