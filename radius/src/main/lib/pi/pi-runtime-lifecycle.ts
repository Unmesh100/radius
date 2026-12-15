import { forgetProvidedTabContext } from '@main/lib/content-fetch/provided-tab-context'
import { radiusAgentHostManager } from '@main/lib/agent-runtime/host/agent-host-manager'
export { hasActivePiRuns } from './pi-run-state'

export function resetIdlePiSessions(): void {
  radiusAgentHostManager.resetIdlePiSessions()
  forgetProvidedTabContext()
}
