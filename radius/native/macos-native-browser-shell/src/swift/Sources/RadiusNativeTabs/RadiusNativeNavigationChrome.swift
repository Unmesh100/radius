import AppKit

/// YabDesign toolbar glyphs (MIT, Office Commun). See THIRD_PARTY_NOTICES.md.
/// Preserve the original 24-unit artwork; a 20-point canvas gives the sidebar
/// a 16.7 × 13.3-point ink footprint instead of the taller SF Symbol.
@MainActor
private enum RadiusNativeNavigationGlyphs {
  static let side: CGFloat = 20
  private static let artwork: [String: String] = [
    "sidebar.left": ##"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M3 7C3 5.89543 3.89543 5 5 5H19C20.1046 5 21 5.89543 21 7V17C21 18.1046 20.1046 19 19 19H5C3.89543 19 3 18.1046 3 17V7Z" stroke="#000" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 5V12V19" stroke="#000" stroke-width="1.5" stroke-linejoin="round"/><path d="M6 8.5H7M6 11.5H7" stroke="#000" stroke-width="1.5" stroke-linecap="round"/></svg>"##,
    "arrow.clockwise": ##"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M19.5165 14.6667C18.4182 17.7738 15.4549 20 11.9717 20C7.5534 20 3.97168 16.4183 3.97168 12C3.97168 7.58172 7.5534 4 11.9717 4C15.0676 4 17 5.5 19 8" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M19 4V8H15" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>"##,
    "xmark": ##"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 5L19 19M19 5L5 19" stroke="#000" stroke-width="1.5" stroke-linecap="round"/></svg>"##,
    "arrow.left": ##"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M10 6L4 12L10 18" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 12H20" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>"##,
    "arrow.right": ##"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M14 6L20 12L14 18" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M19 12H4" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>"##,
  ]
  private static let images: [String: NSImage] = {
    var glyphs = artwork
    glyphs["sidebar.right"] = artwork["sidebar.left"]?
      .replacingOccurrences(of: "<path", with: "<path transform=\"translate(24 0) scale(-1 1)\"")
    return glyphs.compactMapValues { svg in
      guard let image = NSImage(data: Data(svg.utf8)) else { return nil }
      image.size = NSSize(width: side, height: side)
      image.isTemplate = true
      return image
    }
  }()

  static func image(_ name: String, label: String) -> NSImage? {
    images[name] ?? NSImage(systemSymbolName: name, accessibilityDescription: label)
  }
}


struct RadiusNativeNavigationChromeGeometry {
  static let controlCornerRadius: CGFloat = 10
  static let contentInset: CGFloat = 6
  static let controlInset: CGFloat = 6
  static let buttonSize = CGFloat(RadiusNativeShellProtocol.navigationControlsHeight)
  static let gap: CGFloat = 6
  static let buttonCount: CGFloat = 4
  static let pageActionButtonCount: CGFloat = 3

  static let width = CGFloat(RadiusNativeShellProtocol.navigationControlsWidth)
  static let pageActionWidth =
    (buttonSize * pageActionButtonCount) + (gap * (pageActionButtonCount - 1))

  static func frame(
    addressBarFrame: CGRect,
    includesSidebarToggle: Bool = true
  ) -> CGRect {
    CGRect(
      x: addressBarFrame.minX,
      y: addressBarFrame.minY + ((addressBarFrame.height - buttonSize) / 2),
      width: includesSidebarToggle ? width : pageActionWidth,
      height: buttonSize
    )
  }

  static func frame(sidebarWidth: CGFloat, sidebarCollapsed: Bool) -> CGRect {
    frame(
      addressBarFrame: CGRect(
        x: (sidebarCollapsed ? 0 : sidebarWidth) + contentInset + controlInset,
        y: contentInset + RadiusNativeBrowserGeometryEngine.toolbarVerticalInset,
        width: width,
        height: RadiusNativeBrowserGeometryEngine.addressBarHeight
      )
    )
  }
}

struct RadiusNativeNavigationChromePlacement: Equatable {
  let frame: CGRect
  let tabId: Int
  let showsSidebarToggle: Bool

