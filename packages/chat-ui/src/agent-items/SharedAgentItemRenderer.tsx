import * as React from 'react'
import { normalizePlanStepStatus, type AgentEventItem } from '@inspector/chat-core'
import { AlertCircle, Check, ChevronRight, Copy } from 'lucide-react'
import {
  getBrowserHarnessPresentationToolName,
  getBrowserHarnessTargetFromPayload,
  getBrowserHarnessTranscriptTitle,
  isComputerUseToolItem,
  redactBrowserHarnessArgs,
  redactBrowserHarnessValue,
} from '@inspector/chat-core/agent/browser-harness'
import type { RadiusRendererRegistry } from '../radius'
import { MemoizedMarkdownMessage } from '../markdown/MemoizedMarkdownMessage'
import { BoundedStreamView } from '../components/BoundedStreamView'
import { CodeBlock } from '../markdown/CodeBlock'
import { EditToolPresentation } from '../tools/Edit/Presentation'
import { GenericToolPresentation } from '../tools/Generic/Presentation'
import { McpToolPresentation } from '../tools/Mcp/Presentation'
import { PlanDocumentTool } from '../tools/PlanDocument/Container'
import { extractPlanDocumentPayload } from '../tools/PlanDocument/payload'
import { ReadToolPresentation } from '../tools/Read'
import { SystemNoticeView, type SharedSystemItem } from '../components/SystemNoticeView'
import { TerminalToolPresentation } from '../tools/Terminal'
import { TodosToolPresentation, type SharedTodoItem } from '../tools/Todos'
import { WebFetchToolPresentation } from '../tools/WebFetch'
import { WebSearchToolPresentation, type WebSearchResult } from '../tools/WebSearch'
import { WriteToolPresentation } from '../tools/Write'
import { SharedAssistantTextView } from './SharedAssistantTextView'
import { BrowserActivityIcon } from './BrowserActivityIcon'
import { createAssistantMarkdownComponents } from '../markdown/assistantMarkdownComponents'
import {
  bytesWrittenFromToolContent,
  commandOutputToString,
  deriveFileResultViewModel,
  deriveIsNewFile,
  extractFileResults,
  fileContentFromToolContent,
  getDomain,
  getFileName,
  mergeToolResultDetails,
  toolContentToString,
} from '../helpers/toolViewUtils'
import { normalizeLanguage } from '../helpers/diffUtils'
import { ChatPathIcon } from '../components/ChatPathIcon'
import { useToolHostContext } from '../tools/ToolHostContext'
import { AsyncQuestionChip } from '../tools/AsyncQuestionChip'

export interface SharedAgentItemRendererProps {
  item: AgentEventItem
  isStreaming?: boolean
  radiusRendererRegistry?: RadiusRendererRegistry
  nestedInSharedHeading?: boolean
}

const defaultAssistantMarkdownComponents = createAssistantMarkdownComponents()

