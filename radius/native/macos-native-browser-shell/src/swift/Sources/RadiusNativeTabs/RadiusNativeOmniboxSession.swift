import Foundation

public struct RadiusNativeOmniboxSubaction: Codable, Equatable, Sendable {
  public let id: String
  public let label: String
  public let placeholder: String?
  public init(id: String, label: String, placeholder: String? = nil) {
    self.id = id; self.label = label; self.placeholder = placeholder
  }
}

public struct RadiusNativeOmniboxSubactionRequest: Codable, Equatable, Sendable {
  public let path: [String]
  public let revision: Int
  public let query: String
  public init(path: [String], revision: Int, query: String) {
    self.path = path; self.revision = revision; self.query = query
  }
}

public struct RadiusNativeOmniboxSuggestion: Codable, Equatable, Sendable {
  public let sectionTitle: String?
  public let subaction: RadiusNativeOmniboxSubaction?
  public let actionId: String?
  public let actionKeywords: [String]?
  public let actionDisabledReason: String?
  public let paletteAction: String?
  public let id: String
  public let title: String
  public let subtitle: String?
  public let url: String
  public let tabId: Int?
  public let contentsPrefix: String?
  public let fillIntoEdit: String?
  public let inlineAutocompletion: String?
  public let type: String?
  public let provider: String?
  public let requestId: String?
  public let faviconDataUri: String?
  public let imageUrl: String?
  public let imageDominantColor: String?
  public let iconUrl: String?
  public let entityId: String?
  public let websiteUri: String?
  public let answerType: Int?
  public let answerHeadline: String?
  public let answerSubhead: String?
  public let suggestionGroupId: Int?
  public let subtypes: [Int]?
  public let actionHints: [String]?
  public let hasTakeoverAction: Bool?
  public let takeoverActionHint: String?
  public let hasTabMatch: Bool?
  public let pedalId: Int?
  public let affordance: String?
  public let allowedToBeDefaultMatch: Bool?
  public let providerDone: Bool?
  public let fromPrevious: Bool?
  public let keyword: String?
  public let keywordMode: Bool?
  public let keywordHint: Bool?
  public let keywordPlaceholder: String?
  public let nativeLineIndex: Int?
  public let deletable: Bool?

  public init(
    id: String,
    title: String,
    paletteAction: String? = nil,
    subtitle: String? = nil,
    url: String = "",
    tabId: Int? = nil,
    contentsPrefix: String? = nil,
    fillIntoEdit: String? = nil,
    inlineAutocompletion: String? = nil,
    type: String? = nil,
    provider: String? = nil,
    requestId: String? = nil,
    faviconDataUri: String? = nil,
    imageUrl: String? = nil,
    imageDominantColor: String? = nil,
    iconUrl: String? = nil,
    entityId: String? = nil,
    websiteUri: String? = nil,
    answerType: Int? = nil,
    answerHeadline: String? = nil,
    answerSubhead: String? = nil,
    suggestionGroupId: Int? = nil,
    subtypes: [Int]? = nil,
    actionHints: [String]? = nil,
    hasTakeoverAction: Bool? = nil,
    takeoverActionHint: String? = nil,
    hasTabMatch: Bool? = nil,
    pedalId: Int? = nil,
    affordance: String? = nil,
    allowedToBeDefaultMatch: Bool? = nil,
    providerDone: Bool? = nil,
    fromPrevious: Bool? = nil,
    keyword: String? = nil,
    keywordMode: Bool? = nil,
    keywordHint: Bool? = nil,
    keywordPlaceholder: String? = nil,
    nativeLineIndex: Int? = nil,
    deletable: Bool? = nil,
    actionId: String? = nil,
    actionKeywords: [String]? = nil,
    actionDisabledReason: String? = nil,
    subaction: RadiusNativeOmniboxSubaction? = nil,
    sectionTitle: String? = nil
  ) {
    self.id = id
    self.paletteAction = paletteAction
    self.title = title
    self.subtitle = subtitle
    self.url = url
    self.tabId = tabId
    self.contentsPrefix = contentsPrefix
    self.fillIntoEdit = fillIntoEdit
    self.inlineAutocompletion = inlineAutocompletion
    self.type = type
    self.provider = provider
    self.requestId = requestId
    self.faviconDataUri = faviconDataUri
    self.imageUrl = imageUrl
    self.imageDominantColor = imageDominantColor
    self.iconUrl = iconUrl
    self.entityId = entityId
    self.websiteUri = websiteUri
    self.answerType = answerType
    self.answerHeadline = answerHeadline
    self.answerSubhead = answerSubhead
    self.suggestionGroupId = suggestionGroupId
    self.subtypes = subtypes
    self.actionHints = actionHints
    self.hasTakeoverAction = hasTakeoverAction
    self.takeoverActionHint = takeoverActionHint
    self.hasTabMatch = hasTabMatch
    self.pedalId = pedalId
    self.affordance = affordance
    self.allowedToBeDefaultMatch = allowedToBeDefaultMatch
    self.providerDone = providerDone
    self.fromPrevious = fromPrevious
    self.keyword = keyword
    self.keywordMode = keywordMode
    self.keywordHint = keywordHint
    self.keywordPlaceholder = keywordPlaceholder
    self.nativeLineIndex = nativeLineIndex
    self.deletable = deletable
    self.actionId = actionId
    self.actionKeywords = actionKeywords
    self.actionDisabledReason = actionDisabledReason
    self.subaction = subaction
    self.sectionTitle = sectionTitle
  }

  public var stableIdentity: String {
    requestId.map { "\($0):\(id)" } ?? id
  }

  public var isPaletteAction: Bool {
    isCommandAction || type == "radius-action" &&
      ["new-tab-in-group", "new-terminal", "new-chat", "contact-team",
       "new-chat-in-project", "new-chat-in-group", "new-terminal-in-group"].contains(paletteAction ?? "")
  }

  public var isActionsEmptyState: Bool { type == "radius-command-empty" }

  public var isCommandAction: Bool {
    (type == "radius-command" || isActionsEmptyState && actionId == "app.open-config")
      && actionId?.isEmpty == false
  }