  static func resolve(
    contentFullscreen: Bool,
    activeSlotTabIds: [Int],
    activeTabId: Int?,
    singlePaneFrame: CGRect?,
    focusedSplitPaneToolbarContext: RadiusNativeFocusedSplitPaneToolbarContext?
  ) -> RadiusNativeNavigationChromePlacement? {
    guard !contentFullscreen else { return nil }

    if activeSlotTabIds.count == 1,
      let activeTabId,
      let singlePaneFrame
    {
      return RadiusNativeNavigationChromePlacement(
        frame: singlePaneFrame,
        tabId: activeTabId,
        showsSidebarToggle: true
      )
    }

    guard activeSlotTabIds.count > 1,
      let focusedSplitPaneToolbarContext
    else { return nil }
    return RadiusNativeNavigationChromePlacement(
      frame: focusedSplitPaneToolbarContext.navigationFrame,
      tabId: focusedSplitPaneToolbarContext.presentation.tabId,
      showsSidebarToggle: focusedSplitPaneToolbarContext.showsSidebarToggle
    )
  }
}

struct RadiusNativeSplitControlPlacement {
  static func frame(
    enabled: Bool,
    activeSlotTabIds: [Int],
    activeTabId: Int?,
    contentFullscreen: Bool,
    editorActive: Bool,
    singlePaneCandidateFrame: CGRect?,
    focusedSplitPaneToolbarContext: RadiusNativeFocusedSplitPaneToolbarContext?
  ) -> CGRect? {
    guard enabled,
      let activeTabId,
      !contentFullscreen,
      !editorActive
    else { return nil }

    if activeSlotTabIds == [activeTabId],
      let singlePaneCandidateFrame,
      !singlePaneCandidateFrame.isEmpty
    {
      return singlePaneCandidateFrame
    }

    guard activeSlotTabIds.count > 1,
      let focusedSplitPaneToolbarContext,
      focusedSplitPaneToolbarContext.presentation.tabId == activeTabId,
      focusedSplitPaneToolbarContext.presentation.splitActionVisible,
      let splitFrame = focusedSplitPaneToolbarContext.toolbarGeometry.splitControlFrame,
      !splitFrame.isEmpty
    else { return nil }
    return splitFrame
  }
}

struct RadiusNativePermissionPromptPresentationGate {
  private(set) var presentedPromptKeys = Set<String>()

  private func key(tabId: Int, cellId: String?, promptId: String) -> String {
    "\(cellId ?? "single"):\(tabId):\(promptId)"
  }

  mutating func markPresented(tabId: Int, cellId: String?, promptId: String) {
    guard !promptId.isEmpty else { return }
    presentedPromptKeys.insert(key(tabId: tabId, cellId: cellId, promptId: promptId))
  }

  mutating func nextPromptId(
    tabId: Int,
    cellId: String?,
    promptId: String?,
    anchorAvailable: Bool,
    commandPending: Bool
  ) -> String? {
    guard let promptId, !promptId.isEmpty else { return nil }
    let promptKey = key(tabId: tabId, cellId: cellId, promptId: promptId)
    guard anchorAvailable, !commandPending, !presentedPromptKeys.contains(promptKey) else {
      return nil
    }
    presentedPromptKeys.insert(promptKey)
    return promptId
  }

  mutating func reset() {
    presentedPromptKeys.removeAll()
  }
}

