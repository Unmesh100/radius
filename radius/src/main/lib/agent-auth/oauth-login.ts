import type { OAuthAuthInfo, OAuthPrompt } from '@earendil-works/pi-ai/oauth'
import {
  getInferenceProviderDefinition,
  INFERENCE_OPENAI_CODEX_PROVIDER_ID,
  type InferenceProviderId,
} from '../../../shared/agent-auth/inference-providers.ts'
import {
  INFERENCE_OPENAI_CODEX_PROVIDER_NAME,
  INFERENCE_ANTHROPIC_PROVIDER_ID,
  INFERENCE_ANTHROPIC_PROVIDER_NAME,
  INFERENCE_OAUTH_TIMEOUT_MS,
  INFERENCE_OPENAI_CODEX_PREFERRED_CALLBACK_PORT,
  INFERENCE_ANTHROPIC_SCOPE,
  openAICodexLog,
  openAICodexWarn,
  anthropicLog,
  anthropicWarn,
  describeOpenAICodexUrl,
} from './oauth-provider'
import {
  type OpenAICodexCallbackResult,
  type AnthropicCallbackResult,
  createOpenAICodexState,
  createOpenAICodexAuthorizationFlow,
  parseOpenAICodexAuthorizationInput,
  createAnthropicAuthorizationFlow,
  createAnthropicState,
} from './oauth-authorization'
import {
  type OpenAICodexLocalServerOptions,
  startOpenAICodexLocalServer,
  startAnthropicLocalServer,
} from './oauth-callback'
import {
  createOpenAICodexCredentialsFromIdToken,
  exchangeOpenAICodexAuthorizationCode,
  requestAnthropicToken,
  exchangeAnthropicAuthorizationCode,
  saveOAuthProviderAuth,
  saveOpenAICodexAuth,
} from './oauth-tokens'

export type AnthropicOAuthLoginOptions = OAuthProviderLoginOptions & {
  callbackServerOptions?: OpenAICodexLocalServerOptions
}

export interface OAuthProviderLoginOptions {
  authPath?: string
  openExternal: (url: string) => Promise<void>
  signal?: AbortSignal
  timeoutMs?: number
  onAuth?: (info: OAuthAuthInfo) => void
  onDeviceCode?: (info: { userCode: string; verificationUri: string }) => void
  openDeviceCodeInBrowser?: boolean
  shouldOpenDeviceCodeInBrowser?: () => boolean
  onProgress?: (message: string) => void
  onPrompt?: (prompt: OAuthPrompt) => Promise<string>
}

export type OpenAICodexLoginOptions = OAuthProviderLoginOptions & {
  callbackServerOptions?: OpenAICodexLocalServerOptions
}

function promptNotSupported(prompt: OAuthPrompt): Promise<string> {
  if (prompt.allowEmpty) return Promise.resolve('')

  return Promise.reject(new Error(
    `${prompt.message} Radius could not finish the browser callback automatically. Try connecting the inference provider again and complete the browser login window.`,
  ))
}

function createOAuthAbortError(providerName: string): Error {
  const error = new Error(`${providerName} login canceled.`)
  error.name = 'AbortError'
  return error
}

function throwIfOAuthAborted(signal: AbortSignal | undefined, providerName: string): void {
  if (signal?.aborted) {
    throw createOAuthAbortError(providerName)
  }
}

function addOAuthAbortListener(
  signal: AbortSignal | undefined,
  onAbort: () => void,
): () => void {
  if (!signal) return () => {}
  if (signal.aborted) {
    onAbort()
    return () => {}
  }
  signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}

/**
 * The browser half of a Claude sign-in: opens the consent page, waits for the
 * loopback callback and hands the code to `exchange` while the callback server
 * is still up.
 */
