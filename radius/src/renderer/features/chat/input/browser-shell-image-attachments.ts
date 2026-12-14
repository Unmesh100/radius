import * as React from 'react'

import type { ChatAttachment, ChatAttachmentSource, ChatMessage } from '@inspector/contracts'
import type {
  ChatInputAttachmentItem,
  ChatInputAttachmentsFeature,
} from '@inspector/chat-ui'
import {
  ACCEPTED_BROWSER_SHELL_ATTACHMENT_TYPES,
  classifyChatAttachmentKind,
  describeAttachmentKind,
  isImageAttachmentKind,
  isSupportedBrowserShellAttachment,
  isVideoAttachmentKind,
} from '@shared/chat/attachment-kinds'

import { randomId } from '../../../shared/lib/random-id.ts'
import { createVideoThumbnailDataUrl } from './browser-shell-video-thumbnail'

const DB_NAME = 'browser-shell-chat-images'
const DB_VERSION = 1
const STORE_NAME = 'attachments'

const IMAGE_MIME_PATTERN = /^image\//i
const IMAGE_EXTENSION_PATTERN = /\.(apng|avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i
const PASTED_TEXT_ATTACHMENT_NAME = 'pasted-text.txt'
const PASTED_TEXT_ATTACHMENT_TITLE_CHARS = 30

export const PASTED_TEXT_ATTACHMENT_MIN_CHARS = 2000
export const PASTED_TEXT_ATTACHMENT_MIN_LINES = 30

export { ACCEPTED_BROWSER_SHELL_ATTACHMENT_TYPES }
export const ACCEPTED_BROWSER_SHELL_IMAGE_TYPES = [
  'image/apng',
  'image/avif',
  'image/bmp',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/svg+xml',
  'image/webp',
  '.apng',
  '.avif',
  '.bmp',
  '.gif',
  '.ico',
  '.jpeg',
  '.jpg',
  '.png',
  '.svg',
  '.webp',
].join(',')

export type BrowserShellImageAttachmentMetadata = ChatAttachment & {
  id: string
  originalName: string
  mimeType: string
  size: number
  createdAt: number
}

type StoredImageAttachment = {
  id: string
  metadata: BrowserShellImageAttachmentMetadata
  blob: Blob
}

export type BrowserShellImageAttachment = {
  id: string
  file?: File
  previewUrl?: string
  mediaUrl?: string
  displayTitle?: string
  metadata: BrowserShellImageAttachmentMetadata
  status: 'pending' | 'ready' | 'error'
}

type AttachmentHistoryItem = {
  attachment: BrowserShellImageAttachment
  index: number
}

type AttachmentHistoryEntry = {
  kind: 'add' | 'remove'
  items: AttachmentHistoryItem[]
  /** Order while the affected items were present, before any send cleanup. */
  attachmentOrder: string[]
}

type AttachmentHistoryState = {
  canUndo: boolean
  canRedo: boolean
  lastMutationAt: number
}

const MAX_ATTACHMENT_HISTORY_ENTRIES = 50

function debugImageAttachments(message: string, details?: Record<string, unknown>): void {
  if (!import.meta.env?.DEV) return
  console.debug(`[browser-shell:image-attachments] ${message}`, details ?? '')
}

function describeDataTransfer(dataTransfer: DataTransfer | null): Record<string, unknown> {
  if (!dataTransfer) return { hasDataTransfer: false }
  return {
    hasDataTransfer: true,
    types: Array.from(dataTransfer.types ?? []),
    itemCount: dataTransfer.items?.length ?? 0,
    fileCount: dataTransfer.files?.length ?? 0,
    items: Array.from(dataTransfer.items ?? []).map((item) => ({
      kind: item.kind,
      type: item.type,
    })),
    files: Array.from(dataTransfer.files ?? []).map((file) => ({
      name: file.name,
      type: file.type,
      size: file.size,
    })),
  }
}

function containsFiles(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false
  if (Array.from(dataTransfer.types ?? []).includes('Files')) return true
  if ((dataTransfer.items?.length ?? 0) > 0) {
    return Array.from(dataTransfer.items).some((item) => item.kind === 'file')
  }
  return (dataTransfer.files?.length ?? 0) > 0
}

function isDragEventInsideCurrentTarget(event: React.DragEvent<HTMLElement>): boolean {
  const rect = event.currentTarget.getBoundingClientRect()
  return (
    event.clientX >= rect.left
    && event.clientX <= rect.right
    && event.clientY >= rect.top
    && event.clientY <= rect.bottom
  )
}

function createAttachmentId(): string {
  return randomId('att')
}

function absolutePathForFile(file: File): string | undefined {
  const getPathForFile = typeof window === 'undefined'
    ? undefined
    : window.browserShell?.getPathForFile
  if (typeof getPathForFile !== 'function') return undefined

  try {
    const absolutePath = getPathForFile(file).trim()
    return absolutePath || undefined
  } catch {
    return undefined
  }
}

export function isSupportedImageFile(file: File): boolean {
  if (file.type && IMAGE_MIME_PATTERN.test(file.type)) {
    return true
  }
  return IMAGE_EXTENSION_PATTERN.test(file.name)
}

export function isSupportedAttachmentFile(file: File): boolean {
  return isSupportedBrowserShellAttachment({
    originalName: file.name,
    mimeType: file.type,
  })
}

export function shouldAttachPastedTextAsFile(text: string): boolean {
  const normalized = text.replace(/\r\n?/g, '\n')
  const trimmed = normalized.trim()
  if (!trimmed) return false
  return trimmed.length >= PASTED_TEXT_ATTACHMENT_MIN_CHARS
    || normalized.split('\n').length >= PASTED_TEXT_ATTACHMENT_MIN_LINES
}

export function createPastedTextAttachmentFile(text: string, createdAt = Date.now()): File {
  return new File([text.replace(/\r\n?/g, '\n')], PASTED_TEXT_ATTACHMENT_NAME, {
    type: 'text/plain',
    lastModified: createdAt,
  })
}

export function createPastedTextAttachmentTitle(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim()
  if (!normalized) return PASTED_TEXT_ATTACHMENT_NAME
  if (normalized.length <= PASTED_TEXT_ATTACHMENT_TITLE_CHARS) return normalized
  return `${normalized.slice(0, PASTED_TEXT_ATTACHMENT_TITLE_CHARS).trimEnd()}...`
}

export function createImageAttachmentMetadata(
  file: File,
  source: ChatAttachmentSource = 'drop',
): BrowserShellImageAttachmentMetadata {
  const attachmentKind = classifyChatAttachmentKind({
    originalName: file.name,
    mimeType: file.type,
  })
  const absolutePath = absolutePathForFile(file)
  return {
    id: createAttachmentId(),
    attachmentKind,
    source,
    ...(absolutePath ? { absolutePath } : {}),
    originalName: file.name || 'image',
    mimeType: file.type || 'application/octet-stream',
    size: file.size,
    createdAt: Date.now(),
  }
}

export function stripTransientAttachmentData(attachments: ChatAttachment[]): ChatAttachment[] {
  return attachments.map(({ dataUrl: _dataUrl, ...attachment }) => attachment)
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
  if (!match) return null

  const mimeType = match[1] || 'application/octet-stream'
  const binary = atob(match[2] ?? '')
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return new Blob([bytes], { type: mimeType })
}

function fileExactDedupeKey(file: File): string {
  return `${file.name}:${file.size}:${file.lastModified}:${file.type}`
}

function fileClipboardMirrorKey(file: File): string {
  return `${file.name}:${file.size}:${file.type}`
}

function attachmentHistoryNow(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now()
}

function snapshotAttachmentForHistory(attachment: BrowserShellImageAttachment): BrowserShellImageAttachment {
  const { previewUrl: _previewUrl, mediaUrl, metadata, ...rest } = attachment
  const reusableMediaUrl = mediaUrl && !mediaUrl.startsWith('blob:') ? mediaUrl : undefined
  return {
    ...rest,
    ...(reusableMediaUrl ? { mediaUrl: reusableMediaUrl } : {}),
    metadata: { ...metadata },
  }
}

function reviveAttachmentFromHistory(snapshot: BrowserShellImageAttachment): BrowserShellImageAttachment {
  const previewUrl = snapshot.file && isImageAttachmentKind(
    snapshot.metadata.attachmentKind,
    snapshot.metadata.mimeType,
  )
    ? URL.createObjectURL(snapshot.file)
    : snapshot.metadata.thumbnailDataUrl
  const mediaUrl = snapshot.file && isVideoAttachmentKind(
    snapshot.metadata.attachmentKind,
    snapshot.metadata.mimeType,
  )
    ? URL.createObjectURL(snapshot.file)
    : snapshot.mediaUrl

  return {
    ...snapshot,
    metadata: { ...snapshot.metadata },
    ...(previewUrl ? { previewUrl } : {}),
    ...(mediaUrl ? { mediaUrl } : {}),
    status: snapshot.file ? 'pending' : snapshot.status,
  }
}

function cleanupAttachmentResources(
  attachment: BrowserShellImageAttachment,
  options: { deleteStored?: boolean } = {},
): void {
  if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl)
  if (attachment.mediaUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.mediaUrl)
  if (options.deleteStored === true) {
    void deleteStoredImageAttachment(attachment.id)
  }
}

