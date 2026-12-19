import * as React from 'react'
import { GithubOriginalIcon, GoogleOriginalIcon } from '@devicon/react'
import { ArrowLeft, Eye, EyeOff } from 'lucide-react'

import {
  type BrowserShellWorkOSAuthPasswordResult,
  type BrowserShellWorkOSAuthSession,
  type BrowserShellWorkOSAuthPendingEmailVerification,
} from '@shared/workos-auth/contracts'
import { AUTH_LEGAL_DOCUMENTS, type AuthLegalDocument } from '@shared/workos-auth/legal-documents'
import { rendererAuthSessionStore } from '@renderer/features/auth/renderer-auth-session-store'
import '@renderer/shared/styles/auth-gate-assets.css'

const NUX_AUTH_BACKDROP_GRID_SIZE = 32
const NUX_AUTH_BACKDROP_GLOW_RADIUS = 128
const NUX_AUTH_BACKDROP_COLORS = [
  [0.30, 0.45, 0.55],
  [0.66, 0.38, 0.25],
  [0.48, 0.50, 0.31],
  [0.56, 0.43, 0.54],
] as const

type PendingAction = 'password' | 'google' | 'github' | 'signup' | 'verify-email' | null
type AuthMode = 'signin' | 'signup'
type EmailVerificationState = {
  pendingAuthenticationToken: string
  email: string
  mode: AuthMode
}

function nuxAuthBackdropCellHash(column: number, row: number, salt: number): number {
  const x = Math.imul(column, 0x9E3779B1) >>> 0
  const y = Math.imul(row, 0x85EBCA77) >>> 0
  let value = (x ^ y ^ salt) >>> 0
  value = (value ^ (value >>> 16)) >>> 0
  value = Math.imul(value, 0x7FEB352D) >>> 0
  value = (value ^ (value >>> 15)) >>> 0
  value = Math.imul(value, 0x846CA68B) >>> 0
  return (value ^ (value >>> 16)) >>> 0
}

function nuxAuthBackdropCellIntensity(
  pointer: { x: number; y: number },
  centerX: number,
  centerY: number,
  pointerInside: boolean,
  reduceMotion: boolean,
): number {
  if (!pointerInside || reduceMotion) return 0
  return Math.max(
    0,
    1 - Math.hypot(pointer.x - centerX, pointer.y - centerY) / NUX_AUTH_BACKDROP_GLOW_RADIUS,
  )
}

