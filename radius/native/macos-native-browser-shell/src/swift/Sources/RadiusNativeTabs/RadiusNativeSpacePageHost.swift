import AppKit
import QuartzCore

/// Shared list chrome matches by visible content and page-local geometry.
/// Tab rows, including pinned destinations, travel with their owning Space.
@MainActor
struct RadiusNativeSpaceStationaryElement {
  let content: [[String]]
  let frame: CGRect
  let views: [NSView]
}

/// Opt-in, window-scoped home for retained profile sidebar pages. The legacy
/// cross-window pager still uses leases; a stable host must never reparent a
/// dense NSTextField tree in the input, display-tick, or completion path.
@MainActor
final class RadiusNativeSpacePageHost {
  enum Motion {
    case interaction, creation
    var duration: Double {
      (self == .creation ? RadiusNativeMotionConfiguration.spaceCreationDurationMilliseconds
        : RadiusNativeMotionConfiguration.interactionDurationMilliseconds) / 1_000
    }
  }

  final class Surface: NSView {
    private final class Track: NSView {
      override var isFlipped: Bool { true }
      override func hitTest(_ point: NSPoint) -> NSView? {
        // Pages occupy signed slots outside this translating view's original
        // bounds. Disabling visual clipping does not extend NSView hit testing.
        // The stationary viewport owns the input clip; pages own their controls.
        guard !isHidden, alphaValue > 0, let viewport = superview,
          viewport.bounds.contains(point) else { return nil }
        let local = convert(point, from: viewport)
        for page in subviews.reversed() where !page.isHidden {
          if let hit = page.hitTest(local) { return hit }
        }
        return nil
      }
    }
    let track: NSView = Track()
    var acceptsPageInput = true
    override var isFlipped: Bool { true }
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .group }
    override func accessibilityLabel() -> String? { "Space tabs" }
    override func accessibilityChildren() -> [Any]? {
      track.subviews.flatMap(\.subviews).filter { !$0.isHidden && !$0.isAccessibilityHidden() }
    }
    override func hitTest(_ point: NSPoint) -> NSView? {
      guard acceptsPageInput else { return nil }
      let hit = super.hitTest(point)
      return hit === self || hit === track ? nil : hit
    }
    override init(frame: NSRect) {
      super.init(frame: frame)
      wantsLayer = true; clipsToBounds = true; layer?.masksToBounds = true
      layer?.zPosition = 2_001
      identifier = .init("radius.space.page-host")
      // The track is only a translating container; individual pages own clips.
      track.wantsLayer = true
      track.clipsToBounds = false; track.layer?.masksToBounds = false
      addSubview(track)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  }

  @MainActor private final class Entry {
    let page: RadiusNativeSpacePageView
    let container = RadiusNativeSpaceLayerContainer(frame: .zero)
    weak var home: NSView?
    weak var spacesView: RadiusNativeSpacesView?
    weak var backdrop: RadiusNativeWindowBackdropView?
    weak var floatingBackdrop: RadiusNativeWindowBackdropView?
    let autoresizingMask: NSView.AutoresizingMask
    var slot: CGFloat = 0
    var eligible = true
    var spaceId: String?
    var sidebarWidth: Double?
    let setSidebarWidth: ((Double) -> Void)?
    init(page: RadiusNativeSpacePageView, home: NSView, spacesView: RadiusNativeSpacesView?,
      setSidebarWidth: ((Double) -> Void)?) {
      self.page = page; self.home = home; autoresizingMask = page.autoresizingMask
      self.spacesView = spacesView
      self.setSidebarWidth = setSidebarWidth
    }
  }

  private static let hosts = NSMapTable<NSWindow, RadiusNativeSpacePageHost>(
    keyOptions: .weakMemory, valueOptions: .strongMemory)

  static func forWindow(_ window: NSWindow) -> RadiusNativeSpacePageHost {
    if let host = hosts.object(forKey: window) { return host }
    let host = RadiusNativeSpacePageHost()
    hosts.setObject(host, forKey: window)
    return host
  }