export function getSupportedImageFilesFromDataTransfer(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) return []
  const files = new Map<string, File>()
  const clipboardMirrorKeys = new Set<string>()

  for (const file of Array.from(dataTransfer.files ?? [])) {
    if (!isSupportedAttachmentFile(file)) continue
    files.set(fileExactDedupeKey(file), file)
    clipboardMirrorKeys.add(fileClipboardMirrorKey(file))
  }

  for (const item of Array.from(dataTransfer.items ?? [])) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (!file || !isSupportedAttachmentFile(file)) continue
    const mirrorKey = fileClipboardMirrorKey(file)
    if (clipboardMirrorKeys.has(mirrorKey)) continue
    files.set(fileExactDedupeKey(file), file)
    clipboardMirrorKeys.add(mirrorKey)
  }

  return Array.from(files.values())
}

function getIndexedDB(): IDBFactory {
  if (typeof indexedDB === 'undefined') {
    throw new Error('IndexedDB is not available in this browser-shell renderer')
  }
  return indexedDB
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = getIndexedDB().open(DB_NAME, DB_VERSION)

    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
    }

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Failed to open image attachment database'))
  })
}

/**
 * A broken Chromium storage service can leave IndexedDB requests hanging
 * forever (no success, no error). The store is only a preview/restore cache —
 * the live `File` stays in memory — so every operation is bounded: reject
 * after this deadline instead of holding composer state (and the send button)
 * hostage.
 */
export const IMAGE_ATTACHMENT_STORE_TIMEOUT_MS = 2_500

