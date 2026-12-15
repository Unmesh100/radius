export const OMNIBAR_OVERLAY_SHOW_CHANNEL = 'browser-shell:omnibar-overlay:show'
export const OMNIBAR_OVERLAY_AVAILABILITY_CHANNEL = 'browser-shell:omnibar-overlay:availability'
export const OMNIBAR_OVERLAY_HIDE_CHANNEL = 'browser-shell:omnibar-overlay:hide'
export const OMNIBAR_OVERLAY_UPDATE_CHANNEL = 'browser-shell:omnibar-overlay:update'
export const OMNIBAR_OVERLAY_INPUT_EVENT = 'browser-shell:omnibar-overlay:input'
export const OMNIBAR_OVERLAY_NATIVE_DIAGNOSTICS_FOR_TEST_CHANNEL =
  'browser-shell:omnibar-overlay:native-diagnostics-for-test'
export const OMNIBAR_OVERLAY_NATIVE_REPLACE_TEXT_FOR_TEST_CHANNEL =
  'browser-shell:omnibar-overlay:native-replace-text-for-test'

export interface NativeOmnibarDiagnostics {
  active: boolean
  promptId: string | null
  value: string
  suggestionCount: number
  selectedIndex: number | null
  selectedRange: { location: number; length: number } | null
  textFieldIsFirstResponder: boolean
  editorFrame: { x: number; y: number; width: number; height: number }
  textFieldFrame: { x: number; y: number; width: number; height: number }
  windowIsKey: boolean
  applicationIsActive: boolean
}

export interface OmnibarSuggestionSessionState {
  zeroPrefixEnabled: boolean
  numZeroPrefixSuggestionsShown: number
  zeroPrefixSuggestionsShownInSession: boolean
  typedSuggestionsShownInSession: boolean
  zeroPrefixSearchSuggestionsShownInSession: boolean
  zeroPrefixUrlSuggestionsShownInSession: boolean
  typedSearchSuggestionsShownInSession: boolean
  typedUrlSuggestionsShownInSession: boolean
  contextualSearchSuggestionsShownInSession: boolean
  lensActionShownInSession: boolean
}

export type OmnibarDefaultAction =
  | 'new-tab-in-group' | 'new-terminal' | 'new-chat' | 'contact-team'
  | 'new-chat-in-project' | 'new-chat-in-group' | 'new-terminal-in-group'

export interface OmnibarOverlaySuggestion {
  /** A compact group heading before this row (not a selectable result). */
  sectionTitle?: string
  /** Enter another action list without closing the native palette. */
  subaction?: { id: string; label: string; placeholder?: string }
  actionId?: string
  actionKeywords?: string[]
  actionDisabledReason?: string
  paletteAction?: OmnibarDefaultAction
  id: string
  title: string
  subtitle?: string
  url: string
  tabId?: number
  contentsPrefix?: string
  fillIntoEdit?: string
  inlineAutocompletion?: string
  type?: string
  provider?: string
  requestId?: string
  faviconDataUri?: string
  imageUrl?: string
  imageDominantColor?: string
  iconUrl?: string
  entityId?: string
  websiteUri?: string
  answerType?: number
  answerHeadline?: string
  answerSubhead?: string
  suggestionGroupId?: number
  subtypes?: number[]
  actionHints?: string[]
  hasTakeoverAction?: boolean
  takeoverActionHint?: string
  hasTabMatch?: boolean
  pedalId?: number
  affordance?: string
  allowedToBeDefaultMatch?: boolean
  providerDone?: boolean
  fromPrevious?: boolean
  session?: OmnibarSuggestionSessionState
  keyword?: string
  keywordMode?: boolean
  keywordHint?: boolean
  keywordPlaceholder?: string
  nativeLineIndex?: number
  deletable?: boolean
}

export interface OmnibarOverlayScope {
  keyword: string
  label: string
  placeholder?: string
}

