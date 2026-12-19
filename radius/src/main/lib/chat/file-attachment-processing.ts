import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import * as electron from 'electron'

import type { ChatAttachment, ChatAttachmentExtraction, ChatAttachmentKind } from '@inspector/contracts'
import {
  classifyChatAttachmentKind,
  describeAttachmentKind,
  isImageAttachmentKind,
} from '../../../shared/chat/attachment-kinds.ts'
import { extractFromPDFPath } from '../content-fetch/pdf/pdf-content-fetch-controller.ts'

const MAX_TEXT_READ_BYTES = 2 * 1024 * 1024
const MAX_INLINE_ATTACHMENT_CHARS = 16_000
const MAX_TOTAL_INLINE_ATTACHMENT_CHARS = 48_000

export interface PreparedAgentFileAttachment {
  attachment: ChatAttachment
  kind: ChatAttachmentKind
  label: string
  filePath?: string
  extraction?: ChatAttachmentExtraction
  warning?: string
}

interface ParsedDataUrl {
  mimeType: string
  bytes: Buffer
}

function parseDataUrl(dataUrl: string): ParsedDataUrl | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl.trim())
  if (!match) return null
  const base64Data = (match[2] ?? '').replace(/\s/g, '')
  if (!base64Data) return null
  const bytes = Buffer.from(base64Data, 'base64')
  if (bytes.length === 0) return null
  return {
    mimeType: (match[1] || 'application/octet-stream').trim().toLowerCase(),
    bytes,
  }
}

function safeFileName(name: string): string {
  const trimmed = path.basename(name).trim()
  const safe = trimmed
    .replace(/^\.+/, '')
    .replace(/[^\w.\-+@()[\] ]+/g, '_')
    .slice(0, 160)
  return safe || 'attachment'
}

export function attachmentScratchRoot(): string {
  try {
    if (electron.app) {
      return path.join(electron.app.getPath('userData'), 'chat-attachments')
    }
  } catch {
    return path.join(os.tmpdir(), 'radius-chat-attachments')
  }
  return path.join(os.tmpdir(), 'radius-chat-attachments')
}

async function ensureAttachmentDirectory(attachment: ChatAttachment): Promise<string> {
  const stableKey = attachment.id
    ?? `${attachment.originalName}:${attachment.size ?? ''}:${attachment.createdAt ?? ''}`
  const digest = createHash('sha256').update(stableKey).digest('hex').slice(0, 16)
  const dir = path.join(attachmentScratchRoot(), digest)
  await fs.mkdir(dir, { recursive: true })
  return dir
}

async function materializeAttachmentFile(
  attachment: ChatAttachment,
  kind: ChatAttachmentKind,
): Promise<{ filePath?: string; attachment: ChatAttachment; warning?: string }> {
  const existingPath = attachment.materializedPath ?? attachment.absolutePath
  if (existingPath) {
    return {
      filePath: existingPath,
      attachment: {
        ...attachment,
        attachmentKind: kind,
        materializedPath: attachment.materializedPath ?? existingPath,
      },
    }
  }

  const dataUrl = typeof attachment.dataUrl === 'string' ? attachment.dataUrl : ''
  if (!dataUrl) {
    return {
      attachment: { ...attachment, attachmentKind: kind },
      warning: 'No readable file path or inline file data was supplied.',
    }
  }

  const parsed = parseDataUrl(dataUrl)
  if (!parsed) {
    return {
      attachment: { ...attachment, attachmentKind: kind },
      warning: 'Inline attachment data could not be decoded.',
    }
  }

  const dir = await ensureAttachmentDirectory(attachment)
  const fileName = safeFileName(attachment.originalName || `attachment-${randomUUID()}`)
  const filePath = path.join(dir, fileName)
  await fs.writeFile(filePath, parsed.bytes)

  return {
    filePath,
    attachment: {
      ...attachment,
      attachmentKind: kind,
      mimeType: attachment.mimeType || parsed.mimeType,
      size: attachment.size ?? parsed.bytes.length,
      materializedPath: filePath,
    },
  }
}

function looksBinary(bytes: Buffer): boolean {
  const sample = bytes.subarray(0, Math.min(bytes.length, 4096))
  return sample.includes(0)
}