final class RadiusNativeNavigationButton: NSButton, RadiusNativeSidebarPointerTarget {
  var dark = false { didSet { updatePresentation() } }
  var selected = false { didSet { updatePresentation() } }
  private var pressed = false
  private var hovered = false { didSet { RadiusNativeSidebarPointer.record(self, hovered: hovered) } }
  private var trackingAreaRef: NSTrackingArea?

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    isBordered = false
    imagePosition = .imageOnly
    imageScaling = .scaleProportionallyDown
    focusRingType = .exterior
    wantsLayer = true
    layer?.cornerRadius = 6
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let trackingAreaRef { removeTrackingArea(trackingAreaRef) }
    let area = NSTrackingArea(
      rect: bounds,
      options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
      owner: self,
      userInfo: nil
    )
    addTrackingArea(area)
    trackingAreaRef = area
    reconcileCurrentPointer()
  }

  override func mouseEntered(with event: NSEvent) {
    // Drawer motion can queue an enter for a button that has already moved
    // away. The current hit chain, not that delayed event, owns hover.
    reconcileCurrentPointer()
  }

  override func mouseExited(with event: NSEvent) {
    reconcileCurrentPointer()
  }

  func reconcileSidebarPointerHover(at point: NSPoint?) {
    hovered = RadiusNativeSidebarPointer.contains(point, in: self)
    updatePresentation(animated: true)
  }

  override func highlight(_ flag: Bool) {
    super.highlight(flag)
    pressed = flag
    updatePresentation(animated: true)
  }

  // The sidebar row includes vertical click padding around the original glass.
  private var visualBounds: CGRect {
    guard (superview as? RadiusNativeNavigationControlsView)?.sidebarLayout == true else { return bounds }
    let size = RadiusNativeNavigationChromeGeometry.buttonSize
    return bounds.insetBy(dx: max(0, bounds.width - size) / 2,
      dy: max(0, bounds.height - size) / 2)
  }

  var visualFrame: CGRect { convert(visualBounds, to: superview) }

  override func layout() {
    super.layout()
    let rect = visualBounds
    let radius = min(RadiusNativeNavigationChromeGeometry.controlCornerRadius, min(rect.width, rect.height) / 2)
    layer?.cornerRadius = radius
    if rect != bounds {
      let clip = (layer?.mask as? CAShapeLayer) ?? CAShapeLayer()
      clip.frame = bounds
      clip.path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
      layer?.mask = clip
    } else {
      layer?.mask = nil
    }
  }

  private func reconcileCurrentPointer() {
    if let window { RadiusNativeSidebarPointer.reconcile(in: window) }
    else { reconcileSidebarPointerHover(at: nil) }
  }

  override func viewDidHide() {
    super.viewDidHide()
    reconcileSidebarPointerHover(at: nil)
  }

  override func viewDidUnhide() {
    super.viewDidUnhide()
    reconcileCurrentPointer()
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    reconcileSidebarPointerHover(at: nil)
    super.viewWillMove(toWindow: newWindow)
  }

  override var isEnabled: Bool {
    didSet {
      if !isEnabled { hovered = false }
      updatePresentation()
    }
  }

  func updatePresentation(animated: Bool = false) {
    // AppKit can resolve dynamic labelColor against the host/system appearance
    // while Radius uses a different theme. Keep symbol and layer ink explicit,
    // like the adjacent URL-bar actions, including before window attachment.
    let foreground = RadiusNativeURLBarTheme(dark: dark).primary
    let ink = NSColor(srgbRed: foreground.red, green: foreground.green,
      blue: foreground.blue, alpha: foreground.alpha)
    alphaValue = isEnabled ? 1 : 0.38
    contentTintColor = ink.withAlphaComponent(isEnabled ? (selected ? 1 : 0.72) : 0.46)
    let background = (hovered || pressed) && isEnabled
      ? ink.withAlphaComponent(dark ? (pressed ? 0.18 : 0.12) : (pressed ? 0.12 : 0.07)).cgColor
      : NSColor.clear.cgColor
    let previous = layer?.presentation()?.backgroundColor ?? layer?.backgroundColor
    guard layer?.backgroundColor != background else { return }
    CATransaction.begin(); CATransaction.setDisableActions(true)
    layer?.backgroundColor = background
    CATransaction.commit()
    layer?.removeAnimation(forKey: "radius.navigation.feedback")
    if animated, isEnabled, window != nil, let previous,
      !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      let fade = CABasicAnimation(keyPath: "backgroundColor")
      fade.fromValue = previous; fade.toValue = background
      fade.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
      fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
      layer?.add(fade, forKey: "radius.navigation.feedback")
    }
  }
}

extension CALayer {
  func applySpaceSwipeClip(_ frame: CGRect) {
    let clip = mask ?? CALayer()
    clip.backgroundColor = NSColor.black.cgColor
    clip.frame = frame
    if mask !== clip { mask = clip }
  }
}

final class RadiusNativeNavigationControlsView: RadiusNativeInteractiveView {
  var sidebarLayout = false { didSet { needsLayout = true } }
  var compactSplit = false { didSet { needsLayout = true } }
  var downloadsControlView: RadiusNativeDownloadsControlView? {
    didSet {
      oldValue?.removeFromSuperview()
      if let downloadsControlView { addSubview(downloadsControlView) }
      applyCreationPresentation()
      needsLayout = true
    }
  }
  var onToggleSidebar: (() -> Void)?
  var onNavigateBack: (() -> Void)?
  var onNavigateForward: (() -> Void)?
  var onReload: (() -> Void)?