async function runAnthropicAuthorization<T>(
  options: AnthropicOAuthLoginOptions,
  scope: string,
  exchange: (callback: AnthropicCallbackResult, verifier: string, redirectUri: string) => Promise<T>,
): Promise<T> {
  throwIfOAuthAborted(options.signal, INFERENCE_ANTHROPIC_PROVIDER_NAME)
  const state = createAnthropicState()
  const server = await startAnthropicLocalServer(state, options.callbackServerOptions)
  const { verifier, url } = await createAnthropicAuthorizationFlow(state, server.redirectUri, scope)
  anthropicLog('login flow created', {
    callbackHosts: server.boundHosts,
    callbackPort: server.port,
    redirectUri: server.redirectUri,
    fallbackToEphemeral: server.usedFallbackPort,
    ...describeOpenAICodexUrl(url),
  })

  let openError: Error | undefined
  anthropicLog('opening external browser', describeOpenAICodexUrl(url))
  void options.openExternal(url)
    .then(() => {
      anthropicLog('external browser open call completed')
    })
    .catch((error) => {
      openError = error instanceof Error ? error : new Error(String(error))
      anthropicWarn('opening external browser failed', { error: openError.message })
      server.cancelWait()
    })

  options.onAuth?.({
    url,
    instructions: 'A browser tab should open. Complete the Claude Code login and wait for the "Signed in" confirmation page.',
  })

  let timeout: NodeJS.Timeout | undefined
  let removeAbortListener: (() => void) | undefined
  const abortPromise = new Promise<never>((_resolve, reject) => {
    removeAbortListener = addOAuthAbortListener(options.signal, () => {
      server.cancelWait()
      reject(createOAuthAbortError(INFERENCE_ANTHROPIC_PROVIDER_NAME))
    })
  })
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    const timeoutMs = options.timeoutMs ?? INFERENCE_OAUTH_TIMEOUT_MS
    const startedAt = Date.now()
    timeout = setTimeout(() => {
      const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
      anthropicWarn('callback waiter timed out', { seconds })
      server.cancelWait()
      reject(new Error(`Timed out after ${seconds}s waiting for ${INFERENCE_ANTHROPIC_PROVIDER_NAME} OAuth to finish in the browser.`))
    }, timeoutMs)
  })

  try {
    anthropicLog('waiting for callback')
    const callbackResult = await Promise.race([
      server.waitForCallback(),
      timeoutPromise,
      abortPromise,
    ])
    if (timeout) clearTimeout(timeout)
    throwIfOAuthAborted(options.signal, INFERENCE_ANTHROPIC_PROVIDER_NAME)
    if (openError) {
      throw new Error(`Could not open ${INFERENCE_ANTHROPIC_PROVIDER_NAME} OAuth URL: ${openError.message}`)
    }
    if (!callbackResult) {
      throw new Error(`Missing ${INFERENCE_ANTHROPIC_PROVIDER_NAME} authorization callback.`)
    }
    anthropicLog('callback wait completed', {
      codeLength: callbackResult.code.length,
      hasState: callbackResult.state.length > 0,
    })
    return await exchange(callbackResult, verifier, server.redirectUri)
  } finally {
    removeAbortListener?.()
    if (timeout) clearTimeout(timeout)
    server.close()
  }
}

export async function loginToAnthropicOAuth(options: AnthropicOAuthLoginOptions): Promise<void> {
  await runAnthropicAuthorization(options, INFERENCE_ANTHROPIC_SCOPE, async (callback, verifier, redirectUri) => {
    const credentials = await exchangeAnthropicAuthorizationCode(callback.code, callback.state, verifier, redirectUri, {
      signal: options.signal,
    })
    throwIfOAuthAborted(options.signal, INFERENCE_ANTHROPIC_PROVIDER_NAME)
    anthropicLog('credentials created from callback', {
      hasAccessToken: Boolean(credentials.access),
      hasRefreshToken: Boolean(credentials.refresh),
      expiresInMs: credentials.expires - Date.now(),
    })
    await saveOAuthProviderAuth(INFERENCE_ANTHROPIC_PROVIDER_ID, credentials, options.authPath)
  })
}

