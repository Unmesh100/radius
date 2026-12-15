import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor final class RadiusNativeSplitPerformanceTests: XCTestCase {
  func testUnchangedHeaderSkipsRelayoutButEveryRenderedInputStillInvalidates() {
    let header = RadiusNativeSplitTitleHeader(frame: .init(x: 0, y: 0, width: 420, height: 38))
    var tab = RadiusNativeTab(tabId: 1, title: "Pane")
    func update(_ cell: String = "pane", dark: Bool = false, split: Bool = true,
      close: Bool = true, inspector: Bool = false) {
      header.update(tab: tab, cellId: cell, dark: dark, splitEnabled: split,
        closeEnabled: close, showsInspectorToggle: inspector)
    }
    update(); header.layoutSubtreeIfNeeded(); header.needsLayout = false
    update()
    XCTAssertFalse(header.needsLayout, "An unchanged echo must not schedule layout")
    tab = .init(tabId: 1, title: "Renamed"); update()
    XCTAssertEqual(header.titleLabel.stringValue, "Renamed")
    tab = .init(tabId: 1, title: "Renamed", loading: true); update(); XCTAssertTrue(header.needsLayout)
    header.layoutSubtreeIfNeeded(); header.needsLayout = false
    tab = .init(tabId: 1, title: "Renamed", loading: false); update(); XCTAssertTrue(header.needsLayout)
    update("replacement", dark: true, split: false, close: false, inspector: true)
    XCTAssertEqual(header.accessibilityIdentifier(), "radius.split-header.replacement")
    XCTAssertFalse(header.sidewaysButton.isEnabled)
    XCTAssertFalse(header.closeButton.isEnabled)
    XCTAssertFalse(header.inspectorToggleButton.isHidden)
    update(); header.frame.size.width = 210; header.layoutSubtreeIfNeeded()
    XCTAssertEqual(header.closeButton.frame,
      RadiusNativeSplitTitleHeaderGeometry.layout(in: header.bounds).close)
    // Independent color publications still update a cached title.
    header.setPageAppearance(.init(argb: 0xff000000))
    update()
    XCTAssertEqual(header.titleLabel.textColor, .white)
  }

  func testFooterCacheIncludesAppearanceAvailabilityAndClickGuard() {
    let view = RadiusNativeAppUpdateControl(frame: .init(x: 0, y: 0, width: 32, height: 32))
    let ready = RadiusNativeAppUpdatePresentation(visible: true, enabled: true)
    view.update(ready, dark: false); view.needsLayout = false
    view.update(ready, dark: false)
    XCTAssertFalse(view.needsLayout)
    var clicks = 0
    view.onUpdate = { _ in clicks += 1 }
    view.button.performClick(nil)
    XCTAssertEqual(clicks, 1); XCTAssertFalse(view.button.isEnabled)
    view.update(ready, dark: false)
    XCTAssertTrue(view.button.isEnabled, "Identical authoritative state repairs a rejected click")
    view.update(ready, dark: true, pending: true)
    XCTAssertFalse(view.button.isEnabled)
    view.update(.init(), dark: true)
    XCTAssertTrue(view.isHidden)
    view.frame.size.width = 60; view.layoutSubtreeIfNeeded()
    XCTAssertEqual(view.subviews.first?.frame, view.bounds)
  }

  // Same-process primitive attribution, not an input-to-visible benchmark.
  // Keep this runnable against the parent implementation for paired evidence.
  func testRepeatedChromePublicationCost() {
    let header = RadiusNativeSplitTitleHeader(frame: .init(x: 0, y: 0, width: 420, height: 38))
    let tab = RadiusNativeTab(tabId: 1, title: "An existing pane")
    let update = RadiusNativeAppUpdateControl(frame: .init(x: 0, y: 0, width: 32, height: 32))
    let button = NSButton()
    let count = 1000
    func measure(_ name: String, _ body: () -> Void) {
      body()
      let start = DispatchTime.now().uptimeNanoseconds
      for _ in 0..<count { body() }
      let ms = Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000
      print("SPLIT_PERF \(name) iterations=\(count) elapsedMs=\(ms)")
    }
    measure("unchangedHeader") {
      header.update(tab: tab, cellId: "pane", dark: false, splitEnabled: true, closeEnabled: true)
      header.layoutSubtreeIfNeeded()
    }
    measure("unchangedFooter") { update.update(.init(), dark: false) }
    measure("unchangedTooltip") { RadiusNativeTooltip.install(on: button, title: "Reload") }
    XCTAssertEqual(header.titleLabel.stringValue, tab.title)
    XCTAssertTrue(header.sidewaysButton.isEnabled)
    XCTAssertTrue(update.isHidden)
    XCTAssertEqual(RadiusNativeTooltip.content(for: button)?.title, "Reload")
  }
}
