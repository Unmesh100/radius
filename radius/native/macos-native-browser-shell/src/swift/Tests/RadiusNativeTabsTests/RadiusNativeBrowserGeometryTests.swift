import CoreGraphics
import XCTest
@testable import RadiusNativeTabs

final class RadiusNativeBrowserGeometryTests: XCTestCase {
  func testPopupHasCompactChromeWithoutSidebarOrBrowserCardInsets() {
    for width in [320.0, 800.0] {
      let bounds = CGRect(x: 0, y: 0, width: width, height: 600)
      let layout = RadiusNativeBrowserGeometryEngine.layout(
        windowContentBounds: bounds, sidebarWidth: 248,
        sidebarMinimumWidth: 212, sidebarMaximumWidth: 360,
        sidebarCollapsed: false, contentFullscreen: false,
        sidebarNavigation: true, pagePopup: true,
        input: .init(enabled: true, targetWebContentsId: 17, bookmarksVisible: true,
          extensionToolbarVisible: true, terminalActionVisible: true, diffActionVisible: true,
          pwaInstallActionVisible: true, bookmarkActionVisible: true, siteMenuVisible: true))
      XCTAssertNil(layout.sidebarFrame)
      XCTAssertEqual(layout.browserCardFrame, bounds)
      XCTAssertEqual(layout.toolbarFrame?.height, 34)
      XCTAssertEqual(layout.viewportRect, CGRect(x: 0, y: 34, width: width, height: 566))
      XCTAssertEqual(layout.addressBarFrame, CGRect(x: 0, y: 0, width: width, height: 33))
      XCTAssertEqual(layout.siteControlFrame, CGRect(x: 7, y: 4.5, width: 24, height: 24))
      XCTAssertNil(layout.bookmarkControlFrame)
      XCTAssertNil(layout.splitControlFrame)
      XCTAssertNil(layout.extensionToolbarFrame)
      XCTAssertNil(layout.pwaControlFrame)
      XCTAssertNil(layout.terminalControlFrame)
      XCTAssertNil(layout.diffControlFrame)
      XCTAssertNil(layout.bookmarksFrame)
      XCTAssertGreaterThan(layout.omniboxSurfaceFrame?.width ?? 0, 0)
      XCTAssertEqual(layout.targetWebContentsId, 17)
    }
  }

  func testPopupFullscreenStillBelongsToTheExactNativeTarget() {
    let bounds = CGRect(x: 0, y: 0, width: 320, height: 240)
    let layout = RadiusNativeBrowserGeometryEngine.layout(
      windowContentBounds: bounds, sidebarWidth: 248,
      sidebarMinimumWidth: 212, sidebarMaximumWidth: 360,
      sidebarCollapsed: false, contentFullscreen: true,
      contentFullscreenWebContentsId: 23, pagePopup: true,
      input: .init(enabled: true, targetWebContentsId: 17))
    XCTAssertNil(layout.toolbarFrame)
    XCTAssertNil(layout.sidebarFrame)
    XCTAssertEqual(layout.targetWebContentsId, 23)
    XCTAssertEqual(layout.viewportRect, bounds)
  }

  func testSplitPaneChromeDerivesToolbarContentBoundsFromPaneAxioms() {
    XCTAssertEqual(
      RadiusNativeSplitPaneChromeGeometry.addressBarFrame(
        paneFrame: CGRect(x: 100, y: 40, width: 420, height: 300)
      ),
      CGRect(x: 107, y: 44, width: 406, height: 31)
    )
  }