/**
 * Trips after the first timed-out operation so later ones fail fast instead
 * of each paying the full timeout: a wedged storage backend stays wedged for
 * the page's lifetime, and one 2.5s stall per page is the acceptable cost of
 * detecting it.
 */
let imageAttachmentStoreUnavailable = false

/** Test-only: clear the tripped-store breaker between test cases. */
export function resetImageAttachmentStoreAvailabilityForTests(): void {
  imageAttachmentStoreUnavailable = false
}

function withStoreTimeout<T>(operation: Promise<T>, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      imageAttachmentStoreUnavailable = true
      reject(new Error(`Image attachment store ${label} timed out after ${IMAGE_ATTACHMENT_STORE_TIMEOUT_MS}ms`))
    }, IMAGE_ATTACHMENT_STORE_TIMEOUT_MS)
    operation.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  if (imageAttachmentStoreUnavailable) {
    throw new Error('Image attachment store is unavailable: a previous operation timed out')
  }
  return withStoreTimeout((async () => {
    const db = await openDatabase()
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode)
      const request = run(transaction.objectStore(STORE_NAME))

      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('Image attachment database request failed'))
      transaction.oncomplete = () => db.close()
      transaction.onerror = () => {
        db.close()
        reject(transaction.error ?? new Error('Image attachment database transaction failed'))
      }
    })
  })(), mode)
}

export async function storeImageAttachment(file: File, metadata: BrowserShellImageAttachmentMetadata): Promise<void> {
  await withStore('readwrite', (store) => store.put({ id: metadata.id, metadata, blob: file }))
}

async function persistImageAttachmentDataUrl(attachment: ChatAttachment): Promise<ChatAttachment> {
  if (!attachment.dataUrl) return attachment

  const blob = dataUrlToBlob(attachment.dataUrl)
  if (!blob) return attachment

  const id = attachment.id ?? createAttachmentId()
  const originalName = attachment.originalName || 'image'
  const mimeType = attachment.mimeType || blob.type || 'application/octet-stream'
  const size = attachment.size ?? blob.size
  const createdAt = attachment.createdAt ?? Date.now()
  const metadata: BrowserShellImageAttachmentMetadata = {
    id,
    absolutePath: attachment.absolutePath,
    relativePath: attachment.relativePath,
    originalName,
    mimeType,
    size,
    createdAt,
  }
  const file = new File([blob], originalName, { type: mimeType, lastModified: createdAt })

  await storeImageAttachment(file, metadata)
  return { ...attachment, id, originalName, mimeType, size, createdAt }
}

export async function persistImageAttachmentDataUrls(
  attachments: readonly ChatAttachment[],
): Promise<ChatAttachment[]> {
  return Promise.all(
    attachments.map(async (attachment) => {
      try {
        return await persistImageAttachmentDataUrl(attachment)
      } catch (error) {
        debugImageAttachments('failed to persist image attachment data URL', {
          id: attachment.id ?? null,
          name: attachment.originalName,
          error: error instanceof Error ? error.message : String(error),
        })
        return attachment
      }
    }),
  )
}

export async function getStoredImageAttachment(id: string): Promise<StoredImageAttachment | null> {
  const record = await withStore<StoredImageAttachment | undefined>('readonly', (store) => store.get(id))
  return record ?? null
}

async function deleteStoredImageAttachment(id: string): Promise<void> {
  // Best-effort cache eviction; callers fire-and-forget with `void`.
  await withStore('readwrite', (store) => store.delete(id)).catch(() => undefined)
}

export async function blobToDataUrl(blob: Blob, fallbackMimeType = 'application/octet-stream'): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result)
          return
        }
        reject(new Error('Failed to read image attachment as a data URL'))
      }
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read image attachment'))
      reader.readAsDataURL(blob)
    })
  }

  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize)
    binary += String.fromCharCode(...chunk)
  }

  const mimeType = blob.type || fallbackMimeType
  return `data:${mimeType};base64,${btoa(binary)}`
}

export async function getStoredImageAttachmentDataUrl(id: string): Promise<string | null> {
  const record = await getStoredImageAttachment(id)
  if (!record) return null
  return blobToDataUrl(record.blob, record.metadata.mimeType)
}

/**
 * Resolve composer attachments into send-ready `ChatAttachment`s (metadata +
 * inline data URL). Read from the live `File` instead of waiting on the
 * IndexedDB preview cache so a pending cache write never blocks typed text.
 */
export async function materializeImageAttachmentsForSend(
  imageAttachments: BrowserShellImageAttachment[],
): Promise<ChatAttachment[]> {
  const attachments = await Promise.all(
    imageAttachments.map(async (attachment) => {
      if (!attachment.file) return attachment.metadata
      if (
        attachment.metadata.absolutePath
        && !isImageAttachmentKind(attachment.metadata.attachmentKind, attachment.metadata.mimeType)
      ) {
        return attachment.metadata
      }
      const dataUrl = await blobToDataUrl(attachment.file, attachment.metadata.mimeType)
        .catch((error) => {
          debugImageAttachments('failed to materialize attachment for send', {
            id: attachment.id,
            name: attachment.metadata.originalName,
            error: error instanceof Error ? error.message : String(error),
          })
          return null
        })
      if (!dataUrl) return null
      if (typeof indexedDB !== 'undefined') {
        // Cache write only (sent-message previews hydrate from it); never
        // block the send on it — the data URL above is what the send carries,
        // and a slow or wedged store would stall the submit otherwise.
        void storeImageAttachment(attachment.file, attachment.metadata).catch((error) => {
          debugImageAttachments('failed to store image attachment during send materialization', {
            id: attachment.id,
            name: attachment.metadata.originalName,
            error: error instanceof Error ? error.message : String(error),
          })
        })
      }
      return { ...attachment.metadata, dataUrl }
    }),
  )
  return attachments.filter((attachment): attachment is NonNullable<typeof attachment> => Boolean(attachment))
}

