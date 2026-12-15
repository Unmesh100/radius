import { initSentryRenderer } from '@renderer/lib/observability/sentry-runtime'
import React from 'react'
import { createRoot } from 'react-dom/client'

import { buildRadiusCoreProjectGitDiffPageUrl, parseProjectGitDiffPageUrl } from '@shared/internal-pages/urls'
import {
  applyProjectGitDiffLiveTurnUpdate,
  parseProjectGitDiffLiveTurnUpdate,
  publishProjectGitDiffLiveTurnUpdate,
  projectGitDiffLiveTurnStorageKey,
} from '@shared/internal-pages/project-git-diff-live-turn'
import {
  PROJECT_GIT_DIFF_LIVE_TURN_CHANNEL,
  PROJECT_GIT_DIFF_SET_TURN_FILES_CHANNEL,
} from '@shared/internal-pages/contracts/diffs'
import {
  applyInternalPagePrivateState,
  applyInternalPageAppearance,
  registerInternalPageThemeBootstrap,
} from '@renderer/lib/internal-pages/theme'
import { installRadiusCoreSurfaceBrowserShellShim } from '@renderer/features/radius-core-surfaces/browser-shell-shim'
import { ProjectGitDiffPanel } from '@renderer/features/project-git/diff/components/project-git-diff-panel'
import { turnFilesFromValue } from '@renderer/features/project-git/diff/lib/project-git-diff-dock-state'
import type { ProjectGitDiffTurnFile } from '@renderer/features/project-git/diff/lib/project-git-diff-panel-types'
import { SentryErrorBoundary } from '@renderer/lib/observability/SentryErrorBoundary'
import '@renderer/shared/styles/browser-shell.css'

initSentryRenderer()
registerInternalPageThemeBootstrap()
installRadiusCoreSurfaceBrowserShellShim()

const PROJECT_GIT_DIFF_DEBUG_ENABLED =
  import.meta.env?.VITE_INSPECTOR_PROJECT_GIT_TRACE === '1' ||
  import.meta.env?.VITE_INSPECTOR_PROJECT_GIT_DIFF_DEBUG === '1'

function toMessageRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function normalizedNullableString(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : ''
  return normalized || null
}

function logDiffsPageDebug(event: string, details: Record<string, unknown> = {}) {
  if (!PROJECT_GIT_DIFF_DEBUG_ENABLED) return
  console.info('[project-git:diff-debug]', event, {
    href: window.location.href,
    hasContentViewPage: Boolean(window.contentViewPage),
    ...details,
  })
}

function useInternalPageAppearanceBridge() {
  React.useEffect(() => {
    const bridge = window.contentViewPage
    if (!bridge) return undefined
    const offTheme = bridge.onMessage('theme:changed', (rawPayload) => {
      applyInternalPageAppearance(rawPayload)
    })
    const offProfiles = bridge.onMessage('profiles:updated', (rawPayload) => {
      const payload = rawPayload as { offTheRecord?: unknown }
      applyInternalPagePrivateState(payload.offTheRecord === true)
    })
    return () => {
      offTheme()
      offProfiles()
    }
  }, [])
}

function setDiffPageTitle(title: string) {
  document.title = title
}

