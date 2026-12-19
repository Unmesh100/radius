import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import type { SessionUpdate, ToolCallUpdate } from '@agentclientprotocol/sdk'
import type {
  AgentPermissionDecisionId,
  AgentPermissionDecisionOption,
  AgentPermissionRequest,
  ToolMetadata,
} from '@inspector/chat-core'
import * as canonicalEvents from '@inspector/chat-core/agent/canonical-radius-events'
import type { RuntimeAgentCanonicalEventInput, RuntimeAgentTurnStartInput } from '@main/lib/agent-runtime/extensions/types.ts'

const { filePatchFromPayload } = (Reflect.get(canonicalEvents, 'default') ?? canonicalEvents) as typeof canonicalEvents

export interface AcpTranscriptOptions {
  provider: string
  label: string
}

export class AcpTranscript {
  private segment = 0
  private message = ''
  private thinking = ''
  private readonly diffs = new Map<string, NonNullable<ToolCallUpdate['content']>>()
  private readonly tools = new Map<string, ToolCallUpdate>()

  constructor(
    private readonly input: RuntimeAgentTurnStartInput,
    private readonly runId: string,
    private readonly options: AcpTranscriptOptions,
  ) {}

  trackedToolCall(toolCallId: string): ToolCallUpdate | undefined {
    return this.tools.get(toolCallId)
  }

  private emit(
    kind: RuntimeAgentCanonicalEventInput['kind'],
    payload: Record<string, unknown>,
    status?: RuntimeAgentCanonicalEventInput['status'],
    parentId?: string,
  ): void {
    this.input.sink.emitCanonicalEvents?.(
      [{ kind, payload, status, parentId, source: this.options.provider, runId: this.runId }],
      this.input.request.context.runtime.model,
    )
  }

  private closeThinking(): void {
    if (!this.thinking) return
    this.emit('reasoning.completed', { text: this.thinking })
    this.thinking = ''
  }

  private closeMessage(final = false): void {
    if (!this.message) return
    this.emit('message.completed', {
      itemId: `${this.runId}:message:${this.segment++}`,
      role: 'assistant',
      text: this.message,
      phase: final ? 'final_answer' : 'commentary',
    })
    this.message = ''
  }