export async function materializeReadyImageAttachments(
  readyAttachments: BrowserShellImageAttachment[],
): Promise<ChatAttachment[]> {
  return materializeImageAttachmentsForSend(readyAttachments)
}

async function resolveVideoMediaUrl(
  metadata: BrowserShellImageAttachmentMetadata,
  file?: File,
): Promise<string | undefined> {
  if (!isVideoAttachmentKind(metadata.attachmentKind, metadata.mimeType)) return undefined
  if (file) return URL.createObjectURL(file)

  const path = metadata.materializedPath ?? metadata.absolutePath
  if (!path || typeof window === 'undefined' || typeof window.browserShell?.readTextFile !== 'function') {
    return undefined
  }
  const response = await window.browserShell.readTextFile({ path }).catch(() => null)
  return response?.success && response.previewKind === 'video' ? response.previewUrl : undefined
}

async function restoreImageAttachment(
  attachment: ChatAttachment,
): Promise<BrowserShellImageAttachment | null> {
  const record = attachment.id
    ? await getStoredImageAttachment(attachment.id).catch(() => null)
    : null
  const blob = record?.blob ?? (attachment.dataUrl ? dataUrlToBlob(attachment.dataUrl) : null)
  if (!blob && !attachment.absolutePath && !attachment.materializedPath) return null

  const id = attachment.id ?? record?.metadata.id ?? createAttachmentId()
  const originalName = attachment.originalName || record?.metadata.originalName || 'attachment'
  const mimeType =
    attachment.mimeType
    || record?.metadata.mimeType
    || blob?.type
    || 'application/octet-stream'
  const size = attachment.size ?? record?.metadata.size ?? blob?.size ?? 0
  const createdAt = attachment.createdAt ?? record?.metadata.createdAt ?? Date.now()
  const metadata: BrowserShellImageAttachmentMetadata = {
    ...record?.metadata,
    ...attachment,
    id,
    attachmentKind: classifyChatAttachmentKind({
      originalName,
      mimeType,
      attachmentKind: attachment.attachmentKind ?? record?.metadata.attachmentKind,
    }),
    originalName,
    mimeType,
    size,
    createdAt,
  }
  const file = blob
    ? new File([blob], originalName, { type: mimeType, lastModified: createdAt })
    : undefined
  const previewUrl = file && isImageAttachmentKind(metadata.attachmentKind, metadata.mimeType)
    ? URL.createObjectURL(file)
    : metadata.thumbnailDataUrl
  const mediaUrl = await resolveVideoMediaUrl(metadata, file)
  const displayTitle = blob && metadata.source === 'paste' && metadata.attachmentKind === 'text'
    ? createPastedTextAttachmentTitle(await blob.slice(0, 2048).text())
    : undefined

  return {
    id,
    ...(file ? { file } : {}),
    ...(previewUrl ? { previewUrl } : {}),
    ...(mediaUrl ? { mediaUrl } : {}),
    ...(displayTitle ? { displayTitle } : {}),
    metadata,
    status: 'ready',
  }
}

