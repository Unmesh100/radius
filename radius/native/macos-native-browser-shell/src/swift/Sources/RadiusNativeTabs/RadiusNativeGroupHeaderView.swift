import AppKit
import QuartzCore

/// Radius-owned chrome only; callbacks request native semantic commands.
/// Label/background hits fall through to the row's existing drag interaction.
final class RadiusNativeGroupHeaderView: NSView {
  private let leading = RadiusNativeTabChromeButton(glyph: .folderOpen, iconSize: 16, strokeWidth: 1.9)
  private let disclosure = RadiusNativeTabChromeButton(glyph: .chevronDown, iconSize: 15, strokeWidth: 2.3)
  private let trailing = RadiusNativeTabChromeButton(glyph: .squarePen, iconSize: 14, strokeWidth: 2.1)
  /// The project's `…` menu, shown between disclosure and New Chat.
  let projectMenu = RadiusNativeSidebarActionButton()
  private let label = RadiusNativeTabLabel()
  private var naturalTitleWidth: CGFloat = 0
  private let worktree = RadiusNativeGroupWorktreeMark()
  private let folderIcon = RadiusNativeProjectFolderIconView(frame: .zero)
  private let emojiIcon = RadiusNativeGroupEmojiIdentityView(frame: .zero)
  private let preview: RadiusNativeGroupFaviconPreviewView
  private var state: RadiusNativeGroupHeaderChrome?
  private var area: NSTrackingArea?
  private var keyObservers: [NSObjectProtocol] = []
  private var hovered = false
  private var rowFocused = false
  private weak var pointerFocusOwner: NSView?
  private var dragging = false
  private var draggingFromThisGroup = false
  private var reducedMotion = false
  private var disclosureVisible = false
  private var projectMenuVisible = false
  private var actionVisible = false
  private var dark = false
  private var metrics = RadiusNativeTabMetrics.radiusDefaults
  private var appearanceTokens = RadiusNativeTabAppearance.radiusDefaults
  var onCommand: ((RadiusNativeGroupCommand) -> Void)?
  var onProjectMenu: ((String, NSView) -> Void)?
  var onInput: ((NSEvent) -> Void)?
  private let nameSkeleton = RadiusNativeGroupNameSkeletonView(frame: .zero)

