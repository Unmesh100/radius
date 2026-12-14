import AppKit
import CElectronNativeBrowser
import XCTest
@testable import RadiusBrowserBridge
@testable import RadiusNativeTabs

@MainActor final class NativePaneResizePresenterTests: XCTestCase {
  @MainActor final class Fixture {
    let fake = FakeBrowser()
    let root = NSView(), source = NSView()
    var visible = true, geometryAccepted = false
    var geometryRejected = false
    var preparations = 0, presentations: [Bool] = []
    var presenter: RadiusNativePaneResizePresenter!
    init() throws {
      let fake = self.fake
      presenter = .init(root: root, source: source, acquire: { _, frames, revision in
        let client = try NativeBrowserClient(nativeContentView: fake.nativeView, api: FakeBrowser.transitionAPI)
        return try RadiusNativePaneResizeNativeLease(client: client, frames: frames, revision: revision)
      }, isPresented: { [weak self] _ in self?.visible == true })
      let image = try XCTUnwrap(CGContext(data: nil, width: 1, height: 36, bitsPerComponent: 8,
        bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage())
      presenter.makeChrome = { pane in .init(titleImage: image, imageScale: 1,
        headerHeight: pane.headerHeight, cornerRadius: 12, borderWidth: 0,
        backgroundARGB: 0xff222222, borderARGB: 0) }
      presenter.geometryAccepted = { [weak self] in self?.geometryAccepted == true }
      presenter.geometryRejected = { [weak self] in self?.geometryRejected == true }
      presenter.onPrepareHandoff = { [weak self] in self?.preparations += 1 }
      presenter.onPresentation = { [weak self] in self?.presentations.append($0) }
    }
    func layout(_ count: Int, width: CGFloat = 1001, vertical: Bool = false,
      canvas: Bool = false) -> RadiusNativePaneInsertionLayout {
      .init(bounds: .init(x: 0, y: 0, width: width, height: 601), revision: fake.state.layout_revision,
        panes: Dictionary(uniqueKeysWithValues: (0..<count).map { n in
          let frame = vertical
            ? CGRect(x: 0, y: CGFloat(n) * 601 / CGFloat(count), width: width, height: 601 / CGFloat(count))
            : CGRect(x: CGFloat(n) * width / CGFloat(count), y: 0, width: width / CGFloat(count), height: 601)
          return (String(100 + n), .init(tabID: Int32(100 + n), frame: frame,
            viewport: .init(x: frame.minX + 1, y: frame.minY + 36,
              width: frame.width - 2, height: frame.height - 37), nativeCanvas: canvas))
        }))
    }
    @discardableResult func configure(_ count: Int, width: CGFloat = 1001,
      vertical: Bool = false, canvas: Bool = false, enabled: Bool = true) -> RadiusNativePaneInsertionLayout {
      fake.state.layout_revision += 1
      let next = layout(count, width: width, vertical: vertical, canvas: canvas)
      presenter.configure(next, enabled: enabled)
      return next
    }
  }

  func testRetainsExactOldCardsThenWaitsForOnlyExistingNewSizeSurfaces() throws {
    for vertical in [false, true] {
      let f = try Fixture(); defer { f.presenter.cancel() }
      let before = f.configure(2, vertical: vertical)
      let after = f.configure(3, vertical: vertical)
      XCTAssertTrue(f.presenter.active)
      XCTAssertEqual(f.presenter.retainedIDs, [100, 101])
      XCTAssertEqual(f.fake.paneTransition.frames.count, 2, "The new loading page must not gate the resize")
      for value in f.fake.paneTransition.frames {
        let old = try XCTUnwrap(before.panes[String(value.frame.web_contents_id)])
        let new = try XCTUnwrap(after.panes[String(value.frame.web_contents_id)])
        XCTAssertEqual(value.frame.x, old.viewport.minX)
        XCTAssertEqual(value.frame.y, old.viewport.minY)
        XCTAssertEqual(value.frame.width, old.viewport.width)
        XCTAssertEqual(value.frame.height, old.viewport.height)
        XCTAssertEqual(value.content_width, new.nativeViewportSize.width)
        XCTAssertEqual(value.content_height, new.nativeViewportSize.height)
      }
      f.presenter.tick()
      XCTAssertEqual(f.fake.paneTransition.phases, [0], "Geometry must be accepted first")
      f.geometryAccepted = true
      f.fake.paneTransition.prepareStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
      f.fake.paneTransition.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
      for _ in 0..<1000 { f.presenter.tick() }
      XCTAssertTrue(f.presenter.active, "A slow renderer is not permission to expose stale-sized pixels")
      XCTAssertEqual(f.preparations, 0, "Old native gutters remain until exact child AND parent frames are ready")
      XCTAssertFalse(f.fake.paneTransition.phases.contains(1), "Never stretch/clip an old frame toward the destination")
      f.fake.paneTransition.prepareStatus = 0
      f.presenter.tick()
      XCTAssertEqual(f.preparations, 1)
      for value in f.fake.paneTransition.frames {
        let pane = try XCTUnwrap(after.panes[String(value.frame.web_contents_id)])
        XCTAssertEqual(value.frame.width, pane.viewport.width)
        XCTAssertEqual(value.frame.height, pane.viewport.height)
      }
      f.fake.paneTransition.finishStatus = 0; f.presenter.tick()
      XCTAssertFalse(f.presenter.active)
      XCTAssertEqual(f.presenter.finishedCount, 1)
      XCTAssertEqual(f.presentations, [true, false])
      XCTAssertEqual(f.fake.closed, 1)
    }
  }

