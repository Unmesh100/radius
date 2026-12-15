import AppKit

enum RadiusNativeRaisedSurfaceStyle {
  case tab
  case selectedTab
  case floatingPanel
}

enum RadiusNativeTabSurfaceComponents {
  case all
  case fill
}

/// Painted hover/panel finish and the opaque accessibility fallback for selection.
/// The selected tab uses a live native material instead of these gradients.
struct RadiusNativeTabSelectionPaint: Equatable {
  let fill: [RadiusNativeRGBA]
  let rim: [RadiusNativeRGBA]
  let shadows: [RadiusNativeShadowStyle]
  let rimWidth: CGFloat
  let bevel: [RadiusNativeRGBA]?

  static func resolve(dark: Bool, reduceTransparency: Bool, increaseContrast: Bool,
    appearance: RadiusNativeTabAppearance, style: RadiusNativeRaisedSurfaceStyle = .tab,
    components: RadiusNativeTabSurfaceComponents = .all) -> Self {
    let base = appearance.activeSurface(dark: dark)
    let panel = style == .floatingPanel
    let solid = reduceTransparency || increaseContrast
    let top = dark ? RadiusNativeRGBA(
      red: base.red + (1 - base.red) * 0.12,
      green: base.green + (1 - base.green) * 0.12,
      blue: base.blue + (1 - base.blue) * 0.12) : base
    let edge = dark ? RadiusNativeRGBA.white : .black
    // Hover sits on the existing glass as a quiet, flat wash. It must not
    // borrow selection's bright gradient or appear to be another raised tile.
    let hover = edge.withAlpha(dark ? 0.08 : 0.06)
    return .init(
      fill: solid ? [base.withAlpha(1), base.withAlpha(1), base.withAlpha(1)]
        : components == .fill ? [hover, hover, hover] : [
        top.withAlpha(panel ? (dark ? 0.76 : 0.90) : (dark ? 0.70 : 0.80)),
        base.withAlpha(dark ? 0.50 : 0.59),
        base.withAlpha(dark ? 0.62 : 0.69),
      ],
      rim: increaseContrast ? Array(repeating: edge.withAlpha(0.65), count: 3) : [
        .white.withAlpha(panel ? (dark ? 0.46 : 1) : (dark ? 0.34 : 0.94)),
        .white.withAlpha(dark ? 0.05 : 0.14),
        .black.withAlpha(panel ? (dark ? 0.38 : 0.18) : (dark ? 0.30 : 0.10)),
      ],
      shadows: panel ? [
        .init(blur: 2, offsetX: 0, offsetY: 1, color: .black.withAlpha(dark ? 0.32 : 0.14)),
        .init(blur: 18, offsetX: 0, offsetY: 4, color: .black.withAlpha(dark ? 0.26 : 0.12)),
      ] : [
        .init(blur: 1, offsetX: 0, offsetY: 1, color: .black.withAlpha(dark ? 0.22 : 0.08)),
        .init(blur: 6, offsetX: 0, offsetY: 2, color: .black.withAlpha(dark ? 0.18 : 0.07)),
      ],
      rimWidth: panel ? 1.5 : 1,
      // A fixed-width inner bevel makes the tab finish legible at panel scale.
      // Keep the center clear; accessibility modes use a simple solid surface.
      bevel: panel && !solid ? [
        .white.withAlpha(dark ? 0.26 : 0.65), .white.withAlpha(0),
        .black.withAlpha(0), .black.withAlpha(dark ? 0.22 : 0.08),
      ] : nil)
  }
}

@MainActor
final class RadiusNativeTabSelectionSurface: NSView {
  private let fill = CAGradientLayer()
  private var fillExclusionMask: CAShapeLayer?
  private var fillExclusionFrame: CGRect?
  private var fillExclusionRadius: CGFloat = 0
  private var rim: CAGradientLayer?
  private var rimMask: CAShapeLayer?
  private var shadows: [CALayer] = []
  private var bevel: CAGradientLayer?
  private var selected = false
  private var dark = false
  private var visualStyle = RadiusNativeTabAppearance.radiusDefaults
  private var surfaceStyle = RadiusNativeRaisedSurfaceStyle.tab
  private var radius: CGFloat = 12
  private var currentPaint: RadiusNativeTabSelectionPaint?
  private var components = RadiusNativeTabSurfaceComponents.all
  private var paintedComponents: RadiusNativeTabSurfaceComponents?
  private var paintedSurfaceStyle: RadiusNativeRaisedSurfaceStyle?
  private(set) var glassView: RadiusNativeGlassEffectView?
  var debugFillColors: [CGColor]? { fill.isHidden ? nil : fill.colors as? [CGColor] }