  public var previewValue: String {
    let fill = fillIntoEdit?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !fill.isEmpty { return fill }
    let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
    if !title.isEmpty { return title }
    return url.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  public var submissionValue: String {
    let target = url.trimmingCharacters(in: .whitespacesAndNewlines)
    if !target.isEmpty { return target }
    return fillIntoEdit?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }

  public var permitsDefaultSelection: Bool {
    allowedToBeDefaultMatch != false && actionDisabledReason == nil
  }

  public var isOpenTabSuggestion: Bool {
    if type == "open-tab" || type == "tab-switch" || hasTabMatch == true {
      return true
    }
    return actionHints?.contains {
      $0.trimmingCharacters(in: .whitespacesAndNewlines)
        .lowercased() == "switch to this tab"
    } == true
  }

  public func actionHint(at index: Int) -> String? {
    guard let actionHints, actionHints.indices.contains(index) else { return nil }
    let hint = actionHints[index].trimmingCharacters(in: .whitespacesAndNewlines)
    return hint.isEmpty ? nil : hint
  }

  public func actionIsSwitchToTab(at index: Int) -> Bool {
    actionHint(at: index)?.lowercased() == "switch to this tab"
  }
}

public struct RadiusNativeOmniboxSelection: Codable, Equatable, Sendable {
  public let line: Int
  public let actionIndex: Int?
  public let state: String
  public let matchId: String?

  public init(
    line: Int,
    actionIndex: Int? = nil,
    state: String = "normal",
    matchId: String? = nil
  ) {
    self.line = line
    self.actionIndex = actionIndex
    self.state = state
    self.matchId = matchId
  }
}

public struct RadiusAddressFieldSite: Codable, Equatable, Sendable {
  public let id: String
  public let name: String
  public let keywords: [String]
  public var minimumPrefixLength: Int? = nil
  public var faviconDataUri: String? = nil
  public let color: String
  public let recent: [String]
}

public struct RadiusSiteSearchCatalog: Codable, Equatable, Sendable {
  public let space: Bool
  public let sites: [RadiusAddressFieldSite]
}

public struct RadiusNativeOmniboxShowRequest: Codable, Equatable, Sendable {
  public let promptId: String
  public let siteSearch: RadiusSiteSearchCatalog?
  public let targetTabId: Int?
  public let targetCellId: String?
  public let sourceNativeLayoutRevision: Int?
  public let anchorRect: RadiusNativeBrowserGeometryRect
  public let initialValue: String
  public let selectInitialText: Bool?
  public let initialSelectionStart: Int?
  public let placeholder: String?
  public let accentColor: String?
  public let appearance: String?
  public let scope: RadiusNativeOmniboxScopeIdentity?
  public let suggestions: [RadiusNativeOmniboxSuggestion]?
  public let defaultActions: [RadiusNativeOmniboxSuggestion]?
  public let actions: [RadiusNativeOmniboxSuggestion]?
  public let actionsTabEnabled: Bool?
  public let initialActionsMode: Bool?
  public let initialSubaction: RadiusNativeOmniboxSubaction?

  public init(
    promptId: String,
    siteSearch: RadiusSiteSearchCatalog? = nil,
    targetTabId: Int? = nil,
    targetCellId: String? = nil,
    sourceNativeLayoutRevision: Int? = nil,
    anchorRect: RadiusNativeBrowserGeometryRect,
    initialValue: String,
    selectInitialText: Bool? = true,
    initialSelectionStart: Int? = nil,
    placeholder: String? = nil,
    accentColor: String? = nil,
    appearance: String? = nil,
    scope: RadiusNativeOmniboxScopeIdentity? = nil,
    suggestions: [RadiusNativeOmniboxSuggestion]? = nil,
    defaultActions: [RadiusNativeOmniboxSuggestion]? = nil,
    actions: [RadiusNativeOmniboxSuggestion]? = nil,
    actionsTabEnabled: Bool? = nil,
    initialActionsMode: Bool? = nil,
    initialSubaction: RadiusNativeOmniboxSubaction? = nil
  ) {
    self.promptId = promptId
    self.siteSearch = siteSearch
    self.targetTabId = targetTabId
    self.targetCellId = targetCellId
    self.sourceNativeLayoutRevision = sourceNativeLayoutRevision
    self.anchorRect = anchorRect
    self.initialValue = initialValue
    self.selectInitialText = selectInitialText
    self.initialSelectionStart = initialSelectionStart
    self.placeholder = placeholder
    self.accentColor = accentColor
    self.appearance = appearance
    self.scope = scope
    self.suggestions = suggestions
    self.defaultActions = defaultActions
    self.actions = actions
    self.actionsTabEnabled = actionsTabEnabled
    self.initialActionsMode = initialActionsMode
    self.initialSubaction = initialSubaction
  }
}

public struct RadiusNativeOmniboxUpdateRequest: Codable, Equatable, Sendable {
  public let subaction: RadiusNativeOmniboxSubactionRequest?
  public let actions: [RadiusNativeOmniboxSuggestion]?
  public let appearance: String?
  public let suggestions: [RadiusNativeOmniboxSuggestion]
  public let scope: RadiusNativeOmniboxScopeIdentity?
  public let selection: RadiusNativeOmniboxSelection?
  public let defaultIndex: Int?
  public let defaultMatchChanged: Bool?
  public let resultSeq: Int?
  public let sessionId: String?
  public let done: Bool?

  public init(
    appearance: String? = nil,
    suggestions: [RadiusNativeOmniboxSuggestion],
    scope: RadiusNativeOmniboxScopeIdentity? = nil,
    selection: RadiusNativeOmniboxSelection? = nil,
    defaultIndex: Int? = nil,
    defaultMatchChanged: Bool? = nil,
    resultSeq: Int? = nil,
    sessionId: String? = nil,
    done: Bool? = nil,
    actions: [RadiusNativeOmniboxSuggestion]? = nil,
    subaction: RadiusNativeOmniboxSubactionRequest? = nil
  ) {
    self.actions = actions
    self.subaction = subaction
    self.appearance = appearance
    self.suggestions = suggestions
    self.scope = scope
    self.selection = selection
    self.defaultIndex = defaultIndex
    self.defaultMatchChanged = defaultMatchChanged
    self.resultSeq = resultSeq
    self.sessionId = sessionId
    self.done = done
  }
}

public struct RadiusNativeOmniboxSelectedSuggestion: Codable, Equatable, Sendable {
  public let id: String
  public let index: Int
  public let actionIndex: Int?
  public let tabSwitchConfirmed: Bool?
  public let requestId: String?
  public let url: String?
  public let fillIntoEdit: String?
  public let type: String?
  public let nativeLineIndex: Int?

