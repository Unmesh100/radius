import * as React from 'react'

import type {
  BrowserShellProjectSettingsApi,
  ProjectSettingsSnapshot,
} from '@shared/project-settings/contracts'
import { EMPTY_PROJECT_SETTINGS, type ProjectSettingsState } from './project-settings-state'

export type SettingsUpdater = (previous: ProjectSettingsState) => ProjectSettingsState

type ProjectSettingsSyncApi = Pick<BrowserShellProjectSettingsApi, 'get' | 'onChanged' | 'updateLocal'>

function diagnosticsMessage(snapshot: ProjectSettingsSnapshot): string | null {
  return snapshot.diagnostics.map((diagnostic) => diagnostic.message).join('\n') || null
}

export function useProjectSettingsSync(api: ProjectSettingsSyncApi, projectPath: string | null) {
  const [settings, setSettings] = React.useState<ProjectSettingsState>(() => structuredClone(EMPTY_PROJECT_SETTINGS))
  const [snapshot, setSnapshot] = React.useState<ProjectSettingsSnapshot | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const settingsRef = React.useRef(settings)
  const snapshotPathRef = React.useRef<string | null>(null)
  const pendingSavesRef = React.useRef(0)
  const savedRevisionRef = React.useRef<string | null>(null)
  // counts form edits, so a failed save's recovery can tell whether newer text exists
  const editCountRef = React.useRef(0)

  const applySnapshot = React.useCallback((next: ProjectSettingsSnapshot, keepSettings = false) => {
    snapshotPathRef.current = next.projectPath
    setSnapshot(next)
    setError(diagnosticsMessage(next))
    if (keepSettings) return
    settingsRef.current = next.effective
    setSettings(next.effective)
  }, [])

  // recoverEdit: reload after the save of that edit failed. Put the on-disk
  // values back even when the disk revision still matches our last successful
  // save, unless the user has typed since; that newer edit saves on its own.
  const load = React.useCallback(async (recoverEdit?: number) => {
    if (!projectPath) return
    const response = await api.get({ projectPath })
    if (!response.success) {
      setError(response.error)
      return
    }
    // our own saves come back through the change event; keep the form as typed
    const keepForm = recoverEdit !== undefined
      ? editCountRef.current !== recoverEdit
      : pendingSavesRef.current > 0 || response.snapshot.revision === savedRevisionRef.current
    applySnapshot(response.snapshot, keepForm)
  }, [api, applySnapshot, projectPath])

  React.useEffect(() => {
    if (!projectPath) return undefined
    void load()
    return api.onChanged((event) => {
      if (event.projectPath !== projectPath && event.projectPath !== snapshotPathRef.current) return
      void load()
    })
  }, [api, load, projectPath])

  const save = React.useCallback(async (next: ProjectSettingsState, edit: number) => {
    if (!projectPath) return
    pendingSavesRef.current += 1
    let response: Awaited<ReturnType<ProjectSettingsSyncApi['updateLocal']>>
    try {
      response = await api.updateLocal({ projectPath, settings: next })
    } finally {
      pendingSavesRef.current -= 1
    }
    if (!response.success) {
      if (editCountRef.current === edit) await load(edit)
      // after the reload, which resets the error to the snapshot's diagnostics
      setError(response.error)
      return
    }
    savedRevisionRef.current = response.snapshot.revision
    applySnapshot(response.snapshot, true)
  }, [api, applySnapshot, load, projectPath])

  const update = React.useCallback((updater: SettingsUpdater) => {
    const next = updater(settingsRef.current)
    settingsRef.current = next
    setSettings(next)
    editCountRef.current += 1
    void save(next, editCountRef.current)
  }, [save])

  return { applySnapshot, error, setError, settings, snapshot, update }
}