  func testExpandedSidebarSinglePaneGeometryMatchesRendererAxioms() {
    let layout = makeLayout(
      sidebarWidth: 248,
      bookmarksVisible: false,
      extensionToolbarVisible: true,
      extensionActionCount: 2,
      terminalActionVisible: true,
      diffActionVisible: true
    )

    XCTAssertTrue(layout.enabled)
    XCTAssertEqual(layout.targetWebContentsId, 11)
    XCTAssertEqual(layout.sidebarFrame, CGRect(x: 0, y: 0, width: 248, height: 800))
    XCTAssertEqual(layout.browserCardFrame, CGRect(x: 254, y: 6, width: 946, height: 788))
    XCTAssertEqual(layout.toolbarFrame, CGRect(x: 254, y: 6, width: 946, height: 38))
    XCTAssertEqual(layout.addressBarFrame, CGRect(x: 260, y: 9, width: 934, height: 31))
    XCTAssertEqual(layout.omniboxActivationFrame, CGRect(x: 396, y: 9, width: 552, height: 31))
    XCTAssertEqual(layout.splitControlFrame, CGRect(x: 1004, y: 12.5, width: 24, height: 24))
    XCTAssertEqual(layout.terminalControlFrame, CGRect(x: 1132, y: 10.5, width: 28, height: 28))
    XCTAssertEqual(layout.diffControlFrame, CGRect(x: 1166, y: 10.5, width: 28, height: 28))
    XCTAssertNil(layout.bookmarksFrame)
    XCTAssertEqual(layout.viewportRect, CGRect(x: 254, y: 44, width: 946, height: 750))
  }

  func testCollapsedSidebarRemovesOnlyItsOccupiedWidth() {
    let layout = makeLayout(sidebarWidth: 248, sidebarCollapsed: true)

    XCTAssertNil(layout.sidebarFrame)
    XCTAssertEqual(layout.browserCardFrame, CGRect(x: 6, y: 6, width: 1194, height: 788))
    XCTAssertEqual(layout.viewportRect, CGRect(x: 6, y: 44, width: 1194, height: 750))
  }



  func testBookmarksExtendChromeStackByThirtyFivePixels() {
    let layout = makeLayout(sidebarWidth: 248, bookmarksVisible: true)

    XCTAssertEqual(layout.toolbarFrame, CGRect(x: 254, y: 6, width: 946, height: 37))
    XCTAssertEqual(layout.bookmarksFrame, CGRect(x: 254, y: 43, width: 946, height: 36))
    XCTAssertEqual(layout.viewportRect, CGRect(x: 254, y: 79, width: 946, height: 715))
  }

  func testHtmlFullscreenOwnsTheCompleteWindow() {
    let layout = makeLayout(sidebarWidth: 248, contentFullscreen: true)

    XCTAssertNil(layout.sidebarFrame)
    XCTAssertNil(layout.toolbarFrame)
    XCTAssertNil(layout.addressBarFrame)
    XCTAssertEqual(layout.browserCardFrame, CGRect(x: 0, y: 0, width: 1206, height: 800))
    XCTAssertEqual(layout.viewportRect, CGRect(x: 0, y: 0, width: 1206, height: 800))
  }

  func testExactHtmlFullscreenOwnerGetsFullWindowGeometryWhenSplitLayoutDisablesSinglePane() {
    let layout = RadiusNativeBrowserGeometryEngine.layout(
      windowContentBounds: CGRect(x: 0, y: 0, width: 1200, height: 800),
      sidebarWidth: 248,
      sidebarMinimumWidth: 212,
      sidebarMaximumWidth: 360,
      sidebarCollapsed: false,
      contentFullscreen: true,
      contentFullscreenWebContentsId: 12,
      input: RadiusNativeSinglePaneLayout(
        layoutRevision: 7,
        enabled: false,
        targetWebContentsId: nil
      )
    )

    XCTAssertTrue(layout.enabled)
    XCTAssertEqual(layout.targetWebContentsId, 12)
    XCTAssertEqual(layout.browserCardFrame, CGRect(x: 0, y: 0, width: 1200, height: 800))
    XCTAssertEqual(layout.viewportRect, CGRect(x: 0, y: 0, width: 1200, height: 800))
    XCTAssertNil(layout.sidebarFrame)
    XCTAssertNil(layout.toolbarFrame)
  }

  func testUnsupportedLayoutEmitsAReleaseGeometry() {
    let layout = makeLayout(sidebarWidth: 248, enabled: false)

    XCTAssertFalse(layout.enabled)
    XCTAssertNil(layout.targetWebContentsId)
    XCTAssertEqual(layout.sidebarFrame, CGRect(x: 0, y: 0, width: 248, height: 800))
    XCTAssertEqual(layout.browserCardFrame, CGRect(x: 254, y: 6, width: 946, height: 788))
    XCTAssertNil(layout.viewportRect)
  }

  func testDisabledNativeSplitControlDoesNotPublishAnAppKitFrame() {
    let layout = makeLayout(
      sidebarWidth: 248,
      nativeSplitControlEnabled: false
    )

    XCTAssertNil(layout.splitControlFrame)
  }

