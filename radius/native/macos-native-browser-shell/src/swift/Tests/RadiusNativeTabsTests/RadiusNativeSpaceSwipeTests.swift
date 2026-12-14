import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSpaceSwipeTests: XCTestCase {
  private final class Scroll: NSEvent {
    var dx: CGFloat = 0, dy: CGFloat = 0
    var scrollPhase: NSEvent.Phase = .began
    var momentum: NSEvent.Phase = []
    var precise = true
    var flags: NSEvent.ModifierFlags = []
    var eventTimestamp: TimeInterval = 0
    var location = CGPoint.zero
    weak var targetWindow: NSWindow?
    override var type: NSEvent.EventType { .scrollWheel }
    override var scrollingDeltaX: CGFloat { dx }
    override var scrollingDeltaY: CGFloat { dy }
    override var phase: NSEvent.Phase { scrollPhase }
    override var momentumPhase: NSEvent.Phase { momentum }
    override var hasPreciseScrollingDeltas: Bool { precise }
    override var modifierFlags: NSEvent.ModifierFlags { flags }
    override var timestamp: TimeInterval { eventTimestamp }
    override var locationInWindow: NSPoint { location }
    override var window: NSWindow? { targetWindow }
  }

  private func event(_ x: CGFloat = 0, y: CGFloat = 0, phase: NSEvent.Phase = .began,
    momentum: NSEvent.Phase = [], precise: Bool = true, flags: NSEvent.ModifierFlags = [],
    timestamp: TimeInterval = 0) -> Scroll {
    let event = Scroll()
    event.dx = x; event.dy = y; event.scrollPhase = phase
    event.momentum = momentum; event.precise = precise; event.flags = flags
    event.eventTimestamp = timestamp
    return event
  }

  private func spaces(active: Int = 1, count: Int = 3) -> [RadiusNativeSpace] {
    (0..<count).map { .init(id: "s\($0)", name: "Space \($0)", color: "#7788aa", active: $0 == active) }
  }

  func testHapticPreferenceDefaultsAndSurvivesTransportAndSidebarChanges() throws {
    let legacy = try JSONDecoder().decode(RadiusNativeBrowserShellState.self, from: Data(#"{"shellId":"legacy"}"#.utf8))
    XCTAssertTrue(legacy.spaceSwipeHaptics)
    let disabled = RadiusNativeBrowserShellState(shellId: "disabled", spaceSwipeHaptics: false)
    let decoded = try JSONDecoder().decode(RadiusNativeBrowserShellState.self, from: JSONEncoder().encode(disabled))
    XCTAssertFalse(decoded.spaceSwipeHaptics)
    XCTAssertFalse(RadiusNativeSidebarPresentationState(sidebarWidth: 300).applying(to: decoded).spaceSwipeHaptics)
  }

  func testTrackingOnlyReportsTranslationAndReleaseConsumesMomentum() {
    for sign: CGFloat in [-1, 1] {
      var swipe = RadiusNativeSpaceSwipe()
      XCTAssertEqual(swipe.handle(event(sign * 6), canStart: true, spaces: spaces()).translation, sign * 6)
      let lock = swipe.handle(event(sign * 12, phase: .changed), canStart: true, spaces: spaces())
      XCTAssertTrue(lock.consumed); XCTAssertFalse(lock.ended)
      XCTAssertEqual(lock.translation, sign * 18)
      let moving = swipe.handle(event(sign * 160, phase: .changed), canStart: true, spaces: spaces())
      XCTAssertFalse(moving.ended)
      XCTAssertEqual(moving.translation, sign * 178)
      let release = swipe.handle(event(phase: .ended), canStart: true, spaces: spaces())
      XCTAssertTrue(release.ended)
      XCTAssertEqual(release.translation, sign * 178)
      for tail in [event(sign * 300, phase: [], momentum: .began), event(sign * 100, phase: [], momentum: .changed),
        event(phase: [], momentum: .ended)] {
        let result = swipe.handle(tail, canStart: true, spaces: spaces(active: sign < 0 ? 2 : 0))
        XCTAssertTrue(result.consumed); XCTAssertNil(result.translation)
      }
    }
  }

  func testReleaseChoosesNearestPageSoAPeekDoesNotSelect() {
    for width: CGFloat in [180, 260, 500] {
      for sign: CGFloat in [-1, 1] {
        for fraction: CGFloat in [0, 0.1, 0.3, 0.49] {
          XCTAssertNil(RadiusNativeSpaceSwipe.destination(translation: sign * width * fraction,
            width: width, spaces: spaces()))
        }
        XCTAssertEqual(RadiusNativeSpaceSwipe.destination(translation: sign * width * 0.6,
          width: width, spaces: spaces()), sign < 0 ? "s2" : "s0")
      }
    }
    XCTAssertNil(RadiusNativeSpaceSwipe.destination(translation: 500, width: 260, spaces: spaces(active: 0)))
    XCTAssertNil(RadiusNativeSpaceSwipe.destination(translation: -500, width: 260, spaces: spaces(active: 2)))
  }

  func testShortFlickCommitsButStationaryHoldExpiresVelocity() {
    for sign: CGFloat in [-1, 1] {
      for mayBegin in [false, true] {
        for held in [false, true] {
          var swipe = RadiusNativeSpaceSwipe()
          if mayBegin { _ = swipe.handle(event(phase: .mayBegin, timestamp: 0.99), canStart: true, spaces: spaces()) }
          _ = swipe.handle(event(sign * 5, timestamp: 1), canStart: true, spaces: spaces())
          let moving = swipe.handle(event(sign * 35, phase: .changed, timestamp: 1.025), canStart: true, spaces: spaces())
          XCTAssertEqual(moving.translation, sign * 40, "Velocity never scales continuous tracking")
          XCTAssertFalse(moving.ended)
          let release = swipe.handle(event(phase: .ended, timestamp: held ? 1.225 : 1.03), canStart: true, spaces: spaces())
          XCTAssertEqual(release.translation, sign * 40)
          XCTAssertEqual(release.velocity, held ? 0 : sign * 35 / 0.03, accuracy: 0.00001)
          XCTAssertEqual(RadiusNativeSpaceSwipe.destination(translation: release.translation!, width: 260,
            spaces: spaces(), velocity: release.velocity), held ? nil : sign < 0 ? "s2" : "s0")
          let tail = swipe.handle(event(sign * 300, phase: [], momentum: .changed, timestamp: 1.3),
            canStart: true, spaces: spaces())
          XCTAssertTrue(tail.consumed)
          XCTAssertNil(tail.translation)
          XCTAssertEqual(tail.velocity, 0, "Momentum cannot supply a second release velocity")
        }
      }
    }
  }

  func testSlowMovingReleaseFollowsDirectionAndHeldTieReturnsHome() {
    XCTAssertEqual(RadiusNativeSpaceSwipe.destination(translation: -12, width: 260, spaces: spaces(), velocity: -6), "s2")
    XCTAssertNil(RadiusNativeSpaceSwipe.destination(translation: -12, width: 260, spaces: spaces(), velocity: -4))
    XCTAssertNil(RadiusNativeSpaceSwipe.destination(translation: -140, width: 260, spaces: spaces(), velocity: 6))
    XCTAssertNil(RadiusNativeSpaceSwipe.destination(translation: -130, width: 260, spaces: spaces(), velocity: .nan))
    XCTAssertNil(RadiusNativeSpaceSwipe.destination(translation: -40, width: 260, spaces: spaces(active: 2), velocity: -5000))
    XCTAssertNil(RadiusNativeSpaceSwipe.destination(translation: 40, width: 260, spaces: spaces(active: 0), velocity: 5000))
  }

  func testZeroDeltaStartSeedsTheFirstMovingSample() {
    for phase in [NSEvent.Phase.began, .mayBegin] {
      var swipe = RadiusNativeSpaceSwipe()
      XCTAssertFalse(swipe.handle(event(phase: phase, timestamp: 0), canStart: true, spaces: spaces()).consumed)
      let movement = swipe.handle(event(-40, phase: .changed, timestamp: 0.025), canStart: true, spaces: spaces())
      XCTAssertEqual(movement.translation, -40)
      let release = swipe.handle(event(phase: .ended, timestamp: 0.03), canStart: true, spaces: spaces())
      XCTAssertEqual(release.velocity, -40 / 0.03, accuracy: 0.00001)
      XCTAssertEqual(RadiusNativeSpaceSwipe.destination(translation: release.translation!, width: 260,
        spaces: spaces(), velocity: release.velocity), "s2")
    }
  }

  func testRecentMovementControlsFlickAndDecisiveReversalCancels() {
    var swipe = RadiusNativeSpaceSwipe()
    _ = swipe.handle(event(-5, timestamp: 1), canStart: true, spaces: spaces())
    _ = swipe.handle(event(-5, phase: .changed, timestamp: 2), canStart: true, spaces: spaces())
    _ = swipe.handle(event(-5, phase: .changed, timestamp: 3), canStart: true, spaces: spaces())
    _ = swipe.handle(event(-35, phase: .changed, timestamp: 3.02), canStart: true, spaces: spaces())
    let lateFlick = swipe.handle(event(phase: .ended, timestamp: 3.025), canStart: true, spaces: spaces())
    XCTAssertLessThan(lateFlick.velocity, -600, "The slow beginning does not dilute a recent flick")
    XCTAssertEqual(RadiusNativeSpaceSwipe.destination(translation: lateFlick.translation!, width: 260,
      spaces: spaces(), velocity: lateFlick.velocity), "s2")

    _ = swipe.handle(event(-5, timestamp: 4), canStart: true, spaces: spaces())
    _ = swipe.handle(event(-170, phase: .changed, timestamp: 4.025), canStart: true, spaces: spaces())
    _ = swipe.handle(event(35, phase: .changed, timestamp: 4.04), canStart: true, spaces: spaces())
    let returning = swipe.handle(event(phase: .ended, timestamp: 4.045), canStart: true, spaces: spaces())
    XCTAssertEqual(returning.translation, -140)
    XCTAssertGreaterThan(returning.velocity, 600, "Reversal replaces the old-direction history")
    XCTAssertNil(RadiusNativeSpaceSwipe.destination(translation: returning.translation!, width: 260,
      spaces: spaces(), velocity: returning.velocity), "A decisive return to source cancels even beyond halfway")

    _ = swipe.handle(event(-5, timestamp: 5), canStart: true, spaces: spaces())
    _ = swipe.handle(event(-145, phase: .changed, timestamp: 5.025), canStart: true, spaces: spaces())
    _ = swipe.handle(event(190, phase: .changed, timestamp: 5.05), canStart: true, spaces: spaces())
    let crossed = swipe.handle(event(phase: .ended, timestamp: 5.055), canStart: true, spaces: spaces())
    XCTAssertEqual(crossed.translation, 40)
    XCTAssertEqual(RadiusNativeSpaceSwipe.destination(translation: crossed.translation!, width: 260,
      spaces: spaces(), velocity: crossed.velocity), "s0", "Reversal can choose the opposite page after crossing the source")
  }

  func testInvalidTimesAndNewGesturesClearVelocityWithoutChangingDistance() {
    for invalid in [TimeInterval(1.02), 1.01, -1, .nan, .infinity] {
      var swipe = RadiusNativeSpaceSwipe()
      _ = swipe.handle(event(-5, timestamp: 1), canStart: true, spaces: spaces())
      _ = swipe.handle(event(-140, phase: .changed, timestamp: 1.02), canStart: true, spaces: spaces())
      let result = swipe.handle(event(phase: .changed, timestamp: invalid), canStart: true, spaces: spaces())
      XCTAssertEqual(result.velocity, 0)
      XCTAssertEqual(result.translation, -145)
      XCTAssertEqual(RadiusNativeSpaceSwipe.destination(translation: result.translation!, width: 260,
        spaces: spaces(), velocity: result.velocity), "s2", "Invalid velocity leaves the distance fallback intact")
      let release = swipe.handle(event(phase: .ended, timestamp: 1.03), canStart: true, spaces: spaces())
      XCTAssertEqual(release.velocity, 0)
    }
    var swipe = RadiusNativeSpaceSwipe()
    _ = swipe.handle(event(-5, timestamp: 1), canStart: true, spaces: spaces())
    _ = swipe.handle(event(-35, phase: .changed, timestamp: 1.02), canStart: true, spaces: spaces())
    let cancelled = swipe.handle(event(phase: .cancelled, timestamp: 1.025), canStart: true, spaces: spaces())
    XCTAssertEqual(cancelled.velocity, 0)
    _ = swipe.handle(event(-30, timestamp: 2), canStart: true, spaces: spaces())
    let newRelease = swipe.handle(event(phase: .ended, timestamp: 2.01), canStart: true, spaces: spaces())
    XCTAssertEqual(newRelease.velocity, 0)
    XCTAssertNil(RadiusNativeSpaceSwipe.destination(translation: newRelease.translation!, width: 260,
      spaces: spaces(), velocity: newRelease.velocity))
  }

  func testSingleSpaceCreationGestureTracksAndConsumesMomentumWithoutSelection() {
    let onlySpace = spaces(active: 0, count: 1)
    for initialPhase in [NSEvent.Phase.began, .mayBegin] {
      var swipe = RadiusNativeSpaceSwipe()
      let start = swipe.handle(event(-6, phase: initialPhase), canStart: true,
        spaces: onlySpace, allowsSpaceCreation: true)
      XCTAssertTrue(start.consumed)
      XCTAssertEqual(start.translation, -6)
      let moving = swipe.handle(event(-180, phase: .changed), canStart: true,
        spaces: onlySpace, allowsSpaceCreation: true)
      XCTAssertFalse(moving.ended)
      XCTAssertEqual(moving.translation, -186)
      let release = swipe.handle(event(phase: .ended), canStart: true,
        spaces: onlySpace, allowsSpaceCreation: true)
      XCTAssertTrue(release.ended)
      XCTAssertEqual(release.translation, -186)
      XCTAssertNil(RadiusNativeSpaceSwipe.destination(translation: -186, width: 260, spaces: onlySpace),
        "An edge gesture cannot invent a saved Space destination")
      // Opening the draft can disable further starts, but the saved source
      // remains selected and the accepted gesture still owns its momentum.
      for tail in [event(-300, phase: [], momentum: .began), event(-100, phase: [], momentum: .changed),
        event(phase: [], momentum: .ended)] {
        let result = swipe.handle(tail, canStart: false, spaces: onlySpace)
        XCTAssertTrue(result.consumed)
        XCTAssertNil(result.translation)
        XCTAssertFalse(result.ended)
      }
      XCTAssertFalse(swipe.handle(event(-20, phase: [], momentum: .changed),
        canStart: false, spaces: onlySpace).consumed, "The completed momentum sequence releases ownership")
    }
    var swipe = RadiusNativeSpaceSwipe()
    XCTAssertFalse(swipe.handle(event(-20), canStart: true, spaces: onlySpace).consumed,
      "Existing callers retain their one-Space behavior unless creation is enabled")
    XCTAssertFalse(swipe.handle(event(-20), canStart: true, spaces: [], allowsSpaceCreation: true).consumed)
    XCTAssertFalse(swipe.handle(event(-20), canStart: true,
      spaces: spaces(active: -1, count: 1), allowsSpaceCreation: true).consumed)
    XCTAssertFalse(swipe.handle(event(-20), canStart: false, spaces: onlySpace, allowsSpaceCreation: true).consumed)
  }

  func testVerticalAxisAndInvalidStartsPassThrough() {
    var swipe = RadiusNativeSpaceSwipe()
    for sample in [event(2, y: 12), event(-100, y: 1, phase: .changed), event(phase: .ended)] {
      XCTAssertFalse(swipe.handle(sample, canStart: true, spaces: spaces()).consumed)
    }
    for sample in [event(-100, precise: false), event(-100, phase: []),
      event(-100, flags: .shift), event(-100, flags: .command), event(-100, flags: .option),
      event(-100, flags: .control), event(-100, phase: [], momentum: .began)] {
      swipe.reset()
      XCTAssertFalse(swipe.handle(sample, canStart: true, spaces: spaces()).consumed)
    }
    swipe.reset()
    XCTAssertFalse(swipe.handle(event(-60), canStart: false, spaces: spaces()).consumed)
    XCTAssertFalse(swipe.handle(event(-60, phase: .changed), canStart: true, spaces: spaces()).consumed)
    for unavailable in [spaces(active: 0, count: 1), spaces(count: 0), spaces(active: -1)] {
      swipe.reset()
      XCTAssertFalse(swipe.handle(event(-100), canStart: true, spaces: unavailable).consumed)
    }
  }

  func testCancellationAndChangesInvalidateAPeek() {
    var swipe = RadiusNativeSpaceSwipe()
    _ = swipe.handle(event(-90), canStart: true, spaces: spaces())
    let cancel = swipe.handle(event(phase: .cancelled), canStart: true, spaces: spaces())
    XCTAssertTrue(cancel.ended); XCTAssertNil(cancel.translation)
    for changed in [spaces(active: 2), spaces(count: 2), Array(spaces().reversed())] {
      _ = swipe.handle(event(-90), canStart: true, spaces: spaces())
      let result = swipe.handle(event(-100, phase: .changed), canStart: true, spaces: changed)
      XCTAssertFalse(result.consumed); XCTAssertNil(result.translation)
    }
  }

  func testMayBeginAndReversalTrackTheFinalPosition() {
    var swipe = RadiusNativeSpaceSwipe()
    XCTAssertFalse(swipe.handle(event(phase: .mayBegin), canStart: true, spaces: spaces()).consumed)
    XCTAssertEqual(swipe.handle(event(-180, phase: .changed), canStart: true, spaces: spaces()).translation, -180)
    XCTAssertEqual(swipe.handle(event(180, phase: .changed), canStart: true, spaces: spaces()).translation, 0)
    XCTAssertEqual(swipe.handle(event(phase: .ended), canStart: true, spaces: spaces()).translation, 0)
  }

  func testPhysicalHorizontalStartKeepsOwnershipThroughNoiseAndReversal() {
    var swipe = RadiusNativeSpaceSwipe()
    _ = swipe.handle(event(phase: .mayBegin), canStart: true, spaces: spaces())
    XCTAssertEqual(swipe.handle(event(-1), canStart: true, spaces: spaces()).translation, -1)
    // Recorded on a physical trackpad: the old 8-point threshold locked this
    // horizontal start vertically at x=-7/y=8 and ignored the entire reversal.
    let samples: [(CGFloat, CGFloat)] = [
      (-1, 1), (-1, 1), (-1, 1), (-1, 1), (-1, 1), (-1, 1),
      (0, 1), (0, 1), (0, 1), (1, 0), (1, 0), (4, 0), (5, -1),
      (10, -2), (11, -2), (9, -2), (12, -2), (14, -2)
    ]
    var translation: CGFloat = -1
    for (x, y) in samples {
      translation += x
      let result = swipe.handle(event(x, y: y, phase: .changed), canStart: true, spaces: spaces())
      XCTAssertTrue(result.consumed)
      XCTAssertEqual(result.translation, translation)
      XCTAssertFalse(result.ended)
    }
    XCTAssertEqual(swipe.handle(event(phase: .ended), canStart: true, spaces: spaces()).translation, translation)
  }

  func testRealCoreGraphicsTrackpadEventUsesAppKitPhasesAndPixelDeltas() throws {
    let cg = try XCTUnwrap(CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
      wheel1: 0, wheel2: -60, wheel3: 0))
    cg.setIntegerValueField(.scrollWheelEventScrollPhase, value: Int64(NSEvent.Phase.began.rawValue))
    let native = try XCTUnwrap(NSEvent(cgEvent: cg))
    XCTAssertTrue(native.hasPreciseScrollingDeltas)
    XCTAssertEqual(native.phase, .began)
    XCTAssertLessThan(native.scrollingDeltaX, 0)
    var swipe = RadiusNativeSpaceSwipe()
    XCTAssertEqual(swipe.handle(native, canStart: true, spaces: spaces()).translation, native.scrollingDeltaX)
  }

  func testNativeSidebarRoutingDraftSafetyAndGestureHandoffOnIsolatedDisplay() throws {
    guard let id = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) else {
      throw XCTSkip("Run under macos-virtual-display-lab for native gesture routing")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id
    })
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = NSPanel(contentRect: .init(x: screen.frame.minX + 40, y: screen.frame.minY + 40,
      width: 900, height: 700), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    XCTAssertTrue(screen.frame.contains(window.frame))
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds); canvas.addSubview(source)
    let second = NSView(frame: canvas.bounds); canvas.addSubview(second)
    var delivered: [[String: Any]] = []
    var intents: [[String: Any]] { delivered.filter { $0["action"] as? String != "warm-space" } }
    let suite = "RadiusNativeSpaceSwipeTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let store = RadiusNativeSidebarPreferenceStore(defaults: defaults)
    func state(_ active: Int, collapsed: Bool = false, fullscreen: Bool = false) -> RadiusNativeBrowserShellState {
      .init(shellId: "swipe-\(active)", spaces: spaces(active: active), spaceSwipeHaptics: active == 1,
        spaceCreation: .init(profileId: "same-profile", profiles: [.init(id: "same-profile", name: "Default")]),
        spaceLook: .init(appearance: "inherit",
          colors: [.init(hex: active == 1 ? "#FF2200" : "#0022FF", x: 0.3, y: 0.7)],
          glass: true, transparency: 1, grain: 0.1, shiftWithTabs: false, takeSiteColor: false, drawings: "none"),
        sidebarCollapsed: collapsed, sidebarWidth: 260, contentFullscreen: fullscreen)
    }
    let a = RadiusNativeBrowserShellController(sourceView: source, state: state(1),
      intentHandler: { delivered.append($0) }, sidebarPreferenceStore: store)
    let b = RadiusNativeBrowserShellController(sourceView: second, state: state(2),
      intentHandler: { delivered.append($0) }, sidebarPreferenceStore: store)
    var hapticTicks = 0
    a.performSpaceSwipeHaptic = { hapticTicks += 1 }
    b.performSpaceSwipeHaptic = { hapticTicks += 1 }
    XCTAssertTrue(a.attach()); XCTAssertTrue(b.attach())
    defer { a.detach(); b.detach() }
    XCTAssertTrue(b.setSpacePresented(false))
    window.orderFront(nil); canvas.layoutSubtreeIfNeeded()
    func sample(_ x: CGFloat = -60, at point: CGPoint = .init(x: 120, y: 300),
      phase: NSEvent.Phase = .began, momentum: NSEvent.Phase = [], timestamp: TimeInterval = 0) -> Scroll {
      let scroll = event(x, phase: phase, momentum: momentum, timestamp: timestamp)
      scroll.targetWindow = window; scroll.location = canvas.convert(point, to: nil)
      return scroll
    }
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let form = try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeSpaceCreationView }.first)
    let plus = try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeAddSpaceButton }.first)
    let page = sample(at: .init(x: 700, y: 300))
    XCTAssertTrue(a.handleSpaceSwipeEvent(page) === page)
    XCTAssertNotNil(a.handleSpaceSwipeEvent(sample(phase: .changed)), "Don't steal a gesture that began over a webpage")
    let vertical = sample(); vertical.dx = 2; vertical.dy = 60
    XCTAssertTrue(a.handleSpaceSwipeEvent(vertical) === vertical)
    window.orderOut(nil)
    XCTAssertNotNil(a.handleSpaceSwipeEvent(sample()))
    window.orderFront(nil)
    XCTAssertFalse(window.isKeyWindow, "Scroll delivery does not require window activation")
    plus.performClick(nil)
    XCTAssertFalse(form.isHidden)
    form.nameField.stringValue = "Unsaved draft"
    XCTAssertNotNil(a.handleSpaceSwipeEvent(sample()))
    XCTAssertEqual(form.nameField.stringValue, "Unsaved draft")
    XCTAssertFalse(form.isHidden)
    form.cancelButton.performClick(nil)
    XCTAssertTrue(intents.isEmpty)
    let pager = RadiusNativeSpacePageHost.forWindow(window)
    let paints = descendants(canvas).compactMap { $0 as? RadiusNativeSpaceBackdropPresentationView }
    XCTAssertEqual(paints.count, 4, "Both retained windows and floating sidebars participate")
    XCTAssertNil(a.handleSpaceSwipeEvent(sample(-25)))
    XCTAssertTrue(pager.isInteracting)
    let peek = try XCTUnwrap(paints.first?.samples)
    XCTAssertEqual(peek.count, 2)
    XCTAssertTrue(paints.allSatisfy { $0.samples == peek })
    XCTAssertEqual(peek.first { $0.appearance.look?.colors.first?.hex == "#0022FF" }?.weight ?? 0,
      pager.position, accuracy: 0.001)
    XCTAssertEqual(pager.position, 12.5 / pager.surface.bounds.width, accuracy: 0.001)
    XCTAssertNil(a.handleSpaceSwipeEvent(sample(0, phase: .cancelled)))
    // A newly attached virtual display may deliver its first tick late. Wait
    // for completion; the deterministic host tests verify the 80 ms curve.
    let cancelDeadline = Date().addingTimeInterval(1)
    while pager.isAnimating && Date() < cancelDeadline {
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
    }
    XCTAssertEqual(pager.position, 0)
    XCTAssertFalse(pager.isInteracting)
    XCTAssertTrue(intents.isEmpty)
    XCTAssertNil(a.handleSpaceSwipeEvent(sample(-5, timestamp: 0.5)))
    XCTAssertNil(a.handleSpaceSwipeEvent(sample(-35, phase: .changed, timestamp: 0.525)))
    XCTAssertNil(a.handleSpaceSwipeEvent(sample(0, phase: .ended, timestamp: 0.725)))
    XCTAssertTrue(intents.isEmpty, "Pausing after a short movement must remain a peek")
    pager.settle()
    XCTAssertNil(a.handleSpaceSwipeEvent(sample(-5, timestamp: 1)))
    // Exercise the installed local monitor, not just the routing entrypoint.
    NSApplication.shared.sendEvent(sample(-35, phase: .changed, timestamp: 1.025))
    XCTAssertTrue(intents.isEmpty, "Keep the source selected until fingers lift")
    XCTAssertEqual(hapticTicks, 0, "Tracking, peeks and cancellation stay silent")
    // A bright marker on the moving track gives the WindowServer capture an
    // unambiguous position independent of the app's display-link callbacks.
    let track = try XCTUnwrap(pager.surface.track.layer)
    let marker = CALayer()
    marker.frame = CGRect(x: 150, y: 90, width: 24, height: 24)
    marker.backgroundColor = NSColor(srgbRed: 1, green: 0, blue: 1, alpha: 1).cgColor
    marker.zPosition = 10000
    track.addSublayer(marker)
    // Keep a marker visible after the source has moved entirely offscreen.
    let arrivingMarker = CALayer()
    arrivingMarker.frame = CGRect(x: pager.surface.bounds.width + 36, y: 90, width: 24, height: 24)
    arrivingMarker.backgroundColor = marker.backgroundColor
    arrivingMarker.zPosition = marker.zPosition
    track.addSublayer(arrivingMarker)
    defer { marker.removeFromSuperlayer(); arrivingMarker.removeFromSuperlayer() }
    RunLoop.current.run(until: Date().addingTimeInterval(0.04))
    func markerX() throws -> Int? {
      let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".png")
      defer { try? FileManager.default.removeItem(at: file) }
      let capture = Process()
      capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
      capture.arguments = ["-x", "-o", "-l", String(window.windowNumber), file.path]
      try capture.run()
      while capture.isRunning { Thread.sleep(forTimeInterval: 0.01) }
      XCTAssertEqual(capture.terminationStatus, 0)
      let pixels = try XCTUnwrap(NSBitmapImageRep(data: Data(contentsOf: file)))
      for y in stride(from: 0, to: pixels.pixelsHigh, by: 8) {
        for x in stride(from: 0, to: pixels.pixelsWide, by: 4) {
          if let c = pixels.colorAt(x: x, y: y)?.usingColorSpace(.sRGB),
            c.redComponent > 0.75, c.blueComponent > 0.75, c.greenComponent < 0.35 { return x }
        }
      }
      return nil
    }
    let initialMarker = try XCTUnwrap(markerX())
    let releasePosition = pager.position
    let releasePaint = paints[0].samples
    NSApplication.shared.sendEvent(sample(0, phase: .ended, timestamp: 1.03))
    XCTAssertEqual(intents.compactMap { $0["spaceId"] as? String }, ["s2"])
    XCTAssertEqual(hapticTicks, 1, "A committed swipe gives one light tick")
    XCTAssertEqual(delivered.suffix(2).map { $0["action"] as? String }, ["warm-space", "select-space"])
    XCTAssertNotNil(pager.surface.track.layer?.animation(forKey: "radius.space.swipe-landing"), "The render server owns the landing before the switch is acknowledged")
    XCTAssertEqual(intents.last?["action"] as? String, "select-space")
    XCTAssertEqual(intents.last?["shellId"] as? String, "swipe-1")
    // Hold the selection reply on the main thread. The display clock cannot
    // tick in this interval, but Core Animation should already be sliding.
    Thread.sleep(forTimeInterval: 0.09)
    let advancedMarker = try XCTUnwrap(markerX())
    XCTAssertLessThan(advancedMarker, initialMarker - 10,
      "The window server must move the strip before the selection reply")
    XCTAssertTrue(b.presentSpace(from: a, direction: 1))
    XCTAssertTrue(paints.allSatisfy { $0.samples == releasePaint }, "Root handoff preserves the exact blend")
    XCTAssertEqual(pager.position, releasePosition, "Native selection cannot restart the slide")
    XCTAssertNil(b.handleSpaceSwipeEvent(sample(-200, phase: [], momentum: .changed)))
    XCTAssertEqual(intents.count, 1, "A new shell must inherit the already-consumed horizontal tail")
    XCTAssertNotNil(a.handleSpaceSwipeEvent(sample()), "Hidden shells must not issue gestures")
    XCTAssertNil(b.handleSpaceSwipeEvent(sample(320)))
    XCTAssertNil(b.handleSpaceSwipeEvent(sample(0, phase: .ended)))
    XCTAssertEqual(intents.compactMap { $0["spaceId"] as? String }, ["s2", "s1"])
    XCTAssertEqual(hapticTicks, 1, "Momentum and swipes with haptics disabled stay silent")
    a.debugSetReducedMotion(true)
    XCTAssertTrue(a.presentSpace(from: b, direction: -1))
    XCTAssertTrue(paints.allSatisfy { $0.samples.isEmpty && $0.isHidden }, "Reduced Motion settles immediately")
    XCTAssertNil(a.handleSpaceSwipeEvent(sample(200, phase: [], momentum: .ended)))
    XCTAssertEqual(intents.count, 2, "Reduced Motion must keep the same one-Space-per-gesture behavior")
    XCTAssertFalse(window.isKeyWindow)
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }

  func testSmallPhasedScrollsPageTheWholeSpaceWithoutPanningItsTabList() throws {
    guard let id = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) else {
      throw XCTSkip("Run under macos-virtual-display-lab for native gesture routing")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id
    })
    let window = NSPanel(contentRect: .init(x: screen.frame.minX + 40, y: screen.frame.minY + 40,
      width: 900, height: 700), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let canvas = try XCTUnwrap(window.contentView)
    let suite = "WholeSpaceSwipe.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    var delivered: [[String: Any]] = []
    var intents: [[String: Any]] { delivered.filter { $0["action"] as? String != "warm-space" } }
    let shells = (1...2).map { active in
      let controller = RadiusNativeBrowserShellController(sourceView: canvas,
        state: .init(shellId: "swipe-\(active)", spaces: spaces(active: active), activeTabId: active * 100,
          sidebarWidth: 260, tabs: (0..<40).map { .init(tabId: active * 100 + $0,
            title: "Space \(active) tab \($0)", url: "about:blank", active: $0 == 0) }),
        intentHandler: { delivered.append($0) }, sidebarPreferenceStore: .init(defaults: defaults))
      XCTAssertTrue(controller.attach())
      return controller
    }
    defer { shells.reversed().forEach { $0.detach() }; window.close(); defaults.removePersistentDomain(forName: suite) }
    XCTAssertTrue(shells[1].setSpacePresented(false))
    window.orderFront(nil); canvas.layoutSubtreeIfNeeded()
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let scrolls = descendants(canvas).compactMap { $0 as? RadiusNativeShellScrollView }
      .filter { $0.documentView is RadiusNativeShellDocumentView }
    XCTAssertEqual(scrolls.count, 2)
    for scroll in scrolls {
      scroll.documentView?.setFrameSize(.init(width: scroll.contentView.bounds.width + 15, height: 2000))
    }
    var origins: [CGFloat] = []
    let observers = scrolls.map { scroll in
      let recordOrigin: @MainActor @Sendable () -> Void = { origins.append(scroll.contentView.bounds.minX) }
      return NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification,
        object: scroll.contentView, queue: nil) { _ in
          MainActor.assumeIsolated { recordOrigin() }
        }
    }
    defer { observers.forEach(NotificationCenter.default.removeObserver) }
    func send(_ x: Int32, phase: NSEvent.Phase, momentum: NSEvent.Phase = []) throws {
      let native = try sidebarTrackpadEvent(x: x, phase: phase, momentum: momentum, window: window)
      // Synthetic CG scroll events don't retain an AppKit window. Route the
      // same phased deltas using the window-local fixture, then let the real
      // NSScrollView process every event that the recognizer passes through.
      let sample = event(native.scrollingDeltaX, phase: native.phase, momentum: native.momentumPhase)
      sample.targetWindow = window; sample.location = canvas.convert(.init(x: 120, y: 300), to: nil)
      let shell = try XCTUnwrap(shells.first(where: \.isSpacePresented))
      if shell.handleSpaceSwipeEvent(sample) != nil {
        let scroll = try XCTUnwrap(scrolls.first { !$0.isHiddenOrHasHiddenAncestor })
        scroll.scrollWheel(with: native)
      }
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
      XCTAssertTrue(scrolls.allSatisfy { $0.contentView.bounds.minX == 0 })
    }
    for (from, to, delta) in [(0, 1, Int32(-1)), (1, 0, Int32(1))] {
      let count = intents.count
      try send(delta * 4, phase: .began)
      XCTAssertEqual(intents.count, count, "Initial input moves the pager without switching or panning rows")
      try send(delta * 8, phase: .changed)
      try send(delta * 280, phase: .changed)
      XCTAssertEqual(intents.count, count)
      let pager = RadiusNativeSpacePageHost.forWindow(window)
      XCTAssertTrue(pager.isInteracting)
      XCTAssertEqual(abs(pager.position), 146 / pager.surface.bounds.width, accuracy: 0.001)
      try send(0, phase: .ended)
      XCTAssertEqual(intents.count, count + 1)
      XCTAssertEqual(intents.last?["spaceId"] as? String, "s\(to + 1)")
      XCTAssertTrue(shells[to].presentSpace(from: shells[from], direction: to > from ? 1 : -1))
      XCTAssertTrue(pager.isAnimating, "The whole retained space page, not NSClipView, owns the transition")
      try send(delta * 100, phase: [], momentum: .began)
      try send(0, phase: [], momentum: .ended)
      let deadline = Date().addingTimeInterval(1)
      while pager.isAnimating && Date() < deadline {
        RunLoop.current.run(until: Date().addingTimeInterval(0.01))
      }
      XCTAssertFalse(pager.isAnimating)
      XCTAssertTrue(shells[to].isSpacePresented)
      XCTAssertFalse(shells[from].isSpacePresented)
      XCTAssertEqual(intents.count, count + 1, "Momentum cannot scroll rows or select another space")
    }
    XCTAssertTrue(origins.allSatisfy { $0 == 0 }, "No transient sideways tab-list offset: \(origins)")
    XCTAssertFalse(window.isKeyWindow)
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }
}