  let surface = Surface(frame: .zero)
  private let clock: RadiusRowAnimationClock
  private var entries: [ObjectIdentifier: Entry] = [:]
  private var visible: Set<ObjectIdentifier> = []
  private var selected: ObjectIdentifier?
  private var spaceOrder: [String] = []
  private var from: CGFloat = 0
  private var target: CGFloat = 0
  private var elapsed: Double = 0
  private var motion: Motion = .interaction
  private var departingCreationEdge = false
  private var progress: ((CGFloat) -> Void)?
  private var finish: (() -> Void)?
  private(set) var position: CGFloat = 0
  private(set) var isInteracting = false
  private var swipeStartPosition: CGFloat = 0
  private var swipeSlots: [String: CGFloat] = [:]
  private var requestedSwipePosition: CGFloat = 0
  private var swipeReducedMotion = false
  private var releaseVelocity: CGFloat?
  private struct SwipeLanding {
    let page: ObjectIdentifier
    let start: CGFloat
    let end: CGFloat
    let began: CFTimeInterval
    let speed: CGFloat
    let layers: [CALayer]
  }
  private var landing: SwipeLanding?
  private static let landingKey = "radius.space.swipe-landing"
  private static let frequency = 2 * Double.pi / RadiusNativeMotionConfiguration.spaceSwipeSpringResponse

  private static func landingProgress(time: Double, speed: CGFloat) -> CGFloat {
    let remaining = (1 + (frequency - speed) * time) * exp(-frequency * time)
    return remaining < 0.001 ? 1 : 1 - remaining
  }
  private let addressTransition = RadiusNativeSpaceAddressTransition()
  private var stationaryLayers: [(CALayer, CATransform3D)] = []
  /// Preserve release intent even when an unready neighbour cannot be painted.
  var swipeTranslation: CGFloat? {
    isInteracting ? -requestedSwipePosition * surface.bounds.width : nil
  }
  let creationEdge = RadiusNativeSpaceCreationEdgeView(frame: .zero)
  private var creationEdgeEnabled = false
  private var creationEdgeDark = false
  private var creationEdgeAccent = NSColor.controlAccentColor
  private var creationEdgeTrailingGutter: CGFloat = 0
  var isAnimating: Bool { clock.contains(self) }

  init(clock: RadiusRowAnimationClock? = nil) { self.clock = clock ?? RadiusRowAnimationClock() }

  func register(_ page: RadiusNativeSpacePageView, in home: NSView, presented: Bool,
    spacesView: RadiusNativeSpacesView? = nil,
    backdrop: RadiusNativeWindowBackdropView? = nil, floatingBackdrop: RadiusNativeWindowBackdropView? = nil,
    setSidebarWidth: ((Double) -> Void)? = nil) {
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    let id = ObjectIdentifier(page)
    guard entries[id] == nil, let container = home.window?.contentView else { return }
    if surface.superview == nil {
      container.addSubview(surface, positioned: .above, relativeTo: nil)
      if let window = container.window {
        window.setAccessibilityChildren((window.accessibilityChildren() ?? []) + [surface])
      }
    }
    let entry = Entry(page: page, home: home, spacesView: spacesView,
      setSidebarWidth: setSidebarWidth)
    entry.backdrop = backdrop; entry.floatingBackdrop = floatingBackdrop
    backdrop?.onSpaceAppearanceChanged = { [weak self] in self?.prepareArtwork() }
    floatingBackdrop?.onSpaceAppearanceChanged = { [weak self] in self?.prepareArtwork() }
    entries[id] = entry
    spacesView?.setSelectionPresentation(spaceIndicatorWeights)
    page.autoresizingMask = []
    surface.track.addSubview(entry.container)
    entry.container.frame = surface.bounds
    entry.container.addSubview(page)
    page.frame = CGRect(origin: .init(x: 0, y: -RadiusNativeSpaceTransition.region(in: home.bounds).minY), size: home.bounds.size)
    if presented { selected = id; visible = [id] }
    applyVisibility()
    update(page, eligible: true)
  }

