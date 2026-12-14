import AppKit
import QuartzCore

extension RadiusNativeGlassEffectView {
  static func addressBarMaterial() -> RadiusNativeGlassEffectView {
    let glass = RadiusNativeGlassEffectView(placement: .overlay, cornerRadius: 10)
    glass.identifier = .init("radius.toolbar.url-glass")
    glass.autoresizingMask = [.width, .height]
    glass.effectView.alphaValue = 0.45
    if let material = glass.effectView as? NSVisualEffectView {
      material.state = .followsWindowActiveState
    }
    return glass
  }

  func applyAddressBarTheme(_ theme: RadiusNativeURLBarTheme) {
    appearance = NSAppearance(named: theme.dark || theme.privateBrowsing ? .darkAqua : .aqua)
  }
}

/// One persistent URL surface per visible address control. It owns presentation, not browser
/// state or commands. All supplied coordinates originate in native geometry.
final class RadiusNativeURLBarSurfaceView: RadiusNativeInteractiveView {
  struct ActionPlacement {
    let kind: RadiusNativeURLBarActionKind
    let view: NSView
    let frameInRoot: CGRect?
  }
  private weak var activation: RadiusNativeOmniboxActivationView?
  private var actions: [ActionPlacement] = []
  private var binding = RadiusNativeURLBarBindingIdentity()
  private var theme = RadiusNativeURLBarTheme()
  private var flags = RadiusNativeURLBarVisibility()
  private var area: NSTrackingArea?
  private var observers: [NSObjectProtocol] = []
  private let focusHint = RadiusNativeTabLabel()
  var acceptsSpaceInput = true
  private var hintWidth: CGFloat = 0
  private var shortcutsEnabled = false
  private let glass = RadiusNativeGlassEffectView.addressBarMaterial()
  private let popupSeparator = CALayer()
  private var showingActions = false
  private var bookmarkPopoverOpen = false
  private var permissionPopoverOpen = false

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    glass.frame = bounds
    addSubview(glass)
    layer?.addSublayer(popupSeparator)
    popupSeparator.isHidden = true
    focusHint.stringValue = "⌘L to focus"
    focusHint.font = .systemFont(ofSize: 11, weight: .regular)
    focusHint.lineHeight = 16
    hintWidth = ceil((focusHint.stringValue as NSString).size(withAttributes: [.font: focusHint.font]).width)
    focusHint.setAccessibilityElement(false)
    addSubview(focusHint)
    setAccessibilityElement(true); setAccessibilityRole(.group); setAccessibilityLabel("Address bar")
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  deinit { for observer in observers { NotificationCenter.default.removeObserver(observer) } }
  override var isFlipped: Bool { true }
  override var isHidden: Bool { didSet { if oldValue != isHidden { refreshInteraction(animated: false) } } }

  var boundIdentity: String? { binding.identity }
  func identity(for kind: RadiusNativeURLBarActionKind) -> String? { boundIdentity.map { $0+":"+kind.rawValue } }
  func matches(tabID: Int, cellID: String?) -> Bool { binding.target == .init(tabID: tabID, cellID: cellID) }
  func allowsActivation(identity: String?) -> Bool {
    acceptsSpaceInput && identity != nil && identity == boundIdentity && window != nil && !isHidden && !flags.hidden && !flags.editorActive
  }
  func allowsAction(_ kind: RadiusNativeURLBarActionKind, identity: String) -> Bool {
    allowsActivation(identity: boundIdentity) && self.identity(for: kind) == identity &&
      actions.contains { $0.kind == kind && !$0.view.isHidden && !$0.view.bounds.isEmpty }
  }

