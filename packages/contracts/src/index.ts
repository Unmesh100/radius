export * from './browser-telemetry'
export * from './chat-turn-telemetry'

export type ChatRole = 'system' | 'user' | 'assistant'

export type {
  WorkOSAuthCredentialResponse,
  WorkOSAuthEmailVerificationRequiredResponse,
  WorkOSAuthExchangeResponse,
  WorkOSAuthExchangeRequest,
  WorkOSAuthOAuthEmailVerificationBypassedResponse,
  WorkOSAuthPasswordRequest,
  WorkOSAuthRefreshRequest,
  WorkOSAuthSessionTokenResponse,
  WorkOSAuthSignupRequest,
  WorkOSAuthTokenResponse,
  WorkOSAuthUser,
  WorkOSAuthVerifyEmailRequest,
} from './workos-auth'

export type ChatAttachmentKind =
  | 'image'
  | 'video'
  | 'pdf'
  | 'text'
  | 'code'
  | 'log'
  | 'document'
  | 'spreadsheet'
  | 'model'
  | 'data'
  | 'archive'
  | 'unknown'

export type ChatAttachmentSource = 'file-picker' | 'drop' | 'paste' | 'seed' | 'path' | 'unknown'

export interface ChatAttachmentExtraction {
  kind: 'text' | 'pdf-pages' | 'table-preview' | 'unsupported'
  text?: string
  textPath?: string
  pageCount?: number
  truncated?: boolean
  warnings?: string[]
}

export interface ChatAttachment {
  id?: string
  attachmentKind?: ChatAttachmentKind
  source?: ChatAttachmentSource
  absolutePath?: string
  relativePath?: string
  materializedPath?: string
  originalName: string
  mimeType?: string
  size?: number
  createdAt?: number
  extraction?: ChatAttachmentExtraction
  /** Small persisted still used to preview video attachments in chat surfaces. */
  thumbnailDataUrl?: string
  /** Transient browser-shell payload used only for the current outbound request. */
  dataUrl?: string
}

export interface ParentInstantiationContext {
  code: string
  relativePath: string
  startLine: number
  endLine: number
}

export interface ElementComputedStyles {
  [key: string]: string | undefined
  display?: string
  position?: string
  width?: string
  height?: string
  top?: string
  left?: string
  color?: string
  backgroundColor?: string
  backgroundImage?: string
  fontSize?: string
  fontWeight?: string
  fontFamily?: string
  lineHeight?: string
  letterSpacing?: string
  textAlign?: string
  border?: string
  borderWidth?: string
  borderColor?: string
  borderRadius?: string
  gap?: string
  columnGap?: string
  rowGap?: string
  boxShadow?: string
  transform?: string
  opacity?: string
  overflow?: string
  overflowX?: string
  overflowY?: string
  zIndex?: string
  filter?: string
  backdropFilter?: string
  parentDisplay?: string
  parentFlexDirection?: string
  parentJustifyContent?: string
  parentAlignItems?: string
  siblingCount?: string
}

export interface DOMElementContext {
  tagName: string
  id?: string
  className?: string
  textContent?: string
  attributes?: Record<string, string>
  outerHTML?: string
  computedStyles?: ElementComputedStyles
  selector?: string
}

export interface BrowserTabContext {
  tabId: string
  /**
   * The tab's browser tab id. On the fork this is the one id a tab has: the
   * renderer handle id, the main-process `webContents.id` and the chrome.tabs
   * id are the same number, so no separate WebContents id is carried.
   */
  browserTabId?: string
  title: string
  url: string
  favicon?: string
}

export type BrowserShellSurfaceMode = 'chat-page' | 'btw' | 'newtab'

/**
 * A user-visible page/context card that was attached to the current turn.
 * Unlike `BrowserTabAttachmentDescriptor`, this descriptor is allowed to point
 * at internal or otherwise non-fetchable pages so the prompt can still name the
 * exact page the user attached.
 */
