import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { electronWindowDriver, type NativeSessionWindow, type WindowSessionPolicy } from './electron-window-driver'
import { nativeGroupProject, nativeProductGroups } from './tab-creation-policy'
import { prepareWindowCreationUrl } from './split-url-policy'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata, type BrowserShellTabExtras } from '@shared/tabs/tab-extras'
import { isProjectFolderTabGroup, type TabGroup } from '@shared/tabs/tab-group-observation'
import { isValidAddressBarUrl, normalizeAddressBarInput } from '@shared/navigation/omnibox/url'
import { withInitialChatComposerFocus } from '@shared/chat/chat-url'
import type { NewtabSeedResolver } from './split-url-policy'

type CreationReceipt = { tabId: number; acceptedRevision: number; acceptedLayoutRevision: number }

export interface WindowGroupCreationPort {
  window: NativeSessionWindow
  policy: WindowSessionPolicy
  authorize(): () => boolean
  profileId(): string
  seed: NewtabSeedResolver
  excludedTabIds(): ReadonlySet<number>
  promoteWarm?(commit: (id: number, metadata: unknown) => boolean): number | null
  workspace(group: TabGroup, model: BrowserWindowModel): BrowserShellTabExtras | undefined | Promise<BrowserShellTabExtras | undefined>
  focus(tabId: number): Promise<void>
  report?(error: unknown): void
}

/** One native creation, including zero-member folders. Native annotations and
 * trusted main workspace records supply policy, never a renderer group plan. */
export class WindowGroupCreationService {
  private disposed = false
  constructor(private readonly port: WindowGroupCreationPort) {}
  dispose(): void { this.disposed = true }

