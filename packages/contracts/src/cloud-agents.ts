/**
 * Unified wire contracts for Radius Cloud Agents:
 * - GCP Credential Control Plane (Claude setup-token + Codex OAuth with server-owned refresh)
 * - External Credential-Injecting Egress Gateway (short-lived revocable proxy tokens)
 * - Device & Unattended Amika Machine Proof-of-Possession (asymmetric JWK, no static rmk_ secrets)
 * - Multi-VM Cloud macOS (xnulinux) lifecycle + Scoped VM Tokens (Tier 0/1/2)
 * - Option B Cloud Relay + WebRTC signaling protocol
 *
 * Security invariants enforced by these contracts:
 * 1. No response ever returns a raw provider credential (Claude setup-token or Codex refresh token).
 * 2. Cloud VMs never receive raw WorkOS tokens — only KMS-signed Scoped VM Tokens.
 * 3. Control-plane actions are strictly forbidden for all Scoped VM Tokens regardless of tier.
 */

export const CLOUD_AGENTS_API_VERSION = 1

export type CloudAgentProvider = 'claude' | 'codex'
export const CLOUD_AGENT_PROVIDERS: readonly CloudAgentProvider[] = ['claude', 'codex']

export type CloudAgentCredentialKind = 'claude_setup_token' | 'codex_oauth'

export type CloudVmIdentityTier = 'agent_only' | 'subset' | 'full'
export const CLOUD_VM_IDENTITY_TIERS: readonly CloudVmIdentityTier[] = ['agent_only', 'subset', 'full']

export type CloudVmState = 'creating' | 'creating_failed' | 'starting' | 'running' | 'stopping' | 'stopped' | 'deleting' | 'pruned'

/** Capabilities that may be granted to an in-VM Radius Scoped VM Token. */
export type CloudVmScope =
  | 'vm:onboarding_bypass'
  | 'egress:claude'
  | 'egress:codex'
  | 'relay:session'
  | 'identity:subset_read'
  | 'identity:full_data'

/** Control-plane actions that are ALWAYS forbidden for any Scoped VM Token. */
export const CLOUD_VM_FORBIDDEN_CONTROL_ACTIONS = [
  'register-device-key',
  'revoke-device-key',
  'put-credential',
  'delete-credential',
  'enroll-machine',
  'revoke-machine',
  'create-vm',
  'delete-vm',
  'update-vm-tier',
] as const

export const CLOUD_AGENTS_DEFAULT_MAX_VMS_PER_ACCOUNT = 5
export const CLOUD_AGENTS_DEFAULT_MAX_MACHINES_PER_ACCOUNT = 32
export const CLOUD_AGENTS_MAX_CLAUDE_LIFETIME_MS = 400 * 24 * 60 * 60 * 1000
export const CLOUD_AGENTS_PROXY_TOKEN_TTL_MS = 15 * 60 * 1000
export const CLOUD_AGENTS_VM_TOKEN_TTL_MS = 15 * 60 * 1000
export const CLOUD_AGENTS_DEFAULT_VM_IDLE_STOP_MS = 45 * 60 * 1000
export const CLOUD_AGENTS_DEFAULT_VM_MAX_LIFETIME_MS = 21 * 24 * 60 * 60 * 1000

/** Minimal public JWK shape accepted for ES256 (P-256) or EdDSA (Ed25519) keys. */
export type CloudAgentPublicJwk =
  | { kty: 'EC'; crv: 'P-256'; x: string; y: string; alg?: 'ES256'; use?: 'sig'; kid?: string }
  | { kty: 'OKP'; crv: 'Ed25519'; x: string; alg?: 'EdDSA'; use?: 'sig'; kid?: string }

export type RegisteredDeviceKey = {
  deviceId: string
  label: string
  keyThumbprint: string
  createdAt: number
  lastUsedAt: number | null
  revokedAt: number | null
}

export type EnrolledAmikaMachine = {
  machineId: string
  name: string
  keyThumbprint: string
  createdAt: number
  lastUsedAt: number | null
  revokedAt: number | null
}

export type ProviderCredentialStatus = {
  provider: CloudAgentProvider
  credentialKind: CloudAgentCredentialKind
  state: 'active' | 'expiring' | 'expired'
  scope: string
  expiresAt: number
  accountEmail: string | null
  providerAccountId: string | null
  chatgptPlanType: string | null
  version: number
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
}

export type CloudVmRecord = {
  id: string
  name: string
  identityTier: CloudVmIdentityTier
  grantedScopes: CloudVmScope[]
  state: CloudVmState
  gceZone: string
  createdAt: number
  lastActiveAt: number
  idleStopMs: number
  maxLifetimeAt: number
  destroyedAt: number | null
}

export type CloudAgentAuditEvent = {
  /** Monotonic server-assigned audit sequence ID when available. */
  id?: number
  at: number
  kind:
    | 'device.registered'
    | 'device.revoked'
    | 'credential.stored'
    | 'credential.deleted'
    | 'credential.refreshed'
    | 'machine.enrolled'
    | 'machine.revoked'
    | 'vm.created'
    | 'vm.started'
    | 'vm.stopped'
    | 'vm.pruned'
    | 'vm.tier_updated'
    | 'proxy_token.issued'
    | 'proxy_token.revoked'
    | 'workos.session_revoked'
    | 'workos.user_deleted'
  actorType: 'user' | 'machine' | 'vm' | 'system' | 'webhook'
  actorId: string | null
  provider: CloudAgentProvider | null
  sourceIp: string | null
  workosSid: string | null
}

export type PutClaudeCredentialInput = {
  provider: 'claude'
  credentialKind: 'claude_setup_token'
  accessToken: string
  scope: 'user:inference'
  expiresAt: number
  accountEmail?: string
  /** When true, inserts only if the account has no unexpired Claude credential yet (atomic backfill). */
  ifMissing?: boolean
  /** Highest audit event ID observed when checking `status()` before an `ifMissing` backfill. */
  expectedAuditId?: number
  /** Local sign-in timestamp (ms since epoch) of the Keychain token being backfilled; must be newer than any cloud sign-out. */
  localSavedAt?: number
}

export type PutCodexCredentialInput = {
  provider: 'codex'
  credentialKind: 'codex_oauth'
  accessToken: string
  refreshToken: string
  chatgptAccountId: string
  chatgptPlanType?: string | null
  expiresAt: number
  accountEmail?: string
}

export type PutProviderCredentialInput = PutClaudeCredentialInput | PutCodexCredentialInput