function SharedAgentItemRendererImpl({
  item,
  isStreaming = false,
  radiusRendererRegistry,
  nestedInSharedHeading = false,
}: SharedAgentItemRendererProps) {
  const { fileLinkFromMarkdownHref, normalizeMarkdownHref, openMarkdownFileHref } = useToolHostContext()
  const assistantMarkdownComponents = React.useMemo(
    () => normalizeMarkdownHref || fileLinkFromMarkdownHref || openMarkdownFileHref
      ? createAssistantMarkdownComponents({
          normalizeHref: normalizeMarkdownHref,
          fileLinkFromHref: fileLinkFromMarkdownHref,
          openFileHref: openMarkdownFileHref,
        })
      : defaultAssistantMarkdownComponents,
    [fileLinkFromMarkdownHref, normalizeMarkdownHref, openMarkdownFileHref],
  )
  const renderDefault = (): React.ReactNode => {
    switch (item.kind) {
    case 'assistant': {
      const text = item.asyncQuestions?.length
        ? item.asyncQuestions.map((question) => question.question).join('\n\n')
        : item.text
      const content = (
        <SharedAssistantTextView
          text={text}
          segmentId={item.segmentId}
          runId={item.runId}
          isFinal={item.isFinal || !isStreaming}
          memoryCitation={item.memoryCitation}
          components={assistantMarkdownComponents}
        />
      )
      return item.asyncQuestions?.length ? <AsyncQuestionChip item={item}>{content}</AsyncQuestionChip> : content
    }
    case 'thinking':
      if (!item.text) return null
      return (
        <BoundedStreamView active={!item.isComplete} maxHeight={160} fadeEdges="top">
          <MemoizedMarkdownMessage
            id={item.key}
            text={item.text}
            variant="thinking"
            components={assistantMarkdownComponents}
            isStreaming={!item.isComplete}
          />
        </BoundedStreamView>
      )
    case 'tool':
      return <SharedToolItemView item={item} nestedInSharedHeading={nestedInSharedHeading} />
    case 'system':
      if (item.display === 'status'
        && (item.presentation === 'steering' || item.message.trim() === 'Steered conversation')
        && item.details?.steeringSource === 'question-answer') return null
      return <SystemNoticeView item={item as unknown as SharedSystemItem} isStreaming={isStreaming} />
    case 'error':
      return <SharedErrorNoticeView item={item} />
    case 'log':
      return (
        <pre className="overflow-x-auto rounded-md bg-neutral-100 px-2 py-1 text-[11px] leading-snug text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
          {item.text}
        </pre>
      )
    case 'interleaved-explore':
    case 'explore':
      return (
        <div className="space-y-1 border-l border-(--chat-surface-border) pl-3">
          {item.items.map((child, index) => (
            <SharedAgentItemRenderer
              key={child.key || `${item.key}-${index}`}
              item={child.kind === 'thinking-segment'
                ? {
                    kind: 'thinking',
                    key: child.key,
                    runId: item.runId,
                    text: child.text,
                    isComplete: true,
                  }
                : child}
              isStreaming={isStreaming && index === item.items.length - 1}
              radiusRendererRegistry={radiusRendererRegistry}
              nestedInSharedHeading={child.kind === 'tool' ? true : nestedInSharedHeading}
            />
          ))}
        </div>
      )
    default: {
      // Exhaustive over AgentEventItem: a new item kind is a compile error here
      // (so it can't silently render nothing) while staying runtime-safe.
      const _exhaustive: never = item
      void _exhaustive
      return null
    }
    }
  }

  const extensionRendered = radiusRendererRegistry?.render(item, {
    isStreaming,
    renderDefault,
  })
  if (extensionRendered !== undefined) return <>{extensionRendered}</>

  return <>{renderDefault()}</>
}

export const SharedAgentItemRenderer = React.memo(
  SharedAgentItemRendererImpl,
  (prev, next) =>
    prev.item === next.item &&
    prev.isStreaming === next.isStreaming &&
    prev.radiusRendererRegistry === next.radiusRendererRegistry &&
    prev.nestedInSharedHeading === next.nestedInSharedHeading,
)

function SharedErrorNoticeView({ item }: { item: Extract<AgentEventItem, { kind: 'error' }> }) {
  const [open, setOpen] = React.useState(false)
  const [copied, setCopied] = React.useState(false)
  const payload = React.useMemo(() => formatErrorEventPayload(item), [item])
  const title = typeof item.details?.title === 'string' ? item.details.title : 'Error'
  const guidance = typeof item.details?.guidance === 'string' ? item.details.guidance : undefined

  const copyPayload = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    if (typeof navigator === 'undefined' || !navigator.clipboard) return
    void navigator.clipboard.writeText(payload).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    }).catch(() => {})
  }, [payload])

  return (
    <div data-streaming-style-part="agent-error-row" className="min-w-0">
      <button
        type="button"
        data-streaming-style-part="agent-error-title"
        aria-expanded={open}
        className="group/error-row flex w-full min-w-0 cursor-pointer cursor-interaction items-center gap-1.5 overflow-hidden text-left text-sm leading-6 text-(--browser-chrome-icon) transition-colors hover:text-(--chat-message-text) focus-visible:outline-none"
        onClick={() => setOpen((prev) => !prev)}
      >
        <AlertCircle className="size-3.5 shrink-0 text-current opacity-80" strokeWidth={1.8} />
        <span className="min-w-0 truncate" title={title}>
          {title}
        </span>
        <ChevronRight
          className={`size-3.5 shrink-0 text-current opacity-70 transition-transform ${open ? 'rotate-90' : ''}`}
          strokeWidth={1.8}
        />
      </button>

      {guidance && <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">{guidance}</p>}

      {open && (
        <div
          data-streaming-style-part="agent-error-payload"
          className="relative mt-1 overflow-hidden rounded-lg bg-neutral-100 px-3 pb-8 pt-2 text-neutral-600 dark:bg-neutral-800/80 dark:text-neutral-300"
        >
          <div className="mb-3 flex items-center justify-between gap-2 text-sm leading-5">
            <span>Payload</span>
            <button
              type="button"
              aria-label="Copy error payload"
              className="inline-flex size-6 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/5 hover:text-neutral-800 focus-visible:outline-none dark:text-neutral-400 dark:hover:bg-white/10 dark:hover:text-neutral-100"
              onClick={copyPayload}
            >
              {copied ? <Check className="size-3.5" strokeWidth={1.8} /> : <Copy className="size-3.5" strokeWidth={1.8} />}
            </button>
          </div>
          <pre className="m-0 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-white/70 p-2 font-mono text-[13px] leading-5 text-neutral-900 dark:bg-black/20 dark:text-neutral-100">{payload}</pre>
          <div
            data-streaming-style-part="agent-error-status"
            className="absolute bottom-2 right-3 text-sm leading-5 text-neutral-500 dark:text-neutral-400"
          >
            Failed
          </div>
        </div>
      )}
    </div>
  )
}

