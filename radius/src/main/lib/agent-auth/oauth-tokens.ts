import type { OAuthCredentials } from '@earendil-works/pi-ai/oauth'
import { INFERENCE_OPENAI_CODEX_PROVIDER_ID, type InferenceProviderId } from '../../../shared/agent-auth/inference-providers.ts'
import {
  INFERENCE_ANTHROPIC_PROVIDER_ID,
  INFERENCE_OAUTH_TIMEOUT_MS,
  INFERENCE_OPENAI_CODEX_PREFERRED_CALLBACK_PORT,
  INFERENCE_OPENAI_CODEX_CLIENT_ID,
  INFERENCE_OPENAI_CODEX_TOKEN_URL,
  INFERENCE_OPENAI_CODEX_AUTH_CLAIM,
  INFERENCE_ANTHROPIC_CLIENT_ID,
  INFERENCE_ANTHROPIC_TOKEN_URL,
  openAICodexLog,
  openAICodexWarn,
  anthropicLog,
  anthropicWarn,
} from './oauth-provider'
import { getAuthPath, readAuthFile, writeAuthFile, isOAuthCredential } from './provider-files'

const OAUTH_TOKEN_REQUEST_TIMEOUT_MS = 30_000

type OAuthTokenRequestOptions = {
  signal?: AbortSignal
  timeoutMs?: number
}

/**
 * Token exchange/refresh request bounded by a timeout and cancelled promptly
 * when the sign-in flow is aborted. The race guarantees callers settle even if
 * an underlying fetch does not reject on abort.
 */
async function requestOAuthToken(
  url: string,
  init: RequestInit,
  options: OAuthTokenRequestOptions = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? OAUTH_TOKEN_REQUEST_TIMEOUT_MS
  const controller = new AbortController()
  return await new Promise<Response>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const abortFromLogin = () => {
      const reason = options.signal?.reason
      const cancelled = reason instanceof Error && reason.name !== 'AbortError'
        ? reason
        : new Error('OAuth sign-in was cancelled.')
      controller.abort(reason)
      settle(() => reject(cancelled))
    }
    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      options.signal?.removeEventListener('abort', abortFromLogin)
    }
    const settle = (action: () => void): void => {
      if (settled) return
      settled = true
      cleanup()
      action()
    }
    timer = setTimeout(() => {
      const seconds = Math.max(1, Math.round(timeoutMs / 1000))
      const timeoutError = new Error(`OAuth token request timed out after ${seconds}s.`)
      controller.abort(timeoutError)
      settle(() => reject(timeoutError))
    }, Math.max(1, timeoutMs))
    timer.unref?.()
    if (options.signal?.aborted) {
      abortFromLogin()
      return
    }
    options.signal?.addEventListener('abort', abortFromLogin, { once: true })
    fetch(url, { ...init, signal: controller.signal }).then(
      (response) => settle(() => resolve(response)),
      (error: unknown) => settle(() => reject(error)),
    )
  })
}

function decodeOpenAICodexJwt(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) return null

  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}

function getOpenAICodexAccountId(token: string): string | null {
  const payload = decodeOpenAICodexJwt(token)
  const auth = payload?.[INFERENCE_OPENAI_CODEX_AUTH_CLAIM]
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) return null
  const accountId = (auth as { chatgpt_account_id?: unknown }).chatgpt_account_id
  return typeof accountId === 'string' && accountId.length > 0 ? accountId : null
}

function getOpenAICodexExpires(token: string): number {
  const payload = decodeOpenAICodexJwt(token)
  const exp = payload?.exp
  if (typeof exp === 'number' && Number.isFinite(exp) && exp > 0) {
    return exp * 1000
  }
  return Date.now() + INFERENCE_OAUTH_TIMEOUT_MS
}

export function createOpenAICodexCredentialsFromIdToken(idToken: string): OAuthCredentials {
  const accountId = getOpenAICodexAccountId(idToken)
  if (!accountId) {
    throw new Error('Failed to extract accountId from OpenAI Codex token.')
  }
  const expires = getOpenAICodexExpires(idToken)
  if (expires <= Date.now()) {
    openAICodexWarn('id-token callback rejected because token is expired', {
      expiredMsAgo: Date.now() - expires,
    })
    throw new Error('OpenAI Codex token is already expired. Return to Radius and try connecting again.')
  }

  return {
    access: idToken,
    refresh: idToken,
    expires,
    accountId,
  }
}

