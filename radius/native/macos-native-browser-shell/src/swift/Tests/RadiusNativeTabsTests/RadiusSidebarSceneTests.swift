import CoreGraphics
import XCTest

@testable import RadiusNativeTabs

final class RadiusSidebarSceneTests: XCTestCase {
  func testInterleavedWorktreeGroupsRemainInsideTheirProjectSpace() throws {
    for pinned in [false, true] {
      for collapsed in [false, true] {
        let state = RadiusNativeBrowserShellState(
          shellId: "worktree-spaces", activeTabId: 3,
          tabs: (1...3).map { RadiusNativeTab(tabId: $0, title: "Chat \($0)", active: $0 == 3) },
          tabGroups: [
            RadiusNativeTabGroup(id: "root", name: "Repo", tabIds: [1], pinned: pinned),
            RadiusNativeTabGroup(id: "other", name: "Other", tabIds: [2], pinned: pinned),
            RadiusNativeTabGroup(id: "worktree", name: "Worktree", tabIds: [3], pinned: pinned),
          ],
          tabSections: [
            RadiusNativeTabSection(id: "repo", title: "Repo", groupIds: ["root", "worktree"], collapsed: collapsed),
            RadiusNativeTabSection(id: "other", title: "Other", groupIds: ["other"]),
          ])
        let scene = RadiusSidebarSceneBuilder.build(state: state)
        let worktreeRows = scene.rows.filter { $0.groupId == "worktree" }
        XCTAssertFalse(worktreeRows.isEmpty)
        let otherHeader = try XCTUnwrap(scene.rows.first { $0.kind == .groupHeader && $0.groupId == "other" })
        XCTAssertTrue(worktreeRows.allSatisfy { $0.frame.maxY < otherHeader.frame.minY })
        // A stale collapsed flag from an older build no longer hides a project.
        XCTAssertEqual(scene.rows.filter { $0.kind == .tab }.flatMap(\.tabIds), [1, 3, 2])
        XCTAssertEqual(state.tabGroups.map(\.id), ["root", "other", "worktree"])
        XCTAssertEqual(state.tabs.map(\.tabId), [1, 2, 3])
      }
    }
  }

  func testEmptyProjectsAndTabsChromeMatchRadiusVerticalGeometry() {
    let state = RadiusNativeBrowserShellState(
      shellId: "sidebar",
      activeTabId: 1,
      tabs: [RadiusNativeTab(tabId: 1, title: "New Chat", active: true)]
    )

    let scene = RadiusSidebarSceneBuilder.build(state: state)

    XCTAssertEqual(scene.projectsHeaderTop, 45)
    XCTAssertEqual(scene.pinnedSectionHeight, 0)
    XCTAssertEqual(scene.rows.map(\.frame), [CGRect(x: 8, y: 172, width: 210, height: 34)])
    XCTAssertEqual(
      scene.chromeItems.map(\.id),
      ["projects-empty", "projects-tabs-boundary", "tabs-header", "new-tab"]
    )
    XCTAssertEqual(
      scene.chromeItems.map(\.frame),
      [
        CGRect(x: 8, y: 30, width: 210, height: 88),
        CGRect(x: 8, y: 122, width: 210, height: 8),
        CGRect(x: 8, y: 134, width: 210, height: 30),
        CGRect(x: 8, y: 210, width: 210, height: 34),
      ]
    )
    XCTAssertEqual(scene.scrollContentHeight, 252)
  }

  func testProjectSectionHasNoHeaderRowAboveItsGroups() {
    let tabs = (1...6).map { RadiusNativeTab(tabId: $0, title: "Tab \($0)", active: $0 == 1) }
    let projectGroup = RadiusNativeTabGroup(
      id: "project-group",
      name: "Radius Native",
      tabIds: [5, 6],
      kind: "project-chat",
      managed: true,
      projectId: "radius-native",
      workspaceKind: "project"
    )
    let state = RadiusNativeBrowserShellState(
      shellId: "sidebar-rich",
      activeTabId: 1,
      tabs: tabs,
      tabGroups: [
        RadiusNativeTabGroup(id: "research", name: "Research", tabIds: [2, 3]),
        RadiusNativeTabGroup(id: "archive", name: "Archive", tabIds: [4], collapsed: true),
        projectGroup,
      ],
      tabSections: [
        RadiusNativeTabSection(
          id: "project:radius-native",
          title: "Radius Native",
          groupIds: [projectGroup.id],
          rootPath: "/tmp/radius-native"
        )
      ]
    )

    let scene = RadiusSidebarSceneBuilder.build(state: state)

    XCTAssertEqual(scene.rows.first?.frame.origin.y, 172)
    // The project's folder row takes the place the section header used to occupy.
    XCTAssertEqual(scene.rows.first(where: { $0.id == "group:project-group" })?.frame.origin.y, 370)
    XCTAssertEqual(scene.chromeItems.first(where: { $0.kind == .newTab })?.frame.origin.y, 492)
    XCTAssertEqual(scene.scrollContentHeight, 534)
  }

  func testStaleCollapsedProjectSectionStillShowsItsGroups() {
    let state = RadiusNativeBrowserShellState(
      shellId: "sidebar-collapsed",
      tabs: [RadiusNativeTab(tabId: 1, title: "One")],
      tabGroups: [
        RadiusNativeTabGroup(
          id: "project-group",
          name: "Project",
          tabIds: [1],
          kind: "project-chat",
          managed: true,
          projectId: "project"
        )
      ],
      tabSections: [
        RadiusNativeTabSection(
          id: "project:project",
          title: "Project",
          groupIds: ["project-group"],
          collapsed: true
        )
      ]
    )

    let scene = RadiusSidebarSceneBuilder.build(state: state)

    XCTAssertEqual(scene.rows.filter { $0.kind == .tab }.flatMap(\.tabIds), [1])
    XCTAssertEqual(scene.chromeItems.last?.kind, .newTab)
    XCTAssertEqual(state.tabs.map(\.tabId), [1])
  }

  func testClearTabsCapabilityIsDerivedFromCommittedTabsAndNativePendingState() {
    let state = RadiusNativeBrowserShellState(
      shellId: "sidebar-clear",
      tabs: [
        RadiusNativeTab(tabId: 1, title: "Pinned", pinned: true),
        RadiusNativeTab(tabId: 2, title: "Pinned group"),
        RadiusNativeTab(tabId: 3, title: "Clearable"),
      ],
      tabGroups: [
        RadiusNativeTabGroup(id: "pinned-group", name: "Pinned group", tabIds: [2], pinned: true)
      ]
    )

    XCTAssertEqual(RadiusSidebarSceneBuilder.clearableTabIds(in: state), [3])
    XCTAssertEqual(
      RadiusSidebarSceneBuilder.build(state: state)
        .chromeItems.first(where: { $0.kind == .tabsHeader })?.enabled,
      true
    )
    XCTAssertEqual(
      RadiusSidebarSceneBuilder.build(state: state, clearTabsPending: true)
        .chromeItems.first(where: { $0.kind == .tabsHeader })?.enabled,
      false
    )

    let protectedState = RadiusNativeBrowserShellState(
      shellId: "sidebar-clear-protected",
      tabs: Array(state.tabs.prefix(2)),
      tabGroups: state.tabGroups
    )
    XCTAssertEqual(RadiusSidebarSceneBuilder.clearableTabIds(in: protectedState), [])
    XCTAssertEqual(
      RadiusSidebarSceneBuilder.build(state: protectedState)
        .chromeItems.first(where: { $0.kind == .tabsHeader })?.enabled,
      false
    )
  }
}
