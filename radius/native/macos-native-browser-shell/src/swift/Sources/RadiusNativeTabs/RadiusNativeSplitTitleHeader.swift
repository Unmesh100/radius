import AppKit
import QuartzCore

/// Compact chrome only: committed split membership and focus remain engine-owned.
struct RadiusNativeSplitTitleHeaderGeometry: Equatable {
  // One compact toolbar rhythm, measured from the pane rather than an
  // address field's already-padded frame.
  static let titleOuterInset: CGFloat = 4
  static let actionOuterInset: CGFloat = 8
  static let titleHorizontalPadding: CGFloat = 8
  static let titleCornerRadius: CGFloat = 6
  static let controlHeight: CGFloat = 28
  static let iconSize: CGFloat = 16
  static let iconTitleGap: CGFloat = 6
  static var titleFont: NSFont { .systemFont(ofSize: 13, weight: .medium) }
  static func frame(in pane: CGRect) -> CGRect {
    let border = RadiusNativeSplitPaneChromeGeometry.cellBorderWidth
    let height = RadiusNativeSplitPaneChromeGeometry.addressBarHeight
      + 2 * RadiusNativeSplitPaneChromeGeometry.toolbarVerticalInset
    return CGRect(x: pane.minX, y: pane.minY + border,
      width: max(0, pane.width), height: min(height, max(0, pane.height - 2 * border)))
  }
  let favicon: CGRect
  let title: CGRect
  let inspectorToggle: CGRect
  let sideways: CGRect
  let down: CGRect
  let close: CGRect

  static func layout(in bounds: CGRect, showsInspectorToggle: Bool = false) -> Self {
    let inset = min(actionOuterInset, max(0, bounds.width / 2))
    let availableWidth = max(0, bounds.width - inset * 2)
    let count: CGFloat = showsInspectorToggle ? 4 : 3
    let size = min(controlHeight, max(0, bounds.height), availableWidth / count)
    let gap = min(4, max(0, (availableWidth - size * count) / (count - 1)))
    let y = bounds.midY - size / 2
    let close = CGRect(x: bounds.maxX - inset - size, y: y, width: size, height: size)
    let down = close.offsetBy(dx: -size - gap, dy: 0)
    let sideways = CGRect(x: max(bounds.minX, down.minX - size - gap), y: y, width: size, height: size)
    let inspectorToggle = showsInspectorToggle ? sideways.offsetBy(dx: -size - gap, dy: 0) : .zero
    let firstActionX = showsInspectorToggle ? inspectorToggle.minX : sideways.minX
    let contentX = min(firstActionX, bounds.minX + titleOuterInset + titleHorizontalPadding)
    let contentRight = max(contentX, firstActionX - 8 - titleHorizontalPadding)
    let available = max(0, contentRight - contentX)
    let iconSize = min(Self.iconSize, available, max(0, bounds.height))
    let favicon = CGRect(x: contentX, y: bounds.midY - iconSize / 2,
      width: iconSize, height: iconSize)
    let titleX = min(contentRight, favicon.maxX + iconTitleGap)
    return .init(favicon: favicon,
      // Full row height avoids independent half-point frame rounding by the
      // text field. Its cap-height renderer supplies the optical centering.
      title: CGRect(x: titleX, y: bounds.minY,
        width: max(0, contentRight - titleX), height: max(0, bounds.height)),
      inspectorToggle: inspectorToggle, sideways: sideways, down: down, close: close)
  }
}