function formatErrorEventPayload(item: Extract<AgentEventItem, { kind: 'error' }>): string {
  return safeJson({
    kind: item.kind,
    key: item.key,
    runId: item.runId,
    message: item.message,
    ...(item.source ? { source: item.source } : {}),
    ...(item.details ? { details: item.details } : {}),
  })
}

function SharedToolItemView({
  item,
  nestedInSharedHeading,
}: {
  item: Extract<AgentEventItem, { kind: 'tool' }>
  nestedInSharedHeading: boolean
}) {
  const active = item.status === 'pending' || item.status === 'started' || item.status === 'streaming'
  const wasCancelled = item.status === 'cancelled' || item.status === 'skipped'
  const payload = (item.payload ?? {}) as {
    args?: Record<string, unknown>
    result?: { success?: unknown; error?: unknown }
    error?: unknown
    streamingOutput?: string
  }
  const args = payload.args ?? {}
  const mergedSuccess = mergeToolResultDetails(payload.result?.success)
  const success = (mergedSuccess && typeof mergedSuccess === 'object' ? mergedSuccess : {}) as Record<string, unknown>
  const errorObj = (payload.result?.error ?? payload.error) as Record<string, unknown> | undefined
  const hasError = Boolean(errorObj)
  const toolName = (item.toolName ?? '').toLowerCase()
  const browserToolName = getBrowserHarnessPresentationToolName(item)

  if (browserToolName) {
    const displayArgs = redactBrowserHarnessArgs(browserToolName, args)
    const displayResult = payload.result ? redactBrowserHarnessValue(payload.result) : undefined
    const transcriptTitle = getBrowserHarnessTranscriptTitle(browserToolName, item.status, item.payload)
    const browserTarget = getBrowserHarnessTargetFromPayload(browserToolName, item.payload)
    return (
      <GenericToolPresentation
        label={transcriptTitle}
        status={active ? 'active' : wasCancelled ? 'cancelled' : 'idle'}
        activeLabel={transcriptTitle}
        leading={(
          <BrowserActivityIcon
            target={browserTarget}
            className="size-4 shrink-0"
            computerUse={isComputerUseToolItem(item)}
          />
        )}
        summary={{
          label: hasError || wasCancelled ? 'Failed' : 'Completed',
          detail: Object.keys(args).length > 0 ? Object.keys(args).join(', ') : undefined,
          success: !hasError && !wasCancelled,
        }}
        hasError={hasError || wasCancelled}
        jsonString={safeJson({
          toolName: item.toolName,
          status: item.status,
          callId: item.callId,
          args: displayArgs,
          ...(displayResult ? { result: displayResult } : {}),
          ...(payload.streamingOutput ? { streamingOutput: payload.streamingOutput } : {}),
        })}
      />
    )
  }

  if (item.tool?.protocol === 'mcp' || item.toolName?.includes('__') || item.toolName === 'CodexMcpTool') {
    return (
      <McpToolPresentation
        status={active ? 'running' : item.status === 'skipped' ? 'skipped' : wasCancelled ? 'cancelled' : 'completed'}
        displayName={item.label || item.toolName || 'MCP Tool'}
        args={args}
        resultText={typeof success === 'string' ? success : safeJson(success)}
        hasError={hasError}
        showIcon={!nestedInSharedHeading}
      />
    )
  }

  if (extractPlanDocumentPayload(item, payload)) {
    return <PlanDocumentTool item={item} payload={payload} />
  }

  if (item.tool?.kind === 'todos' || toolName === 'todowrite' || toolName === 'todoread' || toolName === 'codexplan') {
    const todos = ((success as { todos?: unknown }).todos ?? (args as { todos?: unknown }).todos ?? []) as SharedTodoItem[]
    const totalCount = Number((success as { totalCount?: unknown }).totalCount ?? (Array.isArray(todos) ? todos.length : 0))
    const hasExplicitMerge = (args as { merge?: unknown }).merge !== undefined
    const hasCompletedTodo = Array.isArray(todos) && todos.some((todo) =>
      normalizePlanStepStatus(todo.status) === 'completed',
    )
    return (
      <TodosToolPresentation
        active={active}
        globalIsStreaming={active}
        todos={Array.isArray(todos) ? todos : []}
        totalCount={Number.isFinite(totalCount) ? totalCount : undefined}
        merge={hasExplicitMerge ? Boolean((args as { merge?: unknown }).merge) : hasCompletedTodo}
      />
    )
  }

  if (/(?:^|_)(bash|terminal|run|exec|shell)(?:$|_)/.test(toolName)) {
    const command = String((args as { command?: unknown }).command ?? '')
    const output =
      commandOutputToString((success as { stdout?: unknown }).stdout) ||
      commandOutputToString((success as { content?: unknown }).content) ||
      commandOutputToString((success as { output?: unknown }).output)
    return <TerminalToolPresentation active={active} wasCancelled={wasCancelled} hasError={hasError} command={command} output={output} />
  }

  if (
    item.tool?.kind === 'edit' ||
    item.tool?.kind === 'write' ||
    /(?:^|_)(write|create|edit|patch)(?:$|_)/.test(toolName) ||
    toolName === 'str_replace' ||
    toolName === 'str_replace_editor' ||
    toolName === 'apply_diff'
  ) {
    const fileResults = extractFileResults(success)

    if (fileResults.length > 0) {
      return (
        <div className="space-y-1.5">
          {fileResults.map((fileSuccess, index) => {
            const view = deriveFileResultViewModel(fileSuccess, index)
            const renderKey = fileResultRenderKey(fileSuccess, view)

            return (
              <EditToolPresentation
                key={renderKey}
                active={active}
                wasCancelled={wasCancelled}
                fileName={getFileName(view.filePath || 'file')}
                language={normalizeLanguage(view.filePath.split('.').pop() || 'text')}
                diffContent={view.diffContent || undefined}
                oldContent={view.beforeContent}
                newContent={view.afterContent}
                hasError={hasError}
                leading={<ChatPathIcon path={view.filePath} />}
                newFile={view.isNewFile}
                linesAdded={view.linesAdded}
                linesRemoved={view.linesRemoved}
                replacements={view.replacements}
                debugFilePath={view.filePath}
                embeddedInDisclosure={nestedInSharedHeading}
              />
            )
          })}
        </div>
      )
    }

    const filePath = String((args as { path?: unknown; filePath?: unknown; file_path?: unknown }).path ??
      (args as { filePath?: unknown }).filePath ??
      (args as { file_path?: unknown }).file_path ??
      (success as { path?: unknown }).path ??
      '')
    const diffString = toolContentToString((success as { diffString?: unknown }).diffString) ||
      toolContentToString((success as { diff?: unknown }).diff) ||
      undefined
    const streamingOutput = fileContentFromToolContent(payload.streamingOutput)
    const beforeContent = toolContentToString((success as { beforeFullFileContent?: unknown }).beforeFullFileContent)
    const content =
      toolContentToString((success as { afterFullFileContent?: unknown }).afterFullFileContent) ||
      fileContentFromToolContent((success as { content?: unknown }).content) ||
      streamingOutput ||
      undefined

    const leading = <ChatPathIcon path={filePath} />
    const linesAdded = typeof success.linesAdded === 'number' ? success.linesAdded : undefined
    const linesRemoved = typeof success.linesRemoved === 'number' ? success.linesRemoved : undefined
    const replacements = typeof success.replacements === 'number' ? success.replacements : undefined
    const isNewFile = deriveIsNewFile(beforeContent, content, (success as { newFile?: unknown }).newFile)

    if (diffString || content || streamingOutput) {
      return (
        <EditToolPresentation
          active={active}
          wasCancelled={wasCancelled}
          fileName={getFileName(filePath || 'file')}
          language={normalizeLanguage(filePath.split('.').pop() || 'text')}
          diffContent={diffString}
          oldContent={beforeContent}
          newContent={content}
          streamingOutput={streamingOutput}
          hasError={hasError}
          leading={leading}
          newFile={isNewFile}
          linesAdded={linesAdded}
          linesRemoved={linesRemoved}
          replacements={replacements}
          debugFilePath={filePath}
          embeddedInDisclosure={nestedInSharedHeading}
        />
      )
    }

    return (
      <WriteToolPresentation
        active={active}
        wasCancelled={wasCancelled}
        fileName={getFileName(filePath || 'file')}
        bytesWritten={bytesWrittenFromToolContent((success as { content?: unknown }).content)}
        isNewFile={Boolean((success as { newFile?: unknown }).newFile ?? true)}
        hasError={hasError}
        leading={leading}
      />
    )
  }

  if (/(?:^|_)(read|view|open)(?:$|_)/.test(toolName)) {
    const path = String((args as { path?: unknown; filePath?: unknown }).path ?? (args as { filePath?: unknown }).filePath ?? '')
    return <ReadToolPresentation active={active} displayName={getFileName(path) || 'file'} path={path} />
  }

  if (/(?:^|_)(webfetch|web_fetch|fetch|browser)(?:$|_)/.test(toolName)) {
    const url = String((args as { url?: unknown }).url ?? '')
    return <WebFetchToolPresentation active={active} url={url} domain={getDomain(url)} errorMessage={hasError ? safeJson(errorObj) : undefined} />
  }

  if (/(?:^|_)(websearch|web_search|search)(?:$|_)/.test(toolName)) {
    const nestedDetails = success && typeof success === 'object' && 'details' in success && (success as { details?: unknown }).details && typeof (success as { details?: unknown }).details === 'object'
      ? (success as { details: Record<string, unknown> }).details
      : undefined
    const searchSuccess = nestedDetails ?? success
    const query = String((searchSuccess as { query?: unknown }).query ?? (args as { query?: unknown }).query ?? (args as { pattern?: unknown }).pattern ?? '')
    const results = ((searchSuccess as { results?: unknown }).results ?? []) as WebSearchResult[]
    return <WebSearchToolPresentation active={active} query={query} results={Array.isArray(results) ? results : []} getDomain={getDomain} errorMessage={hasError ? safeJson(errorObj) : undefined} />
  }

  if (typeof success === 'string') {
    return <CodeBlock code={success} language="text" />
  }

  return (
    <GenericToolPresentation
      label={item.label || item.toolName || 'Tool'}
      status={active ? 'active' : wasCancelled ? 'cancelled' : 'idle'}
      summary={null}
      hasError={hasError}
      jsonString={safeJson(success || args)}
    />
  )
}

function fileResultRenderKey(
  fileSuccess: Record<string, unknown>,
  view: ReturnType<typeof deriveFileResultViewModel>,
): string {
  const sourceKey =
    fileSuccess.id ??
    fileSuccess.key ??
    fileSuccess.path ??
    fileSuccess.filePath ??
    fileSuccess.file_path ??
    view.filePath
  const contentSignature = view.diffContent
    ? view.diffContent.slice(0, 120)
    : `${view.beforeContent.length}:${view.afterContent.length}`

  return [
    String(sourceKey || 'file'),
    view.linesAdded ?? '',
    view.linesRemoved ?? '',
    view.replacements ?? '',
    contentSignature,
  ].join(':')
}

function safeJson(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value ?? '')
  }
}
