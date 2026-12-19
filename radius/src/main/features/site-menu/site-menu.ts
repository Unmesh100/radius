// Browser-shell main-process glue for the native site / page-info menu.
//
// Wires `browser-shell:site-menu:show` IPC from the renderer through to
// the macOS NSMenu bridge in `native-settings-bridge.ts`. The native
// menu is anchored to the address-bar trigger button via the renderer-
// supplied screen point. The user's chosen action token flows back as
// the IPC return value, which the renderer translates into a `cv.*`
// namespace call (cookies/storage/contentSettings/clipboard) so the menu
// stays a thin presentation layer over real browser state.

import { ipcMain } from 'electron'
import * as tls from 'node:tls'

import {
  SITE_MENU_SHOW_CERTIFICATE_CHANNEL,
  SITE_MENU_SHOW_CHANNEL,
  type SiteMenuShowCertificateRequest,
  type SiteMenuShowCertificateResponse,
  type SiteMenuShowRequest,
  type SiteMenuShowResponse,
} from '@shared/site-menu/contracts'
import { createMacNativeSettingsBridge } from '@main/features/settings/native-settings-bridge'
import { getNativeBrowserShellBridge } from '@main/features/native-shell/native-browser-shell-bridge'
import { getNativeBrowserShellIdForWebContents } from '@main/features/native-shell/native-browser-shell'
import { certificateConnectTarget } from './certificate-connect'

const CERT_FETCH_TIMEOUT_MS = 8000

// Walks `tls.PeerCertificate.issuerCertificate` (leaf → root) collecting DER
// encodings for `SFCertificatePanel`. The TLS stack returns a self-referential
// link at the root, so we stop once we revisit a node — matches the loop
// guard Node uses internally.
function collectChainDer(leaf: tls.DetailedPeerCertificate | null): Buffer[] {
  const chain: Buffer[] = []
  let current: tls.DetailedPeerCertificate | undefined | null = leaf
  const seen = new Set<tls.DetailedPeerCertificate>()
  while (current && !seen.has(current)) {
    seen.add(current)
    if (current.raw && current.raw.length > 0) {
      chain.push(Buffer.from(current.raw))
    }
    if (current.issuerCertificate && current.issuerCertificate !== current) {
      current = current.issuerCertificate
    } else {
      current = null
    }
  }
  return chain
}

function fetchCertificateChain(url: string): Promise<Buffer[]> {
  return new Promise((resolve, reject) => {
    let target: ReturnType<typeof certificateConnectTarget>
    try {
      target = certificateConnectTarget(url)
    } catch (error) {
      reject(error)
      return
    }
    const { host, port, servername } = target

    // `rejectUnauthorized: false` so we can also surface the chain for sites
    // that the user already accepted past an SSL interstitial. This is just
    // a UI inspection — we never trust the chain ourselves.
    const socket = tls.connect({
      host,
      port,
      ...(servername ? { servername } : {}),
      rejectUnauthorized: false,
      ALPNProtocols: ['h2', 'http/1.1'],
    })

    let settled = false
    const finish = (cb: () => void) => {
      if (settled) return
      settled = true
      try {
        socket.end()
      } catch {
        // ignore
      }
      socket.destroy()
      cb()
    }

    const timer = setTimeout(() => {
      finish(() => reject(new Error('timeout')))
    }, CERT_FETCH_TIMEOUT_MS)

    socket.once('secureConnect', () => {
      // `getPeerCertificate(true)` returns the leaf with `issuerCertificate`
      // links walking up to the (self-referential) root. That's exactly the
      // shape `collectChainDer` expects.
      const leaf = socket.getPeerCertificate(true) as tls.DetailedPeerCertificate | null
      const chain = collectChainDer(leaf)
      clearTimeout(timer)
      finish(() => {
        if (chain.length === 0) {
          reject(new Error('no-chain'))
        } else {
          resolve(chain)
        }
      })
    })

    socket.once('error', (error) => {
      clearTimeout(timer)
      finish(() => reject(error))
    })
  })
}