  private let sidebarButton = RadiusNativeNavigationButton()
  private let backButton = RadiusNativeNavigationButton()
  private let forwardButton = RadiusNativeNavigationButton()
  private let reloadButton = RadiusNativeNavigationButton()
  private let sidebarGlass = RadiusNativeGlassEffectView(placement: .overlay)
  private let navigationGlass = RadiusNativeGlassEffectView(placement: .overlay)
  private var creationViewport: CGRect?
  private var creationTranslation: CGFloat = 0
  private var creationPageVisible = false
  private var creationActionsEnabled = true
  private var pageActionsInteractive: Bool {
    creationActionsEnabled && !creationPageVisible && abs(creationTranslation) < 0.01
  }
  private var pageActionViews: [NSView] {
    var views: [NSView] = [backButton, forwardButton, reloadButton]
    if let downloadsControlView { views.append(downloadsControlView) }
    return views
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    sidebarGlass.identifier = .init("radius.toolbar.sidebar-glass")
    navigationGlass.identifier = .init("radius.toolbar.navigation-glass")
    addSubview(sidebarGlass)
    addSubview(navigationGlass)
    configure(
      sidebarButton,
      symbol: "sidebar.left",
      label: "Toggle Sidebar",
      identifier: "radius.toolbar.toggle-sidebar",
      action: #selector(toggleSidebarPressed)
    )
    configure(
      backButton,
      symbol: "arrow.left",
      label: "Back",
      identifier: "radius.toolbar.navigate-back",
      action: #selector(navigateBackPressed)
    )
    configure(
      forwardButton,
      symbol: "arrow.right",
      label: "Forward",
      identifier: "radius.toolbar.navigate-forward",
      action: #selector(navigateForwardPressed)
    )
    configure(
      reloadButton,
      symbol: "arrow.clockwise",
      label: "Reload",
      identifier: "radius.toolbar.reload",
      action: #selector(reloadPressed)
    )
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }

  override func hitTest(_ point: NSPoint) -> NSView? {
    let hit = super.hitTest(point)
    if !pageActionsInteractive, let hit,
      pageActionViews.contains(where: { hit === $0 || hit.isDescendant(of: $0) }) {
      return nil
    }
    // The sidebar layout stretches between the toggle and navigation buttons.
    // Its empty space belongs to the sidebar's existing, gated window-drag
    // receiver below us; actual controls (including disabled ones) keep hits.
    return sidebarLayout && hit === self ? nil : hit
  }

  override func layout() {
    super.layout()
    let size = RadiusNativeNavigationChromeGeometry.buttonSize
    let step = size + RadiusNativeNavigationChromeGeometry.gap
    let visibleButtons = compactSplit ? [backButton, forwardButton] : sidebarButton.isHidden
      ? [backButton, forwardButton, reloadButton]
      : [sidebarButton, backButton, forwardButton, reloadButton]
    for (index, button) in visibleButtons.enumerated() {
      button.frame = CGRect(x: CGFloat(index) * step, y: 0, width: size, height: size)
    }
    if sidebarLayout {
      let hitHeight = bounds.height
      sidebarButton.frame = CGRect(x: bounds.maxX - size, y: 0, width: size, height: hitHeight)
      let showsDownloads = downloadsControlView?.isHidden == false
      let gap = RadiusNativeNavigationChromeGeometry.gap
      let trailingWidth = showsDownloads ? size + gap + size : size
      let clusterGap = showsDownloads ? gap : 2
      let availableWidth = max(0, bounds.width - trailingWidth - clusterGap)
      // At the minimum sidebar width, retain Downloads and Reload without
      // overlapping hit targets. Restore Back, then Forward as room returns.
      let navigationButtons = availableWidth >= 54 ? [backButton, forwardButton, reloadButton]
        : availableWidth >= 36 ? [backButton, reloadButton] : [reloadButton]
      backButton.isHidden = !navigationButtons.contains(backButton)
      forwardButton.isHidden = !navigationButtons.contains(forwardButton)
      reloadButton.isHidden = false
      // Adjacent hit targets tile the same compact pill as the visible controls.
      let buttonPitch = min(size, availableWidth / CGFloat(navigationButtons.count))
      downloadsControlView?.frame = CGRect(x: sidebarButton.frame.minX - gap - size, y: (hitHeight - size) / 2, width: size, height: size)
      for (index, button) in navigationButtons.enumerated() {
        button.frame = CGRect(x: CGFloat(index) * buttonPitch, y: 0, width: buttonPitch, height: hitHeight)
      }
    } else {
      backButton.isHidden = false
      forwardButton.isHidden = false
      reloadButton.isHidden = compactSplit
    }
    sidebarGlass.isHidden = sidebarButton.isHidden || compactSplit
    sidebarGlass.setControlFrame(sidebarButton.visualFrame)
    sidebarGlass.setCornerRadius(RadiusNativeNavigationChromeGeometry.controlCornerRadius)
    // One material for the visible navigation cluster, never one per arrow.
    let navigationFrames = [backButton, forwardButton, reloadButton].filter { !$0.isHidden }.map {
      CGRect(x: $0.frame.minX, y: $0.visualFrame.minY, width: $0.frame.width, height: $0.visualFrame.height)
    }
    navigationGlass.isHidden = navigationFrames.isEmpty
    navigationGlass.setControlFrame(navigationFrames.reduce(CGRect.null) { $0.union($1) })
    navigationGlass.setCornerRadius(min(RadiusNativeNavigationChromeGeometry.controlCornerRadius,
      min(navigationGlass.bounds.width, navigationGlass.bounds.height) / 2))
    applyCreationPresentation()
  }

