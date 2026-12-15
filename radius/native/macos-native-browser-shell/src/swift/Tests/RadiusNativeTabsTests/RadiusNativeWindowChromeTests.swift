import AppKit
import XCTest
@testable import RadiusNativeTabs

final class RadiusNativeWindowChromeTests: XCTestCase {
  @MainActor
  func testDirectFrameButtonsAlignWithoutResizingBrowserAndRestoreOnDetach() async throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 640),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { XCTAssertFalse(window.isVisible); window.close() }
    let content = try XCTUnwrap(window.contentView)
    let frame = try XCTUnwrap(content.superview)
    let buttons = try RadiusNativeWindowChromePolicy.trafficLightButtonTypes.map {
      try XCTUnwrap(window.standardWindowButton($0))
    }
    // Match the Electron presentation host's hierarchy, not the conventional
    // AppKit titlebar used by the other tests.
    for (index, button) in buttons.enumerated() {
      frame.addSubview(button)
      button.frame = .init(x: 9 + index * 23, y: 618, width: 14, height: 14)
    }
    let originalButtons = buttons.map(\.frame)
    let originalFrame = frame.frame, originalContent = content.frame
    let owner = RadiusNativeTrafficLights.forWindow(window)
    owner.present(in: content, horizontalOffset: 0, visible: true)
    for (index, button) in buttons.enumerated() {
      XCTAssertTrue(button.superview === frame)
      XCTAssertEqual(button.convert(button.bounds, to: content).minX, 16 + CGFloat(index) * 23, accuracy: 0.001)
      XCTAssertEqual(button.convert(button.bounds, to: content).midY, 24, accuracy: 0.001)
    }
    XCTAssertEqual(frame.frame, originalFrame, "Never shrink the window frame into a titlebar")
    XCTAssertEqual(content.frame, originalContent)
    buttons[0].setFrameOrigin(.zero)
    // Drain the queued AppKit frame repair before checking the window coordinates.
    await withCheckedContinuation { continuation in
      DispatchQueue.main.async { continuation.resume() }
    }
    XCTAssertEqual(buttons[0].convert(buttons[0].bounds, to: content).minX, 16, accuracy: 0.001)
    owner.present(in: content, horizontalOffset: -40, visible: false)
    XCTAssertTrue(buttons.allSatisfy(\.isHidden))
    owner.restore(from: content)
    await Task.yield()
    XCTAssertEqual(buttons.map(\.frame), originalButtons)
    XCTAssertEqual(frame.frame, originalFrame)
    XCTAssertEqual(content.frame, originalContent)
  }

  @MainActor
  private final class RebuildingWindow: NSWindow {
    var replacementButtons: [NSWindow.ButtonType: NSButton] = [:]
    override func standardWindowButton(_ type: NSWindow.ButtonType) -> NSButton? {
      replacementButtons[type] ?? super.standardWindowButton(type)
    }
  }

  @MainActor
  func testReplacementButtonsFollowDrawerAndRestoreFreshFrames() throws {
    _ = NSApplication.shared
    let window = RebuildingWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 640),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { XCTAssertFalse(window.isVisible); window.close() }
    let root = try XCTUnwrap(window.contentView)
    let types = RadiusNativeWindowChromePolicy.trafficLightButtonTypes
    let oldButtons = try types.map { try XCTUnwrap(window.standardWindowButton($0)) }
    let parent = try XCTUnwrap(oldButtons.first?.superview)
    let container = try XCTUnwrap(parent.superview)
    let originalParentHeight = parent.frame.height, originalContainerHeight = container.frame.height
    let lights = RadiusNativeTrafficLights.forWindow(window)
    lights.present(in: root, horizontalOffset: 0, visible: true)
    let outgoingFrames = oldButtons.map(\.frame)
    let freshFrames = types.indices.map { CGRect(x: 12 + $0 * 20, y: 8, width: 14, height: 14) }
    for (index, type) in types.enumerated() {
      oldButtons[index].removeFromSuperview()
      let replacement = NSButton(frame: freshFrames[index])
      parent.addSubview(replacement)
      window.replacementButtons[type] = replacement
    }

    lights.present(in: root, horizontalOffset: -80, visible: false)
    for (index, type) in types.enumerated() {
      let button = try XCTUnwrap(window.standardWindowButton(type))
      XCTAssertTrue(button.isHidden)
      XCTAssertTrue(button.superview === parent)
      XCTAssertEqual(button.convert(button.bounds, to: root).minX, -64 + CGFloat(index) * 23, accuracy: 0.001)
      XCTAssertEqual(oldButtons[index].frame, outgoingFrames[index], "Detached buttons must not be repositioned")
      XCTAssertFalse(oldButtons[index].isHidden, "Detached buttons must not receive the new visibility")
    }
    lights.present(in: root, horizontalOffset: 0, visible: true)
    XCTAssertTrue(window.replacementButtons.values.allSatisfy { !$0.isHidden })
    lights.restore(from: root)
    for (index, type) in types.enumerated() {
      XCTAssertEqual(window.standardWindowButton(type)?.frame, freshFrames[index])
    }
    XCTAssertEqual(parent.frame.height, originalParentHeight)
    XCTAssertEqual(container.frame.height, originalContainerHeight)
  }

  @MainActor
  func testRebuiltButtonParentsRefreshGeometryIncludingDuringRestore() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 640),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { XCTAssertFalse(window.isVisible); window.close() }
    let root = try XCTUnwrap(window.contentView)
    let buttons = try RadiusNativeWindowChromePolicy.trafficLightButtonTypes.map {
      try XCTUnwrap(window.standardWindowButton($0))
    }
    let oldParent = try XCTUnwrap(buttons.first?.superview)
    let oldContainer = try XCTUnwrap(oldParent.superview)
    let originalParentHeight = oldParent.frame.height, originalContainerHeight = oldContainer.frame.height
    let lights = RadiusNativeTrafficLights.forWindow(window)
    lights.present(in: root, horizontalOffset: 0, visible: true)

    let container = NSView(frame: .init(x: 0, y: 608, width: 900, height: 32))
    let parent = NSView(frame: .init(x: 0, y: 4, width: 900, height: 28))
    try XCTUnwrap(root.superview).addSubview(container)
    container.addSubview(parent)
    let frames = buttons.indices.map { CGRect(x: 10 + $0 * 22, y: 6, width: 14, height: 14) }
    for (index, button) in buttons.enumerated() {
      parent.addSubview(button)
      button.frame = frames[index]
    }
    lights.present(in: root, horizontalOffset: -40, visible: true)
    XCTAssertEqual(oldParent.frame.height, originalParentHeight)
    XCTAssertEqual(oldContainer.frame.height, originalContainerHeight)
    XCTAssertEqual(parent.frame.height, 52)
    XCTAssertEqual(container.frame.height, 52)
    for (index, button) in buttons.enumerated() {
      XCTAssertTrue(button.superview === parent)
      XCTAssertEqual(button.convert(button.bounds, to: root).minX, -24 + CGFloat(index) * 23, accuracy: 0.001)
    }

    // Rebuilding only the container must refresh even if restoration is the
    // next operation, and must retain the unchanged parent's system baseline.
    let replacementContainer = NSView(frame: .init(x: 0, y: 602, width: 900, height: 38))
    try XCTUnwrap(root.superview).addSubview(replacementContainer)
    replacementContainer.addSubview(parent)
    lights.restore(from: root)
    XCTAssertEqual(container.frame.height, 32)
    XCTAssertEqual(replacementContainer.frame.height, 38)
    XCTAssertEqual(parent.frame.height, 28)
    for (index, button) in buttons.enumerated() { XCTAssertEqual(button.frame, frames[index]) }
  }

  @MainActor
  func testSameWindowSpaceTransferKeepsOneNativeButtonOwner() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 640),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { XCTAssertFalse(window.isVisible); window.close() }
    let content = try XCTUnwrap(window.contentView)
    let first = NSView(frame: content.bounds), second = NSView(frame: content.bounds)
    content.addSubview(first); content.addSubview(second)
    let close = try XCTUnwrap(window.standardWindowButton(.closeButton))
    let titlebar = close.superview
    let lights = RadiusNativeTrafficLights.forWindow(window)
    XCTAssertTrue(lights === RadiusNativeTrafficLights.forWindow(window))
    lights.present(in: first, horizontalOffset: 0, visible: true)
    XCTAssertTrue(close.superview === titlebar)
    lights.present(in: second, horizontalOffset: 0, visible: true)
    lights.restore(from: first)
    XCTAssertEqual(close.convert(close.bounds, to: second).midY, 24, accuracy: 0.001, "Outgoing space teardown must not reposition the active window buttons")
    XCTAssertTrue(window.standardWindowButton(.closeButton) === close)
    lights.restore(from: second)
    XCTAssertTrue(close.superview === titlebar)
  }

  @MainActor
  func testTitlebarRelayoutRepairsWithoutAnotherShellUpdateAndStopsAfterRestore() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 640),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { XCTAssertFalse(window.isVisible); window.close() }
    let root = try XCTUnwrap(window.contentView)
    let buttons = try RadiusNativeWindowChromePolicy.trafficLightButtonTypes.map {
      try XCTUnwrap(window.standardWindowButton($0))
    }
    let parent = try XCTUnwrap(buttons[0].superview)
    let container = try XCTUnwrap(parent.superview)
    let originalFrames = buttons.map(\.frame)
    let views = [root, parent, container] + buttons
    let frameNotifications = views.map(\.postsFrameChangedNotifications)
    let lights = RadiusNativeTrafficLights.forWindow(window)
    lights.present(in: root, horizontalOffset: 6, visible: true)
    let expected = buttons.map { $0.convert($0.bounds, to: root) }

    // The sharing accessory can require more titlebar room. Keep that room,
    // while still retaining Radius's traffic-light placement and real buttons.
    container.setFrameSize(.init(width: container.frame.width, height: 84))
    parent.setFrameSize(.init(width: parent.frame.width, height: 80))
    NotificationCenter.default.post(name: NSWindow.didUpdateNotification, object: window)
    XCTAssertEqual(container.frame.height, 84)
    XCTAssertEqual(parent.frame.height, 80)
    XCTAssertEqual(buttons.map { $0.convert($0.bounds, to: root) }, expected)

    // Reproduce the titlebar reset when the native sharing accessory exits:
    // AppKit shrinks its containers and puts the real controls at the top.
    container.setFrameSize(.init(width: container.frame.width, height: 28))
    parent.setFrameSize(.init(width: parent.frame.width, height: 22))
    for (index, button) in buttons.enumerated() {
      button.setFrameOrigin(.init(x: 780 + index * 20, y: 4))
    }
    XCTAssertNotEqual(buttons.map { $0.convert($0.bounds, to: root) }, expected)
    RunLoop.current.run(until: Date().addingTimeInterval(0.02))
    XCTAssertEqual(buttons.map { $0.convert($0.bounds, to: root) }, expected)
    XCTAssertTrue(buttons.allSatisfy { $0.superview === parent })
    XCTAssertEqual(parent.frame.height, 52)
    XCTAssertEqual(container.frame.height, 52)

    // No independent animation or endlessly rescheduled repair after settling.
    RunLoop.current.run(until: Date().addingTimeInterval(0.02))
    XCTAssertEqual(buttons.map { $0.convert($0.bounds, to: root) }, expected)
    buttons[0].setFrameOrigin(.zero) // queue a repair, then relinquish ownership
    lights.restore(from: root)
    RunLoop.current.run(until: Date().addingTimeInterval(0.02))
    NotificationCenter.default.post(name: NSWindow.didUpdateNotification, object: window)
    XCTAssertEqual(buttons.map(\.frame), originalFrames)
    XCTAssertEqual(views.map(\.postsFrameChangedNotifications), frameNotifications)
  }

  @MainActor
  func testNativeWindowUpdateAdoptsReplacementControlsAndLatestSpacePresentation() throws {
    _ = NSApplication.shared
    let window = RebuildingWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 640),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { XCTAssertFalse(window.isVisible); window.close() }
    let root = try XCTUnwrap(window.contentView)
    let second = NSView(frame: root.bounds); root.addSubview(second)
    let types = RadiusNativeWindowChromePolicy.trafficLightButtonTypes
    let oldButtons = try types.map { try XCTUnwrap(window.standardWindowButton($0)) }
    let parent = try XCTUnwrap(oldButtons[0].superview)
    let lights = RadiusNativeTrafficLights.forWindow(window)
    lights.present(in: root, horizontalOffset: 0, visible: true)
    oldButtons[0].setFrameOrigin(.zero) // old Space schedules a repair
    lights.present(in: second, horizontalOffset: -40, visible: false)
    for (index, type) in types.enumerated() {
      oldButtons[index].removeFromSuperview()
      let replacement = NSButton(frame: .init(x: 780 + index * 20, y: 4, width: 14, height: 14))
      parent.addSubview(replacement)
      window.replacementButtons[type] = replacement
    }
    NotificationCenter.default.post(name: NSWindow.didUpdateNotification, object: window)
    RunLoop.current.run(until: Date().addingTimeInterval(0.02))
    for (index, type) in types.enumerated() {
      let button = try XCTUnwrap(window.standardWindowButton(type))
      XCTAssertEqual(button.convert(button.bounds, to: second).minX, -24 + CGFloat(index) * 23, accuracy: 0.001)
      XCTAssertEqual(button.convert(button.bounds, to: second).midY, 24, accuracy: 0.001)
      XCTAssertTrue(button.isHidden, "A system update must preserve the collapsed sidebar's visibility")
      XCTAssertTrue(button.superview === parent)
    }
    lights.restore(from: root) // outgoing Space cannot reclaim the new one
    XCTAssertTrue(window.replacementButtons.values.allSatisfy(\.isHidden))
    lights.restore(from: second)
  }

  func testExpandedSidebarShowsTrafficLights() {
    XCTAssertTrue(
      RadiusNativeWindowChromePolicy.trafficLightsVisible(
        sidebarCollapsed: false,
        contentFullscreen: false,
        fullscreen: false
      )
    )
  }

  func testCollapsedSidebarHidesTrafficLightsOutsideFullscreen() {
    XCTAssertFalse(
      RadiusNativeWindowChromePolicy.trafficLightsVisible(
        sidebarCollapsed: true,
        contentFullscreen: false,
        fullscreen: false
      )
    )
  }

  func testFullscreenAlwaysAllowsSystemWindowControls() {
    XCTAssertTrue(
      RadiusNativeWindowChromePolicy.trafficLightsVisible(
        sidebarCollapsed: true,
        contentFullscreen: true,
        fullscreen: true
      )
    )
  }

  func testPageFullscreenHidesNativeWindowChromeOutsideSystemFullscreen() {
    XCTAssertFalse(
      RadiusNativeWindowChromePolicy.trafficLightsVisible(
        sidebarCollapsed: false,
        contentFullscreen: true,
        fullscreen: false
      )
    )
  }
}