function stripUtf8Bom(text: string): string {
  return text.replace(/^\uFEFF/, '')
}

async function readTextPreview(filePath: string): Promise<{ text: string; truncated: boolean; warning?: string }> {
  const handle = await fs.open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(MAX_TEXT_READ_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, MAX_TEXT_READ_BYTES, 0)
    const bytes = buffer.subarray(0, bytesRead)
    if (looksBinary(bytes)) {
      return { text: '', truncated: false, warning: 'File appears to be binary; text preview skipped.' }
    }
    const stat = await handle.stat()
    return {
      text: stripUtf8Bom(bytes.toString('utf8')),
      truncated: stat.size > bytesRead,
    }
  } finally {
    await handle.close()
  }
}

function clampInlineText(text: string, remainingBudget: number): { text: string; truncated: boolean; remainingBudget: number } {
  const budget = Math.max(0, Math.min(MAX_INLINE_ATTACHMENT_CHARS, remainingBudget))
  if (text.length <= budget) {
    return { text, truncated: false, remainingBudget: remainingBudget - text.length }
  }
  const clamped = text.slice(0, budget)
  return {
    text: `${clamped}\n\n[Attachment preview truncated]`,
    truncated: true,
    remainingBudget: 0,
  }
}

function markdownForPdfExtraction(originalName: string, pages: Awaited<ReturnType<typeof extractFromPDFPath>>['pages']): string {
  const lines = [`# ${originalName}`, '']
  for (const page of pages) {
    lines.push(`## Page ${page.pageNumber}`)
    lines.push('')
    lines.push(page.text.trim() || '[No extractable text on this page]')
    lines.push('')
  }
  return lines.join('\n').trimEnd()
}

async function writeExtractionSidecar(
  attachment: ChatAttachment,
  suffix: string,
  content: string,
): Promise<string> {
  const dir = await ensureAttachmentDirectory(attachment)
  const sidecarPath = path.join(dir, `${safeFileName(attachment.originalName)}${suffix}`)
  await fs.writeFile(sidecarPath, content, 'utf8')
  return sidecarPath
}

async function extractPdfAttachment(
  attachment: ChatAttachment,
  filePath: string,
  remainingBudget: number,
): Promise<{ extraction: ChatAttachmentExtraction; remainingBudget: number; warning?: string }> {
  try {
    const result = await extractFromPDFPath(filePath, { enableOCR: false })
    const markdown = markdownForPdfExtraction(attachment.originalName, result.pages)
    const textPath = await writeExtractionSidecar(attachment, '.extracted.md', markdown)
    const clamped = clampInlineText(markdown, remainingBudget)
    const warnings = result.pages.some((page) => page.empty || page.text.trim().length < 8)
      ? ['Some pages had little or no extractable text. The raw PDF remains available at the attachment path.']
      : undefined

    return {
      extraction: {
        kind: 'pdf-pages',
        text: clamped.text,
        textPath,
        pageCount: result.pageCount,
        truncated: clamped.truncated,
        ...(warnings ? { warnings } : {}),
      },
      remainingBudget: clamped.remainingBudget,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      extraction: {
        kind: 'unsupported',
        warnings: [`PDF text extraction failed: ${message}`],
      },
      remainingBudget,
      warning: `PDF text extraction failed: ${message}`,
    }
  }
}

async function extractTextAttachment(
  attachment: ChatAttachment,
  filePath: string,
  kind: ChatAttachmentKind,
  remainingBudget: number,
): Promise<{ extraction: ChatAttachmentExtraction; remainingBudget: number; warning?: string }> {
  try {
    const preview = await readTextPreview(filePath)
    if (preview.warning) {
      return {
        extraction: {
          kind: 'unsupported',
          warnings: [preview.warning],
        },
        remainingBudget,
        warning: preview.warning,
      }
    }

    const sidecarPath = preview.truncated
      ? await writeExtractionSidecar(attachment, '.preview.txt', preview.text)
      : undefined
    const clamped = clampInlineText(preview.text, remainingBudget)
    return {
      extraction: {
        kind: kind === 'data' ? 'table-preview' : 'text',
        text: clamped.text,
        ...(sidecarPath ? { textPath: sidecarPath } : {}),
        truncated: preview.truncated || clamped.truncated,
      },
      remainingBudget: clamped.remainingBudget,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      extraction: {
        kind: 'unsupported',
        warnings: [`Text extraction failed: ${message}`],
      },
      remainingBudget,
      warning: `Text extraction failed: ${message}`,
    }
  }
}