export async function exchangeOpenAICodexAuthorizationCode(
  code: string,
  verifier: string,
  redirectUri: string,
  options: OAuthTokenRequestOptions & { usedFallbackPort?: boolean } = {},
): Promise<OAuthCredentials> {
  openAICodexLog('token exchange starting')
  const response = await requestOAuthToken(INFERENCE_OPENAI_CODEX_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: INFERENCE_OPENAI_CODEX_CLIENT_ID,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    }),
  }, options)
  openAICodexLog('token exchange response received', {
    ok: response.ok,
    status: response.status,
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    openAICodexWarn('token exchange failed', {
      status: response.status,
    })
    if (options.usedFallbackPort && /redirect[_\s-]?uri|redirect/i.test(text)) {
      throw new Error(
        `OpenAI Codex rejected the dynamic localhost redirect URI (${response.status}). Radius used a dynamic callback port because localhost:${INFERENCE_OPENAI_CODEX_PREFERRED_CALLBACK_PORT} was unavailable on both loopback hosts. The OAuth client must allow the dynamic localhost redirect URI, or the preferred port must be freed manually.`,
      )
    }
    throw new Error(`OpenAI Codex token exchange failed (${response.status}): ${response.statusText || 'Unexpected response'}`)
  }

  const json = await response.json() as {
    access_token?: unknown
    refresh_token?: unknown
    expires_in?: unknown
  }
  if (
    typeof json.access_token !== 'string' ||
    typeof json.refresh_token !== 'string' ||
    typeof json.expires_in !== 'number'
  ) {
    throw new Error('OpenAI Codex token exchange response was missing required fields.')
  }

  const accountId = getOpenAICodexAccountId(json.access_token)
  if (!accountId) {
    throw new Error('Failed to extract accountId from OpenAI Codex token.')
  }

  return {
    access: json.access_token,
    refresh: json.refresh_token,
    expires: Date.now() + json.expires_in * 1000,
    accountId,
  }
}

interface AnthropicTokenResponse {
  access_token?: unknown
  refresh_token?: unknown
  expires_in?: unknown
}

export async function requestAnthropicToken(
  code: string,
  state: string,
  verifier: string,
  redirectUri: string,
  expiresInSeconds?: number,
  options: OAuthTokenRequestOptions = {},
): Promise<AnthropicTokenResponse> {
  anthropicLog('token exchange starting')
  const response = await requestOAuthToken(INFERENCE_ANTHROPIC_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: INFERENCE_ANTHROPIC_CLIENT_ID,
      code,
      state,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      ...(expiresInSeconds !== undefined ? { expires_in: expiresInSeconds } : {}),
    }),
  }, options)
  const responseBody = await response.text()
  anthropicLog('token exchange response received', {
    ok: response.ok,
    status: response.status,
  })
  if (!response.ok) {
    anthropicWarn('token exchange failed', { status: response.status })
    throw new Error(`Claude Code token exchange failed (${response.status}): ${response.statusText || 'Unexpected response'}`)
  }

  try {
    return JSON.parse(responseBody) as AnthropicTokenResponse
  } catch {
    throw new Error('Claude Code token exchange response was not valid JSON.')
  }
}

export async function exchangeAnthropicAuthorizationCode(
  code: string,
  state: string,
  verifier: string,
  redirectUri: string,
  options: OAuthTokenRequestOptions = {},
): Promise<OAuthCredentials> {
  const json = await requestAnthropicToken(code, state, verifier, redirectUri, undefined, options)
  if (
    typeof json.access_token !== 'string' ||
    typeof json.refresh_token !== 'string' ||
    typeof json.expires_in !== 'number'
  ) {
    throw new Error('Claude Code token exchange response was missing required fields.')
  }

  return {
    access: json.access_token,
    refresh: json.refresh_token,
    expires: Date.now() + json.expires_in * 1000 - 5 * 60 * 1000,
  }
}

async function refreshOpenAICodexCredentials(
  refreshToken: string,
  options: OAuthTokenRequestOptions = {},
): Promise<OAuthCredentials> {
  openAICodexLog('token refresh starting')
  const response = await requestOAuthToken(INFERENCE_OPENAI_CODEX_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: INFERENCE_OPENAI_CODEX_CLIENT_ID,
      refresh_token: refreshToken,
    }),
  }, options)
  openAICodexLog('token refresh response received', {
    ok: response.ok,
    status: response.status,
  })
  if (!response.ok) {
    openAICodexWarn('token refresh failed', {
      status: response.status,
    })
    throw new Error(`OpenAI Codex token refresh failed (${response.status}): ${response.statusText || 'Unexpected response'}`)
  }

  const json = await response.json() as {
    access_token?: unknown
    refresh_token?: unknown
    expires_in?: unknown
  }
  if (
    typeof json.access_token !== 'string' ||
    typeof json.refresh_token !== 'string' ||
    typeof json.expires_in !== 'number'
  ) {
    throw new Error('OpenAI Codex token refresh response was missing required fields.')
  }

  const accountId = getOpenAICodexAccountId(json.access_token)
  if (!accountId) {
    throw new Error('Failed to extract accountId from refreshed OpenAI Codex token.')
  }

  return {
    access: json.access_token,
    refresh: json.refresh_token,
    expires: Date.now() + json.expires_in * 1000,
    accountId,
  }
}

