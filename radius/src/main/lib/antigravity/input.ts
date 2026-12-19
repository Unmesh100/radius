import type { ContentBlock } from '@agentclientprotocol/sdk'
import { acpPrompt } from '@main/lib/acp/input.ts'
import type { BrowserShellChatStartRequest } from '@shared/chat/contracts'

export function antigravityPrompt(input: BrowserShellChatStartRequest, repeatContext: boolean): Promise<ContentBlock[]> {
  return acpPrompt(input, repeatContext)
}
