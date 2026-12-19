import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  acpCatalogFromModels,
  discoverAcpModels,
  type AcpSessionCatalog,
} from '@main/lib/acp/model-catalog.ts'
import type { AgentHarnessRuntimeProviderModelCatalog } from '@shared/agent-runtime/harness-model-catalog.ts'

export type AntigravitySessionCatalog = AcpSessionCatalog

export { acpCatalogFromModels as antigravityCatalogFromModels }

export function discoverAntigravityModels(
  catalog: AgentHarnessRuntimeProviderModelCatalog,
  cwd: string,
  spawn: (signal: AbortSignal) => Promise<ChildProcessWithoutNullStreams>,
): Promise<AgentHarnessRuntimeProviderModelCatalog> {
  return discoverAcpModels(catalog, cwd, spawn, { label: 'Antigravity' })
}