  init(
    suggestion: RadiusNativeOmniboxSuggestion,
    index: Int,
    actionIndex: Int? = nil,
    tabSwitchConfirmed: Bool = false
  ) {
    id = suggestion.id
    self.index = index
    self.actionIndex = actionIndex
    self.tabSwitchConfirmed = tabSwitchConfirmed ? true : nil
    requestId = suggestion.requestId
    url = suggestion.url.isEmpty ? nil : suggestion.url
    fillIntoEdit = suggestion.fillIntoEdit
    // The empty-state row is another presentation of the catalog's config
    // command. Keep execution on the normal, host-validated command path.
    type = suggestion.isCommandAction ? "radius-command" : suggestion.type
    nativeLineIndex = suggestion.nativeLineIndex
  }
}

public struct RadiusNativeOmniboxResponse: Codable, Equatable, Sendable {
  public let siteId: String?
  public let commandHeld: Bool?
  public let action: String
  public let value: String?
  public let selectedSuggestion: RadiusNativeOmniboxSelectedSuggestion?
  public let restorePageFocus: Bool?

  public init(
    action: String,
    value: String?,
    commandHeld: Bool? = nil,
    selectedSuggestion: RadiusNativeOmniboxSelectedSuggestion? = nil,
    restorePageFocus: Bool? = nil,
    siteId: String? = nil
  ) {
    self.action = action
    self.commandHeld = commandHeld
    self.value = value
    self.selectedSuggestion = selectedSuggestion
    self.siteId = siteId
    self.restorePageFocus = restorePageFocus
  }
}

public struct RadiusNativeOmniboxInputEvent: Codable, Equatable, Sendable {
  public let subaction: RadiusNativeOmniboxSubactionRequest?
  public let promptId: String
  public let value: String
  public let type: String?
  public let keywordHintActivated: Bool?
  public let scopeActive: Bool
  public let scope: RadiusNativeOmniboxScopeIdentity?
  public let keywordModeEntryMethod: String?
  public let scopeChanged: Bool?
  public let preventInlineAutocomplete: Bool?
  public let selectedSuggestion: RadiusNativeOmniboxSelectedSuggestion?

  public init(
    promptId: String,
    value: String,
    type: String? = nil,
    keywordHintActivated: Bool? = nil,
    scopeActive: Bool = false,
    scope: RadiusNativeOmniboxScopeIdentity? = nil,
    keywordModeEntryMethod: String? = nil,
    scopeChanged: Bool? = nil,
    preventInlineAutocomplete: Bool? = nil,
    selectedSuggestion: RadiusNativeOmniboxSelectedSuggestion? = nil,
    subaction: RadiusNativeOmniboxSubactionRequest? = nil
  ) {
    self.promptId = promptId
    self.value = value
    self.type = type
    self.keywordHintActivated = keywordHintActivated
    self.scopeActive = scopeActive
    self.scope = scope
    self.keywordModeEntryMethod = keywordModeEntryMethod
    self.scopeChanged = scopeChanged
    self.preventInlineAutocomplete = preventInlineAutocomplete
    self.selectedSuggestion = selectedSuggestion
    self.subaction = subaction
  }
}

public struct RadiusNativeOmniboxSession: Equatable, Sendable {
  public static let maximumActions = 512
  public let promptId: String
  public private(set) var rawValue: String
  public private(set) var userTypedRawValue: String
  public private(set) var scope: RadiusNativeOmniboxScopeIdentity?
  public private(set) var suggestions: [RadiusNativeOmniboxSuggestion]
  public private(set) var selectedIndex: Int?
  public private(set) var selectionHighlightVisible: Bool
  public private(set) var previewingSelection: Bool
  public private(set) var hasUserEditedInput: Bool
  public private(set) var preventInlineAutocomplete: Bool
  public private(set) var confirmedTabSwitchIdentity: String?
  public private(set) var keywordModeEntryMethod: String?
  public private(set) var resultGate = RadiusNativeOmniboxResultSequenceGate()

  private let siteSearch: RadiusSiteSearchCatalog?
  private(set) var activeSite: RadiusAddressFieldSite?
  private var siteTrigger = ""
  var matchingSite: RadiusAddressFieldSite? {
    guard scope == nil, hasUserEditedInput, !previewingSelection, let sites = siteSearch?.sites else { return nil }
    let key = userTypedRawValue.lowercased()
    guard !key.isEmpty, !key.contains("/") else { return nil }
    if suggestions.contains(where: { $0.keywordHint == true && $0.keyword?.lowercased() == key
      && ($0.provider == "extension-omnibox" || $0.type == "extension-keyword" || $0.type == "extension-keyword-suggestion") }) { return nil }
    if let exact = sites.first(where: { $0.keywords.contains(key) }) { return exact }
    guard !key.contains(where: { $0.isWhitespace }) else { return nil }
    let suffix = inlineCompletionSuffix
    if !suffix.isEmpty {
      let completion = (key + suffix).lowercased()
      if let host = completion.split(separator: "/").first.map(String.init),
        let site = sites.first(where: { $0.keywords.contains(host) }) {
        return site
      }
    }
    return sites.first { site in
      key.count >= (site.minimumPrefixLength ?? 2) && (site.name.lowercased().filter { !$0.isWhitespace }.hasPrefix(key)
        || site.keywords.contains { $0.hasPrefix(key) })
    }
  }

  mutating func enterSite(_ site: RadiusAddressFieldSite, method: String = "tab") -> RadiusNativeOmniboxInputEvent {
    siteTrigger = userTypedRawValue
    activeSite = site
    scope = .init(keyword: "site:" + site.id, label: "Search " + site.name, placeholder: "Search " + site.name)
    keywordModeEntryMethod = method
    return editSite(query: "", scopeChanged: true)
  }