  func testSplitAlignsWithSinglePaneEdgesAndPreservesTheResizeLane() throws {
    for axis in [RadiusNativeSplitAxis.horizontal, .vertical] {
      for collapsed in [false, true] {
        for size in [CGSize(width: 900, height: 600), CGSize(width: 1206, height: 800)] {
          for weights in [[0.5, 0.5], [0.3, 0.7]] {
            let bounds = CGRect(origin: .zero, size: size)
            let geometry = RadiusNativeBrowserGeometryEngine.layout(
              windowContentBounds: bounds, sidebarWidth: 248,
              sidebarMinimumWidth: 212, sidebarMaximumWidth: 360,
              sidebarCollapsed: collapsed, contentFullscreen: false, input: .init())
            let card = try XCTUnwrap(geometry.browserCardFrame)
            let split = RadiusNativeSplitPaneGeometryEngine.layoutWithDividers(
              browserCardFrame: card,
              splitLayout: .init(slots: [.init(id: "slot", root: .split(
                id: "split", axis: axis,
                children: [.leaf(id: "left", tabId: 11), .leaf(id: "right", tabId: 12)],
                sizes: weights))], activeSlotId: "slot", focusedCellId: "right"),
              activeTabId: 12)
            XCTAssertEqual(split.panes.count, 2)
            let first = try XCTUnwrap(split.panes.first)
            let last = try XCTUnwrap(split.panes.last)
            let perimeter = first.frame.union(last.frame)
            XCTAssertEqual(perimeter.minX - (geometry.sidebarFrame?.maxX ?? 0), 6)
            XCTAssertEqual(perimeter.minX, card.minX)
            XCTAssertEqual(perimeter.minY, card.minY)
            XCTAssertEqual(bounds.maxX - perimeter.maxX, 9)
            XCTAssertEqual(perimeter.maxY, card.maxY)
            XCTAssertEqual(split.panes.map(\.focused), [false, true])
            let divider = try XCTUnwrap(split.dividers.first)
            if axis == .horizontal {
              XCTAssertEqual(divider.frame.width, 8)
              XCTAssertEqual(last.frame.minX - first.frame.maxX, 14)
            } else {
              XCTAssertEqual(divider.frame.height, 8)
              XCTAssertEqual(last.frame.minY - first.frame.maxY, 14)
            }
          }
        }
      }
    }
  }

  func testHorizontalSplitPaneGeometryUsesCompactOuterPaddingAndResizeLane() {
    let panes = RadiusNativeSplitPaneGeometryEngine.layout(
      browserCardFrame: CGRect(x: 254, y: 6, width: 946, height: 788),
      splitLayout: RadiusNativeTabLayout(
        slots: [
          RadiusNativeTabSlot(
            id: "slot-1",
            root: .split(
              id: "split-1",
              axis: .horizontal,
              children: [
                .leaf(id: "cell-1", tabId: 11),
                .leaf(id: "cell-2", tabId: 12),
              ],
              sizes: [0.5, 0.5]
            )
          )
        ],
        activeSlotId: "slot-1",
        focusedCellId: "cell-2"
      ),
      activeTabId: 12
    )

    XCTAssertEqual(panes, [
      RadiusNativeSplitPaneGeometry(
        cellId: "cell-1",
        tabId: 11,
        frame: CGRect(x: 254, y: 6, width: 466, height: 788),
        focused: false
      ),
      RadiusNativeSplitPaneGeometry(
        cellId: "cell-2",
        tabId: 12,
        frame: CGRect(x: 734, y: 6, width: 463, height: 788),
        focused: true
      ),
    ])
  }

