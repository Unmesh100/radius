import type { BrowserShellBrowserSurface } from '@shared/browser-surfaces/contracts'
import { javaScriptDialogFailureResponse } from '@shared/dialogs/failure-response'
import { handleSelectionTranslationOffer } from '../translation/selection-translation'
import type {
  BrowserShellAuthDialogRequest,
  BrowserShellAuthDialogResponse,
} from '@shared/auth/contracts'
import type {
  BrowserShellJavaScriptDialogKind,
  BrowserShellJavaScriptDialogRequest,
  BrowserShellJavaScriptDialogResponse,
  BrowserShellPageViewportBounds,
} from '@shared/dialogs/contracts'
import type {
  ExternalProtocolDialogRequest,
  ExternalProtocolDialogResponse,
  ProtocolHandlerPickerDialogRequest,
  ProtocolHandlerPickerDialogResponse,
  RepostFormDialogRequest,
  RepostFormDialogResponse,
} from '@shared/navigation/contracts'
import type {
  BrowserShellSecurityInterstitialKind,
  BrowserShellSecurityInterstitialRequest,
  BrowserShellSecurityInterstitialResponse,
} from '@shared/security/contracts'

export type BrowserSurfacePromptRequest = Event & {
  id?: string
  kind?: string
  origin?: string
  defaultAction?: string
  timeoutMs?: number
  payload?: unknown
  respond?: (response?: unknown) => Promise<void> | void
}

type PromptPayload = Record<string, unknown>

export type BrowserSurfacePromptContext = {
  ownerTabId?: number
  pageViewportBounds?: BrowserShellPageViewportBounds
  keyboardActive?: boolean
  trackJavaScriptDialogViewport?: (dialogId: string) => () => void
}

let nextJavaScriptDialogId = 0
const handledJavaScriptPromptEvents = new WeakSet<BrowserSurfacePromptRequest>()
const pendingJavaScriptPrompts = new Set<string>()

function createJavaScriptDialogId(
  prompt: BrowserSurfacePromptRequest,
  kind: BrowserShellJavaScriptDialogKind,
): string {
  nextJavaScriptDialogId += 1
  const sourceId = typeof prompt.id === 'string' && prompt.id.trim()
    ? prompt.id.trim()
    : 'prompt'
  return `javascript-dialog-${kind}-${sourceId}-${nextJavaScriptDialogId}`
}

function payloadRecord(prompt: BrowserSurfacePromptRequest): PromptPayload {
  return prompt.payload && typeof prompt.payload === 'object'
    ? prompt.payload as PromptPayload
    : {}
}

function stringFromPayload(payload: PromptPayload, key: string): string {
  const value = payload[key]
  return typeof value === 'string' ? value : ''
}