  private mutating func editSite(query: String, scopeChanged: Bool) -> RadiusNativeOmniboxInputEvent {
    rawValue = rawValue(forDisplayValue: query)
    userTypedRawValue = rawValue
    inlineCompletionValue = nil
    confirmedTabSwitchIdentity = nil
    previewingSelection = false
    suggestions = (activeSite?.recent ?? []).filter { query.isEmpty || $0.localizedCaseInsensitiveContains(query) }
      .enumerated().map { .init(id: "site-recent:" + String($0.offset), title: $0.element,
        fillIntoEdit: $0.element, type: "site-search-recent") }
    selectedIndex = nil
    selectionHighlightVisible = false
    return .init(promptId: promptId, value: rawValue, type: "input", scopeActive: true, scope: scope,
      keywordModeEntryMethod: keywordModeEntryMethod, scopeChanged: scopeChanged)
  }

  private let allowsZeroPrefixResults: Bool
  private let defaultActions: [RadiusNativeOmniboxSuggestion]
  private var suggestedSites: [RadiusNativeOmniboxSuggestion] = []
  private var defaultSuggestions: [RadiusNativeOmniboxSuggestion] { defaultActions + suggestedSites }
  private var actions: [RadiusNativeOmniboxSuggestion]
  private let actionsAvailable: Bool
  public let actionsTabEnabled: Bool
  private var valueBeforeActions = ""
  private var inputWasEditedBeforeActions = false
  public var isActionsMode: Bool { scope?.keyword == ">" }
  private struct ActionParent: Equatable, Sendable {
    let scope: RadiusNativeOmniboxScopeIdentity?
    let query: String
    let selectedId: String?
  }
  private var actionParents: [ActionParent] = []
  public private(set) var subactionPath: [String] = []
  private var subactionRevision = 0
  public var subactionRequest: RadiusNativeOmniboxSubactionRequest {
    .init(path: subactionPath, revision: subactionRevision, query: displayValue)
  }
  public var initialSubactionInput: RadiusNativeOmniboxInputEvent? {
    subactionPath.isEmpty ? nil : actionsInputEvent(scopeChanged: true)
  }
  // A complete native-provided value, not a suffix tied to an older query.
  // Matching keystrokes consume this without waiting for the next batch.
  private var inlineCompletionValue: String?

  public init(request: RadiusNativeOmniboxShowRequest, allowsZeroPrefixResults: Bool = false) {
    siteSearch = request.siteSearch
    actionsAvailable = request.actions != nil
    actions = Array((request.actions ?? []).filter(\.isCommandAction).prefix(Self.maximumActions))
    actionsTabEnabled = request.actionsTabEnabled == true
    self.allowsZeroPrefixResults = allowsZeroPrefixResults
    // Cmd+L initially shows a selected address, not the empty-input palette.
    // Keep its actions independently so deletion can reveal them synchronously.
    defaultActions = Array((request.defaultActions ?? request.suggestions ?? []).filter(\.isPaletteAction)
      .prefix(RadiusNativeOmniboxMaximumVisibleSuggestions))
    promptId = request.promptId
    rawValue = request.initialValue
    userTypedRawValue = request.initialValue
    scope = request.scope
    suggestions = []
    selectedIndex = nil
    selectionHighlightVisible = false
    previewingSelection = false
    hasUserEditedInput = false
    preventInlineAutocomplete = false
    confirmedTabSwitchIdentity = nil
    keywordModeEntryMethod = request.scope == nil ? nil : "space-at-end"
    if request.initialValue.isEmpty && !defaultActions.isEmpty {
      suggestions = defaultActions
      selectedIndex = 0
      selectionHighlightVisible = true
    }
    if request.initialActionsMode == true || request.initialSubaction != nil {
      _ = enterActions()
      if let child = request.initialSubaction, !child.id.isEmpty {
        selectedIndex = suggestions.firstIndex { $0.subaction?.id == child.id }
        _ = enterSubaction(child)
      }
    }
  }

  public var displayValue: String {
    displayValue(forRawValue: rawValue)
  }

  public var literalDisplayValue: String {
    displayValue(forRawValue: userTypedRawValue)
  }

  public var selectedSuggestion: RadiusNativeOmniboxSuggestion? {
    guard let selectedIndex, suggestions.indices.contains(selectedIndex) else { return nil }
    return suggestions[selectedIndex]
  }

  public var inlineCompletionSuffix: String {
    guard !previewingSelection, scope == nil, !preventInlineAutocomplete else { return "" }
    guard let inlineCompletionValue else { return "" }
    return RadiusNativeOmniboxBehavior.inlineCompletionSuffix(
      fullValue: inlineCompletionValue, typedValue: literalDisplayValue)
  }

  @discardableResult
  public mutating func apply(_ update: RadiusNativeOmniboxUpdateRequest) -> Bool {
    if activeSite != nil { return false }
    if let child = update.subaction {
      guard isActionsMode, !subactionPath.isEmpty, child == subactionRequest else { return false }
      let selectedId = selectedSuggestion?.id
      suggestions = Array(update.suggestions.filter {
        $0.isCommandAction || $0.type == "radius-subaction-status"
      }.prefix(Self.maximumActions))
      selectedIndex = selectedId.flatMap { id in suggestions.firstIndex { $0.id == id && $0.permitsDefaultSelection } }
        ?? defaultSelectionIndex(in: suggestions)
      selectionHighlightVisible = selectedIndex != nil
      return true
    }
    if let catalog = update.actions {
      actions = Array(catalog.filter(\.isCommandAction).prefix(Self.maximumActions))
      if isActionsMode && subactionPath.isEmpty { filterActions(preservingSelection: true) }
      return true
    }
    // The local mode owns its rows. In-flight Chromium replies cannot clear
    // its scope, replace its list, or reinterpret a command as a navigation.
    if isActionsMode {
      if update.actions != nil { filterActions(preservingSelection: true) }
      return update.actions != nil
    }
    guard
      resultGate.shouldApply(
        sessionId: update.sessionId,
        sequence: update.resultSeq
      )
    else { return false }

    scope = normalizedScope(update.scope)
    let previousIdentity = selectedSuggestion?.stableIdentity
    // Empty-query batches carry the local actions alongside provider sites.
    // A delayed typed-query batch cannot become the next empty palette.
    if !defaultActions.isEmpty, userTypedRawValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      update.suggestions.contains(where: \.isPaletteAction) {
      suggestedSites = Array(update.suggestions.filter { !$0.isPaletteAction }
        .prefix(max(0, RadiusNativeOmniboxMaximumVisibleSuggestions - defaultActions.count)))
    }
    let shouldShowSuggestions =
      (!defaultActions.isEmpty && userTypedRawValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) ||
      (allowsZeroPrefixResults && update.sessionId?.isEmpty == false) || (hasUserEditedInput
      && (!userTypedRawValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || scope != nil))
    suggestions =
      !defaultActions.isEmpty && userTypedRawValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? defaultSuggestions
      : shouldShowSuggestions
      ? Array(update.suggestions.filter { !$0.isPaletteAction }
        .prefix(RadiusNativeOmniboxMaximumVisibleSuggestions))
      : []

    selectedIndex = resolvedSelectionIndex(
      update: update,
      previousIdentity: previousIdentity
    )
    selectionHighlightVisible = selectedIndex != nil
    if selectedSuggestion?.stableIdentity != confirmedTabSwitchIdentity {
      confirmedTabSwitchIdentity = nil
    }
    if previewingSelection {
      applySelectedPreview()
    }
    updateInlineCompletion(update)
    return true
  }

