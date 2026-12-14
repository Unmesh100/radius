import * as React from 'react'
import { Check, ChevronDown, CircleX, Copy, PencilLine, X } from 'lucide-react'
import { GradientSpinner } from '../../components/GradientSpinner'
import { RollingDiffStats } from '../../components/RollingDiffStats'
import { isReplayDebugEnabled } from '../../helpers/replayDebug'
import { toolContentToString } from '../../helpers/toolViewUtils'

const plainTextStyles: React.CSSProperties = {
  fontFamily: 'SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  fontSize: '0.75rem',
  lineHeight: 1.5,
}

// Keep parsing, highlighting and the custom diff element off the startup path.
// A missing chunk should only degrade this preview, never the transcript.
const RadiusDiffPreview = React.lazy(() => import('./RadiusDiffPreview').catch(error => {
  console.error('Failed to load inline diff preview', error)
  return { default: PlainDiffPreview }
}))

function PlainDiffPreview({ patch }: { patch: string }) {
  return <pre className="m-0 p-2" style={plainTextStyles}>{patch}</pre>
}

export interface EditToolPresentationProps {
  active: boolean
  wasCancelled: boolean
  hasError: boolean
  fileName?: string
  newFile?: boolean
  diffContent?: string
  oldContent?: string
  newContent?: string
  streamingOutput?: string
  language?: string
  linesAdded?: number
  linesRemoved?: number
  replacements?: number
  shimmerStyle?: React.CSSProperties
  leading?: React.ReactNode
  actionSlot?: React.ReactNode
  fileNameSlot?: React.ReactNode
  debugFilePath?: string
  embeddedInDisclosure?: boolean
}

type BrowserShellHost = {
  writeClipboardText?: (text: string) => Promise<boolean>
}

function getBrowserShellHost(): BrowserShellHost | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { browserShell?: BrowserShellHost }).browserShell
}

async function copyText(text: string): Promise<boolean> {
  const browserShell = getBrowserShellHost()
  if (browserShell?.writeClipboardText) {
    await browserShell.writeClipboardText(text)
    return true
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return true
  }
  if (typeof document === 'undefined') return false
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  document.body.appendChild(textarea)
  textarea.select()
  try {
    return document.execCommand('copy')
  } finally {
    document.body.removeChild(textarea)
  }
}

function useIsDarkMode() {
  const [isDarkMode, setIsDarkMode] = React.useState(() => {
    if (typeof document === 'undefined') return false
    return document.documentElement.classList.contains('dark')
  })

  React.useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    const update = () => setIsDarkMode(root.classList.contains('dark'))
    update()

    if (typeof MutationObserver === 'undefined') return

    const observer = new MutationObserver(() => update())
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    return () => observer.disconnect()
  }, [])

  return isDarkMode
}

function PlainPatchFallback({
  content,
}: {
  content: string
}) {
  return (
    <pre
      className="m-0 overflow-x-auto bg-(--chat-canvas) px-2 py-2 font-mono text-xs leading-5 text-(--chat-message-text)"
      style={{ fontFamily: plainTextStyles.fontFamily }}
    >
      {content}
    </pre>
  )
}

function getEditStatusLabel({
  active,
  deletedFile,
  hasError,
  wasCancelled,
  newFile,
}: {
  active: boolean
  deletedFile: boolean
  hasError: boolean
  wasCancelled: boolean
  newFile: boolean
}) {
  if (active) return newFile ? 'Creating' : deletedFile ? 'Deleting' : 'Editing'
  if (hasError) return 'Failed'
  if (wasCancelled) return 'Cancelled'
  return newFile ? 'Created' : deletedFile ? 'Deleted' : 'Edited'
}

function splitContentLines(content: string) {
  if (!content) return []
  return content.endsWith('\n') ? content.slice(0, -1).split('\n') : content.split('\n')
}

