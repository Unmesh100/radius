import AppKit

enum RadiusNativeOmniboxTargetGate {
  static func accepts(
    request: RadiusNativeOmniboxShowRequest,
    activeTabId: Int?,
    activeCellId: String?,
    nativeLayoutRevision: Int,
    emptyWindow: Bool = false
  ) -> Bool {
    guard let sourceNativeLayoutRevision = request.sourceNativeLayoutRevision,
      sourceNativeLayoutRevision == nativeLayoutRevision else { return false }
    guard let targetTabId = request.targetTabId else {
      return emptyWindow && activeTabId == nil && activeCellId == nil && request.targetCellId == nil
    }
    return targetTabId == activeTabId
      && request.targetCellId == activeCellId
      && sourceNativeLayoutRevision == nativeLayoutRevision
  }
}

enum RadiusNativeOmniboxChromeGeometry {
  // Legacy geometry emission retains the resting field's `pr-28` reservation.
  // The native URL owner now paints/activates the full surface and reserves text
  // internally; consumers of the older activation rectangle remain compatible.
  static let trailingActionReserve: CGFloat = 112
  static let horizontalTextInset: CGFloat = 14
  static let editorLeadingExpansion: CGFloat = 32
  static let editorTopOverlap: CGFloat = 14
  static let editorMaximumHeight: CGFloat = 456

  static func activationFrame(
    from addressBarSurfaceFrame: CGRect,
    trailingActionReserve: CGFloat = trailingActionReserve
  ) -> CGRect {
    CGRect(
      x: addressBarSurfaceFrame.minX,
      y: addressBarSurfaceFrame.minY,
      width: max(0, addressBarSurfaceFrame.width - trailingActionReserve),
      height: addressBarSurfaceFrame.height
    )
  }

  /// Expands the AppKit-owned resting surface into the editor card frame.
  ///
  /// The legacy activation frame intentionally excludes the trailing action
  /// reservation. Editing temporarily covers that reservation, matching
  /// the established Radius omnibox, while preserving AppKit as the authority
  /// for the leading edge, vertical placement, and toolbar width.
  static func editorFrame(from omniboxSurfaceFrame: CGRect) -> CGRect {
    CGRect(
      x: omniboxSurfaceFrame.minX - editorLeadingExpansion,
      y: max(0, omniboxSurfaceFrame.minY - editorTopOverlap),
      width: omniboxSurfaceFrame.width + editorLeadingExpansion,
      height: editorMaximumHeight
    )
  }

  static func nativePresentationRequest(
    from request: RadiusNativeOmniboxShowRequest,
    omniboxSurfaceFrame: CGRect,
    accentColor: String,
    dark: Bool,
    centeredIn: CGRect? = nil
  ) -> RadiusNativeOmniboxShowRequest {
    RadiusNativeOmniboxShowRequest(
      promptId: request.promptId,
      siteSearch: request.siteSearch,
      targetTabId: request.targetTabId,
      targetCellId: request.targetCellId,
      sourceNativeLayoutRevision: request.sourceNativeLayoutRevision,
      anchorRect: .init(centeredIn.map { RadiusNativeSidebarBrowserGeometry.searchAnchor(in: $0) } ?? editorFrame(from: omniboxSurfaceFrame)),
      initialValue: request.initialValue,
      selectInitialText: request.selectInitialText,
      initialSelectionStart: request.initialSelectionStart,
      placeholder: request.placeholder,
      accentColor: accentColor,
      appearance: dark ? "dark" : "light",
      scope: request.scope,
      suggestions: request.suggestions,
      defaultActions: request.defaultActions,
      actions: request.actions,
      actionsTabEnabled: request.actionsTabEnabled,
      initialActionsMode: request.initialActionsMode,
      initialSubaction: request.initialSubaction
    )
  }
}

enum RadiusNativeOmniboxRestingTone: Equatable, Sendable {
  case primary
  case muted
  case disabled
}

struct RadiusNativeOmniboxRestingRun: Equatable, Sendable {
  let text: String
  let tone: RadiusNativeOmniboxRestingTone
}

struct RadiusNativeOmniboxRestingContent: Equatable, Sendable {
  let runs: [RadiusNativeOmniboxRestingRun]
  let accessibilityValue: String
  let loadingFraction: CGFloat?
  let zoomPercent: Int?

  var displayString: String { runs.map(\.text).joined() }

