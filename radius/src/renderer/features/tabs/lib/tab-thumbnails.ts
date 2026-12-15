import { canUseTabPreview, tabPreviewPolicy, subscribeTabPreviewPolicy } from './tab-preview-policy'
type CapturableElement = {
  readonly webContents?: {
    readonly id: number
    capturePage: (rect: undefined, options: { thumbnailSize: { width: number; height: number } }) => Promise<Uint8Array | null>
  }
}

const THUMBNAIL_WIDTH = 264
const THUMBNAIL_HEIGHT = 168
const JPEG_QUALITY = 0.72

const cache = new Map<number, string>()
const inflight = new Map<number, Promise<string | null>>()
subscribeTabPreviewPolicy(() => { cache.clear(); inflight.clear() })

async function downscaleToDataUri(bytes: Uint8Array): Promise<string | null> {
  if (bytes.length === 0) return null
  // Wrap in a fresh ArrayBuffer slice so the Blob owns its bytes regardless
  // of the underlying ArrayBuffer type returned by Electron.
  const buffer = new ArrayBuffer(bytes.byteLength)
  const view = new Uint8Array(buffer)
  view.set(bytes)
  const blob = new Blob([view], { type: 'image/png' })

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(blob)
  } catch {
    return null
  }

  try {
    const sourceWidth = bitmap.width
    const sourceHeight = bitmap.height
    if (sourceWidth === 0 || sourceHeight === 0) {
      return null
    }

    const canvas = new OffscreenCanvas(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT)
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#1f2126'
    ctx.fillRect(0, 0, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT)

    // Cover-fit so the thumbnail fully fills the card without letterboxing.
    const scale = Math.max(
      THUMBNAIL_WIDTH / sourceWidth,
      THUMBNAIL_HEIGHT / sourceHeight,
    )
    const drawWidth = sourceWidth * scale
    const drawHeight = sourceHeight * scale
    const drawX = (THUMBNAIL_WIDTH - drawWidth) / 2
    const drawY = 0
    ctx.drawImage(bitmap, drawX, drawY, drawWidth, drawHeight)

    const outBlob = await canvas.convertToBlob({
      type: 'image/jpeg',
      quality: JPEG_QUALITY,
    })

    return await blobToDataUri(outBlob)
  } finally {
    bitmap.close()
  }
}

function blobToDataUri(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onerror = () => resolve(null)
    reader.onload = () => {
      const result = reader.result
      resolve(typeof result === 'string' ? result : null)
    }
    reader.readAsDataURL(blob)
  })
}

export function getCachedTabThumbnail(tabId: number): string | undefined {
  return canUseTabPreview() ? cache.get(tabId) : undefined
}

export function setCachedTabThumbnail(tabId: number, dataUri: string): void {
  if (canUseTabPreview()) cache.set(tabId, dataUri)
}

export function pruneTabThumbnails(activeTabIds: ReadonlySet<number>): void {
  for (const tabId of cache.keys()) {
    if (!activeTabIds.has(tabId)) {
      cache.delete(tabId)
    }
  }
}

/**
 * Capture the currently active tab and cache the result against the supplied
 * tab id. Returns the data URI on success, or null if capture failed.
 */
export async function captureActiveTabThumbnail(
  cv: CapturableElement | null | undefined,
  tabId: number,
): Promise<string | null> {
  if (!cv || !tabId || !canUseTabPreview()) return null
  const contents = cv.webContents
  if (!contents || contents.id !== tabId) return null
  const generation = tabPreviewPolicy().generation

  const existing = inflight.get(tabId)
  if (existing) return existing

  const task = (async () => {
    try {
      const bytes = await contents.capturePage(undefined, {
        thumbnailSize: { width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT },
      })
      if (!bytes || bytes.length === 0) return null
      const dataUri = await downscaleToDataUri(bytes)
      if (!canUseTabPreview(generation) || cv.webContents !== contents) return null
      if (dataUri) {
        cache.set(tabId, dataUri)
      }
      return dataUri
    } catch {
      return null
    }
  })().finally(() => {
    if (inflight.get(tabId) === task) inflight.delete(tabId)
  })

  inflight.set(tabId, task)
  return task
}