function countChangedLines(oldContent: string, newContent: string) {
  const oldLines = splitContentLines(oldContent)
  const newLines = splitContentLines(newContent)
  let start = 0

  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1
  }

  let oldEnd = oldLines.length - 1
  let newEnd = newLines.length - 1

  while (
    oldEnd >= start &&
    newEnd >= start &&
    oldLines[oldEnd] === newLines[newEnd]
  ) {
    oldEnd -= 1
    newEnd -= 1
  }

  return {
    added: Math.max(0, newEnd - start + 1),
    removed: Math.max(0, oldEnd - start + 1),
  }
}

function createNewFilePatch(fileName: string, content: string) {
  const lines = splitContentLines(content)
  const addedLines = lines.map((line) => `+${line}`).join('\n')
  const body = addedLines ? `${addedLines}\n` : ''

  return [
    `diff --git a/${fileName} b/${fileName}`,
    'new file mode 100644',
    'index 0000000..0000000',
    '--- /dev/null',
    `+++ b/${fileName}`,
    `@@ -0,0 +1,${lines.length} @@`,
    body,
  ].join('\n')
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/

function lineCountsAsOld(line: string): boolean {
  return line.startsWith(' ') || line.startsWith('-') || (!line.startsWith('+') && !line.startsWith('\\'))
}

function lineCountsAsNew(line: string): boolean {
  return line.startsWith(' ') || line.startsWith('+') || (!line.startsWith('-') && !line.startsWith('\\'))
}

function patchHeaderForFile(filePath: string, fallbackName: string) {
  const path = (filePath || fallbackName || 'file').trim()
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
  ]
}

function visibleHunkStart(
  lines: string[],
  visibleStart: number,
  oldStart: number,
  newStart: number,
) {
  let nextOldStart = oldStart
  let nextNewStart = newStart

  for (let index = 0; index < visibleStart; index += 1) {
    const line = lines[index]
    if (lineCountsAsOld(line)) nextOldStart += 1
    if (lineCountsAsNew(line)) nextNewStart += 1
  }

  return { oldStart: nextOldStart, newStart: nextNewStart }
}

function visibleHunkCounts(lines: string[]) {
  let oldCount = 0
  let newCount = 0

  for (const line of lines) {
    if (lineCountsAsOld(line)) oldCount += 1
    if (lineCountsAsNew(line)) newCount += 1
  }

  return { oldCount, newCount }
}

function createFocusedPatch(patch: string, filePath: string, fallbackName: string): string {
  const trimmedPatch = patch.trim()
  if (!trimmedPatch) return ''

  const lines = trimmedPatch.split('\n')
  const hunkHeaderIndex = lines.findIndex((line) => HUNK_HEADER_RE.test(line))
  if (hunkHeaderIndex < 0) return trimmedPatch

  const hunkHeader = lines[hunkHeaderIndex]
  const hunkMatch = hunkHeader.match(HUNK_HEADER_RE)
  if (!hunkMatch) return trimmedPatch

  const hunkEndIndex = (() => {
    for (let index = hunkHeaderIndex + 1; index < lines.length; index += 1) {
      if (HUNK_HEADER_RE.test(lines[index]) || lines[index].startsWith('diff --git ')) return index
    }
    return lines.length
  })()
  const hunkLines = lines.slice(hunkHeaderIndex + 1, hunkEndIndex)
  const firstChangeIndex = hunkLines.findIndex((line) =>
    (line.startsWith('-') && !line.startsWith('---')) ||
    (line.startsWith('+') && !line.startsWith('+++')),
  )
  if (firstChangeIndex < 0) return trimmedPatch

  let lastChangeIndex = firstChangeIndex
  for (let index = firstChangeIndex + 1; index < hunkLines.length; index += 1) {
    const line = hunkLines[index]
    if (
      (line.startsWith('-') && !line.startsWith('---')) ||
      (line.startsWith('+') && !line.startsWith('+++'))
    ) {
      lastChangeIndex = index
      continue
    }
    if (line.startsWith(' ')) break
  }

  const visibleStart = Math.max(0, firstChangeIndex - 1)
  const visibleEnd = Math.min(hunkLines.length, lastChangeIndex + 2)
  const visibleLines = hunkLines.slice(visibleStart, visibleEnd)
  const { oldStart, newStart } = visibleHunkStart(
    hunkLines,
    visibleStart,
    Number.parseInt(hunkMatch[1], 10),
    Number.parseInt(hunkMatch[3], 10),
  )
  const { oldCount, newCount } = visibleHunkCounts(visibleLines)
  const hunkContext = hunkMatch[5] ?? ''

  return [
    ...patchHeaderForFile(filePath, fallbackName),
    `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${hunkContext}`,
    ...visibleLines,
  ].join('\n')
}