export interface OmnibarOverlaySelection {
  line: number
  actionIndex?: number
  state: 'normal' | 'keyword' | 'action'
  matchId?: string
}

export interface OmnibarOverlayShowRequest {
  siteSearch?: { space: boolean; sites: import('../navigation/site-search').AddressFieldSite[] }
  actions?: OmnibarOverlaySuggestion[]
  actionsTabEnabled?: boolean
  initialActionsMode?: boolean
  /** Open a child action immediately, before the native editor's first paint. */
  initialSubaction?: NonNullable<OmnibarOverlaySuggestion['subaction']>
  promptId: string
  /** Exact native toolbar target captured when this prompt was opened. */
  targetTabId?: number
  /** Null for a single pane; otherwise the focused split leaf identity. */
  targetCellId?: string | null
  /** Electron layout revision used to reject a stale native launch. */
  sourceNativeLayoutRevision?: number
  /**
   * Compatibility geometry for the Objective-C++ presenter. The integrated
   * Swift presenter derives its frame from AppKit-owned toolbar geometry.
   */
  anchorRect?: {
    x: number
    y: number
    width: number
    height: number
  }
  initialValue: string
  selectInitialText?: boolean
  initialSelectionStart?: number
  placeholder?: string
  accentColor?: string
  appearance?: 'light' | 'dark'
  scope?: OmnibarOverlayScope | null
  suggestions?: OmnibarOverlaySuggestion[]
  /** Empty-input actions retained even when this prompt opens with a selected URL. */
  defaultActions?: OmnibarOverlaySuggestion[]
}

export interface OmnibarOverlaySelectedSuggestion {
  id: string
  index: number
  actionIndex?: number
  tabSwitchConfirmed?: boolean
  requestId?: string
  url?: string
  fillIntoEdit?: string
  type?: string
  nativeLineIndex?: number
}

export interface OmnibarOverlayShowResponse {
  siteId?: string
  commandHeld?: boolean
  action: 'submit' | 'chat' | 'dismiss' | 'fallback'
  value: string | null
  restorePageFocus?: boolean
  selectedSuggestion?: OmnibarOverlaySelectedSuggestion | null
}

export interface OmnibarOverlayHideRequest {
  promptId: string
}

export interface OmnibarOverlayUpdateRequest {
  subaction?: OmnibarSubactionRequest
  actions?: OmnibarOverlaySuggestion[]
  promptId: string
  appearance?: 'light' | 'dark'
  suggestions: OmnibarOverlaySuggestion[]
  scope?: OmnibarOverlayScope | null
  selection?: OmnibarOverlaySelection | null
  defaultIndex?: number | null
  /** Whether Chromium changed the default inline-eligible match. */
  defaultMatchChanged?: boolean
  /** Monotonic native AutocompleteController sequence for this session. */
  resultSeq?: number
  /** Native AutocompleteController session that owns resultSeq. */
  sessionId?: string
  /** Whether Chromium considers this result snapshot final for the input. */
  done?: boolean
}

export interface OmnibarOverlayInputEvent {
  subaction?: OmnibarSubactionRequest
  promptId: string
  value: string
  type?: 'input' | 'delete-suggestion' | 'selection'
  keywordHintActivated?: boolean
  /**
   * Present when the native editor is authoritative for keyword-scope state.
   * Older native bridges omit this field, allowing the renderer compatibility
   * path to infer scope from the cached Chromium suggestions.
   */
  scopeActive?: boolean
  scope?: OmnibarOverlayScope | null
  scopeChanged?: boolean
  keywordModeEntryMethod?:
    | 'tab'
    | 'space-at-end'
    | 'space-in-middle'
    | 'question-mark'
    | 'selected-suggestion'
  preventInlineAutocomplete?: boolean
  selectedSuggestion?: OmnibarOverlaySelectedSuggestion | null
}

/** Native-owned generation fences async child lists against typing/back/re-entry. */
export interface OmnibarSubactionRequest {
  path: string[]
  revision: number
  query: string
}