export type CloudAgentsControlRequest =
  | { version: 1; action: 'status' }
  | {
      version: 1
      action: 'register-device-key'
      deviceId: string
      label: string
      publicKey: CloudAgentPublicJwk
    }
  | { version: 1; action: 'revoke-device-key'; deviceId: string }
  | ({ version: 1; action: 'put-credential' } & PutProviderCredentialInput)
  | { version: 1; action: 'delete-credential'; provider: CloudAgentProvider }
  | {
      version: 1
      action: 'enroll-machine'
      machineId: string
      name: string
      publicKey: CloudAgentPublicJwk
    }
  | { version: 1; action: 'revoke-machine'; machineId: string }
  | {
      version: 1
      action: 'create-vm'
      name: string
      identityTier: CloudVmIdentityTier
      /** Optional explicit subset slices (e.g. workspace ids) for `subset` tier. */
      subsetGrants?: string[]
      idleStopMs?: number
      maxLifetimeMs?: number
    }
  | { version: 1; action: 'wake-vm'; vmId: string }
  | { version: 1; action: 'stop-vm'; vmId: string }
  | { version: 1; action: 'delete-vm'; vmId: string }
  | {
      version: 1
      action: 'update-vm-tier'
      vmId: string
      identityTier: CloudVmIdentityTier
      subsetGrants?: string[]
    }

export type CloudAgentsStatusResponse = {
  version: 1
  /** True when the authenticated user is allowed to use Cloud Macs; false when gated out pre-GA. */
  enabled?: boolean
  egressBaseUrl: string
  relayWsUrl: string
  devices: RegisteredDeviceKey[]
  machines: EnrolledAmikaMachine[]
  credentials: ProviderCredentialStatus[]
  vms: CloudVmRecord[]
  audit: CloudAgentAuditEvent[]
  /** Present on `create-vm` / `wake-vm` when returning the affected VM. */
  vm?: CloudVmRecord
  /** Exact monotonic state_version claimed by `stop-vm` / `delete-vm` (internal disconnect scoping). */
  stoppedStateVersion?: number
}

/**
 * Sent by an enrolled unattended Amika Mac to exchange a signed PoP assertion
 * for a short-lived, revocable GCP Egress Gateway token.
 */
export type ProxyTokenExchangeRequest = {
  version: 1
  machineId: string
  providers: CloudAgentProvider[]
}

export type ProxyTokenResponse = {
  version: 1
  proxyToken: string
  jti: string
  expiresAt: number
  egressBaseUrl: string
  providers: CloudAgentProvider[]
}

/**
 * Sent by a signed-in Radius desktop to obtain a short-lived Amika principal
 * token scoped to that user's own Amika end-user (their other Macs).
 * Requires a WorkOS Radius JWT with a live session.
 */
export type AmikaPrincipalTokenRequest = {
  version: 1
}

export type AmikaPrincipalTokenResponse = {
  version: 1
  /** Amika principal token (`amk_pt_v1_...`); pass to the `amika` CLI as `AMIKA_API_KEY`. */
  token: string
  tokenId: string
  /** Epoch milliseconds. */
  expiresAt: number
}

/** Claims embedded in a GCP KMS-signed Scoped VM Token (ES256 JWT). */
export type ScopedVmTokenClaims = {
  iss: string
  aud: 'radius-vm-runtime'
  sub: string
  jti: string
  vm_id: string
  tier: CloudVmIdentityTier
  scopes: CloudVmScope[]
  subset_grants?: string[]
  iat: number
  exp: number
}

/** Claims embedded in a GCP KMS-signed Egress Proxy Token (ES256 JWT). */
export type EgressProxyTokenClaims = {
  iss: string
  aud: 'radius-egress-gateway'
  sub: string
  jti: string
  subject_type: 'cloud_vm' | 'amika_machine'
  subject_id: string
  providers: CloudAgentProvider[]
  iat: number
  exp: number
}

/**
 * Option B Cloud Relay + WebRTC signaling wire envelope.
 * Used between `radius-vm-agent` <-> GCP Cloud Relay <-> Radius clients.
 */
export type RelayEnvelope =
  | {
      type: 'agent.hello'
      vmId: string
      agentVersion: string
      xnuGuestIp: string
      streamPort: number
    }
  | {
      type: 'agent.tokens'
      vmId: string
      scopedVmToken: string
      scopedVmTokenExpiresAt: number
      proxyToken: string
      proxyTokenExpiresAt: number
      egressBaseUrl: string
    }
  | {
      type: 'agent.revoke_tokens'
      vmId: string
      reason: string
    }
  | {
      type: 'rpc.request'
      requestId: string
      vmId: string
      method: 'exec' | 'spawn' | 'stdin' | 'kill' | 'health' | 'launch_radius'
      payload: Record<string, unknown>
    }
  | {
      type: 'rpc.response'
      requestId: string
      vmId: string
      ok: boolean
      result?: unknown
      error?: string
    }
  | {
      type: 'stream.chunk'
      requestId: string
      vmId: string
      stream: 'stdout' | 'stderr' | 'exit'
      data: string
      encoding?: 'utf8' | 'base64'
      exitCode?: number | null
    }
  | {
      type: 'webrtc.offer'
      sessionId: string
      vmId: string
      sdp: string
      iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }>
    }
  | {
      type: 'webrtc.answer'
      sessionId: string
      vmId: string
      sdp: string
    }
  | {
      type: 'webrtc.ice'
      sessionId: string
      vmId: string
      candidate: Record<string, unknown>
    }
  | { type: 'vm.ping'; at: number }
  | { type: 'vm.pong'; at: number }
  // Unified cross-machine peer presence, durable messaging, memory invalidation, and VM-agent sync RPCs
  | {
      type: 'peer.presence.announce'
      machineId: string
      machineName: string
      sessions: CloudPeerPresence[]
    }
  | {
      type: 'peer.presence.snapshot'
      peers: CloudPeerPresence[]
    }
  | {
      type: 'peer.message.send'
      clientMsgId: string
      fromSessionId: string
      fromName: string
      toSessionId: string
      toName: string
      body: string
    }
  | {
      type: 'peer.message.deliver'
      message: CloudPeerMessageRecord
    }
  | {
      type: 'peer.message.ack'
      msgId: string
      clientMsgId?: string
      status: 'delivered' | 'queued' | 'failed'
      error?: string
    }
  | {
      type: 'memory.updated'
      projectKey: string
      serverSeq: number
      sourceMachine: string
    }
  | {
      type: 'sync.rpc.request'
      requestId: string
      method: 'memory.sync' | 'sessions.upsert' | 'sessions.list' | 'transcript.append' | 'transcript.fetch' | 'peer_messages.pending' | 'peer_messages.ack'
      payload: Record<string, unknown>
    }
  | {
      type: 'sync.rpc.response'
      requestId: string
      ok: boolean
      result?: unknown
      error?: string
    }

export type CloudMemoryEntry = {
  projectKey: string
  slug: string
  title: string
  description: string
  body: string
  rowVersion: number
  syncSeq: number
  sourceMachine: string
  updatedAt: number
  deletedAt: number | null
}

export type CloudMemorySyncMutation = {
  slug: string
  title: string
  description: string
  body: string
  baseVersion: number
  deleted?: boolean
}

export type CloudMemorySyncRequest = {
  version: 1
  projectKey: string
  sourceMachine: string
  sinceSeq: number
  mutations: CloudMemorySyncMutation[]
}

export type CloudMemorySyncConflict = {
  slug: string
  serverEntry: CloudMemoryEntry
}

