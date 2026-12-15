// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_PROJECT_SETTINGS,
  type BrowserShellProjectSettingsChangedEvent,
  type BrowserShellProjectSettingsResponse,
  type ProjectSettingsSnapshot,
  type ProjectSettingsState,
} from '../../src/shared/project-settings/contracts'
import { useProjectSettingsSync } from '../../src/renderer/internal-pages/project-settings/use-project-settings-sync'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

const PROJECT_PATH = '/tmp/radius'

function snapshotWith(revision: string, remote: string): BrowserShellProjectSettingsResponse {
  const effective: ProjectSettingsState = {
    ...structuredClone(DEFAULT_PROJECT_SETTINGS),
    git: { ...DEFAULT_PROJECT_SETTINGS.git, remote },
  }
  return {
    success: true,
    snapshot: { diagnostics: [], effective, projectPath: PROJECT_PATH, revision } as unknown as ProjectSettingsSnapshot,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function createApi() {
  const listeners = new Set<(event: BrowserShellProjectSettingsChangedEvent) => void>()
  const api = {
    get: vi.fn<() => Promise<BrowserShellProjectSettingsResponse>>(),
    updateLocal: vi.fn<() => Promise<BrowserShellProjectSettingsResponse>>(),
    onChanged: (listener: (event: BrowserShellProjectSettingsChangedEvent) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const emitChanged = () => {
    for (const listener of listeners) listener({ projectPath: PROJECT_PATH })
  }
  return { api, emitChanged }
}

describe('useProjectSettingsSync', () => {
  let container: HTMLDivElement
  let root: Root
  let sync: ReturnType<typeof useProjectSettingsSync>

  function Harness({ api }: { api: ReturnType<typeof createApi>['api'] }) {
    sync = useProjectSettingsSync(api, PROJECT_PATH)
    return null
  }

  async function mount(api: ReturnType<typeof createApi>['api']) {
    await act(async () => root.render(<Harness api={api} />))
  }

  const setRemote = (remote: string) => act(() => {
    sync.update((previous) => ({ ...previous, git: { ...previous.git, remote } }))
  })

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('keeps a cleared git remote while the service normalizes it to origin', async () => {
    const { api, emitChanged } = createApi()
    api.get.mockResolvedValue(snapshotWith('r1', 'origin'))
    await mount(api)
    expect(sync.settings.git.remote).toBe('origin')

    api.updateLocal.mockResolvedValue(snapshotWith('r2', 'origin'))
    api.get.mockResolvedValue(snapshotWith('r2', 'origin'))
    await setRemote('')
    await act(async () => emitChanged())

    expect(api.updateLocal).toHaveBeenCalledTimes(1)
    expect(sync.settings.git.remote).toBe('')
  })

  it('does not roll back to an older save that resolves late', async () => {
    const { api } = createApi()
    api.get.mockResolvedValue(snapshotWith('r1', 'origin'))
    await mount(api)

    const first = deferred<BrowserShellProjectSettingsResponse>()
    api.updateLocal.mockReturnValueOnce(first.promise).mockResolvedValueOnce(snapshotWith('r3', 'up'))
    await setRemote('u')
    await setRemote('up')
    await act(async () => first.resolve(snapshotWith('r2', 'u')))

    expect(sync.settings.git.remote).toBe('up')
  })

  it('applies changes made outside the page', async () => {
    const { api, emitChanged } = createApi()
    api.get.mockResolvedValue(snapshotWith('r1', 'origin'))
    await mount(api)

    api.get.mockResolvedValue(snapshotWith('r9', 'upstream'))
    await act(async () => emitChanged())

    expect(sync.settings.git.remote).toBe('upstream')
  })

  it('reloads the saved settings when a save fails', async () => {
    const { api } = createApi()
    api.get.mockResolvedValue(snapshotWith('r1', 'origin'))
    await mount(api)

    api.updateLocal.mockResolvedValue({ success: false, error: 'disk full' })
    await act(async () => {
      sync.update((previous) => ({ ...previous, git: { ...previous.git, remote: 'upstream' } }))
    })

    expect(api.get).toHaveBeenCalledTimes(2)
    expect(sync.settings.git.remote).toBe('origin')
    expect(sync.error).toBe('disk full')
  })

  it('restores the saved settings when a save fails after an earlier one succeeded', async () => {
    const { api } = createApi()
    api.get.mockResolvedValue(snapshotWith('r1', 'origin'))
    await mount(api)

    api.updateLocal.mockResolvedValueOnce(snapshotWith('r2', 'up'))
    await setRemote('up')
    expect(sync.settings.git.remote).toBe('up')

    // the disk still holds the first save, so its revision matches the last saved one
    api.get.mockResolvedValue(snapshotWith('r2', 'up'))
    api.updateLocal.mockResolvedValueOnce({ success: false, error: 'read-only file' })
    await act(async () => {
      sync.update((previous) => ({ ...previous, git: { ...previous.git, remote: 'upx' } }))
    })

    expect(sync.settings.git.remote).toBe('up')
    expect(sync.error).toBe('read-only file')
  })

  it('keeps text typed while a failed save reloads from disk', async () => {
    const { api } = createApi()
    api.get.mockResolvedValue(snapshotWith('r1', 'origin'))
    await mount(api)

    const reload = deferred<BrowserShellProjectSettingsResponse>()
    api.get.mockReturnValueOnce(reload.promise)
    api.updateLocal
      .mockResolvedValueOnce({ success: false, error: 'disk full' })
      .mockResolvedValueOnce(snapshotWith('r2', 'upstream'))
    await setRemote('up')
    expect(api.get).toHaveBeenCalledTimes(2)

    await setRemote('upstream')
    await act(async () => reload.resolve(snapshotWith('r1', 'origin')))

    expect(sync.settings.git.remote).toBe('upstream')
  })

  it('skips restoring disk values when newer text was typed before the save failed', async () => {
    const { api } = createApi()
    api.get.mockResolvedValue(snapshotWith('r1', 'origin'))
    await mount(api)

    const first = deferred<BrowserShellProjectSettingsResponse>()
    api.updateLocal.mockReturnValueOnce(first.promise).mockResolvedValueOnce(snapshotWith('r2', 'upstream'))
    await setRemote('up')
    await setRemote('upstream')
    await act(async () => first.resolve({ success: false, error: 'disk full' }))

    expect(sync.settings.git.remote).toBe('upstream')
  })
})
