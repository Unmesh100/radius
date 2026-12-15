import CoreGraphics
import Foundation
import XCTest

@testable import RadiusNativeTabs

final class RadiusNativeShellProtocolTests: XCTestCase {
  func testCompactPrivatePresentationSurvivesPreferencesAndOlderWireDefaults() throws {
    let data = try fixtureData(named: "native-shell-protocol-state.generated.json")
    var object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    object["pagePopup"] = true
    object["privateWindow"] = true
    let state = try JSONDecoder().decode(RadiusNativeBrowserShellState.self,
      from: JSONSerialization.data(withJSONObject: object))
    let projected = RadiusNativeSidebarPresentationState(sidebarWidth: 290).applying(to: state)
    XCTAssertTrue(projected.pagePopup)
    XCTAssertTrue(projected.privateWindow)
    object.removeValue(forKey: "pagePopup")
    let legacy = try JSONDecoder().decode(RadiusNativeBrowserShellState.self,
      from: JSONSerialization.data(withJSONObject: object))
    XCTAssertFalse(legacy.pagePopup)
  }

  func testGeneratedStateFixtureRoundTripsEveryWireField() throws {
    let data = try fixtureData(named: "native-shell-protocol-state.generated.json")
    let state = try JSONDecoder().decode(RadiusNativeBrowserShellState.self, from: data)
    XCTAssertEqual(state.protocolVersion, RadiusNativeShellProtocol.version)
    XCTAssertEqual(state.revision, 17)
    XCTAssertEqual(state.nativeRevision, 13)
    XCTAssertEqual(state.nativeLayoutRevision, 5)
    XCTAssertTrue(state.stackSplitTabFavicons)

    let encoded = try JSONEncoder().encode(state)
    let object = try XCTUnwrap(
      JSONSerialization.jsonObject(with: encoded) as? [String: Any]
    )
    assertFields(object, model: "state")


    let tabs = try XCTUnwrap(object["tabs"] as? [[String: Any]])
    assertFields(try XCTUnwrap(tabs.first), model: "tab")

    let groups = try XCTUnwrap(object["tabGroups"] as? [[String: Any]])
    assertFields(try XCTUnwrap(groups.first), model: "tabGroup")
    XCTAssertEqual(groups.first?["nameLoading"] as? Bool, true)
    XCTAssertEqual(groups.first?["nameGeneration"] as? Int, 2)

    let sections = try XCTUnwrap(object["tabSections"] as? [[String: Any]])
    assertFields(try XCTUnwrap(sections.first), model: "tabSection")

    let layout = try XCTUnwrap(object["splitLayout"] as? [String: Any])
    assertFields(layout, model: "tabLayout")
    let slots = try XCTUnwrap(layout["slots"] as? [[String: Any]])
    let slot = try XCTUnwrap(slots.first)
    assertFields(slot, model: "tabSlot")
    let split = try XCTUnwrap(slot["root"] as? [String: Any])
    assertFields(split, model: "tabSlotSplit")
    let children = try XCTUnwrap(split["children"] as? [[String: Any]])
    assertFields(try XCTUnwrap(children.first), model: "tabSlotLeaf")

    let singlePaneLayout = try XCTUnwrap(object["singlePaneLayout"] as? [String: Any])
    assertFields(singlePaneLayout, model: "singlePaneLayout")
    XCTAssertTrue(state.singlePaneLayout.extensionToolbarVisible)
    XCTAssertTrue(state.singlePaneLayout.terminalActionEnabled)
    XCTAssertEqual(state.singlePaneLayout.extensionActions.count, 2)
    XCTAssertEqual(
      state.singlePaneLayout.extensionActions.first?.extensionId,
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    )
    let extensionActions = try XCTUnwrap(singlePaneLayout["extensionActions"] as? [[String: Any]])
    assertFields(try XCTUnwrap(extensionActions.first), model: "extensionAction")
    XCTAssertTrue(state.singlePaneLayout.terminalActionVisible)
    XCTAssertTrue(state.singlePaneLayout.diffActionVisible)
    XCTAssertTrue(state.singlePaneLayout.diffActionEnabled)
    XCTAssertTrue(state.singlePaneLayout.pwaInstallActionVisible)
    XCTAssertTrue(state.singlePaneLayout.pwaInstallActionEnabled)
    XCTAssertEqual(state.singlePaneLayout.pwaInstallAppName, "Radius Test App")

    XCTAssertTrue(state.singlePaneLayout.siteMenuVisible)
    let splitPaneToolbars = try XCTUnwrap(
      object["splitPaneToolbars"] as? [[String: Any]]
    )
    XCTAssertEqual(splitPaneToolbars.count, 2)
    assertFields(try XCTUnwrap(splitPaneToolbars.first), model: "splitPaneToolbar")
    XCTAssertEqual(state.splitPaneToolbars.map(\.cellId), ["cell-primary", "cell-secondary"])
    XCTAssertEqual(state.focusedSplitPaneToolbar?.cellId, "cell-primary")
    XCTAssertEqual(state.focusedSplitPaneToolbar?.tabId, 11)

    let addressBarPresentation = try XCTUnwrap(
      object["addressBarPresentation"] as? [String: Any]
    )
    assertFields(addressBarPresentation, model: "addressBarPresentation")
    XCTAssertEqual(state.addressBarPresentation.tabId, 11)
    XCTAssertEqual(state.addressBarPresentation.displayPathLabel, "Primary")
  }