function NuxAuthBackdrop() {
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const pointerRef = React.useRef({ inside: false, x: -10_000, y: -10_000 })
  const animationFrameRef = React.useRef<number | null>(null)

  const draw = React.useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const bounds = canvas.getBoundingClientRect()
    const width = Math.max(1, Math.round(bounds.width))
    const height = Math.max(1, Math.round(bounds.height))
    const scale = Math.max(1, window.devicePixelRatio || 1)
    const pixelWidth = Math.ceil(width * scale)
    const pixelHeight = Math.ceil(height * scale)
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth
      canvas.height = pixelHeight
    }

    const context = canvas.getContext('2d')
    if (!context) return
    context.setTransform(scale, 0, 0, scale, 0, 0)
    context.clearRect(0, 0, width, height)
    context.fillStyle = '#1a1a1a'
    context.fillRect(0, 0, width, height)

    const columns = Math.ceil(width / NUX_AUTH_BACKDROP_GRID_SIZE) + 1
    const rows = Math.ceil(height / NUX_AUTH_BACKDROP_GRID_SIZE) + 1
    const pointer = pointerRef.current
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const seed = nuxAuthBackdropCellHash(column, row, 0x51F15EED)
        if ((seed % 100) >= 42) continue

        const cellX = column * NUX_AUTH_BACKDROP_GRID_SIZE + 0.5
        const cellY = row * NUX_AUTH_BACKDROP_GRID_SIZE + 0.5
        const centerX = cellX + NUX_AUTH_BACKDROP_GRID_SIZE / 2
        const centerY = cellY + NUX_AUTH_BACKDROP_GRID_SIZE / 2
        const intensity = nuxAuthBackdropCellIntensity(
          pointer,
          centerX,
          centerY,
          pointer.inside,
          reduceMotion,
        )
        const kind = nuxAuthBackdropCellHash(column, row, 0xA17E57) % 12

        if (kind <= 1) {
          const [red, green, blue] = NUX_AUTH_BACKDROP_COLORS[seed % NUX_AUTH_BACKDROP_COLORS.length]
          context.fillStyle = `rgb(${red * 255} ${green * 255} ${blue * 255} / ${0.24 + intensity * 0.42})`
          context.fillRect(cellX + 1, cellY + 1, NUX_AUTH_BACKDROP_GRID_SIZE - 2, NUX_AUTH_BACKDROP_GRID_SIZE - 2)
        } else if (kind === 2) {
          context.fillStyle = `rgb(255 255 255 / ${0.09 + intensity * 0.32})`
          for (let dotY = 0; dotY < 6; dotY += 1) {
            for (let dotX = 0; dotX < 6; dotX += 1) {
              if (((dotX + dotY + (seed & 1)) % 2) !== 0) continue
              context.fillRect(cellX + 2 + dotX * 5, cellY + 2 + dotY * 5, 3, 3)
            }
          }
        } else if (intensity > 0) {
          context.fillStyle = `rgb(255 255 255 / ${intensity * 0.05})`
          context.fillRect(cellX + 1, cellY + 1, NUX_AUTH_BACKDROP_GRID_SIZE - 2, NUX_AUTH_BACKDROP_GRID_SIZE - 2)
        }

        context.strokeStyle = `rgb(255 255 255 / ${0.08 + intensity * 0.22})`
        context.lineWidth = 1
        context.strokeRect(cellX, cellY, NUX_AUTH_BACKDROP_GRID_SIZE, NUX_AUTH_BACKDROP_GRID_SIZE)
      }
    }
  }, [])

  const scheduleDraw = React.useCallback(() => {
    if (animationFrameRef.current !== null) return
    animationFrameRef.current = window.requestAnimationFrame(() => {
      animationFrameRef.current = null
      draw()
    })
  }, [draw])

  React.useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined

    const resizeObserver = new ResizeObserver(scheduleDraw)
    const reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    resizeObserver.observe(canvas)
    reduceMotionQuery.addEventListener('change', scheduleDraw)
    scheduleDraw()

    return () => {
      resizeObserver.disconnect()
      reduceMotionQuery.removeEventListener('change', scheduleDraw)
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current)
        animationFrameRef.current = null
      }
    }
  }, [scheduleDraw])

  const updatePointer = React.useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    pointerRef.current = {
      inside: true,
      x: event.clientX - bounds.left,
      y: event.clientY - bounds.top,
    }
    scheduleDraw()
  }, [scheduleDraw])

  return (
    <aside className="radius-auth-gate__image-pane" aria-hidden="true">
      <canvas
        className="radius-auth-gate__image-canvas"
        onPointerEnter={updatePointer}
        onPointerMove={updatePointer}
        onPointerLeave={() => {
          pointerRef.current = { inside: false, x: -10_000, y: -10_000 }
          scheduleDraw()
        }}
        ref={canvasRef}
      />
    </aside>
  )
}

function startupDebug(event: string, detail: Record<string, unknown> = {}): void {
  const payload = {
    event,
    source: 'renderer:auth-gate',
    at: new Date().toISOString(),
    performanceNowMs: Math.round(performance.now()),
    href: window.location.href,
    readyState: document.readyState,
    ...detail,
  }
  try {
    console.info('[browser-shell:startup]', JSON.stringify(payload))
  } catch {
    console.info('[browser-shell:startup]', event, detail)
  }
}

type AuthFormProps = {
  busy?: boolean
  description?: React.ReactNode
  error?: string | null
  initialMode?: AuthMode
  onAuthenticated?: (session: BrowserShellWorkOSAuthSession) => void
  onClearError?: () => void
  /** Verification started elsewhere (e.g. Settings OAuth) that this form should finish. */
  pendingEmailVerification?: BrowserShellWorkOSAuthPendingEmailVerification | null
  requireTerms?: boolean
  showSocialAuth?: boolean
}