  func testSupersededResizeCannotReleaseOrRecaptureAnUnpaintedPose() throws {
    let f = try Fixture(); defer { f.presenter.cancel() }
    let original = f.configure(2); let pending = f.configure(3)
    f.presenter.configure(pending, enabled: true)
    XCTAssertEqual(f.fake.opened, 1, "Unchanged projections preserve the same lease")
    f.configure(4)
    XCTAssertTrue(f.presenter.active)
    XCTAssertEqual(f.fake.paneTransition.phases, [0, 0])
    XCTAssertEqual(f.fake.opened, 1)
    for frame in f.fake.paneTransition.frames {
      let pane = try XCTUnwrap(original.panes[String(frame.frame.web_contents_id)])
      XCTAssertEqual(frame.frame.width, Double(pane.viewport.width))
    }
    f.geometryAccepted = true
    f.fake.paneTransition.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
    f.presenter.tick()
    XCTAssertEqual(f.fake.paneTransition.phases, [0, 0, 5, 3])
    f.presenter.configure(nil, enabled: true)
    XCTAssertEqual(f.fake.paneTransition.phases, [0, 0, 5, 3, 2])
    XCTAssertFalse(f.presenter.active)
  }

  func testNoLeaseForRestorationRemovalLiveResizeCanvasOrHiddenSpace() throws {
    let f = try Fixture(); defer { f.presenter.cancel() }
    f.configure(3); f.configure(2); f.configure(3, width: 900)
    XCTAssertEqual(f.fake.opened, 0)
    f.presenter.configure(nil, enabled: true)
    f.configure(2, canvas: true); f.configure(3)
    XCTAssertEqual(f.fake.opened, 0)
    f.visible = false; f.configure(4)
    XCTAssertEqual(f.fake.opened, 0)
    f.visible = true; f.configure(5)
    XCTAssertFalse(f.presenter.active, "Never retain a hidden layout that has not been displayed")
    f.configure(6)
    XCTAssertTrue(f.presenter.active)
    f.visible = false; f.presenter.tick()
    XCTAssertFalse(f.presenter.active)
    XCTAssertEqual(f.fake.closed, 1)
  }

  func testRendererFailureReleasesLeaseAndRestoresChrome() throws {
    let f = try Fixture(); defer { f.presenter.cancel() }
    f.configure(2); f.configure(3)
    f.geometryAccepted = true
    f.fake.paneTransition.finishStatus = UInt32(ELECTRON_NATIVE_BROWSER_UNAVAILABLE)
    f.presenter.tick()
    XCTAssertFalse(f.presenter.active)
    XCTAssertNotNil(f.presenter.lastFailure)
    XCTAssertEqual(f.presentations, [true, false])
    XCTAssertEqual(f.fake.closed, 1)
  }