  func update(_ page: RadiusNativeSpacePageView, eligible: Bool, spaceId: String? = nil,
    spaces: [RadiusNativeSpace]? = nil, sidebarWidth: Double? = nil) {
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    let id = ObjectIdentifier(page)
    guard let entry = entries[id], let home = entry.home else { return }
    entry.eligible = eligible
    if let spaceId { entry.spaceId = spaceId }
    if let spaces { spaceOrder = spaces.map(\.id) }
    if let sidebarWidth { entry.sidebarWidth = sidebarWidth }
    prepareArtwork()
    if page.appearance?.name != home.effectiveAppearance.name { page.appearance = home.effectiveAppearance }
    if page.frame.size != home.bounds.size { page.setFrameSize(home.bounds.size) }
    if isInteracting, selected != id, eligible, let spaceId = entry.spaceId,
      let slot = swipeSlots[spaceId], !visible.contains(id) {
      entry.slot = slot
      visible.insert(id)
      matchSidebarWidth(of: entry)
      prepareMovingPage(entry)
      applyVisibility()
      _ = presentSwipePosition()
    }
    guard selected == id, let container = surface.superview else { return }
    if (!eligible || home.alphaValue == 0) && (isAnimating || isInteracting) { settle() }
    let region = RadiusNativeSpaceTransition.region(in: home.bounds)
    let frame = home.convert(region, to: container)
    if surface.frame != frame {
      let resized = surface.frame.size != frame.size
      // Drawer travel moves the viewport without changing page-local geometry.
      // Settle an interrupted swipe once, not every display tick: settling
      // refreshes every retained page's controls, backgrounds and input state.
      if resized || isAnimating || isInteracting { settle() }
      if resized {
        surface.frame = frame
        surface.track.frame = surface.bounds
        for item in entries.values {
          item.container.frame = CGRect(x: item.slot * frame.width, y: 0, width: frame.width, height: frame.height)
          item.page.setFrameOrigin(.init(x: 0, y: -region.minY))
        }
        commitPosition()
      } else {
        surface.setFrameOrigin(frame.origin)
      }
    }
    if surface.alphaValue != home.alphaValue { surface.alphaValue = home.alphaValue }
    let hidden = !eligible || region.isEmpty || home.alphaValue == 0
    if surface.isHidden != hidden { surface.isHidden = hidden }
    if surface.isAccessibilityHidden() != hidden { surface.setAccessibilityHidden(hidden) }
  }

  @discardableResult
  func select(_ page: RadiusNativeSpacePageView, direction: Int, animated: Bool, targetSlot: CGFloat? = nil, motion: Motion = .interaction,
    onProgress: ((CGFloat) -> Void)? = nil, onFinish: (() -> Void)? = nil) -> Bool {
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    let id = ObjectIdentifier(page)
    guard let incoming = entries[id], selected != id else { return false }
    if let landing, !animated || motion != .interaction || landing.page != id {
      interruptLanding()
    }
    let outgoing = selected
    if !isAnimating && !isInteracting {
      position = 0
      visible = outgoing.map { [$0] } ?? []
      if let outgoing { entries[outgoing]?.slot = 0 }
    }
    clock.stop(self)
    self.motion = motion
    if !isInteracting || motion != .interaction { releaseVelocity = nil }
    isInteracting = false
    departingCreationEdge = motion == .creation && creationEdgeEnabled && !creationEdge.isHidden
    if !departingCreationEdge { creationEdge.alphaValue = 1 }
    creationEdgeEnabled = false
    updateCreationEdge(excess: 0)
    finish?(); finish = nil; progress = nil
    if !visible.contains(id) {
      incoming.slot = targetSlot ?? (direction < 0 ? floor(position) - 1 : ceil(position) + 1)
    }
    selected = id; from = position; target = incoming.slot; elapsed = 0
    visible = Set(visible.filter { abs((entries[$0]?.slot ?? 0) - position) < 1 })
    visible.insert(id)
    update(page, eligible: incoming.eligible)
    // Paint both page backing stores at a visible model origin. Positioning an
    // incoming NSTextField tree offscreen and transforming only its ancestor
    // leaves AppKit's visibleRect empty and can drop text during the slide.
    surface.track.frame = surface.bounds
    for item in entries.values where visible.contains(ObjectIdentifier(item.page)) {
      item.container.frame = surface.bounds
      item.page.setFrameOrigin(.init(x: 0,
        y: -RadiusNativeSpaceTransition.region(in: item.page.bounds).minY))
      item.container.translateChildren(x: item.slot * surface.bounds.width)
    }
    if animated, motion == .interaction, let outgoing = outgoing.flatMap({ entries[$0] }),
      abs(incoming.slot - outgoing.slot) == 1 {
      prepareAddressTransition(between: outgoing, and: incoming)
    }
    setPosition(position)
    progress = onProgress; finish = onFinish
    if animated, outgoing != nil, incoming.eligible, !surface.bounds.isEmpty,
      clock.start(self, view: surface, tick: { [weak self] in self?.advance(by: $0) }) {
      surface.identifier = .init("radius.space.transition")
      applyVisibility(); progress?(0)
    } else { settle() }
    return true
  }