export function registerSiteMenuHandlers(): void {
  const bridge = createMacNativeSettingsBridge()
  const nativeShellBridge = getNativeBrowserShellBridge()

  ipcMain.handle(
    SITE_MENU_SHOW_CHANNEL,
    (event, request: SiteMenuShowRequest): SiteMenuShowResponse => {
      const normalizedRequest: SiteMenuShowRequest = {
        presentation: request?.presentation === 'page-actions' ? 'page-actions' : undefined,
        pageActionsSessionId: typeof request?.pageActionsSessionId === 'string'
          ? request.pageActionsSessionId.slice(0, 128) : undefined,
        siteControls: request?.siteControls ? {
          adsBlocked: typeof request.siteControls.adsBlocked === 'boolean' ? request.siteControls.adsBlocked : null,
          autoPip: typeof request.siteControls.autoPip === 'boolean' ? request.siteControls.autoPip : null,
          developerMode: typeof request.siteControls.developerMode === 'boolean' ? request.siteControls.developerMode : null,
        } : undefined,
        sourceTabId: Number.isInteger(request?.sourceTabId) && Number(request.sourceTabId) > 0
          ? Number(request.sourceTabId)
          : undefined,
        sourceCellId: request?.sourceCellId === null
          ? null
          : typeof request?.sourceCellId === 'string'
            ? request.sourceCellId.slice(0, 256)
            : undefined,
        url: String(request?.url ?? ''),
        host: String(request?.host ?? ''),
        secure: Boolean(request?.secure),
        adsBlocked: Boolean(request?.adsBlocked),
        autoPip: Boolean(request?.autoPip),
        threatProtection: request?.threatProtection
          ? {
              enabled: Boolean(request.threatProtection.enabled),
              threatRuleCount: Number(request.threatProtection.threatRuleCount) || 0,
              allowRuleCount: Number(request.threatProtection.allowRuleCount) || 0,
              lookalikeTargetCount: Number(request.threatProtection.lookalikeTargetCount) || 0,
              visitedLookalikeTargetCount:
                Number(request.threatProtection.visitedLookalikeTargetCount) || 0,
            }
          : undefined,
        screenX: Number(request?.screenX) || 0,
        screenY: Number(request?.screenY) || 0,
      }

      const nativeShellId = getNativeBrowserShellIdForWebContents(event.sender)
      if (
        process.env.RADIUS_SWIFT_SITE_MENU !== '0' &&
        nativeShellId &&
        nativeShellBridge.isSiteMenuAvailable()
      ) {
        const response = nativeShellBridge.showSiteMenu(nativeShellId, normalizedRequest)
        if (response) return response
        if (normalizedRequest.sourceTabId !== undefined) return { action: null }
      }

      if (normalizedRequest.presentation === 'page-actions' || !bridge.isAvailable()) return { action: null }

      try {
        const result = bridge.showSiteMenu(normalizedRequest)
        return { action: result.action }
      } catch (error) {
        console.error('[browser-shell] site menu bridge error', error)
        return { action: null }
      }
    },
  )

  ipcMain.handle(
    SITE_MENU_SHOW_CERTIFICATE_CHANNEL,
    async (
      _event,
      request: SiteMenuShowCertificateRequest,
    ): Promise<SiteMenuShowCertificateResponse> => {
      if (!bridge.isAvailable()) return { shown: false, reason: 'bridge-unavailable' }
      const url = String(request?.url ?? '')
      try {
        const chain = await fetchCertificateChain(url)
        const ok = bridge.showCertificatePanel(chain)
        return { shown: ok, reason: ok ? undefined : 'panel-rejected' }
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown'
        console.warn('[browser-shell] certificate fetch failed', { url, reason })
        return { shown: false, reason }
      }
    },
  )
}