export type CloudMemorySyncResponse = {
  version: 1
  projectKey: string
  serverSeq: number
  entries: CloudMemoryEntry[]
  conflicts: CloudMemorySyncConflict[]
}

export type CloudAgentSessionStatus = 'busy' | 'idle' | 'stopped' | 'completed'

export type CloudAgentSessionRecord = {
  sessionId: string
  projectKey: string
  machineId: string
  machineName: string
  slugName: string
  cwd: string
  status: CloudAgentSessionStatus
  lastTurnSummary: string | null
  byteOffset: number
  updatedAt: number
}

export type CloudSessionUpsertRequest = {
  version: 1
  sessionId: string
  projectKey: string
  machineId: string
  machineName: string
  slugName: string
  cwd: string
  status: CloudAgentSessionStatus
  lastTurnSummary?: string | null
}

export type CloudTranscriptAppendRequest = {
  version: 1
  sessionId: string
  projectKey: string
  machineId: string
  machineName: string
  slugName: string
  cwd: string
  status?: CloudAgentSessionStatus
  lastTurnSummary?: string | null
  byteStart: number
  chunkUtf8: string
}

export type CloudTranscriptAppendResponse = {
  version: 1
  sessionId: string
  seq: number
  byteOffset: number
}

export type CloudTranscriptChunkRecord = {
  seq: number
  byteStart: number
  byteEnd: number
  chunkUtf8: string
}

export type CloudTranscriptFetchResponse = {
  version: 1
  sessionId: string
  byteOffset: number
  chunks: CloudTranscriptChunkRecord[]
}

export type CloudPeerPresence = {
  sessionId: string
  machineId: string
  machineName: string
  slugName: string
  peerName: string
  projectKey: string
  cwd: string
  status: 'busy' | 'idle'
  updatedAt: number
}

export type CloudPeerMessageRecord = {
  id: string
  fromSessionId: string
  fromName: string
  toSessionId: string
  toName: string
  body: string
  status: 'queued' | 'delivered' | 'expired'
  createdAt: number
  deliveredAt: number | null
}

export type CloudPeerMessageSendRequest = {
  version: 1
  fromSessionId: string
  fromName: string
  toSessionId: string
  toName: string
  body: string
}

export function scopesForVmIdentityTier(tier: CloudVmIdentityTier): CloudVmScope[] {
  const base: CloudVmScope[] = ['vm:onboarding_bypass', 'egress:claude', 'egress:codex', 'relay:session']
  if (tier === 'subset') return [...base, 'identity:subset_read']
  if (tier === 'full') return [...base, 'identity:subset_read', 'identity:full_data']
  return base
}

export const isCloudAgentMachineId = (value: unknown): value is string =>
  typeof value === 'string' && /^m_[0-9a-f]{32}$/.test(value)

export const isCloudAgentDeviceId = (value: unknown): value is string =>
  typeof value === 'string' && /^d_[0-9a-f]{32}$/.test(value)

export const isCloudVmId = (value: unknown): value is string =>
  typeof value === 'string' && /^vm_[0-9a-f]{24,32}$/.test(value)

export const isSafeDisplayName = (value: unknown): value is string =>
  // eslint-disable-next-line no-control-regex
  typeof value === 'string' && value.trim().length > 0 && value.length <= 64 && !/[\u0000-\u001f\u007f]/.test(value)

export const isCloudAgentProvider = (value: unknown): value is CloudAgentProvider =>
  typeof value === 'string' && (CLOUD_AGENT_PROVIDERS as readonly string[]).includes(value)

export const isCloudVmIdentityTier = (value: unknown): value is CloudVmIdentityTier =>
  typeof value === 'string' && (CLOUD_VM_IDENTITY_TIERS as readonly string[]).includes(value)

export const isClaudeSetupToken = (value: unknown): value is string =>
  typeof value === 'string' && /^sk-ant-oat\d{2}-[A-Za-z0-9_-]{32,480}$/.test(value)

export const isNonEmptyToken = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length >= 16 && value.length <= 8192 && !/[\r\n]/.test(value)

export const isEmailLike = (value: unknown): value is string =>
  typeof value === 'string' && /^[^\s@]{1,64}@[^\s@]{1,190}$/.test(value)

const BASE64URL_RE = /^[A-Za-z0-9_-]{32,128}$/