async function refreshAnthropicCredentials(
  refreshToken: string,
  options: OAuthTokenRequestOptions = {},
): Promise<OAuthCredentials> {
  anthropicLog('token refresh starting')
  const response = await requestOAuthToken(INFERENCE_ANTHROPIC_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      grant_type: 'refresh_token',
      client_id: INFERENCE_ANTHROPIC_CLIENT_ID,
      refresh_token: refreshToken,
    }),
  }, options)
  const responseBody = await response.text()
  anthropicLog('token refresh response received', {
    ok: response.ok,
    status: response.status,
  })
  if (!response.ok) {
    anthropicWarn('token refresh failed', { status: response.status })
    throw new Error(`Claude Code token refresh failed (${response.status}): ${response.statusText || 'Unexpected response'}`)
  }

  let json: {
    access_token?: unknown
    refresh_token?: unknown
    expires_in?: unknown
  }
  try {
    json = JSON.parse(responseBody) as {
      access_token?: unknown
      refresh_token?: unknown
      expires_in?: unknown
    }
  } catch {
    throw new Error('Claude Code token refresh response was not valid JSON.')
  }

  if (
    typeof json.access_token !== 'string' ||
    typeof json.refresh_token !== 'string' ||
    typeof json.expires_in !== 'number'
  ) {
    throw new Error('Claude Code token refresh response was missing required fields.')
  }

  return {
    access: json.access_token,
    refresh: json.refresh_token,
    expires: Date.now() + json.expires_in * 1000 - 5 * 60 * 1000,
  }
}

export async function saveOAuthProviderAuth(
  providerId: InferenceProviderId,
  credentials: OAuthCredentials,
  authPath = getAuthPath(),
): Promise<void> {
  if (providerId === INFERENCE_OPENAI_CODEX_PROVIDER_ID) {
    openAICodexLog('auth file save starting', {
      authPath,
      hasAccessToken: Boolean(credentials.access),
      hasRefreshToken: Boolean(credentials.refresh),
      hasAccountId: Boolean(credentials.accountId),
      expiresInMs: credentials.expires - Date.now(),
    })
  }
  const auth = await readAuthFile(authPath)
  auth[providerId] = {
    type: 'oauth',
    ...credentials,
  }
  await writeAuthFile(auth, authPath)
  if (providerId === INFERENCE_OPENAI_CODEX_PROVIDER_ID) {
    openAICodexLog('auth file save finished', {
      authPath,
      providerCount: Object.keys(auth).length,
      providerId,
    })
  }
}

export async function saveOpenAICodexAuth(
  credentials: OAuthCredentials,
  authPath = getAuthPath(),
): Promise<void> {
  await saveOAuthProviderAuth(INFERENCE_OPENAI_CODEX_PROVIDER_ID, credentials, authPath)
}

export async function refreshOAuthProviderAuth(
  providerId: InferenceProviderId,
  authPath = getAuthPath(),
  options: OAuthTokenRequestOptions = {},
): Promise<boolean> {
  if (
    providerId !== INFERENCE_OPENAI_CODEX_PROVIDER_ID &&
    providerId !== INFERENCE_ANTHROPIC_PROVIDER_ID
  ) {
    return false
  }

  const isAnthropic = providerId === INFERENCE_ANTHROPIC_PROVIDER_ID
  const warn = isAnthropic ? anthropicWarn : openAICodexWarn
  const log = isAnthropic ? anthropicLog : openAICodexLog

  const auth = await readAuthFile(authPath)
  const credential = auth[providerId]
  if (!isOAuthCredential(credential)) {
    warn('token refresh skipped because no oauth credential is stored', { providerId })
    return false
  }

  const refreshed = isAnthropic
    ? await refreshAnthropicCredentials(credential.refresh, options)
    : await refreshOpenAICodexCredentials(credential.refresh, options)
  if (options.signal?.aborted) {
    const reason = options.signal.reason
    throw reason instanceof Error && reason.name !== 'AbortError'
      ? reason
      : new Error('OAuth token refresh was cancelled.')
  }
  await saveOAuthProviderAuth(providerId, refreshed, authPath)
  log('token refresh saved', {
    providerId,
    hasAccessToken: Boolean(refreshed.access),
    hasRefreshToken: Boolean(refreshed.refresh),
    hasAccountId: Boolean(refreshed.accountId),
    expiresInMs: refreshed.expires - Date.now(),
  })
  return true
}

export async function clearOAuthProviderAuth(
  providerId: InferenceProviderId,
  authPath = getAuthPath(),
): Promise<void> {
  const auth = await readAuthFile(authPath)
  delete auth[providerId]
  await writeAuthFile(auth, authPath)
}

export async function clearOpenAICodexAuth(authPath = getAuthPath()): Promise<void> {
  await clearOAuthProviderAuth(INFERENCE_OPENAI_CODEX_PROVIDER_ID, authPath)
}