function createDeletedFilePatch(fileName: string, content: string) {
  const lines = splitContentLines(content)
  const removedLines = lines.map((line) => `-${line}`).join('\n')
  const body = removedLines ? `${removedLines}\n` : ''

  return [
    `diff --git a/${fileName} b/${fileName}`,
    'deleted file mode 100644',
    'index 0000000..0000000',
    `--- a/${fileName}`,
    '+++ /dev/null',
    `@@ -1,${lines.length} +0,0 @@`,
    body,
  ].join('\n')
}

function createContentPreviewPatch(
  fileName: string,
  oldContent: string,
  newContent: string,
  newFile: boolean,
) {
  if (!oldContent && newContent) return createNewFilePatch(fileName, newContent)
  if (oldContent && !newContent && !newFile) return createDeletedFilePatch(fileName, oldContent)
  if (!oldContent || !newContent) return ''

  const oldLines = splitContentLines(oldContent)
  const newLines = splitContentLines(newContent)

  let prefix = 0
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1
  }

  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  if (prefix === oldLines.length && prefix === newLines.length) return ''

  const leadingContext = Math.min(3, prefix)
  const trailingContext = Math.min(3, suffix)
  const visibleStart = prefix - leadingContext
  const oldChangeEnd = oldLines.length - suffix
  const newChangeEnd = newLines.length - suffix
  const oldVisibleEnd = Math.min(oldLines.length, oldChangeEnd + trailingContext)
  const newVisibleEnd = Math.min(newLines.length, newChangeEnd + trailingContext)
  const body: string[] = []

  for (let index = visibleStart; index < prefix; index += 1) {
    body.push(` ${oldLines[index]}`)
  }
  for (let index = prefix; index < oldChangeEnd; index += 1) {
    body.push(`-${oldLines[index]}`)
  }
  for (let index = prefix; index < newChangeEnd; index += 1) {
    body.push(`+${newLines[index]}`)
  }
  for (let index = newChangeEnd; index < newVisibleEnd; index += 1) {
    body.push(` ${newLines[index]}`)
  }

  const oldCount = oldVisibleEnd - visibleStart
  const newCount = newVisibleEnd - visibleStart
  const start = visibleStart + 1

  return [
    ...patchHeaderForFile(fileName, fileName),
    `@@ -${start},${oldCount} +${start},${newCount} @@`,
    ...body,
  ].join('\n')
}

const NUMBERED_DIFF_LINE_RE = /^([+-])?(\s*)(\d+)(.*)$/

type NumberedDiffLine = {
  type: 'context' | 'addition' | 'deletion'
  oldLine?: number
  newLine?: number
  marker: '' | '+' | '-'
  text: string
}

type NumberedDiffPart =
  | { kind: 'line'; line: NumberedDiffLine }
  | { kind: 'separator' }

function parseNumberedDiffParts(diff: string): NumberedDiffPart[] {
  const parts: NumberedDiffPart[] = []
  const lines = diff.trimEnd().split('\n')

  for (const rawLine of lines) {
    if (/^\s*\.{3}\s*$/.test(rawLine)) {
      parts.push({ kind: 'separator' })
      continue
    }

    const match = rawLine.match(NUMBERED_DIFF_LINE_RE)
    if (!match) continue

    const marker = (match[1] ?? '') as '' | '+' | '-'
    const lineNumber = Number.parseInt(match[3], 10)
    const text = match[4]?.replace(/^\s/, '') ?? ''
    const type =
      marker === '+' ? 'addition' : marker === '-' ? 'deletion' : 'context'

    parts.push({
      kind: 'line',
      line: {
        type,
        oldLine: type === 'addition' ? undefined : lineNumber,
        newLine: type === 'deletion' ? undefined : lineNumber,
        marker,
        text,
      },
    })
  }

  return parts
}

