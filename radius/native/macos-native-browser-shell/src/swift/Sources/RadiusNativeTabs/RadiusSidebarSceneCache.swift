import Foundation

/// A bounded, per-window memo of a pure presentation projection. It never owns
/// or mutates browser state, and protocol revisions are still consumed by the
/// controller even when the visual projection is unchanged.
struct RadiusSidebarSceneCache {
  private struct Inputs: Equatable {
    let tabs: [RadiusNativeTab]
    let groups: [RadiusNativeTabGroup]
    let sections: [RadiusNativeTabSection]
    let splitLayout: RadiusNativeTabLayout
    let activeTabId: Int?
    let sidebarWidth: Double
    let floatingOnRight: Bool
    let sidebarOnRight: Bool
    let projectsCollapsed: Bool
    let style: RadiusNativeTabStyle
    let previewEmptyGroupIds: Set<String>
    let clearTabsPending: Bool

    init(state: RadiusNativeBrowserShellState, style: RadiusNativeTabStyle,
         previewEmptyGroupIds: Set<String>, clearTabsPending: Bool) {
      // Includes the transitive inputs of SidebarScene -> TabScene -> TabLayout.
      // New dependencies in those builders must be added here and to the
      // invalidation tests. Appearance is applied by views, not baked into rows.
      tabs = state.tabs
      groups = state.tabGroups
      sections = state.tabSections
      splitLayout = state.splitLayout
      activeTabId = state.activeTabId
      sidebarWidth = state.sidebarWidth
      floatingOnRight = state.sidebarOnRight && state.sidebarCollapsed
      sidebarOnRight = state.sidebarOnRight
      projectsCollapsed = state.projectsCollapsed
      self.style = style
      self.previewEmptyGroupIds = previewEmptyGroupIds
      self.clearTabsPending = clearTabsPending
    }
  }

  private var lastInputs: Inputs?
  private var lastScene: RadiusSidebarScene?
  private(set) var debugBuildCount = 0

  mutating func build(
    state: RadiusNativeBrowserShellState,
    style: RadiusNativeTabStyle = .radius,
    previewEmptyGroupIds: Set<String> = [],
    clearTabsPending: Bool = false
  ) -> RadiusSidebarScene {
    let inputs = Inputs(state: state, style: style,
                        previewEmptyGroupIds: previewEmptyGroupIds,
                        clearTabsPending: clearTabsPending)
    if inputs == lastInputs, let lastScene { return lastScene }
    let scene = RadiusSidebarSceneBuilder.build(
      state: state, style: style, previewEmptyGroupIds: previewEmptyGroupIds,
      clearTabsPending: clearTabsPending
    )
    lastInputs = inputs
    lastScene = scene
    debugBuildCount += 1
    return scene
  }

  mutating func reset() {
    lastInputs = nil
    lastScene = nil
  }
}