export function parsePublicJwk(value: unknown): CloudAgentPublicJwk {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid public key')
  const jwk = value as Record<string, unknown>
  // Never accept a private key material parameter (`d`).
  if ('d' in jwk) throw new Error('Private key material is not allowed')
  if (jwk.kty === 'EC' && jwk.crv === 'P-256') {
    if (typeof jwk.x !== 'string' || !BASE64URL_RE.test(jwk.x)) throw new Error('Invalid EC public key x')
    if (typeof jwk.y !== 'string' || !BASE64URL_RE.test(jwk.y)) throw new Error('Invalid EC public key y')
    return {
      kty: 'EC',
      crv: 'P-256',
      x: jwk.x,
      y: jwk.y,
      alg: 'ES256',
      use: 'sig',
      ...(typeof jwk.kid === 'string' && jwk.kid.length <= 128 ? { kid: jwk.kid } : {}),
    }
  }
  if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519') {
    if (typeof jwk.x !== 'string' || !BASE64URL_RE.test(jwk.x)) throw new Error('Invalid Ed25519 public key x')
    return {
      kty: 'OKP',
      crv: 'Ed25519',
      x: jwk.x,
      alg: 'EdDSA',
      use: 'sig',
      ...(typeof jwk.kid === 'string' && jwk.kid.length <= 128 ? { kid: jwk.kid } : {}),
    }
  }
  throw new Error('Unsupported public key algorithm (must be EC P-256 or OKP Ed25519)')
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${label}`)
  return value as Record<string, unknown>
}

function assertOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw new Error(`Unexpected field in ${label}`)
  }
}

function parseSubsetGrants(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 32) throw new Error('Invalid subsetGrants')
  const cleaned: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !/^[A-Za-z0-9:._/-]{1,128}$/.test(item)) {
      throw new Error('Invalid subsetGrants entry')
    }
    cleaned.push(item)
  }
  return cleaned
}

export function parseCloudAgentsControlRequest(value: unknown): CloudAgentsControlRequest {
  const label = 'cloud agents control request'
  const req = asRecord(value, label)
  if (req.version !== CLOUD_AGENTS_API_VERSION) throw new Error(`Invalid ${label}`)

  switch (req.action) {
    case 'status':
      assertOnlyKeys(req, ['version', 'action'], label)
      return { version: 1, action: 'status' }

    case 'register-device-key':
      assertOnlyKeys(req, ['version', 'action', 'deviceId', 'label', 'publicKey'], label)
      if (!isCloudAgentDeviceId(req.deviceId)) throw new Error('Invalid deviceId')
      if (!isSafeDisplayName(req.label)) throw new Error('Invalid device label')
      return {
        version: 1,
        action: 'register-device-key',
        deviceId: req.deviceId,
        label: req.label.trim(),
        publicKey: parsePublicJwk(req.publicKey),
      }

    case 'revoke-device-key':
      assertOnlyKeys(req, ['version', 'action', 'deviceId'], label)
      if (!isCloudAgentDeviceId(req.deviceId)) throw new Error('Invalid deviceId')
      return { version: 1, action: 'revoke-device-key', deviceId: req.deviceId }

    case 'put-credential': {
      if (req.provider === 'claude') {
        assertOnlyKeys(
          req,
          ['version', 'action', 'provider', 'credentialKind', 'accessToken', 'scope', 'expiresAt', 'accountEmail', 'ifMissing', 'expectedAuditId', 'localSavedAt'],
          label,
        )
        if (req.credentialKind !== 'claude_setup_token') throw new Error('Invalid credentialKind')
        if (!isClaudeSetupToken(req.accessToken)) throw new Error('Invalid Claude token')
        if (req.scope !== 'user:inference') throw new Error('Invalid Claude scope')
        if (typeof req.expiresAt !== 'number' || !Number.isSafeInteger(req.expiresAt) || req.expiresAt <= 0) {
          throw new Error('Invalid expiresAt')
        }
        if (req.accountEmail !== undefined && !isEmailLike(req.accountEmail)) throw new Error('Invalid accountEmail')
        if (req.ifMissing !== undefined && typeof req.ifMissing !== 'boolean') throw new Error('Invalid ifMissing')
        if (
          req.expectedAuditId !== undefined
          && (typeof req.expectedAuditId !== 'number' || !Number.isSafeInteger(req.expectedAuditId) || req.expectedAuditId < 0)
        ) {
          throw new Error('Invalid expectedAuditId')
        }
        if (
          req.localSavedAt !== undefined
          && (typeof req.localSavedAt !== 'number' || !Number.isSafeInteger(req.localSavedAt) || req.localSavedAt < 0)
        ) {
          throw new Error('Invalid localSavedAt')
        }
        return {
          version: 1,
          action: 'put-credential',
          provider: 'claude',
          credentialKind: 'claude_setup_token',
          accessToken: req.accessToken,
          scope: 'user:inference',
          expiresAt: req.expiresAt,
          ...(typeof req.accountEmail === 'string' ? { accountEmail: req.accountEmail.toLowerCase() } : {}),
          ...(req.ifMissing === true ? { ifMissing: true } : {}),
          ...(typeof req.expectedAuditId === 'number' ? { expectedAuditId: req.expectedAuditId } : {}),
          ...(typeof req.localSavedAt === 'number' ? { localSavedAt: req.localSavedAt } : {}),
        }
      }
      if (req.provider === 'codex') {
        assertOnlyKeys(
          req,
          [
            'version',
            'action',
            'provider',
            'credentialKind',
            'accessToken',
            'refreshToken',
            'chatgptAccountId',
            'chatgptPlanType',
            'expiresAt',
            'accountEmail',
          ],
          label,
        )
        if (req.credentialKind !== 'codex_oauth') throw new Error('Invalid credentialKind')
        if (!isNonEmptyToken(req.accessToken)) throw new Error('Invalid Codex accessToken')
        if (!isNonEmptyToken(req.refreshToken)) throw new Error('Invalid Codex refreshToken')
        if (typeof req.chatgptAccountId !== 'string' || !/^[A-Za-z0-9_-]{4,128}$/.test(req.chatgptAccountId)) {
          throw new Error('Invalid chatgptAccountId')
        }
        if (
          req.chatgptPlanType !== undefined
          && req.chatgptPlanType !== null
          && (typeof req.chatgptPlanType !== 'string' || req.chatgptPlanType.length > 64)
        ) {
          throw new Error('Invalid chatgptPlanType')
        }
        if (typeof req.expiresAt !== 'number' || !Number.isSafeInteger(req.expiresAt) || req.expiresAt <= 0) {
          throw new Error('Invalid expiresAt')
        }
        if (req.accountEmail !== undefined && !isEmailLike(req.accountEmail)) throw new Error('Invalid accountEmail')
        return {
          version: 1,
          action: 'put-credential',
          provider: 'codex',
          credentialKind: 'codex_oauth',
          accessToken: req.accessToken,
          refreshToken: req.refreshToken,
          chatgptAccountId: req.chatgptAccountId,
          ...(req.chatgptPlanType !== undefined ? { chatgptPlanType: req.chatgptPlanType as string | null } : {}),
          expiresAt: req.expiresAt,
          ...(typeof req.accountEmail === 'string' ? { accountEmail: req.accountEmail.toLowerCase() } : {}),
        }
      }
      throw new Error('Invalid provider')
    }

    case 'delete-credential':
      assertOnlyKeys(req, ['version', 'action', 'provider'], label)
      if (!isCloudAgentProvider(req.provider)) throw new Error('Invalid provider')
      return { version: 1, action: 'delete-credential', provider: req.provider }

    case 'enroll-machine':
      assertOnlyKeys(req, ['version', 'action', 'machineId', 'name', 'publicKey'], label)
      if (!isCloudAgentMachineId(req.machineId)) throw new Error('Invalid machineId')
      if (!isSafeDisplayName(req.name)) throw new Error('Invalid machine name')
      return {
        version: 1,
        action: 'enroll-machine',
        machineId: req.machineId,
        name: req.name.trim(),
        publicKey: parsePublicJwk(req.publicKey),
      }

    case 'revoke-machine':
      assertOnlyKeys(req, ['version', 'action', 'machineId'], label)
      if (!isCloudAgentMachineId(req.machineId)) throw new Error('Invalid machineId')
      return { version: 1, action: 'revoke-machine', machineId: req.machineId }

    case 'create-vm': {
      assertOnlyKeys(req, ['version', 'action', 'name', 'identityTier', 'subsetGrants', 'idleStopMs', 'maxLifetimeMs'], label)
      if (!isSafeDisplayName(req.name)) throw new Error('Invalid VM name')
      if (!isCloudVmIdentityTier(req.identityTier)) throw new Error('Invalid identityTier')
      const subsetGrants = parseSubsetGrants(req.subsetGrants)
      if (
        req.idleStopMs !== undefined
        && (typeof req.idleStopMs !== 'number' || !Number.isSafeInteger(req.idleStopMs) || req.idleStopMs < 5 * 60_000 || req.idleStopMs > 24 * 60 * 60_000)
      ) {
        throw new Error('Invalid idleStopMs')
      }
      if (
        req.maxLifetimeMs !== undefined
        && (typeof req.maxLifetimeMs !== 'number' || !Number.isSafeInteger(req.maxLifetimeMs) || req.maxLifetimeMs < 60 * 60_000 || req.maxLifetimeMs > 90 * 24 * 60 * 60_000)
      ) {
        throw new Error('Invalid maxLifetimeMs')
      }
      return {
        version: 1,
        action: 'create-vm',
        name: req.name.trim(),
        identityTier: req.identityTier,
        ...(subsetGrants ? { subsetGrants } : {}),
        ...(typeof req.idleStopMs === 'number' ? { idleStopMs: req.idleStopMs } : {}),
        ...(typeof req.maxLifetimeMs === 'number' ? { maxLifetimeMs: req.maxLifetimeMs } : {}),
      }
    }

    case 'wake-vm':
      assertOnlyKeys(req, ['version', 'action', 'vmId'], label)
      if (!isCloudVmId(req.vmId)) throw new Error('Invalid vmId')
      return { version: 1, action: 'wake-vm', vmId: req.vmId }

    case 'stop-vm':
      assertOnlyKeys(req, ['version', 'action', 'vmId'], label)
      if (!isCloudVmId(req.vmId)) throw new Error('Invalid vmId')
      return { version: 1, action: 'stop-vm', vmId: req.vmId }

    case 'delete-vm':
      assertOnlyKeys(req, ['version', 'action', 'vmId'], label)
      if (!isCloudVmId(req.vmId)) throw new Error('Invalid vmId')
      return { version: 1, action: 'delete-vm', vmId: req.vmId }

    case 'update-vm-tier': {
      assertOnlyKeys(req, ['version', 'action', 'vmId', 'identityTier', 'subsetGrants'], label)
      if (!isCloudVmId(req.vmId)) throw new Error('Invalid vmId')
      if (!isCloudVmIdentityTier(req.identityTier)) throw new Error('Invalid identityTier')
      const subsetGrants = parseSubsetGrants(req.subsetGrants)
      return {
        version: 1,
        action: 'update-vm-tier',
        vmId: req.vmId,
        identityTier: req.identityTier,
        ...(subsetGrants ? { subsetGrants } : {}),
      }
    }

    default:
      throw new Error(`Invalid ${label}`)
  }
}

export function parseProxyTokenExchangeRequest(value: unknown): ProxyTokenExchangeRequest {
  const label = 'proxy token exchange request'
  const req = asRecord(value, label)
  assertOnlyKeys(req, ['version', 'machineId', 'providers'], label)
  if (req.version !== CLOUD_AGENTS_API_VERSION) throw new Error(`Invalid ${label}`)
  if (!isCloudAgentMachineId(req.machineId)) throw new Error('Invalid machineId')
  if (!Array.isArray(req.providers) || req.providers.length === 0 || req.providers.length > CLOUD_AGENT_PROVIDERS.length) {
    throw new Error('Invalid providers')
  }
  const unique = new Set<CloudAgentProvider>()
  for (const p of req.providers) {
    if (!isCloudAgentProvider(p)) throw new Error('Invalid provider')
    unique.add(p)
  }
  return { version: 1, machineId: req.machineId, providers: [...unique] }
}

const PROJECT_KEY_RE = /^[a-z0-9._/-]{1,200}$/
const MEMORY_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/
const SESSION_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
const SESSION_STATUSES: readonly CloudAgentSessionStatus[] = ['busy', 'idle', 'stopped', 'completed']

const UTF8_ENCODER = new TextEncoder()
const utf8ByteLength = (value: string): number => UTF8_ENCODER.encode(value).byteLength

export const isCloudProjectKey = (value: unknown): value is string =>
  typeof value === 'string' && PROJECT_KEY_RE.test(value) && !value.includes('..')

export const isMemorySlug = (value: unknown): value is string =>
  typeof value === 'string' && MEMORY_SLUG_RE.test(value)

export const isCloudSessionId = (value: unknown): value is string =>
  typeof value === 'string' && SESSION_ID_RE.test(value)

export const isCloudSessionStatus = (value: unknown): value is CloudAgentSessionStatus =>
  typeof value === 'string' && (SESSION_STATUSES as readonly string[]).includes(value)

export function parseCloudMemorySyncRequest(value: unknown): CloudMemorySyncRequest {
  const label = 'cloud memory sync request'
  const req = asRecord(value, label)
  assertOnlyKeys(req, ['version', 'projectKey', 'sourceMachine', 'sinceSeq', 'mutations'], label)
  if (req.version !== CLOUD_AGENTS_API_VERSION) throw new Error(`Invalid ${label}`)
  if (!isCloudProjectKey(req.projectKey)) throw new Error('Invalid projectKey')
  if (typeof req.sourceMachine !== 'string' || req.sourceMachine.trim().length === 0 || req.sourceMachine.length > 128) {
    throw new Error('Invalid sourceMachine')
  }
  if (typeof req.sinceSeq !== 'number' || !Number.isSafeInteger(req.sinceSeq) || req.sinceSeq < 0) {
    throw new Error('Invalid sinceSeq')
  }
  if (!Array.isArray(req.mutations) || req.mutations.length > 100) {
    throw new Error('Invalid mutations')
  }
  const mutations: CloudMemorySyncMutation[] = req.mutations.map((entry) => {
    const m = asRecord(entry, 'memory mutation')
    assertOnlyKeys(m, ['slug', 'title', 'description', 'body', 'baseVersion', 'deleted'], 'memory mutation')
    if (!isMemorySlug(m.slug)) throw new Error('Invalid memory slug')
    if (typeof m.title !== 'string' || m.title.trim().length === 0 || m.title.length > 200) {
      throw new Error('Invalid memory title')
    }
    if (typeof m.description !== 'string' || m.description.length > 500) {
      throw new Error('Invalid memory description')
    }
    if (typeof m.body !== 'string' || utf8ByteLength(m.body) > 256 * 1024) {
      throw new Error('Invalid memory body')
    }
    if (typeof m.baseVersion !== 'number' || !Number.isSafeInteger(m.baseVersion) || m.baseVersion < 0) {
      throw new Error('Invalid baseVersion')
    }
    if (m.deleted !== undefined && typeof m.deleted !== 'boolean') {
      throw new Error('Invalid deleted flag')
    }
    return {
      slug: m.slug,
      title: m.title.trim(),
      description: m.description.trim(),
      body: m.body,
      baseVersion: m.baseVersion,
      ...(m.deleted === true ? { deleted: true } : {}),
    }
  })
  return {
    version: 1,
    projectKey: req.projectKey,
    sourceMachine: req.sourceMachine.trim(),
    sinceSeq: req.sinceSeq,
    mutations,
  }
}

export function parseCloudMemoryEntry(value: unknown): CloudMemoryEntry {
  const entry = asRecord(value, 'memory entry')
  if (!isCloudProjectKey(entry.projectKey)) throw new Error('Invalid memory entry projectKey')
  if (!isMemorySlug(entry.slug)) throw new Error('Invalid memory slug')
  if (typeof entry.title !== 'string' || entry.title.length > 1024) throw new Error('Invalid memory title')
  if (typeof entry.description !== 'string' || entry.description.length > 4096) throw new Error('Invalid memory description')
  if (typeof entry.body !== 'string' || utf8ByteLength(entry.body) > 1024 * 1024) throw new Error('Invalid memory body')
  if (typeof entry.rowVersion !== 'number' || !Number.isSafeInteger(entry.rowVersion) || entry.rowVersion < 0) {
    throw new Error('Invalid memory rowVersion')
  }
  if (typeof entry.syncSeq !== 'number' || !Number.isSafeInteger(entry.syncSeq) || entry.syncSeq < 0) {
    throw new Error('Invalid memory syncSeq')
  }
  if (typeof entry.sourceMachine !== 'string' || entry.sourceMachine.length > 256) {
    throw new Error('Invalid memory sourceMachine')
  }
  if (typeof entry.updatedAt !== 'number' || !Number.isFinite(entry.updatedAt)) {
    throw new Error('Invalid memory updatedAt')
  }
  if (entry.deletedAt !== null && (typeof entry.deletedAt !== 'number' || !Number.isFinite(entry.deletedAt))) {
    throw new Error('Invalid memory deletedAt')
  }
  return {
    projectKey: entry.projectKey,
    slug: entry.slug,
    title: entry.title,
    description: entry.description,
    body: entry.body,
    rowVersion: entry.rowVersion,
    syncSeq: entry.syncSeq,
    sourceMachine: entry.sourceMachine,
    updatedAt: entry.updatedAt,
    deletedAt: entry.deletedAt,
  }
}

export function parseCloudMemorySyncResponse(value: unknown): CloudMemorySyncResponse {
  const label = 'cloud memory sync response'
  const res = asRecord(value, label)
  if (res.version !== CLOUD_AGENTS_API_VERSION) throw new Error(`Invalid ${label}`)
  if (!isCloudProjectKey(res.projectKey)) throw new Error('Invalid projectKey')
  if (typeof res.serverSeq !== 'number' || !Number.isSafeInteger(res.serverSeq) || res.serverSeq < 0) {
    throw new Error('Invalid serverSeq')
  }
  if (!Array.isArray(res.entries) || res.entries.length > 5000) throw new Error('Invalid memory entries')
  if (!Array.isArray(res.conflicts) || res.conflicts.length > 1000) throw new Error('Invalid memory conflicts')
  return {
    version: 1,
    projectKey: res.projectKey,
    serverSeq: res.serverSeq,
    entries: res.entries.map((entry) => parseCloudMemoryEntry(entry)),
    conflicts: res.conflicts.map((entry) => {
      const conflict = asRecord(entry, 'memory conflict')
      if (!isMemorySlug(conflict.slug)) throw new Error('Invalid memory conflict slug')
      const serverEntry = parseCloudMemoryEntry(conflict.serverEntry)
      if (serverEntry.slug !== conflict.slug) throw new Error('Memory conflict slug does not match serverEntry')
      return { slug: conflict.slug, serverEntry }
    }),
  }
}

export function parseCloudAgentSessionRecord(value: unknown): CloudAgentSessionRecord {
  const record = asRecord(value, 'cloud agent session record')
  if (!isCloudSessionId(record.sessionId)) throw new Error('Invalid sessionId')
  if (!isCloudProjectKey(record.projectKey)) throw new Error('Invalid projectKey')
  if (typeof record.machineId !== 'string' || record.machineId.trim().length === 0 || record.machineId.length > 128) {
    throw new Error('Invalid machineId')
  }
  if (typeof record.machineName !== 'string' || record.machineName.length > 128) throw new Error('Invalid machineName')
  if (typeof record.slugName !== 'string' || record.slugName.length > 128) throw new Error('Invalid slugName')
  if (typeof record.cwd !== 'string' || record.cwd.length > 1024) throw new Error('Invalid cwd')
  if (!isCloudSessionStatus(record.status)) throw new Error('Invalid session status')
  if (record.lastTurnSummary !== null && (typeof record.lastTurnSummary !== 'string' || record.lastTurnSummary.length > 2000)) {
    throw new Error('Invalid lastTurnSummary')
  }
  if (typeof record.byteOffset !== 'number' || !Number.isSafeInteger(record.byteOffset) || record.byteOffset < 0) {
    throw new Error('Invalid byteOffset')
  }
  if (typeof record.updatedAt !== 'number' || !Number.isFinite(record.updatedAt)) {
    throw new Error('Invalid updatedAt')
  }
  return {
    sessionId: record.sessionId,
    projectKey: record.projectKey,
    machineId: record.machineId,
    machineName: record.machineName,
    slugName: record.slugName,
    cwd: record.cwd,
    status: record.status,
    lastTurnSummary: record.lastTurnSummary,
    byteOffset: record.byteOffset,
    updatedAt: record.updatedAt,
  }
}

export function parseCloudAgentSessionRecords(value: unknown): CloudAgentSessionRecord[] {
  if (!Array.isArray(value)) throw new Error('Invalid cloud agent session list')
  if (value.length > 1000) throw new Error('Invalid cloud agent session list')
  return value.map((entry) => parseCloudAgentSessionRecord(entry))
}

export function parseCloudSessionUpsertRequest(value: unknown): CloudSessionUpsertRequest {
  const label = 'cloud session upsert request'
  const req = asRecord(value, label)
  assertOnlyKeys(req, ['version', 'sessionId', 'projectKey', 'machineId', 'machineName', 'slugName', 'cwd', 'status', 'lastTurnSummary'], label)
  if (req.version !== CLOUD_AGENTS_API_VERSION) throw new Error(`Invalid ${label}`)
  if (!isCloudSessionId(req.sessionId)) throw new Error('Invalid sessionId')
  if (!isCloudProjectKey(req.projectKey)) throw new Error('Invalid projectKey')
  if (typeof req.machineId !== 'string' || req.machineId.trim().length === 0 || req.machineId.length > 128) throw new Error('Invalid machineId')
  if (!isSafeDisplayName(req.machineName)) throw new Error('Invalid machineName')
  if (typeof req.slugName !== 'string' || req.slugName.trim().length === 0 || req.slugName.length > 128) throw new Error('Invalid slugName')
  if (typeof req.cwd !== 'string' || req.cwd.trim().length === 0 || req.cwd.length > 1024) throw new Error('Invalid cwd')
  if (!isCloudSessionStatus(req.status)) throw new Error('Invalid status')
  if (req.lastTurnSummary !== undefined && req.lastTurnSummary !== null && (typeof req.lastTurnSummary !== 'string' || req.lastTurnSummary.length > 1000)) {
    throw new Error('Invalid lastTurnSummary')
  }
  return {
    version: 1,
    sessionId: req.sessionId,
    projectKey: req.projectKey,
    machineId: req.machineId.trim(),
    machineName: req.machineName.trim(),
    slugName: req.slugName.trim(),
    cwd: req.cwd.trim(),
    status: req.status,
    ...(req.lastTurnSummary !== undefined ? { lastTurnSummary: req.lastTurnSummary as string | null } : {}),
  }
}

export function parseCloudTranscriptAppendRequest(value: unknown): CloudTranscriptAppendRequest {
  const label = 'cloud transcript append request'
  const req = asRecord(value, label)
  assertOnlyKeys(req, ['version', 'sessionId', 'projectKey', 'machineId', 'machineName', 'slugName', 'cwd', 'status', 'lastTurnSummary', 'byteStart', 'chunkUtf8'], label)
  if (req.version !== CLOUD_AGENTS_API_VERSION) throw new Error(`Invalid ${label}`)
  if (!isCloudSessionId(req.sessionId)) throw new Error('Invalid sessionId')
  if (!isCloudProjectKey(req.projectKey)) throw new Error('Invalid projectKey')
  if (typeof req.machineId !== 'string' || req.machineId.trim().length === 0 || req.machineId.length > 128) throw new Error('Invalid machineId')
  if (!isSafeDisplayName(req.machineName)) throw new Error('Invalid machineName')
  if (typeof req.slugName !== 'string' || req.slugName.trim().length === 0 || req.slugName.length > 128) throw new Error('Invalid slugName')
  if (typeof req.cwd !== 'string' || req.cwd.trim().length === 0 || req.cwd.length > 1024) throw new Error('Invalid cwd')
  if (req.status !== undefined && !isCloudSessionStatus(req.status)) throw new Error('Invalid status')
  if (req.lastTurnSummary !== undefined && req.lastTurnSummary !== null && (typeof req.lastTurnSummary !== 'string' || req.lastTurnSummary.length > 1000)) {
    throw new Error('Invalid lastTurnSummary')
  }
  if (typeof req.byteStart !== 'number' || !Number.isSafeInteger(req.byteStart) || req.byteStart < 0) {
    throw new Error('Invalid byteStart')
  }
  if (typeof req.chunkUtf8 !== 'string' || utf8ByteLength(req.chunkUtf8) > 2 * 1024 * 1024) {
    throw new Error('Invalid chunkUtf8')
  }
  return {
    version: 1,
    sessionId: req.sessionId,
    projectKey: req.projectKey,
    machineId: req.machineId.trim(),
    machineName: req.machineName.trim(),
    slugName: req.slugName.trim(),
    cwd: req.cwd.trim(),
    ...(req.status !== undefined ? { status: req.status } : {}),
    ...(req.lastTurnSummary !== undefined ? { lastTurnSummary: req.lastTurnSummary as string | null } : {}),
    byteStart: req.byteStart,
    chunkUtf8: req.chunkUtf8,
  }
}

export function parseCloudPeerMessageSendRequest(value: unknown): CloudPeerMessageSendRequest {
  const label = 'cloud peer message send request'
  const req = asRecord(value, label)
  assertOnlyKeys(req, ['version', 'fromSessionId', 'fromName', 'toSessionId', 'toName', 'body'], label)
  if (req.version !== CLOUD_AGENTS_API_VERSION) throw new Error(`Invalid ${label}`)
  if (!isCloudSessionId(req.fromSessionId)) throw new Error('Invalid fromSessionId')
  if (typeof req.fromName !== 'string' || req.fromName.trim().length === 0 || req.fromName.length > 128) throw new Error('Invalid fromName')
  if (!isCloudSessionId(req.toSessionId)) throw new Error('Invalid toSessionId')
  if (typeof req.toName !== 'string' || req.toName.trim().length === 0 || req.toName.length > 128) throw new Error('Invalid toName')
  if (typeof req.body !== 'string' || req.body.trim().length === 0 || utf8ByteLength(req.body) > 128 * 1024) {
    throw new Error('Invalid body')
  }
  return {
    version: 1,
    fromSessionId: req.fromSessionId,
    fromName: req.fromName.trim(),
    toSessionId: req.toSessionId,
    toName: req.toName.trim(),
    body: req.body,
  }
}

// ============================================================================
// Cloud Environments (Repo-scoped, KMS-sealed env vars & egress proxy policies)
// ============================================================================

export const CLOUD_ENV_PLACEMENTS = ['on_machine', 'on_proxy', 'omit'] as const
export type CloudEnvironmentPlacement = (typeof CLOUD_ENV_PLACEMENTS)[number]

export const CLOUD_ENV_DECISION_SOURCES = ['user', 'rule', 'jev', 'fallback'] as const
export type CloudEnvironmentDecisionSource = (typeof CLOUD_ENV_DECISION_SOURCES)[number]

export const CLOUD_ENV_RISK_LEVELS = ['low', 'medium', 'high'] as const
export type CloudEnvironmentRisk = (typeof CLOUD_ENV_RISK_LEVELS)[number]

export const CLOUD_ENV_VAR_SHAPES = [
  'empty',
  'boolean_or_number',
  'public_url',
  'webhook_url',
  'db_uri',
  'pem_or_cert',
  'high_entropy_token',
  'plain_string',
] as const
export type CloudEnvironmentVarShape = (typeof CLOUD_ENV_VAR_SHAPES)[number]

export type CloudEnvironmentSummary = {
  id: string
  projectKey: string
  name: string
  version: number
  counts: {
    total: number
    onMachine: number
    onProxy: number
    omit: number
  }
  createdAt: number
  updatedAt: number
}

export type CloudEnvironmentVarMetadata = {
  targetFile: string
  varName: string
  placement: CloudEnvironmentPlacement
  decisionSource: CloudEnvironmentDecisionSource
  allowedHosts: string[]
  shape: CloudEnvironmentVarShape
  risk: CloudEnvironmentRisk
  recommendOmit: boolean
  proxyPlaceholder: string | null
  hasValue: boolean
  valueDigest: string | null
  updatedAt: number
}

export type CloudEnvironmentManifest = {
  version: 1
  environment: CloudEnvironmentSummary
  vars: CloudEnvironmentVarMetadata[]
}

export type CloudEnvironmentVarUpsertInput = {
  targetFile: string
  varName: string
  placement: CloudEnvironmentPlacement
  decisionSource: CloudEnvironmentDecisionSource
  allowedHosts: string[]
  shape: CloudEnvironmentVarShape
  risk: CloudEnvironmentRisk
  recommendOmit: boolean
  /** Plaintext secret value; forbidden when placement === 'omit', optional on policy-only updates. */
  value?: string
}

export type CloudEnvironmentVarKey = {
  targetFile: string
  varName: string
}

export type CloudEnvironmentUpsertRequest = {
  version: 1
  projectKey: string
  name: string
  vars: CloudEnvironmentVarUpsertInput[]
  deleteVars?: CloudEnvironmentVarKey[]
}

export type CloudEnvironmentDeleteRequest = {
  version: 1
  environmentId: string
}

export type CloudEnvironmentBindVmRequest = {
  version: 1
  vmId: string
  environmentId: string | null
}

export type CloudEnvironmentMaterializedFile = {
  targetFile: string
  vars: Record<string, string>
}

export type CloudEnvironmentMaterializedBundle = {
  version: 1
  environmentId: string
  projectKey: string
  name: string
  environmentVersion: number
  files: CloudEnvironmentMaterializedFile[]
}

const ENV_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ENV_TARGET_FILE_RE = /^(?:[A-Za-z0-9._-]+\/)*\.env(?:\.[A-Za-z0-9._-]+)?$/
const PUBLIC_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/
const PUBLIC_TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/
const FORBIDDEN_HOST_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home', '.corp', '.arpa']

export const isCloudEnvironmentName = (value: unknown): value is string =>
  typeof value === 'string' && ENV_NAME_RE.test(value)

export const isCloudEnvironmentId = (value: unknown): value is string =>
  typeof value === 'string' && UUID_RE.test(value)

export const isCloudEnvVarName = (value: unknown): value is string =>
  typeof value === 'string' && ENV_VAR_NAME_RE.test(value)

export const isSafeEnvTargetFile = (value: unknown): value is string =>
  typeof value === 'string'
  && value.length >= 4
  && value.length <= 160
  && !value.includes('..')
  && !value.startsWith('/')
  && !value.split('/').some((seg) => seg === '.' || seg === '..' || seg.length === 0)
  && ENV_TARGET_FILE_RE.test(value)

export function normalizeAllowedHost(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const host = value.trim().toLowerCase()
  if (!host || host.length > 253) return null
  if (!PUBLIC_HOSTNAME_RE.test(host) || IPV4_RE.test(host)) return null
  const tld = host.slice(host.lastIndexOf('.') + 1)
  if (!PUBLIC_TLD_RE.test(tld)) return null
  if (FORBIDDEN_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null
  return host
}

function parseAllowedHosts(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 16) throw new Error('Invalid allowedHosts')
  const unique = new Set<string>()
  for (const raw of value) {
    const host = normalizeAllowedHost(raw)
    if (!host) throw new Error('Invalid allowedHosts entry')
    unique.add(host)
  }
  return [...unique]
}

export function parseCloudEnvironmentUpsertRequest(value: unknown): CloudEnvironmentUpsertRequest {
  const label = 'cloud environment upsert request'
  const req = asRecord(value, label)
  assertOnlyKeys(req, ['version', 'projectKey', 'name', 'vars', 'deleteVars'], label)
  if (req.version !== CLOUD_AGENTS_API_VERSION) throw new Error(`Invalid ${label}`)
  if (!isCloudProjectKey(req.projectKey)) throw new Error('Invalid projectKey')
  const name = req.name === undefined ? 'default' : req.name
  if (!isCloudEnvironmentName(name)) throw new Error('Invalid environment name')
  if (!Array.isArray(req.vars) || req.vars.length > 200) throw new Error('Invalid vars')

  const seenKeys = new Set<string>()
  const vars: CloudEnvironmentVarUpsertInput[] = req.vars.map((entry) => {
    const item = asRecord(entry, 'environment var')
    assertOnlyKeys(
      item,
      ['targetFile', 'varName', 'placement', 'decisionSource', 'allowedHosts', 'shape', 'risk', 'recommendOmit', 'value'],
      'environment var',
    )
    const targetFile = item.targetFile === undefined ? '.env.local' : item.targetFile
    if (!isSafeEnvTargetFile(targetFile)) throw new Error('Invalid targetFile')
    if (!isCloudEnvVarName(item.varName)) throw new Error('Invalid varName')
    const composite = `${targetFile}\u0000${item.varName}`
    if (seenKeys.has(composite)) throw new Error('Duplicate variable entry')
    seenKeys.add(composite)

    if (typeof item.placement !== 'string' || !(CLOUD_ENV_PLACEMENTS as readonly string[]).includes(item.placement)) {
      throw new Error('Invalid placement')
    }
    if (
      typeof item.decisionSource !== 'string'
      || !(CLOUD_ENV_DECISION_SOURCES as readonly string[]).includes(item.decisionSource)
    ) {
      throw new Error('Invalid decisionSource')
    }
    if (typeof item.shape !== 'string' || !(CLOUD_ENV_VAR_SHAPES as readonly string[]).includes(item.shape)) {
      throw new Error('Invalid shape')
    }
    if (typeof item.risk !== 'string' || !(CLOUD_ENV_RISK_LEVELS as readonly string[]).includes(item.risk)) {
      throw new Error('Invalid risk')
    }
    if (item.recommendOmit !== undefined && typeof item.recommendOmit !== 'boolean') {
      throw new Error('Invalid recommendOmit')
    }

    const placement = item.placement as CloudEnvironmentPlacement
    const allowedHosts = placement === 'on_proxy' ? parseAllowedHosts(item.allowedHosts) : []

    if (item.value !== undefined) {
      if (placement === 'omit') {
        throw new Error('Omitted variables must not include a secret value')
      }
      if (typeof item.value !== 'string' || utf8ByteLength(item.value) > 64 * 1024) {
        throw new Error('Invalid variable value')
      }
    }

    return {
      targetFile,
      varName: item.varName,
      placement,
      decisionSource: item.decisionSource as CloudEnvironmentDecisionSource,
      allowedHosts,
      shape: item.shape as CloudEnvironmentVarShape,
      risk: item.risk as CloudEnvironmentRisk,
      recommendOmit: item.recommendOmit === true,
      ...(item.value !== undefined ? { value: item.value } : {}),
    }
  })

  let deleteVars: CloudEnvironmentVarKey[] | undefined
  if (req.deleteVars !== undefined) {
    if (!Array.isArray(req.deleteVars) || req.deleteVars.length > 200) throw new Error('Invalid deleteVars')
    deleteVars = req.deleteVars.map((entry) => {
      const item = asRecord(entry, 'deleteVar')
      assertOnlyKeys(item, ['targetFile', 'varName'], 'deleteVar')
      const targetFile = item.targetFile === undefined ? '.env.local' : item.targetFile
      if (!isSafeEnvTargetFile(targetFile)) throw new Error('Invalid deleteVar targetFile')
      if (!isCloudEnvVarName(item.varName)) throw new Error('Invalid deleteVar varName')
      return { targetFile, varName: item.varName }
    })
  }

  return {
    version: 1,
    projectKey: req.projectKey,
    name,
    vars,
    ...(deleteVars ? { deleteVars } : {}),
  }
}

export function parseCloudEnvironmentDeleteRequest(value: unknown): CloudEnvironmentDeleteRequest {
  const label = 'cloud environment delete request'
  const req = asRecord(value, label)
  assertOnlyKeys(req, ['version', 'environmentId'], label)
  if (req.version !== CLOUD_AGENTS_API_VERSION) throw new Error(`Invalid ${label}`)
  if (!isCloudEnvironmentId(req.environmentId)) throw new Error('Invalid environmentId')
  return { version: 1, environmentId: req.environmentId }
}

export function parseCloudEnvironmentBindVmRequest(value: unknown): CloudEnvironmentBindVmRequest {
  const label = 'cloud environment bind vm request'
  const req = asRecord(value, label)
  assertOnlyKeys(req, ['version', 'vmId', 'environmentId'], label)
  if (req.version !== CLOUD_AGENTS_API_VERSION) throw new Error(`Invalid ${label}`)
  if (!isCloudVmId(req.vmId)) throw new Error('Invalid vmId')
  if (req.environmentId !== null && !isCloudEnvironmentId(req.environmentId)) {
    throw new Error('Invalid environmentId')
  }
  return {
    version: 1,
    vmId: req.vmId,
    environmentId: req.environmentId,
  }
}
