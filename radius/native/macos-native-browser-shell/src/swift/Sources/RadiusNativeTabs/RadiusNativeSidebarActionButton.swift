import AppKit
import QuartzCore

/// Native Clear/section actions keep a stable hit target while providing the
/// same light/dark hover feedback as the surrounding Radius sidebar controls.
class RadiusNativeSidebarActionButton: NSButton, RadiusNativeSidebarPointerTarget {
  enum Surface { case plain, groupAction, raised, tile, toolbar, siteControl, urlBar, text, placeholder, accent }
  private var tracking: NSTrackingArea?
  private var hovered = false { didSet {
    RadiusNativeSidebarPointer.record(self, hovered: hovered)
    if hovered != oldValue { onHoverChanged?(hovered) }
  } }
  private var pressed = false
  private var keyboardFocused = false
  private var dark = false
  private var menuOpen = false
  private var surface: Surface = .plain
  var retainsDisabledHover: Bool { surface == .siteControl }
  var onFocusChanged: ((Bool) -> Void)?
  var onHoverChanged: ((Bool) -> Void)?
  var isPointerHovered: Bool { hovered }
  var isKeyboardFocused: Bool { keyboardFocused }
  var pointerHoverEnabled = true {
    didSet {
      guard pointerHoverEnabled != oldValue else { return }
      hovered = false
      updateTrackingAreas()
    }
  }
  var interactionReducedMotion = false { didSet { refreshPaint() } }
  var accentColor = NSColor(srgbRed: 10 / 255, green: 132 / 255, blue: 1, alpha: 1) {
    didSet { if surface == .accent { refreshPaint() } }
  }
  var leadingContentInset: CGFloat = 0 { didSet { needsDisplay = true } }
  var trailingContentInset: CGFloat = 0 { didSet { needsDisplay = true } }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    isBordered = false
    layer?.cornerRadius = 6
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func update(dark: Bool, surface: Surface = .plain) {
    self.dark = dark; self.surface = surface
    if surface == .raised { clipsToBounds = false }
    if surface == .text || surface == .placeholder || surface == .accent { (cell as? NSButtonCell)?.highlightsBy = [] }
    refreshPaint()
  }
  override func layout() {
    super.layout()
    updateShadowPath()
  }
  override var isEnabled: Bool { didSet { refreshPaint() } }
  override var mouseDownCanMoveWindow: Bool { false }
  override var alignmentRectInsets: NSEdgeInsets {
    // NSButton's standard bezel adds invisible, symbol-dependent alignment
    // outsets even when isBordered is false. Our tile layer fills the frame.
    surface == .plain || surface == .text ? super.alignmentRectInsets : NSEdgeInsets()
  }
  override func highlight(_ flag: Bool) {
    super.highlight(flag); pressed = flag; refreshPaint()
  }
  func setMenuOpen(_ open: Bool) {
    menuOpen = open
    setAccessibilityValue(open ? "Menu open" : "Menu closed")
    refreshPaint()
  }

  override func becomeFirstResponder() -> Bool {
    let accepted = super.becomeFirstResponder()
    if accepted { keyboardFocused = true; refreshPaint(); onFocusChanged?(true) }
    return accepted
  }
  override func resignFirstResponder() -> Bool {
    let accepted = super.resignFirstResponder()
    if accepted { keyboardFocused = false; refreshPaint(); onFocusChanged?(false) }
    return accepted
  }

