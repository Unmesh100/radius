import AppKit

enum RadiusNativeOmniboxRowMetrics {
  static let iconSize: CGFloat = 16
  static let iconX: CGFloat = 13
  static let textX: CGFloat = 37
  static let trailingInset: CGFloat = 12
  static let actionGap: CGFloat = 6
  static let actionHeight: CGFloat = 22
  static let actionMinWidth: CGFloat = 44
  static let actionMaxWidth: CGFloat = 112
  static let deleteWidth: CGFloat = 22
  static let tailFallbackRatio: CGFloat = 0.32
  static let tailMaximumRatio: CGFloat = 0.42
  static let tailMinimumTextWidth: CGFloat = 280
  static let tailPrefixWidthScale: CGFloat = 0.92
  static let accessoryCornerRadius: CGFloat = 5
  static let shortcutChipHeight = RadiusNativeOmniboxShortcutMetrics.height
  static let shortcutChipPadding = RadiusNativeOmniboxShortcutMetrics.horizontalPadding
}

private func radiusMixColors(_ color: NSColor, _ other: NSColor, otherAmount: CGFloat) -> NSColor {
  let lhs = color.usingColorSpace(.sRGB) ?? color
  let rhs = other.usingColorSpace(.sRGB) ?? other
  let amount = min(1, max(0, otherAmount))
  let keep = 1 - amount
  return NSColor(
    srgbRed: lhs.redComponent * keep + rhs.redComponent * amount,
    green: lhs.greenComponent * keep + rhs.greenComponent * amount,
    blue: lhs.blueComponent * keep + rhs.blueComponent * amount,
    alpha: lhs.alphaComponent * keep + rhs.alphaComponent * amount
  )
}

private func radiusImage(fromDataURI dataURI: String) -> NSImage? {
  guard dataURI.hasPrefix("data:"), let comma = dataURI.firstIndex(of: ",") else { return nil }
  let metadata = String(dataURI[..<comma])
  let payload = String(dataURI[dataURI.index(after: comma)...])
  let data =
    metadata.contains(";base64")
    ? Data(base64Encoded: payload)
    : payload.removingPercentEncoding?.data(using: .utf8)
  return data.flatMap(NSImage.init(data:))
}

private final class RadiusNativeOmniboxKeycapCell: NSTextFieldCell {
  override func drawingRect(forBounds bounds: NSRect) -> NSRect {
    let rect = super.drawingRect(forBounds: bounds)
    let lineHeight = min(rect.height, cellSize.height)
    return rect.insetBy(dx: 0, dy: (rect.height - lineHeight) / 2)
  }
}

@MainActor
private final class RadiusNativeOmniboxTextField: RadiusNativeTextField {
  var onExternalText: ((String) -> Void)?

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    registerForDraggedTypes([.string, .URL])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
    if flags.contains(.command),
      !flags.contains(.control),
      !flags.contains(.option),
      event.charactersIgnoringModifiers?.lowercased() == "v"
    {
      if commitExternalText(from: .general) { return true }
    }
    return super.performKeyEquivalent(with: event)
  }

  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    externalText(from: sender.draggingPasteboard).isEmpty ? [] : .copy
  }

  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
    draggingEntered(sender)
  }

  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    commitExternalText(from: sender.draggingPasteboard)
  }

  @discardableResult
  func commitExternalText(from pasteboard: NSPasteboard) -> Bool {
    let value = externalText(from: pasteboard)
    guard !value.isEmpty else { return false }
    onExternalText?(value)
    return true
  }

  private func externalText(from pasteboard: NSPasteboard) -> String {
    RadiusNativeOmniboxBehavior.normalizeExternalText(
      pasteboard.string(forType: .string) ?? pasteboard.string(forType: .URL) ?? ""
    )
  }
}

@MainActor
private final class RadiusNativeOmniboxSuggestionListView: NSView {
  var virtualChildren: (() -> [Any])?
  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    setAccessibilityElement(true)
    setAccessibilityRole(.list)
    setAccessibilityLabel("Suggestions")
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }

  override func accessibilityChildren() -> [Any]? {
    if let virtualChildren { return virtualChildren() }
    return subviews.filter { !$0.isHidden && $0 is RadiusNativeOmniboxSuggestionRow }
  }
}

/// Lightweight AX peers retain the complete result list without allocating a
/// text field/icon/control tree for every offscreen search result.
@MainActor
private final class RadiusNativeOmniboxVirtualRow: NSAccessibilityElement {
  var read: (() -> (RadiusNativeOmniboxSuggestion, Int, Int, Bool)?)?
  var frameInScreen: (() -> CGRect)?
  var press: (() -> Bool)?
  var reveal: (() -> Bool)?
  override func accessibilityRole() -> NSAccessibility.Role? { .row }
  override func accessibilityLabel() -> String? {
    guard let (row, _, _, _) = read?() else { return nil }
    let presentation = RadiusNativeOmniboxRowPresentation(suggestion: row)
    return [presentation.title, presentation.subtitle, presentation.affordance].filter { !$0.isEmpty }.joined(separator: ", ")
  }
  override func accessibilityIdentifier() -> String? { read?().map { "radius.omnibar.suggestion.\($0.0.stableIdentity)" } }
  override func accessibilityIndex() -> Int { read?()?.1 ?? NSNotFound }
  override func accessibilityHelp() -> String? {
    guard let (row, index, count, _) = read?() else { return nil }
    return row.actionDisabledReason ?? "Action \(index + 1) of \(count)"
  }
  override func isAccessibilityEnabled() -> Bool { read?().map { $0.0.actionDisabledReason == nil } ?? false }
  override func isAccessibilitySelected() -> Bool { read?()?.3 ?? false }
  override func accessibilityFrame() -> NSRect { frameInScreen?() ?? .zero }
  override func accessibilityPerformPress() -> Bool { press?() ?? false }
  override func setAccessibilityFocused(_ focused: Bool) {
    if focused { _ = reveal?() }
    super.setAccessibilityFocused(focused)
  }
}

@MainActor
private final class RadiusNativeOmniboxCardView: NSView {
  override var isFlipped: Bool { true }
}

@MainActor
private final class RadiusNativeOmniboxSuggestionRow: NSControl {
  var commandPalette = false
  var index = 0
  var onHover: ((Int, NSEvent) -> Bool)?
  var onActivate: ((Int, Bool) -> Void)?
  var onAction: ((Int, Int) -> Void)?
  var onDelete: ((Int) -> Void)?