  func testRejectedGeometryCancelsInsteadOfWaitingForeverAndCanRestart() throws {
    let f = try Fixture(); defer { f.presenter.cancel() }
    f.configure(2); f.configure(3)
    for _ in 0..<1000 { f.presenter.tick() }
    XCTAssertTrue(f.presenter.active, "Pending geometry is not rejection")
    f.geometryRejected = true
    f.presenter.tick()
    XCTAssertFalse(f.presenter.active)
    XCTAssertEqual(f.fake.closed, 1)
    XCTAssertEqual(f.fake.paneTransition.phases, [0, 2])
    XCTAssertEqual(f.presentations, [true, false])
    XCTAssertNotNil(f.presenter.lastFailure)
    f.presenter.tick()
    XCTAssertEqual(f.fake.closed, 1, "Cleanup is idempotent")
    f.geometryRejected = false
    f.configure(3); f.configure(4)
    XCTAssertTrue(f.presenter.active, "A later accepted layout can acquire a fresh lease")
    f.geometryAccepted = true
    f.presenter.tick()
    XCTAssertFalse(f.presenter.active)
    XCTAssertEqual(f.presenter.finishedCount, 1)
  }

  func testReceiptGateCancelsOnlyCurrentRejectionAndNeverTimesOutAcceptedFrames() throws {
    typealias Token = RadiusNativeBrowserCardPresentationGate.Token
    for vertical in [false, true] {
      for rejectCurrent in [false, true] {
        let f = try Fixture(); defer { f.presenter.cancel() }
        var gate = RadiusNativeBrowserCardPresentationGate()
        f.presenter.geometryAccepted = { gate.mayPaint }
        f.presenter.geometryRejected = { gate.pendingRejected }
        f.configure(2, vertical: vertical)
        let first = f.configure(3, vertical: vertical)
        let old = Token(shellID: "owned", layoutRevision: 1,
          nativeLayoutRevision: Int(first.revision), sequence: 1)
        gate.prepare(old)
        let retargeted = f.configure(4, vertical: vertical)
        let current = Token(shellID: "owned", layoutRevision: 2,
          nativeLayoutRevision: Int(retargeted.revision), sequence: 2)
        gate.prepare(current)

        XCTAssertFalse(gate.acknowledge(old, succeeded: false))
        f.presenter.tick()
        XCTAssertTrue(f.presenter.active, "A superseded receipt cannot cancel the current lease")
        XCTAssertEqual(f.fake.closed, 0)
        XCTAssertEqual(f.fake.paneTransition.phases, [0, 0])

        XCTAssertTrue(gate.acknowledge(current, succeeded: !rejectCurrent))
        f.fake.paneTransition.prepareStatus = UInt32(ELECTRON_NATIVE_BROWSER_BUSY)
        f.presenter.tick()
        if rejectCurrent {
          XCTAssertFalse(f.presenter.active, "A matching rejection releases retained cards immediately")
          XCTAssertEqual(f.fake.paneTransition.phases, [0, 0, 2])
          XCTAssertEqual(f.presentations, [true, true, false])
          XCTAssertTrue(f.presenter.retainedIDs.isEmpty)
          XCTAssertEqual(f.preparations, 0)
          XCTAssertFalse(gate.acknowledge(current, succeeded: true), "Rejection is terminal")
        } else {
          XCTAssertFalse(gate.acknowledge(current, succeeded: false), "Duplicate failure cannot undo acceptance")
          for _ in 0..<1000 { f.presenter.tick() }
          XCTAssertTrue(f.presenter.active, "Accepted geometry must wait for slow frames without a timeout")
          XCTAssertEqual(f.fake.closed, 0)
          XCTAssertEqual(f.preparations, 0)
          f.fake.paneTransition.prepareStatus = 0
          f.presenter.tick()
          XCTAssertFalse(f.presenter.active)
          XCTAssertEqual(f.presenter.finishedCount, 1)
        }
        f.presenter.tick()
        XCTAssertEqual(f.fake.closed, 1, "Either terminal path releases its lease exactly once")
      }
    }
  }

  func testReentrantChromePreparationCannotFinishACancelledLease() throws {
    let f = try Fixture(); defer { f.presenter.cancel() }
    f.configure(2); f.configure(3)
    f.geometryAccepted = true
    f.presenter.onPrepareHandoff = { f.presenter.configure(nil, enabled: true) }
    f.presenter.tick()
    XCTAssertEqual(f.fake.paneTransition.phases, [0, 5, 2])
    XCTAssertFalse(f.presenter.active)
    XCTAssertEqual(f.fake.closed, 1)
  }
}