  /// Resize only the neighbours that can be revealed on the next swipe,
  /// after the resize handle is released.
  func prepareAdjacentSidebarWidths(from page: RadiusNativeSpacePageView) {
    let id = ObjectIdentifier(page)
    guard selected == id, let spaceId = entries[id]?.spaceId,
      let index = spaceOrder.firstIndex(of: spaceId) else { return }
    let neighbors = [index - 1, index + 1].filter { spaceOrder.indices.contains($0) }
      .map { spaceOrder[$0] }
    for entry in entries.values where entry.eligible {
      if let destination = entry.spaceId, neighbors.contains(destination) {
        matchSidebarWidth(of: entry)
      }
    }
  }

  /// Keep the selected page and its neighbours on one compositor-owned strip.
  /// Prepare a newly adjacent page before revealing it. Later samples translate layers only.
  @discardableResult
  func trackSwipe(from page: RadiusNativeSpacePageView, spaces: [RadiusNativeSpace], translation: CGFloat,
    allowsSpaceCreation: Bool = false, reducedMotion: Bool = false, releaseVelocity: CGFloat? = nil) -> CGFloat {
    let spaceIds = spaces.map(\.id)
    let id = ObjectIdentifier(page)
    guard selected == id, let source = entries[id], let spaceId = source.spaceId,
      let index = spaceIds.firstIndex(of: spaceId), surface.bounds.width > 0 else { return 0 }
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    let interruptedLanding = landing != nil
    if interruptedLanding {
      interruptLanding()
      // If a new gesture takes a still-pending landing, rebase its raw deltas
      // on the drawn strip just as for an interrupted selection.
      isInteracting = false
    }
    if !isInteracting {
      swipeStartPosition = interruptedLanding || isAnimating ? position - source.slot : 0
      if creationEdgeEnabled, swipeStartPosition > 0 {
        swipeStartPosition = RadiusNativeSpaceCreationOverdrag.rawExcess(
          forElasticExcess: swipeStartPosition * surface.bounds.width) / surface.bounds.width
      }
      clock.stop(self)
      finish?(); finish = nil; progress = nil
      isInteracting = true
      position = swipeStartPosition; target = 0; source.slot = 0
      visible = [id]
      swipeSlots = [spaceId: 0]
      for neighbour in [index - 1, index + 1] where spaceIds.indices.contains(neighbour) {
        swipeSlots[spaceIds[neighbour]] = CGFloat(neighbour - index)
        if let entry = entries.values.first(where: { $0.spaceId == spaceIds[neighbour] && $0.eligible }) {
          entry.slot = CGFloat(neighbour - index)
          visible.insert(ObjectIdentifier(entry.page))
        }
      }
      surface.track.frame = surface.bounds
      for key in visible {
        guard let entry = entries[key] else { continue }
        matchSidebarWidth(of: entry)
        prepareMovingPage(entry)
      }
      applyVisibility()
    }
    creationEdgeEnabled = allowsSpaceCreation && index == spaces.count - 1
    creationEdge.reducedMotion = reducedMotion
    requestedSwipePosition = swipeStartPosition - translation / surface.bounds.width
    swipeReducedMotion = reducedMotion
    self.releaseVelocity = releaseVelocity
    return presentSwipePosition()
  }

  /// Never slide actual tabs away to reveal a synthetic loading/empty page.
  /// Ready neighbours still track the finger directly. Readiness can fill a
  /// held gesture, while release uses the original intent to select a cold one.
  @discardableResult
  private func presentSwipePosition() -> CGFloat {
    let slots = visible.compactMap { entries[$0] }.filter(\.eligible).map(\.slot)
    let excess = creationEdgeEnabled
      ? RadiusNativeSpaceCreationOverdrag.elasticExcess(forRawExcess: max(0, requestedSwipePosition * surface.bounds.width)) : 0
    let next = excess > 0 ? excess / surface.bounds.width
      : min(slots.max() ?? 0, max(slots.min() ?? 0, requestedSwipePosition))
    setPosition(swipeReducedMotion ? 0 : next)
    if swipeReducedMotion { updateCreationEdge(excess: excess) }
    return excess
  }

  func configureCreationEdge(dark: Bool, accent: NSColor, trailingGutter: CGFloat = 0) {
    creationEdgeDark = dark; creationEdgeAccent = accent
    creationEdgeTrailingGutter = trailingGutter
  }

