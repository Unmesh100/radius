import { electronWindowDriver, type NativeSessionWindow, type WindowSessionPolicy } from './electron-window-driver'
import type { WindowSplitPort } from './window-splits'
import { prepareWindowSplitUrl } from './split-url-policy'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import type { NewtabSeedResolver } from './split-url-policy'

/** Lazy application adapter. No renderer handles, layout synthesis or repair. */
export function windowSplitUrlCreator(window: NativeSessionWindow,
  policy: WindowSessionPolicy & Required<Pick<WindowSessionPolicy, 'requestFocus'>>,
  profileId: () => string, seed: NewtabSeedResolver): NonNullable<WindowSplitPort['openUrl']> {
  return async ({ model, tabId, direction, url, tabExtras, size, activeTab, authorized }) => {
    const profile = profileId()
    const current = () => !window.isDestroyed() && authorized() && profileId() === profile
    if (!current()) throw Error('Split creation is no longer authorized')
    const prepared = prepareWindowSplitUrl(model, tabId, url, tabExtras, profile, seed)
    const placement = { splitTabId: tabId, direction, ...(size === undefined ? {} : { size }),
      ...(activeTab === undefined ? {} : { activeTab }) }
    const defaults = policy.newTabOptions(prepared.url, placement, model)
    const options = { ...defaults, url: prepared.transferUrl ? 'about:blank' : prepared.url,
      metadata: browserShellMetadataWithTabExtras(defaults.metadata,
        browserShellTabExtrasFromMetadata(prepared.metadata), false) }
    // Reuse the framework's single semantic native operation and receipt checks.
    // The per-call policy is trusted main code, not part of the public IPC API.
    const driver = electronWindowDriver(window, { ...policy, newTabOptions: () => options })
    if (!current()) throw Error('Split creation is no longer authorized')
    const receipt = await driver.execute({ type: 'open', url: options.url,
      placement, expectedRevision: model.revision }) as { tabId: number }
    if (prepared.transferUrl) {
      if (!current()) throw Error('The terminal split was created but its transfer authorization expired')
      const created = window.getBrowserTabModelSnapshot().states.find(tab => tab.id === receipt.tabId)
      if (!created || created.url && created.url !== 'about:blank') throw Error('The terminal split destination changed before attachment')
      await driver.execute({ type: 'navigate', tabId: receipt.tabId, url: prepared.transferUrl(receipt.tabId) })
    }
    // Native selection (and its blue outline) is not NSWindow input ownership.
    // Reuse the window's viewport-ready handoff for cold and nested splits;
    // do not reactivate here or let a late create steal a newer selection.
    if (activeTab !== 'anchor' && current() && window.getBrowserTab(receipt.tabId)?.focused === true) {
      policy.requestFocus(receipt.tabId, 'default')
    }
    return receipt
  }
}