export interface BrowserPageAttachmentDescriptor {
  id: string
  path?: string
  label: string
  url?: string
  favicon?: string
  tabId?: string
  source?: 'implicit-current-page' | 'mention' | 'manual'
}

export type MentionContextKind =
  | 'file'
  | 'browser-tab'
  | 'tab-group'
  | 'all-tabs'
  | 'skill'
  | 'web-url'

export interface MentionContextDescriptor {
  path: string
  label?: string
  startLine?: number
  endLine?: number
  id?: string
  reactPropsSummary?: string
  parentInstantiationContext?: ParentInstantiationContext
  domElementContext?: DOMElementContext
  commandId?: string
  /**
   * Discriminator for routing in the prompt builder. Older descriptors
   * may omit this; consumers should default to `'file'` when missing.
   * Added with Phase 0 of the Dia tab-context parity work.
   */
  kind?: MentionContextKind
  /** Tab id for browser-tab / tab-group / all-tabs mentions (e.g. "tab:42"). */
  tabId?: string
  /** Live URL captured at mention time (browser-tab / web-url mentions). */
  url?: string
  /** Favicon URL for the chip; not required by the prompt path. */
  favicon?: string
  /**
   * Per-tab snapshots embedded by synthetic browser-tab mentions
   * (`all-tabs` / `tab-group`) so main can resolve each tab without a
   * renderer-side live tab-manager lookup.
   */
  tabContexts?: BrowserTabContext[]
}

/**
 * Stable descriptor for a tab attachment as it travels from the renderer
 * composer to main. Resolution to actual page content happens later via
 * the content-fetch pipeline.
 */
export interface BrowserTabAttachmentDescriptor {
  kind: 'browser-tab' | 'tab-group' | 'all-tabs'
  /** Single tab attachments use the tab id (e.g. "tab:42"). */
  tabId?: string
  /**
   * Tab-group / all-tabs attachments expand to a list of tab ids. For a
   * single browser-tab attachment this is `[tabId]`.
   */
  tabIds: string[]
  url?: string
  title?: string
  label?: string
  favicon?: string
  /** Per-tab snapshots for synthetic all-tabs / tab-group attachments. */
  tabContexts?: BrowserTabContext[]
  /** Window-scope identifier so cross-window mentions can be disambiguated. */
  windowId?: number
  /** Browsing-session / partition id for cache scoping. */
  partition?: string
}

/**
 * The resolved version of a tab attachment after the content-fetch
 * pipeline has run. Mirrors Dia's `FetchedContent`.
 */
export interface ResolvedAttachmentContent {
  descriptor: BrowserTabAttachmentDescriptor
  /** URL after url-rewriting canonicalisation. */
  canonicalUrl: string
  /** Stable hash of the URL transform; part of the cache key. */
  urlTransformHash: string
  title: string
  /** Markdown body read from the page (or an integration response). */
  contentMarkdown: string
  /** Extractor / integration that produced this content. */
  methods: string[]
  conversionStrategy: 'convertHTMLToMarkdown' | 'json' | 'unknown'
  linkStyle: 'text' | 'inline' | 'reference'
  fetchedAt: number
  /**
   * The conversation's model was already given exactly this content in an
   * earlier turn that is still part of the conversation. The prompt names
   * the page and says it is unchanged instead of repeating it.
   */
  alreadyProvided?: boolean
  /** Filled by Phase 6 (Tiktoken). */
  tokenCount?: number
  truncated: boolean
  /**
   * Set when extraction failed; the consumer should still see the
   * descriptor so the user is told *which* tab failed and why.
   */
  error?: {
    code: string
    message: string
    isBenign?: boolean
  }
}