  private func updateCreationEdge(excess: CGFloat) {
    // Keep the released cue in its last geometry while the draft takes over.
    // Recomputing it from the full-page slide would expand it or erase it.
    guard !departingCreationEdge, creationEdgeEnabled || !creationEdge.isHidden else { return }
    guard let container = surface.superview, let selected,
      let home = entries[selected]?.home else { creationEdge.isHidden = true; return }
    if creationEdge.superview == nil {
      container.addSubview(creationEdge, positioned: .above, relativeTo: surface)
      creationEdge.layer?.zPosition = 2_001
    }
    let sidebar = home.convert(home.bounds, to: container)
    creationEdge.frame = CGRect(x: sidebar.maxX + creationEdgeTrailingGutter - min(85, sidebar.width), y: sidebar.minY,
      width: min(85, sidebar.width), height: sidebar.height)
    creationEdge.update(excess: creationEdgeEnabled ? excess : 0,
      dark: creationEdgeDark, accent: creationEdgeAccent)
  }

  private func matchSidebarWidth(of entry: Entry) {
    guard let selected, let width = entries[selected]?.sidebarWidth,
      entry.sidebarWidth != width else { return }
    entry.setSidebarWidth?(width)
  }

  private func prepareMovingPage(_ entry: Entry) {
    entry.container.frame = surface.bounds
    entry.page.setFrameOrigin(.init(x: 0,
      y: -RadiusNativeSpaceTransition.region(in: entry.page.bounds).minY))
    entry.container.translateChildren(x: entry.slot * surface.bounds.width)
  }

  /// Submit the page, stationary chrome and already prepared artwork together.
  /// The render server can land them even while the selection command occupies
  /// the main thread. Selection, accessibility and focus still await its reply.
  func startSwipeLanding(to spaceId: String) {
    guard isInteracting, !swipeReducedMotion, landing == nil,
      let layer = surface.track.layer,
      let id = visible.first(where: { entries[$0]?.spaceId == spaceId }),
      let destination = entries[id], destination.eligible else { return }
    let distance = (position - destination.slot) * surface.bounds.width
    guard abs(distance) > 0.5 else { return }
    let speed = min(Self.frequency, max(0, (releaseVelocity ?? 0) / distance))
    let began = CACurrentMediaTime()
    var layers: [CALayer] = []
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    func animate(_ layer: CALayer, _ path: String, from: CGFloat, to: CGFloat) {
      let spring = CASpringAnimation(keyPath: path)
      spring.mass = 1; spring.stiffness = Self.frequency * Self.frequency
      spring.damping = 2 * Self.frequency; spring.initialVelocity = speed
      spring.fromValue = from; spring.toValue = to
      spring.beginTime = layer.convertTime(began, from: nil)
      spring.duration = spring.settlingDuration
      spring.fillMode = .forwards; spring.isRemovedOnCompletion = false
      layer.add(spring, forKey: Self.landingKey)
      layers.append(layer)
    }
    let startX = layer.sublayerTransform.m41
    let endX = -destination.slot * surface.bounds.width - surface.track.frame.minX
    animate(layer, "sublayerTransform.translation.x", from: startX, to: endX)
    if let address = addressTransition.movingLayer {
      animate(address, "sublayerTransform.translation.x", from: address.sublayerTransform.m41,
        to: addressTransition.translation(at: destination.slot, width: surface.bounds.width))
    }
    for (fixed, _) in stationaryLayers {
      let x = fixed.transform.m41
      animate(fixed, "transform.translation.x", from: x, to: x + startX - endX)
    }
    if let appearance = destination.backdrop?.spaceAppearance {
      for key in visible {
        guard let entry = entries[key] else { continue }
        for backdrop in [entry.backdrop, entry.floatingBackdrop].compactMap({ $0 }) {
          for (paint, weight) in backdrop.spacePresentationView.landingLayers(toward: appearance) {
            animate(paint, "opacity", from: CGFloat(paint.opacity), to: weight)
          }
        }
      }
    }
    landing = .init(page: id, start: position, end: destination.slot, began: began, speed: speed, layers: layers)
    CATransaction.commit()
    CATransaction.flush()
    _ = clock.start(self, view: surface, tick: { [weak self] in self?.advance(by: $0) })
  }

  private func clearLanding() {
    for layer in landing?.layers ?? [] { layer.removeAnimation(forKey: Self.landingKey) }
    landing = nil
  }