function DiffsPage() {
  useInternalPageAppearanceBridge()
  const initialPayload = React.useMemo(() => parseProjectGitDiffPageUrl(window.location.href), [])
  const [payload, setPayload] = React.useState(initialPayload)
  const initialTurnFiles = React.useMemo(
    () => turnFilesFromValue(initialPayload?.turnFiles ?? null),
    [initialPayload],
  )
  const [turnFiles, setTurnFiles] = React.useState<ProjectGitDiffTurnFile[]>(initialTurnFiles)
  React.useEffect(() => {
    logDiffsPageDebug('page:mounted', {
      parsed: Boolean(payload),
      projectPath: payload?.projectPath ?? null,
      projectLabel: payload?.projectLabel ?? null,
      mode: payload?.mode ?? null,
      baseBranch: payload?.baseBranch ?? null,
      conversationId: payload?.conversationId ?? null,
      turnId: payload?.turnId ?? null,
      turnFileCount: initialTurnFiles.length,
    })
  }, [initialTurnFiles.length, payload])
  React.useEffect(() => {
    const conversationId = payload?.conversationId?.trim()
    if (!payload || !conversationId) return undefined
    const storageKey = projectGitDiffLiveTurnStorageKey(conversationId)
    if (!storageKey) return undefined

    const applyLiveTurn = (update: NonNullable<ReturnType<typeof parseProjectGitDiffLiveTurnUpdate>>) => {
      const nextPayload = applyProjectGitDiffLiveTurnUpdate(payload, update)
      if (nextPayload === payload) return
      logDiffsPageDebug('page:live-turn-received', {
        projectPath: update.projectPath,
        conversationId: update.conversationId,
        previousTurnId: payload.turnId ?? null,
        turnId: update.turnId,
        turnIndex: update.turnIndex,
      })
      setTurnFiles([])
      setPayload(nextPayload)
      const nextUrl = buildRadiusCoreProjectGitDiffPageUrl(nextPayload)
      if (nextUrl && nextUrl !== window.location.href) {
        window.history.replaceState(null, '', nextUrl)
      }
    }

    const applyStoredTurn = (value: string | null) => {
      const update = parseProjectGitDiffLiveTurnUpdate(value)
      if (update) applyLiveTurn(update)
    }

    try {
      applyStoredTurn(window.localStorage.getItem(storageKey))
    } catch (error) {
      logDiffsPageDebug('page:live-turn-read-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return
      applyStoredTurn(event.newValue)
    }
    const offLiveTurn = window.contentViewPage?.onMessage(
      PROJECT_GIT_DIFF_LIVE_TURN_CHANNEL,
      (rawMessage) => {
        const message = toMessageRecord(rawMessage)
        let update: ReturnType<typeof parseProjectGitDiffLiveTurnUpdate> = null
        try {
          update = parseProjectGitDiffLiveTurnUpdate(JSON.stringify({
            version: 1,
            conversationId: message.conversationId,
            projectPath: message.projectPath,
            turnId: message.turnId,
            turnIndex: message.turnIndex,
          }))
        } catch {
          update = null
        }
        if (!update) return
        try {
          const result = publishProjectGitDiffLiveTurnUpdate(window.localStorage, update)
          if (result === 'stale' || result === 'invalid') return
        } catch (error) {
          logDiffsPageDebug('page:live-turn-write-failed', {
            message: error instanceof Error ? error.message : String(error),
          })
        }
        applyLiveTurn(update)
      },
    )
    window.addEventListener('storage', handleStorage)
    return () => {
      offLiveTurn?.()
      window.removeEventListener('storage', handleStorage)
    }
  }, [payload])
  React.useEffect(() => {
    const bridge = window.contentViewPage
    if (!bridge || !payload) return undefined
    return bridge.onMessage(PROJECT_GIT_DIFF_SET_TURN_FILES_CHANNEL, (rawMessage) => {
      const message = toMessageRecord(rawMessage)
      const projectPath = normalizedNullableString(message.projectPath)
      const conversationId = normalizedNullableString(message.conversationId)
      const turnId = normalizedNullableString(message.turnId)
      if (projectPath !== payload.projectPath) return
      if (conversationId !== (payload.conversationId ?? null)) return
      if (turnId !== (payload.turnId ?? null)) return
      const files = turnFilesFromValue(message.files as ProjectGitDiffTurnFile[] | null | undefined)
      logDiffsPageDebug('page:turn-files-received', {
        projectPath,
        conversationId,
        turnId,
        fileCount: files.length,
      })
      setTurnFiles(files)
    })
  }, [payload])
  const handleSelectionChange = React.useCallback((selection: { mode: 'branch' | 'staged' | 'unstaged' | 'last-turn'; baseBranch: string | null }) => {
    if (!payload) return
    const nextUrl = buildRadiusCoreProjectGitDiffPageUrl({
      ...payload,
      mode: selection.mode === 'last-turn' ? null : selection.mode,
      baseBranch: selection.mode === 'last-turn' ? null : selection.baseBranch,
    })
    if (nextUrl && nextUrl !== window.location.href) {
      window.history.replaceState(null, '', nextUrl)
    }
  }, [payload])
  if (!payload) {
    return (
      <section className="flex h-full items-center justify-center bg-white text-sm text-neutral-500 dark:bg-neutral-950 dark:text-neutral-400">
        No project diff selected.
      </section>
    )
  }

  return (
    <section className="h-full min-h-0 bg-white dark:bg-neutral-950">
      <ProjectGitDiffPanel
        projectPath={payload.projectPath}
        projectLabel={payload.projectLabel}
        initialFilePath={payload.initialFilePath}
        initialDiffMode={payload.mode}
        initialBaseBranch={payload.baseBranch}
        conversationId={payload.conversationId}
        turnId={payload.turnId}
        turnFiles={turnFiles}
        onTitleChange={setDiffPageTitle}
        onSelectionChange={handleSelectionChange}
      />
    </section>
  )
}

const rootElement = document.getElementById('app')
if (!rootElement) throw new Error('Missing diffs app root')
createRoot(rootElement).render(
  <SentryErrorBoundary boundaryName="diffs-internal-page">
    <DiffsPage />
  </SentryErrorBoundary>,
)