export function useBrowserShellImageAttachments() {
  const latestAttachmentsRef = React.useRef<BrowserShellImageAttachment[]>([])
  const pendingSavesRef = React.useRef(new Map<string, { retainStored: boolean; count: number }>())
  const undoStackRef = React.useRef<AttachmentHistoryEntry[]>([])
  const redoStackRef = React.useRef<AttachmentHistoryEntry[]>([])
  const dragDepthRef = React.useRef(0)
  const [attachments, setAttachments] = React.useState<BrowserShellImageAttachment[]>([])
  const [isDragOver, setIsDragOver] = React.useState(false)
  const [historyState, setHistoryState] = React.useState<AttachmentHistoryState>({
    canUndo: false,
    canRedo: false,
    lastMutationAt: 0,
  })

  React.useEffect(() => {
    latestAttachmentsRef.current = attachments
  }, [attachments])

  React.useEffect(() => {
    return () => {
      latestAttachmentsRef.current.forEach((attachment) => {
        cleanupAttachmentResources(attachment)
      })
    }
  }, [])

  const syncHistoryState = React.useCallback((lastMutationAt = attachmentHistoryNow()) => {
    setHistoryState({
      canUndo: undoStackRef.current.length > 0,
      canRedo: redoStackRef.current.length > 0,
      lastMutationAt,
    })
  }, [])

  const resetAttachmentHistory = React.useCallback(() => {
    undoStackRef.current = []
    redoStackRef.current = []
    syncHistoryState(0)
  }, [syncHistoryState])

  const recordAttachmentHistory = React.useCallback((entry: AttachmentHistoryEntry) => {
    if (entry.items.length === 0) return
    undoStackRef.current = [...undoStackRef.current, entry].slice(-MAX_ATTACHMENT_HISTORY_ENTRIES)
    redoStackRef.current = []
    syncHistoryState()
  }, [syncHistoryState])

  const persistAttachmentFile = React.useCallback((attachment: BrowserShellImageAttachment) => {
    if (!attachment.file) return
    if (
      attachment.metadata.absolutePath
      && !isImageAttachmentKind(attachment.metadata.attachmentKind, attachment.metadata.mimeType)
    ) {
      // Native files remain available at their original path. Avoid copying
      // potentially large recordings and documents into the renderer's
      // IndexedDB preview cache just to mark the composer item ready.
      setAttachments((current) =>
        current.map((item) =>
          item.id === attachment.id ? { ...item, status: 'ready' } : item,
        ),
      )
      return
    }
    const save = pendingSavesRef.current.get(attachment.id) ?? { retainStored: false, count: 0 }
    save.count += 1
    pendingSavesRef.current.set(attachment.id, save)
    storeImageAttachment(attachment.file, attachment.metadata)
      .then(() => {
        debugImageAttachments('stored attachment', {
          id: attachment.id,
          name: attachment.metadata.originalName,
          mimeType: attachment.metadata.mimeType,
          size: attachment.metadata.size,
        })
        setAttachments((current) => {
          if (!current.some((item) => item.id === attachment.id)) {
            if (!save.retainStored) void deleteStoredImageAttachment(attachment.id)
            return current
          }
          return current.map((item) =>
            item.id === attachment.id ? { ...item, status: 'ready' } : item,
          )
        })
      })
      .catch((error) => {
        // The store is only a preview/restore cache; the live File in memory
        // is what send materializes. Keep the attachment usable so a broken
        // storage backend never pins status at 'pending' (which disables the
        // send button) or blocks the paste-to-send flow.
        debugImageAttachments('failed to store attachment; keeping it in memory only', {
          id: attachment.id,
          name: attachment.metadata.originalName,
          error: error instanceof Error ? error.message : String(error),
        })
        setAttachments((current) =>
          current.map((item) =>
            item.id === attachment.id ? { ...item, status: 'ready' } : item,
          ),
        )
      })
      .finally(() => {
        save.count -= 1
        if (save.count === 0 && pendingSavesRef.current.get(attachment.id) === save) {
          pendingSavesRef.current.delete(attachment.id)
        }
      })
  }, [])

  const generateVideoThumbnail = React.useCallback((attachment: BrowserShellImageAttachment) => {
    if (
      !attachment.file
      || !isVideoAttachmentKind(attachment.metadata.attachmentKind, attachment.metadata.mimeType)
    ) {
      return
    }
    void createVideoThumbnailDataUrl(attachment.file).then((thumbnailDataUrl) => {
      if (!thumbnailDataUrl) return
      setAttachments((current) => current.map((item) => (
        item.id === attachment.id
          ? {
              ...item,
              previewUrl: thumbnailDataUrl,
              metadata: { ...item.metadata, thumbnailDataUrl },
            }
          : item
      )))
    })
  }, [])

  const removeHistoryItems = React.useCallback((items: AttachmentHistoryItem[]) => {
    const ids = new Set(items.map((item) => item.attachment.id))
    latestAttachmentsRef.current
      .filter((attachment) => ids.has(attachment.id))
      .forEach((attachment) => cleanupAttachmentResources(attachment, { deleteStored: true }))
    setAttachments((current) => current.filter((attachment) => !ids.has(attachment.id)))
  }, [])

  const restoreHistoryItems = React.useCallback((items: AttachmentHistoryItem[]) => {
    const existingIds = new Set(latestAttachmentsRef.current.map((attachment) => attachment.id))
    const revivedItems = [...items]
      .sort((left, right) => left.index - right.index)
      .filter((item) => !existingIds.has(item.attachment.id))
      .map((item) => ({
        index: item.index,
        attachment: reviveAttachmentFromHistory(item.attachment),
      }))

    if (revivedItems.length === 0) return

    setAttachments((current) => {
      const next = [...current]
      for (const item of revivedItems) {
        const index = Math.max(0, Math.min(item.index, next.length))
        next.splice(index, 0, item.attachment)
      }
      return next
    })
    revivedItems.forEach((item) => persistAttachmentFile(item.attachment))
    revivedItems.forEach((item) => generateVideoThumbnail(item.attachment))
  }, [generateVideoThumbnail, persistAttachmentFile])

  const undoAttachmentChange = React.useCallback((): boolean => {
    const entry = undoStackRef.current.pop()
    if (!entry) {
      syncHistoryState()
      return false
    }

    redoStackRef.current = [...redoStackRef.current, entry].slice(-MAX_ATTACHMENT_HISTORY_ENTRIES)
    if (entry.kind === 'add') {
      removeHistoryItems(entry.items)
    } else {
      restoreHistoryItems(entry.items)
    }
    syncHistoryState()
    return true
  }, [removeHistoryItems, restoreHistoryItems, syncHistoryState])

  const redoAttachmentChange = React.useCallback((): boolean => {
    const entry = redoStackRef.current.pop()
    if (!entry) {
      syncHistoryState()
      return false
    }

    undoStackRef.current = [...undoStackRef.current, entry].slice(-MAX_ATTACHMENT_HISTORY_ENTRIES)
    if (entry.kind === 'add') {
      restoreHistoryItems(entry.items)
    } else {
      removeHistoryItems(entry.items)
    }
    syncHistoryState()
    return true
  }, [removeHistoryItems, restoreHistoryItems, syncHistoryState])

  const addFiles = React.useCallback((
    files: Iterable<File>,
    source: ChatAttachmentSource = 'drop',
    getDisplayTitle?: (file: File) => string | undefined,
  ) => {
    const acceptedFiles = Array.from(files).filter(isSupportedAttachmentFile)
    if (acceptedFiles.length === 0) {
      debugImageAttachments('addFiles ignored unsupported files')
      return
    }

    debugImageAttachments('adding files', {
      count: acceptedFiles.length,
      files: acceptedFiles.map((file) => ({ name: file.name, type: file.type, size: file.size })),
    })

    const nextAttachments = acceptedFiles.map((file) => {
      const metadata = createImageAttachmentMetadata(file, source)
      const previewUrl = isImageAttachmentKind(metadata.attachmentKind, metadata.mimeType)
        ? URL.createObjectURL(file)
        : undefined
      const mediaUrl = isVideoAttachmentKind(metadata.attachmentKind, metadata.mimeType)
        ? URL.createObjectURL(file)
        : undefined
      const displayTitle = getDisplayTitle?.(file)
      return {
        id: metadata.id,
        file,
        ...(previewUrl ? { previewUrl } : {}),
        ...(mediaUrl ? { mediaUrl } : {}),
        ...(displayTitle ? { displayTitle } : {}),
        metadata,
        status: 'pending' as const,
      }
    })

    recordAttachmentHistory({
      kind: 'add',
      attachmentOrder: [...latestAttachmentsRef.current, ...nextAttachments].map(attachment => attachment.id),
      items: nextAttachments.map((attachment, index) => ({
        attachment: snapshotAttachmentForHistory(attachment),
        index: latestAttachmentsRef.current.length + index,
      })),
    })
    setAttachments((current) => [...current, ...nextAttachments])

    nextAttachments.forEach(persistAttachmentFile)
    nextAttachments.forEach(generateVideoThumbnail)
  }, [generateVideoThumbnail, persistAttachmentFile, recordAttachmentHistory])

  const addPastedText = React.useCallback((text: string): boolean => {
    if (!shouldAttachPastedTextAsFile(text)) return false
    const file = createPastedTextAttachmentFile(text)
    debugImageAttachments('long text paste accepted', {
      name: file.name,
      size: file.size,
    })
    addFiles([file], 'paste', () => createPastedTextAttachmentTitle(text))
    return true
  }, [addFiles])

  const readAttachmentText = React.useCallback(async (id: string): Promise<string | null> => {
    const attachment = latestAttachmentsRef.current.find((item) => item.id === id)
    if (!attachment) return null
    const kind = attachment.metadata.attachmentKind
    const mimeType = attachment.metadata.mimeType
    if (kind !== 'text' && kind !== 'code' && kind !== 'log' && kind !== 'data' && !mimeType?.startsWith('text/')) {
      return null
    }
    if (attachment.file) {
      return attachment.file.text()
    }
    const record = await getStoredImageAttachment(id).catch(() => null)
    return record?.blob.text() ?? null
  }, [])

  const removeAttachment = React.useCallback((id: string) => {
    const index = latestAttachmentsRef.current.findIndex((attachment) => attachment.id === id)
    const removed = index === -1 ? null : latestAttachmentsRef.current[index]
    if (!removed) return

    recordAttachmentHistory({
      kind: 'remove',
      attachmentOrder: latestAttachmentsRef.current.map(attachment => attachment.id),
      items: [{
        attachment: snapshotAttachmentForHistory(removed),
        index,
      }],
    })
    debugImageAttachments('removing attachment', {
      id,
      name: removed.metadata.originalName,
    })
    cleanupAttachmentResources(removed, { deleteStored: true })
    setAttachments((current) => current.filter((attachment) => attachment.id !== id))
  }, [recordAttachmentHistory])

  // Send cleanup retains the saved data used by sent-message previews/resends.
  // Optional IDs let a delayed acceptance leave newer composer items alone.
  const clearAttachments = React.useCallback((attachmentIds?: readonly string[]) => {
    const ids = attachmentIds ? new Set(attachmentIds) : null
    for (const [id, save] of pendingSavesRef.current) {
      if (!ids || ids.has(id)) save.retainStored = true
    }
    setAttachments((current) => {
      const cleared = ids ? current.filter((attachment) => ids.has(attachment.id)) : current
      if (cleared.length > 0) {
        debugImageAttachments('clearing composer attachments', { count: cleared.length })
      }
      cleared.forEach((attachment) => cleanupAttachmentResources(attachment))
      return ids ? current.filter((attachment) => !ids.has(attachment.id)) : []
    })
    if (ids) {
      const keepUnsentItems = (entries: AttachmentHistoryEntry[]) => entries.flatMap((entry) => {
        const attachmentOrder = entry.attachmentOrder.filter(id => !ids.has(id))
        const indexes = new Map(attachmentOrder.map((id, index) => [id, index]))
        const items = entry.items.flatMap((item) => {
          const index = indexes.get(item.attachment.id)
          return index === undefined ? [] : [{ ...item, index }]
        })
        return items.length ? [{ ...entry, items, attachmentOrder }] : []
      })
      undoStackRef.current = keepUnsentItems(undoStackRef.current)
      redoStackRef.current = keepUnsentItems(redoStackRef.current)
      syncHistoryState()
    } else {
      resetAttachmentHistory()
    }
  }, [resetAttachmentHistory, syncHistoryState])

  const restoreAttachments = React.useCallback(async (imageAttachments: ChatAttachment[]) => {
    const restoredAttachments = (
      await Promise.all(imageAttachments.map((attachment) => restoreImageAttachment(attachment)))
    ).filter((attachment): attachment is BrowserShellImageAttachment => Boolean(attachment))

    if (restoredAttachments.length === 0) return

    setAttachments((current) => {
      const existingIds = new Set(current.map((attachment) => attachment.id))
      const uniqueAttachments: BrowserShellImageAttachment[] = []
      for (const attachment of restoredAttachments) {
        if (existingIds.has(attachment.id)) {
          cleanupAttachmentResources(attachment)
          continue
        }
        uniqueAttachments.push(attachment)
      }

      if (uniqueAttachments.length === 0) return current
      debugImageAttachments('restored composer attachments', {
        count: uniqueAttachments.length,
        ids: uniqueAttachments.map((attachment) => attachment.id),
      })
      return [...current, ...uniqueAttachments]
    })
    resetAttachmentHistory()
  }, [resetAttachmentHistory])

  const containsSupportedFiles = React.useCallback((dataTransfer: DataTransfer | null) => {
    if (!dataTransfer) return false
    if (dataTransfer.items && dataTransfer.items.length > 0) {
      return Array.from(dataTransfer.items).some((item) => {
        if (item.kind !== 'file') return false
        if (item.type && IMAGE_MIME_PATTERN.test(item.type)) return true
        const file = item.getAsFile()
        return file ? isSupportedAttachmentFile(file) : false
      })
    }
    return getSupportedImageFilesFromDataTransfer(dataTransfer).length > 0
  }, [])

  const handleDragEnter = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!containsFiles(event.dataTransfer)) {
      debugImageAttachments('dragenter ignored', describeDataTransfer(event.dataTransfer))
      return
    }
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    dragDepthRef.current += 1
    setIsDragOver(true)
    debugImageAttachments('dragenter accepted', {
      depth: dragDepthRef.current,
      ...describeDataTransfer(event.dataTransfer),
    })
  }, [])

  const handleDragOver = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!containsFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    if (!isDragOver) setIsDragOver(true)
    debugImageAttachments('dragover accepted', {
      mayContainAttachment: containsSupportedFiles(event.dataTransfer),
      ...describeDataTransfer(event.dataTransfer),
    })
  }, [containsSupportedFiles, isDragOver])

  const handleDragLeave = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!containsFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    if (isDragEventInsideCurrentTarget(event)) return
    dragDepthRef.current = 0
    setIsDragOver(false)
    debugImageAttachments('dragleave accepted', {
      depth: dragDepthRef.current,
      ...describeDataTransfer(event.dataTransfer),
    })
  }, [])

  const handleDrop = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!containsFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    const acceptedFiles = getSupportedImageFilesFromDataTransfer(event.dataTransfer)
    dragDepthRef.current = 0
    setIsDragOver(false)
    if (acceptedFiles.length === 0) {
      debugImageAttachments('drop ignored', describeDataTransfer(event.dataTransfer))
      return
    }
    debugImageAttachments('drop accepted', {
      acceptedCount: acceptedFiles.length,
      ...describeDataTransfer(event.dataTransfer),
    })
    addFiles(acceptedFiles)
  }, [addFiles])

  const handlePaste = React.useCallback((event: ClipboardEvent) => {
    const acceptedFiles = getSupportedImageFilesFromDataTransfer(event.clipboardData)
    if (acceptedFiles.length === 0) return

    event.preventDefault()
    event.stopPropagation()
    debugImageAttachments('paste accepted', {
      acceptedCount: acceptedFiles.length,
      files: acceptedFiles.map((file) => ({ name: file.name, type: file.type, size: file.size })),
    })
    addFiles(acceptedFiles, 'paste')
  }, [addFiles])

  const readyAttachments = React.useMemo(
    () => attachments.filter((attachment) => attachment.status === 'ready'),
    [attachments],
  )
  const hasPendingAttachments = React.useMemo(
    () => attachments.some((attachment) => attachment.status === 'pending'),
    [attachments],
  )
  const attachmentItems = React.useMemo<ChatInputAttachmentItem[]>(
    () =>
      attachments.map((attachment) => {
        const isImage = isImageAttachmentKind(
          attachment.metadata.attachmentKind,
          attachment.metadata.mimeType,
        )
        const isVideo = isVideoAttachmentKind(
          attachment.metadata.attachmentKind,
          attachment.metadata.mimeType,
        )
        const isPastedText = attachment.metadata.source === 'paste'
          && attachment.metadata.attachmentKind === 'text'
        return {
          id: attachment.id,
          kind: isImage
            ? 'image' as const
            : isVideo && attachment.previewUrl
              ? 'video' as const
              : 'file' as const,
          previewUrl: attachment.previewUrl,
          mediaUrl: attachment.mediaUrl,
          alt: attachment.metadata.originalName,
          title: attachment.displayTitle ?? attachment.metadata.originalName,
          subtitle: isPastedText ? 'Pasted text' : describeAttachmentKind(attachment.metadata.attachmentKind),
          actionLabel: isPastedText ? 'Show in text field' : undefined,
          warningText:
            attachment.status === 'error'
              ? 'Attachment could not be stored. Remove it and try again.'
              : undefined,
        }
      }),
    [attachments],
  )

  return {
    attachments,
    attachmentItems,
    readyAttachments,
    hasAttachments: attachments.length > 0,
    hasPendingAttachments,
    hasErroredAttachments: attachments.some((attachment) => attachment.status === 'error'),
    isDragOver,
    canUndoAttachmentChange: historyState.canUndo,
    canRedoAttachmentChange: historyState.canRedo,
    lastAttachmentHistoryMutationAt: historyState.lastMutationAt,
    addFiles,
    addPastedText,
    readAttachmentText,
    clearAttachments,
    restoreAttachments,
    removeAttachment,
    undoAttachmentChange,
    redoAttachmentChange,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handlePaste,
  }
}