  static func resolve(
    presentation: RadiusNativeAddressBarPresentation,
    activeTab: RadiusNativeTab?,
    hovered: Bool
  ) -> RadiusNativeOmniboxRestingContent {
    let presentationMatchesActiveTab = presentation.tabId == activeTab?.tabId
    let effective = presentationMatchesActiveTab
      ? presentation
      : RadiusNativeAddressBarPresentation(
        tabId: activeTab?.tabId,
        url: activeTab?.url ?? "",
        loading: activeTab?.loading ?? false,
        loadProgress: activeTab?.loading == true ? 0.06 : 1
      )
    let url = effective.url.trimmingCharacters(in: .whitespacesAndNewlines)
    let accessibilityValue = url.isEmpty || url == "about:blank"
      ? "Search or enter URL"
      : url
    let loadingFraction = effective.loading
      ? CGFloat(min(0.94, max(0.06, effective.loadProgress)))
      : nil

    if let zoomPercent = effective.zoomPercent {
      return RadiusNativeOmniboxRestingContent(
        runs: [.init(text: "\(zoomPercent)%", tone: .primary)],
        accessibilityValue: accessibilityValue,
        loadingFraction: loadingFraction,
        zoomPercent: zoomPercent
      )
    }

    if let title = normalized(effective.displayTitle) {
      var runs = [RadiusNativeOmniboxRestingRun(text: title, tone: .primary)]
      if let subtitle = normalized(effective.displaySubtitle) {
        runs.append(.init(text: " / ", tone: .disabled))
        runs.append(.init(text: subtitle, tone: .muted))
      }
      return .init(
        runs: runs,
        accessibilityValue: accessibilityValue,
        loadingFraction: loadingFraction,
        zoomPercent: nil
      )
    }

    guard !url.isEmpty, url != "about:blank" else {
      return .init(
        runs: [.init(text: "Search or enter URL", tone: .disabled)],
        accessibilityValue: accessibilityValue,
        loadingFraction: loadingFraction,
        zoomPercent: nil
      )
    }

    if let query = googleSearchQuery(url) {
      return .init(
        runs: [
          .init(text: "Google", tone: .primary),
          .init(text: " / ", tone: .disabled),
          .init(text: query, tone: .muted),
        ],
        accessibilityValue: accessibilityValue,
        loadingFraction: loadingFraction,
        zoomPercent: nil
      )
    }

    guard let components = URLComponents(string: url), let rawHost = components.host,
      !rawHost.isEmpty
    else {
      return .init(
        runs: [.init(text: url, tone: .muted)],
        accessibilityValue: accessibilityValue,
        loadingFraction: loadingFraction,
        zoomPercent: nil
      )
    }

    let scheme = components.scheme.map { "\($0)://" } ?? ""
    let webScheme = scheme.isEmpty || scheme == "http://" || scheme == "https://"
    let host = webScheme && rawHost.hasPrefix("www.")
      ? String(rawHost.dropFirst(4))
      : rawHost
    let local = isLocalHost(rawHost)
    let showScheme = !scheme.isEmpty && (local || !webScheme)
    let port = components.port.map { ":\($0)" } ?? ""
    let friendlyTail = hovered
      ? ""
      : friendlyPathTail(
        effective.displayPathLabel,
        trailingSlash: effective.displayPathLabelTrailingSlash
      )
    let standardTail = decoded(
      "\(components.percentEncodedPath)" +
        (components.percentEncodedQuery.map { "?\($0)" } ?? "") +
        (components.percentEncodedFragment.map { "#\($0)" } ?? "")
    )
    let breadcrumbTail =
      breadcrumbPath(components.percentEncodedPath, showRootSlash: hovered) +
      decoded(components.percentEncodedQuery.map { "?\($0)" } ?? "") +
      decoded(components.percentEncodedFragment.map { "#\($0)" } ?? "")
    let showURLDetails = local || hovered
    let detailTail = !friendlyTail.isEmpty
      ? friendlyTail
      : !showURLDetails
        ? ""
        : hovered || (local && !port.isEmpty)
          ? standardTail
          : breadcrumbTail
    let mutedTail = friendlyTail.isEmpty ? "\(port)\(detailTail)" : detailTail

    var runs: [RadiusNativeOmniboxRestingRun] = []
    if showScheme { runs.append(.init(text: scheme, tone: .disabled)) }
    runs.append(.init(text: host, tone: .primary))
    if !mutedTail.isEmpty { runs.append(.init(text: mutedTail, tone: .muted)) }
    return .init(
      runs: runs,
      accessibilityValue: accessibilityValue,
      loadingFraction: loadingFraction,
      zoomPercent: nil
    )
  }