final class RadiusNativeSplitTitleHeader: NSView {
  enum Action: CaseIterable { case sideways, down, close }
  let favicon = RadiusNativeTabFaviconView()
  private var hasFavicon = false
  let titleLabel = RadiusNativeSplitTitleLabel(labelWithString: "")
  let moveIcon = NSImageView()
  let titleHoverBackground = CALayer()
  let inspectorToggleButton = RadiusNativeSidebarActionButton(frame: .zero)
  private var showsInspectorToggle = false
  var onInspectorToggle: (() -> Void)?
  let sidewaysButton = RadiusNativeSidebarActionButton(frame: .zero)
  let downButton = RadiusNativeSidebarActionButton(frame: .zero)
  let closeButton = RadiusNativeSidebarActionButton(frame: .zero)
  let activityView = RadiusNativeChatActivityView()
  var onAction: ((Action) -> Void)?
  var onFocus: (() -> Void)?
  var onOpenSplitMenu: (() -> Void)?
  var onPaneDragPress: ((NSEvent) -> Bool)? {
    didSet {
      guard (oldValue != nil) != (onPaneDragPress != nil) else { return }
      if onPaneDragPress == nil { setTitleHovered(false, animated: false) }
      needsLayout = true
      updateTrackingAreas()
      window?.invalidateCursorRects(for: self)
      setAccessibilityHelp(onPaneDragPress == nil ? nil : "Drag the title to rearrange this pane.")
    }
  }
  var onBackgroundMouseDown: RadiusNativeSidebarWindowDrag.Handler?
  private var faviconData: String?
  private var faviconInitialized = false
  private var paneFavicon: RadiusNativePaneFavicon?
  private var titleTracking: NSTrackingArea?
  private(set) var titleHovered = false
  private var titleTextWidth: CGFloat = 0
  private var pageAppearance: RadiusNativePaneHeaderAppearance?
  private var fallbackDark = false
  private struct Presentation: Equatable {
    let title: String
    let favicon: String?
    let loading: Bool
    let streaming: Bool
    let cellID: String
    let dark: Bool
    let splitEnabled: Bool
    let closeEnabled: Bool
    let showsInspectorToggle: Bool
  }
  private var lastPresentation: Presentation?
  var titleDragRect: CGRect {
    let geometry = RadiusNativeSplitTitleHeaderGeometry.layout(in: bounds, showsInspectorToggle: showsInspectorToggle)
    guard !geometry.favicon.isEmpty else { return .zero }
    let title = CGRect(x: geometry.title.minX, y: geometry.title.minY,
      width: min(geometry.title.width, titleTextWidth), height: geometry.title.height)
    let content = geometry.favicon.union(title)
    let height = min(bounds.height, RadiusNativeSplitTitleHeaderGeometry.controlHeight)
    let padding = RadiusNativeSplitTitleHeaderGeometry.titleHorizontalPadding
    return CGRect(x: content.minX - padding, y: bounds.midY - height / 2,
      width: content.width + 2 * padding, height: height).intersection(bounds)
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    // Paint only: no extra view that could intercept title or button input.
    titleHoverBackground.opacity = 0
    layer?.insertSublayer(titleHoverBackground, at: 0)
    titleLabel.font = RadiusNativeSplitTitleHeaderGeometry.titleFont
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.maximumNumberOfLines = 1
    titleLabel.isSelectable = false
    favicon.imageScaling = .scaleProportionallyUpOrDown
    favicon.wantsLayer = true
    favicon.setAccessibilityElement(false)
    moveIcon.wantsLayer = true
    moveIcon.image = Self.moveImage
    moveIcon.imageScaling = .scaleNone
    moveIcon.setAccessibilityElement(false)
    moveIcon.setAccessibilityIdentifier("radius.pane-move-icon")
    moveIcon.layer?.opacity = 0
    for view in [favicon, moveIcon, titleLabel, inspectorToggleButton, sidewaysButton, downButton, closeButton, activityView] { addSubview(view) }
    for (button, name, image) in [
      (inspectorToggleButton, "Chat details", Self.inspectorToggleImage),
      (sidewaysButton, "Split Sideways", Self.sidewaysImage),
      (downButton, "Split Down", Self.downImage),
      (closeButton, "Close Split", Self.closeImage),
    ] {
      button.title = ""; button.image = image; button.imagePosition = .imageOnly
      button.imageScaling = .scaleNone; button.setButtonType(.momentaryChange)
      button.focusRingType = .exterior; button.target = self; button.action = #selector(activate(_:))
      button.toolTip = name; button.setAccessibilityLabel(name)
    }
    inspectorToggleButton.isHidden = true
    closeButton.onHoverChanged = { [weak self] _ in self?.updateCloseActivity() }
    closeButton.onFocusChanged = { [weak self] _ in self?.updateCloseActivity() }
    setAccessibilityRole(.group)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }

  @discardableResult
  func openSplitMenu() -> Bool {
    guard !isHiddenOrHasHiddenAncestor, window != nil, sidewaysButton.isEnabled,
      let onOpenSplitMenu else { return false }
    onOpenSplitMenu()
    return true
  }

