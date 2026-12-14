import CoreGraphics
import Foundation

public enum RadiusNativeTabTearOutPhase: String, Sendable {
  case begin
  case update
  case commit
  case cancel
}

public enum RadiusNativeSplitResizePhase: String, Sendable {
  case begin
  case update
  case commit
  case cancel
}

public struct RadiusNativeShellIntentEnvelope: Equatable, Sendable {
  public let commandId: String
  public let sourceRevision: Int
  public let sourceNativeRevision: Int
  public let sourceNativeLayoutRevision: Int
  public let shellId: String

  init(
    commandId: String = UUID().uuidString,
    sourceRevision: Int,
    sourceNativeRevision: Int,
    sourceNativeLayoutRevision: Int,
    shellId: String
  ) {
    self.commandId = commandId
    self.sourceRevision = sourceRevision
    self.sourceNativeRevision = sourceNativeRevision
    self.sourceNativeLayoutRevision = sourceNativeLayoutRevision
    self.shellId = shellId
  }

  /// Command identity is independent of the presentation fence. A queued menu
  /// action must keep its opening envelope, never acquire a newer row's fence.
  func isCurrent(in state: RadiusNativeBrowserShellState) -> Bool {
    shellId == state.shellId && sourceRevision == state.revision &&
      sourceNativeRevision == state.nativeRevision &&
      sourceNativeLayoutRevision == state.nativeLayoutRevision
  }
}

public enum RadiusNativeShellIntent: Sendable {
  case activateTab(tabId: Int)
  case closeTab(tabId: Int)
  case focusSplitCell(tabId: Int, cellId: String)
  case closeSplitCell(tabId: Int, cellId: String)
  case hoverTab(tabId: Int, anchorRect: CGRect)
  case leaveTab(tabId: Int)
  case openTabContextMenu(
    tabId: Int,
    groupId: String?,
    anchorRect: CGRect,
    point: CGPoint
  )
  case openGroupContextMenu(groupId: String, anchorRect: CGRect, point: CGPoint)
  case openSectionContextMenu(sectionId: String, collapsed: Bool, anchorRect: CGRect, point: CGPoint)
  case newTab
  case setSidebarCollapsed(collapsed: Bool)
  case navigateBack(tabId: Int)
  case navigateForward(tabId: Int)
  case reloadActiveTab(tabId: Int)
  case focusAddress(tabId: Int)
  case openExtensions(tabId: Int)
  case toggleTerminal(tabId: Int, cellId: String?, focusIfOpen: Bool = false)
  case openProjectGitDiff(tabId: Int, cellId: String?)
  case installPwa(tabId: Int, cellId: String?)
  case openBookmarkEditor(tabId: Int, cellId: String?, anchorRect: CGRect)
  case openBookmarkBarItem(tabId: Int, cellId: String?, bookmarkId: String)
  case bookmarkBarCommand(
    tabId: Int,
    cellId: String?,
    bookmarkId: String?,
    command: RadiusNativeBookmarkBarCommand,
    value: String? = nil
  )
  case openPermissionPrompt(tabId: Int, cellId: String?, promptId: String, anchorRect: CGRect)
  case openSiteMenu(tabId: Int, cellId: String?, anchorRect: CGRect)
  case pageSiteControl(tabId: Int, cellId: String?, url: String, sessionId: String, command: RadiusNativePageSiteControlCommand)
  case executeExtensionAction(
    tabId: Int,
    cellId: String?,
    extensionId: String,
    anchorRect: CGRect
  )
  case openExtensionActionContextMenu(
    tabId: Int,
    cellId: String?,
    extensionId: String,
    anchorRect: CGRect,
    point: CGPoint
  )
  case openSplitMenu(tabId: Int, cellId: String?, anchorRect: CGRect)
  case splitMenuCommand(
    tabId: Int,
    cellId: String?,
    command: RadiusNativeSplitMenuAction,
    targetTabId: Int?
  )
  case addProject
  case clearTabs
  case openProfileMenu(anchorRect: CGRect)
  case openSpaceContextMenu(spaceId: String, anchorRect: CGRect)
  case reorderSpaces(spaceIds: [String])
  case warmSpace(spaceId: String)
  case selectSpace(spaceId: String)
  case createSpace(draftId: String, profileId: String, name: String, color: String)
  case cancelSpaceCreation(draftId: String)
  case openTabSearch(anchorRect: CGRect)
  case openDownloads(anchorRect: CGRect)
  case runAppUpdate(updateAction: RadiusNativeAppUpdateAction)
  case runUpdate
  case newWorktreeInSection(sectionId: String)
  case resizeSidebar(width: Double)
  case resizeSplit(
    sessionId: String,
    sequence: Int,
    phase: RadiusNativeSplitResizePhase,
    splitId: String,
    beforeIndex: Int,
    sizes: [Double]
  )
  case tabCommand(tabId: Int, command: RadiusNativeTabCommand, value: String? = nil)
  case groupCommand(groupId: String, command: RadiusNativeGroupCommand, value: String? = nil)
  case tabTearOut(
    operationId: String,
    tabId: Int,
    sequence: Int,
    phase: RadiusNativeTabTearOutPhase,
    pointer: CGPoint,
    tabRect: CGRect
  )
  case reorderTab(
    tabId: Int,
    tabIds: [Int],
    targetTabId: Int,
    targetGroupId: String?,
    targetGroupTabIndex: Int?,
    targetPinned: Bool,
    targetPinnedIndex: Int?,
    targetPosition: RadiusNativeDropPosition,
    index: Int
  )
  case reorderGroup(
    groupId: String,
    index: Int,
    targetPinned: Bool,
    targetSectionIndex: Int
  )