  private let iconView = NSImageView()
  private let iconBackground = NSView()
  private let fileIconView = RadiusNativeFileIconView(frame: .zero)
  private let shortcutBackground = NSView()
  private let titleLabel = RadiusNativeTextField(labelWithString: "")
  private let splitHintLabel = RadiusNativeOmniboxShortcutLabel(labelWithString: "")
  private let kindLabel = RadiusNativeTextField(labelWithString: "")
  private var isDefaultAction = false
  private var hintRequiresSelection = false
  private var splitModifierHeld = false
  private var iconOptics = RadiusNativeActionIconOptics()
  private var splitHintContentWidth: CGFloat = 0
  private var splitHintPreferredWidth: CGFloat = 0
  private var actionButtons: [NSButton] = []
  private let deleteButton = NSButton()
  private var trackingAreaRef: NSTrackingArea?
  private var selected = false
  private var dark = false
  private var accentColor = NSColor.controlAccentColor
  private var selectedBackground = NSColor.clear
  private var wantsDeleteButton = false
  private var usesTailLayout = false
  private var tailContentsPrefix = ""
  private var tabSwitchActionConfirmed = false
  private var accessibilityAppearance = RadiusNativeOmniboxAccessibilityAppearance(
    increasedContrast: false,
    reduceMotion: false
  )

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.cornerRadius = 11
    layer?.masksToBounds = true
    iconBackground.wantsLayer = true
    iconBackground.layer?.cornerRadius = RadiusNativeOmniboxRowMetrics.accessoryCornerRadius
    iconBackground.layer?.actions = ["backgroundColor": NSNull(), "bounds": NSNull(), "position": NSNull()]
    iconBackground.setAccessibilityElement(false)
    iconBackground.setAccessibilityIdentifier("radius.omnibar.action-icon-background")
    iconBackground.isHidden = true
    addSubview(iconBackground)
    iconView.imageScaling = .scaleProportionallyDown
    iconView.wantsLayer = true
    addSubview(iconView)
    fileIconView.isHidden = true
    addSubview(fileIconView)
    titleLabel.font = .systemFont(ofSize: 13)
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.maximumNumberOfLines = 1
    addSubview(titleLabel)
    shortcutBackground.wantsLayer = true
    shortcutBackground.layer?.cornerRadius = RadiusNativeOmniboxRowMetrics.accessoryCornerRadius
    shortcutBackground.layer?.actions = ["backgroundColor": NSNull(), "bounds": NSNull(), "position": NSNull()]
    shortcutBackground.setAccessibilityElement(false)
    shortcutBackground.setAccessibilityIdentifier("radius.omnibar.action-shortcut-background")
    shortcutBackground.isHidden = true
    addSubview(shortcutBackground)
    splitHintLabel.font = .systemFont(ofSize: 13)
    splitHintLabel.lineBreakMode = .byTruncatingTail
    splitHintLabel.maximumNumberOfLines = 1
    splitHintLabel.alignment = .center
    splitHintLabel.setAccessibilityElement(false)
    splitHintLabel.isHidden = true
    addSubview(splitHintLabel)
    kindLabel.font = .systemFont(ofSize: 12)
    kindLabel.alignment = .right
    kindLabel.setAccessibilityElement(false)
    kindLabel.setAccessibilityIdentifier("radius.omnibar.result-kind")
    addSubview(kindLabel)
    deleteButton.isBordered = false
    deleteButton.imagePosition = .imageOnly
    deleteButton.image = NSImage(
      systemSymbolName: "xmark.circle.fill",
      accessibilityDescription: "Delete suggestion"
    )
    deleteButton.target = self
    deleteButton.action = #selector(deletePressed)
    addSubview(deleteButton)
    setAccessibilityElement(true)
    setAccessibilityRole(.row)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isFlipped: Bool { true }

  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let hit = super.hitTest(point) else { return nil }
    // The title, icon and trailing hint are all one action target.
    return isDefaultAction ? self : hit
  }

  override func layout() {
    super.layout()
    let textX =
      usesTailLayout
      ? tailSuggestionTextX(contentsPrefix: tailContentsPrefix)
      : RadiusNativeOmniboxRowMetrics.textX
    let iconSize = RadiusNativeOmniboxRowMetrics.iconSize
    iconView.frame = CGRect(
      x: RadiusNativeOmniboxRowMetrics.iconX, y: (bounds.height - iconSize) / 2, width: iconSize, height: iconSize)
    var accessoryRight = bounds.width - RadiusNativeOmniboxRowMetrics.trailingInset
    let minimumAccessoryX = textX + 90
    deleteButton.isHidden = !wantsDeleteButton
    if wantsDeleteButton {
      let deleteX = accessoryRight - RadiusNativeOmniboxRowMetrics.deleteWidth
      if deleteX >= minimumAccessoryX {
        deleteButton.frame = CGRect(
          x: deleteX,
          y: (bounds.height - RadiusNativeOmniboxRowMetrics.deleteWidth) / 2,
          width: RadiusNativeOmniboxRowMetrics.deleteWidth,
          height: RadiusNativeOmniboxRowMetrics.deleteWidth
        )
        accessoryRight = deleteX - RadiusNativeOmniboxRowMetrics.actionGap
      } else {
        deleteButton.isHidden = true
      }
    }
    for button in actionButtons {
      let buttonWidth = actionButtonWidth(button.title)
      let buttonX = accessoryRight - buttonWidth
      guard buttonX >= minimumAccessoryX else {
        button.isHidden = true
        continue
      }
      button.isHidden = false
      button.frame = CGRect(
        x: buttonX,
        y: (bounds.height - RadiusNativeOmniboxRowMetrics.actionHeight) / 2,
        width: buttonWidth,
        height: RadiusNativeOmniboxRowMetrics.actionHeight
      )
      accessoryRight = buttonX - RadiusNativeOmniboxRowMetrics.actionGap
    }
    // NSTextField draws at the top of an oversized cell. Center its measured
    // single-line height so search titles/subtitles share the icon's center.
    // RadiusNativeTextField handles final alignment to physical pixels.
    let textHeight = ceil(titleLabel.fittingSize.height)
    titleLabel.frame = CGRect(
      x: textX,
      y: (bounds.height - textHeight) / 2,
      width: max(0, accessoryRight - textX - 8),
      height: textHeight
    )
    if commandPalette {
      layer?.cornerRadius = RadiusNativeOmniboxPanelLayout.paletteRowCornerRadius
    }
    if isDefaultAction {
      iconView.frame = CGRect(x: 22 - iconSize / 2, y: (bounds.height - iconSize) / 2,
        width: iconSize, height: iconSize)
      iconBackground.frame = CGRect(x: 10, y: (bounds.height - 24) / 2, width: 24, height: 24)
      let titleX: CGFloat = 44
      let trailingX = max(titleX, bounds.width - 16)
      // Reserve stable space for either modifier label without displacing the title.
      let padding = RadiusNativeOmniboxRowMetrics.shortcutChipPadding
      let chipWidth = splitHintLabel.stringValue.isEmpty ? 0
        : min(RadiusNativeOmniboxShortcutMetrics.width(for: splitHintPreferredWidth),
          max(0, trailingX - titleX - 90 - 12))
      let chipX = trailingX - chipWidth
      let hasHint = chipWidth > padding * 2
      let showsHint = hasHint && (!hintRequiresSelection || (selected && splitModifierHeld))
      shortcutBackground.isHidden = !showsHint
      splitHintLabel.isHidden = !showsHint
      // Reserve title space, but fit both the chip and centered glyphs to the
      // current hint. No native cell padding is included in the measurement.
      let backgroundWidth = min(chipWidth,
        RadiusNativeOmniboxShortcutMetrics.width(for: splitHintContentWidth))
      shortcutBackground.frame = CGRect(x: trailingX - backgroundWidth,
        y: (bounds.height - RadiusNativeOmniboxRowMetrics.shortcutChipHeight) / 2,
        width: backgroundWidth, height: RadiusNativeOmniboxRowMetrics.shortcutChipHeight)
      let kindWidth: CGFloat = kindLabel.stringValue.isEmpty ? 0 : min(90, max(0, trailingX - titleX - 102))
      kindLabel.frame = CGRect(x: trailingX - kindWidth, y: (bounds.height - 16) / 2, width: kindWidth, height: 16)
      kindLabel.isHidden = showsHint
      let accessoryWidth = max(hasHint ? chipWidth : 0, kindWidth)
      let titleRight = trailingX - accessoryWidth - (accessoryWidth > 0 ? 12 : 0)
      titleLabel.frame = CGRect(
        x: titleX, y: floor((bounds.height - textHeight) / 2),
        width: max(0, titleRight - titleX), height: textHeight)
      // Give antialiased glyphs room beyond their path bounds; the label itself
      // applies the chip's padding when fitting text, not a clipped field cell.
      splitHintLabel.frame = hasHint ? shortcutBackground.frame : .zero
    }
    iconView.frame = iconOptics.frame(in: iconView.frame)
    fileIconView.frame = CGRect(x: iconView.frame.midX - RadiusNativeFileIconView.tileSize / 2,
      y: bounds.midY - RadiusNativeFileIconView.tileSize / 2,
      width: RadiusNativeFileIconView.tileSize, height: RadiusNativeFileIconView.tileSize)
  }

  override func updateTrackingAreas() {
    if let trackingAreaRef { removeTrackingArea(trackingAreaRef) }
    let area = NSTrackingArea(
      rect: bounds,
      options: [.mouseEnteredAndExited, .mouseMoved, .activeInKeyWindow, .inVisibleRect],
      owner: self,
      userInfo: nil
    )
    addTrackingArea(area)
    trackingAreaRef = area
    super.updateTrackingAreas()
  }

  override func mouseEntered(with event: NSEvent) {
    updateHover(with: event)
  }

  override func mouseMoved(with event: NSEvent) {
    updateHover(with: event)
  }

  private func updateHover(with event: NSEvent) {
    _ = onHover?(index, event)
  }

  override func mouseDown(with event: NSEvent) {
    onActivate?(index, event.modifierFlags.contains(.command))
  }

  override func accessibilityPerformPress() -> Bool {
    onActivate?(index, false)
    return true
  }

  override func accessibilityPerformDelete() -> Bool {
    guard wantsDeleteButton else { return false }
    onDelete?(index)
    return true
  }

  override func accessibilityChildren() -> [Any]? {
    let visibleActions = actionButtons.filter { !$0.isHidden }
    return wantsDeleteButton && !deleteButton.isHidden
      ? visibleActions + [deleteButton]
      : visibleActions
  }

  @objc private func deletePressed() {
    onDelete?(index)
  }

  @objc private func actionPressed(_ sender: NSButton) {
    onAction?(index, sender.tag)
  }

  func update(
    suggestion: RadiusNativeOmniboxSuggestion,
    selected: Bool,
    dark: Bool,
    accentColor: NSColor,
    tabSwitchActionConfirmed: Bool,
    position: Int,
    count: Int,
    accessibilityAppearance: RadiusNativeOmniboxAccessibilityAppearance,
    commandHeld: Bool = false
  ) {
    self.selected = selected
    self.dark = dark
    self.accentColor = accentColor
    self.tabSwitchActionConfirmed = tabSwitchActionConfirmed
    self.accessibilityAppearance = accessibilityAppearance
    isDefaultAction = commandPalette && suggestion.isPaletteAction
    // Split guidance lives in the footer. Rows only confirm the split action
    // while Command is held; command shortcuts remain visible on every row.
    hintRequiresSelection = isDefaultAction && !suggestion.isCommandAction
    splitModifierHeld = commandHeld
    iconBackground.isHidden = !isDefaultAction
    kindLabel.stringValue = isDefaultAction && !suggestion.isActionsEmptyState ? RadiusNativeOmniboxPaletteOrganization.kind(suggestion) : ""
    kindLabel.textColor = secondary
    kindLabel.isHidden = !isDefaultAction
    layer?.actions = ["backgroundColor": NSNull(), "borderColor": NSNull(), "borderWidth": NSNull()]
    let presentation = RadiusNativeOmniboxRowPresentation(suggestion: suggestion, commandHeld: commandHeld)
    wantsDeleteButton = presentation.isDeletable
    usesTailLayout = presentation.isTailSuggestion
    tailContentsPrefix = presentation.contentsPrefix
    configureActionButtons(presentation.actions)
    configureColors()
    configureTitle(presentation, originalAffordance: suggestion.affordance)
    configureIcon(presentation.icon)
    deleteButton.contentTintColor = secondary
    let accessibilityText = [presentation.title, presentation.subtitle, presentation.affordance]
      .filter { !$0.isEmpty }
      .joined(separator: ", ")
    setAccessibilityLabel(accessibilityText)
    setAccessibilityIdentifier("radius.omnibar.suggestion.\(suggestion.stableIdentity)")
    setAccessibilityIndex(position)
    setAccessibilityHelp(suggestion.actionDisabledReason
      ?? "\(suggestion.isPaletteAction ? "Action" : "Suggestion") \(position + 1) of \(count)")
    setAccessibilityEnabled(suggestion.actionDisabledReason == nil)
    toolTip = suggestion.actionDisabledReason
    setAccessibilitySelected(selected)
    var customActions = presentation.actions.map { action in
      NSAccessibilityCustomAction(name: action.title) { [weak self] in
        guard let self else { return false }
        self.onAction?(self.index, action.index)
        return true
      }
    }
    if suggestion.isPaletteAction, !suggestion.isCommandAction, suggestion.affordance != nil {
      customActions.append(
        NSAccessibilityCustomAction(name: "Open in Split") { [weak self] in
          guard let self else { return false }
          self.onActivate?(self.index, true)
          return true
        })
    }
    if presentation.isDeletable {
      customActions.append(
        NSAccessibilityCustomAction(name: "Delete suggestion") { [weak self] in
          guard let self else { return false }
          self.onDelete?(self.index)
          return true
        })
    }
    setAccessibilityCustomActions(customActions)
    updateBackground()
    needsLayout = true
  }

  var selectionFill: CGColor { selectedBackground.cgColor }
  var selectionBorder: CGColor { accentColor.cgColor }
  var selectionBorderWidth: CGFloat { accessibilityAppearance.selectedRowBorderWidth }

  private func updateBackground() {
    // The list owns the single gliding fill; rows keep only their accessories.
    layer?.backgroundColor = NSColor.clear.cgColor
    layer?.borderWidth = 0
    // Icons and shortcuts share the existing empty-search palette tile paint.
    // Both backgrounds are passive and leave the whole row as one hit target.
    let accessoryColor = selected
      ? selectionTheme.selectedIconTile.chromeCGColor
      : (dark ? NSColor.white.withAlphaComponent(0.10) : NSColor.black.withAlphaComponent(0.06)).cgColor
    iconBackground.layer?.backgroundColor = accessoryColor
    shortcutBackground.layer?.backgroundColor = accessoryColor
  }

  private var selectionTheme: RadiusNativeOmniboxPanelTheme { .init(dark: dark, commandPalette: commandPalette) }
  private var selectedForeground: NSColor {
    selectionTheme.selectedRowForeground(
      increasedContrast: accessibilityAppearance.increasedContrast).omniboxNSColor
  }
  private var templateIconTint: NSColor {
    if commandPalette && selected { return selectedForeground }
    return isDefaultAction ? (dark ? .white : .black) : secondary
  }

  private var secondary: NSColor {
    dark
      ? NSColor(srgbRed: 0.68, green: 0.64, blue: 0.78, alpha: 1)
      : NSColor(srgbRed: 0.46, green: 0.46, blue: 0.46, alpha: 1)
  }

  private func configureColors() {
    let surface =
      dark
      ? NSColor(srgbRed: 0.11, green: 0.10, blue: 0.15, alpha: 1)
      : NSColor.white
    selectedBackground = radiusMixColors(
      accentColor,
      surface,
      otherAmount: dark ? 0.68 : 0.72
    ).withAlphaComponent(
      accessibilityAppearance.increasedContrast
        ? (dark ? 0.62 : 0.72)
        : (dark ? 0.44 : 0.55)
    )
    if commandPalette {
      let accent = accentColor.usingColorSpace(.sRGB) ?? NSColor(srgbRed: 0.49, green: 0.69, blue: 0.95, alpha: 1)
      let rgba = RadiusNativeRGBA(red: accent.redComponent, green: accent.greenComponent,
        blue: accent.blueComponent, alpha: accent.alphaComponent)
      selectedBackground = selectionTheme.paletteRowBackground(accent: rgba, selected: true,
        reduceTransparency: accessibilityAppearance.reduceTransparency,
        increasedContrast: accessibilityAppearance.increasedContrast).omniboxNSColor
    }
    applyActionButtonStyles()
  }

  private func configureTitle(
    _ presentation: RadiusNativeOmniboxRowPresentation,
    originalAffordance: String?
  ) {
    let primary = commandPalette && selected ? selectedForeground :
      dark
      ? NSColor(srgbRed: 0.92, green: 0.89, blue: 0.98, alpha: 1)
      : NSColor(srgbRed: 0.16, green: 0.16, blue: 0.16, alpha: 1)
    let secondaryText = commandPalette && selected
      ? selectionTheme.selectedRowDetail(
        increasedContrast: accessibilityAppearance.increasedContrast).omniboxNSColor :
      dark
      ? NSColor(srgbRed: 0.64, green: 0.60, blue: 0.72, alpha: 1)
      : NSColor(srgbRed: 0.50, green: 0.50, blue: 0.50, alpha: 1)
    let font = NSFont.systemFont(ofSize: 13, weight: .regular)
    let line = NSMutableAttributedString(
      string: presentation.title,
      attributes: [.foregroundColor: primary, .font: font]
    )
    if !presentation.subtitle.isEmpty {
      line.append(
        NSAttributedString(
          string: "  —  \(presentation.subtitle)",
          attributes: [.foregroundColor: secondaryText, .font: font]
        ))
    }
    let hasHint = isDefaultAction && !presentation.affordance.isEmpty
    splitHintLabel.isHidden = !hasHint || (hintRequiresSelection && (!selected || !splitModifierHeld))
    shortcutBackground.isHidden = splitHintLabel.isHidden
    // Keep measuring hidden hints so hover/selection never shifts the title.
    splitHintLabel.update(text: hasHint ? presentation.affordance : "", color: secondaryText)
    splitHintContentWidth = isDefaultAction ? splitHintLabel.contentWidth : 0
    splitHintPreferredWidth = isDefaultAction
      ? max(splitHintContentWidth,
        RadiusNativeOmniboxShortcutLabel.measuredWidth(originalAffordance ?? "", font: font))
      : 0
    if !isDefaultAction && !presentation.affordance.isEmpty {
      line.append(
        NSAttributedString(
          string: "  ·  \(presentation.affordance)",
          attributes: [.foregroundColor: accentColor, .font: font]
        ))
    }
    titleLabel.attributedStringValue = line
  }

  private func configureIcon(_ icon: RadiusNativeOmniboxRowIcon) {
    // Reused search rows must not inherit action-specific optical corrections.
    iconOptics = .init()
    iconView.imageScaling = isDefaultAction ? .scaleProportionallyUpOrDown : .scaleProportionallyDown
    iconView.isHidden = false
    iconView.layer?.cornerRadius = 0
    iconView.layer?.masksToBounds = false
    fileIconView.isHidden = true
    switch icon {
    case .projectFolder:
      iconView.image = RadiusNativeProjectFolderIcon.image(expanded: false)
      iconView.imageScaling = .scaleProportionallyUpOrDown
      iconView.contentTintColor = nil
      iconBackground.isHidden = true
    case .fileType(let descriptor):
      iconView.isHidden = true
      iconView.image = nil
      iconView.contentTintColor = nil
      iconBackground.isHidden = true
      fileIconView.configure(descriptor, dark: dark, increasedContrast: accessibilityAppearance.increasedContrast)
      fileIconView.isHidden = false
    case .terminal:
      iconView.image = RadiusNativeOmniboxTerminalGlyph.image
      iconView.contentTintColor = templateIconTint
    case .none:
      iconView.isHidden = true
      iconView.image = nil
      iconView.contentTintColor = nil
    case .faviconDataURI(let dataURI, let fallbackSystemSymbol):
      if let image = radiusImage(fromDataURI: dataURI) {
        image.size = CGSize(width: 18, height: 18)
        iconView.image = image
        iconView.contentTintColor = nil
        iconView.layer?.cornerRadius = 3
        iconView.layer?.masksToBounds = true
      } else {
        iconView.image = NSImage(
          systemSymbolName: fallbackSystemSymbol,
          accessibilityDescription: nil
        )
        iconView.contentTintColor = templateIconTint
      }
    case .systemSymbol(let symbol):
      let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
      if isDefaultAction {
        iconView.image = symbol == "terminal" ? RadiusNativeOmniboxTerminalGlyph.image
          : image?.withSymbolConfiguration(.init(pointSize: RadiusNativeOmniboxRowMetrics.iconSize, weight: .regular))
        iconOptics = RadiusNativeActionIconOptics.forSymbol(symbol)
        iconView.contentTintColor = templateIconTint
      } else {
        image?.size = CGSize(width: 17, height: 17)
        iconView.image = image
        iconView.contentTintColor = templateIconTint
      }
    }
    iconView.needsDisplay = true
  }

  private func configureActionButtons(
    _ actions: [RadiusNativeOmniboxActionPresentation]
  ) {
    for button in actionButtons {
      button.removeFromSuperview()
    }
    actionButtons.removeAll(keepingCapacity: true)
    for action in actions {
      let button = NSButton(title: action.title, target: self, action: #selector(actionPressed(_:)))
      button.tag = action.index
      button.isBordered = false
      button.controlSize = .small
      button.font = .systemFont(ofSize: 11, weight: .medium)
      button.focusRingType = .none
      button.wantsLayer = true
      button.layer?.cornerRadius = 6
      button.layer?.masksToBounds = true
      button.toolTip = action.title
      button.cell?.lineBreakMode = .byTruncatingTail
      button.setAccessibilityLabel(action.title)
      addSubview(button)
      actionButtons.append(button)
    }
    applyActionButtonStyles()
  }

  private func applyActionButtonStyles() {
    let backgroundBase =
      dark
      ? NSColor(srgbRed: 0.22, green: 0.20, blue: 0.29, alpha: 1)
      : NSColor.white
    let background = radiusMixColors(
      accentColor,
      backgroundBase,
      otherAmount: dark ? 0.74 : 0.80
    ).withAlphaComponent(dark ? 0.68 : 0.78)
    let titleColor =
      dark
      ? NSColor(srgbRed: 0.95, green: 0.92, blue: 1, alpha: 1)
      : NSColor(srgbRed: 0.25, green: 0.23, blue: 0.31, alpha: 1)
    for button in actionButtons {
      button.attributedTitle = NSAttributedString(
        string: button.title,
        attributes: [
          .foregroundColor: titleColor,
          .font: NSFont.systemFont(ofSize: 11, weight: .medium),
        ]
      )
      let confirmed =
        tabSwitchActionConfirmed
        && button.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
          == "switch to this tab"
      button.layer?.backgroundColor = background.cgColor
      button.layer?.borderWidth =
        confirmed ? 1.5 : accessibilityAppearance.actionBorderWidth
      button.layer?.borderColor =
        confirmed ? accentColor.cgColor : titleColor.withAlphaComponent(0.54).cgColor
    }
  }

  private func actionButtonWidth(_ title: String) -> CGFloat {
    let font = NSFont.systemFont(ofSize: 11, weight: .medium)
    let width = ceil((title as NSString).size(withAttributes: [.font: font]).width) + 18
    return min(
      RadiusNativeOmniboxRowMetrics.actionMaxWidth,
      max(RadiusNativeOmniboxRowMetrics.actionMinWidth, width)
    )
  }

  private func tailSuggestionTextX(contentsPrefix: String) -> CGFloat {
    var target = floor(bounds.width * RadiusNativeOmniboxRowMetrics.tailFallbackRatio)
    let prefixWidth = ceil(
      (contentsPrefix as NSString).size(withAttributes: [
        .font: NSFont.systemFont(ofSize: 13)
      ]).width)
    if prefixWidth > 0 {
      target =
        RadiusNativeOmniboxRowMetrics.textX
        + floor(prefixWidth * RadiusNativeOmniboxRowMetrics.tailPrefixWidthScale)
    }
    let maximumByRatio = floor(bounds.width * RadiusNativeOmniboxRowMetrics.tailMaximumRatio)
    let maximumByWidth = bounds.width - RadiusNativeOmniboxRowMetrics.tailMinimumTextWidth
    let maximum = max(
      RadiusNativeOmniboxRowMetrics.textX,
      min(maximumByRatio, maximumByWidth)
    )
    return floor(min(max(target, RadiusNativeOmniboxRowMetrics.textX), maximum))
  }
}