export interface ChatMessageMetadata {
  /** Explicit recovery continuation requested by the Codex error banner. */
  codexContextRecovery?: 'image-limit'
  runId?: string
  callId?: string
  clientMessageId?: string
  provider?: string
  model?: string
  createdAt?: number
  htmlContent?: string
  attachments?: ChatAttachment[]
  /** @deprecated Prefer `attachments`; retained while older chat UI paths are migrated. */
  imageAttachments?: ChatAttachment[]
  quoteAttachments?: ChatQuoteAttachment[]
  checkpointRef?: string
  tokenUsage?: { inputTokens: number; outputTokens: number; cachedTokens?: number }
  [key: string]: unknown
}

export interface ChatQuoteAttachment {
  id: string
  text: string
}

export type ChatMessagePart =
  | { type: 'text'; text: string; id?: string }
  | { type: `data-${string}`; data: unknown; transient?: boolean; id?: string }
  | Record<string, unknown>

export interface ChatMessage<TMetadata = ChatMessageMetadata> {
  id: string
  role: ChatRole
  parts: ChatMessagePart[]
  metadata?: TMetadata
  createdAt?: Date | number | string
}

export interface BrowserChatPageAttachmentSnapshot<TMessage = ChatMessage> {
  id: string
  conversationId: string
  scopeId: string
  label: string
  url?: string
  tabId?: string
  messages: TMessage[]
  messageCount: number
  truncatedFromStart?: boolean
}

/**
 * Minimum shape the streaming engine requires from any chat message type.
 * Concrete consumers may extend with richer parts/metadata; the engine only
 * touches `id`, `role`, `parts[].type`, and (on assistant messages) mutates
 * `parts` and `metadata`.
 *
 * Both `parts` and `metadata` are intentionally `any` so consumers using
 * the Vercel AI SDK's `UIMessage` (with a discriminated `parts` union and
 * a strict metadata interface) can assign without explicit casts.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ChatMessageLike = {
  id: string
  role: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  parts: any[]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  metadata?: any
}

export interface ChatRequest<TMessage = ChatMessage, TMetadata = ChatMessageMetadata> {
  id?: string
  scopeId: string
  cwdPath?: string
  messages: TMessage[]
  /**
   * Full local transcript that should be persisted/restored for the chat UI.
   *
   * `messages` may be provider-optimized with summaries or truncation. Hosts
   * that persist conversation history should prefer this field when present.
   */
  historyMessages?: TMessage[]
  model?: string
  provider?: string
  credentialSource?: string
  /** Runtime selection overrides for this turn (see SendMessageOptions body). */
  intelligenceLevel?: string
  speed?: string
  /**
   * Local transcript turn index for the user message that started this request.
   *
   * Hosts may send an optimized/truncated `messages` array to the provider, so
   * consumers that need to place live events back into the full local transcript
   * should prefer this value over recounting `messages`.
   */
  activeTurnIndex?: number
  /**
   * How a host with an already-active turn for this conversation should treat
   * this request. Normal sends may be steered into the active turn; resubmits
   * must replace it with a fresh run over the edited transcript.
   */
  restartPolicy?: 'replace-active'
  /** Original Radius user message replaced by an edit, before generating a new id. */
  replacesMessageId?: string
  mentionContexts?: MentionContextDescriptor[]
  /** Tab attachment descriptors (unresolved); main runs the content-fetch pipeline. */
  tabAttachments?: BrowserTabAttachmentDescriptor[]
  /** User-visible page cards attached to this turn, including internal pages. */
  attachedPages?: BrowserPageAttachmentDescriptor[]
  /** Message snapshots for attached internal Radius chat pages. */
  attachedChatPages?: BrowserChatPageAttachmentSnapshot<TMessage>[]
  /**
   * Optionally pre-resolved tab attachments. When present the prompt builder
   * SHOULD prefer these and skip its own resolution pass (used by tests +
   * the renderer-resolves Phase 1 simple path).
   */
  resolvedTabAttachments?: ResolvedAttachmentContent[]
  attachments?: ChatAttachment[]
  /** @deprecated Prefer `attachments`; retained for image-provider compatibility. */
  imageAttachments?: ChatAttachment[]
  browserUrl?: string
  currentBrowserTab?: BrowserTabContext
  /** Browser tabs currently visible to the user in the active browser view/split. */
  visibleBrowserTabs?: BrowserTabContext[]
  browserViewContext?: {
    id: string
    slotId?: string
    focusedBrowserTabId?: number | null
    visibleBrowserTabIds?: number[]
  }
  openBrowserTabs?: BrowserTabContext[]
  devServerRunning?: boolean
  devServerUrl?: string
  monorepoSubfolder?: string
  agentExecutionMode?: 'project' | 'no-project-browsing'
  surfaceMode?: BrowserShellSurfaceMode
  metadata?: TMetadata
}