function canExtractText(kind: ChatAttachmentKind): boolean {
  return kind === 'text' || kind === 'code' || kind === 'log' || kind === 'data'
}

export async function prepareFileAttachmentsForAgent(
  attachments: readonly ChatAttachment[] | undefined,
): Promise<{ files: PreparedAgentFileAttachment[]; ignoredCount: number }> {
  if (!attachments?.length) return { files: [], ignoredCount: 0 }

  const files: PreparedAgentFileAttachment[] = []
  let ignoredCount = 0
  let remainingInlineBudget = MAX_TOTAL_INLINE_ATTACHMENT_CHARS

  for (const rawAttachment of attachments) {
    const originalName = rawAttachment.originalName?.trim() || 'attachment'
    const kind = classifyChatAttachmentKind({
      originalName,
      mimeType: rawAttachment.mimeType,
      attachmentKind: rawAttachment.attachmentKind,
    })
    const materialized = await materializeAttachmentFile({
      ...rawAttachment,
      originalName,
    }, kind)
    const attachment = materialized.attachment
    const filePath = materialized.filePath
    const label = describeAttachmentKind(kind)
    let extraction = attachment.extraction
    let warning = materialized.warning

    if (filePath && kind === 'pdf') {
      const result = await extractPdfAttachment(attachment, filePath, remainingInlineBudget)
      extraction = result.extraction
      warning = warning ?? result.warning
      remainingInlineBudget = result.remainingBudget
    } else if (filePath && canExtractText(kind)) {
      const result = await extractTextAttachment(attachment, filePath, kind, remainingInlineBudget)
      extraction = result.extraction
      warning = warning ?? result.warning
      remainingInlineBudget = result.remainingBudget
    } else if (!isImageAttachmentKind(kind, attachment.mimeType)) {
      extraction = extraction ?? {
        kind: 'unsupported',
        warnings: ['No text extractor is available for this file type yet. The raw file path is still available.'],
      }
    }

    if (!filePath && !extraction) ignoredCount += 1

    files.push({
      attachment: {
        ...attachment,
        ...(extraction ? { extraction } : {}),
      },
      kind,
      label,
      ...(filePath ? { filePath } : {}),
      ...(extraction ? { extraction } : {}),
      ...(warning ? { warning } : {}),
    })
  }

  return { files, ignoredCount }
}

function formatBytes(size: number | undefined): string | undefined {
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return undefined
  if (size < 1024) return `${size} B`
  if (Number((size / 1024).toFixed(1)) < 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

export function buildAttachedFilesPromptBlock(files: readonly PreparedAgentFileAttachment[]): string | undefined {
  if (files.length === 0) return undefined

  const lines: string[] = [
    '[Attached Files]',
    'The user attached these files to the current turn. Prefer the listed paths for full content; extracted snippets below are previews for orientation.',
  ]

  files.forEach((file, index) => {
    const size = formatBytes(file.attachment.size)
    lines.push('')
    lines.push(`${index + 1}. ${file.attachment.originalName}`)
    lines.push(`- type: ${file.label}`)
    if (file.attachment.mimeType) lines.push(`- mime: ${file.attachment.mimeType}`)
    if (size) lines.push(`- size: ${size}`)
    if (file.filePath) lines.push(`- path: ${file.filePath}`)
    if (file.extraction?.textPath) lines.push(`- extracted text path: ${file.extraction.textPath}`)
    if (typeof file.extraction?.pageCount === 'number') lines.push(`- pages: ${file.extraction.pageCount}`)
    const warnings = [
      ...(file.warning ? [file.warning] : []),
      ...(file.extraction?.warnings ?? []),
    ]
    for (const warning of warnings) lines.push(`- note: ${warning}`)
    if (file.extraction?.text) {
      lines.push('```')
      lines.push(file.extraction.text.trimEnd())
      lines.push('```')
    }
  })

  return lines.join('\n')
}
