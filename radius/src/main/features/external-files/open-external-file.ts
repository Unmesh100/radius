import { statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { app as ElectronApp } from 'electron'

const MAX_PENDING_EXTERNAL_FILE_PATHS = 32
const requireElectron = createRequire(import.meta.url)

type ExternalFileOpenHandlers = {
  openUrlInProfile: (profileId: string, url: string) => void
  resolveProfileId: () => string
}

let externalFileRoutingReady = false
const pendingExternalFilePaths: string[] = []

function isElectronAppReady(): boolean {
  const electron = requireElectron('electron') as { app?: typeof ElectronApp }
  return electron.app?.isReady() === true
}

export function isOpenableExternalFilePath(filePath: string): boolean {
  const trimmed = filePath.trim()
  if (!trimmed || trimmed.startsWith('-')) return false
  try {
    return statSync(trimmed).isFile()
  } catch {
    return false
  }
}

export function externalFilePathToTabUrl(filePath: string): string | null {
  if (!isOpenableExternalFilePath(filePath)) return null
  return pathToFileURL(filePath).href
}

export function externalFileUrlToPath(fileUrl: string): string | null {
  try {
    const url = new URL(fileUrl)
    if (url.protocol !== 'file:') return null
    return fileURLToPath(url)
  } catch {
    return null
  }
}

function queueExternalFilePath(filePath: string): void {
  if (!pendingExternalFilePaths.includes(filePath)) {
    pendingExternalFilePaths.push(filePath)
    if (pendingExternalFilePaths.length > MAX_PENDING_EXTERNAL_FILE_PATHS) {
      pendingExternalFilePaths.shift()
    }
  }
}

export function openExternalFilePath(
  filePath: string,
  handlers: ExternalFileOpenHandlers,
): void {
  const url = externalFilePathToTabUrl(filePath)
  if (!url) return

  if (!isElectronAppReady() || !externalFileRoutingReady) {
    queueExternalFilePath(filePath)
    return
  }

  const profileId = handlers.resolveProfileId()
  handlers.openUrlInProfile(profileId, url)
}

export function openExternalFileUrl(
  fileUrl: string,
  handlers: ExternalFileOpenHandlers,
): boolean {
  const filePath = externalFileUrlToPath(fileUrl)
  if (!filePath) return false
  openExternalFilePath(filePath, handlers)
  return true
}

export function handleExternalFileOpen(
  filePath: string,
  handlers: ExternalFileOpenHandlers,
): void {
  openExternalFilePath(filePath, handlers)
}

export function handleExternalFileOpenUrl(
  fileUrl: string,
  handlers: ExternalFileOpenHandlers,
): boolean {
  const filePath = externalFileUrlToPath(fileUrl)
  if (!filePath) return false
  openExternalFilePath(filePath, handlers)
  return true
}

function flushPendingExternalFilePaths(handlers: ExternalFileOpenHandlers): void {
  if (pendingExternalFilePaths.length === 0) return
  const filePaths = pendingExternalFilePaths.splice(0)
  for (const filePath of filePaths) {
    openExternalFilePath(filePath, handlers)
  }
}

export function markExternalFileRoutingReady(
  handlers: ExternalFileOpenHandlers,
): void {
  externalFileRoutingReady = true
  flushPendingExternalFilePaths(handlers)
}

export function extractExternalFilePathsFromArgv(argv: readonly string[]): string[] {
  // macOS delivers cold-start file opens through `open-file`; argv would duplicate them.
  if (process.platform === 'darwin') return []
  // argv[0] is the Electron executable itself; never open it as a document.
  const execPath = normalizeArgvPath(process.execPath)
  return argv
    .map((arg) => externalFileUrlToPath(arg) ?? arg)
    .filter((filePath) => normalizeArgvPath(filePath) !== execPath)
    .filter(isOpenableExternalFilePath)
}

function normalizeArgvPath(filePath: string): string {
  const resolved = resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}