/** What `claude setup-token` asks for: inference only, valid for a year. */
const CLAUDE_CODE_LONG_LIVED_TOKEN_SCOPE = 'user:inference'
const CLAUDE_CODE_LONG_LIVED_TOKEN_SECONDS = 365 * 24 * 60 * 60

export interface ClaudeCodeLongLivedToken {
  token: string
  /** Milliseconds since the epoch. */
  expiresAt: number
}

/**
 * Mints the token `claude setup-token` prints: a one-year Claude sign-in that
 * can only run inference. Nothing is saved here and no refresh token is kept;
 * the caller decides where the token lives.
 */
export async function requestClaudeCodeLongLivedToken(
  options: AnthropicOAuthLoginOptions,
): Promise<ClaudeCodeLongLivedToken> {
  return runAnthropicAuthorization(options, CLAUDE_CODE_LONG_LIVED_TOKEN_SCOPE, async (callback, verifier, redirectUri) => {
    const json = await requestAnthropicToken(
      callback.code,
      callback.state,
      verifier,
      redirectUri,
      CLAUDE_CODE_LONG_LIVED_TOKEN_SECONDS,
      { signal: options.signal },
    )
    throwIfOAuthAborted(options.signal, INFERENCE_ANTHROPIC_PROVIDER_NAME)
    if (typeof json.access_token !== 'string' || !json.access_token || typeof json.expires_in !== 'number') {
      throw new Error('Claude Code token exchange response was missing required fields.')
    }
    anthropicLog('long-lived token created from callback', { expiresInSeconds: json.expires_in })
    return { token: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 }
  })
}

