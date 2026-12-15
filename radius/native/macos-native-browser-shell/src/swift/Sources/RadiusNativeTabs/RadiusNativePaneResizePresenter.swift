import AppKit
import RadiusBrowserBridge

/// Insertion changes existing pages' viewport sizes before Blink can repaint.
/// Keep those cards at their *old* geometry until their new-size Viz surfaces
/// are ready. Incoming pages are deliberately not part of this fence: their
/// network/first-paint readiness belongs to the ordinary loading presenter.
struct RadiusNativePaneResizePlan {
  let before: RadiusNativePaneInsertionLayout
  let after: RadiusNativePaneInsertionLayout
  var retainedIDs: Set<Int32> { Set(before.panes.values.map(\.tabID)) }

  init?(before: RadiusNativePaneInsertionLayout?, after: RadiusNativePaneInsertionLayout) {
    guard let before, after.inserts(into: before),
      before.panes.values.allSatisfy({ !$0.nativeCanvas }),
      before.panes.contains(where: { after.panes[$0.key]?.viewport.size != $0.value.viewport.size })
    else { return nil }
    self.before = before
    self.after = after
  }
}

@MainActor protocol RadiusNativePaneResizeLease: AnyObject {
  func retarget(_ frames: [NativeBrowserPaneTransitionFrame], revision: UInt64) throws
  func prepareFinish(_ frames: [NativeBrowserPaneTransitionFrame]) throws -> Bool
  func finish(_ frames: [NativeBrowserPaneTransitionFrame]) throws -> Bool
  func cancel()
}

@MainActor final class RadiusNativePaneResizeNativeLease: RadiusNativePaneResizeLease {
  private let client: NativeBrowserClient
  private let lease: NativeBrowserPaneTransition
  init(client: NativeBrowserClient, frames: [NativeBrowserPaneTransitionFrame], revision: UInt64) throws {
    self.client = client
    let snapshot = try client.readSnapshot()
    guard snapshot.layoutRevision == revision else { throw NativeBrowserClientError.invalidABI }
    lease = try NativeBrowserPaneTransition(client: client, frames: frames, expecting: snapshot)
  }
  func retarget(_ frames: [NativeBrowserPaneTransitionFrame], revision: UInt64) throws {
    let snapshot = try client.readSnapshot()
    guard snapshot.layoutRevision == revision else { throw NativeBrowserClientError.invalidABI }
    try lease.retarget(frames, expecting: snapshot)
  }
  func finish(_ frames: [NativeBrowserPaneTransitionFrame]) throws -> Bool { try lease.finish(frames) }
  func prepareFinish(_ frames: [NativeBrowserPaneTransitionFrame]) throws -> Bool { try lease.prepareFinish(frames) }
  func cancel() { lease.cancel() }
}

/// This is a frame fence, not an animation. In particular it also runs with
/// Reduced Motion, does not interpolate old pixels into new bounds, and never
/// releases merely because an assumed "fast enough" render timeout elapsed.
@MainActor final class RadiusNativePaneResizePresenter {
  typealias Layout = RadiusNativePaneInsertionLayout
  typealias Acquire = @MainActor (NSView, [NativeBrowserPaneTransitionFrame], UInt64) throws -> RadiusNativePaneResizeLease
  private weak var root: NSView?
  private weak var source: NSView?
  private let acquire: Acquire
  private let isPresented: @MainActor (NSView) -> Bool
  private var previous: Layout?
  private var retainedLayout: Layout?
  private var target: Layout?
  private var lease: RadiusNativePaneResizeLease?
  private var destination: [NativeBrowserPaneTransitionFrame] = []
  private var chrome: [String: NativeBrowserPaneChrome] = [:]
  private var timer: Timer?
  private var inputMonitor: Any?
  private var configuring = false
  private var handingOff = false
  private(set) var retainedIDs: Set<Int32> = []
  private(set) var startedCount = 0
  private(set) var finishedCount = 0
  private(set) var lastFailure: String?
  var active: Bool { lease != nil }
  var makeChrome: ((Layout.Pane) -> NativeBrowserPaneChrome?)?
  var geometryAccepted: (() -> Bool)?
  var geometryRejected: (() -> Bool)?
  var onPrepareHandoff: (() -> Void)?
  var onPresentation: ((Bool) -> Void)?
  var performanceTrace: RadiusNativePerformanceTrace?
  private var waitStartedAt: UInt64?

  init(root: NSView, source: NSView, acquire: Acquire? = nil,
    isPresented: @escaping @MainActor (NSView) -> Bool = { $0.window?.isVisible == true && !$0.isHiddenOrHasHiddenAncestor }) {
    self.root = root; self.source = source; self.isPresented = isPresented
    self.acquire = acquire ?? { source, frames, revision in
      let client = try NativeBrowserClient(nativeContentView: Unmanaged.passUnretained(source).toOpaque())
      return try RadiusNativePaneResizeNativeLease(client: client, frames: frames, revision: revision)
    }
  }

  deinit {
    MainActor.assumeIsolated {
      timer?.invalidate()
      if let inputMonitor { NSEvent.removeMonitor(inputMonitor) }
      lease?.cancel()
    }
  }

