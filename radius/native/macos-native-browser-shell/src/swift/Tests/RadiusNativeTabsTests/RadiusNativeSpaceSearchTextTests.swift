import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSpaceSearchTextTests: XCTestCase {
  private final class Scroll: NSEvent {
    var dx: CGFloat = 0
    var scrollPhase: NSEvent.Phase = .began
    weak var target: NSWindow?
    var point = CGPoint.zero
    override var type: NSEvent.EventType { .scrollWheel }
    override var scrollingDeltaX: CGFloat { dx }
    override var scrollingDeltaY: CGFloat { 0 }
    override var phase: NSEvent.Phase { scrollPhase }
    override var momentumPhase: NSEvent.Phase { [] }
    override var hasPreciseScrollingDeltas: Bool { true }
    override var modifierFlags: NSEvent.ModifierFlags { [] }
    override var window: NSWindow? { target }
    override var locationInWindow: CGPoint { point }
  }

  func testAddressChangesInPlaceWhenSwipeCommits() throws {
    try exerciseSwipe(differentControls: false)
  }

  func testWholeAddressBarTravelsWhenTheControlsDiffer() throws {
    try exerciseSwipe(differentControls: true)
  }

  func testGlassTravelsBetweenSearchAndWebsiteInDarkMode() throws {
    try exerciseSwipe(differentControls: true, dark: true)
  }

  private func exerciseSwipe(differentControls: Bool, dark: Bool = false) throws {
    guard let id = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) else {
      throw XCTSkip("Run under macos-virtual-display-lab for rendered search text")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id
    })
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = NSPanel(contentRect: .init(x: screen.frame.minX + 40, y: screen.frame.minY + 40,
      width: 900, height: 700), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    window.isReleasedWhenClosed = false
    let canvas = try XCTUnwrap(window.contentView)
    let suite = "SpaceSearchText.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    var shells: [RadiusNativeBrowserShellController] = []
    defer { shells.reversed().forEach { $0.detach() }; window.close(); defaults.removePersistentDomain(forName: suite) }
    let secondAddress = differentControls ? "Search or enter URL" : "bravo.example"
    for index in 0..<2 {
      let empty = differentControls && index == 1
      let url = index == 0 ? "https://alpha.example/projects" : "https://bravo.example/research"
      let state = RadiusNativeBrowserShellState(shellId: "search-\(index)",
        spaces: (0..<2).map { .init(id: "s\($0)", name: "Space \($0)", color: "#7788aa", active: $0 == index) },
        dark: dark, activeTabId: empty ? nil : index + 1, sidebarWidth: 260,
        singlePaneLayout: .init(enabled: index == 0 || !differentControls, targetWebContentsId: index + 1),
        addressBarPresentation: empty ? .init() : .init(tabId: index + 1, url: url),
        tabs: empty ? [] : [.init(tabId: index + 1, title: "Space \(index)", url: url, active: true)])
      let controller = RadiusNativeBrowserShellController(sourceView: canvas, state: state,
        intentDelivery: .legacyJSON { _ in }, sidebarPreferenceStore: .init(defaults: defaults))
      XCTAssertTrue(controller.attach()); shells.append(controller)
      XCTAssertTrue(controller.setSpacePresented(index == 0))
      controller.debugSetReducedMotion(false)
    }
    window.orderFront(nil); canvas.layoutSubtreeIfNeeded()
    XCTAssertTrue(screen.frame.contains(window.frame)); XCTAssertFalse(window.isKeyWindow)
    func visibleAddresses(in view: NSView) -> [NSTextField] {
      guard !view.isHidden else { return [] }
      if view is RadiusNativeOmniboxActivationView {
        return view.subviews.compactMap { $0 as? NSTextField }.filter { !$0.isHidden }
      }
      return view.subviews.flatMap { visibleAddresses(in: $0) }
    }
    func movingBar() -> NSView? {
      canvas.subviews.first { $0.identifier?.rawValue == "radius.space.address-transition" }
    }
    let initialField = try XCTUnwrap(visibleAddresses(in: canvas).first)
    let addressOrigin = initialField.convert(CGPoint.zero, to: canvas)
    func assertAddress(_ domain: String, line: UInt = #line) {
      let fields = visibleAddresses(in: canvas)
      XCTAssertEqual(fields.count, 1, line: line)
      guard let field = fields.first else { return }
      XCTAssertTrue(field.stringValue.contains(domain), field.stringValue, line: line)
      XCTAssertEqual(field.convert(CGPoint.zero, to: canvas), addressOrigin, line: line)
    }
    func capture(_ name: String) throws {
      guard let path = ProcessInfo.processInfo.environment["RADIUS_SPACE_SEARCH_CAPTURE"] else { return }
      let directory = URL(fileURLWithPath: path, isDirectory: true)
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      canvas.layoutSubtreeIfNeeded(); canvas.displayIfNeeded()
      // Native backdrop materials are composited by WindowServer.
      CATransaction.flush()
      RunLoop.current.run(until: Date().addingTimeInterval(0.05))
      let shot = Process()
      shot.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
      shot.arguments = ["-x", "-o", "-l", String(window.windowNumber),
        directory.appendingPathComponent((dark ? "dark-" : "") + name + ".png").path]
      try shot.run()
      shot.waitUntilExit()
      XCTAssertEqual(shot.terminationStatus, 0)
    }
    let host = RadiusNativeSpacePageHost.forWindow(window)
    var activeIndex = 0
    func swipe(_ x: CGFloat, phase: NSEvent.Phase = .changed) {
      let event = Scroll(); event.dx = x; event.scrollPhase = phase; event.target = window
      event.point = .init(x: 120, y: 300)
      XCTAssertNil(shells[activeIndex].handleSpaceSwipeEvent(event))
    }
    assertAddress("alpha.example")
    try capture("resting")
    swipe(-52, phase: .began)
    if differentControls {
      let bar = try XCTUnwrap(movingBar())
      let track = try XCTUnwrap(bar.subviews.first)
      XCTAssertEqual(try XCTUnwrap(track.layer).sublayerTransform.m41, -26, accuracy: 0.01)
      XCTAssertTrue(bar.isAccessibilityHidden())
      XCTAssertEqual(track.subviews.count, 2)
      for page in track.subviews {
        let glass = try XCTUnwrap(page.subviews.compactMap { $0 as? RadiusNativeGlassEffectView }.first)
        XCTAssertIdentical(glass.window, window)
        let pictures = page.subviews.compactMap { $0 as? NSImageView }
        let face = try XCTUnwrap(pictures.first { $0.frame == glass.frame })
        let image = try XCTUnwrap(face.image)
        let cgImage = try XCTUnwrap(image.cgImage(forProposedRect: nil, context: nil, hints: nil))
        let bitmap = NSBitmapImageRep(cgImage: cgImage)
        var painted = 0
        var sampled = 0
        for y in stride(from: 0, to: bitmap.pixelsHigh, by: 2) {
          for x in stride(from: 0, to: bitmap.pixelsWide, by: 2) {
            sampled += 1
            if (bitmap.colorAt(x: x, y: y)?.alphaComponent ?? 0) > 0.1 { painted += 1 }
          }
        }
        // Both labels must paint, while the field around them stays transparent.
        XCTAssertGreaterThan(painted, 0)
        XCTAssertLessThan(painted, sampled / 2)
      }
    } else { XCTAssertNil(movingBar()) }
    assertAddress("alpha.example")
    try capture("swipe-left")
    swipe(-104)
    try capture("incoming")
    swipe(104)
    assertAddress("alpha.example")
    try capture("reversed")
    swipe(0, phase: .cancelled); host.settle()
    XCTAssertNil(movingBar())
    assertAddress("alpha.example")
    try capture("restored")
    swipe(-468, phase: .began)
    assertAddress("alpha.example")
    swipe(0, phase: .ended)
    if differentControls {
      XCTAssertNotNil(movingBar()?.layer?.sublayers?.first?.animation(forKey: "radius.space.swipe-landing"))
    }
    XCTAssertTrue(shells[1].presentSpace(from: shells[0], direction: 1))
    activeIndex = 1
    assertAddress(secondAddress)
    try capture("released")
    let deadline = Date().addingTimeInterval(1)
    while host.isAnimating && Date() < deadline {
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
    }
    assertAddress(secondAddress)
    XCTAssertNil(movingBar())
    try capture("committed")
    if differentControls {
      swipe(156, phase: .began)
      XCTAssertNotNil(movingBar())
      try capture("incoming-website")
      swipe(0, phase: .cancelled); host.settle()
      XCTAssertNil(movingBar())
      assertAddress(secondAddress)
    }
    shells[1].debugSetReducedMotion(true)
    swipe(100, phase: .began)
    XCTAssertNil(movingBar())
    assertAddress(secondAddress)
    swipe(0, phase: .cancelled)
    XCTAssertTrue(shells[0].presentSpace(from: shells[1], direction: -1))
    assertAddress("alpha.example")
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }
}
