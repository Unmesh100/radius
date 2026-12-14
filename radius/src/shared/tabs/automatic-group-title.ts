import type { TabGroup } from './tab-group-observation'

export interface GroupTitleSnapshot {
  groups: readonly TabGroup[]
  statesById: ReadonlyMap<number, unknown>
  nativeRevision: number
}
export type GroupTitleGenerator = (tabs: readonly GroupTitleTab[], signal: AbortSignal, context?: GroupTitleContext) => Promise<string>
export interface AutomaticGroupTitleModel {
  getLatest(fresh?: boolean): GroupTitleSnapshot
  subscribe(listener: () => void): () => void
  canAutomaticallyNameGroup(id: string): boolean
  automaticallyNamedGroupTabIds(id: string): readonly number[] | undefined
  setGroupNameLoading(id: string, loading: boolean): void
  renameGroup(id: string, title: string, options: { automatic: boolean; expectedRevision: number }): unknown
}

export type GroupTitleTab = { title: string; hostname: string }
export type GroupTitleContext = { tabIds: number[]; nativeGroupId: number }
export const MAX_TITLE_LENGTH = 48
const rgiEmoji = new RegExp('^\\p{RGI_Emoji}$', 'v')
export function singleGroupEmoji(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if ([...graphemes.segment(text)].length !== 1) return null
  return rgiEmoji.test(text) || rgiEmoji.test(`${text}\uFE0F`) ? text : null
}

export function groupTitleText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const title = [...graphemes.segment(value.trim())].map(({ segment }) => segment)
    .filter(segment => !/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(segment))
    .join('').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  return title ? boundGroupTitle(title, 46) : null
}
/** Three new, still-present members since the last successful name. */
export const GROUP_TITLE_ADDITIONS_THRESHOLD = 3
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
export function boundGroupTitle(value: string, limit = MAX_TITLE_LENGTH): string {
  return Array.from(graphemes.segment(value), ({ segment }) => segment).slice(0, limit).join('').trim()
}

export function boundedInputTitle(value: string): string {
  let result = ''
  for (const { segment } of graphemes.segment(value.trim())) {
    if (result.length + segment.length > 120) break
    result += segment
  }
  return result
}

export function groupTitleWithEmoji(value: string): string {
  const title = value.trim()
  // Include flags and keycaps as well as pictographs; preserve whole ZWJ and
  // variation-selector sequences, including valid emoji-only names.
  const first = graphemes.segment(title)[Symbol.iterator]().next().value?.segment ?? ''
  const hasEmoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(first)
  return boundGroupTitle(hasEmoji ? title : `🌐 ${title}`)
}
// Coalesce membership changes in one grouping gesture. This is background work,
// not an input delay or animation duration.
const GROUP_TITLE_DEBOUNCE_MS = 350

function groupTitleInput(snapshot: GroupTitleSnapshot, group: TabGroup, namedMembers?: readonly number[]) {
  const tabs: GroupTitleTab[] = []
  const ids = [...group.tabIds].sort((a, b) => a - b)
  const identity: unknown[] = [group.id, group.nativeGroupId, group.createdAt, group.name, ids]
  for (const tabId of ids) {
    const state = snapshot.statesById.get(tabId) as { url?: string; title?: string; loading?: boolean } | undefined
    identity.push([tabId, state?.url, state?.title, state?.loading])
    // Do not name a partially loaded set or include chat/project/file metadata.
    if (!state?.url || state.loading) return null
    let url: URL
    try { url = new URL(state.url) } catch { return null }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    tabs.push({ title: boundedInputTitle(state.title ?? ''), hostname: url.hostname.replace(/^www\./, '') })
  }
  if (!tabs.length) return null
  // Tab IDs reflect creation, not the time they joined this group. Prioritize
  // newly added membership, including old tabs moved into a large group.
  const additions = namedMembers ? tabs.filter((_, index) => !namedMembers.includes(ids[index])) : []
  const existing = namedMembers ? tabs.filter((_, index) => namedMembers.includes(ids[index])) : tabs
  const sampled = additions.length
    ? [...additions.slice(0, 8), ...existing.slice(0, Math.max(0, 8 - additions.length))]
    : tabs.length <= 8 ? tabs : [...tabs.slice(0, 4), ...tabs.slice(-4)]
  return { fingerprint: JSON.stringify(identity), tabs: sampled,
    tabIds: sampled.map(tab => ids[tabs.indexOf(tab)]) }
}

