import { initSentryRenderer } from '@renderer/lib/observability/sentry-runtime'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { Check, Copy, ExternalLink, FileCode2, PanelRightOpen, Play, Rows3 } from 'lucide-react'

import { registerInternalPageThemeBootstrap } from '@renderer/lib/internal-pages/theme'
import { SentryErrorBoundary } from '@renderer/lib/observability/SentryErrorBoundary'
import { buildFileViewerLabTargets, type FileViewerLabTarget } from './file-viewer-lab-targets'
import '@renderer/shared/styles/browser-shell.css'
import './styles.css'

initSentryRenderer()
registerInternalPageThemeBootstrap()

type OpenChannel = 'newtab:open-url' | 'newtab:open-url-in-tab' | 'newtab:open-url-in-split'

type FixtureDefinition = {
  label: string
  relativePath: string
  description: string
}

const FIXTURES: FixtureDefinition[] = [
  { label: 'Markdown', relativePath: 'README.md', description: 'Ordinary text preview and workspace tree.' },
  { label: 'Nested TypeScript', relativePath: 'src/example.ts', description: 'Nested selection, syntax highlighting, and target-line scroll.' },
  { label: 'Spaces in path', relativePath: 'notes/file with spaces.md', description: 'URL encoding and breadcrumb rendering.' },
  { label: 'PNG image', relativePath: 'media/pixel.png', description: 'Tokenized image preview.' },
  { label: 'SVG image', relativePath: 'media/vector.svg', description: 'SVG media preview.' },
  { label: 'PDF', relativePath: 'media/sample.pdf', description: 'Chromium PDF iframe preview.' },
  { label: 'Broken video', relativePath: 'media/broken-video.mp4', description: 'Video decode failure state.' },
  { label: 'Binary file', relativePath: 'data/sample.bin', description: 'Unsupported binary response.' },
  { label: 'Large text', relativePath: 'data/large.txt', description: 'One-megabyte truncation behavior.' },
  { label: 'Directory', relativePath: 'src', description: 'Directory error state.' },
  { label: 'Missing file', relativePath: 'missing-file.ts', description: 'Not-found error state.' },
]

function joinPath(root: string, relativePath: string): string {
  return `${root.replace(/\/+$/u, '')}/${relativePath.replace(/^\/+/, '')}`
}

function initialLabValues() {
  const url = new URL(window.location.href)
  const workspacePath = url.searchParams.get('workspacePath')?.trim() ?? ''
  return {
    workspacePath,
    filePath: url.searchParams.get('filePath')?.trim() || (workspacePath ? joinPath(workspacePath, 'README.md') : ''),
    missingPath: url.searchParams.get('missingPath')?.trim() || (workspacePath ? joinPath(workspacePath, 'missing-file.ts') : ''),
  }
}

function postOpen(channel: OpenChannel, url: string): boolean {
  const bridge = window.contentViewPage
  if (!bridge) return false
  bridge.postMessage(channel, { url })
  return true
}

function RouteActions({ target, onAction }: { target: FileViewerLabTarget; onAction: (message: string) => void }) {
  const open = (channel: OpenChannel, label: string) => {
    const posted = postOpen(channel, target.launchUrl)
    onAction(posted ? `${label}: ${target.label}` : `Bridge unavailable: ${target.label}`)
  }

  return (
    <div className="file-viewer-lab__actions">
      <button type="button" onClick={() => open('newtab:open-url', 'Opened in current tab')}>
        <Play aria-hidden="true" /> Current
      </button>
      <button type="button" onClick={() => open('newtab:open-url-in-tab', 'Opened in new tab')}>
        <Rows3 aria-hidden="true" /> New tab
      </button>
      <button type="button" onClick={() => open('newtab:open-url-in-split', 'Opened in split')}>
        <PanelRightOpen aria-hidden="true" /> Split
      </button>
      <a href={target.launchUrl} target="_blank" rel="noopener noreferrer">
        <ExternalLink aria-hidden="true" /> Native link
      </a>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard.writeText(target.producedValue)
          onAction(`Copied producer value: ${target.label}`)
        }}
      >
        <Copy aria-hidden="true" /> Copy
      </button>
    </div>
  )
}

