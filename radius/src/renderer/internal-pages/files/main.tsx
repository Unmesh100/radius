import { initSentryRenderer } from '@renderer/lib/observability/sentry-runtime'
import React from 'react'
import { createRoot } from 'react-dom/client'

import { parseFileViewerPageUrl } from '@shared/internal-pages/urls'
import { installRadiusCoreSurfaceBrowserShellShim } from '@renderer/features/radius-core-surfaces/browser-shell-shim'
import { FileViewerPanel } from '@renderer/features/file-viewer/components/file-viewer-panel'
import { SentryErrorBoundary } from '@renderer/lib/observability/SentryErrorBoundary'
import '@renderer/shared/styles/browser-shell.css'

initSentryRenderer()
installRadiusCoreSurfaceBrowserShellShim()

function FilesPage() {
  const payload = React.useMemo(() => parseFileViewerPageUrl(window.location.href), [])

  if (!payload) {
    return (
      <section className="flex h-full items-center justify-center bg-white text-sm text-neutral-500 dark:bg-neutral-950 dark:text-neutral-400">
        No file selected.
      </section>
    )
  }

  return (
    <section className="h-full min-h-0 bg-white dark:bg-neutral-950">
      <FileViewerPanel payload={payload} />
    </section>
  )
}

const rootElement = document.getElementById('app')
if (!rootElement) throw new Error('Missing files app root')
createRoot(rootElement).render(
  <SentryErrorBoundary boundaryName="files-internal-page">
    <FilesPage />
  </SentryErrorBoundary>,
)
