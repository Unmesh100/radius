import CoreGraphics
import Foundation

public enum RadiusTabScenePrimitiveKind: String, Codable, Equatable, Sendable {
  case groupHeader
  case groupEmpty
  case groupSpacer
  case groupSurface
  case pinnedTab
  case splitTab
  case tab
}

/// Renderer-neutral description of one native tab visual. AppKit views are a
/// pooled rendering detail; scene identity and geometry live here.
public struct RadiusTabScenePrimitive: Equatable, Identifiable, Sendable {
  public let id: String
  public let motionID: String
  public let kind: RadiusTabScenePrimitiveKind
  public let frame: CGRect
  public let zIndex: Int
  public let tabIds: [Int]
  public let groupId: String?
  public let title: String
  public let active: Bool
  public let pinned: Bool
  public let collapsed: Bool

  public init(
    id: String,
    motionID: String,
    kind: RadiusTabScenePrimitiveKind,
    frame: CGRect,
    zIndex: Int,
    tabIds: [Int] = [],
    groupId: String? = nil,
    title: String = "",
    active: Bool = false,
    pinned: Bool = false,
    collapsed: Bool = false
  ) {
    self.id = id
    self.motionID = motionID
    self.kind = kind
    self.frame = frame
    self.zIndex = zIndex
    self.tabIds = tabIds
    self.groupId = groupId
    self.title = title
    self.active = active
    self.pinned = pinned
    self.collapsed = collapsed
  }
}

public struct RadiusTabGroupSurface: Equatable, Identifiable, Sendable {
  public let id: String
  public let groupId: String
  public let frame: CGRect
  public let active: Bool
}

public struct RadiusTabScene: Equatable, Sendable {
  public let primitives: [RadiusTabScenePrimitive]
  public let rows: [RadiusTabPresentationItem]
  public let groupSurfaces: [RadiusTabGroupSurface]
  public let contentHeight: CGFloat

  public func primitive(at point: CGPoint) -> RadiusTabScenePrimitive? {
    primitives
      .filter { $0.zIndex > 0 && $0.frame.contains(point) }
      .max { $0.zIndex < $1.zIndex }
  }
}

public enum RadiusTabSceneBuilder {
  public static func build(
    state: RadiusNativeBrowserShellState,
    style: RadiusNativeTabStyle = .radius,
    previewEmptyGroupIds: Set<String> = []
  ) -> RadiusTabScene {
    let metrics = style.metrics(sidebarWidth: state.sidebarWidth, sidebarOnRight: state.sidebarOnRight, floating: state.sidebarCollapsed)
    let contentWidth = CGFloat(metrics.sidebarWidth)
    let rows = RadiusTabLayoutEngine.presentationItems(
      state: state,
      contentWidth: contentWidth,
      metrics: metrics,
      previewEmptyGroupIds: previewEmptyGroupIds
    )
    let primitives = rows.map { item in
      RadiusTabScenePrimitive(
        id: "row:\(item.id)",
        motionID: motionID(for: item),
        kind: primitiveKind(for: item),
        frame: item.frame,
        zIndex: item.kind == .groupSpacer ? 0 : 10,
        tabIds: item.tabIds,
        groupId: item.groupId,
        title: item.title,
        active: item.active,
        pinned: item.pinned,
        collapsed: item.collapsed
      )
    }

    let rowsByGroupID = rows.reduce(into: [String: [RadiusTabPresentationItem]]()) { result, row in
      if let groupID = row.groupId, row.kind != .groupSpacer { result[groupID, default: []].append(row) }
    }
    let groupSurfaces = state.tabGroups.compactMap { group -> RadiusTabGroupSurface? in
      let groupRows = rowsByGroupID[group.id] ?? []
      guard let first = groupRows.first, let last = groupRows.last else { return nil }
      let bottomPadding = last.kind == .groupHeader
        ? 0
        : CGFloat(metrics.groupSurfaceBottomPadding(collapsed: first.collapsed))
      return RadiusTabGroupSurface(
        id: "group-surface:\(group.id)",
        groupId: group.id,
        frame: CGRect(
          x: CGFloat(metrics.normalLeftInset),
          y: first.frame.minY,
          width: max(
            0,
            contentWidth
              - CGFloat(metrics.normalLeftInset)
              - CGFloat(metrics.groupHeaderRightInset)
          ),
          height: last.frame.maxY - first.frame.minY + bottomPadding
        ),
        active: group.tabIds.contains(state.activeTabId ?? -1)
      )
    }
    let surfacePrimitives = groupSurfaces.map { surface in
      RadiusTabScenePrimitive(
        id: surface.id,
        motionID: surface.id,
        kind: .groupSurface,
        frame: surface.frame,
        zIndex: 0,
        groupId: surface.groupId,
        active: surface.active
      )
    }

    return RadiusTabScene(
      primitives: surfacePrimitives + primitives,
      rows: rows,
      groupSurfaces: groupSurfaces,
      contentHeight: RadiusTabLayoutEngine.contentHeight(for: rows, metrics: metrics)
    )
  }

  private static func primitiveKind(
    for item: RadiusTabPresentationItem
  ) -> RadiusTabScenePrimitiveKind {
    switch item.kind {
    case .groupEmpty:
      return .groupEmpty
    case .groupHeader:
      return .groupHeader
    case .groupSpacer:
      return .groupSpacer
    case .pinnedTab:
      return .pinnedTab
    case .tab:
      return item.tabIds.count > 1 ? .splitTab : .tab
    }
  }

  private static func motionID(for item: RadiusTabPresentationItem) -> String {
    if item.kind == .groupHeader, let groupId = item.groupId {
      return "group-header:\(groupId)"
    }
    return item.id
  }
}