  private func interruptLanding() {
    guard let flight = landing else { return }
    let progress = Self.landingProgress(time: max(0, CACurrentMediaTime() - flight.began), speed: flight.speed)
    clearLanding()
    setPosition(flight.start + (flight.end - flight.start) * progress)
  }

  func cancelSwipe(from page: RadiusNativeSpacePageView, animated: Bool) {
    guard isInteracting, selected == ObjectIdentifier(page) else { return }
    interruptLanding()
    isInteracting = false
    motion = .interaction
    from = position; target = entries[ObjectIdentifier(page)]?.slot ?? 0; elapsed = 0
    if animated, position != target,
      clock.start(self, view: surface, tick: { [weak self] in self?.advance(by: $0) }) {
      applyVisibility()
    } else { settle() }
  }

  func setPresented(_ page: RadiusNativeSpacePageView, _ presented: Bool) {
    let id = ObjectIdentifier(page)
    if presented {
      if selected != id { _ = select(page, direction: 1, animated: false) }
    } else if selected == id {
      settle(); selected = nil; visible = []; applyVisibility()
      surface.isHidden = true; surface.setAccessibilityHidden(true)
    }
  }

  func settle() {
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    clock.stop(self)
    clearLanding()
    addressTransition.reset()
    restoreStationaryElements()
    isInteracting = false
    departingCreationEdge = false
    swipeReducedMotion = false
    releaseVelocity = nil
    creationEdge.alphaValue = 1
    creationEdgeEnabled = false
    updateCreationEdge(excess: 0)
    swipeSlots = [:]
    updateSpaceIndicators()
    position = target
    motion = .interaction
    for entry in entries.values { entry.page.onCreationTranslation?(0) }
    commitPosition()
    visible = selected.map { [$0] } ?? []
    surface.identifier = .init("radius.space.page-host")
    applyVisibility()
    let completion = finish; finish = nil; progress = nil
    completion?()
  }

  private func applyVisibility() {
    prepareArtwork()
    surface.acceptsPageInput = !isAnimating && !isInteracting
    for (id, entry) in entries {
      let hidden = !visible.contains(id)
      if entry.page.isHidden != hidden { entry.page.isHidden = hidden }
      if entry.container.isHidden != hidden { entry.container.isHidden = hidden }
      let accessibilityHidden = id != selected || isAnimating || isInteracting
      if entry.page.isAccessibilityHidden() != accessibilityHidden { entry.page.setAccessibilityHidden(accessibilityHidden) }
    }
    // Restore hover only after all page visibility and model geometry agree.
    // AppKit need not emit a new mouseEntered when a page lands under a still
    // pointer; the input owner must reconcile that pointer at this boundary.
    for (id, entry) in entries {
      entry.page.acceptsSpaceInput = id == selected && surface.acceptsPageInput && entry.eligible
    }
  }

  /// Only the current page and its adjacent destinations warm artwork. All
  /// retained shells share the same window cache; hidden pages never pin a
  /// full-window image per Space or enqueue work for the whole collection.
  private func prepareArtwork() {
    var appearances: [RadiusNativeSpaceBackdropAppearance] = []
    if let selected, let source = entries[selected], source.eligible,
      let id = source.spaceId, let index = spaceOrder.firstIndex(of: id) {
      for slot in [index, index - 1, index + 1] where spaceOrder.indices.contains(slot) {
        if let neighbour = entries.values.first(where: { $0.spaceId == spaceOrder[slot] && $0.eligible }),
          let appearance = neighbour.backdrop?.spaceAppearance {
          appearances.append(appearance)
        }
      }
    }
    for (id, entry) in entries {
      let paints = id == selected ? appearances : []
      entry.backdrop?.spacePresentationView.prepare(paints)
      entry.floatingBackdrop?.spacePresentationView.prepare(paints)
    }
  }

  private func setPosition(_ value: CGFloat) {
    position = value
    let carriesHeader = motion == .creation || (creationEdgeEnabled && value > 0)
    for (id, entry) in entries {
      entry.page.onCreationTranslation?(carriesHeader && visible.contains(id)
        ? (entry.slot - value) * surface.bounds.width : 0)
    }
    updateSpaceIndicators()
    updateCreationEdge(excess: max(0, value * surface.bounds.width))
    // Moving NSView geometry walks every descendant's AppKit tracking areas
    // on each display tick. Keep that tree stationary during the flight; only
    // the compositor translation changes. Input/AX remain gated until settle.
    surface.track.layer?.sublayerTransform = CATransform3DMakeTranslation(
      -value * surface.bounds.width - surface.track.frame.minX, 0, 0)
    updateStationaryElements()
    updateAddressTransition(at: value, carriesHeader: carriesHeader)
  }