  func testNativeGeometryEncodesEveryWireField() throws {
    let layout = RadiusNativeBrowserGeometryEngine.layout(
      windowContentBounds: CGRect(x: 0, y: 0, width: 1200, height: 800),
      sidebarWidth: 248,
      sidebarMinimumWidth: 212,
      sidebarMaximumWidth: 360,
      sidebarCollapsed: false,
      contentFullscreen: false,
      input: RadiusNativeSinglePaneLayout(
        layoutRevision: 4,
        enabled: true,
        targetWebContentsId: 11,
        bookmarksVisible: false
      )
    )
    let geometry = RadiusNativeBrowserGeometry(
      shellId: "shell-contract-fixture",
      layoutRevision: 4,
      nativeLayoutRevision: 5,
      sequence: 9,
      layout: layout,
      viewportVisibilityAuthoritative: true,
      managedViewportTargetWebContentsIds: [11],
      visibleViewportTargetWebContentsIds: [11]
    )
    let object = try XCTUnwrap(
      JSONSerialization.jsonObject(with: JSONEncoder().encode(geometry)) as? [String: Any]
    )
    assertFields(object, model: "geometry")
    XCTAssertEqual(object["managedViewportTargetWebContentsIds"] as? [Int], [11])
    XCTAssertEqual(object["visibleViewportTargetWebContentsIds"] as? [Int], [11])
    XCTAssertNotNil(object["mainRendererFrame"] as? [String: Any])
  }

  func testExplicitlyUnsupportedProtocolVersionIsRejected() throws {
    let data = try fixtureData(named: "native-shell-protocol-state.generated.json")
    var object = try XCTUnwrap(
      JSONSerialization.jsonObject(with: data) as? [String: Any]
    )
    object["protocolVersion"] = RadiusNativeShellProtocol.version + 1

    XCTAssertThrowsError(
      try JSONDecoder().decode(
        RadiusNativeBrowserShellState.self,
        from: JSONSerialization.data(withJSONObject: object)
      )
    )
  }

