import { hostname } from 'node:os'
import type {
  AmikaPrincipalTokenResponse,
  CloudAgentProvider,
  CloudAgentPublicJwk,
  CloudAgentSessionRecord,
  CloudAgentsControlRequest,
  CloudAgentsStatusResponse,
  CloudEnvironmentBindVmRequest,
  CloudEnvironmentManifest,
  CloudEnvironmentMaterializedBundle,
  CloudEnvironmentSummary,
  CloudEnvironmentUpsertRequest,
  CloudMemorySyncRequest,
  CloudMemorySyncResponse,
  CloudPeerMessageRecord,
  CloudPeerMessageSendRequest,
  CloudSessionUpsertRequest,
  CloudTranscriptAppendRequest,
  CloudTranscriptAppendResponse,
  CloudTranscriptFetchResponse,
  CloudVmIdentityTier,
  ProxyTokenResponse,
  PutClaudeCredentialInput,
  PutCodexCredentialInput,
} from '@inspector/contracts/cloud-agents'
import {
  parseCloudAgentSessionRecord,
  parseCloudAgentSessionRecords,
  parseCloudMemorySyncResponse,
} from '@inspector/contracts/cloud-agents'
import { createPopAssertion, getOrCreatePopKey, type PopKeyStorage, type StoredPopKeyRecord } from './device-pop.ts'

/**
 * Typed HTTP client for the Radius GCP Cloud Agents Control Plane.
 *
 * - User calls carry a Radius WorkOS access token + Secure Enclave/Keychain
 *   Device PoP signature (`x-radius-pop`, `x-radius-device-id`).
 * - Unattended Amika Mac calls exchange a Machine PoP signature for a
 *   short-lived, revocable Egress Gateway token (never raw provider secrets).
 */
export interface CloudAgentsClientOptions {
  baseUrl: string
  getWorkOSAccessToken?: () => Promise<string | null>
  /** Optional interactive step-up sign-in hook invoked when the server returns `step_up_auth_required`. */
  onStepUpAuthRequired?: (signal?: AbortSignal) => Promise<boolean>
  deviceKeyStorage?: PopKeyStorage
  deviceLabel?: string
  fetchImpl?: typeof fetch
  now?: () => number
}

export class CloudAgentsClientError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`Cloud Agents request failed (${status}: ${code})`)
    this.name = 'CloudAgentsClientError'
  }
}

export { DEFAULT_CLOUD_AGENTS_URL, amikaControlPlaneUrl, cloudAgentsBaseUrl } from './configuration'