struct RadiusNativeOmniboxDebugRange: Codable, Equatable {
  let location: Int
  let length: Int
}

struct RadiusNativeOmniboxDiagnostics: Codable, Equatable {
  let active: Bool
  let promptId: String?
  let targetTabId: Int?
  let targetCellId: String?
  let value: String
  let suggestionCount: Int
  let selectedIndex: Int?
  let selectedRange: RadiusNativeOmniboxDebugRange?
  let textFieldIsFirstResponder: Bool
  let editorFrame: RadiusNativeBrowserGeometryRect
  let paintFrame: RadiusNativeBrowserGeometryRect
  let textFieldFrame: RadiusNativeBrowserGeometryRect
  let windowIsKey: Bool
  let applicationIsActive: Bool
}

@MainActor
final class RadiusNativeOmniboxEditorView: NSView, NSTextFieldDelegate {
  var commandPalette = false
  var isInlinePresentationActive: Bool { isSessionActive && !commandPalette }
  var onInput: ((RadiusNativeOmniboxInputEvent) -> Void)?
  var onResolve: ((RadiusNativeOmniboxResponse) -> Void)?

  private let cardView = RadiusNativeOmniboxCardView()
  private let panelPaintView = RadiusNativeOmniboxPanelPaintView(frame: .zero)
  private let searchIcon = NSImageView()
  private let actionPreviewFileIcon = RadiusNativeFileIconView(frame: .zero)
  private var actionPreviewIdentity: String?
  private let scopeLabel = RadiusNativeTextField(labelWithString: "")
  private let siteOfferIcon = NSImageView()
  private var displayedSiteIconURI: String?
  private let siteOfferTitle = RadiusNativeTextField(labelWithString: "")
  private let siteOfferKey = RadiusNativeTextField(labelWithString: "Tab ⇥")
  private let scopeSeparator = NSView()
  private let actionsBadge = RadiusNativeOmniboxActionsBadge(frame: .zero)
  private let footer = RadiusNativeOmniboxFooterView(frame: .zero)
  private let textField = RadiusNativeOmniboxTextField(frame: .zero)
  private let submitButton = RadiusNativeOmniboxSubmitButton(frame: .zero)
  private let suggestionScrollView = NSScrollView()
  private let suggestionListView = RadiusNativeOmniboxSuggestionListView()
  private let selectionHighlight = RadiusNativeOmniboxSelectionHighlight()
  private var renderedActionsMode = false
  private let externalEditUndoManager: UndoManager = {
    let manager = UndoManager()
    manager.groupsByEvent = false
    return manager
  }()
  private var rows: [RadiusNativeOmniboxSuggestionRow] = []
  private var resultFrames: [CGRect] = []
  private var virtualAccessibilityRows: [String: RadiusNativeOmniboxVirtualRow] = [:]
  private var reconcilingVisibleRows = false
  private var sectionLabels: [Int: NSTextField] = [:]
  private var sectionDividers: [Int: NSView] = [:]
  private var isTabSearch: Bool { session?.subactionPath.first == "tabs" }
  private var usesGroupedList: Bool { commandPalette || isTabSearch }
  private var presentedSectionTitles: [String?] {
    let suggestions = session?.suggestions ?? []
    return isTabSearch ? suggestions.map(\.sectionTitle)
      : commandPalette ? RadiusNativeOmniboxPaletteOrganization.headings(suggestions) : []
  }
  private var request: RadiusNativeOmniboxShowRequest?
  private var session: RadiusNativeOmniboxSession?
  private var outsideClickMonitor: Any?
  private var editCommandMonitor: Any?
  private var interactionState = RadiusNativeOmniboxInteractionState()
  private var keyboardSelectionActive = false
  private var lastPointerSelectionLocation: NSPoint?
  private var suppressTextChanges = false
  private var preventInlineAutocompleteForNextChange = false
  private var inlineCompletionRange: NSRange?
  private var lastAccessibilitySelectedIdentity: String?
  private var lastAccessibilitySelectedIndex: Int?
  private var finished = true
  private var passivePreview = false
  private var passiveCaret: CALayer?
  // The browser can reorder native page siblings after this editor is shown.
  // Repair host ordering immediately before AppKit's normal pointer dispatch.
  var onPreparePointerDispatch: (() -> Void)?

  var isSessionActive: Bool { !finished }
  var activePromptId: String? { session?.promptId }
  var activeTargetTabId: Int? { request?.targetTabId }
  var activeTargetCellId: String? { request?.targetCellId }
  var activeSourceNativeLayoutRevision: Int? { request?.sourceNativeLayoutRevision }
  var debugTextValue: String { textField.stringValue }
  var debugSuggestionCount: Int { session?.suggestions.count ?? 0 }
  var debugSelectedIndex: Int? { session?.selectedIndex }
  var debugTextFieldIsFirstResponder: Bool { textField.currentEditor() != nil }
  var debugFrameHeight: CGFloat { cardView.bounds.height }
  var debugAllocatedRowCount: Int { rows.count }
  var debugPassivePreview: Bool { passivePreview }
  var debugActionsMode: Bool { session?.isActionsMode == true }
  var debugHasInputMonitors: Bool { outsideClickMonitor != nil || editCommandMonitor != nil }
  var debugVisibleResultIndices: [Int] { rows.filter { !$0.isHidden }.map(\.index) }
  func debugScrollToSuggestion(_ index: Int) { revealSuggestion(at: index) }

