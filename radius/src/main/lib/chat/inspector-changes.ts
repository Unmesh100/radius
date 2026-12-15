import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { InspectorAttachment, InspectorChangedFile, InspectorChangedFolder, InspectorChangeSelection, InspectorChangesPage, InspectorFileReview } from '@shared/chat/inspector'
import { capturedChildFiles } from './subagent-file-changes'
import { childReviewTurnId } from './subagent-turn-diff'
import { SubagentStore } from './subagent-store'
import type { ChatTurnJournal } from './chat-turn-journal'
import type { InspectorEditRow, InspectorReviewRow } from './inspector-journal-queries'

type Reader = Pick<ChatTurnJournal, 'inspectorVersion' | 'prepareInspectorIndex' | 'getInspectorQueries'>
const childStore = new SubagentStore()

function retainConversation<T>(entries: Map<string, T>, id: string, value: T) {
  entries.delete(id)
  if (entries.size >= 32) {
    const oldest = entries.keys().next().value
    if (oldest !== undefined) entries.delete(oldest)
  }
  entries.set(id, value)
}

const childReceipts = new WeakMap<SubagentStore, Map<string, { version: string; data: string }>>()
function readChildReceipts(id: string, children: SubagentStore, version: string) {
  let entries = childReceipts.get(children)
  if (!entries) childReceipts.set(children, entries = new Map())
  const previous = entries.get(id)
  if (previous?.version === version) return previous.data
  const receipts: (InspectorFileReview & { target: string; owner: string; followup: boolean })[] = []
  children.read(id, undefined, (child, owner, followups) => {
    for (const run of child.runs) {
      for (const file of capturedChildFiles(run)) {
        if (!path.isAbsolute(file.path)) continue
        receipts.push({ target: file.path, owner, followup: followups.has(run.turnId ?? run.key), projectPath: path.dirname(file.path), path: path.basename(file.path),
          turnId: childReviewTurnId(child.threadId, run.turnId ?? run.key), label: `${child.name} · Turn ${run.turnIndex + 1}`,
          additions: file.additions, deletions: file.deletions })
      }
    }
  })
  const data = JSON.stringify(receipts)
  retainConversation(entries, id, { version, data })
  return data
}

async function indexChanges(id: string, turns: Reader, outputs: string[], children: SubagentStore, childVersion: string) {
  const queries = turns.getInspectorQueries()
  await turns.prepareInspectorIndex(id)
  await queries.refresh(id)
  const childData = readChildReceipts(id, children, childVersion)
  const files = new Map<string, InspectorChangedFile>()
  for (const row of queries.files.all(id, childData, id) as InspectorEditRow[]) {
    files.set(row.target, { path: row.target, additions: row.additions, deletions: row.deletions, reviewCount: row.reviewCount, reviews: [] })
  }
  for (const target of outputs) {
    if (!files.has(target)) files.set(target, { path: target, additions: 0, deletions: 0, reviews: [], outputOnly: true, reviewCount: 0 })
  }
  const roots = new Map<string, string | null>()
  async function gitRoot(dir: string): Promise<string | null> {
    const cached = roots.get(dir)
    if (cached !== undefined) return cached
    const parent = path.dirname(dir)
    const marker = await stat(path.join(dir, '.git')).catch(() => null)
    const root = marker?.isFile() || marker?.isDirectory() ? dir : dir === parent ? null : await gitRoot(parent)
    roots.set(dir, root)
    return root
  }
  const folders = new Map<string, InspectorChangedFolder>()
  for (const [dir, entries] of Map.groupBy(files.values(), file => path.dirname(file.path))) {
    const root = await gitRoot(dir)
    const key = root ?? dir
    const folder = folders.get(key) ?? { path: key, isGit: !!root, files: [], additions: 0, deletions: 0, outputOnly: true }
    for (const file of entries) {
      folder.files.push(file)
      folder.additions += file.additions
      folder.deletions += file.deletions
      if (!file.outputOnly) folder.outputOnly = false
    }
    folders.set(key, folder)
  }
  const reviews = new Map<string, InspectorFileReview[]>()
  return {
    revision: randomUUID(),
    folders: [...folders.values()].sort((a, b) => a.path.localeCompare(b.path)),
    reviews(target: string) {
      let list = reviews.get(target)
      if (!files.has(target)) return []
      if (!list) {
        list = (queries.reviews.all(id, target, childData, id, target) as InspectorReviewRow[]).map(row => ({
          path: path.relative(row.projectPath, target), projectPath: row.projectPath, turnId: row.turnId,
          label: row.label, additions: row.additions, deletions: row.deletions,
        }))
        reviews.set(target, list)
      }
      return list
    },
  }
}

const cache = new WeakMap<Reader, Map<string, { version: string; children: SubagentStore; index: ReturnType<typeof indexChanges> }>>()
export async function readInspectorChanges(
  id: string, turns: Reader, attachments: readonly InspectorAttachment[], children = childStore, selection: InspectorChangeSelection = { folders: [], files: [] },
): Promise<InspectorChangesPage> {
  const outputs = attachments.flatMap(a => a.kind === 'file' && path.isAbsolute(a.target) ? [a.target] : [])
  const childVersion = children.changeVersion(id)
  const version = JSON.stringify([turns.inspectorVersion(id), childVersion, outputs])
  let entries = cache.get(turns)
  if (!entries) cache.set(turns, entries = new Map())
  let entry = entries.get(id)
  if (!entry || entry.version !== version || entry.children !== children) {
    const index = indexChanges(id, turns, outputs, children, childVersion)
    entry = { version, children, index }
    retainConversation(entries, id, entry)
    index.catch(() => { if (entries.get(id)?.index === index) entries.delete(id) })
  }
  const index = await entry.index
  if (selection.reviewPath) return { fileReviews: index.reviews(selection.reviewPath) }
  if (selection.knownRevision === index.revision) return { changesRevision: index.revision }
  const openFolders = new Set(selection.folders)
  const openFiles = new Set(selection.files)
  const changedFolders = index.folders.map(folder => ({ ...folder,
    files: !openFolders.has(folder.path) ? [] : folder.files.map(file =>
      openFiles.has(file.path) ? { ...file, reviews: index.reviews(file.path) } : file),
  }))
  return { changesRevision: index.revision, changedFolders }
}