  private func updateAddressTransition(at value: CGFloat, carriesHeader: Bool) {
    guard motion == .interaction, !carriesHeader, !swipeReducedMotion else {
      addressTransition.reset()
      return
    }
    // Keep the incoming picture at the endpoint if the compositor lands before
    // the selected shell has been acknowledged. Settle restores its live bar.
    let lower = floor(value), upper = ceil(value)
    if lower != upper {
      let pages = visible.compactMap { entries[$0] }
      if let left = pages.first(where: { $0.slot == lower }),
        let right = pages.first(where: { $0.slot == upper }) {
        prepareAddressTransition(between: left, and: right)
      } else { addressTransition.reset() }
    }
    addressTransition.present(at: value, width: surface.bounds.width)
  }

  private func prepareAddressTransition(between first: Entry, and second: Entry) {
    let (left, right) = first.slot < second.slot ? (first, second) : (second, first)
    guard let leftHome = left.home, let rightHome = right.home, let canvas = surface.superview else {
      addressTransition.reset()
      return
    }
    addressTransition.prepare(left: left.page, leftHome: leftHome, slot: left.slot,
      right: right.page, rightHome: rightHome, in: canvas, width: surface.bounds.width)
  }

  private func restoreStationaryElements() {
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    for (layer, transform) in stationaryLayers { layer.transform = transform }
    stationaryLayers.removeAll(keepingCapacity: true)
  }

  private func updateStationaryElements() {
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    restoreStationaryElements()
    guard motion == .interaction else { return }
    let pair = visible.compactMap { entries[$0] }.filter {
      $0.eligible && abs($0.slot - position) < 1
    }.sorted { $0.slot < $1.slot }
    guard pair.count == 2, pair[1].slot - pair[0].slot == 1 else { return }
    let left = pair[0].page.stationaryElements?() ?? []
    var right = pair[1].page.stationaryElements?() ?? []
    // Two complementary clips must meet on a backing-pixel boundary. Otherwise
    // their separately antialiased edges leave a faint one-pixel seam in shared
    // stationary paint. Preserve the continuous gesture position and only snap
    // the compositor translation when matching elements are actually present.
    let scale = surface.window?.backingScaleFactor ?? 1
    let pageOffset = (-position * surface.bounds.width * scale).rounded() / scale
    for element in left {
      guard let index = right.firstIndex(where: {
        $0.content == element.content && $0.frame == element.frame
      }) else { continue }
      let match = right.remove(at: index)
      surface.track.layer?.sublayerTransform = CATransform3DMakeTranslation(
        pageOffset - surface.track.frame.minX, 0, 0)
      for (entry, item) in [(pair[0], element), (pair[1], match)] {
        let translation = -pageOffset - entry.slot * surface.bounds.width
        for view in item.views {
          guard let layer = view.layer else { continue }
          let transform = layer.transform
          stationaryLayers.append((layer, transform))
          layer.transform = CATransform3DTranslate(transform, translation, 0, 0)
        }
      }
    }
    // Each page retains its own clip and input ownership. Their complementary
    // clips reveal one stationary item across the moving seam, with no snapshot,
    // reparenting, duplicate hit target, or per-frame AppKit layout.
  }

  private var spaceIndicatorWeights: [String: CGFloat]? {
    guard !swipeSlots.isEmpty else { return nil }
    let dotPosition = creationEdgeEnabled ? min(0, position) : position
    return swipeSlots.mapValues { max(0, 1 - abs(dotPosition - $0)) }
  }

  private func updateSpaceIndicators() {
    let weights = spaceIndicatorWeights
    // The source and prepared neighbours need identical paint before handoff.
    // Distant hidden shells catch up if they join the strip. Clear all on settle.
    let samples = weights.map { weights in
      let paints = entries.values.compactMap { entry -> RadiusNativeSpaceBackdropSample? in
        guard let id = entry.spaceId, let weight = weights[id], weight > 0,
          let backdrop = entry.backdrop, entry.eligible else { return nil }
        return .init(appearance: backdrop.spaceAppearance, weight: weight)
      }
      // A creation draft has no saved theme. Keep the remaining source paint
      // at full strength rather than fading the entire glass toward clear.
      let total = paints.reduce(CGFloat(0)) { $0 + $1.weight }
      return paints.map { RadiusNativeSpaceBackdropSample(appearance: $0.appearance, weight: $0.weight / total) }
    }
    for (id, entry) in entries where weights == nil || visible.contains(id) {
      entry.backdrop?.setSpacePresentation(samples)
      entry.floatingBackdrop?.setSpacePresentation(samples)
      // Resolve the dot fill against this frame's backdrop, not the previous
      // swipe sample. Retained footers share the same selection presentation.
      entry.spacesView?.setSelectionPresentation(weights)
    }
  }