function getPasswordAuthErrorMessage(
  result: BrowserShellWorkOSAuthPasswordResult,
  mode: AuthMode,
  email: string,
): string {
  if (result.success) return ''
  if (result.reason === 'email-verification-required') {
    return result.error || 'Check your email for the verification code to finish creating your account.'
  }

  const rawError = result.error.trim()
  const lower = rawError.toLowerCase()
  if (mode === 'signup') {
    if (lower.includes('account already exists')) return rawError
    if (lower.includes('invalid credentials')) {
      return `An account already exists for ${email}. Sign in instead, or use the Google or GitHub button if that is how you created the account.`
    }
    if (lower.includes('stronger password') || lower.includes('password')) {
      return rawError || 'Use a stronger password and try again.'
    }
    return rawError || 'Radius could not create that account. Check your details and try again.'
  }

  if (
    lower.includes('invalid credentials') ||
    lower.includes('invalid email or password')
  ) {
    return 'That email and password do not match. Check your password, or use the provider you used to create the account.'
  }

  return rawError || 'Radius could not sign in with those credentials.'
}

export function AuthForm({
  busy: externalBusy = false,
  description = null,
  error: externalError = null,
  initialMode = 'signup',
  onAuthenticated,
  onClearError,
  pendingEmailVerification: externalEmailVerification = null,
  requireTerms = false,
  showSocialAuth = true,
}: AuthFormProps) {
  const [pending, setPending] = React.useState<PendingAction>(null)
  const [mode, setMode] = React.useState<AuthMode>('signup')
  const [email, setEmail] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [confirmPassword, setConfirmPassword] = React.useState('')
  const [showPassword, setShowPassword] = React.useState(false)
  const [termsAccepted, setTermsAccepted] = React.useState(false)
  const [emailVerification, setEmailVerification] = React.useState<EmailVerificationState | null>(null)
  const [verificationCode, setVerificationCode] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const [legalError, setLegalError] = React.useState<string | null>(null)
  const busy = externalBusy || pending !== null
  const isSignup = mode === 'signup'
  const isVerifyingEmail = emailVerification !== null
  const visibleError = error ?? externalError

  const openLegalDocument = async (document: AuthLegalDocument) => {
    setLegalError(null)
    try {
      if (await window.browserShell.auth.openLegalDocument(document)) return
    } catch {
      // Preserve the current credential/verification step when opening fails.
    }
    setLegalError('Radius could not open this document. You can copy its link and open it in your browser.')
  }

  React.useEffect(() => {
    setMode(initialMode)
  }, [initialMode])

  React.useEffect(() => {
    if (!externalEmailVerification?.pendingAuthenticationToken) return
    setEmailVerification((current) => (
      current?.pendingAuthenticationToken === externalEmailVerification.pendingAuthenticationToken
        ? current
        : {
            pendingAuthenticationToken: externalEmailVerification.pendingAuthenticationToken,
            email: externalEmailVerification.email,
            mode: 'signin',
          }
    ))
    setVerificationCode('')
    setError(null)
  }, [externalEmailVerification])

  const startPasswordAuth = React.useCallback(async () => {
    const trimmedEmail = email.trim()
    if (!trimmedEmail || !password) {
      setError('Enter your email and password.')
      return
    }
    if (mode === 'signup' && password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    if (requireTerms && mode === 'signup' && !termsAccepted) {
      setError('Read and accept the terms before creating an account.')
      return
    }
    setPending(mode === 'signup' ? 'signup' : 'password')
    setError(null)
    try {
      const request = {
        email: trimmedEmail,
        password,
      }
      const result = mode === 'signup'
        ? await window.browserShell.auth.passwordSignUp(request)
        : await window.browserShell.auth.passwordSignIn(request)
      if (result.success) {
        onAuthenticated?.(result.session)
        setPassword('')
        setConfirmPassword('')
        setVerificationCode('')
        setEmailVerification(null)
        return
      }

      if (result.reason === 'email-verification-required') {
        setEmailVerification({
          pendingAuthenticationToken: result.pendingAuthenticationToken,
          email: result.email || trimmedEmail,
          mode,
        })
        setVerificationCode('')
        setError(null)
        return
      }

      setError(getPasswordAuthErrorMessage(result, mode, trimmedEmail))
    } catch (caught) {
      setError(caught instanceof Error
        ? caught.message
        : `Radius could not ${mode === 'signup' ? 'create that account' : 'sign in with those credentials'}.`)
    } finally {
      setPending(null)
    }
  }, [confirmPassword, email, mode, onAuthenticated, password, requireTerms, termsAccepted])

  const startEmailVerification = React.useCallback(async () => {
    if (!emailVerification) return
    const trimmedCode = verificationCode.trim()
    if (!trimmedCode) {
      setError('Enter the verification code from your email.')
      return
    }

    setPending('verify-email')
    setError(null)
    try {
      const result = await window.browserShell.auth.verifyEmail({
        pendingAuthenticationToken: emailVerification.pendingAuthenticationToken,
        code: trimmedCode,
      })
      if (result.success) {
        onAuthenticated?.(result.session)
        setPassword('')
        setConfirmPassword('')
        setVerificationCode('')
        setEmailVerification(null)
        return
      }

      if (result.reason === 'email-verification-required') {
        setEmailVerification({
          pendingAuthenticationToken: result.pendingAuthenticationToken,
          email: result.email || emailVerification.email,
          mode: emailVerification.mode,
        })
      }
      setError(result.error || 'Radius could not verify that code. Check the email and try again.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Radius could not verify that code.')
    } finally {
      setPending(null)
    }
  }, [emailVerification, onAuthenticated, verificationCode])

  const goBackToCredentialStep = React.useCallback(() => {
    if (emailVerification) {
      setMode(emailVerification.mode)
      setEmail(emailVerification.email)
    }
    setEmailVerification(null)
    setVerificationCode('')
    setError(null)
  }, [emailVerification])

  const startGoogleAuth = React.useCallback(async () => {
    const debugRequestId = `oauth-google-${crypto.randomUUID()}`
    const startedAt = performance.now()
    startupDebug('auth-gate:oauth:start', {
      debugRequestId,
      provider: 'GoogleOAuth',
      hasLoginHint: Boolean(email.trim()),
    })
    onClearError?.()
    setPending('google')
    setError(null)
    try {
      const result = await window.browserShell.auth.signIn({
        debugRequestId,
        provider: 'GoogleOAuth',
        loginHint: email.trim() || undefined,
      })
      startupDebug('auth-gate:oauth:resolved', {
        debugRequestId,
        provider: 'GoogleOAuth',
        elapsedMs: Math.round(performance.now() - startedAt),
        success: result.success,
        authenticated: result.success ? result.session?.authenticated === true : false,
        pendingExternalBrowser: result.success ? result.pendingExternalBrowser === true : false,
        error: result.success ? undefined : result.error,
      })
      if (!result.success) {
        if (result.pendingEmailVerification) {
          setEmailVerification({
            pendingAuthenticationToken: result.pendingEmailVerification.pendingAuthenticationToken,
            email: result.pendingEmailVerification.email || email.trim(),
            mode,
          })
          setVerificationCode('')
          return
        }
        setError(result.error)
      }
    } catch (caught) {
      startupDebug('auth-gate:oauth:rejected', {
        debugRequestId,
        provider: 'GoogleOAuth',
        elapsedMs: Math.round(performance.now() - startedAt),
        error: caught instanceof Error
          ? { name: caught.name, message: caught.message, stack: caught.stack }
          : { message: String(caught) },
      })
      setError(caught instanceof Error ? caught.message : 'Radius could not open Google sign in.')
    } finally {
      startupDebug('auth-gate:oauth:finally', {
        debugRequestId,
        provider: 'GoogleOAuth',
        elapsedMs: Math.round(performance.now() - startedAt),
      })
      setPending(null)
    }
  }, [email, mode, onClearError])

  const startGitHubAuth = React.useCallback(async () => {
    const debugRequestId = `oauth-github-${crypto.randomUUID()}`
    const startedAt = performance.now()
    startupDebug('auth-gate:oauth:start', {
      debugRequestId,
      provider: 'GitHubOAuth',
      hasLoginHint: Boolean(email.trim()),
    })
    onClearError?.()
    setPending('github')
    setError(null)
    try {
      const result = await window.browserShell.auth.signIn({
        debugRequestId,
        provider: 'GitHubOAuth',
        loginHint: email.trim() || undefined,
      })
      startupDebug('auth-gate:oauth:resolved', {
        debugRequestId,
        provider: 'GitHubOAuth',
        elapsedMs: Math.round(performance.now() - startedAt),
        success: result.success,
        authenticated: result.success ? result.session?.authenticated === true : false,
        pendingExternalBrowser: result.success ? result.pendingExternalBrowser === true : false,
        error: result.success ? undefined : result.error,
      })
      if (!result.success) {
        if (result.pendingEmailVerification) {
          setEmailVerification({
            pendingAuthenticationToken: result.pendingEmailVerification.pendingAuthenticationToken,
            email: result.pendingEmailVerification.email || email.trim(),
            mode,
          })
          setVerificationCode('')
          return
        }
        setError(result.error)
      }
    } catch (caught) {
      startupDebug('auth-gate:oauth:rejected', {
        debugRequestId,
        provider: 'GitHubOAuth',
        elapsedMs: Math.round(performance.now() - startedAt),
        error: caught instanceof Error
          ? { name: caught.name, message: caught.message, stack: caught.stack }
          : { message: String(caught) },
      })
      setError(caught instanceof Error ? caught.message : 'Radius could not open GitHub sign in.')
    } finally {
      startupDebug('auth-gate:oauth:finally', {
        debugRequestId,
        provider: 'GitHubOAuth',
        elapsedMs: Math.round(performance.now() - startedAt),
      })
      setPending(null)
    }
  }, [email, mode, onClearError])

  return (
    <form
      className="radius-auth-gate__card"
      data-auth-mode={mode}
      data-auth-step={emailVerification ? 'verify-email' : 'credentials'}
      onSubmit={(event) => {
        event.preventDefault()
        onClearError?.()
        if (emailVerification) {
          void startEmailVerification()
        } else {
          void startPasswordAuth()
        }
      }}
    >
      {emailVerification ? (
        <div className="radius-auth-gate__credential-stack">
          <div className="radius-auth-gate__title-row">
            <button
              aria-label={emailVerification.mode === 'signup' ? 'Back to create account' : 'Back to sign in'}
              className="radius-auth-gate__back-button"
              disabled={busy}
              onClick={goBackToCredentialStep}
              type="button"
            >
              <ArrowLeft aria-hidden="true" size={18} strokeWidth={1.9} />
            </button>
            <h1 className="radius-auth-gate__title">Verify email</h1>
          </div>

          <p className="radius-auth-gate__hint">
            <span>A verification code has been sent to</span>
            <span>{emailVerification.email}</span>
          </p>

          <label className="radius-auth-gate__field">
            <input
              aria-label="Verification code"
              autoComplete="one-time-code"
              disabled={busy}
              inputMode="numeric"
              name="verification-code"
              onChange={(event) => setVerificationCode(event.currentTarget.value)}
              placeholder=" "
              type="text"
              value={verificationCode}
            />
            <span>Verification code</span>
          </label>

          <button className="radius-auth-gate__primary" disabled={busy} type="submit">
            {pending === 'verify-email' ? 'Verifying...' : 'Verify email'}
          </button>
        </div>
      ) : (
        <div className="radius-auth-gate__credential-stack">
          <h1 className="radius-auth-gate__title">{isSignup ? 'Create an account' : 'Sign in'}</h1>
          {description ? (
            <p className="radius-auth-gate__description">{description}</p>
          ) : null}

          <label className="radius-auth-gate__field">
            <input
              aria-label="Email"
              autoComplete="email"
              disabled={busy}
              name="email"
              onChange={(event) => setEmail(event.currentTarget.value)}
              placeholder=" "
              type="email"
              value={email}
            />
            <span>Email</span>
          </label>

          <label className="radius-auth-gate__field">
            <input
              aria-label="Password"
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              disabled={busy}
              name="password"
              onChange={(event) => setPassword(event.currentTarget.value)}
              placeholder=" "
              type={showPassword ? 'text' : 'password'}
              value={password}
            />
            <span>Password</span>
            <button
              type="button"
              className="radius-auth-gate__password-toggle"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              disabled={busy}
              onClick={() => setShowPassword((current) => !current)}
            >
              {showPassword ? (
                <EyeOff aria-hidden="true" size={17} strokeWidth={1.9} />
              ) : (
                <Eye aria-hidden="true" size={17} strokeWidth={1.9} />
              )}
            </button>
          </label>

          <div
            className="radius-auth-gate__confirm-slot"
            data-visible={isSignup ? 'true' : 'false'}
            aria-hidden={!isSignup}
          >
            <label className="radius-auth-gate__field">
              <input
                aria-label="Confirm Password"
                autoComplete="new-password"
                disabled={busy || !isSignup}
                name="confirm-password"
                onChange={(event) => setConfirmPassword(event.currentTarget.value)}
                placeholder=" "
                tabIndex={isSignup ? 0 : -1}
                type={showPassword ? 'text' : 'password'}
                value={confirmPassword}
              />
              <span>Confirm Password</span>
              <button
                type="button"
                className="radius-auth-gate__password-toggle"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                disabled={busy || !isSignup}
                onClick={() => setShowPassword((current) => !current)}
              >
                {showPassword ? (
                  <EyeOff aria-hidden="true" size={17} strokeWidth={1.9} />
                ) : (
                  <Eye aria-hidden="true" size={17} strokeWidth={1.9} />
                )}
              </button>
            </label>
          </div>

          {requireTerms && isSignup ? (
            <label className="radius-auth-gate__terms">
              <input
                checked={termsAccepted}
                disabled={busy}
                onChange={(event) => setTermsAccepted(event.currentTarget.checked)}
                type="checkbox"
              />
              <span>I have read the Terms of Service and Privacy Policy</span>
            </label>
          ) : null}

          <button className="radius-auth-gate__primary" disabled={busy} type="submit">
            {pending === 'signup'
              ? 'Creating account...'
              : pending === 'password'
                ? 'Signing in...'
                : isSignup ? 'Create an account' : 'Sign in'}
          </button>
        </div>
      )}

      {!isVerifyingEmail ? (
        <div className="radius-auth-gate__lower">
          {showSocialAuth ? (
            <>
              <div className="radius-auth-gate__divider" aria-hidden="true">
                <span />
                <strong>OR</strong>
                <span />
              </div>

              <div className="radius-auth-gate__social-row">
                <button
                  className="radius-auth-gate__secondary"
                  disabled={busy}
                  onClick={() => {
                    void startGoogleAuth()
                  }}
                  type="button"
                >
                  <GoogleOriginalIcon className="radius-auth-gate__provider-icon" aria-hidden="true" />
                  {pending === 'google' ? 'Opening...' : 'Google'}
                </button>

                <button
                  className="radius-auth-gate__secondary"
                  disabled={busy}
                  onClick={() => {
                    void startGitHubAuth()
                  }}
                  type="button"
                >
                  <GithubOriginalIcon className="radius-auth-gate__provider-icon" aria-hidden="true" />
                  {pending === 'github' ? 'Opening...' : 'GitHub'}
                </button>
              </div>
            </>
          ) : null}

          <p className="radius-auth-gate__signup">
            {isSignup ? 'Already have an account?' : 'Don\'t have an account?'}{' '}
            <button
              disabled={busy}
              onClick={() => {
                setMode((current) => current === 'signin' ? 'signup' : 'signin')
                setConfirmPassword('')
                setEmailVerification(null)
                setVerificationCode('')
                setError(null)
              }}
              type="button"
            >
              {isSignup ? 'Sign in' : 'Create an account'}
            </button>
          </p>
        </div>
      ) : null}

      <nav className="radius-auth-gate__legal" aria-label="Legal documents">
        {(['terms', 'privacy'] as const).map((document) => (
          <a
            key={document}
            data-legal-document={document}
            href={AUTH_LEGAL_DOCUMENTS[document].url}
            onClick={(event) => {
              event.preventDefault()
              void openLegalDocument(document)
            }}
            onAuxClick={(event) => {
              if (event.button !== 1) return
              event.preventDefault()
              void openLegalDocument(document)
            }}
          >
            {AUTH_LEGAL_DOCUMENTS[document].label}
          </a>
        ))}
      </nav>
      {legalError ? <p className="radius-auth-gate__legal-error" role="alert">{legalError}</p> : null}

      {visibleError ? (
        <p className="radius-auth-gate__error" role="alert">
          {visibleError}
        </p>
      ) : null}
    </form>
  )
}

/** Shown instead of the sign-in form when a saved sign-in exists but macOS
 * would not let Radius decrypt it. Signing in again is not what the user
 * needs: nothing was lost, and a restart gets the keychain key back. */
function SavedSignInUnreadableNotice({ onSignInInstead }: { onSignInInstead: () => void }) {
  const [restarting, setRestarting] = React.useState(false)
  const [restartFailed, setRestartFailed] = React.useState(false)

  const restart = React.useCallback(() => {
    setRestarting(true)
    setRestartFailed(false)
    void window.browserShell.auth.restartToRecover().then((accepted) => {
      // Main declines when the saved sign-in became readable in the meantime;
      // the session update that follows replaces this notice.
      if (accepted) return
      setRestarting(false)
      setRestartFailed(true)
    }, () => {
      setRestarting(false)
      setRestartFailed(true)
    })
  }, [])

  return (
    <div className="radius-auth-gate__card radius-auth-gate__recovery" role="alert">
      <h1 className="radius-auth-gate__title">Radius can’t read your saved sign-in</h1>
      <p className="radius-auth-gate__description radius-auth-gate__recovery-description">
        macOS didn’t give Radius access to its keychain, so your saved sign-in couldn’t be loaded.
        Nothing was deleted. Restart Radius to fix this.
      </p>
      <button className="radius-auth-gate__primary" disabled={restarting} onClick={restart} type="button">
        {restarting ? 'Restarting…' : 'Restart Radius'}
      </button>
      <button className="radius-auth-gate__secondary" disabled={restarting} onClick={onSignInInstead} type="button">
        Sign in again instead
      </button>
      {restartFailed ? (
        <p className="radius-auth-gate__recovery-hint">
          Radius couldn’t restart by itself. Quit Radius and open it again.
        </p>
      ) : null}
    </div>
  )
}

export function AuthGate({ children }: { children: React.ReactNode }) {
  const { session, checking, error } = React.useSyncExternalStore(
    rendererAuthSessionStore.subscribe,
    rendererAuthSessionStore.getSnapshot,
    rendererAuthSessionStore.getSnapshot,
  )
  const renderCountRef = React.useRef(0)
  renderCountRef.current += 1
  const [signInInstead, setSignInInstead] = React.useState(false)
  const showRecovery = session.savedSignInUnreadable === true && !signInInstead

  React.useEffect(() => {
    rendererAuthSessionStore.start()
  }, [])

  React.useEffect(() => {
    startupDebug('auth-gate:commit', {
      renderCount: renderCountRef.current,
      checking,
      authenticated: session.authenticated,
      hasUser: Boolean(session.user),
      hasSessionId: Boolean(session.sessionId),
      hasError: Boolean(error),
      savedSignInUnreadable: session.savedSignInUnreadable === true,
    })
  })

  if (session.authenticated || session.authDisabled) return <>{children}</>
  // Keep startup visually quiet while main resolves the persisted session.
  if (checking) {
    return (
      <main className="radius-auth-splash" aria-label="Loading Radius Browser" aria-busy="true">
        <div className="radius-auth-splash__logo" aria-hidden="true" />
      </main>
    )
  }

  return (
    <main className="radius-auth-gate" data-brand="radius" aria-busy={checking}>
      <section className="radius-auth-gate__form-pane" aria-label="Radius sign in">
        <div className="radius-auth-gate__stack">
          {showRecovery ? (
            <SavedSignInUnreadableNotice onSignInInstead={() => setSignInInstead(true)} />
          ) : (
            <AuthForm
              busy={checking}
              // Signing in reads and writes the same store, so it can fail
              // for the same reason. Keep the restart one click away.
              description={session.savedSignInUnreadable ? (
                <>
                  Signing in may not work until Radius restarts.{' '}
                  <button className="radius-auth-gate__recovery-link" onClick={() => setSignInInstead(false)} type="button">
                    Back to restart
                  </button>
                </>
              ) : null}
              error={error}
              onAuthenticated={rendererAuthSessionStore.acceptSession}
              onClearError={rendererAuthSessionStore.clearError}
              pendingEmailVerification={session.pendingEmailVerification ?? null}
            />
          )}
        </div>
      </section>

      <NuxAuthBackdrop />
    </main>
  )
}
