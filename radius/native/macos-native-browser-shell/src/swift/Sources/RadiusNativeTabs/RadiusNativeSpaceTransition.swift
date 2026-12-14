import AppKit
import QuartzCore

/// Native chrome only. Bounds stay in sidebar coordinates so rows, scroll
/// position and selection glass do not acquire a second layout.
@MainActor
final class RadiusNativeSpacePageView: NSView {
  weak var transitionOwner: RadiusNativeSpaceTransition?
  var onRestore: (() -> Void)?
  var onCreationTranslation: ((CGFloat) -> Void)?
  var onInputEligibilityChanged: ((Bool) -> Void)?
  var addressBarParts: (() -> [RadiusNativeSpaceAddressPart])?
  var stationaryElements: (() -> [RadiusNativeSpaceStationaryElement])?
  var acceptsSpaceInput = true {
    didSet {
      if acceptsSpaceInput != oldValue {
        onInputEligibilityChanged?(acceptsSpaceInput)
        if let window { RadiusNativeSidebarPointer.reconcile(in: window) }
      }
    }
  }
  private let clip = CAShapeLayer()
  override var isFlipped: Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true; layer?.mask = clip
    setAccessibilityRole(.group); setAccessibilityLabel("Space tabs")
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func layout() {
    super.layout()
    CATransaction.begin(); CATransaction.setDisableActions(true)
    clip.frame = bounds
    clip.path = CGPath(rect: RadiusNativeSpaceTransition.region(in: bounds), transform: nil)
    CATransaction.commit()
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    // Moving presentation pages cannot send a click to another profile. Fixed
    // controls and selected web/chat/file/terminal content stay interactive.
    guard acceptsSpaceInput, transitionOwner == nil,
      RadiusNativeSpaceTransition.region(in: bounds).contains(convert(point, from: superview)) else { return nil }
    let hit = super.hitTest(point)
    // Blank page chrome belongs to the sidebar's background drag/hover owner.
    return hit === self ? nil : hit
  }
}

/// A bounded live-view pager, not a bitmap overlay. A flight transfers on
/// reversal, preserving fractional position and native view identity. Leases
/// always return views to their owning profile; Chromium views never move.
@MainActor
final class RadiusNativeSpaceTransition {
  final class Surface: NSView {
    private final class Track: NSView { override var isFlipped: Bool { true } }
    let track: NSView = Track()
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func isAccessibilityElement() -> Bool { false }
    override init(frame: NSRect) {
      super.init(frame: frame)
      wantsLayer = true; clipsToBounds = true; layer?.masksToBounds = true
      identifier = .init("radius.space.transition"); setAccessibilityHidden(true)
      track.wantsLayer = true; track.clipsToBounds = false
      track.layer?.masksToBounds = false
      addSubview(track)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  }

  @MainActor private final class Lease {
    private struct Parked {
      let view: NSView
      let parent: NSView
      let frame: CGRect
      let index: Int
    }
    let page: RadiusNativeSpacePageView
    let container = RadiusNativeSpaceLayerContainer(frame: .zero)
    weak var home: NSView?
    let frame: CGRect
    let autoresizingMask: NSView.AutoresizingMask
    let acceptsSpaceInput: Bool
    let index: Int
    var slot: CGFloat
    private let parking = NSView()
    private var parked: [Parked] = []
    var parkedCount: Int { parked.count }
    init(_ page: RadiusNativeSpacePageView, slot: CGFloat, parkHiddenRows: Bool) {
      self.page = page; self.slot = slot
      home = page.superview; frame = page.frame
      autoresizingMask = page.autoresizingMask
      acceptsSpaceInput = page.acceptsSpaceInput
      index = page.superview?.subviews.firstIndex(of: page) ?? 0
      // Tracking callbacks do not go through hitTest. Suppress hover before
      // any parking/reparenting, and keep it suppressed across lease transfers.
      page.acceptsSpaceInput = false
      // Keep offscreen rows in their original NSWindow. Reparenting all 200+
      // rows through a different window invalidates every text backing store,
      // even though only about 20 rows can contribute pixels to this flight.
      if parkHiddenRows {
        parking.isHidden = true
        page.superview?.addSubview(parking)
        parkOffscreen(in: page, visible: RadiusNativeSpaceTransition.region(in: page.bounds))
      }
    }
    private func parkOffscreen(in parent: NSView, visible: CGRect) {
      for (index, child) in parent.subviews.enumerated() where !child.isHidden {
        // A newly prepared row can have children awaiting their first layout.
        // Empty geometry is not proof that a child is outside the viewport.
        if child.frame.isEmpty { continue }
        // Retain a small ink/antialiasing margin at the clip edges. The fixed
        // page viewport still clips the output; this is not extra page travel.
        if !child.frame.intersects(visible.insetBy(dx: -16, dy: -16)) {
          parked.append(.init(view: child, parent: parent, frame: child.frame, index: index))
          parking.addSubview(child)
        } else {
          let local = child.convert(visible, from: parent)
          parkOffscreen(in: child, visible: child.clipsToBounds ? local.intersection(child.bounds) : local)
        }
      }
    }
    func restore() {
      page.transitionOwner = nil
      page.removeFromSuperview()
      page.frame = frame; page.autoresizingMask = autoresizingMask
      page.setAccessibilityHidden(false)
      if let home {
        if index < home.subviews.count {
          home.addSubview(page, positioned: .below, relativeTo: home.subviews[index])
        } else { home.addSubview(page) }
      }
      for item in parked {
        if item.index < item.parent.subviews.count {
          item.parent.addSubview(item.view, positioned: .below, relativeTo: item.parent.subviews[item.index])
        } else { item.parent.addSubview(item.view) }
        item.view.frame = item.frame
      }
      parked = []; parking.removeFromSuperview()
      container.removeFromSuperview()
    }
    func restoreInputEligibility() {
      page.acceptsSpaceInput = acceptsSpaceInput
    }
  }