  override func rightMouseDown(with event: NSEvent) {
    if !openSplitMenu() { super.rightMouseDown(with: event) }
  }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func shouldDelayWindowOrdering(for event: NSEvent) -> Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? {
    let hit = super.hitTest(point)
    return hit === titleLabel || hit === favicon || hit === moveIcon ? self : hit
  }
  override func mouseDown(with event: NSEvent) {
    guard window != nil, !isHiddenOrHasHiddenAncestor else { return }
    let point = convert(event.locationInWindow, from: nil)
    if titleDragRect.contains(point), let onPaneDragPress {
      if !onPaneDragPress(event) { onFocus?() }
      return
    }
    onFocus?()
    // Use the original press, not a later drag event. The shared native gate
    // rechecks the full hit tree so controls and covering overlays stay excluded.
    // AppKit owns motion and may consume mouseUp; retain no local gesture state.
    _ = onBackgroundMouseDown?(self, event)
  }

  func update(tab: RadiusNativeTab?, cellId: String, dark: Bool, splitEnabled: Bool, closeEnabled: Bool,
              showsInspectorToggle: Bool = false) {
    let next = Presentation(title: tab?.title ?? "", favicon: tab?.favicons.first,
      loading: tab?.loading == true, streaming: tab?.faviconStatus == .streaming,
      cellID: cellId, dark: dark, splitEnabled: splitEnabled, closeEnabled: closeEnabled,
      showsInspectorToggle: showsInspectorToggle)
    // Geometry changes still invalidate NSView.layout; page colors and hover
    // have their own setters. Model/geometry echoes must not repaint every
    // control, rewrite accessibility, or restart header layout when unchanged.
    guard lastPresentation != next || sidewaysButton.isEnabled != splitEnabled ||
      downButton.isEnabled != splitEnabled || closeButton.isEnabled != closeEnabled else { return }
    lastPresentation = next
    self.showsInspectorToggle = showsInspectorToggle
    inspectorToggleButton.isHidden = !showsInspectorToggle
    inspectorToggleButton.setAccessibilityIdentifier("radius.split-header.chat-details.\(cellId)")
    inspectorToggleButton.update(dark: pageAppearance?.dark ?? dark, surface: .toolbar)
    fallbackDark = dark
    let dark = pageAppearance?.dark ?? dark
    appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    CATransaction.begin(); CATransaction.setDisableActions(true)
    titleHoverBackground.backgroundColor = NSColor(white: dark ? 1 : 0, alpha: dark ? 0.12 : 0.08).cgColor
    CATransaction.commit()
    let title = tab?.title.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let displayTitle = title.isEmpty ? "Untitled" : title
    if titleLabel.stringValue != displayTitle || titleTextWidth == 0 {
      titleLabel.stringValue = displayTitle
      titleTextWidth = ceil((displayTitle as NSString).size(withAttributes: [
        .font: titleLabel.font ?? RadiusNativeSplitTitleHeaderGeometry.titleFont
      ]).width)
      updateTrackingAreas()
      window?.invalidateCursorRects(for: self)
    }
    titleLabel.textColor = dark ? NSColor(srgbRed: 0.82, green: 0.82, blue: 0.82, alpha: 1)
      : NSColor(srgbRed: 0.24, green: 0.24, blue: 0.24, alpha: 1)
    titleLabel.toolTip = titleLabel.stringValue
    moveIcon.contentTintColor = titleLabel.textColor
    setAccessibilityIdentifier("radius.split-header.\(cellId)")
    setAccessibilityLabel(titleLabel.stringValue)
    let data = tab?.favicons.first
    if !faviconInitialized || faviconData != data {
      faviconInitialized = true; faviconData = data
      let image = data.flatMap(Self.decodeFavicon)
      paneFavicon = image.map(RadiusNativePaneFavicon.init)
      hasFavicon = image != nil
      favicon.image = image ?? NSImage(systemSymbolName: "globe", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 16, weight: .regular))
    }
    favicon.setLoading(tab?.loading == true, hasFavicon: hasFavicon, dark: dark)
    let showsActivity = tab?.faviconStatus == .streaming
    activityView.setActivity(showsActivity ? .streaming : nil, dark: dark)
    for (action, button) in [(Action.sideways, sidewaysButton), (.down, downButton), (.close, closeButton)] {
      button.setAccessibilityIdentifier("radius.split-header.\(action).\(cellId)")
      button.isEnabled = action == .close ? closeEnabled : splitEnabled
      button.update(dark: dark, surface: .toolbar)
      button.contentTintColor = button.isEnabled ? titleLabel.textColor : .disabledControlTextColor
    }
    updateCloseActivity()
    needsLayout = true
    applyPageForeground()
  }

  func setPageAppearance(_ next: RadiusNativePaneHeaderAppearance?) {
    guard pageAppearance != next else { return }
    pageAppearance = next
    let dark = next?.dark ?? fallbackDark
    appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    CATransaction.begin(); CATransaction.setDisableActions(true)
    titleHoverBackground.backgroundColor = NSColor(white: dark ? 1 : 0,
      alpha: dark ? 0.12 : 0.08).cgColor
    CATransaction.commit()
    for button in [inspectorToggleButton, sidewaysButton, downButton, closeButton] {
      button.update(dark: dark, surface: .toolbar)
    }
    activityView.setActivity(activityView.isStreaming ? .streaming : nil, dark: dark)
    applyPageForeground()
  }

  private func applyPageForeground() {
    let dark = pageAppearance?.dark ?? fallbackDark
    favicon.updateAppearance(dark: dark)
    let foreground = pageAppearance?.foreground ?? NSColor(white: dark ? 0.82 : 0.24, alpha: 1)
    titleLabel.textColor = foreground
    moveIcon.contentTintColor = foreground
    if let paneFavicon {
      let image = paneFavicon.image(backgroundLuminance: pageAppearance?.luminance ?? (dark ? 0 : 1))
      if favicon.image !== image { favicon.image = image }
    }
    favicon.contentTintColor = favicon.image?.isTemplate == true ? foreground : nil
    for button in [inspectorToggleButton, sidewaysButton, downButton, closeButton] {
      button.contentTintColor = button.isEnabled ? foreground : foreground.withAlphaComponent(0.4)
    }
  }

  private func updateCloseActivity() {
    let revealsClose = closeButton.isPointerHovered || closeButton.isKeyboardFocused
    let showsActivity = activityView.isStreaming && !revealsClose
    activityView.isHidden = !showsActivity
    closeButton.image = showsActivity ? nil : Self.closeImage
  }

  override func layout() {
    super.layout()
    let geometry = RadiusNativeSplitTitleHeaderGeometry.layout(in: bounds, showsInspectorToggle: showsInspectorToggle)
    favicon.frame = geometry.favicon; favicon.isHidden = geometry.favicon.isEmpty
    moveIcon.frame = geometry.favicon; moveIcon.isHidden = geometry.favicon.isEmpty
    titleLabel.frame = geometry.title; titleLabel.isHidden = geometry.title.isEmpty
    inspectorToggleButton.frame = geometry.inspectorToggle
    sidewaysButton.frame = geometry.sideways; downButton.frame = geometry.down; closeButton.frame = geometry.close
    activityView.frame = geometry.close
    CATransaction.begin(); CATransaction.setDisableActions(true)
    titleHoverBackground.frame = titleDragRect
    titleHoverBackground.cornerRadius = min(
      RadiusNativeSplitTitleHeaderGeometry.titleCornerRadius, titleDragRect.height / 2)
    CATransaction.commit()
  }
  /// Capture the real header once, in pane coordinates. Reusing AppKit's own
  /// layout/drawing preserves favicon, truncation, baseline and backing scale
  /// across the live-to-compositor handoff; never rasterize on pointer ticks.
  func dragImage(in rect: CGRect, scale: CGFloat, includingActions: Bool = false) -> CGImage? {
    guard !rect.isEmpty, scale.isFinite, scale > 0 else { return nil }
    layoutSubtreeIfNeeded()
    // Resolve the hover crossfade to its intended appearance, not two
    // partially visible icons frozen halfway through an 80 ms transition.
    setTitleHovered(titleHovered, animated: false)
    displayIfNeeded()
    // The title travels with the retained page. Actions are projected separately
    // by makeDragActions(), so they remain anchored to the moving right edge.
    let capture = CGRect(x: rect.minX, y: rect.minY,
      width: includingActions ? rect.width : min(rect.width, max(1, titleDragRect.maxX - rect.minX)), height: rect.height)
    guard !capture.isEmpty else { return nil }
    guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil,
      pixelsWide: Int(ceil(capture.width * scale)), pixelsHigh: Int(ceil(capture.height * scale)),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
    bitmap.size = capture.size
    bitmap.bitmapData?.initialize(repeating: 0, count: bitmap.bytesPerRow * bitmap.pixelsHigh)
    cacheDisplay(in: capture, to: bitmap)
    return bitmap.cgImage
  }

  func makeDragActions() -> RadiusNativePaneDragActions {
    let buttons = [inspectorToggleButton, sidewaysButton, downButton, closeButton].filter { !$0.isHidden }
    return RadiusNativePaneDragActions(buttons: buttons, appearance: appearance)
  }

  override func resetCursorRects() {
    super.resetCursorRects()
    if onPaneDragPress != nil { addCursorRect(titleDragRect, cursor: .openHand) }
  }
  override func updateTrackingAreas() {
    if let titleTracking { removeTrackingArea(titleTracking) }
    titleTracking = nil
    let rect = titleDragRect.intersection(visibleRect)
    if onPaneDragPress != nil, !rect.isEmpty {
      let tracking = NSTrackingArea(rect: rect,
        options: [.mouseEnteredAndExited, .activeAlways, .enabledDuringMouseDrag], owner: self, userInfo: nil)
      addTrackingArea(tracking); titleTracking = tracking
    }
    super.updateTrackingAreas()
    setTitleHovered(window.map { !isHiddenOrHasHiddenAncestor && rect.contains(convert($0.mouseLocationOutsideOfEventStream, from: nil)) } ?? false)
  }
  override func mouseEntered(with event: NSEvent) { setTitleHovered(true) }
  override func mouseExited(with event: NSEvent) { setTitleHovered(false) }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if window == nil { setTitleHovered(false, animated: false) }
  }
  func setTitleHovered(_ hovered: Bool, animated: Bool = true) {
    titleHovered = hovered && onPaneDragPress != nil && !isHiddenOrHasHiddenAncestor
    for (candidate, target) in [(favicon.layer, titleHovered ? Float(0) : 1),
                                (moveIcon.layer, titleHovered ? Float(1) : 0),
                                (Optional(titleHoverBackground), titleHovered ? Float(1) : 0)] {
      guard let layer = candidate else { continue }
      let shouldAnimate = animated && window != nil && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
      if layer.opacity == target, shouldAnimate { continue }
      let previous = layer.presentation()?.opacity ?? layer.opacity
      layer.removeAnimation(forKey: "pane-title-hover")
      CATransaction.begin(); CATransaction.setDisableActions(true)
      layer.opacity = target
      CATransaction.commit()
      if shouldAnimate, previous != target {
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = previous; fade.toValue = target
        fade.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
        fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
        layer.add(fade, forKey: "pane-title-hover")
      }
    }
  }
  @objc private func activate(_ sender: NSButton) {
    guard window != nil, !isHiddenOrHasHiddenAncestor, sender.isEnabled else { return }
    if sender === inspectorToggleButton { onInspectorToggle?() }
    else if sender === sidewaysButton { onAction?(.sideways) }
    else if sender === downButton { onAction?(.down) }
    else if sender === closeButton { onAction?(.close) }
  }
  @discardableResult func perform(_ action: Action) -> Bool {
    let button = action == .sideways ? sidewaysButton : action == .down ? downButton : closeButton
    guard window != nil, !isHiddenOrHasHiddenAncestor, button.isEnabled else { return false }
    button.performClick(nil)
    return true
  }

  private static func decodeFavicon(_ value: String) -> NSImage? {
    guard value.utf8.count <= 1_500_000, value.lowercased().hasPrefix("data:image/"),
      let comma = value.firstIndex(of: ",") else { return nil }
    let payload = String(value[value.index(after: comma)...])
    let data = value[..<comma].lowercased().contains(";base64")
      ? Data(base64Encoded: payload) : payload.removingPercentEncoding?.data(using: .utf8)
    return data.flatMap(NSImage.init(data:))
  }
  private static let inspectorToggleImage: NSImage = {
    let image = NSImage(size: CGSize(width: 16, height: 16), flipped: true) { _ in
      let path = NSBezierPath()
      for centerY in [CGFloat(4.66), 11.34] {
        path.appendOval(in: CGRect(x: 1.89, y: centerY - 2, width: 4, height: 4))
        path.move(to: CGPoint(x: 8.66, y: centerY))
        path.line(to: CGPoint(x: 14, y: centerY))
      }
      path.lineWidth = 1.05
      path.lineCapStyle = .round
      NSColor.black.setStroke()
      path.stroke()
      return true
    }
    image.isTemplate = true
    return image
  }()
  private static let sidewaysImage = image(glyph: .addressSplit)
  private static let downImage = image(glyph: .addressSplit, rotate: true)
  private static let closeImage = image(glyph: .groupClose)
  // Short, separated arrowheads keep the four directions legible at 16pt.
  // Longer diagonals join at favicon scale and read as a diamond.
  private static let moveImage: NSImage = {
    let image = NSImage(size: CGSize(width: 16, height: 16), flipped: true) { _ in
      let path = NSBezierPath()
      let strokes: [[CGPoint]] = [
        [.init(x: 8, y: 1.75), .init(x: 8, y: 14.25)],
        [.init(x: 1.75, y: 8), .init(x: 14.25, y: 8)],
        [.init(x: 6.25, y: 3.5), .init(x: 8, y: 1.75), .init(x: 9.75, y: 3.5)],
        [.init(x: 6.25, y: 12.5), .init(x: 8, y: 14.25), .init(x: 9.75, y: 12.5)],
        [.init(x: 3.5, y: 6.25), .init(x: 1.75, y: 8), .init(x: 3.5, y: 9.75)],
        [.init(x: 12.5, y: 6.25), .init(x: 14.25, y: 8), .init(x: 12.5, y: 9.75)]
      ]
      for points in strokes {
        path.move(to: points[0]); for point in points.dropFirst() { path.line(to: point) }
      }
      path.lineWidth = 1.25; path.lineCapStyle = .round; path.lineJoinStyle = .round
      NSColor.black.setStroke(); path.stroke(); return true
    }
    image.isTemplate = true
    return image
  }()
  private static func image(glyph: RadiusNativeTabChromeGlyph, rotate: Bool = false) -> NSImage {
    let path = glyph.path()
    let image = NSImage(size: CGSize(width: 16, height: 16), flipped: true) { _ in
      guard let context = NSGraphicsContext.current?.cgContext else { return false }
      context.saveGState(); defer { context.restoreGState() }
      context.scaleBy(x: 16 / glyph.viewBox, y: 16 / glyph.viewBox)
      if rotate { context.translateBy(x: glyph.viewBox, y: 0); context.rotate(by: .pi / 2) }
      context.addPath(path); context.setStrokeColor(NSColor.black.cgColor)
      context.setLineWidth(1.75); context.setLineCap(.round); context.setLineJoin(.round); context.strokePath()
      return true
    }
    image.isTemplate = true
    return image
  }
}

