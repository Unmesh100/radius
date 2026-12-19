import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { InitializeResponse } from '@agentclientprotocol/sdk'
import { AcpSession, type AcpSpawn } from '@main/lib/acp/session.ts'
import type { AntigravityBrowserMcp } from './browser-mcp.ts'

export type AntigravitySpawn = AcpSpawn

export function antigravitySupportsSteering(initialized: InitializeResponse): boolean {
  const version = /^(?:v|agy_acp_server_)?(\d+)\.(\d+)\./.exec(initialized.agentInfo?.version ?? '')
  const major = Number(version?.[1])
  return major > 1 || (major === 1 && Number(version?.[2]) >= 5)
}

export function antigravitySupportsHttpMcp(initialized: InitializeResponse): boolean {
  return initialized.agentCapabilities?.mcpCapabilities?.http !== false
}

export class AntigravitySession extends AcpSession {
  constructor(
    child: ChildProcessWithoutNullStreams,
    browserMcp: AntigravityBrowserMcp,
    environmentKey: string,
    onClose: () => void,
  ) {
    super(child, {
      provider: 'antigravity',
      label: 'Antigravity',
      browserMcp,
      environmentKey,
      supportsSteering: antigravitySupportsSteering,
      supportsHttpMcp: antigravitySupportsHttpMcp,
      allowUnadvertisedLoadSession: true,
      recoverStaleSession: false,
      onClose,
    })
  }
}