  func presentSpaceCreation(translation: CGFloat, viewport: CGRect? = nil, hidden: Bool, interactive: Bool = true) {
    let visibilityChanged = creationPageVisible != hidden
    creationViewport = viewport
    creationTranslation = translation
    creationPageVisible = hidden
    creationActionsEnabled = interactive
    if visibilityChanged {
      // Visibility changes only at entry/exit. Finger samples change compositor
      // transforms directly and never relayout the navigation controls.
      needsLayout = true
      layoutSubtreeIfNeeded()
    }
    applyCreationPresentation()
  }

  private func applyCreationPresentation() {
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    // Carry the entire download control, including its progress layers, with
    // the page actions while keeping the sidebar toggle stationary.
    if let layer, sidebarLayout && creationTranslation != 0 {
      clipsToBounds = false
      layer.masksToBounds = false
      let viewport = creationViewport ?? bounds
      layer.applySpaceSwipeClip(CGRect(x: viewport.minX, y: bounds.minY,
        width: viewport.width, height: bounds.height))
    } else {
      layer?.mask = nil
    }
    for view in pageActionViews + [navigationGlass] {
      view.layer?.transform = CATransform3DMakeTranslation(creationTranslation, 0, 0)
      if creationPageVisible { view.isHidden = true }
      view.setAccessibilityHidden(view === navigationGlass || !pageActionsInteractive || view.isHidden)
    }
  }

  func update(
    activeTab: RadiusNativeTab?,
    sidebarCollapsed: Bool,
    sidebarOnRight: Bool = false,
    dark: Bool,
    showsSidebarToggle: Bool = true,
    accessibilityScope: String? = nil
  ) {
    sidebarButton.image = RadiusNativeNavigationGlyphs.image(sidebarOnRight ? "sidebar.right" : "sidebar.left", label: "Toggle Sidebar")
    sidebarButton.isHidden = !showsSidebarToggle
    reloadButton.isHidden = compactSplit
    let suffix = accessibilityScope.map { ".\($0)" } ?? ""
    sidebarButton.setAccessibilityIdentifier("radius.toolbar.toggle-sidebar\(suffix)")
    backButton.setAccessibilityIdentifier("radius.toolbar.navigate-back\(suffix)")
    forwardButton.setAccessibilityIdentifier("radius.toolbar.navigate-forward\(suffix)")
    reloadButton.setAccessibilityIdentifier("radius.toolbar.reload\(suffix)")
    sidebarButton.setAccessibilityValue(sidebarCollapsed ? "Collapsed" : "Expanded")
    sidebarButton.selected = !sidebarCollapsed
    sidebarButton.state = sidebarCollapsed ? .off : .on
    sidebarGlass.updateControlAppearance(dark: dark)
    navigationGlass.updateControlAppearance(dark: dark)
    backButton.isEnabled = activeTab?.canGoBack == true
    forwardButton.isEnabled = activeTab?.canGoForward == true
    reloadButton.isEnabled = activeTab != nil
    let loading = activeTab?.loading == true
    reloadButton.image = RadiusNativeNavigationGlyphs.image(
      loading ? "xmark" : "arrow.clockwise", label: loading ? "Stop" : "Reload"
    )
    RadiusNativeTooltip.install(on: reloadButton, title: loading ? "Stop loading" : "Reload this page")
    reloadButton.setAccessibilityLabel(loading ? "Stop" : "Reload")
    for button in [sidebarButton, backButton, forwardButton, reloadButton] {
      button.dark = dark
      button.updatePresentation()
    }
    needsLayout = true
    applyCreationPresentation()
  }

