/**
 * Agent Module - Multi-adapter support for different AI agents
 * 
 * This module provides a plugin architecture for supporting multiple
 * AI agents (Cursor, Claude Code, Codex, etc.) with a unified interface.
 */

// Normalized event types (input to processor)
export type {
  AgentEvent,
  AgentEventType,
  AgentEventBase,
  AgentPermissionDecisionId,
  AgentPermissionDecisionOption,
  AgentPermissionRequest,
  AgentPlanAction,
  AgentPlanActionIntent,
  AgentPlanInteraction,
  AgentPlanProposal,
  AgentPlanProposalState,
  AgentQuestion,
  AgentQuestionOption,
  AgentThinkingEvent,
  AgentAssistantEvent,
  AgentMemoryCitation,
  AgentMemoryCitationEntry,
  AgentToolCallEvent,
  AgentContextEvent,
  AgentResultEvent,
  AgentSystemEvent,
  AgentErrorEvent,
  AgentLogEvent,
  AgentUnknownEvent,
  ToolKind,
  AgentAdapterId,
  AgentAdapterMeta,
} from './types'

export { DEFAULT_TOOL_LABELS } from './types'

export {
  basenameFromPath,
  fileFromShellReadCommand,
  meaningfulToolLabel,
  isShellSedCommand,
  searchQueryFromShellCommand,
  shellArgCommand,
  shellArgPath,
  shellCommandKind,
  stripShellWrapper,
  stripToolLabelPrefix,
  summarizeShellCommand,
  unquoteShellToken,
  type ShellCommandKind,
} from './shell-command-summary'

export {
  RADIUS_AGENT_EVENT_PROTOCOL,
  RADIUS_AGENT_EVENT_VERSION,
  createRadiusAgentEventBase,
  projectRadiusAgentEventToAgentEvents,
  projectRadiusAgentEventsToAgentEvents,
} from './radius-events'

export {
  agentEventToCanonicalRadiusEvents,
  createCanonicalRadiusAgentEvent,
  createPatchFromDisplayDiff,
  filePatchFromPayload,
  filePatchesFromToolCompletion,
  isCanonicalRadiusAgentEvent,
  projectCanonicalRadiusEventToAgentEvents,
  projectCanonicalRadiusEventsToAgentEvents,
  visibleCanonicalRadiusEvents,
} from './canonical-radius-events'

export {
  RadiusAgentEventReducer,
  createRadiusAgentEventReducerState,
} from './radius-event-reducer'

export {
  RadiusAgentEventObserverRegistry,
  radiusAgentEventObserverRegistry,
} from './radius-event-observer'

export type {
  AgentEventToRadiusContext,
  CanonicalRadiusAgentEvent,
  CanonicalRadiusEventInput,
  CanonicalRadiusEventStatus,
  FilePatchToolCompletionInput,
  NormalizedFilePatch,
  RadiusAgentEventKind,
} from './canonical-radius-events'

export { normalizePlanStepStatus, type PlanStepStatus } from './plan-step-status'

export type {
  RadiusAgentEventReducerState,
  RadiusReducedPlanProgress,
  RadiusReducedPlanStep,
  RadiusReducedPlanStepStatus,
} from './radius-event-reducer'

export type {
  RadiusAgentEventObserver,
  RadiusAgentEventObserverContext,
} from './radius-event-observer'

export type {
  RadiusAgentEvent,
  RadiusAgentEventBase,
  RadiusAgentEventProtocol,
  RadiusAgentEventType,
  RadiusAgentEventVersion,
  RadiusContextUpdatedEvent,
  RadiusEventSource,
  RadiusFileChange,
  RadiusFilePatchUpdatedEvent,
  RadiusItemStatus,
  RadiusMcpProgressEvent,
  RadiusMessageCompletedEvent,
  RadiusMessageDeltaEvent,
  RadiusMessageStartedEvent,
  RadiusReasoningCompletedEvent,
  RadiusReasoningDeltaEvent,
  RadiusReasoningStartedEvent,
  RadiusReasoningSummaryStartedEvent,
  RadiusSystemNoticeEvent,
  RadiusToolCompletedEvent,
  RadiusToolDescriptor,
  RadiusToolOutputDeltaEvent,
  RadiusToolStartedEvent,
  RadiusTurnCompletedEvent,
  RadiusTurnErrorEvent,
  RadiusTurnStartedEvent,
} from './radius-events'