export function localGroupTitle(tabs: readonly GroupTitleTab[]): string {
  const titles = tabs.map((tab) => tab.title.trim()).filter(Boolean)
  if (tabs.length === 1) return boundGroupTitle(titles[0] || tabs[0].hostname)
  // Shared title words provide a useful local topic without a model download,
  // credentials, network request, or any URL path/query disclosure.
  const ignored = new Set(['about', 'with', 'from', 'this', 'that', 'your', 'home', 'page', 'official', 'website'])
  const words = (value: string): string[] => value.toLocaleLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []
  const first = words(titles[0] ?? '')
  const common = [...new Set(first)].filter((word) => !ignored.has(word) &&
    titles.length === tabs.length && titles.every((title) => words(title).includes(word)))
  if (common.length) return boundGroupTitle(common.slice(0, 3).map((word) => word[0].toLocaleUpperCase() + word.slice(1)).join(' '))
  return boundGroupTitle([...new Set(tabs.map((tab) => tab.hostname))].slice(0, 3).join(' + '))
}

/** Observe native-backed groups; commit suggestions through the normal native
 * rename transaction. No group membership/order/icon presentation is invented.
 * Restored, named, project and agent groups are not eligible. */
export function startGroupTitleCoordinator(
  model: AutomaticGroupTitleModel,
  options: {
    generate?: GroupTitleGenerator
    debounceMs?: number
    privateWindow?: boolean
  } = {},
): () => void {
  const pending = new Map<string, { fingerprint: string; controller: AbortController; timer: ReturnType<typeof setTimeout>; rejectedRevision?: number }>()
  const generate = options.generate ?? (async tabs => groupTitleWithEmoji(localGroupTitle(tabs)))
  let disposed = false
  const cancel = (id: string) => {
    const request = pending.get(id)
    if (!request) return
    clearTimeout(request.timer)
    request.controller.abort()
    pending.delete(id)
    model.setGroupNameLoading(id, false)
  }
  const reconcile = () => {
    if (disposed) return
    const snapshot = model.getLatest()
    const eligible = new Set<string>()
    for (const group of snapshot.groups) {
      if (options.privateWindow) model.setGroupNameLoading(group.id, false)
      if (options.privateWindow || !model.canAutomaticallyNameGroup(group.id) || group.managed || group.projectId ||
          (group.kind && group.kind !== 'user')) continue
      const namedMembers = model.automaticallyNamedGroupTabIds(group.id)
      if (namedMembers && group.tabIds.filter((id) => !namedMembers.includes(id)).length < GROUP_TITLE_ADDITIONS_THRESHOLD) continue
      const input = groupTitleInput(snapshot, group, namedMembers)
      if (!input) continue
      eligible.add(group.id)
      const previous = pending.get(group.id)
      if (previous?.fingerprint === input.fingerprint &&
          (previous.rejectedRevision === undefined || previous.rejectedRevision === snapshot.nativeRevision)) continue
      cancel(group.id)
      const controller = new AbortController()
      const timer = setTimeout(() => {
        void (async () => {
          let title: string
          try { title = await generate(input.tabs, controller.signal,
            group.nativeGroupId ? { tabIds: input.tabIds, nativeGroupId: group.nativeGroupId } : undefined) }
          catch { title = groupTitleWithEmoji(localGroupTitle(input.tabs)) }
          if (disposed || controller.signal.aborted || !model.canAutomaticallyNameGroup(group.id)) return
          const latest = model.getLatest(true)
          if (disposed || controller.signal.aborted) return
          const current = latest.groups.find((candidate) => candidate.id === group.id)
          if (!current || groupTitleInput(latest, current, namedMembers)?.fingerprint !== input.fingerprint) return
          // Synchronous validation + native write: a late reply cannot rename a
          // changed/replaced group. Manual rename invalidates eligibility even
          // when the user chooses the old default text or an emoji-only label.
          if (title.trim()) {
            const committed = model.renameGroup(group.id, groupTitleWithEmoji(title), {
              automatic: true,
              expectedRevision: latest.nativeRevision,
            })
            // Hold the failed attempt until a new native revision or changed
            // input; publishing loading=false must not create a retry loop.
            if (!committed) {
              const request = pending.get(group.id)
              if (request) request.rejectedRevision = latest.nativeRevision
            }
          }
          model.setGroupNameLoading(group.id, false)
        })()
      }, options.debounceMs ?? GROUP_TITLE_DEBOUNCE_MS)
      pending.set(group.id, { fingerprint: input.fingerprint, controller, timer })
      model.setGroupNameLoading(group.id, true)
    }
    for (const id of pending.keys()) if (!eligible.has(id)) cancel(id)
  }
  const unsubscribe = model.subscribe(reconcile)
  reconcile()
  return () => {
    disposed = true
    unsubscribe()
    for (const id of pending.keys()) cancel(id)
  }
}