  private(set) var surface = Surface()
  private let clock: RadiusRowAnimationClock
  private let isPresented: @MainActor (NSView) -> Bool
  private weak var sidebar: NSView?
  private var sidebarBounds = CGRect.zero
  private var leases: [Lease] = []
  private var from: CGFloat = 0
  private var target: CGFloat = 0
  private var elapsed = 0.0
  private var motionReady = false
  private var generation: UInt64 = 0
  private var deadline: DispatchWorkItem?
  private var didStart: (() -> Void)?
  private var didProgress: ((CGFloat) -> Void)?
  private var didFinish: (() -> Void)?
  private(set) var position: CGFloat = 0
  private(set) var hasPresented = false
  private(set) var isCompositing = false
  var isAnimating: Bool { clock.contains(self) }
  var retainedPageCount: Int { leases.count }
  var parkedViewCount: Int { leases.reduce(0) { $0 + $1.parkedCount } }

  static var duration: Double { RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000 }

  init(clock: RadiusRowAnimationClock? = nil, isPresented: @escaping @MainActor (NSView) -> Bool = {
    $0.window?.isVisible == true && $0.window?.occlusionState.contains(.visible) == true
      && !$0.isHiddenOrHasHiddenAncestor
  }) {
    self.clock = clock ?? RadiusRowAnimationClock(); self.isPresented = isPresented
  }

  static func region(in bounds: CGRect) -> CGRect {
    let top = RadiusNativeSidebarBrowserGeometry.headerHeight
    return CGRect(x: bounds.minX, y: bounds.minY + top, width: bounds.width,
      height: max(0, bounds.height - top - RadiusNativeSidebarBrowserGeometry.footerHeight))
  }

  var visiblePosition: CGFloat {
    position
  }

