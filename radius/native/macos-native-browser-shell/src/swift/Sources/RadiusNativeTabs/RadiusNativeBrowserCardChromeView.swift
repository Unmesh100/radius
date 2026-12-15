import AppKit
import QuartzCore

/// A passive host-owned paint surface, not a browser content container. The
/// global mask excludes hosted content; no guest view/layer is changed here.
final class RadiusNativeBrowserCardChromeView: NSView {
  private let lowGraphics: Bool
  private var current: RadiusNativeBrowserCardChromePlan?
  private var cards: [String: RadiusNativeBrowserCardLayerGroup] = [:]
  private var headerAppearances: [String: RadiusNativePaneHeaderAppearance] = [:]
  private let contentExclusionMask = CAShapeLayer()
  private let focusContainer = CALayer()
  private let focusOuter = CAShapeLayer()

  convenience override init(frame: NSRect) {
    self.init(frame: frame, lowGraphics: RadiusNativeLowGraphics.enabled)
  }

  init(frame: NSRect, lowGraphics: Bool) {
    self.lowGraphics = lowGraphics
    super.init(frame: frame)
    wantsLayer = true
    if !lowGraphics {
      layer?.mask = contentExclusionMask
      contentExclusionMask.fillColor = NSColor.black.cgColor
    }
    focusOuter.fillRule = .evenOdd
    focusContainer.addSublayer(focusOuter)
    layer?.addSublayer(focusContainer)
    isHidden = true; setAccessibilityElement(false); setAccessibilityHidden(true)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func accessibilityChildren() -> [Any]? { [] }

  func update(_ plan: RadiusNativeBrowserCardChromePlan?, force: Bool = false) {
    guard force || current != plan else { return }
    current = plan
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    guard let plan else {
      for group in cards.values { group.removeFromSuperlayer() }
      cards.removeAll(); focusContainer.isHidden = true; isHidden = true
      return
    }
    let scale = window?.backingScaleFactor ?? 2
    if lowGraphics {
      let hasVisibleChrome = plan.focusRing != nil || plan.cards.contains {
        $0.header != nil || $0.separator != nil || ($0.borderWidth > 0 && $0.border.alpha > 0)
      }
      if !hasVisibleChrome {
        for group in cards.values { group.removeFromSuperlayer() }
        cards.removeAll(); focusContainer.isHidden = true; isHidden = true
        return
      }
      isHidden = false
    } else {
      isHidden = false
      contentExclusionMask.frame = bounds; contentExclusionMask.path = plan.paintPath
      contentExclusionMask.contentsScale = scale
    }
    let keys = Set(plan.cards.map(\.key))
    for key in cards.keys.filter({ !keys.contains($0) }) { cards.removeValue(forKey: key)?.removeFromSuperlayer() }
    for (index, card) in plan.cards.enumerated() {
      let group = cards[card.key] ?? RadiusNativeBrowserCardLayerGroup(lowGraphics: lowGraphics)
      if cards[card.key] == nil {
        cards[card.key] = group
        if let layer { group.attach(to: layer) }
      }
      group.layer.zPosition = CGFloat(index)
      group.update(card, bounds: bounds, scale: scale)
      group.updateHeaderAppearance(headerAppearances[card.key], animated: false)
    }
    focusContainer.frame = bounds; focusContainer.zPosition = CGFloat(plan.cards.count)
    focusContainer.isHidden = plan.focusRing == nil
    // The parent content-exclusion mask already protects the sidebar, chat and
    // guest pixels. A second clip at the old shared card frame cuts off the
    // outline when split panes use the more compact outer margins.
    focusOuter.frame = bounds; focusOuter.contentsScale = scale
    if let focus = plan.focusRing {
      focusOuter.path = focus.path
      focusOuter.fillColor = focus.accent.chromeCGColor
    }
  }

  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties(); refreshBacking()
  }

  /// No path/mask rebuild and no viewport, layout or focus mutation.
  func setHeaderAppearance(_ appearance: RadiusNativePaneHeaderAppearance?, key: String, animated: Bool) {
    guard headerAppearances[key] != appearance else { return }
    headerAppearances[key] = appearance
    cards[key]?.updateHeaderAppearance(appearance, animated: animated && window != nil)
  }

  func retainHeaderAppearances(keys: Set<String>) {
    for key in Array(headerAppearances.keys) where !keys.contains(key) {
      setHeaderAppearance(nil, key: key, animated: false)
    }
  }

  func debugHeaderColor(key: String) -> CGColor? { cards[key]?.debugHeaderColor }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow(); refreshBacking()
  }

  private func refreshBacking() {
    // Backing changes refresh raster geometry, not native presentation authority.
    // A pending/rejected viewport update may have hidden the last accepted plan.
    let wasHidden = isHidden
    update(current, force: true)
    isHidden = wasHidden
  }
}