  public var action: RadiusNativeIntentAction {
    switch self {
    case .activateTab: .activateTab
    case .closeTab: .closeTab
    case .focusSplitCell: .focusSplitCell
    case .closeSplitCell: .closeSplitCell
    case .hoverTab: .hoverTab
    case .leaveTab: .leaveTab
    case .openTabContextMenu: .openTabContextMenu
    case .openGroupContextMenu: .openGroupContextMenu
    case .openSectionContextMenu: .openSectionContextMenu
    case .newTab: .newTab
    case .setSidebarCollapsed: .setSidebarCollapsed
    case .navigateBack: .navigateBack
    case .navigateForward: .navigateForward
    case .reloadActiveTab: .reloadActiveTab
    case .focusAddress: .focusAddress
    case .openExtensions: .openExtensions
    case .toggleTerminal: .toggleTerminal
    case .openProjectGitDiff: .openProjectGitDiff
    case .installPwa: .installPwa
    case .openBookmarkEditor: .openBookmarkEditor
    case .openBookmarkBarItem: .openBookmarkBarItem
    case .bookmarkBarCommand: .bookmarkBarCommand
    case .openPermissionPrompt: .openPermissionPrompt
    case .openSiteMenu: .openSiteMenu
    case .pageSiteControl: .pageSiteControl
    case .executeExtensionAction: .executeExtensionAction
    case .openExtensionActionContextMenu: .openExtensionActionContextMenu
    case .openSplitMenu: .openSplitMenu
    case .splitMenuCommand: .splitMenuCommand
    case .addProject: .addProject
    case .clearTabs: .clearTabs
    case .openProfileMenu: .openProfileMenu
    case .openSpaceContextMenu: .openSpaceContextMenu
    case .reorderSpaces: .reorderSpaces
    case .warmSpace: .warmSpace
    case .selectSpace: .selectSpace
    case .createSpace: .createSpace
    case .cancelSpaceCreation: .cancelSpaceCreation
    case .openTabSearch: .openTabSearch
    case .openDownloads: .openDownloads
    case .runAppUpdate: .runAppUpdate
    case .runUpdate: .runUpdate
    case .newWorktreeInSection: .newWorktreeInSection
    case .resizeSidebar: .resizeSidebar
    case .resizeSplit: .resizeSplit
    case .tabCommand: .tabCommand
    case .groupCommand: .groupCommand
    case .tabTearOut: .tabTearOut
    case .reorderTab: .reorderTab
    case .reorderGroup: .reorderGroup
    }
  }

