import { splitPaneFocusTarget } from '@shared/tabs/split-pane-layout'
import { randomUUID } from 'node:crypto'
import type { BrowserTabLayoutNode, BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'
import type { SplitWithTabMenuShowRequest, SplitWithTabMenuShowResponse } from '@shared/split-with-tab/contracts'
import { buildSplitWithTabMenuCommands, buildSplitWithTabMenuEntries } from '@shared/split-with-tab/menu'
import { MAX_SPLIT_URL_LENGTH } from '@shared/internal-pages/urls'
import { nativeProductGroups } from './tab-creation-policy'
import { captureWindowSplitPlaceholder } from './window-split-placeholder'

export interface WindowSplitPort {
  read(): BrowserWindowModel
  authorize(): () => boolean
  observe(changed: () => void): () => void
  execute(command: BrowserWindowCommand): Promise<unknown>
  openUrl?(request: { model: BrowserWindowModel; tabId: number; direction: 'left' | 'right' | 'up' | 'down';
    url: string; tabExtras?: unknown; size?: number; activeTab?: 'anchor' | 'created'; authorized: () => boolean }): Promise<unknown>
  show(request: SplitWithTabMenuShowRequest): Promise<SplitWithTabMenuShowResponse>
  hide(promptId: string): void
}

function leaves(node: BrowserTabLayoutNode): Array<{ id: string; tabId: number }> {
  return node.kind === 'leaf' ? [node] : node.children.flatMap(leaves)
}

function splitPolicyIdentity(model: BrowserWindowModel): string {
  // Loading/title/favicon publications must not dismiss a menu. Membership,
  // pin/group policy, opaque app annotations and viewport identity must stay
  // unchanged; the eventual native command gets a fresh full-model fence.
  return JSON.stringify({ ids: model.ids, layoutRevision: model.layoutRevision, groups: model.groups,
    tabs: model.states.map(tab => ({ id: tab.id, pinned: Boolean(tab.pinned), groupId: tab.groupId ?? -1, metadata: tab.metadata })) })
}

/** Window-owned picker and Radius policy. Layout calculations remain native. */
export class WindowSplitService {
  private focusQueue: Promise<void> = Promise.resolve()
  private disposed = false
  private prompt: { id: string; off: () => void } | null = null
  constructor(private readonly port: WindowSplitPort) {}
  dispose(): void { this.disposed = true; this.cancel() }
  private cancel(): void {
    const old = this.prompt
    this.prompt = null
    old?.off()
    if (old) this.port.hide(old.id)
  }

  private target(command: string, argument: unknown) {
    if (this.disposed) throw Error('The window split service is disposed')
    if (!argument || typeof argument !== 'object' || Array.isArray(argument)) throw Error('Invalid split command')
    const value = argument as Record<string, unknown>
    const extra = command === 'show' ? ['anchorRect', 'coordinateSpace', 'placement']
      : command === 'split' || command === 'drop' ? ['targetTabId', 'direction', ...(command === 'split' ? ['size', 'activeTab'] : ['createNewTabForSameSplitDrop', 'createNewTabOnSelfDrop'])]
      : command === 'move' || command === 'open-picker' ? ['direction'] : command === 'separate' ? ['wholeSplit']
      : command === 'open' ? ['direction', 'url', 'size', 'activeTab'] : command === 'open-url' ? ['direction', 'url', 'tabExtras', 'size', 'activeTab'] : null
    if (!extra || Object.keys(value).some(key => !['tabId', 'cellId', 'expectedRevision', 'expectedLayoutRevision', ...extra].includes(key))) throw Error('Invalid split command')
    if (value.size !== undefined && (typeof value.size !== 'number' || !Number.isFinite(value.size) || value.size <= 0 || value.size >= 1)) throw Error('Invalid split size')
    if (value.activeTab !== undefined && !['anchor', command === 'split' ? 'target' : 'created'].includes(value.activeTab as string)) throw Error('Invalid split active pane')
    const model = this.port.read(), authorized = this.port.authorize()
    if (!authorized()) throw Error('Split commands are not authorized')
    // Showing a picker is target-only, not a captured mutation plan. Native
    // chrome can lag loading/title publications while its cell/layout is still
    // current. Explicit model fences remain strict; every chosen mutation gets
    // the freshly observed full-model fence below.
    if ((command !== 'show' || value.expectedRevision !== undefined)
        && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision !== model.revision)
      || !Number.isSafeInteger(value.expectedLayoutRevision) || value.expectedLayoutRevision !== model.layoutRevision) {
      throw Error(`The split command is stale (model ${String(value.expectedRevision)}/${model.revision}; layout ${String(value.expectedLayoutRevision)}/${model.layoutRevision})`)
    }
    if (!Number.isSafeInteger(value.tabId) || !model.ids.includes(Number(value.tabId))) throw Error('Invalid split source')
    const tabId = Number(value.tabId), tab = model.states.find(tab => tab.id === tabId)
    const slot = model.layout.slots.find(slot => leaves(slot.root).some(leaf => leaf.tabId === tabId))
    const cells = slot && leaves(slot.root), cell = cells?.find(leaf => leaf.tabId === tabId)
    if (!tab || !cells || !cell || value.cellId !== undefined && value.cellId !== null && value.cellId !== cell.id) throw Error('The original split cell is no longer available')
    return { value, model, tabId, tab, cells, authorized }
  }

  async execute(command: string, argument: unknown): Promise<unknown> {
    if (command === 'focus-adjacent') {
      if (argument !== 'previous' && argument !== 'next' && argument !== 'up' && argument !== 'down') throw Error('Invalid pane focus direction')
      const authorized = this.port.authorize()
      const move = this.focusQueue.then(async () => {
        if (this.disposed || !authorized()) throw Error('Split commands are not authorized')
        const { layout, activeTabId, revision } = this.port.read()
        const slot = layout.slots.find(slot => slot.id === layout.activeSlotId)
        const target = slot && splitPaneFocusTarget(slot.root, activeTabId, argument)
        if (target) await this.port.execute({ type: 'select', target: { kind: 'tab', tabId: target.tabId, cellId: target.id }, expectedRevision: revision })
      })
      // A rejected selection is reported to its caller without blocking later keys.
      this.focusQueue = move.catch(() => {})
      return move
    }
    const { value, model, tabId, tab, cells, authorized } = this.target(command, argument)
    if (command === 'show') {
      const rect = value.anchorRect as Record<string, unknown> | undefined
      if (!rect || typeof rect !== 'object' || Array.isArray(rect)
        || Object.keys(rect).length !== 4 || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key]))
        || Number(rect.width) < 0 || Number(rect.height) < 0
        || value.coordinateSpace !== undefined && !['screen', 'view'].includes(String(value.coordinateSpace))
        || value.placement !== undefined && !['left', 'below'].includes(String(value.placement))) throw Error('Invalid split picker anchor')
      this.cancel()
      const id = randomUUID(), prompt = { id, off: () => {} }
      this.prompt = prompt
      const identity = splitPolicyIdentity(model)
      const current = () => {
        if (this.disposed || this.prompt !== prompt || !authorized()) return false
        const next = this.port.read()
        return splitPolicyIdentity(next) === identity
      }
      prompt.off = this.port.observe(() => { if (!current() && this.prompt === prompt) this.cancel() })
      const excluded = new Set(cells.map(cell => cell.tabId))
      const groups = nativeProductGroups(model)
      const candidates = model.states.filter(candidate => Boolean(candidate.pinned) === Boolean(tab.pinned)
        && !groups.some(group => group.managed && candidate.groupId !== tab.groupId
          && (group.tabIds.includes(candidate.id) || group.tabIds.includes(tabId))))
      try {
        if (!current()) throw Error('The split picker is stale')
        const response = await this.port.show({ promptId: id, sourceTabId: tabId,
          anchorRect: { x: Number(rect.x), y: Number(rect.y), width: Number(rect.width), height: Number(rect.height) },
          coordinateSpace: value.coordinateSpace === 'screen' ? 'screen' : 'view',
          placement: value.placement === 'left' ? 'left' : 'below',
          tabs: buildSplitWithTabMenuEntries(tabId, candidates.map(tab => ({ ...tab, tabId: tab.id })),
            favicon => favicon?.startsWith('data:image/') ? favicon : null, excluded),
          commands: buildSplitWithTabMenuCommands(tabId, [...excluded]),
        })
        if (!current()) throw Error('The split picker is stale')
        if (response.action === 'cancel' || response.action === 'dismiss') return { cancelled: true }
        const request = { tabId, cellId: value.cellId, expectedRevision: this.port.read().revision, expectedLayoutRevision: model.layoutRevision }
        if (response.action === 'select') {
          if (excluded.has(Number(response.tabId))) throw Error('The selected pane already belongs to this split')
          return await this.execute('split', { ...request, targetTabId: response.tabId, direction: 'right' })
        }
        if (response.action === 'move-tab-left' || response.action === 'move-tab-right') {
          return await this.execute('move', { ...request, direction: response.action === 'move-tab-left' ? 'left' : 'right' })
        }
        if (response.action === 'separate-tab-from-split') return await this.execute('separate', request)
        const direction = response.action === 'new-tab' || response.action === 'add-right-split' ? 'right'
          : response.action === 'add-left-split' ? 'left' : response.action === 'add-up-split' ? 'up'
          : response.action === 'add-down-split' ? 'down' : null
        if (!direction) throw Error('Invalid split picker response')
        return await this.execute('open-picker', { ...request, direction })
      } finally { if (this.prompt === prompt) this.cancel() }
    }
    const fence = { tabId, expectedRevision: model.revision, expectedLayoutRevision: model.layoutRevision }
    if (command === 'separate') {
      if (value.wholeSplit !== undefined && typeof value.wholeSplit !== 'boolean') throw Error('Invalid split separation')
      return this.port.execute({ type: 'split-command', command: { ...fence, type: 'separate',
        ...(value.wholeSplit === undefined ? {} : { wholeSplit: value.wholeSplit as boolean }) } })
    }
    const direction = value.direction as 'left' | 'right' | 'up' | 'down'
    const size = value.size === undefined ? {} : { size: value.size as number }
    if (!(command === 'move' ? ['left', 'right'] : ['left', 'right', 'up', 'down']).includes(direction)) throw Error('Invalid split direction')
    if (command === 'open-picker') {
      const receipt = await this.port.execute({ type: 'open', url: 'about:blank',
        placement: { splitTabId: tabId, direction }, expectedRevision: model.revision }) as { tabId?: number }
      if (!Number.isSafeInteger(receipt?.tabId) || Number(receipt.tabId) <= 0) throw Error('Native split creation returned no identity')
      const created = receipt.tabId as number
      const cancel = captureWindowSplitPlaceholder({ read: this.port.read, execute: this.port.execute,
        authorized: () => !this.disposed && authorized() }, created, tabId)
      try {
        if (this.disposed || !authorized()) throw Error('The split picker is no longer authorized')
        await this.port.execute({ type: 'capability', capability: 'omnibox', command: 'focus-split',
          argument: { tabId: created, splitAnchorTabId: tabId } })
      } catch (error) { await cancel(); throw error }
      return receipt
    }
    if (command === 'move') return this.port.execute({ type: 'split-command', command: { ...fence, type: 'move', direction: direction as 'left' | 'right' } })
    if (command === 'open-url') {
      if (typeof value.url !== 'string' || !value.url || value.url.length > MAX_SPLIT_URL_LENGTH) throw Error('Invalid split URL')
      if (!this.port.openUrl) throw Error('The window split creation policy is unavailable')
      return this.port.openUrl({ model, tabId, direction, url: value.url, tabExtras: value.tabExtras,
        ...size, ...(value.activeTab === undefined ? {} : { activeTab: value.activeTab as 'anchor' | 'created' }),
        authorized: () => !this.disposed && authorized() })
    }
    if (command === 'open') {
      if (value.url !== undefined && (typeof value.url !== 'string' || !value.url || value.url.length > MAX_SPLIT_URL_LENGTH)) throw Error('Invalid split URL')
      // The main creation policy seeds workspace metadata; clients cannot pass
      // preloads, partitions, replacement layouts or arbitrary tab metadata.
      return this.port.execute({ type: 'open', ...(value.url === undefined ? {} : { url: value.url as string }),
        placement: { splitTabId: tabId, direction, ...size,
          ...(value.activeTab === undefined ? {} : { activeTab: value.activeTab as 'anchor' | 'created' }) }, expectedRevision: model.revision })
    }
    const target = model.states.find(candidate => candidate.id === value.targetTabId)
    if (!target || !Number.isSafeInteger(value.targetTabId)) throw Error('Invalid split target')
    if (command === 'drop') {
      for (const key of ['createNewTabForSameSplitDrop', 'createNewTabOnSelfDrop']) {
        if (value[key] !== undefined && typeof value[key] !== 'boolean') throw Error('Invalid split drop policy')
      }
      if (value.createNewTabForSameSplitDrop === true && cells.length > 1 && cells.some(cell => cell.tabId === target.id)
        || value.createNewTabOnSelfDrop === true && target.id === tabId) {
        return this.execute('open', { ...fence, direction, url: 'about:blank' })
      }
      if (target.id === tabId) {
        const siblings = cells.filter(cell => cell.tabId !== tabId)
        const sibling = direction === 'right' || direction === 'down' ? siblings.at(-1) : siblings[0]
        if (sibling) return this.execute('split', { ...fence, tabId: sibling.tabId, targetTabId: tabId, direction })
        const opposite = { left: 'right', right: 'left', up: 'down', down: 'up' } as const
        return this.execute('open', { ...fence, direction: opposite[direction], url: 'about:blank' })
      }
    }
    if (target.id === tabId) throw Error('Invalid split target')
    if (target.groupId !== tab.groupId && nativeProductGroups(model).some(group => group.managed && (group.tabIds.includes(target.id) || group.tabIds.includes(tabId)))) {
      throw Error('Tabs in managed groups cannot be regrouped by a UI adapter')
    }
    return this.port.execute({ type: 'split-command', command: { ...fence, type: 'split', targetTabId: target.id, direction, ...size,
      ...(value.activeTab === undefined ? {} : { activeTab: value.activeTab as 'anchor' | 'target' }) } })
  }
}