  var debugBackEnabled: Bool { backButton.isEnabled }
  var debugForwardEnabled: Bool { forwardButton.isEnabled }
  var debugReloadAccessibilityLabel: String? { reloadButton.accessibilityLabel() }
  var debugSidebarHidden: Bool { sidebarButton.isHidden }
  var debugBackFrame: CGRect { backButton.frame }
  var debugSidebarFrame: CGRect { sidebarButton.frame }
  var debugVisiblePageActionFrames: [CGRect] {
    [backButton, forwardButton, reloadButton].filter { !$0.isHidden }.map(\.frame)
  }
  var debugBackAccessibilityIdentifier: String? { backButton.accessibilityIdentifier() }

  func debugPerformToggleSidebar() { sidebarButton.performClick(nil) }
  func debugPerformNavigateBack() { backButton.performClick(nil) }
  func debugPerformNavigateForward() { forwardButton.performClick(nil) }
  func debugPerformReload() { reloadButton.performClick(nil) }

  private func configure(
    _ button: RadiusNativeNavigationButton,
    symbol: String,
    label: String,
    identifier: String,
    action: Selector
  ) {
    button.image = RadiusNativeNavigationGlyphs.image(symbol, label: label)
    RadiusNativeTooltip.install(on: button, title: label)
    button.setAccessibilityLabel(label)
    button.setAccessibilityIdentifier(identifier)
    button.target = self
    button.action = action
    addSubview(button)
  }

  @objc private func toggleSidebarPressed() { onToggleSidebar?() }
  @objc private func navigateBackPressed() { if pageActionsInteractive { onNavigateBack?() } }
  @objc private func navigateForwardPressed() { if pageActionsInteractive { onNavigateForward?() } }
  @objc private func reloadPressed() { if pageActionsInteractive { onReload?() } }
}

final class RadiusNativeSplitControlView: RadiusNativeInteractiveView {
  var onOpenMenu: ((NSView) -> Void)?

  private let button = RadiusNativeURLBarActionButton(kind: .split)
  private let glass = RadiusNativeGlassEffectView(placement: .overlay)
  private let accessibilityIdentifierBase = "radius.toolbar.split-with-tab"

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    glass.identifier = .init("radius.toolbar.split-glass")
    addSubview(glass)
    button.floatingMaterial = true
    RadiusNativeTooltip.install(on: button, title: "Split with tab")
    button.setAccessibilityLabel("Split with tab")
    button.setAccessibilityIdentifier(accessibilityIdentifierBase)
    button.target = self
    button.action = #selector(openMenu)
    addSubview(button)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }

  override func layout() {
    super.layout()
    button.frame = bounds
    glass.setControlFrame(bounds)
  }

  func update(dark: Bool, enabled: Bool, accessibilityScope: String? = nil) {
    button.update(dark: dark, enabled: enabled)
    glass.updateControlAppearance(dark: dark)
    button.setAccessibilityIdentifier(
      accessibilityScope.map { "\(accessibilityIdentifierBase).\($0)" }
        ?? accessibilityIdentifierBase
    )
  }

  var debugButtonEnabled: Bool { button.isEnabled }
  var debugAccessibilityIdentifier: String? { button.accessibilityIdentifier() }
  var debugAccessibilityLabel: String? { button.accessibilityLabel() }

  func openMenuFromShortcut() -> Bool {
    guard button.isEnabled,
      !isHidden,
      window != nil,
      !bounds.isEmpty,
      onOpenMenu != nil
    else { return false }
    onOpenMenu?(button)
    return true
  }

  func debugPerformOpenMenu() {
    button.performClick(nil)
  }

  @objc private func openMenu() {
    onOpenMenu?(button)
  }
}

final class RadiusNativeCloseSplitControlView: RadiusNativeInteractiveView {
  var onCloseSplit: (() -> Void)?

  private let button = RadiusNativeNavigationButton()
  private let accessibilityIdentifierBase = "radius.toolbar.close-split"

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    button.image = NSImage(
      systemSymbolName: "xmark",
      accessibilityDescription: "Close split tab"
    )
    RadiusNativeTooltip.install(on: button, title: "Close split tab")
    button.setAccessibilityLabel("Close split tab")
    button.setAccessibilityIdentifier(accessibilityIdentifierBase)
    button.target = self
    button.action = #selector(closeSplit)
    addSubview(button)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }

  override func layout() {
    super.layout()
    button.frame = bounds
  }

  func update(dark: Bool, enabled: Bool, accessibilityScope: String? = nil) {
    button.dark = dark
    button.isEnabled = enabled
    button.setAccessibilityIdentifier(
      accessibilityScope.map { "\(accessibilityIdentifierBase).\($0)" }
        ?? accessibilityIdentifierBase
    )
    button.updatePresentation()
  }

  var debugButtonEnabled: Bool { button.isEnabled }
  var debugAccessibilityIdentifier: String? { button.accessibilityIdentifier() }
  var debugAccessibilityLabel: String? { button.accessibilityLabel() }

  func debugPerformCloseSplit() {
    button.performClick(nil)
  }

  @objc private func closeSplit() {
    onCloseSplit?()
  }
}