export async function loginToOpenAICodex(options: OpenAICodexLoginOptions): Promise<void> {
  throwIfOAuthAborted(options.signal, INFERENCE_OPENAI_CODEX_PROVIDER_NAME)
  const state = createOpenAICodexState()
  const server = await startOpenAICodexLocalServer(state, options.callbackServerOptions)
  const { verifier, url } = await createOpenAICodexAuthorizationFlow(state, server.redirectUri)
  openAICodexLog('login flow created', {
    callbackHosts: server.boundHosts,
    callbackPort: server.port,
    redirectUri: server.redirectUri,
    fallbackToEphemeral: server.usedFallbackPort,
    ...describeOpenAICodexUrl(url),
  })
  let openError: Error | undefined
  let openSettled = false
  let manualResult: OpenAICodexCallbackResult | null = null
  let manualError: Error | undefined
  let stopManualWaiter: (() => void) | undefined
  let removeAbortListener: (() => void) | undefined
  let loginAborted = false

  openAICodexLog('opening external browser', describeOpenAICodexUrl(url))
  void options.openExternal(url)
    .then(() => {
      openSettled = true
      openAICodexLog('external browser open call completed')
    })
    .catch((error) => {
      openSettled = true
      openError = error instanceof Error ? error : new Error(String(error))
      openAICodexWarn('opening external browser failed', { error: openError.message })
    })
  setTimeout(() => {
    if (!openSettled) {
      openAICodexWarn('external browser open call still pending', { seconds: 3 })
    }
  }, 3_000).unref()

  options.onAuth?.({
    url,
    instructions: 'A browser tab should open. If it opens in the background, switch to the "Sign into Codex" tab and complete login.',
  })

  const manualPromise = new Promise<void>((resolve, reject) => {
    const timeoutMs = options.timeoutMs ?? INFERENCE_OAUTH_TIMEOUT_MS
    const startedAt = Date.now()
    let settled = false
    let timeout: NodeJS.Timeout
    const finish = (settle: () => void) => {
      if (settled) return
      settled = true
      clearInterval(interval)
      clearTimeout(timeout)
      settle()
    }
    const interval = setInterval(() => {
      const currentOpenError = openError
      if (currentOpenError) {
        openAICodexWarn('manual waiter saw browser open error', { error: currentOpenError.message })
        finish(() => {
          reject(new Error(`Could not open ${INFERENCE_OPENAI_CODEX_PROVIDER_NAME} OAuth URL: ${currentOpenError.message}`))
        })
      }
    }, 250)
    timeout = setTimeout(() => {
      const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
      openAICodexWarn('manual waiter timed out', { seconds })
      finish(() => {
        const dynamicRedirectHint = server.usedFallbackPort
          ? ` Radius used a dynamic callback port because localhost:${INFERENCE_OPENAI_CODEX_PREFERRED_CALLBACK_PORT} was unavailable on both loopback hosts; if the browser showed an invalid redirect URI error, the OAuth client must allow dynamic localhost redirects.`
          : ''
        reject(new Error(`Timed out after ${seconds}s waiting for ${INFERENCE_OPENAI_CODEX_PROVIDER_NAME} OAuth to finish in the browser.${dynamicRedirectHint}`))
      })
    }, timeoutMs)
    stopManualWaiter = () => {
      openAICodexLog('manual waiter stopped')
      finish(resolve)
    }
  })
    .then(async () => {
      if (loginAborted || options.signal?.aborted) return
      const input = await (options.onPrompt ?? promptNotSupported)({
        message: 'Paste the authorization code or full redirect URL:',
        allowEmpty: true,
      })
      manualResult = parseOpenAICodexAuthorizationInput(input, state)
      openAICodexLog('manual prompt returned', {
        hasInput: input.trim().length > 0,
        resultType: manualResult?.type ?? null,
      })
      if (manualResult) server.cancelWait()
    })
    .catch((error) => {
      manualError = error instanceof Error ? error : new Error(String(error))
      openAICodexWarn('manual waiter failed', { error: manualError.message })
      server.cancelWait()
    })

  const abortPromise = new Promise<never>((_resolve, reject) => {
    removeAbortListener = addOAuthAbortListener(options.signal, () => {
      loginAborted = true
      stopManualWaiter?.()
      server.cancelWait()
      reject(createOAuthAbortError(INFERENCE_OPENAI_CODEX_PROVIDER_NAME))
    })
  })

  try {
    openAICodexLog('waiting for callback')
    const callbackResult = await Promise.race([
      server.waitForCallback(),
      abortPromise,
    ])
    openAICodexLog('callback wait completed', { resultType: callbackResult?.type ?? null })
    throwIfOAuthAborted(options.signal, INFERENCE_OPENAI_CODEX_PROVIDER_NAME)
    stopManualWaiter?.()
    await manualPromise
    throwIfOAuthAborted(options.signal, INFERENCE_OPENAI_CODEX_PROVIDER_NAME)
    if (manualError) throw manualError

    const result = callbackResult ?? manualResult
    if (!result) {
      throw new Error('Missing OpenAI Codex authorization callback.')
    }

    const credentials = result.type === 'code'
      ? await exchangeOpenAICodexAuthorizationCode(result.code, verifier, server.redirectUri, {
        usedFallbackPort: server.usedFallbackPort,
        signal: options.signal,
      })
      : createOpenAICodexCredentialsFromIdToken(result.idToken)
    throwIfOAuthAborted(options.signal, INFERENCE_OPENAI_CODEX_PROVIDER_NAME)
    openAICodexLog('credentials created from callback', {
      resultType: result.type,
      hasAccessToken: Boolean(credentials.access),
      hasRefreshToken: Boolean(credentials.refresh),
      hasAccountId: Boolean(credentials.accountId),
      expiresInMs: credentials.expires - Date.now(),
    })
    await saveOpenAICodexAuth(credentials, options.authPath)
  } finally {
    removeAbortListener?.()
    stopManualWaiter?.()
    server.close()
  }
}