  async execute(command: string, argument: unknown) {
    if (command !== 'open' || !argument || typeof argument !== 'object' || Array.isArray(argument)) throw Error('Invalid grouped creation command')
    const value = argument as Record<string, unknown>
    if (Object.keys(value).some(key => !['groupId', 'url', 'active', 'tabExtras', 'expectedRevision'].includes(key))
      || typeof value.groupId !== 'string' || !value.groupId || value.groupId.length > 1024
      || value.url !== undefined && (typeof value.url !== 'string' || value.url.length > 2 ** 20)
      || value.active !== undefined && typeof value.active !== 'boolean') throw Error('Invalid grouped creation command')
    const authorized = this.port.authorize(), profile = this.port.profileId()
    const current = () => !this.disposed && !this.port.window.isDestroyed() && authorized() && this.port.profileId() === profile
    if (!current()) throw Error('Grouped creation is not authorized')
    const read = () => {
      const model = this.port.window.getBrowserTabModelSnapshot()
      if (value.expectedRevision !== undefined && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision !== model.revision)) {
        throw Error('The grouped creation command is stale')
      }
      const matches = nativeProductGroups(model).filter(group => group.id === value.groupId || `native-${group.nativeGroupId}` === value.groupId)
      if (matches.length !== 1 || !matches[0].nativeGroupId) throw Error('The native group is no longer uniquely owned')
      const group = matches[0], excluded = this.port.excludedTabIds()
      if (group.kind === 'agent' || group.managed && !isProjectFolderTabGroup(group) || group.tabIds.some(id => excluded.has(id))) {
        throw Error('The native group is protected')
      }
      return { model, group }
    }
    const original = read()
    const originalScope = JSON.stringify(nativeGroupProject(original.model, original.group))
    const pendingWorkspace = this.port.workspace(original.group, original.model)
    const asynchronous = pendingWorkspace instanceof Promise
    const workspace = asynchronous ? await pendingWorkspace : pendingWorkspace
    if (!current()) throw Error('Grouped creation is no longer authorized')
    // Plain project scope is already native metadata. Only an asynchronous
    // worktree lookup yields to another mutation and requires a fresh fence.
    const { model, group } = asynchronous ? read() : original
    if (group.nativeGroupId !== original.group.nativeGroupId || group.id !== original.group.id
      || group.projectId !== original.group.projectId || group.workspaceKind !== original.group.workspaceKind
      || group.name !== original.group.name) throw Error('The original group workspace changed')
    const nativeScope = nativeGroupProject(model, group)
    if (JSON.stringify(nativeScope) !== originalScope) throw Error('The original group workspace changed')
    if (workspace && (!nativeScope || workspace.projectPath !== nativeScope.projectPath)) throw Error('The trusted group workspace changed')
    if (workspace?.worktreeStatus === 'deleting') throw Error('The group workspace is being deleted')
    const nativeId = group.nativeGroupId
    if (nativeId === undefined) throw Error('The native group identity is unavailable')
    const placement = { groupId: nativeId }
    const raw = (value.url as string | undefined)?.trim() ?? ''
    const active = value.active !== false
    let receipt = active && !raw && value.tabExtras === undefined && !group.managed && !group.projectId
      && !group.workspaceKind && !workspace && !nativeScope && group.kind !== 'project-chat'
      ? this.promoteInFolder(model, group) : undefined
    if (!receipt) {
      const url = raw ? normalizeAddressBarInput(raw, isValidAddressBarUrl) : this.port.policy.newTabOptions(undefined, placement, model).url
      if (typeof url !== 'string' || !url) throw Error('Invalid grouped creation URL')
      const prepared = prepareWindowCreationUrl(model, placement, url, value.tabExtras, profile, this.port.seed,
        workspace ?? nativeScope)
      const destination = !raw && active ? withInitialChatComposerFocus(prepared.url) : prepared.url
      const options = this.port.policy.newTabOptions(destination, placement, model)
      const driver = electronWindowDriver(this.port.window, { ...this.port.policy, newTabOptions: () => ({ ...options,
        url: prepared.transferUrl ? 'about:blank' : destination,
        metadata: browserShellMetadataWithTabExtras(options.metadata, browserShellTabExtrasFromMetadata(prepared.metadata), false, group.id),
      }) })
      if (!current()) throw Error('Grouped creation is no longer authorized')
      receipt = await driver.execute({ type: 'open', active, placement, expectedRevision: model.revision }) as CreationReceipt
      if (prepared.transferUrl) {
        if (!current()) throw Error('The grouped tab was created but transfer authorization expired')
        const { tabId } = receipt
        const tab = this.port.window.getBrowserTabModelSnapshot().states.find(tab => tab.id === tabId)
        if (!tab || tab.url && tab.url !== 'about:blank') throw Error('The terminal destination changed before attachment')
        await driver.execute({ type: 'navigate', tabId, url: prepared.transferUrl(tabId) })
      }
    }
    // A later native activation wins while async creation delivery completes.
    if (active && current() && this.port.window.getBrowserTab(receipt.tabId)?.focused === true) {
      try { await this.port.focus(receipt.tabId) }
      catch (error) {
        // Focus is post-commit presentation. Keep the accepted identity so an
        // adapter cannot mistake a focus failure for a rejected creation.
        this.port.report?.(error)
        return { ...receipt, groupId: group.id, focusWarning: String(error) }
      }
    }
    return { ...receipt, groupId: group.id }
  }

  private promoteInFolder(model: BrowserWindowModel, group: TabGroup): CreationReceipt | undefined {
    if (!this.port.promoteWarm || group.tabIds.length === 0) return
    let receipt: CreationReceipt | undefined
    this.port.promoteWarm((id, metadata) => {
      // nativeProductGroups supplies members in native strip order.
      const last = model.ids.indexOf(group.tabIds[group.tabIds.length - 1])
      if (last < 0) return false
      const result = this.port.window.applyBrowserTabModelTransaction({ expectedRevision: model.revision, operations: [
        { type: 'promoteDetachedTab', wcId: id, anchorWcId: model.ids[last], toIndex: last + 1,
          pinned: false, highlighted: true, destroyOnRollback: false },
        { type: 'groupTabs', wcIds: [id], groupId: group.nativeGroupId },
        { type: 'setTabMetadata', wcId: id,
          metadata: browserShellMetadataWithTabExtras(metadata, browserShellTabExtrasFromMetadata(metadata), false, group.id) },
        { type: 'activateTab', wcId: id },
      ] })
      if (result.success) receipt = { tabId: id, acceptedRevision: result.revision, acceptedLayoutRevision: result.layoutRevision }
      return result.success
    })
    return receipt
  }
}
