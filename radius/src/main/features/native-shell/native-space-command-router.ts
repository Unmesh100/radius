import type { NativeBrowserShellCommandResult, NativeBrowserShellIntent, NativeBrowserShellState } from '@shared/native-shell/contracts'
import { parseCreateSpaceInput, type CreateSpaceInput } from '@shared/profiles/spaces'

/** Window-owned Space commands do not need a round trip through its renderer. */
export class NativeSpaceCommandRouter {
  private readonly seen = new Set<string>()
  private readonly creations = new Map<string, AbortController>()

  constructor(private readonly host: {
    current: () => NativeBrowserShellState | null
    warm?: (spaceId: string) => Promise<void> | undefined
    select: (spaceId: string) => Promise<void>
    reorder?: (spaceIds: string[]) => Promise<void>
    create?: (input: CreateSpaceInput, draftId: string, signal: AbortSignal) => Promise<void>
    acknowledge: (result: NativeBrowserShellCommandResult) => void
  }) {}

  dispose(): void {
    for (const controller of this.creations.values()) controller.abort()
    this.creations.clear()
  }

  async dispatch(intent: Extract<NativeBrowserShellIntent, { action: 'warm-space' | 'select-space' | 'create-space' | 'cancel-space-creation' | 'reorder-spaces' }>): Promise<void> {
    const state = this.host.current()
    if (!state || state.shellId !== intent.shellId || this.seen.has(intent.commandId)) return
    this.seen.add(intent.commandId)
    if (this.seen.size > 2_048) {
      for (const id of Array.from(this.seen).slice(0, 1_024)) this.seen.delete(id)
    }
    let status: NativeBrowserShellCommandResult['status'] = 'accepted'
    let message: string | null = null
    const createInput = intent.action === 'create-space' ? parseCreateSpaceInput(intent) : null
    if (intent.protocolVersion !== state.protocolVersion ||
      intent.sourceRevision > state.revision || intent.sourceNativeRevision > state.nativeRevision ||
      intent.sourceNativeLayoutRevision > state.nativeLayoutRevision ||
      ((intent.action === 'select-space' || intent.action === 'warm-space') ? !state.spaces?.some(space => space.id === intent.spaceId)
        : intent.action === 'reorder-spaces' ? !this.host.reorder || intent.spaceIds.length !== state.spaces?.length
          || new Set(intent.spaceIds).size !== intent.spaceIds.length
          || intent.spaceIds.some(id => !state.spaces?.some(space => space.id === id))
        : intent.action === 'cancel-space-creation' ? !intent.draftId || intent.draftId.length > 128
        : !this.host.create || !createInput || !intent.draftId || intent.draftId.length > 128
          || !state.spaceCreation?.profiles.some(profile => profile.id === intent.profileId))) {
      status = 'rejected'
      message = 'This Space is no longer available in this browser window.'
    } else {
      try {
        if (intent.action === 'warm-space') await this.host.warm?.(intent.spaceId)
        else if (intent.action === 'select-space') await this.host.select(intent.spaceId)
        else if (intent.action === 'reorder-spaces') await this.host.reorder?.(intent.spaceIds)
        else if (intent.action === 'cancel-space-creation') this.creations.get(intent.draftId)?.abort()
        else if (intent.action === 'create-space' && this.host.create && createInput) {
          if (this.creations.has(intent.draftId)) throw new Error('This Space is already being created.')
          const controller = new AbortController()
          this.creations.set(intent.draftId, controller)
          try { await this.host.create(createInput, intent.draftId, controller.signal) }
          finally {
            if (this.creations.get(intent.draftId) === controller) this.creations.delete(intent.draftId)
          }
        }
      }
      catch (error) {
        status = 'failed'
        message = error instanceof Error ? error.message : String(error)
      }
    }
    // A closed/replaced native owner must never receive a late acknowledgment.
    if (!this.host.current()) return
    this.host.acknowledge({
      protocolVersion: intent.protocolVersion, shellId: intent.shellId, commandId: intent.commandId,
      sourceRevision: intent.sourceRevision, sourceNativeRevision: intent.sourceNativeRevision,
      sourceNativeLayoutRevision: intent.sourceNativeLayoutRevision, status,
      acceptedRevision: null, acceptedLayoutRevision: null, message,
    })
  }
}