  func update(root: NSView, frameInRoot: CGRect, target: RadiusNativeURLBarTarget,
              theme: RadiusNativeURLBarTheme, flags: RadiusNativeURLBarVisibility,
              shortcutsEnabled: Bool, activation: RadiusNativeOmniboxActivationView,
              actions: [ActionPlacement], textTrailingReserve: CGFloat) {
    if binding.target != target {
      bookmarkPopoverOpen = false
      permissionPopoverOpen = false
    }
    binding.bind(target); self.theme = theme; self.flags = flags
    // Popup chrome is a flat row, not the browser's rounded glass input.
    layer?.backgroundColor = theme.pagePopup
      ? RadiusNativeTabChromeAppearance.mix(theme.chrome, 0.7, .rgb255(223, 231, 243), 0.3).chromeCGColor : nil
    popupSeparator.isHidden = !theme.pagePopup
    popupSeparator.backgroundColor = RadiusNativeTabChromeAppearance.mix(theme.subtleBorder, 0.78,
      .rgb255(154, 167, 187), 0.22).chromeCGColor
    glass.applyAddressBarTheme(theme)
    self.shortcutsEnabled = shortcutsEnabled; self.activation = activation; self.actions = actions
    frame = superview?.convert(frameInRoot, from: root) ?? frameInRoot
    if activation.superview !== self { addSubview(activation, positioned: .below, relativeTo: focusHint) }
    activation.frame = activationBounds
    activation.configureURLSurface(self, theme: theme, trailingTextReserve: textTrailingReserve)
    for entry in actions {
      if entry.view.superview !== self { addSubview(entry.view, positioned: .above, relativeTo: activation) }
      entry.view.wantsLayer = true
      entry.view.frame = entry.frameInRoot.map { convert($0, from: root) } ?? .zero
      if entry.frameInRoot == nil || entry.view.frame.isEmpty { entry.view.isHidden = true }
      if let button = entry.view.subviews.first(where: { $0 is RadiusNativeURLBarActionButton }) as? RadiusNativeURLBarActionButton,
        let identity = identity(for: entry.kind) {
        button.bind(identity: identity, theme: theme, surface: self, shortcutsEnabled: shortcutsEnabled)
        if entry.kind == .split { button.setMenuOpen(flags.splitMenuOpen) }
      }
    }
    focusHint.textColor = NSColor(cgColor: theme.disabled.chromeCGColor)!
    setAccessibilityIdentifier("radius.toolbar.url-surface.\(target.identity)")
    isHidden = flags.hidden || flags.editorActive || frameInRoot.isEmpty
    refreshInteraction(animated: false); needsLayout = true
  }

  var spaceAddressPart: RadiusNativeSpaceAddressPart {
    let kinds = actions.filter { $0.frameInRoot?.isEmpty == false && !$0.view.isHidden }.map { $0.kind.rawValue }
    return .init(view: self, controls: ["url-surface"] + kinds, material: glass)
  }

  func setSplitMenuOpen(_ open: Bool) {
    guard flags.splitMenuOpen != open else { return }
    flags.splitMenuOpen = open
    for entry in actions where entry.kind == .split {
      (entry.view.subviews.first(where: { $0 is RadiusNativeURLBarActionButton }) as? RadiusNativeURLBarActionButton)?.setMenuOpen(open)
    }
    refreshInteraction(animated: false)
  }

  func setPopoverSources(bookmark: NSView?, permission: NSView?) {
    func owns(_ source: NSView?, kind: RadiusNativeURLBarActionKind) -> Bool {
      guard let source, let owner = actions.first(where: { $0.kind == kind })?.view else { return false }
      return source === owner || source.isDescendant(of: owner)
    }
    let nextBookmark = owns(bookmark, kind: .bookmark)
    let nextPermission = owns(permission, kind: .site)
    guard bookmarkPopoverOpen != nextBookmark || permissionPopoverOpen != nextPermission else { return }
    bookmarkPopoverOpen = nextBookmark; permissionPopoverOpen = nextPermission
    refreshInteraction(animated: false)
  }