@MainActor
private final class RadiusNativeBrowserCardLayerGroup {
  private let lowGraphics: Bool
  let layer = CALayer()
  private let body = CALayer()
  private let bodyClip = CAShapeLayer()
  private let fill = CAShapeLayer()
  private let border = CAShapeLayer()
  private let header = CALayer()
  private let headerClip = CAShapeLayer()
  private let headerFill = CAShapeLayer()
  private let topEdge = CAShapeLayer()
  private let bottomEdge = CAShapeLayer()
  private let separator = CAShapeLayer()
  private let shadows = RadiusNativeCardShadowLayers()
  private var current: RadiusNativeBrowserCardPaint?
  private var currentBounds: CGRect?
  private var currentScale: CGFloat?
  var debugHeaderColor: CGColor? { headerFill.fillColor }

  func updateHeaderAppearance(_ appearance: RadiusNativePaneHeaderAppearance?, animated: Bool) {
    guard let current else { return }
    RadiusNativePaneHeaderMotion.fill(headerFill,
      color: appearance?.background.cgColor ?? current.headerFill.chromeCGColor, animated: animated && !lowGraphics)
    CATransaction.begin(); CATransaction.setDisableActions(true)
    topEdge.isHidden = lowGraphics || appearance != nil
    bottomEdge.isHidden = lowGraphics || appearance != nil
    CATransaction.commit()
  }

  init(lowGraphics: Bool = RadiusNativeLowGraphics.enabled) {
    self.lowGraphics = lowGraphics
    if lowGraphics {
      fill.isHidden = true; topEdge.isHidden = true; bottomEdge.isHidden = true
      body.addSublayer(header); body.addSublayer(separator); body.addSublayer(border)
      header.addSublayer(headerFill)
      border.fillColor = nil; layer.addSublayer(body)
    } else {
      for mask in [bodyClip, headerClip] { mask.fillColor = NSColor.black.cgColor }
      body.mask = bodyClip; header.mask = headerClip
      body.addSublayer(fill); body.addSublayer(header); body.addSublayer(separator); body.addSublayer(border)
      header.addSublayer(headerFill); header.addSublayer(topEdge); header.addSublayer(bottomEdge)
      topEdge.fillRule = .evenOdd; bottomEdge.fillRule = .evenOdd
      border.fillColor = nil; layer.addSublayer(body)
      shadows.layer.zPosition = -1
    }
  }

  func attach(to parent: CALayer) {
    if !lowGraphics { parent.addSublayer(shadows.layer) }
    parent.addSublayer(layer)
  }

  func removeFromSuperlayer() {
    layer.removeFromSuperlayer()
    shadows.layer.removeFromSuperlayer()
  }

  func update(_ card: RadiusNativeBrowserCardPaint, bounds: CGRect, scale: CGFloat) {
    guard current != card || currentBounds != bounds || currentScale != scale else { return }
    current = card; currentBounds = bounds; currentScale = scale
    layer.frame = bounds; body.frame = bounds; header.frame = bounds
    if lowGraphics {
      for shape in [border, headerFill, separator] {
        shape.frame = bounds; shape.contentsScale = scale
      }
      border.isHidden = card.borderWidth <= 0 || card.border.alpha == 0
      if !border.isHidden {
        border.path = CGPath(rect: card.frame.insetBy(dx: card.borderWidth / 2, dy: card.borderWidth / 2), transform: nil)
        border.lineWidth = card.borderWidth; border.strokeColor = card.border.chromeCGColor
      }
      header.isHidden = card.header == nil
      separator.isHidden = card.separator == nil
      if let rect = card.separator { separator.path = CGPath(rect: rect, transform: nil); separator.fillColor = card.separatorColor.chromeCGColor }
      if let rect = card.header {
        headerFill.path = CGPath(rect: rect, transform: nil)
        headerFill.fillColor = card.headerFill.chromeCGColor
      }
      return
    }
    for shape in [bodyClip, fill, border, headerClip, headerFill, topEdge, bottomEdge, separator] {
      shape.frame = bounds; shape.contentsScale = scale
    }
    let path = RadiusNativeBrowserCardPath.rounded(card.frame, radius: card.radius)
    bodyClip.path = path; fill.path = path; fill.fillColor = card.fill.chromeCGColor
    border.isHidden = card.borderWidth <= 0 || card.border.alpha == 0
    border.path = RadiusNativeBrowserCardPath.rounded(card.frame.insetBy(dx: card.borderWidth/2, dy: card.borderWidth/2), radius: card.radius-card.borderWidth/2)
    border.lineWidth = card.borderWidth; border.strokeColor = card.border.chromeCGColor
    header.isHidden = card.header == nil
    separator.isHidden = card.separator == nil
    if let rect = card.separator { separator.path = CGPath(rect: rect, transform: nil); separator.fillColor = card.separatorColor.chromeCGColor }
    if let rect = card.header {
      let headerRadius = max(0, card.radius-card.borderWidth)
      let headerPath = RadiusNativeBrowserCardPath.topRounded(rect, radius: headerRadius)
      headerClip.path = headerPath; headerFill.path = headerPath; headerFill.fillColor = card.headerFill.chromeCGColor
      let paddingBox = CGRect(x: rect.minX, y: rect.minY, width: rect.width, height: max(0, rect.height-(card.separator == nil ? 0 : 1)))
      topEdge.path = RadiusNativeBrowserCardPath.insetEdge(paddingBox, offsetY: 1, radius: headerRadius)
      bottomEdge.path = RadiusNativeBrowserCardPath.insetEdge(paddingBox, offsetY: -1, radius: headerRadius)
      topEdge.fillColor = card.topEdge.chromeCGColor; bottomEdge.fillColor = card.bottomEdge.chromeCGColor
    }
    shadows.update(styles: card.shadows, frame: card.frame, radius: card.shadowRadius, bounds: bounds, scale: scale)
  }
}