interface BuildChatInputAttachmentFeatureOptions {
  enabled: boolean
  onOpen?: (id: string) => void
  imagePicker?: {
    icon: React.ReactNode
    onClick: () => void
    ariaLabel: string
    title?: string
  }
}

/**
 * Map the data-only `useBrowserShellImageAttachments` shape into the
 * UI-aware `ChatInputAttachmentsFeature` consumed by the shared
 * `<ChatInput>`. Returns `false` (rather than `undefined`) when image
 * attachments are disabled, matching the prop's discriminator.
 *
 * Pure builder so the chat surface can call it inline without an extra
 * `useMemo` wrapper. The picker callbacks are passed verbatim, so the
 * feature object's identity changes with `items` only.
 */
export function buildChatInputAttachmentFeature(
  attachments: ReturnType<typeof useBrowserShellImageAttachments>,
  options: BuildChatInputAttachmentFeatureOptions,
): ChatInputAttachmentsFeature | false {
  if (!options.enabled) return false
  return {
    items: attachments.attachmentItems,
    isDragOver: attachments.isDragOver,
    onRemove: attachments.removeAttachment,
    ...(options.onOpen ? { onOpen: options.onOpen } : {}),
    canUndo: attachments.canUndoAttachmentChange,
    canRedo: attachments.canRedoAttachmentChange,
    lastHistoryMutationAt: attachments.lastAttachmentHistoryMutationAt,
    onUndo: attachments.undoAttachmentChange,
    onRedo: attachments.redoAttachmentChange,
    onDragEnter: attachments.handleDragEnter,
    onDragOver: attachments.handleDragOver,
    onDragLeave: attachments.handleDragLeave,
    onDrop: attachments.handleDrop,
    ...(options.imagePicker
      ? {
          imagePicker: {
            icon: options.imagePicker.icon,
            onClick: options.imagePicker.onClick,
            ariaLabel: options.imagePicker.ariaLabel,
            title: options.imagePicker.title,
          },
        }
      : {}),
  }
}