export function createCloudAgentsClient(options: CloudAgentsClientOptions) {
  const baseUrl = options.baseUrl.replace(/\/$/, '')
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? Date.now
  let ensuredDeviceKey: StoredPopKeyRecord | null = null

  async function postControl(
    request: CloudAgentsControlRequest,
    popRecord: StoredPopKeyRecord | null,
    signal?: AbortSignal,
  ): Promise<CloudAgentsStatusResponse> {
    if (signal?.aborted) {
      const abortErr = new Error('The operation was aborted.')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    const token = await options.getWorkOSAccessToken?.()
    if (signal?.aborted) {
      const abortErr = new Error('The operation was aborted.')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
    const path = '/v1/control'
    const rawBody = JSON.stringify(request)
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    }
    if (popRecord) {
      headers['x-radius-device-id'] = popRecord.subjectId
      headers['x-radius-pop'] = createPopAssertion({
        record: popRecord,
        audience: 'radius-control-plane',
        method: 'POST',
        path,
        rawBody,
        nowMs: now(),
      })
    }
    const isVmLifecycleMutation =
      request.action === 'create-vm'
      || request.action === 'wake-vm'
      || request.action === 'stop-vm'
      || request.action === 'delete-vm'
    const timeoutSignal = AbortSignal.timeout(isVmLifecycleMutation ? 180_000 : 15_000)
    const fetchSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: rawBody,
      signal: fetchSignal,
    })
    const body = (await response.json().catch(() => ({}))) as { error?: string } & Partial<CloudAgentsStatusResponse>
    if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'request_failed')
    return body as CloudAgentsStatusResponse
  }

  /** Ensures this primary Mac has a registered Device PoP key before mutating credentials or VMs. */
  async function ensureDeviceKeyRegistered(signal?: AbortSignal): Promise<StoredPopKeyRecord> {
    if (ensuredDeviceKey) return ensuredDeviceKey
    const { record } = await getOrCreatePopKey({
      kind: 'device',
      storage: options.deviceKeyStorage,
    })
    const label = (options.deviceLabel ?? hostname() ?? 'Radius Mac').slice(0, 64)
    const registerReq: CloudAgentsControlRequest = {
      version: 1,
      action: 'register-device-key',
      deviceId: record.subjectId,
      label,
      publicKey: record.publicJwk,
    }
    try {
      // Always attach Device PoP (proves key possession on first bootstrap AND satisfies
      // existing-device PoP verification on subsequent sessions).
      await postControl(registerReq, record, signal)
    } catch (error) {
      if (
        !signal?.aborted
        && error instanceof CloudAgentsClientError
        && error.code === 'step_up_auth_required'
        && options.onStepUpAuthRequired
      ) {
        const refreshed = await options.onStepUpAuthRequired(signal)
        if (refreshed && !signal?.aborted) {
          await postControl(registerReq, record, signal)
          ensuredDeviceKey = record
          return record
        }
      }
      throw error
    }
    ensuredDeviceKey = record
    return record
  }

  return {
    async status(callOptions: { signal?: AbortSignal } = {}): Promise<CloudAgentsStatusResponse> {
      return await postControl({ version: 1, action: 'status' }, null, callOptions.signal)
    },

    async putClaudeCredential(
      input: Omit<PutClaudeCredentialInput, 'provider' | 'credentialKind' | 'scope'>,
      callOptions: { signal?: AbortSignal } = {},
    ): Promise<CloudAgentsStatusResponse> {
      const device = await ensureDeviceKeyRegistered(callOptions.signal)
      return await postControl(
        {
          version: 1,
          action: 'put-credential',
          provider: 'claude',
          credentialKind: 'claude_setup_token',
          scope: 'user:inference',
          ...input,
        },
        device,
        callOptions.signal,
      )
    },

    async putCodexCredential(
      input: Omit<PutCodexCredentialInput, 'provider' | 'credentialKind'>,
      callOptions: { signal?: AbortSignal } = {},
    ): Promise<CloudAgentsStatusResponse> {
      const device = await ensureDeviceKeyRegistered(callOptions.signal)
      return await postControl(
        {
          version: 1,
          action: 'put-credential',
          provider: 'codex',
          credentialKind: 'codex_oauth',
          ...input,
        },
        device,
        callOptions.signal,
      )
    },

    async deleteCredential(provider: CloudAgentProvider): Promise<CloudAgentsStatusResponse> {
      const device = await ensureDeviceKeyRegistered()
      return await postControl({ version: 1, action: 'delete-credential', provider }, device)
    },

    async enrollAmikaMachine(machineId: string, name: string, publicKey: CloudAgentPublicJwk): Promise<CloudAgentsStatusResponse> {
      const device = await ensureDeviceKeyRegistered()
      return await postControl({ version: 1, action: 'enroll-machine', machineId, name, publicKey }, device)
    },

    async revokeAmikaMachine(machineId: string): Promise<CloudAgentsStatusResponse> {
      const device = await ensureDeviceKeyRegistered()
      return await postControl({ version: 1, action: 'revoke-machine', machineId }, device)
    },

    async createCloudVm(input: {
      name: string
      identityTier: CloudVmIdentityTier
      subsetGrants?: string[]
      idleStopMs?: number
      maxLifetimeMs?: number
    }): Promise<CloudAgentsStatusResponse> {
      const device = await ensureDeviceKeyRegistered()
      return await postControl({ version: 1, action: 'create-vm', ...input }, device)
    },

    async wakeCloudVm(vmId: string): Promise<CloudAgentsStatusResponse> {
      return await postControl({ version: 1, action: 'wake-vm', vmId }, null)
    },

    async stopCloudVm(vmId: string): Promise<CloudAgentsStatusResponse> {
      return await postControl({ version: 1, action: 'stop-vm', vmId }, null)
    },

    async deleteCloudVm(vmId: string): Promise<CloudAgentsStatusResponse> {
      const device = await ensureDeviceKeyRegistered()
      return await postControl({ version: 1, action: 'delete-vm', vmId }, device)
    },

    async updateCloudVmTier(vmId: string, identityTier: CloudVmIdentityTier, subsetGrants?: string[]): Promise<CloudAgentsStatusResponse> {
      const device = await ensureDeviceKeyRegistered()
      return await postControl(
        { version: 1, action: 'update-vm-tier', vmId, identityTier, ...(subsetGrants ? { subsetGrants } : {}) },
        device,
      )
    },

    async syncMemory(request: CloudMemorySyncRequest): Promise<CloudMemorySyncResponse> {
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const response = await fetchImpl(`${baseUrl}/v1/sync/memory`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(20_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string } & Record<string, unknown>
      if (!response.ok) throw new CloudAgentsClientError(response.status, typeof body.error === 'string' ? body.error : 'memory_sync_failed')
      return parseCloudMemorySyncResponse(body)
    },

    async upsertSession(request: CloudSessionUpsertRequest): Promise<CloudAgentSessionRecord> {
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const response = await fetchImpl(`${baseUrl}/v1/sync/sessions/upsert`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(15_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string; session?: unknown }
      if (!response.ok || !body.session) throw new CloudAgentsClientError(response.status, body.error ?? 'session_upsert_failed')
      return parseCloudAgentSessionRecord(body.session)
    },

    async listSessions(query: { projectKey?: string; sinceMs?: number; limit?: number } = {}): Promise<CloudAgentSessionRecord[]> {
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const params = new URLSearchParams()
      if (query.projectKey) params.set('projectKey', query.projectKey)
      if (query.sinceMs !== undefined) params.set('sinceMs', String(query.sinceMs))
      if (query.limit !== undefined) params.set('limit', String(query.limit))
      const qs = params.toString()
      const response = await fetchImpl(`${baseUrl}/v1/sync/sessions${qs ? `?${qs}` : ''}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string; sessions?: unknown }
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'sessions_list_failed')
      return body.sessions === undefined ? [] : parseCloudAgentSessionRecords(body.sessions)
    },

    async appendTranscriptChunk(request: CloudTranscriptAppendRequest): Promise<CloudTranscriptAppendResponse> {
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const response = await fetchImpl(`${baseUrl}/v1/sync/transcripts/append`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(30_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string } & Partial<CloudTranscriptAppendResponse>
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'transcript_append_failed')
      return body as CloudTranscriptAppendResponse
    },

    async fetchTranscriptChunks(query: { sessionId: string; afterByte?: number }): Promise<CloudTranscriptFetchResponse> {
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const params = new URLSearchParams({ sessionId: query.sessionId })
      if (query.afterByte !== undefined) params.set('afterByte', String(query.afterByte))
      const response = await fetchImpl(`${baseUrl}/v1/sync/transcripts?${params.toString()}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string } & Partial<CloudTranscriptFetchResponse>
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'transcript_fetch_failed')
      return body as CloudTranscriptFetchResponse
    },

    async sendPeerMessage(request: CloudPeerMessageSendRequest): Promise<CloudPeerMessageRecord> {
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const response = await fetchImpl(`${baseUrl}/v1/sync/peer-messages/send`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(15_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string; message?: CloudPeerMessageRecord }
      if (!response.ok || !body.message) throw new CloudAgentsClientError(response.status, body.error ?? 'peer_message_send_failed')
      return body.message
    },

    async listPendingPeerMessages(sessionId: string): Promise<CloudPeerMessageRecord[]> {
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const response = await fetchImpl(`${baseUrl}/v1/sync/peer-messages/pending?sessionId=${encodeURIComponent(sessionId)}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string; messages?: CloudPeerMessageRecord[] }
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'peer_messages_pending_failed')
      return Array.isArray(body.messages) ? body.messages : []
    },

    async ackPeerMessage(msgId: string): Promise<boolean> {
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const response = await fetchImpl(`${baseUrl}/v1/sync/peer-messages/ack`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ msgId }),
        signal: AbortSignal.timeout(10_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string; delivered?: boolean }
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'peer_message_ack_failed')
      return body.delivered === true
    },

    async listEnvironments(projectKey?: string): Promise<CloudEnvironmentSummary[]> {
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const qs = projectKey ? `?projectKey=${encodeURIComponent(projectKey)}` : ''
      const response = await fetchImpl(`${baseUrl}/v1/environments${qs}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string; environments?: CloudEnvironmentSummary[] }
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'environments_list_failed')
      return Array.isArray(body.environments) ? body.environments : []
    },

    async getEnvironmentManifest(projectKey: string, name = 'default'): Promise<CloudEnvironmentManifest | null> {
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const params = new URLSearchParams({ projectKey, name })
      const response = await fetchImpl(`${baseUrl}/v1/environments/manifest?${params.toString()}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      })
      if (response.status === 404) return null
      const body = (await response.json().catch(() => ({}))) as { error?: string } & Partial<CloudEnvironmentManifest>
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'environment_manifest_failed')
      return body as CloudEnvironmentManifest
    },

    async upsertEnvironment(request: CloudEnvironmentUpsertRequest): Promise<CloudEnvironmentManifest> {
      const device = await ensureDeviceKeyRegistered()
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const path = '/v1/environments/upsert'
      const rawBody = JSON.stringify(request)
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-radius-device-id': device.subjectId,
          'x-radius-pop': createPopAssertion({
            record: device,
            audience: 'radius-control-plane',
            method: 'POST',
            path,
            rawBody,
            nowMs: now(),
          }),
        },
        body: rawBody,
        signal: AbortSignal.timeout(20_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string } & Partial<CloudEnvironmentManifest>
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'environment_upsert_failed')
      return body as CloudEnvironmentManifest
    },

    async deleteEnvironment(environmentId: string): Promise<boolean> {
      const device = await ensureDeviceKeyRegistered()
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const path = '/v1/environments/delete'
      const rawBody = JSON.stringify({ version: 1, environmentId })
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-radius-device-id': device.subjectId,
          'x-radius-pop': createPopAssertion({
            record: device,
            audience: 'radius-control-plane',
            method: 'POST',
            path,
            rawBody,
            nowMs: now(),
          }),
        },
        body: rawBody,
        signal: AbortSignal.timeout(15_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string; deleted?: boolean }
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'environment_delete_failed')
      return body.deleted === true
    },

    async bindVmEnvironment(request: CloudEnvironmentBindVmRequest): Promise<{ vmId: string; environmentId: string | null }> {
      const device = await ensureDeviceKeyRegistered()
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const path = '/v1/environments/bind-vm'
      const rawBody = JSON.stringify(request)
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-radius-device-id': device.subjectId,
          'x-radius-pop': createPopAssertion({
            record: device,
            audience: 'radius-control-plane',
            method: 'POST',
            path,
            rawBody,
            nowMs: now(),
          }),
        },
        body: rawBody,
        signal: AbortSignal.timeout(15_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string; vmId?: string; environmentId?: string | null }
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'environment_bind_failed')
      return { vmId: body.vmId ?? request.vmId, environmentId: body.environmentId ?? null }
    },

    async materializeVmEnvironment(vmId: string): Promise<CloudEnvironmentMaterializedBundle | null> {
      const device = await ensureDeviceKeyRegistered()
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const pathWithQuery = `/v1/environments/materialize?vmId=${encodeURIComponent(vmId)}`
      const response = await fetchImpl(`${baseUrl}${pathWithQuery}`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          'x-radius-device-id': device.subjectId,
          'x-radius-pop': createPopAssertion({
            record: device,
            audience: 'radius-control-plane',
            method: 'GET',
            path: pathWithQuery,
            rawBody: '',
            nowMs: now(),
          }),
        },
        signal: AbortSignal.timeout(15_000),
      })
      if (response.status === 404) return null
      const body = (await response.json().catch(() => ({}))) as { error?: string } & Partial<CloudEnvironmentMaterializedBundle>
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'environment_materialize_failed')
      return body as CloudEnvironmentMaterializedBundle
    },

    /**
     * Called by an enrolled unattended Amika Mac (no user WorkOS token required)
     * to exchange its Ed25519 PoP signature for a short-lived Egress Gateway token.
     */
    /**
     * A short-lived Amika token for the signed-in person's own Macs, so reaching
     * them needs no Amika account. Needs only the Radius sign-in, so it works
     * on a Mac whose device key is not trusted yet.
     */
    async mintAmikaPrincipalToken(signal?: AbortSignal): Promise<AmikaPrincipalTokenResponse> {
      const token = await options.getWorkOSAccessToken?.()
      if (!token) throw new CloudAgentsClientError(401, 'workos_token_missing')
      const path = '/v1/amika/principal-tokens'
      const rawBody = JSON.stringify({ version: 1 })
      const timeoutSignal = AbortSignal.timeout(20_000)
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: rawBody,
        signal: signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal,
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string } & Partial<AmikaPrincipalTokenResponse>
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'amika_token_failed')
      if (typeof body.token !== 'string' || !body.token || typeof body.expiresAt !== 'number') {
        throw new CloudAgentsClientError(502, 'amika_token_invalid')
      }
      return body as AmikaPrincipalTokenResponse
    },

    async exchangeAmikaMachineProxyToken(
      machineKey: StoredPopKeyRecord,
      providers: CloudAgentProvider[] = ['claude', 'codex'],
    ): Promise<ProxyTokenResponse> {
      const path = '/v1/proxy-tokens/exchange'
      const rawBody = JSON.stringify({ version: 1, machineId: machineKey.subjectId, providers })
      const pop = createPopAssertion({
        record: machineKey,
        audience: 'radius-proxy-exchange',
        method: 'POST',
        path,
        rawBody,
        nowMs: now(),
      })
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-radius-pop': pop },
        body: rawBody,
        signal: AbortSignal.timeout(15_000),
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string } & Partial<ProxyTokenResponse>
      if (!response.ok) throw new CloudAgentsClientError(response.status, body.error ?? 'exchange_failed')
      return body as ProxyTokenResponse
    },
  }
}

export type CloudAgentsClient = ReturnType<typeof createCloudAgentsClient>
