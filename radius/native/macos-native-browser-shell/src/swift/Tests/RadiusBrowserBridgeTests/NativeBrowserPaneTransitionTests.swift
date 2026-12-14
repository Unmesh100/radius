import AppKit
import CElectronNativeBrowser
import XCTest
@testable import RadiusBrowserBridge
@testable import RadiusNativeTabs

final class FakePaneTransition {
  var phases: [UInt32] = []
  var sessions: [UInt64] = []
  var frames: [ElectronNativeBrowserPaneTransitionFrameV1] = []
  var finishStatus: UInt32 = 0
  var readyStatus: UInt32 = 0
  var prepareStatus: UInt32 = 0
}
extension FakeBrowser {
  static var transitionAPI: ElectronNativeBrowserAPIv1 {
    var api = viewportAPI
    api.capabilities |= UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_TRANSITION) | UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_RESIZE_HANDOFF)
    api.present_pane_transition = { host, input in
      let fake = FakeBrowser.from(host).paneTransition, value = input!.pointee
      fake.phases.append(value.phase); fake.sessions.append(value.session_id)
      fake.frames = Array(UnsafeBufferPointer(start: value.frames, count: Int(value.count)))
      return value.phase == 3 ? fake.finishStatus : value.phase == 4 ? fake.readyStatus : value.phase == 5 ? fake.prepareStatus : 0
    }
    return api
  }
}

@MainActor final class NativeBrowserPaneTransitionTests: XCTestCase {
  func frame(_ id: Int32, opacity: Double = 1) -> NativeBrowserPaneTransitionFrame {
    .init(pane: .init(tabID: id, frame: .init(x: 10, y: 36, width: 300, height: 400)),
      opacity: opacity, contentSize: .init(width: 300, height: 400))
  }
  func testLeaseRetargetsOneSessionAndWaitsForReceiptWithoutMutatingModel() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.transitionAPI)
    defer { try? client.close() }
    let before = try client.readSnapshot()
    let lease = try NativeBrowserPaneTransition(client: client, frames: [frame(100), frame(101, opacity: 0)], expecting: before)
    try lease.update([frame(100), frame(101, opacity: 0.5)])
    try lease.retarget([frame(100), frame(101), frame(102, opacity: 0)], expecting: before)
    fake.paneTransition.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    XCTAssertFalse(try lease.finish([frame(100), frame(101), frame(102)]))
    XCTAssertTrue(lease.active)
    fake.paneTransition.finishStatus = 0
    XCTAssertTrue(try lease.finish([frame(100), frame(101), frame(102)]))
    lease.cancel()
    XCTAssertEqual(fake.paneTransition.phases, [0, 1, 0, 3, 3])
    XCTAssertEqual(Set(fake.paneTransition.sessions).count, 1)
    XCTAssertEqual(try client.readSnapshot(), before)
    XCTAssertEqual(fake.activations, 0)
  }
  func testInvalidFramesAndDifferentOwnerNeverReachABI() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.transitionAPI)
    let other = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.transitionAPI)
    defer { try? client.close(); try? other.close() }
    for frames in [[], [frame(100), frame(100)], [frame(100, opacity: .nan)], [frame(100, opacity: 2)]] {
      XCTAssertThrowsError(try NativeBrowserPaneTransition(client: client, frames: frames, expecting: client.readSnapshot()))
    }
    XCTAssertThrowsError(try NativeBrowserPaneTransition(client: client, frames: [frame(100)], expecting: other.readSnapshot()))
    XCTAssertTrue(fake.paneTransition.phases.isEmpty)
    let lease = try NativeBrowserPaneTransition(client: client, frames: [frame(100)], expecting: client.readSnapshot())
    XCTAssertThrowsError(try lease.update([frame(101)]))
    XCTAssertThrowsError(try lease.retarget([frame(101)], expecting: client.readSnapshot()))
    XCTAssertThrowsError(try lease.retarget([frame(100), frame(101)], expecting: other.readSnapshot()))
    lease.cancel(); lease.cancel()
    XCTAssertEqual(fake.paneTransition.phases, [0, 2])
  }
  func testCapabilityChecksKeepOlderTablesUsable() {
    var api = FakeBrowser.transitionAPI
    XCTAssertTrue(NativeBrowserClient.hasPaneTransitionAPI(api))
    api.struct_size = UInt32(MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.present_pane_transition)!)
    XCTAssertFalse(NativeBrowserClient.hasPaneTransitionAPI(api))
    api = FakeBrowser.transitionAPI; api.present_pane_transition = nil
    XCTAssertFalse(NativeBrowserClient.hasPaneTransitionAPI(api))
    api = FakeBrowser.paneAPI
    XCTAssertTrue(NativeBrowserClient.hasPaneAPI(api))
    XCTAssertFalse(NativeBrowserClient.hasPaneTransitionAPI(api))
  }
  func testDeinitCancelsRetainedPresentation() throws {
    let fake = FakeBrowser()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.transitionAPI)
    defer { try? client.close() }
    var lease: NativeBrowserPaneTransition? = try NativeBrowserPaneTransition(client: client,
      frames: [frame(100)], expecting: client.readSnapshot())
    XCTAssertNotNil(lease)
    lease = nil
    XCTAssertEqual(fake.paneTransition.phases, [0, 2])
  }

  func testResizePreflightRequiresCapabilityAndDoesNotReleaseTheLease() throws {
    let fake = FakeBrowser()
    var api = FakeBrowser.transitionAPI
    api.capabilities &= ~UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_RESIZE_HANDOFF)
    let oldClient = try NativeBrowserClient(nativeContentView: fake.nativeView, api: api)
    let old = try NativeBrowserPaneTransition(client: oldClient, frames: [frame(100)], expecting: oldClient.readSnapshot())
    XCTAssertThrowsError(try old.prepareFinish([frame(100)]))
    XCTAssertEqual(fake.paneTransition.phases, [0], "Never send an unknown phase to an older fork")
    old.cancel(); try oldClient.close()
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.transitionAPI)
    defer { try? client.close() }
    let lease = try NativeBrowserPaneTransition(client: client, frames: [frame(100)], expecting: client.readSnapshot())
    fake.paneTransition.prepareStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    XCTAssertFalse(try lease.prepareFinish([frame(100)]))
    XCTAssertTrue(lease.active)
    fake.paneTransition.prepareStatus = 0
    XCTAssertTrue(try lease.prepareFinish([frame(100)]))
    XCTAssertTrue(lease.active, "Chrome is not committed yet")
    XCTAssertTrue(try lease.finish([frame(100)]))
    XCTAssertFalse(lease.active)
  }
}