  func configure(_ next: Layout?, enabled: Bool) {
    guard !configuring else { return }
    configuring = true
    defer { configuring = false }
    let before = previous
    previous = next
    guard enabled, let next, let root, isPresented(root), let source else { cancel(); return }
    if target == next { return }
    // Retarget the ORIGINAL retained cards, never recapture half-resized pages.
    // The fork generation fence revokes callbacks from the superseded pose.
    guard let plan = RadiusNativePaneResizePlan(before: retainedLayout ?? before, after: next) else {
      if active { cancel() }
      return
    }
    do {
      let startedAt = performanceTrace?.beginSpan()
      defer { performanceTrace?.finishSpan(.paneResizeAcquire, startedAt: startedAt, nativeRevision: nil, nativeLayoutRevision: Int(next.revision)) }
      var retained: [NativeBrowserPaneTransitionFrame] = []
      var destination: [NativeBrowserPaneTransitionFrame] = []
      for key in plan.before.panes.keys.sorted() {
        guard let old = plan.before.panes[key], let new = plan.after.panes[key],
          let appearance = chrome[key] ?? makeChrome?(old) else { cancel(); return }
        chrome[key] = appearance
        retained.append(.init(pane: .init(tabID: old.tabID, frame: old.viewport, chrome: appearance),
          opacity: 1, contentSize: new.nativeViewportSize))
        destination.append(.init(pane: .init(tabID: new.tabID, frame: new.viewport),
          opacity: 1, contentSize: new.nativeViewportSize))
      }
      if let lease { try lease.retarget(retained, revision: next.revision) }
      else { lease = try acquire(source, retained, next.revision) }
      retainedLayout = plan.before
      target = next; retainedIDs = plan.retainedIDs; self.destination = destination
      handingOff = false; startedCount += 1
      if waitStartedAt == nil { waitStartedAt = performanceTrace?.beginSpan() }
      trace("begin revision=\(next.revision) panes=\(retainedIDs.sorted())")
      onPresentation?(true)
      // No JS/main-renderer round trip: the lease tests actual activated child
      // surfaces and successful parent presentation on the native UI thread.
      timer?.invalidate()
      let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated { self?.tick() }
      }
      self.timer = timer
      RunLoop.main.add(timer, forMode: .common)
      // Retained pixels are not input targets. Do not let a click/scroll on an
      // old card reach a different page/coordinate in the already resized view.
      if let inputMonitor { NSEvent.removeMonitor(inputMonitor) }
      inputMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel]) { [weak self] event in
        guard let self, self.active, let root = self.root, event.window === root.window else { return event }
        let point = root.convert(event.locationInWindow, from: nil)
        return plan.before.panes.values.contains(where: { $0.frame.contains(point) }) ? nil : event
      }
    } catch { lastFailure = String(describing: error); trace("acquire failed: \(error)"); cancel() }
  }

  func tick() {
    guard let lease else { return }
    guard let root, isPresented(root) else { cancel(); return }
    // A terminal failure is not a slow frame. Unchanged rejected geometry
    // will never receive another receipt; release its input/presentation lease.
    if geometryRejected?() == true {
      lastFailure = "Native pane geometry rejected"
      cancel()
      return
    }
    guard geometryAccepted?() == true else { return }
    do {
      if !handingOff {
        let start = performanceTrace?.beginSpan()
        let ready: Bool
        do {
          defer { performanceTrace?.finishSpan(.paneResizePrepare, startedAt: start, nativeRevision: nil, nativeLayoutRevision: target.map { Int($0.revision) }) }
          ready = try lease.prepareFinish(destination)
        }
        guard ready else { return }
        handingOff = true
        // Both the resized children and their parent compositor frame are
        // ready. Commit native chrome and remove retained cards together.
        // A still-loading incoming page is not a veto.
        onPrepareHandoff?()
        guard self.lease === lease else { return }
      }
      let start = performanceTrace?.beginSpan()
      let finished: Bool
      do {
        defer { performanceTrace?.finishSpan(.paneResizeRelease, startedAt: start, nativeRevision: nil, nativeLayoutRevision: target.map { Int($0.revision) }) }
        finished = try lease.finish(destination)
      }
      if finished {
        finishedCount += 1; trace("presented revision=\(target?.revision ?? 0)")
        cancel(settled: target)
      }
    } catch { lastFailure = String(describing: error); trace("handoff failed: \(error)"); cancel() }
  }

  func cancel(settled: Layout? = nil) {
    let wasActive = active
    if settled != nil {
      performanceTrace?.finishSpan(.paneResizeWait, startedAt: waitStartedAt, nativeRevision: nil, nativeLayoutRevision: target.map { Int($0.revision) })
    }
    waitStartedAt = nil
    timer?.invalidate(); timer = nil
    if let inputMonitor { NSEvent.removeMonitor(inputMonitor); self.inputMonitor = nil }
    lease?.cancel(); lease = nil
    previous = settled; retainedLayout = nil; chrome = [:]
    target = nil; destination = []; retainedIDs = []; handingOff = false
    if wasActive { onPresentation?(false) }
  }

  private func trace(_ message: String) {
    if ProcessInfo.processInfo.environment["RADIUS_NATIVE_SHELL_TRACE"] == "1" {
      print("[pane-resize] \(message)")
    }
  }
}