/// Gesture-scoped, paint-only copies of the real controls. Reuse their artwork
/// and tint, but recompute the shared right-aligned grid as the pane resizes.
/// No hover, button targets, new views, or snapshots on pointer ticks.
final class RadiusNativePaneDragActions: NSView {
  let icons: [NSImageView]
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  init(buttons: [RadiusNativeSidebarActionButton], appearance: NSAppearance?) {
    icons = buttons.map { button in
      let icon = NSImageView()
      icon.image = button.image
      icon.imageScaling = button.imageScaling
      icon.contentTintColor = button.contentTintColor
      icon.setAccessibilityElement(false)
      return icon
    }
    super.init(frame: .zero)
    self.appearance = appearance
    wantsLayer = true
    layer?.masksToBounds = true
    layer?.zPosition = 9999
    setAccessibilityHidden(true)
    for (index, icon) in icons.enumerated() {
      icon.identifier = .init("radius.pane-drag-action.\(index)")
      addSubview(icon)
    }
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func present(pane: CGRect, in root: NSView) {
    CATransaction.begin(); CATransaction.setDisableActions(true)
    frame = RadiusNativeSplitTitleHeaderGeometry.frame(in: pane)
    isHidden = !frame.intersects(root.bounds)
    if superview !== root { root.addSubview(self, positioned: .above, relativeTo: nil) }
    let showsInspectorToggle = icons.count == 4
    let grid = RadiusNativeSplitTitleHeaderGeometry.layout(in: bounds, showsInspectorToggle: showsInspectorToggle)
    let frames = (showsInspectorToggle ? [grid.inspectorToggle] : []) + [grid.sideways, grid.down, grid.close]
    for (icon, frame) in zip(icons, frames) { icon.frame = frame }
    CATransaction.commit()
  }
}