export type MessageAttachmentPreviewDescriptor = {
  id: string
  isVideo: boolean
  path?: string
}

export async function resolveMessageAttachmentPreview(
  descriptor: MessageAttachmentPreviewDescriptor,
): Promise<readonly [string, string] | null> {
  const record = await getStoredImageAttachment(descriptor.id).catch(() => null)
  if (record) return [descriptor.id, URL.createObjectURL(record.blob)]
  if (!descriptor.path || typeof window === 'undefined' || typeof window.browserShell?.readTextFile !== 'function') {
    return null
  }
  const response = await window.browserShell.readTextFile({ path: descriptor.path }).catch(() => null)
  return response?.success && response.previewKind === (descriptor.isVideo ? 'video' : 'image')
    ? [descriptor.id, response.previewUrl]
    : null
}

function collectMessageAttachmentPreviewDescriptors(
  messages: readonly ChatMessage[],
): MessageAttachmentPreviewDescriptor[] {
  const descriptors = new Map<string, MessageAttachmentPreviewDescriptor>()
  for (const message of messages) {
    const attachments = message.metadata?.attachments ?? message.metadata?.imageAttachments ?? []
    for (const attachment of attachments) {
      if (!attachment.id) continue
      const isVideo = isVideoAttachmentKind(attachment.attachmentKind, attachment.mimeType)
      if (!isVideo && !isImageAttachmentKind(attachment.attachmentKind, attachment.mimeType)) continue
      descriptors.set(attachment.id, {
        id: attachment.id,
        isVideo,
        path: attachment.materializedPath ?? attachment.absolutePath,
      })
    }
  }
  return Array.from(descriptors.values()).sort((left, right) => left.id.localeCompare(right.id))
}