export type UIMessageChunk<TMessage = ChatMessage, TMetadata = ChatMessageMetadata> =
  | { type: 'start'; messageId?: string; messageMetadata?: TMetadata }
  | { type: 'text-start'; id: string }
  | { type: 'text-delta'; id: string; delta: string }
  | { type: 'text-end'; id: string }
  | { type: 'finish'; finishReason?: string; messageMetadata?: TMetadata }
  | { type: 'error'; errorText: string }
  | { type: 'message-metadata'; messageMetadata: TMetadata }
  | { type: `data-${string}`; id?: string; data: unknown; transient?: boolean }
  | { type: 'append-message'; message: TMessage }
  | { type: 'update-message'; message: Partial<TMessage> & { id: string } }

export interface PersistedChatSession<TMessage = unknown, TPersistence = unknown> {
  messages: TMessage[]
  persistence?: TPersistence
}

export interface ChatPersistenceContext {
  persistenceRootPath?: string
}

export interface ChatPersistence<TMessage = unknown, TPersistence = unknown> {
  load(
    scopeId: string,
    sessionId: string,
    context?: ChatPersistenceContext,
  ): Promise<PersistedChatSession<TMessage, TPersistence>>
  save(
    scopeId: string,
    sessionId: string,
    state: PersistedChatSession<TMessage, TPersistence>,
    context?: ChatPersistenceContext,
  ): Promise<void>
}

export interface ChatTransport<
  TRequest = ChatRequest,
  TMessage = ChatMessage,
  TMetadata = ChatMessageMetadata,
> {
  send(request: TRequest, options?: { signal?: AbortSignal }): Promise<Response>
  sendEvents?(
    request: TRequest,
    options?: {
      signal?: AbortSignal
      /** The host can assign a turn before the stream is available to consume. */
      onTurnAssigned?: (messageId: string, turnId: string, activeTurnIndex: number) => void
    },
  ): Promise<AsyncIterable<UIMessageChunk<TMessage, TMetadata>>>
}

export interface RuntimeSessionStore<TSessionState = string> {
  get(scopeId: string, sessionId: string): Promise<TSessionState | null>
  set(scopeId: string, sessionId: string, state: TSessionState): Promise<void>
  clear(scopeId: string, sessionId: string): Promise<void>
}

export interface TurnAuthHeaders {
  authorization?: string
  installId?: string
  turnId?: string
}

export interface TurnAuthProvider {
  getHeaders(): Promise<TurnAuthHeaders>
}

export interface HostCapabilities {
  createCheckpoint?(scopeId: string, cwdPath?: string): Promise<string | null>
  abortRun?(scopeId: string, sessionId: string, cwdPath?: string): Promise<void>
  getDefaultCwd?(): Promise<string | null>
  getRuntimeContext?(): Promise<Record<string, unknown>>
}

// ============================================================================
// Telemetry
// ============================================================================