function createNumberedDiffPreviewPatch(diff: string, fileName: string): string {
  const parts = parseNumberedDiffParts(diff)
  const groups: NumberedDiffLine[][] = []
  let current: NumberedDiffLine[] = []

  for (const part of parts) {
    if (part.kind === 'separator') {
      if (current.length > 0) {
        groups.push(current)
        current = []
      }
      continue
    }
    current.push(part.line)
  }
  if (current.length > 0) groups.push(current)
  if (groups.length === 0) return ''

  const patchLines = patchHeaderForFile(fileName, fileName)
  for (const group of groups) {
    const oldStart = group.find((line) => line.oldLine !== undefined)?.oldLine
      ?? group.find((line) => line.newLine !== undefined)?.newLine
      ?? 1
    const newStart = group.find((line) => line.newLine !== undefined)?.newLine
      ?? group.find((line) => line.oldLine !== undefined)?.oldLine
      ?? 1
    const oldCount = group.filter((line) => line.type !== 'addition').length
    const newCount = group.filter((line) => line.type !== 'deletion').length
    patchLines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)
    for (const line of group) {
      patchLines.push(`${line.marker || ' '}${line.text}`)
    }
  }

  return patchLines.join('\n')
}

export function EditToolPresentation({
  active,
  wasCancelled,
  hasError,
  fileName,
  newFile = false,
  diffContent: rawDiffContent = '',
  oldContent: rawOldContent = '',
  newContent: rawNewContent = '',
  streamingOutput: rawStreamingOutput = '',
  linesAdded,
  linesRemoved,
  replacements,
  shimmerStyle,
  leading,
  actionSlot,
  fileNameSlot,
  debugFilePath,
  embeddedInDisclosure = false,
}: EditToolPresentationProps) {
  const [contentVisible, setContentVisible] = React.useState(true)
  const streamingContainerRef = React.useRef<HTMLDivElement>(null)
  const isDarkMode = useIsDarkMode()
  const displayName = fileName || 'file'
  const diffContent = toolContentToString(rawDiffContent)
  const oldContent = toolContentToString(rawOldContent)
  const newContent = toolContentToString(rawNewContent)
  const streamingOutput = toolContentToString(rawStreamingOutput)
  const explicitPatch = React.useMemo(() => diffContent.trim(), [diffContent])
  const deletedFile = !newFile && (
    Boolean(oldContent && !newContent)
    || /(^deleted file mode )|(^\+\+\+ \/dev\/null$)/m.test(explicitPatch)
  )
  const synthesizedNewFilePatch = React.useMemo(() => {
    if (explicitPatch || oldContent || !newContent || !newFile) return ''
    return createNewFilePatch(displayName, newContent)
  }, [displayName, explicitPatch, newContent, newFile, oldContent])
  const renderPatch = explicitPatch || synthesizedNewFilePatch
  const focusedPatch = React.useMemo(
    () => createFocusedPatch(renderPatch, debugFilePath ?? displayName, displayName),
    [debugFilePath, displayName, renderPatch],
  )
  const displayPatch = focusedPatch || renderPatch
  const hasRenderableFiles = oldContent.length > 0 || newContent.length > 0
  const canRenderPatch =
    displayPatch.length > 0 && /(^diff --git)|(^--- )|(^@@ )/m.test(displayPatch)
  const contentPreviewPatch = React.useMemo(
    () =>
      !canRenderPatch && hasRenderableFiles
        ? createContentPreviewPatch(debugFilePath ?? displayName, oldContent, newContent, newFile)
        : '',
    [canRenderPatch, debugFilePath, displayName, hasRenderableFiles, newContent, newFile, oldContent],
  )
  const numberedPreviewPatch = React.useMemo(
    () =>
      !canRenderPatch && !hasRenderableFiles && explicitPatch
        ? createNumberedDiffPreviewPatch(explicitPatch, debugFilePath ?? displayName)
        : '',
    [canRenderPatch, debugFilePath, displayName, explicitPatch, hasRenderableFiles],
  )
  const previewFile = !canRenderPatch && hasRenderableFiles ? debugFilePath ?? displayName : undefined
  const previewPatch = canRenderPatch ? displayPatch : numberedPreviewPatch || contentPreviewPatch
  const copyPatch = (
    focusedPatch ||
    renderPatch ||
    numberedPreviewPatch ||
    contentPreviewPatch ||
    diffContent
  ).trim()
  const showDiff = !hasError && (Boolean(previewPatch) || previewFile !== undefined)
  const computedAdded = React.useMemo(() => {
    const explicitAdded = typeof linesAdded === 'number' ? linesAdded : undefined
    const explicitRemoved = typeof linesRemoved === 'number' ? linesRemoved : undefined
    if ((explicitAdded ?? 0) > 0 || (explicitRemoved ?? 0) > 0 || (replacements ?? 0) > 0) {
      return explicitAdded ?? 0
    }
    if (!renderPatch) return 0
    return renderPatch.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++')).length
  }, [linesAdded, linesRemoved, renderPatch, replacements])
  const computedRemoved = React.useMemo(() => {
    const explicitAdded = typeof linesAdded === 'number' ? linesAdded : undefined
    const explicitRemoved = typeof linesRemoved === 'number' ? linesRemoved : undefined
    if ((explicitAdded ?? 0) > 0 || (explicitRemoved ?? 0) > 0 || (replacements ?? 0) > 0) {
      return explicitRemoved ?? 0
    }
    if (!renderPatch) return 0
    return renderPatch.split('\n').filter((line) => line.startsWith('-') && !line.startsWith('---')).length
  }, [linesAdded, linesRemoved, renderPatch, replacements])
  const contentChangeCounts = React.useMemo(
    () => countChangedLines(oldContent, newContent),
    [oldContent, newContent],
  )
  const useContentCountsForNewFile = newFile && !oldContent && !!newContent
  const displayAdded = useContentCountsForNewFile
    ? contentChangeCounts.added
    : computedAdded || (!renderPatch ? contentChangeCounts.added : 0)
  const displayRemoved = useContentCountsForNewFile
    ? contentChangeCounts.removed
    : computedRemoved || (!renderPatch ? contentChangeCounts.removed : 0)
  const effectiveAdded =
    displayAdded === displayRemoved && replacements && replacements > 0
      ? replacements
      : displayAdded
  const effectiveRemoved =
    displayAdded === displayRemoved && replacements && replacements > 0
      ? replacements
      : displayRemoved
  const hasChangeCounts = !hasError && (effectiveAdded > 0 || effectiveRemoved > 0)
  const expandedStatusLabel = newFile ? 'Created file' : deletedFile ? 'Deleted file' : 'Edited file'
  const statusLabel = getEditStatusLabel({ active, deletedFile, hasError, wasCancelled, newFile })
  const showStatusLabel = active || hasError || wasCancelled
  const compact = active || (!showDiff && !diffContent && !hasRenderableFiles)
  const [copiedPatch, setCopiedPatch] = React.useState(false)
  const copyTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const handleCopyPatch = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      if (!copyPatch) return
      void copyText(copyPatch.endsWith('\n') ? copyPatch : `${copyPatch}\n`).then((success) => {
        if (!success) return
        setCopiedPatch(true)
        if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current)
        copyTimeoutRef.current = setTimeout(() => setCopiedPatch(false), 1400)
      })
    },
    [copyPatch],
  )

  React.useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current)
    }
  }, [])

  const replayDebugAttrs = isReplayDebugEnabled()
    ? {
        'data-replay-edit-card': '',
        'data-replay-file-name': displayName,
        'data-replay-file-path': debugFilePath ?? displayName,
        'data-replay-lines-added': displayAdded,
        'data-replay-lines-removed': displayRemoved,
        'data-replay-has-diff': showDiff ? 'true' : 'false',
      }
    : undefined
  const changeCounts = hasChangeCounts ? (
    <RollingDiffStats
      linesAdded={effectiveAdded}
      linesRemoved={effectiveRemoved}
      additionsClassName="font-normal text-(--chat-browser-status-success)"
      deletionsClassName="font-normal text-(--chat-browser-status-danger)"
    />
  ) : null
  const copyButton = copyPatch ? (
    <button
      type="button"
      className="inline-flex size-5 shrink-0 items-center justify-center rounded text-(--browser-chrome-icon) transition-colors hover:bg-black/5 hover:text-(--chat-message-text) dark:hover:bg-white/10"
      aria-label={copiedPatch ? 'Copied diff' : 'Copy diff'}
      title={copiedPatch ? 'Copied' : 'Copy diff'}
      onClick={handleCopyPatch}
    >
      {copiedPatch ? (
        <Check className="size-3.5" strokeWidth={1.8} />
      ) : (
        <Copy className="size-3.5" strokeWidth={1.8} />
      )}
    </button>
  ) : null

  if (compact) {
    return (
      <div className="inline-flex w-fit max-w-full items-center gap-1 self-start text-left leading-5 text-neutral-400 dark:text-neutral-500">
        {hasError ? (
          <X className="size-3.5 shrink-0 text-current opacity-75" strokeWidth={1.8} />
        ) : wasCancelled ? (
          <CircleX className="size-3.5 shrink-0 text-current opacity-75" strokeWidth={1.8} />
        ) : (
          <PencilLine className="size-3.5 shrink-0 text-current opacity-75" strokeWidth={1.8} />
        )}
        <span className="flex min-w-0 max-w-[min(56rem,calc(100vw-10rem))] items-center gap-1.5 overflow-hidden truncate text-sm leading-5">
          <span className="flex min-w-0 items-center gap-1.5 overflow-hidden truncate">
            <span className="shrink-0 text-current" style={active ? shimmerStyle : undefined}>
              {statusLabel}
            </span>
            <span className="flex min-w-0 items-center gap-0.5">
              {leading}
              <span className="truncate text-[#339CFF] decoration-[#339CFF] underline-offset-2 hover:underline" style={active ? shimmerStyle : undefined}>
                {displayName}
              </span>
            </span>
            {changeCounts}
          </span>
        </span>
      </div>
    )
  }

  if (showDiff) {
    const diffCard = (
      <div className="min-w-0 max-w-full overflow-hidden rounded-lg border border-(--chat-surface-border) text-xs">
        <header className="flex min-h-7 min-w-0 items-center gap-1 bg-(--chat-surface-muted) px-2 py-1 text-[13px] leading-4">
          <span className="flex min-w-0 items-center gap-0.5">
            {leading}
            {fileNameSlot ?? (
              <span className="min-w-0 truncate font-normal text-(--theme-fg-muted)">
                {displayName}
              </span>
            )}
          </span>
          {changeCounts}
          {copyButton ? (
            <>
              <div className="flex-1" />
              <div onClick={(event) => event.stopPropagation()}>
                {copyButton}
              </div>
            </>
          ) : null}
        </header>

        <div
          className="max-h-[420px] min-w-0 max-w-full overflow-auto border-t border-(--chat-surface-border) bg-(--chat-canvas) scrollbar-hide"
        >
          <React.Suspense fallback={<PlainDiffPreview patch={previewPatch} />}>
            <RadiusDiffPreview
              patch={previewPatch}
              fileName={previewFile}
              oldContent={oldContent}
              newContent={newContent}
              themeType={isDarkMode ? 'dark' : 'light'}
            />
          </React.Suspense>
        </div>
      </div>
    )

    if (embeddedInDisclosure) {
      return (
        <div className="min-w-0 max-w-full text-xs" {...replayDebugAttrs}>
          {diffCard}
        </div>
      )
    }

    return (
      <div className="min-w-0 max-w-full space-y-1.5 text-xs" {...replayDebugAttrs}>
        <button
          type="button"
          className="group inline-flex max-w-full items-center gap-1.5 self-start text-left text-sm leading-5 text-neutral-500 transition-colors hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-100"
          onClick={() => setContentVisible(!contentVisible)}
        >
          <span className="shrink-0 font-normal">
            {contentVisible ? (active ? statusLabel : expandedStatusLabel) : statusLabel}
          </span>
          {!contentVisible ? (
            <>
              <span className="flex min-w-0 items-center gap-0.5">
                {leading}
                <span className="min-w-0 truncate text-[#339CFF] decoration-[#339CFF] underline-offset-2 hover:underline">
                  {displayName}
                </span>
              </span>
              {changeCounts}
            </>
          ) : null}
          <ChevronDown className={`size-3.5 shrink-0 text-current opacity-75 transition-transform ${contentVisible ? '' : '-rotate-90'}`} />
        </button>

        {contentVisible ? (
          diffCard
        ) : null}
      </div>
    )
  }

  return (
    <div
      className="overflow-hidden rounded-lg border border-(--chat-surface-border) text-xs"
      {...replayDebugAttrs}
    >
      <header
        className="flex items-center gap-1.5 px-2 py-1.5 text-xs leading-3.5"
      >
        <div className="relative size-4 shrink-0">
          {active ? (
            <GradientSpinner size={14} className="shrink-0 text-(--browser-chrome-icon)" />
          ) : hasError ? (
            <div className="absolute inset-0 flex translate-y-[0.5px] items-center justify-center">
              <X className="size-4 text-(--browser-chrome-icon)" />
            </div>
          ) : wasCancelled ? (
            <div className="absolute inset-0 flex translate-y-[0.5px] items-center justify-center">
              <CircleX className="size-4 text-(--browser-chrome-icon)" />
            </div>
          ) : (
            <PencilLine className="size-4 text-(--browser-chrome-icon)" />
          )}
        </div>

        <span className="flex min-w-0 translate-y-[0.5px] items-center gap-1 font-medium leading-3.5 text-(--browser-chrome-icon)">
          {showStatusLabel ? (
            <span className="shrink-0 text-(--browser-chrome-icon)" style={active ? shimmerStyle : undefined}>
              {statusLabel}
            </span>
          ) : null}
          <span className="flex min-w-0 items-center gap-0.5">
            {leading}
            <span className="truncate font-normal text-[#339CFF] decoration-[#339CFF] underline-offset-2 hover:underline" style={active ? shimmerStyle : undefined}>
              {displayName}
            </span>
          </span>
        </span>

        {changeCounts}

        {!active && actionSlot ? (
          <>
            <div className="flex-1" />
            <div onClick={(event) => event.stopPropagation()}>
              {actionSlot}
            </div>
          </>
        ) : null}
      </header>

      {active && streamingOutput ? (
        <div
          ref={streamingContainerRef}
          className="scrollbar-hide overflow-x-auto border-t border-(--chat-surface-border) bg-(--chat-canvas) px-1 pb-1 pt-1 font-mono text-sm"
        >
          <div className="min-w-max">
            {streamingOutput.split('\n').map((line, index) => (
              <div
                key={index}
                className="whitespace-pre border-l-[3px] bg-amber-50/50 px-3 dark:bg-amber-900/20"
                style={{
                  borderLeftColor: isDarkMode ? '#92702B' : '#D4A847',
                }}
              >
                <span style={plainTextStyles}>{line || ' '}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {!active && !hasError && !hasRenderableFiles && !canRenderPatch && diffContent ? (
        <div
          className={`border-t border-(--chat-surface-border) ${
            contentVisible ? 'max-h-[420px] overflow-y-auto scrollbar-hide' : 'hidden'
          }`}
        >
          <PlainPatchFallback content={diffContent} />
        </div>
      ) : null}
    </div>
  )
}
