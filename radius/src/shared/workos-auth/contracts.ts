import type { WorkOSAuthUser } from '@inspector/contracts'

export const WORKOS_AUTH_GET_SESSION_CHANNEL = 'browser-shell:workos-auth:get-session'
export const WORKOS_AUTH_SIGN_IN_CHANNEL = 'browser-shell:workos-auth:sign-in'
export const WORKOS_AUTH_PASSWORD_SIGN_IN_CHANNEL = 'browser-shell:workos-auth:password-sign-in'
export const WORKOS_AUTH_PASSWORD_SIGN_UP_CHANNEL = 'browser-shell:workos-auth:password-sign-up'
export const WORKOS_AUTH_VERIFY_EMAIL_CHANNEL = 'browser-shell:workos-auth:verify-email'
export const WORKOS_AUTH_SIGN_OUT_CHANNEL = 'browser-shell:workos-auth:sign-out'
export const WORKOS_AUTH_OPEN_LEGAL_DOCUMENT_CHANNEL = 'browser-shell:workos-auth:open-legal-document'
export const WORKOS_AUTH_RESTART_TO_RECOVER_CHANNEL = 'browser-shell:workos-auth:restart-to-recover'
export const WORKOS_AUTH_CHANGED_EVENT = 'browser-shell:workos-auth:changed'
export const WORKOS_AUTH_LOGIN_COMPLETED_EVENT = 'browser-shell:workos-auth:login-completed'
export const WORKOS_AUTH_LOGIN_COMPLETED_STORAGE_KEY = 'browser-shell:workos-auth:login-completed-pending'

export type BrowserShellWorkOSAuthScreenHint = 'sign-in' | 'sign-up'
export type BrowserShellWorkOSAuthOAuthProvider = 'authkit' | 'GoogleOAuth' | 'GitHubOAuth'

export type BrowserShellWorkOSAuthUser = WorkOSAuthUser

export type BrowserShellWorkOSAuthPendingEmailVerification = {
  pendingAuthenticationToken: string
  email: string
  provider?: BrowserShellWorkOSAuthOAuthProvider
}

export type BrowserShellWorkOSAuthSession = {
  authenticated: boolean
  /** True when WorkOS auth is not configured in this build (local/OSS mode). */
  authDisabled?: boolean
  user: BrowserShellWorkOSAuthUser | null
  expiresAt: number | null
  sessionId: string | null
  pendingEmailVerification?: BrowserShellWorkOSAuthPendingEmailVerification | null
  signInError?: string
  /**
   * True when a saved sign-in exists on disk but macOS would not let Radius
   * decrypt it. The user is not signed out: nothing was cleared, and the
   * session comes back once the keychain answers, which today usually takes
   * a restart. The sign-in screen offers that restart instead of asking for
   * credentials the user never lost.
   */
  savedSignInUnreadable?: boolean
}

export type BrowserShellWorkOSAuthSignInRequest = {
  debugRequestId?: string
  screenHint?: BrowserShellWorkOSAuthScreenHint
  loginHint?: string
  provider?: BrowserShellWorkOSAuthOAuthProvider
}

export type BrowserShellWorkOSAuthPasswordRequest = {
  email: string
  password: string
}

export type BrowserShellWorkOSAuthVerifyEmailRequest = {
  pendingAuthenticationToken: string
  code: string
}

export type BrowserShellWorkOSAuthActionResult =
  | {
      success: true
      session?: BrowserShellWorkOSAuthSession
      pendingExternalBrowser?: boolean
    }
  | {
      success: false
      error: string
      /**
       * WorkOS will not attach a new OAuth identity (for example GitHub) to an
       * existing user until the user proves inbox access. When set, the caller
       * must collect the emailed code and finish through `verifyEmail`.
       */
      pendingEmailVerification?: BrowserShellWorkOSAuthPendingEmailVerification
    }

export type BrowserShellWorkOSAuthPasswordResult =
  | { success: true; session: BrowserShellWorkOSAuthSession }
  | {
      success: false
      reason: 'email-verification-required'
      pendingAuthenticationToken: string
      email?: string
      error?: string
    }
  | {
      success: false
      reason: 'unsupported-auth-branch' | 'invalid-credentials' | 'network-error' | 'unknown-error'
      error: string
    }