  @discardableResult
  func start(in sidebar: NSView, outgoing: RadiusNativeSpacePageView,
    incoming: RadiusNativeSpacePageView, direction: Int, reducedMotion: Bool,
    onStart: (() -> Void)? = nil, onProgress: ((CGFloat) -> Void)? = nil,
    onFinish: (() -> Void)? = nil) -> Bool {
    guard outgoing !== incoming else { return false }
    guard !reducedMotion, !Self.region(in: sidebar.bounds).isEmpty else {
      outgoing.transitionOwner?.cancel(); incoming.transitionOwner?.cancel(); cancel()
      return false
    }
    // Transfer, don't flatten: A→B→A retraces the same live pages.
    let previous = outgoing.transitionOwner
    // A stable host keeps all backing stores in one NSWindow. Do not walk or
    // park the offscreen row tree: that protection is only for cross-window
    // legacy handoffs, where AppKit invalidates each reparented text surface.
    let parkHiddenRows = outgoing.window == nil || outgoing.window !== incoming.window
    if let previous, previous !== self, previous.sidebarBounds.size == sidebar.bounds.size {
      cancel()
      position = previous.visiblePosition
      previous.stopDriver()
      surface = previous.surface; leases = previous.leases
      previous.surface = Surface(); previous.leases = []
      previous.sidebar = nil; previous.isCompositing = false
      let finish = previous.didFinish
      previous.didFinish = nil; previous.didStart = nil; previous.didProgress = nil
      finish?()
    } else {
      previous?.cancel(); incoming.transitionOwner?.cancel(); cancel()
      position = 0; leases = [Lease(outgoing, slot: 0, parkHiddenRows: parkHiddenRows)]
    }
    from = position
    if let existing = leases.first(where: { $0.page === incoming }) { target = existing.slot }
    else {
      // Don't replace a half-visible page on a third click.
      target = direction < 0 ? floor(position) - 1 : ceil(position) + 1
      if leases.count == 1 { target = direction < 0 ? -1 : 1 }
      leases.append(Lease(incoming, slot: target, parkHiddenRows: parkHiddenRows))
    }
    // Only the intersecting pair and newest destination survive a retarget.
    var released: [Lease] = []
    leases.removeAll { lease in
      let remove = lease.page !== incoming && abs(lease.slot - position) >= 1
      if remove { released.append(lease) }
      return remove
    }
    for lease in released { lease.restore() }
    for lease in released { lease.page.onRestore?() }
    for lease in released { lease.restoreInputEligibility() }
    self.sidebar = sidebar; sidebarBounds = sidebar.bounds
    didStart = onStart; didProgress = onProgress; didFinish = onFinish
    elapsed = 0; motionReady = false; hasPresented = false; isCompositing = false
    CATransaction.begin(); CATransaction.setDisableActions(true)
    surface.track.layer?.removeAllAnimations()
    surface.frame = Self.region(in: sidebar.bounds)
    surface.track.frame = surface.bounds
    sidebar.addSubview(surface, positioned: .above, relativeTo: nil)
    for lease in leases {
      lease.page.transitionOwner = self
      lease.page.autoresizingMask = []
      lease.page.setAccessibilityHidden(true)
      surface.track.addSubview(lease.container)
      lease.container.frame = surface.bounds
      lease.container.addSubview(lease.page)
      // Keep text backing stores model-visible while layer translations place
      // the two live pages in signed slots. No offscreen text rasterization or
      // per-frame AppKit tracking-area invalidation is needed.
      lease.page.frame = CGRect(x: 0,
        y: -surface.frame.minY, width: lease.frame.width, height: lease.frame.height)
      lease.container.translateChildren(x: lease.slot * surface.bounds.width)
    }
    setPosition(position)
    CATransaction.commit()
    guard clock.start(self, view: sidebar, tick: { [weak self] delta in self?.advance(by: delta) })
      else { cancel(); return false }
    // This is a failed handoff resource bound, not input/animation timing.
    scheduleCleanup(after: 5)
    return true
  }

  private func setPosition(_ value: CGFloat) {
    position = value
    surface.track.layer?.sublayerTransform = CATransform3DMakeTranslation(-value * surface.bounds.width, 0, 0)
  }

  private func advance(by delta: Double) {
    guard let sidebar, sidebar.bounds == sidebarBounds, surface.superview === sidebar else { cancel(); return }
    guard isPresented(surface) else { if hasPresented { cancel() }; return }
    if !hasPresented {
      hasPresented = true
      didStart?(); didStart = nil
      isCompositing = true
      didProgress?(0)
      if surface.window == nil { motionReady = true; scheduleCleanup(after: Self.duration) }
      else {
        // Reparenting a live AppKit subtree requires a backing-store commit.
        // Window ordering can block that commit; don't consume the motion's
        // 80 ms before its initial geometry is submitted to the compositor.
        let token = generation
        CATransaction.begin(); CATransaction.setDisableActions(true)
        CATransaction.setCompletionBlock { [weak self] in
          DispatchQueue.main.async {
            guard let self, self.generation == token, let sidebar = self.sidebar else { return }
            self.motionReady = true
            _ = self.clock.start(self, view: sidebar, tick: { [weak self] delta in self?.advance(by: delta) })
            self.scheduleCleanup(after: Self.duration)
          }
        }
        surface.layoutSubtreeIfNeeded()
        surface.displayIfNeeded()
        CATransaction.commit()
      }
      return
    }
    guard motionReady else { return }
    elapsed += delta
    let t = min(1, elapsed / Self.duration)
    let progress = CGFloat(1 - pow(1 - t, 3))
    setPosition(from + (target - from) * progress)
    didProgress?(progress)
    if t >= 1 - 0.000000001 { cancel() }
  }

  private func scheduleCleanup(after delay: Double) {
    deadline?.cancel()
    let token = generation
    let work = DispatchWorkItem { [weak self] in
      guard let self, self.generation == token else { return }; self.cancel()
    }
    deadline = work
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
  }

  private func stopDriver() {
    generation &+= 1; clock.stop(self); deadline?.cancel(); deadline = nil
  }

  func cancel() {
    stopDriver()
    let released = leases; leases = []
    let finish = didFinish; didFinish = nil; didStart = nil; didProgress = nil
    CATransaction.begin(); CATransaction.setDisableActions(true)
    surface.track.layer?.removeAllAnimations()
    for lease in released { lease.restore() }
    surface.removeFromSuperview()
    sidebar = nil; isCompositing = false; hasPresented = false
    CATransaction.commit()
    finish?()
    for lease in released { lease.page.onRestore?() }
    for lease in released { lease.restoreInputEligibility() }
  }
}