  public mutating func edit(
    displayValue: String,
    preventInlineAutocomplete: Bool = false
  ) -> RadiusNativeOmniboxInputEvent {
    if activeSite != nil { return editSite(query: displayValue, scopeChanged: false) }
    if siteSearch?.space == true, !preventInlineAutocomplete, displayValue == userTypedRawValue + " ", let site = matchingSite, site.keywords.contains(userTypedRawValue.lowercased()) {
      return enterSite(site, method: "space-at-end")
    }
    if isActionsMode {
      rawValue = "> " + displayValue
      userTypedRawValue = rawValue
      previewingSelection = false
      if subactionPath.isEmpty { filterActions() }
      else { subactionRevision += 1; showSubactionLoading() }
      return actionsInputEvent(scopeChanged: false)
    }
    if scope == nil && displayValue.hasPrefix(">") && actionsAvailable {
      valueBeforeActions = ""
      return enterActions(query: String(displayValue.dropFirst()).trimmingCharacters(in: .whitespaces))
    }
    let previousScope = scope
    let previousTypedValue = literalDisplayValue
    let wasPreviewingSelection = previewingSelection
    let nextRawValue = rawValue(forDisplayValue: displayValue)
    rawValue = nextRawValue
    userTypedRawValue = nextRawValue
    previewingSelection = false
    hasUserEditedInput = true
    if !defaultActions.isEmpty {
      if nextRawValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        suggestions = defaultSuggestions
      } else {
        suggestedSites = []
        if suggestions.contains(where: \.isPaletteAction) { suggestions = [] }
      }
    }
    self.preventInlineAutocomplete = preventInlineAutocomplete
    selectedIndex = defaultSelectionIndex(in: suggestions)
    selectionHighlightVisible = selectedIndex != nil
    confirmedTabSwitchIdentity = nil
    if scope == nil, let adoptedScope = spaceActivatedScope(for: nextRawValue) {
      scope = adoptedScope
      keywordModeEntryMethod = "space-at-end"
    }
    if preventInlineAutocomplete || wasPreviewingSelection || scope != nil
      || !displayValue.hasPrefix(previousTypedValue) || inlineCompletionSuffix.isEmpty {
      inlineCompletionValue = nil
    }
    return RadiusNativeOmniboxInputEvent(
      promptId: promptId,
      value: nextRawValue,
      type: "input",
      keywordHintActivated: false,
      scopeActive: scope != nil,
      scope: scope,
      keywordModeEntryMethod: keywordModeEntryMethod,
      scopeChanged: previousScope != scope,
      preventInlineAutocomplete: preventInlineAutocomplete
    )
  }

  public mutating func moveSelection(by delta: Int) -> RadiusNativeOmniboxInputEvent? {
    guard !suggestions.isEmpty, delta != 0 else { return nil }
    let count = suggestions.count
    let base =
      selectionHighlightVisible
      ? (selectedIndex ?? (delta > 0 ? -1 : 0))
      : (delta > 0 ? -1 : 0)
    return selectSuggestion(at: (base + delta + count) % count)
  }

  public mutating func selectSuggestion(
    at index: Int
  ) -> RadiusNativeOmniboxInputEvent? {
    guard suggestions.indices.contains(index) else { return nil }
    if !previewingSelection { userTypedRawValue = rawValue }
    selectedIndex = index
    selectionHighlightVisible = true
    previewingSelection = true
    confirmedTabSwitchIdentity = nil
    applySelectedPreview()
    return selectionEvent()
  }

  @discardableResult
  public mutating func confirmSelectedTabSwitchIfAvailable() -> Bool {
    guard selectionHighlightVisible,
      let selectedSuggestion,
      selectedSuggestion.isOpenTabSuggestion
    else { return false }
    confirmedTabSwitchIdentity = selectedSuggestion.stableIdentity
    return true
  }

  public mutating func acceptInlineCompletion() -> RadiusNativeOmniboxInputEvent? {
    let suffix = inlineCompletionSuffix
    guard !suffix.isEmpty else { return nil }
    let completedDisplay = literalDisplayValue + suffix
    rawValue = rawValue(forDisplayValue: completedDisplay)
    userTypedRawValue = rawValue
    preventInlineAutocomplete = true
    previewingSelection = false
    return RadiusNativeOmniboxInputEvent(
      promptId: promptId,
      value: rawValue,
      type: "input",
      keywordHintActivated: false,
      scopeActive: scope != nil,
      scope: scope,
      keywordModeEntryMethod: keywordModeEntryMethod,
      preventInlineAutocomplete: true
    )
  }