/// Shared by resting cards and retained drag presentation. No separate lift
/// opacity, blur, offset, or corner-radius approximation.
@MainActor final class RadiusNativeCardShadowLayers {
  let layer = CALayer()
  private(set) var shadows: [CALayer] = []
  func update(styles: [RadiusNativeShadowStyle], frame: CGRect, radius: CGFloat, bounds: CGRect, scale: CGFloat) {
    layer.frame = bounds
    while shadows.count > styles.count { shadows.removeLast().removeFromSuperlayer() }
    while shadows.count < styles.count {
      let shadow = CALayer(); shadows.append(shadow); layer.addSublayer(shadow)
    }
    for (index, style) in styles.enumerated() {
      let shadow = shadows[index]; shadow.frame = bounds; shadow.contentsScale = scale
      shadow.shadowPath = RadiusNativeBrowserCardPath.rounded(frame, radius: radius)
      shadow.shadowColor = style.color.withAlpha(1).chromeCGColor
      shadow.shadowOpacity = Float(style.color.alpha)
      shadow.shadowOffset = CGSize(width: style.offsetX, height: style.offsetY)
      shadow.shadowRadius = style.blur/2
    }
  }
}

/// Shadows only, outside every moving card. The compositor still owns all page
/// pixels; this layer never adds a background, border, focus ring or hit target.
@MainActor final class RadiusNativePaneDragShadows: NSView {
  private let styles: [String: RadiusNativeBrowserCardPaint]
  private let outer: CGRect
  private let mask = CAShapeLayer()
  private var groups: [String: RadiusNativeCardShadowLayers] = [:]
  private var lastFrames: [String: CGRect] = [:]
  private var lastScale: CGFloat = 0
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  init(styles: [String: RadiusNativeBrowserCardPaint], outer: CGRect, bounds: CGRect) {
    self.styles = styles; self.outer = outer
    super.init(frame: bounds)
    wantsLayer = true; layer?.mask = mask; layer?.zPosition = 9998
    setAccessibilityHidden(true)
    setAccessibilityIdentifier("radius.pane-drag-shadows")
    for (id, style) in styles where !style.shadows.isEmpty {
      let group = RadiusNativeCardShadowLayers()
      groups[id] = group; layer?.addSublayer(group.layer)
    }
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func present(_ frames: [String: CGRect], in root: NSView) {
    if superview !== root { root.addSubview(self, positioned: .above, relativeTo: nil) }
    let scale = root.window?.backingScaleFactor ?? 2
    guard frames != lastFrames || scale != lastScale else { return }
    lastFrames = frames; lastScale = scale
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    let paintBounds = outer.insetBy(dx: -RadiusNativeBrowserGeometryEngine.outerInset,
      dy: -RadiusNativeBrowserGeometryEngine.outerInset).intersection(bounds)
    var exterior = CGPath(rect: paintBounds, transform: nil)
    // Subtraction (not even-odd holes) also excludes overlapping moving panes.
    for (id, frame) in frames where frame.intersects(paintBounds) {
      exterior = exterior.subtracting(RadiusNativeBrowserCardPath.rounded(frame, radius: styles[id]?.radius ?? RadiusNativePageCorners.radius))
    }
    mask.frame = bounds; mask.path = exterior; mask.contentsScale = scale
    for (id, group) in groups {
      guard let rect = frames[id], rect.intersects(paintBounds), let style = styles[id] else {
        group.layer.isHidden = true; continue
      }
      group.layer.isHidden = false
      group.update(styles: style.shadows, frame: rect, radius: style.shadowRadius, bounds: bounds, scale: scale)
    }
  }
}