  public var targetTabId: Int? {
    switch self {
    case .activateTab(let tabId),
      .closeTab(let tabId),
      .leaveTab(let tabId),
      .navigateBack(let tabId),
      .navigateForward(let tabId),
      .reloadActiveTab(let tabId),
      .focusAddress(let tabId),
      .installPwa(let tabId, _):
      return tabId
    case .focusSplitCell(let tabId, _),
      .closeSplitCell(let tabId, _),
      .hoverTab(let tabId, _),
      .openTabContextMenu(let tabId, _, _, _),
      .openExtensions(let tabId),
      .toggleTerminal(let tabId, _, _),
      .openProjectGitDiff(let tabId, _),
      .openBookmarkEditor(let tabId, _, _),
      .openBookmarkBarItem(let tabId, _, _),
      .bookmarkBarCommand(let tabId, _, _, _, _),
      .openPermissionPrompt(let tabId, _, _, _),
      .openSiteMenu(let tabId, _, _),
      .pageSiteControl(let tabId, _, _, _, _),
      .executeExtensionAction(let tabId, _, _, _),
      .openExtensionActionContextMenu(let tabId, _, _, _, _),
      .openSplitMenu(let tabId, _, _),
      .splitMenuCommand(let tabId, _, _, _),
      .tabCommand(let tabId, _, _):
      return tabId
    case .tabTearOut(_, let tabId, _, _, _, _),
      .reorderTab(let tabId, _, _, _, _, _, _, _, _):
      return tabId
    case .newTab,
      .setSidebarCollapsed,
      .openGroupContextMenu,
      .openSectionContextMenu,
      .addProject,
      .clearTabs,
      .openProfileMenu,
      .openSpaceContextMenu,
      .reorderSpaces,
      .warmSpace,
      .selectSpace,
      .createSpace,
      .cancelSpaceCreation,
      .openTabSearch,
      .openDownloads,
      .runAppUpdate,
      .runUpdate,
      .newWorktreeInSection,
      .resizeSidebar,
      .resizeSplit,
      .groupCommand,
      .reorderGroup:
      return nil
    }
  }