  public mutating func activateKeywordHintIfAvailable() -> RadiusNativeOmniboxInputEvent? {
    let candidate: (Int, RadiusNativeOmniboxSuggestion)? = {
      if let selectedIndex,
        suggestions.indices.contains(selectedIndex),
        suggestions[selectedIndex].keywordHint == true
      {
        return (selectedIndex, suggestions[selectedIndex])
      }
      guard let index = suggestions.firstIndex(where: { $0.keywordHint == true }) else {
        return nil
      }
      return (index, suggestions[index])
    }()
    guard let (index, suggestion) = candidate else { return nil }
    let fill = suggestion.fillIntoEdit ?? ""
    let keyword = suggestion.keyword?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let nextRawValue =
      !fill.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? fill
      : (!keyword.isEmpty ? "\(keyword) " : "")
    guard !nextRawValue.isEmpty else { return nil }
    let scopeKeyword =
      nextRawValue
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .split(separator: " ")
      .first
      .map(String.init) ?? keyword
    let scopeLabel = suggestion.title.trimmingCharacters(in: .whitespacesAndNewlines)
    scope = RadiusNativeOmniboxScopeIdentity(
      keyword: scopeKeyword,
      label: nativeScopeLabel(for: suggestion, fallback: scopeLabel),
      placeholder: suggestion.keywordPlaceholder ?? "Enter a word or two"
    )
    keywordModeEntryMethod = "tab"
    rawValue = nextRawValue
    userTypedRawValue = nextRawValue
    selectedIndex = nil
    selectionHighlightVisible = false
    previewingSelection = false
    hasUserEditedInput = true
    confirmedTabSwitchIdentity = nil
    return RadiusNativeOmniboxInputEvent(
      promptId: promptId,
      value: nextRawValue,
      type: "input",
      keywordHintActivated: true,
      scopeActive: true,
      scope: scope,
      keywordModeEntryMethod: keywordModeEntryMethod,
      scopeChanged: true,
      preventInlineAutocomplete: false,
      selectedSuggestion: RadiusNativeOmniboxSelectedSuggestion(
        suggestion: suggestion,
        index: index
      )
    )
  }

  public mutating func restoreLiteralInput() {
    guard previewingSelection else { return }
    previewingSelection = false
    rawValue = userTypedRawValue
  }

  public mutating func clearScope(preservingDisplayValue: Bool) -> RadiusNativeOmniboxInputEvent {
    if isActionsMode, let parent = actionParents.popLast() {
      subactionPath.removeLast()
      subactionRevision += 1
      scope = parent.scope
      rawValue = "> " + parent.query
      userTypedRawValue = rawValue
      previewingSelection = false
      if subactionPath.isEmpty {
        filterActions()
        selectedIndex = suggestions.firstIndex { $0.id == parent.selectedId } ?? selectedIndex
      } else { showSubactionLoading() }
      return actionsInputEvent(scopeChanged: true)
    }
    if isActionsMode {
      scope = nil
      rawValue = valueBeforeActions
      userTypedRawValue = rawValue
      previewingSelection = false
      hasUserEditedInput = inputWasEditedBeforeActions
      inlineCompletionValue = nil
      suggestions = rawValue.isEmpty ? defaultSuggestions : []
      selectedIndex = defaultSelectionIndex(in: suggestions)
      selectionHighlightVisible = selectedIndex != nil
      return RadiusNativeOmniboxInputEvent(promptId: promptId, value: rawValue, type: "input",
        scopeActive: false, scopeChanged: true, preventInlineAutocomplete: true)
    }
    let previousDisplay = displayValue
    scope = nil
    keywordModeEntryMethod = nil
    let nextRaw = preservingDisplayValue ? previousDisplay : (activeSite == nil ? "" : siteTrigger)
    if activeSite != nil { suggestions = []; activeSite = nil }
    siteTrigger = ""
    rawValue = nextRaw
    userTypedRawValue = nextRaw
    selectedIndex = nil
    selectionHighlightVisible = false
    previewingSelection = false
    hasUserEditedInput = true
    confirmedTabSwitchIdentity = nil
    return RadiusNativeOmniboxInputEvent(
      promptId: promptId,
      value: nextRaw,
      type: "input",
      keywordHintActivated: false,
      scopeActive: false,
      scope: nil,
      keywordModeEntryMethod: nil,
      scopeChanged: true,
      preventInlineAutocomplete: true
    )
  }

  public func selectionEvent() -> RadiusNativeOmniboxInputEvent? {
    guard let selectedIndex, let selectedSuggestion else { return nil }
    return RadiusNativeOmniboxInputEvent(
      promptId: promptId,
      value: rawValue.trimmingCharacters(in: .whitespacesAndNewlines),
      type: "selection",
      scopeActive: scope != nil,
      scope: scope,
      keywordModeEntryMethod: keywordModeEntryMethod,
      selectedSuggestion: RadiusNativeOmniboxSelectedSuggestion(
        suggestion: selectedSuggestion,
        index: selectedIndex
      )
    )
  }

  public mutating func deleteSelectedSuggestion() -> RadiusNativeOmniboxInputEvent? {
    guard let selectedIndex,
      let selectedSuggestion,
      selectedSuggestion.deletable == true
    else { return nil }
    let event = RadiusNativeOmniboxInputEvent(
      promptId: promptId,
      value: rawValue.trimmingCharacters(in: .whitespacesAndNewlines),
      type: "delete-suggestion",
      scopeActive: scope != nil,
      scope: scope,
      keywordModeEntryMethod: keywordModeEntryMethod,
      selectedSuggestion: RadiusNativeOmniboxSelectedSuggestion(
        suggestion: selectedSuggestion,
        index: selectedIndex
      )
    )
    suggestions.remove(at: selectedIndex)
    self.selectedIndex =
      suggestions.isEmpty
      ? nil
      : min(selectedIndex, suggestions.count - 1)
    selectionHighlightVisible = self.selectedIndex != nil
    confirmedTabSwitchIdentity = nil
    if previewingSelection {
      if self.selectedIndex == nil {
        restoreLiteralInput()
      } else {
        applySelectedPreview()
      }
    }
    return event
  }

