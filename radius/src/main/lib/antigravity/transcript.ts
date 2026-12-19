import { AcpTranscript } from '@main/lib/acp/transcript.ts'
import type { RuntimeAgentTurnStartInput } from '@main/lib/agent-runtime/extensions/types.ts'

export class AntigravityTranscript extends AcpTranscript {
  constructor(input: RuntimeAgentTurnStartInput, runId: string) {
    super(input, runId, { provider: 'antigravity', label: 'Antigravity' })
  }
}