  func reconcileSidebarPointerHover(at point: NSPoint?) {
    let next = pointerHoverEnabled && RadiusNativeSidebarPointer.contains(point, in: self)
    guard next != hovered else { return }
    hovered = next
    refreshPaint()
  }
  override func updateTrackingAreas() {
    if let tracking { removeTrackingArea(tracking) }
    // Unclipped AppKit controls can inherit a visibleRect larger than their
    // own bounds. Never let a shadow/animation container enlarge hover input.
    let visible = pointerHoverEnabled ? RadiusNativeSidebarPointer.hoverRect(for: self) : .zero
    let rect = visible.isEmpty ? .zero : visible
    let next = NSTrackingArea(rect: rect,
      options: [.mouseEnteredAndExited, .activeAlways], owner: self, userInfo: nil)
    addTrackingArea(next); tracking = next
    super.updateTrackingAreas()
    // Sidebar controls accept pointer feedback before a click activates the
    // window. Keep stationary-pointer reconciliation consistent with tracking.
    hovered = window.map { rect.contains(convert($0.mouseLocationOutsideOfEventStream, from: nil)) } ?? false
    refreshPaint()
  }
  override func mouseEntered(with event: NSEvent) { hovered = pointerHoverEnabled && !RadiusNativeSidebarPointer.hoverRect(for: self).isEmpty; refreshPaint() }
  override func mouseExited(with event: NSEvent) { hovered = false; refreshPaint() }
  override func mouseDown(with event: NSEvent) {
    pressed = true; refreshPaint()
    defer { pressed = false; refreshPaint() }
    super.mouseDown(with: event)
  }
  override func viewWillMove(toWindow newWindow: NSWindow?) {
    hovered = false; pressed = false; keyboardFocused = false; refreshPaint()
    if surface == .text { layer?.removeAnimation(forKey: kCATransition) }
    super.viewWillMove(toWindow: newWindow)
    if surface == .placeholder || surface == .accent { layer?.removeAnimation(forKey: "placeholder-hover") }
  }
  private func updateShadowPath() {
    guard let layer else { return }
    CATransaction.begin(); CATransaction.setDisableActions(true)
    layer.shadowPath = surface == .raised
      ? CGPath(roundedRect: bounds, cornerWidth: layer.cornerRadius, cornerHeight: layer.cornerRadius, transform: nil)
      : nil
    CATransaction.commit()
  }
  private func refreshPaint() {
    guard let layer else { return }
    let active = isEnabled && (hovered || pressed || menuOpen)
    let background: NSColor
    switch surface {
    case .accent:
      // Darken the palette accent so hover preserves its white-label contrast.
      background = accentColor.blended(withFraction: pressed ? 0.16 : active ? 0.08 : 0,
        of: .black) ?? accentColor
    case .text:
      background = .clear
    case .plain:
      background = active
        ? NSColor.white.withAlphaComponent(dark ? (pressed ? 0.04 : 0.08) : (pressed ? 0.25 : 0.5)) : .clear
    case .groupAction:
      let fill: RadiusNativeRGBA = active ? RadiusNativeTabChromeAppearance.groupHoverBackground(dark: dark) : .clear
      background = NSColor(cgColor: fill.chromeCGColor) ?? .clear
    case .urlBar:
      background = active
        ? NSColor(cgColor: RadiusNativeURLBarTheme(dark: dark).hover.chromeCGColor) ?? .clear : .clear
    case .raised:
      background = NSColor(calibratedWhite: dark
        ? (pressed ? 0.20 : active ? 0.35 : 0.29)
        : (pressed ? 0.88 : active ? 1 : 0.99), alpha: 1)
    case .tile:
      background = NSColor.labelColor.withAlphaComponent(active ? (pressed ? 0.16 : 0.12) : 0.06)
    case .toolbar:
      // A white hover wash disappears on page chrome. Use a neutral overlay
      // that darkens light headers and lightens dark headers instead.
      background = active
        ? (dark ? NSColor.white : NSColor.black).withAlphaComponent(
          dark ? (pressed ? 0.20 : 0.12) : (pressed ? 0.14 : 0.08)) : .clear
    case .siteControl:
      // Clicking and the temporary disabled/readback phase must not pulse the
      // row. Only pointer entry/exit changes its background; the icon confirms
      // the toggle. Keep hover responsive even while the setting is updating.
      background = hovered
        ? (dark ? NSColor.white : NSColor.black).withAlphaComponent(dark ? 0.12 : 0.08) : .clear
    case .placeholder:
      background = NSColor.white.withAlphaComponent(dark
        ? (active && pressed ? 0.16 : active ? 0.105 : 0.04)
        : (active && pressed ? 0.70 : active ? 0.50 : 0.20))
    }
    let previousBackground = layer.presentation()?.backgroundColor ?? layer.backgroundColor
    let backgroundChanged = layer.backgroundColor != background.cgColor
    CATransaction.begin(); CATransaction.setDisableActions(true)
    layer.backgroundColor = background.cgColor
    layer.borderWidth = surface == .raised ? 0.5 : 0
    layer.borderColor = NSColor.labelColor.withAlphaComponent(dark ? 0.3 : 0.25).cgColor
    if surface == .placeholder || surface == .accent {
      layer.borderWidth = keyboardFocused && isEnabled ? 1 : 0
      layer.borderColor = (surface == .accent ? NSColor.white : NSColor.keyboardFocusIndicatorColor).cgColor
      let text = (active || keyboardFocused)
        ? RadiusNativeTabAppearance.radiusDefaults.activeText(dark: dark)
        : RadiusNativeTabAppearance.radiusDefaults.secondaryText(dark: dark)
      contentTintColor = surface == .accent ? .white
        : isEnabled ? NSColor(cgColor: text.withAlpha(1).chromeCGColor) : .disabledControlTextColor
    }
    layer.shadowColor = NSColor.black.cgColor
    // The layer-backed button's shadow uses screen-oriented Y: positive drops
    // below the tile. Keep this independent of NSStackView's layout direction.
    layer.shadowOffset = CGSize(width: 0, height: 1)
    layer.shadowRadius = 2.5
    layer.shadowOpacity = surface == .raised && isEnabled && !pressed ? (dark ? 0.26 : 0.16) : 0
    if surface == .raised { layer.masksToBounds = false }
    updateShadowPath()
    if surface == .raised || surface == .tile || surface == .accent {
      contentTintColor = surface == .accent ? .white : isEnabled ? .labelColor : .disabledControlTextColor
      alphaValue = isEnabled ? 1 : 0.45
    }
    CATransaction.commit()
    if surface == .placeholder || surface == .accent {
      if interactionReducedMotion || !isEnabled { layer.removeAnimation(forKey: "placeholder-hover") }
      else if backgroundChanged {
        layer.removeAnimation(forKey: "placeholder-hover")
        if let previousBackground, window != nil, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
          let animation = CABasicAnimation(keyPath: "backgroundColor")
          animation.fromValue = previousBackground
          animation.toValue = background.cgColor
          animation.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
          animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
          layer.add(animation, forKey: "placeholder-hover")
        }
      }
    }
    if surface == .text {
      // Text-only actions get stronger foreground contrast, never a hover pill.
      // Keep font, alignment, and the section-owned visibility alpha unchanged.
      let color: NSColor = !isEnabled ? .disabledControlTextColor
        : (active || keyboardFocused) ? .labelColor : .secondaryLabelColor
      let next = NSAttributedString(string: title, attributes: [
        .font: font ?? NSFont.systemFont(ofSize: 12), .foregroundColor: color])
      if !attributedTitle.isEqual(to: next) {
        attributedTitle = next
        layer.removeAnimation(forKey: kCATransition)
        if isEnabled, window != nil, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
          let fade = CATransition()
          fade.type = .fade
          fade.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
          fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
          layer.add(fade, forKey: kCATransition)
        }
      }
    }
    if (surface == .toolbar || surface == .siteControl), backgroundChanged {
      layer.removeAnimation(forKey: "toolbar-hover")
      if let previousBackground, (isEnabled || surface == .siteControl), window != nil, !interactionReducedMotion,
        !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
        let animation = CABasicAnimation(keyPath: "backgroundColor")
        animation.fromValue = previousBackground
        animation.toValue = background.cgColor
        animation.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
        animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
        layer.add(animation, forKey: "toolbar-hover")
      }
    }
  }
}