  public func submitResponse(commandHeld: Bool = false) -> RadiusNativeOmniboxResponse? {
    if let site = activeSite { return .init(action: "submit", value: displayValue, siteId: site.id) }
    let selected = selectedSuggestion
    if selected?.subaction != nil { return nil }
    if isActionsMode && (selected?.isCommandAction != true || selected?.actionDisabledReason != nil) { return nil }
    let selectedTarget = selected?.submissionValue ?? ""
    let target =
      selectedTarget.isEmpty
      ? rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
      : selectedTarget
    guard !target.isEmpty || selected?.isPaletteAction == true else { return nil }
    let selectedPayload = selected.flatMap { suggestion in
      selectedIndex.map {
        RadiusNativeOmniboxSelectedSuggestion(
          suggestion: suggestion,
          index: $0,
          tabSwitchConfirmed: suggestion.stableIdentity == confirmedTabSwitchIdentity
        )
      }
    }
    return RadiusNativeOmniboxResponse(
      action: "submit",
      value: target,
      commandHeld: selected?.isPaletteAction == true && commandHeld ? true : nil,
      selectedSuggestion: selectedPayload
    )
  }

  public mutating func submitActionResponse(
    suggestionIndex: Int,
    actionIndex: Int
  ) -> RadiusNativeOmniboxResponse? {
    guard suggestions.indices.contains(suggestionIndex) else { return nil }
    let suggestion = suggestions[suggestionIndex]
    let presentation = RadiusNativeOmniboxRowPresentation(suggestion: suggestion)
    guard presentation.actions.contains(where: { $0.index == actionIndex }) else { return nil }
    let target =
      suggestion.submissionValue.isEmpty
      ? rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
      : suggestion.submissionValue
    guard !target.isEmpty else { return nil }
    selectedIndex = suggestionIndex
    selectionHighlightVisible = true
    confirmedTabSwitchIdentity =
      suggestion.actionIsSwitchToTab(at: actionIndex)
      ? suggestion.stableIdentity
      : nil
    return RadiusNativeOmniboxResponse(
      action: "submit",
      value: target,
      selectedSuggestion: RadiusNativeOmniboxSelectedSuggestion(
        suggestion: suggestion,
        index: suggestionIndex,
        actionIndex: actionIndex,
        tabSwitchConfirmed: suggestion.actionIsSwitchToTab(at: actionIndex)
      )
    )
  }

  public func dismissResponse() -> RadiusNativeOmniboxResponse {
    RadiusNativeOmniboxResponse(action: "dismiss", value: nil)
  }

  public func displayValue(forRawValue rawValue: String) -> String {
    guard let keyword = scope?.keyword?.trimmingCharacters(in: .whitespacesAndNewlines),
      !keyword.isEmpty
    else { return rawValue }
    if rawValue == keyword { return "" }
    let prefix = "\(keyword) "
    return rawValue.hasPrefix(prefix) ? String(rawValue.dropFirst(prefix.count)) : rawValue
  }

  public func rawValue(forDisplayValue displayValue: String) -> String {
    guard let keyword = scope?.keyword?.trimmingCharacters(in: .whitespacesAndNewlines),
      !keyword.isEmpty
    else { return displayValue }
    return displayValue.isEmpty ? "\(keyword) " : "\(keyword) \(displayValue)"
  }

  private var inlineSuggestion: RadiusNativeOmniboxSuggestion? {
    // Never inline a lower-ranked result over Chromium's selected default.
    guard let selectedSuggestion, selectedSuggestion.permitsDefaultSelection,
      !(selectedSuggestion.inlineAutocompletion ?? "").isEmpty else { return nil }
    return selectedSuggestion
  }

  private mutating func updateInlineCompletion(_ update: RadiusNativeOmniboxUpdateRequest) {
    guard !previewingSelection, scope == nil, !preventInlineAutocomplete,
      !literalDisplayValue.isEmpty, selectedSuggestion?.permitsDefaultSelection == true else {
      inlineCompletionValue = nil
      return
    }
    if let suggestion = inlineSuggestion {
      let fill = suggestion.fillIntoEdit ?? ""
      let typed = literalDisplayValue
      let suffix = [fill, suggestion.url].lazy.map {
        RadiusNativeOmniboxBehavior.inlineCompletionSuffix(fullValue: $0, typedValue: typed)
      }.first { !$0.isEmpty }
      // An explicit suffix is relative to its originating input. Only use it
      // directly when Chromium supplied no full value to validate against.
      if let suffix = suffix ?? (fill.isEmpty && suggestion.url.isEmpty ? suggestion.inlineAutocompletion : nil),
        !suffix.isEmpty {
        inlineCompletionValue = literalDisplayValue + suffix
        return
      }
    }
    if !RadiusNativeOmniboxBehavior.shouldPreserveInlineCompletion(
      defaultMatchChanged: update.defaultMatchChanged != false,
      inlineActive: inlineCompletionValue != nil,
      typedDisplay: literalDisplayValue, inlineDisplay: inlineCompletionValue) {
      inlineCompletionValue = nil
    }
  }

  private mutating func applySelectedPreview() {
    guard let selectedSuggestion else {
      restoreLiteralInput()
      return
    }
    if selectedSuggestion.isPaletteAction {
      rawValue = userTypedRawValue
      return
    }
    let preview = selectedSuggestion.previewValue
    guard !preview.isEmpty else { return }
    rawValue =
      scope == nil || preview.hasPrefix(scope?.keyword ?? "")
      ? preview
      : rawValue(forDisplayValue: preview)
  }

  public mutating func enterActions(query: String = "") -> RadiusNativeOmniboxInputEvent {
    actionParents.removeAll()
    subactionPath.removeAll()
    subactionRevision += 1
    if !isActionsMode {
      valueBeforeActions = userTypedRawValue.hasPrefix(">") ? "" : userTypedRawValue
      inputWasEditedBeforeActions = hasUserEditedInput
    }
    scope = .init(keyword: ">", label: "Actions", placeholder: "Search actions…")
    rawValue = "> " + query
    userTypedRawValue = rawValue
    hasUserEditedInput = true
    previewingSelection = false
    inlineCompletionValue = nil
    confirmedTabSwitchIdentity = nil
    filterActions()
    return actionsInputEvent(scopeChanged: true)
  }

  private func actionsInputEvent(scopeChanged: Bool) -> RadiusNativeOmniboxInputEvent {
    RadiusNativeOmniboxInputEvent(promptId: promptId, value: userTypedRawValue, type: "input",
      scopeActive: true, scope: scope, scopeChanged: scopeChanged, preventInlineAutocomplete: true,
      subaction: subactionRequest)
  }

