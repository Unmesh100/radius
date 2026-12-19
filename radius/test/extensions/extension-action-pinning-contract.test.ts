import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { electronSourceTest as test } from '../helpers/electron-source'
import { resolveElectronSourcePath } from '../helpers/electron-source.ts'

const radiusRoot = resolve(import.meta.dirname, '..', '..')
const repoRoot = resolve(radiusRoot, '..')

function radiusSource(path: string): string {
  return readFileSync(resolve(radiusRoot, path), 'utf8')
}

function repoSource(path: string): string {
  return readFileSync(path.startsWith('electron-dev/src/')
    ? resolveElectronSourcePath(path.slice('electron-dev/src/'.length))
    : resolve(repoRoot, path), 'utf8')
}

test('Radius extension action contracts expose Chromium pinning state', () => {
  const contractsSource = radiusSource('src/shared/browser-extensions/action-contracts.ts')

  assert.match(contractsSource, /EXTENSION_ACTIONS_SET_PINNED_CHANNEL/)
  assert.match(contractsSource, /EXTENSION_ACTIONS_SHOW_MENU_CHANNEL/)
  assert.match(contractsSource, /pinned: boolean/)
  assert.match(contractsSource, /toolbarOrder: number/)
  assert.match(contractsSource, /BrowserShellExtensionActionSetPinnedRequest/)
  assert.match(contractsSource, /BrowserShellExtensionActionSetPinnedResponse/)
  assert.match(contractsSource, /BrowserShellExtensionActionMenuShowRequest/)
  assert.match(contractsSource, /BrowserShellExtensionActionMenuShowResponse/)
  assert.match(contractsSource, /kind\?: 'actions' \| 'pinning'/)
  assert.match(contractsSource, /'preferences-updated'/)
})

test('Radius main process preserves and writes extension action pinning prefs', () => {
  const normalizationSource = radiusSource('src/main/features/browser-extensions/lib/action-normalization.ts')
  const actionsSource = radiusSource('src/main/features/browser-extensions/extension-actions.ts')

  assert.match(normalizationSource, /setActionPinned\?: \(extensionId: string, pinned: boolean\) => boolean/)
  assert.match(normalizationSource, /pinned: raw\.pinned === true/)
  assert.match(normalizationSource, /toolbarOrder: integerFromUnknown\(raw\.toolbarOrder\) \?\? 0/)

  assert.match(actionsSource, /EXTENSION_ACTIONS_SET_PINNED_CHANNEL/)
  assert.match(actionsSource, /extensions\.setActionPinned\(extensionId, request\?\.pinned === true\)/)
  assert.match(actionsSource, /EXTENSION_ACTIONS_SHOW_MENU_CHANNEL/)
  assert.match(actionsSource, /showExtensionActionsMenu\(sourceWindow, request\)/)
  assert.match(actionsSource, /eventName: 'extension-action-preferences-updated'/)
  assert.match(actionsSource, /reason: 'preferences-updated'/)
})

test('browser imports mirror source pinning and pin extensions with unknown state', () => {
  const extensionImportSource = radiusSource('src/main/features/profiles/import/browser-extension-import.ts')

  assert.match(extensionImportSource, /setActionPinned\?: \(extensionId: string, pinned: boolean\) => boolean/)
  assert.match(extensionImportSource, /function pinImportedExtensionAction/)
  assert.match(extensionImportSource, /extensions\.setActionPinned\?\.\(extension\.id, pinned\)/)
  assert.match(
    extensionImportSource,
    /pinImportedExtensionAction\(ses\.extensions, extension, installation\.pinnedInSource \?\? true\)/,
  )
})