  func jsonObject(envelope: RadiusNativeShellIntentEnvelope) -> [String: Any] {
    var payload: [String: Any] = [
      "protocolVersion": RadiusNativeShellProtocol.version,
      "commandId": envelope.commandId,
      "sourceRevision": envelope.sourceRevision,
      "sourceNativeRevision": envelope.sourceNativeRevision,
      "sourceNativeLayoutRevision": envelope.sourceNativeLayoutRevision,
      "shellId": envelope.shellId,
      "action": action.rawValue,
    ]

    switch self {
    case .activateTab(let tabId), .closeTab(let tabId), .leaveTab(let tabId):
      payload["tabId"] = tabId
    case .focusSplitCell(let tabId, let cellId),
      .closeSplitCell(let tabId, let cellId):
      payload["tabId"] = tabId
      payload["cellId"] = cellId
    case .hoverTab(let tabId, let anchorRect):
      payload["tabId"] = tabId
      payload["anchorRect"] = Self.jsonObject(anchorRect)
    case .openTabContextMenu(let tabId, let groupId, let anchorRect, let point):
      payload["tabId"] = tabId
      payload["groupId"] = groupId ?? NSNull()
      payload["anchorRect"] = Self.jsonObject(anchorRect)
      payload["point"] = Self.jsonObject(point)
    case .openGroupContextMenu(let groupId, let anchorRect, let point):
      payload["groupId"] = groupId
      payload["anchorRect"] = Self.jsonObject(anchorRect)
      payload["point"] = Self.jsonObject(point)
    case .openSectionContextMenu(let sectionId, let collapsed, let anchorRect, let point):
      payload["sectionId"] = sectionId
      payload["collapsed"] = collapsed
      payload["anchorRect"] = Self.jsonObject(anchorRect)
      payload["point"] = Self.jsonObject(point)
    case .setSidebarCollapsed(let collapsed):
      payload["collapsed"] = collapsed
    case .newTab,
      .addProject,
      .runUpdate,
      .clearTabs:
      break
    case .navigateBack(let tabId),
      .navigateForward(let tabId),
      .reloadActiveTab(let tabId),
      .focusAddress(let tabId):
      payload["tabId"] = tabId
    case .openExtensions(let tabId):
      payload["tabId"] = tabId
    case .toggleTerminal(let tabId, let cellId, let focusIfOpen):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
      payload["focusIfOpen"] = focusIfOpen
    case .openProjectGitDiff(let tabId, let cellId):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
    case .installPwa(let tabId, let cellId):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
    case .openBookmarkEditor(let tabId, let cellId, let anchorRect):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
      payload["anchorRect"] = Self.jsonObject(anchorRect)
    case .openBookmarkBarItem(let tabId, let cellId, let bookmarkId):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
      payload["bookmarkId"] = bookmarkId
    case .bookmarkBarCommand(let tabId, let cellId, let bookmarkId, let command, let value):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
      payload["bookmarkId"] = bookmarkId ?? NSNull()
      payload["command"] = command.rawValue
      if let value { payload["value"] = value }
    case .openPermissionPrompt(let tabId, let cellId, let promptId, let anchorRect):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
      payload["promptId"] = promptId
      payload["anchorRect"] = Self.jsonObject(anchorRect)
    case .pageSiteControl(let tabId, let cellId, let url, let sessionId, let command):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
      payload["url"] = url
      payload["sessionId"] = sessionId
      payload["command"] = command.rawValue
    case .openSiteMenu(let tabId, let cellId, let anchorRect):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
      payload["anchorRect"] = Self.jsonObject(anchorRect)
    case .executeExtensionAction(let tabId, let cellId, let extensionId, let anchorRect):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
      payload["extensionId"] = extensionId
      payload["anchorRect"] = Self.jsonObject(anchorRect)
    case .openExtensionActionContextMenu(
      let tabId,
      let cellId,
      let extensionId,
      let anchorRect,
      let point
    ):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
      payload["extensionId"] = extensionId
      payload["anchorRect"] = Self.jsonObject(anchorRect)
      payload["point"] = Self.jsonObject(point)
    case .openSplitMenu(let tabId, let cellId, let anchorRect):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
      payload["anchorRect"] = Self.jsonObject(anchorRect)
    case .splitMenuCommand(let tabId, let cellId, let command, let targetTabId):
      payload["tabId"] = tabId
      payload["cellId"] = cellId ?? NSNull()
      payload["command"] = command.rawValue
      payload["targetTabId"] = targetTabId ?? NSNull()
    case .openProfileMenu(let anchorRect),
      .openTabSearch(let anchorRect),
      .openDownloads(let anchorRect):
      payload["anchorRect"] = Self.jsonObject(anchorRect)
    case .openSpaceContextMenu(let spaceId, let anchorRect):
      payload["spaceId"] = spaceId
      payload["anchorRect"] = Self.jsonObject(anchorRect)
    case .reorderSpaces(let spaceIds):
      payload["spaceIds"] = spaceIds
    case .selectSpace(let spaceId), .warmSpace(let spaceId):
      payload["spaceId"] = spaceId
    case .createSpace(let draftId, let profileId, let name, let color):
      payload["draftId"] = draftId
      payload["profileId"] = profileId
      payload["name"] = name
      payload["color"] = color
    case .cancelSpaceCreation(let draftId):
      payload["draftId"] = draftId
    case .runAppUpdate(let updateAction):
      payload["updateAction"] = updateAction.rawValue
    case .newWorktreeInSection(let sectionId):
      payload["sectionId"] = sectionId
    case .resizeSidebar(let width):
      payload["width"] = width
    case .resizeSplit(
      let sessionId,
      let sequence,
      let phase,
      let splitId,
      let beforeIndex,
      let sizes
    ):
      payload["sessionId"] = sessionId
      payload["sequence"] = sequence
      payload["phase"] = phase.rawValue
      payload["splitId"] = splitId
      payload["beforeIndex"] = beforeIndex
      payload["sizes"] = sizes
    case .tabCommand(let tabId, let command, let value):
      payload["tabId"] = tabId
      payload["command"] = command.rawValue
      if let value { payload["value"] = value }
    case .groupCommand(let groupId, let command, let value):
      payload["groupId"] = groupId
      payload["command"] = command.rawValue
      if let value { payload["value"] = value }
    case .tabTearOut(let operationId, let tabId, let sequence, let phase, let pointer, let tabRect):
      payload["operationId"] = operationId
      payload["tabId"] = tabId
      payload["sequence"] = sequence
      payload["phase"] = phase.rawValue
      payload["pointer"] = Self.jsonObject(pointer)
      payload["tabRect"] = Self.jsonObject(tabRect)
    case .reorderTab(
      let tabId,
      let tabIds,
      let targetTabId,
      let targetGroupId,
      let targetGroupTabIndex,
      let targetPinned,
      let targetPinnedIndex,
      let targetPosition,
      let index
    ):
      payload["tabId"] = tabId
      payload["tabIds"] = tabIds
      payload["targetTabId"] = targetTabId
      payload["targetGroupId"] = targetGroupId ?? NSNull()
      payload["targetGroupTabIndex"] = targetGroupTabIndex ?? NSNull()
      payload["targetPinned"] = targetPinned
      payload["targetPinnedIndex"] = targetPinnedIndex ?? NSNull()
      payload["targetPosition"] = targetPosition.rawValue
      payload["index"] = index
    case .reorderGroup(let groupId, let index, let targetPinned, let targetSectionIndex):
      payload["groupId"] = groupId
      payload["index"] = index
      payload["targetPinned"] = targetPinned
      payload["targetSectionIndex"] = targetSectionIndex
    }
    return payload
  }

  private static func jsonObject(_ rect: CGRect) -> [String: Any] {
    [
      "x": rect.origin.x,
      "y": rect.origin.y,
      "width": rect.width,
      "height": rect.height,
    ]
  }

  private static func jsonObject(_ point: CGPoint) -> [String: Any] {
    [
      "x": point.x,
      "y": point.y,
    ]
  }
}