  public mutating func enterSelectedSubaction() -> RadiusNativeOmniboxInputEvent? {
    guard isActionsMode, subactionPath.count < 8, let row = selectedSuggestion,
      row.isCommandAction, row.actionDisabledReason == nil, let child = row.subaction,
      !child.id.isEmpty, !child.label.isEmpty else { return nil }
    return enterSubaction(child)
  }

  private mutating func enterSubaction(_ child: RadiusNativeOmniboxSubaction) -> RadiusNativeOmniboxInputEvent {
    actionParents.append(.init(scope: scope, query: displayValue, selectedId: selectedSuggestion?.id))
    subactionPath.append(child.id)
    subactionRevision += 1
    scope = .init(keyword: ">", label: child.label, placeholder: child.placeholder)
    rawValue = "> "; userTypedRawValue = rawValue
    previewingSelection = false; inlineCompletionValue = nil
    showSubactionLoading()
    return actionsInputEvent(scopeChanged: true)
  }

  private mutating func showSubactionLoading() {
    suggestions = [.init(id: "\(promptId):subaction-loading", title: "Loading…",
      type: "radius-subaction-status", allowedToBeDefaultMatch: false,
      actionDisabledReason: "Loading results")]
    selectedIndex = nil; selectionHighlightVisible = false
  }

  private mutating func filterActions(preservingSelection: Bool = false) {
    let selectedId = preservingSelection ? selectedSuggestion?.id : nil
    let terms = displayValue.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
    suggestions = Array(actions.filter { action in
      let haystack = ([action.title, action.actionId ?? ""] + (action.actionKeywords ?? [])).joined(separator: " ").lowercased()
      return terms.allSatisfy { haystack.contains($0) }
    }.prefix(Self.maximumActions))
    if suggestions.isEmpty {
      let configAction = actions.first {
        $0.isCommandAction && $0.actionId == "app.open-config" && $0.actionDisabledReason == nil
      }
      suggestions = [.init(
        id: configAction?.id ?? "\(promptId):actions-empty",
        title: "No matching actions",
        subtitle: configAction == nil ? "Try another name." : "Edit Radius settings (config.toml) to add custom actions.",
        type: "radius-command-empty",
        allowedToBeDefaultMatch: configAction != nil,
        actionId: configAction?.actionId
      )]
    }
    selectedIndex = selectedId.flatMap { id in suggestions.firstIndex { $0.id == id } } ?? defaultSelectionIndex(in: suggestions)
    selectionHighlightVisible = selectedIndex != nil
  }

  private func normalizedScope(
    _ scope: RadiusNativeOmniboxScopeIdentity?
  ) -> RadiusNativeOmniboxScopeIdentity? {
    guard let scope,
      let keyword = scope.keyword?.trimmingCharacters(in: .whitespacesAndNewlines),
      let label = scope.label?.trimmingCharacters(in: .whitespacesAndNewlines),
      !keyword.isEmpty,
      !label.isEmpty
    else { return nil }
    return RadiusNativeOmniboxScopeIdentity(
      keyword: keyword,
      label: label,
      placeholder: scope.placeholder?.trimmingCharacters(in: .whitespacesAndNewlines)
    )
  }

  private func resolvedSelectionIndex(
    update: RadiusNativeOmniboxUpdateRequest,
    previousIdentity: String?
  ) -> Int? {
    if let selection = update.selection {
      if let matchId = selection.matchId,
        let index = suggestions.firstIndex(where: { $0.id == matchId })
      {
        return index
      }
      if suggestions.indices.contains(selection.line) { return selection.line }
    }
    if let defaultIndex = update.defaultIndex,
      suggestions.indices.contains(defaultIndex)
    {
      return defaultIndex
    }
    if let previousIdentity,
      let index = suggestions.firstIndex(where: { $0.stableIdentity == previousIdentity })
    {
      return index
    }
    return defaultSelectionIndex(in: suggestions)
  }

  private func defaultSelectionIndex(
    in suggestions: [RadiusNativeOmniboxSuggestion]
  ) -> Int? {
    suggestions.firstIndex {
      $0.type == "keyword-scope-placeholder" || $0.permitsDefaultSelection
    }
  }

  private func spaceActivatedScope(for value: String) -> RadiusNativeOmniboxScopeIdentity? {
    guard value.hasSuffix(" ") else { return nil }
    let keyword = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !keyword.isEmpty, !keyword.contains(" ") else { return nil }
    if keyword.caseInsensitiveCompare("@tabs") == .orderedSame {
      return .init(keyword: "@tabs", label: "Search Tabs", placeholder: "Search tabs")
    }
    if keyword.caseInsensitiveCompare("@page") == .orderedSame {
      return .init(keyword: "@page", label: "Search Page", placeholder: "Search page")
    }
    guard let suggestion = suggestions.first(where: {
      guard $0.type != "keyword-scope-placeholder" else { return false }
      let candidate = $0.keyword?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      return !candidate.isEmpty
        && candidate.caseInsensitiveCompare(keyword) == .orderedSame
        && ($0.keywordMode == true || $0.keywordHint == true)
    }) else { return nil }
    return .init(
      keyword: keyword,
      label: nativeScopeLabel(for: suggestion, fallback: keyword),
      placeholder: suggestion.keywordPlaceholder ?? "Enter a word or two"
    )
  }

  private func nativeScopeLabel(
    for suggestion: RadiusNativeOmniboxSuggestion,
    fallback: String
  ) -> String {
    let subtitle = suggestion.subtitle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if let range = subtitle.range(
      of: "^Press Tab to search\\s+(.+)$",
      options: [.regularExpression, .caseInsensitive]
    ) {
      let prefix = "Press Tab to search "
      let label = String(subtitle[range]).dropFirst(prefix.count)
        .trimmingCharacters(in: .whitespacesAndNewlines)
      if !label.isEmpty { return label }
    }
    let placeholder = suggestion.keywordPlaceholder?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !placeholder.isEmpty { return placeholder }
    let title = suggestion.title.trimmingCharacters(in: .whitespacesAndNewlines)
    if !title.isEmpty { return title }
    return fallback
  }
}