  private static func normalized(_ value: String?) -> String? {
    let normalized = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return normalized.isEmpty ? nil : normalized
  }

  private static func decoded(_ value: String) -> String {
    value.removingPercentEncoding ?? value
  }

  private static func isLocalHost(_ host: String) -> Bool {
    let normalized = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased()
    return normalized == "localhost" || normalized == "127.0.0.1" ||
      normalized == "0.0.0.0" || normalized == "::1" || normalized.hasSuffix(".localhost")
  }

  private static func friendlyPathTail(_ label: String?, trailingSlash: Bool) -> String {
    let normalized = label?
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .trimmingCharacters(in: CharacterSet(charactersIn: "/")) ?? ""
    return normalized.isEmpty ? "" : " / \(normalized)\(trailingSlash ? "/" : "")"
  }

  private static func breadcrumbPath(_ encodedPath: String, showRootSlash: Bool) -> String {
    let path = decoded(encodedPath)
    if path.isEmpty { return "" }
    if path == "/" { return showRootSlash ? "/" : "" }
    let leading = path.hasPrefix("/")
    let trailing = path.hasSuffix("/") && path.count > 1
    let parts = path.split(separator: "/").map(String.init)
    guard !parts.isEmpty else { return leading ? "/" : path }
    return "\(leading ? " / " : "")\(parts.joined(separator: " / "))\(trailing ? "/" : "")"
  }

  private static func googleSearchQuery(_ url: String) -> String? {
    guard let components = URLComponents(string: url),
      components.host == "www.google.com",
      components.path == "/search"
    else { return nil }
    return components.queryItems?
      .first(where: { $0.name == "q" })?
      .value?
      .replacingOccurrences(of: "+", with: " ")
  }
}

struct RadiusNativePageZoomIndicatorPresentation: Equatable, Sendable {
  let command: RadiusNativePageZoomCommand
  let percent: Int
  let remainingMilliseconds: Double
  let sequence: Int
}

struct RadiusNativePageZoomIndicatorTimeline: Sendable {
  static let visibleDurationMilliseconds: Double = 650

  private var handledSequenceByTabId: [Int: Int] = [:]

  mutating func consume(
    _ presentation: RadiusNativeAddressBarPresentation,
    nowMilliseconds: Double
  ) -> RadiusNativePageZoomIndicatorPresentation? {
    guard let tabId = presentation.tabId,
      let sequence = presentation.zoomSequence,
      let command = presentation.zoomCommand,
      let percent = presentation.zoomPercent,
      let occurredAtMs = presentation.zoomOccurredAtMs,
      handledSequenceByTabId[tabId] != sequence
    else { return nil }

    handledSequenceByTabId[tabId] = sequence
    let age = max(0, nowMilliseconds - occurredAtMs)
    guard age < Self.visibleDurationMilliseconds else { return nil }
    return RadiusNativePageZoomIndicatorPresentation(
      command: command,
      percent: percent,
      remainingMilliseconds: Self.visibleDurationMilliseconds - age,
      sequence: sequence
    )
  }
}

@MainActor
final class RadiusNativeOmniboxActivationView: RadiusNativeInteractiveView {
  var onActivate: (() -> Void)?
  private weak var urlSurface: RadiusNativeURLBarSurfaceView?
  private var pressedIdentity: String?
  private var trailingTextReserve: CGFloat = 8
  private var surfaceTheme = RadiusNativeURLBarTheme()

  private let textField = RadiusNativeTextField(labelWithString: "")
  private let zoomGlyphLayer = CAShapeLayer()
  private var displayedRuns: [RadiusNativeOmniboxRestingRun]?
  private var displayedTheme: RadiusNativeURLBarTheme?
  private var displayedZoom = false
  private var displayedAccessibilityValue: String?
  private let loadingLayer = CALayer()
  private var trackingAreaRef: NSTrackingArea?
  private var pressOrigin: CGPoint?
  private var draggingWindow = false
  private var hovered = false
  private var accentColor = NSColor.controlAccentColor
  private var activeTab: RadiusNativeTab?
  private var presentation = RadiusNativeAddressBarPresentation()
  private var zoomTimeline = RadiusNativePageZoomIndicatorTimeline()
  private var visibleZoomPercent: Int?
  private var zoomHideWorkItem: DispatchWorkItem?
  private var zoomTransitionGeneration = 0

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.cornerRadius = 9
    layer?.masksToBounds = true
    layer?.addSublayer(loadingLayer)