  func debugDiagnostics() -> RadiusNativeOmniboxDiagnostics {
    let selectedRange = (textField.currentEditor() as? NSTextView)?.selectedRange()
    return RadiusNativeOmniboxDiagnostics(
      active: isSessionActive,
      promptId: activePromptId,
      targetTabId: activeTargetTabId,
      targetCellId: activeTargetCellId,
      value: debugTextValue,
      suggestionCount: debugSuggestionCount,
      selectedIndex: debugSelectedIndex,
      selectedRange: selectedRange.map {
        RadiusNativeOmniboxDebugRange(location: $0.location, length: $0.length)
      },
      textFieldIsFirstResponder: debugTextFieldIsFirstResponder,
      editorFrame: RadiusNativeBrowserGeometryRect(cardView.convert(cardView.bounds, to: superview)),
      paintFrame: RadiusNativeBrowserGeometryRect(frame),
      textFieldFrame: RadiusNativeBrowserGeometryRect(
        textField.convert(textField.bounds, to: superview)
      ),
      windowIsKey: window?.isKeyWindow ?? false,
      applicationIsActive: NSApp.isActive
    )
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    if #available(macOS 14.0, *) { clipsToBounds = false }
    isHidden = true
    setAccessibilityElement(false)

    panelPaintView.actionsMotionHost = self
    addSubview(panelPaintView)
    cardView.wantsLayer = true
    addSubview(cardView)

    searchIcon.image = NSImage(
      systemSymbolName: "magnifyingglass",
      accessibilityDescription: nil
    )
    searchIcon.imageScaling = .scaleProportionallyDown
    searchIcon.setAccessibilityIdentifier("radius.omnibar.search-icon")
    cardView.addSubview(searchIcon)
    actionPreviewFileIcon.isHidden = true
    cardView.addSubview(actionPreviewFileIcon)

    scopeLabel.font = .systemFont(ofSize: 13)
    scopeLabel.lineBreakMode = .byTruncatingTail
    scopeLabel.setAccessibilityIdentifier("radius.omnibar.scope-label")
    cardView.addSubview(scopeLabel)
    cardView.addSubview(actionsBadge)
    scopeSeparator.wantsLayer = true
    scopeSeparator.layer?.cornerRadius = 0.5
    scopeSeparator.setAccessibilityIdentifier("radius.omnibar.scope-separator")
    cardView.addSubview(scopeSeparator)

    textField.setAccessibilityIdentifier("radius.omnibar.input")
    textField.setAccessibilityLabel("Address and search")
    textField.delegate = self
    textField.font = .systemFont(ofSize: 13)
    textField.drawsBackground = false
    textField.isBezeled = false
    textField.isBordered = false
    textField.focusRingType = .none
    textField.usesSingleLineMode = true
    textField.lineBreakMode = .byClipping
    textField.cell?.wraps = false
    textField.cell?.isScrollable = true
    textField.onExternalText = { [weak self] value in self?.commitExternalText(value) }
    cardView.addSubview(textField)
    siteOfferIcon.imageScaling = .scaleProportionallyUpOrDown
    siteOfferIcon.setAccessibilityElement(false)
    siteOfferIcon.setAccessibilityIdentifier("radius.omnibar.site-offer-icon")
    siteOfferIcon.isHidden = true
    cardView.addSubview(siteOfferIcon)
    siteOfferTitle.font = .systemFont(ofSize: 13)
    siteOfferTitle.textColor = .secondaryLabelColor
    siteOfferTitle.maximumNumberOfLines = 1
    siteOfferTitle.setAccessibilityIdentifier("radius.omnibar.site-offer")
    siteOfferKey.cell = RadiusNativeOmniboxKeycapCell(textCell: siteOfferKey.stringValue)
    siteOfferKey.isEditable = false
    siteOfferKey.isSelectable = false
    siteOfferKey.isBordered = false
    siteOfferKey.drawsBackground = false
    siteOfferKey.font = .systemFont(ofSize: 12, weight: .medium)
    siteOfferKey.setAccessibilityLabel("Tab key")
    siteOfferKey.alignment = .center
    siteOfferKey.setAccessibilityIdentifier("radius.omnibar.site-offer-key")
    siteOfferKey.wantsLayer = true
    siteOfferKey.layer?.cornerRadius = 4
    siteOfferKey.layer?.cornerCurve = .continuous
    for label in [siteOfferTitle, siteOfferKey] {
      label.isHidden = true
      cardView.addSubview(label)
    }

    submitButton.target = self
    submitButton.action = #selector(submitPressed)
    submitButton.setAccessibilityLabel("Search or navigate")
    cardView.addSubview(submitButton)
    footer.onSubmit = { [weak self] in self?.submit() }
    footer.onToggleActions = { [weak self] in _ = self?.toggleActions() }
    cardView.addSubview(footer)

    suggestionListView.isHidden = true
    suggestionListView.addSubview(selectionHighlight)
    suggestionScrollView.drawsBackground = false
    suggestionScrollView.contentView.drawsBackground = false
    suggestionScrollView.borderType = .noBorder
    suggestionScrollView.hasVerticalScroller = true
    suggestionScrollView.autohidesScrollers = true
    suggestionScrollView.scrollerStyle = .overlay
    suggestionScrollView.documentView = suggestionListView
    suggestionScrollView.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(self, selector: #selector(suggestionViewportChanged),
      name: NSView.boundsDidChangeNotification, object: suggestionScrollView.contentView)
    cardView.addSubview(suggestionScrollView)

    ensureSuggestionRows(RadiusNativeOmniboxMaximumVisibleSuggestions)
  }

  private func ensureSuggestionRows(_ count: Int) {
    guard count > rows.count else { return }
    for index in rows.count..<min(count, RadiusNativeOmniboxSession.maximumActions) {
      let row = RadiusNativeOmniboxSuggestionRow(frame: .zero)
      row.index = index
      row.isHidden = true
      row.onHover = { [weak self] in self?.hoverSuggestion(at: $0, event: $1) ?? false }
      row.onActivate = { [weak self] in self?.activateSuggestion(at: $0, commandHeld: $1) }
      row.onAction = { [weak self] in self?.activateAction(at: $0, actionIndex: $1) }
      row.onDelete = { [weak self] in self?.deleteSuggestion(at: $0) }
      suggestionListView.addSubview(row)
      rows.append(row)
    }
  }

  @objc private func suggestionViewportChanged() {
    guard isTabSearch, !reconcilingVisibleRows else { return }
    reconcileVisibleRows()
    updateSelectionHighlight()
  }

  private func configure(_ row: RadiusNativeOmniboxSuggestionRow, at index: Int, commandHeld: Bool? = nil) {
    guard let session, session.suggestions.indices.contains(index) else { row.isHidden = true; return }
    row.index = index
    row.isHidden = false
    row.commandPalette = commandPalette
    row.update(suggestion: session.suggestions[index],
      selected: session.selectionHighlightVisible && session.selectedIndex == index,
      dark: request?.appearance == "dark",
      accentColor: NSColor.radiusHex(request?.accentColor ?? "", fallback: .controlAccentColor),
      tabSwitchActionConfirmed: session.confirmedTabSwitchIdentity == session.suggestions[index].stableIdentity,
      position: index, count: session.suggestions.count,
      accessibilityAppearance: currentAccessibilityAppearance,
      commandHeld: commandHeld ?? (NSApp.currentEvent?.modifierFlags.contains(.command) == true))
  }

  private func reconcileVisibleRows() {
    guard isTabSearch, !reconcilingVisibleRows else { return }
    reconcilingVisibleRows = true
    defer { reconcilingVisibleRows = false }
    // One row of overscan on either side. The scroll document and keyboard
    // model still contain all results; only the expensive view pool is bounded.
    let viewport = suggestionScrollView.documentVisibleRect.insetBy(dx: 0,
      dy: -RadiusNativeOmniboxPanelLayout.paletteRowPitch)
    let indices = resultFrames.indices.filter { resultFrames[$0].intersects(viewport) }
    ensureSuggestionRows(indices.count)
    for (slot, row) in rows.enumerated() {
      guard indices.indices.contains(slot) else { row.isHidden = true; continue }
      let index = indices[slot]
      if row.frame != resultFrames[index] { row.frame = resultFrames[index] }
      configure(row, at: index)
    }
  }

  private func virtualAccessibilityRow(at index: Int) -> RadiusNativeOmniboxVirtualRow? {
    guard let session, session.suggestions.indices.contains(index) else { return nil }
    let id = session.suggestions[index].stableIdentity
    if let existing = virtualAccessibilityRows[id] { return existing }
    let peer = RadiusNativeOmniboxVirtualRow()
    peer.setAccessibilityParent(suggestionListView)
    let currentIndex: () -> Int? = { [weak self] in
      guard let self, self.isTabSearch else { return nil }
      return self.session?.suggestions.firstIndex { $0.stableIdentity == id }
    }
    peer.read = { [weak self] in
      guard let self, let session = self.session, let index = currentIndex() else { return nil }
      return (session.suggestions[index], index, session.suggestions.count,
        session.selectionHighlightVisible && session.selectedIndex == index)
    }
    peer.frameInScreen = { [weak self] in
      guard let self, let index = currentIndex(), self.resultFrames.indices.contains(index), let window = self.window else { return .zero }
      return window.convertToScreen(self.suggestionListView.convert(self.resultFrames[index], to: nil))
    }
    peer.press = { [weak self] in
      guard let self, let index = currentIndex(), self.session?.suggestions[index].actionDisabledReason == nil else { return false }
      self.activateSuggestion(at: index, commandHeld: false); return true
    }
    peer.reveal = { [weak self] in
      guard let self, let index = currentIndex() else { return false }
      self.revealSuggestion(at: index); return true
    }
    virtualAccessibilityRows[id] = peer
    return peer
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    if let outsideClickMonitor { NSEvent.removeMonitor(outsideClickMonitor) }
    if let editCommandMonitor { NSEvent.removeMonitor(editCommandMonitor) }
    NotificationCenter.default.removeObserver(self)
    NSWorkspace.shared.notificationCenter.removeObserver(self)
  }

  override var isFlipped: Bool { true }

  override func hitTest(_ point: NSPoint) -> NSView? {
    // Transparent shadow gutters do not take pointer ownership from the page.
    guard !passivePreview, !isHidden, cardView.frame.contains(convert(point, from: superview)) else { return nil }
    return super.hitTest(point)
  }