final class RadiusNativeBookmarkControlView: RadiusNativeInteractiveView {
  var onOpenBookmark: ((NSView) -> Void)?
  private let button = RadiusNativeURLBarActionButton(kind: .bookmark)
  private let accessibilityIdentifierBase = "radius.toolbar.bookmark"

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    button.setAccessibilityIdentifier(accessibilityIdentifierBase)
    button.target = self
    button.action = #selector(openBookmark)
    addSubview(button)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }

  override func layout() {
    super.layout()
    button.frame = bounds
  }

  func update(
    dark: Bool,
    bookmarked: Bool,
    enabled: Bool,
    popoverActive: Bool,
    accessibilityScope: String? = nil
  ) {
    button.setAccessibilityIdentifier(
      accessibilityScope.map { "\(accessibilityIdentifierBase).\($0)" }
        ?? accessibilityIdentifierBase
    )
    button.update(
      dark: dark,
      enabled: enabled,
      bookmarked: bookmarked,
      menuOpen: popoverActive
    )
  }

  var debugButtonEnabled: Bool { button.isEnabled }
  var debugAccessibilityIdentifier: String? { button.accessibilityIdentifier() }
  var debugAccessibilityLabel: String? { button.accessibilityLabel() }
  var debugAccessibilityValue: Any? { button.accessibilityValue() }

  func debugPerformOpenBookmark() {
    button.performClick(nil)
  }

  @objc private func openBookmark() {
    onOpenBookmark?(button)
  }
}

final class RadiusNativePwaInstallControlView: RadiusNativeInteractiveView {
  var onInstall: (() -> Void)?
  private let button = RadiusNativeURLBarActionButton(kind: .install)
  private let accessibilityIdentifierBase = "radius.toolbar.install-pwa"

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    button.setAccessibilityIdentifier(accessibilityIdentifierBase)
    button.target = self
    button.action = #selector(install)
    addSubview(button)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }

  override func layout() {
    super.layout()
    button.frame = bounds
  }

  func update(
    dark: Bool,
    appName: String?,
    enabled: Bool,
    accessibilityScope: String? = nil
  ) {
    button.setAccessibilityIdentifier(
      accessibilityScope.map { "\(accessibilityIdentifierBase).\($0)" }
        ?? accessibilityIdentifierBase
    )
    button.update(dark: dark, enabled: enabled, appName: appName)
  }

  var debugButtonEnabled: Bool { button.isEnabled }
  var debugAccessibilityIdentifier: String? { button.accessibilityIdentifier() }
  var debugAccessibilityLabel: String? { button.accessibilityLabel() }

  func debugPerformInstall() {
    button.performClick(nil)
  }

  @objc private func install() {
    onInstall?()
  }
}

final class RadiusNativeSiteControlView: RadiusNativeInteractiveView {
  var onOpenMenu: ((NSView) -> Void)?
  private let button = RadiusNativeURLBarActionButton(kind: .site)

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    button.setAccessibilityIdentifier("radius.toolbar.site-settings")
    button.target = self
    button.action = #selector(openMenu)
    addSubview(button)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }

  override func layout() {
    super.layout()
    button.frame = bounds
  }

  func update(
    dark: Bool,
    accentColor: NSColor,
    enabled: Bool,
    menuOpen: Bool,
    privateBrowsing: Bool,
    permissionKind: String?,
    permissionHost: String?,
    accessibilityScope: String? = nil
  ) {
    button.setAccessibilityIdentifier(
      accessibilityScope.map { "radius.toolbar.site-settings.\($0)" }
        ?? "radius.toolbar.site-settings"
    )
    button.update(
      dark: dark,
      enabled: enabled,
      menuOpen: menuOpen,
      privateBrowsing: privateBrowsing,
      permissionKind: permissionKind,
      permissionHost: permissionHost
    )
  }

  var debugButtonEnabled: Bool { button.isEnabled }
  var debugAccessibilityIdentifier: String? { button.accessibilityIdentifier() }
  var debugAccessibilityLabel: String? { button.accessibilityLabel() }
  var debugAccessibilityValue: Any? { button.accessibilityValue() }

  func debugPerformOpenMenu() {
    button.performClick(nil)
  }

  @objc private func openMenu() {
    onOpenMenu?(button)
  }
}

