import AppKit

/// Numbered activation traverses native tab order, folding each split into one
/// logical slot. Group headers/collapse and sidebar drag previews do not change
/// that order. Command-9 addresses the last slot, not the ninth of ten or more.
enum RadiusNativeTabShortcutHints {
  // Intentional hold threshold, independent of interaction animation timing.
  static let holdDelay: TimeInterval = 0.7

  static func numbers(state: RadiusNativeBrowserShellState) -> [Int: Int] {
    var membersByTab: [Int: [Int]] = [:]
    for slot in state.splitLayout.slots {
      let members = slot.root.tabIds
      for id in members { membersByTab[id] = members }
    }
    var visited = Set<Int>()
    var slots: [[Int]] = []
    let liveIDs = Set(state.tabs.map(\.tabId))
    for tab in state.tabs where !visited.contains(tab.tabId) {
      let members = (membersByTab[tab.tabId] ?? [tab.tabId]).filter { liveIDs.contains($0) }
      visited.formUnion(members)
      slots.append(members)
    }
    var result: [Int: Int] = [:]
    for (index, members) in slots.enumerated() {
      // Prefer the positional shortcut when the last tab is also in 1–8.
      let number = index < 8 ? index + 1 : index == slots.count - 1 ? 9 : nil
      if let number { for id in members { result[id] = number } }
    }
    return result
  }

  static func isHeld(_ flags: NSEvent.ModifierFlags) -> Bool {
    flags.contains(.command) && flags.intersection([.shift, .control, .option]).isEmpty
  }
}

/// Decorative, not a close button: clicks continue to the owning tab. The badge
/// stays centered on pinned tiles or slightly inset from the close control.
final class RadiusNativeTabShortcutHintView: NSView {
  private static let trailingInset: CGFloat = 4
  private static var cachedBadgeSizes: [String: NSSize] = [:]
  var number: Int? {
    didSet {
      guard number != oldValue else { return }
      isHidden = number == nil
      needsDisplay = true
    }
  }
  var textColor: NSColor = .secondaryLabelColor {
    didSet { if !textColor.isEqual(oldValue) { needsDisplay = true } }
  }
  var dark = false {
    didSet { if dark != oldValue { needsDisplay = true } }
  }
  var font = NSFont.systemFont(ofSize: CGFloat(RadiusNativeTabAppearance.radiusDefaults.tabTitleFontSize),
    weight: .regular) {
    didSet { if !font.isEqual(oldValue) { needsDisplay = true } }
  }
  var badgeSize: NSSize {
    let key = "\(font.fontName):\(font.pointSize)"
    if let cached = Self.cachedBadgeSizes[key] { return cached }
    // Reserve the widest digit so a reordered slot cannot resize the keycap.
    let sizes = (1...9).map { ("⌘\($0)" as NSString).size(withAttributes: [.font: font]) }
    let computed = NSSize(width: ceil(sizes.map(\.width).max() ?? 0) + 8,
      height: ceil(sizes.map(\.height).max() ?? 0) + 4)
    Self.cachedBadgeSizes[key] = computed
    return computed
  }
  func layoutBadge(anchor: NSRect, centered: Bool = false) {
    guard !isHidden else { return }
    let size = badgeSize
    let next = NSRect(x: centered ? anchor.midX - size.width / 2 : anchor.maxX - size.width - Self.trailingInset,
      y: anchor.midY - size.height / 2, width: size.width, height: size.height)
    if frame != next { frame = next }
  }
  func titleFrameAvoidingBadge(_ titleFrame: NSRect) -> NSRect {
    guard !isHidden else { return titleFrame }
    var result = titleFrame
    result.size.width = max(0, min(titleFrame.width, frame.minX - 4 - titleFrame.minX))
    return result
  }
  override init(frame: NSRect) {
    super.init(frame: frame)
    isHidden = true
    setAccessibilityElement(false)
    identifier = NSUserInterfaceItemIdentifier("radius.tab.shortcut-hint")
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func draw(_ dirtyRect: NSRect) {
    guard let number else { return }
    (dark ? NSColor.white.withAlphaComponent(0.10) : NSColor.black.withAlphaComponent(0.07)).setFill()
    NSBezierPath(roundedRect: bounds, xRadius: 4, yRadius: 4).fill()
    let text = "⌘\(number)" as NSString
    let attributes: [NSAttributedString.Key: Any] = [
      .font: font,
      .foregroundColor: textColor,
    ]
    let size = text.size(withAttributes: attributes)
    text.draw(at: NSPoint(x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2),
      withAttributes: attributes)
  }
}