  init(rasterizer: RadiusNativeGroupFaviconRasterizer) {
    preview = RadiusNativeGroupFaviconPreviewView(rasterizer: rasterizer)
    super.init(frame: .zero)
    wantsLayer = true
    setAccessibilityElement(false)
    label.font = .systemFont(ofSize: 13, weight: .semibold)
    label.lineBreakMode = .byTruncatingTail
    label.setAccessibilityElement(false)
    for view in [leading, label, worktree, disclosure, projectMenu, trailing] { addSubview(view) }
    addSubview(nameSkeleton)
    nameSkeleton.onVisualStateChanged = { [weak self] in
      guard let self else { return }
      self.label.isHidden = self.nameSkeleton.replacesTitle
    }
    preview.onArtworkChanged = { [weak self] in
      guard let self, self.nameSkeleton.phase != .idle else { return }
      self.needsLayout = true
    }
    projectMenu.title = ""
    projectMenu.image = NSImage(systemSymbolName: "ellipsis", accessibilityDescription: nil)
    projectMenu.imagePosition = .imageOnly
    projectMenu.target = self
    projectMenu.action = #selector(projectMenuPressed)
    projectMenu.isHidden = true
    projectMenu.alphaValue = 0
    projectMenu.onFocusChanged = { [weak self] _ in
      DispatchQueue.main.async { [weak self] in self?.refreshFocus() }
    }
    RadiusNativeTooltip.install(on: projectMenu, title: "Project settings")
    leading.addSubview(preview)
    leading.addSubview(folderIcon)
    leading.addSubview(emojiIcon)
    emojiIcon.isHidden = true
    folderIcon.isHidden = true
    leading.onHoverChanged = { [weak preview = preview] hovered in preview?.alphaValue = hovered ? 1 : 0.75 }
    for button in [leading, disclosure, trailing] {
      button.target = self
      button.onFocusChanged = { [weak self, weak button] in
        if let button, !button.isKeyboardFocused { self?.releasePointerFocus(from: button) }
        // NSWindow commits firstResponder after the responder methods return.
        // This one-shot event callback observes the committed owner, not the
        // old owner during resign/become. No focus polling is installed.
        DispatchQueue.main.async { [weak self] in self?.refreshFocus() }
      }
      button.onInput = { [weak self, weak button] event in
        if let button { self?.recordFocusInput(event, owner: button) }
        self?.onInput?(event)
      }
    }
    leading.action = #selector(togglePressed(_:))
    disclosure.action = #selector(togglePressed(_:))
    trailing.action = #selector(trailingPressed(_:))
    leading.setAccessibilityRole(.disclosureTriangle)
    disclosure.setAccessibilityRole(.disclosureTriangle)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  deinit { for observer in keyObservers { NotificationCenter.default.removeObserver(observer) } }
  override var isFlipped: Bool { true }
  override var isHidden: Bool {
    didSet {
      // An ancestor's hidden state does not call the preview's observer.
      // Resume only from apply, after the current group value is installed.
      if isHidden { preview.isHidden = true; nameSkeleton.stopMotion() }
    }
  }

  var accessibleControls: [NSButton] {
    state?.showsProjectMenu == true
      ? [leading, disclosure, projectMenu, trailing]
      : [leading, disclosure, trailing]
  }

  func apply(_ next: RadiusNativeGroupHeaderChrome, dark: Bool, rowFocused: Bool,
             dragging: Bool, draggingFromThisGroup: Bool, reducedMotion: Bool, appearance: RadiusNativeTabAppearance,
             metrics: RadiusNativeTabMetrics = .radiusDefaults) {
    let previous = state
    let geometryChanged = self.metrics != metrics || appearanceTokens != appearance
    self.metrics = metrics; appearanceTokens = appearance
    let visibilityContextChanged = self.rowFocused != rowFocused || self.dragging != dragging ||
      self.draggingFromThisGroup != draggingFromThisGroup || self.reducedMotion != reducedMotion ||
      previous?.project != next.project || previous?.showsProjectMenu != next.showsProjectMenu
    let colorChanged = self.dark != dark || previous == nil
    state = next; self.rowFocused = rowFocused; self.dragging = dragging; self.reducedMotion = reducedMotion
    self.draggingFromThisGroup = draggingFromThisGroup
    self.dark = dark
    if previous?.displayTitle != next.displayTitle {
      label.stringValue = next.displayTitle
      naturalTitleWidth = ceil((next.displayTitle as NSString).size(withAttributes: [.font: label.font]).width)
    }
    emojiIcon.emoji = next.identityEmoji ?? ""
    emojiIcon.isHidden = next.identityEmoji == nil
    emojiIcon.setAccessibilityIdentifier("radius.native-shell.group.\(next.groupID).emoji")
    if colorChanged { label.textColor = NSColor(cgColor: RadiusNativeGroupHeaderPalette.foreground(dark: dark).chromeCGColor)! }
    for button in [leading, disclosure, trailing] {
      button.interactionIdentity = next.activationIdentity(for: button === trailing ? next.trailingCommand : .toggleCollapsed)
      button.configure(kind: button === leading ? .groupToggle : .group, active: false,
        dark: dark, profileTint: .clear, reducedMotion: reducedMotion, appearance: appearance)
      button.setAccessibilityIdentifier("radius.native-shell.group.\(next.groupID).\(button === leading ? "toggle" : button === disclosure ? "disclosure" : "action")")
    }
    leading.setGlyph(next.leadingGlyph ?? .chevronDown, size: next.leadingSize, stroke: next.leadingStroke, label: next.toggleLabel)
    leading.setGlyphHidden(next.project || next.leadingGlyph == nil)
    folderIcon.expanded = !next.collapsed
    folderIcon.isHidden = !next.project
    leading.setAccessibilityExpanded(!next.collapsed)
    leading.setAccessibilityValue(next.collapsed ? 0 : 1)
    leading.setAccessibilityLabel("\(next.toggleLabel): \(next.title)")
    leading.toolTip = next.toggleLabel
    projectMenu.isHidden = !next.showsProjectMenu
    projectMenu.update(dark: dark, surface: .groupAction)
    projectMenu.contentTintColor = NSColor(cgColor: RadiusNativeGroupHeaderPalette.foreground(dark: dark).withAlpha(0.75).chromeCGColor)
    projectMenu.setAccessibilityLabel(next.projectMenuLabel)
    projectMenu.setAccessibilityIdentifier("radius.native-shell.group.\(next.groupID).project-menu")
    disclosure.setAccessibilityLabel(next.toggleLabel)
    disclosure.setAccessibilityExpanded(!next.collapsed)
    disclosure.setAccessibilityValue(next.collapsed ? 0 : 1)
    disclosure.toolTip = next.toggleLabel
    disclosure.setGlyphRotation(next.disclosureRotation, animated: previous?.groupID == next.groupID)
    trailing.setGlyph(next.trailingGlyph, size: next.trailingSize, stroke: next.trailingStroke, label: next.trailingLabel)
    trailing.toolTip = next.project ? "New tab in group" : "Close tab group"
    worktree.isHidden = !next.worktree
    worktree.dark = dark
    let previewVisible = next.leadingGlyph == nil && next.identityEmoji == nil
    if previewVisible {
      preview.apply(next.preview, dark: dark)
      preview.alphaValue = leading.isPointerHovered ? 1 : 0.75
    }
    preview.isHidden = !previewVisible
    if previous?.groupID != next.groupID { pointerFocusOwner = nil; refreshPointer() }
    else if visibilityContextChanged { updateVisibility(animated: false) }
    // Lifetime is updated only after current title/icon metadata. Artwork waits
    // for layout below, so completion cannot snapshot the previous group name.
    updateNameProgress(next, dark: dark, reducedMotion: reducedMotion)
    if previous != next || geometryChanged || colorChanged || visibilityContextChanged { needsLayout = true }
  }

  override func layout() {
    super.layout()
    guard let state else { return }
    let boxes = state.geometry(in: bounds, metrics: metrics, appearance: appearanceTokens,
      naturalTitleWidth: naturalTitleWidth)
    leading.frame = boxes.leading; label.frame = boxes.title
    // Full header extent, including identity and trailing controls; never rows.
    // The overlay owns no hit targets and does not change any S07 geometry.
    nameSkeleton.frame = bounds
    disclosure.frame = boxes.disclosure; trailing.frame = boxes.trailing; worktree.frame = boxes.worktree
    projectMenu.frame = boxes.projectMenu
    preview.frame = CGRect(x: 2, y: 1, width: 22, height: 22)
    emojiIcon.frame = preview.frame
    // 20pt canvas / 17pt visible ink, centered on the existing favicon column.
    // The 26×24 disclosure hit target and title edge are unchanged.
    folderIcon.frame = CGRect(x: leading.bounds.midX - 10, y: leading.bounds.midY - 10, width: 20, height: 20)
    refreshNamingArtwork()
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    let local = superview.map { convert(point, from: $0) } ?? point
    guard !isHidden, bounds.contains(local) else { return nil }
    for button in accessibleControls where !button.isHidden && button.isEnabled {
      guard button === leading || (button === disclosure ? disclosureVisible :
        button === trailing ? actionVisible : projectMenuVisible) else { continue }
      if button.frame.contains(local) { return button }
    }
    return nil
  }

  @objc private func togglePressed(_ sender: RadiusNativeTabChromeButton) {
    guard let state, window != nil, sender.canActivate(identity: state.activationIdentity(for: .toggleCollapsed)) else { return }
    onCommand?(.toggleCollapsed)
  }
  @objc private func projectMenuPressed() {
    guard let sectionID = state?.projectMenuSectionID, window != nil else { return }
    onProjectMenu?(sectionID, projectMenu)
  }
  @objc private func trailingPressed(_ sender: RadiusNativeTabChromeButton) {
    guard let state, window != nil, sender.canActivate(identity: state.activationIdentity(for: state.trailingCommand)) else { return }
    onCommand?(state.trailingCommand)
  }

  override func updateTrackingAreas() {
    if let area { removeTrackingArea(area) }
    // Native rows allow shadow overflow, so visibleRect can span the entire
    // scroll viewport. Track only this header, as ordinary tab rows do.
    let hoverRect = bounds.intersection(visibleRect)
    let next = NSTrackingArea(rect: hoverRect.isEmpty ? .zero : hoverRect,
      options: [.mouseEnteredAndExited, .activeInKeyWindow, .enabledDuringMouseDrag], owner: self, userInfo: nil)
    addTrackingArea(next); area = next; super.updateTrackingAreas(); refreshPointer()
  }

  private func updateNameProgress(_ next: RadiusNativeGroupHeaderChrome, dark: Bool, reducedMotion: Bool) {
    nameSkeleton.apply(groupID: next.groupID, loading: next.nameLoading, generation: next.nameGeneration,
      title: next.title, dark: dark, reducedMotion: reducedMotion)
    leading.setAccessibilityHelp(next.nameLoading ? "Naming tab group" : nil)
  }

  private func refreshNamingArtwork() {
    guard nameSkeleton.phase != .idle, window != nil else { return }
    // Capture at backing resolution only on layout/metadata changes, never per
    // animation frame. No full-window/user content snapshot is involved.
    let scale = window?.backingScaleFactor ?? 1
    let title = RadiusNativeTransparentArtwork.render(label, scale: scale)
    let width = Int(ceil(bounds.width * scale)), height = Int(ceil(bounds.height * scale))
    guard width > 0, height > 0,
      let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
        bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { nameSkeleton.cancel(); return }
    // Draw the leaf icon itself, never NSButton/ancestor hover/background ink.
    for view in [preview, folderIcon, emojiIcon] where !view.isHidden && view.alphaValue > 0 {
      guard let image = RadiusNativeTransparentArtwork.render(view, scale: scale) else { continue }
      let box = view.convert(view.bounds, to: self)
      context.setAlpha(view.alphaValue)
      context.draw(image, in: CGRect(x: box.minX * scale,
        y: (bounds.height - box.maxY) * scale, width: box.width * scale, height: box.height * scale))
    }
    nameSkeleton.setArtwork(title: title, titleFrame: label.frame,
      identity: context.makeImage(), scale: scale)
    label.isHidden = nameSkeleton.replacesTitle
  }

  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    if nameSkeleton.phase != .idle { needsLayout = true }
  }
  override func mouseEntered(with event: NSEvent) { setPointerHovered(true) }
  override func mouseExited(with event: NSEvent) { setPointerHovered(false) }
  func setPointerHovered(_ next: Bool) {
    guard hovered != next else { return }
    hovered = next; updateVisibility(animated: true)
  }
  override func viewWillMove(toWindow newWindow: NSWindow?) {
    if newWindow == nil { nameSkeleton.cancel() }
    for observer in keyObservers { NotificationCenter.default.removeObserver(observer) }
    keyObservers.removeAll(); hovered = false; rowFocused = false; pointerFocusOwner = nil
    updateVisibility(animated: false)
    super.viewWillMove(toWindow: newWindow)
  }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if let window {
      for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
        keyObservers.append(NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak self] _ in
          MainActor.assumeIsolated { self?.refreshPointer() }
        })
      }
    }
    refreshPointer()
  }
  private func refreshPointer() {
    hovered = !isHiddenOrHasHiddenAncestor && window?.isKeyWindow == true &&
      (window.map { bounds.intersection(visibleRect).contains(convert($0.mouseLocationOutsideOfEventStream, from: nil)) } ?? false)
    updateVisibility(animated: false)
  }
  func recordFocusInput(_ event: NSEvent, owner: NSView) {
    switch event.type {
    case .leftMouseDown, .rightMouseDown, .otherMouseDown: pointerFocusOwner = owner
    case .keyDown: pointerFocusOwner = nil
    default: return
    }
    updateVisibility(animated: false)
  }

  func refreshFocus() {
    if window?.firstResponder !== pointerFocusOwner { pointerFocusOwner = nil }
    updateVisibility(animated: false)
  }

  func releasePointerFocus(from owner: NSView) {
    // Clear the origin synchronously, without hiding controls inside AppKit's
    // responder transition. A keyboard round trip may finish before callbacks.
    if pointerFocusOwner === owner { pointerFocusOwner = nil }
  }

  private func updateVisibility(animated: Bool) {
    if nameSkeleton.phase != .idle { needsLayout = true }
    let parentFocused = superview.map { window?.firstResponder === $0 } ?? false
    let controlFocused = (window?.firstResponder as? NSView).map { $0.isDescendant(of: self) } == true
    let pointerFocused = pointerFocusOwner != nil && window?.firstResponder === pointerFocusOwner
    let focusRevealsDisclosure = state?.project != true || !pointerFocused
    disclosureVisible = RadiusNativeGroupHeaderChrome.controlsVisible(
      rowFocused: parentFocused && focusRevealsDisclosure,
      controlFocused: controlFocused && focusRevealsDisclosure, hovered: hovered, dragging: dragging)
    projectMenuVisible = RadiusNativeGroupHeaderChrome.controlsVisible(rowFocused: parentFocused,
      controlFocused: controlFocused, hovered: hovered, dragging: dragging)
    // Pointer-origin focus also leaves the destructive close action hidden
    // when the pointer moves away from an ordinary tab group.
    let focusRevealsAction = state?.project == true || !pointerFocused
    actionVisible = RadiusNativeGroupHeaderChrome.controlsVisible(rowFocused: parentFocused && focusRevealsAction,
      controlFocused: controlFocused && focusRevealsAction, hovered: hovered, dragging: dragging,
      sourceGroupHover: draggingFromThisGroup)
    for button in [disclosure, projectMenu, trailing] {
      let visible = button === disclosure ? disclosureVisible : (button === trailing ? actionVisible : projectMenuVisible)
      let target: CGFloat = visible ? 1 : 0
      // Opacity-hidden controls remain keyboard/AX reachable, like production
      // buttons. Pointer hit testing is separately gated above.
      guard button.alphaValue != target else { continue }
      if animated && !reducedMotion && window != nil {
        NSAnimationContext.runAnimationGroup { context in
          context.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
          context.timingFunction = CAMediaTimingFunction(controlPoints: 0.25, 0.1, 0.25, 1)
          button.animator().alphaValue = target
        }
      } else { button.alphaValue = target }
    }
  }
}

