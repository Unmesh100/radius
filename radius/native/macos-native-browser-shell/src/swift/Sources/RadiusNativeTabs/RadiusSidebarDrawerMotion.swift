import AppKit
import Motion
import QuartzCore

/// One display-clock owner for the entire drawer. Opening has a small spring
/// overshoot; dismissal remains opaque and eases fully offscreen before cleanup.
@MainActor
final class RadiusSidebarDrawerMotion {
  private weak var view: NSView?
  private let clock: RadiusRowAnimationClock
  private let spring: SpringAnimation<Double>
  private let ease: BasicAnimation<Double>
  private var fromFrame: CGRect
  private var target: CGRect
  private var presentationTarget: CGRect
  private var elapsed: Double = 0
  private var duration: Double = 0
  private var revealing = false
  private var pinningHorizontalSlope: CGFloat?
  private var completion: (() -> Void)?

  init(view: NSView, clock: RadiusRowAnimationClock) {
    self.view = view; self.clock = clock
    fromFrame = view.frame; target = view.frame; presentationTarget = view.frame
    spring = SpringAnimation(initialValue: 0, environment: view)
    spring.configure(response: RadiusNativeMotionConfiguration.sidebarSpringResponse,
      dampingRatio: RadiusNativeMotionConfiguration.sidebarSpringDampingRatio)
    spring.resolvingEpsilon = 0.000000001
    ease = BasicAnimation(easingFunction: EasingFunction(
      bezier: Bezier<Double>(x1: 0.25, y1: 0.1, x2: 0.25, y2: 1)), environment: view)
    ease.resolvingEpsilon = 0.000000001
    spring.onValueChanged(disableActions: true) { [weak self] in self?.present($0) }
    ease.onValueChanged(disableActions: true) { [weak self] in self?.present($0) }
  }

  func owns(_ view: NSView) -> Bool { self.view === view }
  var isAnimating: Bool { clock.contains(self) }

  func retarget(to frame: CGRect, animated: Bool, preserveActiveAnimation: Bool,
    configuration: RadiusNativeMotionConfiguration, completion: (() -> Void)?) {
    guard let view else { return }
    self.completion = completion
    if preserveActiveAnimation && !configuration.reducedMotion && view.window != nil,
      isAnimating && target == frame { return }
    let current = view.frame
    let pinningPeek = target.minY > frame.minY && current.intersects(view.superview?.bounds ?? .zero)
    let revealVelocity = pinningPeek && revealing && isAnimating
      ? (presentationTarget.minX - fromFrame.minX) * CGFloat(spring.velocity) : nil
    // start replaces this owner on the existing display link when retargeting.
    pinningHorizontalSlope = nil
    target = frame
    guard animated && !configuration.reducedMotion && view.window != nil && current != frame else {
      finish(); return
    }
    fromFrame = current
    presentationTarget = frame
    // Collapsing selects the inset floating layout immediately, but its top
    // inset must not pull the departing tabs down. Install that geometry only
    // after the drawer is offscreen. Keep the width stable too: interpolating
    // the floating gutter would resize every retained page on every tick.
    // A reveal adopts its destination geometry before entering.
    let rightEdge = view.superview?.bounds.maxX ?? .infinity
    let dismissingRight = frame.minX >= rightEdge
    let dismissing = frame.maxX <= 0 || dismissingRight
    if dismissing {
      presentationTarget.origin.x = dismissingRight ? rightEdge : -current.width
      presentationTarget.origin.y = current.minY
      presentationTarget.size = current.size
    } else if current.maxX <= 0 || current.minX >= rightEdge {
      fromFrame.origin.y = frame.minY
      fromFrame.size = frame.size
    }
    // Pin/unpin changes only the card's inset. Reserve the bounce for a reveal
    // from offscreen; reversals start at the actual frame without extra travel.
    revealing = !dismissing && !pinningPeek && (current.minX < 0 || current.maxX > rightEdge)
    elapsed = 0
    if revealing {
      duration = RadiusNativeMotionConfiguration.sidebarRevealDurationMilliseconds / 1_000
    } else if dismissing {
      duration = RadiusNativeMotionConfiguration.sidebarDismissDurationMilliseconds / 1_000
    } else {
      duration = configuration.fastDurationMilliseconds / 1_000
    }
    if let revealVelocity, frame.minX != current.minX {
      // Match the reveal velocity at handoff. Limiting the normalized tangent
      // to [0, 3] keeps the cubic monotone even when pinning during overshoot.
      pinningHorizontalSlope = min(3, max(0, revealVelocity * duration / (frame.minX - current.minX)))
    }
    spring.updateValue(to: 0); spring.velocity = 0; spring.toValue = 1
    ease.fromValue = 0; ease.toValue = 1; ease.duration = duration; ease.reset()
    guard clock.start(self, view: view, tick: { [weak self] delta in
      guard let self else { return }
      self.elapsed += delta
      if self.elapsed + 0.000000001 >= self.duration { self.finish(); return }
      if self.revealing { self.spring.tick(frame: AnimationFrame(delta)) }
      else { self.ease.tick(frame: AnimationFrame(delta)) }
    }) else { finish(); return }
  }

  private func present(_ value: Double) {
    let t = CGFloat(value)
    var horizontalProgress = t
    if let slope = pinningHorizontalSlope {
      let u = CGFloat(elapsed / duration)
      let remaining = 1 - u
      horizontalProgress = u * u * (3 - 2 * u) + slope * u * remaining * remaining
    }
    view?.frame = CGRect(
      x: fromFrame.minX + (presentationTarget.minX - fromFrame.minX) * horizontalProgress,
      y: fromFrame.minY + (presentationTarget.minY - fromFrame.minY) * t,
      width: fromFrame.width + (presentationTarget.width - fromFrame.width) * t,
      height: fromFrame.height + (presentationTarget.height - fromFrame.height) * t)
  }

  private func finish() {
    clock.stop(self)
    CATransaction.begin(); CATransaction.setDisableActions(true)
    view?.frame = target
    CATransaction.commit()
    let callback = completion; completion = nil; callback?()
  }

  func stop(at frame: CGRect? = nil) {
    clock.stop(self); completion = nil
    if let frame { target = frame; view?.frame = frame }
  }
}
