import { initSentryRenderer } from '@renderer/lib/observability/sentry-runtime'
import React from 'react'
import { createRoot } from 'react-dom/client'
import {
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  FileCode2,
  GitBranch,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react'

import {
  PROJECT_SETTINGS_SECTION_IDS,
  parseProjectSettingsPageUrl,
  type ProjectSettingsSectionId,
} from '@shared/internal-pages/urls'
import {
  applyInternalPagePrivateState,
  applyInternalPageAppearance,
  registerInternalPageThemeBootstrap,
} from '@renderer/lib/internal-pages/theme'
import { installRadiusCoreSurfaceBrowserShellShim } from '@renderer/features/radius-core-surfaces/browser-shell-shim'
import { SentryErrorBoundary } from '@renderer/lib/observability/SentryErrorBoundary'
import { useProjectGitPreferredEditor } from '@renderer/features/project-git/diff/hooks/use-project-git-preferred-editor'
import type { ProjectGitOpenFileExternalApp } from '@shared/project-git/contracts'
import '@renderer/shared/styles/browser-shell.css'
import './styles.css'
import type { ProjectSettingsState } from './project-settings-state'
import { OpenSharedSettingsButton } from './open-shared-settings-button'
import { EnvironmentVariableForm } from './environment-variable-form'
import { mergeEnvironmentEntries, type EnvironmentEntry } from './environment-paste'
import { useProjectSettingsSync, type SettingsUpdater } from './use-project-settings-sync'

initSentryRenderer()
registerInternalPageThemeBootstrap()
installRadiusCoreSurfaceBrowserShellShim()

const NAV_ITEMS: Array<{
  id: ProjectSettingsSectionId
  label: string
}> = [
  { id: 'environment', label: 'Environment' },
  { id: 'git', label: 'Git' },
  { id: 'scripts', label: 'Scripts' },
]

function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function readProjectSettingsPagePayload() {
  const parsed = parseProjectSettingsPageUrl(window.location.href)
  if (parsed || !import.meta.env.DEV) return parsed
  const url = new URL(window.location.href)
  const projectPath = url.searchParams.get('projectPath')?.trim()
  if (!projectPath) return null
  const requestedSection = url.searchParams.get('section')
  const section = PROJECT_SETTINGS_SECTION_IDS.find((candidate) => candidate === requestedSection) ?? null
  return {
    projectPath,
    projectLabel: url.searchParams.get('projectLabel')?.trim() || null,
    section,
  }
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

function SettingsSectionHeader({
  action,
  description,
}: {
  action?: React.ReactNode
  description: string
}) {
  return (
    <div className="project-settings__section-header">
      <p>{description}</p>
      {action}
    </div>
  )
}

function EmptyState({ children, title }: { children: React.ReactNode; title: string }) {
  return (
    <div className="project-settings__empty-state">
      <strong>{title}</strong>
      <span>{children}</span>
    </div>
  )
}

function Switch({
  checked,
  label,
  onChange,
}: {
  checked: boolean
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="project-settings__switch">
      <input
        aria-label={label}
        checked={checked}
        type="checkbox"
        onChange={(event) => onChange(event.target.checked)}
      />
      <span aria-hidden="true" />
    </label>
  )
}

function SettingRow({
  control,
  description,
  title,
}: {
  control: React.ReactNode
  description: string
  title: string
}) {
  return (
    <div className="project-settings__setting-row">
      <div className="project-settings__setting-copy">
        <strong>{title}</strong>
        <span>{description}</span>
      </div>
      <div className="project-settings__setting-control">{control}</div>
    </div>
  )
}

function BaseRefPicker({
  defaultBranch,
  onChange,
  options,
  remote,
  value,
}: {
  defaultBranch: string | null
  onChange: (value: string) => void
  options: readonly string[]
  remote: string
  value: string
}) {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const searchRef = React.useRef<HTMLInputElement | null>(null)
  const remoteName = remote.trim() || 'origin'
  const autoLabel = `Auto-detect from ${remoteName}/HEAD`
  const selectedLabel = value || autoLabel
  const normalizedQuery = query.trim().toLowerCase()
  const visibleOptions = normalizedQuery
    ? options.filter((option) => option.toLowerCase().includes(normalizedQuery))
    : options
  const showAutoOption = !normalizedQuery || autoLabel.toLowerCase().includes(normalizedQuery)

  const close = React.useCallback(() => {
    setOpen(false)
    setQuery('')
  }, [])

  React.useEffect(() => {
    if (!open) return undefined
    searchRef.current?.focus()
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [close, open])

  const choose = (nextValue: string) => {
    onChange(nextValue)
    close()
  }

  return (
    <div className="project-settings__branch-picker" ref={rootRef}>
      <button
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label="Branch new worktrees from"
        className="project-settings__branch-trigger"
        type="button"
        onClick={() => setOpen((current) => !current)}
      >
        <GitBranch aria-hidden="true" size={14} strokeWidth={1.9} />
        <span title={selectedLabel}>{selectedLabel}</span>
        <ChevronDown aria-hidden="true" size={13} strokeWidth={2} />
      </button>
      {open ? (
        <div className="project-settings__branch-popover">
          <div className="project-settings__branch-popover-header">
            <strong>Choose branch</strong>
            <button aria-label="Close branch picker" type="button" onClick={close}>
              <X aria-hidden="true" size={13} strokeWidth={1.9} />
            </button>
          </div>
          <label className="project-settings__branch-search">
            <Search aria-hidden="true" size={13} strokeWidth={1.9} />
            <input
              ref={searchRef}
              placeholder="Find or choose a branch..."
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div
            aria-label="Branch new worktrees from"
            className="project-settings__branch-list"
            role="listbox"
          >
            {showAutoOption ? (
              <button
                aria-selected={!value}
                className="project-settings__branch-option"
                role="option"
                type="button"
                onClick={() => choose('')}
              >
                <span className="project-settings__branch-check">
                  {!value ? <Check aria-hidden="true" size={13} strokeWidth={2} /> : null}
                </span>
                <span>{autoLabel}</span>
                <small>default</small>
              </button>
            ) : null}
            {visibleOptions.map((option) => (
              <button
                aria-selected={option === value}
                className="project-settings__branch-option"
                key={option}
                role="option"
                type="button"
                onClick={() => choose(option)}
              >
                <span className="project-settings__branch-check">
                  {option === value ? <Check aria-hidden="true" size={13} strokeWidth={2} /> : null}
                </span>
                <span title={option}>{option}</span>
                {option === defaultBranch ? <small>default</small> : null}
              </button>
            ))}
            {!showAutoOption && visibleOptions.length === 0 ? (
              <p className="project-settings__branch-empty">No branches found</p>
            ) : null}
          </div>
          <div className="project-settings__branch-footer">
            {options.length} {options.length === 1 ? 'branch' : 'branches'} available
          </div>
        </div>
      ) : null}
    </div>
  )
}

function EnvironmentSection({
  settings,
  updateSettings,
}: {
  settings: ProjectSettingsState
  updateSettings: (updater: SettingsUpdater) => void
}) {
  const [addingVariable, setAddingVariable] = React.useState(false)
  const [addingEnvFile, setAddingEnvFile] = React.useState(false)
  const [envFilePath, setEnvFilePath] = React.useState('')
  const [revealedIds, setRevealedIds] = React.useState<ReadonlySet<string>>(new Set())

  const addVariables = (entries: EnvironmentEntry[], secret: boolean) => {
    updateSettings((previous) => ({
      ...previous,
      environmentVariables: mergeEnvironmentEntries(previous.environmentVariables, entries, secret, () => createId('env')),
    }))
    setRevealedIds(new Set())
    setAddingVariable(false)
  }

  const addEnvFile = () => {
    const path = envFilePath.trim()
    if (!path) return
    updateSettings((previous) => ({
      ...previous,
      filesToCopy: [...previous.filesToCopy, path],
    }))
    setEnvFilePath('')
    setAddingEnvFile(false)
  }

  return (
    <>
      <SettingsSectionHeader
        description="Configure project-specific environment variables and files copied into new worktrees."
        action={(
          <button className="project-settings__button project-settings__button--primary" type="button" onClick={() => setAddingVariable(true)}>
            <Plus size={16} />
            Add environment variable
          </button>
        )}
      />

      {addingVariable && (
        <EnvironmentVariableForm onAdd={addVariables} onCancel={() => setAddingVariable(false)} />
      )}

      {settings.environmentVariables.length === 0 ? (
        <EmptyState title="No variables set">Add a variable to make it available in this project.</EmptyState>
      ) : (
        <div className="project-settings__card project-settings__list" aria-label="Environment variables">
          {settings.environmentVariables.map((variable) => {
            const revealed = revealedIds.has(variable.id)
            return (
              <div className="project-settings__list-row" key={variable.id}>
                <div className="project-settings__list-main">
                  <strong>{variable.name}</strong>
                  <code>{variable.secret && !revealed
                    ? '••••••••'
                    : variable.redacted
                      ? 'Stored secret'
                      : variable.value || 'Empty value'}</code>
                </div>
                {variable.secret && !variable.redacted && (
                  <button
                    aria-label={revealed ? `Hide ${variable.name}` : `Show ${variable.name}`}
                    className="project-settings__icon-button"
                    type="button"
                    onClick={() => setRevealedIds((current) => {
                      const next = new Set(current)
                      if (revealed) next.delete(variable.id)
                      else next.add(variable.id)
                      return next
                    })}
                  >
                    {revealed ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                )}
                <button
                  aria-label={`Delete ${variable.name}`}
                  className="project-settings__icon-button project-settings__icon-button--danger"
                  type="button"
                  onClick={() => updateSettings((previous) => ({
                    ...previous,
                    environmentVariables: previous.environmentVariables.filter((item) => item.id !== variable.id),
                  }))}
                >
                  <Trash2 size={17} />
                </button>
              </div>
            )
          })}
        </div>
      )}

      <section className="project-settings__subsection">
        <div className="project-settings__subsection-heading">
          <div>
            <h3>Files to copy</h3>
            <p>Copy selected gitignored files from the source checkout into each new worktree.</p>
          </div>
          {!addingEnvFile && (
            <button className="project-settings__button" type="button" onClick={() => setAddingEnvFile(true)}>
              <Plus size={16} />
              Add file
            </button>
          )}
        </div>
        {addingEnvFile && (
          <div className="project-settings__card project-settings__inline-form">
            <input autoFocus value={envFilePath} onChange={(event) => setEnvFilePath(event.target.value)} placeholder=".env.local" />
            <button className="project-settings__button" type="button" onClick={() => setAddingEnvFile(false)}>Cancel</button>
            <button className="project-settings__button project-settings__button--primary" disabled={!envFilePath.trim()} type="button" onClick={addEnvFile}>Add</button>
          </div>
        )}
        {settings.filesToCopy.length > 0 && (
          <div className="project-settings__card project-settings__list">
            {settings.filesToCopy.map((filePath) => (
              <div className="project-settings__list-row" key={filePath}>
                <FileCode2 size={18} />
                <code className="project-settings__path-value">{filePath}</code>
                <button
                  aria-label={`Remove ${filePath}`}
                  className="project-settings__icon-button project-settings__icon-button--danger"
                  type="button"
                  onClick={() => updateSettings((previous) => ({
                    ...previous,
                    filesToCopy: previous.filesToCopy.filter((item) => item !== filePath),
                  }))}
                >
                  <Trash2 size={17} />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  )
}

function GitSection({
  baseRefOptions,
  defaultBranch,
  settings,
  updateSettings,
}: {
  baseRefOptions: readonly string[]
  defaultBranch: string | null
  settings: ProjectSettingsState
  updateSettings: (updater: SettingsUpdater) => void
}) {
  const updateGit = (patch: Partial<ProjectSettingsState['git']>) => {
    updateSettings((previous) => ({ ...previous, git: { ...previous.git, ...patch } }))
  }
  const selectableBaseRefs = Array.from(new Set([
    settings.git.baseRef,
    ...baseRefOptions,
  ].filter(Boolean)))

  return (
    <>
      <SettingsSectionHeader description="Configure how Radius creates and manages project worktrees." />
      <div className="project-settings__card project-settings__settings-card">
        <SettingRow
          title="Branch new worktrees from"
          description="Each worktree starts from the latest fetched commit on this branch."
          control={(
            <BaseRefPicker
              defaultBranch={defaultBranch}
              onChange={(baseRef) => updateGit({ baseRef })}
              options={selectableBaseRefs}
              remote={settings.git.remote}
              value={settings.git.baseRef}
            />
          )}
        />
        <SettingRow
          title="Git remote"
          description="The remote used to push, pull, and create pull requests."
          control={(
            <input
              aria-label="Git remote"
              className="project-settings__control-input project-settings__control-input--compact"
              value={settings.git.remote}
              onChange={(event) => updateGit({ remote: event.target.value })}
              placeholder="origin"
            />
          )}
        />
        <SettingRow
          title="Delete branch on archive"
          description="Delete the local branch when its worktree is archived."
          control={<Switch checked={settings.git.deleteBranchOnArchive} label="Delete branch on archive" onChange={(checked) => updateGit({ deleteBranchOnArchive: checked })} />}
        />
        <SettingRow
          title="Set upstream on plain git push"
          description="Configure new worktrees so a plain git push sets the branch upstream."
          control={<Switch checked={settings.git.pushAutoSetupRemote} label="Set upstream on plain git push" onChange={(checked) => updateGit({ pushAutoSetupRemote: checked })} />}
        />
      </div>
    </>
  )
}

function CodeEditor({
  label,
  onChange,
  placeholder,
  rows = 3,
  value,
}: {
  label: string
  onChange: (value: string) => void
  placeholder: string
  rows?: number
  value: string
}) {
  const lineCount = Math.max(1, value.split('\n').length)
  return (
    <div className="project-settings__code-editor">
      <div aria-hidden="true" className="project-settings__code-editor-lines">
        {Array.from({ length: lineCount }, (_, index) => {
          const lineNumber = index + 1
          return <span key={lineNumber}>{lineNumber}</span>
        })}
      </div>
      <textarea
        aria-label={label}
        rows={rows}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
    </div>
  )
}

function ScriptsSection({ settings, updateSettings }: { settings: ProjectSettingsState; updateSettings: (updater: SettingsUpdater) => void }) {
  const [adding, setAdding] = React.useState(false)
  const [name, setName] = React.useState('')
  const [command, setCommand] = React.useState('')
  const updateScripts = (patch: Partial<ProjectSettingsState['scripts']>) => {
    updateSettings((previous) => ({ ...previous, scripts: { ...previous.scripts, ...patch } }))
  }
  const addRunScript = () => {
    if (!name.trim() || !command.trim()) return
    updateScripts({
      runScripts: [
        ...settings.scripts.runScripts,
        { id: createId('run-script'), name: name.trim(), command: command.trim() },
      ],
    })
    setName('')
    setCommand('')
    setAdding(false)
  }

  return (
    <>
      <SettingsSectionHeader description="Commands that run when worktrees are set up, used, or archived." />
      <div className="project-settings__card project-settings__scripts-card">
        <div className="project-settings__script-setting">
          <div><strong>Setup command</strong><span>Runs in the background when a new worktree is created. Enter one command or multiple lines.</span></div>
          <CodeEditor label="Setup command" rows={7} value={settings.scripts.setup} onChange={(setup) => updateScripts({ setup })} placeholder="pnpm install" />
        </div>
        <div className="project-settings__script-setting">
          <div><strong>Archive script</strong><span>Runs before a worktree is archived.</span></div>
          <CodeEditor label="Archive script" value={settings.scripts.archive} onChange={(archive) => updateScripts({ archive })} placeholder="Add cleanup commands…" />
        </div>
      </div>

      <section className="project-settings__subsection project-settings__run-scripts">
        <div className="project-settings__subsection-heading">
          <div>
            <h3>Run scripts</h3>
            <p>Shortcuts for quick actions such as starting a dev server or test suite.</p>
          </div>
          {!adding && (
            <button className="project-settings__button" type="button" onClick={() => setAdding(true)}>
              <Plus size={16} />
              Add
            </button>
          )}
        </div>
        {adding && (
          <div className="project-settings__card project-settings__editor-card project-settings__run-script-editor">
            <label><span>Name</span><input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Run tests" /></label>
            <label><span>Command</span><input value={command} onChange={(event) => setCommand(event.target.value)} placeholder="pnpm test" /></label>
            <div className="project-settings__form-actions">
              <button className="project-settings__button" type="button" onClick={() => setAdding(false)}>Cancel</button>
              <button className="project-settings__button project-settings__button--primary" disabled={!name.trim() || !command.trim()} type="button" onClick={addRunScript}>Add script</button>
            </div>
          </div>
        )}
        {settings.scripts.runScripts.length === 0 && !adding ? (
          <EmptyState title="No run scripts yet">Add a shortcut to get started.</EmptyState>
        ) : settings.scripts.runScripts.length > 0 ? (
          <div className="project-settings__card project-settings__list">
            {settings.scripts.runScripts.map((script) => (
              <div className="project-settings__list-row" key={script.id}>
                <div className="project-settings__list-main"><strong>{script.name}</strong><code>{script.command}</code></div>
                <button
                  aria-label={`Delete ${script.name}`}
                  className="project-settings__icon-button project-settings__icon-button--danger"
                  type="button"
                  onClick={() => updateScripts({ runScripts: settings.scripts.runScripts.filter((item) => item.id !== script.id) })}
                ><Trash2 size={17} /></button>
              </div>
            ))}
          </div>
        ) : null}
      </section>
    </>
  )
}

function ProjectSettingsPage() {
  useInternalPageAppearanceBridge()
  const preferredEditor = useProjectGitPreferredEditor()
  const payload = React.useMemo(readProjectSettingsPagePayload, [])
  const initialSection = payload?.section && PROJECT_SETTINGS_SECTION_IDS.includes(payload.section)
    ? payload.section
    : 'environment'
  const [activeSection, setActiveSection] = React.useState<ProjectSettingsSectionId>(initialSection)
  const settingsApi = React.useMemo(() => window.browserShell.projectSettings, [])
  const {
    applySnapshot,
    error,
    setError,
    settings,
    snapshot,
    update: updateSettings,
  } = useProjectSettingsSync(settingsApi, payload?.projectPath ?? null)
  const [baseRefOptions, setBaseRefOptions] = React.useState<string[]>([])
  const [defaultBranch, setDefaultBranch] = React.useState<string | null>(null)
  const projectName = payload?.projectLabel || payload?.projectPath.split('/').filter(Boolean).pop() || 'Project'
  const sharedFilename = snapshot?.shared.path.split(/[\\/]/).filter(Boolean).pop() || 'settings.toml'

  React.useEffect(() => {
    if (!payload) return undefined
    let cancelled = false
    void window.browserShell.projectGit.status({ projectPath: payload.projectPath }).then((response) => {
      if (!cancelled && response.success) {
        setBaseRefOptions(response.branches.map((branch) => branch.name))
        setDefaultBranch(response.defaultBranch)
      }
    })
    return () => {
      cancelled = true
    }
  }, [payload])

  React.useEffect(() => {
    document.title = 'Project Settings'
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]')
    if (description) description.content = projectName
  }, [projectName])

  if (!payload) {
    return <main className="project-settings__invalid">No project was provided for this settings page.</main>
  }

  const openSharedSettings = async (app: ProjectGitOpenFileExternalApp) => {
    const response = await window.browserShell.projectSettings.openFile({
      app,
      layer: 'shared',
      projectPath: payload.projectPath,
    })
    if (!response.success) setError(response.error)
  }
  return (
    <main className="project-settings">
      <section className="project-settings__content">
        <div className="project-settings__content-inner">
          <header className="project-settings__page-header" title={payload.projectPath}>
            <div className="project-settings__title-row">
              <div>
                <h1>{projectName} settings</h1>
                <p>Editing local overrides. Shared repository values are inherited from <code>.radius/settings.toml</code>.</p>
              </div>
              <div className="project-settings__header-actions">
                <OpenSharedSettingsButton
                  availableApps={snapshot?.availableOpenFileApps ?? ['system']}
                  filename={sharedFilename}
                  onOpen={openSharedSettings}
                  preferredEditor={preferredEditor}
                />
                {/* Always rendered so the header keeps its width when the first edit creates the local file. */}
                <button
                  className="project-settings__button"
                  disabled={!snapshot?.local.exists}
                  title={snapshot?.local.exists ? undefined : 'No local overrides yet'}
                  type="button"
                  onClick={() => {
                    if (!snapshot?.local.exists) return
                    void window.browserShell.projectSettings.resetLocal({
                      expectedRevision: snapshot.revision,
                      projectPath: payload.projectPath,
                    }).then((response) => {
                      if (response.success) {
                        applySnapshot(response.snapshot)
                      } else {
                        setError(response.error)
                      }
                    })
                  }}
                >
                  Reset local overrides
                </button>
              </div>
            </div>
            <nav aria-label="Project settings">
              {NAV_ITEMS.map((item) => (
                <button
                  aria-current={activeSection === item.id ? 'page' : undefined}
                  id={`project-settings-tab-${item.id}`}
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSection(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </nav>
          </header>
          {error ? <div className="project-settings__error" role="alert">{error}</div> : null}
          <section
            aria-labelledby={`project-settings-tab-${activeSection}`}
            className="project-settings__panel"
          >
            {activeSection === 'environment' && <EnvironmentSection settings={settings} updateSettings={updateSettings} />}
            {activeSection === 'git' && (
              <GitSection
                baseRefOptions={baseRefOptions}
                defaultBranch={defaultBranch}
                settings={settings}
                updateSettings={updateSettings}
              />
            )}
            {activeSection === 'scripts' && <ScriptsSection settings={settings} updateSettings={updateSettings} />}
          </section>
        </div>
      </section>
    </main>
  )
}

const rootElement = document.getElementById('app')
if (!rootElement) throw new Error('Missing project settings app root')
createRoot(rootElement).render(
  <SentryErrorBoundary boundaryName="project-settings-internal-page">
    <ProjectSettingsPage />
  </SentryErrorBoundary>,
)