/// A dotted project placeholder with the shared folder artwork and a centered label.
/// The contents are decorative so the full area remains one pointer/VoiceOver target.
final class RadiusNativeAddProjectButton: RadiusNativeSidebarActionButton {
  let projectIcon = NSImageView()
  let projectTitle = RadiusNativeTabLabel()
  private let dottedBorder = CAShapeLayer()

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    title = ""
    setButtonType(.momentaryChange)
    focusRingType = .none // The inset focus border preserves the row's measured outer bounds.
    layer?.cornerRadius = CGFloat(RadiusNativeTabMetrics.radiusDefaults.rowCornerRadius)
    dottedBorder.fillColor = nil
    dottedBorder.lineWidth = 1.5
    dottedBorder.lineCap = .round
    dottedBorder.lineDashPattern = [0, 5]
    layer?.addSublayer(dottedBorder)
    projectIcon.image = RadiusNativeProjectFolderIcon.image(expanded: false)
    projectIcon.imageScaling = .scaleProportionallyDown
    projectIcon.setAccessibilityElement(false)
    projectTitle.stringValue = "Add a project"
    projectTitle.font = .systemFont(ofSize: CGFloat(RadiusNativeTabAppearance.radiusDefaults.tabTitleFontSize), weight: .medium)
    projectTitle.lineBreakMode = .byTruncatingTail
    projectTitle.setAccessibilityElement(false)
    addSubview(projectIcon)
    addSubview(projectTitle)
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
    setAccessibilityLabel("Add a project")
    setAccessibilityHelp("Choose a folder to add as a project")
    setAccessibilityIdentifier("radius.native-shell.projects-empty.add-project")
    setAccessibilityChildren([])
    update(dark: false, surface: .placeholder)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { isEnabled }
  override var contentTintColor: NSColor? {
    didSet {
      projectIcon.alphaValue = isEnabled ? 1 : 0.45
      projectTitle.textColor = contentTintColor ?? .secondaryLabelColor
      CATransaction.begin(); CATransaction.setDisableActions(true)
      dottedBorder.strokeColor = (contentTintColor ?? .secondaryLabelColor)
        .withAlphaComponent(isEnabled ? 0.45 : 0.20).cgColor
      CATransaction.commit()
    }
  }
  override func layout() {
    super.layout()
    let iconSize: CGFloat = 28
    let gap: CGFloat = 8
    let contentTop = floor((bounds.height - iconSize - gap - projectTitle.lineHeight) / 2)
    projectIcon.frame = CGRect(x: floor(bounds.midX - iconSize / 2), y: contentTop,
      width: iconSize, height: iconSize)
    let titleWidth = min(max(0, bounds.width - 24),
      ceil((projectTitle.stringValue as NSString).size(withAttributes: [.font: projectTitle.font]).width))
    projectTitle.frame = CGRect(x: floor(bounds.midX - titleWidth / 2),
      y: projectIcon.frame.maxY + gap, width: titleWidth, height: projectTitle.lineHeight)
    CATransaction.begin(); CATransaction.setDisableActions(true)
    dottedBorder.frame = bounds
    let radius = max(0, (layer?.cornerRadius ?? 8) - dottedBorder.lineWidth / 2)
    dottedBorder.path = CGPath(roundedRect: bounds.insetBy(dx: 1, dy: 1),
      cornerWidth: radius, cornerHeight: radius, transform: nil)
    CATransaction.commit()
  }
  override func hitTest(_ point: NSPoint) -> NSView? {
    guard !isHidden, super.hitTest(point) != nil else { return nil }
    return self
  }
  override func resetCursorRects() {
    if isEnabled { addCursorRect(bounds, cursor: .pointingHand) }
  }
  override func accessibilityPerformPress() -> Bool {
    guard isEnabled else { return false }
    // The command disables this button synchronously while the picker opens.
    // Report the accepted press, not the now-disabled post-dispatch state.
    performClick(nil)
    return true
  }
  override func keyDown(with event: NSEvent) {
    if isEnabled && RadiusNativeTabKeyboardInteraction.activates(
      keyCode: event.keyCode, charactersIgnoringModifiers: event.charactersIgnoringModifiers) {
      performClick(nil)
    } else { super.keyDown(with: event) }
  }
}

