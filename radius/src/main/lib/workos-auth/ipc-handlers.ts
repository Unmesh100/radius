import { ipcMain, shell } from 'electron'
import { authLegalDocumentUrl } from '@shared/workos-auth/legal-documents'

import {
  WORKOS_AUTH_GET_SESSION_CHANNEL,
  WORKOS_AUTH_OPEN_LEGAL_DOCUMENT_CHANNEL,
  WORKOS_AUTH_PASSWORD_SIGN_IN_CHANNEL,
  WORKOS_AUTH_PASSWORD_SIGN_UP_CHANNEL,
  WORKOS_AUTH_RESTART_TO_RECOVER_CHANNEL,
  WORKOS_AUTH_SIGN_IN_CHANNEL,
  WORKOS_AUTH_SIGN_OUT_CHANNEL,
  WORKOS_AUTH_VERIFY_EMAIL_CHANNEL,
  type BrowserShellWorkOSAuthActionResult,
  type BrowserShellWorkOSAuthPasswordRequest,
  type BrowserShellWorkOSAuthPasswordResult,
  type BrowserShellWorkOSAuthSession,
  type BrowserShellWorkOSAuthSignInRequest,
  type BrowserShellWorkOSAuthVerifyEmailRequest,
} from '@shared/workos-auth/contracts'

export type WorkOSAuthIpcHandlers = {
  getSession: () => Promise<BrowserShellWorkOSAuthSession>
  signIn: (request?: BrowserShellWorkOSAuthSignInRequest) => Promise<BrowserShellWorkOSAuthActionResult>
  passwordSignIn: (request: BrowserShellWorkOSAuthPasswordRequest) => Promise<BrowserShellWorkOSAuthPasswordResult>
  passwordSignUp: (request: BrowserShellWorkOSAuthPasswordRequest) => Promise<BrowserShellWorkOSAuthPasswordResult>
  verifyEmail: (request: BrowserShellWorkOSAuthVerifyEmailRequest) => Promise<BrowserShellWorkOSAuthPasswordResult>
  signOut: () => Promise<BrowserShellWorkOSAuthActionResult>
  /** Restarts Radius to recover an unreadable saved sign-in. False when it declined. */
  restartToRecover: () => boolean
}

let registered = false

export function registerWorkOSAuthIpcHandlers(handlers: WorkOSAuthIpcHandlers): void {
  if (registered) return
  registered = true

  ipcMain.handle(WORKOS_AUTH_GET_SESSION_CHANNEL, () => handlers.getSession())
  ipcMain.handle(
    WORKOS_AUTH_SIGN_IN_CHANNEL,
    (_event, request?: BrowserShellWorkOSAuthSignInRequest) => handlers.signIn(request),
  )
  ipcMain.handle(
    WORKOS_AUTH_PASSWORD_SIGN_IN_CHANNEL,
    (_event, request: BrowserShellWorkOSAuthPasswordRequest) => handlers.passwordSignIn(request),
  )
  ipcMain.handle(
    WORKOS_AUTH_PASSWORD_SIGN_UP_CHANNEL,
    (_event, request: BrowserShellWorkOSAuthPasswordRequest) => handlers.passwordSignUp(request),
  )
  ipcMain.handle(
    WORKOS_AUTH_VERIFY_EMAIL_CHANNEL,
    (_event, request: BrowserShellWorkOSAuthVerifyEmailRequest) => handlers.verifyEmail(request),
  )
  ipcMain.handle(WORKOS_AUTH_SIGN_OUT_CHANNEL, () => handlers.signOut())
  ipcMain.handle(WORKOS_AUTH_RESTART_TO_RECOVER_CHANNEL, () => handlers.restartToRecover())
  // Legal documents must remain available before authentication. Accept a
  // document identity, never an arbitrary renderer-supplied external URL.
  ipcMain.handle(WORKOS_AUTH_OPEN_LEGAL_DOCUMENT_CHANNEL, async (_event, document: unknown) => {
    const url = authLegalDocumentUrl(document)
    if (!url) return false
    try {
      await shell.openExternal(url)
      return true
    } catch {
      return false
    }
  })
}