  override func layout() {
    super.layout()
    let previousViewportSize = suggestionScrollView.contentSize
    cardView.frame = RadiusNativeOmniboxPanelLayout.card(inPaintBounds: bounds)
    panelPaintView.frame = bounds
    panelPaintView.update(card: cardView.frame, theme: panelTheme,
      increasedContrast: currentAccessibilityAppearance.increasedContrast,
      reduceTransparency: currentAccessibilityAppearance.reduceTransparency)
    let scopeWidth = measuredScopeWidth()
    let iconSize = RadiusNativeOmniboxRowMetrics.iconSize
    searchIcon.frame = CGRect(x: 29 - iconSize / 2, y: 29 - iconSize / 2, width: iconSize, height: iconSize)
    actionPreviewFileIcon.frame = searchIcon.frame
    actionsBadge.isHidden = !showsScopePill
    if scopeWidth > 0 {
      scopeLabel.isHidden = showsScopePill
      scopeSeparator.isHidden = showsScopePill
      actionsBadge.frame = CGRect(x: 46, y: 18, width: scopeWidth, height: RadiusNativeOmniboxActionsBadge.height)
      scopeLabel.frame = CGRect(x: 46, y: 20, width: scopeWidth, height: 26)
      scopeSeparator.frame = CGRect(x: 46 + scopeWidth + 12, y: 22, width: 1, height: 16)
    } else {
      scopeLabel.isHidden = true
      scopeSeparator.isHidden = true
    }
    textField.frame = RadiusNativeOmniboxPanelLayout.textField(cardWidth: cardView.bounds.width,
      scopeWidth: scopeWidth, actionsMode: showsScopePill)
    if let site = session?.matchingSite {
      let field = textField.frame
      let gap: CGFloat = 8
      let keyWidth = ceil(siteOfferKey.attributedStringValue.size().width) + 14
      let fullTitle = "Search " + site.name
      // Measure unconstrained text. A label's intrinsic size can reflect its
      // previous, narrower frame after an edit or a window resize.
      func labelWidth(_ title: String) -> CGFloat {
        ceil((title as NSString).size(withAttributes: [.font: siteOfferTitle.font!]).width) + 6
      }
      let iconSize: CGFloat = 16
      let iconGap: CGFloat = 4
      let aliasWidth = ceil(textField.attributedStringValue.size().width) + 12
      let inputReserve = max(64, min(aliasWidth, field.width * 0.32))
      let available = field.width - iconSize - iconGap - inputReserve - keyWidth - 2 * gap
      let title = labelWidth(fullTitle) <= available ? fullTitle : "Site search"
      if siteOfferTitle.stringValue != title { siteOfferTitle.stringValue = title }
      siteOfferTitle.toolTip = title == fullTitle ? nil : fullTitle
      let titleWidth = labelWidth(title)
      siteOfferKey.frame = CGRect(x: field.maxX - keyWidth, y: field.midY - 9, width: keyWidth, height: 18)
      siteOfferTitle.frame = CGRect(x: siteOfferKey.frame.minX - gap - titleWidth, y: field.midY - 9, width: titleWidth, height: 18)
      siteOfferIcon.frame = CGRect(x: siteOfferTitle.frame.minX - iconGap - iconSize, y: field.midY - iconSize / 2, width: iconSize, height: iconSize)
      textField.frame.size.width = max(1, siteOfferIcon.frame.minX - gap - field.minX)
    }
    textField.font = .systemFont(ofSize: commandPalette ? 16 : 13)
    updatePassiveCaret()
    let visibleSuggestionCount = session?.suggestions.count ?? 0
    let sectionTitles = presentedSectionTitles
    let groupedLayout = RadiusNativeOmniboxTabSearchLayout(suggestions: usesGroupedList ? session?.suggestions ?? [] : [],
      width: max(0, cardView.bounds.width - 16), commandPalette: commandPalette,
      sectionTitles: usesGroupedList ? sectionTitles : nil)
    let listHeight = usesGroupedList ? groupedLayout.height : commandPalette
      ? CGFloat(visibleSuggestionCount) * RadiusNativeOmniboxPanelLayout.paletteRowPitch
      : RadiusNativeOmniboxPanelLayout.listHeight(suggestionCount: visibleSuggestionCount)
    suggestionScrollView.frame = RadiusNativeOmniboxPanelLayout.listViewport(
      cardBounds: cardView.bounds, suggestionCount: visibleSuggestionCount)
    if commandPalette {
      suggestionScrollView.frame = CGRect(x: 8, y: RadiusNativeOmniboxPanelLayout.paletteListTop,
        width: max(0, cardView.bounds.width - 16),
        height: min(listHeight, max(0, cardView.bounds.height - RadiusNativeOmniboxPanelLayout.paletteListTop
          - RadiusNativeOmniboxPanelLayout.paletteFooterHeight - 8)))
    }
    suggestionListView.frame = CGRect(
      x: 0,
      y: 0,
      width: suggestionScrollView.contentSize.width,
      height: listHeight
    )
    for label in sectionLabels.values { label.isHidden = true }
    for divider in sectionDividers.values { divider.isHidden = true }
    resultFrames = usesGroupedList ? groupedLayout.rows : (0..<visibleSuggestionCount).map { index in
      CGRect(x: 0,
        y: CGFloat(index) * (commandPalette ? RadiusNativeOmniboxPanelLayout.paletteRowPitch : RadiusNativeOmniboxPanelLayout.rowPitch),
        width: suggestionListView.bounds.width,
        height: commandPalette ? RadiusNativeOmniboxPanelLayout.paletteRowHeight : RadiusNativeOmniboxPanelLayout.rowHeight)
    }
    if usesGroupedList {
      for index in groupedLayout.rows.indices {
        if let heading = groupedLayout.headings[index], let title = sectionTitles[index] {
          if title.isEmpty {
            let divider = sectionDividers[index] ?? NSView()
            if sectionDividers[index] == nil {
              divider.wantsLayer = true
              suggestionListView.addSubview(divider)
              sectionDividers[index] = divider
            }
            divider.isHidden = false
            divider.layer?.backgroundColor = NSColor.separatorColor.cgColor
            divider.frame = CGRect(x: heading.minX, y: heading.midY, width: heading.width, height: 1)
          } else {
            let label = sectionLabels[index] ?? RadiusNativeTextField(labelWithString: "")
            if sectionLabels[index] == nil {
              label.font = .systemFont(ofSize: 11, weight: .medium)
              label.textColor = .secondaryLabelColor
              suggestionListView.addSubview(label)
              sectionLabels[index] = label
            }
            label.isHidden = false
            label.stringValue = title
            label.frame = heading.insetBy(dx: 0, dy: 4)
          }
        }
      }
    }
    if isTabSearch { reconcileVisibleRows() }
    else { for row in rows where resultFrames.indices.contains(row.index) { row.frame = resultFrames[row.index] } }
    footer.isHidden = !commandPalette
    footer.frame = CGRect(x: 0, y: max(0, cardView.bounds.height - RadiusNativeOmniboxPanelLayout.paletteFooterHeight),
      width: cardView.bounds.width, height: RadiusNativeOmniboxPanelLayout.paletteFooterHeight)
    submitButton.frame = RadiusNativeOmniboxPanelLayout.submitButton(cardBounds: cardView.bounds)
    submitButton.isHidden = commandPalette
    if suggestionScrollView.contentSize != previousViewportSize {
      revealSelectedSuggestion()
    }
    updateSelectionHighlight()
  }

  private func updateSelectionHighlight() {
    guard let session, session.selectionHighlightVisible,
      let index = session.selectedIndex,
      let row = rows.first(where: { !$0.isHidden && $0.index == index })
    else { selectionHighlight.reset(); return }
    selectionHighlight.update(frame: row.frame, color: row.selectionFill,
      borderColor: row.selectionBorder, borderWidth: row.selectionBorderWidth)
  }

  func show(
    request: RadiusNativeOmniboxShowRequest,
    onInput: @escaping (RadiusNativeOmniboxInputEvent) -> Void,
    onResolve: @escaping (RadiusNativeOmniboxResponse) -> Void,
    passivePreview: Bool = false
  ) -> Bool {
    let initialSession = RadiusNativeOmniboxSession(request: request, allowsZeroPrefixResults: commandPalette)
    guard !request.promptId.isEmpty,
      let paintFrame = normalizedFrame(request.anchorRect.cgRect, suggestionCount: initialSession.suggestions.count) else { return false }
    if !finished {
      finish(with: session?.dismissResponse() ?? .init(action: "dismiss", value: nil))
    }
    self.request = request
    self.passivePreview = passivePreview
    self.session = initialSession
    self.onInput = onInput
    self.onResolve = onResolve
    finished = false
    interactionState.beginSession()
    keyboardSelectionActive = false
    lastPointerSelectionLocation = nil
    selectionHighlight.reset()
    externalEditUndoManager.removeAllActions()
    inlineCompletionRange = nil
    lastAccessibilitySelectedIdentity = nil
    lastAccessibilitySelectedIndex = nil
    preventInlineAutocompleteForNextChange = false
    frame = paintFrame
    isHidden = false
    updateAppearance()
    textField.isEditable = !passivePreview
    textField.isSelectable = !passivePreview
    render(selectInitialText: !passivePreview && request.selectInitialText != false)
    // Tutorial reuse: no monitors, focus changes, animations, or real commands.
    if passivePreview { return true }
    panelPaintView.reveal(reducedMotion: currentAccessibilityAppearance.reduceMotion)
    submitButton.reveal(reducedMotion: currentAccessibilityAppearance.reduceMotion)
    installOutsideClickMonitor()
    installEditCommandMonitor()
    installLifecycleObservers()
    window?.makeKey()
    window?.makeFirstResponder(textField)
    if let input = initialSession.initialSubactionInput { onInput(input) }
    DispatchQueue.main.async { [weak self] in
      guard let self, self.isSessionActive else { return }
      self.window?.makeFirstResponder(self.textField)
      self.applyInitialSelection()
    }
    return true
  }

  func update(_ update: RadiusNativeOmniboxUpdateRequest) -> Bool {
    guard !finished else { return false }
    guard
      let readyUpdate = interactionState.receive(
        update: update,
        isComposing: isComposing
      )
    else {
      DispatchQueue.main.async { [weak self] in
        self?.applyDeferredUpdateIfReady()
      }
      return true
    }
    return applyUpdate(readyUpdate)
  }

  // Presentation-only tutorial input. Never emits an input/resolve callback,
  // installs a monitor, or borrows the user's field editor. Live sessions
  // cannot use this path.
  @discardableResult
  func setPassivePreviewValue(_ value: String) -> Bool {
    guard passivePreview, !finished, var session else { return false }
    _ = session.edit(displayValue: value, preventInlineAutocomplete: true)
    self.session = session
    render(selectInitialText: false)
    return true
  }
  var passivePreviewValue: String? { passivePreview ? session?.rawValue : nil }
  var debugPassiveCaretFrame: CGRect { passiveCaret?.isHidden == false ? passiveCaret?.frame ?? .zero : .zero }
  func setPassiveCaretVisible(_ visible: Bool) {
    guard passivePreview else { return }
    CATransaction.begin(); CATransaction.setDisableActions(true)
    passiveCaret?.opacity = visible ? 1 : 0
    CATransaction.commit()
  }

  private func updatePassiveCaret() {
    guard passivePreview, !finished, let cell = textField.cell, let font = textField.font else {
      passiveCaret?.isHidden = true
      return
    }
    if passiveCaret == nil {
      let caret = CALayer()
      textField.wantsLayer = true
      textField.layer?.addSublayer(caret)
      passiveCaret = caret
    }
    let textRect = cell.drawingRect(forBounds: textField.bounds)
    let width = (textField.stringValue as NSString).size(withAttributes: [.font: font]).width
    let height = ceil(font.ascender - font.descender)
    let scale = window?.backingScaleFactor ?? 2
    // NSTextField's drawing rect includes extra space below the visible glyphs.
    // Lift the passive insertion bar to match the text's optical alignment.
    let baselineLift: CGFloat = textField.isFlipped ? -2 : 2
    CATransaction.begin(); CATransaction.setDisableActions(true)
    passiveCaret?.isHidden = false
    passiveCaret?.backgroundColor = (textField.textColor ?? .labelColor).cgColor
    passiveCaret?.frame = CGRect(x: min(textRect.maxX - 1, round((textRect.minX + width) * scale) / scale),
      y: floor(textRect.midY - height / 2) + baselineLift, width: 1, height: height)
    CATransaction.commit()
  }

  private func applyUpdate(_ update: RadiusNativeOmniboxUpdateRequest) -> Bool {
    guard !finished, var session else { return false }
    guard session.apply(update) else { return true }
    self.session = session
    if let appearance = update.appearance {
      request = request.map {
        RadiusNativeOmniboxShowRequest(
          promptId: $0.promptId,
          siteSearch: $0.siteSearch,
          targetTabId: $0.targetTabId,
          targetCellId: $0.targetCellId,
          sourceNativeLayoutRevision: $0.sourceNativeLayoutRevision,
          anchorRect: $0.anchorRect,
          initialValue: $0.initialValue,
          selectInitialText: $0.selectInitialText,
          initialSelectionStart: $0.initialSelectionStart,
          placeholder: $0.placeholder,
          accentColor: $0.accentColor,
          appearance: appearance,
          scope: update.scope,
          suggestions: $0.suggestions,
          defaultActions: $0.defaultActions,
          actions: $0.actions,
          actionsTabEnabled: $0.actionsTabEnabled,
          initialActionsMode: $0.initialActionsMode,
          initialSubaction: $0.initialSubaction
        )
      }
    }
    if let anchorFrame = request?.anchorRect.cgRect,
      let paintFrame = normalizedFrame(anchorFrame, suggestionCount: session.suggestions.count) {
      frame = paintFrame
    }
    updateAppearance()
    render(selectInitialText: false)
    return true
  }