export function useBrowserShellMessageAttachmentPreviews(messages: readonly ChatMessage[]): Map<string, string> {
  const [previewUrls, setPreviewUrls] = React.useState<Map<string, string>>(() => new Map())
  const previewUrlsRef = React.useRef(previewUrls)
  const attachmentKey = React.useMemo(
    () => JSON.stringify(collectMessageAttachmentPreviewDescriptors(messages)),
    [messages],
  )

  React.useEffect(() => {
    previewUrlsRef.current = previewUrls
  }, [previewUrls])

  React.useEffect(() => {
    let cancelled = false
    const descriptors = JSON.parse(attachmentKey) as MessageAttachmentPreviewDescriptor[]

    Promise.all(
      descriptors.map(resolveMessageAttachmentPreview),
    ).then((entries) => {
      const next = new Map<string, string>()
      for (const entry of entries) {
        if (entry) next.set(entry[0], entry[1])
      }

      const previousUrls = Array.from(previewUrlsRef.current.values())
      if (cancelled) {
        Array.from(next.values()).forEach((url) => {
          if (url.startsWith('blob:')) URL.revokeObjectURL(url)
        })
        return
      }

      setPreviewUrls(next)
      previousUrls.forEach((url) => {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url)
      })
    })

    return () => {
      cancelled = true
    }
  }, [attachmentKey])

  React.useEffect(() => {
    return () => {
      Array.from(previewUrlsRef.current.values()).forEach((url) => {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url)
      })
    }
  }, [])

  return previewUrls
}
