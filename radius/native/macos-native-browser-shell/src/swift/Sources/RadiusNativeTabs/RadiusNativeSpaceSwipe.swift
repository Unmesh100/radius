import AppKit

/// Opt-in routing diagnostics; contains gesture geometry, never page content.
enum RadiusNativeSpaceSwipeTrace {
  static let enabled = ProcessInfo.processInfo.environment["RADIUS_SPACE_SWIPE_TRACE"] == "1"
  static func record(_ values: @autoclosure () -> [String: Any]) {
    guard enabled, let data = try? JSONSerialization.data(withJSONObject: values(), options: [.sortedKeys]),
      let line = String(data: data, encoding: .utf8) else { return }
    NSLog("[space-swipe] %@", line)
  }
}

/// Two-finger trackpad scrolling is a phased scrollWheel stream, not AppKit's
/// discrete (typically three-finger) swipe event. Track the strip directly,
/// select on release, and consume momentum without using an input timer.
struct RadiusNativeSpaceSwipe {
  struct Result {
    var consumed = false
    var translation: CGFloat?
    var ended = false
    var velocity: CGFloat = 0
  }

  static let follow: CGFloat = 0.5
  private static let movingVelocity: CGFloat = 5
  private static let velocityWindow: TimeInterval = 0.06

  private enum Axis { case undecided, horizontal, vertical }
  private var axis = Axis.undecided
  private var tracking = false
  private var x: CGFloat = 0
  private var spaceIds: [String] = []
  private var sourceId: String?
  private var velocitySamples: [(timestamp: TimeInterval, position: CGFloat)] = []
  private var lastVelocityTimestamp: TimeInterval?
  private var lastMovementDirection: CGFloat = 0

  /// Release chooses the nearest page, with a decisive flick committing a
  /// shorter drag. Velocity never changes the strip while fingers are down.
  static func destination(translation: CGFloat, width: CGFloat, spaces: [RadiusNativeSpace],
    velocity: CGFloat = 0) -> String? {
    guard width.isFinite, width > 0, translation.isFinite, translation != 0,
      let index = spaces.firstIndex(where: \.active) else { return nil }
    if velocity.isFinite, abs(velocity) >= movingVelocity {
      // A fast reversal heads back toward the source, not across it to a
      // different Space while the strip remains on the original side.
      guard velocity.sign == translation.sign else { return nil }
    } else if abs(translation) <= width / 2 { return nil }
    let target = index + (translation < 0 ? 1 : -1)
    return spaces.indices.contains(target) ? spaces[target].id : nil
  }

  mutating func reset() { self = Self() }

  private mutating func sampleVelocity(delta: CGFloat, timestamp: TimeInterval) -> CGFloat {
    guard timestamp.isFinite, timestamp >= 0,
      lastVelocityTimestamp.map({ timestamp > $0 }) ?? true else {
      velocitySamples = []; lastVelocityTimestamp = nil; lastMovementDirection = 0
      return 0
    }
    let previousTimestamp = lastVelocityTimestamp
    lastVelocityTimestamp = timestamp
    if delta != 0 {
      let direction: CGFloat = delta > 0 ? 1 : -1
      if lastMovementDirection != 0, direction != lastMovementDirection {
        velocitySamples = []
        if let previousTimestamp, timestamp - previousTimestamp <= Self.velocityWindow {
          velocitySamples.append((previousTimestamp, x - delta))
        }
      }
      lastMovementDirection = direction
    }
    velocitySamples.append((timestamp, x))
    let oldest = timestamp - Self.velocityWindow
    while velocitySamples.count > 32 || velocitySamples.first.map({ $0.timestamp < oldest }) == true {
      velocitySamples.removeFirst()
    }
    guard let first = velocitySamples.first, timestamp > first.timestamp else { return 0 }
    let velocity = (x - first.position) / (timestamp - first.timestamp)
    return velocity.isFinite ? velocity : 0
  }

  mutating func handle(_ event: NSEvent, canStart: Bool, spaces: [RadiusNativeSpace],
    allowsSpaceCreation: Bool = false) -> Result {
    guard event.type == .scrollWheel else { return Result() }
    guard event.hasPreciseScrollingDeltas,
      event.modifierFlags.intersection([.command, .control, .option, .shift]).isEmpty,
      event.scrollingDeltaX.isFinite, event.scrollingDeltaY.isFinite else {
      reset(); return Result()
    }
    if !event.momentumPhase.isEmpty {
      let consumed = axis == .horizontal
      if event.momentumPhase.contains(.ended) || event.momentumPhase.contains(.cancelled) { reset() }
      return Result(consumed: consumed)
    }
    guard !event.phase.isEmpty else { reset(); return Result() }
    if event.phase.contains(.began) || event.phase.contains(.mayBegin) {
      reset()
      guard canStart, spaces.count > 1 || allowsSpaceCreation,
        let active = spaces.first(where: \.active) else { return Result() }
      tracking = true
      spaceIds = spaces.map(\.id)
      sourceId = active.id
    }
    guard tracking else { return Result() }
    if event.phase.contains(.cancelled) {
      let consumed = axis == .horizontal
      reset(); return Result(consumed: consumed, ended: true)
    }
    // A click/shortcut, deletion, or reorder during recognition must not send
    // the gesture to a different destination than the one it started on.
    if spaces.first(where: \.active)?.id != sourceId || spaces.map(\.id) != spaceIds {
      reset(); return Result()
    }
    x += event.scrollingDeltaX
    if axis == .undecided, event.scrollingDeltaX != 0 || event.scrollingDeltaY != 0 {
      // AppKit has already identified a phased gesture. Own its initial axis
      // immediately, as a native pager does. Summing absolute Y noise behind
      // an extra distance threshold can turn a horizontal start into a
      // permanent vertical lock before the user's intended motion develops.
      axis = abs(event.scrollingDeltaX) >= abs(event.scrollingDeltaY) ? .horizontal : .vertical
    }
    // A zero-delta began/mayBegin provides the baseline for the first moving
    // sample even though its axis has not been chosen yet.
    let velocity = sampleVelocity(delta: event.scrollingDeltaX, timestamp: event.timestamp)
    var result = Result(consumed: axis == .horizontal)
    if axis == .horizontal {
      result.translation = x
      // A zero-delta release ages the recent samples. It preserves a fresh
      // flick but expires motion before a stationary hold without a timer.
      result.velocity = velocity
    }
    if event.phase.contains(.ended) {
      tracking = false
      result.ended = true
      // Keep horizontal ownership for the following momentum sequence.
    }
    return result
  }
}
