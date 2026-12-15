import AppKit

/// Presentation-only task annotations. Never changes native tab ordering or focus.
final class RadiusNativeChatIndicatorsView: NSButton {
  var onOpen: (() -> Void)?
  private var annotation: RadiusNativeChatIndicators?
  private var compact = false
  override var isFlipped: Bool { true }
  init() {
    super.init(frame: .zero)
    isBordered = false; title = ""; target = self; action = #selector(openInspector)
    setAccessibilityLabel("Open chat details")
    isHidden = true
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  @objc private func openInspector() { onOpen?() }
  func apply(_ state: RadiusNativeChatIndicators?) {
    guard self.annotation != state else { return }
    self.annotation = state
    isHidden = state?.pullRequest == nil
    toolTip = state?.tooltip
    setAccessibilityLabel("Open chat details. \(state?.tooltip ?? "")")
    needsDisplay = true
  }
  /// Reserves space before close/audio controls, including when they are hidden.
  func layoutBadge(title: CGRect, pinnedIcon: CGRect? = nil, trailingLimit: CGFloat? = nil) -> CGRect {
    guard !isHidden else { return title }
    compact = pinnedIcon != nil
    if let icon = pinnedIcon {
      frame = CGRect(x: icon.maxX - 5, y: icon.minY - 5, width: 12, height: 12)
      return title
    }
    let width: CGFloat = 18
    let trailing = min(title.maxX, trailingLimit ?? title.maxX)
    frame = CGRect(x: max(title.minX, trailing - width), y: title.midY - 10, width: width, height: 20)
    return CGRect(x: title.minX, y: title.minY, width: max(0, frame.minX - title.minX - 4), height: title.height)
  }
  override func draw(_ dirtyRect: NSRect) {
    guard let state = annotation, let status = state.pullRequest, let context = NSGraphicsContext.current?.cgContext else { return }
    if isHighlighted {
      NSColor.controlAccentColor.withAlphaComponent(0.12).setFill()
      NSBezierPath(roundedRect: bounds, xRadius: 4, yRadius: 4).fill()
    }
    let rect = compact ? bounds.insetBy(dx: 1, dy: 1) : CGRect(x: 1, y: 3, width: 14, height: 14)
    let glyph = Self.pullRequestGlyph(state: state.pullRequestState, status: status)
    drawPullRequest(in: rect, glyph: glyph, status: status, context: context)
  }

  nonisolated static func pullRequestGlyph(state: String?, status: String) -> RadiusNativeTabChromeGlyph {
    switch state ?? status {
    case "merged": .gitMerge
    case "closed": .gitPullRequestClosed
    case "draft": .gitPullRequestDraft
    default: .gitPullRequest
    }
  }

  private func drawPullRequest(in rect: CGRect, glyph: RadiusNativeTabChromeGlyph, status: String, context: CGContext) {
    // Match the Summary palette and keep the base icon tied to the PR lifecycle.
    let red = RadiusNativeRGBA.rgb255(211, 79, 83).chromeCGColor
    let stroke: CGColor = switch status {
    case "merged": RadiusNativeRGBA.rgb255(152, 99, 206).chromeCGColor
    case "closed": red
    default: NSColor.secondaryLabelColor.cgColor
    }
    let dot: CGColor? = switch status {
    case "ready": RadiusNativeRGBA.rgb255(41, 153, 101).chromeCGColor
    case "pending", "queued": RadiusNativeRGBA.rgb255(194, 148, 43).chromeCGColor
    case "failed": red
    default: nil
    }
    guard let dot else {
      drawGlyph(glyph, in: rect, stroke: stroke, alpha: status == "unknown" ? 0.55 : 1, context: context)
      return
    }

    let unit = rect.width / 16
    let dotRect = CGRect(x: rect.maxX - 5 * unit, y: rect.maxY - 5 * unit, width: 6 * unit, height: 6 * unit)
    context.saveGState()
    context.beginTransparencyLayer(auxiliaryInfo: nil)
    drawGlyph(glyph, in: rect, stroke: stroke, context: context)
    // Cut the gap out of the glyph layer so any tab background shows through.
    context.setBlendMode(.clear)
    context.fillEllipse(in: dotRect.insetBy(dx: -unit, dy: -unit))
    context.setBlendMode(.normal)
    context.setFillColor(dot)
    context.fillEllipse(in: dotRect)
    context.endTransparencyLayer()
    context.restoreGState()
  }

  private func drawGlyph(
    _ glyph: RadiusNativeTabChromeGlyph, in rect: CGRect,
    stroke: CGColor = NSColor.secondaryLabelColor.cgColor, alpha: CGFloat = 1, context: CGContext
  ) {
    context.saveGState()
    defer { context.restoreGState() }
    context.translateBy(x: rect.minX, y: rect.minY)
    let scale = rect.width / glyph.viewBox
    context.scaleBy(x: scale, y: scale)
    context.setAlpha(alpha)
    context.setStrokeColor(stroke)
    context.setLineWidth(2)
    context.setLineCap(.round)
    context.setLineJoin(.round)
    context.addPath(glyph.path())
    context.strokePath()
  }
}