  func testTypedIntentPayloadsCoverTheGeneratedProtocol() throws {
    let rect = CGRect(x: 8, y: 90, width: 210, height: 34)
    let point = CGPoint(x: 28, y: 102)
    let intents: [RadiusNativeShellIntent] = [
      .activateTab(tabId: 11),
      .closeTab(tabId: 11),
      .focusSplitCell(tabId: 11, cellId: "cell-primary"),
      .hoverTab(tabId: 11, anchorRect: rect),
      .leaveTab(tabId: 11),
      .openTabContextMenu(
        tabId: 11,
        groupId: nil,
        anchorRect: rect,
        point: point
      ),
      .openGroupContextMenu(groupId: "group-contract", anchorRect: rect, point: point),
      .openSectionContextMenu(sectionId: "section-contract", collapsed: false, anchorRect: rect, point: point),
      .newTab,
      .setSidebarCollapsed(collapsed: true),
      .closeSplitCell(tabId: 11, cellId: "cell-primary"),
      .navigateBack(tabId: 11),
      .navigateForward(tabId: 11),
      .reloadActiveTab(tabId: 11),
      .focusAddress(tabId: 11),
      .openExtensions(tabId: 11),
      .toggleTerminal(tabId: 11, cellId: nil),
      .openProjectGitDiff(tabId: 11, cellId: "cell-primary"),
      .installPwa(tabId: 11, cellId: "cell-primary"),
      .openBookmarkEditor(tabId: 11, cellId: "cell-primary", anchorRect: rect),
      .openBookmarkBarItem(
        tabId: 11,
        cellId: "cell-primary",
        bookmarkId: "bookmark-contract"
      ),
      .bookmarkBarCommand(
        tabId: 11,
        cellId: "cell-primary",
        bookmarkId: "bookmark-contract",
        command: .rename,
        value: "Renamed bookmark"
      ),
      .openPermissionPrompt(
        tabId: 11,
        cellId: "cell-primary",
        promptId: "permission-contract",
        anchorRect: rect
      ),
      .openSiteMenu(tabId: 11, cellId: "cell-primary", anchorRect: rect),
      .executeExtensionAction(
        tabId: 11,
        cellId: "cell-primary",
        extensionId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        anchorRect: rect
      ),
      .openExtensionActionContextMenu(
        tabId: 11,
        cellId: "cell-primary",
        extensionId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        anchorRect: rect,
        point: point
      ),
      .addProject,
      .clearTabs,
      .openProfileMenu(anchorRect: rect),
      .warmSpace(spaceId: "work"),
      .selectSpace(spaceId: "work"),
      .openSpaceContextMenu(spaceId: "work", anchorRect: rect),
      .reorderSpaces(spaceIds: ["work", "personal"]),
      .cancelSpaceCreation(draftId: "draft-1"),
      .createSpace(draftId: "draft-1", profileId: "work", name: "Research", color: "purple"),
      .openTabSearch(anchorRect: rect),
      .openDownloads(anchorRect: rect),
      .runAppUpdate(updateAction: .downloadUpdate),
      .runUpdate,
      .pageSiteControl(tabId: 11, cellId: "cell-primary", url: "https://example.test", sessionId: "site-menu", command: .refresh),
      .openSplitMenu(tabId: 11, cellId: "cell-primary", anchorRect: rect),
      .splitMenuCommand(
        tabId: 11,
        cellId: "cell-primary",
        command: .select,
        targetTabId: 12
      ),
      .newWorktreeInSection(sectionId: "section-contract"),
      .resizeSidebar(width: 248),
      .resizeSplit(
        sessionId: "split-resize-contract",
        sequence: 1,
        phase: .update,
        splitId: "split-contract",
        beforeIndex: 0,
        sizes: [0.6, 0.4]
      ),
      .tabCommand(tabId: 11, command: .renameTab, value: "Renamed Tab"),
      .groupCommand(
        groupId: "group-contract",
        command: .renameGroup,
        value: "Renamed Group"
      ),
      .tabTearOut(
        operationId: "native-tab-tear-out-contract",
        tabId: 11,
        sequence: 0,
        phase: .begin,
        pointer: point,
        tabRect: rect
      ),
      .reorderTab(
        tabId: 11,
        tabIds: [11, 12],
        targetTabId: 13,
        targetGroupId: nil,
        targetGroupTabIndex: nil,
        targetPinned: false,
        targetPinnedIndex: nil,
        targetPosition: .after,
        index: 2
      ),
      .reorderGroup(
        groupId: "group-contract",
        index: 1,
        targetPinned: false,
        targetSectionIndex: 0
      ),
    ]
    let envelope = RadiusNativeShellIntentEnvelope(
      commandId: "command-contract",
      sourceRevision: 17,
      sourceNativeRevision: 13,
      sourceNativeLayoutRevision: 5,
      shellId: "shell-contract-fixture"
    )

    var emittedActions = Set<String>()
    for intent in intents {
      let payload = intent.jsonObject(envelope: envelope)
      XCTAssertTrue(JSONSerialization.isValidJSONObject(payload))
      let action = try XCTUnwrap(payload["action"] as? String)
      emittedActions.insert(action)
      let actionFields = try XCTUnwrap(RadiusNativeShellProtocol.intentFields[action])
      XCTAssertEqual(
        Set(payload.keys),
        Set(RadiusNativeShellProtocol.intentEnvelopeFields + actionFields),
        "Unexpected fields for \(action)"
      )
    }

    XCTAssertEqual(
      emittedActions,
      Set(RadiusNativeIntentAction.allCases.map(\.rawValue))
    )
  }