    textField.font = NSFont.systemFont(ofSize: 13, weight: .regular)
    textField.lineBreakMode = .byTruncatingTail
    textField.maximumNumberOfLines = 1
    textField.isSelectable = false
    textField.drawsBackground = false
    textField.wantsLayer = true
    addSubview(textField)

    var zoomTransform = CGAffineTransform(scaleX: 15.0/24, y: 15.0/24)
    zoomGlyphLayer.path = RadiusNativeTabChromeGlyph.addressSearch.path().copy(using: &zoomTransform)
    zoomGlyphLayer.lineCap = .round; zoomGlyphLayer.lineJoin = .round
    zoomGlyphLayer.lineWidth = 2.2*15/24; zoomGlyphLayer.fillColor = nil
    layer?.addSublayer(zoomGlyphLayer)

    setAccessibilityElement(true)
    setAccessibilityRole(.textField)
    setAccessibilityLabel("Address and search")
    setAccessibilityHelp("Press to edit the address or search the web")
    setAccessibilityIdentifier("radius.toolbar.address")
    refreshPresentation()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }
  var showsZoomIndicator: Bool { visibleZoomPercent != nil }

  func configureURLSurface(_ surface: RadiusNativeURLBarSurfaceView?, theme: RadiusNativeURLBarTheme, trailingTextReserve: CGFloat) {
    if let trackingAreaRef { removeTrackingArea(trackingAreaRef); self.trackingAreaRef = nil }
    urlSurface = surface; surfaceTheme = theme; self.trailingTextReserve = max(0, trailingTextReserve)
    layer?.cornerRadius = theme.pagePopup ? 0 : 9
    refreshPresentation()
  }
  func setSurfaceHovered(_ hovered: Bool) {
    guard self.hovered != hovered else { return }
    self.hovered = hovered; refreshPresentation()
  }
  override func becomeFirstResponder() -> Bool {
    let accepted = super.becomeFirstResponder()
    if accepted { DispatchQueue.main.async { [weak self] in self?.urlSurface?.refreshInteraction(animated: false) } }
    return accepted
  }
  override func resignFirstResponder() -> Bool {
    let accepted = super.resignFirstResponder()
    if accepted { DispatchQueue.main.async { [weak self] in self?.urlSurface?.refreshInteraction(animated: false) } }
    return accepted
  }
  override func keyDown(with event: NSEvent) {
    if (event.keyCode == 36 || event.keyCode == 49), event.modifierFlags.intersection([.command, .control]).isEmpty {
      _ = accessibilityPerformPress()
    } else { super.keyDown(with: event) }
  }

  override func layout() {
    super.layout()
    let textHeight: CGFloat = 17
    let iconVisible = visibleZoomPercent != nil
    CATransaction.begin(); CATransaction.setDisableActions(true)
    zoomGlyphLayer.isHidden = !iconVisible
    zoomGlyphLayer.contentsScale = window?.backingScaleFactor ?? 2
    zoomGlyphLayer.frame = CGRect(
      x: RadiusNativeOmniboxChromeGeometry.horizontalTextInset,
      y: (bounds.height - 15) / 2,
      width: 15,
      height: 15
    )
    CATransaction.commit()
    textField.frame = CGRect(
      x: (surfaceTheme.pagePopup ? 38 : RadiusNativeOmniboxChromeGeometry.horizontalTextInset) + (iconVisible ? 21 : 0),
      y: (bounds.height - textHeight) / 2,
      width: max(
        0,
        bounds.width - (surfaceTheme.pagePopup ? 38 : RadiusNativeOmniboxChromeGeometry.horizontalTextInset) - trailingTextReserve -
          (iconVisible ? 21 : 0)
      ),
      height: textHeight
    )
    let fraction = RadiusNativeOmniboxRestingContent.resolve(
      presentation: presentation,
      activeTab: activeTab,
      hovered: hovered
    ).loadingFraction ?? 0
    loadingLayer.frame = CGRect(
      x: 0,
      y: max(0, bounds.height - 2),
      width: bounds.width * fraction,
      height: 2
    )
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let trackingAreaRef { removeTrackingArea(trackingAreaRef) }
    trackingAreaRef = nil
    if urlSurface != nil { return } // The full URL surface owns pointer transitions.
    let area = NSTrackingArea(
      rect: bounds,
      options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
      owner: self,
      userInfo: nil
    )
    addTrackingArea(area)
    trackingAreaRef = area
  }

  override func mouseEntered(with event: NSEvent) {
    hovered = true
    refreshPresentation()
  }

  override func mouseExited(with event: NSEvent) {
    hovered = false
    refreshPresentation()
  }

  override func mouseDown(with event: NSEvent) {
    pressOrigin = convert(event.locationInWindow, from: nil)
    pressedIdentity = urlSurface?.boundIdentity
    draggingWindow = false
  }

  override func mouseDragged(with event: NSEvent) {
    guard !draggingWindow, let pressOrigin else { return }
    if let urlSurface, !urlSurface.allowsActivation(identity: pressedIdentity) { return }
    let point = convert(event.locationInWindow, from: nil)
    guard hypot(point.x - pressOrigin.x, point.y - pressOrigin.y) >= 4 else { return }
    draggingWindow = true
    window?.performDrag(with: event)
  }

  override func mouseUp(with event: NSEvent) {
    defer {
      pressOrigin = nil
      pressedIdentity = nil
      draggingWindow = false
    }
    guard pressOrigin != nil, !draggingWindow, bounds.contains(convert(event.locationInWindow, from: nil)) else { return }
    if let urlSurface, !urlSurface.allowsActivation(identity: pressedIdentity) { return }
    onActivate?()
  }

  override func accessibilityPerformPress() -> Bool {
    if let urlSurface, !urlSurface.allowsActivation(identity: urlSurface.boundIdentity) { return false }
    onActivate?()
    return true
  }

  func update(
    presentation: RadiusNativeAddressBarPresentation,
    activeTab: RadiusNativeTab?,
    dark: Bool,
    accentColor: NSColor = .controlAccentColor,
    accessibilityScope: String? = nil,
    nowMilliseconds: Double = Date().timeIntervalSince1970 * 1_000
  ) {
    let previousTabId = self.presentation.tabId
    self.presentation = presentation
    self.activeTab = activeTab
    surfaceTheme.dark = dark
    self.accentColor = accentColor
    if previousTabId != presentation.tabId {
      clearZoomIndicator()
    }
    if let zoom = zoomTimeline.consume(
      presentation,
      nowMilliseconds: nowMilliseconds
    ) {
      showZoomIndicator(zoom)
    }
    let suffix = accessibilityScope.map { ".\($0)" } ?? ""
    setAccessibilityIdentifier("radius.toolbar.address\(suffix)")
    refreshPresentation()
  }

  var debugDisplayString: String { textField.stringValue }
  var debugAccessibilityIdentifier: String? { accessibilityIdentifier() }
  var debugVisibleZoomPercent: Int? { visibleZoomPercent }
  var debugLoadingFraction: CGFloat? {
    RadiusNativeOmniboxRestingContent.resolve(
      presentation: presentation,
      activeTab: activeTab,
      hovered: hovered
    ).loadingFraction
  }

  func debugSetHovered(_ hovered: Bool) {
    self.hovered = hovered
    refreshPresentation()
  }

  func debugPerformActivate() {
    onActivate?()
  }

  func debugExpireZoomIndicator() {
    hideZoomIndicator(animated: false)
  }

  private func refreshPresentation() {
    let content = RadiusNativeOmniboxRestingContent.resolve(
      presentation: displayPresentation(),
      activeTab: activeTab,
      hovered: hovered
    )
    let zoom = visibleZoomPercent != nil
    if displayedRuns != content.runs || displayedTheme != surfaceTheme || displayedZoom != zoom {
      let attributed = NSMutableAttributedString()
      let font = NSFont.systemFont(ofSize: 13, weight: zoom ? .medium : .regular)
      for run in content.runs {
        attributed.append(NSAttributedString(string: run.text,
          attributes: [.font: font, .foregroundColor: color(for: run.tone)]))
      }
      textField.attributedStringValue = attributed
      displayedRuns = content.runs; displayedTheme = surfaceTheme; displayedZoom = zoom
    }
    zoomGlyphLayer.strokeColor = color(for: .muted).cgColor
    if displayedAccessibilityValue != content.accessibilityValue {
      setAccessibilityValue(content.accessibilityValue)
      displayedAccessibilityValue = content.accessibilityValue
    }
    loadingLayer.backgroundColor = accentColor.withAlphaComponent(0.36).cgColor
    loadingLayer.isHidden = content.loadingFraction == nil
    needsLayout = true
  }

  private func displayPresentation() -> RadiusNativeAddressBarPresentation {
    RadiusNativeAddressBarPresentation(
      tabId: presentation.tabId,
      url: presentation.url,
      displayTitle: presentation.displayTitle,
      displaySubtitle: presentation.displaySubtitle,
      displayPathLabel: presentation.displayPathLabel,
      displayPathLabelTrailingSlash: presentation.displayPathLabelTrailingSlash,
      loading: presentation.loading,
      loadProgress: presentation.loadProgress,
      zoomPercent: visibleZoomPercent
    )
  }

  private func showZoomIndicator(_ indicator: RadiusNativePageZoomIndicatorPresentation) {
    zoomHideWorkItem?.cancel()
    zoomTransitionGeneration += 1
    visibleZoomPercent = indicator.percent
    urlSurface?.refreshInteraction(animated: false)
    refreshPresentation()
    animateContent(fromY: 24, toY: 0, fromOpacity: 0, toOpacity: 1)

    let generation = zoomTransitionGeneration
    let workItem = DispatchWorkItem { [weak self] in
      guard let self, self.zoomTransitionGeneration == generation else { return }
      self.hideZoomIndicator(animated: true)
    }
    zoomHideWorkItem = workItem
    DispatchQueue.main.asyncAfter(
      deadline: .now() + (indicator.remainingMilliseconds / 1_000),
      execute: workItem
    )
  }

  private func clearZoomIndicator() {
    zoomHideWorkItem?.cancel()
    zoomHideWorkItem = nil
    zoomTransitionGeneration += 1
    visibleZoomPercent = nil
    urlSurface?.refreshInteraction(animated: false)
    textField.layer?.removeAnimation(forKey: "radius.zoom.translation")
    textField.layer?.removeAnimation(forKey: "radius.zoom.opacity")
    zoomGlyphLayer.removeAnimation(forKey: "radius.zoom.translation")
    zoomGlyphLayer.removeAnimation(forKey: "radius.zoom.opacity")
  }

  private func hideZoomIndicator(animated: Bool) {
    guard visibleZoomPercent != nil else { return }
    zoomHideWorkItem?.cancel()
    zoomHideWorkItem = nil
    zoomTransitionGeneration += 1
    let generation = zoomTransitionGeneration
    let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    guard animated, !reduceMotion else {
      visibleZoomPercent = nil
      urlSurface?.refreshInteraction(animated: false)
      refreshPresentation()
      return
    }

    animateContent(fromY: 0, toY: -24, fromOpacity: 1, toOpacity: 0)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.16) { [weak self] in
      guard let self, self.zoomTransitionGeneration == generation else { return }
      self.visibleZoomPercent = nil
      self.urlSurface?.refreshInteraction(animated: false)
      self.refreshPresentation()
      self.animateContent(fromY: 24, toY: 0, fromOpacity: 0, toOpacity: 1)
    }
  }

  private func animateContent(
    fromY: CGFloat,
    toY: CGFloat,
    fromOpacity: Float,
    toOpacity: Float
  ) {
    guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
    for layer in [textField.layer, zoomGlyphLayer].compactMap({ $0 }) {
      let translation = CABasicAnimation(keyPath: "transform.translation.y")
      translation.fromValue = fromY
      translation.toValue = toY
      translation.duration = 0.16
      translation.timingFunction = CAMediaTimingFunction(
        controlPoints: 0.2,
        0,
        0,
        1
      )
      layer.add(translation, forKey: "radius.zoom.translation")

      let opacity = CABasicAnimation(keyPath: "opacity")
      opacity.fromValue = fromOpacity
      opacity.toValue = toOpacity
      opacity.duration = 0.16
      opacity.timingFunction = translation.timingFunction
      layer.add(opacity, forKey: "radius.zoom.opacity")
    }
  }

  private func color(for tone: RadiusNativeOmniboxRestingTone) -> NSColor {
    switch tone {
    case .primary:
      return NSColor(cgColor: surfaceTheme.primary.chromeCGColor)!
    case .muted:
      return NSColor(cgColor: surfaceTheme.muted.chromeCGColor)!
    case .disabled:
      return NSColor(cgColor: surfaceTheme.disabled.chromeCGColor)!
    }
  }
}