  private func commitPosition() {
    // One atomic model-geometry commit restores normal AppKit hit testing and
    // accessibility coordinates, including resize, reversal and Reduced Motion.
    surface.track.layer?.sublayerTransform = CATransform3DIdentity
    for item in entries.values {
      item.container.translateChildren(x: 0)
      let frame = CGRect(x: item.slot * surface.bounds.width, y: 0,
        width: surface.bounds.width, height: surface.bounds.height)
      if item.container.frame != frame { item.container.frame = frame }
    }
    let origin = CGPoint(x: -position * surface.bounds.width, y: 0)
    if surface.track.frame.origin != origin { surface.track.setFrameOrigin(origin) }
  }

  private func advance(by delta: Double) {
    guard !surface.isHidden, surface.window != nil else { settle(); return }
    if let flight = landing {
      let eased = Self.landingProgress(time: max(0, CACurrentMediaTime() - flight.began), speed: flight.speed)
      if eased >= 1 {
        // The settled backdrop may reuse its first layer for the sole endpoint.
        for layer in flight.layers { layer.removeAnimation(forKey: Self.landingKey) }
      }
      setPosition(flight.start + (flight.end - flight.start) * eased)
      progress?(eased)
      if eased >= 1 {
        if isInteracting { clock.stop(self) } else { settle() }
      }
      return
    }
    elapsed += delta
    let eased: CGFloat
    if let releaseVelocity {
      // Carry the measured finger speed into a critically damped landing.
      // Normalize to the remaining distance and bound it so a fast flick
      // cannot overshoot a page or briefly expose the opposite neighbour.
      let distance = (from - target) * surface.bounds.width
      let speed = distance == 0 ? 0 : min(Self.frequency, max(0, releaseVelocity / distance))
      eased = Self.landingProgress(time: elapsed, speed: speed)
    } else {
      let fraction = min(1, elapsed / motion.duration)
      eased = CGFloat(1 - pow(1 - fraction, 3))
    }
    setPosition(from + (target - from) * eased)
    if departingCreationEdge { creationEdge.alphaValue = 1 - eased }
    progress?(eased)
    if eased >= 1 { settle() }
  }

  func unregister(_ page: RadiusNativeSpacePageView) {
    addressTransition.reset()
    restoreStationaryElements()
    let id = ObjectIdentifier(page)
    if landing?.page == id { interruptLanding() }
    guard let entry = entries.removeValue(forKey: id) else { return }
    entry.backdrop?.onSpaceAppearanceChanged = nil
    entry.floatingBackdrop?.onSpaceAppearanceChanged = nil
    entry.backdrop?.spacePresentationView.prepare([])
    entry.floatingBackdrop?.spacePresentationView.prepare([])
    page.onCreationTranslation?(0)
    entry.spacesView?.setSelectionPresentation(nil)
    entry.backdrop?.setSpacePresentation(nil)
    entry.floatingBackdrop?.setSpacePresentation(nil)
    if selected == id || (isAnimating && visible.contains(id)) { settle() }
    visible.remove(id)
    if isInteracting { _ = presentSwipePosition() }
    if selected == id { selected = nil; visible = [] }
    prepareArtwork()
    page.isHidden = false; page.setAccessibilityHidden(false)
    page.acceptsSpaceInput = true
    page.autoresizingMask = entry.autoresizingMask
    if let home = entry.home { home.addSubview(page); page.frame = home.bounds }
    else { page.removeFromSuperview() }
    entry.container.removeFromSuperview()
    if entries.isEmpty {
      if let window = surface.window {
        window.setAccessibilityChildren(window.accessibilityChildren()?.filter { ($0 as AnyObject) !== surface })
        Self.hosts.removeObject(forKey: window)
      }
      surface.removeFromSuperview()
      creationEdge.removeFromSuperview()
    }
  }
}