  func reanchor(
    anchorRect: RadiusNativeBrowserGeometryRect,
    accentColor: String,
    appearance: String
  ) -> Bool {
    guard !finished, let request,
      let paintFrame = normalizedFrame(anchorRect.cgRect, suggestionCount: session?.suggestions.count ?? 0) else { return false }
    // Routine native layout acknowledgements must not interrupt Tab's pulse.
    // Actual geometry/theme changes still settle before retargeting the paint.
    if frame != paintFrame || request.accentColor != accentColor || request.appearance != appearance {
      panelPaintView.settle(); submitButton.settle()
    }
    self.request = RadiusNativeOmniboxShowRequest(
      promptId: request.promptId,
      siteSearch: request.siteSearch,
      targetTabId: request.targetTabId,
      targetCellId: request.targetCellId,
      sourceNativeLayoutRevision: request.sourceNativeLayoutRevision,
      anchorRect: anchorRect,
      initialValue: request.initialValue,
      selectInitialText: request.selectInitialText,
      initialSelectionStart: request.initialSelectionStart,
      placeholder: request.placeholder,
      accentColor: accentColor,
      appearance: appearance,
      scope: request.scope,
      suggestions: request.suggestions,
      defaultActions: request.defaultActions,
      actions: request.actions,
      actionsTabEnabled: request.actionsTabEnabled,
      initialActionsMode: request.initialActionsMode,
      initialSubaction: request.initialSubaction
    )
    frame = paintFrame
    updateAppearance()
    needsLayout = true
    layoutSubtreeIfNeeded()
    return true
  }

  func hide(promptId: String) -> Bool {
    guard !finished, session?.promptId == promptId else { return false }
    finish(with: session?.dismissResponse() ?? .init(action: "dismiss", value: nil))
    return true
  }

  func debugReplaceText(_ value: String) {
    commitExternalText(value)
  }

  func debugMoveSelection(by delta: Int) {
    moveSelection(by: delta)
  }

  @discardableResult
  func debugCommitExternalText(from pasteboard: NSPasteboard) -> Bool {
    textField.commitExternalText(from: pasteboard)
  }

  func debugUndo() {
    externalEditUndoManager.undo()
  }

  func debugRedo() {
    externalEditUndoManager.redo()
  }

  @discardableResult
  func debugPerformCommand(_ selector: Selector) -> Bool {
    guard let editor = textField.currentEditor() as? NSTextView else { return false }
    return control(textField, textView: editor, doCommandBy: selector)
  }

  func debugSubmit(commandHeld: Bool = false) {
    submit(commandHeld: commandHeld)
  }

  func debugSetCommandHeld(_ held: Bool) {
    render(selectInitialText: false, preserveEditorValue: true, commandHeld: held)
  }

  func dismissActiveSession(restorePageFocus: Bool = true) {
    guard !finished else { return }
    // Native dialogs take focus synchronously. Their dismissal response must
    // also prevent the renderer from restoring page focus after the IPC reply.
    finish(with: .init(action: "dismiss", value: nil,
      restorePageFocus: restorePageFocus ? nil : false))
  }

  func control(_ control: NSControl, textShouldEndEditing fieldEditor: NSText) -> Bool {
    // A previous navigation can attach/focus a render widget after Cmd+T has
    // reopened the palette. Keep the native field editor's responder ownership
    // for this session, instead of trying to recover it after a delayed blur.
    // Submit, Escape, outside click and teardown mark the session finished
    // before cleanup, so their intentional focus handoff remains immediate.
    control !== textField || passivePreview || !isSessionActive
  }

  func controlTextDidChange(_ notification: Notification) {
    guard !suppressTextChanges, var session else { return }
    takeKeyboardSelectionOwnership()
    externalEditUndoManager.removeAllActions()
    if isComposing {
      interactionState.noteCompositionStarted()
      return
    }
    if interactionState.compositionActive {
      let committedEdit = textField.stringValue != session.displayValue
      let deferredUpdate = interactionState.finishComposition(
        committedEdit: committedEdit
      )
      if !committedEdit {
        if let deferredUpdate { _ = applyUpdate(deferredUpdate) }
        return
      }
    }
    // The field editor owns the current edit; its control can still hold the
    // previous value while AppKit is delivering the change notification.
    let editedValue = textField.currentEditor()?.string ?? textField.stringValue
    let event = session.edit(
      displayValue: editedValue,
      preventInlineAutocomplete: preventInlineAutocompleteForNextChange
    )
    preventInlineAutocompleteForNextChange = false
    self.session = session
    if event.scopeChanged == true, session.activeSite != nil {
      setEditorValue(session.displayValue, selection: NSRange(location: 0, length: 0))
    }
    render(
      selectInitialText: false,
      preserveEditorValue: event.scopeChanged != true
    )
    onInput?(event)
  }