  /// Replace only the pixels already covered by the moving selection. Keep
  /// every uncovered hover pixel at full opacity, including transparent icons.
  func excludeFill(under surface: NSView?, cornerRadius: CGFloat = 0) {
    let frame = surface.flatMap { $0.isHiddenOrHasHiddenAncestor ? nil : convert($0.bounds, from: $0) }
    guard frame != fillExclusionFrame || cornerRadius != fillExclusionRadius else { return }
    fillExclusionFrame = frame
    fillExclusionRadius = cornerRadius
    CATransaction.begin(); CATransaction.setDisableActions(true)
    updateFillExclusion()
    CATransaction.commit()
  }

  private func updateFillExclusion() {
    guard let frame = fillExclusionFrame, frame.intersects(bounds) else {
      fill.mask = nil
      return
    }
    let mask = fillExclusionMask ?? {
      let layer = CAShapeLayer()
      fillExclusionMask = layer
      return layer
    }()
    let path = CGMutablePath()
    path.addRect(bounds)
    path.addRoundedRect(in: frame, cornerWidth: fillExclusionRadius, cornerHeight: fillExclusionRadius)
    mask.frame = bounds
    mask.fillRule = .evenOdd
    mask.path = path
    fill.mask = mask
  }

  private func ensureRim() -> (CAGradientLayer, CAShapeLayer) {
    if let rim, let rimMask { return (rim, rimMask) }
    let gradient = CAGradientLayer()
    gradient.startPoint = .init(x: 0.5, y: 0)
    gradient.endPoint = .init(x: 0.5, y: 1)
    gradient.locations = [0, 0.55, 1]
    gradient.isHidden = true
    let mask = CAShapeLayer()
    mask.fillColor = nil
    mask.strokeColor = NSColor.black.cgColor
    mask.lineWidth = 1
    gradient.mask = mask
    layer?.addSublayer(gradient)
    rim = gradient
    rimMask = mask
    return (gradient, mask)
  }

