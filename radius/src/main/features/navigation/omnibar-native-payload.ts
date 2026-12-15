import type {
  OmnibarOverlayInputEvent,
  OmnibarOverlaySelectedSuggestion,
  OmnibarOverlayShowResponse,
  OmnibarSubactionRequest,
} from '@shared/omnibar-overlay/contracts'

export function parseOmnibarSubactionRequest(value: unknown): OmnibarSubactionRequest | undefined {
  if (!value || typeof value !== 'object') return undefined
  const data = value as Partial<OmnibarSubactionRequest>
  if (!Array.isArray(data.path) || data.path.length > 8 ||
      !data.path.every(id => typeof id === 'string' && id.length > 0 && id.length <= 4096) ||
      typeof data.revision !== 'number' || !Number.isSafeInteger(data.revision) || data.revision < 0 ||
      typeof data.query !== 'string' || data.query.length > 4096) return undefined
  return { path: data.path, revision: data.revision, query: data.query }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function parseSelectedSuggestion(value: unknown): OmnibarOverlaySelectedSuggestion | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  const id = optionalString(candidate.id)
  const rawIndex = candidate.index
  if (!id || typeof rawIndex !== 'number' || !Number.isInteger(rawIndex) || rawIndex < 0) {
    return null
  }
  const requestId = optionalString(candidate.requestId)
  const type = optionalString(candidate.type)
  const nativeLineIndex =
    typeof candidate.nativeLineIndex === 'number' &&
    Number.isInteger(candidate.nativeLineIndex) &&
    candidate.nativeLineIndex >= 0
      ? candidate.nativeLineIndex
      : undefined
  const actionIndex =
    typeof candidate.actionIndex === 'number' &&
    Number.isInteger(candidate.actionIndex) &&
    candidate.actionIndex >= 0
      ? candidate.actionIndex
      : undefined
  const tabSwitchConfirmed = candidate.tabSwitchConfirmed === true
  return {
    id,
    index: rawIndex,
    ...(actionIndex !== undefined ? { actionIndex } : {}),
    ...(tabSwitchConfirmed ? { tabSwitchConfirmed } : {}),
    ...(requestId ? { requestId } : {}),
    ...(typeof candidate.url === 'string' ? { url: candidate.url } : {}),
    ...(typeof candidate.fillIntoEdit === 'string' ? { fillIntoEdit: candidate.fillIntoEdit } : {}),
    ...(type ? { type } : {}),
    ...(nativeLineIndex !== undefined ? { nativeLineIndex } : {}),
  }
}

export function parseNativeOmnibarResponse(json: string): OmnibarOverlayShowResponse {
  try {
    const parsed = JSON.parse(json) as Partial<OmnibarOverlayShowResponse>
    const rawAction = parsed.action as string | undefined
    const action =
      rawAction === 'submit' ||
      rawAction === 'chat' ||
      rawAction === 'dismiss' ||
      rawAction === 'fallback'
        ? rawAction
        : 'dismiss'
    return {
      action,
      ...(typeof parsed.siteId === 'string' ? { siteId: parsed.siteId } : {}),
      value: typeof parsed.value === 'string' ? parsed.value : null,
      selectedSuggestion: parseSelectedSuggestion(parsed.selectedSuggestion),
      ...(parsed.commandHeld === true ? { commandHeld: true } : {}),
      ...(parsed.restorePageFocus === false ? { restorePageFocus: false } : {}),
    }
  } catch {
    return {
      action: 'dismiss',
      value: null,
      selectedSuggestion: null,
    }
  }
}

export function parseNativeOmnibarInputEvent(
  json: string,
  fallbackPromptId: string,
): OmnibarOverlayInputEvent {
  try {
    const parsed = JSON.parse(json) as {
      promptId?: unknown
      value?: unknown
      type?: unknown
      keywordHintActivated?: unknown
      scopeActive?: unknown
      scope?: unknown
      scopeChanged?: unknown
      keywordModeEntryMethod?: unknown
      preventInlineAutocomplete?: unknown
      selectedSuggestion?: unknown
      subaction?: unknown
    }
    const rawType = parsed.type
    const type =
      rawType === 'delete-suggestion' || rawType === 'selection' || rawType === 'input'
        ? rawType
        : 'input'
    const selectedSuggestion = parseSelectedSuggestion(parsed.selectedSuggestion)
    const rawScope = parsed.scope && typeof parsed.scope === 'object'
      ? parsed.scope as Record<string, unknown> : null
    const scope = rawScope && typeof rawScope.keyword === 'string' && typeof rawScope.label === 'string'
      ? { keyword: rawScope.keyword, label: rawScope.label,
          ...(typeof rawScope.placeholder === 'string' ? { placeholder: rawScope.placeholder } : {}) }
      : null
    const entryMethod = parsed.keywordModeEntryMethod
    return {
      promptId: typeof parsed.promptId === 'string' ? parsed.promptId : fallbackPromptId,
      value: typeof parsed.value === 'string' ? parsed.value : '',
      type,
      keywordHintActivated: parsed.keywordHintActivated === true,
      ...(typeof parsed.scopeActive === 'boolean' ? { scopeActive: parsed.scopeActive, scope } : {}),
      ...(typeof parsed.scopeChanged === 'boolean' ? { scopeChanged: parsed.scopeChanged } : {}),
      ...(['tab', 'space-at-end', 'space-in-middle', 'question-mark', 'selected-suggestion'].includes(String(entryMethod))
        ? { keywordModeEntryMethod: entryMethod as OmnibarOverlayInputEvent['keywordModeEntryMethod'] } : {}),
      preventInlineAutocomplete: parsed.preventInlineAutocomplete === true,
      ...(selectedSuggestion ? { selectedSuggestion } : {}),
      ...(parseOmnibarSubactionRequest(parsed.subaction) ? { subaction: parseOmnibarSubactionRequest(parsed.subaction) } : {}),
    }
  } catch {
    return { promptId: fallbackPromptId, value: '', type: 'input' }
  }
}