  update(update: SessionUpdate): void {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        if (update.content?.type !== 'text' || !update.content.text) break
        this.closeThinking()
        this.message += update.content.text
        this.emit('message.delta', {
          itemId: `${this.runId}:message:${this.segment}`,
          role: 'assistant',
          text: update.content.text,
        })
        break
      case 'agent_thought_chunk':
        if (update.content?.type !== 'text' || !update.content.text) break
        this.closeMessage()
        if (!this.thinking) this.emit('reasoning.started', { text: '' })
        this.thinking += update.content.text
        this.emit('reasoning.delta', { text: update.content.text })
        break
      case 'tool_call':
      case 'tool_call_update':
        this.closeThinking()
        this.closeMessage()
        this.updateTool(update)
        break
      case 'plan':
        if (!Array.isArray(update.entries)) break
        this.emit('system.notice', {
          level: 'info',
          message: update.entries.map((entry) =>
            `- [${entry.status === 'completed' ? 'x' : ' '}] ${entry.content}`).join('\n'),
        })
        break
      case 'usage_update':
        if (typeof update.used !== 'number' || typeof update.size !== 'number') break
        this.emit('context.updated', {
          usedTokens: update.used,
          maxTokens: update.size,
        })
        break
      default:
        // Unknown or control-plane updates (available_commands_update, session_info_update, etc.)
        // are safely ignored in the turn transcript.
        break
    }
  }

  private updateTool(update: ToolCallUpdate): void {
    const previous = this.tools.get(update.toolCallId)
    const tool = { ...previous, ...update }
    this.tools.set(update.toolCallId, tool)
    if (update.content?.some((item) => item.type === 'diff')) {
      this.diffs.set(update.toolCallId, update.content)
    }
    const payload = this.toolPayload(tool)
    const terminal = tool.status === 'completed' || tool.status === 'failed'
    if (!previous) this.emit('tool.started', payload, tool.status === 'pending' ? 'blocked' : 'running', tool.toolCallId)
    if (terminal) {
      if (previous?.status !== tool.status || update.content || update.rawOutput) {
        this.emit('tool.completed', payload, tool.status === 'failed' ? 'failed' : 'completed', tool.toolCallId)
      }
      if (tool.status === 'completed') this.emitPatches(tool)
      this.diffs.delete(tool.toolCallId)
    } else if (previous) {
      this.emit('tool.output.delta', payload, 'running', tool.toolCallId)
    }
  }

  private emitPatches(tool: ToolCallUpdate): void {
    for (const content of this.diffs.get(tool.toolCallId) ?? []) {
      if (content.type !== 'diff') continue
      const absolutePath = resolve(this.input.cwd, content.path)
      const path = relative(this.input.cwd, absolutePath)
      if (!path || path === '..' || path.startsWith('../') || path.startsWith('..\\') || isAbsolute(path)) continue
      // A diff can also use an empty string when a file is cleared.
      const deleted = content.newText == null || (content.newText === '' && !existsSync(absolutePath))
      const file = filePatchFromPayload({
        path,
        kind: deleted ? 'delete' : content.oldText == null ? 'add' : 'modify',
        beforeFullFileContent: content.oldText,
        afterFullFileContent: content.newText,
      })
      if (file) {
        this.emit('file.patch.updated', {
          toolId: tool.toolCallId,
          toolName: tool.kind ?? 'edit',
          file,
          projectPath: this.input.cwd,
        }, 'completed', tool.toolCallId)
      }
    }
  }

  private toolPayload(tool: ToolCallUpdate): Record<string, unknown> {
    const args = typeof tool.rawInput === 'object' && tool.rawInput !== null ? tool.rawInput : undefined
    const output = tool.content?.flatMap((content) =>
      content?.type === 'content' && content.content?.type === 'text' ? [content.content.text] : []).join('\n')
    const kind: ToolMetadata['kind'] = tool.kind === 'execute' ? 'terminal'
      : tool.kind === 'move' || tool.kind === 'delete' ? 'edit'
        : tool.kind === 'fetch' ? 'browser'
          : tool.kind === 'edit' || tool.kind === 'read' || tool.kind === 'search' ? tool.kind
            : 'unknown'
    const metadata: ToolMetadata = {
      kind,
      protocol: kind === 'terminal' ? 'bash' : 'native',
      isExploreLike: kind === 'read' || kind === 'search',
      provider: this.options.provider,
    }
    return {
      tool: metadata,
      projectPath: this.input.cwd,
      toolId: tool.toolCallId,
      toolName: tool.kind ?? 'tool',
      name: tool.kind ?? 'tool',
      label: tool.title ?? `${this.options.label} tool`,
      args,
      text: output,
      result: output || tool.rawOutput,
    }
  }

  requestPermission(
    tool: ToolCallUpdate,
    permissionId: string,
    decisions: AgentPermissionDecisionOption[],
    question?: AgentPermissionRequest,
  ): void {
    this.closeThinking()
    this.closeMessage()
    const merged = { ...this.tools.get(tool.toolCallId), ...tool }
    if (!this.tools.has(tool.toolCallId)) this.updateTool(merged)
    this.emit('permission.requested', {
      ...this.toolPayload(merged),
      permissionId,
      request: question ?? {
        permissionId,
        requestId: this.input.requestId,
        provider: this.options.provider,
        summary: merged.title ?? `${this.options.label} requests permission`,
        details: {
          files: merged.locations?.map((location) => location.path),
          reason: merged.content?.flatMap((item) =>
            item?.type === 'content' && item.content?.type === 'text' ? [item.content.text] : []).join('\n'),
        },
        decisions,
      },
    }, 'blocked', tool.toolCallId)
  }

  resolvePermission(tool: ToolCallUpdate, permissionId: string, decision?: AgentPermissionDecisionId): void {
    this.emit(decision ? 'permission.resolved' : 'permission.cancelled', {
      ...this.toolPayload({ ...this.tools.get(tool.toolCallId), ...tool }),
      permissionId,
      decision,
    }, decision ? 'completed' : 'cancelled', tool.toolCallId)
  }

  finish(): void {
    this.closeThinking()
    this.closeMessage(true)
    for (const tool of this.tools.values()) {
      if (tool.status === 'completed' || tool.status === 'failed') continue
      this.emit('tool.completed', this.toolPayload(tool), 'cancelled', tool.toolCallId)
    }
    this.tools.clear()
    this.diffs.clear()
  }
}