private final class RadiusNativeToolbarPillButton: NSButton {
  var accentColor = NSColor.controlAccentColor { didSet { updatePresentation() } }
  var dark = false { didSet { updatePresentation() } }
  private var hovered = false
  private var trackingAreaRef: NSTrackingArea?

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    isBordered = false
    imagePosition = .imageLeading
    imageScaling = .scaleProportionallyDown
    alignment = .center
    focusRingType = .none
    font = .systemFont(ofSize: 12, weight: .medium)
    wantsLayer = true
    layer?.cornerRadius = 7
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let trackingAreaRef { removeTrackingArea(trackingAreaRef) }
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
    updatePresentation()
  }

  override func mouseExited(with event: NSEvent) {
    hovered = false
    updatePresentation()
  }

  func updatePresentation() {
    let foreground = isEnabled
      ? accentColor
      : NSColor.secondaryLabelColor.withAlphaComponent(0.46)
    contentTintColor = foreground
    attributedTitle = NSAttributedString(
      string: title,
      attributes: [
        .font: NSFont.systemFont(ofSize: 12, weight: .medium),
        .foregroundColor: foreground,
      ]
    )
    alphaValue = isEnabled ? 1 : 0.62
    layer?.backgroundColor = hovered && isEnabled
      ? NSColor.labelColor.withAlphaComponent(dark ? 0.12 : 0.07).cgColor
      : NSColor.clear.cgColor
  }
}



final class RadiusNativeTerminalControlView: RadiusNativeInteractiveView {
  var onToggleTerminal: (() -> Void)?

  private let button = RadiusNativeNavigationButton()

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    button.image = NSImage(
      systemSymbolName: "terminal",
      accessibilityDescription: "Toggle terminal"
    )
    RadiusNativeTooltip.install(on: button, title: "Toggle terminal")
    button.setAccessibilityLabel("Toggle terminal")
    button.setAccessibilityIdentifier("radius.toolbar.toggle-terminal")
    button.target = self
    button.action = #selector(toggleTerminal)
    addSubview(button)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }

  override func layout() {
    super.layout()
    button.frame = bounds
  }

  func update(dark: Bool, enabled: Bool, accessibilityScope: String? = nil) {
    button.setAccessibilityIdentifier(
      accessibilityScope.map { "radius.toolbar.toggle-terminal.\($0)" }
        ?? "radius.toolbar.toggle-terminal"
    )
    button.dark = dark
    button.isEnabled = enabled
    button.updatePresentation()
  }

  var debugButtonEnabled: Bool { button.isEnabled }
  var debugAccessibilityIdentifier: String? { button.accessibilityIdentifier() }
  var debugAccessibilityLabel: String? { button.accessibilityLabel() }

  func debugPerformToggleTerminal() {
    button.performClick(nil)
  }

  @objc private func toggleTerminal() {
    onToggleTerminal?()
  }
}

final class RadiusNativeDiffControlView: RadiusNativeInteractiveView {
  var onOpenDiff: (() -> Void)?

  private let button = RadiusNativeNavigationButton()

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    button.image = NSImage(
      systemSymbolName: "doc.text.magnifyingglass",
      accessibilityDescription: "Open diff viewer"
    )
    RadiusNativeTooltip.install(on: button, title: "View diffs")
    button.setAccessibilityLabel("Open diff viewer")
    button.setAccessibilityIdentifier("radius.toolbar.open-diff")
    button.target = self
    button.action = #selector(openDiff)
    addSubview(button)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }

  override func layout() {
    super.layout()
    button.frame = bounds
  }

  func update(dark: Bool, enabled: Bool, accessibilityScope: String? = nil) {
    button.dark = dark
    button.isEnabled = enabled
    button.setAccessibilityIdentifier(
      accessibilityScope.map { "radius.toolbar.open-diff.\($0)" }
        ?? "radius.toolbar.open-diff"
    )
    button.updatePresentation()
  }

  var debugButtonEnabled: Bool { button.isEnabled }
  var debugAccessibilityIdentifier: String? { button.accessibilityIdentifier() }
  var debugAccessibilityLabel: String? { button.accessibilityLabel() }

  func debugPerformOpenDiff() {
    button.performClick(nil)
  }

  @objc private func openDiff() {
    onOpenDiff?()
  }
}
