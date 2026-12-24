import {
  getHistoryImportService,
  onHistoryImportsChanged,
  settingsHistoryImportCursors,
} from './history-runtime'
import { readHistoryPage } from './history'
import { withHistoryImportTurn } from './history-cursors'
import {
  CHROMIUM_IMPORT_SOURCES,
  isChromiumImportSource,
} from '@shared/profiles/import-sources'
import { ImportContext } from './context'
import { ChromiumImportReader, readChromiumBookmarkStores } from './chromium-reader'
import { ChromiumDestinationWriter } from './writer'
import { SafariExportWatch, parseSafariArchive } from './safari'
import { addImportAppearance } from './appearance'
import { ensureImportedProfile, importSpaceProfileSession, writeImportedSpaces } from './space-writer'
import type { ImportBatch, ImportStore } from './models'
import { app, dialog, session, shell } from 'electron'
import type { ImportedBookmarkNode } from 'electron'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { ImportProgress } from './progress'
import { runSpaceImportStages } from './space-import-stages'
import {
  SettingsImportFlow,
  ImportAccessRequiredError,
  type ImportCandidate,
  type ImportJob,
  type ImportOutcome,
} from './flow'
import {
  importSourceName,
  type SettingsImportKind,
  type SettingsImportSource,
} from '@shared/settings/import-data'
import { getProfileRegistry } from '@main/features/profiles/registry/profile-registry'
import {
  discoverBrowserImportsInBackground,
  discoverBrowserImportsWithGrantedAccess,
} from '@main/features/profiles/import/browser-import-discovery-background'
import { createMacNativeSettingsBridge } from '../native-settings-bridge'
import { importBrowserExtensionsToProfile } from '@main/features/profiles/import/browser-extension-import'
import {
  discoverChromiumExtensions,
  type ChromiumExtensionInstallation,
} from '@inspector/profile-extractor'
import {
  querySqliteSnapshot,
  querySqliteRows,
  copySqliteSnapshot,
} from '@main/features/profiles/import/browser-sqlite'
import { flushImportDiagnostics, recordImportJobFailure, recordImportStage } from './import-diagnostics'
import type { BrowserShellProfileRecord } from '@shared/profiles/contracts'
import {
  parseBookmarkFile,
  parseHistoryFile,
  parsePasswordFileWithWarnings,
  bookmarksHTML,
} from './file-parsers'

let refresh = () => {}
let present: () => Promise<void> = async () => {}
export function setSettingsImportRefresh(callback: () => void, presentNow?: () => Promise<void>): void {
  refresh = callback
  if (presentNow) present = presentNow
  onHistoryImportsChanged(callback)
}
/** The first job begins with synchronous source reads and then floods the
 * main thread with store writes. Put the results page on screen first, so
 * Bring In responds at once instead of when the import is nearly over. The
 * wait is bounded: a slow Settings refresh must never hold an import back. */
async function presentBeforeImport(): Promise<void> {
  const startedAt = performance.now()
  await Promise.race([
    present().catch(() => {}),
    new Promise<void>((resolve) => setTimeout(resolve, 600)),
  ])
  // AppKit draws on its next idle turn.
  await new Promise<void>((resolve) => setTimeout(resolve, 34))
  console.info('[imports] results page presented', { elapsedMs: Math.round(performance.now() - startedAt) })
}
let flow: SettingsImportFlow | undefined
let chromeAccessActive = false
let activeContext: ImportContext | undefined
const createdProfiles = new WeakMap<ImportJob, BrowserShellProfileRecord>()
const historyCursors = new WeakMap<ImportJob, number>()
const jobProgress = new WeakMap<ImportJob, ImportProgress>()
const destination = (id: string) => {
  const profile = getProfileRegistry().getProfile(id)
  if (!profile || profile.offTheRecord)
    throw new Error('Choose a regular Radius profile.')
  return profile
}
async function discoverExtras(
  source: SettingsImportSource,
): Promise<ImportCandidate[]> {
  const rootNames = isChromiumImportSource(source)
    ? CHROMIUM_IMPORT_SOURCES[source].roots
    : source === 'zen'
      ? ['zen/Profiles']
      : []
  const result: ImportCandidate[] = []
  for (const rootName of rootNames) {
    const root = join(homedir(), 'Library', 'Application Support', rootName)
    const entries = await readdir(root).catch(() => [])
    let names: Record<string, { name?: string }> = {}
    try {
      names =
        JSON.parse(await readFile(join(root, 'Local State'), 'utf8')).profile
          ?.info_cache ?? {}
    } catch {
      /* A missing Local State falls back to directory names. */
    }
    for (const directory of entries.filter(
      (name) =>
        source === 'zen' ||
        name === 'Default' ||
        /^Profile \d+$/.test(name) ||
        Object.hasOwn(names, name),
    )) {
      const path = join(root, directory)
      if (!(await stat(path).catch(() => undefined))?.isDirectory()) continue
      result.push({
        id: `${source}:${rootName}:${directory}`,
        source,
        profilePath: path,
        name: names[directory]?.name ?? directory,
        detail: rootName,
      })
    }
  }
  return result
}