/**
 * Optional sink for chat-engine lifecycle and tool-call observability events.
 *
 * The streaming engine emits a small set of structured events at well-defined
 * points (send, stream completion, tool-call boundaries, checkpoint outcomes,
 * cancellation, failure). Hosts implement this to wire those into their own
 * analytics, error reporting, and UX side-effects (e.g. completion sounds).
 *
 * All methods are optional. The exported `noopChatTelemetry` is a safe default
 * for consumers that don't care (e.g. browser-shell).
 */
export interface ChatTelemetry {
  // ---- Lifecycle ---------------------------------------------------------
  onMessageSent?(payload: {
    sessionId: string
    messageLength: number
    hasAttachments: boolean
    hasMentions: boolean
    model?: string
    provider?: string
    messageContent: string
  }): void
  onStreamingFailed?(payload: {
    reportedRunId?: string
    sessionId: string
    errorType: string
    errorMessage: string
    errorCode?: string
    model?: string
    provider?: string
    durationBeforeFailMs?: number
  }): void
  onStreamingCancelled?(payload: {
    sessionId: string
    /** 'user_abort' is what the engine emits; the union is open for hosts to extend. */
    reason: 'user_abort' | 'navigation' | 'new_message' | 'unknown'
    durationBeforeCancelMs?: number
  }): void
  onStreamingCompleted?(payload: {
    sessionId: string
    messageCount: number
  }): void

  // ---- Tool calls --------------------------------------------------------
  onAdapterDetected?(payload: { sessionKey: string; adapter: string }): void
  onToolCallStarted?(payload: { sessionKey: string; callId: string }): void
  onToolCallCompleted?(payload: {
    sessionKey: string
    callId: string
    toolName: string
    args?: Record<string, unknown>
    result?: unknown
  }): void
  onTokenUsage?(payload: {
    sessionKey: string
    inputTokens?: number
    outputTokens?: number
    cachedTokens?: number
  }): void

  // ---- Run lifecycle (structured runs) -----------------------------------
  startRun?(payload: {
    sessionKey: string
    sessionId: string
    prompt: string
    model?: string
    provider?: string
  }): Promise<void> | void
  endRun?(payload: {
    sessionKey: string
    response: string
    model?: string
    provider?: string
  }): Promise<void> | void
  errorRun?(payload: {
    reportedRunId?: string
    sessionKey: string
    message: string
    errorType?: string
    errorCode?: string
    model?: string
    provider?: string
  }): Promise<void> | void
  cancelRun?(payload: { sessionKey: string }): void

  // ---- Checkpoint outcomes ----------------------------------------------
  onCheckpointStored?(payload: { sessionId: string; source?: 'fallback' }): void
  onCheckpointFailed?(payload: { sessionId: string; error: unknown }): void
  onCheckpointReturnedNull?(payload: { sessionId: string; messageId: string }): void

  // ---- Side-effects ------------------------------------------------------
  /** Called once when the stream completes successfully. Host decides whether
   *  to play a sound, vibrate, etc. */
  playCompletionSound?(): void

  /** Called whenever TTFT metrics change. Host can mirror to window for E2E
   *  benchmarks. Receives the full metrics object or null on reset. */
  onTtftUpdate?(metrics: {
    sendTimestamp: number
    firstChunkTimestamp: number | null
    ttftMs: number | null
  } | null): void
}

/** No-op implementation. Safe default for hosts that don't need telemetry. */
export const noopChatTelemetry: ChatTelemetry = {}

// ============================================================================
// Title generation
// ============================================================================

/**
 * Generates and caches semantic chat titles. Radius uses Cerebras via main
 * process IPC; browser-shell can no-op or wire its own LLM.
 */
export interface TitleGenerator {
  /** Cached title for a session, or null if none. */
  getTitle(sessionId: string): string | null
  /** Whether a generation is in flight for this session. */
  isGenerating(sessionId: string): boolean
  /** Kick off a title generation. Resolves with the result; cache + listener
   *  notification are the implementation's responsibility. */
  generateTitle(
    sessionId: string,
    options: { userMessage: string; maxLength?: number },
  ): Promise<{ title: string | null; error?: string }>
}