  private func ensureShadows(count: Int) -> [CALayer] {
    while shadows.count < count {
      let shadow = CALayer()
      shadow.isHidden = true
      layer?.insertSublayer(shadow, below: fill)
      shadows.append(shadow)
    }
    return shadows
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    identifier = .init("radius.tab.selection-surface")
    wantsLayer = true
    clipsToBounds = false
    layer?.masksToBounds = false
    setAccessibilityElement(false)
    fill.startPoint = .init(x: 0.5, y: 0)
    fill.endPoint = .init(x: 0.5, y: 1)
    fill.locations = [0, 0.55, 1]
    fill.masksToBounds = true
    fill.isHidden = true
    layer?.addSublayer(fill)
    NSWorkspace.shared.notificationCenter.addObserver(self,
      selector: #selector(refreshEnvironment),
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  deinit { NSWorkspace.shared.notificationCenter.removeObserver(self) }

  override var isFlipped: Bool { true }
  override var wantsDefaultClipping: Bool { false }
  override var wantsUpdateLayer: Bool { true }
  override func makeBackingLayer() -> CALayer { CALayer() }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func isAccessibilityElement() -> Bool { false }

  func configure(selected: Bool, dark: Bool, cornerRadius: CGFloat,
    appearance: RadiusNativeTabAppearance, style: RadiusNativeRaisedSurfaceStyle = .tab,
    components: RadiusNativeTabSurfaceComponents = .all) {
    self.selected = selected
    self.components = components
    self.dark = dark
    visualStyle = appearance
    if surfaceStyle != style { surfaceStyle = style; needsLayout = true }
    if radius != cornerRadius { radius = cornerRadius; needsLayout = true }
    refreshEnvironment()
  }

  @objc private func refreshEnvironment() {
    applyEnvironment(
      reduceTransparency: NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency,
      increaseContrast: NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast)
  }

  func applyEnvironment(reduceTransparency: Bool, increaseContrast: Bool) {
    let paint = selected ? RadiusNativeTabSelectionPaint.resolve(dark: dark,
      reduceTransparency: reduceTransparency, increaseContrast: increaseContrast,
      appearance: visualStyle, style: surfaceStyle, components: components) : nil
    guard paint != currentPaint || components != paintedComponents ||
      surfaceStyle != paintedSurfaceStyle else { return }
    currentPaint = paint
    paintedComponents = components
    paintedSurfaceStyle = surfaceStyle
    // The row's existing 80 ms opacity animation owns motion, including its
    // interruption and Reduced Motion path. Never start per-layer animations.
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let nativeSelection = paint != nil && surfaceStyle == .selectedTab && components == .all &&
      !reduceTransparency && !increaseContrast
    if surfaceStyle == .selectedTab && components == .fill {
      // A newly created active row can be handed to the shared glide after
      // initialization. Retire its standalone effect rather than retaining one
      // hidden material per formerly selected tab.
      glassView?.removeFromSuperview()
      glassView = nil
    }
    if nativeSelection {
      if glassView == nil {
        // Only the shared selection and standalone drag replicas need an effect.
        // Hover fills never allocate a backdrop filter for every sidebar row.
        let glass = RadiusNativeGlassEffectView(frame: bounds, placement: .overlay, cornerRadius: radius)
        addSubview(glass)
        glassView = glass
      }
      glassView?.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
      glassView?.applyEnvironment(reduceTransparency: false, increaseContrast: false)
    }
    glassView?.isHidden = !nativeSelection
    let rimWasHidden = rim?.isHidden ?? true
    let bevelWasHidden = bevel?.isHidden ?? true
    let shadowsWereHidden = !shadows.contains(where: { !$0.isHidden })
    let wantsChrome = paint != nil && components != .fill && !nativeSelection
    fill.isHidden = paint == nil || nativeSelection
    if let paint {
      fill.colors = paint.fill.map(\.chromeCGColor)
      if wantsChrome {
        let (rimLayer, maskLayer) = ensureRim()
        rimLayer.isHidden = false
        rimLayer.colors = paint.rim.map(\.chromeCGColor)
        if maskLayer.lineWidth != paint.rimWidth { maskLayer.lineWidth = paint.rimWidth; needsLayout = true }
        if let colors = paint.bevel {
          if bevel == nil {
            let gradient = CAGradientLayer()
            gradient.name = "radius.surface.inner-bevel"
            gradient.startPoint = .init(x: 0.5, y: 0)
            gradient.endPoint = .init(x: 0.5, y: 1)
            gradient.masksToBounds = true
            layer?.insertSublayer(gradient, below: rimLayer)
            bevel = gradient
            needsLayout = true
          }
          bevel?.colors = colors.map(\.chromeCGColor)
        }
        let shadowLayers = ensureShadows(count: paint.shadows.count)
        for (index, layer) in shadowLayers.enumerated() {
          if index < paint.shadows.count {
            let shadow = paint.shadows[index]
            layer.isHidden = false
            layer.shadowColor = shadow.color.withAlpha(1).chromeCGColor
            layer.shadowOpacity = Float(shadow.color.alpha)
            layer.shadowRadius = shadow.blur / 2
            layer.shadowOffset = .init(width: shadow.offsetX, height: shadow.offsetY)
          } else {
            layer.isHidden = true
          }
        }
      } else {
        rim?.isHidden = true
        for shadow in shadows { shadow.isHidden = true }
      }
    } else {
      rim?.isHidden = true
      for shadow in shadows { shadow.isHidden = true }
    }
    bevel?.isHidden = paint?.bevel == nil || !wantsChrome
    if (rimWasHidden && rim?.isHidden == false)
      || (bevelWasHidden && bevel?.isHidden == false)
      || (shadowsWereHidden && shadows.contains(where: { !$0.isHidden })) {
      needsLayout = true
    }
    CATransaction.commit()
  }

  override func layout() {
    super.layout()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer?.masksToBounds = false
    layer?.cornerRadius = radius
    glassView?.frame = bounds
    glassView?.setCornerRadius(radius)
    if fill.frame != bounds { fill.frame = bounds }
    if fill.cornerRadius != radius { fill.cornerRadius = radius }
    updateFillExclusion()
    if let rim, let rimMask, !rim.isHidden {
      rim.frame = bounds
      rimMask.frame = bounds
      let inset = rimMask.lineWidth / 2
      let edge = bounds.insetBy(dx: inset, dy: inset)
      rimMask.path = CGPath(roundedRect: edge, cornerWidth: max(0, radius - inset),
        cornerHeight: max(0, radius - inset), transform: nil)
    }
    if let bevel, !bevel.isHidden {
      let lineWidth = rimMask?.lineWidth ?? 1
      bevel.frame = bounds.insetBy(dx: lineWidth, dy: lineWidth)
      bevel.cornerRadius = max(0, radius - lineWidth)
      // Do not stretch a 6-point highlight over the entire results list.
      let height = max(12, bevel.bounds.height)
      bevel.locations = [0, NSNumber(value: Double(6 / height)),
        NSNumber(value: Double(1 - 4 / height)), 1]
    }
    if shadows.contains(where: { !$0.isHidden }) {
      let outline = CGPath(roundedRect: bounds, cornerWidth: radius, cornerHeight: radius, transform: nil)
      for shadow in shadows where !shadow.isHidden {
        shadow.frame = bounds
        shadow.shadowPath = outline
      }
    }
    CATransaction.commit()
  }
}