export {
  RADIUS_PERMISSION_IMPLICATIONS,
  RADIUS_EXTENSION_API_VERSION,
  RADIUS_EXTENSION_PROTOCOL,
  assertRadiusExtensionPermission,
  assertRadiusExtensionManifest,
  defineRadiusExtensionManifest,
  getRadiusExtensionDeclaredPermissions,
  getRadiusExtensionEffectivePermissions,
  hasRadiusExtensionPermission,
  hasRadiusPiExtension,
} from './radius-extension'

export type {
  RadiusAgentApi,
  RadiusAgentContextItem,
  RadiusAgentContextProvider,
  RadiusAgentExtensionContribution,
  RadiusAgentToolCall,
  RadiusAgentToolDefinition,
  RadiusBrowserApi,
  RadiusBrowserPageApi,
  RadiusBrowserScreenshot,
  RadiusBrowserTab,
  RadiusBrowserTabCreateInput,
  RadiusBrowserTabQuery,
  RadiusBrowserTabsApi,
  RadiusBrowserTabUpdateInput,
  RadiusDisposable,
  RadiusExtensionActivateContext,
  RadiusExtensionApiVersion,
  RadiusExtensionEntrypoint,
  RadiusExtensionHostApi,
  RadiusExtensionLogger,
  RadiusExtensionManifest,
  RadiusExtensionManifestInput,
  RadiusExtensionModule,
  RadiusExtensionPermission,
  RadiusExtensionProtocol,
  RadiusExtensionSecretsApi,
  RadiusExtensionStorageArea,
  RadiusExtensionTrustLevel,
  RadiusMaybePromise,
  RadiusNetworkApi,
  RadiusNetworkRequestInput,
  RadiusNetworkResponse,
  RadiusPiExtensionContribution,
  RadiusRendererSlot,
  RadiusShellApi,
  RadiusShellRunInput,
  RadiusShellRunResult,
  RadiusUiApi,
  RadiusUiCommandContribution,
  RadiusUiCommandHandler,
  RadiusUiCommandRuntimeContribution,
  RadiusUiCommandsApi,
  RadiusUiExtensionContribution,
  RadiusUiPanelContribution,
  RadiusUiPanelsApi,
  RadiusUiRendererApi,
  RadiusUiRendererContributionManifest,
} from './radius-extension'

// Output types (produced by processor for UI)
export type {
  ThinkingItem,
  ThinkingChildItem,
  AssistantItem,
  ToolItem,
  ExploreItem,
  InterleavedExploreItem,
  InterleavedItem,
  ThinkingSegment,
  SystemItem,
  ErrorItem,
  LogItem,
  AgentEventItem,
  AgentRunEntry,
  ProcessedAgentData,
  ProcessingOptions,
} from './output-types'

export {
  buildChatTextRenderManifest,
  buildChatTurnRenderSource,
  buildChatTurnRenderManifest,
  type ChatTextRenderManifest,
  type ChatTurnRenderBlockManifest,
  type ChatTurnRenderManifest,
  type ChatTurnRenderSource,
  type ChatWorkBlockRenderSource,
  type ChatWorkBlockSegmentRenderSource,
  type ChatWorkBlockSegmentRenderManifest,
  type ChatWorkBlockRenderManifest,
} from './chat-turn-render-manifest'

// Adapter interface
export type {
  AgentAdapter,
  AgentAdapterFactory,
  AdapterRegistryOptions,
} from './adapter'

export { BaseAgentAdapter } from './adapter'

// Registry
export { AgentAdapterRegistry } from './registry'

export {
  buildMcpToolMetadata,
  parseMcpToolIdentity,
  resolveMcpToolIdentity,
  type ParseMcpToolIdentityOptions,
} from './mcp'

// Concrete renderer-side adapters (cursor, claude-code, codex, opencode) live
// in `@inspector/chat-agents`. Consumers register the ones they need at
// startup via `AgentAdapterRegistry.register(...)` or `registerAllAgents`.