/// Center icon-only section actions in their custom hover surface, without
/// the default button cell's rounded-bezel placement and pixel rounding.
final class RadiusNativeCenteredSidebarActionButton: RadiusNativeSidebarActionButton {
  override class var cellClass: AnyClass? {
    get { RadiusNativeCenteredSidebarImageCell.self }
    set { }
  }
}

final class RadiusNativeCenteredSidebarImageCell: NSButtonCell {
  /// Positive values move the artwork upward without moving the hit target.
  var imageVerticalOffset: CGFloat = 0

  override func imageRect(forBounds bounds: NSRect) -> NSRect {
    let size = image?.size ?? .zero
    let offset = controlView?.isFlipped == true ? -imageVerticalOffset : imageVerticalOffset
    return CGRect(x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2 + offset,
      width: size.width, height: size.height)
  }

  override func drawImage(_ image: NSImage, withFrame frame: NSRect, in controlView: NSView) {
    guard let button = controlView as? NSButton else {
      super.drawImage(image, withFrame: frame, in: controlView); return
    }
    let tint = button.isEnabled || !imageDimsWhenDisabled
      ? (button.contentTintColor ?? .controlTextColor) : .disabledControlTextColor
    let symbol = image.withSymbolConfiguration(.init(paletteColors: [tint])) ?? image
    // Draw the complete symbol canvas; NSButtonCell otherwise reapplies its
    // baseline/alignment-rect offsets after calculating the image rectangle.
    symbol.draw(in: imageRect(forBounds: controlView.bounds), from: .zero,
      operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
  }
}

/// Opt-in drawing for the Clear control only. Overriding NSButton drawing on
/// the shared class changes AppKit's layer orientation, including tile shadows.
final class RadiusNativePaddedSidebarActionButton: RadiusNativeSidebarActionButton {
  override class var cellClass: AnyClass? {
    get { RadiusNativeClearButtonCell.self }
    set { }
  }

  override func draw(_ dirtyRect: NSRect) {
    guard leadingContentInset > 0 || trailingContentInset > 0 else { super.draw(dirtyRect); return }
    // Inset only the native cell's paint, not its button/hit/hover rectangle.
    let inset = min(leadingContentInset, bounds.width)
    cell?.draw(withFrame: CGRect(x: bounds.minX + inset, y: bounds.minY,
      width: max(0, bounds.width - inset - trailingContentInset), height: bounds.height), in: self)
  }
}

/// Optical arrow adjustment only: retain AppKit's title layout and hit target.
final class RadiusNativeClearButtonCell: NSButtonCell {
  var imageHorizontalOffset: CGFloat = 1

  override func drawImage(_ image: NSImage, withFrame frame: NSRect, in controlView: NSView) {
    super.drawImage(image, withFrame: frame.offsetBy(dx: imageHorizontalOffset, dy: 0), in: controlView)
  }
}