export async function loginToOAuthProvider(
  providerId: InferenceProviderId,
  options: OAuthProviderLoginOptions,
): Promise<void> {
  if (providerId === INFERENCE_OPENAI_CODEX_PROVIDER_ID) {
    await loginToOpenAICodex(options)
    return
  }
  if (providerId === INFERENCE_ANTHROPIC_PROVIDER_ID) {
    await loginToAnthropicOAuth(options)
    return
  }

  throwIfOAuthAborted(options.signal, getInferenceProviderDefinition(providerId).label)
  const { getOAuthProvider } = await import('@earendil-works/pi-ai/oauth')
  throwIfOAuthAborted(options.signal, getInferenceProviderDefinition(providerId).label)
  const provider = getOAuthProvider(providerId)
  const providerLabel = getInferenceProviderDefinition(providerId).label
  if (!provider) {
    throw new Error(`The bundled inference runtime does not expose the ${providerLabel} OAuth provider in this build.`)
  }

  let authUrl: string | undefined
  let openError: Error | undefined
  let stopManualWaiter: (() => void) | undefined

  const handleAuthInfo = (info: OAuthAuthInfo): void => {
    authUrl = info.url
    void options.openExternal(info.url).catch((error) => {
      openError = error instanceof Error ? error : new Error(String(error))
    })
    options.onAuth?.(info)
  }

  const credentials = await provider.login({
    onAuth: handleAuthInfo,
    // Device-code providers (GitHub Copilot) report the verification URL and
    // user code here instead of onAuth.
    onDeviceCode: (info) => {
      options.onDeviceCode?.({
        userCode: info.userCode,
        verificationUri: info.verificationUri,
      })
      const shouldOpenInBrowser = options.shouldOpenDeviceCodeInBrowser?.()
        ?? options.openDeviceCodeInBrowser !== false
      if (shouldOpenInBrowser) {
        handleAuthInfo({
          url: info.verificationUri,
          instructions: `Enter code: ${info.userCode}`,
        })
      }
    },
    onSelect: async (prompt) => {
      const onPrompt = options.onPrompt
      if (!onPrompt) return undefined
      const labels = prompt.options.map((option) => option.label).join(', ')
      const input = (await onPrompt({ message: `${prompt.message} (${labels})` })).trim().toLowerCase()
      return prompt.options.find((option) => (
        option.id.toLowerCase() === input || option.label.toLowerCase() === input
      ))?.id
    },
    onPrompt: options.onPrompt ?? promptNotSupported,
    onProgress: options.onProgress,
    signal: options.signal,
    onManualCodeInput: () => new Promise<string>((resolve, reject) => {
      const timeoutMs = options.timeoutMs ?? INFERENCE_OAUTH_TIMEOUT_MS
      const startedAt = Date.now()
      let settled = false
      let timeout: NodeJS.Timeout
      let removeAbortListener: (() => void) | undefined
      const finish = (settle: () => void) => {
        if (settled) return
        settled = true
        clearInterval(interval)
        clearTimeout(timeout)
        removeAbortListener?.()
        settle()
      }
      const interval = setInterval(() => {
        const currentOpenError = openError
        if (currentOpenError) {
          finish(() => {
            reject(new Error(`Could not open ${providerLabel} OAuth URL${authUrl ? ` (${authUrl})` : ''}: ${currentOpenError.message}`))
          })
        }
      }, 250)
      timeout = setTimeout(() => {
        const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
        finish(() => {
          reject(new Error(`Timed out after ${seconds}s waiting for ${providerLabel} OAuth to finish in the browser.`))
        })
      }, timeoutMs)
      removeAbortListener = addOAuthAbortListener(options.signal, () => {
        finish(() => {
          reject(createOAuthAbortError(providerLabel))
        })
      })
      stopManualWaiter = () => finish(() => resolve(''))
    }),
  }).finally(() => {
    stopManualWaiter?.()
  })

  throwIfOAuthAborted(options.signal, providerLabel)
  await saveOAuthProviderAuth(providerId, credentials, options.authPath)
}