function FileViewerLab() {
  const initial = React.useMemo(initialLabValues, [])
  const [workspacePath, setWorkspacePath] = React.useState(initial.workspacePath)
  const [filePath, setFilePath] = React.useState(initial.filePath)
  const [line, setLine] = React.useState(4)
  const [column, setColumn] = React.useState(2)
  const [lastAction, setLastAction] = React.useState('Ready')
  const missingPath = workspacePath
    ? joinPath(workspacePath, 'missing-file.ts')
    : initial.missingPath
  const targets = React.useMemo(() => buildFileViewerLabTargets({
    filePath,
    workspacePath,
    line,
    column,
    missingPath,
  }), [column, filePath, line, missingPath, workspacePath])

  const runAllInTabs = () => {
    for (const target of targets) postOpen('newtab:open-url-in-tab', target.launchUrl)
    setLastAction(`Opened ${targets.length} route variants in tabs`)
  }

  return (
    <main className="file-viewer-lab">
      <header className="file-viewer-lab__header">
        <div>
          <div className="file-viewer-lab__eyebrow"><FileCode2 aria-hidden="true" /> Developer tool</div>
          <h1>File Viewer Lab</h1>
          <p>Exercise every file-reference representation and every host placement path against one controlled workspace.</p>
        </div>
        <button className="file-viewer-lab__primary" type="button" onClick={runAllInTabs}>
          Open every route in tabs
        </button>
      </header>

      <section className="file-viewer-lab__configuration" aria-label="Test configuration">
        <label>
          <span>Workspace root</span>
          <input value={workspacePath} spellCheck={false} onChange={(event) => setWorkspacePath(event.target.value)} />
        </label>
        <label>
          <span>Selected path</span>
          <input value={filePath} spellCheck={false} onChange={(event) => setFilePath(event.target.value)} />
        </label>
        <label>
          <span>Line</span>
          <input min="1" type="number" value={line} onChange={(event) => setLine(Number(event.target.value))} />
        </label>
        <label>
          <span>Column</span>
          <input min="1" type="number" value={column} onChange={(event) => setColumn(Number(event.target.value))} />
        </label>
      </section>

      <section className="file-viewer-lab__pipeline" aria-labelledby="pipeline-heading">
        <div className="file-viewer-lab__section-heading">
          <div>
            <h2 id="pipeline-heading">Navigation pipeline</h2>
            <p>Every card below exercises one source representation across the same four placement paths.</p>
          </div>
        </div>
        <div className="file-viewer-lab__pipeline-diagram" aria-label="File opening flow">
          <article>
            <strong>1. Producer</strong>
            <span>Chat path · file URL · Radius alias · extension URL · legacy reference</span>
          </article>
          <i aria-hidden="true">→</i>
          <article>
            <strong>2. Resolver</strong>
            <span>Parse path, line, column, and workspace; normalize to the Files surface</span>
          </article>
          <i aria-hidden="true">→</i>
          <article>
            <strong>3. Placement</strong>
            <span>Current tab · new tab · companion split · native target=_blank</span>
          </article>
          <i aria-hidden="true">→</i>
          <article>
            <strong>4. Viewer</strong>
            <span>Commit selection · update history · list workspace · render text/media/error</span>
          </article>
        </div>
        <ol className="file-viewer-lab__checklist">
          <li>Open a route, then click a different file in the viewer sidebar.</li>
          <li>Use Back and Forward to confirm the selected file and URL stay synchronized.</li>
          <li>Try the directory, missing, binary, oversized, image, PDF, and broken-video fixtures.</li>
        </ol>
      </section>

      {workspacePath ? (
        <section className="file-viewer-lab__fixtures" aria-labelledby="fixture-heading">
          <div className="file-viewer-lab__section-heading">
            <div>
              <h2 id="fixture-heading">Generated fixture files</h2>
              <p>Select a fixture, then use any route below.</p>
            </div>
          </div>
          <div className="file-viewer-lab__fixture-grid">
            {FIXTURES.map((fixture) => {
              const path = joinPath(workspacePath, fixture.relativePath)
              const selected = path === filePath
              return (
                <button
                  aria-pressed={selected}
                  className="file-viewer-lab__fixture"
                  key={fixture.relativePath}
                  type="button"
                  onClick={() => setFilePath(path)}
                >
                  <strong>{fixture.label}</strong>
                  <span>{fixture.relativePath}</span>
                  <small>{fixture.description}</small>
                </button>
              )
            })}
          </div>
        </section>
      ) : null}

      <section aria-labelledby="routes-heading">
        <div className="file-viewer-lab__section-heading">
          <div>
            <h2 id="routes-heading">Produced route matrix</h2>
            <p>“Produced value” is what the source emits; “launch URL” is what enters tab navigation.</p>
          </div>
          <div className="file-viewer-lab__status" aria-live="polite">{lastAction}</div>
        </div>

        <div className="file-viewer-lab__routes">
          {targets.map((target) => (
            <article className="file-viewer-lab__route" key={target.id}>
              <div className="file-viewer-lab__route-heading">
                <div>
                  <h3>{target.label}</h3>
                  <p>{target.description}</p>
                </div>
                <span className={target.payload ? 'is-valid' : 'is-invalid'}>
                  {target.payload ? <Check aria-hidden="true" /> : null}
                  {target.payload ? 'Parses' : 'Invalid'}
                </span>
              </div>
              <dl>
                <div>
                  <dt>Produced value</dt>
                  <dd><code>{target.producedValue}</code></dd>
                </div>
                {target.launchUrl !== target.producedValue ? (
                  <div>
                    <dt>Launch URL</dt>
                    <dd><code>{target.launchUrl}</code></dd>
                  </div>
                ) : null}
                <div>
                  <dt>Parsed payload</dt>
                  <dd><code>{target.payload ? JSON.stringify(target.payload) : 'null'}</code></dd>
                </div>
              </dl>
              <RouteActions target={target} onAction={setLastAction} />
            </article>
          ))}
        </div>
      </section>
    </main>
  )
}

const rootElement = document.getElementById('app')
if (!rootElement) throw new Error('Missing file viewer lab root')
createRoot(rootElement).render(
  <SentryErrorBoundary boundaryName="file-viewer-lab-internal-page">
    <FileViewerLab />
  </SentryErrorBoundary>,
)