async function discover(
  kind: SettingsImportKind,
  source: SettingsImportSource,
): Promise<ImportCandidate[]> {
  const sources =
    source === 'all' ? Object.keys(CHROMIUM_IMPORT_SOURCES) : [source]
  // The source and the kind of data are already chosen here, so only that
  // source is scanned and its profiles are not probed for what they hold.
  const scope = { browsers: sources, skipSurfaceProbes: true }
  const core = await (chromeAccessActive
    ? discoverBrowserImportsWithGrantedAccess(scope)
    : discoverBrowserImportsInBackground(scope))
  let candidates: ImportCandidate[] = core.profiles
    .filter((p) => sources.includes(p.browser))
    .map((p) => ({
      id: p.id,
      source: p.browser,
      profilePath: p.profilePath,
      name: kind === 'tabs' ? p.workspaceName ?? p.profileName : p.profileName,
      detail: p.browserName,
      data: p,
    }))
  for (const requested of sources) {
    // Chrome needs the explicit folder grant, including for fallback discovery.
    if (requested === 'chrome' && !chromeAccessActive) continue
    for (const extra of await discoverExtras(requested as SettingsImportSource))
      if (
        !candidates.some(
          (p) =>
            p.source === extra.source && p.profilePath === extra.profilePath,
        )
      )
        candidates.push(extra)
  }
  candidates = await Promise.all(candidates.map(addImportAppearance))
  if (kind !== 'tabs') {
    const seen = new Set<string>()
    candidates = candidates.filter((p) => {
      const id = `${p.source}:${p.profilePath}`
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
  }
  if (kind === 'extensions')
    candidates = candidates.flatMap((profile) =>
      discoverChromiumExtensions(profile.profilePath).map((extension) => ({
        id: `${profile.id}:${extension.id}`,
        source: profile.source,
        profilePath: profile.profilePath,
        name: extension.name || extension.id,
        detail: `${profile.name} · ${importSourceName(profile.source)}`,
        selected: true,
        data: { extension, profile },
      })),
    )
  if (
    (source === 'chrome' || source === 'all') &&
    core.warnings.some((warning) =>
      warning.startsWith('macos_chrome_data_access_required:'),
    )
  )
    throw new ImportAccessRequiredError(candidates)
  return candidates
}
async function fileText(path: string): Promise<string> {
  const info = await stat(path)
  if (!info.isFile() || info.size > 64 * 1024 * 1024)
    throw new Error('Choose an export smaller than 64 MB.')
  return readFile(path, 'utf8')
}
async function importFirefoxBookmarks(
  job: ImportJob,
  writer: ChromiumDestinationWriter,
): Promise<ImportOutcome> {
  const rows = querySqliteSnapshot(
    join(job.candidate.profilePath, 'places.sqlite'),
    'SELECT b.id,b.parent,b.type,b.title,p.url FROM moz_bookmarks b LEFT JOIN moz_places p ON b.fk=p.id ORDER BY b.position',
  )
  const children = new Map<number, typeof rows>()
  for (const row of rows)
    children.set(Number(row.parent), [
      ...(children.get(Number(row.parent)) ?? []),
      row,
    ])
  const walk = (
    parent: number,
    ancestors = new Set<number>(),
  ): ImportedBookmarkNode[] => {
    if (ancestors.has(parent)) return []
    const next = new Set(ancestors).add(parent)
    return (children.get(parent) ?? []).flatMap<ImportedBookmarkNode>((row) =>
      row.type === 2
        ? [
            {
              title: String(row.title || 'Bookmarks'),
              children: walk(Number(row.id), next),
            },
          ]
        : row.type === 1 && /^https?:\/\//.test(String(row.url))
          ? [{ title: String(row.title || row.url), url: String(row.url) }]
          : [],
    )
  }
  return {
    label: 'Bookmarks',
    ...(await writer.write({ kind: 'bookmarks', entries: walk(1) })),
  }
}
async function importHistory(
  job: ImportJob,
  writer: ChromiumDestinationWriter,
  progress: ImportProgress,
  destinationId: string,
): Promise<void> {
  // Resume where the last import of this source into this profile stopped:
  // only visits made since then are new to the destination.
  const cursors = settingsHistoryImportCursors()
  const key = { source: job.candidate.source, profilePath: job.candidate.profilePath, destination: destinationId }
  const chromium = isChromiumImportSource(job.candidate.source)
  let cursor = historyCursors.get(job) ?? cursors.get(key)
  let verified = historyCursors.has(job) || cursor === 0
  let snapshot: ReturnType<typeof copySqliteSnapshot> | undefined
  try {
    for (;;) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      let nextCursor = cursor
      const saved = await progress.stage(`history:${cursor}`, () => withHistoryImportTurn(key, async () => {
        // Background updates of this source may have added visits since the
        // last page; whatever any route has reached is where this one starts.
        cursor = Math.max(cursor, cursors.get(key))
        nextCursor = cursor
        snapshot ??= copySqliteSnapshot(
          join(
            job.candidate.profilePath,
            chromium
              ? 'History'
              : 'places.sqlite',
          ),
        )
        if (!verified) {
          verified = true
          // A saved cursor beyond the source's newest visit means its ids
          // restarted, so the cursor no longer describes this history.
          const newest = Number(querySqliteRows(snapshot.path,
            `SELECT MAX(id) AS id FROM ${chromium ? 'visits' : 'moz_historyvisits'}`)[0]?.id ?? 0)
          if (Number.isFinite(newest) && newest < cursor) {
            cursors.reset(key)
            getHistoryImportService().rewind(key)
            cursor = 0
            nextCursor = 0
          }
        }
        const page = readHistoryPage(
          { ...job.candidate, cursor },
          snapshot.path,
        )
        nextCursor = page.cursor
        const result = {
          label: 'History',
          ...(await writer.write({ kind: 'history', entries: page.entries })),
        }
        // Recorded before the turn ends, so the next import of this source
        // starts after these visits whichever route it takes.
        if (nextCursor > cursor && !result.warnings.length) cursors.advance(key, nextCursor)
        return result
      }))
      if (!saved) return
      if (nextCursor <= cursor) break
      cursor = nextCursor
      historyCursors.set(job, cursor)
      cursors.advance(key, cursor)
    }
    if (job.keepHistoryUpdated) {
      const candidate = job.candidate
      getHistoryImportService().enable(
        {
          id: `${candidate.source}:${candidate.profilePath}:${job.destination}`,
          source: candidate.source,
          profilePath: candidate.profilePath,
          name: `${candidate.name} · ${importSourceName(candidate.source)}`,
          destination: job.destination,
        },
        cursor,
      )
    }
  } finally {
    snapshot?.cleanup()
  }
}
/** Diagnostics are observers: a failure to record one never fails an import. */
function observed(run: () => void): void {
  try { run() } catch { /* Best-effort. */ }
}
async function importJob(job: ImportJob): Promise<ImportOutcome> {
  const startedAt = performance.now()
  try {
    return await runImportJob(job)
  } catch (error) {
    observed(() => recordImportJobFailure(job, error))
    throw error
  } finally {
    observed(() => flushImportDiagnostics(job, performance.now() - startedAt))
  }
}
async function runImportJob(job: ImportJob): Promise<ImportOutcome> {
  const candidate = job.candidate
  const source = candidate.source
  const context = activeContext
  if (!context) throw new Error('Start the import before reading source data.')
  let progress = jobProgress.get(job)
  if (!progress) {
    progress = new ImportProgress((stage) => recordImportStage(job, stage))
    jobProgress.set(job, progress)
  }
  if (job.kind === 'browser') {
    const ready = await progress.stage('profile', async () => {
      createdProfiles.set(job, await ensureImportedProfile(job))
      return { label: candidate.name, count: 0, warnings: [] }
    })
    if (!ready) return progress.result(candidate.name)
  }
  if (job.kind === 'tabs') {
    return runSpaceImportStages(progress, candidate.name, {
      signIns: () => importSpaceProfileSession(job, context),
      spaces: async () => {
        const result = await writeImportedSpaces(job, context)
        createdProfiles.set(job, result.profile)
        return { label: candidate.name, count: result.count, warnings: result.warnings, notes: result.notes, retryable: false }
      },
    })
  }
  const target = createdProfiles.get(job) ?? destination(job.destination)
  const ses = session.fromPartition(target.partition)
  const writer = new ChromiumDestinationWriter(ses)
  const write = async (
    batch: ImportBatch,
    skipped = 0,
    extra: { warnings?: string[]; retryable?: boolean } = {},
  ): Promise<ImportOutcome> => {
    const result = await writer.write(batch)
    const extraWarnings = extra.warnings?.length
      ? extra.warnings
      : skipped
        ? [`${skipped} ${batch.kind} could not be read from ${importSourceName(source)}.`]
        : []
    const hasWriteWarning = result.warnings.length > 0 && result.retryable !== false
    const hasExtraWarning = extraWarnings.length > 0
    return {
      label: batch.kind,
      count: result.count,
      skipped: result.skipped + skipped,
      notes: result.notes,
      retryable: hasExtraWarning && !hasWriteWarning && extra.retryable === false
        ? false
        : result.retryable,
      warnings: [...result.warnings, ...extraWarnings],
    }
  }
  try {
    if (job.file) {
      if (source === 'safari') {
        const info = await stat(job.file)
        if (!info.isFile() || info.size > 256 * 1024 * 1024)
          throw new Error('Choose an export smaller than 256 MB.')
        const bytes = await readFile(job.file)
        try {
          const stores: readonly ImportStore[] | undefined = job.kind === 'browser' ? undefined
            : job.kind === 'autofill' ? ['cards', 'addresses']
              : job.kind === 'passwords' || job.kind === 'bookmarks' || job.kind === 'history' ? [job.kind] : []
          const batches = parseSafariArchive(bytes, stores)
          if (!batches.length)
            return {
              label: candidate.name,
              count: 0,
              warnings: ['This export does not contain the selected data.'],
              retryable: false,
            }
          for (const [i, batch] of batches.entries())
            await progress.stage(`${batch.kind}:${i}`, () => (
              batch.kind === 'passwords'
                ? write(batch, batch.skipped ?? 0, { warnings: batch.warnings, retryable: batch.retryable })
                : write(batch)
            ))
          return progress.result(candidate.name)
        } finally {
          bytes.fill(0)
        }
      }
      const file = job.file
      await progress.stage('file', async () => {
        const text = await fileText(file)
        if (job.kind === 'passwords') {
          const parsed = parsePasswordFileWithWarnings(text)
          return write(
            { kind: 'passwords', entries: parsed.entries },
            parsed.skipped,
            parsed.skipped ? { warnings: parsed.warnings, retryable: false } : undefined,
          )
        }
        return write(
          job.kind === 'bookmarks'
            ? { kind: 'bookmarks', entries: parseBookmarkFile(text) }
            : {
                kind: 'history',
                entries: parseHistoryFile(text, file.toLowerCase().endsWith('.json') ? 'json' : 'csv'),
              },
        )
      })
      return progress.result(candidate.name)
    }
    if (source === 'firefox' || source === 'zen') {
      if (job.kind !== 'history')
        await progress.stage('bookmarks', () =>
          importFirefoxBookmarks(job, writer),
        )
      await importHistory(job, writer, progress, target.id)
      return progress.result(candidate.name)
    }
    if (!isChromiumImportSource(source))
      throw new Error('Choose a supported source browser.')
    const reader = new ChromiumImportReader(
      source,
      candidate.profilePath,
      context,
    )
    const readWrite = async (kind: ImportStore) => {
      const result = await reader.read(kind)
      return await write(result.batch, result.skipped)
    }
    const extensions = async (): Promise<ImportOutcome> => {
      const extension = (
        candidate.data as
          | { extension?: ChromiumExtensionInstallation }
          | undefined
      )?.extension
      const result = await importBrowserExtensionsToProfile({
        profile: target,
        sourceBrowser: source,
        sourceProfilePath: candidate.profilePath,
        ...(extension ? { extensionIds: [extension.id] } : {}),
        skipExisting: true,
      })
      return {
        label: 'Extensions',
        count: result.importedCount,
        skipped: result.skippedCount,
        warnings: result.warnings,
        notes: result.copiedCount
          ? [
              `${result.copiedCount} extensions used the source browser’s copy because store installation was unavailable.`,
            ]
          : [],
      }
    }
    if (job.kind === 'extensions') return extensions()
    if (job.kind === 'browser') {
      await progress.stage('bookmarks', () => readWrite('bookmarks'))
      await importHistory(job, writer, progress, target.id)
      for (const kind of [
        'passwords',
        'cookies',
        'addresses',
        'cards',
      ] as const)
        await progress.stage(kind, () => readWrite(kind))
      await progress.stage('extensions', extensions)
      return progress.result(candidate.name)
    }
    if (job.kind === 'autofill') {
      for (const kind of ['addresses', 'cards'] as const)
        await progress.stage(kind, () => readWrite(kind))
      return progress.result(candidate.name)
    }
    if (job.kind === 'history') {
      await importHistory(job, writer, progress, target.id)
      return progress.result(candidate.name)
    }
    await progress.stage(job.kind, () => readWrite(job.kind as ImportStore))
    return progress.result(candidate.name)
  } finally {
    await writer.close()
  }
}

export function getSettingsImportFlow(): SettingsImportFlow {
  return (flow ??= new SettingsImportFlow({
    discover,
    historySources: () => getHistoryImportService().list(),
    setHistoryEnabled: (id, enabled) =>
      getHistoryImportService().setEnabled(id, enabled),
    begin: () => {
      activeContext = new ImportContext()
    },
    present: presentBeforeImport,
    end: async () => {
      const context = activeContext
      activeContext = undefined
      await context?.dispose()
    },
    watchSafari: (found) => {
      const watch = new SafariExportWatch(app.getPath('downloads'), found)
      watch.startWatching()
      return () => watch.stop()
    },
    requestAccess: async () => {
      chromeAccessActive =
        createMacNativeSettingsBridge().requestChromeImportAccess(
          join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome'),
        )
      return chromeAccessActive
    },
    import: importJob,
    refresh: () => refresh(),
    destinations: () =>
      getProfileRegistry()
        .listProfiles()
        .filter((p) => !p.offTheRecord)
        .map((p) => ({ id: p.id, name: p.name })),
    chooseFile: async (source) => {
      const extensions =
        source === 'safari'
          ? ['zip']
          : source === 'bookmark-file'
            ? ['html', 'htm']
            : source === 'history-file'
              ? ['json', 'csv']
              : ['csv']
      const result = await dialog.showOpenDialog({
        title: 'Choose an export',
        properties: ['openFile'],
        filters: [{ name: 'Browser export', extensions }],
      })
      return result.canceled ? undefined : result.filePaths[0]
    },
    trash: (path) => shell.trashItem(path),
    openSafari: async () => {
      const error = await shell.openPath('/Applications/Safari.app')
      if (error) throw new Error(error)
    },
    exportBookmarks: async (id) => {
      const target = destination(id)
      const ses = session.fromPartition(target.partition)
      const path = ses.getStoragePath()
      if (!path) throw new Error('No profile storage')
      const nodes = readChromiumBookmarkStores(path)
      const result = await dialog.showSaveDialog({
        title: 'Export bookmarks',
        defaultPath: 'Bookmarks.html',
        filters: [{ name: 'Bookmarks', extensions: ['html'] }],
      })
      if (result.canceled || !result.filePath) return false
      await writeFile(result.filePath, bookmarksHTML(nodes), { mode: 0o600 })
      return true
    },
  }))
}