  func control(
    _ control: NSControl,
    textView: NSTextView,
    doCommandBy commandSelector: Selector
  ) -> Bool {
    if textView.hasMarkedText(),
      commandSelector == #selector(NSResponder.insertNewline(_:))
        || commandSelector == #selector(NSResponder.insertTab(_:))
        || commandSelector == #selector(NSResponder.insertBacktab(_:))
        || commandSelector == #selector(NSResponder.moveDown(_:))
        || commandSelector == #selector(NSResponder.moveUp(_:))
        || commandSelector == #selector(NSResponder.cancelOperation(_:))
    {
      return false
    }
    if commandSelector == #selector(NSResponder.insertNewline(_:)) {
      submit()
      return true
    }
    if commandSelector == #selector(NSResponder.insertTab(_:)) {
      return handleTab()
    }
    if commandSelector == #selector(NSResponder.insertBacktab(_:)), session?.isActionsMode == true {
      clearScope(preservingDisplayValue: false)
      return true
    }
    if commandSelector == #selector(NSResponder.moveDown(_:)) {
      moveSelection(by: 1)
      return true
    }
    if commandSelector == #selector(NSResponder.moveUp(_:)) {
      moveSelection(by: -1)
      return true
    }
    if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
      guard let session else { return true }
      if session.scope != nil {
        clearScope(
          preservingDisplayValue: !session.displayValue
            .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        )
      } else {
        finish(with: session.dismissResponse())
      }
      return true
    }
    if commandSelector == #selector(NSResponder.deleteBackward(_:))
      || commandSelector == #selector(NSResponder.deleteForward(_:))
      || commandSelector == #selector(NSResponder.deleteWordBackward(_:))
      || commandSelector == #selector(NSResponder.deleteToBeginningOfLine(_:))
      || commandSelector == #selector(NSResponder.deleteToBeginningOfParagraph(_:))
    {
      let modifiers = NSApp.currentEvent?.modifierFlags ?? []
      if modifiers.contains(.shift), deleteSelectedSuggestion() { return true }
      if commandSelector == #selector(NSResponder.deleteBackward(_:)),
        let session,
        session.scope != nil,
        session.displayValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      {
        clearScope(preservingDisplayValue: false)
        return true
      }
      preventInlineAutocompleteForNextChange = true
      return false
    }
    return false
  }

  private func normalizedFrame(_ rawFrame: CGRect, suggestionCount: Int) -> CGRect? {
    guard let frame = RadiusNativeOmniboxPanelLayout(anchor: rawFrame, suggestionCount: suggestionCount,
      parentIsFlipped: superview?.isFlipped ?? true, commandPalette: commandPalette,
      groupedListHeight: usesGroupedList ? RadiusNativeOmniboxTabSearchLayout(
        suggestions: session?.suggestions ?? [], width: rawFrame.width, commandPalette: commandPalette,
        sectionTitles: presentedSectionTitles).height : nil)?.paintInParent else { return nil }
    return RadiusNativeTextRendering.alignedFrame(frame, in: superview)
  }

  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    guard let request, let frame = normalizedFrame(request.anchorRect.cgRect,
      suggestionCount: session?.suggestions.count ?? 0) else { return }
    self.frame = frame
    needsLayout = true
  }

  private var showsScopePill: Bool { session?.isActionsMode == true || session?.activeSite != nil }

  private var panelTheme: RadiusNativeOmniboxPanelTheme {
    .init(dark: request?.appearance == "dark", commandPalette: commandPalette,
      actionsAccent: showsScopePill ? panelAccent : nil)
  }
  private var panelAccent: RadiusNativeRGBA {
    let color = NSColor.radiusHex(session?.activeSite?.color ?? request?.accentColor ?? "", fallback: .controlAccentColor).usingColorSpace(.sRGB)
      ?? NSColor(srgbRed: 67.0/255, green: 101.0/255, blue: 245.0/255, alpha: 1)
    return .init(red: color.redComponent, green: color.greenComponent, blue: color.blueComponent, alpha: color.alphaComponent)
  }

  private func updateAppearance() {
    let dark = request?.appearance == "dark"
    appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    textField.textColor = panelTheme.primary.omniboxNSColor
    searchIcon.contentTintColor = panelTheme.lens.omniboxNSColor
    updateScopePresentation()
    scopeSeparator.layer?.backgroundColor = panelTheme.scopeSeparator.chromeCGColor
    submitButton.update(theme: panelTheme, accent: panelAccent, enabled: !(session?.rawValue ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    if currentAccessibilityAppearance.reduceMotion { panelPaintView.settle(); submitButton.settle() }
    needsLayout = true
  }

  private func updateScopePresentation() {
    scopeLabel.stringValue = session?.scope?.label ?? ""
    scopeLabel.textColor = .secondaryLabelColor
    let site = session?.matchingSite
    if displayedSiteIconURI != site?.faviconDataUri || siteOfferIcon.image == nil {
      displayedSiteIconURI = site?.faviconDataUri
      siteOfferIcon.image = displayedSiteIconURI.flatMap(radiusImage(fromDataURI:))
        ?? NSImage(systemSymbolName: "globe", accessibilityDescription: nil)
    }
    siteOfferIcon.isHidden = site == nil
    if session?.activeSite == nil || currentAccessibilityAppearance.reduceMotion {
      layer?.removeAnimation(forKey: "siteActivation")
    }
    actionsBadge.update(title: session?.activeSite?.name ?? session?.scope?.label ?? "Actions", accent: panelAccent,
      accessibility: currentAccessibilityAppearance)
  }

  private func render(
    selectInitialText: Bool,
    preserveEditorValue: Bool = false,
    commandHeld: Bool? = nil
  ) {
    guard let session else { return }
    if renderedActionsMode != session.isActionsMode { selectionHighlight.reset() }
    renderedActionsMode = session.isActionsMode
    if !isTabSearch { ensureSuggestionRows(session.suggestions.count) }
    if isTabSearch {
      // Entering from a large root Actions catalog must not retain every
      // catalog row's controls for the lifetime of a virtualized search.
      while rows.count > 12 { rows.removeLast().removeFromSuperview() }
      let ids = Set(session.suggestions.map(\.stableIdentity))
      virtualAccessibilityRows = virtualAccessibilityRows.filter { ids.contains($0.key) }
      suggestionListView.virtualChildren = { [weak self] in
        guard let self, let session = self.session else { return [] }
        return session.suggestions.indices.compactMap { self.virtualAccessibilityRow(at: $0) }
      }
    } else {
      virtualAccessibilityRows.removeAll()
      suggestionListView.virtualChildren = nil
    }
    // `autohidesScrollers` still shows a track under macOS's "Always" setting.
    // Actions keep scrolling and accessibility, but never draw a scroll bar.
    suggestionScrollView.hasVerticalScroller = !session.isActionsMode
    suggestionScrollView.hasHorizontalScroller = false
    // Local edits can reveal/hide default actions before any browser reply.
    // Size from the same session as the rows, including the first frame.
    if let anchor = request?.anchorRect.cgRect,
      let paintFrame = normalizedFrame(anchor, suggestionCount: session.suggestions.count),
      frame != paintFrame {
      frame = paintFrame
    }
    updateScopePresentation()
    textField.setAccessibilityLabel(session.activeSite.map { "Search " + $0.name } ?? (session.isActionsMode ? "Search \(session.scope?.label ?? "actions")" : "Address and search"))
    let offer = session.matchingSite
    siteOfferTitle.setAccessibilityLabel(offer.map { "Search " + $0.name })
    siteOfferTitle.isHidden = offer == nil
    siteOfferKey.isHidden = offer == nil
    siteOfferKey.layer?.backgroundColor = NSColor.quaternaryLabelColor.cgColor
    textField.setAccessibilityHelp(offer.map { "Press Tab to search " + $0.name } ?? (session.isActionsMode
      ? "Use arrow keys to select an action, Return to run it, Tab or Escape to return to search."
      : session.actionsTabEnabled
        ? "Press Tab before typing, or type greater-than, to search Actions."
        : "Type greater-than to search Actions."))
    submitButton.setAccessibilityLabel(session.isActionsMode ? "Run action" : "Search or navigate")
    textField.placeholderString =
      session.scope?.placeholder ?? request?.placeholder ?? (!commandPalette && session.actionsTabEnabled
        ? "Search or enter URL. Tab for actions" : "Search or enter URL")
    // Compose the final value before touching NSText. Resetting to the literal
    // first loses the selected suffix and paints a blank-completion frame.
    let actionPreview = session.previewingSelection && session.selectedSuggestion?.isPaletteAction == true
      && session.selectedSuggestion?.isActionsEmptyState != true
      ? session.selectedSuggestion : nil
    if actionPreview == nil { actionPreviewIdentity = nil }
    updateSearchIcon(for: actionPreview)
    let completed = actionPreview == nil && applyInlineCompletionIfAvailable()
    if let actionPreview, !isComposing {
      // Preview the action without changing the query used to filter or submit.
      // Select it once; theme/flags/result refreshes must preserve user caret moves.
      if actionPreviewIdentity != actionPreview.stableIdentity || textField.stringValue != actionPreview.title {
        setEditorValue(actionPreview.title, selection: NSRange(location: 0, length: (actionPreview.title as NSString).length))
      }
      actionPreviewIdentity = actionPreview.stableIdentity
    } else if !completed && !preserveEditorValue && !isComposing {
      let currentRange = textField.currentEditor()?.selectedRange
      let ownsInlineSelection = inlineCompletionRange != nil && currentRange == inlineCompletionRange
      // A click/caret move belongs to the user, not a provider result update.
      if inlineCompletionRange == nil || ownsInlineSelection || session.previewingSelection {
        setEditorValue(session.displayValue, selection: ownsInlineSelection
          ? NSRange(location: (session.displayValue as NSString).length, length: 0) : nil)
      }
    }
    if !isTabSearch {
      for (index, row) in rows.enumerated() { configure(row, at: index, commandHeld: commandHeld) }
    }
    updateFooter(commandHeld: commandHeld ?? (NSApp.currentEvent?.modifierFlags.contains(.command) == true))
    suggestionListView.isHidden = session.suggestions.isEmpty
    suggestionScrollView.isHidden = session.suggestions.isEmpty
    textField.setAccessibilityExpanded(!session.suggestions.isEmpty)
    let selectedIdentity =
      session.selectionHighlightVisible
      ? session.selectedSuggestion?.stableIdentity
      : nil
    var selectedRows: [Any] = []
    if session.selectionHighlightVisible, let index = session.selectedIndex {
      if isTabSearch, let peer = virtualAccessibilityRow(at: index) { selectedRows = [peer] }
      else { selectedRows = rows.filter { !$0.isHidden && $0.index == index } }
    }
    suggestionListView.setAccessibilitySelectedChildren(selectedRows)
    let selectedIndex = session.selectionHighlightVisible ? session.selectedIndex : nil
    let selectionChanged = selectedIdentity != lastAccessibilitySelectedIdentity
      || selectedIndex != lastAccessibilitySelectedIndex
    if selectionChanged {
      lastAccessibilitySelectedIdentity = selectedIdentity
      lastAccessibilitySelectedIndex = selectedIndex
      NSAccessibility.post(
        element: suggestionListView,
        notification: .selectedRowsChanged
      )
    }
    submitButton.update(theme: panelTheme, accent: panelAccent, enabled: !session.rawValue
      .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    needsLayout = true
    layoutSubtreeIfNeeded()
    if selectionChanged { revealSelectedSuggestion() }
    if selectInitialText {
      window?.makeFirstResponder(textField)
      applyInitialSelection()
    }
  }

  private func applyInitialSelection() {
    let editor = textField.currentEditor()
    guard
      interactionState.claimInitialSelection(
        hasUserEditedInput: session?.hasUserEditedInput ?? true,
        editorAvailable: editor != nil,
        isComposing: isComposing
      ), let editor
    else { return }
    let valueLength = (textField.stringValue as NSString).length
    if request?.selectInitialText != false {
      editor.selectedRange = NSRange(location: 0, length: valueLength)
    } else {
      let location = min(request?.initialSelectionStart ?? valueLength, valueLength)
      editor.selectedRange = NSRange(location: location, length: 0)
    }
  }

  private func updateSearchIcon(for suggestion: RadiusNativeOmniboxSuggestion?) {
    searchIcon.isHidden = false
    actionPreviewFileIcon.isHidden = true
    searchIcon.contentTintColor = panelTheme.lens.omniboxNSColor
    guard let suggestion else {
      searchIcon.image = NSImage(systemSymbolName: "magnifyingglass", accessibilityDescription: nil)
      return
    }
    switch RadiusNativeOmniboxRowPresentation(suggestion: suggestion).icon {
    case .systemSymbol(let symbol):
      searchIcon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
    case .terminal:
      searchIcon.image = RadiusNativeOmniboxTerminalGlyph.image
    case .projectFolder:
      searchIcon.image = RadiusNativeProjectFolderIcon.image(expanded: false)
      searchIcon.contentTintColor = nil
    case .fileType(let descriptor):
      searchIcon.isHidden = true
      actionPreviewFileIcon.configure(descriptor, dark: request?.appearance == "dark",
        increasedContrast: currentAccessibilityAppearance.increasedContrast)
      actionPreviewFileIcon.isHidden = false
    case .faviconDataURI(let uri, let fallback):
      searchIcon.image = radiusImage(fromDataURI: uri)
        ?? NSImage(systemSymbolName: fallback, accessibilityDescription: nil)
      searchIcon.contentTintColor = nil
    case .none:
      searchIcon.image = NSImage(systemSymbolName: "magnifyingglass", accessibilityDescription: nil)
    }
  }

  private func setEditorValue(_ value: String, selection: NSRange?) {
    // Result streams and appearance updates need not replace unchanged text.
    // NSText resets its selection on assignment, even for the same string.
    let editor = textField.currentEditor()
    if textField.stringValue == value, editor == nil || editor?.string == value {
      if let selection {
        editor?.selectedRange = selection
        inlineCompletionRange = nil
      }
      return
    }
    suppressTextChanges = true
    let previousSelection = editor?.selectedRange
    textField.stringValue = value
    if let editor {
      if editor.string != value { editor.string = value }
      if let selection = selection ?? previousSelection {
        let length = (value as NSString).length
        let location = min(selection.location, length)
        editor.selectedRange = NSRange(location: location, length: min(selection.length, length - location))
      }
      editor.needsDisplay = true
    }
    suppressTextChanges = false
    inlineCompletionRange = nil
    textField.needsDisplay = true
    cardView.needsDisplay = true
    needsDisplay = true
    window?.contentView?.needsDisplay = true
  }

  private func revealSelectedSuggestion() {
    guard let session, session.selectionHighlightVisible,
      let index = session.selectedIndex
    else { return }
    revealSuggestion(at: index)
  }

  private func revealSuggestion(at index: Int) {
    guard resultFrames.indices.contains(index) else { return }
    if !suggestionScrollView.documentVisibleRect.contains(resultFrames[index]) {
      suggestionListView.scrollToVisible(resultFrames[index])
    }
    if isTabSearch { reconcileVisibleRows(); updateSelectionHighlight() }
  }

  @discardableResult
  private func applyInlineCompletionIfAvailable() -> Bool {
    guard let session, !isComposing else { return false }
    let suffix = session.inlineCompletionSuffix
    guard !suffix.isEmpty else { return false }
    let typed = session.literalDisplayValue
    let display = typed + suffix
    guard let editor = textField.currentEditor() else { return false }
    let typedLength = (typed as NSString).length
    let displayLength = (display as NSString).length
    let currentRange = editor.selectedRange
    let canReplace =
      editor.string == typed && currentRange.length == 0 && currentRange.location == typedLength
      || (inlineCompletionRange != nil && inlineCompletionRange == currentRange)
    guard canReplace else { return false }
    let suffixRange = NSRange(location: typedLength, length: displayLength - typedLength)
    setEditorValue(display, selection: suffixRange)
    inlineCompletionRange = suffixRange
    return true
  }

  private func measuredScopeWidth() -> CGFloat {
    if showsScopePill {
      let width = actionsBadge.intrinsicContentSize.width
      // Apply the same input-space cap as keyword scopes without adding their
      // text-field padding to the badge's own horizontal insets.
      return min(width, RadiusNativeOmniboxPanelLayout.scopeWidth(measured: width, cardWidth: cardView.bounds.width))
    }
    guard !scopeLabel.stringValue.isEmpty else { return 0 }
    return RadiusNativeOmniboxPanelLayout.scopeWidth(
      measured: scopeLabel.intrinsicContentSize.width, cardWidth: cardView.bounds.width)
  }

  private func commitExternalText(_ value: String) {
    replaceExternalText(value, selection: nil)
  }

  private func replaceExternalText(_ value: String, selection: NSRange?) {
    guard permitsCommittedInteraction, var session else { return }
    takeKeyboardSelectionOwnership()
    let previousValue = session.displayValue
    let previousSelection = textField.currentEditor()?.selectedRange
    externalEditUndoManager.beginUndoGrouping()
    externalEditUndoManager.registerUndo(withTarget: self) { target in
      target.replaceExternalText(previousValue, selection: previousSelection)
    }
    externalEditUndoManager.setActionName("Paste")
    externalEditUndoManager.endUndoGrouping()
    let event = session.edit(displayValue: value, preventInlineAutocomplete: true)
    self.session = session
    let valueLength = (session.displayValue as NSString).length
    setEditorValue(
      session.displayValue,
      selection: selection.map {
        NSRange(
          location: min($0.location, valueLength),
          length: min($0.length, max(0, valueLength - min($0.location, valueLength)))
        )
      } ?? NSRange(location: valueLength, length: 0))
    render(selectInitialText: false)
    onInput?(event)
  }

  private func takeKeyboardSelectionOwnership() {
    // Rebuilt tracking areas can enter a stationary pointer after render/scroll.
    // Typing (including composition/paste) and arrows own selection until actual
    // pointer motion; a result refresh must never turn old hover into an edit.
    keyboardSelectionActive = true
  }

  private func moveSelection(by delta: Int) {
    guard permitsCommittedInteraction,
      var session,
      let event = session.moveSelection(by: delta)
    else { return }
    takeKeyboardSelectionOwnership()
    self.session = session
    render(selectInitialText: false)
    onInput?(event)
  }

  private func selectSuggestion(at index: Int) {
    guard permitsCommittedInteraction,
      var session,
      let event = session.selectSuggestion(at: index)
    else { return }
    self.session = session
    // Pointer selection is immediate, including interruption of keyboard motion.
    selectionHighlight.reset()
    render(selectInitialText: false)
    onInput?(event)
  }

  private func hoverSuggestion(at index: Int, event: NSEvent) -> Bool {
    guard permitsCommittedInteraction,
      let session, session.suggestions.indices.contains(index)
    else { return false }
    let takingOverKeyboard = keyboardSelectionActive
    if keyboardSelectionActive {
      guard event.type == .mouseMoved,
        lastPointerSelectionLocation != event.locationInWindow
      else { return false }
    }
    keyboardSelectionActive = false
    lastPointerSelectionLocation = event.locationInWindow
    if session.selectedIndex != index || !session.selectionHighlightVisible || !session.previewingSelection {
      selectSuggestion(at: index)
    } else if takingOverKeyboard {
      // The pointer may enter the keyboard animation's destination row.
      // Snap the existing highlight without rebuilding the row list or editor.
      selectionHighlight.reset()
      updateSelectionHighlight()
    }
    return !finished && !keyboardSelectionActive
  }

  private func activateSuggestion(at index: Int, commandHeld: Bool) {
    guard permitsCommittedInteraction, var session else { return }
    _ = session.selectSuggestion(at: index)
    self.session = session
    submit(commandHeld: commandHeld)
  }

  private func activateAction(at index: Int, actionIndex: Int) {
    guard permitsCommittedInteraction,
      var session,
      let response = session.submitActionResponse(
        suggestionIndex: index,
        actionIndex: actionIndex
      )
    else { return }
    self.session = session
    finish(with: response)
  }

  private func deleteSuggestion(at index: Int) {
    guard permitsCommittedInteraction, var session else { return }
    _ = session.selectSuggestion(at: index)
    self.session = session
    _ = deleteSelectedSuggestion()
  }

  @discardableResult
  private func deleteSelectedSuggestion() -> Bool {
    guard permitsCommittedInteraction,
      var session,
      let event = session.deleteSelectedSuggestion()
    else { return false }
    self.session = session
    if let anchorFrame = request?.anchorRect.cgRect,
      let paintFrame = normalizedFrame(anchorFrame, suggestionCount: session.suggestions.count) {
      frame = paintFrame
    }
    render(selectInitialText: false)
    onInput?(event)
    return true
  }

  private func updateFooter(commandHeld: Bool) {
    guard let session else { return }
    let selected = session.selectedSuggestion
    let split = selected?.isPaletteAction == true && selected?.isCommandAction != true && selected?.affordance != nil
    let primary: String
    if split && commandHeld { primary = "Split right" }
    else if selected?.subaction != nil { primary = "Open" }
    else if selected?.isPaletteAction == true { primary = selected?.isCommandAction == true ? "Run command" : "Open" }
    else { primary = "Search or open" }
    let toggleAvailable = session.isActionsMode || (session.actionsTabEnabled && session.scope == nil)
    footer.update(primaryTitle: primary, enabled: selected?.actionDisabledReason == nil &&
      (selected != nil || !session.rawValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty),
      actionsTitle: toggleAvailable ? (session.isActionsMode ? "Search" : "Actions") : nil,
      hint: split ? "⌘↵  Open in split" : "↑↓  Navigate", dark: request?.appearance == "dark")
  }

  private func toggleActions() -> Bool {
    guard permitsCommittedInteraction, var session else { return false }
    if session.isActionsMode {
      clearScope(preservingDisplayValue: false)
      return true
    }
    if session.actionsTabEnabled && session.scope == nil {
      let transition = panelPaintView.captureActionsTransition()
      let event = session.enterActions()
      self.session = session
      render(selectInitialText: false)
      panelPaintView.animateActionsTransition(from: transition, reducedMotion: currentAccessibilityAppearance.reduceMotion)
      onInput?(event)
      return true
    }
    return false
  }

  private func animateSiteActivation() {
    guard !currentAccessibilityAppearance.reduceMotion, let layer else { return }
    let flipped = layer.superlayer?.isGeometryFlipped ?? superview?.isFlipped ?? false
    let hop = CAKeyframeAnimation(keyPath: "position.y")
    hop.isAdditive = true
    hop.values = [0, flipped ? -3 : 3, 0]
    hop.keyTimes = [0, 0.45, 1]
    hop.timingFunctions = [CAMediaTimingFunction(name: .easeOut), CAMediaTimingFunction(name: .easeInEaseOut)]
    hop.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
    layer.add(hop, forKey: "siteActivation")
  }

  private func handleTab() -> Bool {
    guard permitsCommittedInteraction, var session else { return false }
    if session.isActionsMode || (session.actionsTabEnabled && session.scope == nil &&
      (session.displayValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !session.hasUserEditedInput)) {
      return toggleActions()
    }
    if let site = session.matchingSite {
      let event = session.enterSite(site)
      self.session = session
      setEditorValue(session.displayValue, selection: NSRange(location: 0, length: 0))
      render(selectInitialText: false)
      animateSiteActivation()
      onInput?(event)
      return true
    }
    if !session.displayValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      session.confirmSelectedTabSwitchIfAvailable()
    {
      self.session = session
      render(selectInitialText: false, preserveEditorValue: true)
      return true
    }
    if let event = session.acceptInlineCompletion() {
      self.session = session
      render(selectInitialText: false)
      onInput?(event)
      return true
    }
    if let event = session.activateKeywordHintIfAvailable() {
      self.session = session
      render(selectInitialText: false)
      onInput?(event)
      return true
    }
    return true
  }

  @objc private func submitPressed() {
    submit()
  }

  private func submit(commandHeld: Bool? = nil) {
    guard permitsCommittedInteraction else { return }
    if var session, let event = session.enterSelectedSubaction() {
      self.session = session
      render(selectInitialText: false)
      onInput?(event)
      return
    }
    guard permitsCommittedInteraction, let response = session?.submitResponse(
      commandHeld: commandHeld ?? (NSApp.currentEvent?.modifierFlags.contains(.command) == true)
    ) else { return }
    finish(with: response)
  }

  private func finish(with response: RadiusNativeOmniboxResponse) {
    guard !finished else { return }
    finished = true
    let resolve = onResolve
    cleanup()
    resolve?(response)
  }

  private func cleanup() {
    passiveCaret?.isHidden = true
    layer?.removeAnimation(forKey: "siteActivation")
    panelPaintView.reset(); submitButton.settle()
    selectionHighlight.reset()
    if let outsideClickMonitor {
      NSEvent.removeMonitor(outsideClickMonitor)
      self.outsideClickMonitor = nil
    }
    if let editCommandMonitor {
      NSEvent.removeMonitor(editCommandMonitor)
      self.editCommandMonitor = nil
    }
    if !passivePreview { window?.makeFirstResponder(nil) }
    isHidden = true
    session = nil
    resultFrames.removeAll()
    virtualAccessibilityRows.removeAll()
    suggestionListView.virtualChildren = nil
    request = nil
    onInput = nil
    onResolve = nil
    inlineCompletionRange = nil
    interactionState.endSession()
    keyboardSelectionActive = false
    lastPointerSelectionLocation = nil
    lastAccessibilitySelectedIdentity = nil
    lastAccessibilitySelectedIndex = nil
    NotificationCenter.default.removeObserver(
      self,
      name: NSApplication.didResignActiveNotification,
      object: nil
    )
    NotificationCenter.default.removeObserver(
      self,
      name: NSWindow.willCloseNotification,
      object: window
    )
    NSWorkspace.shared.notificationCenter.removeObserver(
      self,
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,
      object: nil
    )
  }

  private func installOutsideClickMonitor() {
    if let outsideClickMonitor { NSEvent.removeMonitor(outsideClickMonitor) }
    outsideClickMonitor = NSEvent.addLocalMonitorForEvents(
      matching: [.leftMouseDown, .rightMouseDown]
    ) { [weak self] event in
      self?.preparePointerEventForDispatch(event) ?? event
    }
  }

  func preparePointerEventForDispatch(_ event: NSEvent) -> NSEvent {
    guard !finished else { return event }
    guard event.window === window else {
      if let session { finish(with: session.dismissResponse()) }
      return event
    }
    let location = convert(event.locationInWindow, from: nil)
    if cardView.frame.contains(location) {
      onPreparePointerDispatch?()
    } else if let session {
      finish(with: session.dismissResponse())
    }
    // Never forward mouseDown ourselves: the original event must pass through
    // NSWindow once, retaining field-editor, modifier, and click-count semantics.
    return event
  }

  private func installEditCommandMonitor() {
    if let editCommandMonitor { NSEvent.removeMonitor(editCommandMonitor) }
    editCommandMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .flagsChanged]) {
      [weak self] event in
      guard let self,
        !self.finished,
        event.window === self.window,
        self.window?.isKeyWindow == true
      else { return event }
      let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
      if event.type == .flagsChanged {
        self.render(selectInitialText: false, preserveEditorValue: true, commandHeld: flags.contains(.command))
        return event
      }
      // Consume Tab before AppKit can move focus into a row/button, including
      // when a pointer interaction moved focus out of the field editor.
      if event.keyCode == 48, self.session?.isActionsMode == true,
        flags.intersection([.command, .control, .option]).isEmpty,
        self.permitsCommittedInteraction {
        self.clearScope(preservingDisplayValue: false)
        self.window?.makeFirstResponder(self.textField)
        return nil
      }
      if flags.contains(.command), [36, 76].contains(event.keyCode),
        self.session?.selectedSuggestion?.isPaletteAction == true, !self.isComposing {
        self.submit(commandHeld: true)
        return nil
      }
      guard flags.contains(.command),
        !flags.contains(.control),
        !flags.contains(.option),
        let key = event.charactersIgnoringModifiers?.lowercased()
      else { return event }
      let shifted = flags.contains(.shift)
      if key == "k", !shifted, self.toggleActions() {
        self.window?.makeFirstResponder(self.textField)
        return nil
      }
      if key == "z", !shifted, self.externalEditUndoManager.canUndo {
        self.externalEditUndoManager.undo()
        return nil
      }
      if key == "z", shifted, self.externalEditUndoManager.canRedo {
        self.externalEditUndoManager.redo()
        return nil
      }
      if key == "v", !shifted,
        self.textField.commitExternalText(from: .general)
      {
        return nil
      }
      let action: Selector? =
        switch (key, shifted) {
        case ("a", false): #selector(NSResponder.selectAll(_:))
        case ("c", false): #selector(NSText.copy(_:))
        case ("x", false): #selector(NSText.cut(_:))
        case ("z", false): Selector(("undo:"))
        case ("z", true): Selector(("redo:"))
        default: nil
        }
      guard let action,
        let editor = self.textField.currentEditor(),
        editor.responds(to: action)
      else { return event }
      NSApp.sendAction(action, to: editor, from: self)
      return nil
    }
  }

  private var isComposing: Bool {
    (textField.currentEditor() as? NSTextView)?.hasMarkedText() == true
  }

  private var permitsCommittedInteraction: Bool {
    !passivePreview && !isComposing && interactionState.permitsCommittedInteraction
  }

  private func applyDeferredUpdateIfReady() {
    guard !finished,
      interactionState.compositionActive,
      !isComposing,
      textField.stringValue == session?.displayValue,
      let update = interactionState.finishComposition(committedEdit: false)
    else { return }
    _ = applyUpdate(update)
  }

  private func installLifecycleObservers() {
    NotificationCenter.default.removeObserver(
      self,
      name: NSApplication.didResignActiveNotification,
      object: nil
    )
    NotificationCenter.default.removeObserver(
      self,
      name: NSWindow.willCloseNotification,
      object: window
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(applicationDidResignActive),
      name: NSApplication.didResignActiveNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(parentWindowWillClose),
      name: NSWindow.willCloseNotification,
      object: window
    )
    NSWorkspace.shared.notificationCenter.removeObserver(
      self,
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,
      object: nil
    )
    NSWorkspace.shared.notificationCenter.addObserver(
      self,
      selector: #selector(accessibilityDisplayOptionsDidChange),
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,
      object: nil
    )
  }

  @objc private func applicationDidResignActive() {
    dismissActiveSession()
  }

  @objc private func parentWindowWillClose() {
    dismissActiveSession()
  }

  @objc private func accessibilityDisplayOptionsDidChange() {
    guard !finished else { return }
    updateAppearance()
    render(selectInitialText: false, preserveEditorValue: true)
  }

  private var currentAccessibilityAppearance: RadiusNativeOmniboxAccessibilityAppearance {
    RadiusNativeOmniboxAccessibilityAppearance(
      increasedContrast: NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast,
      reduceMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion,
      reduceTransparency: NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
    )
  }

  private func clearScope(preservingDisplayValue: Bool) {
    guard var session else { return }
    let transition = session.isActionsMode ? panelPaintView.captureActionsTransition() : nil
    let restoresSiteTrigger = session.activeSite != nil && !preservingDisplayValue
    let event = session.clearScope(preservingDisplayValue: preservingDisplayValue)
    self.session = session
    if restoresSiteTrigger {
      let trigger = session.displayValue
      setEditorValue(trigger, selection: NSRange(location: trigger.utf16.count, length: 0))
    }
    render(selectInitialText: false)
    if let transition {
      panelPaintView.animateActionsTransition(from: transition, reducedMotion: currentAccessibilityAppearance.reduceMotion)
    }
    onInput?(event)
  }
}
