import AppKit
import CElectronNativeBrowser
import Foundation
import QuartzCore
import RadiusBrowserBridge
import RadiusPaneKit

typealias RadiusNativeIntentHandler = ([String: Any]) -> Void
typealias RadiusNativeGeometryHandler = (RadiusNativeBrowserGeometry) -> Void

enum RadiusNativeTabKeyboardInteraction {
  static func activates(keyCode: UInt16, charactersIgnoringModifiers: String?) -> Bool {
    keyCode == 36 || keyCode == 76 || charactersIgnoringModifiers == " "
  }
}

extension RadiusNativeRGBA {
  fileprivate var nsColor: NSColor {
    NSColor(
      srgbRed: CGFloat(red),
      green: CGFloat(green),
      blue: CGFloat(blue),
      alpha: CGFloat(alpha)
    )
  }
}

private func radiusImage(fromDataURI value: String) -> NSImage? {
  guard value.hasPrefix("data:"), let comma = value.firstIndex(of: ",") else { return nil }
  let metadata = value[value.startIndex..<comma]
  let payload = String(value[value.index(after: comma)...])
  let data: Data?
  if metadata.contains(";base64") {
    data = Data(base64Encoded: payload)
  } else {
    data = payload.removingPercentEncoding?.data(using: .utf8)
  }
  return data.flatMap(NSImage.init(data:))
}

private func radiusChromeTint(_ color: NSColor) -> RadiusNativeRGBA {
  guard let rgb = color.usingColorSpace(.sRGB) else { return .clear }
  return .init(red:Double(rgb.redComponent),green:Double(rgb.greenComponent),
    blue:Double(rgb.blueComponent),alpha:Double(rgb.alphaComponent))
}

private func radiusFallbackFaviconImage(
  _ style: RadiusNativeFaviconFallbackStyle
) -> NSImage {
  let side = CGFloat(style.containerSize)
  let dotSide = CGFloat(style.dotDiameter)
  let image = NSImage(size: CGSize(width: side, height: side), flipped: false) { rect in
    style.backgroundColor.nsColor.setFill()
    NSBezierPath(
      roundedRect: rect,
      xRadius: CGFloat(style.cornerRadius),
      yRadius: CGFloat(style.cornerRadius)
    ).fill()
    style.dotColor.nsColor.setFill()
    NSBezierPath(
      ovalIn: CGRect(
        x: (rect.width - dotSide) / 2,
        y: (rect.height - dotSide) / 2,
        width: dotSide,
        height: dotSide
      )
    ).fill()
    return true
  }
  image.isTemplate = false
  return image
}

/// Two bounded entries per row/segment. Failed decodes are cached too; hover,
/// selection and loading changes cannot repeatedly decode the same data URI.
@MainActor
final class RadiusNativeTabFaviconImageCache {
  private var source: String?
  private var decodedImage: NSImage?
  private var fallbackStyle: RadiusNativeFaviconFallbackStyle?
  private var fallback: NSImage?
  private(set) var debugDecodeCount = 0

  func image(fromDataURI value: String?) -> NSImage? {
    if value == source { return decodedImage }
    source = value
    decodedImage = value.flatMap {
      debugDecodeCount += 1
      return radiusImage(fromDataURI: $0)
    }
    return decodedImage
  }

  func fallbackImage(_ style: RadiusNativeFaviconFallbackStyle) -> NSImage {
    if fallbackStyle == style, let fallback { return fallback }
    let image = radiusFallbackFaviconImage(style)
    fallbackStyle = style
    fallback = image
    return image
  }
}

private final class RadiusNativeShellRootView: NSView {
  var onLayout: (() -> Void)?
  private var laidOutBounds: CGRect?

  override var isFlipped: Bool { true }

  override func isAccessibilityElement() -> Bool { true }
  override func accessibilityRole() -> NSAccessibility.Role? { .group }
  override func accessibilityLabel() -> String? { "Radius browser chrome" }
  override func accessibilityChildren() -> [Any]? { subviews.filter { !$0.isHidden } }

  override func hitTest(_ point: NSPoint) -> NSView? {
    let hit = super.hitTest(point)
    return hit === self ? nil : hit
  }

  override func layout() {
    super.layout()
    // Descendant layout invalidations do not require another full shell pass.
    guard laidOutBounds != bounds else { return }
    laidOutBounds = bounds
    onLayout?()
  }
}

private class RadiusNativeDecorativeView: NSView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

private final class RadiusNativeGroupDragOverlayView: RadiusNativeDecorativeView {
  override var isFlipped: Bool { true }
}

final class RadiusNativeSidebarResizeHandle: RadiusNativeInteractiveView {
  static let hitExpansion: CGFloat = 2

  static func hitFrame(sidebarWidth: CGFloat, height: CGFloat) -> CGRect {
    CGRect(x: sidebarWidth - 3, y: 0, width: 6, height: height)
      .insetBy(dx: -hitExpansion, dy: 0)
  }

  var sidebarOnRight = false {
    didSet { if sidebarOnRight != oldValue { needsLayout = true } }
  }
  var sidebarWidth: CGFloat = 220
  var minimumWidth: CGFloat = 180
  var maximumWidth: CGFloat = 360
  weak var navigation: RadiusNativeNavigationControlsView?
  var onResize: ((CGFloat) -> Void)?
  var onResizeEnded: (() -> Void)?
  private var dragStartX: CGFloat = 0
  private var dragStartWidth: CGFloat = 220
  private let indicator = CALayer()
  private var trackingAreaRef: NSTrackingArea?
  private var hovered = false
  private var dragging = false

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    indicator.cornerRadius = 1.5
    indicator.opacity = 0
    layer?.addSublayer(indicator)
    setAccessibilityRole(.splitter)
    setAccessibilityLabel("Resize tabs sidebar")
    setAccessibilityOrientation(.vertical)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layout() {
    super.layout()
    // Only opacity animates: the grip must follow live resize geometry exactly.
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let paintBounds = bounds.insetBy(dx: Self.hitExpansion, dy: 0)
    let width = min(3, max(0, paintBounds.width))
    let verticalInset = RadiusNativeBrowserGeometryEngine.outerInset + 10
    // Exclude hit padding from paint so the bar never moves or grows with its target.
    let x = sidebarOnRight ? paintBounds.midX - width / 2 : paintBounds.maxX - width
    indicator.frame = CGRect(x: x, y: bounds.minY + verticalInset,
      width: width, height: max(0, bounds.height - verticalInset * 2))
    CATransaction.commit()
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let trackingAreaRef { removeTrackingArea(trackingAreaRef) }
    let tracking = NSTrackingArea(rect: bounds,
      options: [.activeInKeyWindow, .mouseEnteredAndExited, .inVisibleRect, .enabledDuringMouseDrag],
      owner: self, userInfo: nil)
    addTrackingArea(tracking)
    trackingAreaRef = tracking
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let hit = super.hitTest(point) else { return nil }
    // The resize target straddles the sidebar edge, including the last few
    // points of the toolbar. Give the visible button its entire target.
    if let navigation, let parent = navigation.superview,
      navigation.hitTest(parent.convert(point, from: superview)) != nil { return nil }
    return hit
  }

  override func mouseEntered(with event: NSEvent) {
    hovered = true
    updateIndicator()
  }

  override func mouseExited(with event: NSEvent) {
    hovered = false
    updateIndicator()
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if window == nil {
      hovered = false
      dragging = false
      updateIndicator(animated: false)
    }
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    updateIndicator(animated: false)
  }

  private func updateIndicator(animated: Bool = true) {
    let opacity: Float = dragging ? 1 : hovered ? 0.55 : 0
    let previous = indicator.presentation()?.opacity ?? indicator.opacity
    indicator.removeAnimation(forKey: "sidebar-resize-opacity")
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    effectiveAppearance.performAsCurrentDrawingAppearance {
      indicator.backgroundColor = NSColor.labelColor.cgColor
    }
    indicator.opacity = opacity
    CATransaction.commit()
    if animated, previous != opacity, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      let fade = CABasicAnimation(keyPath: "opacity")
      fade.fromValue = previous
      fade.toValue = opacity
      fade.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
      indicator.add(fade, forKey: "sidebar-resize-opacity")
    }
  }

  override func resetCursorRects() {
    addCursorRect(bounds, cursor: .resizeLeftRight)
  }

  override func mouseDown(with event: NSEvent) {
    dragStartX = event.locationInWindow.x
    dragStartWidth = sidebarWidth
    dragging = true
    updateIndicator()
  }

  override func mouseDragged(with event: NSEvent) {
    let delta = event.locationInWindow.x - dragStartX
    let width = min(maximumWidth, max(minimumWidth, dragStartWidth + (sidebarOnRight ? -delta : delta)))
    if width != sidebarWidth { onResize?(width) }
  }

  override func mouseUp(with event: NSEvent) {
    dragging = false
    hovered = bounds.contains(convert(event.locationInWindow, from: nil))
    updateIndicator()
    if sidebarWidth != dragStartWidth { onResizeEnded?() }
  }
}

/// Keep AppKit's full-width toggle hit target, but place the disclosure beside
/// its measured title instead of at the trailing edge of the sidebar.
final class RadiusNativeProjectsToggleCell: NSButtonCell {
  func disclosureFrame(_ proposed: CGRect, in bounds: CGRect) -> CGRect {
    let titleFrame = titleRect(forBounds: bounds)
    let titleWidth = min(titleFrame.width, ceil(attributedTitle.size().width))
    var frame = proposed
    frame.origin.x = min(bounds.maxX - frame.width, titleFrame.minX + titleWidth + 4)
    return frame
  }

  override func drawImage(_ image: NSImage, withFrame frame: NSRect, in controlView: NSView) {
    super.drawImage(image, withFrame: disclosureFrame(frame, in: controlView.bounds), in: controlView)
  }
}

private final class RadiusNativeProjectsToggleButton: NSButton {
  var onKeyboardFocusChanged: (() -> Void)?
  private(set) var hasKeyboardFocus = false {
    didSet {
      if hasKeyboardFocus != oldValue { onKeyboardFocusChanged?() }
    }
  }

  override func becomeFirstResponder() -> Bool {
    let accepted = super.becomeFirstResponder()
    if accepted { hasKeyboardFocus = NSApp.currentEvent?.type != .leftMouseDown }
    return accepted
  }

  override func resignFirstResponder() -> Bool {
    let accepted = super.resignFirstResponder()
    if accepted { hasKeyboardFocus = false }
    return accepted
  }

  override func mouseDown(with event: NSEvent) {
    hasKeyboardFocus = false
    super.mouseDown(with: event)
  }

  override func keyDown(with event: NSEvent) {
    hasKeyboardFocus = true
    super.keyDown(with: event)
  }
}

private final class RadiusNativeProjectsHeaderView: NSView, RadiusNativeSidebarPointerTarget {
  var alwaysShowsDisclosure = false { didSet { updatePresentation() } }
  var collapsed = false { didSet { updatePresentation() } }
  var addingProject = false { didSet { updatePresentation() } }
  var dark = false { didSet { updatePresentation() } }
  var visualStyle = RadiusNativeTabAppearance.radiusDefaults {
    didSet { updatePresentation() }
  }
  var onToggle: (() -> Void)?
  var onAdd: (() -> Void)?

  private let toggleButton = RadiusNativeProjectsToggleButton()
  private let addButton = NSButton()
  private let spinner = NSProgressIndicator()
  private var trackingAreaRef: NSTrackingArea?
  private var hovered = false { didSet { RadiusNativeSidebarPointer.record(self, hovered: hovered) } }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    toggleButton.cell = RadiusNativeProjectsToggleCell(textCell: "")
    toggleButton.isBordered = false
    toggleButton.alignment = .left
    toggleButton.imagePosition = .imageTrailing
    toggleButton.font = .systemFont(ofSize: 13)
    toggleButton.target = self
    toggleButton.action = #selector(togglePressed)
    toggleButton.onKeyboardFocusChanged = { [weak self] in self?.updatePresentation() }
    toggleButton.setAccessibilityIdentifier("radius.native-shell.projects-toggle")
    addSubview(toggleButton)

    addButton.isBordered = false
    addButton.imagePosition = .imageOnly
    addButton.image = NSImage(
      systemSymbolName: "plus.circle",
      accessibilityDescription: "Add project"
    )
    addButton.target = self
    addButton.action = #selector(addPressed)
    RadiusNativeTooltip.install(on: addButton, title: "Add project")
    addButton.setAccessibilityLabel("Add project")
    addButton.setAccessibilityIdentifier("radius.native-shell.add-project")
    addSubview(addButton)

    spinner.style = .spinning
    spinner.controlSize = .small
    spinner.isDisplayedWhenStopped = false
    addSubview(spinner)
    setAccessibilityElement(false)
    updatePresentation()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }

  func reconcileSidebarPointerHover(at point: NSPoint?) {
    let next = RadiusNativeSidebarPointer.contains(point, in: self)
    guard hovered != next else { return }
    hovered = next
    updatePresentation()
  }

  override func updateTrackingAreas() {
    if let trackingAreaRef { removeTrackingArea(trackingAreaRef) }
    let area = NSTrackingArea(
      rect: RadiusNativeSidebarPointer.hoverRect(for: self),
      options: [.mouseEnteredAndExited, .activeAlways, .enabledDuringMouseDrag],
      owner: self,
      userInfo: nil
    )
    addTrackingArea(area)
    trackingAreaRef = area
    super.updateTrackingAreas()
    reconcileSidebarPointerHover(at: window?.mouseLocationOutsideOfEventStream)
  }

  override func mouseEntered(with event: NSEvent) {
    hovered = !RadiusNativeSidebarPointer.hoverRect(for: self).isEmpty
    updatePresentation()
  }

  override func mouseExited(with event: NSEvent) {
    hovered = false
    updatePresentation()
  }

  override func layout() {
    super.layout()
    toggleButton.frame = CGRect(
      x: 6, y: 0, width: max(0, bounds.width - 43), height: bounds.height)
    addButton.frame = CGRect(x: bounds.width - 29, y: 4, width: 22, height: 22)
    spinner.frame = CGRect(x: bounds.width - 25, y: 8, width: 14, height: 14)
  }

  @objc private func togglePressed() { onToggle?() }
  @objc private func addPressed() { if !addingProject { onAdd?() } }

  private func updatePresentation() {
    toggleButton.title = "Projects"
    toggleButton.font = .systemFont(ofSize: CGFloat(visualStyle.headerFontSize), weight: .regular)
    toggleButton.contentTintColor = visualStyle.secondaryText(dark: dark).nsColor
    toggleButton.image =
      hovered || toggleButton.hasKeyboardFocus || alwaysShowsDisclosure
      ? NSImage(
        systemSymbolName: collapsed ? "chevron.right" : "chevron.down",
        accessibilityDescription: collapsed ? "Expand projects" : "Collapse projects"
      )
      : nil
    toggleButton.setAccessibilityLabel(collapsed ? "Expand projects" : "Collapse projects")
    addButton.contentTintColor = visualStyle.secondaryText(dark: dark).nsColor
    addButton.isHidden = addingProject
    addButton.isEnabled = !addingProject
    spinner.isHidden = !addingProject
    if addingProject { spinner.startAnimation(nil) } else { spinner.stopAnimation(nil) }
  }
}

private final class RadiusNativeSidebarChromeRowView: RadiusNativeInteractiveView, RadiusNativeSidebarPointerTarget {
  var item: RadiusSidebarChromeItem {
    didSet {
      if item.id != oldValue.id || item.kind != oldValue.kind {
        hovered = false
      }
      if item != oldValue { updatePresentation() }
    }
  }
  var dark = false { didSet { if dark != oldValue { updatePresentation() } } }
  var paletteActive = false { didSet { if paletteActive != oldValue { updatePresentation() } } }
  var addingProject = false { didSet { if addingProject != oldValue { updatePresentation() } } }
  var reducedMotion = false { didSet { if reducedMotion != oldValue { updatePresentation() } } }
  var visualStyle = RadiusNativeTabAppearance.radiusDefaults {
    didSet { if visualStyle != oldValue { updatePresentation() } }
  }
  var onPrimary: ((RadiusSidebarChromeItem) -> Void)?
  var onSecondary: ((RadiusSidebarChromeItem) -> Void)?

  private let backgroundView = RadiusNativeDecorativeView()
  private var paletteSelectionSurface: RadiusNativeTabSelectionSurface?
  private let iconView = NSImageView()
  private let titleLabel = RadiusNativeTabLabel()
  private let actionButton: RadiusNativeSidebarActionButton
  private var projectButton: RadiusNativeAddProjectButton?
  private let boundaryView = RadiusNativeDecorativeView()
  private var trackingAreaRef: NSTrackingArea?
  private var hovered = false { didSet { RadiusNativeSidebarPointer.record(self, hovered: hovered) } }
  private var spaceInputEnabled = true


  private var pointerHoverRect: CGRect {
    guard spaceInputEnabled, !isHiddenOrHasHiddenAncestor else { return .zero }
    let rect = RadiusNativeSidebarPointer.hoverRect(for: self)
    return rect.isEmpty ? .zero : rect
  }

  func reconcileSidebarPointerHover(at point: NSPoint?) {
    let next = point.map { pointerHoverRect.contains(convert($0, from: nil)) } ?? false
    guard hovered != next else { return }
    hovered = next
    updatePresentation(animated: true)
  }

  func setSpaceInputEnabled(_ enabled: Bool) {
    guard spaceInputEnabled != enabled else { return }
    spaceInputEnabled = enabled
    actionButton.pointerHoverEnabled = enabled
    projectButton?.pointerHoverEnabled = enabled
    // Retained pages do not leave their window while swiping. Clear at the
    // ownership boundary, then restore only the actual settled pointer.
    hovered = window.map { pointerHoverRect.contains(convert($0.mouseLocationOutsideOfEventStream, from: nil)) } ?? false
    updatePresentation()
    updateTrackingAreas()
  }

  init(item: RadiusSidebarChromeItem) {
    self.item = item
    switch item.kind {
    case .tabsHeader: actionButton = RadiusNativePaddedSidebarActionButton()
    default: actionButton = RadiusNativeSidebarActionButton()
    }
    super.init(frame: item.frame)
    wantsLayer = true
    backgroundView.wantsLayer = true
    boundaryView.wantsLayer = true
    addSubview(backgroundView)
    addSubview(boundaryView)
    iconView.imageScaling = .scaleProportionallyDown
    addSubview(iconView)
    titleLabel.lineBreakMode = .byClipping
    addSubview(titleLabel)
    actionButton.isBordered = false
    actionButton.target = self
    actionButton.action = #selector(secondaryPressed)
    addSubview(actionButton)
    if item.kind == .projectsEmpty {
      let button = RadiusNativeAddProjectButton()
      button.target = self
      button.action = #selector(addProjectPressed)
      addSubview(button)
      projectButton = button
    }
    updatePresentation()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }
  override func accessibilityPerformPress() -> Bool {
    guard item.kind == .newTab else { return false }
    onPrimary?(item)
    return true
  }

  override func updateTrackingAreas() {
    if let trackingAreaRef { removeTrackingArea(trackingAreaRef) }
    let area = NSTrackingArea(
      rect: pointerHoverRect,
      options: [.mouseEnteredAndExited, .activeAlways],
      owner: self,
      userInfo: nil
    )
    addTrackingArea(area)
    trackingAreaRef = area
    super.updateTrackingAreas()
    // Layout can move a header under a stationary pointer without a fresh
    // enter event. Pointer feedback must not require activating the window.
    let next = window.map {
      pointerHoverRect.contains(convert($0.mouseLocationOutsideOfEventStream, from: nil))
    } ?? false
    if hovered != next { hovered = next; updatePresentation() }
  }

  override func mouseEntered(with event: NSEvent) {
    hovered = pointerHoverRect.contains(convert(event.locationInWindow, from: nil))
    updatePresentation(animated: true)
  }

  override func mouseExited(with event: NSEvent) {
    hovered = false
    updatePresentation(animated: true)
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    hovered = false
    updatePresentation()
    super.viewWillMove(toWindow: newWindow)
  }

  override func viewDidHide() {
    super.viewDidHide()
    hovered = false
    updatePresentation()
  }

  override func mouseUp(with event: NSEvent) {
    guard item.kind == .newTab else { return }
    onPrimary?(item)
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    // AppKit passes `point` in the receiver's superview coordinates. Convert
    // before testing `bounds`; treating it as local made every row whose frame
    // origin was non-zero reject real window-dispatched pointer events.
    let localPoint = superview.map { convert(point, from: $0) } ?? point
    guard bounds.contains(localPoint), !isHidden else { return nil }
    if let projectButton, !projectButton.isHidden { return projectButton }
    if !actionButton.isHidden {
      let actionPoint = actionButton.convert(localPoint, from: self)
      if actionButton.bounds.contains(actionPoint) { return actionButton }
    }
    if item.kind == .newTab { return self }
    return nil
  }

  override func layout() {
    super.layout()
    backgroundView.frame = bounds
    paletteSelectionSurface?.frame = bounds
    boundaryView.frame = CGRect(x: 0, y: 4, width: bounds.width, height: 1)
    switch item.kind {
    case .projectsEmpty:
      projectButton?.frame = bounds
    case .projectsBoundary:
      break
    case .tabsHeader:
      titleLabel.frame = CGRect(
        x: 6, y: 0, width: max(0, bounds.width - 72), height: bounds.height)
      let clearWidth = 57 + actionButton.leadingContentInset
      actionButton.frame = CGRect(x: max(0, bounds.width - 9 - clearWidth), y: 4,
        width: clearWidth + actionButton.trailingContentInset, height: 22)
    case .newTab:
      let geometry = RadiusTabChromeLayoutEngine.layout(
        bounds: bounds,
        variant: .normal,
        appearance: visualStyle
      )
      iconView.frame = geometry.iconFrame
      titleLabel.frame = geometry.titleFrame
    }
  }

  @objc private func secondaryPressed() {
    guard item.enabled else { return }
    onSecondary?(item)
  }

  @objc private func addProjectPressed() {
    guard item.enabled, !addingProject else { return }
    onPrimary?(item)
  }

  private func updatePresentation(animated: Bool = false) {
    let cornerRadius = CGFloat(RadiusNativeTabMetrics.radiusDefaults.rowCornerRadius)
    backgroundView.layer?.cornerRadius = cornerRadius
    if item.kind == .newTab && paletteSelectionSurface == nil {
      // Reuse selected-tab glass, including accessibility adaptation. Allocate
      // it only for New Tab, not for every section/header in the sidebar.
      let surface = RadiusNativeTabSelectionSurface(frame: bounds)
      addSubview(surface, positioned: .above, relativeTo: backgroundView)
      paletteSelectionSurface = surface
    }
    paletteSelectionSurface?.configure(selected: item.kind == .newTab && paletteActive,
      dark: dark, cornerRadius: cornerRadius, appearance: visualStyle, style: .selectedTab)
    // The palette owns the glass surface; pointer hover stays transient.
    // This is button presentation, never a change to the selected browser tab.
    let surface: NSColor = item.kind != .newTab || paletteActive ? .clear
      : hovered ? visualStyle.hoverSurface(dark: dark).nsColor : .clear
    backgroundView.layer?.backgroundColor = surface.cgColor
    boundaryView.isHidden = item.kind != .projectsBoundary
    boundaryView.layer?.backgroundColor =
      NSColor.labelColor.withAlphaComponent(dark ? 0.16 : 0.10).cgColor
    iconView.isHidden = item.kind != .newTab
    titleLabel.isHidden = item.kind == .projectsBoundary || item.kind == .projectsEmpty
    projectButton?.isEnabled = item.enabled && !addingProject
    projectButton?.interactionReducedMotion = reducedMotion
    projectButton?.update(dark: dark, surface: .placeholder)
    actionButton.isHidden = item.kind != .tabsHeader
    actionButton.isEnabled = item.enabled
    actionButton.update(dark: dark)
    titleLabel.stringValue = item.title
    switch item.kind {
    case .projectsEmpty:
      setAccessibilityElement(false)
    case .projectsBoundary:
      setAccessibilityElement(false)
    case .tabsHeader:
      titleLabel.font = .systemFont(ofSize: CGFloat(visualStyle.headerFontSize), weight: .regular)
      titleLabel.textColor = visualStyle.secondaryText(dark: dark).nsColor
      actionButton.title = "Clear"
      actionButton.image = NSImage(systemSymbolName: "arrow.down", accessibilityDescription: nil)
      actionButton.imagePosition = .imageLeading
      // Match the extra 1pt arrow inset with trailing breathing room. Extend
      // only the background/hit rectangle, keeping both glyphs in place.
      actionButton.leadingContentInset = 2.5
      actionButton.trailingContentInset = 1
      actionButton.font = .systemFont(ofSize: CGFloat(visualStyle.headerFontSize), weight: .regular)
      let secondary = visualStyle.secondaryText(dark: dark)
      actionButton.contentTintColor = secondary.nsColor.withAlphaComponent(
        CGFloat(secondary.alpha) * CGFloat(item.enabled ? 1 : 0.45)
      )
      actionButton.setAccessibilityLabel("Clear tabs")
      actionButton.setAccessibilityIdentifier("radius.native-shell.clear-tabs")
      setAccessibilityElement(false)
    case .newTab:
      titleLabel.font = .systemFont(ofSize: CGFloat(visualStyle.tabTitleFontSize), weight: .regular)
      titleLabel.textColor =
        hovered
        ? visualStyle.secondaryText(dark: dark).nsColor
        : visualStyle.mutedText(dark: dark).nsColor
      iconView.image = NSImage(systemSymbolName: "plus", accessibilityDescription: nil)
      iconView.contentTintColor =
        hovered
        ? visualStyle.secondaryText(dark: dark).nsColor
        : visualStyle.mutedText(dark: dark).nsColor
      setAccessibilityElement(true)
      setAccessibilityRole(.button)
      setAccessibilityLabel("New tab")
      setAccessibilityIdentifier("radius.native-shell.new-tab")
    }
    needsLayout = true
  }
}

private final class RadiusNativeSplitSegmentView: RadiusNativeInteractiveView, RadiusNativeTabHoverCardProviding {
  private let chatIndicatorsView = RadiusNativeChatIndicatorsView()
  var shortcutNumber: Int? { didSet { if shortcutNumber != oldValue { updatePresentation() } } }
  private(set) var segment: RadiusTabSegmentPresentation
  var segmentIndex = 0 { didSet { if segmentIndex != oldValue { needsLayout = true } } }
  private var dark = false
  private var rowHovered = false
  private var reducedMotion = false
  private var visualStyle = RadiusNativeTabAppearance.radiusDefaults
  private(set) var debugPresentationUpdateCount = 0
  private var lastAccessibilityTitle: String?
  private var lastAccessibilityChildIDs: [ObjectIdentifier]?

  func applyPresentation(segment: RadiusTabSegmentPresentation, dark: Bool,
                         rowHovered: Bool, reducedMotion: Bool, visualStyle: RadiusNativeTabAppearance) {
    guard self.segment != segment || self.dark != dark || self.rowHovered != rowHovered
      || self.reducedMotion != reducedMotion || self.visualStyle != visualStyle else { return }
    self.segment = segment
    self.dark = dark
    self.rowHovered = rowHovered
    self.reducedMotion = reducedMotion
    self.visualStyle = visualStyle
    updatePresentation()
  }
  var onActivate: ((RadiusTabSegmentPresentation) -> Void)?
  var onPress: (() -> Void)?
  var onClose: ((RadiusTabSegmentPresentation) -> Void)?
  var onCommand: ((RadiusTabSegmentPresentation, String) -> Void)?
  var onContextMenu: ((RadiusTabSegmentPresentation, NSView, NSPoint) -> Void)?
  var onHover: ((RadiusTabSegmentPresentation, NSView, Bool) -> Void)?
  var onPointerHoverChanged: (() -> Void)?
  var onBeginDrag: ((RadiusTabSegmentPresentation, RadiusNativeSplitSegmentView, NSPoint) -> Void)?
  var onDrag: ((RadiusTabSegmentPresentation, RadiusNativeSplitSegmentView, NSPoint) -> Void)?
  var onEndDrag: ((RadiusTabSegmentPresentation, RadiusNativeSplitSegmentView, NSPoint) -> Void)?
  var onCancelDrag: (() -> Void)?

  private let iconView = RadiusNativeTabFaviconView()
  private let faviconImages = RadiusNativeTabFaviconImageCache()
  let titleLabel = RadiusNativeInlineTabTitle()
  private var closeButton: RadiusNativeTabChromeButton?
  private var activityView: RadiusNativeChatActivityView?
  private var shortcutHintView: RadiusNativeTabShortcutHintView?
  private var statusView: RadiusNativeTabAudioButton?
  private var trackingAreaRef: NSTrackingArea?
  private var hovered = false
  private var pointerGesture = RadiusPointerDragGesture(
    activationDistance: RadiusTabInteractionPolicy.radius.normalActivationDistance,
    activationAxis: .twoDimensional
  )

  init(segment: RadiusTabSegmentPresentation) {
    self.segment = segment
    super.init(frame: .zero)
    addSubview(chatIndicatorsView)
    chatIndicatorsView.onOpen = { [weak self] in
      guard let self else { return }; self.onCommand?(self.segment, "open-chat-inspector")
    }
    wantsLayer = true
    layer?.cornerRadius = 6
    layer?.masksToBounds = true

    iconView.imageScaling = .scaleProportionallyDown
    addSubview(iconView)

    titleLabel.lineBreakMode = .byClipping
    titleLabel.lineBreakMode = .byTruncatingTail
    addSubview(titleLabel)
    titleLabel.onEditingChanged = { [weak self] in self?.updatePresentation() }

    setAccessibilityElement(true)
    setAccessibilityRole(.button)
    updatePresentation()
  }

  private func ensureCloseButton() -> RadiusNativeTabChromeButton {
    if let closeButton { return closeButton }
    let button = RadiusNativeTabChromeButton()
    RadiusNativeTooltip.install(on: button, title: "Close Tab")
    button.target = self
    button.action = #selector(closePressed)
    button.onHoverChanged = { [weak self] _ in self?.updateClosePresentation() }
    button.onFocusChanged = { [weak self] in self?.updateClosePresentation() }
    addSubview(button)
    closeButton = button
    if !bounds.isEmpty { layout() } else { needsLayout = true }
    return button
  }

  private func ensureActivityView() -> RadiusNativeChatActivityView {
    if let activityView { return activityView }
    let view = RadiusNativeChatActivityView()
    addSubview(view)
    activityView = view
    if !bounds.isEmpty { layout() } else { needsLayout = true }
    return view
  }

  private func ensureShortcutHintView() -> RadiusNativeTabShortcutHintView {
    if let shortcutHintView { return shortcutHintView }
    let view = RadiusNativeTabShortcutHintView(frame: .zero)
    addSubview(view)
    shortcutHintView = view
    needsLayout = true
    return view
  }

  private func ensureStatusView() -> RadiusNativeTabAudioButton {
    if let statusView { return statusView }
    let view = RadiusNativeTabAudioButton()
    view.onPress = { [weak self] in
      guard let self else { return }
      self.onCommand?(self.segment, self.segment.muted ? "unmute" : "mute")
    }
    view.onVisibilityProgressChanged = { [weak self] in self?.needsLayout = true }
    addSubview(view)
    statusView = view
    if !bounds.isEmpty { layout() } else { needsLayout = true }
    return view
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? {
    let localPoint = superview.map { convert(point, from: $0) } ?? point
    guard bounds.contains(localPoint), !isHidden else { return nil }
    if !chatIndicatorsView.isHidden, chatIndicatorsView.frame.contains(localPoint) { return chatIndicatorsView }
    if titleLabel.isEditing, let hit = titleLabel.hitTest(localPoint) { return hit }
    if let statusView, !statusView.isHidden, statusView.frame.contains(localPoint) { return statusView }
    if let closeButton, closeButton.alphaValue > 0.01 {
      let closePoint = closeButton.convert(localPoint, from: self)
      if closeButton.bounds.contains(closePoint) { return closeButton }
    }
    return self
  }
  override func accessibilityLabel() -> String? { segment.title }
  override func isAccessibilityElement() -> Bool { !titleLabel.isEditing }
  override func accessibilityChildren() -> [Any]? {
    titleLabel.isEditing ? [titleLabel.renameField] : [statusView, chatIndicatorsView].compactMap { $0 }.filter { !$0.isHidden }
  }
  override func accessibilityValue() -> Any? { segment.active ? "Selected" : nil }
  override func isAccessibilitySelected() -> Bool { segment.active }
  override func accessibilityPerformPress() -> Bool {
    onActivate?(segment)
    return true
  }
  override func accessibilityPerformDelete() -> Bool {
    onClose?(segment)
    return true
  }
  override func accessibilityPerformShowMenu() -> Bool {
    onContextMenu?(segment, self, CGPoint(x: bounds.midX, y: bounds.midY))
    return true
  }

  override func updateTrackingAreas() {
    if let trackingAreaRef { removeTrackingArea(trackingAreaRef) }
    let hoverRect = bounds.intersection(visibleRect)
    let area = NSTrackingArea(
      rect: hoverRect.isEmpty ? .zero : hoverRect,
      options: [.mouseEnteredAndExited, .activeInKeyWindow],
      owner: self,
      userInfo: nil
    )
    addTrackingArea(area)
    trackingAreaRef = area
    super.updateTrackingAreas()
  }

  override func mouseEntered(with event: NSEvent) {
    if let onPointerHoverChanged { onPointerHoverChanged() }
    else { setPointerHovered(true) }
  }

  override func mouseExited(with event: NSEvent) {
    if let onPointerHoverChanged { onPointerHoverChanged() }
    else { setPointerHovered(false) }
  }

  func setPointerHovered(_ next: Bool) {
    guard hovered != next else { return }
    hovered = next
    updatePresentation()
    onHover?(segment, self, next)
  }

  override func mouseDown(with event: NSEvent) {
    onPress?()
    window?.makeFirstResponder(self)
    // A press may become a drag. Preserve the focused pane until click release.
    pointerGesture = RadiusPointerDragGesture(
      activationDistance: RadiusTabInteractionPolicy.radius.normalActivationDistance,
      activationAxis: .twoDimensional
    )
    pointerGesture.begin(at: event.locationInWindow)
  }

  override func mouseDragged(with event: NSEvent) {
    let point = event.locationInWindow
    switch pointerGesture.update(to: point) {
    case .none:
      break
    case .began(let origin, let location):
      onBeginDrag?(segment, self, origin)
      onDrag?(segment, self, location)
    case .changed(let location):
      onDrag?(segment, self, location)
    }
  }

  override func mouseUp(with event: NSEvent) {
    let point = event.locationInWindow
    switch pointerGesture.end(at: point) {
    case .drag(_, let location):
      onEndDrag?(segment, self, location)
    case .click:
      if event.clickCount == 2 {
        onCommand?(segment, "rename-tab")
      } else {
        onActivate?(segment)
      }
    case .cancelled:
      break
    }
    pointerGesture.reset()
  }

  override func keyDown(with event: NSEvent) {
    if event.keyCode == 53, pointerGesture.phase == .dragging {
      cancelActiveDrag()
      onCancelDrag?()
      return
    }
    if RadiusNativeTabKeyboardInteraction.activates(
      keyCode: event.keyCode,
      charactersIgnoringModifiers: event.charactersIgnoringModifiers
    ) {
      onActivate?(segment)
      return
    }
    super.keyDown(with: event)
  }

  func cancelActiveDrag() {
    pointerGesture.cancel()
  }

  override func rightMouseDown(with event: NSEvent) {
    // menu(for:) requests an asynchronous owner menu and intentionally returns
    // nil. Consume the event here so AppKit cannot offer it to a parent too.
    _ = menu(for: event)
  }

  override func menu(for event: NSEvent) -> NSMenu? {
    pointerGesture.cancel()
    onContextMenu?(
      segment,
      self,
      convert(event.locationInWindow, from: nil)
    )
    return nil
  }

  override func layout() {
    super.layout()
    let geometry = RadiusTabChromeLayoutEngine.splitSegmentContent(
      bounds: bounds,
      index: segmentIndex,
      statusVisible: !titleLabel.isEditing && (segment.audible || segment.muted),
      statusProgress: statusView?.visibilityProgress ?? 0,
      appearance: visualStyle
    )
    iconView.frame = geometry.iconFrame
    titleLabel.frame = geometry.titleFrame
    if let statusView { statusView.frame = geometry.statusFrame }
    if let closeButton { closeButton.frame = geometry.closeFrame }
    if let activityView { activityView.frame = geometry.closeFrame }
    shortcutHintView?.layoutBadge(anchor: geometry.closeFrame)
    titleLabel.frame = shortcutHintView?.titleFrameAvoidingBadge(geometry.titleFrame) ?? geometry.titleFrame
    titleLabel.frame = chatIndicatorsView.layoutBadge(title: titleLabel.frame, trailingLimit: geometry.closeFrame.minX - 4)
  }

  @objc private func closePressed() {
    onClose?(segment)
  }

  private func updatePresentation() {
    debugPresentationUpdateCount += 1
    defer {
      if let previous = lastAccessibilityTitle, previous != segment.title {
        NSAccessibility.post(element: self, notification: .titleChanged)
      }
      lastAccessibilityTitle = segment.title
      let childIDs = (accessibilityChildren() as? [NSView] ?? []).map(ObjectIdentifier.init)
      if let previous = lastAccessibilityChildIDs, previous != childIDs {
        NSAccessibility.post(element: self, notification: .layoutChanged)
      }
      lastAccessibilityChildIDs = childIDs
    }
    titleLabel.stringValue = segment.title
    chatIndicatorsView.apply(titleLabel.isEditing ? nil : segment.chatIndicators)
    titleLabel.font = .systemFont(ofSize: CGFloat(visualStyle.tabTitleFontSize), weight: .regular)
    titleLabel.textColor =
      segment.active
      ? visualStyle.activeText(dark: dark).nsColor
      : visualStyle.inactiveText(dark: dark).nsColor
    setAccessibilityLabel(segment.title)
    setAccessibilityValue(segment.active ? "Selected" : nil)
    setAccessibilityIdentifier("radius.native-shell.tab.\(segment.tabId)")

    let favicon = faviconImages.image(fromDataURI: segment.favicons.first)
    if let favicon {
      iconView.image = favicon
      iconView.contentTintColor = nil
    } else {
      iconView.image = faviconImages.fallbackImage(
        RadiusNativeFaviconFallbackResolver.resolve(
          active: segment.active,
          dark: dark,
          containerSize: 16,
          appearance: visualStyle
        ))
      iconView.contentTintColor = nil
    }

    iconView.setLoading(segment.loading, hasFavicon: favicon != nil,
      dark: dark, reducedMotion: reducedMotion)

    let wantsAudio = !titleLabel.isEditing && (segment.audible || segment.muted)
    if wantsAudio || statusView != nil {
      let status = ensureStatusView()
      status.update(muted: segment.muted, tabId: segment.tabId)
      status.configure(kind: .closeSplit, active: segment.active, dark: dark, profileTint: .clear,
        reducedMotion: reducedMotion, appearance: visualStyle)
      status.setPresented(wantsAudio, animated: !titleLabel.isEditing)
    }
    let nextShortcutNumber = titleLabel.isEditing ? nil : shortcutNumber
    if nextShortcutNumber != nil || shortcutHintView != nil {
      let hint = ensureShortcutHintView()
      hint.number = nextShortcutNumber
      if nextShortcutNumber != nil {
        hint.font = .systemFont(ofSize: CGFloat(visualStyle.tabTitleFontSize), weight: .regular)
        hint.dark = dark
        hint.textColor = visualStyle.secondaryText(dark: dark).nsColor
      }
    }
    let hintHidden = shortcutHintView?.isHidden ?? true
    let showsActivity = hintHidden && !titleLabel.isEditing && segment.faviconStatus == .streaming
    if showsActivity || activityView != nil {
      ensureActivityView().setActivity(showsActivity ? .streaming : nil, dark: dark, reducedMotion: reducedMotion)
    }
    updateClosePresentation()
    layer?.backgroundColor = NSColor.clear.cgColor
    needsLayout = true
  }

  private func updateClosePresentation() {
    let hintHidden = shortcutHintView?.isHidden ?? true
    let streaming = activityView?.isStreaming == true
    let revealsClose = closeButton?.isPointerHovered == true || closeButton?.isKeyboardFocused == true
    // Child hover can clear after its parent has already repainted.
    let closeVisible = hintHidden && !titleLabel.isEditing
      && (streaming || hovered || rowHovered || revealsClose || window?.firstResponder === self)
    if closeVisible || closeButton != nil {
      let button = ensureCloseButton()
      if closeVisible {
        button.configure(kind: .closeSplit, active: segment.active, dark: dark, profileTint: .clear,
          reducedMotion: reducedMotion, appearance: visualStyle)
      }
      button.isHidden = false
      button.isEnabled = closeVisible
      button.alphaValue = closeVisible ? 1 : 0
      button.setGlyphHidden(streaming && !revealsClose)
    }
    activityView?.isHidden = !streaming || revealsClose
  }

  func setDragSourceHidden(_ hidden: Bool) {
    wantsLayer = true
    layer?.opacity = hidden ? 0 : 1
  }

  override func removeFromSuperview() {
    titleLabel.finishRename(commit: false)
    super.removeFromSuperview()
  }
}

final class RadiusNativeTabRowView: RadiusNativeInteractiveView, RadiusNativeTabHoverCardProviding {
  private let chatIndicatorsView = RadiusNativeChatIndicatorsView()
  var shortcutNumber: Int? { didSet { if shortcutNumber != oldValue { invalidatePresentation() } } }
  private var isUpdatingPresentation = false
  var hitTestingEnabled = true
  // The shared drag ghost owns emphasis. Preserve item.active/accessibility:
  // this suppresses only the ordinary row's selection and hover paint.
  var dragPreviewOwnsSelection = false {
    didSet {
      guard dragPreviewOwnsSelection != oldValue else { return }
      updateBackground(animated: false)
    }
  }
  var selectionManagedExternally = false {
    didSet {
      guard selectionManagedExternally != oldValue else { return }
      if !selectionManagedExternally { backgroundView.excludeFill(under: nil) }
      placeBackground()
      invalidatePresentation()
    }
  }
  var onSelectionGeometryChanged: (() -> Void)?
  private var selectionSurfaceBounds: CGRect = .zero
  private var backgroundOpacity: CGFloat = 0
  var debugBackgroundOpacity: CGFloat { backgroundView.alphaValue }
  var debugBackgroundFillColors: [CGColor]? { backgroundView.debugFillColors }
  var debugIsPointerHovered: Bool { hovered }

  /// Adjacent tabs share the spacing at its midpoint. Keep the painted surface
  /// unchanged while hover and clicks use the same continuous hit region.
  var pointerHitRect: CGRect {
    switch item.kind {
    case .tab:
      return bounds.insetBy(dx: 0, dy: -CGFloat(metrics.rowSpacing) / 2)
    case .pinnedTab:
      let halfSpacing = CGFloat(metrics.pinnedTileSpacing) / 2
      return bounds.insetBy(dx: -halfSpacing, dy: -halfSpacing)
    default:
      return bounds
    }
  }

  var visiblePointerHitRect: CGRect {
    guard let superview else { return pointerHitRect }
    return pointerHitRect.intersection(convert(superview.visibleRect, from: superview))
  }

  func selectionFrame(in view: NSView) -> CGRect { convert(selectionSurfaceBounds, to: view) }

  func excludeSelectionFill(under surface: NSView?, cornerRadius: CGFloat = 0) {
    backgroundView.excludeFill(under: surface, cornerRadius: cornerRadius)
  }

  override var frame: NSRect {
    didSet {
      if liftScale != 1 { applyLiftTransform() }
      placeBackground(); onSelectionGeometryChanged?()
    }
  }
  override var alphaValue: CGFloat {
    didSet { backgroundView.alphaValue = backgroundOpacity * (selectionManagedExternally ? alphaValue : 1) }
  }
  override var isHidden: Bool {
    didSet { if selectionManagedExternally { backgroundView.isHidden = isHidden } }
  }

  override func viewWillMove(toSuperview newSuperview: NSView?) {
    // Keep ownership with the row on removal/reparenting, including animated
    // exits. A sibling background must never outlive its row.
    if backgroundView.superview !== self {
      backgroundView.removeFromSuperview()
      addSubview(backgroundView, positioned: .below, relativeTo: nil)
    }
    super.viewWillMove(toSuperview: newSuperview)
  }

  override func viewDidMoveToSuperview() {
    super.viewDidMoveToSuperview()
    placeBackground()
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    // A spring cannot tick on a view that has left its window. A replica
    // retired while its lift is still settling (a quick cancel) must stop it.
    if newWindow == nil {
      scaleSpring?.stop()
      backgroundOpacitySpring?.stop()
    }
    super.viewWillMove(toWindow: newWindow)
  }

  /// The hover/pinned fill when it is drawn beside the row rather than inside it.
  var detachedBackgroundView: NSView? { backgroundView.superview !== self ? backgroundView : nil }

  private func placeBackground() {
    let parent = selectionManagedExternally ? superview ?? self : self
    if backgroundView.superview !== parent {
      backgroundView.removeFromSuperview()
      parent.addSubview(backgroundView, positioned: .below, relativeTo: parent === self ? nil : self)
    }
    // In the live sidebar, hover/pinned fills sit below the moving glass and
    // labels sit above it. Standalone rows and drag replicas remain self-contained.
    backgroundView.layer?.zPosition = parent === self ? 0 : 0.25
    backgroundView.frame = parent === self ? selectionSurfaceBounds : convert(selectionSurfaceBounds, to: parent)
    backgroundView.isHidden = parent !== self && isHidden
    backgroundView.alphaValue = backgroundOpacity * (parent === self ? 1 : alphaValue)
  }
  private var tabDragInProgress = false
  private var tabDragSourceGroupID: String?
  func setTabDragState(active: Bool, sourceGroupID: String?) {
    guard tabDragInProgress != active || tabDragSourceGroupID != sourceGroupID else { return }
    tabDragInProgress = active; tabDragSourceGroupID = sourceGroupID
    if item.kind == .groupHeader { invalidatePresentation() }
  }
  var item: RadiusTabPresentationItem {
    didSet { if !item.hasSameContent(as: oldValue) { invalidatePresentation() } }
  }
  var tab: RadiusNativeTab? {
    didSet { if tab != oldValue { invalidatePresentation() } }
  }
  private var splitFaviconSources: [String?] = [] {
    didSet { if splitFaviconSources != oldValue { invalidatePresentation() } }
  }
  private var showsFaviconStack: Bool { splitFaviconSources.count > 1 }
  private var showsSplitSegments: Bool { !showsFaviconStack && item.segments.count > 1 }

  var group: RadiusNativeTabGroup? {
    didSet { if group != oldValue { invalidatePresentation() } }
  }
  /// The project whose `…` menu this folder row carries, if any.
  var projectMenuSectionID: String? {
    didSet { if projectMenuSectionID != oldValue { invalidatePresentation() } }
  }
  var onProjectMenu: ((String, NSView) -> Void)?
  var projectMenuButton: RadiusNativeSidebarActionButton? {
    guard let groupHeaderView, !groupHeaderView.isHidden, projectMenuSectionID != nil else { return nil }
    return groupHeaderView.projectMenu
  }
  var accentColor = NSColor.controlAccentColor {
    didSet { if !accentColor.isEqual(oldValue) { invalidatePresentation() } }
  }
  var dark = false {
    didSet { if dark != oldValue { invalidatePresentation() } }
  }
  var metrics = RadiusNativeTabMetrics.radiusDefaults {
    didSet { if metrics != oldValue { invalidatePresentation() } }
  }
  var visualStyle = RadiusNativeTabAppearance.radiusDefaults {
    didSet { if visualStyle != oldValue { invalidatePresentation() } }
  }
  var motionConfiguration = RadiusNativeMotionConfiguration.radiusDefaults {
    didSet { if motionConfiguration != oldValue { invalidatePresentation() } }
  }

  private var applyingPresentation = false
  private var presentationInvalidated = false
  private(set) var debugPresentationUpdateCount = 0
  private var lastAccessibilityTitle: String?
  private var lastAccessibilityChildIDs: [ObjectIdentifier]?
  var debugSplitPresentationUpdateCounts: [String: Int] {
    splitSegmentViews.mapValues(\.debugPresentationUpdateCount)
  }
  private(set) var debugHasFaviconImage = false
  var debugFaviconVisible: Bool {
    iconView.window != nil && !iconView.isHiddenOrHasHiddenAncestor
      && iconView.image != nil && !iconView.visibleRect.isEmpty
  }

  /// Configure a reused view once, after all inputs are coherent. Individual
  /// property updates remain supported for hover/drag previews and existing
  /// callers; repeated equal state does not rebuild images, text, or animations.
  func applyPresentation(
    item: RadiusTabPresentationItem,
    tab: RadiusNativeTab?,
    group: RadiusNativeTabGroup?,
    accentColor: NSColor,
    dark: Bool,
    metrics: RadiusNativeTabMetrics,
    visualStyle: RadiusNativeTabAppearance,
    motion: RadiusNativeMotionConfiguration,
    selectionManagedExternally: Bool = false,
    splitFaviconSources: [String?] = []
  ) {
    applyingPresentation = true
    self.item = item
    self.splitFaviconSources = splitFaviconSources
    self.tab = tab
    self.group = group
    self.accentColor = accentColor
    self.dark = dark
    self.metrics = metrics
    self.visualStyle = visualStyle
    motionConfiguration = motion
    self.selectionManagedExternally = selectionManagedExternally
    applyingPresentation = false
    if presentationInvalidated {
      presentationInvalidated = false
      updatePresentation()
    }
  }

  private func invalidatePresentation() {
    if applyingPresentation {
      presentationInvalidated = true
    } else {
      updatePresentation()
    }
  }

  var onActivate: ((RadiusTabPresentationItem) -> Void)?
  /// Mouse-down selection. Separate from `onActivate` so the shell can record
  /// which tab the press displaced before a drag decides where it goes.
  var onActivateOnPress: ((RadiusTabPresentationItem) -> Void)?
  var onInput: ((NSEvent) -> Void)?
  var onClose: ((RadiusTabPresentationItem) -> Void)?
  var onCommand: ((RadiusTabPresentationItem, String) -> Void)?
  var onContextMenu: ((RadiusTabPresentationItem, NSView, NSPoint) -> Void)?
  var onHover: ((RadiusTabPresentationItem, NSView, Bool) -> Void)?
  var onPointerHoverChanged: (() -> Void)? {
    didSet { for view in splitSegmentViews.values { view.onPointerHoverChanged = onPointerHoverChanged } }
  }
  var onHoverSplitSegment: ((RadiusTabSegmentPresentation, NSView, Bool) -> Void)?
  var onContextMenuSplitSegment: ((RadiusTabSegmentPresentation, NSView, NSPoint) -> Void)?
  var onActivateSplitSegment: ((RadiusTabSegmentPresentation) -> Void)?
  var onPressSplitSegment: (() -> Void)?
  var onCloseSplitSegment: ((RadiusTabSegmentPresentation) -> Void)?
  var onSplitSegmentCommand: ((RadiusTabSegmentPresentation, String) -> Void)?
  var onBeginSplitSegmentDrag:
    ((RadiusTabPresentationItem, RadiusTabSegmentPresentation, NSView, NSPoint) -> Void)?
  var onSplitSegmentDrag:
    ((RadiusTabPresentationItem, RadiusTabSegmentPresentation, NSView, NSPoint) -> Void)?
  var onEndSplitSegmentDrag:
    ((RadiusTabPresentationItem, RadiusTabSegmentPresentation, NSView, NSPoint) -> Void)?
  var onBeginDrag: ((RadiusTabPresentationItem, NSPoint) -> Void)?
  var onDrag: ((RadiusTabPresentationItem, NSPoint) -> Void)?
  var onEndDrag: ((RadiusTabPresentationItem, NSPoint) -> Void)?
  var onCancelDrag: (() -> Void)?

  private let backgroundView = RadiusNativeTabSelectionSurface()
  private let iconView = RadiusNativeTabFaviconView()
  private let faviconImages = RadiusNativeTabFaviconImageCache()
  private var faviconStack: RadiusNativeSplitFaviconStackView?
  private lazy var splitFaviconImageCaches = (0..<2).map { _ in RadiusNativeTabFaviconImageCache() }
  private let titleLabel = RadiusNativeInlineTabTitle()
  private var closeButton: RadiusNativeTabChromeButton?
  private var activityView: RadiusNativeChatActivityView?
  private var shortcutHintView: RadiusNativeTabShortcutHintView?
  private let titleFadeMask = CAGradientLayer()
  private var titleFadeMaskBounds: CGRect?
  private var titleFadeMaskInteractive = false
  private var statusView: RadiusNativeTabAudioButton?
  private var splitSegmentViews: [String: RadiusNativeSplitSegmentView] = [:]
  private var groupHeaderView: RadiusNativeGroupHeaderView?
  private let groupFaviconRasterizer: RadiusNativeGroupFaviconRasterizer
  private var trackingAreaRef: NSTrackingArea?
  private var hovered = false
  private var draggingPresentation = false
  private var pointerGesture = RadiusPointerDragGesture(
    activationDistance: RadiusTabInteractionPolicy.radius.normalActivationDistance,
    activationAxis: .vertical
  )
  private var activatedOnMouseDown = false
  private var backgroundOpacitySpring: RadiusScalarSpring?
  private var scaleSpring: RadiusScalarSpring?
  /// Lift scale of a drag replica. Kept here, not only on the layer: AppKit
  /// rewrites a backing layer's transform on every frame change.
  private(set) var liftScale: CGFloat = 1
  /// The dragged tab is no longer the selected one (its previous tab was
  /// restored). Paint a lighter, flat version of the selected pill.
  var secondaryDragEmphasis = false {
    didSet {
      guard secondaryDragEmphasis != oldValue else { return }
      if draggingPresentation { layer?.shadowOpacity = 0 }
      updateBackground(animated: false)
    }
  }
  static let secondaryDragEmphasisOpacity: CGFloat = 0.55

  init(item: RadiusTabPresentationItem, groupFaviconRasterizer: RadiusNativeGroupFaviconRasterizer = .init()) {
    self.item = item
    self.groupFaviconRasterizer = groupFaviconRasterizer
    super.init(frame: item.frame)
    wantsLayer = true
    layer?.masksToBounds = false

    backgroundView.wantsLayer = true
    addSubview(backgroundView)

    iconView.imageScaling = .scaleProportionallyDown
    iconView.contentTintColor = .secondaryLabelColor
    addSubview(iconView)

    titleLabel.lineBreakMode = .byClipping
    titleLabel.wantsLayer = true
    addSubview(titleLabel)
    titleLabel.onEditingChanged = { [weak self] in self?.updatePresentation() }

    addSubview(chatIndicatorsView)
    chatIndicatorsView.onOpen = { [weak self] in
      guard let self else { return }; self.onCommand?(self.item, "open-chat-inspector")
    }
    setAccessibilityElement(true)
    updatePresentation()
  }

  private func ensureCloseButton() -> RadiusNativeTabChromeButton {
    if let closeButton { return closeButton }
    let button = RadiusNativeTabChromeButton()
    RadiusNativeTooltip.install(on: button, title: "Close Tab")
    button.target = self
    button.action = #selector(closePressed)
    button.onHoverChanged = { [weak self] _ in self?.updateClosePresentation() }
    button.onFocusChanged = { [weak self] in self?.updateClosePresentation() }
    addSubview(button)
    closeButton = button
    if !bounds.isEmpty { layout() } else { needsLayout = true }
    return button
  }

  private func ensureActivityView() -> RadiusNativeChatActivityView {
    if let activityView { return activityView }
    let view = RadiusNativeChatActivityView()
    addSubview(view)
    activityView = view
    if !bounds.isEmpty { layout() } else { needsLayout = true }
    return view
  }

  private func ensureShortcutHintView() -> RadiusNativeTabShortcutHintView {
    if let shortcutHintView { return shortcutHintView }
    let view = RadiusNativeTabShortcutHintView(frame: .zero)
    addSubview(view)
    shortcutHintView = view
    needsLayout = true
    return view
  }

  private func ensureStatusView() -> RadiusNativeTabAudioButton {
    if let statusView { return statusView }
    let view = RadiusNativeTabAudioButton()
    view.onPress = { [weak self] in
      guard let self, let tab = self.tab else { return }
      self.onCommand?(self.item, tab.muted ? "unmute" : "mute")
    }
    view.onVisibilityProgressChanged = { [weak self] in self?.needsLayout = true }
    addSubview(view)
    statusView = view
    if !bounds.isEmpty { layout() } else { needsLayout = true }
    return view
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool {
    item.kind != .groupSpacer && item.kind != .groupEmpty
  }
  override func becomeFirstResponder() -> Bool {
    let accepted = super.becomeFirstResponder()
    updatePresentation()
    if accepted { DispatchQueue.main.async { [weak self] in self?.groupHeaderView?.refreshFocus() } }
    return accepted
  }
  override func resignFirstResponder() -> Bool {
    let resigned = super.resignFirstResponder()
    if resigned { groupHeaderView?.releasePointerFocus(from: self) }
    // AppKit still owns the responder transition here. Hiding a child while
    // it searches for the next responder can synchronously call us again.
    if resigned { DispatchQueue.main.async { [weak self] in
      self?.updatePresentation()
      self?.groupHeaderView?.refreshFocus()
    } }
    return resigned
  }
  override func hitTest(_ point: NSPoint) -> NSView? {
    let localPoint = superview.map { convert(point, from: $0) } ?? point
    guard hitTestingEnabled,
      visiblePointerHitRect.contains(localPoint),
      !isHidden,
      alphaValue > 0.01
    else { return nil }
    if item.kind == .groupSpacer || item.kind == .groupEmpty { return nil }
    if !chatIndicatorsView.isHidden, chatIndicatorsView.frame.contains(localPoint) { return chatIndicatorsView }
    // Share the hover target through row spacing without extending close buttons.
    if !bounds.contains(localPoint) { return nearestSplitSegment(at: localPoint) ?? self }
    if item.kind == .groupHeader {
      return groupHeaderView?.hitTest(localPoint) ?? self
    }
    if titleLabel.isEditing, let hit = titleLabel.hitTest(localPoint) { return hit }
    if showsSplitSegments {
      for segment in splitSegmentViews.values where !segment.isHidden {
        if let hit = segment.hitTest(localPoint) { return hit }
      }
      return nearestSplitSegment(at: localPoint) ?? self
    }
    if let statusView, !statusView.isHidden, statusView.frame.contains(localPoint) { return statusView }
    if let closeButton, !closeButton.isHidden {
      let closePoint = closeButton.convert(localPoint, from: self)
      if closeButton.bounds.contains(closePoint) { return closeButton }
    }
    return self
  }
  override func isAccessibilityElement() -> Bool {
    item.kind != .groupSpacer && !showsSplitSegments && !titleLabel.isEditing
  }
  override func accessibilityChildren() -> [Any]? {
    if titleLabel.isEditing { return [titleLabel.renameField] }
    if item.kind == .groupHeader { return groupHeaderView?.accessibleControls }
    guard showsSplitSegments else { return [statusView, chatIndicatorsView].compactMap { $0 }.filter { !$0.isHidden } }
    return item.segments.compactMap { splitSegmentViews[$0.id] }
  }
  override func accessibilityRole() -> NSAccessibility.Role? {
    if item.kind == .groupEmpty { return .staticText }
    if item.kind == .groupSpacer { return nil }
    return item.kind == .groupHeader ? .group : .button
  }
  override func accessibilityLabel() -> String? { item.accessibilityTitle }
  override func accessibilityValue() -> Any? {
    if item.kind == .groupHeader { return item.collapsed ? "Collapsed" : "Expanded" }
    return item.active ? "Selected" : nil
  }
  override func isAccessibilitySelected() -> Bool { item.active }
  override func accessibilityPerformPress() -> Bool {
    guard item.kind != .groupSpacer && item.kind != .groupEmpty else { return false }
    onActivate?(item)
    return true
  }
  override func accessibilityPerformDelete() -> Bool {
    guard item.kind == .tab else { return false }
    onClose?(item)
    return true
  }
  override func accessibilityPerformShowMenu() -> Bool {
    guard item.kind != .groupSpacer && item.kind != .groupEmpty else { return false }
    onContextMenu?(item, self, CGPoint(x: bounds.midX, y: bounds.midY))
    return true
  }

  override func updateTrackingAreas() {
    if let trackingAreaRef { removeTrackingArea(trackingAreaRef) }
    let hoverRect = visiblePointerHitRect
    let area = NSTrackingArea(
      // Include only this row's half of the spacing, clipped to the viewport.
      // .inVisibleRect would include the overflow used for glass shadows.
      rect: hoverRect.isEmpty ? .zero : hoverRect,
      options: [.mouseEnteredAndExited, .activeInKeyWindow],
      owner: self,
      userInfo: nil
    )
    addTrackingArea(area)
    trackingAreaRef = area
    super.updateTrackingAreas()
    // A scroll can rebuild every row's tracking area. Only the old/new hit
    // needs a full window hit-test, not every offscreen row in a large list.
    if hovered || window.map({ hoverRect.contains(convert($0.mouseLocationOutsideOfEventStream, from: nil)) }) == true {
      onPointerHoverChanged?()
    }
  }

  override func layout() {
    super.layout()
    let isHeader = item.kind == .groupHeader
    let isPinnedTile = item.kind == .pinnedTab
    let isSpacer = item.kind == .groupSpacer
    let isEmpty = item.kind == .groupEmpty
    let isGroupedTab = item.kind == .tab && item.groupId != nil
    let isSplit = showsSplitSegments
    let variant: RadiusTabChromeVariant
    if isPinnedTile {
      variant = .pinned
    } else if isHeader {
      variant = .groupHeader
    } else if isEmpty {
      variant = .empty
    } else if isSplit {
      variant = .split(
        segmentStatusVisible: item.segments.map { $0.audible || $0.muted }
      )
    } else if isGroupedTab {
      variant = .grouped
    } else {
      variant = .normal
    }
    let geometry = RadiusTabChromeLayoutEngine.layout(
      bounds: bounds,
      variant: variant,
      statusVisible: !titleLabel.isEditing && item.kind == .tab && (tab?.audible == true || tab?.muted == true),
      statusProgress: statusView?.visibilityProgress ?? 0,
      appearance: visualStyle
    )
    selectionSurfaceBounds = geometry.surfaceFrame
    placeBackground()
    groupHeaderView?.frame = bounds
    iconView.frame = geometry.iconFrame
    let stackTrailingWidth = RadiusNativeSplitFaviconStackView.trailingWidth
    let stackOverflow = showsFaviconStack && !isPinnedTile ? stackTrailingWidth : 0
    if showsFaviconStack {
      let stackWidth = geometry.iconFrame.width + stackTrailingWidth
      faviconStack?.frame = CGRect(
        x: isPinnedTile ? bounds.midX - stackWidth / 2 : geometry.iconFrame.minX,
        y: bounds.midY - RadiusNativeSplitFaviconStackView.height / 2,
        width: stackWidth,
        height: RadiusNativeSplitFaviconStackView.height
      )
    }
    if let closeButton { closeButton.frame = geometry.closeFrame }
    // Pinned tiles have no close control; keep their favicon and place a small
    // activity badge at its lower trailing edge.
    if let activityView {
      activityView.frame = isPinnedTile
        ? CGRect(x: geometry.iconFrame.maxX - 3, y: geometry.iconFrame.maxY - 5, width: 10, height: 10)
        : geometry.closeFrame
    }
    shortcutHintView?.layoutBadge(anchor: isPinnedTile ? geometry.iconFrame : geometry.closeFrame,
      centered: isPinnedTile)
    if let statusView { statusView.frame = geometry.statusFrame.offsetBy(dx: stackOverflow, dy: 0) }
    var titleFrame = geometry.titleFrame
    titleFrame.origin.x += stackOverflow
    titleFrame.size.width = max(0, titleFrame.width - stackOverflow)
    titleLabel.frame = isPinnedTile ? titleFrame
      : (shortcutHintView?.titleFrameAvoidingBadge(titleFrame) ?? titleFrame)
    titleLabel.frame = chatIndicatorsView.layoutBadge(title: titleLabel.frame, pinnedIcon: isPinnedTile ? geometry.iconFrame : nil,
      trailingLimit: geometry.closeFrame.minX - 4)
    if isPinnedTile && titleLabel.isEditing { titleLabel.frame = bounds.insetBy(dx: 5, dy: 0) }
    titleLabel.isHidden = (isPinnedTile && !titleLabel.isEditing) || isSpacer || isSplit || (isHeader && groupHeaderView?.isHidden == false)
    if isSplit {
      for (index, segment) in item.segments.enumerated() {
        guard geometry.splitSegments.indices.contains(index),
          let segmentView = splitSegmentViews[segment.id]
        else { continue }
        segmentView.segmentIndex = index
        segmentView.frame = geometry.splitSegments[index].frame
      }
    }
    updateTitleFadeMask()
    if liftScale != 1 { applyLiftTransform() }
    onSelectionGeometryChanged?()
  }

  override func mouseEntered(with event: NSEvent) {
    if let onPointerHoverChanged { onPointerHoverChanged() }
    else { reconcilePointerHover(at: event.locationInWindow) }
  }

  /// The shell owns one pointer-hover row. Reconcile its split children from
  /// the same pointer sample instead of retaining independent enter/exit flags.
  func reconcilePointerHover(at pointInWindow: CGPoint?) {
    let next = pointInWindow != nil
    if hovered != next {
      hovered = next
      updatePresentation(animated: false)
      if !showsSplitSegments { onHover?(item, self, next) }
    }
    groupHeaderView?.setPointerHovered(next)
    let segment = pointInWindow.flatMap { nearestSplitSegment(at: convert($0, from: nil)) }
    for view in splitSegmentViews.values where view !== segment { view.setPointerHovered(false) }
    segment?.setPointerHovered(true)
  }

  private func nearestSplitSegment(at point: CGPoint) -> RadiusNativeSplitSegmentView? {
    // Presentation order gives hover and clicks the same tie-break at a divider.
    item.segments.compactMap { splitSegmentViews[$0.id] }.filter { !$0.isHidden }.min {
      abs($0.convert(point, from: self).x - $0.bounds.midX)
        < abs($1.convert(point, from: self).x - $1.bounds.midX)
    }
  }

  /// WindowServer materials cannot be cached into a bitmap. The detached
  /// panel supplies live glass; capture only this row's labels and icons.
  var tearOutCornerRadius: Double {
    item.kind == .pinnedTab ? metrics.pinnedTileCornerRadius : metrics.rowCornerRadius
  }

  func tearOutForegroundSnapshot() -> NSBitmapImageRep? {
    guard let bitmap = bitmapImageRepForCachingDisplay(in: bounds) else { return nil }
    layoutSubtreeIfNeeded()
    let wasHidden = backgroundView.isHidden
    backgroundView.isHidden = true
    defer { backgroundView.isHidden = wasHidden }
    cacheDisplay(in: bounds, to: bitmap)
    return bitmap
  }

  private var tearOutReturnStartFrame: CGRect?
  var tearOutPresentationFrame: CGRect {
    guard let layer, layer.animation(forKey: "radius.tearOutReturnGeometry") != nil else { return frame }
    return layer.presentation()?.frame ?? tearOutReturnStartFrame ?? frame
  }

  /// Move the real glass row, keeping material and foreground fully opaque.
  /// The model frame stays at the live pointer slot throughout the animation.
  func animateTearOutReturn(from source: CGRect) {
    guard !motionConfiguration.reducedMotion, let layer,
      source.width > 0, source.height > 0, bounds.width > 0, bounds.height > 0 else { return }
    scaleSpring?.stop()
    tearOutReturnStartFrame = source
    var start = CATransform3DMakeScale(source.width / layer.bounds.width, source.height / layer.bounds.height, 1)
    start.m41 = source.minX + source.width * layer.anchorPoint.x - layer.position.x
    start.m42 = source.minY + source.height * layer.anchorPoint.y - layer.position.y
    let motion = CABasicAnimation(keyPath: "transform")
    motion.fromValue = NSValue(caTransform3D: start)
    motion.toValue = NSValue(caTransform3D: layer.transform)
    motion.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
    motion.timingFunction = CAMediaTimingFunction(name: .easeOut)
    layer.add(motion, forKey: "radius.tearOutReturnGeometry")
  }

  func cancelTearOutReturn() {
    layer?.removeAnimation(forKey: "radius.tearOutReturnGeometry")
    tearOutReturnStartFrame = nil
  }

  func resetLift() {
    scaleSpring?.stop()
    setLiftScale(1)
  }

  /// AppKit owns a backing layer's transform: it resets it to identity on every
  /// frame change and anchors it at the origin corner. Re-assert the lift after
  /// each geometry change, scaled about the row's centre, so the replica neither
  /// flickers between sizes while the pointer moves nor pushes its title sideways.
  private func applyLiftTransform() {
    guard let layer else { return }
    let scale = liftScale
    var transform = CATransform3DIdentity
    if scale != 1 {
      let dx = bounds.width * (0.5 - layer.anchorPoint.x)
      let dy = bounds.height * (0.5 - layer.anchorPoint.y)
      transform = CATransform3DMakeTranslation(dx, dy, 0)
      transform = CATransform3DScale(transform, scale, scale, 1)
      transform = CATransform3DTranslate(transform, -dx, -dy, 0)
    }
    guard !CATransform3DEqualToTransform(layer.transform, transform) else { return }
    CATransaction.begin(); CATransaction.setDisableActions(true)
    layer.transform = transform
    CATransaction.commit()
  }

  private func setLiftScale(_ scale: CGFloat) {
    liftScale = scale
    applyLiftTransform()
  }

  override func setFrameOrigin(_ newOrigin: NSPoint) {
    super.setFrameOrigin(newOrigin)
    if liftScale != 1 { applyLiftTransform() }
  }

  override func setFrameSize(_ newSize: NSSize) {
    super.setFrameSize(newSize)
    if liftScale != 1 { applyLiftTransform() }
  }

  func setDraggingPresentation(_ isDragging: Bool) {
    draggingPresentation = isDragging
    layer?.zPosition = isDragging ? 100 : 0
    layer?.shadowColor = NSColor.black.cgColor
    layer?.shadowOpacity = isDragging && !secondaryDragEmphasis
      ? Float(motionConfiguration.dragLiftShadowOpacity) : 0
    layer?.shadowRadius = isDragging ? 12 : 0
    layer?.shadowOffset = CGSize(width: 0, height: -2)
    let targetScale = isDragging ? CGFloat(motionConfiguration.dragLiftScale) : 1
    guard window != nil, !motionConfiguration.reducedMotion else {
      scaleSpring?.stop()
      setLiftScale(targetScale)
      updatePresentation()
      return
    }
    let spring =
      scaleSpring
      ?? RadiusScalarSpring(
        initialValue: 1,
        environment: self,
        configuration: motionConfiguration
      ) { [weak self] scale in
        self?.setLiftScale(scale)
      }
    scaleSpring = spring
    let currentScale = liftScale
    spring.retarget(
      currentValue: currentScale,
      to: targetScale,
      configuration: motionConfiguration
    )
    updatePresentation()
  }

  func setDragSourcePresentation(hiddenSegmentID: String?) {
    wantsLayer = true
    if let hiddenSegmentID {
      layer?.opacity = 1
      for (id, view) in splitSegmentViews {
        view.setDragSourceHidden(id == hiddenSegmentID)
      }
      return
    }
    layer?.opacity = 0
    for view in splitSegmentViews.values { view.setDragSourceHidden(false) }
  }

  /// Landing shares the frame clock; a separate lift spring must not outlive
  /// the replica or lower it behind the sidebar before the handoff.
  func prepareDragLanding() -> CGFloat {
    scaleSpring?.stop()
    return liftScale
  }

  func updateDragLanding(progress: Double, initialScale: CGFloat) {
    let remaining = CGFloat(1 - progress)
    setLiftScale(1 + (initialScale - 1) * remaining)
    layer?.shadowOpacity = secondaryDragEmphasis
      ? 0 : Float(motionConfiguration.dragLiftShadowOpacity) * Float(remaining)
  }

  func clearDragSourcePresentation() {
    wantsLayer = true
    layer?.opacity = 1
    for view in splitSegmentViews.values { view.setDragSourceHidden(false) }
  }

  override func mouseExited(with event: NSEvent) {
    if let onPointerHoverChanged { onPointerHoverChanged() }
    else { reconcilePointerHover(at: nil) }
  }

  override func mouseDown(with event: NSEvent) {
    onInput?(event)
    groupHeaderView?.recordFocusInput(event, owner: self)
    window?.makeFirstResponder(self)
    updatePresentation()
    // A press selects the tab at once. If the same gesture then drags it out
    // of the sidebar, the shell restores the previously selected tab so the
    // page under the split targets is the one the drag is aimed at.
    activatedOnMouseDown = (item.kind == .tab || item.kind == .pinnedTab) && !showsSplitSegments
    if activatedOnMouseDown { (onActivateOnPress ?? onActivate)?(item) }
    pointerGesture = RadiusPointerDragGesture(
      activationDistance: item.kind == .pinnedTab
        ? RadiusTabInteractionPolicy.radius.pinnedActivationDistance
        : RadiusTabInteractionPolicy.radius.normalActivationDistance,
      activationAxis: item.kind == .groupHeader ? .vertical : .twoDimensional
    )
    // Layout and pin previews can move views between events. Gesture positions
    // must stay in window coordinates for the entire mouse-down sequence.
    pointerGesture.begin(at: event.locationInWindow)
  }

  override func mouseDragged(with event: NSEvent) {
    let point = event.locationInWindow
    onInput?(event)
    switch pointerGesture.update(to: point) {
    case .none:
      break
    case .began(let origin, let location):
      onBeginDrag?(item, origin)
      onDrag?(item, location)
    case .changed(let location):
      onDrag?(item, location)
    }
  }

  override func mouseUp(with event: NSEvent) {
    let point = event.locationInWindow
    onInput?(event)
    switch pointerGesture.end(at: point) {
    case .drag(_, let location):
      onEndDrag?(item, location)
    case .click:
      if event.clickCount == 2 && item.kind == .tab {
        onCommand?(item, "rename-tab")
      } else if !activatedOnMouseDown {
        onActivate?(item)
      }
    case .cancelled:
      break
    }
    pointerGesture.reset()
    activatedOnMouseDown = false
  }

  override func keyDown(with event: NSEvent) {
    groupHeaderView?.recordFocusInput(event, owner: self)
    if event.keyCode == 53, pointerGesture.phase == .dragging {
      cancelActiveDrag()
      onCancelDrag?()
      return
    }
    if RadiusNativeTabKeyboardInteraction.activates(
      keyCode: event.keyCode,
      charactersIgnoringModifiers: event.charactersIgnoringModifiers
    ) {
      onInput?(event)
      onActivate?(item)
      return
    }
    super.keyDown(with: event)
  }

  func cancelActiveDrag() {
    pointerGesture.cancel()
    activatedOnMouseDown = false
    for view in splitSegmentViews.values { view.cancelActiveDrag() }
  }

  override func rightMouseDown(with event: NSEvent) {
    // There is one context-menu owner, even when the row is inside a group.
    _ = menu(for: event)
  }

  override func menu(for event: NSEvent) -> NSMenu? {
    if item.kind == .groupSpacer || item.kind == .groupEmpty { return nil }
    pointerGesture.cancel()
    onContextMenu?(
      item,
      self,
      convert(event.locationInWindow, from: nil)
    )
    return nil
  }

  @objc private func closePressed() {
    onClose?(item)
  }

  private func updateGroupHeader() {
    guard item.kind == .groupHeader, let group, group.id == item.groupId else {
      groupHeaderView?.isHidden = true
      return
    }
    let header = groupHeaderView ?? RadiusNativeGroupHeaderView(rasterizer: groupFaviconRasterizer)
    if groupHeaderView == nil {
      groupHeaderView = header
      addSubview(header)
      header.onInput = { [weak self] event in self?.onInput?(event) }
      header.onCommand = { [weak self] command in
        guard let self else { return }
        self.onCommand?(self.item, command.rawValue)
      }
      header.onProjectMenu = { [weak self] sectionID, button in self?.onProjectMenu?(sectionID, button) }
    }
    header.isHidden = false
    header.frame = bounds
    header.apply(.init(group: group, collapsed: item.collapsed, preview: item.groupFaviconPreview,
        projectMenuSectionID: projectMenuSectionID),
      dark: dark, rowFocused: window?.firstResponder === self,
      dragging: tabDragInProgress || draggingPresentation,
      draggingFromThisGroup: tabDragInProgress && tabDragSourceGroupID == item.groupId,
      reducedMotion: motionConfiguration.reducedMotion, appearance: visualStyle, metrics: metrics)
  }

  private func updatePresentation(animated: Bool = true) {
    guard !isUpdatingPresentation else { return }
    isUpdatingPresentation = true
    defer { isUpdatingPresentation = false }
    debugPresentationUpdateCount += 1
    defer {
      if let previous = lastAccessibilityTitle, previous != item.accessibilityTitle {
        NSAccessibility.post(element: self, notification: .titleChanged)
      }
      lastAccessibilityTitle = item.accessibilityTitle
      let childIDs = (accessibilityChildren() as? [NSView] ?? []).map(ObjectIdentifier.init)
      if let previous = lastAccessibilityChildIDs, previous != childIDs {
        NSAccessibility.post(element: self, notification: .layoutChanged)
      }
      lastAccessibilityChildIDs = childIDs
    }
    updateGroupHeader()
    let isHeader = item.kind == .groupHeader
    let isPinnedTile = item.kind == .pinnedTab
    let isSpacer = item.kind == .groupSpacer
    let isEmpty = item.kind == .groupEmpty
    let isSplit = showsSplitSegments
    reconcileSplitSegments()
    iconView.isHidden = isSpacer || isEmpty
    titleLabel.stringValue = showsFaviconStack
      ? tab.flatMap { $0.title.isEmpty ? nil : $0.title } ?? "New Tab"
      : item.title
    chatIndicatorsView.apply(isSplit || isHeader || isSpacer || isEmpty || titleLabel.isEditing ? nil : tab?.chatIndicators)
    titleLabel.font = NSFont.systemFont(
      ofSize: CGFloat(
        isHeader || isEmpty
          ? visualStyle.emptyStateFontSize
          : visualStyle.tabTitleFontSize),
      weight: isHeader ? .semibold : isEmpty ? .medium : .regular
    )
    let focused = window?.firstResponder === self
    let supportsClose = !isSplit && !isHeader && !isPinnedTile && !isSpacer && !isEmpty
    let isLoading = !isHeader && !isPinnedTile && !isSpacer && !isEmpty && tab?.loading == true
    let visualState = RadiusNativeTabVisualResolver.resolve(
      active: item.active,
      hovered: hovered || draggingPresentation,
      focused: focused,
      dark: dark,
      supportsClose: supportsClose,
      loading: isLoading,
      appearance: visualStyle
    )
    titleLabel.textColor =
      isHeader
      ? visualStyle.secondaryText(dark: dark).nsColor
      : isEmpty
        ? visualStyle.secondaryText(dark: dark).nsColor
        : visualState.textColor.nsColor
    setAccessibilityElement(!isSpacer)
    setAccessibilityRole(isEmpty ? .staticText : isHeader ? .group : .button)
    setAccessibilityLabel(item.accessibilityTitle)
    setAccessibilityValue(item.active ? "Selected" : nil)
    if item.id.hasPrefix("tearout-target-ghost:") {
      setAccessibilityIdentifier("radius.tearout-target-ghost")
    } else if isHeader, let groupId = item.groupId {
      setAccessibilityIdentifier("radius.native-shell.group.\(groupId)")
    } else if isEmpty, let groupId = item.groupId {
      setAccessibilityIdentifier("radius.native-shell.group-empty.\(groupId)")
    } else if !showsSplitSegments, let tabId = item.tabIds.first {
      setAccessibilityIdentifier("radius.native-shell.tab.\(tabId)")
    } else {
      setAccessibilityIdentifier(nil)
    }
    iconView.contentTintColor = .secondaryLabelColor

    updateFaviconStack()
    debugHasFaviconImage = false
    if isSpacer || isEmpty {
      iconView.image = nil
    } else if isHeader {
      iconView.image = nil // Dedicated native group chrome owns its exact glyphs/preview.
    } else if showsFaviconStack {
      iconView.image = nil
    } else if item.isPinnedSplit {
      // A pinned split is one collection tile. Its identity must not look like
      // whichever pane happens to supply a favicon or a streaming animation.
      iconView.image = NSImage(systemSymbolName: "rectangle.split.2x1",
        accessibilityDescription: "Split View")
    } else if let favicon = faviconImages.image(fromDataURI: tab?.favicons.first) {
      debugHasFaviconImage = true
      iconView.image = favicon
      iconView.contentTintColor = nil
    } else if item.tabIds.count > 1 {
      iconView.image = NSImage(
        systemSymbolName: "rectangle.split.2x1", accessibilityDescription: "Split Tab")
      iconView.contentTintColor = .secondaryLabelColor
    } else {
      let containerSize = item.pinned
        ? 20
        : item.groupId == nil
          ? visualStyle.iconSize
          : visualStyle.groupedIconSize
      iconView.image = faviconImages.fallbackImage(
        RadiusNativeFaviconFallbackResolver.resolve(
          active: item.active,
          dark: dark,
          containerSize: containerSize,
          appearance: visualStyle
        ))
      iconView.contentTintColor = nil
    }

    iconView.setLoading(!showsFaviconStack && !isHeader && !isSpacer && !isEmpty && !isSplit && !item.isPinnedSplit
      && tab?.loading == true, hasFavicon: debugHasFaviconImage,
      dark: dark, reducedMotion: motionConfiguration.reducedMotion)

    let nextShortcutNumber = (isPinnedTile || supportsClose) && !titleLabel.isEditing ? shortcutNumber : nil
    if nextShortcutNumber != nil || shortcutHintView != nil {
      let hint = ensureShortcutHintView()
      hint.number = nextShortcutNumber
      if nextShortcutNumber != nil {
        hint.font = .systemFont(ofSize: CGFloat(visualStyle.tabTitleFontSize), weight: .regular)
        hint.dark = dark
        hint.textColor = visualStyle.secondaryText(dark: dark).nsColor
      }
    }
    let hintHidden = shortcutHintView?.isHidden ?? true
    let showsActivity = hintHidden && !titleLabel.isEditing && !isHeader && !isSpacer && !isEmpty
      && !isSplit && !item.isPinnedSplit && tab?.faviconStatus == .streaming
    if showsActivity || activityView != nil {
      ensureActivityView().setActivity(showsActivity ? .streaming : nil,
        dark: dark, reducedMotion: motionConfiguration.reducedMotion)
    }
    let hidesPinnedIcon = isPinnedTile && (titleLabel.isEditing || !hintHidden)
    iconView.isHidden = isHeader || isSpacer || isEmpty || isSplit || showsFaviconStack || hidesPinnedIcon
    faviconStack?.isHidden = !showsFaviconStack || hidesPinnedIcon

    updateClosePresentation()
    titleLabel.isHidden = (isPinnedTile && !titleLabel.isEditing) || isSpacer || isSplit || (isHeader && groupHeaderView?.isHidden == false)

    let supportsAudio = !titleLabel.isEditing && item.kind == .tab && !isSplit
    let wantsAudio = supportsAudio && (tab?.audible == true || tab?.muted == true)
    if wantsAudio || statusView != nil {
      let status = ensureStatusView()
      if let tab { status.update(muted: tab.muted, tabId: tab.tabId) }
      status.configure(kind: .closeTab, active: item.active, dark: dark,
        profileTint: radiusChromeTint(accentColor), reducedMotion: motionConfiguration.reducedMotion,
        appearance: visualStyle)
      status.setPresented(wantsAudio, animated: supportsAudio)
    }

    updateBackground(animated: animated)
  }

  private func updateFaviconStack() {
    guard showsFaviconStack else { return }
    let stack = faviconStack ?? RadiusNativeSplitFaviconStackView()
    if faviconStack == nil {
      faviconStack = stack
      stack.wantsLayer = true
      addSubview(stack, positioned: .above, relativeTo: iconView)
    }
    let images = zip(splitFaviconImageCaches, splitFaviconSources).map { cache, source in
      cache.image(fromDataURI: source) ?? faviconImages.fallbackImage(
        RadiusNativeFaviconFallbackResolver.resolve(
          active: item.active, dark: dark, containerSize: 16, appearance: visualStyle))
    }
    stack.apply(images: images, dark: dark, frontTabId: tab?.tabId,
      reducedMotion: motionConfiguration.reducedMotion)
  }

  private func updateClosePresentation() {
    // Reconcile visibility as well as artwork on child hover/focus changes;
    // a parent-first hover exit may have painted with the previous child state.
    let supportsClose = !showsSplitSegments && item.kind != .groupHeader
      && item.kind != .pinnedTab && item.kind != .groupSpacer && item.kind != .groupEmpty
    let hintHidden = shortcutHintView?.isHidden ?? true
    let streaming = activityView?.isStreaming == true
    let buttonHoveredOrFocused = closeButton?.isPointerHovered == true || closeButton?.isKeyboardFocused == true
    let wantsClose = supportsClose && !titleLabel.isEditing && hintHidden
      && (hovered || draggingPresentation || window?.firstResponder === self || streaming || buttonHoveredOrFocused)
    if wantsClose || closeButton != nil {
      let button = ensureCloseButton()
      if wantsClose {
        let closeLabel = showsFaviconStack ? "Close Pane" : "Close Tab"
        button.setAccessibilityLabel(closeLabel)
        RadiusNativeTooltip.install(on: button, title: closeLabel)
        button.configure(kind: showsFaviconStack ? .closeSplit : .closeTab,
          active: item.active, dark: dark, profileTint: radiusChromeTint(accentColor),
          reducedMotion: motionConfiguration.reducedMotion, appearance: visualStyle)
      }
      button.isHidden = !wantsClose
      let revealsClose = wantsClose && (button.isPointerHovered || button.isKeyboardFocused)
      button.setGlyphHidden(streaming && !revealsClose)
      activityView?.isHidden = !streaming || revealsClose
    } else {
      activityView?.isHidden = !streaming
    }
  }

  private func updateBackground(animated: Bool) {
    let isHeader = item.kind == .groupHeader
    let isPinnedTile = item.kind == .pinnedTab
    let isSpacer = item.kind == .groupSpacer
    let isEmpty = item.kind == .groupEmpty
    // Keep hover filled until the complete moving selection covers it. The
    // selection's rounded footprint masks just the covered pixels below it.
    let showsSelection = !dragPreviewOwnsSelection && (item.active || draggingPresentation)
    let showsFill = !dragPreviewOwnsSelection && (showsSelection || hovered) && (item.kind == .tab || isPinnedTile)
    backgroundView.configure(selected: showsFill,
      dark: dark, cornerRadius: CGFloat(isPinnedTile ? metrics.pinnedTileCornerRadius : metrics.rowCornerRadius),
      appearance: visualStyle, style: showsSelection ? .selectedTab : .tab,
      components: selectionManagedExternally || !showsSelection ? .fill : .all)
    layer?.borderWidth = 0
    layer?.borderColor = nil
    backgroundView.layer?.borderWidth = 0
    backgroundView.layer?.borderColor = nil
    layer?.shadowOpacity = 0
    layer?.shadowRadius = 0
    var backgroundColor = NSColor.clear
    var backgroundOpacity: CGFloat = 0
    if isSpacer || isEmpty {
      backgroundOpacity = 0
    } else if isHeader {
      // The group container owns its tint/drag-over state. Production header
      // hover is transparent; do not paint a second colored pill here.
      backgroundOpacity = 0
      layer?.shadowOpacity = 0
    } else if showsFill {
      backgroundOpacity = draggingPresentation && secondaryDragEmphasis
        ? Self.secondaryDragEmphasisOpacity : 1
    } else if isPinnedTile {
      let paint = RadiusNativePinnedTabPaint.resolve(dark: dark, hovered: false)
      backgroundColor = paint.fill.nsColor
      backgroundOpacity = 1
    } else {
      layer?.shadowOpacity = 0
    }
    backgroundView.layer?.backgroundColor = backgroundColor.cgColor
    guard animated, !dragPreviewOwnsSelection, window != nil, !motionConfiguration.reducedMotion else {
      backgroundOpacitySpring?.stop()
      self.backgroundOpacity = backgroundOpacity
      backgroundView.alphaValue = backgroundOpacity * (selectionManagedExternally ? alphaValue : 1)
      needsLayout = true
      updateTitleFadeMask()
      return
    }
    let spring =
      backgroundOpacitySpring
      ?? RadiusScalarSpring(
        initialValue: backgroundView.alphaValue,
        environment: self,
        configuration: motionConfiguration
      ) { [weak self] value in
        guard let self else { return }
        self.backgroundOpacity = value
        self.backgroundView.alphaValue = value * (self.selectionManagedExternally ? self.alphaValue : 1)
      }
    backgroundOpacitySpring = spring
    spring.retarget(
      currentValue: self.backgroundOpacity,
      to: backgroundOpacity,
      configuration: motionConfiguration
    )
    needsLayout = true
    updateTitleFadeMask()
  }

  private func updateTitleFadeMask() {
    guard item.kind == .tab, !titleLabel.isHidden, !titleLabel.isEditing else {
      titleLabel.layer?.mask = nil
      titleFadeMaskBounds = nil
      return
    }
    let focused = window?.firstResponder === self
    let width = titleLabel.bounds.width
    let interactive = hovered || focused || draggingPresentation || (activityView?.isHidden == false)
    let fadeWidth: CGFloat = interactive ? 34 : 18
    let transparentTailWidth: CGFloat = interactive ? 22 : 0
    guard width > fadeWidth else {
      titleLabel.layer?.mask = nil
      titleFadeMaskBounds = nil
      return
    }
    guard titleFadeMaskBounds != titleLabel.bounds || titleFadeMaskInteractive != interactive
      || titleLabel.layer?.mask !== titleFadeMask else { return }
    titleFadeMaskBounds = titleLabel.bounds
    titleFadeMaskInteractive = interactive
    let fade = titleFadeMask
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    fade.frame = titleLabel.bounds
    fade.startPoint = CGPoint(x: 0, y: 0.5)
    fade.endPoint = CGPoint(x: 1, y: 0.5)
    fade.colors = [
      NSColor.black.cgColor,
      NSColor.black.cgColor,
      NSColor.clear.cgColor,
    ]
    fade.locations = [
      0,
      NSNumber(value: Double(max(0, width - fadeWidth) / width)),
      NSNumber(value: Double(max(0, width - transparentTailWidth) / width)),
    ]
    titleLabel.layer?.mask = fade
    CATransaction.commit()
  }

  private func reconcileSplitSegments() {
    let nextIDs = Set(showsSplitSegments ? item.segments.map(\.id) : [])
    for segment in item.segments where showsSplitSegments {
      let view = splitSegmentViews[segment.id] ?? RadiusNativeSplitSegmentView(segment: segment)
      if splitSegmentViews[segment.id] == nil {
        splitSegmentViews[segment.id] = view
        addSubview(view)
        view.onActivate = { [weak self] segment in self?.onActivateSplitSegment?(segment) }
        view.onPress = { [weak self] in self?.onPressSplitSegment?() }
        view.onClose = { [weak self] segment in self?.onCloseSplitSegment?(segment) }
        view.onCommand = { [weak self] segment, command in
          self?.onSplitSegmentCommand?(segment, command)
        }
        view.onHover = { [weak self] segment, view, hovered in
          self?.onHoverSplitSegment?(segment, view, hovered)
        }
        view.onPointerHoverChanged = onPointerHoverChanged
        view.onContextMenu = { [weak self] segment, view, point in
          self?.onContextMenuSplitSegment?(segment, view, point)
        }
        view.onBeginDrag = { [weak self] segment, view, point in
          guard let self else { return }
          self.onBeginSplitSegmentDrag?(self.item, segment, view, point)
        }
        view.onDrag = { [weak self] segment, view, point in
          guard let self else { return }
          self.onSplitSegmentDrag?(self.item, segment, view, point)
        }
        view.onEndDrag = { [weak self] segment, view, point in
          guard let self else { return }
          self.onEndSplitSegmentDrag?(self.item, segment, view, point)
        }
        view.onCancelDrag = { [weak self] in self?.onCancelDrag?() }
      }
      view.applyPresentation(segment: segment, dark: dark,
        rowHovered: hovered || draggingPresentation,
        reducedMotion: motionConfiguration.reducedMotion, visualStyle: visualStyle)
      // A split is one numbered slot. Show its hint only at the row's trailing
      // edge, not a misleading independent shortcut on every pane.
      view.shortcutNumber = segment.id == item.segments.last?.id ? shortcutNumber : nil
      view.isHidden = false
    }
    for (id, view) in splitSegmentViews where !nextIDs.contains(id) {
      view.removeFromSuperview()
      splitSegmentViews.removeValue(forKey: id)
    }
  }

  func contextMenuSourceView(forTabId tabId: Int) -> NSView? {
    // Headers contain every group member ID, but are not tab input targets.
    guard item.kind == .tab || item.kind == .pinnedTab,
      item.tabIds.contains(tabId), !isHidden else { return nil }
    if showsSplitSegments,
      let segment = item.segments.first(where: { $0.tabId == tabId }),
      let segmentView = splitSegmentViews[segment.id],
      !segmentView.isHidden
    {
      return segmentView
    }
    return self
  }

  func inlineTitle(forTabId tabId: Int) -> RadiusNativeInlineTabTitle? {
    guard item.kind == .tab || item.kind == .pinnedTab, item.tabIds.contains(tabId) else { return nil }
    if showsSplitSegments {
      guard let segment = item.segments.first(where: { $0.tabId == tabId }) else { return nil }
      return splitSegmentViews[segment.id]?.titleLabel
    }
    return titleLabel
  }

  override func removeFromSuperview() {
    titleLabel.finishRename(commit: false)
    for segment in splitSegmentViews.values { segment.titleLabel.finishRename(commit: false) }
    reconcilePointerHover(at: nil)
    super.removeFromSuperview()
  }

}

private struct RadiusNativePendingTabProjection {
  let scene: RadiusSidebarScene
  let state: RadiusNativeBrowserShellState
  let visibleGroupId: String?
  let commandId: String
  var acceptedNativeRevision: Int?
}

private struct RadiusNativePendingSplitResize {
  let sessionId: String
  let splitId: String
  let beforeIndex: Int
  let initialSizes: [Double]
  let sourceNativeLayoutRevision: Int
  var sequence: Int
  var phase: RadiusNativeSplitResizePhase
  var sizes: [Double]
  var commandId: String?
  var acceptedLayoutRevision: Int?
}

private struct RadiusNativePendingSplitMenuPresentation {
  let commandId: String
  let sourceTabId: Int
  let sourceCellId: String
}

@MainActor
final class RadiusNativeBrowserShellController: NSObject {
  private let groupFaviconRasterizer = RadiusNativeGroupFaviconRasterizer()
  private(set) var state: RadiusNativeBrowserShellState
  let performanceTrace = RadiusNativePerformanceTrace()
  private struct RetainedSpaceLayout: Equatable {
    let state: RadiusNativeBrowserShellState
    let bounds: CGRect
    let sidebar: RadiusNativeSidebarPresentationState
    let overlayVisible: Bool
  }
  private var retainedSpaceLayout: RetainedSpaceLayout?
  private var currentSpaceLayout: RetainedSpaceLayout {
    .init(state: state, bounds: rootView.bounds, sidebar: sidebarPresentationState,
      overlayVisible: collapsedSidebarOverlayVisible)
  }
  private(set) var spaceLayoutReuseCount = 0
  private var style: RadiusNativeTabStyle { .sidebarBrowser }
  private var creationHeaderTranslation: CGFloat = 0
  private let sidebarSearchContainer = NSView(frame: .zero)
  private lazy var sidebarSearchGlass = RadiusNativeGlassEffectView.addressBarMaterial()
  private let sidebarSearchView = RadiusNativeOmniboxActivationView(frame: .zero)
  private let sidebarCopyButton = RadiusNativeCopyLinkButton(frame: .zero)
  private let sidebarPageButton = RadiusNativeURLBarActionButton(kind: .site)
  private let sidebarPageActions = RadiusNativeSidebarPageActions()
  private var pendingSidebarPageActionsTarget: RadiusNativeURLBarTarget?
  private weak var sourceView: NSView?
  // Physical rehosting must never change the Space whose native model owns
  // the tabs. This can be a hidden runtime window behind a neutral host.
  private(set) weak var modelSourceView: NSView?
  private weak var parentWindow: NSWindow?
  private let intentDelivery: RadiusNativeIntentDelivery
  private let geometryHandler: RadiusNativeGeometryHandler
  private let sidebarPreferenceStore: RadiusNativeSidebarPreferenceStore
  private let applicationIsActive: () -> Bool

  private let rootView = RadiusNativeShellRootView(frame: .zero)
  private let sidebarView = RadiusNativeShellMaterialView(frame: .zero)
  private let sidebarPageView = RadiusNativeSpacePageView(frame: .zero)
  private(set) var isSpacePresented = true
  private var spacePageHost: RadiusNativeSpacePageHost?
  private var agentControlViews: [Int: RadiusNativeAgentControlView] = [:]
  private var spaceOverlayRoot: RadiusNativeShellRootView?
  private var interactionRootView: NSView { spaceOverlayRoot ?? rootView }
  private var spacePageRootBounds: CGRect?
  private let pageTopWindowDragView = RadiusNativePageTopWindowDragView(frame: .zero)
  private let floatingSidebarBackdrop = RadiusNativeFloatingSidebarBackdrop(frame: .zero)
  private var dockingFloatingSidebar = false
  private var dismissingDockedSidebar = false
  private var sidebarChromeWasFloating = false
  private let sidebarRevealEdge = RadiusNativeSidebarRevealEdge(frame: .zero)
  private var sidebarOverlayEventMonitor: Any?
  private var tabShortcutHintMonitor: Any?
  private var tabShortcutHintsHeld = false
  private var tabShortcutHintsVisible = false
  private var tabShortcutHintReveal: DispatchWorkItem?
  private var tabShortcutHintGeneration = 0
  private var warmedSwipeDestinations: Set<String> = []
  private var spaceSwipe = RadiusNativeSpaceSwipe()
  private var spaceCreationOverdrag = RadiusNativeSpaceCreationOverdrag()
  private var spaceSwipeGeometry: (rootBounds: CGRect, sidebarFrame: CGRect)?
  private var sidebarNavigationFrame: CGRect = .zero
  private var sidebarCopyFrame: CGRect = .zero
  private let windowBackdropView = RadiusNativeWindowBackdropView(frame: .zero)
  private var windowBackdropPath: CGPath = CGMutablePath()
  private var pendingWindowBackdropPath: CGPath = CGMutablePath()
  private var emptyCanvasBackdropPath: CGPath?
  private let spacesView = RadiusNativeSpacesView(frame: .zero)
  private let addSpaceButton = RadiusNativeAddSpaceButton(frame: .zero)
  private let addSpaceGlass = RadiusNativeGlassEffectView(placement: .overlay)
  private let spaceCreationView = RadiusNativeSpaceCreationView(frame: .zero)
  private let spaceCreationPage = RadiusNativeSpacePageView(frame: .zero)
  // Presentation state is independent of visibility: a cancelled form stays
  // mounted until the live pager finishes sliding it out.
  private var spaceCreationActive = false
  private var spaceCreationEntering = false
  private let spaceCreationCanvas = RadiusNativeSpaceCreationCanvasView(frame: .zero)
  private var consumedSpaceCreationRequest = 0
  private let spaceTransition = RadiusNativeSpaceTransition()
  private let downloadsControlView = RadiusNativeDownloadsControlView(frame: .zero)
  private let appUpdateControl = RadiusNativeAppUpdateControl(frame: .zero)
  private var appUpdatePresentation = RadiusNativeAppUpdatePresentation()
  private let projectsHeaderView = RadiusNativeProjectsHeaderView(frame: .zero)
  private let tabScrollView = RadiusNativeShellScrollView(frame: .zero)
  private let tabClipView = RadiusNativeShellClipView(frame: .zero)
  private let tabDocumentView = RadiusNativeShellDocumentView(frame: .zero)
  private let selectedTabIndicator = RadiusNativeSelectedTabIndicator()
  private let selectedTabRevealScroll: RadiusNativeTabRevealScroll
  private weak var selectedTabRevealRow: RadiusNativeTabRowView?
  private let sidebarResizeHandle = RadiusNativeSidebarResizeHandle(frame: .zero)
  private let browserCardChromeView = RadiusNativeBrowserCardChromeView(frame: .zero)
  private let paneBackingView = RadiusNativePaneBackingView(frame: .zero)
  private var blankPageViews: [String: RadiusNativeBlankPageView] = [:]
  private var viewportPresentationEnabled = false
  private var viewportPresentation = RadiusNativeViewportPresentationGate()
  private var viewportLoadingViews: [Int: RadiusNativeViewportLoadingView] = [:]
  private var hasPresentedBrowserCardChrome = false
  private var presentedBrowserCardChromePlan: RadiusNativeBrowserCardChromePlan?
  private var presentedWindowBackdropPath: CGPath?
  private var chromeDeferredForPresentation = false
  private var browserCardChromePlan: RadiusNativeBrowserCardChromePlan?
  private var browserCardPresentationGate = RadiusNativeBrowserCardPresentationGate()
  private let navigationControlsView = RadiusNativeNavigationControlsView(frame: .zero)
  private let omniboxActivationView = RadiusNativeOmniboxActivationView(frame: .zero)
  private let urlBarSurfaces = RadiusNativeURLBarSurfaceCoordinator()
  private let splitControlView = RadiusNativeSplitControlView(frame: .zero)
  private let pwaInstallControlView = RadiusNativePwaInstallControlView(frame: .zero)
  private let bookmarkControlView = RadiusNativeBookmarkControlView(frame: .zero)
  private let bookmarksBarView = RadiusNativeBookmarksBarView(frame: .zero)
  private let siteControlView = RadiusNativeSiteControlView(frame: .zero)
  private let extensionToolbarView = RadiusNativeExtensionToolbarView(frame: .zero)
  private let terminalControlView = RadiusNativeTerminalControlView(frame: .zero)
  private let diffControlView = RadiusNativeDiffControlView(frame: .zero)
  private let omniboxEditorView = RadiusNativeOmniboxEditorView(frame: .zero)
  private let motionCoordinator: RadiusTabMotionCoordinator
  private let selectionGlide: RadiusNativeTabSelectionGlide
  private weak var selectionRow: RadiusNativeTabRowView?
  private var selectionOccludedRows: [RadiusNativeTabRowView] = []
  private var reconcilingSelectionGeometry = false
  private lazy var rowTransitions = RadiusTabRowTransitions(driver: motionCoordinator)
  private let disclosureClip = RadiusSidebarDisclosureClip()
  private var disclosureClipActive = false
  private lazy var chromeTransitions = RadiusTabRowTransitions(driver: motionCoordinator)

  private var rowViews: [String: RadiusNativeTabRowView] = [:]
  private var chromeViews: [String: RadiusNativeSidebarChromeRowView] = [:]
  private var groupBackgroundViews: [String: RadiusNativeGroupSurfaceView] = [:]
  private var groupBackgroundExits: [String: UUID] = [:]
  private var splitPaneNavigationViews: [String: RadiusNativeNavigationControlsView] = [:]
  private var splitTitleHeaders: [String: RadiusNativeSplitTitleHeader] = [:]
  private var pendingSplitTitleHeaders: [RadiusNativeFocusedSplitPaneToolbarContext] = []
  private var pendingSplitDividers: [RadiusNativeSplitDividerGeometry] = []
  private var pendingSplitChromeHidden = false
  private var paneDragPresenter: RadiusNativePaneDragPresenter?
  private var paneInsertionPresenter: RadiusNativePaneInsertionPresenter?
  private var paneResizePresenter: RadiusNativePaneResizePresenter?
  private var paneColorClient: NativeBrowserClient?
  private let paneColorClientFactory: @MainActor (NSView) throws -> NativeBrowserClient
  private var paneColorTargets: [Int32] = []
  private var paneColorValues: [Int: NativeBrowserPaneColor] = [:]
  private var paneColorFailureReported = false
  private var paneColorCaptureAllowed = true
  private struct PreparedPaneInput {
    let configuration: RadiusNativePaneDragPresenter.Configuration?
    let sidebarGeometry: (slot: RadiusNativeTabSlot, bounds: CGRect, frames: [String: CGRect])?
    let visibleFrames: [NativeBrowserPaneFrame]
    let layoutRevision: UInt64
  }
  private var preparedPaneInput: PreparedPaneInput?
  // The revision last published to the input presenter, not merely laid out.
  private(set) var paneInputConfigurationRevision: UInt64?
  var debugSidebarPaneInputSlotId: String? { sidebarPaneGeometry?.slot.id }
  private enum PaneChromePresentation { case idle, retained, handingOff }
  private var paneChromePresentation = PaneChromePresentation.idle
  private let paneControlVisibility = RadiusNativePaneControlVisibility()
  var onPanePreviewRequest: ((String, Int) -> Void)?
  func updatePanePreview(operation: String, dataURI: String?) -> Bool {
    return paneDragPresenter?.updatePreview(operation: operation, dataURI: dataURI) ?? false
  }
  private func publishPreparedPaneInput() {
    let configuration = isSpacePresented ? preparedPaneInput?.configuration : nil
    sidebarPaneGeometry = isSpacePresented ? preparedPaneInput?.sidebarGeometry : nil
    paneInputConfigurationRevision = configuration?.projection.snapshot.revision
    paneDragPresenter?.configure(configuration,
      visibleFrames: isSpacePresented ? preparedPaneInput?.visibleFrames ?? [] : [],
      layoutRevision: preparedPaneInput?.layoutRevision ?? 0)
  }
  private var splitPaneOmniboxActivationViews: [String: RadiusNativeOmniboxActivationView] = [:]
  private var splitPaneSplitControlViews: [String: RadiusNativeSplitControlView] = [:]
  private var splitPanePwaInstallControlViews: [String: RadiusNativePwaInstallControlView] = [:]
  private var splitPaneExtensionToolbarViews: [String: RadiusNativeExtensionToolbarView] = [:]
  private var splitPaneTerminalControlViews: [String: RadiusNativeTerminalControlView] = [:]
  private var splitPaneDiffControlViews: [String: RadiusNativeDiffControlView] = [:]
  private var splitPaneBookmarkControlViews: [String: RadiusNativeBookmarkControlView] = [:]
  private var splitPaneBookmarksBarViews: [String: RadiusNativeBookmarksBarView] = [:]
  private var splitPaneSiteControlViews: [String: RadiusNativeSiteControlView] = [:]
  private var splitPaneCloseSplitControlViews: [String: RadiusNativeCloseSplitControlView] = [:]
  private var splitResizeHandleViews: [String: RadiusNativeSplitResizeHandleView] = [:]
  private var splitResizeDividerGeometry: [String: RadiusNativeSplitDividerGeometry] = [:]
  private var pendingSplitResize: RadiusNativePendingSplitResize?
  private var splitResizeSizeOverrides: [String: [Double]] = [:]
  private var presentationItems: [RadiusTabPresentationItem] = []
  private var sidebarReconciliationKey: RadiusNativeSidebarReconciliationKey?
  private var sidebarAccessibilityKey: RadiusNativeSidebarAccessibilityKey?
  private weak var accessibilitySelectedChild: NSView?
  private(set) var debugAccessibilityStructureUpdateCount = 0
  private var sidebarScene: RadiusSidebarScene?
  private var sidebarSceneCache = RadiusSidebarSceneCache()
  private var isAttached = false
  private var draggedItemID: String?
  private var dragSourceItem: RadiusTabPresentationItem?
  private var dragPresentation: RadiusTabDragPresentation?
  // AppKit's mouse-down receiver must remain attached and unchanged until up.
  // Projected rows (including a split's residual leaf) are separate views.
  private var dragEventRow: RadiusNativeTabRowView?
  private var dragGhostView: RadiusNativeTabRowView?
  private var dragLanding: (ghost: RadiusNativeTabRowView, source: RadiusNativeTabRowView,
                            landing: RadiusNativeTabRowView?)?
  private var dragProjectedGhostRowID: String?
  private var dragProjectedScene: RadiusSidebarScene?
  private var dragProjectedState: RadiusNativeBrowserShellState?
  private var dragProjectionCache = RadiusTabDragProjectionCache()
  private var groupDragProjectionCache = RadiusGroupDragProjectionCache()
  var performSpaceSwipeHaptic: () -> Void = {
    NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
  }

  var performTabReorderHaptic: () -> Void = {
    NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
  }
  private var dragProjectedPreviewGroupId: String?
  private var pendingTabProjection: RadiusNativePendingTabProjection?
  private var groupDragOverlayView: RadiusNativeGroupDragOverlayView?
  private var groupDragOverlaySnapshotFrames: [String: CGRect] = [:]
  private var groupDragOverlayStartFrame: CGRect = .zero
  private var dragGhostStartFrame: CGRect = .zero
  private var dragGhostTargetFrame: CGRect?
  private var dragStartPoint: NSPoint = .zero
  private var dragStartFrameInRoot: CGRect = .zero
  private var draggedGroupRootFrames: [String: CGRect] = [:]
  private var draggedGroupSurfaceFrameInRoot: CGRect?
  private var dragCanonicalItems: [RadiusTabPresentationItem] = []
  private var dragCanonicalGroupSurfaceFrames: [String: CGRect] = [:]
  private var dragTargetIndex: Int?
  private var dragAcceptedTabDrop: RadiusResolvedTabDrop?
  private var dragAcceptedGroupDrop: RadiusResolvedGroupDrop?
  private var dragProjectedFrames: [String: CGRect] = [:]
  private var interactionMachine = RadiusTabInteractionMachine()
  private var tabPlacementMachine = RadiusTabDragPlacementMachine()
  private var dragPlacementDecision: RadiusTabDragPlacementDecision?
  private var dragAllowedCollapsedGroupIDs = Set<String>()
  private var dragHitTestItems: [RadiusTabPresentationItem] = []
  private var dragDocumentItemIDs = Set<String>()
  private var dragDocumentOriginInRoot: CGPoint?
  private var lastDragWindowPoint: CGPoint?
  private var isUpdatingDragPresentation = false
  private var dragReevaluationPending = false
  private var dragAutoscroll: RadiusDragAutoscrollController?
  private var dragVelocityY: CGFloat = 0
  private var lastDragPoint: NSPoint = .zero
  private var lastDragTimestamp: CFTimeInterval = 0
  private var dragTearOutOperationId: String?
  private var dragTearOutSequence = 0
  private var dragTearOutTabId: Int?
  private let dragCoordinator = RadiusNativeDragCoordinator()
  private var sidebarDragSession: RadiusNativeDragSession?
  private var sidebarPaneGeometry: (slot: RadiusNativeTabSlot, bounds: CGRect, frames: [String: CGRect])?
  private var sidebarPanePlacement: RadiusNativeSidebarPanePlacement?
  /// The tab a mouse-down displaced by selecting another one. Consumed by the
  /// drag that grows out of that press; cleared by any other press.
  private var pressPriorActiveTabId: Int?
  /// Previous tab of the current sidebar drag, restored once the dragged tab
  /// leaves the sidebar so split targets sit over the page the user was on.
  private var dragPriorActiveTabId: Int?
  private(set) var dragRestoredPriorTab = false
  var debugDragPriorActiveTabId: Int? { dragPriorActiveTabId }
  /// The restore is a renderer round trip. A pane drop resolved before its
  /// state arrives would target the dragged tab's own page, so a release
  /// over the page waits for it and resolves the release point again.
  private enum DragRestoreProgress: Equatable {
    case idle
    case requested(commandId: String, renderedRevision: Int)
    case accepted(nativeRevision: Int?, renderedRevision: Int)
    case settled
  }
  private var dragRestoreProgress = DragRestoreProgress.idle
  private var pendingSidebarPaneRelease: (item: RadiusTabPresentationItem, point: NSPoint, sessionID: String)?
  /// Bounds a restore that never answers; the drag then returns to its source.
  var sidebarPaneReleaseRestoreTimeout: TimeInterval = 1.5
  var debugAwaitingRestoreBeforePaneRelease: Bool { pendingSidebarPaneRelease != nil }
  private var sidebarPaneTransaction: (client: NativeBrowserClient, snapshot: NativeBrowserSnapshot)?
  private let sidebarPaneCue = RadiusNativeSidebarPaneCue()
  private struct PaneTearOutSource {
    let session: RadiusNativeDragSession
    let tabID: Int
    let ghost: RadiusNativeTabRowView
    var point: CGPoint
    var frame: CGRect
    var sequence = 0
    var terminal: RadiusNativeTabTearOutPhase?
  }
  private var paneTearOutSources: [String: PaneTearOutSource] = [:]
  private var dragTearOutPreviewClaimed: Bool { sidebarDragSession?.floatingClaimed == true }
  private struct FinishingTearOutSource {
    let tabID: Int
    let commandID: String
    let pointer: CGPoint
    var frame: CGRect
    let ghost: RadiusNativeTabRowView
    let sourceRow: RadiusNativeTabRowView?
    let session: RadiusNativeDragSession
    var claimed: Bool { session.floatingClaimed }
    var docked = false
    var landingRow: RadiusNativeTabRowView?
  }
  private var finishingTearOutSources: [String: FinishingTearOutSource] = [:]
  private lazy var sidebarPreviewSession = RadiusNativeSidebarPreviewSession(coordinator: dragCoordinator)
  private var tearOutTargetPreview: RadiusNativeTearOutTargetPreview? { sidebarPreviewSession.preview }
  private var paneSidebarPreviewSessionID: String? { sidebarPreviewSession.paneSessionID }
  private var tearOutTargetGhostView: RadiusNativeTabRowView?
  private var collapsedSidebarOverlayVisible = false
  private var collapsedSidebarOverlayCanResumeOnHover = false
  private var collapsedSidebarOverlayHideWorkItem: DispatchWorkItem?
  private var collapsedGroupDwellID: String?
  private var collapsedGroupDwellWorkItem: DispatchWorkItem?
  private var sidebarPresentationState: RadiusNativeSidebarPresentationState
  private var sidebarLayoutReservationRelay: RadiusNativeSidebarLayoutReservationRelay
  private var reducedMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
  private var lastScrolledActiveTabId: Int?
  private var pendingCommandActions: [String: RadiusNativeIntentAction] = [:]
  private var pendingCommandTabIds: [String: Int] = [:]
  private var pendingCommandOrder: [String] = []
  private var transientSplitResizeCommandSessions: [String: String] = [:]
  private var transientSplitResizeCommandOrder: [String] = []
  private var hoverCardSession: RadiusNativeTabHoverCardSession?
  private var hoverCardSelection = RadiusNativeTabHoverSelection()
  private weak var pointerHoveredRow: RadiusNativeTabRowView?
  var onNativeHoverInvalidated: (() -> Void)?
  private var hoverRootBounds = CGRect.zero
  private var splitMenuSession: RadiusNativeSplitMenuSession?
  private weak var splitMenuSourceView: NSView?
  private var nativeSplitMenuSourceEnvelope: RadiusNativeShellIntentEnvelope?
  private var nativeSplitMenuRequest: RadiusNativeSplitMenuRequest?
  private var pendingSplitMenuPresentation: RadiusNativePendingSplitMenuPresentation?
  private var bookmarkPopoverSession: RadiusNativeBookmarkPopoverSession?
  private weak var bookmarkPopoverSourceView: NSView?
  private var permissionPopoverSession: RadiusNativePermissionPopoverSession?
  private weak var permissionPopoverSourceView: NSView?
  private var findInPageSession: RadiusNativeFindInPageSession?
  private var downloadsPopoverSession: RadiusNativeDownloadsPopoverSession?
  private var passwordSavePromptSession: RadiusNativePasswordSavePromptSession?
  private var chooserDialogSession: RadiusNativeChooserDialogSession?
  private var addProjectDialogSession: RadiusNativeAddProjectDialogSession?
  private var renameSheetSession: RadiusNativeRenameSheetSession?
  private weak var inlineRenameTitle: RadiusNativeInlineTabTitle?
  private var inlineRenameTabId: Int?
  private var pendingTabRenames: [Int: (commandId: String, value: String, sequence: Int)] = [:]
  private var renameSequence = 0
  private var hasPendingRenameTitles = false
  private var commandFailureMessage: String?
  private var commandFailureAction: RadiusNativeIntentAction?
  private var trafficLights: RadiusNativeTrafficLights?
  private var enteringSystemFullscreen = false
  private var originalTrafficLightVisibility: [(NSWindow.ButtonType, Bool)] = []
  private var geometrySequence = 0
  private var lastGeometryLayout: RadiusNativeBrowserGeometryLayout?
  private var lastGeometryLayoutRevision: Int?
  private var lastGeometryNativeLayoutRevision: Int?
  private var lastSplitViewports: [RadiusNativeBrowserSplitViewportGeometry] = []
  private var lastManagedViewportTargetWebContentsIds: [Int] = []
  private var lastVisibleViewportTargetWebContentsIds: [Int] = []
  private var lastSpaceCreationActive = false
  private var lastNativeBlankTabIDs: Set<Int> = []
  private var lastTearOutTargetLayout: RadiusNativeTearOutTargetLayout?
  private var permissionPromptPresentationGate = RadiusNativePermissionPromptPresentationGate()
  private var activePaneToolbarPresentation: RadiusNativeSinglePaneLayout?
  private var activePaneToolbarGeometry: RadiusNativeToolbarGeometryLayout?
  private var activePaneToolbarTargetTabId: Int?
  private var activePaneToolbarTargetCellId: String?

  var debugDragPlacement: RadiusTabDragPlacement? { dragPlacementDecision?.placement }
  var debugDragGhostItem: RadiusTabPresentationItem? { dragGhostView?.item }
  var debugDragGhostFrame: CGRect? { dragGhostView?.frame }
  var debugDragGhostHidden: Bool { dragGhostView?.isHidden ?? true }
  var debugDragTargetFrame: CGRect? { dragGhostTargetFrame }
  var debugGroupDragOverlayAttached: Bool { groupDragOverlayView?.superview != nil }
  var debugGroupDragOverlayIsFlipped: Bool { groupDragOverlayView?.isFlipped == true }
  var debugGroupDragOverlaySnapshotFrames: [String: CGRect] { groupDragOverlaySnapshotFrames }
  var debugHasPendingTabProjection: Bool { pendingTabProjection != nil }
  var debugSplitPaneNavigationViewCount: Int { splitPaneNavigationViews.count }
  var debugSplitTitleHeaderCount: Int { splitTitleHeaders.count }
  func debugSplitTitleHeader(tabId: Int) -> RadiusNativeSplitTitleHeader? {
    guard let pane = pendingSplitTitleHeaders.first(where: { $0.presentation.tabId == tabId })?.presentation else { return nil }
    return splitTitleHeaders[splitPaneNavigationKey(cellId: pane.cellId, tabId: tabId)]
  }
  var debugSplitResizeHandleCount: Int { splitResizeHandleViews.count }
  var debugSplitPaneOmniboxActivationViewCount: Int {
    splitPaneOmniboxActivationViews.count
  }
  var debugSplitPaneCloseSplitControlViewCount: Int {
    splitPaneCloseSplitControlViews.count
  }
  var debugSplitPaneSplitControlViewCount: Int {
    splitPaneSplitControlViews.count
  }
  var debugSplitPaneBookmarkControlViewCount: Int {
    splitPaneBookmarkControlViews.count
  }
  var debugSplitPanePwaInstallControlViewCount: Int {
    splitPanePwaInstallControlViews.count
  }
  var debugSplitPaneExtensionToolbarViewCount: Int {
    splitPaneExtensionToolbarViews.count
  }
  var debugSplitPaneTerminalControlViewCount: Int {
    splitPaneTerminalControlViews.count
  }
  var debugSplitPaneDiffControlViewCount: Int {
    splitPaneDiffControlViews.count
  }

  var debugSplitPaneSiteControlViewCount: Int {
    splitPaneSiteControlViews.count
  }
  var debugBookmarkControlIsHidden: Bool { bookmarkControlView.isHidden }
  var debugSiteControlIsHidden: Bool { siteControlView.isHidden }
  var debugPendingSplitResizeSessionId: String? { pendingSplitResize?.sessionId }
  var debugPendingSplitResizeSizes: [Double]? { pendingSplitResize?.sizes }
  var debugPendingCommandCount: Int { pendingCommandActions.count }

  var debugDiffControlEnabled: Bool { diffControlView.debugButtonEnabled }
  var debugSidebarDiffEnabled: Bool {
    activePaneToolbarPresentation?.diffActionVisible == true &&
      activePaneToolbarPresentation?.diffActionEnabled == true &&
      !isCommandPending(.openProjectGitDiff, tabId: activePaneToolbarTargetTabId)
  }
  func debugPerformSidebarDiff() {
    guard debugSidebarDiffEnabled, let id = activePaneToolbarTargetTabId else { return }
    emit(.openProjectGitDiff(tabId: id, cellId: activePaneToolbarTargetCellId))
  }
  var debugSidebarAddressFrame: CGRect { RadiusNativeSidebarBrowserGeometry.address(sidebarWidth: CGFloat(metrics.sidebarWidth), sidebarOnRight: state.sidebarOnRight, floating: sidebarCollapsed) }
  var debugSidebarPageActionPresentation: RadiusNativeSinglePaneLayout? { activePaneToolbarPresentation }
  var debugPwaInstallControlEnabled: Bool { pwaInstallControlView.debugButtonEnabled }
  var debugCommandFailureMessage: String? { commandFailureMessage }
  var debugTearOutTargetPreview: RadiusNativeTearOutTargetPreview? { tearOutTargetPreview }
  var debugTearOutTargetGhostFrame: CGRect? {
    guard let ghost = tearOutTargetGhostView, let superview = ghost.superview else { return nil }
    return superview.convert(ghost.frame, to: rootView)
  }
  var debugSidebarFrameInRoot: CGRect { sidebarView.frame }
  var debugSidebarOpacity: CGFloat { sidebarView.alphaValue }
  var debugCollapsedSidebarOverlayVisible: Bool { collapsedSidebarOverlayVisible }
  var debugFloatingSidebarVisible: Bool { floatingSidebarPresented && !floatingSidebarBackdrop.isHidden }
  var debugSidebarCollapsed: Bool { sidebarPresentationState.sidebarCollapsed }
  var debugVisiblePreviewGroupIds: Set<String> {
    Set(
      groupBackgroundViews.compactMap { groupId, view in
        view.alphaValue > 0.5 ? groupId : nil
      })
  }

  func debugProjectedFrame(for id: String) -> CGRect? {
    dragProjectedFrames[id]
  }

  func debugSetReducedMotion(_ enabled: Bool) {
    reducedMotion = enabled
    if enabled { selectedTabRevealScroll.finish() }
    if enabled { finishDragLanding() }
    if enabled { sidebarPageView.transitionOwner?.cancel(); spaceTransition.cancel(); spacePageHost?.settle() }
  }

  /// Page live native chrome; the profile's Chromium runtime never changes
  /// owners. Fixed URL/navigation/footer controls are outside the page viewport.
  func transitionSpace(from source: RadiusNativeBrowserShellController, direction: Int) -> Bool {
    guard source !== self, isAttached, source.isAttached else { return false }
    // A fast Cancel → switch can reach this handoff before the local draft
    // pager settles. Release that presentation owner before leasing its live
    // page across windows; two clocks must never move the same page tree.
    source.dismissSpaceCreation(animated: false)
    dismissSpaceCreation(animated: false)
    let collapsedChanged = inheritSpaceSidebarPresentation(from: source)
    rootView.layoutSubtreeIfNeeded()
    layoutChrome(animated: false)
    publishSpaceSidebarPresentation(collapsedChanged: collapsedChanged)
    guard !reducedMotion, !source.reducedMotion,
      sidebarPresented, source.sidebarPresented,
      !state.contentFullscreen, !source.state.contentFullscreen else {
      source.sidebarPageView.transitionOwner?.cancel(); spaceTransition.cancel(); return false
    }
    guard source.sidebarView.bounds.size == sidebarView.bounds.size else {
      source.sidebarPageView.transitionOwner?.cancel(); spaceTransition.cancel(); return false
    }
    source.clearTabPointerHover(); clearTabPointerHover()
    source.onNativeHoverInvalidated?(); onNativeHoverInvalidated?()
    source.spacePageRootBounds = source.rootView.bounds
    spacePageRootBounds = rootView.bounds
    let tint = source.windowBackdropView.presentedTintColors
    // Capture tint before the old flight relinquishes its background callback.
    let started = spaceTransition.start(in: sidebarView, outgoing: source.sidebarPageView,
      incoming: sidebarPageView, direction: direction, reducedMotion: reducedMotion,
      onProgress: { [weak self] progress in self?.windowBackdropView.updateSpaceTint(progress: progress) },
      onFinish: { [weak self] in self?.windowBackdropView.finishSpaceTint() })
    if started { windowBackdropView.prepareSpaceTint(from: tint) }
    return started
  }

  /// A native presentation lease, independent of the profile/session owner.
  /// Both shells must already be mounted in the same NSWindow. This never
  /// reparents Chromium views or changes the window's key/fullscreen state.
  func presentSpace(from source: RadiusNativeBrowserShellController, direction: Int) -> Bool {
    guard source !== self, isAttached, source.isAttached,
      let window = parentWindow, source.parentWindow === window,
      source.isSpacePresented, !isSpacePresented,
      window.attachedSheet == nil else { return false }
    let collapsedChanged = inheritSpaceSidebarPresentation(from: source)
    if !spaceCreationActive && draggedItemID == nil && pendingTabProjection == nil,
      retainedSpaceLayout == currentSpaceLayout {
      // Hidden shells already lay out model updates. Reusing that completed
      // layout avoids row reconciliation and native geometry publication on
      // every warm swipe. Any deferred layout, resize or sidebar change misses.
      spaceLayoutReuseCount += 1
    } else {
      layoutChrome(animated: false)
    }
    let dismissStart = performanceTrace.beginSpan()
    // A committed sidebar drop can still own retained surfaces while settling.
    // Revoke that presentation lease before hiding the outgoing Space.
    source.paneDragPresenter?.cancel()
    source.paneInsertionPresenter?.cancel()
    source.paneResizePresenter?.cancel()
    source.dismissTransientSpaceUI(preservingSidebar: true)
    performanceTrace.finishSpan(.spaceDismiss, startedAt: dismissStart, nativeRevision: state.nativeRevision)
    let prepareStart = performanceTrace.beginSpan()
    source.prepareSpacePageHost()
    prepareSpacePageHost()
    let tint = source.windowBackdropView.presentedTintColors
    let animated = !reducedMotion && !source.reducedMotion && sidebarPresented && source.sidebarPresented
      && !state.contentFullscreen && !source.state.contentFullscreen
      && sidebarView.bounds.size == source.sidebarView.bounds.size
    if animated { windowBackdropView.prepareSpaceTint(from: tint) }
    _ = spacePageHost?.select(sidebarPageView, direction: direction, animated: animated,
      onProgress: { [weak self] in self?.windowBackdropView.updateSpaceTint(progress: $0) },
      onFinish: { [weak self] in self?.windowBackdropView.finishSpaceTint() })
    performanceTrace.finishSpan(.spacePrepare, startedAt: prepareStart, nativeRevision: state.nativeRevision)
    let visibilityStart = performanceTrace.beginSpan()
    source.isSpacePresented = false
    source.stopPaneColorObservation()
    source.publishPreparedPaneInput()
    source.setTabShortcutHintsHeld(false)
    source.rootView.isHidden = true
    source.paneBackingView.isHidden = true
    source.rootView.setAccessibilityHidden(true)
    source.updateSpaceOverlayPresentation()
    isSpacePresented = true
    // A warm hidden layout is reusable, but its input presenter was suspended.
    // Rebind the prepared geometry without reconciling every row again.
    publishPreparedPaneInput()
    rootView.isHidden = state.contentFullscreen
    synchronizeTabShortcutHints()
    paneBackingView.isHidden = rootView.isHidden || browserCardChromePlan == nil
    rootView.setAccessibilityHidden(state.contentFullscreen)
    updateSpaceOverlayPresentation()
    updateNativeWindowChrome()
    publishSpaceSidebarPresentation(collapsedChanged: collapsedChanged)
    updatePaneColorObservation()
    performanceTrace.finishSpan(.spaceVisibility, startedAt: visibilityStart, nativeRevision: state.nativeRevision)
    // Reduced Motion can finish the pager before this shell becomes presented.
    reconcileTabPointerHover()
    return true
  }

  /// The inset/pinned presentation belongs to the visible window, not to the
  /// profile's tab tree. Adopt it before paging (including Reduced Motion), so
  /// the destination cannot flash its stale hidden/pinned sidebar. Section
  /// expansion and persisted preferences remain owned by each shell.
  private func inheritSpaceSidebarPresentation(from source: RadiusNativeBrowserShellController) -> Bool {
    // The active shell changes mid-gesture. Carry its horizontal tail so a
    // single swipe cannot scroll the destination's footer or trigger again.
    spaceSwipe = source.spaceSwipe
    source.spaceSwipe.reset()
    source.collapsedSidebarOverlayHideWorkItem?.cancel()
    source.collapsedSidebarOverlayHideWorkItem = nil
    collapsedSidebarOverlayHideWorkItem?.cancel()
    collapsedSidebarOverlayHideWorkItem = nil
    let collapsedChanged = sidebarCollapsed != source.sidebarCollapsed
    sidebarPresentationState.sidebarCollapsed = source.sidebarCollapsed
    sidebarPresentationState.sidebarWidth = source.sidebarPresentationState.sidebarWidth
    sidebarPresentationState = sidebarPresentationState.clamped(
      minimumWidth: state.sidebarMinimumWidth, maximumWidth: Double(metrics.sidebarMaximumWidth))
    collapsedSidebarOverlayVisible = sidebarCollapsed && source.collapsedSidebarOverlayVisible
      && !source.state.contentFullscreen && !state.contentFullscreen
    collapsedSidebarOverlayCanResumeOnHover = false
    // An old destination hide/reveal animation must not resume after handoff.
    // Only settle the outer chrome; the live space pager retains its own motion.
    dockingFloatingSidebar = false
    motionCoordinator.remove(key: "chrome:sidebar")
    return collapsedChanged
  }

  private func publishSpaceSidebarPresentation(collapsedChanged: Bool) {
    if collapsedChanged { emit(.setSidebarCollapsed(collapsed: sidebarCollapsed)) }
    publishSidebarLayoutReservationIfNeeded()
  }

  @discardableResult
  func setSpacePresented(_ presented: Bool) -> Bool {
    guard isAttached, parentWindow?.attachedSheet == nil else { return false }
    prepareSpacePageHost(presented: presented)
    if isSpacePresented == presented { return true }
    if !presented {
      paneDragPresenter?.cancel()
      paneInsertionPresenter?.cancel()
      paneResizePresenter?.cancel()
      sidebarPageView.transitionOwner?.cancel(); spaceTransition.cancel()
      dismissTransientSpaceUI()
    }
    isSpacePresented = presented
    updatePaneColorObservation()
    synchronizeTabShortcutHints()
    spacePageHost?.setPresented(sidebarPageView, presented)
    rootView.isHidden = !presented || state.contentFullscreen
    paneBackingView.isHidden = rootView.isHidden || browserCardChromePlan == nil
    rootView.setAccessibilityHidden(!presented || state.contentFullscreen)
    updateSpaceOverlayPresentation()
    if presented { updateNativeWindowChrome(); layoutChrome(animated: false) }
    else { publishPreparedPaneInput() }
    reconcileTabPointerHover()
    return true
  }

  private func stationarySpaceElements() -> [RadiusNativeSpaceStationaryElement] {
    guard draggedItemID == nil, dragLanding == nil, !spaceCreationActive,
      let scene = sidebarScene else { return [] }
    var elements: [RadiusNativeSpaceStationaryElement] = []
    func append(_ content: [[String]], views: [NSView]) {
      guard let view = views.first, !view.isHidden, view.alphaValue == 1 else { return }
      let frame = view.convert(view.bounds, to: sidebarPageView)
      guard !frame.isEmpty, RadiusNativeSpaceTransition.region(in: sidebarPageView.bounds).contains(frame) else { return }
      // A scrolled/clipped placeholder must not match a fully visible one.
      var ancestor = view.superview
      while let parent = ancestor, parent !== sidebarPageView {
        if parent.isHidden || (parent.clipsToBounds
          && !parent.bounds.contains(view.convert(view.bounds, to: parent))) { return }
        ancestor = parent.superview
      }
      elements.append(.init(content: content, frame: frame, views: views))
    }
    // Pinned rows travel with their Space, including identical destinations.
    // Counter-translating the row leaves its favicon fixed while the separately
    // composited tile background moves. Keep stationary matching to list chrome.
    if let item = scene.chromeItems.first(where: { $0.kind == .projectsEmpty }),
      let view = chromeViews[item.id], !isCommandPending(.addProject) {
      append([["projects-empty", item.title, String(item.enabled), String(state.dark)]], views: [view])
      append([["projects-empty-header", String(sidebarPresentationState.projectsCollapsed), String(state.dark)]],
        views: [projectsHeaderView])
    }
    // Three fixed lookups keep shared list chrome independent of tab count.
    // Reuse live layers: no snapshots, duplicate controls, or layout on a tick.
    for id in ["projects-tabs-boundary", "tabs-header", "new-tab"] {
      guard let view = chromeViews[id] else { continue }
      let item = view.item
      append([[item.kind.rawValue, item.title, String(item.enabled),
        String(view.dark), String(view.paletteActive)]], views: [view])
    }
    return elements
  }

  private func prepareSpacePageHost(presented: Bool? = nil) {
    guard spacePageHost == nil, let window = parentWindow else { return }
    let host = RadiusNativeSpacePageHost.forWindow(window)
    spacePageHost = host
    sidebarPageView.stationaryElements = { [weak self] in self?.stationarySpaceElements() ?? [] }
    sidebarPageView.addressBarParts = { [weak self] in
      guard let self else { return [] }
      var parts = self.urlBarSurfaces.sidebarAddressParts
      for (kind, view) in [("search", self.sidebarSearchContainer),
        ("page", self.sidebarPageButton), ("copy", self.sidebarCopyButton)] where !view.isHidden && !view.bounds.isEmpty {
        parts.append(.init(view: view, controls: [kind], material: view === self.sidebarSearchContainer ? self.sidebarSearchGlass : nil))
      }
      return parts
    }
    sidebarPageView.onCreationTranslation = { [weak self] x in
      guard let self, self.creationHeaderTranslation != x else { return }
      self.presentCreationHeader(translation: x)
    }
    host.register(sidebarPageView, in: sidebarView, presented: presented ?? isSpacePresented, spacesView: spacesView,
      backdrop: windowBackdropView, floatingBackdrop: floatingSidebarBackdrop.material,
      setSidebarWidth: { [weak self] width in self?.prepareSidebarWidthForSwipe(width) })
    host.register(spaceCreationPage, in: sidebarView, presented: false)
    updateSpacePageEligibility()
    // Keep native interaction surfaces above the permanently mounted pages.
    // Only this small subtree is separated; neither it nor the pages moves on
    // a warm switch. Geometry is identical to the profile's chrome root.
    if let container = rootView.superview {
      let overlay = RadiusNativeShellRootView(frame: rootView.frame)
      overlay.autoresizingMask = [.width, .height]
      overlay.wantsLayer = true
      overlay.layer?.zPosition = 2_002
      overlay.identifier = .init("radius.space.overlays.\(state.shellId)")
      container.addSubview(overlay, positioned: .above, relativeTo: nil)
      window.setAccessibilityChildren((window.accessibilityChildren() ?? []) + [overlay])
      // Retained pages sit above rootView for AppKit hit testing. Keep the
      // resize target above their scroll/background drag receivers as well;
      // tracking-area hover alone does not guarantee ownership of mouseDown.
      overlay.addSubview(sidebarResizeHandle)
      overlay.addSubview(omniboxEditorView)
      spaceOverlayRoot = overlay
      updateSpaceOverlayPresentation()
    }
  }

  private func updateSpacePageEligibility() {
    spacePageHost?.update(sidebarPageView, eligible: !state.contentFullscreen,
      spaceId: state.spaces.first(where: \.active)?.id, spaces: state.spaces,
      sidebarWidth: Double(metrics.sidebarWidth))
    spacePageHost?.update(spaceCreationPage, eligible: !state.contentFullscreen)
  }

  private func prepareSidebarWidthForSwipe(_ width: Double) {
    var presentation = sidebarPresentationState
    presentation.sidebarWidth = width
    presentation = presentation.clamped(
      minimumWidth: state.sidebarMinimumWidth, maximumWidth: Double(metrics.sidebarMaximumWidth))
    guard presentation != sidebarPresentationState else { return }
    sidebarPresentationState = presentation
    layoutChrome(animated: false)
  }

  private func updateSpaceOverlayPresentation() {
    guard let overlay = spaceOverlayRoot else { return }
    overlay.isHidden = !isSpacePresented || state.contentFullscreen
    overlay.setAccessibilityHidden(overlay.isHidden)
    if overlay.appearance?.name != rootView.effectiveAppearance.name { overlay.appearance = rootView.effectiveAppearance }
  }

  private func dismissTransientSpaceUI(preservingSidebar: Bool = false) {
    dismissSpaceCreation(animated: false)
    dismissWindowInteraction(preservingSidebar: preservingSidebar)
    omniboxEditorView.dismissActiveSession()
    sidebarPageActions.dismiss()
    hoverCardSession?.dismiss(); hoverCardSession = nil
    splitMenuSession?.dismiss(); splitMenuSession = nil
    bookmarkPopoverSession?.dismiss(); bookmarkPopoverSession = nil
    permissionPopoverSession?.dismiss(); permissionPopoverSession = nil
    permissionPopoverSourceView = nil
    findInPageSession?.dismiss(animated: false); findInPageSession = nil
    _ = downloadsPopoverSession?.dismiss(); downloadsPopoverSession = nil
    _ = passwordSavePromptSession?.dismiss(notify: .dismiss); passwordSavePromptSession = nil
    _ = chooserDialogSession?.dismiss(notify: .cancel); chooserDialogSession = nil
    _ = addProjectDialogSession?.dismiss(notify: .cancel); addProjectDialogSession = nil
  }

  var debugSelectionGlideFrame: CGRect? { selectionGlide.selectedID == nil ? nil : selectionGlide.frame }
  var debugSelectionGlideAnimating: Bool { selectionGlide.isAnimating }
  var debugDragSessionID: String? { dragCoordinator.current?.id }
  var debugDragArtifact: RadiusNativeDragSession.Artifact { dragCoordinator.current?.artifact ?? .none }

  func debugPerformSplitPaneNavigation(tabId: Int, action: String) -> Bool {
    guard let view = splitPaneNavigationViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value else { return false }
    switch action {
    case "back":
      view.debugPerformNavigateBack()
    case "forward":
      view.debugPerformNavigateForward()
    case "reload":
      view.debugPerformReload()
    case "toggle-sidebar":
      view.debugPerformToggleSidebar()
    default:
      return false
    }
    return true
  }

  func debugPerformSplitPaneOmniboxActivation(tabId: Int) -> Bool {
    guard let view = splitPaneOmniboxActivationViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value else { return false }
    view.debugPerformActivate()
    return true
  }

  func debugSplitPaneOmniboxDisplayString(tabId: Int) -> String? {
    splitPaneOmniboxActivationViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.debugDisplayString
  }

  func debugSplitPaneOmniboxAccessibilityIdentifier(tabId: Int) -> String? {
    splitPaneOmniboxActivationViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.debugAccessibilityIdentifier
  }

  func debugSplitPaneOmniboxIsHidden(tabId: Int) -> Bool? {
    splitPaneOmniboxActivationViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.isHidden
  }

  func debugPerformSplitPaneCloseSplit(tabId: Int) -> Bool {
    if let header = debugSplitTitleHeader(tabId: tabId) {
      return header.perform(.close)
    }
    guard let view = splitPaneCloseSplitControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value else { return false }
    view.debugPerformCloseSplit()
    return true
  }

  func debugSplitPaneCloseSplitAccessibilityIdentifier(tabId: Int) -> String? {
    splitPaneCloseSplitControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.debugAccessibilityIdentifier
  }

  func debugSplitPaneCloseSplitIsHidden(tabId: Int) -> Bool? {
    splitPaneCloseSplitControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.isHidden
  }

  func debugPerformSplitPaneSplitControl(tabId: Int) -> Bool {
    guard let view = splitPaneSplitControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value else { return false }
    view.debugPerformOpenMenu()
    return true
  }

  func debugNativeSplitMenuSource() -> (tabId: Int, cellId: String?)? {
    guard nativeSplitMenuSourceEnvelope != nil,
      let tabId = splitMenuSession?.sourceTabIdForTest
    else { return nil }
    return (tabId, splitMenuSession?.sourceCellIdForTest)
  }

  func debugSplitPaneSplitControlAccessibilityIdentifier(tabId: Int) -> String? {
    splitPaneSplitControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.debugAccessibilityIdentifier
  }

  func debugSplitPaneSplitControlIsHidden(tabId: Int) -> Bool? {
    splitPaneSplitControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.isHidden
  }

  func debugPerformSplitPaneBookmark(tabId: Int) -> Bool {
    guard let view = splitPaneBookmarkControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value else { return false }
    view.debugPerformOpenBookmark()
    return true
  }

  func debugPerformSplitPanePwaInstall(tabId: Int) -> Bool {
    guard let view = splitPanePwaInstallControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value else { return false }
    view.debugPerformInstall()
    return true
  }

  func debugSplitPanePwaInstallAccessibilityIdentifier(tabId: Int) -> String? {
    splitPanePwaInstallControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.debugAccessibilityIdentifier
  }

  func debugSplitPanePwaInstallIsHidden(tabId: Int) -> Bool? {
    splitPanePwaInstallControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.isHidden
  }

  func debugPerformSplitPaneExtensionAction(tabId: Int, extensionId: String) -> Bool {
    guard let view = splitPaneExtensionToolbarViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value else { return false }
    view.debugPerformExecute(extensionId: extensionId)
    return true
  }

  func debugSplitPaneExtensionAccessibilityIdentifiers(tabId: Int) -> [String]? {
    splitPaneExtensionToolbarViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.debugAccessibilityIdentifiers
  }

  func debugSplitPaneExtensionToolbarIsHidden(tabId: Int) -> Bool? {
    splitPaneExtensionToolbarViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.isHidden
  }

  func debugPerformSplitPaneTerminal(tabId: Int) -> Bool {
    guard let view = splitPaneTerminalControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value else { return false }
    view.debugPerformToggleTerminal()
    return true
  }

  func debugSplitPaneTerminalAccessibilityIdentifier(tabId: Int) -> String? {
    splitPaneTerminalControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.debugAccessibilityIdentifier
  }

  func debugSplitPaneTerminalIsHidden(tabId: Int) -> Bool? {
    splitPaneTerminalControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.isHidden
  }

  func debugPerformSplitPaneDiff(tabId: Int) -> Bool {
    guard let view = splitPaneDiffControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value else { return false }
    view.debugPerformOpenDiff()
    return true
  }

  func debugSplitPaneDiffAccessibilityIdentifier(tabId: Int) -> String? {
    splitPaneDiffControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.debugAccessibilityIdentifier
  }

  func debugSplitPaneDiffIsHidden(tabId: Int) -> Bool? {
    splitPaneDiffControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.isHidden
  }









  func debugSplitPaneBookmarkAccessibilityIdentifier(tabId: Int) -> String? {
    splitPaneBookmarkControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.debugAccessibilityIdentifier
  }

  func debugSplitPaneBookmarkIsHidden(tabId: Int) -> Bool? {
    splitPaneBookmarkControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.isHidden
  }

  func debugPerformSplitPaneSiteControl(tabId: Int) -> Bool {
    guard let view = splitPaneSiteControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value else { return false }
    view.debugPerformOpenMenu()
    return true
  }

  func debugSplitPaneSiteControlAccessibilityIdentifier(tabId: Int) -> String? {
    splitPaneSiteControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.debugAccessibilityIdentifier
  }

  func debugSplitPaneSiteControlIsHidden(tabId: Int) -> Bool? {
    splitPaneSiteControlViews.first(where: {
      $0.key.hasSuffix(":\(tabId)")
    })?.value.isHidden
  }

  func debugPerformSplitResize(
    splitId: String,
    beforeIndex: Int,
    delta: CGFloat
  ) -> Bool {
    let key = splitResizeHandleKey(splitId: splitId, beforeIndex: beforeIndex)
    guard let geometry = splitResizeDividerGeometry[key],
      let handle = splitResizeHandleViews[key],
      let parentWindow,
      !handle.isHidden
    else { return false }
    let startInRoot = handle.convert(
      CGPoint(x: handle.bounds.midX, y: handle.bounds.midY),
      to: rootView
    )
    // NSView.hitTest takes parent coordinates. A flipped root's center happens
    // to agree in both spaces, masking this error for a two-pane split.
    let hitPoint = rootView.convert(startInRoot, to: rootView.superview)
    guard rootView.hitTest(hitPoint) === handle else { return false }
    let start = rootView.convert(startInRoot, to: nil)
    let end = geometry.axis == .horizontal
      ? CGPoint(x: start.x + delta, y: start.y)
      : CGPoint(x: start.x, y: start.y - delta)
    let timestamp = ProcessInfo.processInfo.systemUptime
    guard let mouseDown = NSEvent.mouseEvent(
      with: .leftMouseDown,
      location: start,
      modifierFlags: [],
      timestamp: timestamp,
      windowNumber: parentWindow.windowNumber,
      context: nil,
      eventNumber: 0,
      clickCount: 1,
      pressure: 1
    ) else { return false }
    handle.mouseDown(with: mouseDown)

    let sampleCount = 30
    for sampleIndex in 1...sampleCount {
      let progress = CGFloat(sampleIndex) / CGFloat(sampleCount)
      let point = CGPoint(
        x: start.x + ((end.x - start.x) * progress),
        y: start.y + ((end.y - start.y) * progress)
      )
      guard let drag = NSEvent.mouseEvent(
        with: .leftMouseDragged,
        location: point,
        modifierFlags: [],
        timestamp: timestamp + (Double(sampleIndex) / 120),
        windowNumber: parentWindow.windowNumber,
        context: nil,
        eventNumber: sampleIndex,
        clickCount: 1,
        pressure: 1
      ) else { return false }
      handle.mouseDragged(with: drag)
    }
    guard let mouseUp = NSEvent.mouseEvent(
      with: .leftMouseUp,
      location: end,
      modifierFlags: [],
      timestamp: timestamp + (Double(sampleCount + 1) / 120),
      windowNumber: parentWindow.windowNumber,
      context: nil,
      eventNumber: sampleCount + 1,
      clickCount: 1,
      pressure: 0
    ) else { return false }
    handle.mouseUp(with: mouseUp)
    return pendingSplitResize?.commandId != nil
  }

  func debugPerformTabDrag(
    sourceTabId: Int,
    targetTabId: Int,
    targetPosition: String,
    durationMilliseconds: Double,
    sampleCount: Int
  ) -> Bool {
    guard isAttached,
      (sourceTabId != targetTabId || targetPosition.hasPrefix("tearout")),
      durationMilliseconds >= 0,
      sampleCount > 0,
      let parentWindow,
      let sourceRow = rowViews.values.first(where: { $0.item.kind != .groupHeader && $0.item.tabIds.contains(sourceTabId) }),
      let targetRow = rowViews.values.first(where: { $0.item.kind != .groupHeader && $0.item.tabIds.contains(targetTabId) })
    else { return false }

    let targetFraction: CGFloat
    switch targetPosition {
    case "before":
      targetFraction = 0.2
    case "after", "sidebar-reorder":
      targetFraction = 0.8
    case "tearout", "tearout-return", "tearout-morph", "tearout-split-left", "tearout-split-right":
      targetFraction = 0.5
    default:
      return false
    }

    let sourceView = sourceRow.contextMenuSourceView(forTabId: sourceTabId) ?? sourceRow
    let sourcePoint = sourceView.convert(
      CGPoint(x: sourceView.bounds.midX, y: sourceView.bounds.midY),
      to: nil
    )
    let targetPoint = targetPosition.hasPrefix("tearout-split-")
      ? CGPoint(x: targetPosition == "tearout-split-left"
        ? sidebarView.frame.maxX + 160 : rootView.bounds.maxX - 180,
        y: parentWindow.contentView?.bounds.midY ?? sourcePoint.y)
      : targetPosition.hasPrefix("tearout")
      ? CGPoint(x: sidebarView.frame.maxX + 360, y: sourcePoint.y)
      : targetRow.convert(
      CGPoint(x: targetRow.bounds.midX, y: targetRow.bounds.height * targetFraction),
      to: nil
    )
    let windowNumber = parentWindow.windowNumber

    func makeMouseEvent(_ type: NSEvent.EventType, at point: CGPoint) -> NSEvent? {
      NSEvent.mouseEvent(
        with: type,
        location: point,
        modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: windowNumber,
        context: nil,
        eventNumber: 0,
        clickCount: 1,
        pressure: type == .leftMouseUp ? 0 : 1
      )
    }

    guard let mouseDown = makeMouseEvent(.leftMouseDown, at: sourcePoint) else { return false }
    // Tear-out animation fixtures drive the real row receiver directly so a
    // non-activating, non-key test window need not steal desktop focus.
    func deliver(_ event: NSEvent) {
      guard targetPosition.hasPrefix("tearout") || targetPosition == "sidebar-reorder" else { parentWindow.sendEvent(event); return }
      switch event.type {
      case .leftMouseDown: sourceView.mouseDown(with: event)
      case .leftMouseDragged: sourceView.mouseDragged(with: event)
      case .leftMouseUp: sourceView.mouseUp(with: event)
      default: break
      }
    }
    deliver(mouseDown)

    let durationSeconds = durationMilliseconds / 1_000
    func dragProgress(_ elapsed: Double) -> Double {
      if targetPosition == "tearout-morph" {
        // Return to the actual press point: a fractional outward offset can
        // still be outside the sidebar when starting on the last split segment.
        let points: [(Double, Double)] = [(0, 0), (0.22, 0.8), (0.43, 0), (0.45, 0),
          (0.53, 0.8), (0.59, 0), (0.61, 0), (0.69, 0.8), (1, 0)]
        for i in 1..<points.count where elapsed <= points[i].0 {
          let a = points[i-1], b = points[i]
          return a.1 + (b.1-a.1) * (elapsed-a.0) / (b.0-a.0)
        }
        return 0
      }
      return targetPosition == "tearout-return" ? 1 - abs(2*elapsed - 1) : elapsed
    }
    if durationSeconds == 0 {
      for sampleIndex in 1...sampleCount {
        let elapsed = Double(sampleIndex) / Double(sampleCount)
        let progress = dragProgress(elapsed)
        let point = CGPoint(
          x: sourcePoint.x + (targetPoint.x - sourcePoint.x) * progress,
          y: sourcePoint.y + (targetPoint.y - sourcePoint.y) * progress
        )
        guard let mouseDragged = makeMouseEvent(.leftMouseDragged, at: point) else { return false }
        deliver(mouseDragged)
      }
      guard let mouseUp = makeMouseEvent(.leftMouseUp, at: targetPosition == "tearout-return" || targetPosition == "tearout-morph" ? sourcePoint : targetPoint) else { return false }
      deliver(mouseUp)
      return true
    }

    for sampleIndex in 1...sampleCount {
      let elapsed = Double(sampleIndex) / Double(sampleCount)
      let progress = dragProgress(elapsed)
      let point = CGPoint(
        x: sourcePoint.x + (targetPoint.x - sourcePoint.x) * progress,
        y: sourcePoint.y + (targetPoint.y - sourcePoint.y) * progress
      )
      let deadline = DispatchTime.now() + durationSeconds * elapsed
      DispatchQueue.main.asyncAfter(deadline: deadline) { [weak self, weak parentWindow] in
        guard self?.isAttached == true,
          let parentWindow,
          let mouseDragged = makeMouseEvent(.leftMouseDragged, at: point)
        else { return }
        deliver(mouseDragged)
        guard sampleIndex == sampleCount else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self, weak parentWindow] in
          guard self?.isAttached == true,
            let parentWindow,
            let mouseUp = makeMouseEvent(.leftMouseUp, at: point)
          else { return }
          deliver(mouseUp)
        }
      }
    }
    return true
  }

  func debugPerformTabKeyPress(tabId: Int, key: String) -> Bool {
    guard isAttached,
      let parentWindow,
      let row = rowViews.values.first(where: { $0.item.tabIds == [tabId] })
    else { return false }

    let keyCode: UInt16
    let characters: String
    switch key {
    case "enter":
      keyCode = 36
      characters = "\r"
    case "space":
      keyCode = 49
      characters = " "
    default:
      return false
    }

    guard parentWindow.makeFirstResponder(row),
      let event = NSEvent.keyEvent(
        with: .keyDown,
        location: row.convert(CGPoint(x: row.bounds.midX, y: row.bounds.midY), to: nil),
        modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: parentWindow.windowNumber,
        context: nil,
        characters: characters,
        charactersIgnoringModifiers: characters,
        isARepeat: false,
        keyCode: keyCode
      )
    else { return false }

    parentWindow.sendEvent(event)
    return parentWindow.firstResponder === row
  }

  func debugRowFrameInRoot(for id: String) -> CGRect? {
    guard let row = rowViews[id] else { return nil }
    return row.convert(row.bounds, to: rootView)
  }

  private var metrics: RadiusNativeTabMetrics {
    style.metrics(sidebarWidth: sidebarPresentationState.sidebarWidth, sidebarOnRight: state.sidebarOnRight, floating: sidebarCollapsed)
  }

  private var presentationState: RadiusNativeBrowserShellState {
    sidebarPresentationState.applying(to: state)
  }

  private var sidebarCollapsed: Bool {
    state.pagePopup || sidebarPresentationState.sidebarCollapsed
  }

  private var sidebarPresented: Bool {
    !state.pagePopup && (!sidebarCollapsed
      || ((collapsedSidebarOverlayVisible || tearOutTargetPreview != nil)
        && !state.contentFullscreen))
  }

  private var floatingSidebarPresented: Bool {
    sidebarCollapsed && sidebarPresented && !state.contentFullscreen
  }

  // Logical dismissal commits immediately, but chrome must remain mounted and
  // opaque until its presentation has actually left the window.
  private var sidebarVisuallyPresented: Bool {
    !state.pagePopup && !state.contentFullscreen && (sidebarPresented || sidebarView.frame.intersects(rootView.bounds))
  }

  private var floatingSidebarInset: CGFloat {
    !state.pagePopup && sidebarCollapsed && !state.contentFullscreen
      ? RadiusNativeFloatingSidebarBackdrop.windowInset : 0
  }

  private var revealedSidebarFrame: CGRect {
    let inset = floatingSidebarInset
    let width = CGFloat(metrics.sidebarWidth) + RadiusNativeFloatingSidebarBackdrop.trailingSpace
    // Anchor the page-side edge in both modes. The right floating border
    // moves inward independently of the content columns.
    let x = state.sidebarOnRight ? rootView.bounds.maxX - width : inset
    let rightInset = state.sidebarOnRight && inset > 0 ? RadiusNativeFloatingSidebarBackdrop.rightWindowInset : 0
    return CGRect(x: x, y: inset, width: width - rightInset,
      height: max(0, rootView.bounds.height - inset * 2))
  }

  // Keep a stable hover corridor from the reveal edge to the inset card.
  // The animated frame starts offscreen and must not shrink this region.
  // It never catches clicks; those still dismiss and reach the page.
  private var sidebarOverlayHoverFrame: CGRect {
    let frame = revealedSidebarFrame
    return frame.union(CGRect(x: state.sidebarOnRight ? rootView.bounds.maxX - 1 : rootView.bounds.minX,
      y: frame.minY, width: 1, height: frame.height))
  }

  private var sidebarOverlayInteractionInProgress: Bool {
    draggedItemID != nil || tearOutTargetPreview != nil ||
      sidebarPageActions.isShown || pendingSidebarPageActionsTarget != nil ||
      omniboxEditorView.isSessionActive || renameSheetSession != nil ||
      inlineRenameTitle?.isEditing == true ||
      bookmarkPopoverSession != nil || permissionPopoverSession != nil || downloadsPopoverSession != nil ||
      splitMenuSession != nil || pendingSplitMenuPresentation != nil || parentWindow?.attachedSheet != nil
  }

  private func buildSidebarScene(
    state: RadiusNativeBrowserShellState,
    previewEmptyGroupIds: Set<String> = []
  ) -> RadiusSidebarScene {
    let traceStart = performanceTrace.beginSpan()
    defer { performanceTrace.finishSpan(.sceneProjection, startedAt: traceStart, nativeRevision: state.nativeRevision) }
    return sidebarSceneCache.build(
      state: sidebarPresentationState.applying(to: state),
      style: style,
      previewEmptyGroupIds: previewEmptyGroupIds,
      clearTabsPending: isCommandPending(.clearTabs)
    )
  }

  private func isCommandPending(
    _ action: RadiusNativeIntentAction,
    tabId: Int? = nil
  ) -> Bool {
    pendingCommandActions.contains { commandId, pendingAction in
      guard pendingAction == action else { return false }
      return tabId == nil || pendingCommandTabIds[commandId] == tabId
    }
  }

  private func updatePendingCommandPresentation(
    for action: RadiusNativeIntentAction,
    animated: Bool
  ) {
    if action == .selectSpace {
      spacesView.pendingSpaceID = pendingCommandOrder.reversed().compactMap { pendingSpaceTargets[$0] }.first
      spacesView.layoutSubtreeIfNeeded()
      if !isCommandPending(.selectSpace) {
        spacePageHost?.cancelSwipe(from: sidebarPageView, animated: !reducedMotion)
      }
    }
    if action == .runAppUpdate { layoutSidebarFooter() }
    if action == .addProject {
      projectsHeaderView.addingProject = isCommandPending(.addProject)
      chromeViews["projects-empty"]?.addingProject = isCommandPending(.addProject)
    }
    if action == .clearTabs {
      layoutChrome(animated: animated)
    }
    if action == .openBookmarkEditor ||
      action == .openPermissionPrompt ||
      action == .openSiteMenu ||
      action == .openProjectGitDiff ||
      action == .installPwa ||
      action == .splitMenuCommand ||
      action == .closeSplitCell
    {
      layoutChrome(animated: animated)
    }
  }

  private func toggleSidebarSection(_ sectionID: String) {
    guard
      sectionID == RadiusNativeSidebarPresentationState.projectsSectionID
        || state.tabSections.contains(where: { $0.id == sectionID })
    else { return }
    sidebarPresentationState.toggleSection(sectionID)
    sidebarPreferenceStore.save(sidebarPresentationState)
    projectsHeaderView.collapsed = sidebarPresentationState.projectsCollapsed
    layoutChrome(animated: true)
  }

  private func publishSidebarLayoutReservationIfNeeded() {
    guard isAttached, !state.pagePopup else { return }
    guard let width = sidebarLayoutReservationRelay.nextWidth(
      sidebarPresentationState.sidebarWidth
    ) else { return }
    emit(.resizeSidebar(width: width))
  }

  private func setSidebarCollapsed(_ collapsed: Bool, animated: Bool) {
    guard !state.pagePopup, sidebarPresentationState.sidebarCollapsed != collapsed else { return }
    dockingFloatingSidebar = !collapsed && animated && !reducedMotion && floatingSidebarPresented
      && sidebarView.frame.intersects(rootView.bounds) && sidebarView.frame.minY > 0
    dismissingDockedSidebar = collapsed && animated && !reducedMotion
    sidebarPresentationState.sidebarCollapsed = collapsed
    sidebarPreferenceStore.save(sidebarPresentationState)
    collapsedSidebarOverlayHideWorkItem?.cancel()
    collapsedSidebarOverlayHideWorkItem = nil
    // An explicit collapse dismisses the sidebar, including any floating
    // presentation. Only a later left-edge hover should reveal it again.
    collapsedSidebarOverlayVisible = false
    collapsedSidebarOverlayCanResumeOnHover = false
    layoutChrome(animated: animated)
    emit(.setSidebarCollapsed(collapsed: collapsed))
  }

  private func toggleSidebarCollapsed(animated: Bool = true) {
    setSidebarCollapsed(!sidebarCollapsed, animated: animated)
  }





  private var motion: RadiusNativeMotionConfiguration {
    style.motion(reducedMotion: reducedMotion)
  }

  convenience init(
    sourceView: NSView,
    modelSourceView: NSView? = nil,
    state: RadiusNativeBrowserShellState,
    intentHandler: @escaping RadiusNativeIntentHandler,
    geometryHandler: @escaping RadiusNativeGeometryHandler = { _ in },
    sidebarPreferenceStore: RadiusNativeSidebarPreferenceStore = .standard,
    applicationIsActive: @escaping () -> Bool = { NSApplication.shared.isActive }
  ) {
    self.init(sourceView: sourceView, modelSourceView: modelSourceView, state: state, intentDelivery: .legacyJSON(intentHandler),
      geometryHandler: geometryHandler, sidebarPreferenceStore: sidebarPreferenceStore,
      applicationIsActive: applicationIsActive)
  }

  init(
    sourceView: NSView,
    modelSourceView: NSView? = nil,
    state: RadiusNativeBrowserShellState,
    intentDelivery: RadiusNativeIntentDelivery,
    geometryHandler: @escaping RadiusNativeGeometryHandler = { _ in },
    sidebarPreferenceStore: RadiusNativeSidebarPreferenceStore = .standard,
    motionCoordinator: RadiusTabMotionCoordinator? = nil,
    selectionAnimationClock: RadiusRowAnimationClock? = nil,
    revealAnimationClock: RadiusRowAnimationClock? = nil,
    paneColorClientFactory: @escaping @MainActor (NSView) throws -> NativeBrowserClient = {
      try NativeBrowserClient(nativeContentView: Unmanaged.passUnretained($0).toOpaque())
    },
    applicationIsActive: @escaping () -> Bool = { NSApplication.shared.isActive }
  ) {
    let style = RadiusNativeTabStyle.sidebarBrowser
    let metrics = style.metrics(sidebarWidth: state.sidebarWidth, sidebarOnRight: state.sidebarOnRight, floating: state.sidebarCollapsed)
    self.sourceView = sourceView
    self.modelSourceView = modelSourceView ?? sourceView
    self.paneColorClientFactory = paneColorClientFactory
    self.motionCoordinator = motionCoordinator ?? RadiusTabMotionCoordinator()
    selectionGlide = RadiusNativeTabSelectionGlide(clock: selectionAnimationClock)
    selectedTabRevealScroll = RadiusNativeTabRevealScroll(clock: revealAnimationClock)
    self.state = state
    self.intentDelivery = intentDelivery
    self.geometryHandler = geometryHandler
    self.sidebarPreferenceStore = sidebarPreferenceStore
    self.applicationIsActive = applicationIsActive
    self.sidebarLayoutReservationRelay = RadiusNativeSidebarLayoutReservationRelay(
      initialWidth: state.sidebarWidth
    )
    self.sidebarPresentationState = sidebarPreferenceStore.load(
      seed: .seed(from: state, maximumWidth: metrics.sidebarMaximumWidth),
      minimumWidth: max(state.sidebarMinimumWidth, metrics.sidebarMinimumWidth),
      maximumWidth: metrics.sidebarMaximumWidth
    )
    super.init()
  }

  /// Keep controller state and geometry sequence when a presentation host dies.
  func rehost(to view: NSView) -> Bool {
    guard let window = view.window, let container = window.contentView,
      !container.bounds.isEmpty, window.attachedSheet == nil else { return false }
    detach(preservingSidebar: true)
    sourceView = view
    isSpacePresented = true
    return attach()
  }

  func attach() -> Bool {
    guard !isAttached,
      let sourceView,
      let modelSourceView,
      modelSourceView.window != nil,
      let window = sourceView.window,
      let container = window.contentView,
      !container.bounds.isEmpty
    else {
      return false
    }
    parentWindow = window
    if NativeBrowserClient.supportsPaneResizeHandoff {
      let presenter = RadiusNativePaneResizePresenter(root: rootView, source: modelSourceView)
      presenter.performanceTrace = performanceTrace
      presenter.geometryAccepted = { [weak self] in self?.paneGeometryAccepted == true }
      presenter.geometryRejected = { [weak self] in self?.browserCardPresentationGate.pendingRejected == true }
      presenter.onPrepareHandoff = { [weak self] in self?.preparePanePresentationHandoff(resizedPanesOnly: true) }
      presenter.onPresentation = { [weak self] in self?.setPanePresentationActive($0) }
      presenter.makeChrome = { [weak self] pane in self?.makePaneInsertionChrome(pane) }
      paneResizePresenter = presenter
    }
    if RadiusNativePaneInsertionPresenter.enabled && RadiusNativePaneInsertionPresenter.supported {
      let presenter = RadiusNativePaneInsertionPresenter(root: rootView, source: modelSourceView)
      presenter.canFinish = { [weak self] in self?.panePresentationReadyForHandoff == true }
      presenter.onPrepareHandoff = { [weak self] in self?.preparePanePresentationHandoff() }
      presenter.onPresentation = { [weak self] in self?.setPanePresentationActive($0) }
      presenter.makeChrome = { [weak self] _, pane in self?.makePaneInsertionChrome(pane) }
      presenter.makeCanvas = { [weak self] pane in
        guard let self else { return nil }
        let view = RadiusNativeBlankPageView(frame: .init(origin: .zero, size: pane.viewport.size))
        view.update(dark: self.state.dark, emptyWindow: false)
        view.layoutSubtreeIfNeeded()
        let scale = self.rootView.window?.backingScaleFactor ?? 2
        guard pane.viewport.width * pane.viewport.height * scale * scale <= 16 * 1024 * 1024,
          let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil,
            pixelsWide: Int(ceil(pane.viewport.width * scale)), pixelsHigh: Int(ceil(pane.viewport.height * scale)),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
        bitmap.size = pane.viewport.size
        view.cacheDisplay(in: view.bounds, to: bitmap)
        return bitmap.cgImage
      }
      paneInsertionPresenter = presenter
    }
    if RadiusNativePaneDragPresenter.enabled {
      let presenter = RadiusNativePaneDragPresenter(root: rootView, source: sourceView, modelSource: modelSourceView,
        trace: performanceTrace, dragCoordinator: dragCoordinator)
      presenter.onPreviewRequest = { [weak self] operation, tabID in self?.onPanePreviewRequest?(operation, tabID) }
      presenter.canSplitSingleton = { [weak self] tabID in self?.canSplitSingleton(tabID) == true }
      presenter.onSplitSingleton = { [weak self] split in self?.commitSingletonSplit(split) }
      presenter.onTearOut = { [weak self] phase, session, tabID, point, frame in
        self?.updatePaneTearOut(phase: phase, session: session, tabID: tabID, point: point, frame: frame)
      }
      presenter.canFinishPresentation = { [weak self] in
        self?.panePresentationReadyForHandoff == true
      }
      presenter.onPreparePresentationHandoff = { [weak self] in
        self?.preparePanePresentationHandoff()
      }
      presenter.onPresentation = { [weak self] active in
        self?.setPanePresentationActive(active)
      }
      presenter.onFailure = { [weak self] message in
        self?.showCommandFailure(message, action: .resizeSplit)
      }
      paneDragPresenter = presenter
      presenter.captureHeader = { [weak self] cellID, tabID, frame, scale in
        guard let self, let header = self.splitTitleHeaders[
          self.splitPaneNavigationKey(cellId: cellID, tabId: tabID)] else { return nil }
        return header.dragImage(in: header.convert(frame, from: self.rootView), scale: scale)
      }
      presenter.captureHeaderActions = { [weak self] cellID, tabID in
        guard let self else { return nil }
        return self.splitTitleHeaders[self.splitPaneNavigationKey(cellId: cellID, tabId: tabID)]?.makeDragActions()
      }
      presenter.headerBackground = { [weak self] _, tabID in
        self?.paneHeaderAppearance(tabID: tabID)?.background
      }
      presenter.captureCardPaint = { [weak self] cellID, tabID in
        let key = RadiusNativeURLBarTarget(tabID: tabID, cellID: cellID).identity
        return self?.browserCardChromePlan?.cards.first { $0.key == key }
      }
      presenter.onPlacementHaptic = { [weak self] in self?.performTabReorderHaptic() }
      presenter.sidebarGeometry = { [weak self] point, inSidebar in
        guard let self, self.isAttached, !self.tabScrollView.isHiddenOrHasHiddenAncestor,
          self.draggedItemID == nil else { return nil }
        let clip = self.tabClipView.convert(self.tabClipView.bounds, to: self.rootView)
          .intersection(self.sidebarView.convert(self.sidebarView.bounds, to: self.rootView))
        let band = RadiusNativePaneSidebarGeometry.hysteresis
        guard (inSidebar ? clip.insetBy(dx: -band, dy: -band) : clip).contains(point) else { return nil }
        // Hit-test committed scene geometry, never the rows displaced by the
        // tear-out insertion gap. Otherwise a stationary pointer oscillates.
        let items = self.sidebarScene?.rows.map {
          RadiusTabPresentationItem(id: $0.id, kind: $0.kind, tabIds: $0.tabIds,
            groupId: $0.groupId, title: $0.title, active: $0.active, pinned: $0.pinned,
            collapsed: $0.collapsed, segments: $0.segments, groupFaviconPreview: $0.groupFaviconPreview,
            frame: self.tabDocumentView.convert($0.frame, to: self.rootView))
        } ?? []
        return RadiusNativePaneSidebarGeometry(bounds: clip, items: items)
      }
      presenter.onSidebarPreview = { [weak self] drop, point, sourceTabID in
        self?.updatePaneSidebarPreview(drop, point: point, sourceTabID: sourceTabID)
      }
      presenter.onSidebarCommit = { [weak self] in
        guard let self else { return }
        self.sidebarPreviewSession.beginPaneCommit(layoutRevision: UInt64(self.state.nativeLayoutRevision))
        if let scene = self.sidebarScene { self.applyTearOutTargetPreview(scene: scene, animated: true) }
      }
    }
    if ProcessInfo.processInfo.environment["RADIUS_NATIVE_SHELL_TRACE"] == "1" {
      // Other Spaces of this profile window legitimately keep their own root
      // views in the same container; this only reports how many exist.
      let roots = container.subviews.filter { $0 is RadiusNativeShellRootView && $0 !== rootView }.count
      FileHandle.standardError.write("[native-shell-trace] swift-attach siblingRoots=\(roots)\n".data(using: .utf8)!)
    }
    trafficLights = .forWindow(window)
    originalTrafficLightVisibility = RadiusNativeWindowChromePolicy.trafficLightButtonTypes
      .compactMap {
        type in
        window.standardWindowButton(type).map { (type, !$0.isHidden) }
      }

    rootView.frame = container.bounds
    rootView.autoresizingMask = [.width, .height]
    rootView.wantsLayer = true
    rootView.layer?.backgroundColor = NSColor.clear.cgColor
    rootView.layer?.zPosition = 2_000
    rootView.setAccessibilityElement(true)
    rootView.setAccessibilityRole(.group)
    rootView.setAccessibilityLabel("Radius browser chrome")
    rootView.setAccessibilityIdentifier("radius.native-shell.root")
    rootView.onLayout = { [weak self] in
      guard let self else { return }
      if self.hoverRootBounds != self.rootView.bounds {
        self.hoverRootBounds = self.rootView.bounds
        self.onNativeHoverInvalidated?()
      }
      self.layoutChrome(animated: false)
    }
    // CALayer zPosition controls paint, but AppKit hit testing uses NSView
    // sibling order. A newly retained shell must stay below the shared pages
    // or its sidebar material swallows their mouse/hover events after a switch.
    if let pages = container.subviews.first(where: { $0 is RadiusNativeSpacePageHost.Surface }) {
      container.addSubview(rootView, positioned: .below, relativeTo: pages)
    } else {
      container.addSubview(rootView, positioned: .above, relativeTo: nil)
    }
    RadiusNativeLowGraphics.ensureBridgedHitTestForwarding(for: container)
    // Compact windows already have an opaque native window background. With
    // no vibrancy material, Chromium's sibling reordering can lift a separate
    // AppKit backing above its remote guest compositor and hide a live page.
    if !state.pagePopup { paneBackingView.attach(to: container) }
    let windowAccessibilityChildren = window.accessibilityChildren() ?? []
    if !windowAccessibilityChildren.contains(where: { ($0 as AnyObject) === rootView }) {
      window.setAccessibilityChildren(windowAccessibilityChildren + [rootView])
    }

    sidebarView.wantsLayer = true
    sidebarView.onPresentationGeometryChanged = { [weak self] in
      guard let self else { return }
      self.updateSpacePageEligibility()
      self.presentSidebarChrome()
    }
    rootView.addSubview(windowBackdropView)
    sidebarView.setAccessibilityElement(true)
    sidebarView.setAccessibilityRole(.group)
    sidebarView.setAccessibilityLabel("Tabs sidebar")
    sidebarView.setAccessibilityIdentifier("radius.native-shell.sidebar")
    sidebarView.onMouseEntered = { [weak self] in
      self?.collapsedSidebarOverlayHideWorkItem?.cancel()
      self?.collapsedSidebarOverlayHideWorkItem = nil
    }
    sidebarView.onMouseExited = { [weak self] in
      self?.scheduleCollapsedSidebarOverlayHide()
    }
    let beginBackgroundDrag: RadiusNativeSidebarWindowDrag.Handler = { [weak self] view, event in
      guard let self else { return false }
      return RadiusNativeSidebarWindowDrag.begin(
        from: view,
        event: event,
        ownerEnabled: self.isAttached && !self.state.contentFullscreen &&
          self.draggedItemID == nil &&
          self.renameSheetSession == nil
      )
    }
    sidebarView.onBackgroundMouseDown = beginBackgroundDrag
    tabDocumentView.onBackgroundMouseDown = beginBackgroundDrag
    tabClipView.onBackgroundMouseDown = beginBackgroundDrag
    tabScrollView.onBackgroundMouseDown = beginBackgroundDrag
    pageTopWindowDragView.onBackgroundMouseDown = beginBackgroundDrag
    rootView.addSubview(pageTopWindowDragView)
    rootView.addSubview(sidebarView)
    sidebarPageView.frame = sidebarView.bounds
    sidebarPageView.autoresizingMask = [.width, .height]
    sidebarPageView.onRestore = { [weak self] in
      guard let self, self.isAttached else { return }
      self.spacePageRootBounds = nil
      // The lease restored the page in its actual parent. After opening the
      // creation pager that parent is the retained host, whose page origin is
      // -headerHeight, not the sidebar's zero. Let layoutChrome size the page
      // for its owner; resetting it here would count the header twice.
      self.layoutChrome(animated: false)
    }
    sidebarPageView.onInputEligibilityChanged = { [weak self] enabled in
      guard let self else { return }
      for view in self.chromeViews.values { view.setSpaceInputEnabled(enabled) }
      if enabled {
        // AppKit may last have refreshed a retained row while its page was
        // parked outside the viewport, leaving an empty tracking rectangle.
        // Restore visible rows after the pager commits real view geometry;
        // don't walk their descendants or rebuild offscreen rows each frame.
        for row in self.rowViews.values where !row.isHiddenOrHasHiddenAncestor
          && !row.visiblePointerHitRect.isEmpty {
          row.updateTrackingAreas()
        }
        self.reconcileTabPointerHover()
      }
      else {
        self.clearTabPointerHover()
        self.onNativeHoverInvalidated?()
      }
    }
    sidebarView.addSubview(sidebarPageView)
    floatingSidebarBackdrop.layer?.zPosition = RadiusNativeChromeLayer.floatingSidebarBackdrop
    rootView.addSubview(floatingSidebarBackdrop, positioned: .below, relativeTo: sidebarView)
    sidebarRevealEdge.setAccessibilityHidden(true)
    sidebarRevealEdge.setAccessibilityIdentifier("radius.native-shell.sidebar-reveal-edge")
    sidebarRevealEdge.onHover = { [weak self] event in _ = self?.handleSidebarOverlayEvent(event) }
    rootView.addSubview(sidebarRevealEdge)

    // The sidebar spring changes its frame between shell layout passes. Keep
    // footer controls bottom-anchored during every tick, not at the height
    // read before the expanded sidebar shrank into its inset overlay.
    spacesView.autoresizingMask = [.minYMargin]
    spacesView.backgroundColorAtPoint = { [weak self] point in
      guard let self else { return .windowBackgroundColor }
      let backdrop = self.floatingSidebarPresented ? self.floatingSidebarBackdrop.material : self.windowBackdropView
      return backdrop.colorForContrast(at: self.spacesView.convert(point, to: backdrop))
    }
    spacesView.onSelect = { [weak self] id in
      guard let self, !self.spaceCreationView.pending else { return }
      if self.spaceCreationActive {
        self.dismissSpaceCreation()
      }
      if self.state.spaces.first(where: { $0.active })?.id != id { self.emit(.selectSpace(spaceId: id)) }
    }
    spacesView.onReorder = { [weak self] ids in self?.emit(.reorderSpaces(spaceIds: ids)) }
    spacesView.onManage = { [weak self] in self?.beginSpaceCreation() }
    spacesView.onContextMenu = { [weak self] id, anchor in
      guard let self else { return }
      self.emit(.openSpaceContextMenu(spaceId: id, anchorRect: anchor.convert(anchor.bounds, to: self.rootView)))
    }
    sidebarView.addSubview(spacesView)
    addSpaceButton.target = self
    addSpaceButton.action = #selector(openSpaceCreation)
    addSpaceButton.autoresizingMask = [.minYMargin]
    addSpaceGlass.identifier = .init("radius.native-shell.add-space-glass")
    addSpaceGlass.autoresizingMask = [.minYMargin]
    sidebarView.addSubview(addSpaceGlass)
    sidebarView.addSubview(addSpaceButton)
    spaceCreationView.onCreate = { [weak self] draftId, profileId, name, color in
      self?.emit(.createSpace(draftId: draftId, profileId: profileId, name: name, color: color))
      self?.layoutSidebarFooter()
    }
    spaceCreationView.onCancel = { [weak self] in self?.dismissSpaceCreation() }
    spaceCreationView.onThemeChanged = { [weak self] in self?.layoutChrome(animated: false) }
    let beginSpaceCreationDrag: RadiusNativeSidebarWindowDrag.Handler = { [weak self] view, event in
      guard let self, self.spaceCreationActive, self.isSpacePresented else { return false }
      return beginBackgroundDrag(view, event)
    }
    spaceCreationView.onBackgroundMouseDown = beginSpaceCreationDrag
    spaceCreationCanvas.onBackgroundMouseDown = beginSpaceCreationDrag
    spaceCreationPage.frame = sidebarView.bounds
    spaceCreationPage.autoresizingMask = [.width, .height]
    spaceCreationPage.isHidden = true
    spaceCreationPage.setAccessibilityLabel("Create a Space")
    sidebarView.addSubview(spaceCreationPage)
    spaceCreationPage.addSubview(spaceCreationView)
    spaceCreationCanvas.layer?.zPosition = RadiusNativeChromeLayer.card + 1
    rootView.addSubview(spaceCreationCanvas)

    downloadsControlView.onOpen = { [weak self] in self?.openDownloads() }
    navigationControlsView.downloadsControlView = downloadsControlView

    appUpdateControl.onUpdate = { [weak self] action in self?.emit(.runAppUpdate(updateAction: action)) }
    appUpdateControl.autoresizingMask = [.minYMargin]
    sidebarView.addSubview(appUpdateControl)

    projectsHeaderView.onToggle = { [weak self] in
      self?.toggleSidebarSection(RadiusNativeSidebarPresentationState.projectsSectionID)
    }
    projectsHeaderView.onAdd = { [weak self] in self?.emit(.addProject) }
    projectsHeaderView.wantsLayer = true
    tabDocumentView.addSubview(projectsHeaderView)

    tabScrollView.contentView = tabClipView
    tabScrollView.onScrollInput = { [weak self] in self?.selectedTabRevealScroll.cancel() }
    tabClipView.drawsBackground = false
    tabScrollView.drawsBackground = false
    tabScrollView.borderType = .noBorder
    // Keep native scrolling without a visible scrollbar or reserved gutter.
    tabScrollView.hasVerticalScroller = false
    tabScrollView.hasHorizontalScroller = false
    // Pre-lock, cancelled, and edge gestures can reach this NSScrollView.
    // Keep rows fixed horizontally while the space-swipe recognizer decides;
    // vertical scrolling and its native elasticity remain unchanged.
    tabScrollView.horizontalScrollElasticity = .none
    tabScrollView.autohidesScrollers = true
    tabScrollView.scrollerStyle = .overlay
    tabScrollView.documentView = tabDocumentView
    tabScrollView.contentView.postsBoundsChangedNotifications = true
    // Transparent clips follow the whole page, including the floating gutter.
    // Row frames remain explicitly authored from the content metrics.
    tabScrollView.autoresizingMask = [.width, .height]
    tabDocumentView.autoresizingMask = [.width]
    dragAutoscroll = RadiusDragAutoscrollController(scrollView: tabScrollView)
    dragAutoscroll?.onDriverFailure = { [weak self] in
      self?.showCommandFailure("The display could not start drag autoscroll.", action: .reorderTab)
    }
    sidebarPageView.addSubview(tabScrollView)
    selectionGlide.attach(sidebar: sidebarPageView, document: tabDocumentView, scrollView: tabScrollView)
    selectionGlide.onPresentationChanged = { [weak self] in self?.refreshSelectionFillOcclusion() }
    sidebarPageView.addSubview(selectedTabIndicator)
    selectedTabIndicator.layer?.zPosition = 2
    selectedTabIndicator.onReveal = { [weak self] in self?.revealSelectedTab() }

    sidebarResizeHandle.navigation = navigationControlsView
    sidebarResizeHandle.onResize = { [weak self] width in
      guard let self else { return }
      self.sidebarPresentationState.sidebarWidth = Double(width)
      self.layoutChrome(animated: false)
    }
    sidebarResizeHandle.onResizeEnded = { [weak self] in
      guard let self else { return }
      self.sidebarPreferenceStore.save(self.sidebarPresentationState)
      self.spacePageHost?.prepareAdjacentSidebarWidths(from: self.sidebarPageView)
      self.publishSidebarLayoutReservationIfNeeded()
    }
    sidebarResizeHandle.layer?.zPosition = RadiusNativeChromeLayer.interaction
    rootView.addSubview(sidebarResizeHandle)

    browserCardChromeView.frame = rootView.bounds
    browserCardChromeView.autoresizingMask = [.width, .height]
    browserCardChromeView.wantsLayer = true
    browserCardChromeView.layer?.zPosition = RadiusNativeChromeLayer.card
    browserCardChromeView.setAccessibilityHidden(true)
    rootView.addSubview(browserCardChromeView, positioned: .above, relativeTo: sidebarView)

    navigationControlsView.onToggleSidebar = { [weak self] in
      self?.toggleSidebarCollapsed()
    }
    navigationControlsView.onNavigateBack = { [weak self] in
      guard let self, let tabId = self.activePaneToolbarTargetTabId else { return }
      self.emit(.navigateBack(tabId: tabId))
    }
    navigationControlsView.onNavigateForward = { [weak self] in
      guard let self, let tabId = self.activePaneToolbarTargetTabId else { return }
      self.emit(.navigateForward(tabId: tabId))
    }
    navigationControlsView.onReload = { [weak self] in
      guard let self, let tabId = self.activePaneToolbarTargetTabId else { return }
      self.emit(.reloadActiveTab(tabId: tabId))
    }
    navigationControlsView.layer?.zPosition = RadiusNativeChromeLayer.controls
    rootView.addSubview(navigationControlsView, positioned: .above, relativeTo: sidebarView)

    omniboxActivationView.onActivate = { [weak self] in
      guard let self, let tabId = self.activePaneToolbarTargetTabId else { return }
      self.emit(.focusAddress(tabId: tabId))
    }
    omniboxActivationView.layer?.zPosition = RadiusNativeChromeLayer.urlSurface
    rootView.addSubview(omniboxActivationView, positioned: .above, relativeTo: sidebarView)

    splitControlView.onOpenMenu = { [weak self] anchorView in
      guard let self,
        let activeTabId = self.activePaneToolbarTargetTabId
      else { return }
      self.presentNativeSplitMenu(
        sourceTabId: activeTabId,
        sourceCellId: nil,
        sourceView: anchorView
      )
    }
    splitControlView.layer?.zPosition = RadiusNativeChromeLayer.controls
    rootView.addSubview(splitControlView, positioned: .above, relativeTo: omniboxActivationView)

    bookmarkControlView.onOpenBookmark = { [weak self] anchorView in
      guard let self,
        let tabId = self.activePaneToolbarTargetTabId
      else { return }
      self.emit(
        .openBookmarkEditor(
          tabId: tabId,
          cellId: nil,
          anchorRect: anchorView.convert(
            anchorView.bounds,
            to: self.rootView
          )
        )
      )
    }
    bookmarkControlView.layer?.zPosition = RadiusNativeChromeLayer.controls
    rootView.addSubview(bookmarkControlView, positioned: .above, relativeTo: omniboxActivationView)

    bookmarksBarView.onOpenItem = { [weak self] bookmarkId in
      guard let self, let tabId = self.activePaneToolbarTargetTabId else { return }
      self.emit(.openBookmarkBarItem(tabId: tabId, cellId: nil, bookmarkId: bookmarkId))
    }
    bookmarksBarView.onCommand = { [weak self] bookmarkId, command, value in
      guard let self, let tabId = self.activePaneToolbarTargetTabId else { return }
      self.emit(.bookmarkBarCommand(
        tabId: tabId,
        cellId: nil,
        bookmarkId: bookmarkId,
        command: command,
        value: value
      ))
    }
    bookmarksBarView.layer?.zPosition = RadiusNativeChromeLayer.bookmarks
    rootView.addSubview(bookmarksBarView, positioned: .above, relativeTo: browserCardChromeView)

    pwaInstallControlView.onInstall = { [weak self] in
      guard let self,
        let tabId = self.activePaneToolbarTargetTabId
      else { return }
      self.emit(.installPwa(tabId: tabId, cellId: nil))
    }
    pwaInstallControlView.layer?.zPosition = RadiusNativeChromeLayer.controls
    rootView.addSubview(
      pwaInstallControlView,
      positioned: .above,
      relativeTo: omniboxActivationView
    )

    siteControlView.onOpenMenu = { [weak self] anchorView in
      guard let self,
        let tabId = self.activePaneToolbarTargetTabId
      else { return }
      let anchorRect = anchorView.convert(anchorView.bounds, to: self.rootView)
      if let promptId = self.activePaneToolbarPresentation?.permissionPromptId {
        self.permissionPromptPresentationGate.markPresented(
          tabId: tabId,
          cellId: self.activePaneToolbarTargetCellId,
          promptId: promptId
        )
        self.emit(
          .openPermissionPrompt(
            tabId: tabId,
            cellId: self.activePaneToolbarTargetCellId,
            promptId: promptId,
            anchorRect: anchorRect
          )
        )
      } else {
        self.presentSidebarPageActions(from: anchorView)
      }
    }
    siteControlView.layer?.zPosition = RadiusNativeChromeLayer.controls
    rootView.addSubview(siteControlView, positioned: .above, relativeTo: omniboxActivationView)

    extensionToolbarView.onExecute = { [weak self] extensionId, anchorView in
      guard let self,
        let tabId = self.activePaneToolbarTargetTabId
      else { return }
      self.emit(
        .executeExtensionAction(
          tabId: tabId,
          cellId: nil,
          extensionId: extensionId,
          anchorRect: anchorView.convert(anchorView.bounds, to: self.rootView)
        )
      )
    }
    extensionToolbarView.onOpenContextMenu = { [weak self] extensionId, anchorView, point in
      guard let self,
        let tabId = self.activePaneToolbarTargetTabId
      else { return }
      self.emit(
        .openExtensionActionContextMenu(
          tabId: tabId,
          cellId: nil,
          extensionId: extensionId,
          anchorRect: anchorView.convert(anchorView.bounds, to: self.rootView),
          point: anchorView.convert(point, to: self.rootView)
        )
      )
    }
    extensionToolbarView.layer?.zPosition = RadiusNativeChromeLayer.controls
    rootView.addSubview(extensionToolbarView, positioned: .above, relativeTo: omniboxActivationView)

    terminalControlView.onToggleTerminal = { [weak self] in
      guard let self,
        let tabId = self.activePaneToolbarTargetTabId
      else { return }
      self.emit(.toggleTerminal(tabId: tabId, cellId: nil))
    }
    terminalControlView.layer?.zPosition = RadiusNativeChromeLayer.controls
    rootView.addSubview(terminalControlView, positioned: .above, relativeTo: omniboxActivationView)

    diffControlView.onOpenDiff = { [weak self] in
      guard let self,
        let tabId = self.activePaneToolbarTargetTabId
      else { return }
      self.emit(.openProjectGitDiff(tabId: tabId, cellId: nil))
    }
    diffControlView.layer?.zPosition = RadiusNativeChromeLayer.controls
    rootView.addSubview(diffControlView, positioned: .above, relativeTo: omniboxActivationView)

    omniboxEditorView.layer?.zPosition = RadiusNativeChromeLayer.interaction
    omniboxEditorView.commandPalette = true
    omniboxEditorView.onPreparePointerDispatch = { [weak self] in
      self?.orderOmniboxAbovePageSurfaces()
    }
    rootView.addSubview(omniboxEditorView, positioned: .above, relativeTo: omniboxActivationView)
    sidebarSearchView.onActivate = { [weak self] in
      guard let self, abs(self.creationHeaderTranslation) < 0.01, !self.spaceCreationActive else { return }
      if let tabId = self.state.activeTabId { self.emit(.focusAddress(tabId: tabId)) }
      else { self.emit(.newTab) }
    }
    sidebarSearchContainer.wantsLayer = true
    sidebarView.addSubview(sidebarSearchContainer)
    sidebarSearchContainer.addSubview(sidebarSearchView)
    sidebarSearchView.autoresizingMask = [.width, .height]
    sidebarCopyButton.target = self
    sidebarCopyButton.action = #selector(copySidebarLink)
    sidebarView.addSubview(sidebarCopyButton)
    // Empty windows share the active page's exact vector glyph and native
    // button paint; only availability changes, not the icon implementation.
    sidebarPageButton.setAccessibilityIdentifier("radius.sidebar.page-actions")
    sidebarPageButton.target = self
    sidebarPageButton.action = #selector(openSidebarPageActions)
    sidebarView.addSubview(sidebarPageButton)

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(parentWindowWillClose),
      name: NSWindow.willCloseNotification,
      object: window
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(parentWindowWillEnterFullscreen),
      name: NSWindow.willEnterFullScreenNotification,
      object: window
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(parentWindowFullscreenStateChanged),
      name: NSWindow.didEnterFullScreenNotification,
      object: window
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(parentWindowFullscreenStateChanged),
      name: NSWindow.didExitFullScreenNotification,
      object: window
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(parentWindowDidResignKey),
      name: NSWindow.didResignKeyNotification,
      object: window
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(applicationDidResignActive),
      name: NSApplication.didResignActiveNotification,
      object: NSApplication.shared
    )
    NotificationCenter.default.addObserver(self, selector: #selector(synchronizeTabShortcutHints),
      name: NSWindow.didBecomeKeyNotification, object: window)
    NotificationCenter.default.addObserver(self, selector: #selector(synchronizeTabShortcutHints),
      name: NSApplication.didBecomeActiveNotification, object: NSApplication.shared)
    NSWorkspace.shared.notificationCenter.addObserver(
      self,
      selector: #selector(accessibilityDisplayOptionsDidChange),
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(tabScrollBoundsDidChange),
      name: NSView.boundsDidChangeNotification,
      object: tabScrollView.contentView
    )
    isAttached = true
    NotificationCenter.default.addObserver(self, selector: #selector(paneColorVisibilityChanged),
      name: NSWindow.didChangeOcclusionStateNotification, object: window)
    installSidebarOverlayEventMonitor()
    installTabShortcutHintMonitor()
    update(state: state, animated: false)
    synchronizeTabShortcutHints()
    if state.sidebarCollapsed != sidebarCollapsed {
      emit(.setSidebarCollapsed(collapsed: sidebarCollapsed))
    }
    return true
  }

  func update(state: RadiusNativeBrowserShellState, animated: Bool = true) {
    guard isAttached else { return }
    let sideChanged = state.sidebarOnRight != self.state.sidebarOnRight
    if sideChanged, animated, !reducedMotion, isSpacePresented, sidebarPresented,
      !self.state.contentFullscreen, !state.contentFullscreen, !state.pagePopup,
      let canvas = parentWindow?.contentView {
      // The sidebar, retained Space rows and Chromium panes are siblings.
      // Transition their common surface while committing the new layout once.
      canvas.wantsLayer = true
      let transition = CATransition()
      transition.type = .fade
      transition.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
      transition.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
      canvas.layer?.add(transition, forKey: kCATransition)
    }
    if state.activeTabId != self.state.activeTabId || state.shellId != self.state.shellId {
      selectedTabRevealScroll.cancel()
    }
    // Acceptance can precede projection of the title override. Keep the local
    // presentation until the requested title is observed, or the tab is gone.
    if !pendingTabRenames.isEmpty {
      let titlesById = Dictionary(state.tabs.map { ($0.tabId, $0.title) }, uniquingKeysWith: { first, _ in first })
      pendingTabRenames = pendingTabRenames.filter { tabId, pending in
        state.shellId == self.state.shellId && titlesById[tabId] != nil
          && titlesById[tabId] != pending.value
      }
    }
    if let tabId = inlineRenameTabId,
      state.shellId != self.state.shellId || state.contentFullscreen || state.browserContentHidden ||
        !state.tabs.contains(where: { $0.tabId == tabId }) {
      inlineRenameTitle?.finishRename(commit: false)
    }
    if state.activeTabId != self.state.activeTabId ||
      state.shellId != self.state.shellId ||
      (sidebarPageActions.isShown &&
        state.tabs.first(where: { $0.tabId == activePaneToolbarTargetTabId })?.url != sidebarPageActions.siteURL) ||
      state.nativeLayoutRevision != self.state.nativeLayoutRevision ||
      state.contentFullscreen || state.browserContentHidden ||
      state.sidebarCollapsed != self.state.sidebarCollapsed {
      pendingSidebarPageActionsTarget = nil
      sidebarPageActions.dismiss()
    }
    if let presentation = dragPresentation,
      state.contentFullscreen || !Set(presentation.draggedTabIds).isSubset(of: Set(state.tabs.map(\.tabId)))
    {
      cancelActiveTabDrag(relayout: false)
    }
    let traceStart = performanceTrace.beginSpan()
    defer { performanceTrace.finishSpan(.stateUpdate, startedAt: traceStart, nativeRevision: state.nativeRevision) }
    if nativeSplitMenuSourceEnvelope != nil,
      let sourceTabId = splitMenuSession?.sourceTabIdForTest
    {
      let sourceCellId = splitMenuSession?.sourceCellIdForTest
      let refreshedRequest = RadiusNativeSplitMenuProjection.request(
        state: state,
        sourceTabId: sourceTabId,
        sourceCellId: sourceCellId,
        includeCommands: true
      )
      if splitMenuStructureMatches(nativeSplitMenuRequest, refreshedRequest) {
        nativeSplitMenuSourceEnvelope = intentEnvelope(for: state)
      } else {
        debugSplitMenu("dismissed after structural source change")
        splitMenuSession?.dismiss()
        splitMenuSession = nil
        splitMenuSourceView = nil
        nativeSplitMenuSourceEnvelope = nil
        nativeSplitMenuRequest = nil
      }
    }
    if state.contentFullscreen {
      onNativeHoverInvalidated?()
      omniboxEditorView.dismissActiveSession()
      hoverCardSession?.dismiss()
      hoverCardSession = nil
      splitMenuSession?.dismiss()
      bookmarkPopoverSession?.dismiss()
      permissionPopoverSession?.dismiss()
      permissionPopoverSession = nil
      permissionPopoverSourceView = nil
    }
    if state.shellId != self.state.shellId { hoverCardSelection = .init() }
    self.state = state
    hoverCardSelection.observe(activeTabID: state.activeTabId, liveTabIDs: state.tabs.map(\.tabId))
    hoverCardSession?.refreshSelection()

    reconcilePendingSplitResize(with: state)
    if !sidebarCollapsed || state.contentFullscreen {
      collapsedSidebarOverlayHideWorkItem?.cancel()
      collapsedSidebarOverlayHideWorkItem = nil
      collapsedSidebarOverlayVisible = false
      collapsedSidebarOverlayCanResumeOnHover = false
    }
    let clampedPresentation = sidebarPresentationState.clamped(
      minimumWidth: max(state.sidebarMinimumWidth, style.metrics.sidebarMinimumWidth),
      maximumWidth: style.metrics.sidebarMaximumWidth
    )
    if clampedPresentation != sidebarPresentationState {
      sidebarPresentationState = clampedPresentation
      sidebarPreferenceStore.save(sidebarPresentationState)
    }
    let appearanceName: NSAppearance.Name = state.dark ? .darkAqua : .aqua
    if rootView.appearance?.name != appearanceName {
      rootView.appearance = NSAppearance(named: appearanceName)
    }
    rootView.isHidden = state.contentFullscreen || !isSpacePresented
    paneBackingView.isHidden = rootView.isHidden || browserCardChromePlan == nil
    rootView.setAccessibilityHidden(state.contentFullscreen || !isSpacePresented)
    updateSpaceOverlayPresentation()
    downloadsControlView.update(
      presentation: state.downloadsPresentation,
      dark: state.dark
    )
    projectsHeaderView.collapsed = sidebarPresentationState.projectsCollapsed
    projectsHeaderView.addingProject = isCommandPending(.addProject)
    projectsHeaderView.dark = state.dark
    projectsHeaderView.visualStyle = style.appearance
    updateNativeWindowChrome()
    spaceCreationView.update(options: state.spaceCreation, dark: state.dark)
    if state.spaceCreation.requestId > consumedSpaceCreationRequest {
      consumedSpaceCreationRequest = state.spaceCreation.requestId
      beginSpaceCreation()
    }
    layoutChrome(animated: animated && !sideChanged)
    resumePendingSplitMenuPresentationIfReady()
    publishSidebarLayoutReservationIfNeeded()
    refreshActiveSidebarDragAfterStateUpdate()
  }

  func acknowledge(commandResult: RadiusNativeShellCommandResult) -> Bool {
    guard commandResult.shellId == state.shellId else { return false }
    acknowledgeDragRestore(commandResult)
    if let operation = finishingTearOutSources.first(where: { $0.value.commandID == commandResult.commandId })?.key {
      releaseFinishingTearOutSource(operation)
    }
    if pendingCommandActions[commandResult.commandId] != nil
      || transientSplitResizeCommandSessions[commandResult.commandId] != nil
    {
      performanceTrace.recordCommand(
        .commandAcknowledgement, commandId: commandResult.commandId,
        action: commandResult.status.rawValue,
        nativeRevision: commandResult.acceptedRevision,
        nativeLayoutRevision: commandResult.acceptedLayoutRevision
      )
    }

    if let sessionId = transientSplitResizeCommandSessions.removeValue(
      forKey: commandResult.commandId
    ) {
      transientSplitResizeCommandOrder.removeAll { $0 == commandResult.commandId }
      if commandResult.status != .accepted,
        pendingSplitResize?.sessionId == sessionId
      {
        clearSplitResizePresentation(relayout: true)
        showCommandFailure(
          commandResult.message ?? "That split resize could not be completed.",
          action: .resizeSplit
        )
      }
      return true
    }

    guard let action = pendingCommandActions.removeValue(
      forKey: commandResult.commandId
    ) else { return false }
    if commandResult.status != .accepted {
      pendingTabRenames = pendingTabRenames.filter { $0.value.commandId != commandResult.commandId }
      refreshPendingRenameTitles()
    }
    pendingCommandTabIds.removeValue(forKey: commandResult.commandId)
    pendingSpaceTargets.removeValue(forKey: commandResult.commandId)
    pendingCommandOrder.removeAll { $0 == commandResult.commandId }
    updatePendingCommandPresentation(for: action, animated: true)
    if action == .reorderSpaces { spacesView.completeReorder(accepted: commandResult.status == .accepted) }
    if action == .createSpace {
      if commandResult.status == .accepted { dismissSpaceCreation(animated: false, cancelPending: false) }
      else {
        spaceCreationView.complete(error: commandResult.message ?? "This Space could not be created. Please try again.")
        layoutSidebarFooter()
      }
      return true
    }
    if pendingSplitMenuPresentation?.commandId == commandResult.commandId {
      debugSplitMenu("ack command=\(commandResult.commandId) status=\(commandResult.status.rawValue) active=\(String(describing: state.activeTabId)) focused=\(String(describing: state.splitLayout.focusedCellId))")
      if commandResult.status == .accepted {
        resumePendingSplitMenuPresentationIfReady()
      } else {
        pendingSplitMenuPresentation = nil
        urlBarSurfaces.setSplitMenuTarget(openURLBarSplitMenuTarget)
      }
    }

    if pendingTabProjection?.commandId == commandResult.commandId {
      switch commandResult.status {
      case .accepted:
        if let acceptedRevision = commandResult.acceptedRevision,
          state.nativeRevision < acceptedRevision
        {
          pendingTabProjection?.acceptedNativeRevision = acceptedRevision
        } else {
          pendingTabProjection = nil
          layoutChrome(animated: true)
        }
      case .rejected, .failed:
        pendingTabProjection = nil
        layoutChrome(animated: true)
      }
    }

    if action == .resizeSplit,
      var pendingSplitResize,
      pendingSplitResize.commandId == commandResult.commandId
    {
      switch commandResult.status {
      case .accepted:
        pendingSplitResize.acceptedLayoutRevision = commandResult.acceptedLayoutRevision
        self.pendingSplitResize = pendingSplitResize
        reconcilePendingSplitResize(with: state)
      case .rejected, .failed:
        clearSplitResizePresentation(relayout: true)
      }
    }

    if commandResult.status != .accepted {
      showCommandFailure(
        commandResult.message ?? "That tab change could not be completed.",
        action: action
      )
    } else if commandFailureAction == action {
      clearCommandFailure()
    }
    return true
  }

  func updatePaneSidebarPreview(_ drop: RadiusNativePaneSidebarDrop?, point: CGPoint, sourceTabID: Int) {
    guard let drop, let scene = sidebarScene,
      let tab = state.tabs.first(where: { $0.tabId == sourceTabID }),
      let screenPoint = electronScreenPoint(windowPoint: rootView.convert(point, to: nil))
    else {
      guard let session = paneSidebarPreviewSessionID else { return }
      _ = updateTearOutTarget(.init(action: .leave, previewSessionId: session,
        insertionIndex: nil, slotSizePx: nil, cursorScreenX: nil, cursorScreenY: nil,
        orientation: nil, tab: nil, group: nil), owner: .pane)
      return
    }
    // This is the same incoming-tab row, gap projection and pointer tracking
    // as a detached tab re-entering a sidebar. No duplicate ghost renderer.
    let slots = scene.rows.filter { $0.kind == .tab && !$0.pinned }
    guard let index = slots.firstIndex(where: { $0.tabIds.contains(drop.targetTabID) }) else { return }
    guard tearOutTargetPreview == nil ||
      tearOutTargetPreview?.previewSessionId == paneSidebarPreviewSessionID else { return }
    let entering = paneSidebarPreviewSessionID == nil
    let session = paneSidebarPreviewSessionID
      ?? (dragCoordinator.current?.source == .pane ? dragCoordinator.current?.id : nil)
      ?? "pane-sidebar-" + UUID().uuidString
    _ = updateTearOutTarget(.init(action: entering ? .enter : .update, previewSessionId: session,
      insertionIndex: index + (drop.after ? 1 : 0), slotSizePx: metrics.rowHeight,
      cursorScreenX: screenPoint.x, cursorScreenY: screenPoint.y, orientation: "vertical",
      tab: .init(active: false, favicon: tab.favicons.first, tabId: sourceTabID,
        title: tab.title, url: tab.url), group: nil), owner: .pane)
  }

  func updateTearOutTarget(_ event: RadiusNativeTearOutTargetEvent,
    owner: RadiusNativeSidebarPreviewSession.Owner = .detachedTab) -> Bool {
    guard isAttached else { return false }
    let effect = sidebarPreviewSession.handle(event, owner: owner)
    if sidebarPreviewSession.placementFeedback { performTabReorderHaptic() }
    switch effect {
    case .ignored: return false
    case .pointerOnly:
      updateTearOutTargetGhostPosition()
      return true
    case .reconcile:
      if dragCoordinator.ownsSidebarSelection {
        selectionRow = nil
        selectionGlide.clear()
        clearTabPointerHover()
      }
      sidebarReconciliationKey = nil
      layoutChrome(animated: true)
      return true
    }
  }

  /// Main calls capture while preparing the hidden floating panel, then claim
  /// immediately before showing it. Both calls are synchronous on AppKit's
  /// thread. Never hide a new/re-entered drag for an old asynchronous preview.
  func tearOutSource(operationID: String, tabID: Int, action: String, returnFromRect: CGRect? = nil) -> [String: Any]? {
    if let pane = paneTearOutSources[operationID], pane.tabID == tabID {
      if action == "release" {
        pane.session.releaseFloating()
        if pane.terminal != nil {
          paneTearOutSources.removeValue(forKey: operationID)
          if !dragCoordinator.owns(pane.session) { pane.session.reset() }
        }
        paneDragPresenter?.refreshDragArtifact()
        if paneSidebarPreviewSessionID == operationID, dragCoordinator.owns(pane.session) {
          tearOutTargetGhostView?.isHidden = false
        }
        return [:]
      }
      if pane.terminal == .cancel { return nil }
      guard isAttached, let pointer = electronScreenPoint(windowPoint: rootView.convert(pane.point, to: nil)),
        let frame = electronScreenRect(rootRect: pane.frame) else { return nil }
      var value: [String: Any] = ["kind": "pane", "tabIds": [pane.tabID],
        "docked": pane.session.destination != .outsideWindow,
        "pointer": ["x": pointer.x, "y": pointer.y],
        "tabRect": ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height]]
      if action == "capture" {
        guard let image = tearOutRowSnapshot(pane.ghost) else { return nil }
        value["tabSnapshotDataUrl"] = image
        value["tabCornerRadius"] = pane.ghost.tearOutCornerRadius
      } else if action == "claim" {
        guard dragCoordinator.current == nil || dragCoordinator.owns(pane.session),
          pane.session.claimFloating() else { return nil }
        paneDragPresenter?.refreshDragArtifact()
        if paneSidebarPreviewSessionID == operationID { tearOutTargetGhostView?.isHidden = true }
      } else if action != "position" { return nil }
      return value
    }
    if let finishing = finishingTearOutSources[operationID], finishing.tabID == tabID, isAttached {
      if action == "release" {
        releaseFinishingTearOutSource(operationID)
        return [:]
      }
      guard action == "position" || (!finishing.claimed && (action == "capture" || action == "claim")) else { return nil }
      var value: [String: Any] = [
        "tabIds": finishing.ghost.item.tabIds,
        "docked": finishing.docked,
        "pointer": ["x": finishing.pointer.x, "y": finishing.pointer.y],
        "tabRect": ["x": finishing.frame.minX, "y": finishing.frame.minY,
          "width": finishing.frame.width, "height": finishing.frame.height]
      ]
      if action == "capture" {
        guard let image = tearOutRowSnapshot(finishing.ghost) else { return nil }
        value["tabSnapshotDataUrl"] = image
        value["tabCornerRadius"] = finishing.ghost.tearOutCornerRadius
      } else if action == "claim" {
        guard dragCoordinator.current == nil || dragCoordinator.owns(finishing.session) else { return nil }
        guard finishing.session.claimFloating() else { return nil }
        finishing.ghost.isHidden = true
      }
      return value
    }
    guard isAttached, dragTearOutOperationId == operationID, dragTearOutTabId == tabID,
      let ghost = dragGhostView, let point = lastDragWindowPoint,
      let pointer = electronScreenPoint(windowPoint: point),
      let frame = electronScreenRect(rootRect: ghost.tearOutPresentationFrame) else { return nil }
    if action == "release" {
      sidebarDragSession?.releaseFloating()
      ghost.isHidden = false
      if let source = returnFromRect, let parentWindow, let container = ghost.superview {
        let screenTop = NSScreen.screens.first?.frame.maxY ?? 0
        let cocoaRect = CGRect(x: source.minX, y: screenTop - source.maxY, width: source.width, height: source.height)
        let local = container.convert(parentWindow.convertFromScreen(cocoaRect), from: nil)
        ghost.animateTearOutReturn(from: local)
      }
      ghost.layoutSubtreeIfNeeded()
      ghost.displayIfNeeded()
    } else {
      guard draggedItemID != nil,
        action == "position" || (!dragTearOutPreviewClaimed && action == "capture")
          || (!dragTearOutPreviewClaimed && action == "claim" && sidebarDragSession?.destination.usesFloatingPreview == true)
      else { return nil }
    }
    var result: [String: Any] = [
      "tabIds": ghost.item.tabIds,
      "docked": sidebarDragSession?.destination.usesFloatingPreview != true,
      "pointer": ["x": pointer.x, "y": pointer.y],
      "tabRect": ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height]
    ]
    if action == "capture" {
      // Raster only our own row, never the window/page behind the sidebar.
      guard let image = tearOutRowSnapshot(ghost) else { return nil }
      result["tabSnapshotDataUrl"] = image
      result["tabCornerRadius"] = ghost.tearOutCornerRadius
    } else if action == "claim" {
      guard sidebarDragSession?.claimFloating() == true else { return nil }
      ghost.isHidden = true
      ghost.cancelTearOutReturn()
    }
    return result
  }

  private func tearOutRowSnapshot(_ ghost: RadiusNativeTabRowView) -> String? {
    guard ghost.bounds.width > 0, ghost.bounds.width <= 2048,
      ghost.bounds.height > 0, ghost.bounds.height <= 512,
      let bitmap = ghost.tearOutForegroundSnapshot() else { return nil }
    guard let png = bitmap.representation(using: .png, properties: [:]), png.count <= 2_000_000 else { return nil }
    return "data:image/png;base64," + png.base64EncodedString()
  }

  private func updatePaneTearOut(phase: RadiusNativeTabTearOutPhase, session: RadiusNativeDragSession,
    tabID: Int, point: CGPoint, frame: CGRect) {
    if phase == .begin {
      guard paneTearOutSources[session.id] == nil, let tab = state.tabs.first(where: { $0.tabId == tabID }) else { return }
      let item = RadiusTabPresentationItem(id: "pane-tearout-" + session.id, kind: .tab,
        tabIds: [tabID], groupId: nil, title: tab.title, active: true, pinned: false,
        collapsed: false, frame: CGRect(x: 0, y: 0, width: min(240, frame.width), height: CGFloat(metrics.rowHeight)))
      let ghost = RadiusNativeTabRowView(item: item)
      configureDragGhost(ghost, item: item, tab: tab, group: nil)
      ghost.frame = item.frame
      ghost.setDraggingPresentation(true)
      // Snapshot-only row. It never appears over the pane's existing avatar.
      paneTearOutSources[session.id] = .init(session: session, tabID: tabID, ghost: ghost,
        point: point, frame: frame)
    }
    guard var source = paneTearOutSources[session.id], source.terminal == nil else { return }
    source.point = point
    source.frame = CGRect(x: point.x - source.ghost.bounds.width / 2, y: point.y - source.ghost.bounds.height / 2,
      width: source.ghost.bounds.width, height: source.ghost.bounds.height)
    if phase != .begin { source.sequence += 1 }
    if phase == .cancel || phase == .commit { source.terminal = phase }
    paneTearOutSources[session.id] = source
    guard let pointer = electronScreenPoint(windowPoint: rootView.convert(point, to: nil)),
      let rect = electronScreenRect(rootRect: source.frame) else { return }
    emit(.tabTearOut(operationId: session.id, tabId: tabID, sequence: source.sequence,
      phase: phase, pointer: pointer, tabRect: rect))
    // A cancelled, never-claimed operation has no native resources to return.
    if phase == .cancel && !session.floatingClaimed { paneTearOutSources.removeValue(forKey: session.id) }
  }

  private func releaseFinishingTearOutSource(_ operationID: String) {
    guard let source = finishingTearOutSources.removeValue(forKey: operationID) else { return }
    source.session.reset()
    dragCoordinator.finish(source.session)
    source.ghost.removeFromSuperview()
    if draggedItemID != source.sourceRow?.item.id { source.sourceRow?.clearDragSourcePresentation() }
    if draggedItemID != source.landingRow?.item.id { source.landingRow?.clearDragSourcePresentation() }
    for row in rowViews.values where row.item.tabIds.contains(source.tabID) && draggedItemID != row.item.id {
      row.clearDragSourcePresentation()
    }
  }

  func openTabSearchFromShortcut(allowCollapsedSidebarReveal _: Bool) -> Bool {
    guard isAttached, isSpacePresented, !state.contentFullscreen else { return false }
    // Search Tabs now opens the window omnibox, independently of sidebar geometry.
    emit(.openTabSearch(anchorRect: .zero))
    return true
  }

  func requestSplitMenuFromShortcut() -> Bool {
    guard isAttached, isSpacePresented,
      state.nativeSplitControlEnabled,
      !state.contentFullscreen,
      let tabId = activePaneToolbarTargetTabId,
      splitMenuSession == nil,
      pendingSplitMenuPresentation == nil,
      !isCommandPending(.splitMenuCommand, tabId: tabId)
    else { return false }

    if let cellId = activePaneToolbarTargetCellId {
      guard let header = splitTitleHeaders[
        splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      ], !header.isHidden, header.sidewaysButton.isEnabled else { return false }
      header.layoutSubtreeIfNeeded()
      return presentNativeSplitMenuImmediately(sourceTabId: tabId, sourceCellId: cellId,
        sourceView: header.sidewaysButton)
    }
    emit(.splitMenuCommand(tabId: tabId, cellId: nil, command: .addRightSplit, targetTabId: nil))
    return true
  }

  func requestSidebarToggleFromShortcut() -> Bool {
    guard isAttached, isSpacePresented, !state.contentFullscreen else { return false }
    toggleSidebarCollapsed()
    return true
  }

  func hideCollapsedSidebarOverlay(allowHoverResume: Bool = false) -> Bool {
    guard isAttached else { return false }
    collapsedSidebarOverlayHideWorkItem?.cancel()
    collapsedSidebarOverlayHideWorkItem = nil
    collapsedSidebarOverlayCanResumeOnHover = allowHoverResume
    guard collapsedSidebarOverlayVisible else { return true }
    collapsedSidebarOverlayVisible = false
    layoutChrome(animated: true)
    return true
  }

  @discardableResult
  func revealCollapsedSidebarOverlay() -> Bool {
    guard isAttached, isSpacePresented, sidebarCollapsed, !state.contentFullscreen,
      true else { return false }
    collapsedSidebarOverlayHideWorkItem?.cancel()
    collapsedSidebarOverlayHideWorkItem = nil
    collapsedSidebarOverlayCanResumeOnHover = false
    guard !collapsedSidebarOverlayVisible else { return true }
    dismissingDockedSidebar = false
    collapsedSidebarOverlayVisible = true
    layoutChrome(animated: true)
    return true
  }

  private func installSidebarOverlayEventMonitor() {
    if let sidebarOverlayEventMonitor { NSEvent.removeMonitor(sidebarOverlayEventMonitor) }
    sidebarOverlayEventMonitor = NSEvent.addLocalMonitorForEvents(
      matching: [.mouseMoved, .leftMouseDown, .rightMouseDown, .keyDown, .scrollWheel]
    ) { [weak self] event in
      guard let self else { return event }
      if event.type == .scrollWheel { return self.handleSpaceSwipeEvent(event) }
      // A click or key command interrupts an in-progress swipe.
      if event.type != .mouseMoved {
        self.spaceSwipe.reset()
        self.spacePageHost?.cancelSwipe(from: self.sidebarPageView, animated: !self.reducedMotion)
      }
      if event.type == .mouseMoved, self.isSpacePresented,
        event.window === self.parentWindow, self.parentWindow?.isKeyWindow != true {
        self.reconcileSidebarChromePointerHover(at: event.locationInWindow)
      }
      guard self.isSpacePresented, self.parentWindow?.isKeyWindow == true else { return event }
      return self.handleSidebarOverlayEvent(event)
    }
  }

  private func installTabShortcutHintMonitor() {
    if let tabShortcutHintMonitor { NSEvent.removeMonitor(tabShortcutHintMonitor) }
    tabShortcutHintMonitor = NSEvent.addLocalMonitorForEvents(matching: [.flagsChanged, .keyDown, .keyUp]) {
      [weak self] event in
      guard let self else { return event }
      self.handleTabShortcutHintEvent(event)
      return event // Observe only; native/contentview shortcut dispatch stays intact.
    }
  }

  func handleTabShortcutHintEvent(_ event: NSEvent) {
    let eligible = isAttached && isSpacePresented && applicationIsActive()
      && parentWindow?.isKeyWindow == true && parentWindow?.attachedSheet == nil
      && (event.window == nil || event.window === parentWindow)
    setTabShortcutHintsHeld(eligible && RadiusNativeTabShortcutHints.isHeld(event.modifierFlags))
  }

  @objc private func synchronizeTabShortcutHints() {
    setTabShortcutHintsHeld(isAttached && isSpacePresented && applicationIsActive()
      && parentWindow?.isKeyWindow == true && parentWindow?.attachedSheet == nil
      && RadiusNativeTabShortcutHints.isHeld(NSEvent.modifierFlags))
  }

  private func setTabShortcutHintsHeld(_ held: Bool) {
    guard tabShortcutHintsHeld != held else { return }
    tabShortcutHintsHeld = held
    tabShortcutHintGeneration += 1
    tabShortcutHintReveal?.cancel()
    tabShortcutHintReveal = nil
    if held {
      let generation = tabShortcutHintGeneration
      let reveal = DispatchWorkItem { [weak self] in
        guard let self, self.tabShortcutHintsHeld, self.tabShortcutHintGeneration == generation else { return }
        self.tabShortcutHintReveal = nil
        guard self.isAttached, self.isSpacePresented, self.applicationIsActive(),
          self.parentWindow?.isKeyWindow == true, self.parentWindow?.attachedSheet == nil else {
          self.setTabShortcutHintsHeld(false)
          return
        }
        self.tabShortcutHintsVisible = true
        self.refreshTabShortcutHints()
      }
      tabShortcutHintReveal = reveal
      DispatchQueue.main.asyncAfter(deadline: .now() + RadiusNativeTabShortcutHints.holdDelay, execute: reveal)
      return
    }
    tabShortcutHintsVisible = false
    refreshTabShortcutHints()
  }

  private func refreshTabShortcutHints() {
    let numbers = tabShortcutHintsVisible ? RadiusNativeTabShortcutHints.numbers(state: state) : [:]
    for row in rowViews.values {
      row.shortcutNumber = (row.item.kind == .tab || row.item.kind == .pinnedTab)
        ? row.item.tabIds.first.flatMap { numbers[$0] } : nil
    }
  }

  /// Observe before NSScrollView consumes horizontal input. Only gestures
  /// beginning in this window's visible sidebar participate; webpage history,
  /// page scrolling, vertical tab scrolling, and the dot-strip wheel stay native.
  func handleSpaceSwipeEvent(_ event: NSEvent) -> NSEvent? {
    RadiusNativeSpaceSwipeTrace.record([
      "route": "monitor", "phase": event.phase.rawValue, "momentum": event.momentumPhase.rawValue,
      "timestamp": event.timestamp,
      "dx": event.scrollingDeltaX, "dy": event.scrollingDeltaY,
      "precise": event.hasPreciseScrollingDeltas, "modifiers": event.modifierFlags.rawValue,
      "eventWindow": event.windowNumber, "parentWindow": parentWindow?.windowNumber ?? -1,
      "key": parentWindow?.isKeyWindow == true, "attached": isAttached, "presented": isSpacePresented,
      "sidebar": sidebarPresented, "fullscreen": state.contentFullscreen,
      "interaction": sidebarOverlayInteractionInProgress, "creation": spaceCreationActive,
      "spaces": state.spaces.count, "active": state.spaces.firstIndex(where: \.active) ?? -1,
      "pending": isCommandPending(.selectSpace),
      "point": NSStringFromPoint(sidebarView.convert(event.locationInWindow, from: nil)),
      "visible": NSStringFromRect(sidebarView.visibleRect),
      "position": spacePageHost?.position ?? 0
    ])
    guard isAttached, isSpacePresented, event.window === parentWindow,
      parentWindow?.isVisible == true, sidebarPresented, !state.contentFullscreen,
      !sidebarOverlayInteractionInProgress else {
      spaceSwipe.reset()
      spaceCreationOverdrag.reset()
      spaceSwipeGeometry = nil
      spacePageHost?.cancelSwipe(from: sidebarPageView, animated: !reducedMotion)
      return event
    }
    // Opening the draft on release must not hand that gesture's momentum to
    // its scroll view. A new physical gesture starts fresh in the draft.
    if spaceCreationActive {
      if !event.momentumPhase.isEmpty {
        return spaceSwipe.handle(event, canStart: false, spaces: state.spaces).consumed ? nil : event
      }
      spaceSwipe.reset(); spaceCreationOverdrag.reset()
      return event
    }
    if event.phase.contains(.began) || event.phase.contains(.mayBegin) {
      spaceCreationOverdrag.reset()
      warmedSwipeDestinations.removeAll(keepingCapacity: true)
      spaceSwipeGeometry = (rootView.bounds, sidebarView.frame)
    } else if let geometry = spaceSwipeGeometry,
      geometry.rootBounds != rootView.bounds || geometry.sidebarFrame != sidebarView.frame {
      // A resize settles the pager. Do not reinterpret the previous raw drag
      // in its new geometry or let a formerly armed hold open a draft on release.
      spaceSwipe.reset(); spaceCreationOverdrag.reset(); spaceSwipeGeometry = nil
      spacePageHost?.cancelSwipe(from: sidebarPageView, animated: !reducedMotion)
      return event
    }
    let canCreate = !state.spaceCreation.profiles.isEmpty && !spaceCreationView.pending
    let point = sidebarView.convert(event.locationInWindow, from: nil)
    let result = spaceSwipe.handle(event,
      canStart: sidebarView.bounds.intersection(sidebarView.visibleRect).contains(point)
        && !isCommandPending(.selectSpace),
      spaces: state.spaces, allowsSpaceCreation: canCreate)
    RadiusNativeSpaceSwipeTrace.record(["route": "recognizer", "consumed": result.consumed,
      "ended": result.ended, "translation": result.translation as Any? ?? NSNull(),
      "velocity": result.velocity])
    // Preserve the existing physical travel for the create-Space hold at the trailing edge.
    let gain: CGFloat = canCreate && state.spaces.last?.active == true && (result.translation ?? 0) < 0
      ? 1 : RadiusNativeSpaceSwipe.follow
    let translation = result.translation.map { $0 * gain }
    if let translation {
      if !result.ended, translation != 0, let index = state.spaces.firstIndex(where: \.active) {
        let neighbour = index + (translation < 0 ? 1 : -1)
        if state.spaces.indices.contains(neighbour),
          warmedSwipeDestinations.insert(state.spaces[neighbour].id).inserted {
          emit(.warmSpace(spaceId: state.spaces[neighbour].id))
        }
      }
      prepareSpacePageHost()
      spacePageHost?.configureCreationEdge(dark: state.dark,
        accent: RadiusNativeSpaceCreationEdgeView.themeAccent(look: state.spaceLook,
          fallback: NSColor.radiusHex(state.accentColor, fallback: .controlAccentColor)))
      let excess = spacePageHost?.trackSwipe(from: sidebarPageView, spaces: state.spaces,
        translation: translation, allowsSpaceCreation: canCreate, reducedMotion: reducedMotion,
        releaseVelocity: result.ended ? result.velocity * gain : nil) ?? 0
      let cue = spaceCreationOverdrag.update(excess: excess, timestamp: event.timestamp)
      if cue.armedChanged && state.spaceSwipeHaptics { performSpaceSwipeHaptic() }
    }
    let releaseTranslation = !reducedMotion
      ? spacePageHost?.swipeTranslation ?? translation : translation
    if result.ended, result.translation != nil, canCreate, state.spaces.last?.active == true,
      spaceCreationOverdrag.finish(timestamp: event.timestamp) {
      beginSpaceCreation(fromOverdrag: true)
    } else if result.ended, result.translation != nil, let translation = releaseTranslation,
      let id = RadiusNativeSpaceSwipe.destination(translation: translation,
        width: spacePageHost?.surface.bounds.width ?? sidebarView.bounds.width, spaces: state.spaces, velocity: result.velocity) {
      if !reducedMotion { spacePageHost?.startSwipeLanding(to: id) }
      if state.spaceSwipeHaptics { performSpaceSwipeHaptic() }
      emit(.selectSpace(spaceId: id))
    } else if result.ended || !result.consumed {
      spaceCreationOverdrag.reset()
      spacePageHost?.cancelSwipe(from: sidebarPageView, animated: !reducedMotion)
    }
    if result.ended { spaceSwipeGeometry = nil }
    return result.consumed ? nil : event
  }

  deinit {
    tabShortcutHintReveal?.cancel()
    if let sidebarOverlayEventMonitor { NSEvent.removeMonitor(sidebarOverlayEventMonitor) }
    if let tabShortcutHintMonitor { NSEvent.removeMonitor(tabShortcutHintMonitor) }
  }

  /// Local dispatch only: leave page clicks intact and never synthesize input.
  func handleSidebarOverlayEvent(_ event: NSEvent) -> NSEvent? {
    guard isAttached, isSpacePresented, event.window === parentWindow,
      !state.contentFullscreen else { return event }
    // Typing is never delayed by the entrance: intentional keyboard input
    // finishes the visual settle and installs the editor before dispatch.
    if event.type == .keyDown, spaceCreationActive, spacePageHost?.isAnimating == true {
      spacePageHost?.settle()
    }
    if event.type == .mouseMoved {
      reconcileTabPointerHover()
      reconcileSidebarChromePointerHover(at: event.locationInWindow)
    }
    guard sidebarCollapsed else { return event }
    let point = rootView.convert(event.locationInWindow, from: nil)
    guard point.x.isFinite, point.y.isFinite else { return event }
    let hoverEvent = event.type == .mouseMoved || event.type == .mouseEntered
    let inRevealEdge = sidebarRevealEdge.frame.contains(point)
    // Only a pointer-exit dismissal can reverse on the departing card. Once
    // it is offscreen, ordinary page hover must use the reveal edge again.
    let returningToCard = collapsedSidebarOverlayCanResumeOnHover
      && motionCoordinator.hasFrameAnimation(key: "chrome:sidebar")
      && sidebarView.alphaValue > 0 && sidebarView.frame.contains(point)
    if hoverEvent, !collapsedSidebarOverlayVisible,
      rootView.bounds.contains(point), inRevealEdge || returningToCard,
      !sidebarOverlayInteractionInProgress {
      _ = revealCollapsedSidebarOverlay()
    }
    if event.type == .leftMouseDown || event.type == .rightMouseDown ||
      (event.type == .keyDown && event.keyCode == 53) {
      collapsedSidebarOverlayCanResumeOnHover = false
    }
    guard floatingSidebarPresented else { return event }
    let inHoverCorridor = hoverEvent && sidebarOverlayHoverFrame.contains(point)
    if (sidebarView.frame.contains(point) || inHoverCorridor), event.type != .keyDown {
      collapsedSidebarOverlayHideWorkItem?.cancel()
      collapsedSidebarOverlayHideWorkItem = nil
      orderOmniboxAbovePageSurfaces()
      return event
    }
    guard !sidebarOverlayInteractionInProgress else { return event }
    if event.type == .mouseMoved {
      scheduleCollapsedSidebarOverlayHide()
    } else if event.type == .leftMouseDown || event.type == .rightMouseDown {
      _ = hideCollapsedSidebarOverlay()
    } else if event.type == .keyDown, event.keyCode == 53 {
      _ = hideCollapsedSidebarOverlay()
      return nil
    }
    return event
  }

  func detach(preservingSidebar: Bool = false) {
    dockingFloatingSidebar = false
    endDisclosureClip()
    paneColorClient?.onPaneColor = nil
    try? paneColorClient?.close()
    paneColorClient = nil
    paneColorTargets = []
    paneColorValues.removeAll()
    paneColorFailureReported = false
    browserCardChromeView.retainHeaderAppearances(keys: [])
    paneDragPresenter?.onPresentation = nil
    paneInsertionPresenter?.onPresentation = nil
    paneInsertionPresenter?.cancel()
    paneInsertionPresenter = nil
    paneResizePresenter?.onPresentation = nil
    paneResizePresenter?.cancel()
    paneResizePresenter = nil
    paneDragPresenter?.cancel()
    paneChromePresentation = .idle
    paneControlVisibility.restore()
    if windowBackdropView.superview !== rootView {
      RadiusNativePaneDragGround.restore(windowBackdropView, to: rootView)
    }
    paneDragPresenter = nil
    preparedPaneInput = nil
    paneInputConfigurationRevision = nil
    sidebarPaneGeometry = nil
    if ProcessInfo.processInfo.environment["RADIUS_NATIVE_SHELL_TRACE"] == "1" {
      FileHandle.standardError.write("[native-shell-trace] swift-detach isAttached=\(isAttached) rootInWindow=\(rootView.superview != nil) headers=\(splitTitleHeaders.count)\n".data(using: .utf8)!)
    }
    spaceSwipe.reset()
    sidebarPageView.onInputEligibilityChanged = nil
    spaceCreationView.dismissProfileInfo()
    sidebarView.onPresentationGeometryChanged = nil
    spaceCreationActive = false
    spaceCreationEntering = false
    spacePageHost?.unregister(spaceCreationPage)
    spaceCreationPage.isHidden = true
    spaceCreationView.isHidden = true
    spacePageHost?.unregister(sidebarPageView); spacePageHost = nil
    if let overlay = spaceOverlayRoot {
      parentWindow?.setAccessibilityChildren(parentWindow?.accessibilityChildren()?.filter { ($0 as AnyObject) !== overlay })
      rootView.addSubview(sidebarResizeHandle)
      rootView.addSubview(omniboxEditorView)
      overlay.removeFromSuperview(); spaceOverlayRoot = nil
    }
    sidebarPageView.onRestore = nil
    sidebarPageView.transitionOwner?.cancel()
    spaceTransition.cancel()
    pendingSidebarPageActionsTarget = nil
    sidebarPageActions.dismiss()
    sidebarCopyButton.resetCopyFeedback()
    guard isAttached else { return }
    clearTabPointerHover()
    setTabShortcutHintsHeld(false)
    if let tabShortcutHintMonitor { NSEvent.removeMonitor(tabShortcutHintMonitor) }
    tabShortcutHintMonitor = nil
    if let sidebarOverlayEventMonitor { NSEvent.removeMonitor(sidebarOverlayEventMonitor) }
    sidebarOverlayEventMonitor = nil
    cancelActiveTabDrag(relayout: false)
    finishDragLanding()
    dragAutoscroll?.stop()
    dragAutoscroll = nil
    NotificationCenter.default.removeObserver(self)
    NSWorkspace.shared.notificationCenter.removeObserver(self)
    rowTransitions.cancelAll()
    chromeTransitions.cancelAll()
    selectionRow = nil
    selectionGlide.detach()
    selectedTabRevealRow = nil
    selectedTabIndicator.reset()
    selectedTabRevealScroll.cancel()
    groupBackgroundExits.removeAll()
    motionCoordinator.removeAll()
    collapsedGroupDwellWorkItem?.cancel()
    collapsedGroupDwellWorkItem = nil
    collapsedGroupDwellID = nil
    collapsedSidebarOverlayHideWorkItem?.cancel()
    collapsedSidebarOverlayHideWorkItem = nil
    collapsedSidebarOverlayVisible = false
    collapsedSidebarOverlayCanResumeOnHover = false
    dragGhostView?.removeFromSuperview()
    dragGhostView = nil
    groupDragOverlayView?.removeFromSuperview()
    groupDragOverlayView = nil
    groupDragOverlaySnapshotFrames.removeAll()
    groupDragOverlayView?.removeFromSuperview()
    groupDragOverlayView = nil
    dragSourceItem = nil
    dragPresentation = nil
    dragProjectionCache.reset()
    groupDragProjectionCache.reset()
    sidebarPreviewSession.reset()
    dragCoordinator.reset()
    sidebarDragSession = nil
    paneTearOutSources.removeAll()
    tearOutTargetGhostView?.removeFromSuperview()
    tearOutTargetGhostView = nil
    dragProjectedGhostRowID = nil
    dragProjectedScene = nil
    dragProjectedState = nil
    dragProjectedPreviewGroupId = nil
    pendingTabProjection = nil
    pendingTabRenames.removeAll()
    hasPendingRenameTitles = false
    pendingCommandActions.removeAll()
    pendingSpaceTargets.removeAll()
    for operationID in Array(finishingTearOutSources.keys) { releaseFinishingTearOutSource(operationID) }
    pendingCommandTabIds.removeAll()
    pendingCommandOrder.removeAll()
    transientSplitResizeCommandSessions.removeAll()
    transientSplitResizeCommandOrder.removeAll()
    clearSplitResizePresentation(relayout: false)
    for view in splitResizeHandleViews.values {
      view.cancelActiveDrag(notify: false)
      view.removeFromSuperview()
    }
    splitResizeHandleViews.removeAll()
    splitResizeDividerGeometry.removeAll()
    for view in splitPaneNavigationViews.values { view.removeFromSuperview() }
    splitPaneNavigationViews.removeAll()
    splitTitleHeaders.values.forEach { $0.removeFromSuperview() }
    splitTitleHeaders.removeAll()
    for view in splitPaneOmniboxActivationViews.values { view.removeFromSuperview() }
    splitPaneOmniboxActivationViews.removeAll()
    for view in splitPaneSplitControlViews.values { view.removeFromSuperview() }
    splitPaneSplitControlViews.removeAll()
    for view in splitPanePwaInstallControlViews.values { view.removeFromSuperview() }
    splitPanePwaInstallControlViews.removeAll()
    for view in splitPaneTerminalControlViews.values { view.removeFromSuperview() }
    splitPaneTerminalControlViews.removeAll()
    for view in splitPaneDiffControlViews.values { view.removeFromSuperview() }
    splitPaneDiffControlViews.removeAll()
    for view in splitPaneExtensionToolbarViews.values { view.removeFromSuperview() }
    splitPaneExtensionToolbarViews.removeAll()
    for view in splitPaneBookmarkControlViews.values { view.removeFromSuperview() }
    splitPaneBookmarkControlViews.removeAll()
    for view in splitPaneBookmarksBarViews.values { view.removeFromSuperview() }
    splitPaneBookmarksBarViews.removeAll()
    for view in splitPaneSiteControlViews.values { view.removeFromSuperview() }
    splitPaneSiteControlViews.removeAll()
    for view in splitPaneCloseSplitControlViews.values { view.removeFromSuperview() }
    splitPaneCloseSplitControlViews.removeAll()
    activePaneToolbarPresentation = nil
    activePaneToolbarGeometry = nil
    activePaneToolbarTargetTabId = nil
    activePaneToolbarTargetCellId = nil
    permissionPromptPresentationGate.reset()
    permissionPopoverSourceView = nil
    clearCommandFailure()
    onNativeHoverInvalidated?()
    hoverCardSession?.dismiss()
    hoverCardSession = nil
    splitMenuSession?.dismiss()
    splitMenuSession = nil
    splitMenuSourceView = nil
    nativeSplitMenuSourceEnvelope = nil
    nativeSplitMenuRequest = nil
    pendingSplitMenuPresentation = nil
    bookmarkPopoverSession?.dismiss()
    bookmarkPopoverSession = nil
    bookmarkPopoverSourceView = nil
    permissionPopoverSession?.dismiss()
    permissionPopoverSession = nil
    findInPageSession?.dismiss(animated: false)
    findInPageSession = nil
    _ = downloadsPopoverSession?.dismiss()
    downloadsPopoverSession = nil
    _ = passwordSavePromptSession?.dismiss(notify: .dismiss)
    passwordSavePromptSession = nil
    _ = chooserDialogSession?.dismiss(notify: .cancel)
    chooserDialogSession = nil
    _ = addProjectDialogSession?.dismiss(notify: .cancel)
    addProjectDialogSession = nil
    renameSheetSession?.dismiss()
    renameSheetSession = nil
    inlineRenameTitle?.finishRename(commit: false)
    inlineRenameTitle = nil
    inlineRenameTabId = nil
    omniboxEditorView.dismissActiveSession()
    urlBarSurfaces.removeAll()
    browserCardChromePlan = nil
    resetChromePresentationDeferral()
    browserCardPresentationGate.clear()
    browserCardChromeView.update(nil)
    paneBackingView.update(nil, terminalFrames: [], dark: state.dark)
    paneBackingView.removeFromSuperview()
    for view in blankPageViews.values { view.removeFromSuperview() }
    blankPageViews.removeAll()
    for view in viewportLoadingViews.values { view.removeFromSuperview() }
    viewportLoadingViews.removeAll()
    for view in agentControlViews.values { view.removeFromSuperview() }
    agentControlViews.removeAll()
    windowBackdropPath = CGMutablePath(); emptyCanvasBackdropPath = nil
    pendingWindowBackdropPath = CGMutablePath()
    windowBackdropView.update(regions: [])
    dragAcceptedGroupDrop = nil
    dragPlacementDecision = nil
    dragAllowedCollapsedGroupIDs.removeAll()
    dragHitTestItems.removeAll()
    tabPlacementMachine.reset()
    // Rehosting moves these containers intact. Retain the keyed views (and
    // favicon rasters) and let the first nonanimated layout reconcile them.
    // Final disposal must remove views before forgetting their identities.
    if !preservingSidebar {
      for view in rowViews.values { view.removeFromSuperview() }
      rowViews.removeAll()
      for view in chromeViews.values { view.removeFromSuperview() }
      chromeViews.removeAll()
      for view in groupBackgroundViews.values { view.removeFromSuperview() }
      groupBackgroundViews.removeAll()
      presentationItems.removeAll()
    }
    tabDocumentView.setAccessibilityChildren(nil)
    tabDocumentView.setAccessibilitySelectedChildren(nil)
    sidebarAccessibilityKey = nil
    accessibilitySelectedChild = nil
    sidebarReconciliationKey = nil
    sidebarSceneCache.reset()
    trafficLights?.restore(from: rootView)
    trafficLights = nil
    if let parentWindow {
      if isSpacePresented {
        for (type, visible) in originalTrafficLightVisibility {
          parentWindow.standardWindowButton(type)?.isHidden = !visible
        }
      }
      let remainingChildren = parentWindow.accessibilityChildren()?.filter {
        ($0 as AnyObject) !== rootView
      }
      parentWindow.setAccessibilityChildren(remainingChildren)
    }
    originalTrafficLightVisibility.removeAll()
    lastGeometryLayout = nil
    lastGeometryLayoutRevision = nil
    lastGeometryNativeLayoutRevision = nil
    lastSplitViewports.removeAll()
    lastManagedViewportTargetWebContentsIds.removeAll()
    lastVisibleViewportTargetWebContentsIds.removeAll()
    lastSpaceCreationActive = false
    lastNativeBlankTabIDs = []
    lastTearOutTargetLayout = nil
    rootView.removeFromSuperview()
    rootView.onLayout = nil
    sidebarView.onMouseEntered = nil
    sidebarView.onMouseExited = nil
    sidebarView.onBackgroundMouseDown = nil
    pageTopWindowDragView.onBackgroundMouseDown = nil
    spaceCreationView.onBackgroundMouseDown = nil
    spaceCreationCanvas.onBackgroundMouseDown = nil
    tabDocumentView.onBackgroundMouseDown = nil
    tabClipView.onBackgroundMouseDown = nil
    tabScrollView.onBackgroundMouseDown = nil
    parentWindow = nil
    isAttached = false
  }

  private func updateNativeWindowChrome() {
    guard isSpacePresented, let parentWindow else { return }
    let systemFullscreen = enteringSystemFullscreen || parentWindow.styleMask.contains(.fullScreen)
    if state.pagePopup {
      trafficLights?.restore(from: rootView)
      for type in RadiusNativeWindowChromePolicy.trafficLightButtonTypes {
        parentWindow.standardWindowButton(type)?.isHidden = state.contentFullscreen && !systemFullscreen
      }
      return
    }
    if systemFullscreen || state.contentFullscreen {
      trafficLights?.restore(from: rootView)
      for type in RadiusNativeWindowChromePolicy.trafficLightButtonTypes {
        parentWindow.standardWindowButton(type)?.isHidden = !systemFullscreen
      }
      return
    }
    trafficLights?.present(in: rootView, horizontalOffset: state.sidebarOnRight ? 0 : sidebarView.frame.minX, verticalOffset: sidebarView.frame.minY,
      visible: !state.sidebarOnRight && sidebarVisuallyPresented)
  }

  private func scheduleCollapsedSidebarOverlayHide() {
    guard sidebarCollapsed,
      collapsedSidebarOverlayVisible,
      !sidebarOverlayInteractionInProgress
    else { return }
    collapsedSidebarOverlayHideWorkItem?.cancel()
    let workItem = DispatchWorkItem { [weak self] in
      guard let self,
        self.sidebarCollapsed,
        self.collapsedSidebarOverlayVisible,
        !self.sidebarOverlayInteractionInProgress,
        let parentWindow = self.parentWindow
      else { return }
      self.collapsedSidebarOverlayHideWorkItem = nil
      let pointInRoot = self.rootView.convert(
        parentWindow.mouseLocationOutsideOfEventStream,
        from: nil
      )
      _ = self.hideCollapsedSidebarOverlayIfPointerOutside(pointInRoot)
    }
    collapsedSidebarOverlayHideWorkItem = workItem
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: workItem)
  }

  @discardableResult
  func hideCollapsedSidebarOverlayIfPointerOutside(_ pointInRoot: CGPoint) -> Bool {
    guard floatingSidebarPresented, !sidebarOverlayInteractionInProgress,
      pointInRoot.x.isFinite, pointInRoot.y.isFinite,
      !sidebarOverlayHoverFrame.contains(pointInRoot) else { return false }
    return hideCollapsedSidebarOverlay(allowHoverResume: true)
  }

  private func layoutChrome(animated: Bool) {
    retainedSpaceLayout = nil
    guard isAttached else { return }
    // A borrowed page is presentation-only. Apply the latest model once it is
    // returned; never convert rows between two profile windows mid-flight.
    // Resize/fullscreen/Reduced Motion revoke the lease synchronously.
    if let owner = sidebarPageView.transitionOwner {
      if spacePageRootBounds == rootView.bounds && !reducedMotion &&
        sidebarPresented && !state.contentFullscreen {
        // Membership/selection is live even while native rows are leased.
        // The footer is outside the pager and must not wait for settling.
        spacesView.update(spaces: state.spaces, dark: state.dark)
        return
      }
      owner.cancel()
    }
    // Direct-manipulation geometry must not acquire implicit CALayer easing.
    // Explicit Motion animations remain owned by the motion coordinator.
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    var geometryToPublish: RadiusNativeBrowserGeometry?
    defer {
      CATransaction.commit()
      if let geometry = geometryToPublish {
        // Electron covers newly visible panes in the same compositor update
        // as their bounds. An AppKit post-commit callback alone cannot order
        // those remote GPU layers against this native layer tree.
        if isAttached && geometry.sequence == geometrySequence {
          geometryHandler(geometry)
        }
      }
    }
    let traceStart = performanceTrace.beginSpan()
    defer { performanceTrace.finishSpan(.layout, startedAt: traceStart, nativeRevision: state.nativeRevision) }
    updateNativeWindowChrome()
    let metrics = self.metrics
    let sidebarWidth = CGFloat(metrics.sidebarWidth)
    // A collapsed sidebar remains collapsed in committed browser geometry, but
    // AppKit may temporarily present it above the full-width browser viewport
    // while another window's tab is hovering this window as a tear-out target.
    // This is presentation-only state: it must never resize Chromium or mutate
    // the Electron-owned sidebar/tab model.
    let browserGeometry = RadiusNativeBrowserGeometryEngine.layout(
      windowContentBounds: rootView.bounds,
      sidebarWidth: sidebarWidth,
      sidebarMinimumWidth: CGFloat(state.sidebarMinimumWidth),
      sidebarMaximumWidth: CGFloat(metrics.sidebarMaximumWidth),
      sidebarCollapsed: sidebarCollapsed,
      sidebarOnRight: state.sidebarOnRight,
      contentFullscreen: state.contentFullscreen,
      contentFullscreenWebContentsId: state.contentFullscreenWebContentsId,
      nativeSplitControlEnabled: state.nativeSplitControlEnabled,
      sidebarNavigation: !state.pagePopup,
      pagePopup: state.pagePopup,
      input: state.singlePaneLayout
    )
    if let pendingTabProjection,
      let acceptedRevision = pendingTabProjection.acceptedNativeRevision,
      state.nativeRevision >= acceptedRevision
    {
      self.pendingTabProjection = nil
    }
    let activeProjectedScene = draggedItemID != nil ? dragProjectedScene : nil
    let activeProjectedState = draggedItemID != nil ? dragProjectedState : nil
    let retainedProjection = activeProjectedScene == nil ? pendingTabProjection : nil
    let scene =
      activeProjectedScene
      ?? retainedProjection?.scene
      ?? buildSidebarScene(state: state)
    let renderState = activeProjectedState ?? retainedProjection?.state ?? state
    let previewGroupId =
      draggedItemID != nil
      ? dragProjectedPreviewGroupId
      : retainedProjection?.visibleGroupId
    sidebarScene = scene
    let sidebarInset = floatingSidebarInset
    var sidebarTargetFrame = revealedSidebarFrame
    if !sidebarPresented {
      sidebarTargetFrame.origin.x = state.sidebarOnRight ? rootView.bounds.maxX : -sidebarTargetFrame.width
    }
    // State acknowledgements and unrelated layout passes may arrive before the
    // next display tick. Keep a same-target toggle alive instead of snapping it
    // to the end. Changed geometry (live resize) and Reduced Motion still settle
    // immediately; repeated toggles retarget from the current presented frame.
    let animateSidebar = animated && !state.contentFullscreen
    let preserveSidebarMotion = !state.contentFullscreen
    motionCoordinator.setSidebarFrame(
      sidebarTargetFrame,
      for: sidebarView,
      key: "chrome:sidebar",
      animated: animateSidebar,
      configuration: motion,
      preserveActiveAnimation: preserveSidebarMotion
    ) { [weak self] in
      guard let self else { return }
      self.collapsedSidebarOverlayCanResumeOnHover = false
      if self.dockingFloatingSidebar {
        self.dockingFloatingSidebar = false
        self.layoutChrome(animated: false)
      } else {
        self.presentSidebarChrome()
      }
      self.presentPendingSidebarPageActions()
    }
    sidebarView.isHidden = state.pagePopup
    let creatingSpace = spaceCreationActive && !spaceCreationEntering
    if state.contentFullscreen { spaceCreationView.dismissProfileInfo() }
    if spacePageHost == nil {
      sidebarPageView.frame = sidebarView.bounds
      sidebarPageView.isHidden = creatingSpace
      spaceCreationPage.frame = sidebarView.bounds
      spaceCreationPage.isHidden = !creatingSpace
    }
    updateSpacePageEligibility()
    // The pager may synchronously lay out this neighbor at the selected
    // Space's width. Stop once that newer layout has been applied.
    guard self.metrics.sidebarWidth == metrics.sidebarWidth else { return }
    // Center the form in the visible sidebar, including the gutter before
    // the browser card. Keep the title at the top and actions above the dock.
    let creationTop = RadiusNativeSidebarBrowserGeometry.headerHeight - RadiusNativeSpaceCreationLayout.topInset
    spaceCreationView.frame = CGRect(x: 0, y: creationTop, width: revealedSidebarFrame.width,
      height: max(0, sidebarView.bounds.height - creationTop - RadiusNativeSidebarBrowserGeometry.footerHeight))
    // The form includes the browser gutter for visual centering, but its
    // scrollbar must end before the overlaid sidebar resize target.
    let creationResizeFrame = RadiusNativeSidebarResizeHandle.hitFrame(sidebarWidth: sidebarWidth, height: 0)
    let creationScrollerInset = state.sidebarOnRight ? 0 : max(0, spaceCreationView.bounds.width - creationResizeFrame.minX)
    if spaceCreationView.bodyScroll.scrollerInsets.right != creationScrollerInset {
      spaceCreationView.bodyScroll.scrollerInsets.right = creationScrollerInset
    }
    let accent = NSColor.radiusHex(creatingSpace ? spaceCreationView.colorHex : state.accentColor,
      fallback: .controlAccentColor)
    let floatingSidebar = (sidebarCollapsed || dockingFloatingSidebar) && sidebarVisuallyPresented
    let floatingSidebarMode = !state.pagePopup && (sidebarCollapsed || dockingFloatingSidebar) && !state.contentFullscreen
    sidebarRevealEdge.frame = CGRect(x: state.sidebarOnRight ? rootView.bounds.maxX - 4 : 0,
      y: 8, width: 4, height: max(0, rootView.bounds.height - 16))
    sidebarRevealEdge.isHidden = state.pagePopup || !sidebarCollapsed || sidebarPresented || state.contentFullscreen
    let floatingMaterial = floatingSidebarMode && !dismissingDockedSidebar
    sidebarView.floatingCornerRadius = floatingMaterial ? RadiusNativeFloatingSidebarBackdrop.cornerRadius : 0
    sidebarView.layer?.cornerRadius = sidebarView.floatingCornerRadius
    sidebarView.layer?.masksToBounds = floatingMaterial
    sidebarView.layer?.zPosition = floatingSidebarMode ? RadiusNativeChromeLayer.floatingSidebar : 0
    if RadiusNativeLowGraphics.enabled {
      let ground = state.dark
        ? NSColor(srgbRed: 30/255, green: 30/255, blue: 32/255, alpha: 1)
        : NSColor(srgbRed: 246/255, green: 246/255, blue: 248/255, alpha: 1)
      sidebarView.layer?.backgroundColor = ground.cgColor
      parentWindow?.backgroundColor = ground
    }
    // The material and header controls follow the sidebar's presentation frame
    // in one callback; no independent fade can erase them during dismissal.
    floatingSidebarBackdrop.isHidden = !floatingMaterial
    if floatingMaterial {
      floatingSidebarBackdrop.update(theme: .init(accentColor: radiusChromeTint(accent)), dark: state.dark, look: state.spaceLook)
    }
    navigationControlsView.layer?.zPosition = floatingSidebar
      ? RadiusNativeChromeLayer.floatingSidebarControls : RadiusNativeChromeLayer.controls
    let browserChromeHidden = state.contentFullscreen
    let pageChromeHidden = browserChromeHidden || creatingSpace
    spaceCreationCanvas.frame = browserGeometry.browserCardFrame ?? .zero
    spaceCreationCanvas.update(dark: state.dark, accent: accent)
    spaceCreationCanvas.isHidden = !creatingSpace || browserChromeHidden || spaceCreationCanvas.frame.isEmpty
    pageTopWindowDragView.frame = RadiusNativePageTopWindowDragGeometry.frame(
      in: rootView.bounds, browserCard: browserGeometry.browserCardFrame,
      hidden: state.pagePopup || browserChromeHidden || state.contentFullscreenWebContentsId != nil ||
        parentWindow?.styleMask.contains(.fullScreen) == true)
    pageTopWindowDragView.isHidden = pageTopWindowDragView.frame.isEmpty
    let splitGeometry = RadiusNativeSplitPaneGeometryEngine.layoutWithDividers(
      browserCardFrame: browserGeometry.browserCardFrame,
      splitLayout: state.splitLayout,
      activeTabId: state.activeTabId,
      sizeOverrides: splitResizeSizeOverrides
    )
    let splitPaneGeometry = splitGeometry.panes
    pendingSplitDividers = splitGeometry.dividers
    pendingSplitChromeHidden = pageChromeHidden
    windowBackdropView.frame = rootView.bounds
    pendingWindowBackdropPath = RadiusNativeWindowBackdropGeometry.path(
      bounds: rootView.bounds, card: browserGeometry.browserCardFrame,
      hidden: browserChromeHidden, cardRadius: 0)
    emptyCanvasBackdropPath = RadiusNativeWindowBackdropGeometry.hasEmptyCanvas(state)
      ? RadiusNativeWindowBackdropGeometry.path(bounds: rootView.bounds,
        card: browserGeometry.browserCardFrame,
        hidden: browserChromeHidden, emptyCanvas: true) : nil
    // Revoke corner/empty-canvas coverage before publishing viewport geometry.
    // The exact native receipt authorizes the rounded cutout after the guest
    // has adopted its matching clip, or full coverage after guest removal.
    windowBackdropView.update(path: pendingWindowBackdropPath)
    windowBackdropView.updateTheme(.init(accentColor: radiusChromeTint(accent)), dark: state.dark)
    windowBackdropView.updateSpaceLook(state.spaceLook, dark: state.dark)
    sidebarView.setAccessibilityHidden(!sidebarPresented)
    sidebarResizeHandle.sidebarOnRight = state.sidebarOnRight
    sidebarResizeHandle.sidebarWidth = sidebarWidth
    sidebarResizeHandle.minimumWidth = CGFloat(state.sidebarMinimumWidth)
    sidebarResizeHandle.maximumWidth = CGFloat(metrics.sidebarMaximumWidth)
    sidebarResizeHandle.isHidden = sidebarCollapsed
    sidebarResizeHandle.frame = RadiusNativeSidebarResizeHandle.hitFrame(
      sidebarWidth: state.sidebarOnRight ? revealedSidebarFrame.minX + RadiusNativeBrowserGeometryEngine.outerInset / 2 : sidebarWidth,
      height: rootView.bounds.height
    )
    let activeSlot = state.splitLayout.slots.first(where: {
      $0.id == state.splitLayout.activeSlotId
    })
    let activeTab = state.tabs.first(where: { $0.tabId == state.activeTabId })
    let splitPaneToolbarContexts = RadiusNativeFocusedSplitPaneToolbarResolver.resolveAll(
      presentations: state.splitPaneToolbars,
      panes: splitPaneGeometry,
      contentFullscreen: pageChromeHidden,
      sidebarNavigation: !state.pagePopup
    )
    let focusedSplitPaneToolbarContext = splitPaneToolbarContexts.first(where: {
      $0.pane.focused && $0.presentation.tabId == state.activeTabId
    })
    let splitViewports = RadiusNativeSplitViewportGeometryEngine.layout(
      panes: splitPaneGeometry,
      toolbarContexts: splitPaneToolbarContexts,
      contentFullscreen: state.contentFullscreen
    )
    updateBlankPages(geometry: browserGeometry, splitViewports: splitViewports)
    updateAgentControls(geometry: browserGeometry, splitViewports: splitViewports)
    let cardAccent = accent.usingColorSpace(.sRGB)
      ?? NSColor(srgbRed: 67.0/255, green: 101.0/255, blue: 245.0/255, alpha: 1)
    browserCardChromeView.frame = rootView.bounds
    browserCardChromePlan = RadiusNativeBrowserCardChromePlan.make(
      geometry: browserGeometry, single: state.singlePaneLayout, activeTabID: state.activeTabId,
      panes: splitPaneGeometry, contexts: splitPaneToolbarContexts, splitViewports: splitViewports,
      dark: state.dark,
      accent: .init(red: cardAccent.redComponent, green: cardAccent.greenComponent,
        blue: cardAccent.blueComponent, alpha: cardAccent.alphaComponent),
      hidden: pageChromeHidden)
      ?? RadiusNativeBrowserCardChromePlan.makeEmptyWindow(state: state,
        geometry: browserGeometry, hidden: pageChromeHidden)
    // Backing lives below guests, so it is safe to update before their async
    // geometry receipt. The old backing also survives native close until this
    // layout replaces it; there is never a glass-only hole inside a pane.
    let terminalIDs = Set(state.tabs.filter {
      guard let url = URL(string: $0.url) else { return false }
      return url.scheme == "radius" && url.host == "terminal"
    }.map(\.tabId))
    let terminalFrames = browserGeometry.enabled
      ? (state.activeTabId.map { terminalIDs.contains($0) } == true
        ? browserGeometry.viewportRect.map { [$0] } ?? [] : [])
      : splitViewports.filter { terminalIDs.contains($0.tabId) }.map { $0.viewportRect.cgRect }
    if let parent = paneBackingView.superview {
      paneBackingView.frame = rootView.convert(rootView.bounds, to: parent)
    }
    paneBackingView.update(browserCardChromePlan, terminalFrames: terminalFrames, dark: state.dark)
    paneBackingView.isHidden = rootView.isHidden || browserCardChromePlan == nil
    // Only the complete, identity-validated card plan can open glass gutters.
    // Partial/pending layouts retain the conservative whole-frame exclusion;
    // native mode still waits for its exact viewport receipt before presentation.
    windowBackdropPath = RadiusNativeWindowBackdropGeometry.path(
      bounds: rootView.bounds, card: browserGeometry.browserCardFrame,
      splitPanes: browserGeometry.enabled ? [] : (browserCardChromePlan?.cards.map(\.frame) ?? []),
      hidden: browserChromeHidden)
    let paneToolbarPresentation: RadiusNativeSinglePaneLayout?
    var paneToolbarGeometry: RadiusNativeToolbarGeometryLayout?
    if creatingSpace {
      paneToolbarPresentation = nil
      paneToolbarGeometry = nil
    } else if state.singlePaneLayout.enabled,
      state.singlePaneLayout.targetWebContentsId == state.activeTabId
    {
      paneToolbarPresentation = state.singlePaneLayout
      paneToolbarGeometry = RadiusNativeToolbarGeometryLayout(
        omniboxSurfaceFrame: browserGeometry.omniboxSurfaceFrame,
        omniboxActivationFrame: browserGeometry.omniboxActivationFrame,
        splitControlFrame: browserGeometry.splitControlFrame,
        pwaControlFrame: browserGeometry.pwaControlFrame,
        bookmarkControlFrame: browserGeometry.bookmarkControlFrame,
        siteControlFrame: browserGeometry.siteControlFrame,
        extensionToolbarFrame: browserGeometry.extensionToolbarFrame,
        terminalControlFrame: browserGeometry.terminalControlFrame,
        diffControlFrame: browserGeometry.diffControlFrame,
        closeSplitControlFrame: nil
      )
    } else if let focusedSplitPaneToolbarContext {
      paneToolbarPresentation = focusedSplitPaneToolbarContext.toolbarPresentation
      paneToolbarGeometry = RadiusNativeSidebarBrowserGeometry.toolbar(sidebarWidth: sidebarWidth, sidebarOnRight: state.sidebarOnRight, floating: sidebarCollapsed, origin: revealedSidebarFrame.origin)
    } else {
      paneToolbarPresentation = nil
      paneToolbarGeometry = nil
    }
    if sidebarCollapsed, floatingSidebarMode, paneToolbarPresentation != nil {
      paneToolbarGeometry = RadiusNativeSidebarBrowserGeometry.toolbar(
        sidebarWidth: sidebarWidth, sidebarOnRight: state.sidebarOnRight, floating: sidebarCollapsed, origin: revealedSidebarFrame.origin)
    }
    activePaneToolbarPresentation = paneToolbarPresentation
    activePaneToolbarGeometry = paneToolbarGeometry
    activePaneToolbarTargetTabId = paneToolbarPresentation?.targetWebContentsId
    activePaneToolbarTargetCellId = focusedSplitPaneToolbarContext?.presentation.cellId
    if omniboxEditorView.isSessionActive {
      let targetMatches =
        omniboxEditorView.activeTargetTabId == activePaneToolbarTargetTabId
        && omniboxEditorView.activeTargetCellId == activePaneToolbarTargetCellId
      if
        targetMatches,
        let omniboxSurfaceFrame = paneToolbarGeometry?.omniboxSurfaceFrame
          ?? (RadiusNativeWindowBackdropGeometry.hasEmptyCanvas(state) ? browserGeometry.browserCardFrame : nil),
        !omniboxSurfaceFrame.isEmpty
      {
        _ = omniboxEditorView.reanchor(
          anchorRect: .init(RadiusNativeSidebarBrowserGeometry.searchAnchor(in: rootView.bounds)),
          accentColor: state.accentColor,
          appearance: state.dark ? "dark" : "light"
        )
      } else {
        omniboxEditorView.dismissActiveSession()
        // Dismissing a palette must not abort the layout transaction. A split
        // may have changed the focused cell: still publish its headers, gutters
        // and viewport receipt instead of retaining the outgoing full-width card.
      }
    }
    pendingSplitTitleHeaders = splitPaneToolbarContexts
    var preparedSidebarGeometry: (slot: RadiusNativeTabSlot, bounds: CGRect, frames: [String: CGRect])?
    if !pageChromeHidden, let activeSlot, let card = browserGeometry.browserCardFrame {
      var frames = Dictionary(uniqueKeysWithValues: splitPaneGeometry.map { ($0.cellId, $0.frame) })
      if frames.isEmpty, case .leaf(let id, _) = activeSlot.root { frames[id] = card }
      if !frames.isEmpty { preparedSidebarGeometry = (activeSlot, card, frames) }
    }
    // Prepare while hidden too. Eligibility to consume this snapshot is a
    // presentation decision; it must not erase the cached layout itself.
    do {
      let configuration: RadiusNativePaneDragPresenter.Configuration?
      if !pageChromeHidden, let activeSlot, let card = browserGeometry.browserCardFrame,
        RadiusNativePaneDragPresenter.supportedPaneCounts.contains(splitPaneGeometry.count),
        splitViewports.count == splitPaneGeometry.count,
        let projection = try? RadiusNativePaneKitAdapter.project(slot: activeSlot,
          revision: UInt64(max(0, state.nativeLayoutRevision)), focusedCellID: state.splitLayout.focusedCellId) {
        configuration = .init(projection: projection, bounds: card,
          panes: Dictionary(uniqueKeysWithValues: splitPaneGeometry.map { ($0.cellId, $0.frame) }),
          viewports: Dictionary(uniqueKeysWithValues: splitViewports.map { ($0.cellId, $0.viewportRect.cgRect) }),
          titles: Dictionary(uniqueKeysWithValues: splitPaneGeometry.map { pane in
            (pane.cellId, state.tabs.first(where: { $0.tabId == pane.tabId })?.title ?? "Pane")
          }), dark: state.dark, accentColor: accent)
      } else if !pageChromeHidden, browserGeometry.enabled,
        let activeSlot, case .leaf(let cellID, let tabID) = activeSlot.root,
        tabID == state.activeTabId,
        let card = browserGeometry.browserCardFrame, let viewport = browserGeometry.viewportRect,
        let projection = try? RadiusNativePaneKitAdapter.project(slot: activeSlot,
          revision: UInt64(max(0, state.nativeLayoutRevision)), focusedCellID: cellID) {
        configuration = .init(projection: projection, bounds: card,
          panes: [cellID: card], viewports: [cellID: viewport],
          titles: [cellID: activeTab?.title ?? "Pane"], dark: state.dark, accentColor: accent, sourceTab: activeTab)
      } else { configuration = nil }
      var visiblePaneFrames = splitViewports.compactMap { viewport -> NativeBrowserPaneFrame? in
        guard let id = Int32(exactly: viewport.tabId) else { return nil }
        return .init(tabID: id, frame: viewport.viewportRect.cgRect)
      }
      if browserGeometry.enabled, let tabID = state.activeTabId,
        let id = Int32(exactly: tabID), let frame = browserGeometry.viewportRect {
        visiblePaneFrames = [.init(tabID: id, frame: frame)]
      }
      preparedPaneInput = .init(configuration: configuration,
        sidebarGeometry: preparedSidebarGeometry, visibleFrames: visiblePaneFrames,
        layoutRevision: UInt64(max(0, state.nativeLayoutRevision)))
      publishPreparedPaneInput()
      if paneInsertionPresenter != nil || paneResizePresenter != nil {
        var panes: [String: RadiusNativePaneInsertionLayout.Pane] = [:]
        if let configuration {
          for (cellID, frame) in configuration.panes {
            guard let tabID = configuration.projection.tabIDsByPaneID[cellID],
              let id = Int32(exactly: tabID), let viewport = configuration.viewports[cellID] else { continue }
            let nativeCanvas = state.tabs.contains { $0.tabId == tabID && $0.url == "about:blank" && !$0.loading }
            panes[String(id)] = .init(tabID: id, frame: frame, viewport: viewport, nativeCanvas: nativeCanvas)
          }
        }
        let next = panes.isEmpty || !isSpacePresented ? nil : RadiusNativePaneInsertionLayout(
          bounds: rootView.bounds, revision: UInt64(max(0, state.nativeLayoutRevision)), panes: panes)
        // Native terminals own a separate content presenter, not a Viz surface.
        // Never wait for a Chromium frame from that hidden guest.
        let hasNativeTerminal = state.tabs.contains { tab in
          guard panes[String(tab.tabId)] != nil, let url = URL(string: tab.url) else { return false }
          return url.scheme == "radius" && url.host == "terminal"
        }
        paneInsertionPresenter?.configure(next, enabled: !reducedMotion &&
          !hasNativeTerminal && paneDragPresenter?.active != true)
        paneResizePresenter?.configure(next, enabled: viewportPresentationEnabled &&
          !hasNativeTerminal && paneDragPresenter?.active != true && paneInsertionPresenter?.active != true)
      }
      if paneChromePresentation == .retained { browserCardChromeView.isHidden = true; paneBackingView.isHidden = true }
      if paneChromePresentation == .retained { hidePaneControlsForPresentation() }
    }
    // Sidebar-first panes have title headers, never duplicate address/navigation
    // controls. Keep legacy geometry support isolated from the active UI.
    let legacyPaneToolbarContexts = splitPaneToolbarContexts.filter { !$0.sidebarNavigation }
    updateSplitPaneNavigationControls(
      legacyPaneToolbarContexts,
      dark: state.dark,
      hidden: pageChromeHidden
    )
    updateSplitPaneOmniboxActivationViews(
      legacyPaneToolbarContexts,
      dark: state.dark,
      accentColor: accent,
      hidden: pageChromeHidden
    )
    updateSplitPaneSplitControlViews(
      legacyPaneToolbarContexts,
      dark: state.dark,
      hidden: pageChromeHidden
    )
    updateSplitPanePwaInstallControlViews(
      legacyPaneToolbarContexts,
      dark: state.dark,
      hidden: pageChromeHidden
    )
    updateSplitPaneExtensionToolbarViews(
      legacyPaneToolbarContexts,
      dark: state.dark,
      hidden: pageChromeHidden
    )
    updateSplitPaneTerminalControlViews(
      legacyPaneToolbarContexts,
      dark: state.dark,
      hidden: pageChromeHidden
    )
    updateSplitPaneDiffControlViews(
      legacyPaneToolbarContexts,
      dark: state.dark,
      hidden: pageChromeHidden
    )
    updateSplitPaneSiteControlViews(
      legacyPaneToolbarContexts,
      dark: state.dark,
      accentColor: accent,
      hidden: pageChromeHidden
    )
    updateSplitPaneCloseSplitControlViews(
      legacyPaneToolbarContexts,
      dark: state.dark,
      hidden: pageChromeHidden
    )
    if !browserChromeHidden {
      downloadsControlView.isHidden = creatingSpace || !state.downloadsPresentation.visible
      navigationControlsView.sidebarLayout = !state.pagePopup
      let navigationFrame = state.pagePopup
        ? browserGeometry.addressBarFrame.map {
          RadiusNativeNavigationChromeGeometry.frame(addressBarFrame: $0, includesSidebarToggle: false)
        } ?? .zero
        : RadiusNativeSidebarBrowserGeometry.navigation(sidebarWidth: sidebarWidth, sidebarOnRight: state.sidebarOnRight,
          floating: sidebarCollapsed, hasWindowButtons: !originalTrafficLightVisibility.isEmpty)
      sidebarNavigationFrame = navigationFrame
      navigationControlsView.frame = state.pagePopup ? navigationFrame : navigationFrame.offsetBy(
        dx: sidebarView.frame.minX, dy: sidebarView.frame.minY)
      navigationControlsView.isHidden = state.pagePopup || !sidebarVisuallyPresented
      navigationControlsView.update(
        activeTab: creatingSpace ? nil : activeTab,
        sidebarCollapsed: sidebarCollapsed,
        sidebarOnRight: state.sidebarOnRight,
        dark: state.dark,
        showsSidebarToggle: !state.pagePopup,
        accessibilityScope: nil
      )
    } else {
      navigationControlsView.isHidden = true
    }
    if let splitFrame = RadiusNativeSplitControlPlacement.frame(
      enabled: state.nativeSplitControlEnabled,
      activeSlotTabIds: activeSlot?.root.tabIds ?? [],
      activeTabId: state.activeTabId,
      contentFullscreen: pageChromeHidden,
      editorActive: omniboxEditorView.isInlinePresentationActive,
      singlePaneCandidateFrame: browserGeometry.splitControlFrame,
      focusedSplitPaneToolbarContext: nil
    ) {
      placeURLBarView(splitControlView, frameInRoot: splitFrame)
      splitControlView.isHidden = false
      splitControlView.update(
        dark: state.dark,
        enabled: focusedSplitPaneToolbarContext?.presentation.splitActionEnabled ?? true
      )
    } else {
      splitControlView.isHidden = true
    }
    if let splitMenuSourceView,
      splitMenuSourceView.isHidden || splitMenuSourceView.window == nil
    {
      debugSplitMenu("dismissed after source control removal")
      splitMenuSession?.dismiss()
      splitMenuSession = nil
      self.splitMenuSourceView = nil
      nativeSplitMenuSourceEnvelope = nil
      nativeSplitMenuRequest = nil
    }
    if state.singlePaneLayout.enabled,
      let paneToolbarPresentation,
      let paneToolbarGeometry,
      !state.contentFullscreen,
      paneToolbarPresentation.pwaInstallActionVisible,
      let pwaFrame = paneToolbarGeometry.pwaControlFrame,
      !pwaFrame.isEmpty,
      !omniboxEditorView.isInlinePresentationActive
    {
      placeURLBarView(pwaInstallControlView, frameInRoot: pwaFrame)
      pwaInstallControlView.isHidden = false
      pwaInstallControlView.update(
        dark: state.dark,
        appName: paneToolbarPresentation.pwaInstallAppName,
        enabled: paneToolbarPresentation.pwaInstallActionEnabled
          && !isCommandPending(
            .installPwa,
            tabId: paneToolbarPresentation.targetWebContentsId
          ),
        accessibilityScope: nil
      )
    } else {
      pwaInstallControlView.isHidden = true
    }
    if state.singlePaneLayout.enabled,
      let paneToolbarPresentation,
      let paneToolbarGeometry,
      !state.contentFullscreen,
      paneToolbarPresentation.bookmarkActionVisible,
      let bookmarkFrame = paneToolbarGeometry.bookmarkControlFrame,
      !bookmarkFrame.isEmpty,
      !omniboxEditorView.isInlinePresentationActive
    {
      placeURLBarView(bookmarkControlView, frameInRoot: bookmarkFrame)
      bookmarkControlView.isHidden = false
      bookmarkControlView.update(
        dark: state.dark,
        bookmarked: paneToolbarPresentation.bookmarkActionBookmarked,
        enabled: paneToolbarPresentation.bookmarkActionEnabled
          && !isCommandPending(.openBookmarkEditor),
        popoverActive: isCommandPending(.openBookmarkEditor)
      )
    } else {
      bookmarkControlView.isHidden = true
    }
    if state.singlePaneLayout.enabled,
      state.singlePaneLayout.bookmarksVisible,
      !pageChromeHidden,
      let bookmarksFrame = browserGeometry.bookmarksFrame,
      !bookmarksFrame.isEmpty,
      let targetTabId = state.singlePaneLayout.targetWebContentsId
    {
      bookmarksBarView.frame = bookmarksFrame
      bookmarksBarView.isHidden = false
      bookmarksBarView.update(
        presentation: state.bookmarkBar,
        dark: state.dark,
        commandsEnabled:
          !isCommandPending(.openBookmarkBarItem, tabId: targetTabId)
          && !isCommandPending(.bookmarkBarCommand, tabId: targetTabId),
        accessibilityScope: nil
      )
    } else {
      bookmarksBarView.isHidden = true
    }
    if let bookmarkPopoverSourceView,
      bookmarkPopoverSourceView.isHidden || bookmarkPopoverSourceView.window == nil
    {
      bookmarkPopoverSession?.dismiss()
      bookmarkPopoverSession = nil
      self.bookmarkPopoverSourceView = nil
    }
    if let paneToolbarPresentation,
      let paneToolbarGeometry,
      !state.contentFullscreen,
      let siteFrame = paneToolbarGeometry.siteControlFrame,
      !siteFrame.isEmpty,
      !omniboxEditorView.isInlinePresentationActive
    {
      placeURLBarView(siteControlView, frameInRoot: siteFrame)
      siteControlView.isHidden = false
      siteControlView.update(
        dark: state.dark,
        accentColor: accent,
        enabled: !isCommandPending(
            .openSiteMenu,
            tabId: paneToolbarPresentation.targetWebContentsId
          )
          && !isCommandPending(
            .openPermissionPrompt,
            tabId: paneToolbarPresentation.targetWebContentsId
          ),
        menuOpen: paneToolbarPresentation.siteActionMenuOpen
          || isCommandPending(
            .openSiteMenu,
            tabId: paneToolbarPresentation.targetWebContentsId
          )
          || isCommandPending(
            .openPermissionPrompt,
            tabId: paneToolbarPresentation.targetWebContentsId
          ),
        privateBrowsing: paneToolbarPresentation.siteActionPrivateBrowsing,
        permissionKind: paneToolbarPresentation.permissionPromptKind,
        permissionHost: paneToolbarPresentation.permissionPromptHost,
        accessibilityScope: nil
      )
    } else {
      siteControlView.isHidden = true
    }
    if permissionPopoverSession != nil {
      let sourceUnavailable = permissionPopoverSourceView == nil
        || permissionPopoverSourceView?.isHidden == true
        || permissionPopoverSourceView?.window == nil
      if sourceUnavailable {
        permissionPopoverSession?.dismiss()
        permissionPopoverSession = nil
        self.permissionPopoverSourceView = nil
      }
    }
    if state.singlePaneLayout.enabled,
      let paneToolbarPresentation,
      let paneToolbarGeometry,
      !state.contentFullscreen,
      !paneToolbarPresentation.extensionActions.isEmpty,
      let extensionFrame = paneToolbarGeometry.extensionToolbarFrame,
      !extensionFrame.isEmpty
    {
      extensionToolbarView.frame = extensionFrame
      extensionToolbarView.isHidden = false
      extensionToolbarView.update(
        actions: paneToolbarPresentation.extensionActions,
        dark: state.dark,
        commandsEnabled: !isCommandPending(.executeExtensionAction),
        accessibilityScope: nil
      )
    } else {
      extensionToolbarView.isHidden = true
    }
    if state.singlePaneLayout.enabled,
      let paneToolbarPresentation,
      let paneToolbarGeometry,
      !state.contentFullscreen,
      paneToolbarPresentation.terminalActionVisible,
      let terminalFrame = paneToolbarGeometry.terminalControlFrame,
      !terminalFrame.isEmpty
    {
      terminalControlView.frame = terminalFrame
      terminalControlView.isHidden = false
      terminalControlView.update(
        dark: state.dark,
        enabled: paneToolbarPresentation.terminalActionEnabled
          && !isCommandPending(.toggleTerminal)
      )
    } else {
      terminalControlView.isHidden = true
    }
    if state.singlePaneLayout.enabled,
      let paneToolbarPresentation,
      let paneToolbarGeometry,
      !state.contentFullscreen,
      paneToolbarPresentation.diffActionVisible,
      let diffFrame = paneToolbarGeometry.diffControlFrame,
      !diffFrame.isEmpty
    {
      diffControlView.frame = diffFrame
      diffControlView.isHidden = false
      diffControlView.update(
        dark: state.dark,
        enabled: paneToolbarPresentation.diffActionEnabled
          && !isCommandPending(
            .openProjectGitDiff,
            tabId: paneToolbarPresentation.targetWebContentsId
          )
      )
    } else {
      diffControlView.isHidden = true
    }
    if let paneToolbarGeometry,
      !state.contentFullscreen,
      let activationFrame = paneToolbarGeometry.omniboxSurfaceFrame
    {
      placeURLBarView(omniboxActivationView, frameInRoot: activationFrame)
      omniboxActivationView.update(
        presentation: state.addressBarPresentation,
        activeTab: activeTab,
        dark: state.dark,
        accentColor: accent,
        accessibilityScope: nil
      )
      omniboxActivationView.isHidden = activationFrame.isEmpty || omniboxEditorView.isInlinePresentationActive
    } else {
      omniboxActivationView.isHidden = true
    }
    updateURLBarSurfaces(legacyPaneToolbarContexts, singlePresentation: paneToolbarPresentation,
      singleGeometry: paneToolbarGeometry, hidden: pageChromeHidden)
    // Equal utility lanes keep the dot cluster centered on the entire sidebar,
    // even when Downloads has nothing to show. All controls share one baseline.
    layoutSidebarFooter()
    let sidebarAddress = RadiusNativeSidebarBrowserGeometry.address(sidebarWidth: sidebarWidth, sidebarOnRight: state.sidebarOnRight, floating: sidebarCollapsed)
    sidebarSearchContainer.frame = sidebarAddress
    sidebarSearchView.frame = sidebarSearchContainer.bounds
    sidebarSearchContainer.isHidden = creatingSpace || activePaneToolbarPresentation != nil || !sidebarVisuallyPresented || browserChromeHidden
    sidebarSearchView.update(presentation: state.addressBarPresentation, activeTab: activeTab,
      dark: state.dark, accentColor: accent, accessibilityScope: "sidebar")
    sidebarSearchView.configureURLSurface(nil, theme: .init(dark: state.dark), trailingTextReserve: 60)
    if !sidebarSearchContainer.isHidden {
      if sidebarSearchGlass.superview == nil {
        sidebarSearchGlass.frame = sidebarSearchContainer.bounds
        sidebarSearchContainer.addSubview(sidebarSearchGlass, positioned: .below, relativeTo: sidebarSearchView)
      }
      sidebarSearchGlass.applyAddressBarTheme(.init(dark: state.dark))
    }
    sidebarCopyFrame = CGRect(x: sidebarAddress.maxX - 58 + revealedSidebarFrame.minX,
      y: sidebarAddress.midY - 12 + sidebarInset, width: 24, height: 24)
    sidebarCopyButton.frame = sidebarCopyFrame
    sidebarPageButton.frame = CGRect(x: sidebarAddress.maxX - 30, y: sidebarAddress.midY - 12, width: 24, height: 24)
    sidebarPageButton.isHidden = creatingSpace || activePaneToolbarPresentation != nil
    sidebarCopyButton.updateLink(tabId: activeTab?.tabId, url: activeTab?.url ?? "", reducedMotion: reducedMotion)
    sidebarPageButton.update(dark: state.dark, enabled: activePaneToolbarPresentation != nil)
    sidebarCopyButton.update(dark: state.dark)
    // The single-pane URL surface is a root sibling, so keep its Copy control
    // above that surface, not underneath it in the sidebar subtree.
    if sidebarCopyButton.superview !== rootView { rootView.addSubview(sidebarCopyButton) }
    rootView.addSubview(sidebarCopyButton, positioned: .above, relativeTo: nil)
    sidebarCopyButton.layer?.zPosition = floatingSidebar
      ? RadiusNativeChromeLayer.floatingSidebarControls : RadiusNativeChromeLayer.controls
    sidebarCopyButton.isHidden = creatingSpace || !sidebarVisuallyPresented || browserChromeHidden

    reconcileRows(
      scene: scene,
      renderState: renderState,
      previewGroupId: previewGroupId,
      suppressCommittedGroupBackgrounds: activeProjectedScene != nil,
      rowMotionDurationMilliseconds: activeProjectedScene == nil
        ? nil
        : motion.dragProjectionDurationMilliseconds,
      animated: animated
    )
    passwordSavePromptSession?.updateOverlayFrame(
      browserGeometry.browserCardFrame ?? rootView.bounds
    )
    if let chooserDialogSession,
      !chooserDialogSession.updateOverlayFrame(
        browserGeometry.browserCardFrame ?? rootView.bounds
      )
    {
      self.chooserDialogSession = nil
    }
    if let addProjectDialogSession,
      !addProjectDialogSession.updateOverlayFrame(interactionRootView.bounds)
    {
      self.addProjectDialogSession = nil
    }
    let tearOutTargetLayout = makeTearOutTargetLayout(scene: scene)
    geometryToPublish = prepareBrowserGeometry(
      browserGeometry,
      tearOutTargetLayout: tearOutTargetLayout,
      splitViewports: splitViewports
    )
    presentBrowserCardChrome()
    applyTearOutTargetPreview(scene: scene, animated: animated)
    dragAutoscroll?.refreshViewport()
    if translateDragScrollGeometry() { reevaluateDragAfterScroll() }
    presentPendingPermissionIfNeeded()
    // Keep both paint order and NSView hit order above split/page headers while
    // preserving native palettes and higher-priority dialog siblings.
    if floatingSidebarMode || sidebarChromeWasFloating {
      rootView.sortSubviews({ first, second, _ in
        let a = first.layer?.zPosition ?? 0, b = second.layer?.zPosition ?? 0
        return a == b ? .orderedSame : a < b ? .orderedAscending : .orderedDescending
      }, context: nil)
    }
    sidebarChromeWasFloating = floatingSidebarMode
    if floatingSidebar { orderOmniboxAbovePageSurfaces() }
    presentCreationHeader(translation: creationHeaderTranslation)
    presentSidebarChrome()
    if !animated && !spaceCreationActive && draggedItemID == nil && pendingTabProjection == nil {
      retainedSpaceLayout = currentSpaceLayout
    }
  }

  private func presentCreationHeader(translation x: CGFloat) {
    creationHeaderTranslation = x
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    var viewport = navigationControlsView.convert(sidebarView.bounds, from: sidebarView)
    if !state.sidebarOnRight && !originalTrafficLightVisibility.isEmpty {
      viewport = viewport.intersection(navigationControlsView.bounds)
    }
    navigationControlsView.presentSpaceCreation(translation: x, viewport: viewport,
      hidden: spaceCreationActive && !spaceCreationEntering, interactive: !spaceCreationActive)
    for view in [sidebarSearchContainer, sidebarCopyButton, sidebarPageButton] {
      RadiusNativeSpaceAddressPart.translate(view, by: x, within: sidebarView)
    }
    urlBarSurfaces.translateSidebarForSpaceCreation(x, within: sidebarView,
      interactive: abs(x) < 0.01 && !spaceCreationActive)
  }

  private func presentSidebarChrome() {
    guard isAttached else { return }
    let visible = sidebarVisuallyPresented
    if !visible { dismissingDockedSidebar = false }
    // Preserve the same live material and window-coordinate artwork throughout
    // Command+S. Only hover-revealed drawers use the separate opaque card.
    let coverage = dismissingDockedSidebar && visible
      ? sidebarView.frame.intersection(rootView.bounds) : nil
    windowBackdropView.setSidebarCoverage(coverage)
    windowBackdropView.layer?.zPosition = coverage == nil ? 0 : RadiusNativeChromeLayer.floatingSidebarBackdrop
    let offset = CGPoint(x: sidebarView.frame.minX - revealedSidebarFrame.minX,
      y: sidebarView.frame.minY - floatingSidebarInset)
    sidebarView.alphaValue = visible ? 1 : 0
    floatingSidebarBackdrop.frame = sidebarView.frame
    // Use the presented inset so the material and its shadow settle on exactly
    // the same frame as the controls, including a pin partway through reveal.
    let materialOpacity = dockingFloatingSidebar
      ? min(1, max(0, sidebarView.frame.minY / RadiusNativeFloatingSidebarBackdrop.windowInset)) : 1
    floatingSidebarBackdrop.alphaValue = visible ? materialOpacity : 0
    // Carry both ends of the navigation row with the address field throughout drawer travel.
    navigationControlsView.frame = state.pagePopup ? sidebarNavigationFrame : sidebarNavigationFrame.offsetBy(
      dx: sidebarView.frame.minX, dy: sidebarView.frame.minY)
    sidebarCopyButton.frame = sidebarCopyFrame.offsetBy(dx: offset.x, dy: offset.y)
    urlBarSurfaces.presentSidebar(offset: offset, hidden: !visible)
    updateNativeWindowChrome()
    if !visible {
      if !state.pagePopup { navigationControlsView.isHidden = true }
      sidebarSearchContainer.isHidden = true
      sidebarCopyButton.isHidden = true
    }
    // Hiding/sliding the drawer does not guarantee mouseExited delivery.
    // Reconcile after its controls take their presented positions, including
    // animation frames where the pointer itself has not moved.
    if let window = parentWindow { RadiusNativeSidebarPointer.reconcile(in: window) }
  }

  private func placeURLBarView(_ view: NSView, frameInRoot: CGRect) {
    view.frame = view.superview?.convert(frameInRoot, from: rootView) ?? frameInRoot
  }

  @objc private func copySidebarLink() {
    guard abs(creationHeaderTranslation) < 0.01, !spaceCreationActive else { return }
    sidebarCopyButton.copyLink()
  }
  @objc private func openSidebarPageActions() {
    guard abs(creationHeaderTranslation) < 0.01, !spaceCreationActive else { return }
    presentSidebarPageActions(from: sidebarPageButton)
  }

  private func presentPendingSidebarPageActions() {
    guard !motionCoordinator.hasFrameAnimation(key: "chrome:sidebar"),
      let target = pendingSidebarPageActionsTarget else { return }
    pendingSidebarPageActionsTarget = nil
    guard isAttached, isSpacePresented, sidebarPresented, !state.contentFullscreen,
      !spaceCreationActive, target.tabID == activePaneToolbarTargetTabId,
      target.cellID == activePaneToolbarTargetCellId,
      let source = resolveSiteControlView(sourceTabId: target.tabID, sourceCellId: target.cellID),
      !source.isHiddenOrHasHiddenAncestor else { return }
    presentSidebarPageActions(from: source)
  }

  private func presentSidebarPageActions(from source: NSView, siteControls: RadiusNativeSiteControlsState? = nil) {
    if sidebarPageActions.isShown, sidebarPageActions.sourceView === source {
      sidebarPageActions.dismiss()
      return
    }
    guard let presentation = activePaneToolbarPresentation,
      let tabID = activePaneToolbarTargetTabId else { return }
    let cellID = activePaneToolbarTargetCellId
    let url = state.tabs.first(where: { $0.tabId == tabID })?.url ?? ""
    let revision = state.nativeLayoutRevision
    let anchor = source.convert(source.bounds, to: rootView)
    var pageSessionId = ""
    sidebarPageActions.show(from: source, presentation: presentation, dark: state.dark,
      url: url, siteControls: siteControls,
      onAction: { [weak self, weak source] action in
        guard let self, self.isAttached, self.state.activeTabId == tabID,
          self.state.nativeLayoutRevision == revision,
          self.activePaneToolbarTargetCellId == cellID,
          self.state.tabs.first(where: { $0.tabId == tabID })?.url == url else {
          self?.sidebarPageActions.dismiss()
          return
        }
        switch action {
        case .siteControl(let command):
          self.emit(.pageSiteControl(tabId: tabID, cellId: cellID, url: url,
            sessionId: pageSessionId, command: command))
        case .copyLink: self.copySidebarLink()
        case .share:
          guard let source, let tab = self.state.tabs.first(where: { $0.tabId == tabID }), let url = URL(string: tab.url) else { return }
          NSSharingServicePicker(items: [url]).show(relativeTo: source.bounds, of: source,
            preferredEdge: RadiusNativePopoverPlacement.pageEdge(anchorIsFlipped: source.isFlipped))
        case .split:
          self.emit(.splitMenuCommand(tabId: tabID, cellId: cellID, command: .addRightSplit, targetTabId: nil))
        case .bookmark: self.emit(.openBookmarkEditor(tabId: tabID, cellId: cellID, anchorRect: anchor))
        case .bookmarks: self.emit(.bookmarkBarCommand(tabId: tabID, cellId: cellID, bookmarkId: nil, command: .manageBookmarks))
        case .install: self.emit(.installPwa(tabId: tabID, cellId: cellID))
        case .terminal: self.emit(.toggleTerminal(tabId: tabID, cellId: cellID))
        case .diff: self.emit(.openProjectGitDiff(tabId: tabID, cellId: cellID))
        case .siteSettings: self.emit(.openSiteMenu(tabId: tabID, cellId: cellID, anchorRect: anchor))
        case .manageExtensions: self.emit(.openExtensions(tabId: tabID))
        case .extensionAction(let id):
          guard self.activePaneToolbarPresentation?.extensionActions.contains(where: { $0.extensionId == id && $0.enabled }) == true else { return }
          self.emit(.executeExtensionAction(tabId: tabID, cellId: cellID, extensionId: id, anchorRect: anchor))
        }
      }, onClose: { [weak self] in self?.scheduleCollapsedSidebarOverlayHide() })
    pageSessionId = sidebarPageActions.sessionId
    if siteControls == nil, sidebarPageActions.isShown,
      let parsed = URL(string: url), ["http", "https"].contains(parsed.scheme?.lowercased() ?? "") {
      self.emit(.pageSiteControl(tabId: tabID, cellId: cellID, url: url,
        sessionId: pageSessionId, command: .refresh))
    }
  }

  private var openURLBarSplitMenuTarget: RadiusNativeURLBarTarget? {
    if let request = nativeSplitMenuRequest, let tabID = request.sourceTabId {
      return .init(tabID: tabID, cellID: request.sourceCellId)
    }
    return pendingSplitMenuPresentation.map { .init(tabID: $0.sourceTabId, cellID: $0.sourceCellId) }
  }

  private func refreshURLBarPopoverSources() {
    urlBarSurfaces.setPopoverSources(
      bookmark: bookmarkPopoverSession == nil ? nil : bookmarkPopoverSourceView,
      permission: permissionPopoverSession == nil ? nil : permissionPopoverSourceView)
  }

  private func updateURLBarSurfaces(_ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    singlePresentation: RadiusNativeSinglePaneLayout?, singleGeometry: RadiusNativeToolbarGeometryLayout?, hidden: Bool) {
    var snapshots: [RadiusNativeURLBarSurfaceSnapshot] = []
    func append(target: RadiusNativeURLBarTarget, geometry: RadiusNativeToolbarGeometryLayout,
      presentation: RadiusNativeSinglePaneLayout, activation: RadiusNativeOmniboxActivationView,
      split: NSView?, bookmark: NSView?, site: NSView?, install: NSView?, shortcuts: Bool) {
      guard let frame = geometry.omniboxSurfaceFrame, !frame.isEmpty else { return }
      var flags = RadiusNativeURLBarVisibility()
      flags.sidebar = !state.pagePopup
      flags.pagePopup = state.pagePopup
      flags.hidden = hidden || (flags.sidebar && !sidebarVisuallyPresented)
      flags.editorActive = !flags.sidebar && omniboxEditorView.isInlinePresentationActive && omniboxEditorView.activeTargetTabId == target.tabID
        && omniboxEditorView.activeTargetCellId == target.cellID
      flags.bookmarkPopoverActive = isCommandPending(.openBookmarkEditor, tabId: target.tabID)
      flags.siteMenuOpen = presentation.siteActionMenuOpen || isCommandPending(.openSiteMenu, tabId: target.tabID)
      flags.permissionPending = presentation.permissionPromptId != nil || isCommandPending(.openPermissionPrompt, tabId: target.tabID)
      flags.installAvailable = presentation.pwaInstallActionVisible
      flags.splitMenuOpen = openURLBarSplitMenuTarget == target
      let entries: [(RadiusNativeURLBarActionKind, NSView?, CGRect?)] = [
        (.install, install, geometry.pwaControlFrame), (.bookmark, bookmark, geometry.bookmarkControlFrame),
        (.split, split, geometry.splitControlFrame), (.site, site, geometry.siteControlFrame)]
      snapshots.append(.init(target: target, frameInRoot: frame,
        theme: .init(dark: state.dark, privateBrowsing: presentation.siteActionPrivateBrowsing, pagePopup: state.pagePopup), flags: flags,
        shortcutsEnabled: shortcuts, activation: activation,
        actions: entries.compactMap { kind, view, frame in view.map { .init(kind: kind, view: $0, frameInRoot: frame) } },
        textTrailingReserve: state.pagePopup ? 12 : 60))
    }
    if let presentation = singlePresentation, let geometry = singleGeometry,
      let tabID = presentation.targetWebContentsId, tabID == state.activeTabId {
      append(target: .init(tabID: tabID, cellID: activePaneToolbarTargetCellId), geometry: geometry, presentation: presentation,
        activation: omniboxActivationView, split: splitControlView, bookmark: bookmarkControlView,
        site: siteControlView, install: pwaInstallControlView, shortcuts: true)
    }
    for context in contexts {
      let target = RadiusNativeURLBarTarget(tabID: context.presentation.tabId, cellID: context.presentation.cellId)
      let key = splitPaneNavigationKey(cellId: context.presentation.cellId, tabId: context.presentation.tabId)
      guard let activation = splitPaneOmniboxActivationViews[key] else { continue }
      append(target: target, geometry: context.toolbarGeometry, presentation: context.toolbarPresentation,
        activation: activation, split: splitPaneSplitControlViews[key], bookmark: splitPaneBookmarkControlViews[key],
        site: splitPaneSiteControlViews[key], install: splitPanePwaInstallControlViews[key],
        shortcuts: context.pane.focused && state.activeTabId == target.tabID)
    }
    urlBarSurfaces.update(root: rootView, above: browserCardChromeView, snapshots: snapshots,
      floatingSidebar: (sidebarCollapsed || dockingFloatingSidebar) && sidebarVisuallyPresented)
    refreshURLBarPopoverSources()
  }

  private func splitResizeHandleKey(splitId: String, beforeIndex: Int) -> String {
    "\(splitId):\(beforeIndex)"
  }

  private func updateSplitResizeHandles(
    _ dividers: [RadiusNativeSplitDividerGeometry],
    dark: Bool,
    hidden: Bool
  ) {
    let nextKeys = Set(dividers.map {
      splitResizeHandleKey(splitId: $0.splitId, beforeIndex: $0.beforeIndex)
    })
    for key in splitResizeHandleViews.keys.filter({ !nextKeys.contains($0) }) {
      splitResizeHandleViews[key]?.cancelActiveDrag(notify: false)
      splitResizeHandleViews[key]?.removeFromSuperview()
      splitResizeHandleViews.removeValue(forKey: key)
      splitResizeDividerGeometry.removeValue(forKey: key)
    }

    for divider in dividers {
      let key = splitResizeHandleKey(
        splitId: divider.splitId,
        beforeIndex: divider.beforeIndex
      )
      let view: RadiusNativeSplitResizeHandleView
      if let existing = splitResizeHandleViews[key] {
        view = existing
      } else {
        view = RadiusNativeSplitResizeHandleView(frame: divider.frame)
        view.layer?.zPosition = RadiusNativeChromeLayer.bookmarks
        view.onEvent = { [weak self] event in
          self?.handleSplitResizeEvent(event)
        }
        splitResizeHandleViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      splitResizeDividerGeometry[key] = divider
      view.frame = divider.frame
      view.isHidden = hidden || divider.frame.isEmpty
      view.setAccessibilityHidden(view.isHidden)
      view.update(geometry: divider, dark: dark)
    }
  }

  private func hasCurrentPaneTitle(cellID: String, tabID: Int) -> Bool {
    if state.singlePaneLayout.enabled {
      guard state.singlePaneLayout.targetWebContentsId == tabID, state.activeTabId == tabID,
        let slot = state.splitLayout.slots.first(where: { $0.id == state.splitLayout.activeSlotId }),
        case .leaf(let id, let tab) = slot.root else { return false }
      return id == cellID && tab == tabID
    }
    return state.splitPaneToolbars.contains { $0.cellId == cellID && $0.tabId == tabID }
  }

  private func canSplitSingleton(_ tabID: Int) -> Bool {
    guard isAttached, isSpacePresented, !state.contentFullscreen, state.nativeSplitControlEnabled,
      state.activeTabId == tabID, !isCommandPending(.splitMenuCommand, tabId: tabID),
      let slot = state.splitLayout.slots.first(where: { $0.id == state.splitLayout.activeSlotId }),
      case .leaf(_, let id) = slot.root else { return false }
    return id == tabID
  }

  private func commitSingletonSplit(_ split: RadiusNativeSingletonSplit) {
    guard canSplitSingleton(split.source), UInt64(state.nativeLayoutRevision) == split.layoutRevision else { return }
    emit(.splitMenuCommand(tabId: split.source, cellId: nil, command: split.command, targetTabId: nil))
  }

  private func makePaneInsertionChrome(_ pane: RadiusNativePaneInsertionLayout.Pane) -> NativeBrowserPaneChrome? {
    // Nightly defers live headers until viewport receipts arrive. Render the
    // destination title offscreen; do not publish speculative hit targets.
    guard let context = pendingSplitTitleHeaders.first(where: { $0.presentation.tabId == Int(pane.tabID) }) else { return nil }
    let header = RadiusNativeSplitTitleHeader(frame: CGRect(x: 0, y: 0,
      width: pane.frame.width, height: max(1, pane.headerHeight)))
    header.appearance = NSAppearance(named: state.dark ? .darkAqua : .aqua)
    let appearance = paneHeaderAppearance(tabID: Int(pane.tabID))
    header.setPageAppearance(appearance)
    header.update(tab: state.tabs.first(where: { $0.tabId == Int(pane.tabID) }),
      cellId: context.presentation.cellId, dark: state.dark || context.presentation.siteActionPrivateBrowsing,
      splitEnabled: state.nativeSplitControlEnabled && context.presentation.splitActionVisible && context.presentation.splitActionEnabled,
      closeEnabled: context.presentation.closeSplitVisible && context.presentation.closeSplitEnabled)
    let scale = rootView.window?.backingScaleFactor ?? 2
    guard let image = header.dragImage(in: header.bounds, scale: scale, includingActions: true) else { return nil }
    return .init(titleImage: image, imageScale: scale, headerHeight: pane.headerHeight,
      cornerRadius: RadiusNativePageCorners.radius, borderWidth: 0,
      backgroundARGB: RadiusNativePaneDragChrome.argb(appearance?.background ??
        (state.dark ? NSColor(srgbRed: 0.13, green: 0.13, blue: 0.14, alpha: 1) : .windowBackgroundColor)),
      borderARGB: 0)
  }

  var debugPaneInsertionStats: [String: Int] {
    guard let presenter = paneInsertionPresenter else { return [:] }
    return ["started": presenter.startedCount, "finished": presenter.finishedCount,
      "failed": presenter.failureCount, "active": presenter.active ? 1 : 0,
      "motionFrames": presenter.motionFrameCount]
  }
  var debugPaneInsertionFailure: String? { paneInsertionPresenter?.lastFailure }
  var debugPaneInsertionWidths: [Double] { paneInsertionPresenter?.firstTransitionWidths ?? [] }

  private func updateSplitTitleHeaders(_ contexts: [RadiusNativeFocusedSplitPaneToolbarContext], hidden: Bool) {
    let traceStart = performanceTrace.beginSpan()
    defer { performanceTrace.finishSpan(.splitHeaders, startedAt: traceStart, nativeRevision: state.nativeRevision) }
    browserCardChromeView.retainHeaderAppearances(keys: Set(contexts.map {
      RadiusNativeURLBarTarget(tabID: $0.presentation.tabId, cellID: $0.presentation.cellId).identity
    }))
    let keys = Set(contexts.map { splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId) })
    for key in splitTitleHeaders.keys.filter({ !keys.contains($0) }) {
      splitTitleHeaders.removeValue(forKey: key)?.removeFromSuperview()
    }
    for context in contexts {
      let tabId = context.presentation.tabId, cellId = context.presentation.cellId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let header: RadiusNativeSplitTitleHeader
      if let existing = splitTitleHeaders[key] { header = existing }
      else {
        header = RadiusNativeSplitTitleHeader(frame: .zero)
        header.onBackgroundMouseDown = sidebarView.onBackgroundMouseDown
        header.layer?.zPosition = RadiusNativeChromeLayer.controls
        splitTitleHeaders[key] = header
        rootView.addSubview(header, positioned: .above, relativeTo: browserCardChromeView)
      }
      // Capture the presentation fence, not whichever pane is focused at click time.
      let envelope = currentIntentEnvelope()
      header.onOpenSplitMenu = { [weak self, weak header] in
        guard let self, let header, self.isAttached, !header.isHiddenOrHasHiddenAncestor,
          self.state.nativeSplitControlEnabled, !self.state.contentFullscreen,
          self.state.nativeLayoutRevision == envelope.sourceNativeLayoutRevision,
          self.hasCurrentPaneTitle(cellID: cellId, tabID: tabId) else { return }
        self.emit(.openSplitMenu(tabId: tabId, cellId: cellId,
          anchorRect: header.convert(header.bounds, to: self.rootView)), envelope: envelope)
      }
      header.onFocus = { [weak self, weak header] in
        guard let self, let header, self.isAttached, !header.isHiddenOrHasHiddenAncestor,
          self.state.nativeLayoutRevision == envelope.sourceNativeLayoutRevision,
          self.hasCurrentPaneTitle(cellID: cellId, tabID: tabId),
          (self.state.activeTabId != tabId || self.state.splitLayout.focusedCellId != cellId),
          !self.isCommandPending(.focusSplitCell, tabId: tabId) else { return }
        self.emit(.focusSplitCell(tabId: tabId, cellId: cellId))
      }
      let tab = state.tabs.first(where: { $0.tabId == tabId })
      let showsInspectorToggle = !state.singlePaneLayout.enabled && tab?.chatInspectorAvailable == true
      header.onInspectorToggle = showsInspectorToggle ? { [weak self, weak header] in
        guard let self, let header, self.isAttached, !header.isHiddenOrHasHiddenAncestor,
          self.state.nativeLayoutRevision == envelope.sourceNativeLayoutRevision,
          self.hasCurrentPaneTitle(cellID: cellId, tabID: tabId) else { return }
        self.emit(.tabCommand(tabId: tabId, command: .openChatInspector, value: "toggle"))
      } : nil
      header.onAction = { [weak self, weak header] action in
        guard let self, let header, self.isAttached, !header.isHiddenOrHasHiddenAncestor,
          (action == .close || self.state.nativeRevision == envelope.sourceNativeRevision),
          self.state.nativeLayoutRevision == envelope.sourceNativeLayoutRevision,
          self.hasCurrentPaneTitle(cellID: cellId, tabID: tabId)
        else { return }
        let commandEnvelope = RadiusNativeShellIntentEnvelope(sourceRevision: envelope.sourceRevision,
          sourceNativeRevision: envelope.sourceNativeRevision,
          sourceNativeLayoutRevision: envelope.sourceNativeLayoutRevision, shellId: envelope.shellId)
        switch action {
        case .sideways, .down:
          guard !self.isCommandPending(.splitMenuCommand, tabId: tabId) else { return }
          self.emit(.splitMenuCommand(tabId: tabId, cellId: self.state.singlePaneLayout.enabled ? nil : cellId,
            command: action == .sideways ? .addRightSplit : .addDownSplit, targetTabId: nil), envelope: commandEnvelope)
        case .close:
          if self.state.singlePaneLayout.enabled {
            guard !self.isCommandPending(.closeTab, tabId: tabId) else { return }
            self.emit(.closeTab(tabId: tabId), envelope: commandEnvelope)
            return
          }
          guard !self.isCommandPending(.closeSplitCell, tabId: tabId) else { return }
          self.emit(.closeSplitCell(tabId: tabId, cellId: cellId), envelope: commandEnvelope)
        }
      }
      header.frame = RadiusNativeSplitTitleHeaderGeometry.frame(in: context.pane.frame)
      let draggable = paneDragPresenter != nil && RadiusNativePaneDragPresenter.supportedPaneCounts.contains(contexts.count) && !hidden
      header.onPaneDragPress = draggable ? { [weak self, weak header] event in
        guard let self, let header else { return false }
        return self.paneDragPresenter?.press(cellID: cellId, event: event,
          click: { [weak header] in header?.onFocus?() }) ?? false
      } : nil
      let splitMenuActions = [NSAccessibilityCustomAction(name: "Split with Tab…") { [weak header] in
        header?.openSplitMenu() ?? false
      }]
      header.setAccessibilityCustomActions(splitMenuActions + (draggable ? contexts.filter { $0.presentation.cellId != cellId }.flatMap { target in
        PaneDropZone.allCases.map { zone in
          let title = state.tabs.first(where: { $0.tabId == target.presentation.tabId })?.title ?? "pane"
          let name = zone == .center ? "Swap with \(title)" : "Move \(zone.rawValue) of \(title)"
          return NSAccessibilityCustomAction(name: name) { [weak self] in
            self?.paneDragPresenter?.moveAccessibly(sourceID: cellId, targetID: target.presentation.cellId, zone: zone) ?? false
          }
        }
      } : []))
      header.isHidden = hidden || header.frame.isEmpty
      let pageAppearance = paneHeaderAppearance(tabID: tabId)
      header.setPageAppearance(pageAppearance)
      browserCardChromeView.setHeaderAppearance(pageAppearance,
        key: RadiusNativeURLBarTarget(tabID: tabId, cellID: cellId).identity, animated: false)
      header.update(tab: tab, cellId: cellId,
        dark: state.dark || context.presentation.siteActionPrivateBrowsing,
        splitEnabled: state.nativeSplitControlEnabled && context.presentation.splitActionVisible && context.presentation.splitActionEnabled
          && !isCommandPending(.splitMenuCommand, tabId: tabId),
        closeEnabled: context.presentation.closeSplitVisible && context.presentation.closeSplitEnabled
          && !isCommandPending(.closeSplitCell, tabId: tabId),
        showsInspectorToggle: showsInspectorToggle)
      let closeLabel = state.singlePaneLayout.enabled ? "Close Tab" : "Close Split"
      header.closeButton.toolTip = closeLabel
      header.closeButton.setAccessibilityLabel(closeLabel)
    }
  }

  private func updateSplitPaneNavigationControls(
    _ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    dark: Bool,
    hidden: Bool
  ) {
    let nextKeys = Set(contexts.map {
      splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId)
    })
    for key in splitPaneNavigationViews.keys.filter({ !nextKeys.contains($0) }) {
      splitPaneNavigationViews[key]?.removeFromSuperview()
      splitPaneNavigationViews.removeValue(forKey: key)
    }

    for context in contexts {
      let cellId = context.presentation.cellId
      let tabId = context.presentation.tabId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let view: RadiusNativeNavigationControlsView
      if let existing = splitPaneNavigationViews[key] {
        view = existing
      } else {
        view = RadiusNativeNavigationControlsView(frame: context.navigationFrame)
        view.layer?.zPosition = RadiusNativeChromeLayer.controls
        splitPaneNavigationViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      view.onToggleSidebar = context.showsSidebarToggle ? { [weak self] in
        self?.toggleSidebarCollapsed()
      } : nil
      view.onNavigateBack = { [weak self] in self?.emit(.navigateBack(tabId: tabId)) }
      view.onNavigateForward = { [weak self] in self?.emit(.navigateForward(tabId: tabId)) }
      view.onReload = { [weak self] in self?.emit(.reloadActiveTab(tabId: tabId)) }
      view.frame = context.navigationFrame
      view.compactSplit = context.navigationFrame.width == 60
      view.isHidden = hidden || context.navigationFrame.isEmpty
      view.update(
        activeTab: state.tabs.first(where: { $0.tabId == tabId }),
        sidebarCollapsed: sidebarCollapsed,
        dark: dark,
        showsSidebarToggle: context.showsSidebarToggle,
        accessibilityScope: context.pane.focused ? nil : cellId
      )
    }
  }

  private func splitPaneNavigationKey(cellId: String, tabId: Int) -> String {
    "\(cellId):\(tabId)"
  }

  private func paneHeaderAppearance(tabID: Int) -> RadiusNativePaneHeaderAppearance? {
    guard supportsPaneColor(tabID: tabID) else { return nil }
    return paneColorValues[tabID]?.argb.map { RadiusNativePaneHeaderAppearance(argb: $0) }
  }

  private func supportsPaneColor(tabID: Int) -> Bool {
    guard let tab = state.tabs.first(where: { $0.tabId == tabID }) else { return false }
    return RadiusNativePaneHeaderAppearance.supportsPageColor(url: tab.url)
  }

  var debugPaneColorStats: [String: UInt64] {
    guard let stats = try? paneColorClient?.paneColorStats() else { return [:] }
    return ["requested": stats.requested, "completed": stats.completed,
      "published": stats.published, "bytes": stats.readback_bytes]
  }
  var debugPaneDragHeaderColors: [String: UInt32] { paneDragPresenter?.debugHeaderColors ?? [:] }
  func debugPaneHeaderColor(tabID: Int) -> CGColor? {
    guard let pane = state.splitPaneToolbars.first(where: { $0.tabId == tabID }) else { return nil }
    return browserCardChromeView.debugHeaderColor(
      key: RadiusNativeURLBarTarget(tabID: tabID, cellID: pane.cellId).identity)
  }

  @objc private func paneColorVisibilityChanged() { updatePaneColorObservation() }

  private func stopPaneColorObservation() {
    guard !paneColorTargets.isEmpty else { return }
    try? paneColorClient?.observePaneColors(tabIDs: [])
    paneColorTargets = []
  }

  private func updatePaneColorObservation() {
    guard isAttached, isSpacePresented, paneColorCaptureAllowed,
      !state.contentFullscreen, !state.browserContentHidden,
      paneDragPresenter?.active != true,
      paneInsertionPresenter?.active != true,
      paneResizePresenter?.active != true,
      let window = parentWindow, window.isVisible, !window.isMiniaturized,
      window.occlusionState.contains(.visible),
      let modelSourceView, !state.singlePaneLayout.enabled,
      state.splitPaneToolbars.count >= 2 else { stopPaneColorObservation(); return }
    let paneIDs = state.splitPaneToolbars.compactMap { Int32(exactly: $0.tabId) }
    guard paneIDs.count == state.splitPaneToolbars.count, paneIDs.count <= 16 else {
      stopPaneColorObservation(); return
    }
    // Filter per pane: a website beside a chat still gets its sampled header.
    let ids = paneIDs.filter { supportsPaneColor(tabID: Int($0)) }.sorted()
    let retained = Set(ids.map(Int.init))
    paneColorValues = paneColorValues.filter { retained.contains($0.key) }
    guard !ids.isEmpty else { stopPaneColorObservation(); return }
    do {
      if paneColorClient == nil {
        let client = try paneColorClientFactory(modelSourceView)
        client.onPaneColor = { [weak self] value in self?.receivePaneColor(value) }
        paneColorClient = client
      }
      // Also lets a just-presented guest bind after its native viewport receipt.
      try paneColorClient?.observePaneColors(tabIDs: ids)
      paneColorTargets = ids
    } catch {
      stopPaneColorObservation()
      if !paneColorFailureReported {
        paneColorFailureReported = true
        NSLog("Radius pane colors unavailable: %@", String(describing: error))
      }
    }
  }

  private func receivePaneColor(_ value: NativeBrowserPaneColor) {
    guard isAttached, isSpacePresented, paneColorCaptureAllowed,
      paneColorTargets.contains(value.tabID),
      supportsPaneColor(tabID: Int(value.tabID)),
      value.sequence > (paneColorValues[Int(value.tabID)]?.sequence ?? 0) else { return }
    paneColorValues[Int(value.tabID)] = value
    let appearance = paneHeaderAppearance(tabID: Int(value.tabID))
    for pane in state.splitPaneToolbars where pane.tabId == Int(value.tabID) {
      splitTitleHeaders[splitPaneNavigationKey(cellId: pane.cellId, tabId: pane.tabId)]?
        .setPageAppearance(appearance)
      browserCardChromeView.setHeaderAppearance(appearance,
        key: RadiusNativeURLBarTarget(tabID: pane.tabId, cellID: pane.cellId).identity,
        animated: value.argb != nil)
    }
  }

  func setPaneColorCaptureAllowed(_ allowed: Bool) -> Bool {
    paneColorCaptureAllowed = allowed
    if !allowed {
      stopPaneColorObservation()
      paneColorValues.removeAll()
      browserCardChromeView.retainHeaderAppearances(keys: [])
      for header in splitTitleHeaders.values { header.setPageAppearance(nil) }
    } else { updatePaneColorObservation() }
    return true
  }

  private func updateSplitPaneOmniboxActivationViews(
    _ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    dark: Bool,
    accentColor: NSColor,
    hidden: Bool
  ) {
    let nextKeys = Set(contexts.map {
      splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId)
    })
    for key in splitPaneOmniboxActivationViews.keys.filter({ !nextKeys.contains($0) }) {
      splitPaneOmniboxActivationViews[key]?.removeFromSuperview()
      splitPaneOmniboxActivationViews.removeValue(forKey: key)
    }

    for context in contexts {
      let cellId = context.presentation.cellId
      let tabId = context.presentation.tabId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let view: RadiusNativeOmniboxActivationView
      if let existing = splitPaneOmniboxActivationViews[key] {
        view = existing
      } else {
        view = RadiusNativeOmniboxActivationView(frame: .zero)
        view.layer?.zPosition = RadiusNativeChromeLayer.urlSurface
        splitPaneOmniboxActivationViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      view.onActivate = { [weak self] in self?.emit(.focusAddress(tabId: tabId)) }
      let activationFrame = context.toolbarGeometry.omniboxSurfaceFrame ?? .zero
      placeURLBarView(view, frameInRoot: activationFrame)
      view.update(
        presentation: context.presentation.addressBarPresentation,
        activeTab: state.tabs.first(where: { $0.tabId == tabId }),
        dark: dark,
        accentColor: accentColor,
        accessibilityScope: cellId
      )
      let editorOwnsView = omniboxEditorView.isInlinePresentationActive
        && omniboxEditorView.activeTargetTabId == tabId
        && omniboxEditorView.activeTargetCellId == cellId
      view.isHidden = hidden || activationFrame.isEmpty || editorOwnsView
    }
  }

  private func updateSplitPaneCloseSplitControlViews(
    _ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    dark: Bool,
    hidden: Bool
  ) {
    let visibleContexts = contexts.filter { $0.presentation.closeSplitVisible }
    let nextKeys = Set(visibleContexts.map {
      splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId)
    })
    for key in splitPaneCloseSplitControlViews.keys.filter({ !nextKeys.contains($0) }) {
      splitPaneCloseSplitControlViews[key]?.removeFromSuperview()
      splitPaneCloseSplitControlViews.removeValue(forKey: key)
    }

    for context in visibleContexts {
      let cellId = context.presentation.cellId
      let tabId = context.presentation.tabId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let view: RadiusNativeCloseSplitControlView
      if let existing = splitPaneCloseSplitControlViews[key] {
        view = existing
      } else {
        view = RadiusNativeCloseSplitControlView(frame: .zero)
        view.layer?.zPosition = RadiusNativeChromeLayer.controls
        splitPaneCloseSplitControlViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      view.onCloseSplit = { [weak self] in
        self?.emit(.closeSplitCell(tabId: tabId, cellId: cellId))
      }
      let closeSplitFrame = context.toolbarGeometry.closeSplitControlFrame ?? .zero
      view.frame = closeSplitFrame
      view.update(
        dark: dark,
        enabled: context.presentation.closeSplitEnabled
          && !isCommandPending(.closeSplitCell, tabId: tabId),
        accessibilityScope: cellId
      )
      let editorOwnsView = omniboxEditorView.isInlinePresentationActive
        && omniboxEditorView.activeTargetTabId == tabId
        && omniboxEditorView.activeTargetCellId == cellId
      view.isHidden = hidden || closeSplitFrame.isEmpty || editorOwnsView
    }
  }

  private func updateSplitPaneSplitControlViews(
    _ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    dark: Bool,
    hidden: Bool
  ) {
    let visibleContexts = contexts.filter { $0.presentation.splitActionVisible }
    let nextKeys = Set(visibleContexts.map {
      splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId)
    })
    for key in splitPaneSplitControlViews.keys.filter({ !nextKeys.contains($0) }) {
      splitPaneSplitControlViews[key]?.removeFromSuperview()
      splitPaneSplitControlViews.removeValue(forKey: key)
    }

    for context in visibleContexts {
      let cellId = context.presentation.cellId
      let tabId = context.presentation.tabId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let view: RadiusNativeSplitControlView
      if let existing = splitPaneSplitControlViews[key] {
        view = existing
      } else {
        view = RadiusNativeSplitControlView(frame: .zero)
        view.layer?.zPosition = RadiusNativeChromeLayer.controls
        splitPaneSplitControlViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      view.onOpenMenu = { [weak self] anchorView in
        guard let self else { return }
        self.presentNativeSplitMenu(
          sourceTabId: tabId,
          sourceCellId: cellId,
          sourceView: anchorView
        )
      }
      let splitFrame = context.toolbarGeometry.splitControlFrame ?? .zero
      placeURLBarView(view, frameInRoot: splitFrame)
      view.update(
        dark: dark,
        enabled: context.presentation.splitActionEnabled
          && !isCommandPending(.splitMenuCommand, tabId: tabId),
        accessibilityScope: cellId
      )
      let editorOwnsView = omniboxEditorView.isInlinePresentationActive
        && omniboxEditorView.activeTargetTabId == tabId
        && omniboxEditorView.activeTargetCellId == cellId
      view.isHidden = hidden || splitFrame.isEmpty || editorOwnsView
    }
  }

  private func updateSplitPaneBookmarkControlViews(
    _ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    dark: Bool,
    hidden: Bool
  ) {
    let visibleContexts = contexts.filter { $0.presentation.bookmarkActionVisible }
    let nextKeys = Set(visibleContexts.map {
      splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId)
    })
    for key in splitPaneBookmarkControlViews.keys.filter({ !nextKeys.contains($0) }) {
      splitPaneBookmarkControlViews[key]?.removeFromSuperview()
      splitPaneBookmarkControlViews.removeValue(forKey: key)
    }

    for context in visibleContexts {
      let cellId = context.presentation.cellId
      let tabId = context.presentation.tabId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let view: RadiusNativeBookmarkControlView
      if let existing = splitPaneBookmarkControlViews[key] {
        view = existing
      } else {
        view = RadiusNativeBookmarkControlView(frame: .zero)
        view.layer?.zPosition = RadiusNativeChromeLayer.controls
        splitPaneBookmarkControlViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      view.onOpenBookmark = { [weak self] anchorView in
        guard let self else { return }
        self.emit(
          .openBookmarkEditor(
            tabId: tabId,
            cellId: cellId,
            anchorRect: anchorView.convert(anchorView.bounds, to: self.rootView)
          ))
      }
      let bookmarkFrame = context.toolbarGeometry.bookmarkControlFrame ?? .zero
      let commandPending = isCommandPending(.openBookmarkEditor, tabId: tabId)
      placeURLBarView(view, frameInRoot: bookmarkFrame)
      view.update(
        dark: dark,
        bookmarked: context.presentation.bookmarkActionBookmarked,
        enabled: context.presentation.bookmarkActionEnabled && !commandPending,
        popoverActive: commandPending,
        accessibilityScope: cellId
      )
      let editorOwnsView = omniboxEditorView.isInlinePresentationActive
        && omniboxEditorView.activeTargetTabId == tabId
        && omniboxEditorView.activeTargetCellId == cellId
      view.isHidden = hidden || bookmarkFrame.isEmpty || editorOwnsView
    }
  }

  private func updateSplitPaneBookmarksBarViews(
    _ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    dark: Bool,
    hidden: Bool
  ) {
    let visibleContexts = contexts.filter { $0.showsBookmarksBar }
    let nextKeys = Set(visibleContexts.map {
      splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId)
    })
    for key in splitPaneBookmarksBarViews.keys.filter({ !nextKeys.contains($0) }) {
      splitPaneBookmarksBarViews[key]?.removeFromSuperview()
      splitPaneBookmarksBarViews.removeValue(forKey: key)
    }

    for context in visibleContexts {
      let cellId = context.presentation.cellId
      let tabId = context.presentation.tabId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let view: RadiusNativeBookmarksBarView
      if let existing = splitPaneBookmarksBarViews[key] {
        view = existing
      } else {
        view = RadiusNativeBookmarksBarView(frame: .zero)
        view.layer?.zPosition = RadiusNativeChromeLayer.bookmarks
        view.onOpenItem = { [weak self] bookmarkId in
          self?.emit(.openBookmarkBarItem(
            tabId: tabId,
            cellId: cellId,
            bookmarkId: bookmarkId
          ))
        }
        view.onCommand = { [weak self] bookmarkId, command, value in
          self?.emit(.bookmarkBarCommand(
            tabId: tabId,
            cellId: cellId,
            bookmarkId: bookmarkId,
            command: command,
            value: value
          ))
        }
        splitPaneBookmarksBarViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      let frame = RadiusNativeSplitPaneChromeGeometry.bookmarksFrame(
        paneFrame: context.pane.frame
      )
      view.frame = frame
      view.update(
        presentation: state.bookmarkBar,
        dark: dark,
        commandsEnabled:
          !isCommandPending(.openBookmarkBarItem, tabId: tabId)
          && !isCommandPending(.bookmarkBarCommand, tabId: tabId),
        accessibilityScope: cellId
      )
      view.isHidden = hidden || frame.isEmpty
    }
  }

  private func updateSplitPanePwaInstallControlViews(
    _ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    dark: Bool,
    hidden: Bool
  ) {
    let visibleContexts = contexts.filter { $0.presentation.pwaInstallActionVisible }
    let nextKeys = Set(visibleContexts.map {
      splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId)
    })
    for key in splitPanePwaInstallControlViews.keys.filter({ !nextKeys.contains($0) }) {
      splitPanePwaInstallControlViews[key]?.removeFromSuperview()
      splitPanePwaInstallControlViews.removeValue(forKey: key)
    }

    for context in visibleContexts {
      let cellId = context.presentation.cellId
      let tabId = context.presentation.tabId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let view: RadiusNativePwaInstallControlView
      if let existing = splitPanePwaInstallControlViews[key] {
        view = existing
      } else {
        view = RadiusNativePwaInstallControlView(frame: .zero)
        view.layer?.zPosition = RadiusNativeChromeLayer.controls
        splitPanePwaInstallControlViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      view.onInstall = { [weak self] in
        self?.emit(.installPwa(tabId: tabId, cellId: cellId))
      }
      let pwaFrame = context.toolbarGeometry.pwaControlFrame ?? .zero
      placeURLBarView(view, frameInRoot: pwaFrame)
      view.update(
        dark: dark,
        appName: context.presentation.pwaInstallAppName,
        enabled: context.presentation.pwaInstallActionEnabled
          && !isCommandPending(.installPwa, tabId: tabId),
        accessibilityScope: cellId
      )
      let editorOwnsView = omniboxEditorView.isInlinePresentationActive
        && omniboxEditorView.activeTargetTabId == tabId
        && omniboxEditorView.activeTargetCellId == cellId
      view.isHidden = hidden || pwaFrame.isEmpty || editorOwnsView
    }
  }

  private func updateSplitPaneExtensionToolbarViews(
    _ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    dark: Bool,
    hidden: Bool
  ) {
    let visibleContexts = contexts.filter {
      $0.presentation.extensionToolbarVisible && !$0.presentation.extensionActions.isEmpty
    }
    let nextKeys = Set(visibleContexts.map {
      splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId)
    })
    for key in splitPaneExtensionToolbarViews.keys.filter({ !nextKeys.contains($0) }) {
      splitPaneExtensionToolbarViews[key]?.removeFromSuperview()
      splitPaneExtensionToolbarViews.removeValue(forKey: key)
    }

    for context in visibleContexts {
      let cellId = context.presentation.cellId
      let tabId = context.presentation.tabId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let view: RadiusNativeExtensionToolbarView
      if let existing = splitPaneExtensionToolbarViews[key] {
        view = existing
      } else {
        view = RadiusNativeExtensionToolbarView(frame: .zero)
        view.layer?.zPosition = RadiusNativeChromeLayer.controls
        splitPaneExtensionToolbarViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      view.onExecute = { [weak self] extensionId, anchorView in
        guard let self else { return }
        self.emit(
          .executeExtensionAction(
            tabId: tabId,
            cellId: cellId,
            extensionId: extensionId,
            anchorRect: anchorView.convert(anchorView.bounds, to: self.rootView)
          )
        )
      }
      view.onOpenContextMenu = { [weak self] extensionId, anchorView, point in
        guard let self else { return }
        self.emit(
          .openExtensionActionContextMenu(
            tabId: tabId,
            cellId: cellId,
            extensionId: extensionId,
            anchorRect: anchorView.convert(anchorView.bounds, to: self.rootView),
            point: anchorView.convert(point, to: self.rootView)
          )
        )
      }
      let extensionFrame = context.toolbarGeometry.extensionToolbarFrame ?? .zero
      view.frame = extensionFrame
      view.update(
        actions: context.presentation.extensionActions,
        dark: dark,
        commandsEnabled: !isCommandPending(.executeExtensionAction, tabId: tabId),
        accessibilityScope: cellId
      )
      let editorOwnsView = omniboxEditorView.isInlinePresentationActive
        && omniboxEditorView.activeTargetTabId == tabId
        && omniboxEditorView.activeTargetCellId == cellId
      view.isHidden = hidden || extensionFrame.isEmpty || editorOwnsView
    }
  }

  private func updateSplitPaneTerminalControlViews(
    _ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    dark: Bool,
    hidden: Bool
  ) {
    let visibleContexts = contexts.filter { $0.presentation.terminalActionVisible }
    let nextKeys = Set(visibleContexts.map {
      splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId)
    })
    for key in splitPaneTerminalControlViews.keys.filter({ !nextKeys.contains($0) }) {
      splitPaneTerminalControlViews[key]?.removeFromSuperview()
      splitPaneTerminalControlViews.removeValue(forKey: key)
    }

    for context in visibleContexts {
      let cellId = context.presentation.cellId
      let tabId = context.presentation.tabId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let view: RadiusNativeTerminalControlView
      if let existing = splitPaneTerminalControlViews[key] {
        view = existing
      } else {
        view = RadiusNativeTerminalControlView(frame: .zero)
        view.layer?.zPosition = RadiusNativeChromeLayer.controls
        splitPaneTerminalControlViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      view.onToggleTerminal = { [weak self] in
        self?.emit(.toggleTerminal(tabId: tabId, cellId: cellId))
      }
      let terminalFrame = context.toolbarGeometry.terminalControlFrame ?? .zero
      view.frame = terminalFrame
      view.update(
        dark: dark,
        enabled: context.presentation.terminalActionEnabled
          && !isCommandPending(.toggleTerminal, tabId: tabId),
        accessibilityScope: cellId
      )
      let editorOwnsView = omniboxEditorView.isInlinePresentationActive
        && omniboxEditorView.activeTargetTabId == tabId
        && omniboxEditorView.activeTargetCellId == cellId
      view.isHidden = hidden || terminalFrame.isEmpty || editorOwnsView
    }
  }

  private func updateSplitPaneDiffControlViews(
    _ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    dark: Bool,
    hidden: Bool
  ) {
    let visibleContexts = contexts.filter { $0.presentation.diffActionVisible }
    let nextKeys = Set(visibleContexts.map {
      splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId)
    })
    for key in splitPaneDiffControlViews.keys.filter({ !nextKeys.contains($0) }) {
      splitPaneDiffControlViews[key]?.removeFromSuperview()
      splitPaneDiffControlViews.removeValue(forKey: key)
    }

    for context in visibleContexts {
      let cellId = context.presentation.cellId
      let tabId = context.presentation.tabId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let view: RadiusNativeDiffControlView
      if let existing = splitPaneDiffControlViews[key] {
        view = existing
      } else {
        view = RadiusNativeDiffControlView(frame: .zero)
        view.layer?.zPosition = RadiusNativeChromeLayer.controls
        splitPaneDiffControlViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      view.onOpenDiff = { [weak self] in
        self?.emit(.openProjectGitDiff(tabId: tabId, cellId: cellId))
      }
      let diffFrame = context.toolbarGeometry.diffControlFrame ?? .zero
      view.frame = diffFrame
      view.update(
        dark: dark,
        enabled: context.presentation.diffActionEnabled
          && !isCommandPending(.openProjectGitDiff, tabId: tabId),
        accessibilityScope: cellId
      )
      let editorOwnsView = omniboxEditorView.isInlinePresentationActive
        && omniboxEditorView.activeTargetTabId == tabId
        && omniboxEditorView.activeTargetCellId == cellId
      view.isHidden = hidden || diffFrame.isEmpty || editorOwnsView
    }
  }



  private func updateSplitPaneSiteControlViews(
    _ contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    dark: Bool,
    accentColor: NSColor,
    hidden: Bool
  ) {
    let visibleContexts = contexts.filter {
      $0.presentation.siteMenuVisible || $0.presentation.permissionPromptId != nil
    }
    let nextKeys = Set(visibleContexts.map {
      splitPaneNavigationKey(cellId: $0.presentation.cellId, tabId: $0.presentation.tabId)
    })
    for key in splitPaneSiteControlViews.keys.filter({ !nextKeys.contains($0) }) {
      splitPaneSiteControlViews[key]?.removeFromSuperview()
      splitPaneSiteControlViews.removeValue(forKey: key)
    }

    for context in visibleContexts {
      let cellId = context.presentation.cellId
      let tabId = context.presentation.tabId
      let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      let view: RadiusNativeSiteControlView
      if let existing = splitPaneSiteControlViews[key] {
        view = existing
      } else {
        view = RadiusNativeSiteControlView(frame: .zero)
        view.layer?.zPosition = RadiusNativeChromeLayer.controls
        splitPaneSiteControlViews[key] = view
        rootView.addSubview(view, positioned: .above, relativeTo: browserCardChromeView)
      }
      view.onOpenMenu = { [weak self] anchorView in
        guard let self,
          let presentation = self.state.splitPaneToolbars.first(where: {
            $0.cellId == cellId && $0.tabId == tabId
          })
        else { return }
        let anchorRect = anchorView.convert(anchorView.bounds, to: self.rootView)
        if let promptId = presentation.permissionPromptId {
          self.permissionPromptPresentationGate.markPresented(
            tabId: tabId,
            cellId: cellId,
            promptId: promptId
          )
          self.emit(
            .openPermissionPrompt(
              tabId: tabId,
              cellId: cellId,
              promptId: promptId,
              anchorRect: anchorRect
            )
          )
        } else {
          self.emit(
            .openSiteMenu(
              tabId: tabId,
              cellId: cellId,
              anchorRect: anchorRect
            )
          )
        }
      }
      let siteFrame = context.toolbarGeometry.siteControlFrame ?? .zero
      let siteCommandPending = isCommandPending(.openSiteMenu, tabId: tabId)
      let permissionCommandPending = isCommandPending(.openPermissionPrompt, tabId: tabId)
      placeURLBarView(view, frameInRoot: siteFrame)
      view.update(
        dark: dark,
        accentColor: accentColor,
        enabled: (context.presentation.siteActionEnabled
          || context.presentation.permissionPromptId != nil)
          && !siteCommandPending
          && !permissionCommandPending,
        menuOpen: context.presentation.siteActionMenuOpen
          || siteCommandPending
          || permissionCommandPending,
        privateBrowsing: context.presentation.siteActionPrivateBrowsing,
        permissionKind: context.presentation.permissionPromptKind,
        permissionHost: context.presentation.permissionPromptHost,
        accessibilityScope: cellId
      )
      let editorOwnsView = omniboxEditorView.isInlinePresentationActive
        && omniboxEditorView.activeTargetTabId == tabId
        && omniboxEditorView.activeTargetCellId == cellId
      view.isHidden = hidden || siteFrame.isEmpty || editorOwnsView
    }
  }

  private func handleSplitResizeEvent(_ event: RadiusNativeSplitResizeEvent) {
    let traceStart = performanceTrace.beginSpan()
    defer { performanceTrace.finishSpan(.splitResize, startedAt: traceStart, nativeRevision: state.nativeRevision) }
    guard isAttached, !state.contentFullscreen else {
      cancelPendingSplitResize(sendIntent: true, relayout: true)
      return
    }
    guard
      let target = RadiusNativeSplitResizeTree.target(
        splitId: event.splitId,
        in: state.splitLayout
      ),
      event.beforeIndex >= 0,
      event.beforeIndex + 1 < target.childCount,
      event.sizes.count == target.childCount,
      event.sizes.allSatisfy({ $0.isFinite && $0 > 0 })
    else {
      cancelPendingSplitResize(sendIntent: true, relayout: true)
      return
    }

    let intent = RadiusNativeShellIntent.resizeSplit(
      sessionId: event.sessionId,
      sequence: event.sequence,
      phase: event.phase,
      splitId: event.splitId,
      beforeIndex: event.beforeIndex,
      sizes: event.sizes
    )
    switch event.phase {
    case .begin:
      guard event.sequence == 0,
        RadiusNativeSplitResizeTree.normalizedSizesEqual(event.sizes, target.sizes)
      else { return }
      cancelPendingSplitResize(sendIntent: true, relayout: false)
      pendingSplitResize = RadiusNativePendingSplitResize(
        sessionId: event.sessionId,
        splitId: event.splitId,
        beforeIndex: event.beforeIndex,
        initialSizes: target.sizes,
        sourceNativeLayoutRevision: state.nativeLayoutRevision,
        sequence: event.sequence,
        phase: event.phase,
        sizes: event.sizes,
        commandId: nil,
        acceptedLayoutRevision: nil
      )
      splitResizeSizeOverrides[event.splitId] = event.sizes
      layoutChrome(animated: false)
      emitSplitResizeTransient(intent, sessionId: event.sessionId)
    case .update, .commit, .cancel:
      guard var pending = pendingSplitResize,
        pending.sessionId == event.sessionId,
        pending.splitId == event.splitId,
        pending.beforeIndex == event.beforeIndex,
        pending.phase != .commit,
        event.sequence > pending.sequence
      else { return }
      pending.sequence = event.sequence
      pending.phase = event.phase
      pending.sizes = event.sizes
      if event.phase == .cancel {
        emitSplitResizeTransient(intent, sessionId: event.sessionId)
        clearSplitResizePresentation(relayout: true)
        return
      }
      splitResizeSizeOverrides[event.splitId] = event.sizes
      if event.phase == .commit {
        pending.commandId = emit(intent)
      } else {
        emitSplitResizeTransient(intent, sessionId: event.sessionId)
      }
      pendingSplitResize = pending
      layoutChrome(animated: false)
    }
  }

  private func reconcilePendingSplitResize(with incomingState: RadiusNativeBrowserShellState) {
    guard let pending = pendingSplitResize else { return }
    guard !incomingState.contentFullscreen,
      let target = RadiusNativeSplitResizeTree.target(
        splitId: pending.splitId,
        in: incomingState.splitLayout
      ),
      target.childCount == pending.sizes.count
    else {
      cancelPendingSplitResize(sendIntent: pending.phase != .commit, relayout: false)
      return
    }

    switch pending.phase {
    case .begin, .update:
      if incomingState.nativeLayoutRevision != pending.sourceNativeLayoutRevision
        || !RadiusNativeSplitResizeTree.normalizedSizesEqual(
        target.sizes,
        pending.initialSizes
      ) {
        cancelPendingSplitResize(sendIntent: true, relayout: false)
      }
    case .commit:
      guard let acceptedLayoutRevision = pending.acceptedLayoutRevision,
        incomingState.nativeLayoutRevision >= acceptedLayoutRevision
      else { return }
      clearSplitResizePresentation(relayout: false)
    case .cancel:
      clearSplitResizePresentation(relayout: false)
    }
  }

  private func cancelPendingSplitResize(sendIntent: Bool, relayout: Bool) {
    guard var pending = pendingSplitResize else { return }
    for view in splitResizeHandleViews.values
      where view.activeSessionId == pending.sessionId
    {
      view.cancelActiveDrag(notify: false)
    }
    if sendIntent && pending.phase != .commit {
      pending.sequence += 1
      emitSplitResizeTransient(.resizeSplit(
        sessionId: pending.sessionId,
        sequence: pending.sequence,
        phase: .cancel,
        splitId: pending.splitId,
        beforeIndex: pending.beforeIndex,
        sizes: pending.sizes
      ), sessionId: pending.sessionId)
    }
    clearSplitResizePresentation(relayout: relayout)
  }

  private func clearSplitResizePresentation(relayout: Bool) {
    for view in splitResizeHandleViews.values where view.debugIsDragging {
      view.cancelActiveDrag(notify: false)
    }
    pendingSplitResize = nil
    splitResizeSizeOverrides.removeAll()
    if relayout && isAttached { layoutChrome(animated: false) }
  }

  private func presentPendingPermissionIfNeeded() {
    guard let tabId = activePaneToolbarTargetTabId else { return }
    let cellId = activePaneToolbarTargetCellId
    let sourceControl: RadiusNativeSiteControlView?
    if let cellId {
      sourceControl = splitPaneSiteControlViews[
        splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      ]
    } else {
      sourceControl = siteControlView
    }
    let anchorAvailable = sourceControl?.isHidden == false &&
      sourceControl?.window != nil &&
      sourceControl?.bounds.isEmpty == false
    guard let promptId = permissionPromptPresentationGate.nextPromptId(
      tabId: tabId,
      cellId: cellId,
      promptId: activePaneToolbarPresentation?.permissionPromptId,
      anchorAvailable: anchorAvailable,
      commandPending: isCommandPending(.openPermissionPrompt, tabId: tabId)
    ),
      let sourceControl
    else { return }
    emit(
      .openPermissionPrompt(
        tabId: tabId,
        cellId: cellId,
        promptId: promptId,
        anchorRect: sourceControl.convert(sourceControl.bounds, to: rootView)
      )
    )
  }

  private func orderOmniboxAbovePageSurfaces() {
    guard let container = rootView.superview else { return }
    // CALayer.zPosition controls painting, not NSView hit testing. The engine
    // promotes its guest to the last sibling on native-view synchronization.
    // Keep the chrome above lower painted layers without detaching either
    // view or moving a higher-priority native dialog behind the palette.
    let chromeLevel = rootView.layer?.zPosition ?? 0
    let ordered = container.subviews.sorted {
      ($0.layer?.zPosition ?? 0) < ($1.layer?.zPosition ?? 0)
    }
    guard let rootIndex = container.subviews.firstIndex(of: rootView),
      container.subviews.dropFirst(rootIndex + 1).contains(where: {
        ($0.layer?.zPosition ?? 0) < chromeLevel
      })
    else { return }
    var ranks = Dictionary(uniqueKeysWithValues: ordered.enumerated().map {
      (ObjectIdentifier($0.element), $0.offset)
    })
    withUnsafeMutablePointer(to: &ranks) { pointer in
      container.sortSubviews({ first, second, context in
        let ranks = context!.assumingMemoryBound(to: [ObjectIdentifier: Int].self).pointee
        let a = ranks[ObjectIdentifier(first)] ?? 0
        let b = ranks[ObjectIdentifier(second)] ?? 0
        return a == b ? .orderedSame : a < b ? .orderedAscending : .orderedDescending
      }, context: pointer)
    }
  }

  func showOmnibox(
    request: RadiusNativeOmniboxShowRequest,
    inputHandler: @escaping (RadiusNativeOmniboxInputEvent) -> Void,
    resolveHandler: @escaping (RadiusNativeOmniboxResponse) -> Void
  ) -> Bool {
    let emptyWindow = RadiusNativeWindowBackdropGeometry.hasEmptyCanvas(state)
    if ProcessInfo.processInfo.environment["RADIUS_NATIVE_SHELL_TRACE"] == "1" {
      NSLog("[RadiusNativeBrowserShell] omnibox target request=%@/%@/%@ live=%@/%@/%d attached=%d presented=%d fullscreen=%d geometry=%@",
        String(describing: request.targetTabId), String(describing: request.targetCellId),
        String(describing: request.sourceNativeLayoutRevision), String(describing: activePaneToolbarTargetTabId),
        String(describing: activePaneToolbarTargetCellId), state.nativeLayoutRevision,
        isAttached ? 1 : 0, isSpacePresented ? 1 : 0, state.contentFullscreen ? 1 : 0,
        String(describing: activePaneToolbarGeometry?.omniboxSurfaceFrame))
    }
    guard isAttached, isSpacePresented,
      !state.contentFullscreen,
      RadiusNativeOmniboxTargetGate.accepts(
        request: request,
        activeTabId: activePaneToolbarTargetTabId,
        activeCellId: activePaneToolbarTargetCellId,
        nativeLayoutRevision: state.nativeLayoutRevision,
        emptyWindow: emptyWindow
      ),
      let omniboxSurfaceFrame = activePaneToolbarGeometry?.omniboxSurfaceFrame
        ?? (emptyWindow ? blankPageViews["empty-window"]?.frame : nil),
      !omniboxSurfaceFrame.isEmpty
    else { return false }
    let nativeRequest = RadiusNativeOmniboxChromeGeometry.nativePresentationRequest(
      from: request,
      omniboxSurfaceFrame: omniboxSurfaceFrame,
      accentColor: state.accentColor,
      dark: state.dark,
      centeredIn: rootView.bounds
    )
    sidebarPageActions.dismiss()
    hoverCardSession?.dismiss()
    hoverCardSession = nil
    orderOmniboxAbovePageSurfaces()
    let shown = omniboxEditorView.show(
      request: nativeRequest,
      onInput: inputHandler
    ) { [weak self] response in
      self?.updateNewTabPalettePresentation()
      self?.layoutChrome(animated: false)
      resolveHandler(response)
    }
    updateNewTabPalettePresentation()
    if shown && omniboxEditorView.isInlinePresentationActive {
      if let tabID = request.targetTabId, request.targetCellId != nil {
        urlBarSurfaces.hide(.init(tabID: tabID, cellID: request.targetCellId))
      }
      omniboxActivationView.isHidden = !state.singlePaneLayout.enabled
      if let tabId = request.targetTabId, let cellId = request.targetCellId {
        let key = splitPaneNavigationKey(cellId: cellId, tabId: tabId)
        splitPaneOmniboxActivationViews[key]?.isHidden = true
        splitPaneSplitControlViews[key]?.isHidden = true
        splitPanePwaInstallControlViews[key]?.isHidden = true
        splitPaneExtensionToolbarViews[key]?.isHidden = true
        splitPaneTerminalControlViews[key]?.isHidden = true
        splitPaneDiffControlViews[key]?.isHidden = true
        splitPaneBookmarkControlViews[key]?.isHidden = true
        splitPaneSiteControlViews[key]?.isHidden = true
        splitPaneCloseSplitControlViews[key]?.isHidden = true
      }
      pwaInstallControlView.isHidden = true
      splitControlView.isHidden = true
      bookmarkControlView.isHidden = true
      siteControlView.isHidden = !state.singlePaneLayout.enabled
    }
    return shown
  }

  private func updateNewTabPalettePresentation() {
    for view in chromeViews.values where view.item.kind == .newTab {
      view.paletteActive = omniboxEditorView.commandPalette && omniboxEditorView.isSessionActive
    }
  }

  private func presentNativeSplitMenu(
    sourceTabId: Int,
    sourceCellId: String?,
    sourceView: NSView
  ) {
    guard isAttached,
      state.nativeSplitControlEnabled,
      !state.contentFullscreen,
      splitMenuSession == nil,
      pendingSplitMenuPresentation == nil,
      !isCommandPending(.splitMenuCommand, tabId: sourceTabId),
      !sourceView.isHidden,
      sourceView.window != nil,
      !sourceView.bounds.isEmpty
    else { return }

    if let sourceCellId,
      (state.activeTabId != sourceTabId || state.splitLayout.focusedCellId != sourceCellId)
    {
      let envelope = currentIntentEnvelope()
      pendingSplitMenuPresentation = RadiusNativePendingSplitMenuPresentation(
        commandId: envelope.commandId,
        sourceTabId: sourceTabId,
        sourceCellId: sourceCellId
      )
      urlBarSurfaces.setSplitMenuTarget(openURLBarSplitMenuTarget)
      debugSplitMenu("defer command=\(envelope.commandId) source=\(sourceTabId):\(sourceCellId) active=\(String(describing: state.activeTabId)) focused=\(String(describing: state.splitLayout.focusedCellId))")
      emit(
        .focusSplitCell(tabId: sourceTabId, cellId: sourceCellId),
        envelope: envelope
      )
      schedulePendingSplitMenuPresentationTimeout(commandId: envelope.commandId)
      return
    }

    _ = presentNativeSplitMenuImmediately(
      sourceTabId: sourceTabId,
      sourceCellId: sourceCellId,
      sourceView: sourceView
    )
  }

  private func presentNativeSplitMenuImmediately(
    sourceTabId: Int,
    sourceCellId: String?,
    sourceView: NSView
  ) -> Bool {
    guard isAttached,
      state.nativeSplitControlEnabled,
      !state.contentFullscreen,
      splitMenuSession == nil,
      !isCommandPending(.splitMenuCommand, tabId: sourceTabId),
      !sourceView.isHidden,
      sourceView.window != nil,
      !sourceView.bounds.isEmpty,
      let request = RadiusNativeSplitMenuProjection.request(
        state: state,
        sourceTabId: sourceTabId,
        sourceCellId: sourceCellId,
        includeCommands: true
      )
    else { return false }

    let promptId = "native-split-menu:\(UUID().uuidString)"
    let sourceEnvelope = currentIntentEnvelope()
    splitMenuSession?.dismiss()
    nativeSplitMenuSourceEnvelope = sourceEnvelope
    nativeSplitMenuRequest = request
    let session = RadiusNativeSplitMenuSession(
      promptId: promptId,
      request: request,
      sourceView: sourceView,
      onPreview: { _ in }
    ) { [weak self] response in
      guard let self, self.splitMenuSession?.promptId == promptId else { return }
      let commandEnvelope = self.nativeSplitMenuSourceEnvelope ?? sourceEnvelope
      self.splitMenuSession = nil
      self.splitMenuSourceView = nil
      self.nativeSplitMenuSourceEnvelope = nil
      self.nativeSplitMenuRequest = nil
      self.urlBarSurfaces.setSplitMenuTarget(self.openURLBarSplitMenuTarget)
      switch response.action {
      case .cancel, .dismiss:
        return
      case .select:
        guard response.tabId != nil else { return }
      default:
        guard response.tabId == nil else { return }
      }
      self.emit(
        .splitMenuCommand(
          tabId: sourceTabId,
          cellId: sourceCellId,
          command: response.action,
          targetTabId: response.tabId
        ),
        envelope: commandEnvelope
      )
    }
    splitMenuSession = session
    splitMenuSourceView = sourceView
    urlBarSurfaces.setSplitMenuTarget(openURLBarSplitMenuTarget)
    DispatchQueue.main.async { [weak self, weak session] in
      guard let self, let session,
        self.isAttached,
        self.splitMenuSession === session
      else {
        session?.dismiss()
        return
      }
      session.present()
    }
    return true
  }

  private func resumePendingSplitMenuPresentationIfReady() {
    guard let pending = pendingSplitMenuPresentation else { return }
    debugSplitMenu("resume command=\(pending.commandId) source=\(pending.sourceTabId):\(pending.sourceCellId) active=\(String(describing: state.activeTabId)) focused=\(String(describing: state.splitLayout.focusedCellId)) views=\(splitPaneSplitControlViews.keys.sorted())")
    guard !state.contentFullscreen,
      state.nativeSplitControlEnabled,
      state.tabs.contains(where: { $0.tabId == pending.sourceTabId })
    else {
      pendingSplitMenuPresentation = nil
      urlBarSurfaces.setSplitMenuTarget(openURLBarSplitMenuTarget)
      return
    }
    guard state.activeTabId == pending.sourceTabId,
      state.splitLayout.focusedCellId == pending.sourceCellId
    else { return }
    let key = splitPaneNavigationKey(
      cellId: pending.sourceCellId,
      tabId: pending.sourceTabId
    )
    guard let sourceView = splitPaneSplitControlViews[key],
      !sourceView.isHidden,
      sourceView.window != nil,
      !sourceView.bounds.isEmpty
    else { return }
    if presentNativeSplitMenuImmediately(
      sourceTabId: pending.sourceTabId,
      sourceCellId: pending.sourceCellId,
      sourceView: sourceView
    ) {
      debugSplitMenu("presented command=\(pending.commandId)")
      pendingSplitMenuPresentation = nil
      urlBarSurfaces.setSplitMenuTarget(openURLBarSplitMenuTarget)
    }
  }

  private func schedulePendingSplitMenuPresentationTimeout(commandId: String) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
      guard let self,
        self.pendingSplitMenuPresentation?.commandId == commandId
      else { return }
      self.debugSplitMenu("timeout command=\(commandId)")
      self.pendingSplitMenuPresentation = nil
      self.urlBarSurfaces.setSplitMenuTarget(self.openURLBarSplitMenuTarget)
      let action = self.pendingCommandActions.removeValue(forKey: commandId) ?? .focusSplitCell
      self.pendingCommandTabIds.removeValue(forKey: commandId)
      self.pendingCommandOrder.removeAll { $0 == commandId }
      self.showCommandFailure("The split pane could not be focused.", action: action)
    }
  }

  private func splitMenuStructureMatches(
    _ previous: RadiusNativeSplitMenuRequest?,
    _ current: RadiusNativeSplitMenuRequest?
  ) -> Bool {
    guard let previous, let current else { return false }
    return previous.sourceTabId == current.sourceTabId
      && previous.sourceCellId == current.sourceCellId
      && previous.tabs.map(\.tabId) == current.tabs.map(\.tabId)
      && previous.commands.map { "\($0.action.rawValue):\($0.enabled)" }
        == current.commands.map { "\($0.action.rawValue):\($0.enabled)" }
  }

  private func debugSplitMenu(_ message: String) {
    guard ProcessInfo.processInfo.environment["RADIUS_NATIVE_SPLIT_MENU_DEBUG"] == "1" else {
      return
    }
    print("[native-split-menu] \(message)")
  }

  func showBookmarkPopover(
    promptId: String,
    request: RadiusNativeBookmarkPopoverRequest,
    resolveHandler: @escaping (RadiusNativeBookmarkPopoverResponse) -> Void
  ) -> Bool {
    guard isAttached, isSpacePresented, !state.contentFullscreen,
      activePaneToolbarTargetTabId != nil,
      request.sourceTabId == nil || request.sourceTabId == activePaneToolbarTargetTabId,
      request.sourceCellId == activePaneToolbarTargetCellId
    else { return false }
    // The quick action closes its transient card before opening this editor.
    // Anchor to the persistent sidebar button, never the hidden old pane icon.
    let sourceControl = siteControlView
    guard !sourceControl.isHiddenOrHasHiddenAncestor,
      sourceControl.window != nil,
      !sourceControl.bounds.isEmpty
    else { return false }

    bookmarkPopoverSession?.dismiss()
    let session = RadiusNativeBookmarkPopoverSession(
      promptId: promptId,
      request: request,
      sourceView: sourceControl
    ) { [weak self] response in
      if self?.bookmarkPopoverSession?.promptId == promptId {
        self?.bookmarkPopoverSession = nil
        self?.bookmarkPopoverSourceView = nil
        self?.refreshURLBarPopoverSources()
      }
      resolveHandler(response)
    }
    bookmarkPopoverSession = session
    bookmarkPopoverSourceView = sourceControl
    refreshURLBarPopoverSources()
    DispatchQueue.main.async { [weak self, weak session] in
      guard let self, let session,
        self.isAttached,
        self.bookmarkPopoverSession === session
      else {
        session?.dismiss()
        return
      }
      session.present()
    }
    return true
  }

  private func resolveSiteControlView(
    sourceTabId: Int?,
    sourceCellId: String?
  ) -> RadiusNativeSiteControlView? {
    switch (sourceTabId, sourceCellId) {
    case let (tabId?, cellId?):
      if tabId == activePaneToolbarTargetTabId && cellId == activePaneToolbarTargetCellId { return siteControlView }
      return splitPaneSiteControlViews[
        splitPaneNavigationKey(cellId: cellId, tabId: tabId)
      ]
    case let (tabId?, nil):
      guard state.singlePaneLayout.enabled,
        state.singlePaneLayout.targetWebContentsId == tabId
      else { return nil }
      return siteControlView
    case (nil, nil):
      return siteControlView
    case (nil, _?):
      return nil
    }
  }

  private func permissionPromptId(
    sourceTabId: Int?,
    sourceCellId: String?
  ) -> String? {
    switch (sourceTabId, sourceCellId) {
    case let (tabId?, cellId?):
      return state.splitPaneToolbars.first(where: {
        $0.cellId == cellId && $0.tabId == tabId
      })?.permissionPromptId
    case let (tabId?, nil):
      guard state.singlePaneLayout.enabled,
        state.singlePaneLayout.targetWebContentsId == tabId
      else { return nil }
      return state.singlePaneLayout.permissionPromptId
    case (nil, nil):
      return activePaneToolbarPresentation?.permissionPromptId
    case (nil, _?):
      return nil
    }
  }

  func showSiteMenu(
    request: RadiusNativeSiteMenuRequest
  ) -> RadiusNativeSiteMenuResponse? {
    if request.pageActions {
      if let sessionId = request.pageActionsSessionId {
        guard isAttached, isSpacePresented, sidebarPageActions.isShown,
          sidebarPageActions.sessionId == sessionId, sidebarPageActions.siteURL == request.url,
          request.sourceTabId == activePaneToolbarTargetTabId,
          request.sourceCellId == activePaneToolbarTargetCellId,
          state.tabs.first(where: { $0.tabId == request.sourceTabId })?.url == request.url,
          let controls = request.siteControls else { return nil }
        sidebarPageActions.updateSiteControls(controls)
        return .init(action: nil)
      }
      guard isAttached, isSpacePresented, !state.contentFullscreen,
        !spaceCreationActive, abs(creationHeaderTranslation) < 0.01,
        let tabID = activePaneToolbarTargetTabId,
        request.sourceTabId == tabID,
        request.sourceCellId == nil || request.sourceCellId == activePaneToolbarTargetCellId,
        parentWindow?.isVisible == true else { return nil }
      if sidebarCollapsed { _ = revealCollapsedSidebarOverlay() }
      // NSPopover dismisses if its anchor starts offscreen. Present from the
      // drawer's completion callback, preserving its interruptible motion.
      if motionCoordinator.hasFrameAnimation(key: "chrome:sidebar") {
        let target = RadiusNativeURLBarTarget(tabID: tabID, cellID: activePaneToolbarTargetCellId)
        pendingSidebarPageActionsTarget = pendingSidebarPageActionsTarget == target ? nil : target
        return .init(action: nil)
      }
      guard let source = resolveSiteControlView(sourceTabId: tabID,
        sourceCellId: activePaneToolbarTargetCellId),
        !source.isHiddenOrHasHiddenAncestor, !source.bounds.isEmpty else { return nil }
      presentSidebarPageActions(from: source, siteControls: request.siteControls)
      return .init(action: nil)
    }
    let sourceControl = resolveSiteControlView(
      sourceTabId: request.sourceTabId,
      sourceCellId: request.sourceCellId
    )
    guard isAttached, isSpacePresented,
      !state.contentFullscreen,
      let sourceControl,
      !sourceControl.isHidden,
      sourceControl.window != nil,
      !sourceControl.bounds.isEmpty
    else { return nil }
    return RadiusNativeSiteMenuSession(
      request: request,
      sourceView: sourceControl
    ).present()
  }

  func showPermissionPopover(
    promptId: String,
    request: RadiusNativePermissionPopoverRequest,
    resolveHandler: @escaping (RadiusNativePermissionDecision) -> Void
  ) -> Bool {
    let sourceControl = resolveSiteControlView(
      sourceTabId: request.sourceTabId,
      sourceCellId: request.sourceCellId
    )
    let sourcePermissionPromptId = permissionPromptId(
      sourceTabId: request.sourceTabId,
      sourceCellId: request.sourceCellId
    )
    guard isAttached, isSpacePresented,
      !state.contentFullscreen,
      let sourceControl,
      request.sourceTabId == nil
        || request.sourcePromptId == nil
        || sourcePermissionPromptId == request.sourcePromptId,
      !sourceControl.isHidden,
      sourceControl.window != nil,
      !sourceControl.bounds.isEmpty
    else { return false }

    permissionPopoverSession?.dismiss()
    let session = RadiusNativePermissionPopoverSession(
      promptId: promptId,
      request: request,
      sourceView: sourceControl
    ) { [weak self] decision in
      if self?.permissionPopoverSession?.promptId == promptId {
        self?.permissionPopoverSession = nil
        self?.permissionPopoverSourceView = nil
        self?.refreshURLBarPopoverSources()
      }
      resolveHandler(decision)
    }
    permissionPopoverSession = session
    permissionPopoverSourceView = sourceControl
    refreshURLBarPopoverSources()
    DispatchQueue.main.async { [weak self, weak session] in
      guard let self, let session,
        self.isAttached,
        self.permissionPopoverSession === session
      else {
        session?.dismiss()
        return
      }
      if !session.present(), self.permissionPopoverSession === session {
        self.permissionPopoverSession = nil
        self.permissionPopoverSourceView = nil
        self.refreshURLBarPopoverSources()
      }
    }
    return true
  }

  func showProfileMenu(
    request: RadiusNativeProfileMenuRequest
  ) -> RadiusNativeProfileMenuResponse? {
    let anchor = spacesView.menuAnchorView
    guard isAttached, isSpacePresented,
      !state.contentFullscreen,
      !anchor.isHiddenOrHasHiddenAncestor,
      anchor.window != nil,
      !anchor.bounds.isEmpty
    else { return nil }
    let session = RadiusNativeProfileMenuSession(
      request: request,
      sourceView: anchor
    )
    return session.present()
  }

  func showContextMenu(
    request: RadiusNativeContextMenuRequest
  ) -> RadiusNativeContextMenuResponse? {
    guard isAttached, isSpacePresented, !state.contentFullscreen else { return nil }
    let invocation = RadiusNativeContextMenuInvocation(
      request: request, envelope: currentIntentEnvelope())
    let source: NSView?
    switch request.presentationTarget {
    case .tab:
      guard let tabId = request.tabId else { return nil }
      source = presentationItems.lazy.compactMap { item -> NSView? in
        guard item.tabIds.contains(tabId), let row = self.rowViews[item.id] else { return nil }
        return row.contextMenuSourceView(forTabId: tabId)
      }.first
    case .group:
      guard let groupId = request.groupId else { return nil }
      source = presentationItems.first(where: {
        $0.kind == .groupHeader && $0.groupId == groupId
      }).flatMap { rowViews[$0.id] }
    case .section:
      guard let sectionId = request.sectionId,
        state.tabSections.contains(where: { $0.id == sectionId }) else { return nil }
      source = rowViews.values.lazy.filter { $0.projectMenuSectionID == sectionId }
        .compactMap(\.projectMenuButton).first
    }
    guard let source, source.window != nil, !source.isHidden else { return nil }
    let sectionMenuButton = request.presentationTarget == .section
      ? source as? RadiusNativeSidebarActionButton : nil
    sectionMenuButton?.setMenuOpen(true)
    defer { sectionMenuButton?.setMenuOpen(false) }
    let anchorPoint = request.nativeAnchorPoint.map {
      source.convert(CGPoint(x: $0.x, y: $0.y), from: rootView)
    }
    onNativeHoverInvalidated?()
    hoverCardSession?.dismiss()
    guard isAttached, invocation.envelope.isCurrent(in: state) else { return nil }
    guard let response = RadiusNativeContextMenuSession(
      request: request,
      sourceView: source,
      anchorPoint: anchorPoint
    ).present() else { return nil }
    // This also suppresses product-owned actions from a menu invalidated while
    // tracking. Native commands retain the same fence across the queue hop.
    guard isAttached, invocation.envelope.isCurrent(in: state) else { return .dismissed }
    if response.action == "rename-tab", let tabId = request.tabId,
      parentWindow != nil,
      state.tabs.contains(where: { $0.tabId == tabId })
    {
      DispatchQueue.main.async { [weak self] in
        self?.presentRenameTab(tabId: tabId, envelope: invocation.envelope)
      }
      return response.markingHandledInNative()
    }
    if response.action == "rename-group", let groupId = request.groupId,
      parentWindow != nil,
      state.tabGroups.contains(where: { $0.id == groupId })
    {
      DispatchQueue.main.async { [weak self] in
        self?.presentRenameGroup(groupId: groupId, envelope: invocation.envelope)
      }
      return response.markingHandledInNative()
    }
    if let command = invocation.command(for: response) {
      DispatchQueue.main.async { [weak self] in
        guard let self, self.isAttached else { return }
        self.emit(command.intent, envelope: command.envelope)
      }
      return response.markingHandledInNative()
    }
    return response
  }

  func showTabSearchMenu(
    promptId _: String,
    request _: RadiusNativeTabSearchRequest,
    previewHandler _: @escaping (RadiusNativeTabSearchPreview) -> Void,
    resolveHandler _: @escaping (RadiusNativeTabSearchResponse) -> Void
  ) -> Bool {
    // Retain the bridge signature for older callers, but the retired footer
    // popover has no anchor. Search Tabs is a window-omnibox subaction now.
    false
  }

  func showFindInPage(
    sessionId: String,
    request: RadiusNativeFindInPageRequest,
    eventHandler: @escaping (RadiusNativeFindInPageEvent) -> Void
  ) -> Bool {
    guard isAttached, isSpacePresented, rootView.window != nil, !request.viewportRect.cgRect.isEmpty else {
      return false
    }
    findInPageSession?.dismiss(animated: false)
    let session = RadiusNativeFindInPageSession(
      sessionId: sessionId,
      request: request,
      sourceView: rootView,
      onEvent: eventHandler
    )
    guard session.present() else { return false }
    findInPageSession = session
    return true
  }

  func updateFindInPage(
    sessionId: String,
    update: RadiusNativeFindInPageUpdate
  ) -> Bool {
    guard findInPageSession?.sessionId == sessionId else { return false }
    return findInPageSession?.update(update) ?? false
  }

  func hideFindInPage(sessionId: String) -> Bool {
    guard findInPageSession?.sessionId == sessionId else { return false }
    let hidden = findInPageSession?.dismiss() ?? false
    if hidden { findInPageSession = nil }
    return hidden
  }

  func showDownloadsPopover(
    snapshot: RadiusNativeDownloadsSnapshot,
    actionHandler: @escaping (RadiusNativeDownloadsAction) -> Void
  ) -> Bool {
    guard isAttached, isSpacePresented,
      !downloadsControlView.isHidden,
      downloadsControlView.window != nil,
      !downloadsControlView.bounds.isEmpty
    else { return false }
    _ = downloadsPopoverSession?.dismiss()
    let session = RadiusNativeDownloadsPopoverSession(
      snapshot: snapshot,
      sourceView: downloadsControlView,
      onAction: actionHandler
    )
    guard session.present() else { return false }
    downloadsPopoverSession = session
    return true
  }

  func updateDownloadsPopover(snapshot: RadiusNativeDownloadsSnapshot) -> Bool {
    downloadsPopoverSession?.update(snapshot) ?? false
  }

  func hideDownloadsPopover() -> Bool {
    let hidden = downloadsPopoverSession?.dismiss() ?? false
    if hidden { downloadsPopoverSession = nil }
    return hidden
  }

  var isDownloadsPopoverVisible: Bool {
    downloadsPopoverSession?.isVisible == true
  }

  func showPasswordSavePrompt(
    promptId: String,
    request: RadiusNativePasswordSavePromptRequest,
    resolveHandler: @escaping (RadiusNativePasswordSavePromptDecision) -> Void
  ) -> Bool {
    guard isAttached, isSpacePresented, rootView.window != nil else { return false }
    _ = chooserDialogSession?.dismiss(notify: .cancel)
    chooserDialogSession = nil
    _ = passwordSavePromptSession?.dismiss(notify: .dismiss)
    let session = RadiusNativePasswordSavePromptSession(
      promptId: promptId,
      request: request,
      rootView: interactionRootView,
      overlayFrame: lastGeometryLayout?.browserCardFrame ?? rootView.bounds
    ) { [weak self] decision in
      self?.passwordSavePromptSession = nil
      resolveHandler(decision)
    }
    guard session.present(beforePresent: {
      omniboxEditorView.dismissActiveSession(restorePageFocus: false)
    }) else { return false }
    passwordSavePromptSession = session
    return true
  }

  func hidePasswordSavePrompt(promptId: String) -> Bool {
    guard passwordSavePromptSession?.promptId == promptId else { return false }
    let hidden = passwordSavePromptSession?.dismiss(notify: .dismiss) ?? false
    if hidden { passwordSavePromptSession = nil }
    return hidden
  }

  func showChooserDialog(
    promptId: String,
    request: RadiusNativeChooserDialogRequest,
    resolveHandler: @escaping (RadiusNativeChooserDialogResponse) -> Void
  ) -> Bool {
    guard isAttached, isSpacePresented, rootView.window != nil else { return false }
    _ = passwordSavePromptSession?.dismiss(notify: .dismiss)
    passwordSavePromptSession = nil
    _ = chooserDialogSession?.dismiss(notify: .cancel)
    let session = RadiusNativeChooserDialogSession(
      promptId: promptId,
      request: request,
      rootView: interactionRootView,
      overlayFrame: lastGeometryLayout?.browserCardFrame ?? rootView.bounds
    ) { [weak self] response in
      if self?.chooserDialogSession?.promptId == promptId {
        self?.chooserDialogSession = nil
      }
      resolveHandler(response)
    }
    guard session.present(beforePresent: {
      omniboxEditorView.dismissActiveSession(restorePageFocus: false)
    }) else { return false }
    chooserDialogSession = session
    return true
  }

  func updateChooserDialog(
    promptId: String,
    request: RadiusNativeChooserDialogRequest
  ) -> Bool {
    guard chooserDialogSession?.promptId == promptId else { return false }
    return chooserDialogSession?.update(request) ?? false
  }

  func hideChooserDialog(promptId: String) -> Bool {
    guard chooserDialogSession?.promptId == promptId else { return false }
    let hidden = chooserDialogSession?.dismiss(notify: .cancel) ?? false
    if hidden { chooserDialogSession = nil }
    return hidden
  }

  /// The card for adding a project, over the whole window. It reports what the
  /// person does as it happens, and stays until it is hidden or closes itself.
  func showAddProjectDialog(
    promptId: String,
    request: RadiusNativeAddProjectDialogRequest,
    eventHandler: @escaping (RadiusNativeAddProjectDialogEvent) -> Void
  ) -> Bool {
    guard isAttached, isSpacePresented, rootView.window != nil else { return false }
    _ = addProjectDialogSession?.dismiss(notify: .cancel)
    addProjectDialogSession = nil
    _ = chooserDialogSession?.dismiss(notify: .cancel)
    chooserDialogSession = nil
    let session = RadiusNativeAddProjectDialogSession(
      promptId: promptId,
      request: request,
      rootView: interactionRootView,
      overlayFrame: interactionRootView.bounds
    ) { [weak self] event in
      if event.closesDialog, self?.addProjectDialogSession?.promptId == promptId {
        self?.addProjectDialogSession = nil
      }
      eventHandler(event)
    }
    guard session.present(beforePresent: {
      omniboxEditorView.dismissActiveSession(restorePageFocus: false)
    }) else { return false }
    addProjectDialogSession = session
    return true
  }

  func updateAddProjectDialog(
    promptId: String,
    request: RadiusNativeAddProjectDialogRequest
  ) -> Bool {
    guard addProjectDialogSession?.promptId == promptId else { return false }
    return addProjectDialogSession?.update(request) ?? false
  }

  /// Takes the card away without a word: whoever hides it already knows why.
  func hideAddProjectDialog(promptId: String) -> Bool {
    guard addProjectDialogSession?.promptId == promptId else { return false }
    let hidden = addProjectDialogSession?.dismiss() ?? false
    addProjectDialogSession = nil
    return hidden
  }

  var debugAddProjectDialogOverlay: RadiusNativeAddProjectOverlayView? { addProjectDialogSession?.overlay }

  private var canPresentTabHoverCard: Bool {
    isAttached && isSpacePresented && sidebarPageView.acceptsSpaceInput && !state.contentFullscreen
      && !omniboxEditorView.isSessionActive && applicationIsActive() && parentWindow?.isKeyWindow == true
  }

  func showTabHoverCard(
    promptId: String,
    request: RadiusNativeTabHoverCardRequest,
    eventHandler: @escaping (RadiusNativeTabHoverCardEvent) -> Void
  ) -> Bool {
    // Both the renderer and native providers can finish after focus has left.
    // Recheck at presentation, including replacement of an existing prompt.
    guard canPresentTabHoverCard, rootView.window != nil else { return false }
    if let session = hoverCardSession, session.promptId == promptId {
      return session.replace(with: request, eventHandler: eventHandler)
    }

    hoverCardSession?.dismiss()
    let session = RadiusNativeTabHoverCardSession(
      promptId: promptId,
      request: request,
      sourceView: rootView,
      lastActiveTabID: { [weak self] in self?.hoverCardSelection.lastActive(in: $0) },
      onEvent: eventHandler
    )
    guard session.present() else { return false }
    hoverCardSession = session
    return true
  }

  func updateTabHoverCard(
    promptId: String,
    update: RadiusNativeTabHoverCardUpdate
  ) -> Bool {
    guard canPresentTabHoverCard,
      hoverCardSession?.promptId == promptId else { return false }
    return hoverCardSession?.update(update) ?? false
  }

  func nativeHoverAnchor(for tabID: Int32) -> CGRect? {
    guard canPresentTabHoverCard, !sidebarCollapsed,
      dragPresentation == nil, rootView.window?.isVisible == true else { return nil }
    guard let view = presentationItems.lazy.compactMap({ item -> NSView? in
      guard item.kind == .tab || item.kind == .pinnedTab,
        item.tabIds.contains(Int(tabID)), let row = self.rowViews[item.id] else { return nil }
      // The preview belongs to the entire slot, not a pane or its group header.
      return row
    }).first, !view.isHiddenOrHasHiddenAncestor,
      !view.bounds.intersection(view.visibleRect).isEmpty else { return nil }
    return view.convert(view.bounds, to: rootView)
  }

  func hideTabHoverCard(promptId: String) -> Bool {
    guard hoverCardSession?.promptId == promptId else { return false }
    let hidden = hoverCardSession?.dismiss() ?? false
    hoverCardSession = nil
    return hidden
  }

  func hideBookmarkPopover(promptId: String) -> Bool {
    guard bookmarkPopoverSession?.promptId == promptId else { return false }
    let hidden = bookmarkPopoverSession?.dismiss() ?? false
    if hidden {
      bookmarkPopoverSession = nil
      bookmarkPopoverSourceView = nil
      refreshURLBarPopoverSources()
    }
    return hidden
  }

  func hidePermissionPopover(promptId: String) -> Bool {
    guard permissionPopoverSession?.promptId == promptId else { return false }
    let hidden = permissionPopoverSession?.dismiss() ?? false
    if hidden {
      permissionPopoverSession = nil
      permissionPopoverSourceView = nil
      refreshURLBarPopoverSources()
    }
    return hidden
  }

  func hideTabSearchMenu(promptId _: String) -> Bool {
    false
  }

  func updateOmnibox(_ update: RadiusNativeOmniboxUpdateRequest) -> Bool {
    omniboxEditorView.update(update)
  }

  struct PinnedFaviconDiagnostic: Encodable {
    let tabId: Int
    let hasImage: Bool
    let visible: Bool
  }

  func pinnedFaviconDiagnosticsForTest() -> [PinnedFaviconDiagnostic] {
    rowViews.values.compactMap { row in
      guard row.item.kind == .pinnedTab, row.item.tabIds.count == 1,
        let tabId = row.item.tabIds.first else { return nil }
      return PinnedFaviconDiagnostic(tabId: tabId,
        hasImage: row.debugHasFaviconImage, visible: row.debugFaviconVisible)
    }.sorted { $0.tabId < $1.tabId }
  }

  func omniboxDiagnosticsForTest() -> RadiusNativeOmniboxDiagnostics {
    omniboxEditorView.debugDiagnostics()
  }

  func replaceOmniboxTextForTest(promptId: String, value: String) -> Bool {
    guard omniboxEditorView.activePromptId == promptId else { return false }
    omniboxEditorView.debugReplaceText(value)
    return true
  }

  func hideOmnibox(promptId: String) -> Bool {
    let hidden = omniboxEditorView.hide(promptId: promptId)
    if hidden { layoutChrome(animated: false) }
    return hidden
  }

  private func makeTearOutTargetLayout(
    scene: RadiusSidebarScene
  ) -> RadiusNativeTearOutTargetLayout? {
    guard !state.contentFullscreen else { return nil }
    // Target hit testing must remain stable while the collapsed sidebar slides
    // in and out. Normalize live view coordinates into the sidebar's canonical
    // presented position instead of publishing its hidden/animated origin.
    let canonicalOffset = CGVector(
      dx: revealedSidebarFrame.minX - sidebarView.frame.minX,
      dy: floatingSidebarInset - sidebarView.frame.minY
    )
    let slotItems = scene.rows.filter { $0.kind == .tab && !$0.pinned }
    let slots = slotItems.compactMap { item -> RadiusNativeTearOutTargetSlot? in
      guard let tabId = preferredTabId(for: item), !item.tabIds.isEmpty else { return nil }
      let rootFrame = tabDocumentView.convert(item.frame, to: rootView).offsetBy(
        dx: canonicalOffset.dx,
        dy: canonicalOffset.dy
      )
      return RadiusNativeTearOutTargetSlot(
        tabId: tabId,
        tabIds: item.tabIds,
        rect: rootFrame
      )
    }
    guard let first = slots.first, let last = slots.last else { return nil }
    let visibleFrame = tabScrollView.convert(tabScrollView.bounds, to: rootView).offsetBy(
      dx: canonicalOffset.dx,
      dy: canonicalOffset.dy
    )
    let contentFrame = CGRect(
      x: min(first.rect.cgRect.minX, last.rect.cgRect.minX),
      y: first.rect.cgRect.minY,
      width: max(first.rect.cgRect.maxX, last.rect.cgRect.maxX)
        - min(first.rect.cgRect.minX, last.rect.cgRect.minX),
      height: last.rect.cgRect.maxY - first.rect.cgRect.minY
    ).insetBy(dx: 0, dy: -CGFloat(metrics.rowSpacing) / 2)
    let tabBarRect = visibleFrame.intersection(contentFrame)
    guard !tabBarRect.isNull, !tabBarRect.isEmpty else { return nil }
    return RadiusNativeTearOutTargetLayout(tabBarRect: tabBarRect, slots: slots)
  }

  private func applyTearOutTargetPreview(
    scene: RadiusSidebarScene,
    animated: Bool
  ) {
    guard let preview = tearOutTargetPreview,
      let pointerY = rootPoint(electronScreenX: 0, y: preview.cursorScreenY)?.y
    else {
      if let ghost = tearOutTargetGhostView {
        motionCoordinator.remove(key: "pane-sidebar-landing")
        ghost.removeFromSuperview()
        tearOutTargetGhostView = nil
      }
      return
    }

    if preview.previewSessionId == paneSidebarPreviewSessionID,
      let sourceItem = scene.rows.first(where: { $0.tabIds.contains(preview.displayTabId) }),
      let remainder = sourceItem.previewExcludingPane(preview.displayTabId),
      let row = rowViews[sourceItem.id] {
      let stack = splitFaviconPresentation(for: remainder, state: state)
      row.applyPresentation(item: remainder,
        tab: stack.frontTab ?? remainder.tabIds.lazy.compactMap { id in self.state.tabs.first { $0.tabId == id } }.first,
        group: row.group, accentColor: row.accentColor, dark: row.dark,
        metrics: row.metrics, visualStyle: row.visualStyle,
        motion: row.motionConfiguration, selectionManagedExternally: row.selectionManagedExternally,
        splitFaviconSources: stack.sources)
    }

    let slotRows = scene.rows
      .filter { $0.kind == .tab && !$0.pinned }
      .map {
        RadiusNativeTearOutTargetRow(
          id: $0.id,
          frame: tabDocumentView.convert($0.frame, to: rootView)
        )
      }
    let documentRows = scene.rows.map {
      RadiusNativeTearOutTargetRow(
        id: $0.id,
        frame: tabDocumentView.convert($0.frame, to: rootView)
      )
    }
    let fallbackFrame = CGRect(
      x: revealedSidebarFrame.minX + CGFloat(metrics.normalLeftInset),
      y: tabScrollView.frame.minY + CGFloat(metrics.listBottomInset),
      width: max(
        1,
        CGFloat(metrics.sidebarWidth)
          - CGFloat(metrics.normalLeftInset + metrics.normalRightInset)
      ),
      height: CGFloat(metrics.rowHeight)
    )
    let projection = RadiusNativeTearOutTargetProjectionEngine.project(
      slots: slotRows,
      rows: documentRows,
      insertionIndex: preview.insertionIndex,
      slotSize: preview.slotSize,
      rowSpacing: CGFloat(metrics.rowSpacing),
      pointerY: pointerY,
      fallbackFrame: fallbackFrame
    )

    for (id, rootFrame) in projection.rowFrames {
      guard let row = rowViews[id], let superview = row.superview else { continue }
      motionCoordinator.setFrameEased(
        rootView.convert(rootFrame, to: superview),
        for: row,
        key: id,
        animated: animated,
        durationMilliseconds: motion.dragProjectionDurationMilliseconds,
        configuration: motion
      )
    }
    for item in scene.chromeItems where item.frame.minY >= projection.insertionY {
      guard let view = chromeViews[item.id], let superview = view.superview else { continue }
      let rootFrame = tabDocumentView.convert(item.frame, to: rootView)
        .offsetBy(dx: 0, dy: projection.gap)
      motionCoordinator.setFrameEased(
        rootView.convert(rootFrame, to: superview),
        for: view,
        key: "chrome-row:\(item.id)",
        animated: animated,
        durationMilliseconds: motion.dragProjectionDurationMilliseconds,
        configuration: motion
      )
    }
    for surface in scene.groupSurfaces {
      guard let view = groupBackgroundViews[surface.groupId], let superview = view.superview else {
        continue
      }
      var rootFrame = tabDocumentView.convert(surface.frame, to: rootView)
      if rootFrame.minY >= projection.insertionY {
        rootFrame = rootFrame.offsetBy(dx: 0, dy: projection.gap)
      } else if rootFrame.maxY > projection.insertionY {
        rootFrame.size.height += projection.gap
      }
      motionCoordinator.setFrameEased(
        rootView.convert(rootFrame, to: superview),
        for: view,
        key: "group-background:\(surface.groupId)",
        animated: animated,
        durationMilliseconds: motion.dragProjectionDurationMilliseconds,
        configuration: motion
      )
    }
    tabDocumentView.frame.size.height = scene.scrollContentHeight + projection.gap

    let ghostItem = RadiusTabPresentationItem(
      id: "tearout-target-ghost:\(preview.previewSessionId)",
      kind: .tab,
      tabIds: [preview.displayTabId],
      groupId: nil,
      title: preview.displayTitle,
      active: false,
      pinned: false,
      collapsed: false,
      frame: projection.ghostFrame
    )
    let created = tearOutTargetGhostView == nil
    let ghost = tearOutTargetGhostView ?? RadiusNativeTabRowView(item: ghostItem)
    if created {
      tearOutTargetGhostView = ghost
      ghost.hitTestingEnabled = false
      ghost.setAccessibilityHidden(true)
      ghost.alphaValue = 0
      // Keep the ghost inside the sidebar so it follows the sidebar's native
      // reveal animation when the committed sidebar remains collapsed.
      sidebarView.addSubview(ghost, positioned: .above, relativeTo: nil)
    }
    let tab = RadiusNativeTab(
      tabId: preview.displayTabId,
      title: preview.displayTitle,
      url: preview.tab?.url ?? "",
      favicons: preview.displayFavicon.map { [$0] } ?? []
    )
    configureDragGhost(ghost, item: ghostItem, tab: tab, group: nil)
    if sidebarPreviewSession.isCommittingPane {
      motionCoordinator.setFrameEased(rootView.convert(projection.landingFrame, to: sidebarView),
        for: ghost, key: "pane-sidebar-landing", animated: animated,
        durationMilliseconds: RadiusNativeMotionConfiguration.interactionDurationMilliseconds,
        configuration: motion, preserveActiveAnimation: true)
    } else {
      ghost.frame = rootView.convert(projection.ghostFrame, to: sidebarView)
    }
    ghost.isHidden = paneSidebarPreviewSessionID != nil && dragCoordinator.current?.floatingClaimed == true
    if created { ghost.setDraggingPresentation(true) }
    motionCoordinator.setOpacity(
      1,
      for: ghost,
      key: "tearout-target-ghost-opacity",
      animated: animated,
      configuration: motion
    )
  }

  /// Pane extraction, incoming tearout, and local sidebar drags render the
  /// exact same native row with one batched presentation update.
  private func configureDragGhost(_ ghost: RadiusNativeTabRowView,
    item: RadiusTabPresentationItem, tab: RadiusNativeTab?, group: RadiusNativeTabGroup?) {
    ghost.hitTestingEnabled = false
    ghost.dragPreviewOwnsSelection = false
    let stack = splitFaviconPresentation(for: item, state: state)
    ghost.applyPresentation(item: item, tab: stack.frontTab ?? tab, group: group,
      accentColor: NSColor.radiusHex(state.accentColor, fallback: .controlAccentColor),
      dark: state.dark, metrics: metrics, visualStyle: style.appearance,
      motion: motion, selectionManagedExternally: false,
      splitFaviconSources: stack.sources)
    ghost.setAccessibilityHidden(true)
  }

  private func updateTearOutTargetGhostPosition() {
    guard let preview = tearOutTargetPreview,
      let ghost = tearOutTargetGhostView,
      let pointerY = rootPoint(electronScreenX: 0, y: preview.cursorScreenY)?.y
    else { return }
    let pointerInSidebar = sidebarView.convert(CGPoint(x: 0, y: pointerY), from: rootView)
    ghost.frame.origin.y = pointerInSidebar.y - (ghost.frame.height / 2)
  }

  private func rootPoint(electronScreenX x: CGFloat, y: CGFloat) -> CGPoint? {
    guard let parentWindow else { return nil }
    let screenTop = NSScreen.screens.first?.frame.maxY ?? 0
    let appKitScreenPoint = CGPoint(x: x, y: screenTop - y)
    return rootView.convert(parentWindow.convertPoint(fromScreen: appKitScreenPoint), from: nil)
  }

  private func prepareBrowserGeometry(
    _ layout: RadiusNativeBrowserGeometryLayout,
    tearOutTargetLayout: RadiusNativeTearOutTargetLayout?,
    splitViewports: [RadiusNativeBrowserSplitViewportGeometry]
  ) -> RadiusNativeBrowserGeometry? {
    let activeSlot = (
      state.splitLayout.activeSlotId.flatMap { activeSlotId in
        state.splitLayout.slots.first(where: { $0.id == activeSlotId })
      }
    ) ?? state.splitLayout.slots.first(where: { slot in
      guard let activeTabId = state.activeTabId else { return false }
      return slot.root.tabIds.contains(activeTabId)
    }) ?? state.splitLayout.slots.first
    var seenManagedIds = Set<Int>()
    let managedViewportTargetWebContentsIds = (
      state.singlePaneLayout.enabled
        ? [state.singlePaneLayout.targetWebContentsId].compactMap { $0 }
        : activeSlot?.root.tabIds ?? []
    ).filter { $0 > 0 && seenManagedIds.insert($0).inserted }
    let visibleViewportTargetWebContentsIds: [Int]
    let spaceCreationActive = self.spaceCreationActive && !spaceCreationEntering && !state.contentFullscreen
    if spaceCreationActive {
      // Retain native tab/layout identity, but no page from the old Space is
      // visible or interactive in the draft. Cancel republishes the same ids.
      visibleViewportTargetWebContentsIds = []
    } else if let fullscreenWebContentsId = state.contentFullscreenWebContentsId,
      managedViewportTargetWebContentsIds.contains(fullscreenWebContentsId)
    {
      visibleViewportTargetWebContentsIds = [fullscreenWebContentsId]
    } else if state.browserContentHidden {
      visibleViewportTargetWebContentsIds = []
    } else {
      visibleViewportTargetWebContentsIds = managedViewportTargetWebContentsIds
    }
    let nativeBlankTabIDs = Set(RadiusNativeBlankPagePlan.make(state: state,
      geometry: layout, splitViewports: splitViewports).compactMap(\.tabID))
    guard
      layout != lastGeometryLayout
        || tearOutTargetLayout != lastTearOutTargetLayout
        || state.singlePaneLayout.layoutRevision != lastGeometryLayoutRevision
        || state.nativeLayoutRevision != lastGeometryNativeLayoutRevision
        || splitViewports != lastSplitViewports
        || managedViewportTargetWebContentsIds != lastManagedViewportTargetWebContentsIds
        || visibleViewportTargetWebContentsIds != lastVisibleViewportTargetWebContentsIds
        || spaceCreationActive != lastSpaceCreationActive
        || nativeBlankTabIDs != lastNativeBlankTabIDs
    else {
      return nil
    }
    lastGeometryLayout = layout
    lastTearOutTargetLayout = tearOutTargetLayout
    lastGeometryLayoutRevision = state.singlePaneLayout.layoutRevision
    lastGeometryNativeLayoutRevision = state.nativeLayoutRevision
    lastSplitViewports = splitViewports
    lastManagedViewportTargetWebContentsIds = managedViewportTargetWebContentsIds
    lastVisibleViewportTargetWebContentsIds = visibleViewportTargetWebContentsIds
    lastSpaceCreationActive = spaceCreationActive
    lastNativeBlankTabIDs = nativeBlankTabIDs
    geometrySequence += 1
    let geometry = RadiusNativeBrowserGeometry(
        shellId: state.shellId,
        layoutRevision: state.singlePaneLayout.layoutRevision,
        nativeLayoutRevision: state.nativeLayoutRevision,
        sequence: geometrySequence,
        layout: layout,
        tearOutTargetLayout: tearOutTargetLayout,
        splitViewports: splitViewports,
        viewportVisibilityAuthoritative: true,
        spaceCreationActive: spaceCreationActive,
        managedViewportTargetWebContentsIds: managedViewportTargetWebContentsIds,
        visibleViewportTargetWebContentsIds: visibleViewportTargetWebContentsIds
      )
    browserCardPresentationGate.prepare(.init(geometry))
    if viewportPresentationEnabled {
      let visible = Set(geometry.visibleViewportTargetWebContentsIds)
      // Native terminal content has its own presenter and no guest surface.
      let terminals = Set(state.tabs.filter {
        guard let url = URL(string: $0.url) else { return false }
        return url.scheme == "radius" && url.host == "terminal"
      }.map(\.tabId))
      var panes = geometry.splitViewports.map {
        RadiusNativeViewportPresentationGate.Pane(tabID: $0.targetWebContentsId, frame: $0.viewportRect.cgRect,
          corners: RadiusNativePageCorners.viewport(fullscreen: state.contentFullscreen, split: true, hasToolbar: true))
      }
      if geometry.enabled, let id = geometry.targetWebContentsId, let rect = geometry.viewportRect {
        panes = [.init(tabID: id, frame: rect.cgRect,
          corners: RadiusNativePageCorners.viewport(fullscreen: state.contentFullscreen, split: false,
            hasToolbar: geometry.toolbarFrame != nil))]
      }
      viewportPresentation.prepare(sequence: geometry.sequence,
        panes: panes.filter { visible.contains($0.tabID) && !terminals.contains($0.tabID) })
      // Room for something new is already laid out in AppKit. Its hidden blank
      // guest may never produce a compositor receipt. Count only these exact,
      // identity-validated native canvases as ready; real/loading pages still
      // require their own native receipt. Geometry acceptance remains separate.
      for id in nativeBlankTabIDs {
        _ = viewportPresentation.acknowledge(sequence: geometry.sequence, tabID: id)
      }
      updateViewportLoadingViews()
    }
    updateChromePresentationDeferral()
    if case .native = intentDelivery, !chromeDeferredForPresentation, !RadiusNativeWindowBackdropGeometry.hasEmptyCanvas(state) {
      browserCardChromeView.isHidden = true
      for view in blankPageViews.values { view.isHidden = true }
    }
    return geometry
  }

  func acknowledgeBrowserCardGeometry(_ geometry: RadiusNativeBrowserGeometry, succeeded: Bool) {
    guard case .native = intentDelivery,
      browserCardPresentationGate.acknowledge(.init(geometry), succeeded: succeeded) else { return }
    // A matching terminal rejection must not strand retained cards/input.
    // tick distinguishes rejection from pending/slow successful geometry.
    if !succeeded { paneResizePresenter?.tick() }
    updateChromePresentationDeferral()
    presentBrowserCardChrome()
  }

  var panePresentationReadyForHandoff: Bool {
    if !paneGeometryAccepted { return false }
    return !viewportPresentationEnabled || viewportPresentation.pending.isEmpty
  }

  private var paneGeometryAccepted: Bool {
    if case .native = intentDelivery { return browserCardPresentationGate.mayPaint }
    return true
  }

  func setPanePresentationActive(_ active: Bool) {
    if active { stopPaneColorObservation() }
    paneChromePresentation = active ? .retained : .idle
    if active {
      browserCardChromeView.isHidden = true
      paneBackingView.isHidden = true
      if let container = parentWindow?.contentView {
        RadiusNativePaneDragGround.place(windowBackdropView, beneathCompositorIn: container)
      }
      presentBrowserCardChrome()
      hidePaneControlsForPresentation()
    } else {
      // A delayed geometry/page receipt can make layoutChrome retain its old
      // header views. Undo the drag's hiding before that pass, without forging
      // a receipt, installing speculative geometry or waiting on the renderer.
      paneControlVisibility.restore()
      if isAttached {
        RadiusNativePaneDragGround.restore(windowBackdropView, to: rootView)
        layoutChrome(animated: false)
      }
    }
  }

  private func hidePaneControlsForPresentation() {
    paneControlVisibility.hide(splitTitleHeaders.values.map { $0 as NSView }
      + splitResizeHandleViews.values.map { $0 as NSView }
      + (paneInsertionPresenter?.active == true || paneResizePresenter?.active == true
        ? blankPageViews.values.map { $0 as NSView } : []))
  }

  func preparePanePresentationHandoff(resizedPanesOnly: Bool = false) {
    // The resize lease checks the exact existing panes' new-size surfaces.
    // Newly inserted pages keep their independent loading/input fence.
    guard resizedPanesOnly ? paneGeometryAccepted : panePresentationReadyForHandoff else { return }
    // Publish accepted chrome BEFORE releasing the retained compositor. Native
    // finish can present the guest synchronously, ahead of our cleanup callback;
    // restoring chrome only from that callback leaves a one-frame header/gutter
    // hole. The exact geometry + page receipts above authorize this pose. A busy
    // native finish still retains its surface above the now-ready chrome.
    // A refresh during native finish must not reinstall the full-window drag
    // mask once the material is back ABOVE the compositor: it would cover the
    // retained page for one frame. Handoff is a distinct chrome ownership phase.
    paneChromePresentation = .handingOff
    RadiusNativePaneDragGround.restore(windowBackdropView, to: rootView)
    paneBackingView.isHidden = rootView.isHidden || browserCardChromePlan == nil
    presentBrowserCardChrome(retainingPanePresentation: false)
    // Visibility/layout mutations are not a submitted AppKit frame. Finish can
    // clear the Viz headers immediately, before AppKit's next run-loop display,
    // exposing a title/gutter hole despite the views already being unhidden.
    // Submit accepted chrome at this boundary only, never per tick. Electron
    // retains its complete card through a successful presentation receipt
    // before releasing it, so these independent layer trees cannot leave a gap.
    for header in splitTitleHeaders.values where !header.isHidden {
      header.layoutSubtreeIfNeeded()
      header.displayIfNeeded()
    }
    rootView.displayIfNeeded()
    // The resize lease removes its old pose immediately after this call. Keep
    // that compositor change and native chrome in one CA transaction; flushing
    // here would expose new native gutters through the still-retained cards.
    if !resizedPanesOnly { CATransaction.flush() }
  }

  func setViewportPresentationEnabled(_ enabled: Bool) -> Bool {
    guard viewportPresentationEnabled != enabled else { return true }
    viewportPresentationEnabled = enabled
    viewportPresentation = RadiusNativeViewportPresentationGate()
    resetChromePresentationDeferral()
    updateViewportLoadingViews()
    lastGeometryLayout = nil
    layoutChrome(animated: false)
    return true
  }

  func acknowledgeViewportPresentation(sequence: Int, tabID: Int) -> Bool {
    guard viewportPresentationEnabled,
      viewportPresentation.acknowledge(sequence: sequence, tabID: tabID) else { return false }
    updateViewportLoadingViews()
    updateChromePresentationDeferral()
    presentBrowserCardChrome()
    return true
  }

  private func resetChromePresentationDeferral() {
    chromeDeferredForPresentation = false
    hasPresentedBrowserCardChrome = false
    presentedBrowserCardChromePlan = nil
    presentedWindowBackdropPath = nil
  }

  private func updateChromePresentationDeferral() {
    // Geometry acceptance already resized the live guests and installed native
    // loading coverage. Waiting for an incoming page's first paint leaves old
    // headers, dividers and focus borders over those new bounds for the entire
    // network wait. Retain chrome only until the matching geometry is accepted.
    // Page receipts still gate input and retained drag/transition handoff.
    if case .native = intentDelivery {
      chromeDeferredForPresentation = viewportPresentationEnabled && browserCardChromePlan != nil
        && hasPresentedBrowserCardChrome && !spaceCreationActive
        && !state.browserContentHidden && !browserCardPresentationGate.mayPaint
        && !RadiusNativeWindowBackdropGeometry.hasEmptyCanvas(state)
        && presentedBrowserCardChromePlan?.protectedContent.isEmpty == false
    } else {
      // The legacy adapter installs geometry directly; it has no native receipt.
      chromeDeferredForPresentation = false
    }
    if ProcessInfo.processInfo.environment["RADIUS_NATIVE_SHELL_TRACE"] == "1" {
      print("[native-shell-trace] chrome defer=\(chromeDeferredForPresentation) enabled=\(viewportPresentationEnabled) hasPresented=\(hasPresentedBrowserCardChrome) plan=\(browserCardChromePlan != nil) pending=\(viewportPresentation.pending.map(\.tabID))")
    }
  }

  private func updateViewportLoadingViews() {
    let pending = viewportPresentationEnabled ? viewportPresentation.pending : []
    let ids = Set(pending.map(\.tabID))
    for id in Array(viewportLoadingViews.keys) where !ids.contains(id) {
      viewportLoadingViews.removeValue(forKey: id)?.removeFromSuperview()
    }
    for pane in pending {
      let view = viewportLoadingViews[pane.tabID] ?? RadiusNativeViewportLoadingView(frame: .zero)
      if view.superview == nil {
        rootView.addSubview(view, positioned: .below, relativeTo: browserCardChromeView)
        view.layer?.zPosition = RadiusNativeChromeLayer.card - 0.5
        viewportLoadingViews[pane.tabID] = view
      }
      view.frame = pane.frame
      view.update(corners: pane.corners)
    }
  }

  private func presentBrowserCardChrome(retainingPanePresentation: Bool = true) {
    updatePaneColorObservation()
    if retainingPanePresentation && paneChromePresentation == .retained {
      browserCardChromeView.isHidden = true
      paneBackingView.isHidden = true
      // The material is below the compositor for the entire drag. No animated
      // holes, no renderer showing through gutters, and no per-frame mask work.
      windowBackdropView.update(path: RadiusNativeWindowBackdropGeometry.path(
        bounds: rootView.bounds, card: nil))
      return
    }
    updateViewportLoadingViews()
    let awaitingNativeGeometry: Bool
    if case .native = intentDelivery { awaitingNativeGeometry = !browserCardPresentationGate.mayPaint }
    else { awaitingNativeGeometry = false }
    // The committed empty state has no guest or layout target left to protect.
    // Paint its opaque replacement in this transaction; waiting for a round
    // trip exposes the terminal/main-renderer background after the last close.
    if awaitingNativeGeometry && !chromeDeferredForPresentation && !RadiusNativeWindowBackdropGeometry.hasEmptyCanvas(state) {
      browserCardChromeView.isHidden = true
      for view in blankPageViews.values { view.isHidden = true }
    } else {
      // The legacy JSON adapter retains its existing geometry route during
      // migration. The native consumer never treats an emitted pose as accepted.
      let deferred = chromeDeferredForPresentation
      let plan = deferred ? presentedBrowserCardChromePlan : browserCardChromePlan
      let backdrop = deferred ? (presentedWindowBackdropPath ?? pendingWindowBackdropPath)
        : (emptyCanvasBackdropPath ?? windowBackdropPath)
      if !deferred {
        hasPresentedBrowserCardChrome = true
        presentedBrowserCardChromePlan = plan
        presentedWindowBackdropPath = backdrop
        // Headers and divider hit regions are separate root views, not part
        // of the card layer. Commit them with the same presented geometry;
        // otherwise rapid splits paint new headers over retained old pixels.
        updateSplitTitleHeaders(pendingSplitTitleHeaders, hidden: pendingSplitChromeHidden)
        updateSplitResizeHandles(pendingSplitDividers, dark: state.dark, hidden: pendingSplitChromeHidden)
      }
      browserCardChromeView.update(plan)
      browserCardChromeView.isHidden = plan == nil
      for view in blankPageViews.values { view.isHidden = spaceCreationActive }

    }
    // Glass coverage still waits for the exact guest-removal/clip receipt.
    // The opaque empty card above it already covers the vacated content area.
    windowBackdropView.update(path: chromeDeferredForPresentation
      ? (presentedWindowBackdropPath ?? pendingWindowBackdropPath) : awaitingNativeGeometry
        ? pendingWindowBackdropPath : (emptyCanvasBackdropPath ?? windowBackdropPath))
  }

  func focusAgentControls(tabID: Int) -> Bool {
    guard let view = agentControlViews[tabID], !view.isHiddenOrHasHiddenAncestor,
      let window = view.window else { return false }
    return window.makeFirstResponder(view)
  }

  private func updateAgentControls(geometry: RadiusNativeBrowserGeometryLayout,
    splitViewports: [RadiusNativeBrowserSplitViewportGeometry]) {
    var frames: [Int: CGRect] = [:]
    if !state.browserContentHidden && !state.contentFullscreen && !spaceCreationActive {
      if geometry.enabled, let id = state.activeTabId, let frame = geometry.viewportRect {
        frames[id] = frame
      } else {
        for pane in splitViewports { frames[pane.tabId] = pane.viewportRect.cgRect }
      }
    }
    let controlled = state.tabs.filter { $0.agentControlId != nil && frames[$0.tabId]?.isEmpty == false }
    let ids = Set(controlled.map(\.tabId))
    for id in Array(agentControlViews.keys) where !ids.contains(id) {
      // Removing ownership must remove controls immediately; no delayed cleanup.
      let removed = agentControlViews.removeValue(forKey: id)
      removed?.onAction = nil
      removed?.removeFromSuperview()
    }
    for tab in controlled {
      guard let frame = frames[tab.tabId], let controlID = tab.agentControlId else { continue }
      if let previous = agentControlViews[tab.tabId], previous.controlID != controlID {
        // A press that began under an old run must never target its replacement.
        previous.onAction = nil
        previous.removeFromSuperview()
        agentControlViews.removeValue(forKey: tab.tabId)
      }
      let view = agentControlViews[tab.tabId] ?? RadiusNativeAgentControlView(frame: frame)
      view.controlID = controlID
      let entering = view.superview == nil
      if view.superview !== rootView {
        // The claim protects the page, not browser chrome. In focus mode the
        // viewport extends behind the drawer. Keep its cover below both the
        // floating sidebar and retained space pages in paint and hit-test order;
        // the shared interaction root is above those pages and would eat clicks.
        rootView.addSubview(view, positioned: .below, relativeTo: floatingSidebarBackdrop)
        view.layer?.zPosition = RadiusNativeChromeLayer.pageProtection
      }
      view.frame = frame
      view.update(title: tab.title, favicon: tab.favicons.first, dark: state.dark)
      view.onAction = { [weak self] stop in
        self?.emit(.tabCommand(tabId: tab.tabId, command: stop ? .agentStop : .agentTakeControl, value: controlID))
      }
      agentControlViews[tab.tabId] = view
      if entering { view.animateEntrance() }
    }
  }

  private func updateBlankPages(geometry: RadiusNativeBrowserGeometryLayout,
    splitViewports: [RadiusNativeBrowserSplitViewportGeometry]) {
    let plans = RadiusNativeBlankPagePlan.make(state: state, geometry: geometry, splitViewports: splitViewports)
    let ids = Set(plans.map(\.id))
    for id in Array(blankPageViews.keys) where !ids.contains(id) {
      blankPageViews.removeValue(forKey: id)?.removeFromSuperview()
    }
    for plan in plans {
      let view = blankPageViews[plan.id] ?? RadiusNativeBlankPageView(frame: .zero)
      if view.superview == nil {
        view.layer?.zPosition = RadiusNativeChromeLayer.card - 1
        rootView.addSubview(view, positioned: .below, relativeTo: browserCardChromeView)
        blankPageViews[plan.id] = view
      }
      view.frame = plan.frame
      view.update(dark: state.dark, emptyWindow: plan.emptyWindow)
      if plan.emptyWindow { view.layoutSubtreeIfNeeded() }
    }
  }

  private var sidebarLayoutMotion: RadiusNativeMotionConfiguration {
    // The pager can reveal a retained sidebar before it becomes the selected
    // Space. A background model update must put its rows at the committed
    // positions immediately rather than waiting for a display-link tick.
    let motion = self.motion
    guard isSpacePresented, !sidebarPageView.isHidden else {
      return motion.respectingReducedMotion(true)
    }
    return motion
  }

  /// Pinned previews change the fixed section height as well as the tile rows.
  /// Share this layout with normal chrome updates so the first tile opens space
  /// immediately, and repeated pointer/snapshot updates preserve its animation.
  private func layoutSidebarSections(scene: RadiusSidebarScene, animated: Bool) {
    let motion = sidebarLayoutMotion
    let sidebarWidth = CGFloat(metrics.sidebarWidth)
    let projectsHeaderFrame = CGRect(
      x: CGFloat(metrics.normalLeftInset),
      y: 0,
      width: max(0, sidebarWidth - CGFloat(metrics.normalLeftInset + metrics.normalRightInset)),
      height: CGFloat(metrics.projectsHeaderHeight)
    )
    let scrollTop = scene.projectsHeaderTop
    let scrollFrame = CGRect(
      x: 0,
      y: scrollTop,
      // The floating glass gutter belongs to the page's moving clip. Include
      // it in transparent ancestors so stationary copies meet at that seam.
      // Scene geometry still uses sidebarWidth for every visible row.
      width: sidebarView.bounds.width,
      height: max(0, sidebarView.bounds.height - scrollTop - RadiusNativeSidebarBrowserGeometry.footerHeight)
    )
    // Drawer presentation can relayout without reconciling the tab scene.
    // Keep the document clip in sync even when the retained rows are reused.
    if tabDocumentView.frame.width != scrollFrame.width {
      tabDocumentView.setFrameSize(.init(width: scrollFrame.width, height: tabDocumentView.frame.height))
    }
    tabScrollView.contentHitWidth = sidebarWidth
    tabScrollView.scrollerInsets.right = max(0, scrollFrame.width - sidebarWidth)
    // Pinned rows change the origin of the whole scrolling section. Its parent
    // geometry must use the same clock as the tiles, not jump ahead of them.
    let animateSidebarContainers = animated && sidebarReconciliationKey != nil
      && sidebarReconciliationKey?.scene.projectsHeaderTop != scene.projectsHeaderTop
      && tabScrollView.frame.width == scrollFrame.width
    for (view, frame, key) in [
      (projectsHeaderView as NSView, projectsHeaderFrame, "sidebar:projects-header"),
      (tabScrollView as NSView, scrollFrame, "sidebar:scroll-viewport")
    ] {
      motionCoordinator.setFrameEased(frame, for: view, key: key,
        animated: animateSidebarContainers,
        durationMilliseconds: draggedItemID == nil
          ? motion.forTabRowTransitions.rowDurationMilliseconds
          : RadiusNativeMotionConfiguration.interactionDurationMilliseconds,
        configuration: motion, preserveActiveAnimation: true)
    }
  }

  private func reconcileRows(
    scene: RadiusSidebarScene,
    renderState: RadiusNativeBrowserShellState? = nil,
    previewGroupId: String? = nil,
    suppressCommittedGroupBackgrounds: Bool = false,
    rowMotionDurationMilliseconds: Double? = nil,
    animated: Bool
  ) {
    defer { refreshPendingRenameTitles() }
    defer { refreshSelectedTabIndicator() }
    layoutSidebarSections(scene: scene, animated: animated)
    defer { refreshTabShortcutHints() }
    let traceStart = performanceTrace.beginSpan()
    defer { performanceTrace.finishSpan(.rowReconciliation, startedAt: traceStart, nativeRevision: state.nativeRevision) }
    let renderState = renderState ?? state
    let metrics = self.metrics
    let motion = sidebarLayoutMotion
    let key = RadiusNativeSidebarReconciliationKey(scene: scene, state: renderState,
      style: style, metrics: metrics, motion: motion,
      groupOverlayOwnsSelection: groupDragOverlayView != nil, draggedItemID: draggedItemID,
      dragSourceGroupID: dragSourceItem?.groupId, previewGroupID: previewGroupId,
      suppressGroupBackgrounds: suppressCommittedGroupBackgrounds,
      rowMotionDuration: rowMotionDurationMilliseconds, observedActiveTabId: state.activeTabId)
    guard sidebarReconciliationKey != key else { refreshSelectionGlideGeometry(); return }
    let landingRow = sidebarPreviewSession.consumePaneCommit(rows: scene.rows,
      layoutRevision: UInt64(renderState.nativeLayoutRevision))
    var adoptedFrames: [String: CGRect] = [:]
    if let landingRow, let ghost = tearOutTargetGhostView {
      adoptedFrames[landingRow.id] = ghost.convert(ghost.bounds, to: tabDocumentView)
      // Carry the visible residual collection through row-ID reconciliation,
      // rather than briefly restoring both split segments at mouse-up.
      presentationItems = presentationItems.map {
        $0.previewExcludingPane(landingRow.tabIds[0]) ?? $0
      }
    }
    reconcilingSelectionGeometry = true
    defer { reconcilingSelectionGeometry = false }
    let previousScene = sidebarReconciliationKey?.scene
    let groupTransition = rowMotionDurationMilliseconds == nil && draggedItemID == nil
      && RadiusSidebarGroupTransition.isStructuralChange(from: previousScene, to: scene)
    // A folder opening or closing moves like a drawer; every other group
    // transition keeps the short interaction timing.
    let groupDisclosure = groupTransition && animated && !motion.reducedMotion
      && RadiusSidebarGroupTransition.isDisclosureChange(from: previousScene, to: scene)
    let transitionMotion = groupDisclosure ? motion.forGroupDisclosure : motion
    let rowDuration = rowMotionDurationMilliseconds ?? (groupTransition
      ? transitionMotion.groupTransitionDurationMilliseconds : motion.forTabRowTransitions.rowDurationMilliseconds)
    sidebarReconciliationKey = key
    if let dragEventRow, rowViews[dragEventRow.item.id] === dragEventRow {
      rowViews.removeValue(forKey: dragEventRow.item.id)
      dragEventRow.setDragSourcePresentation(hiddenSegmentID: nil)
    }
    let nextItems = scene.pinnedRows + scene.rows
    let pinnedIDs = Set(scene.pinnedRows.map(\.id))
    if draggedItemID == nil && finishingTearOutSources.isEmpty {
      let continuingIDs = RadiusTabLayoutEngine.continuingRowIDs(previous: presentationItems, next: nextItems)
      var retainedIDs: [String: String] = [:]
      for (oldID, newID) in continuingIDs {
        guard rowViews[newID] == nil, let row = rowViews.removeValue(forKey: oldID) else { continue }
        rowViews[newID] = row
        motionCoordinator.renameKey(from: oldID, to: newID)
        motionCoordinator.renameKey(from: "opacity:\(oldID)", to: "opacity:\(newID)")
        retainedIDs[oldID] = newID
      }
      if !retainedIDs.isEmpty {
        presentationItems = presentationItems.map { item in
          retainedIDs[item.id].map { item.withID($0) } ?? item
        }
      }
    }
    var motionPlan = RadiusTabLayoutEngine.motionPlan(
      previous: presentationItems,
      next: nextItems
    )
    let nextIDs = Set(nextItems.map(\.id))
    let tabsById = renderState.tabs.reduce(into: [Int: RadiusNativeTab]()) { result, tab in
      if result[tab.tabId] == nil { result[tab.tabId] = tab }
    }
    let groupsById = renderState.tabGroups.reduce(into: [String: RadiusNativeTabGroup]()) {
      result, group in
      if result[group.id] == nil { result[group.id] = group }
    }
    let projectMenuSectionIDs = RadiusNativeGroupHeaderChrome.projectMenuSectionIDs(state: renderState)
    let accent = NSColor.radiusHex(renderState.accentColor, fallback: .controlAccentColor)
    let previewOwnsSelection = dragPreviewOwnsSidebarSelection
    let sharedSelection = !previewOwnsSelection && draggedItemID == nil && dragLanding == nil && finishingTearOutSources.isEmpty

    let presentedFrames = (groupTransition ? rowViews : [:]).reduce(into: [String: CGRect]()) { frames, pair in
      guard pair.value.superview != nil else { return }
      frames[pair.key] = pair.value.convert(pair.value.bounds, to: tabDocumentView)
    }
    let groupSourceFrames = scene.groupSurfaces.reduce(into: [String: CGRect]()) { frames, surface in
      guard groupTransition, groupBackgroundViews[surface.groupId] == nil else { return }
      let header = nextItems.first { $0.kind == .groupHeader && $0.groupId == surface.groupId }
      frames[surface.groupId] = RadiusSidebarGroupTransition.sourceFrame(
        groupID: surface.groupId, rows: nextItems, presentedFrames: presentedFrames,
        fallback: header?.frame ?? surface.frame)
    }
    if groupTransition {
      motionPlan = motionPlan.map { instruction in
        guard case .insert(let id, _, let to) = instruction,
          let item = nextItems.first(where: { $0.id == id }) else { return instruction }
        // A brand-new member has no previous position to morph from. Fade it
        // into its accepted slot; only existing members and their new header move.
        if item.kind == .tab || item.kind == .pinnedTab {
          return .insert(id: id, from: to, to: to)
        }
        guard item.kind == .groupHeader,
          let groupID = item.groupId, let source = groupSourceFrames[groupID] else { return instruction }
        return .insert(id: id, from: CGRect(x: source.minX, y: source.minY,
          width: source.width, height: to.height), to: to)
      }
    }

    let visibleGroupIDs = Set(scene.groupSurfaces.map(\.groupId))
    let previewingGroupBackground = previewGroupId != nil || suppressCommittedGroupBackgrounds
    for surface in scene.groupSurfaces {
      let groupId = surface.groupId
      let background = groupBackgroundViews[groupId] ?? RadiusNativeGroupSurfaceView(frame: .zero)
      if groupBackgroundViews[groupId] == nil {
        background.wantsLayer = true
        background.identifier = NSUserInterfaceItemIdentifier("radius.native-shell.group-surface.\(groupId)")
        background.frame = groupTransition ? groupSourceFrames[groupId] ?? surface.frame : surface.frame
        background.alphaValue = 0
        groupBackgroundViews[groupId] = background
        tabDocumentView.addSubview(background, positioned: .below, relativeTo: nil)
      }
      groupBackgroundExits.removeValue(forKey: groupId)
      background.configure(dark: renderState.dark, appearance: style.appearance,
        cornerRadius: CGFloat(metrics.rowCornerRadius + metrics.groupBackgroundBottomPadding))
      motionCoordinator.setFrameEased(
        surface.frame, for: background, key: "group-background:\(groupId)",
        animated: animated && (!previewingGroupBackground || rowMotionDurationMilliseconds != nil),
        durationMilliseconds: rowDuration, configuration: transitionMotion,
        preserveActiveAnimation: !previewingGroupBackground
      )
      let surfaceVisible =
        previewingGroupBackground
        ? surface.groupId == previewGroupId
        : surface.active
      motionCoordinator.setOpacityEased(
        surfaceVisible ? 1 : 0,
        for: background,
        key: "group-background-opacity:\(groupId)",
        animated: animated && !previewingGroupBackground,
        durationMilliseconds: rowDuration, configuration: transitionMotion,
        preserveActiveAnimation: !previewingGroupBackground
      )
    }

    let staleGroupIDs = groupBackgroundViews.keys.filter { !visibleGroupIDs.contains($0) }
    for groupId in staleGroupIDs {
      guard let background = groupBackgroundViews[groupId] else { continue }
      if groupBackgroundExits[groupId] != nil && !motion.reducedMotion && background.window != nil { continue }
      let token = UUID()
      groupBackgroundExits[groupId] = token
      motionCoordinator.setOpacityEased(0, for: background, key: "group-background-opacity:\(groupId)",
        animated: animated && !previewingGroupBackground, durationMilliseconds: rowDuration,
        configuration: transitionMotion) { [weak self, weak background] in
          guard let self, let background, self.groupBackgroundExits[groupId] == token,
            self.groupBackgroundViews[groupId] === background else { return }
          background.removeFromSuperview()
          self.groupBackgroundViews.removeValue(forKey: groupId)
          self.groupBackgroundExits.removeValue(forKey: groupId)
          self.motionCoordinator.remove(key: "group-background:\(groupId)")
          self.motionCoordinator.remove(key: "group-background-opacity:\(groupId)")
        }
    }

    var freshRowIDs = Set<String>()
    for item in nextItems {
      let row = rowViews[item.id] ?? RadiusNativeTabRowView(item: item, groupFaviconRasterizer: groupFaviconRasterizer)
      let targetSuperview: NSView = pinnedIDs.contains(item.id) ? sidebarPageView : tabDocumentView
      if rowViews[item.id] == nil {
        freshRowIDs.insert(item.id)
        rowViews[item.id] = row
        row.onInput = { [weak self] event in self?.performanceTrace.recordInput(event) }
        row.onActivate = { [weak self] in self?.activate($0) }
        row.onActivateOnPress = { [weak self] in self?.activateOnPress($0) }
        row.onClose = { [weak self] in self?.close($0) }
        row.onCommand = { [weak self] item, command in self?.runCommand(item, command: command) }
        row.onProjectMenu = { [weak self] sectionId, button in self?.openProjectMenu(sectionId: sectionId, button: button) }
        row.onContextMenu = { [weak self] item, view, point in
          self?.showContextMenu(item: item, view: view, point: point)
        }
        row.onHover = { [weak self] item, view, hovered in
          self?.updateHover(item: item, view: view, hovered: hovered)
        }
        row.onPointerHoverChanged = { [weak self] in self?.reconcileTabPointerHover() }
        row.onSelectionGeometryChanged = { [weak self, weak row] in
          guard let self, let row else { return }
          if self.selectionRow === row { self.refreshSelectionGlideGeometry() }
          if self.selectedTabRevealRow === row { self.refreshSelectedTabIndicator() }
        }
        row.onActivateSplitSegment = { [weak self] in self?.activateSplitSegment($0) }
        // Dismiss the preview at press without emitting selection: the same
        // press can still turn into a pane drag, which preserves current focus.
        row.onPressSplitSegment = { [weak self] in self?.dismissTabHoverForInteraction() }
        row.onCloseSplitSegment = { [weak self] in self?.closeSplitSegment($0) }
        row.onSplitSegmentCommand = { [weak self] segment, command in
          self?.runSplitSegmentCommand(segment, command: command)
        }
        row.onHoverSplitSegment = { [weak self, weak row] segment, _, hovered in
          guard let row else { return }
          // Keep the pane action target, but align its preview to the whole slot.
          self?.updateHover(tabId: segment.tabId, view: row, hovered: hovered)
        }
        row.onContextMenuSplitSegment = { [weak self] segment, view, point in
          self?.showContextMenu(tabId: segment.tabId, view: view, point: point)
        }
        row.onBeginSplitSegmentDrag = { [weak self] item, segment, view, point in
          self?.beginSplitSegmentDrag(item: item, segment: segment, view: view, point: point)
        }
        row.onSplitSegmentDrag = { [weak self] item, segment, view, point in
          self?.continueSplitSegmentDrag(item: item, segment: segment, view: view, point: point)
        }
        row.onEndSplitSegmentDrag = { [weak self] item, segment, view, point in
          self?.endSplitSegmentDrag(item: item, segment: segment, view: view, point: point)
        }
        row.onBeginDrag = { [weak self] item, point in self?.beginDrag(item, point: point) }
        row.onDrag = { [weak self] item, point in self?.continueDrag(item, point: point) }
        row.onEndDrag = { [weak self] item, point in self?.endDrag(item, point: point) }
        row.onCancelDrag = { [weak self] in self?.cancelActiveTabDrag() }
      }
      if row.superview !== targetSuperview {
        let presentedFrame = row.superview == nil ? item.frame : row.convert(row.bounds, to: targetSuperview)
        row.removeFromSuperview()
        targetSuperview.addSubview(row)
        row.frame = presentedFrame
      }
      row.dragPreviewOwnsSelection = previewOwnsSelection && !rowKeepsSelectionDuringDrag(item)
      row.projectMenuSectionID = item.kind == .groupHeader
        ? item.groupId.flatMap { projectMenuSectionIDs[$0] } : nil
      let stack = splitFaviconPresentation(for: item, enabled: renderState.stackSplitTabFavicons) {
        tabsById[$0]
      }
      row.applyPresentation(
        item: item,
        tab: stack.frontTab ?? item.tabIds.lazy.compactMap { tabsById[$0] }.first,
        group: item.groupId.flatMap { groupsById[$0] },
        accentColor: accent,
        dark: renderState.dark,
        metrics: metrics,
        visualStyle: style.appearance,
        motion: self.motion,
        selectionManagedExternally: sharedSelection && (item.kind == .tab || item.kind == .pinnedTab),
        splitFaviconSources: stack.sources
      )
      // Rows crossing the Projects/Tabs boundary travel above its divider and
      // section labels. Only a group header is itself the lifted drag owner; a
      // dragged tab is shown by a separate replica, and its list row must stay
      // above the shared selection glass or the glass covers its title on drop.
      if draggedItemID != item.id || item.kind != .groupHeader {
        row.layer?.zPosition = item.kind == .tab || item.kind == .pinnedTab ? 1 : 0.75
      }
      row.setTabDragState(active: draggedItemID != nil,
        sourceGroupID: dragSourceItem?.kind == .groupHeader ? nil : dragSourceItem?.groupId)
    }

    let nextChromeIDs = Set(scene.chromeItems.map(\.id))
    let previousChrome = Dictionary(uniqueKeysWithValues: (previousScene?.chromeItems ?? []).map { ($0.id, $0.frame) })
    var chromePlan: [RadiusTabMotionInstruction] = []
    var freshChromeIDs = Set<String>()
    for item in scene.chromeItems {
      let view = chromeViews[item.id] ?? RadiusNativeSidebarChromeRowView(item: item)
      if chromeViews[item.id] == nil {
        freshChromeIDs.insert(item.id)
        chromeViews[item.id] = view
        tabDocumentView.addSubview(view)
        view.onPrimary = { [weak self] in self?.activateChrome($0) }
        view.onSecondary = { [weak self] in self?.runChromeSecondary($0) }
      }
      view.item = item
      view.setSpaceInputEnabled(sidebarPageView.acceptsSpaceInput)
      view.addingProject = item.kind == .projectsEmpty && isCommandPending(.addProject)
      view.dark = renderState.dark
      view.visualStyle = style.appearance
      view.layer?.zPosition = 0.75
      view.paletteActive = item.kind == .newTab
        && omniboxEditorView.commandPalette && omniboxEditorView.isSessionActive
      view.reducedMotion = reducedMotion
      if let before = previousChrome[item.id] {
        chromePlan.append(before == item.frame ? .hold(id: "chrome-row:\(item.id)", frame: item.frame)
          : .move(id: "chrome-row:\(item.id)", from: before, to: item.frame))
      } else {
        chromePlan.append(.insert(id: "chrome-row:\(item.id)",
          from: rowMotionDurationMilliseconds == nil ? item.frame : item.frame.offsetBy(dx: 0, dy: 12),
          to: item.frame))
      }
    }
    for (id, view) in chromeViews where !nextChromeIDs.contains(id) {
      chromePlan.append(.remove(id: "chrome-row:\(id)", from: view.frame, to: view.frame.offsetBy(dx: 0, dy: -12)))
    }
    chromeTransitions.apply(chromePlan,
      rows: Dictionary(uniqueKeysWithValues: chromeViews.map { ("chrome-row:\($0.key)", $0.value) }),
      nextIDs: Set(nextChromeIDs.map { "chrome-row:\($0)" }),
      freshIDs: Set(freshChromeIDs.map { "chrome-row:\($0)" }), draggedID: nil, animated: animated,
      durationMilliseconds: rowMotionDurationMilliseconds, groupTransition: groupTransition,
      configuration: transitionMotion) { [weak self] id, view in
        let chromeID = String(id.dropFirst("chrome-row:".count))
        guard let self, self.chromeViews[chromeID] === view else { return }
        view.removeFromSuperview()
        self.chromeViews.removeValue(forKey: chromeID)
        self.motionCoordinator.remove(key: id)
        self.motionCoordinator.remove(key: "opacity:\(id)")
      }

    rowTransitions.apply(
      motionPlan, rows: rowViews, nextIDs: nextIDs, freshIDs: freshRowIDs,
      draggedID: draggedItemID, animated: animated,
      adoptedFrames: adoptedFrames,
      durationMilliseconds: rowMotionDurationMilliseconds,
      groupTransition: groupTransition,
      configuration: transitionMotion
    ) { [weak self] id, row in
      guard let self, self.rowViews[id] === row else { return }
      row.removeFromSuperview()
      self.rowViews.removeValue(forKey: id)
      self.motionCoordinator.remove(key: id)
      self.motionCoordinator.remove(key: "opacity:\(id)")
    }

    // Match AppKit's actual subview/hit order to the compositor order, including
    // offscreen drawing. A newly inserted section must not paint over a tab.
    if groupTransition || !freshRowIDs.isEmpty || !freshChromeIDs.isEmpty {
      tabDocumentView.sortSubviews({ first, second, _ in
        let a = first.layer?.zPosition ?? 0, b = second.layer?.zPosition ?? 0
        return a == b ? .orderedSame : a < b ? .orderedAscending : .orderedDescending
      }, context: nil)
    }

    // Reconciliation can replace a normal row with a pinned/split/group row
    // during landing. The floating replica retains visual ownership until
    // main acknowledges the completed return animation.
    if let landing = dragLanding {
      hideDragLandingRows(for: landing.ghost)
    }
    for source in finishingTearOutSources.values where source.claimed {
      for row in rowViews.values where row.item.tabIds.contains(source.tabID) && draggedItemID != row.item.id {
        motionCoordinator.remove(key: "opacity:\(row.item.id)")
        let ownsWholeRow = Set(row.item.tabIds).isSubset(of: Set(source.ghost.item.tabIds))
        row.setDragSourcePresentation(hiddenSegmentID: !ownsWholeRow && row.item.segments.count > 1
          ? row.item.segments.first(where: { $0.tabId == source.tabID })?.id : nil)
      }
    }

    presentationItems = nextItems
    let documentFrame = CGRect(
      x: 0,
      y: 0,
      width: sidebarView.bounds.width,
      height: scene.scrollContentHeight
    )
    // Shrinking a scrolled document clamps NSClipView's origin immediately.
    // Ease the document extent with the rows so a close at the bottom cannot
    // jump down a row and then animate back up to the same on-screen position.
    let shrinkingDocument = documentFrame.height < tabDocumentView.frame.height
    motionCoordinator.setFrameEased(documentFrame, for: tabDocumentView,
      key: "sidebar:scroll-document",
      animated: animated && shrinkingDocument && previousScene != nil
        && rowMotionDurationMilliseconds == nil && draggedItemID == nil
        && documentFrame.width == tabDocumentView.frame.width,
      durationMilliseconds: rowDuration, configuration: transitionMotion,
      preserveActiveAnimation: rowMotionDurationMilliseconds == nil && draggedItemID == nil)
    if groupDisclosure {
      beginDisclosureClip()
    } else if motion.reducedMotion || groupTransition || draggedItemID != nil || rowMotionDurationMilliseconds != nil {
      // Drags and other structural moves own row geometry; never clip them.
      endDisclosureClip()
    }
    refreshDisclosureClip()
    let accessibilityStart = performanceTrace.beginSpan()
    defer { performanceTrace.finishSpan(.rowAccessibility, startedAt: accessibilityStart, nativeRevision: state.nativeRevision) }
    let accessibilityKey = RadiusNativeSidebarAccessibilityKey(scene: scene,
      rowIdentity: { rowViews[$0].map(ObjectIdentifier.init) },
      chromeIdentity: { chromeViews[$0].map(ObjectIdentifier.init) })
    let accessibilityStructureChanged = sidebarAccessibilityKey != accessibilityKey
    if accessibilityStructureChanged {
      sidebarAccessibilityKey = accessibilityKey
      debugAccessibilityStructureUpdateCount += 1
      tabDocumentView.setAccessibilityElement(true)
      tabDocumentView.setAccessibilityRole(.list)
      tabDocumentView.setAccessibilityLabel("Open tabs")
      tabDocumentView.setAccessibilityIdentifier("radius.native-shell.tab-list")
      for row in nextItems.compactMap({ rowViews[$0.id] }) {
        row.setAccessibilityParent(tabDocumentView)
      }
      // Use committed scene order, not animated/scrolled view positions. Pins
      // precede the document, whose section controls and rows interleave.
      let documentChildren: [(view: NSView, y: CGFloat)] =
        [(projectsHeaderView, 0)]
        + scene.chromeItems.compactMap { item in chromeViews[item.id].map { ($0, item.frame.minY) } }
        + scene.rows.compactMap { item in rowViews[item.id].map { ($0, item.frame.minY) } }
      tabDocumentView.setAccessibilityChildren(
        scene.pinnedRows.compactMap { rowViews[$0.id] }
          + documentChildren.sorted { $0.y < $1.y }.map(\.view))
    }
    let selectedChildren: [NSView] = state.activeTabId.flatMap { activeTabId in
      nextItems.lazy.compactMap { item -> NSView? in
        guard item.tabIds.contains(activeTabId), let row = self.rowViews[item.id] else { return nil }
        return row.contextMenuSourceView(forTabId: activeTabId)
      }.first
    }.map { [$0] } ?? []
    if accessibilityStructureChanged || accessibilitySelectedChild !== selectedChildren.first {
      accessibilitySelectedChild = selectedChildren.first
      tabDocumentView.setAccessibilitySelectedChildren(selectedChildren)
      NSAccessibility.post(element: tabDocumentView, notification: .selectedChildrenChanged)
    }
    if state.activeTabId != lastScrolledActiveTabId,
      let activeRow = scene.rows.first(where: {
        ($0.kind == .tab || $0.kind == .pinnedTab) && $0.tabIds.contains(state.activeTabId ?? -1)
      })
    {
      let requestedTabId = state.activeTabId
      let sourceRevision = state.nativeRevision
      let sourceLayoutRevision = state.nativeLayoutRevision
      let revealStart = performanceTrace.beginSpan()
      let visibleBefore = performanceTrace.enabled ? tabDocumentView.visibleRect : nil
      let previousRevealedTabId = lastScrolledActiveTabId
      let requestedRect = activeRow.frame.insetBy(dx: 0, dy: -4)
      // A visible successor does not need another four points of reveal
      // padding. At the top edge that would nudge every row before its reflow.
      let returned = tabDocumentView.visibleRect.contains(activeRow.frame)
        ? false : tabDocumentView.scrollToVisible(requestedRect)
      lastScrolledActiveTabId = state.activeTabId
      if let visibleBefore {
        performanceTrace.recordTabReveal(
          startedAt: revealStart,
          nativeRevision: sourceRevision,
          nativeLayoutRevision: sourceLayoutRevision,
          details: .init(
            decision: .minimumRevealRequested, activeTabId: requestedTabId,
            previousRevealedTabId: previousRevealedTabId,
            rowReconciliationAnimated: animated,
            request: .init(
              rowFrame: activeRow.frame, requestedRect: requestedRect,
              visibleRectBefore: visibleBefore, visibleRectAfter: tabDocumentView.visibleRect,
              scrollToVisibleReturned: returned,
              activeTabIdAfterRequest: state.activeTabId,
              lastRevealedTabIdAfterRequest: lastScrolledActiveTabId,
              nativeRevisionAfterRequest: state.nativeRevision,
              nativeLayoutRevisionAfterRequest: state.nativeLayoutRevision
            )
          )
        )
      }
    } else {
      performanceTrace.recordTabReveal(
        nativeRevision: state.nativeRevision,
        nativeLayoutRevision: state.nativeLayoutRevision,
        details: .init(
          decision: state.activeTabId == lastScrolledActiveTabId ? .unchangedPrimary
            : state.activeTabId == nil ? .noPrimary : .noNormalRow,
          activeTabId: state.activeTabId, previousRevealedTabId: lastScrolledActiveTabId,
          rowReconciliationAnimated: animated, request: nil
        )
      )
    }
    updateSelectionPresentation(enabled: sharedSelection, dark: renderState.dark, animated: animated)
    // Resolve once per reconciliation. Scroll notifications only inspect this
    // row's live frame, independent of the number of tabs in the sidebar.
    selectedTabRevealRow = scene.rows.first {
      $0.kind == .tab && $0.tabIds.contains(state.activeTabId ?? -1)
    }.flatMap { rowViews[$0.id] }
    if let tab = state.tabs.first(where: { $0.tabId == state.activeTabId }) {
      selectedTabIndicator.updateContent(title: tab.title, favicon: tab.favicons.first,
        dark: state.dark, appearance: style.appearance, reducedMotion: reducedMotion)
    }
    if accessibilityStructureChanged {
      NSAccessibility.post(element: rootView, notification: .layoutChanged)
    }
    reconcileTabPointerHover()
  }

  private var dragPreviewOwnsSidebarSelection: Bool {
    dragCoordinator.ownsSidebarSelection || sidebarPreviewSession.isCommittingPane || groupDragOverlayView != nil
  }

  private func updateSelectionPresentation(enabled: Bool, dark: Bool, animated: Bool) {
    for row in rowViews.values where row.item.kind == .tab || row.item.kind == .pinnedTab {
      row.selectionManagedExternally = enabled
    }
    if enabled,
      let active = presentationItems.first(where: { $0.active && ($0.kind == .tab || $0.kind == .pinnedTab) }),
      let row = rowViews[active.id] {
      selectionRow = row
      row.layoutSubtreeIfNeeded()
      selectionGlide.select(id: active.id, frame: row.selectionFrame(in: sidebarPageView),
        pinned: active.kind == .pinnedTab,
        cornerRadius: CGFloat(active.kind == .pinnedTab ? metrics.pinnedTileCornerRadius : metrics.rowCornerRadius),
        dark: dark, appearance: style.appearance, animated: animated, reducedMotion: reducedMotion)
    } else {
      selectionRow = nil
      selectionGlide.clear()
    }
  }

  private func refreshSelectionGlideGeometry() {
    guard !reconcilingSelectionGeometry, let row = selectionRow, row.superview != nil else { return }
    selectionGlide.track(frame: row.selectionFrame(in: sidebarPageView))
  }

  private func refreshSelectedTabIndicator() {
    guard !reconcilingSelectionGeometry else { return }
    if !sidebarPresented || !isSpacePresented || spaceCreationActive || draggedItemID != nil {
      selectedTabRevealScroll.cancel()
    }
    let viewport = tabScrollView.convert(tabScrollView.bounds, to: sidebarPageView)
    let size = RadiusNativeSelectedTabIndicator.size
    let direction: RadiusNativeSelectedTabDirection?
    if isAttached, sidebarPresented, !spaceCreationActive, draggedItemID == nil, !dragCoordinator.ownsSidebarSelection,
      viewport.height >= size.height + 16, let row = selectedTabRevealRow,
      row.superview === tabDocumentView, !row.isHidden,
      row.item.tabIds.contains(state.activeTabId ?? -1) {
      direction = .resolve(row: row.frame, viewport: tabDocumentView.visibleRect)
    } else {
      direction = nil
    }
    // Keep a disappearing pill at its last edge throughout the exit animation.
    if let direction {
      selectedTabIndicator.frame = CGRect(x: (CGFloat(metrics.sidebarWidth) - size.width) / 2,
        y: direction == .up ? viewport.minY + 8 : viewport.maxY - size.height - 8,
        width: size.width, height: size.height)
    }
    selectedTabIndicator.present(direction, reducedMotion: reducedMotion)
  }

  private func revealSelectedTab() {
    guard let row = selectedTabRevealRow, row.superview === tabDocumentView,
      row.item.tabIds.contains(state.activeTabId ?? -1) else { return }
    selectedTabRevealScroll.reveal(row, in: tabScrollView, reducedMotion: reducedMotion)
    refreshSelectedTabIndicator()
  }

  private func refreshSelectionFillOcclusion() {
    var next: [RadiusNativeTabRowView] = []
    if selectionGlide.selectedID != nil {
      for case let row? in [selectionRow, pointerHoveredRow]
        where row.selectionManagedExternally && !next.contains(where: { $0 === row }) {
        next.append(row)
      }
    }
    for row in selectionOccludedRows where !next.contains(where: { $0 === row }) {
      row.excludeSelectionFill(under: nil)
    }
    for row in next {
      row.excludeSelectionFill(under: row.item.kind == .pinnedTab
        ? selectionGlide.pinnedSurface : selectionGlide.documentSurface,
        cornerRadius: selectionGlide.cornerRadius)
    }
    selectionOccludedRows = next
  }

  private func clearTabPointerHover() {
    let previous = pointerHoveredRow
    pointerHoveredRow = nil
    previous?.reconcilePointerHover(at: nil)
    refreshSelectionFillOcclusion()
  }

  private func reconcileSidebarChromePointerHover(at point: NSPoint) {
    guard isAttached, isSpacePresented, let window = parentWindow else { return }
    RadiusNativeSidebarPointer.reconcile(in: window, at: point)
  }

  private func reconcileTabPointerHover() {
    guard isAttached, isSpacePresented, sidebarPageView.acceptsSpaceInput, applicationIsActive(), !state.contentFullscreen,
      !sidebarCollapsed || floatingSidebarPresented,
      draggedItemID == nil, !dragCoordinator.ownsSidebarSelection, let window = parentWindow,
      window.isKeyWindow, let container = window.contentView else {
      clearTabPointerHover()
      return
    }
    let point = window.mouseLocationOutsideOfEventStream
    var hit = container.hitTest(container.convert(point, from: nil))
    while let view = hit, !(view is RadiusNativeTabRowView) { hit = view.superview }
    let row = (hit as? RadiusNativeTabRowView).flatMap { row -> RadiusNativeTabRowView? in
      guard rowViews[row.item.id] === row, row.hitTestingEnabled,
        row.item.kind == .tab || row.item.kind == .pinnedTab || row.item.kind == .groupHeader,
        !row.isHiddenOrHasHiddenAncestor, row.alphaValue > 0.01,
        row.visiblePointerHitRect.contains(row.convert(point, from: nil))
      else { return nil }
      return row
    }
    if pointerHoveredRow !== row {
      clearTabPointerHover()
      pointerHoveredRow = row
    }
    row?.reconcilePointerHover(at: point)
    refreshSelectionFillOcclusion()
  }

  private func activate(_ item: RadiusTabPresentationItem) {
    if item.kind == .groupHeader, let groupId = item.groupId {
      emit(.groupCommand(groupId: groupId, command: .toggleCollapsed))
      return
    }
    guard let tabId = preferredTabId(for: item) else { return }
    emit(.activateTab(tabId: tabId))
  }

  /// Mouse-down selects the tab and remembers which tab it displaced.
  private func activateOnPress(_ item: RadiusTabPresentationItem) {
    guard let tabId = preferredTabId(for: item) else { return }
    if let previous = state.activeTabId, !item.tabIds.contains(previous) {
      pressPriorActiveTabId = previous
    } else {
      pressPriorActiveTabId = nil
    }
    emit(.activateTab(tabId: tabId))
  }

  /// Dragging a just-pressed tab out of the sidebar hands the page back to
  /// the tab that was selected before the press, every time. The dragged row
  /// keeps a lighter emphasis from then on; re-entry does not re-select it.
  private func restorePriorTabIfLeavingSidebar(_ destination: RadiusNativeDragSession.Destination) {
    guard !destination.isSidebar, !dragRestoredPriorTab, let prior = dragPriorActiveTabId,
      dragPresentation?.draggedTabIds.contains(prior) != true,
      state.tabs.contains(where: { $0.tabId == prior }) else { return }
    dragRestoredPriorTab = true
    dragGhostView?.secondaryDragEmphasis = true
    let renderedRevision = state.revision
    dragRestoreProgress = .requested(commandId: emit(.activateTab(tabId: prior)),
      renderedRevision: renderedRevision)
  }

  private var dragRestoreIsPending: Bool {
    dragRestoredPriorTab && dragRestoreProgress != .settled && dragRestoreProgress != .idle
  }

  /// The restore has settled only when a state rendered after the request
  /// shows the previous tab active. An acknowledgement alone is not enough:
  /// it can precede that state, and it may carry no revision at all. When it
  /// does carry one, that native revision must be rendered as well.
  private func observeDragRestore() {
    let renderedRevision: Int, acceptedNativeRevision: Int?
    switch dragRestoreProgress {
    case .idle, .settled: return
    case .requested(_, let rendered): (renderedRevision, acceptedNativeRevision) = (rendered, nil)
    case .accepted(let native, let rendered): (renderedRevision, acceptedNativeRevision) = (rendered, native)
    }
    guard state.revision != renderedRevision, state.activeTabId == dragPriorActiveTabId,
      acceptedNativeRevision.map({ state.nativeRevision >= $0 }) ?? true else { return }
    dragRestoreProgress = .settled
  }

  private func acknowledgeDragRestore(_ result: RadiusNativeShellCommandResult) {
    guard case .requested(let commandId, let renderedRevision) = dragRestoreProgress,
      commandId == result.commandId else { return }
    if result.status == .accepted {
      dragRestoreProgress = .accepted(nativeRevision: result.acceptedRevision,
        renderedRevision: renderedRevision)
      observeDragRestore()
      completePendingSidebarPaneReleaseIfRestored()
    } else {
      // Without the previous tab there is no page to place the tab beside.
      dragRestoreProgress = .idle
      if pendingSidebarPaneRelease != nil { pendingSidebarPaneRelease = nil; cancelActiveTabDrag() }
    }
  }

  private func completePendingSidebarPaneReleaseIfRestored() {
    guard !dragRestoreIsPending, let pending = pendingSidebarPaneRelease,
      sidebarDragSession?.id == pending.sessionID else { return }
    pendingSidebarPaneRelease = nil
    endDrag(pending.item, point: pending.point)
  }

  /// A row keeps its own selection during a sidebar drag only when it is the
  /// restored previous tab; every other row yields emphasis to the replica.
  private func rowKeepsSelectionDuringDrag(_ item: RadiusTabPresentationItem) -> Bool {
    guard dragRestoredPriorTab, let prior = dragPriorActiveTabId else { return false }
    return item.active && item.tabIds.contains(prior)
      && (item.kind == .tab || item.kind == .pinnedTab)
  }

  private func close(_ item: RadiusTabPresentationItem) {
    guard let tabId = preferredTabId(for: item) else { return }
    emit(.closeTab(tabId: tabId))
  }

  private func activateSplitSegment(_ segment: RadiusTabSegmentPresentation) {
    emit(.focusSplitCell(tabId: segment.tabId, cellId: segment.id))
  }

  private func closeSplitSegment(_ segment: RadiusTabSegmentPresentation) {
    emit(.closeTab(tabId: segment.tabId))
  }

  private func updateHover(
    item: RadiusTabPresentationItem,
    view: NSView,
    hovered: Bool
  ) {
    guard item.kind == .tab || item.kind == .pinnedTab,
      let tabId = preferredTabId(for: item)
    else { return }
    updateHover(tabId: tabId, view: view, hovered: hovered)
  }

  private func updateHover(tabId: Int, view: NSView, hovered: Bool) {
    if hovered && canPresentTabHoverCard {
      emit(.hoverTab(tabId: tabId, anchorRect: view.convert(view.bounds, to: rootView)))
    } else {
      emit(.leaveTab(tabId: tabId))
    }
  }

  private func showContextMenu(
    item: RadiusTabPresentationItem,
    view: NSView,
    point: NSPoint
  ) {
    let anchorRect = view.convert(view.bounds, to: rootView)
    let rootPoint = view.convert(point, to: rootView)
    if item.kind == .groupHeader, let groupId = item.groupId {
      emit(
        .openGroupContextMenu(
          groupId: groupId,
          anchorRect: anchorRect,
          point: rootPoint
        ))
      return
    }
    guard let tabId = preferredTabId(for: item) else { return }
    emit(
      .openTabContextMenu(
        tabId: tabId,
        groupId: item.groupId,
        anchorRect: anchorRect,
        point: rootPoint
      ))
  }

  private func showContextMenu(tabId: Int, view: NSView, point: NSPoint) {
    let groupId = state.tabGroups.first(where: { $0.tabIds.contains(tabId) })?.id
    emit(
      .openTabContextMenu(
        tabId: tabId,
        groupId: groupId,
        anchorRect: view.convert(view.bounds, to: rootView),
        point: view.convert(point, to: rootView)
      ))
  }

  private func runSplitSegmentCommand(
    _ segment: RadiusTabSegmentPresentation,
    command: String
  ) {
    guard let command = RadiusNativeTabCommand(rawValue: command) else { return }
    if command == .renameTab {
      presentRenameTab(tabId: segment.tabId)
    } else {
      emit(.tabCommand(tabId: segment.tabId, command: command))
    }
  }

  private func runCommand(_ item: RadiusTabPresentationItem, command: String) {
    if item.kind == .groupHeader, let groupId = item.groupId {
      guard let command = RadiusNativeGroupCommand(rawValue: command) else { return }
      if command == .renameGroup {
        presentRenameGroup(groupId: groupId)
      } else {
        emit(.groupCommand(groupId: groupId, command: command))
      }
    } else if let tabId = preferredTabId(for: item) {
      guard let command = RadiusNativeTabCommand(rawValue: command) else { return }
      if command == .renameTab {
        presentRenameTab(tabId: tabId)
      } else {
        emit(.tabCommand(tabId: tabId, command: command))
      }
    }
  }

  // MARK: Folder drawer clip

  private func beginDisclosureClip() {
    disclosureClipActive = true
    motionCoordinator.afterRowClockAdvance = { [weak self] in self?.advanceDisclosureClip() }
  }

  private func advanceDisclosureClip() {
    guard disclosureClipActive else { return }
    if motionCoordinator.hasActiveRowMotion { refreshDisclosureClip() } else { endDisclosureClip() }
  }

  private func endDisclosureClip() {
    guard disclosureClipActive || disclosureClip.isClipping else { return }
    disclosureClipActive = false
    motionCoordinator.afterRowClockAdvance = nil
    disclosureClip.clear()
  }

  private func refreshDisclosureClip() {
    guard disclosureClipActive else { return }
    var rowsByGroup: [String: [RadiusNativeTabRowView]] = [:]
    for row in rowViews.values {
      if let groupId = row.item.groupId { rowsByGroup[groupId, default: []].append(row) }
    }
    disclosureClip.update(groupBackgroundViews.map { groupId, surface in
      let rows = rowsByGroup[groupId] ?? []
      let anchor = rows.first {
        $0.item.kind == .tab && $0.item.active && !rowTransitions.isRemoving($0, id: $0.item.id)
      }
      return .init(surface: surface, header: rows.first { $0.item.kind == .groupHeader }, anchor: anchor,
        members: rows.filter { $0.item.kind != .groupHeader && $0 !== anchor }.map {
          .init(row: $0, companions: $0.detachedBackgroundView.map { [$0] } ?? [])
        })
    })
  }

  private func openProjectMenu(sectionId: String, button: NSView) {
    let anchor = button.convert(button.bounds, to: rootView)
    emit(.openSectionContextMenu(sectionId: sectionId, collapsed: false,
      anchorRect: anchor, point: CGPoint(x: anchor.minX, y: anchor.maxY)))
  }

  private func activateChrome(_ item: RadiusSidebarChromeItem) {
    switch item.kind {
    case .newTab:
      emit(.newTab)
    case .projectsEmpty:
      emit(.addProject)
    case .projectsBoundary, .tabsHeader:
      break
    }
  }

  private func runChromeSecondary(_ item: RadiusSidebarChromeItem) {
    switch item.kind {
    case .tabsHeader:
      emit(.clearTabs)
    case .projectsEmpty, .projectsBoundary, .newTab:
      break
    }
  }

  private func splitFaviconPresentation(
    for item: RadiusTabPresentationItem, state: RadiusNativeBrowserShellState
  ) -> (sources: [String?], frontTab: RadiusNativeTab?) {
    splitFaviconPresentation(for: item, enabled: state.stackSplitTabFavicons) { id in
      state.tabs.first(where: { $0.tabId == id })
    }
  }

  private func splitFaviconPresentation(
    for item: RadiusTabPresentationItem, enabled: Bool, tab: (Int) -> RadiusNativeTab?
  ) -> (sources: [String?], frontTab: RadiusNativeTab?) {
    guard enabled, item.tabIds.count > 1,
      item.kind == .tab || item.kind == .pinnedTab else { return ([], nil) }
    let panes = hoverCardSelection.stackedTabIDs(in: item.tabIds).map(tab)
    return (panes.map { $0?.favicons.first }, panes.first ?? nil)
  }

  private func preferredTabId(for item: RadiusTabPresentationItem) -> Int? {
    if let activeTabId = state.activeTabId, item.tabIds.contains(activeTabId) {
      return activeTabId
    }
    if state.stackSplitTabFavicons && item.tabIds.count > 1,
      let recentTabId = hoverCardSelection.lastActive(in: item.tabIds) {
      return recentTabId
    }
    return item.tabIds.first
  }

  private func preferredDragTabId(for item: RadiusTabPresentationItem) -> Int? {
    if let primary = dragPresentation?.primaryTabID, item.tabIds.contains(primary) { return primary }
    return preferredTabId(for: item)
  }

  @discardableResult
  func presentRenameGroup(groupId: String, envelope: RadiusNativeShellIntentEnvelope? = nil) -> Bool {
    guard isAttached, isSpacePresented, renameSheetSession == nil,
      envelope?.isCurrent(in: state) != false,
      let group = state.tabGroups.first(where: { $0.id == groupId })
    else { return false }
    inlineRenameTitle?.finishRename(commit: true)
    return presentRenameSheet(.group(groupId: groupId, currentValue: group.name), envelope: envelope)
  }

  @discardableResult
  func presentRenameTab(tabId: Int, envelope: RadiusNativeShellIntentEnvelope? = nil) -> Bool {
    // Group headers also contain their member IDs, but have no tab title editor.
    guard isAttached, isSpacePresented, renameSheetSession == nil,
      envelope?.isCurrent(in: state) != false,
      let tab = state.tabs.first(where: { $0.tabId == tabId }),
      let item = presentationItems.first(where: {
        ($0.kind == .tab || $0.kind == .pinnedTab) && $0.tabIds.contains(tabId)
      }),
      let row = rowViews[item.id], let title = row.inlineTitle(forTabId: tabId)
    else { return false }
    if inlineRenameTitle === title, inlineRenameTabId == tabId, title.isEditing { return true }
    inlineRenameTitle?.finishRename(commit: true)
    hoverCardSession?.dismiss()
    onNativeHoverInvalidated?()
    row.scrollToVisible(row.bounds)
    inlineRenameTitle = title
    inlineRenameTabId = tabId
    let shellId = state.shellId
    return title.beginRename(value: pendingTabRenames[tabId]?.value ?? tab.title) { [weak self, weak title] value in
      guard let self else { return }
      if self.inlineRenameTitle === title {
        self.inlineRenameTitle = nil
        self.inlineRenameTabId = nil
      }
      defer { self.scheduleCollapsedSidebarOverlayHide() }
      guard let value, self.isAttached, self.state.shellId == shellId,
        self.state.tabs.contains(where: { $0.tabId == tabId }) else {
        title?.pendingRenameValue = self.pendingTabRenames[tabId]?.value
        self.refreshPendingRenameTitles()
        return
      }
      // Keep the target stable, but use the latest revision after page/title
      // observations received during editing. The existing metadata command
      // remains the only committed-title authority.
      let envelope = self.currentIntentEnvelope()
      self.renameSequence += 1
      if self.pendingTabRenames[tabId] != nil || self.state.tabs.first(where: { $0.tabId == tabId })?.title != value {
        self.pendingTabRenames[tabId] = (envelope.commandId, value, self.renameSequence)
        self.hasPendingRenameTitles = true
      } else {
        // An unchanged submission may not cause another snapshot at all.
        title?.pendingRenameValue = nil
      }
      self.refreshPendingRenameTitles()
      self.emit(.tabCommand(tabId: tabId, command: .renameTab, value: value), envelope: envelope)
    }
  }

  private func refreshPendingRenameTitles() {
    guard hasPendingRenameTitles || !pendingTabRenames.isEmpty else { return }
    hasPendingRenameTitles = !pendingTabRenames.isEmpty
    for row in rowViews.values {
      // A pinned split has one title surface; show its most recent submission.
      if row.item.segments.count <= 1, let tabId = row.item.tabIds.first {
        row.inlineTitle(forTabId: tabId)?.pendingRenameValue = row.item.tabIds
          .compactMap { pendingTabRenames[$0] }.max { $0.sequence < $1.sequence }?.value
      } else {
        for segment in row.item.segments {
          row.inlineTitle(forTabId: segment.tabId)?.pendingRenameValue = pendingTabRenames[segment.tabId]?.value
        }
      }
    }
  }

  private func presentRenameSheet(_ target: RadiusNativeRenameTarget,
                                  envelope: RadiusNativeShellIntentEnvelope? = nil) -> Bool {
    guard let parentWindow else { return false }
    let openingEnvelope = envelope ?? currentIntentEnvelope()
    let session = RadiusNativeRenameSheetSession(
      target: target,
      commit: { [weak self] intent in self?.emit(intent, envelope: openingEnvelope) },
      finish: { [weak self] in self?.renameSheetSession = nil }
    )
    renameSheetSession = session
    guard session.present(on: parentWindow) else {
      renameSheetSession = nil
      return false
    }
    return true
  }

  private func beginSplitSegmentDrag(
    item: RadiusTabPresentationItem,
    segment: RadiusTabSegmentPresentation,
    view: NSView,
    point: NSPoint
  ) {
    // A split is one native collection. Keep every segment in the preview,
    // while retaining the pressed leaf as the stable command/capture identity.
    beginDrag(item, segment: segment, hoverTabId: segment.tabId, point: point)
  }

  private func continueSplitSegmentDrag(
    item: RadiusTabPresentationItem,
    segment: RadiusTabSegmentPresentation,
    view: NSView,
    point: NSPoint
  ) {
    guard draggedItemID == item.id else { return }
    continueDrag(item, point: point)
  }

  private func endSplitSegmentDrag(
    item: RadiusTabPresentationItem,
    segment: RadiusTabSegmentPresentation,
    view: NSView,
    point: NSPoint
  ) {
    guard draggedItemID == item.id else { return }
    endDrag(item, point: point)
  }

  private func beginDrag(
    _ item: RadiusTabPresentationItem,
    segment: RadiusTabSegmentPresentation? = nil,
    hoverTabId: Int? = nil,
    point: NSPoint
  ) {
    guard let row = rowViews[item.id], row.superview != nil else { return }
    // Retire the previous replica before this gesture takes visual ownership.
    // Its completion must never unhide this source or cancel this drag's clock.
    finishDragLanding()
    let presentation = RadiusTabDragPresentationBuilder.make(source: item, segment: segment)
    guard let session = dragCoordinator.begin(source: .sidebar, tabIDs: presentation.draggedTabIds) else { return }
    sidebarDragSession = session
    // Only a drag that grows out of the selecting press restores its previous
    // tab. Segment and header drags never recorded one for this gesture.
    dragPriorActiveTabId = segment == nil && (item.kind == .tab || item.kind == .pinnedTab)
      && item.segments.count <= 1 ? pressPriorActiveTabId : nil
    pressPriorActiveTabId = nil
    dragRestoredPriorTab = false
    dragRestoreProgress = .idle
    pendingSidebarPaneRelease = nil
    freezeSidebarPanePlacement(draggedTabIds: presentation.draggedTabIds)
    if performanceTrace.enabled {
      performanceTrace.recordCommand(.paneDragDestination, commandId: session.id,
        action: "sidebar-source capability=\(NativeBrowserClient.supportsPaneInsertion) count=\(presentation.draggedTabIds.count) geometry=\(sidebarPaneGeometry != nil)",
        nativeRevision: state.nativeRevision, nativeLayoutRevision: state.nativeLayoutRevision)
    }
    session.prepare(); _ = session.prepared()
    onNativeHoverInvalidated?()
    if let tabId = hoverTabId ?? preferredTabId(for: item) {
      emit(.leaveTab(tabId: tabId))
    }
    draggedItemID = item.id
    selectionRow = nil
    selectionGlide.clear()
    for row in rowViews.values {
      row.selectionManagedExternally = false
      row.dragPreviewOwnsSelection = true
    }
    clearTabPointerHover()
    for row in rowViews.values where row.item.kind == .groupHeader {
      row.setTabDragState(active: true, sourceGroupID: item.kind == .groupHeader ? nil : item.groupId)
    }
    dragSourceItem = item
    dragEventRow = item.kind == .groupHeader ? nil : row
    dragPresentation = presentation
    dragProjectionCache.reset()
    groupDragProjectionCache.reset()
    dragStartPoint = rootView.convert(point, from: nil)
    dragGhostStartFrame = row.convert(row.bounds, to: rootView)
    dragStartFrameInRoot = dragGhostStartFrame
    dragTargetIndex = presentationItems.firstIndex(where: { $0.id == item.id })
    dragAcceptedTabDrop = nil
    dragAcceptedGroupDrop = nil
    dragPlacementDecision = nil
    dragProjectedGhostRowID = nil
    dragAllowedCollapsedGroupIDs.removeAll()
    dragProjectedScene = nil
    dragProjectedState = nil
    dragProjectedPreviewGroupId = nil
    pendingTabProjection = nil
    dragGhostTargetFrame = nil
    dragProjectedFrames.removeAll()
    draggedGroupRootFrames.removeAll()
    draggedGroupSurfaceFrameInRoot = nil
    dragCanonicalItems = presentationItemsInRootCoordinates()
    dragHitTestItems = dragCanonicalItems
    dragDocumentItemIDs = Set(dragCanonicalItems.compactMap { candidate in
      rowViews[candidate.id]?.isDescendant(of: tabDocumentView) == true ? candidate.id : nil
    })
    dragDocumentOriginInRoot = tabDocumentView.convert(CGPoint.zero, to: rootView)
    lastDragWindowPoint = point
    dragCanonicalGroupSurfaceFrames = groupBackgroundViews.reduce(into: [:]) {
      result, entry in
      result[entry.key] = entry.value.convert(entry.value.bounds, to: rootView)
    }
    if item.kind == .groupHeader, let groupId = item.groupId {
      for candidate in presentationItems where candidate.groupId == groupId {
        if let candidateView = rowViews[candidate.id] {
          draggedGroupRootFrames[candidate.id] = candidateView.convert(
            candidateView.bounds,
            to: rootView
          )
        }
      }
      draggedGroupSurfaceFrameInRoot = groupBackgroundViews[groupId].map {
        $0.convert($0.bounds, to: rootView)
      }
      groupBackgroundViews[groupId]?.alphaValue = 1
      installGroupDragOverlay(groupId: groupId)
    }
    dragVelocityY = 0
    dragTearOutOperationId = nil
    dragTearOutSequence = 0
    dragTearOutTabId = nil
    let pointInRoot = rootView.convert(point, from: nil)
    lastDragPoint = pointInRoot
    lastDragTimestamp = CACurrentMediaTime()
    interactionMachine.begin(
      item: dragCanonicalItems.first(where: { $0.id == item.id }) ?? item,
      point: pointInRoot
    )
    if item.kind == .groupHeader {
      // Seed the original insertion slot so lifting in place stays silent,
      // while a first pointer sample that jumps over a neighbour still ticks.
      dragAcceptedGroupDrop = resolveGroupDrop(
        for: item, at: pointInRoot, acceptedTargetItemID: item.id)
      if let drop = dragAcceptedGroupDrop {
        _ = session.accept(.group(index: drop.index, pinned: drop.targetPinned, section: drop.targetSectionIndex))
      }
    } else {
      tabPlacementMachine.begin(
        source: dragCanonicalItems.first(where: { $0.id == item.id }) ?? item,
        draggedTabIds: presentation.draggedTabIds,
        state: state,
        point: pointInRoot
      )
      if let placement = tabPlacementMachine.placement { _ = session.accept(.tabStrip(placement)) }
    }
    motionCoordinator.stopFrame(key: item.id, at: row.frame)
    if item.kind == .groupHeader {
      row.setDraggingPresentation(true)
    } else {
      let ghost = RadiusNativeTabRowView(item: presentation.ghostItem, groupFaviconRasterizer: groupFaviconRasterizer)
      let tabsById = state.tabs.reduce(into: [Int: RadiusNativeTab]()) { result, tab in
        if result[tab.tabId] == nil { result[tab.tabId] = tab }
      }
      let group = item.groupId.flatMap { groupId in
        state.tabGroups.first(where: { $0.id == groupId })
      }
      configureDragGhost(ghost, item: presentation.ghostItem,
        tab: presentation.draggedTabIds.compactMap { tabsById[$0] }.first, group: group)
      ghost.frame = dragGhostStartFrame
      interactionRootView.addSubview(ghost, positioned: .above, relativeTo: nil)
      ghost.setDraggingPresentation(true)
      dragGhostView = ghost
      row.setDragSourcePresentation(hiddenSegmentID: presentation.hiddenSegmentID)
      // Prepare the compact split targets as soon as a drag starts. The source
      // row remains the visible owner until the pointer actually tears out.
      updateTabTearOutSession(commandSource: item, pointInWindow: point)
    }
  }

  private func continueDrag(
    _ item: RadiusTabPresentationItem, point: NSPoint, pointerMoved: Bool = true
  ) {
    guard draggedItemID == item.id else { return }
    guard dragEventRow?.window != nil || rowViews[item.id] != nil else { cancelActiveTabDrag(); return }
    guard !isUpdatingDragPresentation else { dragReevaluationPending = true; return }
    isUpdatingDragPresentation = true
    defer {
      isUpdatingDragPresentation = false
      if dragReevaluationPending {
        dragReevaluationPending = false
        DispatchQueue.main.async { [weak self] in self?.reevaluateDragAfterScroll() }
      }
    }
    _ = translateDragScrollGeometry()
    let traceStart = performanceTrace.beginSpan()
    defer { performanceTrace.finishSpan(.dragUpdate, startedAt: traceStart, nativeRevision: state.nativeRevision) }
    let sourceItem = dragSourceItem ?? item
    let pointInRoot = rootView.convert(point, from: nil)
    if pointerMoved {
      let timestamp = CACurrentMediaTime()
      let elapsed = timestamp - lastDragTimestamp
      if elapsed > 0 {
        dragVelocityY = (pointInRoot.y - lastDragPoint.y) / CGFloat(elapsed)
      }
      lastDragTimestamp = timestamp
      lastDragWindowPoint = point
      dragAutoscroll?.update(pointInWindow: point)
    }
    lastDragPoint = pointInRoot
    let deltaY = pointInRoot.y - dragStartPoint.y
    if sourceItem.kind == .groupHeader {
      groupDragOverlayView?.frame = groupDragOverlayStartFrame.offsetBy(dx: 0, dy: deltaY)
    } else {
      // Keep the attached row in its column. The unconstrained pointer frame
      // below belongs to hit testing, not to the visible sidebar preview.
      dragGhostView?.frame.origin.y = pixelAlignedGhost(y: dragGhostStartFrame.minY + deltaY)
    }
    // Every projection is computed from the drag-start scene translated only
    // by document scrolling. Pointer-attached ghosts remain in window space. Live
    // frames already contain sibling springs and must never feed back into hit
    // testing; doing so makes targets oscillate and can erase visible motion.
    let normalizedItems =
      dragHitTestItems.isEmpty
      ? (dragCanonicalItems.isEmpty ? presentationItemsInRootCoordinates() : dragCanonicalItems)
      : dragHitTestItems
    updateCollapsedGroupDwell(point: pointInRoot, items: normalizedItems, draggedItem: sourceItem)
    let acceptedTarget = interactionMachine.update(
      point: pointInRoot,
      items: normalizedItems
    )
    dragTargetIndex = acceptedTarget?.index
    if sourceItem.kind == .groupHeader,
      interactionMachine.phase == .reordering,
      let groupId = sourceItem.groupId,
      let drop = resolveGroupDrop(
        for: sourceItem,
        at: pointInRoot,
        acceptedTargetItemID: acceptedTarget?.itemID
      ),
      let projection = groupDragProjectionCache.project(
        state: presentationState,
        groupId: groupId,
        drop: drop,
        style: style
      )
    {
      dragAcceptedGroupDrop = drop
      applyGroupDragProjection(projection, sourceGroupId: groupId)
      // Compare insertion identity only: scrolling and layout updates can
      // change the target row's frame without moving the group to a new slot.
      if sidebarDragSession?.accept(.group(index: drop.index, pinned: drop.targetPinned,
        section: drop.targetSectionIndex)) == true {
        performTabReorderHaptic()
      }
      return
    }
    if sourceItem.kind != .groupHeader, interactionMachine.phase == .reordering,
      let presentation = dragPresentation
    {
      let commandSource =
        dragPresentation.map {
          RadiusTabDragPresentationBuilder.commandSource(presentation: $0, source: sourceItem)
        } ?? sourceItem
      let pointerGhostFrame = dragGhostStartFrame.offsetBy(
        dx: pointInRoot.x - dragStartPoint.x,
        dy: pointInRoot.y - dragStartPoint.y
      )
      let projectsHeaderTop =
        sidebarScene?.projectsHeaderTop
        ?? CGFloat(metrics.sidebarHeaderHeight + metrics.emptyPinnedSectionHeight)
      let boundaryMaxY =
        chromeViews["projects-tabs-boundary"]
        .map { $0.convert($0.bounds, to: rootView).maxY }
        ?? projectsHeaderTop
        + CGFloat(metrics.projectsHeaderHeight + metrics.projectsBoundaryHeight)
      guard
        let decision = tabPlacementMachine.update(
          point: pointInRoot,
          draggedFrame: pointerGhostFrame,
          state: state,
          items: normalizedItems,
          projectsHeaderTop: projectsHeaderTop,
          projectsBoundaryMaxY: boundaryMaxY,
          sidebarWidth: sidebarView.frame.width, sidebarOriginX: sidebarView.frame.minX,
          allowedCollapsedGroupIds: dragAllowedCollapsedGroupIDs
        )
      else { return }
      dragPlacementDecision = decision
      dragAcceptedTabDrop = decision.resolvedDrop(
        source: commandSource,
        state: state,
        items: dragCanonicalItems
      )
      let projection = dragProjectionCache.project(
        state: presentationState,
        presentation: presentation,
        source: sourceItem,
        decision: decision,
        style: style
      )
      applyTabDragProjection(
        projection,
        pointerGhostFrame: pointerGhostFrame,
        sourceItem: sourceItem
      )
      // Tick on an accepted insertion boundary, not every pointer sample or
      // spring frame. Tear-out/docking feedback belongs to the tear-out flow.
      let destination: RadiusNativeDragSession.Destination
      if RadiusNativePaneDragPresenter.isOutsideWindow(pointInRoot, bounds: rootView.bounds,
        previouslyOutside: sidebarDragSession?.destination == .outsideWindow) {
        destination = .outsideWindow
      } else if sidebarPresented && revealedSidebarFrame.contains(pointInRoot) {
        // A collapsed sidebar floats above the unchanged page viewport. The
        // visible drawer owns the gesture even though the page also contains
        // this point; never route an in-drawer reorder to pane insertion.
        destination = .tabStrip(decision.placement)
      } else if sidebarPaneGeometry?.bounds.contains(pointInRoot) == true || decision.placement == .tearout {
        let valid = sidebarPanePlacement?.state.nativeRevision == state.nativeRevision
          && sidebarPanePlacement?.state.nativeLayoutRevision == state.nativeLayoutRevision
          && sidebarPanePlacement?.bounds == sidebarPaneGeometry?.bounds
        destination = .paneInsertion(valid ? sidebarPanePlacement?.resolve(pointInRoot) : nil)
      } else { destination = .tabStrip(decision.placement) }
      let drop: RadiusNativeSidebarPaneDrop?
      if case .paneInsertion(let value) = destination { drop = value } else { drop = nil }
      if performanceTrace.enabled, sidebarDragSession?.destination != destination {
        performanceTrace.recordCommand(.paneDragDestination, commandId: sidebarDragSession?.id ?? "",
          action: "sidebar-destination \(destination) frozen=\(sidebarPanePlacement?.state.nativeRevision ?? -1)/\(sidebarPanePlacement?.state.nativeLayoutRevision ?? -1)",
          nativeRevision: state.nativeRevision, nativeLayoutRevision: state.nativeLayoutRevision)
      }
      let accent = NSColor.radiusHex(state.accentColor, fallback: .controlAccentColor)
      paneDragPresenter?.showSidebarSingleton(drop?.newTabSplit)
      sidebarPaneCue.show(drop?.newTabSplit == nil ? drop : nil, in: rootView, accent: accent)
      if sidebarDragSession?.accept(destination) == true {
        performTabReorderHaptic()
      }
      restorePriorTabIfLeavingSidebar(destination)
      // Publish after projection so a docked morph targets the current row
      // shape/position, including pin/group transitions, not the previous one.
      updateTabTearOutSession(commandSource: commandSource, pointInWindow: point)
      return
    }
    var projectedFrames = interactionMachine.projectedFrames(items: normalizedItems)
    if let presentation = dragPresentation,
      let drop = dragAcceptedTabDrop,
      let partialProjection = RadiusTabDragPresentationBuilder.partialSplitProjection(
        presentation: presentation,
        source: item,
        drop: drop,
        items: normalizedItems,
        rowSpacing: CGFloat(metrics.rowSpacing)
      )
    {
      projectedFrames = partialProjection.rowFrames
      dragGhostTargetFrame = partialProjection.ghostFrame
    } else {
      dragGhostTargetFrame =
        projectedFrames[item.id]
        ?? normalizedItems.first(where: { $0.id == item.id })?.frame
    }
    if projectedFrames != dragProjectedFrames {
      dragProjectedFrames = projectedFrames
      let partialSplit = dragPresentation?.hiddenSegmentID != nil
      let canonicalByID = Dictionary(
        uniqueKeysWithValues: normalizedItems.map { ($0.id, $0.frame) })
      for candidate in presentationItems where candidate.id != item.id || partialSplit {
        if item.kind == .groupHeader, candidate.groupId == item.groupId { continue }
        guard let candidateView = rowViews[candidate.id],
          let projectedFrame = projectedFrames[candidate.id] ?? canonicalByID[candidate.id]
        else {
          continue
        }
        motionCoordinator.setFrameEased(
          rootView.convert(projectedFrame, to: candidateView.superview),
          for: candidateView,
          key: candidate.id,
          animated: true,
          durationMilliseconds: motion.dragProjectionDurationMilliseconds,
          configuration: motion
        )
      }
      if item.kind == .groupHeader {
        for (groupId, originalSurfaceFrame) in dragCanonicalGroupSurfaceFrames
        where groupId != item.groupId {
          guard let surface = groupBackgroundViews[groupId],
            let originalHeader = dragCanonicalItems.first(where: {
              $0.kind == .groupHeader && $0.groupId == groupId
            }),
            let projectedHeaderFrame = projectedFrames[originalHeader.id]
          else { continue }
          let projectedSurfaceFrame = originalSurfaceFrame.offsetBy(
            dx: 0,
            dy: projectedHeaderFrame.minY - originalHeader.frame.minY
          )
          motionCoordinator.setFrameEased(
            rootView.convert(projectedSurfaceFrame, to: surface.superview),
            for: surface,
            key: "group-background:\(groupId)",
            animated: true,
            durationMilliseconds: motion.dragProjectionDurationMilliseconds,
            configuration: motion
          )
        }
      }
    }
  }

  private func applyTabDragProjection(
    _ projection: RadiusTabDragProjectedScene,
    pointerGhostFrame: CGRect,
    sourceItem: RadiusTabPresentationItem
  ) {
    let adjustedSurfaces = projection.scene.groupSurfaces.map { surface in
      guard surface.groupId == projection.visibleGroupBackgroundId,
        let canonicalRootFrame = dragCanonicalGroupSurfaceFrames[surface.groupId]
      else {
        return surface
      }
      let canonicalFrame = tabDocumentView.convert(canonicalRootFrame, from: rootView)
      return RadiusTabGroupSurface(
        id: surface.id,
        groupId: surface.groupId,
        frame: CGRect(
          x: surface.frame.minX,
          y: surface.frame.minY,
          width: surface.frame.width,
          height: max(surface.frame.height, canonicalFrame.height)
        ),
        active: surface.active
      )
    }
    let renderScene = RadiusSidebarScene(
      pinnedRows: projection.scene.pinnedRows,
      rows: projection.scene.rows,
      chromeItems: projection.scene.chromeItems,
      groupSurfaces: adjustedSurfaces,
      pinnedSectionHeight: projection.scene.pinnedSectionHeight,
      projectsHeaderTop: projection.scene.projectsHeaderTop,
      scrollContentHeight: projection.scene.scrollContentHeight
    )
    layoutSidebarSections(scene: renderScene, animated: true)
    let projectedItems = projectedSceneItemsInRootCoordinates(renderScene)
    dragProjectedScene = renderScene
    dragProjectedState = projection.state
    dragProjectedPreviewGroupId = projection.visibleGroupBackgroundId
    let projectedByID = Dictionary(uniqueKeysWithValues: projectedItems.map { ($0.id, $0) })
    dragProjectedFrames = projectedByID.mapValues(\.frame)
    dragProjectedGhostRowID = projection.ghostRowID

    let targetGhostFrame =
      projection.ghostRowID.flatMap { projectedByID[$0]?.frame }
      ?? dragProjectedFrames[sourceItem.id]
      ?? pointerGhostFrame
    dragGhostTargetFrame = targetGhostFrame
    if let ghost = dragGhostView {
      if dragPlacementDecision?.placement == .tearout {
        // Hold the last attached x/shape until the floating panel claims these
        // exact pixels. It animates from here to the live pointer; moving this
        // row first would introduce a jump at the detach threshold.
        motionCoordinator.remove(key: "drag:group-shape")
        ghost.frame.origin.y = pixelAlignedGhost(y: pointerGhostFrame.minY)
      } else {
        let morphingShape = ghost.frame.size != targetGhostFrame.size
          || ghost.item.kind != projection.ghostItem.kind
          || ghost.item.groupId != projection.ghostItem.groupId
          || motionCoordinator.hasFrameAnimation(key: "drag:group-shape")
        let pinnedGhost = projection.ghostItem.kind == .pinnedTab
        // The replica sits on whole device pixels. Its title is rasterised
        // on the pixel grid while the glass is not; at a fractional origin
        // the two round differently and step one pixel apart frame to frame.
        let liveGhostOrigin = pixelAlignedGhost(CGPoint(
          x: pinnedGhost ? lastDragPoint.x - targetGhostFrame.width / 2
            : targetGhostFrame.minX,
          y: pinnedGhost ? lastDragPoint.y - targetGhostFrame.height / 2 : pointerGhostFrame.minY))
        let liveGhostFrame = CGRect(
          x: liveGhostOrigin.x,
          y: liveGhostOrigin.y,
          width: targetGhostFrame.width,
          height: targetGhostFrame.height
        )
        // Keep the logical item stable between insertion-boundary changes. Its
        // live window position belongs to the view, not the content/AX model.
        let stack = splitFaviconPresentation(for: projection.ghostItem, state: projection.state)
        ghost.applyPresentation(
          item: projection.ghostItem,
          tab: stack.frontTab ?? projection.ghostItem.tabIds.lazy.compactMap { tabId in
            projection.state.tabs.first(where: { $0.tabId == tabId })
          }.first,
          group: projection.ghostItem.groupId.flatMap { groupId in
            projection.state.tabGroups.first(where: { $0.id == groupId })
          },
          accentColor: ghost.accentColor, dark: projection.state.dark, metrics: metrics,
          visualStyle: style.appearance, motion: motion,
          splitFaviconSources: stack.sources
        )
        if morphingShape {
          // Ease row/tile size and column changes from the current presentation.
          // Pointer movement is immediate and must not restart the size clock.
          // A pinned tile stays centered under the pointer as its size changes.
          if pinnedGhost {
            ghost.frame.origin = pixelAlignedGhost(CGPoint(x: lastDragPoint.x - ghost.frame.width / 2,
              y: lastDragPoint.y - ghost.frame.height / 2))
          } else {
            ghost.frame.origin.y = liveGhostFrame.minY
          }
          motionCoordinator.setFrameEased(liveGhostFrame, for: ghost, key: "drag:group-shape",
            animated: true, durationMilliseconds: motion.fastDurationMilliseconds,
            configuration: motion, tracksVerticalPointer: !pinnedGhost, tracksPointerCenter: pinnedGhost)
        } else {
          motionCoordinator.remove(key: "drag:group-shape")
          ghost.frame = liveGhostFrame
        }
      }
    }

    reconcileRows(
      scene: renderScene,
      renderState: projection.state,
      previewGroupId: projection.visibleGroupBackgroundId,
      suppressCommittedGroupBackgrounds: true,
      rowMotionDurationMilliseconds: motion.dragProjectionDurationMilliseconds,
      animated: true
    )
    if let sourceRow = rowViews[sourceItem.id] {
      sourceRow.setDragSourcePresentation(hiddenSegmentID: dragPresentation?.hiddenSegmentID)
    }
    if let ghostRowID = projection.ghostRowID,
      ghostRowID != sourceItem.id,
      let projectedGhostRow = rowViews[ghostRowID]
    {
      projectedGhostRow.setDragSourcePresentation(hiddenSegmentID: nil)
    }

    if !dragAllowedCollapsedGroupIDs.isEmpty {
      let expandedRows = projectedItems.filter { item in
        item.groupId.map(dragAllowedCollapsedGroupIDs.contains) == true
      }
      if !expandedRows.isEmpty {
        let expandedIDs = Set(dragAllowedCollapsedGroupIDs)
        dragHitTestItems.removeAll { item in
          item.groupId.map(expandedIDs.contains) == true
        }
        dragHitTestItems.append(contentsOf: expandedRows)
        dragDocumentItemIDs.formUnion(expandedRows.map(\.id))
      }
    }
  }

  private func applyGroupDragProjection(
    _ projection: RadiusGroupDragProjectedScene,
    sourceGroupId: String
  ) {
    let projectedItems = projectedSceneItemsInRootCoordinates(projection.scene)
    let projectedByID = Dictionary(uniqueKeysWithValues: projectedItems.map { ($0.id, $0) })
    let nextProjectedFrames = projectedByID.mapValues(\.frame)
    dragGhostTargetFrame = projectedByID[projection.sourceHeaderID]?.frame
    // Identical document layout still has new root-space frames after a scroll.
    dragProjectedFrames = nextProjectedFrames
    guard projection.scene != dragProjectedScene || projection.state != dragProjectedState else {
      return
    }
    dragProjectedScene = projection.scene
    dragProjectedState = projection.state
    dragProjectedPreviewGroupId = nil
    reconcileRows(
      scene: projection.scene,
      renderState: projection.state,
      previewGroupId: nil,
      suppressCommittedGroupBackgrounds: true,
      rowMotionDurationMilliseconds: motion.dragProjectionDurationMilliseconds,
      animated: true
    )
    for id in draggedGroupRootFrames.keys {
      rowViews[id]?.alphaValue = 0
    }
    groupBackgroundViews[sourceGroupId]?.alphaValue = 0
  }

  private func projectedSceneItemsInRootCoordinates(
    _ scene: RadiusSidebarScene
  ) -> [RadiusTabPresentationItem] {
    let pinnedRows = scene.pinnedRows.map { item in
      copy(item, frame: sidebarView.convert(item.frame, to: rootView))
    }
    let documentRows = scene.rows.map { item in
      copy(item, frame: tabDocumentView.convert(item.frame, to: rootView))
    }
    return pinnedRows + documentRows
  }

  private func copy(
    _ item: RadiusTabPresentationItem,
    frame: CGRect
  ) -> RadiusTabPresentationItem {
    RadiusTabPresentationItem(
      id: item.id,
      kind: item.kind,
      tabIds: item.tabIds,
      groupId: item.groupId,
      title: item.title,
      active: item.active,
      pinned: item.pinned,
      collapsed: item.collapsed,
      segments: item.segments,
      groupFaviconPreview: item.groupFaviconPreview,
      frame: frame
    )
  }

  private func updateTabTearOutSession(
    commandSource: RadiusTabPresentationItem,
    pointInWindow: CGPoint
  ) {
    guard let tabId = preferredDragTabId(for: commandSource) else { return }
    guard let pointer = electronScreenPoint(windowPoint: pointInWindow),
      let tabRect = electronScreenRect(rootRect: dragStartFrameInRoot)
    else { return }

    if dragTearOutOperationId == nil || dragTearOutTabId != tabId {
      guard let operationId = sidebarDragSession?.id else { return }
      dragTearOutOperationId = operationId
      dragTearOutSequence = 0
      dragTearOutTabId = tabId
      emit(
        .tabTearOut(
          operationId: operationId,
          tabId: tabId,
          sequence: dragTearOutSequence,
          phase: .begin,
          pointer: pointer,
          tabRect: tabRect
        ))
      return
    }

    guard let operationId = dragTearOutOperationId else { return }
    dragTearOutSequence += 1
    emit(
      .tabTearOut(
        operationId: operationId,
        tabId: tabId,
        sequence: dragTearOutSequence,
        phase: .update,
        pointer: pointer,
        tabRect: tabRect
      ))
  }

  private func finishTabTearOutSession(
    tabId: Int,
    pointInWindow: CGPoint,
    phase: RadiusNativeTabTearOutPhase
  ) {
    guard let pointer = electronScreenPoint(windowPoint: pointInWindow),
      let tabRect = electronScreenRect(rootRect: dragStartFrameInRoot)
    else {
      dragTearOutOperationId = nil
      dragTearOutSequence = 0
      dragTearOutTabId = nil
      return
    }
    if dragTearOutOperationId == nil || dragTearOutTabId != tabId {
      guard let operationId = sidebarDragSession?.id else { return }
      dragTearOutOperationId = operationId
      dragTearOutSequence = 0
      dragTearOutTabId = tabId
      emit(
        .tabTearOut(
          operationId: operationId,
          tabId: tabId,
          sequence: dragTearOutSequence,
          phase: .begin,
          pointer: pointer,
          tabRect: tabRect
        ))
    }
    guard let operationId = dragTearOutOperationId else { return }
    dragTearOutSequence += 1
    let envelope = currentIntentEnvelope()
    if phase == .commit, let session = sidebarDragSession, let ghost = dragGhostView,
      let frame = electronScreenRect(rootRect: ghost.frame) {
      guard session.beginCommit(.window) else { return }
      finishingTearOutSources[operationId] = .init(tabID: tabId, commandID: envelope.commandId,
        pointer: pointer, frame: frame, ghost: ghost,
        sourceRow: dragEventRow ?? dragSourceItem.flatMap { rowViews[$0.id] },
        session: session)
    }
    emit(
      .tabTearOut(
        operationId: operationId,
        tabId: tabId,
        sequence: dragTearOutSequence,
        phase: phase,
        pointer: pointer,
        tabRect: tabRect
      ), envelope: envelope)
    dragTearOutOperationId = nil
    dragTearOutSequence = 0
    dragTearOutTabId = nil
  }

  private func cancelTabTearOutSession(tabId: Int?, pointInWindow: CGPoint) {
    guard let operationId = dragTearOutOperationId,
      let activeTabId = dragTearOutTabId ?? tabId,
      let pointer = electronScreenPoint(windowPoint: pointInWindow),
      let tabRect = electronScreenRect(rootRect: dragStartFrameInRoot)
    else { return }
    dragTearOutSequence += 1
    let envelope = currentIntentEnvelope()
    if dragTearOutPreviewClaimed, let session = sidebarDragSession, let ghost = dragGhostView {
      if !session.committing { session.returnToSource() }
      finishingTearOutSources[operationId] = .init(tabID: activeTabId, commandID: envelope.commandId,
        pointer: pointer, frame: tabRect, ghost: ghost,
        sourceRow: dragEventRow ?? dragSourceItem.flatMap { rowViews[$0.id] },
        session: session, docked: true)
    } else {
      dragGhostView?.isHidden = false
    }
    emit(
      .tabTearOut(
        operationId: operationId,
        tabId: activeTabId,
        sequence: dragTearOutSequence,
        phase: .cancel,
        pointer: pointer,
        tabRect: tabRect
      ), envelope: envelope)
    dragTearOutOperationId = nil
    dragTearOutSequence = 0
    dragTearOutTabId = nil
  }

  private func electronScreenPoint(windowPoint: CGPoint) -> CGPoint? {
    guard let parentWindow else { return nil }
    let screenPoint = parentWindow.convertToScreen(
      CGRect(origin: windowPoint, size: .zero)
    ).origin
    let screenTop = NSScreen.screens.first?.frame.maxY ?? 0
    return CGPoint(x: screenPoint.x, y: screenTop - screenPoint.y)
  }

  private func electronScreenRect(rootRect: CGRect) -> CGRect? {
    guard let parentWindow else { return nil }
    let screenRect = parentWindow.convertToScreen(rootView.convert(rootRect, to: nil))
    let screenTop = NSScreen.screens.first?.frame.maxY ?? 0
    return CGRect(
      x: screenRect.minX,
      y: screenTop - screenRect.maxY,
      width: screenRect.width,
      height: screenRect.height
    )
  }

  private func finishSidebarPaneDrop(_ item: RadiusTabPresentationItem, point: CGPoint,
                                    drop: RadiusNativeSidebarPaneDrop?) {
    guard let drop, let session = sidebarDragSession, let transaction = sidebarPaneTransaction,
      let row = rowViews[item.id] ?? dragEventRow, session.beginCommit(.panes) else {
      cancelActiveTabDrag(); return
    }
    // Retire the floating adapter; its late cleanup may release only this
    // operation's ghost. The synchronous browser transaction owns the layout.
    cancelTabTearOutSession(tabId: drop.source, pointInWindow: point)
    dragAutoscroll?.stop()
    sidebarPaneCue.removeFromSuperview()
    if drop.newTabSplit == nil { paneDragPresenter?.showSidebarSingleton(nil) }
    do {
      if let split = drop.newTabSplit {
        let current = try transaction.client.readSnapshot()
        guard current.modelRevision == transaction.snapshot.modelRevision,
          current.layoutRevision == transaction.snapshot.layoutRevision,
          canSplitSingleton(split.source) else { throw PaneLayoutError.staleRevision }
        try paneDragPresenter?.beginSidebarSingletonCommit(split)
        commitSingletonSplit(split)
      } else {
        _ = try transaction.client.movePane(source: Int32(drop.source), target: Int32(drop.target),
          zone: UInt32(PaneDropZone.allCases.firstIndex(of: drop.zone)!), expecting: transaction.snapshot)
      }
      performanceTrace.recordCommand(.paneDragDestination, commandId: session.id,
        action: "sidebar-pane-commit accepted", nativeRevision: state.nativeRevision,
        nativeLayoutRevision: state.nativeLayoutRevision)
      session.committed()
    } catch {
      performanceTrace.recordCommand(.paneDragDestination, commandId: session.id,
        action: "sidebar-pane-commit rejected: \(error)", nativeRevision: state.nativeRevision,
        nativeLayoutRevision: state.nativeLayoutRevision)
      session.returnToSource()
      paneDragPresenter?.showSidebarSingleton(nil, force: true)
      showCommandFailure("Tab could not be placed in this pane: \(error)", action: .resizeSplit)
    }
    draggedItemID = nil
    discardDragGhostForTearOut(sourceRow: row)
    resetDragTracking()
    reconcileRows(scene: buildSidebarScene(state: state), animated: true)
    scheduleCollapsedSidebarOverlayHide()
  }

  private func endDrag(_ item: RadiusTabPresentationItem, point: NSPoint) {
    guard draggedItemID == item.id else { return }
    // Mouse-up is itself an input sample, not permission to reuse the last
    // hover. Resolve its destination before freezing the semantic commit.
    continueDrag(item, point: point)
    if case .paneInsertion(let drop) = sidebarDragSession?.destination {
      if dragRestoreIsPending, let session = sidebarDragSession {
        // Released before the restored tab's state arrived. Hold this exact
        // release and resolve it again on that state; never commit a target
        // computed for the dragged tab's own page.
        let sessionID = session.id
        pendingSidebarPaneRelease = (item, point, sessionID)
        dragAutoscroll?.stop()
        DispatchQueue.main.asyncAfter(deadline: .now() + sidebarPaneReleaseRestoreTimeout) { [weak self] in
          guard let self, self.pendingSidebarPaneRelease?.sessionID == sessionID else { return }
          self.pendingSidebarPaneRelease = nil
          self.cancelActiveTabDrag()
        }
        return
      }
      finishSidebarPaneDrop(item, point: point, drop: drop)
      return
    }
    motionCoordinator.remove(key: "drag:group-shape")
    dragAutoscroll?.stop()
    guard let row = rowViews[item.id] ?? dragEventRow else { cancelActiveTabDrag(); return }
    let sourceItem = dragSourceItem ?? item
    if sourceItem.kind == .groupHeader { row.setDraggingPresentation(false) }
    let acceptedTarget = interactionMachine.end()
    let pointInRoot = rootView.convert(point, from: nil)
    let commandSource =
      dragPresentation.map {
        RadiusTabDragPresentationBuilder.commandSource(presentation: $0, source: sourceItem)
      } ?? sourceItem
    let commitsTearOut = sourceItem.kind != .groupHeader
      && sidebarDragSession?.destination == .outsideWindow
      && preferredDragTabId(for: commandSource) != nil
    let retirePreview = {
      self.cancelTabTearOutSession(tabId: self.preferredDragTabId(for: commandSource), pointInWindow: point)
    }
    draggedItemID = nil
    for row in rowViews.values where row.item.kind == .groupHeader { row.setTabDragState(active: false, sourceGroupID: nil) }
    dragTargetIndex = nil
    collapsedGroupDwellWorkItem?.cancel()
    collapsedGroupDwellWorkItem = nil
    collapsedGroupDwellID = nil
    let committedMove: Bool
    var committedCommandId: String?
    if commitsTearOut, let tabId = preferredDragTabId(for: commandSource) {
      committedMove = true
      finishTabTearOutSession(
        tabId: tabId,
        pointInWindow: point,
        phase: .commit
      )
    } else if sourceItem.kind == .groupHeader,
      let groupId = sourceItem.groupId,
      let drop = dragAcceptedGroupDrop
        ?? resolveGroupDrop(
          for: item,
          at: pointInRoot,
          acceptedTargetItemID: acceptedTarget?.itemID
        )
    {
      committedMove = (drop.targetItem?.id != item.id || drop.targetPinned != item.pinned)
        && sidebarDragSession?.beginCommit(.sidebar, retiringPreview: retirePreview) == true
      if committedMove {
        committedCommandId = emit(
          .reorderGroup(
            groupId: groupId,
            index: drop.index,
            targetPinned: drop.targetPinned,
            targetSectionIndex: drop.targetSectionIndex
          ))
      }
    } else if let tabId = preferredDragTabId(for: commandSource),
      let drop = dragAcceptedTabDrop
        ?? dragPlacementDecision?.resolvedDrop(
          source: commandSource,
          state: state,
          items: dragCanonicalItems
        )
    {
      committedMove =
        (drop.targetItem.id != sourceItem.id || drop.targetGroupId != sourceItem.groupId
        || drop.targetPinned != sourceItem.pinned) && sidebarDragSession?.beginCommit(.sidebar, retiringPreview: retirePreview) == true
      let movingTabIDs = Set(commandSource.tabIds)
      let targetTabId =
        drop.targetItem.tabIds.first(where: { !movingTabIDs.contains($0) })
        ?? preferredTabId(for: drop.targetItem)
      if committedMove {
        committedCommandId = emit(
          .reorderTab(
            tabId: tabId,
            tabIds: commandSource.tabIds,
            targetTabId: targetTabId ?? tabId,
            targetGroupId: drop.targetGroupId,
            targetGroupTabIndex: drop.targetGroupTabIndex,
            targetPinned: drop.targetPinned,
            targetPinnedIndex: drop.targetPinnedIndex,
            targetPosition: RadiusNativeDropPosition(rawValue: drop.targetPosition.rawValue)
              ?? .after,
            index: drop.index
          ))
      }
    } else {
      committedMove = false
    }
    if !commitsTearOut && !committedMove { retirePreview() }
    if let session = sidebarDragSession {
      if !commitsTearOut {
        if committedMove { session.committed() }
        else { session.returnToSource() }
      }
      // The commit adapter/landing view retains its own session. Release input
      // ownership before reconciling the committed selection.
      dragCoordinator.finish(session)
    }
    let sourceTargetFrameInRoot =
      dragProjectedFrames[sourceItem.id]
      ?? dragCanonicalItems.first(where: { $0.id == sourceItem.id })?.frame
      ?? row.convert(row.bounds, to: rootView)
    let ghostTargetFrameInRoot = dragGhostTargetFrame ?? sourceTargetFrameInRoot
    let targetFrame =
      row.superview.map { rootView.convert(sourceTargetFrameInRoot, to: $0) }
      ?? dragStartFrameInRoot
    if commitsTearOut {
      discardDragGhostForTearOut(sourceRow: row)
    } else if sourceItem.kind == .groupHeader, let groupId = sourceItem.groupId {
      let headerOffset = sourceTargetFrameInRoot.minY - dragStartFrameInRoot.minY
      for (id, originalRootFrame) in draggedGroupRootFrames {
        guard let view = rowViews[id], let superview = view.superview else { continue }
        let targetRootFrame = originalRootFrame.offsetBy(dx: 0, dy: headerOffset)
        motionCoordinator.setFrameEased(
          rootView.convert(targetRootFrame, to: superview),
          for: view,
          key: id,
          animated: true,
          durationMilliseconds: motion.dragLandingDurationMilliseconds,
          configuration: motion
        )
      }
      if let originalSurfaceFrameInRoot = draggedGroupSurfaceFrameInRoot,
        let surface = groupBackgroundViews[groupId],
        let superview = surface.superview
      {
        surface.frame = rootView.convert(
          originalSurfaceFrameInRoot.offsetBy(dx: 0, dy: headerOffset),
          to: superview
        )
      }
      settleGroupDragOverlay(
        to: groupDragOverlayStartFrame.offsetBy(dx: 0, dy: headerOffset),
        groupId: groupId,
        committedMove: committedMove
      )
    } else {
      settleDragGhost(
        to: ghostTargetFrameInRoot,
        sourceRow: row,
        sourceTargetFrame: targetFrame,
        landingRow: dragProjectedGhostRowID.flatMap { rowViews[$0] }
      )
    }
    if commitsTearOut {
      // The renderer immediately publishes the source-side detached snapshot.
      // Until that authoritative state arrives, leave the current rows alone;
      // rebuilding from the pre-commit snapshot would visibly resurrect the tab.
    } else if committedMove {
      presentationItems = presentationItems.map { candidate in
        guard let projectedFrame = dragProjectedFrames[candidate.id],
          let candidateView = rowViews[candidate.id]
        else { return candidate }
        return RadiusTabPresentationItem(
          id: candidate.id,
          kind: candidate.kind,
          tabIds: candidate.tabIds,
          groupId: candidate.groupId,
          title: candidate.title,
          active: candidate.active,
          pinned: candidate.pinned,
          collapsed: candidate.collapsed,
          segments: candidate.segments,
          groupFaviconPreview: candidate.groupFaviconPreview,
          frame: rootView.convert(projectedFrame, to: candidateView.superview)
        )
      }
      if sourceItem.kind == .groupHeader, dragProjectedScene == nil {
        let releaseRevision = state.revision
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
          guard let self, self.state.revision == releaseRevision else { return }
          self.reconcileRows(
            scene: self.buildSidebarScene(state: self.state),
            animated: true
          )
        }
      } else if let dragProjectedScene, let dragProjectedState {
        if let committedCommandId {
          pendingTabProjection = RadiusNativePendingTabProjection(
            scene: dragProjectedScene,
            state: dragProjectedState,
            visibleGroupId: dragProjectedPreviewGroupId,
            commandId: committedCommandId,
            acceptedNativeRevision: nil
          )
          schedulePendingProjectionTimeout(commandId: committedCommandId)
        } else {
          reconcileRows(
            scene: buildSidebarScene(state: state),
            animated: true
          )
        }
      }
    } else {
      for candidate in presentationItems where candidate.id != sourceItem.id {
        guard let candidateView = rowViews[candidate.id] else { continue }
        motionCoordinator.setFrameEased(
          candidate.frame,
          for: candidateView,
          key: candidate.id,
          animated: true,
          durationMilliseconds: motion.rowDurationMilliseconds,
          configuration: motion
        )
      }
      if sourceItem.kind == .groupHeader {
        for (groupId, originalSurfaceFrame) in dragCanonicalGroupSurfaceFrames
        where groupId != item.groupId {
          guard let surface = groupBackgroundViews[groupId] else { continue }
          motionCoordinator.setFrameEased(
            rootView.convert(originalSurfaceFrame, to: surface.superview),
            for: surface,
            key: "group-background:\(groupId)",
            animated: true,
            durationMilliseconds: motion.rowDurationMilliseconds,
            configuration: motion
          )
        }
      }
      reconcileRows(
        scene: buildSidebarScene(state: state),
        animated: true
      )
    }
    resetDragTracking()
    scheduleCollapsedSidebarOverlayHide()
  }

  private func resetDragTracking() {
    dragPriorActiveTabId = nil
    dragRestoredPriorTab = false
    dragRestoreProgress = .idle
    pendingSidebarPaneRelease = nil
    sidebarPaneCue.removeFromSuperview()
    sidebarPanePlacement = nil
    paneDragPresenter?.showSidebarSingleton(nil)
    try? sidebarPaneTransaction?.client.close()
    sidebarPaneTransaction = nil
    if let session = sidebarDragSession {
      dragCoordinator.finish(session)
      if !finishingTearOutSources.values.contains(where: { $0.session === session }) { session.reset() }
    }
    sidebarDragSession = nil
    motionCoordinator.remove(key: "drag:group-shape")
    if let dragEventRow, rowViews[dragEventRow.item.id] !== dragEventRow {
      dragEventRow.removeFromSuperview()
    }
    dragEventRow = nil
    dragProjectionCache.reset()
    groupDragProjectionCache.reset()
    dragAutoscroll?.stop()
    draggedItemID = nil
    for row in rowViews.values where row.item.kind == .groupHeader { row.setTabDragState(active: false, sourceGroupID: nil) }
    dragDocumentOriginInRoot = nil
    dragDocumentItemIDs.removeAll()
    lastDragWindowPoint = nil
    dragReevaluationPending = false
    dragProjectedFrames.removeAll()
    dragAcceptedTabDrop = nil
    dragAcceptedGroupDrop = nil
    dragPlacementDecision = nil
    dragGhostTargetFrame = nil
    dragProjectedGhostRowID = nil
    dragProjectedScene = nil
    dragProjectedState = nil
    dragProjectedPreviewGroupId = nil
    draggedGroupRootFrames.removeAll()
    draggedGroupSurfaceFrameInRoot = nil
    dragCanonicalItems.removeAll()
    dragCanonicalGroupSurfaceFrames.removeAll()
    dragHitTestItems.removeAll()
    dragAllowedCollapsedGroupIDs.removeAll()
    dragTearOutOperationId = nil
    dragTearOutSequence = 0
    dragTearOutTabId = nil
    dragSourceItem = nil
    dragPresentation = nil
    interactionMachine.reset()
    tabPlacementMachine.reset()
  }

  private func cancelActiveTabDrag(relayout: Bool = true) {
    dragAutoscroll?.stop()
    guard draggedItemID != nil else { return }
    if let point = lastDragWindowPoint {
      cancelTabTearOutSession(tabId: dragTearOutTabId, pointInWindow: point)
    }
    if let session = sidebarDragSession { session.returnToSource(); dragCoordinator.finish(session) }
    collapsedGroupDwellWorkItem?.cancel()
    collapsedGroupDwellWorkItem = nil
    collapsedGroupDwellID = nil
    for row in rowViews.values {
      row.cancelActiveDrag()
      if !finishingTearOutSources.values.contains(where: { $0.claimed && row.item.tabIds.contains($0.tabID) }) {
        row.alphaValue = 1
        row.clearDragSourcePresentation()
      }
      row.setDraggingPresentation(false)
    }
    for surface in groupBackgroundViews.values { surface.alphaValue = 1 }
    motionCoordinator.remove(key: "drag-ghost")
    if !finishingTearOutSources.values.contains(where: { $0.ghost === dragGhostView }) {
      dragGhostView?.removeFromSuperview()
    }
    dragGhostView = nil
    groupDragOverlayView?.removeFromSuperview(); groupDragOverlayView = nil
    groupDragOverlaySnapshotFrames.removeAll()
    resetDragTracking()
    if relayout, isAttached {
      reconcileRows(scene: buildSidebarScene(state: state), animated: true)
    }
  }

  @discardableResult
  private func translateDragScrollGeometry() -> Bool {
    guard draggedItemID != nil, let previous = dragDocumentOriginInRoot else { return false }
    let current = tabDocumentView.convert(CGPoint.zero, to: rootView)
    let delta = CGPoint(x: current.x - previous.x, y: current.y - previous.y)
    guard delta != .zero else { return false }
    dragDocumentOriginInRoot = current
    dragCanonicalItems = RadiusDragScrollGeometry.translated(
      dragCanonicalItems, by: delta, documentIDs: dragDocumentItemIDs)
    dragHitTestItems = RadiusDragScrollGeometry.translated(
      dragHitTestItems, by: delta, documentIDs: dragDocumentItemIDs)
    dragCanonicalGroupSurfaceFrames = dragCanonicalGroupSurfaceFrames.mapValues {
      $0.offsetBy(dx: delta.x, dy: delta.y)
    }
    interactionMachine.scrollContentMoved(by: delta, itemIDs: dragDocumentItemIDs)
    tabPlacementMachine.scrollContentMoved(by: delta)
    return true
  }

  private func pixelAlignedGhost(_ point: CGPoint) -> CGPoint {
    RadiusNativeTextRendering.alignedPoint(point, in: interactionRootView)
  }

  private func pixelAlignedGhost(y: CGFloat) -> CGFloat {
    pixelAlignedGhost(CGPoint(x: 0, y: y)).y
  }

  /// Freeze the pane-insertion targets against the current authoritative
  /// state. Rendered model revisions are not native mutation revisions, so the
  /// native receipt is frozen separately while requiring matching geometry.
  private func freezeSidebarPanePlacement(draggedTabIds: [Int]) {
    guard NativeBrowserClient.supportsPaneInsertion, draggedTabIds.count == 1, let source = draggedTabIds.first,
      let geometry = sidebarPaneGeometry, let modelSourceView else {
      sidebarPanePlacement = nil
      return
    }
    do {
      let client = try sidebarPaneTransaction?.client
        ?? NativeBrowserClient(nativeContentView: Unmanaged.passUnretained(modelSourceView).toOpaque())
      do {
        let snapshot = try client.readSnapshot()
        guard snapshot.layoutRevision == UInt64(state.nativeLayoutRevision) else { throw PaneLayoutError.staleRevision }
        sidebarPaneTransaction = (client, snapshot)
        sidebarPanePlacement = .init(state: state, slot: geometry.slot, bounds: geometry.bounds,
          frames: geometry.frames, source: source)
      } catch {
        // Keep an already-open client for the next authoritative state; a
        // client opened only for this attempt has no transaction to own it.
        if sidebarPaneTransaction?.client !== client { try? client.close() }
        throw error
      }
    } catch { sidebarPanePlacement = nil }
  }

  /// Selecting on press and restoring the previous tab both change the
  /// authoritative state during the gesture. Re-freeze the pane targets on the
  /// new state, exactly as a drag begun after it would, and re-project the rows.
  private func refreshActiveSidebarDragAfterStateUpdate() {
    guard draggedItemID != nil, let session = sidebarDragSession, session.phase == .dragging,
      let presentation = dragPresentation else { return }
    observeDragRestore()
    let frozen = sidebarPanePlacement
    if frozen?.state.nativeRevision != state.nativeRevision
      || frozen?.state.nativeLayoutRevision != state.nativeLayoutRevision
      || frozen?.bounds != sidebarPaneGeometry?.bounds {
      freezeSidebarPanePlacement(draggedTabIds: presentation.draggedTabIds)
    }
    reevaluateDragAfterScroll()
    completePendingSidebarPaneReleaseIfRestored()
  }

  private func reevaluateDragAfterScroll() {
    guard isAttached, let source = dragSourceItem, let point = lastDragWindowPoint else { return }
    continueDrag(source, point: point, pointerMoved: false)
  }

  private func installGroupDragOverlay(groupId: String) {
    groupDragOverlayView?.removeFromSuperview()
    groupDragOverlaySnapshotFrames.removeAll()
    let sourceViews = presentationItems.compactMap { item -> (String, NSView, CGRect)? in
      guard draggedGroupRootFrames[item.id] != nil, let view = rowViews[item.id] else { return nil }
      return (item.id, view, view.convert(view.bounds, to: rootView))
    }
    let surfaceEntry = groupBackgroundViews[groupId].map { view in
      ("group-surface:\(groupId)", view as NSView, view.convert(view.bounds, to: rootView))
    }
    let allEntries = (surfaceEntry.map { [$0] } ?? []) + sourceViews
    guard let first = allEntries.first else { return }
    let unionFrame = allEntries.dropFirst().reduce(first.2) { $0.union($1.2) }
    let overlay = RadiusNativeGroupDragOverlayView(frame: unionFrame)
    overlay.wantsLayer = true
    overlay.layer?.zPosition = RadiusNativeChromeLayer.overlay
    for (id, view, rootFrame) in allEntries {
      guard let image = snapshotImage(of: view) else { continue }
      let snapshotFrame = rootFrame.offsetBy(dx: -unionFrame.minX, dy: -unionFrame.minY)
      // The sidebar's shared selection is cleared at lift. Keep the glass live
      // above the group tint and below the selected row's bitmap as they move together.
      if let row = view as? RadiusNativeTabRowView, row.item.kind == .tab, row.item.active {
        let selectionFrame = row.selectionFrame(in: rootView)
          .offsetBy(dx: -unionFrame.minX, dy: -unionFrame.minY)
        let selection = RadiusNativeTabSelectionSurface(frame: selectionFrame)
        selection.configure(selected: true, dark: state.dark,
          cornerRadius: CGFloat(metrics.rowCornerRadius), appearance: style.appearance, style: .selectedTab)
        overlay.addSubview(selection)
      }
      groupDragOverlaySnapshotFrames[id] = snapshotFrame
      let imageView = NSImageView(frame: snapshotFrame)
      imageView.image = image
      imageView.imageScaling = .scaleAxesIndependently
      overlay.addSubview(imageView)
    }
    interactionRootView.addSubview(overlay, positioned: .above, relativeTo: nil)
    groupDragOverlayView = overlay
    groupDragOverlayStartFrame = unionFrame
    for id in draggedGroupRootFrames.keys { rowViews[id]?.alphaValue = 0 }
    groupBackgroundViews[groupId]?.alphaValue = 0
  }

  private func snapshotImage(of view: NSView) -> NSImage? {
    guard !view.bounds.isEmpty,
      let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)
    else { return nil }
    view.cacheDisplay(in: view.bounds, to: bitmap)
    let image = NSImage(size: view.bounds.size)
    image.addRepresentation(bitmap)
    return image
  }

  private func settleGroupDragOverlay(
    to targetFrame: CGRect,
    groupId: String,
    committedMove: Bool
  ) {
    let draggedRowIDs = Array(draggedGroupRootFrames.keys)
    guard let overlay = groupDragOverlayView else {
      for id in draggedRowIDs { rowViews[id]?.alphaValue = 1 }
      groupDragOverlaySnapshotFrames.removeAll()
      return
    }
    motionCoordinator.setFrameEased(
      targetFrame,
      for: overlay,
      key: "group-drag-overlay",
      animated: true,
      durationMilliseconds: motion.dragLandingDurationMilliseconds,
      configuration: motion
    )
    let finish: @MainActor @Sendable () -> Void = { [weak self, weak overlay] in
      guard let self, let overlay, self.groupDragOverlayView === overlay else { return }
      overlay.removeFromSuperview()
      self.groupDragOverlayView = nil
      self.groupDragOverlaySnapshotFrames.removeAll()
      self.motionCoordinator.remove(key: "group-drag-overlay")
      for id in draggedRowIDs { self.rowViews[id]?.alphaValue = 1 }
      if let surface = self.groupBackgroundViews[groupId] {
        let groupIsActive =
          self.state.tabGroups.first(where: { $0.id == groupId })?
          .tabIds.contains(self.state.activeTabId ?? -1) == true
        surface.alphaValue = groupIsActive ? 1 : 0
      }
      if !committedMove {
        self.reconcileRows(
          scene: self.buildSidebarScene(state: self.state),
          animated: true
        )
      } else if self.draggedItemID == nil, self.dragLanding == nil,
        self.finishingTearOutSources.isEmpty, !self.dragPreviewOwnsSidebarSelection {
        // Keep the projected row order while the reorder waits for acknowledgement.
        for row in self.rowViews.values { row.dragPreviewOwnsSelection = false }
        self.updateSelectionPresentation(enabled: true, dark: self.state.dark, animated: false)
      }
    }
    if motion.reducedMotion {
      finish()
      return
    }
    DispatchQueue.main.asyncAfter(
      deadline: .now() + motion.dragLandingDurationMilliseconds / 1_000,
      execute: finish
    )
  }

  private func settleDragGhost(
    to targetFrameInRoot: CGRect,
    sourceRow: RadiusNativeTabRowView,
    sourceTargetFrame: CGRect,
    landingRow: RadiusNativeTabRowView? = nil
  ) {
    guard let ghost = dragGhostView else {
      sourceRow.clearDragSourcePresentation()
      landingRow?.clearDragSourcePresentation()
      sourceRow.frame = sourceTargetFrame
      return
    }
    if let operationID = finishingTearOutSources.first(where: { $0.value.ghost === ghost })?.key {
      // Mouse-up may arrive mid-morph. Keep the replica and the source hidden
      // until native completes the return, using the actual projected slot.
      if let frame = electronScreenRect(rootRect: targetFrameInRoot) {
        finishingTearOutSources[operationID]?.frame = frame
      }
      finishingTearOutSources[operationID]?.landingRow = landingRow
      sourceRow.frame = sourceTargetFrame
      dragGhostView = nil
      motionCoordinator.remove(key: "drag-ghost")
      return
    }
    motionCoordinator.remove(key: "drag-ghost")
    if ghost.layer?.animation(forKey: "radius.tearOutReturnGeometry") != nil {
      let visible = ghost.tearOutPresentationFrame
      ghost.cancelTearOutReturn()
      ghost.resetLift()
      ghost.frame = visible
    }
    dragLanding = (ghost, sourceRow, landingRow)
    updateSelectionPresentation(enabled: false, dark: state.dark, animated: false)
    sourceRow.frame = sourceTargetFrame
    hideDragLandingRows(for: ghost)
    let initialScale = ghost.prepareDragLanding()
    motionCoordinator.setFrameEased(
      targetFrameInRoot,
      for: ghost,
      key: "drag-landing",
      animated: true,
      durationMilliseconds: motion.dragLandingDurationMilliseconds,
      configuration: motion,
      onProgress: { [weak ghost] progress in
        ghost?.updateDragLanding(progress: progress, initialScale: initialScale)
      }
    ) { [weak self, weak ghost] in
      guard let self, let ghost, self.dragLanding?.ghost === ghost else { return }
      self.finishDragLanding()
    }
  }

  private func hideDragLandingRows(for ghost: RadiusNativeTabRowView) {
    let tabIDs = Set(ghost.item.tabIds)
    for row in rowViews.values where canPresentDragLanding(row)
      && !tabIDs.isDisjoint(with: row.item.tabIds) {
      motionCoordinator.remove(key: "opacity:\(row.item.id)")
      let ownsWholeRow = Set(row.item.tabIds).isSubset(of: tabIDs)
      row.setDragSourcePresentation(hiddenSegmentID: !ownsWholeRow && row.item.segments.count > 1
        ? row.item.segments.first(where: { tabIDs.contains($0.tabId) })?.id : nil)
    }
  }

  private func canPresentDragLanding(_ row: RadiusNativeTabRowView) -> Bool {
    // Headers contain member IDs but aren't replicas. Retiring rows belong to
    // rowTransitions: cancelling their opacity clock drops the removal callback,
    // and restoring their opacity at handoff would resurrect an obsolete view.
    (row.item.kind == .tab || row.item.kind == .pinnedTab)
      && !rowTransitions.isRemoving(row, id: row.item.id)
  }

  private func finishDragLanding() {
    guard let landing = dragLanding else { return }
    dragLanding = nil
    motionCoordinator.remove(key: "drag-landing")
    for row in [landing.source, landing.landing].compactMap({ $0 }) where canPresentDragLanding(row) {
      row.clearDragSourcePresentation()
    }
    let tabIDs = Set(landing.ghost.item.tabIds)
    for row in rowViews.values where canPresentDragLanding(row)
      && !tabIDs.isDisjoint(with: row.item.tabIds) {
      row.clearDragSourcePresentation()
    }
    landing.ghost.removeFromSuperview()
    if dragGhostView === landing.ghost { dragGhostView = nil }
    if isAttached && draggedItemID == nil && finishingTearOutSources.isEmpty {
      updateSelectionPresentation(enabled: true, dark: state.dark, animated: false)
    }
  }

  private func discardDragGhostForTearOut(sourceRow: RadiusNativeTabRowView) {
    if let ghost = dragGhostView, finishingTearOutSources.values.contains(where: { $0.ghost === ghost }) {
      // A fast mouse-up may precede native preview allocation. Retain the
      // exact source pixels until claim/commit, without resurrecting the row.
      dragGhostView = nil
      return
    }
    guard let ghost = dragGhostView else {
      sourceRow.clearDragSourcePresentation()
      return
    }
    ghost.setDraggingPresentation(false)
    // Retire this exact ghost independently of a subsequent drag. AppKit's
    // animator proxy is not safe for these Swift-backed row views.
    dragGhostView = nil
    motionCoordinator.remove(key: "drag-ghost")
    let retirementKey = "drag-ghost-retirement:\(ObjectIdentifier(ghost))"
    let finish: () -> Void = { [weak self, weak ghost, weak sourceRow] in
      guard let self else { return }
      if self.draggedItemID == nil { sourceRow?.clearDragSourcePresentation() }
      ghost?.removeFromSuperview()
      self.motionCoordinator.remove(key: retirementKey)
    }
    motionCoordinator.setOpacityEased(0, for: ghost, key: retirementKey,
      animated: true,
      durationMilliseconds: RadiusNativeMotionConfiguration.interactionDurationMilliseconds,
      configuration: motion, completion: finish)
  }

  private func resolveTabDrop(
    for source: RadiusTabPresentationItem,
    at point: CGPoint,
    acceptedTargetItemID: String? = nil
  ) -> RadiusResolvedTabDrop? {
    let items =
      dragCanonicalItems.isEmpty
      ? presentationItemsInRootCoordinates()
      : dragCanonicalItems
    let projectsHeaderTop =
      sidebarScene?.projectsHeaderTop
      ?? CGFloat(metrics.sidebarHeaderHeight + metrics.emptyPinnedSectionHeight)
    let boundaryMaxY =
      chromeViews["projects-tabs-boundary"]
      .map { $0.convert($0.bounds, to: rootView).maxY }
      ?? projectsHeaderTop + CGFloat(metrics.projectsHeaderHeight + metrics.projectsBoundaryHeight)
    return RadiusTabDropResolver.tabDrop(
      source: source,
      point: point,
      state: state,
      items: items,
      projectsHeaderTop: projectsHeaderTop,
      projectsBoundaryMaxY: boundaryMaxY,
      acceptedTargetItemID: acceptedTargetItemID
    )
  }

  private func resolveGroupDrop(
    for source: RadiusTabPresentationItem,
    at point: CGPoint,
    acceptedTargetItemID: String?
  ) -> RadiusResolvedGroupDrop? {
    let items =
      dragCanonicalItems.isEmpty
      ? presentationItemsInRootCoordinates()
      : dragCanonicalItems
    let boundaryMaxY =
      chromeViews["projects-tabs-boundary"]
      .map { $0.convert($0.bounds, to: rootView).maxY }
      ?? CGFloat(metrics.sidebarHeaderHeight + metrics.projectsHeaderHeight)
    return RadiusTabDropResolver.groupDrop(
      source: source,
      point: point,
      state: state,
      items: items,
      projectsBoundaryMaxY: boundaryMaxY,
      acceptedTargetItemID: acceptedTargetItemID
    )
  }

  private func updateCollapsedGroupDwell(
    point: CGPoint,
    items: [RadiusTabPresentationItem],
    draggedItem: RadiusTabPresentationItem
  ) {
    guard draggedItem.kind == .tab || draggedItem.kind == .pinnedTab else {
      collapsedGroupDwellWorkItem?.cancel()
      collapsedGroupDwellWorkItem = nil
      collapsedGroupDwellID = nil
      return
    }
    let candidate = items.first { item in
      item.kind == .groupHeader && item.collapsed && item.groupId != draggedItem.groupId
        && item.frame.insetBy(dx: -4, dy: -4).contains(point)
    }
    guard let groupId = candidate?.groupId else {
      collapsedGroupDwellWorkItem?.cancel()
      collapsedGroupDwellWorkItem = nil
      collapsedGroupDwellID = nil
      return
    }
    guard collapsedGroupDwellID != groupId else { return }
    collapsedGroupDwellWorkItem?.cancel()
    collapsedGroupDwellID = groupId
    let workItem = DispatchWorkItem { [weak self] in
      guard let self,
        self.draggedItemID != nil,
        self.collapsedGroupDwellID == groupId,
        self.state.tabGroups.first(where: { $0.id == groupId })?.collapsed == true
      else { return }
      self.dragAllowedCollapsedGroupIDs.insert(groupId)
      self.emit(.groupCommand(groupId: groupId, command: .toggleCollapsed))
      self.collapsedGroupDwellWorkItem = nil
    }
    collapsedGroupDwellWorkItem = workItem
    DispatchQueue.main.asyncAfter(
      deadline: .now() + RadiusTabInteractionPolicy.radius.collapsedGroupOpenDelayMilliseconds
        / 1_000,
      execute: workItem
    )
  }

  private func presentationItemsInRootCoordinates() -> [RadiusTabPresentationItem] {
    presentationItems.map { item in
      guard let container = rowViews[item.id]?.superview else { return item }
      return RadiusTabPresentationItem(
        id: item.id,
        kind: item.kind,
        tabIds: item.tabIds,
        groupId: item.groupId,
        title: item.title,
        active: item.active,
        pinned: item.pinned,
        collapsed: item.collapsed,
        segments: item.segments,
        groupFaviconPreview: item.groupFaviconPreview,
        // The scene owns hit-test geometry. A row may still be animating from
        // a previous layout when the user presses; freezing that transient
        // frame makes an unrelated moving header capture the entire gesture.
        // Keep the live source frame for the ghost, never for destinations.
        frame: container.convert(item.frame, to: rootView)
      )
    }
  }

  @objc private func parentWindowWillClose() {
    detach()
  }

  @objc private func parentWindowWillEnterFullscreen() {
    enteringSystemFullscreen = true
    updateNativeWindowChrome()
  }

  @objc private func parentWindowFullscreenStateChanged() {
    enteringSystemFullscreen = false
    cancelPendingSplitResize(sendIntent: true, relayout: false)
    updateNativeWindowChrome()
    layoutChrome(animated: false)
  }

  @objc private func parentWindowDidResignKey() {
    setTabShortcutHintsHeld(false)
    // Showing the next profile's NSWindow resigns the source while its live
    // sidebar page is still sliding in the destination. This is a handoff, not
    // an outside click; hiding the source would revoke that presentation lease.
    let outgoingSpacePage = sidebarPageView.transitionOwner != nil
      && sidebarPageView.window !== parentWindow
    dismissWindowInteraction(preservingSidebar: outgoingSpacePage)
  }

  @objc private func applicationDidResignActive() {
    setTabShortcutHintsHeld(false)
    dismissTabHoverForInteraction()
  }

  private func dismissTabHoverForInteraction() {
    clearTabPointerHover()
    onNativeHoverInvalidated?()
    // The legacy renderer-owned path has no native invalidation callback.
    // Remove its panel synchronously instead of waiting for a leave reply.
    hoverCardSession?.dismiss()
    hoverCardSession = nil
  }

  private func dismissWindowInteraction(preservingSidebar: Bool) {
    dismissTabHoverForInteraction()
    cancelPendingSplitResize(sendIntent: true, relayout: true)
    cancelActiveTabDrag()
    if !preservingSidebar && !sidebarOverlayInteractionInProgress { _ = hideCollapsedSidebarOverlay() }
  }

  @objc private func accessibilityDisplayOptionsDidChange() {
    let next = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    if reducedMotion != next {
      reducedMotion = next
      if next { selectedTabRevealScroll.finish() }
      if next { finishDragLanding() }
      if next { sidebarPageView.transitionOwner?.cancel(); spaceTransition.cancel(); spacePageHost?.settle() }
    }
    // Increase Contrast also changes dot ink and the theme beneath it. Refresh
    // chrome even when Reduce Motion is unchanged; do not cancel a live swipe.
    layoutChrome(animated: false)
  }

  @objc private func tabScrollBoundsDidChange() {
    selectedTabRevealScroll.boundsDidChange()
    refreshSelectedTabIndicator()
    if let window = parentWindow { RadiusNativeSidebarPointer.reconcile(in: window) }
    refreshSelectionGlideGeometry()
    onNativeHoverInvalidated?()
    reconcileTabPointerHover()
    if isAttached, translateDragScrollGeometry() { reevaluateDragAfterScroll() }
    guard isAttached,
      // Selection reveal can synchronously notify while layoutChrome is
      // installing a NEW state. The cached viewport still belongs to the old
      // revision until that layout's final emit; never relabel it as current.
      lastGeometryLayoutRevision == state.singlePaneLayout.layoutRevision,
      lastGeometryNativeLayoutRevision == state.nativeLayoutRevision,
      let scene = sidebarScene,
      let browserGeometry = lastGeometryLayout
    else { return }
    if let geometry = prepareBrowserGeometry(
      browserGeometry,
      tearOutTargetLayout: makeTearOutTargetLayout(scene: scene),
      splitViewports: lastSplitViewports
    ) {
      // Scrolling only republishes tear-out targets for the unchanged panes.
      geometryHandler(geometry)
    }
    if tearOutTargetPreview != nil {
      applyTearOutTargetPreview(scene: scene, animated: false)
    }
  }

  private var pendingSpaceTargets: [String: String] = [:]

  private func beginSpaceCreation(fromOverdrag: Bool = false) {
    guard !spaceCreationActive, !state.spaceCreation.profiles.isEmpty,
      isSpacePresented, !state.contentFullscreen else { return }
    omniboxEditorView.dismissActiveSession()
    sidebarPageActions.dismiss()
    prepareSpacePageHost()
    spaceCreationActive = true
    spaceCreationEntering = true
    presentCreationHeader(translation: creationHeaderTranslation)
    spaceCreationView.begin(options: state.spaceCreation, dark: state.dark,
      sourceColor: state.spaces.first(where: { $0.active })?.color ?? state.accentColor,
      sourceLook: state.spaceLook,
      focusNameField: false)
    // Keep the outgoing URL controls mounted through the slide. Committing
    // creation chrome early removes their surface before it can move away.
    // Creation advances to a temporary page on the right, regardless of the
    // fixed + button's position in the footer.
    let focusDraft: () -> Void = { [weak self] in
      guard let self, self.spaceCreationActive, self.isSpacePresented else { return }
      self.spaceCreationEntering = false
      self.layoutChrome(animated: false)
      self.sourceView?.window?.makeFirstResponder(self.spaceCreationView.nameField)
    }
    let selected = spacePageHost?.select(spaceCreationPage, direction: 1,
      animated: !reducedMotion && sidebarPresented, targetSlot: fromOverdrag ? 1 : nil,
      motion: .creation, onFinish: focusDraft) ?? false
    if !selected { focusDraft() }
  }

  @objc private func openSpaceCreation() {
    guard addSpaceButton.isEnabled, !addSpaceButton.isHidden, !spaceCreationView.pending else { return }
    if spaceCreationActive {
      // Repeated clicks return focus to the existing draft, never discard it.
      sourceView?.window?.makeFirstResponder(spaceCreationView.nameField)
      return
    }
    beginSpaceCreation()
  }

  private func dismissSpaceCreation(animated: Bool = true, cancelPending: Bool = true) {
    spaceCreationView.dismissProfileInfo()
    guard spaceCreationActive || !spaceCreationView.isHidden else { return }
    if cancelPending && spaceCreationView.pending {
      // Retire the old command before opening another draft. Its eventual
      // success/failure must never dismiss or overwrite that newer form.
      let commands = pendingCommandActions.filter { $0.value == .createSpace }.map(\.key)
      for id in commands {
        pendingCommandActions.removeValue(forKey: id)
        pendingCommandTabIds.removeValue(forKey: id)
        pendingSpaceTargets.removeValue(forKey: id)
        pendingCommandOrder.removeAll { $0 == id }
      }
      emit(.cancelSpaceCreation(draftId: spaceCreationView.draftId))
    }
    spaceCreationActive = false
    spaceCreationEntering = false
    spaceCreationView.complete(error: nil)
    if let window = sourceView?.window,
      let editor = spaceCreationView.nameField.currentEditor(), window.firstResponder === editor {
      window.makeFirstResponder(nil)
    }
    layoutChrome(animated: false)
    let selected = spacePageHost?.select(sidebarPageView, direction: -1,
      animated: animated && !reducedMotion && sidebarPresented && isSpacePresented,
      motion: .creation,
      onFinish: { [weak self] in
        guard let self, !self.spaceCreationActive else { return }
        self.spaceCreationView.isHidden = true
      }) ?? false
    if !selected {
      if !animated { spacePageHost?.settle() }
      spaceCreationView.isHidden = true
    }
  }

  func updateAppUpdate(_ presentation: RadiusNativeAppUpdatePresentation) {
    guard appUpdatePresentation != presentation else { return }
    appUpdatePresentation = presentation
    layoutSidebarFooter()
  }

  private func layoutSidebarFooter() {
    let traceStart = performanceTrace.beginSpan()
    defer { performanceTrace.finishSpan(.sidebarFooter, startedAt: traceStart, nativeRevision: state.nativeRevision) }
    let creatingSpace = spaceCreationActive && !spaceCreationEntering
    let canCreateSpace = !state.spaceCreation.profiles.isEmpty && !state.contentFullscreen
    // The floating sidebar adds a trailing glass gutter, not content width.
    // Use the same stable width as the rows so the plus and dot centerline do
    // not jump when the presentation frame animates or a state echo relayouts.
    let footer = RadiusNativeSpacesLayout.footer(width: CGFloat(metrics.sidebarWidth), height: sidebarView.bounds.height,
      addSpaceVisible: canCreateSpace,
      updateVisible: appUpdatePresentation.visible)
    var addSpaceFrame = RadiusNativeSpacesLayout.utilityControlFrame(in: footer.addSpace)
    // Align the bubble with the address field and ordinary tab rows.
    addSpaceFrame.origin.x = CGFloat(metrics.sidebarWidth - metrics.normalRightInset) - addSpaceFrame.width
    addSpaceButton.frame = addSpaceFrame
    addSpaceButton.isHidden = !canCreateSpace
    addSpaceGlass.isHidden = !canCreateSpace
    addSpaceGlass.setControlFrame(addSpaceButton.frame)
    addSpaceGlass.updateControlAppearance(dark: state.dark)
    addSpaceButton.update(dark: state.dark, creatingSpace: creatingSpace,
      accent: NSColor.radiusHex(spaceCreationView.colorHex, fallback: .controlAccentColor),
      enabled: canCreateSpace && !spaceCreationView.pending)
    var updateFrame = footer.update
    let updateButtonFrame = RadiusNativeSpacesLayout.utilityControlFrame(in: updateFrame)
    updateFrame.origin.x += CGFloat(metrics.normalLeftInset) - updateButtonFrame.minX
    appUpdateControl.frame = updateFrame
    // Updates are window-level chrome, including while a temporary Space is open.
    appUpdateControl.update(appUpdatePresentation, dark: state.dark, pending: isCommandPending(.runAppUpdate))
    spacesView.frame = footer.spaces
    let displayedSpaces = creatingSpace
      ? state.spaces.map { RadiusNativeSpace(id: $0.id, name: $0.name, color: $0.color, active: false, icon: $0.icon, shortcut: $0.shortcut) }
      : state.spaces
    spacesView.update(spaces: displayedSpaces, dark: state.dark)
    RadiusNativeSidebarTooltips.update(in: [navigationControlsView, sidebarView, sidebarPageView])
  }

  @objc private func openDownloads() {
    emit(.openDownloads(
      anchorRect: downloadsControlView.convert(downloadsControlView.bounds, to: rootView)
    ))
  }

  @discardableResult
  private func emit(
    _ intent: RadiusNativeShellIntent,
    envelope suppliedEnvelope: RadiusNativeShellIntentEnvelope? = nil
  ) -> String {
    let envelope = suppliedEnvelope ?? currentIntentEnvelope()
    guard isSpacePresented else { return envelope.commandId }
    if intent.action == .activateTab || intent.action == .focusSplitCell {
      // Also cover keyboard/accessibility activation before command delivery.
      hoverCardSession?.dismiss()
      hoverCardSession = nil
    }
    pendingCommandActions[envelope.commandId] = intent.action
    if case .selectSpace(let id) = intent { pendingSpaceTargets[envelope.commandId] = id }
    if let targetTabId = intent.targetTabId {
      pendingCommandTabIds[envelope.commandId] = targetTabId
    }
    pendingCommandOrder.append(envelope.commandId)
    if pendingCommandOrder.count > 2_048 {
      let evictedCommandIds = Set(pendingCommandOrder.prefix(1_024))
      pendingTabRenames = pendingTabRenames.filter { !evictedCommandIds.contains($0.value.commandId) }
      refreshPendingRenameTitles()
      for commandId in pendingCommandOrder.prefix(1_024) {
        pendingCommandActions.removeValue(forKey: commandId)
        pendingSpaceTargets.removeValue(forKey: commandId)
        pendingCommandTabIds.removeValue(forKey: commandId)
      }
      pendingCommandOrder.removeFirst(1_024)
    }
    updatePendingCommandPresentation(for: intent.action, animated: false)
    performanceTrace.recordCommand(
      .commandEmission, commandId: envelope.commandId, action: intent.action.rawValue,
      nativeRevision: envelope.sourceNativeRevision,
      nativeLayoutRevision: envelope.sourceNativeLayoutRevision
    )
    intentDelivery.deliver(intent, envelope: envelope)
    return envelope.commandId
  }

  @discardableResult
  private func emitSplitResizeTransient(
    _ intent: RadiusNativeShellIntent,
    sessionId: String
  ) -> String {
    let envelope = currentIntentEnvelope()
    transientSplitResizeCommandSessions[envelope.commandId] = sessionId
    transientSplitResizeCommandOrder.append(envelope.commandId)
    if transientSplitResizeCommandOrder.count > 2_048 {
      for commandId in transientSplitResizeCommandOrder.prefix(1_024) {
        transientSplitResizeCommandSessions.removeValue(forKey: commandId)
      }
      transientSplitResizeCommandOrder.removeFirst(1_024)
    }
    performanceTrace.recordCommand(
      .commandEmission, commandId: envelope.commandId, action: intent.action.rawValue,
      nativeRevision: envelope.sourceNativeRevision,
      nativeLayoutRevision: envelope.sourceNativeLayoutRevision
    )
    intentDelivery.deliver(intent, envelope: envelope)
    return envelope.commandId
  }

  private func currentIntentEnvelope() -> RadiusNativeShellIntentEnvelope {
    intentEnvelope(for: state)
  }

  private func intentEnvelope(
    for state: RadiusNativeBrowserShellState
  ) -> RadiusNativeShellIntentEnvelope {
    RadiusNativeShellIntentEnvelope(
      sourceRevision: state.revision,
      sourceNativeRevision: state.nativeRevision,
      sourceNativeLayoutRevision: state.nativeLayoutRevision,
      shellId: state.shellId
    )
  }

  private func showCommandFailure(
    _ message: String,
    action: RadiusNativeIntentAction
  ) {
    // Keep native rollback and diagnostics, but never create user-facing UI.
    // The transport reports acknowledged failures through the gated Sentry path.
    NSLog("[RadiusNativeBrowserShell] %@ failed: %@", action.rawValue, message)
    commandFailureAction = action
    commandFailureMessage = message
  }

  private func clearCommandFailure() {
    commandFailureMessage = nil
    commandFailureAction = nil
  }

  private func schedulePendingProjectionTimeout(commandId: String) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
      guard let self,
        self.isAttached,
        self.pendingTabProjection?.commandId == commandId,
        self.pendingTabProjection?.acceptedNativeRevision == nil
      else { return }
      self.pendingTabProjection = nil
      let action = self.pendingCommandActions.removeValue(forKey: commandId) ?? .reorderTab
      self.pendingCommandTabIds.removeValue(forKey: commandId)
      self.pendingCommandOrder.removeAll { $0 == commandId }
      self.layoutChrome(animated: true)
      self.showCommandFailure("The tab change timed out.", action: action)
    }
  }
}

extension Array {
  fileprivate subscript(safe index: Index) -> Element? {
    indices.contains(index) ? self[index] : nil
  }
}