private final class RadiusNativeGroupWorktreeMark: NSView {
  var dark = false { didSet { if dark != oldValue { needsDisplay = true } } }
  override init(frame: NSRect) {
    super.init(frame: frame); toolTip = "Radius-managed worktree"; setAccessibilityElement(false)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func draw(_ dirtyRect: NSRect) {
    guard let context = NSGraphicsContext.current?.cgContext else { return }
    context.saveGState(); defer { context.restoreGState() }
    context.translateBy(x: bounds.midX, y: bounds.midY); context.rotate(by: .pi / 2)
    context.scaleBy(x: 13.0/24, y: 13.0/24); context.translateBy(x: -12, y: -12)
    context.setStrokeColor(RadiusNativeGroupHeaderPalette.foreground(dark: dark).withAlpha(0.75).chromeCGColor)
    context.setLineWidth(2); context.setLineCap(.round); context.setLineJoin(.round)
    context.addPath(RadiusNativeTabChromeGlyph.worktreeSplit.path()); context.strokePath()
  }
}

final class RadiusNativeGroupEmojiIdentityView: NSView {
  var emoji = "" { didSet { if emoji != oldValue { needsDisplay = true } } }
  override init(frame: NSRect) { super.init(frame: frame); setAccessibilityElement(false) }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func draw(_ dirtyRect: NSRect) {
    guard !emoji.isEmpty else { return }
    let value = NSAttributedString(string: emoji, attributes: [.font: NSFont.systemFont(ofSize: 17)])
    let size = value.size()
    value.draw(at: CGPoint(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2))
  }
}

final class RadiusNativeGroupFaviconPreviewView: NSView {
  var onArtworkChanged: (() -> Void)?
  private let rasterizer: RadiusNativeGroupFaviconRasterizer
  private var value = RadiusNativeGroupFaviconPreview()
  private var images: [NSImage?] = []
  private var requests: [RadiusNativeGroupFaviconRequest] = []
  private var resolved: [Bool] = []
  private var tasks: [Task<Void, Never>] = []
  private var generation: UInt64 = 0
  private var dark = false
  init(rasterizer: RadiusNativeGroupFaviconRasterizer) {
    self.rasterizer = rasterizer; super.init(frame: .zero); setAccessibilityElement(false)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  deinit { for task in tasks { task.cancel() } }
  override var isFlipped: Bool { true }
  override var isHidden: Bool {
    didSet { if isHidden { cancelDecoding() } else if isHidden != oldValue { loadVisibleImages() } }
  }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  func apply(_ next: RadiusNativeGroupFaviconPreview, dark: Bool) {
    guard next != value || self.dark != dark else { loadVisibleImages(); return }
    value = next; self.dark = dark; loadVisibleImages(); needsDisplay = true
  }
  override func viewWillMove(toWindow newWindow: NSWindow?) {
    if newWindow == nil { cancelDecoding() }
    super.viewWillMove(toWindow: newWindow)
  }
  override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); loadVisibleImages() }
  override func viewDidChangeBackingProperties() { super.viewDidChangeBackingProperties(); loadVisibleImages() }
  private func cancelDecoding() {
    generation &+= 1
    for task in tasks { task.cancel() }
    tasks.removeAll()
  }
  private func loadVisibleImages() {
    guard !isHidden, let window else { return }
    let count = value.overflowCount > 0 ? 3 : value.cellCount
    let next = value.sources.prefix(count).enumerated().map { index, source in
      RadiusNativeGroupFaviconRequest(source: source,
        pixels: min(128, max(1, Int(ceil(value.cells[index].width * window.backingScaleFactor)))))
    }
    guard next != requests || (tasks.isEmpty && resolved.contains(false)) else { return }
    cancelDecoding()
    let previousRequests = requests, previousImages = images, previousResolved = resolved
    images = next.map { request in
      guard let index = previousRequests.firstIndex(of: request), previousResolved[index] else { return nil }
      return previousImages[index]
    }
    resolved = next.map { request in previousRequests.firstIndex(of: request).map { previousResolved[$0] } ?? false }
    requests = next
    let currentGeneration = generation, decoder = rasterizer
    for (index, request) in next.enumerated() where !resolved[index] {
      tasks.append(Task { [weak self] in
        let pixels = await decoder.decode(request)
        guard !Task.isCancelled, let self, self.generation == currentGeneration,
          self.window != nil, !self.isHidden, self.requests.indices.contains(index), self.requests[index] == request else { return }
        // Wrapping already-decoded pixels does not parse/decode image data on
        // the UI thread. The view retains at most its visible3/4 representations.
        self.images[index] = pixels?.makeImage().map { NSImage(cgImage: $0, size: NSSize(width: request.pixels, height: request.pixels)) }
        self.resolved[index] = true; self.needsDisplay = true; self.onArtworkChanged?()
      })
    }
  }
  override func draw(_ dirtyRect: NSRect) {
    for (index, cell) in value.cells.enumerated() {
      if value.overflowCount > 0 && index == 3 {
        let string = String(value.overflowCount) as NSString
        let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 10, weight: .bold),
          .foregroundColor: NSColor(cgColor: RadiusNativeGroupHeaderPalette.primary(dark: dark).chromeCGColor)!]
        let size = string.size(withAttributes: attributes)
        string.draw(at: CGPoint(x: cell.midX-size.width/2, y: cell.midY-size.height/2), withAttributes: attributes)
        continue
      }
      NSGraphicsContext.saveGraphicsState(); defer { NSGraphicsContext.restoreGraphicsState() }
      NSBezierPath(ovalIn: cell).addClip()
      if images.indices.contains(index), let image = images[index], image.size.width > 0, image.size.height > 0 {
        // The actor provides square decoded pixels. Keep the same cover crop
        // when drawing their native image representation into the circle.
        let side = min(image.size.width, image.size.height)
        let crop = CGRect(x: (image.size.width-side)/2, y: (image.size.height-side)/2, width: side, height: side)
        image.draw(in: cell, from: crop, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
      } else {
        let background = dark ? RadiusNativeRGBA.white.withAlpha(0.08) : .black.withAlpha(0.06)
        NSColor(cgColor: background.chromeCGColor)?.setFill(); NSBezierPath(ovalIn: cell).fill()
        NSColor(cgColor: RadiusNativeGroupHeaderPalette.muted(dark: dark).withAlpha(0.45).chromeCGColor)?.setFill()
        NSBezierPath(ovalIn: CGRect(x: cell.midX-3.6, y: cell.midY-3.6, width: 7.2, height: 7.2)).fill()
      }
    }
  }
}