test('Radius preload and renderer expose pin and unpin controls', () => {
  const preloadSource = radiusSource('src/preload/lib/browser-shell.ts')
  const globalSource = radiusSource('src/renderer/global.d.ts')
  const toolbarSource = radiusSource('src/renderer/features/browser-extensions/components/extension-action-toolbar.tsx')
  const topBarSource = radiusSource('src/renderer/features/shell/components/browser-top-bar.tsx')
  const menuSource = radiusSource('src/main/features/browser-extensions/lib/action-context-menu.ts')
  const nativeBridgeSource = radiusSource('src/main/features/settings/native-settings-bridge.ts')
  const nativeMenuSource = radiusSource('native/macos-settings/src/menus/extension_actions_menu_napi.inc.mm')
  const nativeModuleSource = radiusSource('native/macos-settings/src/bridge/napi/module_init.inc.mm')

  assert.match(preloadSource, /setPinned: \(request: BrowserShellExtensionActionSetPinnedRequest\)/)
  assert.match(preloadSource, /showMenu: \(request: BrowserShellExtensionActionMenuShowRequest\)/)
  assert.match(globalSource, /setPinned: \(/)
  assert.match(globalSource, /showMenu: \(/)
  assert.match(toolbarSource, /const pinnedActions = React\.useMemo/)
  assert.doesNotMatch(toolbarSource, /browser-extension-action-menu-button/)
  assert.doesNotMatch(toolbarSource, /<Puzzle/)
  assert.match(topBarSource, /showExtensionPinningMenu/)
  assert.match(topBarSource, /kind: 'pinning'/)
  assert.match(topBarSource, /window\.browserShell\.extensionActions\.showMenu\(/)
  assert.match(toolbarSource, /window\.browserShell\.extensionActions\.setPinned\(/)
  assert.match(toolbarSource, /actions: visibleActions\.map/)
  assert.doesNotMatch(toolbarSource, /data-testid="browser-extension-action-menu"/)
  assert.match(menuSource, /export function showExtensionActionsMenu/)
  assert.match(menuSource, /createMacNativeSettingsBridge\(\)/)
  assert.match(menuSource, /label: t\('contextMenu\.extension\.extensions'\)/)
  assert.match(menuSource, /type: 'checkbox'/)
  assert.match(nativeBridgeSource, /showExtensionActionsMenu/)
  assert.match(nativeModuleSource, /"showExtensionActionsMenu"/)
  assert.match(nativeMenuSource, /NSMenu\* menu = \[\[NSMenu alloc\] init\]/)
  assert.match(nativeMenuSource, /popUpMenuPositioningItem:nil/)
  assert.match(nativeMenuSource, /pinningOnly/)
  assert.match(nativeMenuSource, /@"Extensions" : @"Pin to Toolbar"/)
  assert.match(
    menuSource,
    /label: pinned \? t\('contextMenu\.extension\.unpinFromToolbar'\) : t\('contextMenu\.extension\.pinToToolbar'\)/,
  )
})

test('Electron fork action API reads and broadcasts the same pinning pref', () => {
  const actionApiSource = repoSource(
    'electron-dev/src/electron/shell/browser/extensions/api/extension_action/extension_action_api.cc',
  )
  const sessionExtensionsSource = repoSource(
    'electron-dev/src/electron/shell/browser/api/electron_api_extensions.cc',
  )
  const developerPrivateSource = repoSource(
    'electron-dev/src/electron/shell/browser/extensions/api/developer_private/developer_private_api.cc',
  )
  const actionSchemaSource = repoSource(
    'electron-dev/src/electron/shell/common/extensions/api/action.json',
  )

  assert.match(actionApiSource, /CreateActionUserSettings/)
  assert.match(actionApiSource, /prefs->GetPinnedExtensions\(\)/)
  assert.match(actionApiSource, /"action\.onUserSettingsChanged"/)
  assert.match(actionSchemaSource, /"name": "onUserSettingsChanged"/)
  assert.match(sessionExtensionsSource, /action_pref_change_registrar_\.Add\(\s*extensions::pref_names::kPinnedExtensions/s)
  assert.match(sessionExtensionsSource, /void Extensions::OnPinnedExtensionsPrefChanged\(\)/)
  assert.match(sessionExtensionsSource, /Emit\("extension-action-preferences-updated"/)
  assert.match(sessionExtensionsSource, /DispatchExtensionActionUserSettingsChanged\(browser_context\(\), extension_id,\s*is_pinned\)/s)
  assert.match(sessionExtensionsSource, /SetActionPinned/)
  assert.match(developerPrivateSource, /info\.Set\("pinnedToToolbar"/)
  assert.match(developerPrivateSource, /update\.FindBool\("pinnedToToolbar"\)/)
  assert.match(developerPrivateSource, /SetExtensionActionPinned\(browser_context\(\), \*extension_id,\s*\*pinned_to_toolbar\)/s)
  assert.match(developerPrivateSource, /prefs->SetPinnedExtensions\(pinned_extensions\)/)
})