/** No-op implementation that never generates titles. */
export const noopTitleGenerator: TitleGenerator = {
  getTitle: () => null,
  isGenerating: () => false,
  generateTitle: async () => ({ title: null }),
}

/** Severity level for system-level notifications surfaced in chat. */
export type SystemNoticeLevel = 'info' | 'warning' | 'error'

// ============================================================================
// Message construction
// ============================================================================

/**
 * Input shape for building a new user message in the engine. Hosts may extend
 * via the metadata generic.
 */
export interface ChatMessageInput<TMetadata = ChatMessageMetadata> {
  text: string
  metadata?: TMetadata
}

/**
 * Constructs new chat messages on behalf of the engine. Hosts implement this
 * to control message id generation, default metadata, and message-shape
 * extensions (e.g. Radius's `InspectorUIMessage` parts).
 */
export interface MessageBuilder<TMessage = ChatMessage, TMetadata = ChatMessageMetadata> {
  createUserMessage(input: ChatMessageInput<TMetadata>): TMessage
  createAssistantMessage(): TMessage
}

export interface DesignMutationDispatchPayload {
  changesText: string
  count: number
  prompt: string
  mentionLabel: string
  mentionPath: string
  tabLabel: string
  snapshotPrefix: string
  structuredModifications?: unknown[]
}

export interface DesignMutationTarget<TPayload = DesignMutationDispatchPayload> {
  dispatch(payload: TPayload): void | Promise<void>
}

export interface DesignSystemTokenEntry {
  name: string
  value: string
  source: 'root' | 'ancestor' | 'inline'
}

export interface ReactSourceMetadata {
  fileName?: string | null
  lineNumber?: number | null
  columnNumber?: number | null
  componentName?: string | null
  props?: Record<string, unknown>
  sourceExpression?: string
}

export interface ElementIdentity {
  tagName: string
  id?: string
  className?: string
  textContent?: string
  attributes: Record<string, string>
  rect?: { x: number; y: number; width: number; height: number }
  clickPosition?: { x: number; y: number }
  devicePixelRatio?: number
  scroll?: { x: number; y: number }
  viewport?: { width: number; height: number }
  selectionType?: 'element' | 'custom' | 'multi-element'
  selectionId?: string
  selectionState?: 'minimal' | 'enriched'
  selector?: string
  outerHTML?: string
  computedStyles?: ElementComputedStyles
  fontFaceCSS?: string
  designSystemTokens?: Record<string, DesignSystemTokenEntry>
  appliedTokenRefs?: Record<string, string>
  elements?: Array<{
    tagName: string
    id?: string
    className?: string
    textContent?: string
    attributes: Record<string, string>
    rect: { x: number; y: number; width: number; height: number }
    selector?: string
    reactSource?: ReactSourceMetadata
    outerHTML?: string
    computedStyles?: ElementComputedStyles
  }>
  reactSource?: ReactSourceMetadata
}

export interface ScriptExecutor {
  execute<T = unknown>(script: string): Promise<T>
}

export interface ScriptInjector {
  inject(scriptId: string, source: string): void | Promise<void>
  isInjected(scriptId: string): boolean | Promise<boolean>
}

export interface MoveToolController {
  activate(options?: { arrowKeysMoveElement?: boolean }): void | Promise<void>
  deactivate(): void | Promise<void>
  clearSelection(): void | Promise<void>
  markEditsAsApplied(): void | Promise<void>
}

export interface VisualEditTransport {
  subscribe(handler: (message: unknown) => void): () => void
}

export interface HostAdapter {
  executor: ScriptExecutor
  mutationTarget: DesignMutationTarget
  scriptInjector: ScriptInjector
  moveToolController: MoveToolController
  visualEditTransport: VisualEditTransport
}