@MainActor final class NativePaneInsertionPresenterTests: XCTestCase {
  final class Clock { var time: TimeInterval = 100; var reduce = false; var visible = true }
  @MainActor final class Fixture {
    let clock = Clock(), fake = FakeBrowser()
    let window: NSWindow, root: NSView, source = NSView()
    let presenter: RadiusNativePaneInsertionPresenter
    var ready = true, preparations = 0
    var presentations: [Bool] = []
    init() throws {
      _ = NSApplication.shared
      window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 600),
        styleMask: .borderless, backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      root = NSView(frame: .init(x: 0, y: 0, width: 1000, height: 600))
      window.contentView = root; root.addSubview(source)
      let fake = self.fake, clock = self.clock
      presenter = .init(root: root, source: source, now: { clock.time }, reducedMotion: { clock.reduce },
        open: { _ in try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.transitionAPI) },
        isPresented: { _ in clock.visible })
      let image = try XCTUnwrap(CGContext(data: nil, width: 1, height: 36, bitsPerComponent: 8,
        bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage())
      presenter.makeChrome = { _, pane in .init(titleImage: image, imageScale: 1, headerHeight: pane.headerHeight,
        cornerRadius: 12, borderWidth: 0, backgroundARGB: 0xff222222, borderARGB: 0) }
      presenter.makeCanvas = { _ in image }
      presenter.canFinish = { [weak self] in self?.ready == true }
      presenter.onPrepareHandoff = { [weak self] in self?.preparations += 1 }
      presenter.onPresentation = { [weak self] in self?.presentations.append($0) }
    }
    func layout(_ count: Int, width: CGFloat = 1000, canvas: Bool = false) -> RadiusNativePaneInsertionLayout {
      .init(bounds: .init(x: 0, y: 0, width: width, height: 600), revision: fake.state.layout_revision,
        panes: Dictionary(uniqueKeysWithValues: (0..<count).map { n in
          let frame = CGRect(x: CGFloat(n) * width / CGFloat(count), y: 0, width: width / CGFloat(count), height: 600)
          return (String(100 + n), .init(tabID: Int32(100 + n), frame: frame,
            viewport: .init(x: frame.minX, y: 36, width: frame.width, height: 564), nativeCanvas: canvas))
        }))
    }
    func configure(_ count: Int, enabled: Bool = true, width: CGFloat = 1000, canvas: Bool = false) {
      fake.state.layout_revision += 1
      presenter.configure(layout(count, width: width, canvas: canvas), enabled: enabled)
    }
    func close() { presenter.cancel(); window.close() }
  }
  func testEightyMillisecondInsertionAndReceiptHandoff() throws {
    let f = try Fixture(); defer { f.close() }
    f.configure(1); f.configure(2)
    XCTAssertTrue(f.presenter.active)
    XCTAssertEqual(f.fake.paneTransition.frames[0].frame.width, 1000)
    XCTAssertEqual(f.fake.paneTransition.frames[1].opacity, 0)
    f.clock.time += 0.04; f.presenter.tick()
    XCTAssertGreaterThan(f.fake.paneTransition.frames[1].opacity, 0)
    XCTAssertLessThan(f.fake.paneTransition.frames[0].frame.width, 1000)
    f.ready = false
    f.clock.time += RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1000
    f.presenter.tick()
    XCTAssertTrue(f.presenter.active)
    XCTAssertEqual(f.preparations, 0)
    XCTAssertEqual(f.fake.paneTransition.frames[0].frame.width, 500)
    f.ready = true; f.fake.paneTransition.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    f.presenter.tick(); f.presenter.tick()
    XCTAssertEqual(f.preparations, 1)
    XCTAssertEqual(f.presentations, [true])
    f.fake.paneTransition.finishStatus = 0; f.presenter.tick()
    XCTAssertEqual(f.presenter.finishedCount, 1)
    XCTAssertEqual(f.presentations, [true, false])
    XCTAssertEqual(f.fake.closed, 1)
    XCTAssertFalse(f.presenter.active)
    XCTAssertFalse(f.window.isVisible)
  }
  func testRetargetHasNoPositionOrOpacityJump() throws {
    let f = try Fixture(); defer { f.close() }
    f.configure(1); f.configure(2)
    f.clock.time += 0.04; f.presenter.tick()
    let before = f.fake.paneTransition.frames
    f.configure(3)
    XCTAssertEqual(f.fake.opened, 1)
    XCTAssertEqual(Set(f.fake.paneTransition.sessions).count, 1)
    XCTAssertEqual(f.fake.paneTransition.frames[0].frame.width, before[0].frame.width)
    XCTAssertEqual(f.fake.paneTransition.frames[1].opacity, before[1].opacity)
    XCTAssertEqual(f.fake.paneTransition.frames[2].opacity, 0)
    f.presenter.cancel()
    XCTAssertEqual(f.fake.paneTransition.phases.filter { $0 == 2 }.count, 1)
  }
  func testSnapshotPreparationDoesNotConsumeVisibleMotionDuration() throws {
    let f = try Fixture(); defer { f.close() }
    let makeChrome = f.presenter.makeChrome
    f.presenter.makeChrome = { [weak f] id, pane in
      guard let f else { return nil }
      f.clock.time += 0.1
      return makeChrome?(id, pane)
    }
    f.configure(1); f.configure(2)
    f.clock.time += 0.04; f.presenter.tick()
    XCTAssertTrue(f.presenter.active)
    XCTAssertGreaterThan(f.fake.paneTransition.frames[0].frame.width, 500)
    XCTAssertLessThan(f.fake.paneTransition.frames[0].frame.width, 1000)
    XCTAssertGreaterThan(f.fake.paneTransition.frames[1].opacity, 0)
    XCTAssertLessThan(f.fake.paneTransition.frames[1].opacity, 1)
    f.clock.time += 0.041; f.presenter.tick()
    XCTAssertEqual(f.presenter.finishedCount, 1)
  }
  func testInitialPresentationReceiptStartsTheVisibleClockAndHasABound() throws {
    let f = try Fixture(); defer { f.close() }
    f.fake.paneTransition.readyStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    f.configure(1); f.configure(2)
    f.clock.time += 0.5; f.presenter.tick()
    XCTAssertTrue(f.presenter.active)
    XCTAssertEqual(f.fake.paneTransition.frames[0].frame.width, 1000)
    XCTAssertEqual(f.fake.paneTransition.frames[1].opacity, 0)
    f.fake.paneTransition.readyStatus = 0; f.presenter.tick()
    f.clock.time += 0.04; f.presenter.tick()
    XCTAssertGreaterThan(f.fake.paneTransition.frames[0].frame.width, 500)
    XCTAssertLessThan(f.fake.paneTransition.frames[1].opacity, 1)
    f.clock.time += 0.041; f.presenter.tick()
    XCTAssertEqual(f.presenter.finishedCount, 1)
    f.fake.paneTransition.readyStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    f.configure(3); f.clock.time += 3; f.presenter.tick()
    XCTAssertFalse(f.presenter.active)
    XCTAssertEqual(f.presenter.lastFailure, "initial presentation timeout")
  }
  func testFinalViewportPreservesFocusInsetsAndRoundsSharedEdges() throws {
    let f = try Fixture(); defer { f.close() }
    func configure(_ count: Int) -> RadiusNativePaneInsertionLayout {
      f.fake.state.layout_revision += 1
      let base = f.layout(count, width: 1001)
      let layout = RadiusNativePaneInsertionLayout(bounds: base.bounds, revision: base.revision,
        panes: base.panes.mapValues { pane in
          .init(tabID: pane.tabID, frame: pane.frame,
            viewport: .init(x: pane.viewport.minX + 1, y: pane.viewport.minY,
              width: pane.viewport.width - 2, height: pane.viewport.height - 1))
        })
      f.presenter.configure(layout, enabled: true)
      return layout
    }
    _ = configure(1)
    let target = configure(2)
    f.fake.paneTransition.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    f.clock.time += 0.1; f.presenter.tick()
    for value in f.fake.paneTransition.frames {
      let pane = try XCTUnwrap(target.panes[String(value.frame.web_contents_id)])
      XCTAssertEqual(value.frame.x, pane.viewport.minX)
      XCTAssertEqual(value.frame.y, pane.viewport.minY)
      XCTAssertEqual(value.frame.width, pane.viewport.width)
      XCTAssertEqual(value.frame.height, pane.viewport.height)
      XCTAssertEqual(value.content_width, pane.viewport.maxX.rounded() - pane.viewport.minX.rounded())
      XCTAssertEqual(value.content_height, pane.viewport.maxY.rounded() - pane.viewport.minY.rounded())
    }
    XCTAssertEqual(f.fake.paneTransition.frames[1].content_width, 498)
  }
  func testDisabledReducedMotionRemovalResizeAndHiddenLayoutsDoNotAnimate() throws {
    let f = try Fixture(); defer { f.close() }
    f.configure(1); f.configure(2, enabled: false)
    XCTAssertEqual(f.fake.opened, 0)
    f.clock.reduce = true; f.configure(3)
    XCTAssertEqual(f.fake.opened, 0)
    f.clock.reduce = false; f.configure(2); f.configure(3, width: 900)
    XCTAssertEqual(f.fake.opened, 0)
    f.presenter.configure(nil, enabled: true); f.configure(3)
    XCTAssertEqual(f.fake.opened, 0)
    f.configure(4); XCTAssertTrue(f.presenter.active)
    f.clock.reduce = true; f.presenter.tick()
    XCTAssertFalse(f.presenter.active)
    XCTAssertEqual(f.fake.closed, 1)
  }
  func testSettingChangeCancelsImmediatelyAndNativeCanvasesAreRetained() throws {
    let f = try Fixture(); defer { f.close() }
    f.configure(1, canvas: true); f.configure(2, canvas: true)
    XCTAssertTrue(f.fake.paneTransition.frames.allSatisfy { $0.native_content_image != nil })
    f.presenter.configure(f.layout(2, canvas: true), enabled: false)
    XCTAssertFalse(f.presenter.active)
    XCTAssertEqual(f.presentations, [true, false])
    XCTAssertEqual(f.presenter.failureCount, 0)
  }
  func testReadinessTimeoutRestoresChromeAndReleasesLease() throws {
    let f = try Fixture(); defer { f.close() }
    f.ready = false; f.configure(1); f.configure(2)
    f.clock.time += 0.1; f.presenter.tick()
    f.clock.time += 3; f.presenter.tick()
    XCTAssertFalse(f.presenter.active)
    XCTAssertEqual(f.presenter.failureCount, 1)
    XCTAssertEqual(f.presentations, [true, false])
  }
  func testHiddenWindowSkipsAcquisitionAndHidingDuringHandoffCleansUp() throws {
    let f = try Fixture(); defer { f.close() }
    f.clock.visible = false; f.configure(1); f.configure(2)
    XCTAssertEqual(f.fake.opened, 0)
    f.clock.visible = true; f.configure(3); f.ready = false
    f.clock.time += 0.1; f.presenter.tick()
    XCTAssertTrue(f.presenter.active)
    f.clock.visible = false; f.presenter.tick()
    XCTAssertFalse(f.presenter.active)
    XCTAssertEqual(f.fake.closed, 1)
    XCTAssertEqual(f.presentations, [true, false])
  }
}
