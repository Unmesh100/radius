import AppKit
import QuartzCore

final class RadiusNativeTabAudioButton: RadiusNativeTabChromeButton {
  var onPress: (() -> Void)?
  var onVisibilityProgressChanged: (() -> Void)?
  private static let sharedClock = RadiusRowAnimationClock()
  private static let mutedSymbol: NSImage? = {
    let img = NSImage(systemSymbolName: "speaker.slash.fill", accessibilityDescription: "Unmute Tab")
    img?.size = NSSize(width: 14, height: 14)
    return img
  }()
  private static let unmutedSymbol: NSImage? = {
    let img = NSImage(systemSymbolName: "speaker.wave.3.fill", accessibilityDescription: "Mute Tab")
    img?.size = NSSize(width: 14, height: 14)
    return img
  }()
  private let clock: RadiusRowAnimationClock
  private var presented = false
  private var from: CGFloat = 0
  private var elapsed: Double = 0
  private var lastMuted: Bool?
  private var lastTabId: Int?
  private(set) var visibilityProgress: CGFloat = 0

  init(clock: RadiusRowAnimationClock? = nil) {
    self.clock = clock ?? Self.sharedClock
    super.init(label: "Mute Tab")
    setGlyphHidden(true)
    imagePosition = .imageOnly
    imageScaling = .scaleNone
    contentTintColor = .labelColor
    target = self
    action = #selector(pressed)
    isHidden = true; isEnabled = false; alphaValue = 0
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func update(muted: Bool, tabId: Int) {
    guard lastMuted != muted || lastTabId != tabId else { return }
    if lastMuted != muted {
      lastMuted = muted
      let label = muted ? "Unmute Tab" : "Mute Tab"
      image = muted ? Self.mutedSymbol : Self.unmutedSymbol
      RadiusNativeTooltip.install(on: self, title: label)
      setAccessibilityLabel(label)
    }
    if lastTabId != tabId {
      lastTabId = tabId
      interactionIdentity = "tab-audio:\(tabId)"
      setAccessibilityIdentifier("radius.native-shell.tab-audio.\(tabId)")
    }
  }

  func setPresented(_ visible: Bool, animated: Bool = true) {
    guard visible != presented else {
      if reducedMotion || !animated { finishVisibility() }
      return
    }
    presented = visible
    isEnabled = visible
    setAccessibilityHidden(!visible)
    from = visibilityProgress; elapsed = 0
    clock.stop(self)
    guard animated, !reducedMotion, window != nil else { finishVisibility(); return }
    isHidden = false
    if !clock.start(self, view: self, tick: { [weak self] in self?.advance(by: $0) }) {
      finishVisibility()
    }
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    if newWindow == nil { finishVisibility() }
    super.viewWillMove(toWindow: newWindow)
  }

  private func advance(by delta: Double) {
    elapsed += delta
    let fraction = min(1, elapsed / (RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000))
    let eased = CGFloat(1 - pow(1 - fraction, 3))
    applyVisibility(from + ((presented ? 1 : 0) - from) * eased)
    if fraction >= 1 { finishVisibility() }
  }

  private func applyVisibility(_ progress: CGFloat) {
    visibilityProgress = progress
    CATransaction.begin(); CATransaction.setDisableActions(true)
    alphaValue = progress
    let scale = 0.8 + 0.2 * progress
    layer?.transform = CATransform3DMakeScale(scale, scale, 1)
    CATransaction.commit()
    onVisibilityProgressChanged?()
  }

  private func finishVisibility() {
    clock.stop(self)
    applyVisibility(presented ? 1 : 0)
    isHidden = !presented
  }

  @objc private func pressed() {
    guard !isHidden, isEnabled, let interactionIdentity, canActivate(identity: interactionIdentity) else { return }
    onPress?()
  }
}