  override func layout() {
    super.layout()
    glass.frame = bounds
    activation?.frame = activationBounds
    popupSeparator.frame = CGRect(x: 0, y: max(0, bounds.height - 1), width: bounds.width, height: min(1, bounds.height))
    focusHint.frame = CGRect(x: max(0, bounds.width-12-hintWidth), y: (bounds.height-16)/2,
      width: max(0, min(hintWidth, bounds.width-12)), height: 16)
  }
  private var activationBounds: CGRect {
    CGRect(x: 0, y: 0, width: bounds.width, height: max(0, bounds.height - (theme.pagePopup ? 1 : 0)))
  }
  override func accessibilityChildren() -> [Any]? {
    (activation.map { [$0 as Any] } ?? []) + actions.filter { !$0.view.isHidden }.map { $0.view as Any }
  }
  override func hitTest(_ point: NSPoint) -> NSView? {
    guard acceptsSpaceInput else { return nil }
    let local = superview.map { convert(point, from: $0) } ?? point
    guard !isHidden, bounds.contains(local), allowsActivation(identity: boundIdentity) else { return nil }
    if showingActions {
      for entry in actions.reversed() where !entry.view.isHidden && entry.view.frame.contains(local) {
        if let hit = entry.view.hitTest(local) { return hit }
      }
    }
    return activation?.isHidden == false ? activation : nil
  }
  override func updateTrackingAreas() {
    if let area { removeTrackingArea(area) }
    let next = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self, userInfo: nil)
    addTrackingArea(next); area = next; super.updateTrackingAreas(); refreshInteraction(animated: false)
  }
  override func mouseEntered(with event: NSEvent) { refreshInteraction(animated: true) }
  override func mouseExited(with event: NSEvent) { refreshInteraction(animated: true) }
  override func viewWillMove(toWindow newWindow: NSWindow?) {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll(); flags.hovered = false; flags.focused = false
    super.viewWillMove(toWindow: newWindow)
  }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if let window {
      for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak self] _ in
          MainActor.assumeIsolated { self?.refreshInteraction(animated: false) }
        })
      }
    }
    refreshInteraction(animated: false)
  }

  func refreshInteraction(animated: Bool) {
    flags.hovered = !isHidden && window?.isKeyWindow == true &&
      (window.map { visibleRect.contains(convert($0.mouseLocationOutsideOfEventStream, from: nil)) } ?? false)
    flags.focused = window?.isKeyWindow == true &&
      ((window?.firstResponder as? NSView).map { $0.isDescendant(of: self) } ?? false)
    var effective = flags
    effective.bookmarkPopoverActive = flags.bookmarkPopoverActive || bookmarkPopoverOpen
    effective.permissionPending = flags.permissionPending || permissionPopoverOpen
    showingActions = effective.actionsVisible && !isHidden
    activation?.setSurfaceHovered(effective.hovered || effective.bookmarkPopoverActive)
    let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    for entry in actions {
      guard let layer = entry.view.layer else { continue }
      let target: Float = showingActions ? 1 : 0
      if layer.opacity != target {
        let from = layer.presentation()?.opacity ?? layer.opacity
        layer.removeAnimation(forKey: "radius.urlbar.actions.opacity")
        CATransaction.begin(); CATransaction.setDisableActions(true); layer.opacity = target; CATransaction.commit()
        if animated && !reduceMotion && window != nil {
          let animation = CABasicAnimation(keyPath: "opacity")
          animation.fromValue = from; animation.toValue = target; animation.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
          animation.timingFunction = CAMediaTimingFunction(controlPoints: 0, 0, 0.2, 1)
          layer.add(animation, forKey: "radius.urlbar.actions.opacity")
        }
      } else if reduceMotion { layer.removeAnimation(forKey: "radius.urlbar.actions.opacity") }
      // Render-only opacity preserves the native focus/AX tree. Pointer routing
      // is explicit above, so an invisible action never intercepts URL clicks.
      if let button = entry.view.subviews.first(where: { $0 is RadiusNativeURLBarActionButton }) as? RadiusNativeURLBarActionButton {
        if entry.kind == .bookmark { button.setMenuOpen(bookmarkPopoverOpen) }
        if entry.kind == .site { button.setMenuOpen(permissionPopoverOpen) }
        button.refreshPointer()
      }
    }
    focusHint.isHidden = !effective.hintVisible(shortcutsEnabled: shortcutsEnabled, zoomVisible: activation?.showsZoomIndicator == true)
    let next: Float = effective.backgroundVisible && !isHidden ? 1 : 0
    if let layer = glass.layer, layer.opacity != next {
      let from = layer.presentation()?.opacity ?? layer.opacity
      layer.removeAnimation(forKey: "radius.urlbar.surface.opacity")
      CATransaction.begin(); CATransaction.setDisableActions(true); layer.opacity = next; CATransaction.commit()
      if animated && !reduceMotion && window != nil {
        let animation = CABasicAnimation(keyPath: "opacity")
        animation.fromValue = from; animation.toValue = next
        animation.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
        animation.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0, 0.2, 1)
        layer.add(animation, forKey: "radius.urlbar.surface.opacity")
      }
    } else if reduceMotion { glass.layer?.removeAnimation(forKey: "radius.urlbar.surface.opacity") }
  }
}
