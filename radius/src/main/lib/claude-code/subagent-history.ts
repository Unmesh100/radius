import { getSubagentMessages, listSubagents, type SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { SubagentDetail } from '@inspector/chat-core'
import { createClaudeSubagentProjection, parseClaudeSubagentId } from './subagent-tracker.ts'

/** Recover only a child the SDK lists under this conversation's native session. */
export async function readExistingClaudeSubagent(parentSessionId: string, threadId: string,
  sdk = { listSubagents, getSubagentMessages }): Promise<SubagentDetail | undefined> {
  const child = parseClaudeSubagentId(threadId)
  if (!child || child.sessionId !== parentSessionId) return undefined
  const ids = await sdk.listSubagents(parentSessionId)
  if (!ids.includes(child.agentId)) return undefined
  const projection = createClaudeSubagentProjection(threadId, `claude-history-${child.agentId}`)
  let bytes = 0
  let model: string | undefined
  let finished = false
  for (let offset = 0; ; offset += 100) {
    if (offset >= 10_000) throw new Error('Subagent history exceeds the display limit.')
    const messages = await sdk.getSubagentMessages(parentSessionId, child.agentId, { offset, limit: 100 })
    bytes += JSON.stringify(messages).length
    if (bytes > 4_000_000) throw new Error('Subagent history exceeds the display limit.')
    for (const message of messages) {
      const content = message.message as { model?: string; content?: Array<{ type?: string; text?: string }> | string }
      if (typeof content?.model === 'string') model = content.model
      finished = message.type === 'assistant' && Array.isArray(content?.content) && content.content.some(block => block.type === 'text')
        && !content.content.some(block => block.type === 'tool_use')
      projection.ingest(message as SDKMessage)
    }
    if (messages.length < 100) break
  }
  const status = finished ? 'completed' : 'interrupted'
  projection.finish(status)
  return { threadId, agentPath: child.agentId, name: 'Subagent', provider: 'claude-code', status, model,
    initialPrompt: projection.initialPrompt, updatedAt: 0, runs: [projection.run(0)] }
}