  func testNestedSplitPaneGeometryUsesAuthoritativeWeights() {
    let panes = RadiusNativeSplitPaneGeometryEngine.layout(
      browserCardFrame: CGRect(x: 0, y: 0, width: 620, height: 420),
      splitLayout: RadiusNativeTabLayout(
        slots: [
          RadiusNativeTabSlot(
            id: "slot-1",
            root: .split(
              id: "split-horizontal",
              axis: .horizontal,
              children: [
                .leaf(id: "cell-1", tabId: 11),
                .split(
                  id: "split-vertical",
                  axis: .vertical,
                  children: [
                    .leaf(id: "cell-2", tabId: 12),
                    .leaf(id: "cell-3", tabId: 13),
                  ],
                  sizes: [1, 3]
                ),
              ],
              sizes: [1, 1]
            )
          )
        ],
        activeSlotId: "slot-1",
        focusedCellId: "cell-3"
      ),
      activeTabId: 13
    )

    XCTAssertEqual(panes[0].frame, CGRect(x: 0, y: 0, width: 303, height: 420))
    XCTAssertEqual(panes[1].frame, CGRect(x: 317, y: 0, width: 300, height: 100))
    XCTAssertEqual(panes[2].frame, CGRect(x: 317, y: 114, width: 300, height: 306))
    XCTAssertEqual(panes.map(\.focused), [false, false, true])
  }

  func testSinglePaneDoesNotProduceSplitChromeGeometry() {
    let panes = RadiusNativeSplitPaneGeometryEngine.layout(
      browserCardFrame: CGRect(x: 0, y: 0, width: 620, height: 420),
      splitLayout: RadiusNativeTabLayout(
        slots: [
          RadiusNativeTabSlot(
            id: "slot-1",
            root: .leaf(id: "cell-1", tabId: 11)
          )
        ],
        activeSlotId: "slot-1",
        focusedCellId: "cell-1"
      )
    )

    XCTAssertTrue(panes.isEmpty)
  }

  func testActiveTabProvidesTheFocusFallbackWhenTheLayoutHasNoFocusedCell() {
    let panes = RadiusNativeSplitPaneGeometryEngine.layout(
      browserCardFrame: CGRect(x: 0, y: 0, width: 620, height: 420),
      splitLayout: RadiusNativeTabLayout(
        slots: [
          RadiusNativeTabSlot(
            id: "slot-1",
            root: .split(
              id: "split-1",
              axis: .horizontal,
              children: [
                .leaf(id: "cell-1", tabId: 11),
                .leaf(id: "cell-2", tabId: 12),
              ],
              sizes: nil
            )
          )
        ],
        activeSlotId: "slot-1",
        focusedCellId: nil
      ),
      activeTabId: 12
    )

    XCTAssertEqual(panes.map(\.focused), [false, true])
  }

  func testFocusedSplitToolbarContextRequiresExactNativeIdentity() {
    let panes = [
      RadiusNativeSplitPaneGeometry(
        cellId: "cell-1",
        tabId: 11,
        frame: CGRect(x: 9, y: 9, width: 294, height: 402),
        focused: false
      ),
      RadiusNativeSplitPaneGeometry(
        cellId: "cell-2",
        tabId: 12,
        frame: CGRect(x: 320, y: 9, width: 288, height: 402),
        focused: true
      ),
    ]
    let presentation = RadiusNativeFocusedSplitPaneToolbar(
      presentationRevision: 9,
      cellId: "cell-2",
      tabId: 12,
      addressBarPresentation: RadiusNativeAddressBarPresentation(
        tabId: 12,
        url: "https://example.test/focused"
      ))

    let context = RadiusNativeFocusedSplitPaneToolbarResolver.resolve(
      presentation: presentation,
      panes: panes,
      activeTabId: 12,
      contentFullscreen: false
    )
    XCTAssertEqual(context?.pane, panes[1])
    XCTAssertEqual(context?.showsSidebarToggle, false)
    XCTAssertEqual(context?.addressBarFrame, CGRect(x: 327, y: 13, width: 274, height: 31))
    XCTAssertEqual(context?.navigationFrame, CGRect(x: 327, y: 14.5, width: 96, height: 28))
    XCTAssertEqual(context?.toolbarGeometry.omniboxSurfaceFrame?.minX, 429)

    XCTAssertEqual(
      context?.toolbarGeometry.closeSplitControlFrame,
      CGRect(x: 573, y: 14.5, width: 28, height: 28)
    )


    XCTAssertNil(RadiusNativeFocusedSplitPaneToolbarResolver.resolve(
      presentation: presentation,
      panes: panes,
      activeTabId: 11,
      contentFullscreen: false
    ))
    XCTAssertNil(RadiusNativeFocusedSplitPaneToolbarResolver.resolve(
      presentation: RadiusNativeFocusedSplitPaneToolbar(
        cellId: "cell-1",
        tabId: 12,
        addressBarPresentation: RadiusNativeAddressBarPresentation(tabId: 12)
      ),
      panes: panes,
      activeTabId: 12,
      contentFullscreen: false
    ))
    XCTAssertNil(RadiusNativeFocusedSplitPaneToolbarResolver.resolve(
      presentation: RadiusNativeFocusedSplitPaneToolbar(
        cellId: "cell-2",
        tabId: 12,
        addressBarPresentation: RadiusNativeAddressBarPresentation(tabId: 11)
      ),
      panes: panes,
      activeTabId: 12,
      contentFullscreen: false
    ))
    XCTAssertNil(RadiusNativeFocusedSplitPaneToolbarResolver.resolve(
      presentation: presentation,
      panes: panes,
      activeTabId: 12,
      contentFullscreen: true
    ))
  }

