import { ipcRenderer, type IpcRendererEvent } from 'electron'

import {
  BROWSER_HARNESS_CURSOR_ACK_CHANNEL,
  BROWSER_HARNESS_CURSOR_HIDE_EVENT,
  BROWSER_HARNESS_CURSOR_MOVE_EVENT,
  BROWSER_HARNESS_CURSOR_NATIVE_HIDE_CHANNEL,
  BROWSER_HARNESS_CURSOR_NATIVE_MOVE_CHANNEL,
  type BrowserHarnessCursorAck,
  type BrowserHarnessCursorHideEvent,
  type BrowserHarnessCursorMoveEvent,
  type BrowserHarnessCursorNativeHideRequest,
  type BrowserHarnessCursorNativeMoveRequest,
} from '@shared/browser-harness/cursor-contracts'
import {
  BROWSER_HARNESS_PREVIEW_END_EVENT,
  BROWSER_HARNESS_PREVIEW_FRAME_EVENT,
  BROWSER_HARNESS_PREVIEW_VISIBILITY_EVENT,
  BROWSER_HARNESS_PREVIEW_RESUME_CHANNEL,
  type BrowserHarnessPreviewResumeRequest,
  type BrowserHarnessPreviewResumeResponse,
  type BrowserHarnessPreviewEnd,
  type BrowserHarnessPreviewFrame,
  type BrowserHarnessPreviewVisibility,
} from '@shared/browser-harness/preview-contracts'
import {
  BROWSER_HARNESS_PANE_RESIZED_CHANNEL,
  type BrowserHarnessPaneResizedEvent,
} from '@shared/browser-harness/pane-contracts'
import {
  BROWSER_HARNESS_SYNTHETIC_INPUT_EVENT,
  type BrowserHarnessSyntheticInputEvent,
} from '@shared/browser-harness/synthetic-input-contracts'
import {
  AGENT_HARNESS_CREATE_SESSION_CHANNEL,
  AGENT_HARNESS_RELEASE_SESSION_CHANNEL,
  AGENT_HARNESS_RECORDING_TRANSPORT_CHANNEL,
  type AgentHarnessRecordingTransport,
  BROWSER_HARNESS_CONVERSATION_DISPOSED_CHANNEL,
  type AgentHarnessCreateSessionRequest,
  type AgentHarnessCreateSessionResponse,
  type AgentHarnessReleaseSessionRequest,
  type AgentHarnessReleaseSessionResponse,
  type BrowserHarnessConversationDisposedEvent,
} from '@shared/browser-harness/agent-harness-contracts'

export const browserHarnessCursorApi = {
  onMove: (callback: (event: BrowserHarnessCursorMoveEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: BrowserHarnessCursorMoveEvent) => {
      callback(payload)
    }
    ipcRenderer.on(BROWSER_HARNESS_CURSOR_MOVE_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(BROWSER_HARNESS_CURSOR_MOVE_EVENT, handler)
    }
  },
  onHide: (callback: (event: BrowserHarnessCursorHideEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: BrowserHarnessCursorHideEvent) => {
      callback(payload)
    }
    ipcRenderer.on(BROWSER_HARNESS_CURSOR_HIDE_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(BROWSER_HARNESS_CURSOR_HIDE_EVENT, handler)
    }
  },
  ack: (payload: BrowserHarnessCursorAck) => {
    ipcRenderer.send(BROWSER_HARNESS_CURSOR_ACK_CHANNEL, payload)
  },
  moveNative: (request: BrowserHarnessCursorNativeMoveRequest) => {
    return ipcRenderer.invoke(BROWSER_HARNESS_CURSOR_NATIVE_MOVE_CHANNEL, request) as Promise<boolean>
  },
  hideNative: (request: BrowserHarnessCursorNativeHideRequest) => {
    return ipcRenderer.invoke(BROWSER_HARNESS_CURSOR_NATIVE_HIDE_CHANNEL, request) as Promise<boolean>
  },
}

export const browserHarnessPreviewApi = {
  queryVisibility: (request: BrowserHarnessPreviewResumeRequest & { chatWebContentsId: number }) =>
    ipcRenderer.invoke(BROWSER_HARNESS_PREVIEW_RESUME_CHANNEL, request) as Promise<BrowserHarnessPreviewResumeResponse | null>,
  onFrame: (callback: (event: BrowserHarnessPreviewFrame) => void) => {
    const handler = (_event: IpcRendererEvent, payload: BrowserHarnessPreviewFrame) => {
      callback(payload)
    }
    ipcRenderer.on(BROWSER_HARNESS_PREVIEW_FRAME_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(BROWSER_HARNESS_PREVIEW_FRAME_EVENT, handler)
    }
  },
  onEnd: (callback: (event: BrowserHarnessPreviewEnd) => void) => {
    const handler = (_event: IpcRendererEvent, payload: BrowserHarnessPreviewEnd) => {
      callback(payload)
    }
    ipcRenderer.on(BROWSER_HARNESS_PREVIEW_END_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(BROWSER_HARNESS_PREVIEW_END_EVENT, handler)
    }
  },
  onVisibility: (callback: (event: BrowserHarnessPreviewVisibility) => void) => {
    const handler = (_event: IpcRendererEvent, payload: BrowserHarnessPreviewVisibility) => {
      callback(payload)
    }
    ipcRenderer.on(BROWSER_HARNESS_PREVIEW_VISIBILITY_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(BROWSER_HARNESS_PREVIEW_VISIBILITY_EVENT, handler)
    }
  },
}

export const browserHarnessPaneApi = {
  /** The shell reports a bound ContentView's on-screen size (see pane-contracts). */
  notifyResized: (event: BrowserHarnessPaneResizedEvent) => {
    ipcRenderer.send(BROWSER_HARNESS_PANE_RESIZED_CHANNEL, event)
  },
}

export const browserHarnessSyntheticInputApi = {
  onEvent: (callback: (event: BrowserHarnessSyntheticInputEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: BrowserHarnessSyntheticInputEvent) => {
      callback(payload)
    }
    ipcRenderer.on(BROWSER_HARNESS_SYNTHETIC_INPUT_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(BROWSER_HARNESS_SYNTHETIC_INPUT_EVENT, handler)
    }
  },
}

export const agentHarnessApi = {
  /**
   * Harness RPC endpoint for out-of-process recorders. No in-tree caller: the
   * eval task recorder (inspector tools/agent-harness/src/task-recorder.mjs)
   * calls it over CDP, then streams recording geometry from main directly.
   */
  getRecordingTransport: () => ipcRenderer.invoke(AGENT_HARNESS_RECORDING_TRANSPORT_CHANNEL) as Promise<AgentHarnessRecordingTransport>,
  createBrowserHarnessSession: (request: AgentHarnessCreateSessionRequest = {}) => {
    return ipcRenderer.invoke(
      AGENT_HARNESS_CREATE_SESSION_CHANNEL,
      request,
    ) as Promise<AgentHarnessCreateSessionResponse>
  },
  releaseBrowserHarnessSession: (request: AgentHarnessReleaseSessionRequest = {}) => {
    return ipcRenderer.invoke(
      AGENT_HARNESS_RELEASE_SESSION_CHANNEL,
      request,
    ) as Promise<AgentHarnessReleaseSessionResponse>
  },
  notifyConversationDisposed: (event: BrowserHarnessConversationDisposedEvent) => {
    ipcRenderer.send(BROWSER_HARNESS_CONVERSATION_DISPOSED_CHANNEL, event)
  },
}