  func testGeneratedIntentFixturesMatchTheTypedVocabulary() throws {
    let data = try fixtureData(named: "native-shell-protocol-intents.generated.json")
    let fixtures = try XCTUnwrap(
      JSONSerialization.jsonObject(with: data) as? [[String: Any]]
    )
    let fixtureActions = Set(fixtures.compactMap { $0["action"] as? String })

    XCTAssertEqual(
      fixtureActions,
      Set(RadiusNativeIntentAction.allCases.map(\.rawValue))
    )
    for fixture in fixtures {
      let action = try XCTUnwrap(fixture["action"] as? String)
      let actionFields = try XCTUnwrap(RadiusNativeShellProtocol.intentFields[action])
      XCTAssertEqual(
        Set(fixture.keys),
        Set(RadiusNativeShellProtocol.intentEnvelopeFields + actionFields)
      )
    }
  }

  func testCommandResultsAreVersionedAndRevisionFenced() throws {
    let valid = """
      {
        "protocolVersion": \(RadiusNativeShellProtocol.version),
        "shellId": "shell-contract-fixture",
        "commandId": "command-contract",
        "sourceRevision": 17,
        "sourceNativeRevision": 13,
        "sourceNativeLayoutRevision": 5,
        "status": "accepted",
        "acceptedRevision": 14,
        "acceptedLayoutRevision": 6,
        "message": null
      }
      """.data(using: .utf8)!
    let result = try JSONDecoder().decode(RadiusNativeShellCommandResult.self, from: valid)
    XCTAssertEqual(result.status, .accepted)
    XCTAssertEqual(result.sourceNativeRevision, 13)
    XCTAssertEqual(result.sourceNativeLayoutRevision, 5)
    XCTAssertEqual(result.acceptedRevision, 14)
    XCTAssertEqual(result.acceptedLayoutRevision, 6)
    let encoded = try XCTUnwrap(
      JSONSerialization.jsonObject(with: JSONEncoder().encode(result)) as? [String: Any]
    )
    assertFields(encoded, model: "commandResult")

    let incompatible = """
      {
        "protocolVersion": \(RadiusNativeShellProtocol.version + 1),
        "shellId": "shell-contract-fixture",
        "commandId": "command-contract",
        "sourceRevision": 17,
        "sourceNativeRevision": 13,
        "sourceNativeLayoutRevision": 5,
        "status": "failed",
        "acceptedRevision": null,
        "acceptedLayoutRevision": null,
        "message": "failed"
      }
      """.data(using: .utf8)!
    XCTAssertThrowsError(
      try JSONDecoder().decode(RadiusNativeShellCommandResult.self, from: incompatible)
    )
  }

  private func fixtureData(named name: String) throws -> Data {
    let url = try XCTUnwrap(Bundle.module.resourceURL)
      .appendingPathComponent("Fixtures/\(name)")
    return try Data(contentsOf: url)
  }

  private func assertFields(
    _ object: [String: Any],
    model: String,
    file: StaticString = #filePath,
    line: UInt = #line
  ) {
    XCTAssertEqual(
      Set(object.keys),
      Set(RadiusNativeShellProtocol.modelFields[model] ?? []),
      "Unexpected fields for \(model)",
      file: file,
      line: line
    )
  }
}