  func testPluralSplitToolbarContextsPreservePaneOrderAndIdentity() {
    let panes = [
      RadiusNativeSplitPaneGeometry(
        cellId: "cell-1",
        tabId: 11,
        frame: CGRect(x: 9, y: 9, width: 294, height: 402),
        focused: false
      ),
      RadiusNativeSplitPaneGeometry(
        cellId: "cell-2",
        tabId: 12,
        frame: CGRect(x: 320, y: 9, width: 288, height: 402),
        focused: true
      ),
    ]
    let presentations = [
      RadiusNativeFocusedSplitPaneToolbar(
        presentationRevision: 10,
        cellId: "cell-1",
        tabId: 11,
        addressBarPresentation: RadiusNativeAddressBarPresentation(
          tabId: 11,
          url: "https://example.test/inactive"
        )
      ),
      RadiusNativeFocusedSplitPaneToolbar(
        presentationRevision: 10,
        cellId: "cell-2",
        tabId: 12,
        addressBarPresentation: RadiusNativeAddressBarPresentation(
          tabId: 12,
          url: "https://example.test/focused"
        ),
        splitActionVisible: true
      ),
      RadiusNativeFocusedSplitPaneToolbar(
        presentationRevision: 10,
        cellId: "cell-2",
        tabId: 12,
        addressBarPresentation: RadiusNativeAddressBarPresentation(tabId: 12)
      ),
    ]

    let contexts = RadiusNativeFocusedSplitPaneToolbarResolver.resolveAll(
      presentations: presentations,
      panes: panes,
      contentFullscreen: false
    )
    XCTAssertEqual(contexts.map(\.presentation.cellId), ["cell-1", "cell-2"])
    XCTAssertEqual(contexts.map(\.pane), panes)
    XCTAssertTrue(contexts[0].showsSidebarToggle)
    XCTAssertFalse(contexts[1].showsSidebarToggle)
    XCTAssertFalse(contexts[0].presentation.splitActionVisible)
    XCTAssertTrue(contexts[1].presentation.splitActionVisible)
    XCTAssertTrue(RadiusNativeFocusedSplitPaneToolbarResolver.resolveAll(
      presentations: presentations,
      panes: panes,
      contentFullscreen: true
    ).isEmpty)
  }

  func testSplitViewportGeometryUsesAppKitPaneFramesAndPerPaneChromeStacks() {
    let panes = [
      RadiusNativeSplitPaneGeometry(
        cellId: "cell-1",
        tabId: 11,
        frame: CGRect(x: 263, y: 15, width: 457, height: 770),
        focused: false
      ),
      RadiusNativeSplitPaneGeometry(
        cellId: "cell-2",
        tabId: 12,
        frame: CGRect(x: 734, y: 15, width: 457, height: 770),
        focused: true
      ),
    ]
    let contexts = RadiusNativeFocusedSplitPaneToolbarResolver.resolveAll(
      presentations: [
        RadiusNativeFocusedSplitPaneToolbar(
          cellId: "cell-1",
          tabId: 11,
          bookmarksVisible: false,
          addressBarPresentation: RadiusNativeAddressBarPresentation(tabId: 11)
        ),
        RadiusNativeFocusedSplitPaneToolbar(
          cellId: "cell-2",
          tabId: 12,
          bookmarksVisible: true,
          addressBarPresentation: RadiusNativeAddressBarPresentation(tabId: 12)
        ),
      ],
      panes: panes,
      contentFullscreen: false
    )

    let viewports = RadiusNativeSplitViewportGeometryEngine.layout(
      panes: panes,
      toolbarContexts: contexts,
      contentFullscreen: false
    )

    XCTAssertEqual(viewports.map(\.cellId), ["cell-1", "cell-2"])
    XCTAssertEqual(viewports.map(\.targetWebContentsId), [11, 12])
    XCTAssertEqual(
      viewports.map(\.viewportRect.cgRect),
      [
        CGRect(x: 264, y: 54, width: 455, height: 730),
        CGRect(x: 735, y: 89, width: 455, height: 695),
      ]
    )
  }

