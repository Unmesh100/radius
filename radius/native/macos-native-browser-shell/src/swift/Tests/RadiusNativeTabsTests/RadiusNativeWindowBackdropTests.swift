import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeWindowBackdropTests: XCTestCase {
  private func withShell(native: Bool = false,
    _ body: @MainActor (RadiusNativeBrowserShellController, RadiusNativeWindowBackdropView, NSWindow, () -> [RadiusNativeBrowserGeometry]) throws -> Void) throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 600),
      styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let source = NSView(frame: window.contentView!.bounds)
    window.contentView!.addSubview(source)
    let suite = "RadiusGlassTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    var geometries: [RadiusNativeBrowserGeometry] = []
    let controller = RadiusNativeBrowserShellController(sourceView: source,
      state: .init(shellId: "glass", accentColor: "#7c5cff"),
      intentDelivery: native ? .native({ _, _ in }) : .legacyJSON({ _ in }),
      geometryHandler: { geometries.append($0) },
      sidebarPreferenceStore: .init(defaults: defaults))
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    let root = try XCTUnwrap(window.contentView!.subviews.first { $0.accessibilityIdentifier() == "radius.native-shell.root" })
    let backdrop = try XCTUnwrap(root.subviews.compactMap { $0 as? RadiusNativeWindowBackdropView }.first)
    try body(controller, backdrop, window, { geometries })
    XCTAssertFalse(window.isVisible)
  }

  func testEmptyCanvasSharesTheSidebarMaterialWithoutPaintingPagesOrChat() throws {
    try withShell { controller, backdrop, _, _ in
      @MainActor func paints(_ point: CGPoint) -> Bool {
        (backdrop.layer?.mask as? CAShapeLayer)?.path?.contains(point) == true
      }
      XCTAssertTrue(paints(.init(x: 100, y: 300)))
      XCTAssertTrue(paints(.init(x: 500, y: 300)), "Empty canvas must not leave a material-shaped hole")
      controller.update(state: .init(shellId: "glass", activeTabId: 1,
        singlePaneLayout: .init(enabled: true, targetWebContentsId: 1),
        tabs: [.init(tabId: 1, title: "Owned page", active: true)]), animated: false)
      XCTAssertFalse(paints(.init(x: 500, y: 300)))
      controller.update(state: .init(shellId: "glass"), animated: false)
      XCTAssertTrue(paints(.init(x: 500, y: 300)))
    }
  }

  func testGlassTintIsTranslucentAndChangesWithTheProfile() throws {
    try withShell { controller, backdrop, _, _ in
      @MainActor func colors() throws -> [CGColor] {
        let gradients = backdrop.subviews.compactMap { $0.layer as? CAGradientLayer }
        return try XCTUnwrap(gradients.first?.colors as? [CGColor])
      }
      let purple = try colors()
      XCTAssertFalse(purple.isEmpty)
      XCTAssertTrue(purple.allSatisfy { $0.alpha > 0 && $0.alpha <= 0.18 }, "Tint must leave native material visible")
      controller.update(state: .init(shellId: "glass", accentColor: "#20aa50"), animated: false)
      let green = try colors()
      XCTAssertNotEqual(purple, green, "Same-appearance profile changes must repaint the tint")
      XCTAssertNil(backdrop.hitTest(.init(x: 500, y: 300)))
      if let fallback = backdrop.glassView.effectView as? NSVisualEffectView {
        XCTAssertEqual(fallback.blendingMode, .behindWindow)
        XCTAssertEqual(fallback.state, .followsWindowActiveState)
      } else if #available(macOS 26.0, *) {
        let glass = try XCTUnwrap(backdrop.glassView.effectView as? NSGlassEffectView)
        XCTAssertEqual(glass.style, .regular)
        XCTAssertNil(glass.tintColor, "The visible theme wash must not be tinted a second time by the material")
      }
    }
  }

  func testThemeHintStaysVisibleAboveGlassInDockedAndInsetSidebars() throws {
    for placement in [RadiusNativeGlassEffectView.Placement.window, .overlay] {
      let backdrop = RadiusNativeWindowBackdropView(frame: .init(x: 0, y: 0, width: 320, height: 600),
        placement: placement, cornerRadius: placement == .overlay ? 12 : 0)
      backdrop.update(path: CGPath(roundedRect: backdrop.bounds, cornerWidth: 12, cornerHeight: 12, transform: nil))
      let tintView = try XCTUnwrap(backdrop.subviews.first { $0.layer is CAGradientLayer })
      let tint = try XCTUnwrap(tintView.layer as? CAGradientLayer)
      let effect = backdrop.glassView.effectView
      for dark in [false, true] {
        for accent in [RadiusNativeRGBA.rgb255(124, 92, 255), .rgb255(30, 180, 90), .rgb255(230, 105, 45)] {
          let theme = RadiusNativeWindowGlassTheme(accentColor: accent)
          backdrop.updateTheme(theme, dark: dark)
          for active in [false, true] {
            backdrop.applyEnvironment(active: active, reduceTransparency: false, increaseContrast: false)
            XCTAssertFalse(tintView.isHidden, "The profile color must remain visible over Liquid Glass, not only the older material")
            let tintIndex = try XCTUnwrap(backdrop.subviews.firstIndex { $0 === tintView })
            let glassIndex = try XCTUnwrap(backdrop.subviews.firstIndex { $0 === backdrop.glassView })
            XCTAssertGreaterThan(tintIndex, glassIndex)
            XCTAssertTrue(backdrop.subviews.dropFirst(tintIndex + 1).allSatisfy(\.isHidden),
              "Inactive Space transition surfaces must not obscure the tint")
            XCTAssertFalse(effect.isHidden, "Keep the live glass/blur under the translucent theme hint")
            XCTAssertTrue(backdrop.glassView.effectView === effect)
            let colors = try XCTUnwrap(tint.colors as? [CGColor])
            XCTAssertEqual(colors, theme.paint(dark: dark, active: active,
              reduceTransparency: false, increaseContrast: false).tintStops.map(\.chromeCGColor))
            XCTAssertTrue(colors.allSatisfy { $0.alpha > 0 && $0.alpha <= 0.12 })
            XCTAssertNil(tintView.hitTest(.init(x: 100, y: 100)))
            XCTAssertTrue(tint.animationKeys()?.isEmpty ?? true)
            if #available(macOS 26.0, *), let glass = effect as? NSGlassEffectView {
              XCTAssertNil(glass.tintColor)
            }
          }
        }
      }
    }
  }

  func testThemeHintKeepsARecognizableHueWithoutIncreasingOpacity() {
    let accent = RadiusNativeRGBA.rgb255(124, 92, 255)
    let theme = RadiusNativeWindowGlassTheme(accentColor: accent)
    let sourceChroma = max(accent.red, accent.green, accent.blue) - min(accent.red, accent.green, accent.blue)
    let tint = theme.glassTintColor
    let hintChroma = max(tint.red, tint.green, tint.blue) - min(tint.red, tint.green, tint.blue)
    XCTAssertEqual(hintChroma, sourceChroma * 0.65, accuracy: 1e-12)
    XCTAssertEqual(theme.glassTintOpacity, 0.12)
  }

  private func splitState(axis: RadiusNativeSplitAxis, dark: Bool = false,
    revision: Int = 1, sizes: [Double] = [0.45, 0.55], partial: Bool = false,
    tabs: [RadiusNativeTab]? = nil) -> RadiusNativeBrowserShellState {
    .init(nativeLayoutRevision: revision, shellId: "glass", dark: dark, activeTabId: 2,
      singlePaneLayout: .init(layoutRevision: revision),
      splitPaneToolbars: partial ? [] : [
        .init(cellId: "a", tabId: 1, addressBarPresentation: .init(tabId: 1)),
        .init(cellId: "b", tabId: 2, addressBarPresentation: .init(tabId: 2))],
      tabs: tabs ?? [.init(tabId: 1, title: "First"), .init(tabId: 2, title: "Second", active: true)],
      splitLayout: .init(slots: [.init(id: "slot", root: .split(id: "split", axis: axis,
        children: [.leaf(id: "a", tabId: 1), .leaf(id: "b", tabId: 2)], sizes: sizes))],
        activeSlotId: "slot", focusedCellId: "b"))
  }

  private func splitFrames(_ state: RadiusNativeBrowserShellState,
    _ geometry: RadiusNativeBrowserGeometry) -> [CGRect] {
    RadiusNativeSplitPaneGeometryEngine.layout(browserCardFrame: geometry.browserCardFrame?.cgRect,
      splitLayout: state.splitLayout, activeTabId: state.activeTabId).map(\.frame)
  }

  private func gutter(_ frames: [CGRect], axis: RadiusNativeSplitAxis) -> CGPoint {
    axis == .horizontal ? .init(x: (frames[0].maxX + frames[1].minX)/2, y: frames[0].midY)
      : .init(x: frames[0].midX, y: (frames[0].maxY + frames[1].minY)/2)
  }

  func testLegacyChromeTracksInstalledGeometryAcrossInterruptedPresentationAndResets() throws {
    try withShell { controller, backdrop, _, geometries in
      let chrome = try XCTUnwrap(backdrop.superview?.subviews.compactMap {
        $0 as? RadiusNativeBrowserCardChromeView
      }.first)
      @MainActor func single(_ id: Int, revision: Int) -> RadiusNativeBrowserShellState {
        .init(nativeLayoutRevision: revision, shellId: "glass", activeTabId: id,
          singlePaneLayout: .init(layoutRevision: revision, enabled: true, targetWebContentsId: id),
          tabs: [.init(tabId: id, title: "Outgoing", active: true)])
      }
      @MainActor func paths() throws -> (CGPath, CGPath) {
        (try XCTUnwrap((chrome.layer?.mask as? CAShapeLayer)?.path),
          try XCTUnwrap((backdrop.layer?.mask as? CAShapeLayer)?.path))
      }
      @MainActor func assertPaths(_ expected: (CGPath, CGPath), file: StaticString = #filePath, line: UInt = #line) throws {
        let actual = try paths()
        XCTAssertEqual(actual.0, expected.0, "The actual card mask must match its presented pages", file: file, line: line)
        XCTAssertEqual(actual.1, expected.1, "The backdrop must not expose destination gutters early", file: file, line: line)
      }
      XCTAssertTrue(controller.setViewportPresentationEnabled(true))
      controller.update(state: single(3, revision: 1), animated: false)
      XCTAssertTrue(controller.acknowledgeViewportPresentation(
        sequence: try XCTUnwrap(geometries().last).sequence, tabID: 3))
      let outgoing = try paths()

      controller.update(state: splitState(axis: .horizontal, revision: 2), animated: false)
      let interruptedSplit = try XCTUnwrap(geometries().last)
      let split = try paths()
      XCTAssertNotEqual(split.0, outgoing.0)
      XCTAssertNotEqual(split.1, outgoing.1)
      controller.update(state: single(4, revision: 3), animated: false)
      let interruptedSingle = try XCTUnwrap(geometries().last)
      try assertPaths(outgoing)
      controller.update(state: splitState(axis: .horizontal, revision: 4), animated: false)
      let current = try XCTUnwrap(geometries().last)
      XCTAssertFalse(controller.acknowledgeViewportPresentation(sequence: interruptedSplit.sequence, tabID: 1))
      XCTAssertFalse(controller.acknowledgeViewportPresentation(sequence: interruptedSingle.sequence, tabID: 4))
      try assertPaths(split)
      XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: current.sequence, tabID: 1))
      try assertPaths(split)
      XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: current.sequence, tabID: 2))
      try assertPaths(split)

      // A single loading page already replaces the split. Toggling the gate
      // must not resurrect that old split plan or its gutter mask.
      controller.update(state: single(3, revision: 5), animated: false)
      let beforeModeChange = try XCTUnwrap(geometries().last)
      try assertPaths(outgoing)
      XCTAssertTrue(controller.setViewportPresentationEnabled(false))
      try assertPaths(outgoing)
      XCTAssertTrue(controller.setViewportPresentationEnabled(true))
      try assertPaths(outgoing)
      XCTAssertFalse(controller.acknowledgeViewportPresentation(sequence: beforeModeChange.sequence, tabID: 3))

      // Detach and reattach while the split's page receipts are pending.
      // Stale cached chrome must not survive the controller lifecycle.
      controller.update(state: splitState(axis: .horizontal, revision: 6), animated: false)
      let beforeDetach = try XCTUnwrap(geometries().last)
      try assertPaths(split)
      controller.detach()
      XCTAssertTrue(chrome.isHidden)
      XCTAssertTrue(controller.attach())
      try assertPaths(split)
      XCTAssertFalse(controller.acknowledgeViewportPresentation(sequence: beforeDetach.sequence, tabID: 1))
    }
  }

  func testSearchLeavingSplitPresentsSingleLoadingLayoutBeforeNetworkResponse() throws {
    for native in [false, true] {
      for dark in [false, true] {
        try withShell(native: native) { controller, backdrop, _, geometries in
          let root = try XCTUnwrap(backdrop.superview)
          XCTAssertTrue(controller.setViewportPresentationEnabled(true))
          controller.update(state: splitState(axis: .horizontal, dark: dark, revision: 1), animated: false)
          let split = try XCTUnwrap(geometries().last)
          controller.acknowledgeBrowserCardGeometry(split, succeeded: true)
          for id in [1, 2] { XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: split.sequence, tabID: id)) }
          XCTAssertEqual(controller.debugSplitTitleHeaderCount, 2)
          for id in [3, 4] {
            controller.update(state: .init(nativeLayoutRevision: id, shellId: "glass", dark: dark, activeTabId: id,
              singlePaneLayout: .init(layoutRevision: id, enabled: true, targetWebContentsId: id),
              tabs: [.init(tabId: id, title: "Search", url: "https://search.test/pending", active: true, loading: true)]), animated: false)
            let geometry = try XCTUnwrap(geometries().last)
            controller.acknowledgeBrowserCardGeometry(geometry, succeeded: true)
            XCTAssertFalse(controller.panePresentationReadyForHandoff, "Loading chrome must not forge a guest frame receipt")
            XCTAssertEqual(controller.debugSplitTitleHeaderCount, 0, "Old split headers cannot wait on the search network response")
            XCTAssertTrue(root.subviews.compactMap { $0 as? RadiusNativeSplitResizeHandleView }.allSatisfy(\.isHidden),
              "An old divider must not intercept the new page")
            let loading = try XCTUnwrap(root.subviews.compactMap { $0 as? RadiusNativeViewportLoadingView }.first)
            XCTAssertEqual(loading.frame, geometry.viewportRect?.cgRect)
            XCTAssertEqual(loading.layer?.backgroundColor?.alpha, 0, "The fork already covers loading pixels; do not add a second opaque cover")
            XCTAssertFalse(controller.acknowledgeViewportPresentation(sequence: split.sequence, tabID: 1))
            XCTAssertNotNil(loading.superview, "A stale receipt cannot uncover the new destination")
          }
          let current = try XCTUnwrap(geometries().last)
          XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: current.sequence, tabID: 4))
          XCTAssertTrue(root.subviews.compactMap { $0 as? RadiusNativeViewportLoadingView }.isEmpty)
          XCTAssertTrue(controller.panePresentationReadyForHandoff)
        }
      }
    }
  }

  func testLoadingThirdPaneCommitsMatchingChromeAtGeometryReceipt() throws {
    for axis in [RadiusNativeSplitAxis.horizontal, .vertical] {
      try withShell(native: true) { controller, backdrop, _, geometries in
        XCTAssertTrue(controller.setViewportPresentationEnabled(true))
        controller.update(state: splitState(axis: axis), animated: false)
        let initial = try XCTUnwrap(geometries().last)
        controller.acknowledgeBrowserCardGeometry(initial, succeeded: true)
        for id in [1, 2] { XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: initial.sequence, tabID: id)) }
        let oldFrame = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 1)).frame
        let incoming = RadiusNativeBrowserShellState(nativeLayoutRevision: 2, shellId: "glass", activeTabId: 3,
          singlePaneLayout: .init(layoutRevision: 2), splitPaneToolbars: [1, 2, 3].map {
            .init(cellId: ["a", "b", "c"][$0 - 1], tabId: $0, addressBarPresentation: .init(tabId: $0))
          }, tabs: [1, 2, 3].map { .init(tabId: $0, title: "Pane \($0)", url: "https://slow.test/\($0)", active: $0 == 3, loading: $0 == 3) },
          splitLayout: .init(slots: [.init(id: "slot", root: .split(id: "split", axis: axis,
            children: [1, 2, 3].map { .leaf(id: ["a", "b", "c"][$0 - 1], tabId: $0) }, sizes: [0.25, 0.5, 0.25]))],
            activeSlotId: "slot", focusedCellId: "c"))
        controller.update(state: incoming, animated: false)
        let pending = try XCTUnwrap(geometries().last)
        XCTAssertEqual(controller.debugSplitTitleHeader(tabId: 1)?.frame, oldFrame,
          "Do not publish speculative chrome before native geometry acceptance")
        controller.acknowledgeBrowserCardGeometry(initial, succeeded: true)
        XCTAssertEqual(controller.debugSplitTitleHeader(tabId: 1)?.frame, oldFrame)
        controller.acknowledgeBrowserCardGeometry(pending, succeeded: true)
        XCTAssertEqual(controller.debugSplitTitleHeaderCount, 3,
          "A slow new page cannot retain the two-pane header arrangement over resized guests")
        let frames = splitFrames(incoming, pending)
        for (index, id) in [1, 2, 3].enumerated() {
          let header = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: id))
          XCTAssertEqual(header.frame, RadiusNativeSplitTitleHeaderGeometry.frame(in: frames[index]))
        }
        let root = try XCTUnwrap(backdrop.superview)
        let handles = root.subviews.compactMap { $0 as? RadiusNativeSplitResizeHandleView }.filter { !$0.isHidden }
        XCTAssertEqual(handles.count, 2)
        for index in 0..<2 {
          let point = gutter(Array(frames[index...index+1]), axis: axis)
          XCTAssertTrue(handles.contains { $0.frame.contains(point) }, "Each visible gutter needs its matching hit region")
        }
        let chrome = try XCTUnwrap(root.subviews.compactMap { $0 as? RadiusNativeBrowserCardChromeView }.first)
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
          pixelsWide: Int(chrome.bounds.width), pixelsHigh: Int(chrome.bounds.height),
          bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
          colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        let context = try XCTUnwrap(NSGraphicsContext(bitmapImageRep: bitmap)).cgContext
        context.translateBy(x: 0, y: chrome.bounds.height)
        context.scaleBy(x: 1, y: -1)
        chrome.layer?.render(in: context)
        let focusPoint = axis == .horizontal
          ? CGPoint(x: frames[2].minX - 1.5, y: frames[2].midY)
          : CGPoint(x: frames[2].midX, y: frames[2].minY - 1.5)
        XCTAssertGreaterThan(try XCTUnwrap(bitmap.colorAt(x: Int(focusPoint.x), y: Int(focusPoint.y))).alphaComponent, 0.4,
          "The focus outline moves to the incoming pane with its header, before its page receipt")
        XCTAssertEqual(root.subviews.compactMap { $0 as? RadiusNativeViewportLoadingView }.count, 1,
          "Only the new pane remains input-gated")
        XCTAssertFalse(controller.panePresentationReadyForHandoff,
          "Chrome acceptance must not forge a page receipt or release retained drag pixels")
        XCTAssertFalse(controller.acknowledgeViewportPresentation(sequence: initial.sequence, tabID: 3))
        XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: pending.sequence, tabID: 3))
        XCTAssertTrue(controller.panePresentationReadyForHandoff)
      }
    }
  }

  func testNativeGeometryReceiptRevealsMatchingChromeWithoutReleasingPageHandoff() throws {
    try withShell(native: true) { controller, backdrop, _, geometries in
      let chrome = try XCTUnwrap(backdrop.superview?.subviews.compactMap {
        $0 as? RadiusNativeBrowserCardChromeView
      }.first)
      XCTAssertTrue(controller.setViewportPresentationEnabled(true))
      controller.update(state: .init(nativeLayoutRevision: 1, shellId: "glass", activeTabId: 1,
        singlePaneLayout: .init(layoutRevision: 1, enabled: true, targetWebContentsId: 1),
        tabs: [.init(tabId: 1, title: "Outgoing", active: true)]), animated: false)
      let single = try XCTUnwrap(geometries().last)
      XCTAssertFalse(controller.panePresentationReadyForHandoff)
      controller.acknowledgeBrowserCardGeometry(single, succeeded: true)
      XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: single.sequence, tabID: 1))
      XCTAssertTrue(controller.panePresentationReadyForHandoff)
      let outgoing = try XCTUnwrap((chrome.layer?.mask as? CAShapeLayer)?.path)
      let outgoingBackdrop = try XCTUnwrap((backdrop.layer?.mask as? CAShapeLayer)?.path)
      controller.update(state: splitState(axis: .horizontal, revision: 2), animated: false)
      let split = try XCTUnwrap(geometries().last)
      XCTAssertFalse(controller.panePresentationReadyForHandoff)
      controller.acknowledgeBrowserCardGeometry(split, succeeded: true)
      XCTAssertFalse(controller.panePresentationReadyForHandoff, "Geometry alone cannot release the drag presentation")
      XCTAssertEqual(controller.debugSplitTitleHeaderCount, 2, "Headers must match the resized guests while the new page loads")
      XCTAssertFalse(chrome.isHidden)
      XCTAssertNotEqual((chrome.layer?.mask as? CAShapeLayer)?.path, outgoing)
      XCTAssertNotEqual((backdrop.layer?.mask as? CAShapeLayer)?.path, outgoingBackdrop)
      let accepted = (chrome.layer?.mask as? CAShapeLayer)?.path
      XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: split.sequence, tabID: 1))
      XCTAssertFalse(controller.panePresentationReadyForHandoff, "A sibling receipt cannot release the incoming pane")
      XCTAssertEqual((chrome.layer?.mask as? CAShapeLayer)?.path, accepted)
      XCTAssertEqual(controller.debugSplitTitleHeaderCount, 2)
      XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: split.sequence, tabID: 2))
      XCTAssertTrue(controller.panePresentationReadyForHandoff)
      XCTAssertNotEqual((chrome.layer?.mask as? CAShapeLayer)?.path, outgoing)
      XCTAssertEqual(controller.debugSplitTitleHeaderCount, 2)
    }
  }

  func testSplitWithNativeTerminalIsNotMistakenForASingleLoadingDestination() throws {
    try withShell(native: true) { controller, _, _, geometries in
      XCTAssertTrue(controller.setViewportPresentationEnabled(true))
      controller.update(state: .init(nativeLayoutRevision: 1, shellId: "glass", activeTabId: 3,
        singlePaneLayout: .init(layoutRevision: 1, enabled: true, targetWebContentsId: 3),
        tabs: [.init(tabId: 3, title: "Outgoing", active: true)]), animated: false)
      let single = try XCTUnwrap(geometries().last)
      controller.acknowledgeBrowserCardGeometry(single, succeeded: true)
      XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: single.sequence, tabID: 3))
      controller.update(state: splitState(axis: .horizontal, revision: 2, tabs: [
        .init(tabId: 1, title: "Terminal", url: "radius://terminal/"),
        .init(tabId: 2, title: "Incoming", url: "https://search.test/pending", active: true, loading: true)]), animated: false)
      let split = try XCTUnwrap(geometries().last)
      controller.acknowledgeBrowserCardGeometry(split, succeeded: true)
      XCTAssertEqual(controller.debugSplitTitleHeaderCount, 2,
        "A terminal and a loading page need separate headers as soon as geometry is accepted")
      XCTAssertFalse(controller.panePresentationReadyForHandoff)
      XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: split.sequence, tabID: 2))
      XCTAssertEqual(controller.debugSplitTitleHeaderCount, 2)
    }
  }

  func testBlankCompanionPublishesSeparateHeadersWithoutWaitingForHiddenGuest() throws {
    try withShell(native: true) { controller, _, _, geometries in
      XCTAssertTrue(controller.setViewportPresentationEnabled(true))
      controller.update(state: .init(nativeLayoutRevision: 1, shellId: "glass", activeTabId: 1,
        singlePaneLayout: .init(layoutRevision: 1, enabled: true, targetWebContentsId: 1),
        tabs: [.init(tabId: 1, title: "Page", url: "https://example.test", active: true)]), animated: false)
      let single = try XCTUnwrap(geometries().last)
      controller.acknowledgeBrowserCardGeometry(single, succeeded: true)
      XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: single.sequence, tabID: 1))
      XCTAssertEqual(controller.debugSplitTitleHeaderCount, 0)
      @MainActor func split(loading: Bool) -> RadiusNativeBrowserShellState {
        splitState(axis: .horizontal, revision: 2, tabs: [
          .init(tabId: 1, title: "Page", url: "https://example.test"),
          .init(tabId: 2, title: "New Tab", url: "about:blank", active: true, loading: loading)])
      }
      controller.update(state: split(loading: true), animated: false)
      let loading = try XCTUnwrap(geometries().last)
      controller.acknowledgeBrowserCardGeometry(loading, succeeded: true)
      XCTAssertFalse(controller.panePresentationReadyForHandoff, "A loading blank is not a native canvas")
      controller.update(state: split(loading: false), animated: false)
      let ready = try XCTUnwrap(geometries().last)
      XCTAssertGreaterThan(ready.sequence, loading.sequence, "Native canvas readiness publishes a fresh fence even with unchanged frames")
      XCTAssertFalse(controller.panePresentationReadyForHandoff, "Native canvas cannot bypass geometry acceptance")
      controller.acknowledgeBrowserCardGeometry(ready, succeeded: true)
      XCTAssertTrue(controller.panePresentationReadyForHandoff)
      XCTAssertEqual(controller.debugSplitTitleHeaderCount, 2)
      let left = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 1))
      let right = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 2))
      XCTAssertFalse(left.isHidden); XCTAssertFalse(right.isHidden)
      XCTAssertLessThan(left.frame.maxX, right.frame.minX)
    }
  }

  func testSplitGuttersUseGlassAndEachPaneStaysProtectedInBothAxesAndAppearances() throws {
    try withShell { controller, backdrop, _, geometries in
      for axis in [RadiusNativeSplitAxis.horizontal, .vertical] {
        for dark in [false, true] {
          let state = splitState(axis: axis, dark: dark)
          controller.update(state: state, animated: false)
          let geometry = try XCTUnwrap(geometries().last), frames = splitFrames(state, geometry)
          XCTAssertEqual(frames.count, 2)
          let mask = try XCTUnwrap((backdrop.layer?.mask as? CAShapeLayer)?.path)
          XCTAssertTrue(mask.contains(gutter(frames, axis: axis)))
          let outer = try XCTUnwrap(geometry.browserCardFrame?.cgRect)
          XCTAssertTrue(mask.contains(.init(x: outer.minX - 1, y: outer.midY)),
            "Glass stays outside the sidebar-facing page edge; hit padding must not become a page gutter")
          for frame in frames {
            XCTAssertFalse(mask.contains(.init(x: frame.midX, y: frame.midY)))
            XCTAssertFalse(mask.contains(.init(x: frame.midX, y: frame.minY + 20)), "Headers remain opaque")
            XCTAssertTrue(mask.contains(.init(x: frame.minX + 0.75, y: frame.minY + 0.75)))
            XCTAssertTrue(mask.contains(.init(x: frame.maxX - 0.75, y: frame.maxY - 0.75)))
          }
        }
      }
    }
  }

  func testInterruptedPanePresentationRestoresDragHeadersBeforeDelayedGeometryReceipt() throws {
    try withShell(native: true) { controller, _, _, geometries in
      controller.update(state: splitState(axis: .horizontal, revision: 1), animated: false)
      controller.acknowledgeBrowserCardGeometry(try XCTUnwrap(geometries().last), succeeded: true)
      let left = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 1))
      let right = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 2))
      let original = [left.frame, right.frame]
      XCTAssertFalse(left.isHidden); XCTAssertFalse(right.isHidden)
      controller.setPanePresentationActive(true)
      XCTAssertTrue(left.isHidden); XCTAssertTrue(right.isHidden)
      controller.update(state: splitState(axis: .horizontal, revision: 2, sizes: [0.7, 0.3]), animated: false)
      let pending = try XCTUnwrap(geometries().last)
      XCTAssertFalse(controller.panePresentationReadyForHandoff)
      // The same exit path is used by a timeout, cancellation and invalidation.
      controller.setPanePresentationActive(false)
      XCTAssertFalse(left.isHidden, "A missing receipt must not permanently disable the next drag")
      XCTAssertFalse(right.isHidden)
      XCTAssertEqual([left.frame, right.frame], original, "Restore only the last accepted hit geometry")
      XCTAssertFalse(controller.panePresentationReadyForHandoff, "Recovery must not forge a geometry receipt")
      controller.acknowledgeBrowserCardGeometry(pending, succeeded: true)
      XCTAssertTrue(controller.panePresentationReadyForHandoff)
      XCTAssertNotEqual([left.frame, right.frame], original)
      for _ in 0..<3 {
        controller.setPanePresentationActive(true)
        controller.setPanePresentationActive(false)
        XCTAssertFalse(left.isHidden); XCTAssertFalse(right.isHidden)
      }
    }
  }

  func testInterruptedPanePresentationRestoresAcceptedHeadersWhilePageReceiptIsMissing() throws {
    for native in [false, true] {
      try withShell(native: native) { controller, _, _, geometries in
        XCTAssertTrue(controller.setViewportPresentationEnabled(true))
        controller.update(state: splitState(axis: .horizontal), animated: false)
        let initial = try XCTUnwrap(geometries().last)
        controller.acknowledgeBrowserCardGeometry(initial, succeeded: true)
        for id in [1, 2] {
          XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: initial.sequence, tabID: id))
        }
        let left = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 1))
        let right = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 2))
        let acceptedFrames = [left.frame, right.frame]
        controller.setPanePresentationActive(true)
        let incoming = RadiusNativeBrowserShellState(nativeLayoutRevision: 2, shellId: "glass", activeTabId: 3,
          singlePaneLayout: .init(layoutRevision: 2), splitPaneToolbars: [
            .init(cellId: "a", tabId: 1, addressBarPresentation: .init(tabId: 1)),
            .init(cellId: "b", tabId: 3, addressBarPresentation: .init(tabId: 3))],
          tabs: [.init(tabId: 1, title: "First"), .init(tabId: 3, title: "Incoming", active: true)],
          splitLayout: .init(slots: [.init(id: "slot", root: .split(id: "split", axis: .horizontal,
            children: [.leaf(id: "a", tabId: 1), .leaf(id: "b", tabId: 3)], sizes: [0.7, 0.3]))],
            activeSlotId: "slot", focusedCellId: "b"))
        controller.update(state: incoming, animated: false)
        let pending = try XCTUnwrap(geometries().last)
        controller.acknowledgeBrowserCardGeometry(pending, succeeded: true)
        XCTAssertFalse(controller.panePresentationReadyForHandoff)
        for _ in 0..<3 {
          controller.setPanePresentationActive(false)
          let incomingHeader = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 3))
          XCTAssertFalse(left.isHidden, "Page readiness must not own the next drag's input")
          XCTAssertFalse(incomingHeader.isHidden)
          XCTAssertNotEqual([left.frame, incomingHeader.frame], acceptedFrames)
          let frames = splitFrames(incoming, pending)
          for (index, id) in [1, 3].enumerated() {
            let header = try XCTUnwrap(controller.debugSplitTitleHeader(tabId: id))
            XCTAssertEqual(header.frame, RadiusNativeSplitTitleHeaderGeometry.frame(in: frames[index]))
          }
          XCTAssertFalse(controller.panePresentationReadyForHandoff)
          controller.setPanePresentationActive(true)
        }
        controller.setPanePresentationActive(false)
        XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: pending.sequence, tabID: 3))
        XCTAssertTrue(controller.panePresentationReadyForHandoff)
        XCTAssertFalse(try XCTUnwrap(controller.debugSplitTitleHeader(tabId: 3)).isHidden)
        XCTAssertNotEqual(left.frame, acceptedFrames[0])
      }
    }
  }

  func testPaneHandoffRestoresChromeBeforeNativeReleaseOnlyAfterBothReceipts() throws {
    try withShell(native: true) { controller, backdrop, _, geometries in
      let root = try XCTUnwrap(backdrop.superview)
      let chrome = try XCTUnwrap(root.subviews.compactMap { $0 as? RadiusNativeBrowserCardChromeView }.first)
      XCTAssertTrue(controller.setViewportPresentationEnabled(true))
      controller.update(state: splitState(axis: .horizontal, revision: 1), animated: false)
      let split = try XCTUnwrap(geometries().last)
      controller.acknowledgeBrowserCardGeometry(split, succeeded: true)
      for id in [1, 2] { XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: split.sequence, tabID: id)) }
      // A split gives way to a newly visible singleton. Simulate the compositor
      // owning chrome while both destination receipts are still pending. An
      // already-presented tab can legitimately reuse its page receipt.
      let incoming = RadiusNativeBrowserShellState(nativeLayoutRevision: 2, shellId: "glass", activeTabId: 3,
        singlePaneLayout: .init(layoutRevision: 2, enabled: true, targetWebContentsId: 3),
        tabs: [.init(tabId: 3, title: "Incoming", active: true)])
      controller.update(state: incoming, animated: false)
      let single = try XCTUnwrap(geometries().last)
      controller.setPanePresentationActive(true)
      chrome.isHidden = true
      controller.preparePanePresentationHandoff()
      XCTAssertTrue(chrome.isHidden)
      XCTAssertFalse(backdrop.superview === root)
      controller.acknowledgeBrowserCardGeometry(single, succeeded: true)
      chrome.isHidden = true
      controller.preparePanePresentationHandoff()
      XCTAssertTrue(chrome.isHidden, "Geometry alone must not release retained chrome")
      XCTAssertFalse(backdrop.superview === root)
      XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: single.sequence, tabID: 3))
      chrome.isHidden = true
      let count = geometries().count
      controller.preparePanePresentationHandoff()
      XCTAssertFalse(chrome.isHidden, "Chrome must already paint when native finish releases the surface")
      XCTAssertTrue(backdrop.superview === root)
      XCTAssertEqual(geometries().count, count, "Handoff cannot publish another geometry revision")
      controller.preparePanePresentationHandoff()
      XCTAssertFalse(chrome.isHidden, "A busy native finish can retry the same handoff")
      controller.update(state: incoming, animated: false)
      XCTAssertFalse(chrome.isHidden, "A refresh during handoff must not hide accepted chrome again")
      let mask = try XCTUnwrap((backdrop.layer?.mask as? CAShapeLayer)?.path)
      let viewport = try XCTUnwrap(single.viewportRect?.cgRect)
      XCTAssertFalse(mask.contains(.init(x: viewport.midX, y: viewport.midY)),
        "Refresh must not reinstall the solid drag mask above the retained page")
      controller.setPanePresentationActive(false)
    }
  }

  func testReturnHandoffRestoresBothSplitHeadersWithoutChangingGeometry() throws {
    for axis in [RadiusNativeSplitAxis.horizontal, .vertical] {
      try withShell(native: true) { controller, backdrop, _, geometries in
        let root = try XCTUnwrap(backdrop.superview)
        XCTAssertTrue(controller.setViewportPresentationEnabled(true))
        let state = splitState(axis: axis)
        controller.update(state: state, animated: false)
        let geometry = try XCTUnwrap(geometries().last)
        controller.acknowledgeBrowserCardGeometry(geometry, succeeded: true)
        for id in [1, 2] { XCTAssertTrue(controller.acknowledgeViewportPresentation(sequence: geometry.sequence, tabID: id)) }
        let headers = root.subviews.compactMap { $0 as? RadiusNativeSplitTitleHeader }
        XCTAssertEqual(headers.count, 2)
        let originalFrames = headers.map(\.frame)
        let originalTitles = headers.map { $0.titleLabel.stringValue }
        let count = geometries().count
        for _ in 0..<3 {
          controller.setPanePresentationActive(true)
          XCTAssertTrue(headers.allSatisfy(\.isHidden))
          controller.preparePanePresentationHandoff()
          XCTAssertTrue(headers.allSatisfy { !$0.isHidden }, "Both real headers precede native surface release")
          XCTAssertTrue(headers.allSatisfy { !$0.needsLayout }, "Unhiding alone is not painted title geometry")
          XCTAssertEqual(headers.map(\.frame), originalFrames)
          XCTAssertEqual(headers.map { $0.titleLabel.stringValue }, originalTitles)
          controller.update(state: state, animated: false)
          XCTAssertTrue(headers.allSatisfy { !$0.isHidden }, "Refresh cannot reinstate retained-header hiding")
          controller.setPanePresentationActive(false)
          XCTAssertTrue(headers.allSatisfy { !$0.isHidden })
        }
        XCTAssertEqual(geometries().count, count, "Return handoff is presentation only")
      }
    }
  }

  func testSplitGlassWaitsForExactReceiptOnResizeAndNeverUsesPartialPresentation() throws {
    try withShell(native: true) { controller, backdrop, window, geometries in
      @MainActor func paints(_ point: CGPoint) -> Bool {
        (backdrop.layer?.mask as? CAShapeLayer)?.path?.contains(point) == true
      }
      let state = splitState(axis: .horizontal)
      controller.update(state: state, animated: false)
      let first = try XCTUnwrap(geometries().last), frames = splitFrames(state, first)
      let gap = gutter(frames, axis: .horizontal)
      XCTAssertFalse(paints(gap))
      controller.acknowledgeBrowserCardGeometry(first, succeeded: true)
      XCTAssertTrue(paints(gap))
      window.setContentSize(.init(width: 960, height: 600))
      window.contentView?.layoutSubtreeIfNeeded()
      let resized = try XCTUnwrap(geometries().last)
      let nextGap = gutter(splitFrames(state, resized), axis: .horizontal)
      XCTAssertFalse(paints(nextGap))
      controller.acknowledgeBrowserCardGeometry(first, succeeded: true)
      XCTAssertFalse(paints(nextGap), "An old receipt cannot expose new gutters")
      controller.acknowledgeBrowserCardGeometry(resized, succeeded: true)
      XCTAssertTrue(paints(nextGap))
      let moved = splitState(axis: .horizontal, revision: 2, sizes: [0.7, 0.3])
      controller.update(state: moved, animated: false)
      let movedGeometry = try XCTUnwrap(geometries().last)
      XCTAssertFalse(controller.panePresentationReadyForHandoff, "An edge drop must retain chrome until its geometry is acknowledged")
      controller.acknowledgeBrowserCardGeometry(resized, succeeded: true)
      XCTAssertFalse(controller.panePresentationReadyForHandoff, "An earlier receipt cannot release the edge-drop preview")
      let movedGap = gutter(splitFrames(moved, movedGeometry), axis: .horizontal)
      XCTAssertFalse(paints(movedGap))
      controller.acknowledgeBrowserCardGeometry(movedGeometry, succeeded: true)
      XCTAssertTrue(controller.panePresentationReadyForHandoff)
      XCTAssertTrue(paints(movedGap))
      XCTAssertFalse(paints(nextGap), "The old gutter is now occupied by a pane")
      controller.update(state: splitState(axis: .horizontal, revision: 3, partial: true), animated: false)
      controller.acknowledgeBrowserCardGeometry(try XCTUnwrap(geometries().last), succeeded: true)
      XCTAssertFalse(paints(nextGap), "Incomplete contexts must not authorize glass above guests")
      controller.update(state: .init(nativeLayoutRevision: 4, shellId: "glass", activeTabId: 1,
        singlePaneLayout: .init(layoutRevision: 4, enabled: true, targetWebContentsId: 1),
        tabs: [.init(tabId: 1, title: "Single", active: true)]), animated: false)
      controller.acknowledgeBrowserCardGeometry(try XCTUnwrap(geometries().last), succeeded: true)
      XCTAssertFalse(paints(movedGap), "Closing a split restores the single-card exclusion")
    }
  }

  func testActualCardLayersKeepTheThreePointFocusRingAndClearOuterGlassAtBothScales() throws {
    try withShell { controller, backdrop, _, geometries in
      for axis in [RadiusNativeSplitAxis.horizontal, .vertical] {
        for dark in [false, true] {
          let state = splitState(axis: axis, dark: dark)
          controller.update(state: state, animated: false)
          let geometry = try XCTUnwrap(geometries().last), frames = splitFrames(state, geometry)
          let chrome = try XCTUnwrap(backdrop.superview?.subviews.compactMap {
            $0 as? RadiusNativeBrowserCardChromeView
          }.first)
          // Render the real production layers into owned memory, not a mock
          // plan or a screen capture. Per-pane shadows may contribute a faint
          // alpha, but neither the shared slab nor an opaque inner ring may.
          let focused = frames[1]
          let transparentGap = axis == .horizontal
            ? CGPoint(x: focused.minX - 4.5, y: focused.midY)
            : CGPoint(x: focused.midX, y: focused.minY - 4.5)
          let focusRing = axis == .horizontal
            ? CGPoint(x: focused.minX - 1.5, y: focused.midY)
            : CGPoint(x: focused.midX, y: focused.minY - 1.5)
          for scale in [1, 2] {
            let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
              pixelsWide: Int(chrome.bounds.width)*scale, pixelsHigh: Int(chrome.bounds.height)*scale,
              bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
              colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
            bitmap.size = chrome.bounds.size
            let graphics = try XCTUnwrap(NSGraphicsContext(bitmapImageRep: bitmap))
            let context = graphics.cgContext
            context.translateBy(x: 0, y: chrome.bounds.height)
            context.scaleBy(x: 1, y: -1)
            chrome.layer?.render(in: context)
            func pixel(_ point: CGPoint) throws -> NSColor {
              try XCTUnwrap(bitmap.colorAt(x: Int(point.x*CGFloat(scale)),
                y: Int(point.y*CGFloat(scale)))?.usingColorSpace(.deviceRGB))
            }
            XCTAssertLessThan(try pixel(transparentGap).alphaComponent, 0.25,
              "\(axis), dark=\(dark), \(scale)x: space outside the three-point outline must show glass")
            XCTAssertGreaterThan(try pixel(focusRing).alphaComponent, 0.4, "Keep the active outline")
            XCTAssertLessThan(try pixel(focusRing).alphaComponent, 0.8, "The outline remains translucent")
            for edge in [
              CGPoint(x: focused.minX - 1.5, y: focused.midY),
              CGPoint(x: focused.maxX + 1.5, y: focused.midY),
              CGPoint(x: focused.midX, y: focused.minY - 1.5),
              CGPoint(x: focused.midX, y: focused.maxY + 1.5),
            ] {
              XCTAssertGreaterThan(try pixel(edge).alphaComponent, 0.4,
                "Compact split margins must not clip the active outline at \(edge)")
              XCTAssertLessThan(try pixel(edge).alphaComponent, 0.8)
            }
            XCTAssertLessThan(try pixel(.init(x: focused.midX, y: focused.midY)).alphaComponent, 0.01,
              "Host chrome must not paint over guest pixels")
            XCTAssertGreaterThan(try pixel(.init(x: focused.midX, y: focused.minY + 20)).alphaComponent, 0.99,
              "Each card still supplies an opaque titlebar")
            if let directory = ProcessInfo.processInfo.environment["RADIUS_SPLIT_PADDING_IMAGES"] {
              try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to:
                URL(fileURLWithPath: directory).appendingPathComponent("\(axis)-\(dark ? "dark" : "light")-\(scale)x.png"))
            }
          }
        }
      }
    }
  }

  func testEmptyCanvasWaitsForExactSuccessfulNativeViewportReceipt() throws {
    try withShell(native: true) { controller, backdrop, window, geometries in
      @MainActor func paintsCanvas() -> Bool {
        (backdrop.layer?.mask as? CAShapeLayer)?.path?.contains(.init(x: 500, y: 300)) == true
      }
      let initial = try XCTUnwrap(geometries().last)
      XCTAssertFalse(paintsCanvas())
      controller.acknowledgeBrowserCardGeometry(initial, succeeded: false)
      XCTAssertFalse(paintsCanvas())
      controller.acknowledgeBrowserCardGeometry(initial, succeeded: true)
      XCTAssertFalse(paintsCanvas(), "A duplicate receipt cannot reverse a failure")
      window.setContentSize(.init(width: 920, height: 600))
      window.contentView?.layoutSubtreeIfNeeded()
      let resized = try XCTUnwrap(geometries().last)
      XCTAssertNotEqual(resized.sequence, initial.sequence)
      controller.acknowledgeBrowserCardGeometry(initial, succeeded: true)
      XCTAssertFalse(paintsCanvas(), "Late acknowledgements cannot authorize newer geometry")
      controller.acknowledgeBrowserCardGeometry(resized, succeeded: true)
      XCTAssertTrue(paintsCanvas())
      controller.update(state: .init(nativeLayoutRevision: 2, shellId: "glass", activeTabId: 1,
        singlePaneLayout: .init(layoutRevision: 2, enabled: true, targetWebContentsId: 1),
        tabs: [.init(tabId: 1, title: "Page", active: true)]), animated: false)
      XCTAssertFalse(paintsCanvas(), "Revoke glass coverage immediately when a page owns the canvas")
      let page = try XCTUnwrap(geometries().last)
      controller.acknowledgeBrowserCardGeometry(page, succeeded: true)
      XCTAssertFalse(paintsCanvas())
      controller.update(state: .init(nativeLayoutRevision: 3, shellId: "glass",
        singlePaneLayout: .init(layoutRevision: 3)), animated: false)
      XCTAssertFalse(paintsCanvas(), "Wait for removal of the last page surface")
      controller.acknowledgeBrowserCardGeometry(try XCTUnwrap(geometries().last), succeeded: true)
      XCTAssertTrue(paintsCanvas())
    }
  }

  func testEnvironmentChangesHaveNoImplicitAnimationsAndSolidGroundIsAccessibilityOnly() throws {
    try withShell { _, backdrop, _, _ in
      for dark in [false, true] {
        backdrop.updateTheme(.init(accentColor: .rgb255(255, 0, 255)), dark: dark)
        for active in [false, true] {
          for reduceTransparency in [false, true] {
            for increaseContrast in [false, true] {
              backdrop.applyEnvironment(active: active, reduceTransparency: reduceTransparency,
                increaseContrast: increaseContrast)
              let tint = try XCTUnwrap(backdrop.subviews.compactMap { $0.layer as? CAGradientLayer }.first)
              let ground = try XCTUnwrap(backdrop.glassView.subviews.last)
              XCTAssertEqual(ground.isHidden, !reduceTransparency && !increaseContrast)
              XCTAssertEqual(ground.layer?.backgroundColor?.alpha, 1)
              XCTAssertEqual(backdrop.glassView.effectView.isHidden, reduceTransparency || increaseContrast)
              XCTAssertTrue((tint.colors as? [CGColor] ?? []).allSatisfy { $0.alpha <= 0.12 })
              XCTAssertTrue(tint.animationKeys()?.isEmpty ?? true)
              XCTAssertTrue(ground.layer?.animationKeys()?.isEmpty ?? true)
              XCTAssertEqual(tint.frame, backdrop.bounds)
              XCTAssertEqual(ground.frame, backdrop.bounds)
            }
          }
        }
      }
    }
  }

  func testThemeSanitizesTintWithoutChangingAccentAndPreservesBackdropContrast() {
    let accents: [RadiusNativeRGBA] = [.rgb255(255, 0, 0), .rgb255(0, 255, 0), .rgb255(0, 0, 255),
      .rgb255(124, 92, 255), .white, .black, .clear,
      .init(red: .nan, green: .infinity, blue: -1, alpha: .nan)]
    for accent in accents {
      for opacity in [0.0, 0.12, 1, -1, .nan, .infinity] {
        let theme = RadiusNativeWindowGlassTheme(accentColor: accent, glassTintOpacity: opacity)
        if accent.red.isFinite { XCTAssertEqual(theme.accentColor, accent) }
        for dark in [false, true] {
          for active in [false, true] {
            let paint = theme.paint(dark: dark, active: active, reduceTransparency: false, increaseContrast: false)
            XCTAssertNil(paint.solidGround)
            for stop in paint.tintStops {
              XCTAssertTrue([stop.red, stop.green, stop.blue, stop.alpha].allSatisfy { $0.isFinite && (0...1).contains($0) })
              XCTAssertLessThanOrEqual(stop.alpha, 0.18)
              // Source-over leaves >=82% of the underlying material's local
              // contrast, independently of how saturated the accent is.
              let overWhite = stop.red*stop.alpha + (1-stop.alpha)
              let overBlack = stop.red*stop.alpha
              XCTAssertGreaterThanOrEqual(overWhite-overBlack, 0.82-1e-12)
            }
          }
        }
      }
    }
  }

  func testPartialLoadingAndHiddenTargetsNeverCountAsEmptyCanvas() {
    XCTAssertTrue(RadiusNativeWindowBackdropGeometry.hasEmptyCanvas(.init(shellId: "empty")))
    let occupied: [RadiusNativeBrowserShellState] = [
      .init(shellId: "target", activeTabId: 1),
      .init(shellId: "loading", tabs: [.init(tabId: 1, title: "Loading", loading: true)]),
      .init(shellId: "disabled-target", singlePaneLayout: .init(targetWebContentsId: 1)),
      .init(shellId: "enabled-without-target", singlePaneLayout: .init(enabled: true)),
      .init(shellId: "pending-split", splitLayout: .init(slots: [.init(id: "slot", root: .leaf(id: "cell", tabId: 1))])),
      .init(shellId: "pending-toolbar", splitPaneToolbars: [.init(cellId: "cell", tabId: 1, addressBarPresentation: .init())]),
      .init(shellId: "hidden", browserContentHidden: true),
      .init(shellId: "fullscreen", contentFullscreen: true),
    ]
    for state in occupied { XCTAssertFalse(RadiusNativeWindowBackdropGeometry.hasEmptyCanvas(state), state.shellId) }
  }

  func testTintCompositesOverOwnedLightAndDarkBackgroundsAtBothScales() throws {
    // This verifies native paint/transparency, not WindowServer blur. The
    // background is an owned two-tone fixture; no screen pixels are sampled.
    final class Canvas: NSView {
      override var isFlipped: Bool { true }
      override func draw(_ dirtyRect: NSRect) {
        NSColor(srgbRed: 0.2, green: 0.3, blue: 0.4, alpha: 1).setFill()
        CGRect(x: 0, y: 0, width: bounds.width/2, height: bounds.height).fill()
        NSColor(srgbRed: 0.8, green: 0.85, blue: 0.9, alpha: 1).setFill()
        CGRect(x: bounds.width/2, y: 0, width: bounds.width/2, height: bounds.height).fill()
      }
    }
    try withShell { _, backdrop, window, _ in
      let canvas = Canvas(frame: .init(x: 0, y: 0, width: 400, height: 100))
      // Reparent the actual production tint view so the test background is
      // known; the NSVisualEffectView itself cannot be certified offscreen.
      let tint = try XCTUnwrap(backdrop.subviews.first { $0.layer is CAGradientLayer })
      let originalFrame = tint.frame
      defer { backdrop.addSubview(tint); tint.frame = originalFrame }
      window.contentView?.addSubview(canvas)
      canvas.addSubview(tint); tint.frame = canvas.bounds
      for (name, accent) in [("purple", RadiusNativeRGBA.rgb255(124, 92, 255)), ("green", .rgb255(32, 170, 80))] {
        for dark in [false, true] {
          backdrop.updateTheme(.init(accentColor: accent), dark: dark)
          backdrop.applyEnvironment(active: true, reduceTransparency: false, increaseContrast: false)
          for scale in [1, 2] {
            let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 400*scale,
              pixelsHigh: 100*scale, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
              isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
            bitmap.size = canvas.bounds.size
            canvas.cacheDisplay(in: canvas.bounds, to: bitmap)
            let left = try XCTUnwrap(bitmap.colorAt(x: 100*scale, y: 50*scale)?.usingColorSpace(.deviceRGB))
            let right = try XCTUnwrap(bitmap.colorAt(x: 300*scale, y: 50*scale)?.usingColorSpace(.deviceRGB))
            XCTAssertGreaterThan(right.redComponent-left.redComponent, 0.49)
            XCTAssertGreaterThan(right.greenComponent-left.greenComponent, 0.45)
            XCTAssertGreaterThan(right.blueComponent-left.blueComponent, 0.40)
            if let directory = ProcessInfo.processInfo.environment["RADIUS_GLASS_TINT_IMAGES"] {
              let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
              try png.write(to: URL(fileURLWithPath: directory).appendingPathComponent(
                "\(name)-\(dark ? "dark" : "light")-\(scale)x.png"), options: .withoutOverwriting)
            }
          }
        }
      }
      canvas.removeFromSuperview()
    }
  }
}