function numberFromPayload(payload: PromptPayload, key: string): number {
  const value = payload[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function booleanFromPayload(payload: PromptPayload, key: string): boolean {
  return payload[key] === true
}

function optionalBooleanFromPayload(payload: PromptPayload, key: string): boolean | undefined {
  const value = payload[key]
  return typeof value === 'boolean' ? value : undefined
}

function browserSurfaceFromPayload(
  payload: PromptPayload,
): BrowserShellBrowserSurface | undefined {
  const value = payload.browserSurface
  return value && typeof value === 'object'
    ? value as BrowserShellBrowserSurface
    : undefined
}

async function respond(
  prompt: BrowserSurfacePromptRequest,
  response?: unknown,
): Promise<void> {
  await prompt.respond?.(response)
}

async function respondToJavaScriptDialog(
  prompt: BrowserSurfacePromptRequest,
  kind: BrowserShellJavaScriptDialogKind,
  response: BrowserShellJavaScriptDialogResponse,
): Promise<void> {
  // Chromium already closed this exact prompt (navigation, debugger or teardown).
  if (response.action === 'closed') return
  if (kind === 'alert') {
    await respond(prompt, { accept: true })
    return
  }
  if (kind === 'prompt') {
    await respond(prompt, {
      accept: response.action === 'accept',
      ...(response.action === 'accept' && response.value !== undefined
        ? { value: response.value }
        : {}),
    })
    return
  }
  await respond(prompt, { accept: response.action === 'accept' })
}

function javaScriptDialogKind(kind: string): BrowserShellJavaScriptDialogKind | null {
  switch (kind) {
    case 'js-alert':
      return 'alert'
    case 'js-confirm':
      return 'confirm'
    case 'js-prompt':
      return 'prompt'
    case 'js-beforeunload':
      return 'beforeunload'
    default:
      return null
  }
}

function handleJavaScriptPrompt(
  prompt: BrowserSurfacePromptRequest,
  payload: PromptPayload,
  context: BrowserSurfacePromptContext,
): boolean {
  const kind = javaScriptDialogKind(String(prompt.kind || ''))
  if (!kind) return false

  const ownerTabId = context.ownerTabId ?? browserSurfaceFromPayload(payload)?.ownerTabId
  const nativePromptId = typeof prompt.id === 'string' ? prompt.id.trim() : ''
  // Native prompt ids are scoped to a guest. Do not merge independent split-pane
  // dialogs, or guess an owner for older/id-less prompt events.
  const promptKey = nativePromptId && typeof ownerTabId === 'number' &&
    Number.isInteger(ownerTabId) && ownerTabId > 0
    ? `${ownerTabId}:${nativePromptId}`
    : undefined
  const alreadyHandled = handledJavaScriptPromptEvents.has(prompt) ||
    (promptKey !== undefined && pendingJavaScriptPrompts.has(promptKey))
  handledJavaScriptPromptEvents.add(prompt)
  if (alreadyHandled) {
    return true
  }
  if (promptKey !== undefined) pendingJavaScriptPrompts.add(promptKey)

  const showJavaScriptDialog = window.browserShell?.showJavaScriptDialog
  const fallback = javaScriptDialogFailureResponse(kind)
  void (async () => {
    let response = fallback
    let stopTrackingViewport = () => {}
    try {
      if (typeof showJavaScriptDialog === 'function') {
        const dialogId = createJavaScriptDialogId(prompt, kind)
        const request: BrowserShellJavaScriptDialogRequest = {
          dialogId,
          kind,
          origin: prompt.origin || '',
          ...(typeof ownerTabId === 'number' ? { ownerTabId } : {}),
          presentationScope: 'page',
          browserSurface: browserSurfaceFromPayload(payload) as BrowserShellJavaScriptDialogRequest['browserSurface'],
          message: stringFromPayload(payload, 'message'),
          defaultValue: stringFromPayload(payload, 'defaultValue'),
          isReload: booleanFromPayload(payload, 'isReload'),
          ...(context.pageViewportBounds
            ? { pageViewportBounds: context.pageViewportBounds }
            : {}),
          keyboardActive: context.keyboardActive === true,
        }
        const dialogPromise = showJavaScriptDialog(request)
        try {
          stopTrackingViewport = context.trackJavaScriptDialogViewport?.(dialogId) ?? (() => {})
        } catch (error) {
          console.warn('[browser-surface-prompts] failed to track JavaScript dialog viewport', error)
        }
        response = await dialogPromise
      }
    } catch (error) {
      console.warn('[browser-surface-prompts] failed to handle JavaScript prompt', error)
    }
    try {
      // A rejected native response is not a presentation failure. Never send a
      // second (fallback) decision after already attempting to answer the prompt.
      await respondToJavaScriptDialog(prompt, kind, response)
    } catch (error) {
      console.warn('[browser-surface-prompts] failed to respond to JavaScript prompt', error)
    } finally {
      if (promptKey !== undefined) pendingJavaScriptPrompts.delete(promptKey)
      try {
        stopTrackingViewport()
      } catch (error) {
        console.warn('[browser-surface-prompts] failed to stop JavaScript dialog viewport tracking', error)
      }
    }
  })()
  return true
}

function handleAuthPrompt(
  prompt: BrowserSurfacePromptRequest,
  payload: PromptPayload,
): boolean {
  const rawKind = String(prompt.kind || '')
  if (rawKind !== 'auth-http' && rawKind !== 'auth-proxy') return false

  const showAuthDialog = window.browserShell?.showAuthDialog
  if (typeof showAuthDialog !== 'function') {
    void respond(prompt, { accept: false })
    return true
  }

  const request: BrowserShellAuthDialogRequest = {
    kind: rawKind === 'auth-proxy' ? 'proxy' : 'http',
    origin: prompt.origin || '',
    browserSurface: browserSurfaceFromPayload(payload),
    scheme: stringFromPayload(payload, 'scheme'),
    realm: stringFromPayload(payload, 'realm'),
    host: stringFromPayload(payload, 'host'),
    port: numberFromPayload(payload, 'port'),
    isProxy: booleanFromPayload(payload, 'isProxy'),
    url: stringFromPayload(payload, 'url'),
    firstAttempt: booleanFromPayload(payload, 'firstAttempt'),
  }

  const toPromptResponse = (response: BrowserShellAuthDialogResponse): Record<string, unknown> => {
    if (response.action !== 'credentials') return { accept: false }
    return {
      accept: true,
      username: response.username,
      password: response.password,
    }
  }
  void showAuthDialog(request)
    .then((response) => respond(prompt, toPromptResponse(response)))
    .catch((error) => {
      console.warn('[browser-surface-prompts] failed to handle auth prompt', error)
      void respond(prompt, { accept: false })
    })
  return true
}

function securityKind(kind: string): BrowserShellSecurityInterstitialKind | null {
  if (!kind.startsWith('interstitial-')) return null
  const value = kind.slice('interstitial-'.length)
  switch (value) {
    case 'captive-portal':
    case 'https-only-mode':
    case 'insecure-form':
    case 'lookalike-url':
    case 'malicious-site':
    case 'mixed-form':
    case 'ssl-error':
      return value
    default:
      return null
  }
}

function certInfoFromPayload(payload: PromptPayload): BrowserShellSecurityInterstitialRequest['certInfo'] {
  const value = payload.certInfo
  if (!value || typeof value !== 'object') return undefined
  const cert = value as Record<string, unknown>
  return {
    subject: typeof cert.subject === 'string' ? cert.subject : '',
    issuer: typeof cert.issuer === 'string' ? cert.issuer : '',
    serialNumber: typeof cert.serialNumber === 'string' ? cert.serialNumber : '',
    validFrom: typeof cert.validFrom === 'number' ? cert.validFrom : 0,
    validTo: typeof cert.validTo === 'number' ? cert.validTo : 0,
    fingerprint: typeof cert.fingerprint === 'string' ? cert.fingerprint : '',
    isCA: cert.isCA === true,
    isTrustedRoot: cert.isTrustedRoot === true,
  }
}

function handleSecurityPrompt(
  prompt: BrowserSurfacePromptRequest,
  payload: PromptPayload,
): boolean {
  const kind = securityKind(String(prompt.kind || ''))
  if (!kind) return false

  const isMainFrameRequest = optionalBooleanFromPayload(payload, 'isMainFrameRequest')
  if (kind === 'ssl-error' && isMainFrameRequest === false) {
    void respond(prompt, { proceed: false })
    return true
  }

  const showSecurityInterstitial = window.browserShell?.showSecurityInterstitial
  if (typeof showSecurityInterstitial !== 'function') {
    void respond(prompt, kind === 'captive-portal' ? { acknowledged: true } : { proceed: false })
    return true
  }

  const request: BrowserShellSecurityInterstitialRequest = {
    kind,
    origin: prompt.origin || '',
    browserSurface: browserSurfaceFromPayload(payload),
    url: stringFromPayload(payload, 'url'),
    certError: stringFromPayload(payload, 'certError'),
    certInfo: certInfoFromPayload(payload),
    isMainFrameRequest,
    strictEnforcement: booleanFromPayload(payload, 'strictEnforcement'),
    loginUrl: stringFromPayload(payload, 'loginUrl'),
    fallbackUrl: stringFromPayload(payload, 'fallbackUrl'),
    upgradedUrl: stringFromPayload(payload, 'upgradedUrl'),
    mode: stringFromPayload(payload, 'mode'),
    netErrorCode: numberFromPayload(payload, 'netErrorCode'),
    formAction: stringFromPayload(payload, 'formAction'),
    sourceOrigin: stringFromPayload(payload, 'sourceOrigin'),
    threat: stringFromPayload(payload, 'threat'),
    suggestedUrl: stringFromPayload(payload, 'suggestedUrl'),
    lookalikeTarget: stringFromPayload(payload, 'lookalikeTarget'),
  }

  const toPromptResponse = (
    response: BrowserShellSecurityInterstitialResponse,
  ): Record<string, unknown> => {
    if (response.action === 'acknowledge') return { acknowledged: true }
    if (response.action !== 'proceed') return { proceed: false }
    return {
      proceed: true,
      ...(typeof response.persist === 'boolean' ? { persist: response.persist } : {}),
    }
  }
  void showSecurityInterstitial(request)
    .then((response) => respond(prompt, toPromptResponse(response)))
    .catch((error) => {
      console.warn('[browser-surface-prompts] failed to handle security prompt', error)
      void respond(prompt, kind === 'captive-portal' ? { acknowledged: true } : { proceed: false })
    })
  return true
}

function handleNavigationPrompt(
  prompt: BrowserSurfacePromptRequest,
  payload: PromptPayload,
): boolean {
  const kind = String(prompt.kind || '')

  if (kind === 'nav-external-protocol') {
    const showDialog = window.browserShell?.showExternalProtocolDialog
    if (typeof showDialog !== 'function') {
      void respond(prompt, { accept: false })
      return true
    }
    const request: ExternalProtocolDialogRequest = {
      origin: prompt.origin || '',
      url: stringFromPayload(payload, 'url'),
      scheme: stringFromPayload(payload, 'scheme'),
      initiatingOrigin: stringFromPayload(payload, 'initiatingOrigin'),
      browserSurface: browserSurfaceFromPayload(payload) as ExternalProtocolDialogRequest['browserSurface'],
    }
    void showDialog(request)
      .then((response: ExternalProtocolDialogResponse) =>
        respond(prompt, {
          accept: response.action === 'open',
          rememberChoice: response.action === 'open' && response.rememberChoice === true,
        }))
      .catch((error) => {
        console.warn('[browser-surface-prompts] failed to handle external protocol prompt', error)
        void respond(prompt, { accept: false })
      })
    return true
  }

  if (kind === 'nav-intent-picker') {
    const showDialog = window.browserShell?.showProtocolHandlerPickerDialog
    if (typeof showDialog !== 'function') {
      void respond(prompt, { handlerIndex: null })
      return true
    }
    const handlers = Array.isArray(payload.handlers)
      ? payload.handlers.map((handler) => {
        const record = handler && typeof handler === 'object'
          ? handler as Record<string, unknown>
          : {}
        return {
          protocol: typeof record.protocol === 'string' ? record.protocol : '',
          url: typeof record.url === 'string' ? record.url : '',
          isDefault: record.isDefault === true,
        }
      })
      : []
    const request: ProtocolHandlerPickerDialogRequest = {
      origin: prompt.origin || '',
      url: stringFromPayload(payload, 'url'),
      handlers,
      browserSurface: browserSurfaceFromPayload(payload) as ProtocolHandlerPickerDialogRequest['browserSurface'],
    }
    void showDialog(request)
      .then((response: ProtocolHandlerPickerDialogResponse) =>
        respond(prompt, {
          handlerIndex: response.action === 'select' ? response.handlerIndex : null,
        }))
      .catch((error) => {
        console.warn('[browser-surface-prompts] failed to handle intent picker prompt', error)
        void respond(prompt, { handlerIndex: null })
      })
    return true
  }

  if (kind === 'nav-repost-form') {
    const showDialog = window.browserShell?.showRepostFormDialog
    if (typeof showDialog !== 'function') {
      void respond(prompt, { repost: false })
      return true
    }
    const request: RepostFormDialogRequest = {
      origin: prompt.origin || '',
      url: stringFromPayload(payload, 'url'),
      method: 'POST',
      browserSurface: browserSurfaceFromPayload(payload) as RepostFormDialogRequest['browserSurface'],
    }
    void showDialog(request)
      .then((response: RepostFormDialogResponse) =>
        respond(prompt, { repost: response.action === 'repost' }))
      .catch((error) => {
        console.warn('[browser-surface-prompts] failed to handle repost form prompt', error)
        void respond(prompt, { repost: false })
      })
    return true
  }

  return false
}

function isHandledElsewhere(kind: string): boolean {
  return kind.startsWith('permission-') ||
    kind.startsWith('chooser-') ||
    kind === 'download-danger-warning' ||
    kind === 'download-mixed-content-warning' ||
    kind === 'pwa-install' ||
    kind === 'extension-install' ||
    kind === 'nav-pwa-launch'
}

function defaultPromptResponse(kind: string, defaultAction?: string): unknown {
  if (kind === 'files-fsa-restored-permission' || kind === 'files-fsa-write-permission') {
    return { decision: 'deny' }
  }
  if (kind.startsWith('files-')) return { cancelled: true }
  if (kind === 'nav-popup-blocked') return { allow: false }
  if (kind === 'nav-alternate-nav') return { action: 'dismiss' }
  if (kind === 'payment-request') return { accept: false }
  if (kind === 'translation-offer') return { translate: false }
  if (defaultAction === 'accept') return { accept: true, proceed: true }
  if (defaultAction === 'deny') return { accept: false, proceed: false }
  return { accept: false }
}

export function respondToBrowserSurfacePrompt(
  prompt: BrowserSurfacePromptRequest,
  context: BrowserSurfacePromptContext = {},
): boolean {
  const payload = payloadRecord(prompt)
  const kind = String(prompt.kind || '')
  if (!kind || typeof prompt.respond !== 'function') return false

  if (handleJavaScriptPrompt(prompt, payload, context)) return true
  if (handleAuthPrompt(prompt, payload)) return true
  if (handleSecurityPrompt(prompt, payload)) return true
  if (handleNavigationPrompt(prompt, payload)) return true
  if (handleSelectionTranslationOffer(prompt, payload, context.ownerTabId)) return true
  if (isHandledElsewhere(kind)) return false
  void respond(prompt, defaultPromptResponse(kind, prompt.defaultAction))
  return true
}