  func testSplitViewportGeometryFallsBackAsOneSetForUnsupportedOrMissingPane() {
    let panes = [
      RadiusNativeSplitPaneGeometry(
        cellId: "cell-1",
        tabId: 11,
        frame: CGRect(x: 9, y: 9, width: 294, height: 402),
        focused: false
      ),
      RadiusNativeSplitPaneGeometry(
        cellId: "cell-2",
        tabId: 12,
        frame: CGRect(x: 320, y: 9, width: 288, height: 402),
        focused: true
      ),
    ]
    let incompleteContexts = RadiusNativeFocusedSplitPaneToolbarResolver.resolveAll(
      presentations: [
        RadiusNativeFocusedSplitPaneToolbar(
          cellId: "cell-1",
          tabId: 11,
          addressBarPresentation: RadiusNativeAddressBarPresentation(tabId: 11)
        ),
      ],
      panes: panes,
      contentFullscreen: false
    )
    XCTAssertTrue(RadiusNativeSplitViewportGeometryEngine.layout(
      panes: panes,
      toolbarContexts: incompleteContexts,
      contentFullscreen: false
    ).isEmpty)

    let ineligibleContexts = RadiusNativeFocusedSplitPaneToolbarResolver.resolveAll(
      presentations: [
        RadiusNativeFocusedSplitPaneToolbar(
          cellId: "cell-1",
          tabId: 11,
          addressBarPresentation: RadiusNativeAddressBarPresentation(tabId: 11)
        ),
        RadiusNativeFocusedSplitPaneToolbar(
          cellId: "cell-2",
          tabId: 12,
          viewportHostingEligible: false,
          addressBarPresentation: RadiusNativeAddressBarPresentation(tabId: 12)
        ),
      ],
      panes: panes,
      contentFullscreen: false
    )
    XCTAssertTrue(RadiusNativeSplitViewportGeometryEngine.layout(
      panes: panes,
      toolbarContexts: ineligibleContexts,
      contentFullscreen: false
    ).isEmpty)
  }

  private func makeLayout(
    sidebarWidth: CGFloat,
    sidebarCollapsed: Bool = false,
    contentFullscreen: Bool = false,
    enabled: Bool = true,
    bookmarksVisible: Bool = false,
    extensionToolbarVisible: Bool = false,
    extensionActionCount: Int = 0,
    terminalActionVisible: Bool = false,
    diffActionVisible: Bool = false,

    siteMenuVisible: Bool = true,
    nativeSplitControlEnabled: Bool = true
  ) -> RadiusNativeBrowserGeometryLayout {
    RadiusNativeBrowserGeometryEngine.layout(
      windowContentBounds: CGRect(x: 17, y: 22, width: 1206, height: 800),
      sidebarWidth: sidebarWidth,
      sidebarMinimumWidth: 212,
      sidebarMaximumWidth: 360,
      sidebarCollapsed: sidebarCollapsed,
      contentFullscreen: contentFullscreen,
      nativeSplitControlEnabled: nativeSplitControlEnabled,
      input: RadiusNativeSinglePaneLayout(
        layoutRevision: 7,
        enabled: enabled,
        targetWebContentsId: enabled ? 11 : nil,
        bookmarksVisible: bookmarksVisible,
        extensionToolbarVisible: extensionToolbarVisible,
        extensionActions: (0..<extensionActionCount).map { index in
          RadiusNativeExtensionAction(
            extensionId: "extension-\(index)",
            extensionName: "Extension \(index)",
            toolbarOrder: index
          )
        },
        terminalActionVisible: terminalActionVisible,
        diffActionVisible: diffActionVisible,

        siteMenuVisible: siteMenuVisible
      )
    )
  }
}
